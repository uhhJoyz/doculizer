// Build a self-contained desktop plugin for one OS/CPU: the bundled MCP server,
// a Node runtime, Typst and its vetted packages, the WordCraft CLI, pdf.js's
// data files and the default fonts. Every download is verified by SHA-256 before use and cached
// under .cache/downloads.
//
//   npm run package -- [win32-x64|win32-arm64|linux-x64|linux-arm64|darwin-arm64|darwin-x64]
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { unzipSync } from "fflate";
import { run } from "../src/process.js";

const NODE = "26.15.1", TYPST = "0.15.1", WORDCRAFT = "0.13.2", VECTORCRAFT = "0.26.0";
// Static Noto Sans from the official Noto site repository, pinned by commit and hash.
const FONT_BASE = "https://raw.githubusercontent.com/notofonts/notofonts.github.io/1b7533d520de10deaac4179bd5c4735410868e2f/fonts";
const FONTS: Record<string, [path: string, sha256: string]> = {
  "NotoSans-Regular.ttf": ["NotoSans/unhinted/ttf/NotoSans-Regular.ttf", "f3961a9cde016d41a4879aecda1474d3a36d6bf54fa0e4643de029cc2248b0e8"],
  "NotoSans-Bold.ttf": ["NotoSans/unhinted/ttf/NotoSans-Bold.ttf", "87cb2d84472a7d66da659ee47b6cdb9552326e8c128245231f191b6ac72529d9"],
  "NotoSans-Italic.ttf": ["NotoSans/unhinted/ttf/NotoSans-Italic.ttf", "678288f868807d4d64a6f3b51466871d117d915780381ce9d0ed4b3bcbd06d37"],
  "NotoSans-BoldItalic.ttf": ["NotoSans/unhinted/ttf/NotoSans-BoldItalic.ttf", "3d367743f371f28671d2764e911a53d7c20ec9b6aa8791d059e7090389fc52a5"],
  "OFL.txt": ["LICENSE", "f2095b08bed08b23a6fe26112fcd679a2bee3f002eef077eb05d215ed1051bd8"],
};
// Vetted MIT-licensed Typst Universe packages, pinned by hash: meander wraps text
// around images; hy-dro-gen hyphenates for it. They are installed under the
// private @doculizer namespace in typst-packages/ (passed as --package-path).
// Typst downloads only @preview packages, so nothing the documents import can
// come from the network; imports between bundled packages are redirected too.
const TYPST_PACKAGES: Record<string, [version: string, sha256: string]> = {
  meander: ["0.4.6", "36e0628fa9fd79d4b063949a40ad326e3215c9e64dab7c839daf7b6a52e04b67"],
  "hy-dro-gen": ["0.1.1", "6b5790008609ca6e32518a26bf5b9b0a4cd7f1556b3e3e067e7fff73fb9b0b14"],
};
// Typst's Windows (MSVC) build imports VCRUNTIME140.dll, which Windows does not
// ship. Python's embeddable package carries Microsoft's signed copy for app-local
// deployment; take only that DLL. Hashes pinned from python.org.
const PYTHON = "3.14.11";
const PYTHON_EMBED: Record<string, [name: string, sha256: string]> = {
  x64: [`python-${PYTHON}-embed-amd64.zip`, "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964"],
  arm64: [`python-${PYTHON}-embed-arm64.zip`, "e3468b4af2bec7dd6390a271f347213b1a18658b0bf33a9d2b73554a2fba536e"],
};

