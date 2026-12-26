// Build Doculizer's plugin folder for one OS/CPU: the bundled MCP servers, skills
// and Codex manifest, pdf.js's data files and tesseract.js's OCR core (both from
// npm, verified by package-lock.json), and dependencies.txt, which pins the
// release assets of the third-party components for this target by the SHA-256
// their publishers list; then install those components (scripts/dependencies.ts)
// the way the installers do, so the folder is complete. Release archives leave
// the components out (npm run release); verified downloads are cached under
// .cache/downloads.
//
//   npm run package -- [win32-x64|win32-arm64|linux-x64|linux-arm64|darwin-arm64|darwin-x64]
import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { LOCK_FILE, NODE, QPDF, TYPST, VECTORCRAFT, WORDCRAFT, formatLock, installDependencies, type Lock } from "./dependencies.js";

const target = process.argv[2] ?? `${process.platform}-${process.arch}`;
const [os, arch] = target.split("-") as [string, string];
if (!["win32", "linux", "darwin"].includes(os) || !["x64", "arm64"].includes(arch)) throw new Error(`Unsupported target ${target}`);
const exe = os === "win32" ? ".exe" : "", cpu = arch === "x64" ? "x86_64" : "aarch64";
const out = resolve("build", `doculizer-${target}`);

// A release asset with the SHA-256 GitHub lists for it.
async function githubAsset(repo: string, tag: string, name: string) {
  const headers: Record<string, string> = { "User-Agent": "doculizer-package", Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, { headers });
  if (!response.ok) throw new Error(`Cannot read ${repo} ${tag}: HTTP ${response.status}`);
  const asset = (await response.json() as { assets: { name: string; digest?: string; browser_download_url: string }[] }).assets.find((a) => a.name === name);
  if (!asset?.digest?.startsWith("sha256:")) throw new Error(`No SHA-256 digest published for ${name}; refusing an unverified download`);
  return { url: asset.browser_download_url, sha256: asset.digest.slice("sha256:".length) };
}
async function nodeAsset(name: string) {
  const base = `https://nodejs.org/dist/v${NODE}`;
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const digest = sums.split("\n").find((line) => line.endsWith(`  ${name}`))?.split(" ")[0];
  if (!digest) throw new Error(`No published checksum for ${name}`);
  return { url: `${base}/${name}`, sha256: digest };
}

// Resolved before the build folder is emptied, so a failed lookup (a GitHub API
// rate limit) leaves the previous build in place.
const lock: Lock = {
  node: await nodeAsset(os === "win32" ? `node-v${NODE}-win-${arch}.zip` : os === "darwin" ? `node-v${NODE}-darwin-${arch}.tar.gz` : `node-v${NODE}-linux-${arch}.tar.xz`),
  typst: await githubAsset("typst/typst", `v${TYPST}`, `typst-${cpu}-${os === "win32" ? "pc-windows-msvc.zip" : os === "darwin" ? "apple-darwin.tar.xz" : "unknown-linux-musl.tar.xz"}`),
  wordcraft: await githubAsset("storytold/wordcraft", `v${WORDCRAFT}`, os === "win32" ? `wordcraft-${WORDCRAFT}-windows-${arch}-portable.zip` : os === "darwin" ? `wordcraft-cli-${WORDCRAFT}-macos-universal.zip` : `wordcraft-${WORDCRAFT}-linux-${cpu}.tar.gz`),
  vectorcraft: await githubAsset("storytold/vectorcraft", `v${VECTORCRAFT}`, os === "win32" ? `vectorcraft-${VECTORCRAFT}-windows-${arch}-portable.zip` : os === "darwin" ? `vectorcraft-cli-${VECTORCRAFT}-macos-universal.zip` : `vectorcraft-${VECTORCRAFT}-linux-${cpu}.tar.gz`),
  qpdf: await githubAsset("qpdf/qpdf", `v${QPDF}`, os === "win32" ? `qpdf-${QPDF}-${arch === "x64" ? "msvc64" : "msvc-arm64"}.zip` : `qpdf-${QPDF}-bin-${os === "darwin" ? `macos-${arch === "x64" ? "x86_64" : "arm64"}` : `linux-${cpu}`}.zip`),
};
await rm(out, { recursive: true, force: true });
await mkdir(join(out, "notices"), { recursive: true });

