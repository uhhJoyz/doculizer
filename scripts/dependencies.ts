// The third-party components a Doculizer plugin folder runs with: a Node runtime,
// Typst and its vetted packages, the WordCraft and VectorCraft CLIs, qpdf, the
// Visual C++ runtime Typst needs on Windows, the bundled fonts and the English OCR
// model. Release archives leave them out: the installers run this (bundled as
// scripts/install-dependencies.mjs) to download each from its publisher, and
// npm run package runs it to complete the build folder. Every download is verified
// by SHA-256 before use: the release assets of Node, Typst, WordCraft, VectorCraft
// and qpdf against the plugin's dependencies.txt, which the packager resolves for
// its target, everything else against the hashes pinned here and in src/fonts.ts.
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { unzipSync } from "fflate";
import { BUNDLED_FONTS, fontFile } from "../src/fonts.js";
import { run } from "../src/process.js";

export const NODE = "26.15.1", TYPST = "0.15.1", WORDCRAFT = "0.13.2", VECTORCRAFT = "0.26.0", QPDF = "12.4.3";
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

// Where the components go in a plugin folder: installing replaces these paths,
// and release archives leave them out.
export const DEPENDENCY_PATHS = ["runtime", "tools", "fonts", "typst-packages", "tessdata",
  ...["node", "typst", "wordcraft", "vectorcraft", "qpdf", "vcruntime", "typst-packages", "fonts", "tessdata"].map((name) => `notices/${name}`)];

// dependencies.txt pins one release asset per line: "<name> <sha256> <url>". The
// installers read its node line to fetch the runtime that runs this script.
export const LOCK_FILE = "dependencies.txt";
const LOCKED = ["node", "typst", "wordcraft", "vectorcraft", "qpdf"] as const;
export type Lock = Record<(typeof LOCKED)[number], { sha256: string; url: string }>;
export function formatLock(lock: Lock): string {
  return `# Release assets that Doculizer's installer downloads for this platform, each\n# verified by its SHA-256: name, SHA-256, URL. See scripts/install-dependencies.mjs.\n${LOCKED.map((name) => `${name} ${lock[name].sha256} ${lock[name].url}\n`).join("")}`;
}
export function parseLock(text: string): Lock {
  const lock: Partial<Lock> = {};
  for (const line of text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))) {
    const [name, sha256, url, ...rest] = line.split(/\s+/) as [string, string?, string?];
    if (!LOCKED.includes(name as never) || !/^[0-9a-f]{64}$/.test(sha256 ?? "") || !url?.startsWith("https://") || rest.length) throw new Error(`${LOCK_FILE} has a malformed line: ${line}`);
    lock[name as keyof Lock] = { sha256: sha256!, url };
  }
  const missing = LOCKED.filter((name) => !lock[name]);
  if (missing.length) throw new Error(`${LOCK_FILE} pins no ${missing.join(", ")}`);
  return lock as Lock;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
// Reuse a cached download only while it still matches its expected digest; retry
// network failures after a pause, never a checksum mismatch.
async function download(cache: string, url: string, expected: string, name = basename(new URL(url).pathname)): Promise<string> {
  const file = join(cache, name);
  try { if (sha256(await readFile(file)) === expected) return file; } catch { /* not cached */ }
  let bytes: Uint8Array | undefined;
  for (let attempt = 1; !bytes; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(900000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 3) throw new Error(`Download failed (${(error as Error).message}): ${url}`);
      await new Promise((resume) => setTimeout(resume, attempt * 5000));
    }
  }
  if (sha256(bytes) !== expected) throw new Error(`Checksum mismatch for ${url}; refusing to use it`);
  await mkdir(cache, { recursive: true });
  await writeFile(file, bytes);
  console.log(`Verified ${name}`);
  return file;
}
// tar unpacks the .tar.* archives; on Windows, the one Windows ships (another on PATH may not take drive letters).
const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
// Extract an archive into a fresh directory. Zip entries are filtered by name so
// large unrelated payloads (such as the WordCraft GUI) never reach the disk.
async function extract(archive: string, keep: (name: string) => boolean) {
  const dir = await mkdtemp(join(tmpdir(), "doculizer-dependency-"));
  if (archive.endsWith(".zip")) {
    const files = unzipSync(await readFile(archive), { filter: (f) => keep(basename(f.name)) });
    for (const [name, bytes] of Object.entries(files)) {
      const path = resolve(dir, name);
      if (!path.startsWith(dir + sep) || name.endsWith("/")) continue;
      await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes);
    }
  } else await run(tar, ["-xf", archive, "-C", dir], dir, 300000);
  return dir;
}
async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort((a, b) => a.split(/[/\\]/).length - b.split(/[/\\]/).length);
}