const target = process.argv[2] ?? `${process.platform}-${process.arch}`;
const [os, arch] = target.split("-") as [string, string];
if (!["win32", "linux", "darwin"].includes(os) || !["x64", "arm64"].includes(arch)) throw new Error(`Unsupported target ${target}`);
const exe = os === "win32" ? ".exe" : "", cpu = arch === "x64" ? "x86_64" : "aarch64";
const cache = resolve(".cache/downloads"), out = resolve("build", `doculizer-${target}`);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// Reuse a cached download only while it still matches its expected digest.
async function download(url: string, expected: string): Promise<string> {
  const file = join(cache, basename(new URL(url).pathname));
  try { if (sha256(await readFile(file)) === expected) return file; } catch { /* not cached */ }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}): ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (sha256(bytes) !== expected) throw new Error(`Checksum mismatch for ${url}; refusing to use it`);
  await mkdir(cache, { recursive: true });
  await writeFile(file, bytes);
  console.log(`Verified ${basename(file)}`);
  return file;
}
async function githubAsset(repo: string, tag: string, name: string) {
  const headers: Record<string, string> = { "User-Agent": "doculizer-package", Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, { headers });
  if (!response.ok) throw new Error(`Cannot read ${repo} ${tag}: HTTP ${response.status}`);
  const asset = (await response.json() as { assets: { name: string; digest?: string; browser_download_url: string }[] }).assets.find((a) => a.name === name);
  if (!asset?.digest?.startsWith("sha256:")) throw new Error(`No SHA-256 digest published for ${name}; refusing an unverified download`);
  return download(asset.browser_download_url, asset.digest.slice("sha256:".length));
}
async function nodeAsset(name: string) {
  const base = `https://nodejs.org/dist/v${NODE}`;
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const digest = sums.split("\n").find((line) => line.endsWith(`  ${name}`))?.split(" ")[0];
  if (!digest) throw new Error(`No published checksum for ${name}`);
  return download(`${base}/${name}`, digest);
}
// Extract an archive into a fresh directory. Zip entries are filtered by name so
// large unrelated payloads (such as the WordCraft GUI) never reach the disk.
async function extract(archive: string, keep: (name: string) => boolean) {
  const dir = await mkdtemp(join(tmpdir(), "doculizer-package-"));
  if (archive.endsWith(".zip")) {
    const files = unzipSync(await readFile(archive), { filter: (f) => keep(basename(f.name)) });
    for (const [name, bytes] of Object.entries(files)) {
      const path = resolve(dir, name);
      if (!path.startsWith(dir + sep) || name.endsWith("/")) continue;
      await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes);
    }
  } else await run("tar", ["-xf", archive, "-C", dir], dir, 300000);
  return dir;
}
async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort((a, b) => a.split(/[/\\]/).length - b.split(/[/\\]/).length);
}
// Install the shallowest matching binary and the upstream license notices.
async function install(archive: string, binary: string, noticeDir: string, notices: (path: string, root: string) => boolean) {
  const isNotice = (name: string) => /^(LICENSE|NOTICE|ATTRIBUTION|OFL)/.test(name);
  const dir = await extract(archive, (name) => name === binary || isNotice(name));
  try {
    const all = await files(dir), found = all.find((path) => basename(path) === binary);
    if (!found) throw new Error(`No ${binary} in ${basename(archive)}`);
    const destination = join(out, binary === `node${exe}` ? "runtime" : "tools", binary);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(found, destination); await chmod(destination, 0o755);
    await mkdir(join(out, "notices", noticeDir), { recursive: true });
    for (const path of all) if (isNotice(basename(path)) && notices(path, dir)) await copyFile(path, join(out, "notices", noticeDir, basename(path)));
    return destination;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const nodeName = os === "win32" ? `node-v${NODE}-win-${arch}.zip` : os === "darwin" ? `node-v${NODE}-darwin-${arch}.tar.gz` : `node-v${NODE}-linux-${arch}.tar.xz`;
// Node archives contain npm's own license files; keep only the top-level one.
await install(await nodeAsset(nodeName), `node${exe}`, "node", (path, root) => dirname(dirname(path)) === root);
const typstName = `typst-${cpu}-${os === "win32" ? "pc-windows-msvc.zip" : os === "darwin" ? "apple-darwin.tar.xz" : "unknown-linux-musl.tar.xz"}`;
const typst = await install(await githubAsset("typst/typst", `v${TYPST}`, typstName), `typst${exe}`, "typst", () => true);
const wordcraftName = os === "win32" ? `wordcraft-${WORDCRAFT}-windows-${arch}-portable.zip` : os === "darwin" ? `wordcraft-cli-${WORDCRAFT}-macos-universal.zip` : `wordcraft-${WORDCRAFT}-linux-${cpu}.tar.gz`;
const wordcraft = await install(await githubAsset("storytold/wordcraft", `v${WORDCRAFT}`, wordcraftName), `wordcraft-cli${exe}`, "wordcraft", () => true);
const vectorcraftName = os === "win32" ? `vectorcraft-${VECTORCRAFT}-windows-${arch}-portable.zip` : os === "darwin" ? `vectorcraft-cli-${VECTORCRAFT}-macos-universal.zip` : `vectorcraft-${VECTORCRAFT}-linux-${cpu}.tar.gz`;
const vectorcraft = await install(await githubAsset("storytold/vectorcraft", `v${VECTORCRAFT}`, vectorcraftName), `vectorcraft-cli${exe}`, "vectorcraft", () => true);
if (os === "win32") {
  const [name, digest] = PYTHON_EMBED[arch]!;
  const dir = await extract(await download(`https://www.python.org/ftp/python/${PYTHON}/${name}`, digest), (file) => file === "vcruntime140.dll" || file === "LICENSE.txt");
  try {
    await copyFile(join(dir, "vcruntime140.dll"), join(out, "tools", "vcruntime140.dll"));
    await mkdir(join(out, "notices", "vcruntime"), { recursive: true });
    await copyFile(join(dir, "LICENSE.txt"), join(out, "notices", "vcruntime", "python-LICENSE.txt"));
    await writeFile(join(out, "notices", "vcruntime", "README.txt"), `tools/vcruntime140.dll is Microsoft Distributable Code (Visual C++ runtime), deployed app-locally for typst.exe.\nCopied unmodified from Python ${PYTHON}'s Windows embeddable package (${name}); see python-LICENSE.txt for the redistribution terms it carries.\n`);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const packageRoot = join(out, "typst-packages", "doculizer");
for (const [name, [version, digest]] of Object.entries(TYPST_PACKAGES)) {
  const dir = join(packageRoot, name, version);
  await mkdir(dir, { recursive: true });
  await run("tar", ["-xzf", await download(`https://packages.typst.org/preview/${name}-${version}.tar.gz`, digest), "-C", dir], dir, 300000);
  await mkdir(join(out, "notices", "typst-packages", name), { recursive: true });
  await copyFile(join(dir, "LICENSE"), join(out, "notices", "typst-packages", name, "LICENSE"));
}
for (const file of (await files(packageRoot)).filter((f) => f.endsWith(".typ"))) {
  const source = await readFile(file, "utf8");
  const redirected = source.replace(/"@preview\/([a-z0-9-]+):([0-9.]+)"/g, (spec, name: string, version: string) => TYPST_PACKAGES[name]?.[0] === version ? `"@doculizer/${name}:${version}"` : spec);
  if (/^[^/]*import\s+"@preview\//m.test(redirected)) throw new Error(`${file} imports a Typst package that is not bundled`);
  if (redirected !== source) await writeFile(file, redirected);
}
await writeFile(join(out, "notices", "typst-packages", "README.txt"), `${Object.entries(TYPST_PACKAGES).map(([name, [version]]) => `${name} ${version}`).join(" and ")} come from Typst Universe (packages.typst.org), verified by SHA-256, under the MIT licenses in this folder.\nThey are installed in typst-packages/doculizer/ unmodified except that imports of each other's @preview names are rewritten to @doculizer, so they resolve to the bundled copies.\nhy-dro-gen's assets/hypher.wasm is built from typst/hypher (MIT or Apache-2.0) with its TeX hyphenation patterns, which keep their own licenses: https://github.com/typst/hypher\n`);

await mkdir(join(out, "fonts"), { recursive: true });
for (const [name, [path, digest]] of Object.entries(FONTS)) await copyFile(await download(`${FONT_BASE}/${path}`, digest), join(out, "fonts", name));

// Self-contained server files; record the licenses of every bundled package.
const bundle = await build({
  entryPoints: { index: "src/index.ts", vectorcraft: "src/vectorcraft.ts" }, outdir: join(out, "server"), outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", target: "node22",
  banner: { js: "import { createRequire as createRequireForBundle } from 'node:module'; const require = createRequireForBundle(import.meta.url);" },
  legalComments: "none", metafile: true, logLevel: "warning",
});
const packages = new Set(Object.keys(bundle.metafile.inputs).map((input) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1]).filter((p): p is string => !!p));
const licenses: string[] = [];
// A package without a license file (such as @pdf-lib/fontkit) is recorded by what its package.json declares.
const declared = async (pkg: string) => {
  const meta = JSON.parse(await readFile(join(pkg, "package.json"), "utf8")) as { version?: string; license?: string; author?: unknown; contributors?: unknown[]; repository?: unknown };
  const person = (p: unknown) => typeof p === "string" ? p : (p as { name?: string })?.name ?? "";
  const source = typeof meta.repository === "string" ? meta.repository : (meta.repository as { url?: string } | undefined)?.url;
  return `No license file ships with version ${meta.version} of this package; its package.json declares the ${meta.license ?? "unstated"} license.${meta.author ? ` Author: ${person(meta.author)}.` : ""}${meta.contributors?.length ? ` Contributors: ${meta.contributors.map(person).join(", ")}.` : ""}${source ? ` Source: ${source}` : ""}`;
};
for (const pkg of [...packages].sort()) {
  const license = (await readdir(pkg)).find((name) => /^licen[cs]e/i.test(name));
  licenses.push(`## ${pkg.slice(pkg.lastIndexOf("node_modules/") + "node_modules/".length)}\n\n${license ? await readFile(join(pkg, license), "utf8") : await declared(pkg)}`);
}
await writeFile(join(out, "notices", "server-dependencies.md"), `# Bundled server dependencies\n\n${licenses.join("\n\n")}\n`);
// pdf.js (bundled into the server) reads its standard fonts, CMaps, CMYK color
// profile and image decoders (wasm) from files at run time: pdfjs/ holds them,
// from the npm package verified by package-lock.json, each folder with its license.
const pdfjsData = resolve("node_modules", "pdfjs-dist");
for (const dir of ["standard_fonts", "cmaps", "iccs", "wasm"]) {
  await cp(join(pdfjsData, dir), join(out, "pdfjs", dir), { recursive: true });
  await mkdir(join(out, "notices", "pdfjs", dir), { recursive: true });
  for (const name of (await readdir(join(pdfjsData, dir))).filter((f) => /^LICEN[CS]E/i.test(f))) await copyFile(join(pdfjsData, dir, name), join(out, "notices", "pdfjs", dir, name));
}

// ChatGPT Desktop's runtime (Codex 0.179) starts a plugin's MCP servers only from
// the Codex manifest layout its own bundled plugins use: .codex-plugin/plugin.json
// pointing at .mcp.json, launched through a shell with paths relative to the plugin
// root. A portable root mcp.json is ignored, so generate that layout from plugin.json.
const manifest = JSON.parse(await readFile("plugin.json", "utf8")), openai = manifest.extensions["com.openai"];
await mkdir(join(out, ".codex-plugin"));
await writeFile(join(out, ".codex-plugin", "plugin.json"), JSON.stringify({
  name: manifest.name, version: manifest.version, description: manifest.description, keywords: manifest.keywords,
  skills: "./skills/", mcpServers: "./.mcp.json", onboardingSkill: openai.onboardingSkill, interface: openai.interface,
}, null, 2) + "\n");
await mkdir(join(out, "scripts"));
const launcher = os === "win32"
  ? { file: "launch.cmd", command: "cmd.exe", prefix: ["/d", "/s", "/c", "call", "./scripts/launch.cmd"], body: '@echo off\r\nrem Start a Doculizer MCP server with the plugin\'s bundled Node runtime.\r\n"%~dp0..\\runtime\\node.exe" %*\r\nexit /b\r\n' }
  : { file: "launch.sh", command: "/bin/sh", prefix: ["./scripts/launch.sh"], body: '#!/bin/sh\n# Start a Doculizer MCP server with the plugin\'s bundled Node runtime.\nexec "$(dirname "$0")/../runtime/node" "$@"\n' };
await writeFile(join(out, "scripts", launcher.file), launcher.body, { mode: 0o755 });
await writeFile(join(out, ".mcp.json"), JSON.stringify({
  mcpServers: Object.fromEntries(["doculizer", "vectorcraft"].map((name) => [name, {
    command: launcher.command, args: [...launcher.prefix, `./server/${name === "doculizer" ? "index" : name}.mjs`], cwd: ".", startup_timeout_sec: 60,
  }])),
}, null, 2) + "\n");
await cp("skills", join(out, "skills"), { recursive: true });

// Fail the build rather than ship a renderer that cannot run on this host.
if (target === `${process.platform}-${process.arch}`) for (const tool of [typst, wordcraft, vectorcraft]) console.log((await run(tool, ["--version"], out)).trim());
await build({ entryPoints: ["scripts/smoke.ts"], outfile: resolve("build", "smoke.mjs"), bundle: true, platform: "node", format: "esm", target: "node22", banner: { js: "import { createRequire as createRequireForBundle } from 'node:module'; const require = createRequireForBundle(import.meta.url);" }, logLevel: "warning" });
console.log(`Plugin: ${out}\nSmoke test: ${resolve("build", "smoke.mjs")} (run with the bundled runtime: <plugin>/runtime/node${exe} build/smoke.mjs <plugin>)`);
