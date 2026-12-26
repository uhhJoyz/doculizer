import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatLock, parseLock, type Lock } from "../scripts/dependencies.js";

// installer/install.sh runs a plugin's bundled runtime/node; the fake plugins here
// link it to this test's Node. A fake codex on PATH records the registrations.
const linuxX64 = process.platform === "linux" && process.arch === "x64";
const installer = join("installer", "install.sh");

interface Result { code: number; stdout: string; stderr: string }
function sh(script: string, args: string[], env: Record<string, string>): Promise<Result> {
  return new Promise((resolve) => {
    execFile("sh", [script, ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr }));
  });
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "doculizer-installer-"));
  const home = join(dir, "home"), bin = join(dir, "bin");
  await mkdir(home);
  await mkdir(bin);
  await writeFile(join(bin, "codex"), `#!/bin/sh\necho "$*" >> "$HOME/codex-calls"\nexit \${FAKE_CODEX_EXIT:-0}\n`, { mode: 0o755 });
  const env = { HOME: home, PATH: `${bin}:${process.env.PATH}`, XDG_DATA_HOME: join(home, "data") };
  return { dir, home, env, market: join(home, ".agents/plugins/marketplace.json"), dest: join(home, ".codex/plugins/doculizer") };
}

// A release archive's root: doculizer-linux-x64/ next to install.sh.
async function release(root: string, version: string, script = installer) {
  const plugin = join(root, "doculizer-linux-x64");
  await mkdir(join(plugin, ".codex-plugin"), { recursive: true });
  await mkdir(join(plugin, "runtime"), { recursive: true });
  await writeFile(join(plugin, ".codex-plugin/plugin.json"), JSON.stringify({ name: "doculizer", version }));
  await symlink(process.execPath, join(plugin, "runtime/node"));
  await cp(script, join(root, "install.sh"));
  return join(root, "install.sh");
}

const json = async (file: string) => JSON.parse(await readFile(file, "utf8"));
const installedVersion = async (dest: string) => (await json(join(dest, ".codex-plugin/plugin.json"))).version;
const calls = (home: string) => readFile(join(home, "codex-calls"), "utf8").catch(() => "");
const entry = { name: "doculizer", source: { source: "local", path: "./.codex/plugins/doculizer" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" };

test("each installer names the release repository once, for the release step to replace", async () => {
  for (const file of ["install.sh", "install.ps1", "install.cmd"]) {
    assert.equal((await readFile(join("installer", file), "utf8")).split("OWNER/REPO").length, 2, file);
  }
  assert.match(await readFile(join("installer", "install.cmd"), "utf8"), /^@echo off\r\n(?:[^\n]*\r\n)+$/, "install.cmd uses CRLF line endings");
});

test("dependencies.txt round-trips and refuses malformed or missing pins", () => {
  const lock = Object.fromEntries(["node", "typst", "wordcraft", "vectorcraft", "qpdf"].map((name, i) => [name, { sha256: String(i).repeat(64), url: `https://example.com/${name}.zip` }])) as Lock;
  const text = formatLock(lock);
  assert.deepEqual(parseLock(text), lock);
  assert.deepEqual(parseLock(text.replaceAll("\n", "\r\n")), lock, "CRLF from a Windows checkout");
  assert.throws(() => parseLock(text.replace(/^qpdf .*\n/m, "")), /pins no qpdf/);
  for (const bad of [text.replace("https://example.com/typst", "http://example.com/typst"), text.replace("node 0", "node X"), text.replace("typst.zip", "typst.zip extra"), `${text}other ${"5".repeat(64)} https://example.com/x\n`]) {
    assert.throws(() => parseLock(bad), /malformed line/);
  }
});

test("install.sh installs the folder beside it, merges the marketplace, refuses bad states and uninstalls", { skip: !linuxX64 && "needs Linux x64" }, async () => {
  const { dir, home, env, market, dest } = await setup();
  const v1 = await release(join(dir, "r1"), "1.0.0");

  let result = await sh(v1, [], env);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(await json(market), { name: "local-dev", interface: { displayName: "Local dev" }, plugins: [entry] });
  assert.equal(await installedVersion(dest), "1.0.0");
  assert.equal(await calls(home), "plugin add doculizer@local-dev\n");
  assert.match(result.stdout, /works only in threads that run locally/);

  // Other plugins and fields are kept, the stale entry is replaced in place, the old file is backed up.
  const mine = { name: "mine", interface: { displayName: "Mine" }, owner: { name: "me" }, plugins: [{ name: "doculizer", source: { source: "local", path: "./old" } }, { name: "other", source: { source: "local", path: "./other" }, tags: ["a"] }] };
  await writeFile(market, `\uFEFF${JSON.stringify(mine)}`);
  const previous = await readFile(market);
  result = await sh(await release(join(dir, "r2"), "1.0.1"), [], env);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(await json(market), { ...mine, plugins: [entry, mine.plugins[1]] });
  assert.deepEqual(await readFile(`${market}.bak`), previous);
  assert.equal(await installedVersion(dest), "1.0.1");
  assert.deepEqual(await readdir(join(home, ".codex/plugins")), ["doculizer"], "no staging folder left behind");

  // A marketplace that is not valid JSON, or not a marketplace, stops everything.
  const v3 = await release(join(dir, "r3"), "1.0.2");
  for (const bad of ["{", JSON.stringify({ name: "mine", plugins: { doculizer: {} } })]) {
    await writeFile(market, bad);
    result = await sh(v3, [], env);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /nothing was changed/);
    assert.equal(await readFile(market, "utf8"), bad);
    assert.deepEqual(await readFile(`${market}.bak`), previous);
    assert.equal(await installedVersion(dest), "1.0.1");
  }

  // When Codex fails, the installer still installs and explains how to finish.
  await writeFile(market, JSON.stringify(mine));
  result = await sh(v1, [], { ...env, FAKE_CODEX_EXIT: "1" });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /codex plugin add doculizer@mine[\s\S]*choose "Mine" in the source menu/);

  result = await sh(v1, ["--uninstall"], env);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual((await json(market)).plugins, [mine.plugins[1]]);
  await assert.rejects(stat(dest));
  assert.match(await calls(home), /plugin remove doculizer@mine\n$/);
  assert.ok(result.stdout.includes(join(home, "data", "doculizer")), "names the data folder it keeps");
});

