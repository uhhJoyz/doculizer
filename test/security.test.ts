import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { config } from "../src/config.js";
import { Store } from "../src/store.js";
import { DocumentService, fileStem, imageType } from "../src/service.js";
import { Gate, run } from "../src/process.js";
import { withSecrets } from "../src/files.js";
import { passwordSchema } from "../src/qpdf.js";
import { sample, testConfig } from "./helpers.js";

test("local config uses stable per-user folders, bundled tools and fonts when present, and bounded limits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "doculizer-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plain = config({}, root, "linux");
  assert.equal(plain.typst, "typst"); assert.equal(plain.wordcraft, "wordcraft-cli"); assert.deepEqual(plain.fontPaths, []); assert.equal(plain.typstPackages, null);
  assert.equal(plain.dataDir, join(homedir(), ".local", "share", "doculizer"));
  assert.equal(plain.outputDir, join(homedir(), "Documents", "Doculizer"));
  assert.equal(plain.ttlMs, 168 * 3600000);
  assert.equal(plain.imageDir, join(plain.dataDir, "images")); assert.equal(plain.vectorcraft, "vectorcraft-cli");
  assert.equal(plain.pdfjsData, join(root, "node_modules", "pdfjs-dist"), "from source, pdf.js data comes from its npm package");
  assert.equal(config({ XDG_DATA_HOME: "/xdg" }, root, "linux").dataDir, resolve("/xdg/doculizer"));
  assert.equal(config({ LOCALAPPDATA: "/local-app-data" }, root, "win32").dataDir, resolve("/local-app-data/Doculizer"));
  assert.equal(config({}, root, "darwin").dataDir, join(homedir(), "Library", "Application Support", "Doculizer"));
  const custom = config({ DATA_DIR: "./data-here", DOCULIZER_OUTPUT_DIR: "./saved-here" }, root, "linux");
  assert.equal(custom.dataDir, resolve("data-here")); assert.equal(custom.outputDir, resolve("saved-here"));

  await mkdir(join(root, "tools")); await mkdir(join(root, "fonts")); await mkdir(join(root, "typst-packages")); await mkdir(join(root, "pdfjs"));
  for (const tool of ["typst.exe", "wordcraft-cli.exe", "vectorcraft-cli.exe"]) await writeFile(join(root, "tools", tool), "");
  const bundled = config({}, root, "win32");
  assert.equal(bundled.typst, join(root, "tools", "typst.exe")); assert.equal(bundled.wordcraft, join(root, "tools", "wordcraft-cli.exe"));
  assert.deepEqual(bundled.fontPaths, [join(root, "fonts")]); assert.equal(bundled.typstPackages, join(root, "typst-packages")); assert.equal(bundled.pdfjsData, join(root, "pdfjs"));
  assert.equal(config({ DOCULIZER_TYPST_PACKAGES: "./vetted" }, root, "linux").typstPackages, resolve("vetted"));
  assert.equal(bundled.vectorcraft, join(root, "tools", "vectorcraft-cli.exe"));
  assert.equal(config({}, root, "linux").typst, "typst", "a Windows binary is not used on another platform");
  assert.equal(config({ TYPST_BIN: "./elsewhere/typst" }, root, "win32").typst, resolve("elsewhere/typst"));
  assert.equal(config({ TYPST_BIN: "typst-nightly" }, root, "win32").typst, "typst-nightly");
  // qpdf keeps its libraries beside bin/, in a folder of its own; OCR data only from the package or DOCULIZER_TESSDATA.
  assert.equal(plain.qpdf, "qpdf"); assert.equal(plain.ocr.data, null);
  assert.deepEqual(plain.ocr, { worker: join(root, "src", "ocr-worker.ts"), core: join(root, "node_modules", "tesseract.js-core"), data: null }, "from source: the worker's TypeScript and the npm core");
  await mkdir(join(root, "tools", "qpdf", "bin"), { recursive: true }); await writeFile(join(root, "tools", "qpdf", "bin", "qpdf.exe"), "");
  await mkdir(join(root, "server")); await writeFile(join(root, "server", "ocr-worker.mjs"), "");
  await mkdir(join(root, "tesseract")); await mkdir(join(root, "tessdata")); await writeFile(join(root, "tessdata", "eng.traineddata.gz"), "");
  const packaged = config({}, root, "win32");
  assert.equal(packaged.qpdf, join(root, "tools", "qpdf", "bin", "qpdf.exe"));
  assert.deepEqual(packaged.ocr, { worker: join(root, "server", "ocr-worker.mjs"), core: join(root, "tesseract"), data: join(root, "tessdata") });
  assert.equal(config({ QPDF_BIN: "./my/qpdf" }, root, "win32").qpdf, resolve("my/qpdf"));
  assert.equal(config({ DOCULIZER_TESSDATA: "./tessdata" }, root, "linux").ocr.data, resolve("tessdata"));
  assert.throws(() => config({ RENDER_DPI: "1000" }, root), /RENDER_DPI/);
  assert.throws(() => config({ DOCUMENT_TTL_HOURS: "0" }, root), /DOCUMENT_TTL_HOURS/);
});
test("document capabilities prevent cross-document access and expire", async () => {
  const cfg = await testConfig(), store = new Store(cfg);
  try {
    await store.init();
    const { record, documentKey } = await store.create(sample()); record.pages = 1; await store.save(record);
    assert.equal((await store.authorize(documentKey)).id, record.id);
    await assert.rejects(store.authorize(documentKey.slice(0, -1) + (documentKey.endsWith("0") ? "1" : "0")));
    await assert.rejects(store.authorize(`../${documentKey}`));
    record.expiresAt = Date.now() - 1; await store.save(record);
    await assert.rejects(store.authorize(documentKey));
    await store.cleanup(); await assert.rejects(store.read(record.id));
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});
test("saved files get portable names, never overwrite, and require the requested export", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  try {
    await service.init();
    const { record, documentKey } = await service.store.create({ ...sample(), title: 'Q3: "Budget" / Plan?.' }), dir = service.store.dir(record.id);
    record.pages = 1; await service.store.save(record);
    for (const file of ["document.pdf", "document.typ", "document.json", "document-editable.docx"]) await writeFile(join(dir, file), `content of ${file}`);
    await assert.rejects(service.saveFiles(documentKey, ["pdf", "docx_editable"]), /no editable Word export yet.*nothing was saved/);
    await assert.rejects(readdir(cfg.outputDir), { code: "ENOENT" });
    await assert.rejects(service.saveFiles(documentKey, ["pdf"], "relative/folder"), /absolute/);
    record.exports.editable = { mode: "editable", file: "document-editable.docx", warnings: [], page_count: 1, verification: "" }; await service.store.save(record);
    await assert.rejects(service.saveFiles(documentKey, ["docx_editable"]), /made by an earlier version of Doculizer.*export_docx.*nothing was saved/, "an editable export without bookmarks is made again first");
    record.exports.editable.bookmarks = true; await service.store.save(record);
    const { saved: first } = await service.saveFiles(documentKey, ["pdf", "docx_editable", "typst", "spec", "pdf"]);
    assert.deepEqual(first.map(({ file, path }) => [file, path]), [
      ["pdf", join(cfg.outputDir, "Q3 Budget Plan.pdf")], ["docx_editable", join(cfg.outputDir, "Q3 Budget Plan (editable).docx")],
      ["typst", join(cfg.outputDir, "Q3 Budget Plan.typ")], ["spec", join(cfg.outputDir, "Q3 Budget Plan (spec).json")],
    ]);
    assert.equal(await readFile(first[0]!.path, "utf8"), "content of document.pdf");
    await writeFile(join(cfg.outputDir, "Q3 Budget Plan (2).pdf"), "the user's own file");
    const other = join(cfg.dataDir, "Elsewhere"), { saved: second } = await service.saveFiles(documentKey, ["pdf"]), { saved: third } = await service.saveFiles(documentKey, ["pdf"], other);
    assert.equal(second[0]!.path, join(cfg.outputDir, "Q3 Budget Plan (3).pdf"));
    assert.equal(await readFile(join(cfg.outputDir, "Q3 Budget Plan (2).pdf"), "utf8"), "the user's own file");
    assert.equal(third[0]!.path, join(other, "Q3 Budget Plan.pdf"));
    assert.deepEqual((await service.store.authorize(documentKey)).exports.editable?.file, "document-editable.docx");
    assert.deepEqual(service.view(record, documentKey).saveable_files, ["pdf", "docx_editable", "typst", "spec"]);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});
test("image files are read by absolute path, identified by content, and size-limited before any design work", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), dir = cfg.dataDir;
  service.availableFonts = async () => { throw new Error("images are checked before rendering"); };
  try {
    const design = (path: string) => service.design({ ...sample(), blocks: [{ type: "image", path, alt: "Picture" }] });
    await writeFile(join(dir, "notes.png"), "just text with a .png name");
    await writeFile(join(dir, "huge.png"), ""); await truncate(join(dir, "huge.png"), 21 * 1024 * 1024);
    await assert.rejects(design("relative/logo.png"), /must be absolute/);
    await assert.rejects(design(join(dir, "missing.png")), /Cannot read image .*ENOENT/);
    await assert.rejects(design(dir), /not a file/);
    await assert.rejects(design(join(dir, "notes.png")), /Not a PNG, JPEG or SVG/);
    await assert.rejects(design(join(dir, "huge.png")), /larger than 20 MB/);
    const wrapped = { ...sample(), blocks: [{ type: "image", path: join(dir, "notes.png"), alt: "Picture", width_pct: 40, wrap: "left" }, { type: "paragraph", text: "Beside it" }] };
    await assert.rejects(new DocumentService({ ...cfg, typstPackages: null }).design(wrapped), /Text wrap needs the Typst packages bundled with the plugin/);
    assert.deepEqual((await readdir(dir)).sort(), ["huge.png", "notes.png"], "no design job was created");
    assert.equal(imageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "png");
    assert.equal(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "jpg");
    assert.equal(imageType(Buffer.from('<?xml version="1.0"?>\n<!-- made in VectorCraft -->\n<svg xmlns="http://www.w3.org/2000/svg"/>')), "svg");
    assert.equal(imageType(Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from("<svg/>")])), "svg");
    for (const other of ["<html><svg/></html>", "GIF89a", "<svgx/>", ""]) assert.equal(imageType(Buffer.from(other)), null, other);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("file names from titles cannot escape the folder or use reserved names", () => {
  assert.equal(fileStem("../../etc/passwd"), "etc passwd");
  assert.equal(fileStem("a\\b:c*d?e\"f<g>h|i\u0001j"), "a b c d e f g h i j");
  assert.equal(fileStem("  ...hidden. "), "hidden");
  assert.equal(fileStem("CON"), "Document"); assert.equal(fileStem("lpt1.txt"), "Document"); assert.equal(fileStem("///"), "Document");
  assert.equal(fileStem("Café 世界 👋"), "Café 世界 👋");
  assert.equal(Array.from(fileStem("😀".repeat(200))).length, 80);
});
test("store enforces capacity and preserves unrelated files during cleanup", async () => {
  const cfg = await testConfig({ maxDocuments: 1 }), store = new Store(cfg);
  try {
    await store.init(); await store.create(sample());
    await assert.rejects(store.create(sample()), /storage is full/);
    await writeFile(join(cfg.dataDir, "user-notes.txt"), "keep me");
    await store.cleanup(); assert.equal(await readFile(join(cfg.dataDir, "user-notes.txt"), "utf8"), "keep me");
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});
test("renderer concurrency and subprocess time/output bounds are enforced", async () => {
  const gate = new Gate(1);
  let release!: () => void;
  const first = gate.use(() => new Promise<void>((r) => { release = r; }));
  await assert.rejects(gate.use(async () => 1), /busy/); release(); await first;
  assert.equal(await gate.use(async () => 42), 42);
  await assert.rejects(run(process.execPath, ["-e", "setInterval(()=>{},1000)"], process.cwd(), 30), /time limit/);
  await assert.rejects(run(process.execPath, ["-e", "process.stdout.write('x'.repeat(3000000))"], process.cwd()), /safety limit/);
  await assert.rejects(run("/no/such/doculizer-cli", [], process.cwd()), /Cannot execute/);
});
test("passwords reach programs only through private files deleted right after, never the environment", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "doculizer-secret-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // A WORDCRAFT_PASSWORD in the user's environment is never passed on.
  const printed = await run(process.execPath, ["-e", "process.stdout.write(JSON.stringify(Object.keys(process.env).filter((k) => /password/i.test(k))))"], dir, 10000, { ...process.env, WORDCRAFT_PASSWORD: "leaked", wordcraft_password: "leaked" });
  assert.deepEqual(JSON.parse(printed), []);
  let seen: { names: string[]; modes: number[]; text: string } | null = null;
  await withSecrets(dir, ["pass word", "second"], async (names) => {
    seen = { names, modes: await Promise.all(names.map(async (n) => (await stat(join(dir, n))).mode & 0o777)), text: await readFile(join(dir, names[0]!), "utf8") };
  });
  assert.ok(seen);
  const { names, modes, text } = seen as { names: string[]; modes: number[]; text: string };
  assert.ok(names.every((n) => /^\.secret-[a-f0-9]{24}$/.test(n)), "random names, nothing of the password in them");
  if (process.platform !== "win32") assert.deepEqual(modes, [0o600, 0o600]);
  assert.equal(text, "pass word\n");
  assert.deepEqual(await readdir(dir), [], "deleted once the run is done");
  await assert.rejects(withSecrets(dir, ["x"], async () => { throw new Error("failed run"); }), /failed run/);
  assert.deepEqual(await readdir(dir), [], "deleted when the run fails too");
  // Password rules: one line, at most 127 bytes; zod's errors never quote the value.
  for (const [password, message] of [["", /can't be empty/], ["a\nb", /line breaks/], ["é".repeat(64), /127 bytes/]] as const) {
    const parsed = passwordSchema.safeParse(password);
    assert.ok(!parsed.success); assert.match(parsed.error.issues[0]!.message, message);
    if (password) assert.ok(!JSON.stringify(parsed.error.issues).includes(password), "the error doesn't repeat the password");
  }
  assert.ok(passwordSchema.safeParse(" spaces kept ").success);
});
