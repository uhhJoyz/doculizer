import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile, readdir, copyFile, chmod, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { run } from "../src/process.js";

// Pinned official releases. Verify each asset against GitHub's SHA-256 digest
// before extracting it; install only under this repository's .tools directory.
const cpu = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : null;
const os = process.platform;
if (!cpu || !["linux", "darwin"].includes(os)) throw new Error("This installer supports macOS/Linux arm64/x64. Install the official CLIs manually on other platforms.");
const target = resolve(".tools"), temp = await mkdtemp(join(tmpdir(), "doculizer-tools-"));
const headers: Record<string, string> = { "User-Agent": "doculizer-installer", Accept: "application/vnd.github+json" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
async function fetchFile(repo: string, version: string, name: string, out: string) {
  const meta = await fetch(`https://api.github.com/repos/${repo}/releases/tags/v${version}`, { headers });
  if (!meta.ok) throw new Error(`Cannot read ${repo} release: HTTP ${meta.status}`);
  const release = await meta.json() as { assets: { name: string; digest?: string; browser_download_url: string }[] };
  const asset = release.assets.find((a) => a.name === name);
  if (!asset || !asset.digest?.startsWith("sha256:")) throw new Error(`Missing SHA-256 digest for ${name}; refusing an unverified download`);
  const response = await fetch(asset.browser_download_url);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  if (digest !== asset.digest) throw new Error(`Checksum mismatch for ${name}`);
  await writeFile(out, bytes);
  console.log(`Verified ${name}`);
}
async function find(dir: string, name: string): Promise<string | undefined> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name === name) return path;
    if (entry.isDirectory()) { const found = await find(path, name); if (found) return found; }
  }
}
try {
  await mkdir(target, { recursive: true });
  for (const tool of ["typst", "wordcraft-cli"]) {
    const dir = join(temp, tool); await mkdir(dir);
    const file = tool === "typst" ? `typst-${cpu}-${os === "darwin" ? "apple-darwin" : "unknown-linux-musl"}.tar.xz`
      : os === "darwin" ? "wordcraft-cli-0.13.2-macos-universal.zip" : `wordcraft-0.13.2-linux-${cpu}.tar.gz`;
    const archive = join(dir, file);
    await fetchFile(tool === "typst" ? "typst/typst" : "storytold/wordcraft", tool === "typst" ? "0.15.1" : "0.13.2", file, archive);
    if (file.endsWith(".zip")) await run("unzip", ["-q", archive, "-d", dir], temp);
    else await run("tar", ["-xf", archive, "-C", dir], temp);
    const binary = await find(dir, tool);
    if (!binary) throw new Error(`No ${tool} binary in archive`);
    await copyFile(binary, join(target, tool)); await chmod(join(target, tool), 0o755);
    // Keep upstream license and asset notices alongside the private installation.
    const licenseDir = join(target, `${tool}-notices`); await mkdir(licenseDir, { recursive: true });
    async function notices(folder: string) {
      for (const e of await readdir(folder, { withFileTypes: true })) {
        if (e.isDirectory()) await notices(join(folder, e.name));
        else if (e.isFile() && /^(LICENSE|NOTICE|ATTRIBUTION|OFL)/.test(e.name)) await copyFile(join(folder, e.name), join(licenseDir, e.name));
      }
    }
    await notices(dir);
    console.log((await run(join(target, tool), ["--version"], target)).trim());
  }
  console.log("Set TYPST_BIN=./.tools/typst and WORDCRAFT_BIN=./.tools/wordcraft-cli in .env. Install Noto Sans and DejaVu Sans Mono fonts on the host too.");
} finally { await rm(temp, { recursive: true, force: true }); }
