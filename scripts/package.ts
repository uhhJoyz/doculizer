// Build a self-contained desktop plugin for one OS/CPU: the bundled MCP server,
// a Node runtime, Typst and its vetted packages, the WordCraft CLI, qpdf, pdf.js's
// data files, tesseract.js's OCR core and English data, and the bundled fonts.
// Every download is verified by SHA-256 before use and cached under .cache/downloads.
//
//   npm run package -- [win32-x64|win32-arm64|linux-x64|linux-arm64|darwin-arm64|darwin-x64]
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { unzipSync } from "fflate";
import { BUNDLED_FONTS, fontFile } from "../src/fonts.js";
import { run } from "../src/process.js";

const NODE = "26.15.1", TYPST = "0.15.1", WORDCRAFT = "0.13.2", VECTORCRAFT = "0.26.0", QPDF = "12.4.3";
// qpdf's license and notice files from its release commit, pinned by hash (its binary zips carry none).
const QPDF_BASE = "https://raw.githubusercontent.com/qpdf/qpdf/ef1d5e746fff340928cbc8ee4dffe82074abbbc7";
const QPDF_NOTICES: Record<string, string> = {
  "LICENSE.txt": "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
  "NOTICE.md": "b207f65a9e5491195ded63b2941199b19a4d30148871f2742c88eae7bfc513a6",
};
// English OCR data: tesseract.js's default (Tessdata Best, integerized, LSTM only)
// from its tessdata repository, pinned by commit and hash.
const TESSDATA_BASE = "https://raw.githubusercontent.com/naptha/tessdata/806cd9adc8c6e8abc11c782db1818c990576bebc";
const TESSDATA: Record<string, [path: string, sha256: string]> = {
  "eng.traineddata.gz": ["4.0.0_best_int/eng.traineddata.gz", "45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91"],
  "tessdata-LICENSE": ["LICENSE", "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"],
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
async function download(url: string, expected: string, name = basename(new URL(url).pathname)): Promise<string> {
  const file = join(cache, name);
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
// qpdf: the executable with the shared libraries beside it as its release lays
// them out (bin/ and lib/, found through its runpath; on Windows the DLLs sit in
// bin/), in tools/qpdf/. Zip entries that are symbolic links (libqpdf.so.30 ->
// libqpdf.so.30.4.3) are installed as the file they point to, under the link's name.
const qpdfName = os === "win32" ? `qpdf-${QPDF}-${arch === "x64" ? "msvc64" : "msvc-arm64"}.zip` : `qpdf-${QPDF}-bin-${os === "darwin" ? `macos-${arch === "x64" ? "x86_64" : "arm64"}` : `linux-${cpu}`}.zip`;
const qpdfFiles = unzipSync(await readFile(await githubAsset("qpdf/qpdf", `v${QPDF}`, qpdfName)), { filter: (f) => /(^|\/)(bin\/(qpdf|qpdf\.exe|[^/]+\.dll)|lib\/[^/]+\.(so(\.\d+)*|dylib))$/i.test(f.name) });
const qpdfTree = new Map(Object.entries(qpdfFiles).map(([name, bytes]) => [/(bin|lib)\/[^/]+$/.exec(name)![0], bytes]));
for (const [path, bytes] of [...qpdfTree]) {
  const target = `${dirname(path)}/${Buffer.from(bytes).toString("latin1")}`;
  if (bytes.length < 256 && path !== target && qpdfTree.has(target)) { qpdfTree.set(path, qpdfTree.get(target)!); qpdfTree.delete(target); }
}
if (!qpdfTree.has(`bin/qpdf${exe}`)) throw new Error(`No qpdf${exe} in ${qpdfName}`);
for (const [path, bytes] of qpdfTree) {
  const destination = join(out, "tools", "qpdf", path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, bytes); await chmod(destination, 0o755);
}
const qpdf = join(out, "tools", "qpdf", "bin", `qpdf${exe}`);
await mkdir(join(out, "notices", "qpdf"), { recursive: true });
for (const [name, digest] of Object.entries(QPDF_NOTICES)) await copyFile(await download(`${QPDF_BASE}/${name}`, digest, `qpdf-${QPDF}-${name}`), join(out, "notices", "qpdf", name));
await writeFile(join(out, "notices", "qpdf", "README.txt"), `tools/qpdf/ holds qpdf ${QPDF} (Apache-2.0; see LICENSE.txt and NOTICE.md) from the official release asset ${qpdfName} (github.com/qpdf/qpdf), verified by its GitHub SHA-256 digest and unmodified.\n${os === "linux" ? "Its lib/ folder also holds the shared libraries the qpdf project ships in that zip (built on Ubuntu LTS): GnuTLS (LGPL-2.1-or-later), Nettle and Hogweed (LGPL-3.0-or-later or GPL-2.0-or-later), p11-kit (BSD-3-Clause), libtasn1 (LGPL-2.1-or-later), libidn2 and libunistring (LGPL-3.0-or-later or GPL-2.0-or-later), libffi (MIT) and libjpeg-turbo (IJG and BSD-3-Clause). They are separate, unmodified shared libraries that can be replaced; their sources are Ubuntu's packages of the same names.\n" : os === "win32" ? "Its bin/ folder also holds the Microsoft Visual C++ runtime DLLs the qpdf project ships with its MSVC build (Microsoft Distributable Code, deployed app-locally for qpdf.exe).\n" : "The macOS build links jpeg and OpenSSL statically, as the qpdf project builds it.\n"}`);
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

// The bundled fonts (src/fonts.ts): every face in fonts/ under its own file
// name, each family's license in notices/fonts/<family>/.
await mkdir(join(out, "fonts"), { recursive: true });
for (const font of BUNDLED_FONTS) {
  for (const [path, digest] of Object.values(font.faces)) {
    const destination = join(out, "fonts", fontFile(path));
    if (await stat(destination).catch(() => null)) throw new Error(`Two bundled fonts share the file name ${fontFile(path)}`);
    await copyFile(await download(`${font.source}/${path}`, digest), destination);
  }
  const [license, digest] = font.license;
  await mkdir(join(out, "notices", "fonts", font.family), { recursive: true });
  await copyFile(await download(`${font.source}/${license}`, digest, `${font.family}-${fontFile(license)}`), join(out, "notices", "fonts", font.family, fontFile(license)));
}
await writeFile(join(out, "notices", "fonts", "README.txt"), `fonts/ holds ${BUNDLED_FONTS.map((f) => f.family).join(", ")}: static TrueType fonts under the SIL Open Font License 1.1 (each family's license, with its copyright and Reserved Font Names, is in its folder here), from their official repositories at pinned commits, verified by SHA-256 and unmodified.\nEditable Word files Doculizer exports embed the faces they use, unmodified apart from the obfuscation Office Open XML specifies for embedded fonts.\n`);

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
// package-lock.json, and the pinned English data, in tesseract/.
const tesseractCore = resolve("node_modules", "tesseract.js-core");
await mkdir(join(out, "tesseract"), { recursive: true });
for (const variant of ["lstm", "simd-lstm", "relaxedsimd-lstm"]) for (const extension of [".js", ".wasm"]) await copyFile(join(tesseractCore, `tesseract-core-${variant}${extension}`), join(out, "tesseract", `tesseract-core-${variant}${extension}`));
// The cores are CommonJS: say so, or a package.json above the plugin folder with "type": "module" makes Node load them as empty ES modules.
await writeFile(join(out, "tesseract", "package.json"), `${JSON.stringify({ type: "commonjs" })}\n`);
await copyFile(await download(`${TESSDATA_BASE}/${TESSDATA["eng.traineddata.gz"]![0]}`, TESSDATA["eng.traineddata.gz"]![1]), join(out, "tesseract", "eng.traineddata.gz"));
await mkdir(join(out, "notices", "tesseract"), { recursive: true });
await copyFile(join(tesseractCore, "LICENSE"), join(out, "notices", "tesseract", "tesseract.js-core-LICENSE"));
await copyFile(await download(`${TESSDATA_BASE}/${TESSDATA["tessdata-LICENSE"]![0]}`, TESSDATA["tessdata-LICENSE"]![1], "tessdata-LICENSE"), join(out, "notices", "tesseract", "tessdata-LICENSE"));
await writeFile(join(out, "notices", "tesseract", "README.txt"), `tesseract/ holds tesseract.js-core's LSTM wasm builds of the Tesseract OCR engine (Apache-2.0, tesseract.js-core-LICENSE; it includes Leptonica and other libraries under their own permissive licenses) and eng.traineddata.gz, the English model tesseract.js uses by default (Tessdata Best, integerized, from github.com/naptha/tessdata at a pinned commit, Apache-2.0, tessdata-LICENSE), verified by SHA-256.\nThe tesseract.js worker that runs them is bundled into server/ocr-worker.mjs; its license is in server-dependencies.md.\n`);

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
if (target === `${process.platform}-${process.arch}`) for (const tool of [typst, wordcraft, vectorcraft, qpdf]) console.log((await run(tool, ["--version"], out)).trim().split("\n")[0]);
await build({ entryPoints: ["scripts/smoke.ts"], outfile: resolve("build", "smoke.mjs"), bundle: true, platform: "node", format: "esm", target: "node22", banner: { js: "import { createRequire as createRequireForBundle } from 'node:module'; const require = createRequireForBundle(import.meta.url);" }, logLevel: "warning" });
console.log(`Plugin: ${out}\nSmoke test: ${resolve("build", "smoke.mjs")} (run with the bundled runtime: <plugin>/runtime/node${exe} build/smoke.mjs <plugin>)`);