// Download, verify and install every component into the plugin folder root for
// target (<os>-<cpu>), keeping verified downloads in cache.
export async function installDependencies(root: string, target: string, cache: string) {
  const [os, arch] = target.split("-") as [string, string];
  const exe = os === "win32" ? ".exe" : "";
  const lock = parseLock(await readFile(join(root, LOCK_FILE), "utf8"));
  const locked = (name: keyof Lock) => download(cache, lock[name].url, lock[name].sha256);
  for (const path of DEPENDENCY_PATHS) await rm(join(root, path), { recursive: true, force: true });

  // Install the shallowest matching binary and the upstream license notices.
  async function install(archive: string, binary: string, noticeDir: string, notices: (path: string, root: string) => boolean) {
    const isNotice = (name: string) => /^(LICENSE|NOTICE|ATTRIBUTION|OFL)/.test(name);
    const dir = await extract(archive, (name) => name === binary || isNotice(name));
    try {
      const all = await files(dir), found = all.find((path) => basename(path) === binary);
      if (!found) throw new Error(`No ${binary} in ${basename(archive)}`);
      const destination = join(root, binary === `node${exe}` ? "runtime" : "tools", binary);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(found, destination); await chmod(destination, 0o755);
      await mkdir(join(root, "notices", noticeDir), { recursive: true });
      for (const path of all) if (isNotice(basename(path)) && notices(path, dir)) await copyFile(path, join(root, "notices", noticeDir, basename(path)));
      return destination;
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  // Node archives contain npm's own license files; keep only the top-level one.
  const node = await install(await locked("node"), `node${exe}`, "node", (path, dir) => dirname(dirname(path)) === dir);
  const typst = await install(await locked("typst"), `typst${exe}`, "typst", () => true);
  const wordcraft = await install(await locked("wordcraft"), `wordcraft-cli${exe}`, "wordcraft", () => true);
  const vectorcraft = await install(await locked("vectorcraft"), `vectorcraft-cli${exe}`, "vectorcraft", () => true);
  // qpdf: the executable with the shared libraries beside it as its release lays
  // them out (bin/ and lib/, found through its runpath; on Windows the DLLs sit in
  // bin/), in tools/qpdf/. Zip entries that are symbolic links (libqpdf.so.30 ->
  // libqpdf.so.30.4.3) are installed as the file they point to, under the link's name.
  const qpdfName = basename(new URL(lock.qpdf.url).pathname);
  const qpdfFiles = unzipSync(await readFile(await locked("qpdf")), { filter: (f) => /(^|\/)(bin\/(qpdf|qpdf\.exe|[^/]+\.dll)|lib\/[^/]+\.(so(\.\d+)*|dylib))$/i.test(f.name) });
  const qpdfTree = new Map(Object.entries(qpdfFiles).map(([name, bytes]) => [/(bin|lib)\/[^/]+$/.exec(name)![0], bytes]));
  for (const [path, bytes] of [...qpdfTree]) {
    const linked = `${dirname(path)}/${Buffer.from(bytes).toString("latin1")}`;
    if (bytes.length < 256 && path !== linked && qpdfTree.has(linked)) { qpdfTree.set(path, qpdfTree.get(linked)!); qpdfTree.delete(linked); }
  }
  if (!qpdfTree.has(`bin/qpdf${exe}`)) throw new Error(`No qpdf${exe} in ${qpdfName}`);
  for (const [path, bytes] of qpdfTree) {
    const destination = join(root, "tools", "qpdf", path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes); await chmod(destination, 0o755);
  }
  const qpdf = join(root, "tools", "qpdf", "bin", `qpdf${exe}`);
  await mkdir(join(root, "notices", "qpdf"), { recursive: true });
  for (const [name, digest] of Object.entries(QPDF_NOTICES)) await copyFile(await download(cache, `${QPDF_BASE}/${name}`, digest, `qpdf-${QPDF}-${name}`), join(root, "notices", "qpdf", name));
  await writeFile(join(root, "notices", "qpdf", "README.txt"), `tools/qpdf/ holds qpdf ${QPDF} (Apache-2.0; see LICENSE.txt and NOTICE.md) from the official release asset ${qpdfName} (github.com/qpdf/qpdf), verified by its GitHub SHA-256 digest and unmodified.\n${os === "linux" ? "Its lib/ folder also holds the shared libraries the qpdf project ships in that zip (built on Ubuntu LTS): GnuTLS (LGPL-2.1-or-later), Nettle and Hogweed (LGPL-3.0-or-later or GPL-2.0-or-later), p11-kit (BSD-3-Clause), libtasn1 (LGPL-2.1-or-later), libidn2 and libunistring (LGPL-3.0-or-later or GPL-2.0-or-later), libffi (MIT) and libjpeg-turbo (IJG and BSD-3-Clause). They are separate, unmodified shared libraries that can be replaced; their sources are Ubuntu's packages of the same names.\n" : os === "win32" ? "Its bin/ folder also holds the Microsoft Visual C++ runtime DLLs the qpdf project ships with its MSVC build (Microsoft Distributable Code, deployed app-locally for qpdf.exe).\n" : "The macOS build links jpeg and OpenSSL statically, as the qpdf project builds it.\n"}`);
  if (os === "win32") {
    const [name, digest] = PYTHON_EMBED[arch]!;
    const dir = await extract(await download(cache, `https://www.python.org/ftp/python/${PYTHON}/${name}`, digest), (file) => file === "vcruntime140.dll" || file === "LICENSE.txt");
    try {
      await copyFile(join(dir, "vcruntime140.dll"), join(root, "tools", "vcruntime140.dll"));
      await mkdir(join(root, "notices", "vcruntime"), { recursive: true });
      await copyFile(join(dir, "LICENSE.txt"), join(root, "notices", "vcruntime", "python-LICENSE.txt"));
      await writeFile(join(root, "notices", "vcruntime", "README.txt"), `tools/vcruntime140.dll is Microsoft Distributable Code (Visual C++ runtime), deployed app-locally for typst.exe.\nCopied unmodified from Python ${PYTHON}'s Windows embeddable package (${name}); see python-LICENSE.txt for the redistribution terms it carries.\n`);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  const packageRoot = join(root, "typst-packages", "doculizer");
  for (const [name, [version, digest]] of Object.entries(TYPST_PACKAGES)) {
    const dir = join(packageRoot, name, version);
    await mkdir(dir, { recursive: true });
    await run(tar, ["-xzf", await download(cache, `https://packages.typst.org/preview/${name}-${version}.tar.gz`, digest), "-C", dir], dir, 300000);
    await mkdir(join(root, "notices", "typst-packages", name), { recursive: true });
    await copyFile(join(dir, "LICENSE"), join(root, "notices", "typst-packages", name, "LICENSE"));
  }
  for (const file of (await files(packageRoot)).filter((f) => f.endsWith(".typ"))) {
    const source = await readFile(file, "utf8");
    const redirected = source.replace(/"@preview\/([a-z0-9-]+):([0-9.]+)"/g, (spec, name: string, version: string) => TYPST_PACKAGES[name]?.[0] === version ? `"@doculizer/${name}:${version}"` : spec);
    if (/^[^/]*import\s+"@preview\//m.test(redirected)) throw new Error(`${file} imports a Typst package that is not bundled`);
    if (redirected !== source) await writeFile(file, redirected);
  }
  await writeFile(join(root, "notices", "typst-packages", "README.txt"), `${Object.entries(TYPST_PACKAGES).map(([name, [version]]) => `${name} ${version}`).join(" and ")} come from Typst Universe (packages.typst.org), verified by SHA-256, under the MIT licenses in this folder.\nThey are installed in typst-packages/doculizer/ unmodified except that imports of each other's @preview names are rewritten to @doculizer, so they resolve to the bundled copies.\nhy-dro-gen's assets/hypher.wasm is built from typst/hypher (MIT or Apache-2.0) with its TeX hyphenation patterns, which keep their own licenses: https://github.com/typst/hypher\n`);

  // The bundled fonts (src/fonts.ts): every face in fonts/ under its own file
  // name, each family's license in notices/fonts/<family>/. Families download in parallel.
  const faces = BUNDLED_FONTS.flatMap((font) => Object.values(font.faces).map(([path]) => fontFile(path)));
  if (new Set(faces).size !== faces.length) throw new Error("Two bundled fonts share a file name");
  await mkdir(join(root, "fonts"), { recursive: true });
  await Promise.all(BUNDLED_FONTS.map(async (font) => {
    for (const [path, digest] of Object.values(font.faces)) await copyFile(await download(cache, `${font.source}/${path}`, digest), join(root, "fonts", fontFile(path)));
    const [license, digest] = font.license;
    await mkdir(join(root, "notices", "fonts", font.family), { recursive: true });
    await copyFile(await download(cache, `${font.source}/${license}`, digest, `${font.family}-${fontFile(license)}`), join(root, "notices", "fonts", font.family, fontFile(license)));
  }));
  await writeFile(join(root, "notices", "fonts", "README.txt"), `fonts/ holds ${BUNDLED_FONTS.map((f) => f.family).join(", ")}: static TrueType fonts under the SIL Open Font License 1.1 (each family's license, with its copyright and Reserved Font Names, is in its folder here), from their official repositories at pinned commits, verified by SHA-256 and unmodified.\nEditable Word files Doculizer exports embed the faces they use, unmodified apart from the obfuscation Office Open XML specifies for embedded fonts.\n`);

  // The English OCR model, read by the tesseract.js worker from tessdata/.
  await mkdir(join(root, "tessdata"), { recursive: true });
  await copyFile(await download(cache, `${TESSDATA_BASE}/${TESSDATA["eng.traineddata.gz"]![0]}`, TESSDATA["eng.traineddata.gz"]![1]), join(root, "tessdata", "eng.traineddata.gz"));
  await mkdir(join(root, "notices", "tessdata"), { recursive: true });
  await copyFile(await download(cache, `${TESSDATA_BASE}/${TESSDATA["tessdata-LICENSE"]![0]}`, TESSDATA["tessdata-LICENSE"]![1], "tessdata-LICENSE"), join(root, "notices", "tessdata", "LICENSE"));
  await writeFile(join(root, "notices", "tessdata", "README.txt"), `tessdata/eng.traineddata.gz is the English model tesseract.js uses by default (Tessdata Best, integerized, LSTM only) from github.com/naptha/tessdata at a pinned commit (Apache-2.0, LICENSE), verified by SHA-256 and unmodified.\n`);

  // Fail rather than install a renderer that cannot run on this computer.
  if (target === `${process.platform}-${process.arch}`) for (const tool of [node, typst, wordcraft, vectorcraft, qpdf]) console.log(`${basename(tool)}: ${(await run(tool, ["--version"], root)).trim().split("\n")[0]}`);
}