// Self-contained server files; record the licenses of every bundled package.
const bundle = await build({
  entryPoints: { index: "src/index.ts", vectorcraft: "src/vectorcraft.ts", "ocr-worker": "src/ocr-worker.ts" }, outdir: join(out, "server"), outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", target: "node22",
  // CommonJS dependencies (tesseract.js among them) expect require and __dirname.
  banner: { js: "import { createRequire as createRequireForBundle } from 'node:module'; import { fileURLToPath as fileURLToPathForBundle } from 'node:url'; const require = createRequireForBundle(import.meta.url); const __bundleFilename = fileURLToPathForBundle(import.meta.url); const __bundleDirname = fileURLToPathForBundle(new URL('.', import.meta.url));" },
  define: { __dirname: "__bundleDirname", __filename: "__bundleFilename" },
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
await copyFile("LICENSE", join(out, "LICENSE"));
// pdf.js (bundled into the server) reads its standard fonts, CMaps, CMYK color
// profile and image decoders (wasm) from files at run time: pdfjs/ holds them,
// from the npm package verified by package-lock.json, each folder with its license.
const pdfjsData = resolve("node_modules", "pdfjs-dist");
for (const dir of ["standard_fonts", "cmaps", "iccs", "wasm"]) {
  await cp(join(pdfjsData, dir), join(out, "pdfjs", dir), { recursive: true });
  await mkdir(join(out, "notices", "pdfjs", dir), { recursive: true });
  for (const name of (await readdir(join(pdfjsData, dir))).filter((f) => /^LICEN[CS]E/i.test(f))) await copyFile(join(pdfjsData, dir, name), join(out, "notices", "pdfjs", dir, name));
}

// OCR: tesseract.js's wasm cores (the LSTM-only builds, with and without SIMD;
// the worker picks one for the CPU) from its npm package, verified by
// package-lock.json, in tesseract/; the English model is a dependency (tessdata/).
const tesseractCore = resolve("node_modules", "tesseract.js-core");
await mkdir(join(out, "tesseract"), { recursive: true });
for (const variant of ["lstm", "simd-lstm", "relaxedsimd-lstm"]) for (const extension of [".js", ".wasm"]) await copyFile(join(tesseractCore, `tesseract-core-${variant}${extension}`), join(out, "tesseract", `tesseract-core-${variant}${extension}`));
// The cores are CommonJS: say so, or a package.json above the plugin folder with "type": "module" makes Node load them as empty ES modules.
await writeFile(join(out, "tesseract", "package.json"), `${JSON.stringify({ type: "commonjs" })}\n`);
await mkdir(join(out, "notices", "tesseract"), { recursive: true });
await copyFile(join(tesseractCore, "LICENSE"), join(out, "notices", "tesseract", "tesseract.js-core-LICENSE"));
await writeFile(join(out, "notices", "tesseract", "README.txt"), `tesseract/ holds tesseract.js-core's LSTM wasm builds of the Tesseract OCR engine (Apache-2.0, tesseract.js-core-LICENSE; it includes Leptonica and other libraries under their own permissive licenses).\nThe tesseract.js worker that runs them is bundled into server/ocr-worker.mjs; its license is in server-dependencies.md. The English model it reads is in tessdata/ (see notices/tessdata/).\n`);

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

// The installers' dependency step and its pins; then the components themselves.
// installDependencies runs each program once when the target is this machine.
await build({ entryPoints: ["scripts/install-dependencies.ts"], outfile: join(out, "scripts", "install-dependencies.mjs"), bundle: true, platform: "node", format: "esm", target: "node22", legalComments: "none", logLevel: "warning" });
await writeFile(join(out, LOCK_FILE), formatLock(lock));
await installDependencies(out, target, resolve(".cache/downloads"));
await build({ entryPoints: ["scripts/smoke.ts"], outfile: resolve("build", "smoke.mjs"), bundle: true, platform: "node", format: "esm", target: "node22", banner: { js: "import { createRequire as createRequireForBundle } from 'node:module'; const require = createRequireForBundle(import.meta.url);" }, logLevel: "warning" });
console.log(`Plugin: ${out}\nSmoke test: ${resolve("build", "smoke.mjs")} (run with the bundled runtime: <plugin>/runtime/node${exe} build/smoke.mjs <plugin>)`);
