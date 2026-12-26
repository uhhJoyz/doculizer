// Stage a GitHub Release in release/ from plugin folders already built at the
// current version: per target an archive holding build/doculizer-<target>/ without
// its third-party components (scripts/dependencies.ts: the installers download
// those from their publishers, pinned by the folder's dependencies.txt) beside the
// installers that install it from there (a zip for Windows; a tar.gz for Linux,
// file modes kept), the installers on their own, and SHA256SUMS over everything.
// The installers' OWNER/REPO placeholder becomes $GITHUB_REPOSITORY (GitHub Actions
// sets it). Uses GNU tar and zip, so it runs on Linux.
//
//   npm run release -- [win32-x64] [linux-x64] ...
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { run } from "../src/process.js";
import { DEPENDENCY_PATHS, LOCK_FILE, parseLock } from "./dependencies.js";

const INSTALLERS: Record<string, string[]> = { win32: ["install.ps1", "install.cmd"], linux: ["install.sh"] };
const PLACEHOLDER = "OWNER/REPO";

// A Windows checkout holds no Unix file modes, so the Linux archive's executables would lose theirs.
if (process.platform === "win32") throw new Error("Run npm run release on Linux: the Linux archive must keep Unix file modes");
const targets = process.argv.length > 2 ? process.argv.slice(2) : ["win32-x64", "linux-x64"];
const build = resolve("build"), out = resolve("release");
const versionOf = async (file: string) => (JSON.parse(await readFile(file, "utf8")) as { version: string }).version;
async function sha256(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

// Refuse before release/ is touched, so a failed run leaves the last release in place.
const version = await versionOf("plugin.json"), packageVersion = await versionOf("package.json");
if (version !== packageVersion) throw new Error(`plugin.json (${version}) and package.json (${packageVersion}) disagree on the version`);
for (const target of targets) {
  if (!INSTALLERS[target.split("-")[0]!]) throw new Error(`No release format for ${target}; release win32-* or linux-* targets`);
  const built = await versionOf(join(build, `doculizer-${target}`, ".codex-plugin", "plugin.json")).catch(() => null);
  if (built !== version) throw new Error(`build/doculizer-${target} is ${built ? `version ${built}` : "missing"}, not ${version}: rebuild it with npm run package -- ${target}`);
  parseLock(await readFile(join(build, `doculizer-${target}`, LOCK_FILE), "utf8"));
}
// The repository name is written into scripts, so it must be nothing but owner/name.
const repo = process.env.GITHUB_REPOSITORY;
if (repo && !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error(`GITHUB_REPOSITORY ${JSON.stringify(repo)} is not an owner/repository name`);
if (!repo) console.warn(`Warning: GITHUB_REPOSITORY is not set; the installers keep the ${PLACEHOLDER} placeholder and cannot download releases`);
const installers = await Promise.all([...new Set(targets.flatMap((t) => INSTALLERS[t.split("-")[0]!]!))].map(async (name) => {
  const source = await readFile(join("installer", name), "utf8");
  if (!source.includes(PLACEHOLDER)) throw new Error(`installer/${name} has no ${PLACEHOLDER} placeholder for the release repository`);
  return [name, repo ? source.replaceAll(PLACEHOLDER, repo) : source] as const;
}));

await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const [name, source] of installers) await writeFile(join(out, name), source, { mode: name.endsWith(".sh") ? 0o755 : 0o644 });
// Each archive is made from a copy of the build folder without the components.
const stage = await mkdtemp(join(tmpdir(), "doculizer-release-"));
try {
  for (const target of targets) {
    const os = target.split("-")[0]!, folder = `doculizer-${target}`, names = INSTALLERS[os]!;
    const left = new Set(DEPENDENCY_PATHS.map((path) => join(build, folder, path)));
    await cp(join(build, folder), join(stage, folder), { recursive: true, filter: (source) => !left.has(source) });
    if (os === "win32") {
      const archive = join(out, `doculizer-${version}-${target}.zip`);
      await run("zip", ["-q", "-r", "-X", archive, folder], stage, 1800000);
      await run("zip", ["-q", "-j", "-X", archive, ...names.map((name) => join(out, name))], out, 60000);
    } else {
      // Owned by root in the archive, modes as built: scripts/launch.sh stays executable.
      await run("tar", ["--create", "--gzip", "--file", join(out, `doculizer-${version}-${target}.tar.gz`), "--sort=name", "--owner=0", "--group=0", "--numeric-owner", "-C", stage, folder, "-C", out, ...names], out, 1800000);
    }
  }
} finally { await rm(stage, { recursive: true, force: true }); }
const assets = (await readdir(out)).sort();
const sums: string[] = [];
for (const name of assets) sums.push(`${await sha256(join(out, name))}  ${name}\n`);
await writeFile(join(out, "SHA256SUMS"), sums.join(""));
for (const name of [...assets, "SHA256SUMS"]) {
  const { size } = await stat(join(out, name));
  console.log(`${name.padEnd(40)} ${size < 1e6 ? `${(size / 1e3).toFixed(1)} kB` : `${(size / 1e6).toFixed(1)} MB`}`);
}
console.log(`Release ${version}: ${out}${repo ? ` (installers download from github.com/${repo})` : ""}`);