test("install.sh leaves a folder that is not Doculizer alone", { skip: !linuxX64 && "needs Linux x64" }, async () => {
  const { dir, env, home, dest } = await setup();
  await mkdir(join(dest, ".codex-plugin"), { recursive: true });
  await writeFile(join(dest, ".codex-plugin/plugin.json"), JSON.stringify({ name: "someone-else" }));
  const result = await sh(await release(join(dir, "r"), "1.0.0"), [], env);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /is not a Doculizer plugin folder/);
  assert.deepEqual(await readdir(dest), [".codex-plugin"]);
  await assert.rejects(stat(join(home, ".agents")));
  assert.equal((await sh(installer, ["--uninstall"], env)).code, 0);
  assert.deepEqual(await readdir(dest), [".codex-plugin"]);
});

// Serve a folder over HTTP for the length of fn.
async function serve(site: string, fn: (base: string) => Promise<void>) {
  const server = createServer((req, res) => {
    const file = join(site, decodeURIComponent(new URL(req.url!, "http://x").pathname));
    stat(file).then((s) => { if (!s.isFile()) throw new Error(); res.writeHead(200); createReadStream(file).pipe(res); }).catch(() => { res.writeHead(404); res.end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally { server.close(); }
}
const tar = (args: string[]) => new Promise<void>((resolve, reject) => execFile("tar", args, (e) => (e ? reject(e) : resolve())));
const sha256 = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex");

test("install.sh fetches the Node.js runtime dependencies.txt pins and runs the plugin's dependency step", { skip: !linuxX64 && "needs Linux x64" }, async () => {
  const { dir, env, home, dest } = await setup();
  // A Node.js archive whose bin/node is this test's Node; the dependency step installs
  // it as runtime/node and records its arguments and the download folder's contents.
  const site = join(dir, "site"), top = "node-v9.9.9-linux-x64";
  await mkdir(join(dir, "node", top, "bin"), { recursive: true });
  await symlink(process.execPath, join(dir, "node", top, "bin/node"));
  await mkdir(site);
  await tar(["-cJf", join(site, `${top}.tar.xz`), "-C", join(dir, "node"), top]);
  const digest = await sha256(join(site, `${top}.tar.xz`));
  const step = `import { readdirSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";\nconst [plugin, downloads] = process.argv.slice(2);\nmkdirSync(plugin + "/runtime");\nsymlinkSync(process.execPath, plugin + "/runtime/node");\nwriteFileSync(process.env.HOME + "/step", JSON.stringify({ plugin, downloads: readdirSync(downloads), flags: process.execArgv }));\n`;
  async function slim(root: string, version: string, pinned: string) {
    const plugin = join(root, "doculizer-linux-x64");
    await mkdir(join(plugin, ".codex-plugin"), { recursive: true });
    await mkdir(join(plugin, "scripts"));
    await writeFile(join(plugin, ".codex-plugin/plugin.json"), JSON.stringify({ name: "doculizer", version }));
    await writeFile(join(plugin, "scripts/install-dependencies.mjs"), step);
    await cp(installer, join(root, "install.sh"));
    return { plugin, script: join(root, "install.sh"), pin: (base: string) => writeFile(join(plugin, "dependencies.txt"), `# comment\nnode ${pinned} ${base}/${top}.tar.xz\ntypst ${"2".repeat(64)} https://example.invalid/typst.tar.xz\n`) };
  }
  await serve(site, async (base) => {
    const bad = await slim(join(dir, "bad"), "3.0.0", "1".repeat(64));
    await bad.pin(base);
    let result = await sh(bad.script, [], env);
    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(`Checksum mismatch for ${top}\\.tar\\.xz`));
    await assert.rejects(stat(dest));
    await assert.rejects(stat(join(bad.plugin, "runtime")), "the extracted folder is left as it was");

    const good = await slim(join(dir, "good"), "3.0.0", digest);
    await good.pin(base);
    result = await sh(good.script, [], env);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Downloading Doculizer's components/);
    assert.equal(await installedVersion(dest), "3.0.0");
    assert.equal((await stat(join(dest, "runtime/node"))).isFile(), true);
    const ran = await json(join(home, "step"));
    assert.deepEqual(ran.downloads, [`${top}.tar.xz`], "the verified runtime archive is handed on, not downloaded again");
    assert.deepEqual(ran.flags, ["--use-system-ca"]);
    assert.notEqual(ran.plugin, good.plugin, "components go into the staged copy");
    await assert.rejects(stat(join(good.plugin, "runtime")));
    assert.deepEqual(await readdir(join(home, ".codex/plugins")), ["doculizer"], "no staging folder left behind");
  });
});

test("install.sh downloads the archive SHA256SUMS names and refuses a checksum mismatch", { skip: !linuxX64 && "needs Linux x64" }, async () => {
  const { dir, env, dest } = await setup();
  const site = join(dir, "site"), archive = "doculizer-2.0.0-linux-x64.tar.gz";
  await release(join(dir, "root"), "2.0.0");
  await mkdir(join(site, "download/v2.0.0"), { recursive: true });
  await mkdir(join(site, "download/v2.0.1"), { recursive: true });
  await mkdir(join(site, "latest/download"), { recursive: true });
  await tar(["-czf", join(site, "download/v2.0.0", archive), "-C", join(dir, "root"), "doculizer-linux-x64", "install.sh"]);
  const digest = await sha256(join(site, "download/v2.0.0", archive));
  await writeFile(join(site, "latest/download/SHA256SUMS"), `${digest}  ${archive}\n${"0".repeat(64)}  install.sh\n`);
  // v2.0.1 lists the same bytes under a wrong digest.
  await cp(join(site, "download/v2.0.0", archive), join(site, "download/v2.0.1/doculizer-2.0.1-linux-x64.tar.gz"));
  await writeFile(join(site, "download/v2.0.1/SHA256SUMS"), `${"1".repeat(64)}  doculizer-2.0.1-linux-x64.tar.gz\n`);

  await serve(site, async (base) => {
    const script = join(dir, "online-install.sh");
    await writeFile(script, (await readFile(installer, "utf8")).replace(/^RELEASES=.*$/m, `RELEASES="${base}"`));

    let result = await sh(script, [], env);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Verified doculizer-2\.0\.0-linux-x64\.tar\.gz/);
    assert.equal(await installedVersion(dest), "2.0.0");

    result = await sh(script, ["--version", "v2.0.1"], env);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Checksum mismatch for doculizer-2\.0\.1-linux-x64\.tar\.gz/);
    assert.equal(await installedVersion(dest), "2.0.0");
    assert.deepEqual(await readdir(join(dest, "..")), ["doculizer"], "download folder removed");
  });
});
