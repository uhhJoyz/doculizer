import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { DocumentService, comparePng, pngSize } from "../src/service.js";
import { run } from "../src/process.js";
import { PNG } from "pngjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { sample, testConfig } from "./helpers.js";
import { defaultPalette } from "../src/preference-defaults.js";
import { PREAMBLE, formTypst, pageCall, pageFunction, rotatedCall, type ReadImage, type ReadPage, type ReadWord } from "./recreation.js";
import { formatText, replaceText } from "./native-edit.js";
import { fillablePagesTypst, fillableForm, flatFormTypst, jpegLogo } from "./form-fixture.js";
import { readPdfPages } from "../src/edits.js";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { formFields } from "../src/forms.js";
import { loadPdf } from "../src/pdf.js";

const enabled = process.env.DOCULIZER_INTEGRATION === "1";
const bundledFonts = existsSync("build/doculizer-linux-x64/fonts") ? [resolve("build/doculizer-linux-x64/fonts")] : [];
// The text of a DOCX's runs in document order, text boxes included (WordCraft's text export leaves those out).
const wordText = (xml: string) => [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
test("real Typst and WordCraft: multipage designs, both exports, native content, palette, idempotency and render parity", { skip: !enabled, timeout: 240000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  try {
    const fixture = JSON.parse(await readFile("examples/proposal.json", "utf8"));
    const { record, documentKey } = await service.design(fixture), dir = service.store.dir(record.id);
    assert.equal(record.pages, 2);
    assert.ok((await readFile(join(dir, "document.pdf"))).subarray(0, 4).equals(Buffer.from("%PDF")));
    const [visual, editable] = await Promise.all([service.export(documentKey, "visual"), service.export(documentKey, "editable")]);
    assert.equal(visual.info.page_count, 2); assert.match(visual.info.verification, /All 2 pages checked/);
    assert.equal(Object.keys((await service.store.authorize(documentKey)).exports).length, 2);
    const vzip = unzipSync(await readFile(join(dir, visual.info.file))), ezip = unzipSync(await readFile(join(dir, editable.info.file)));
    assert.equal(Object.keys(vzip).filter((k) => /^word\/media\/.+png$/.test(k)).length, 2);
    const xml = strFromU8(ezip["word/document.xml"]!);
    assert.ok(xml.includes("A better neighborhood library")); assert.ok(xml.includes("Furniture &amp; shelving"));
    assert.ok(xml.includes("NEIGHBORHOOD") === false); // Header belongs in its separate part.
    assert.match(xml, /<w:tbl[ >]/); assert.match(xml, /<w:numPr[ >]/);
    assert.ok(strFromU8(ezip["word/styles.xml"]!).includes("163B50"));
    const before = await stat(join(dir, visual.info.file));
    await service.export(documentKey, "visual"); assert.equal((await stat(join(dir, visual.info.file))).mtimeMs, before.mtimeMs);
    const text = await run(cfg.wordcraft, ["text", editable.info.file], dir);
    assert.ok(text.includes("From proposal to opening day"));
    // A failing renderer must not return a fictional Word download.
    const broken = new DocumentService({ ...cfg, wordcraft: "/missing/wordcraft-cli" });
    const another = await service.design({ ...sample(), title: "Failure case" });
    await assert.rejects(broken.export(another.documentKey, "editable"), /Cannot execute/);
    assert.deepEqual((await service.store.authorize(another.documentKey)).exports, {});
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});
test("literal hostile-looking text compiles safely; custom palette, Letter landscape, links, Unicode and page count limits", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  try {
    const input = { ...sample(), title: "Literal text & custom palette", page: { size: "letter", orientation: "landscape" }, palette: { primary: "#312456", accent: "#BA3862", text: "#202020", muted: "#555555", surface: "#FAECF0", background: "#FFFDF5", border: "#DACAD0" }, blocks: [
      { type: "paragraph", text: '#read("/etc/passwd") #panic("must not execute") [brackets] \\ "quoted"' },
      { type: "paragraph", text: [{ text: "café 😀 — linked", bold: true, italic: true, link: "https://example.com/?a=1&b=2" }] },
      { type: "paragraph", text: [{ text: "H" }, { text: "2", script: "sub" }, { text: "O and E = mc" }, { text: "2", script: "super" }] },
    ] };
    const { record, documentKey } = await service.design(input);
    assert.equal(record.pages, 1);
    const v = await service.export(documentKey, "visual"), e = await service.export(documentKey, "editable");
    assert.equal(v.info.page_count, 1);
    const dir = service.store.dir(record.id), text = await run(cfg.wordcraft, ["text", e.info.file], dir);
    assert.ok(text.includes("café 😀")); assert.ok(text.includes('#read("/etc/passwd")'));
    const zip = unzipSync(await readFile(join(dir, e.info.file)));
    assert.ok(strFromU8(zip["word/_rels/document.xml.rels"]!).includes("https://example.com/?a=1&amp;b=2"));
    const xml = strFromU8(zip["word/document.xml"]!);
    assert.match(xml, /<w:vertAlign w:val="subscript"\/>(?:(?!<\/w:r>).)*<w:t[^>]*>2<\/w:t>/s, "subscript 2 in H2O");
    assert.match(xml, /<w:vertAlign w:val="superscript"\/>(?:(?!<\/w:r>).)*<w:t[^>]*>2<\/w:t>/s, "superscript exponent");
    const limited = new DocumentService({ ...cfg, maxPages: 1 });
    const dirsBefore = (await import("node:fs/promises")).readdir(cfg.dataDir);
    await assert.rejects(limited.design({ ...sample(), blocks: [{ type: "paragraph", text: "one" }, { type: "page_break" }, { type: "paragraph", text: "two" }] }), /page limit/);
    assert.equal((await (await import("node:fs/promises")).readdir(cfg.dataDir)).length, (await dirsBefore).length);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});
test("visual pixel check rejects dimension mismatches and missing content even on mostly white pages", () => {
  const make = (w: number, h: number, black: boolean) => {
    const p = new PNG({ width: w, height: h }); p.data.fill(255);
    if (black) for (let i = 0; i < w * 4; i += 4) p.data[i] = p.data[i + 1] = p.data[i + 2] = 0;
    return PNG.sync.write(p);
  };
  const a = make(100, 100, true), blank = make(100, 100, false);
  assert.deepEqual(comparePng(a, a), { mean: 0, foreground: 0 });
  assert.equal(comparePng(a, make(100, 101, true)), null);
  assert.equal(comparePng(a, blank)!.foreground, 1);
});
test("the stdio server creates a real design, exports it and saves the DOCX to the user's folder", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), client = new Client({ name: "cli-integration", version: "1.0.0" });
  const env = { ...process.env as Record<string, string>, DATA_DIR: cfg.dataDir, DOCULIZER_OUTPUT_DIR: cfg.outputDir, TYPST_BIN: cfg.typst, WORDCRAFT_BIN: cfg.wordcraft, ...cfg.typstPackages ? { DOCULIZER_TYPST_PACKAGES: cfg.typstPackages } : {} };
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/index.ts"], env, stderr: "ignore" }));
    const designed = await client.callTool({ name: "design_document", arguments: { document: { title: "Stdio transport proof", blocks: [{ type: "paragraph", text: "A real Typst document from an MCP request." }, { type: "page_break" }, { type: "paragraph", text: "Page two." }] } } });
    assert.notEqual(designed.isError, true);
    const design = designed.structuredContent as Record<string, unknown>;
    assert.equal(design.page_count, 2); assert.match(String(design.preview), /check page 2 with get_page_preview/);
    const pngs = (reply: Record<string, unknown>) => (reply.content as { type: string; data?: string }[]).filter((c) => c.type === "image").map((c) => PNG.sync.read(Buffer.from(c.data!, "base64")));
    assert.equal(pngs(designed).length, 1);
    const second = await client.callTool({ name: "get_page_preview", arguments: { document_key: design.document_key, page: 2 } });
    const [page2] = pngs(second);
    assert.deepEqual(second.structuredContent, { page: 2, page_count: 2, page_width: page2!.width, page_height: page2!.height, crop: { x: 0, y: 0, width: page2!.width, height: page2!.height }, scale: 1 });
    assert.ok(Math.abs(page2!.width - 595.276 / 72 * cfg.dpi) <= 1, "A4 page rendered at the configured DPI");
    // Zoom: the page is rendered again at twice the resolution, then cropped.
    const region = { x: 100, y: 90, width: 300, height: 60 };
    const zoomed = await client.callTool({ name: "get_page_preview", arguments: { document_key: design.document_key, page: 1, region, scale: 2 } });
    assert.notEqual(zoomed.isError, true, JSON.stringify(zoomed.content));
    assert.deepEqual((zoomed.structuredContent as Record<string, unknown>).crop, region);
    const [zoom] = pngs(zoomed);
    assert.deepEqual([zoom!.width, zoom!.height], [600, 120]);
    const ink = (png: PNG) => { let n = 0; for (let i = 0; i < png.data.length; i += 4) if (png.data[i]! + png.data[i + 1]! + png.data[i + 2]! < 300) n++; return n; };
    assert.ok(ink(zoom!) > 1000, "the zoomed crop shows the title's lettering");
    assert.equal((await client.callTool({ name: "get_page_preview", arguments: { document_key: design.document_key, page: 3 } })).isError, true);
    const exported = await client.callTool({ name: "export_docx", arguments: { document_key: design.document_key, mode: "visual" } });
    assert.notEqual(exported.isError, true);
    assert.match((exported.structuredContent as { export: { verification: string } }).export.verification, /All 2 pages checked/);
    const saved = await client.callTool({ name: "save_files", arguments: { document_key: design.document_key, files: ["docx_visual"] } });
    const path = (saved.structuredContent as { saved: { path: string }[] }).saved[0]!.path;
    assert.equal(path, join(cfg.outputDir, "Stdio transport proof (visual).docx"));
    assert.ok(unzipSync(await readFile(path))["word/document.xml"]);
    // The saved file is in the edit ledger; text the user types onto a visual copy is found on its page.
    const check = async () => (await client.callTool({ name: "check_user_edits", arguments: { document_key: design.document_key } })).structuredContent as Record<string, any>;
    assert.deepEqual((await check()).files.map((f: Record<string, unknown>) => [f.file, f.status]), [["docx_visual", "unchanged"]]);
    await run(cfg.wordcraft, ["run", "--file", path, "--cmd", "caret.docEnd", "--cmd", 'text.insert={"text":"Typed by the user"}', "--save", path], cfg.dataDir);
    const [typed] = (await check()).files;
    assert.equal(typed.status, "modified");
    assert.ok(typed.changes.some((c: Record<string, any>) => c.type === "inserted" && c.after === "Typed by the user" && c.where.page >= 1), JSON.stringify(typed.changes));
  } finally { await client.close(); await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("saved dark defaults survive restart and render real PDF plus both Word modes without changing preferences", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), first = new DocumentService(cfg);
  await first.init();
  try {
    const saved = await first.preferences.save({ version: 1, image_source: "generated", brightness: "bright", background: { kind: "black" }, output: "word" });
    const before = await readFile(first.preferences.path, "utf8");
    const service = new DocumentService(cfg);
    await service.init();
    const { record, documentKey } = await service.design({ title: "Persistent dark palette", blocks: [
      { type: "paragraph", text: "Light text on a saved black background." },
      { type: "table", headers: ["Role", "State"], rows: [["PDF", "Internal design"], ["Word", "Final delivery"]] },
      { type: "callout", title: "Readable surface", text: "Saved brightness is applied without an explicit palette." },
    ] });
    assert.deepEqual(record.spec.palette, defaultPalette(saved));
    const dir = service.store.dir(record.id);
    assert.ok((await readFile(join(dir, "document.pdf"))).subarray(0, 4).equals(Buffer.from("%PDF")));
    const png = PNG.sync.read(await readFile(join(dir, "page-1.png")));
    assert.deepEqual([...png.data.subarray(0, 3)], [0, 0, 0]);
    const visual = await service.export(documentKey, "visual"), editable = await service.export(documentKey, "editable");
    assert.match(visual.info.verification, /All 1 pages checked/);
    const zip = unzipSync(await readFile(join(dir, editable.info.file)));
    assert.match(strFromU8(zip["word/document.xml"]!), /Word/);
    assert.ok(strFromU8(zip["word/styles.xml"]!).includes(defaultPalette(saved)!.text.slice(1)));
    assert.match(strFromU8(zip["word/document.xml"]!), /<w:background[^>]*w:color="000000"/);
    assert.equal(await readFile(first.preferences.path, "utf8"), before);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("SVG and PNG images are copied into the design, drawn by Typst and placed in both Word modes", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  try {
    const svg = join(cfg.dataDir, "banner.svg"), png = join(cfg.dataDir, "block.png");
    await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100" viewBox="0 0 300 100"><rect width="300" height="100" fill="#087E8B"/></svg>');
    const block = new PNG({ width: 40, height: 20 });
    for (let i = 0; i < block.data.length; i += 4) block.data.set([200, 30, 30, 255], i);
    await writeFile(png, PNG.sync.write(block));
    const { record, documentKey } = await service.design({ title: "Images", blocks: [
      { type: "paragraph", text: "Before the images." },
      { type: "image", path: svg, alt: "Teal banner", caption: "Our banner", width_pct: 50 },
      { type: "image", path: png, alt: "Red block", width_pct: 30, align: "left" },
    ] });
    assert.deepEqual(record.images, ["image-1.svg", "image-2.png"]);
    await rm(svg); await rm(png); // The design keeps its own copies.
    const page = PNG.sync.read(await readFile(join(service.store.dir(record.id), "page-1.png")));
    const has = (rgb: number[]) => { for (let i = 0; i < page.data.length; i += 4) if (rgb.every((v, c) => Math.abs(page.data[i + c]! - v) < 8)) return true; return false; };
    assert.ok(has([8, 126, 139]), "SVG banner drawn"); assert.ok(has([200, 30, 30]), "PNG block drawn");
    const editable = await service.export(documentKey, "editable"), visual = await service.export(documentKey, "visual");
    assert.match(visual.info.verification, /All 1 pages checked/);
    const zip = unzipSync(await readFile(join(service.store.dir(record.id), editable.info.file)));
    assert.equal(Object.keys(zip).filter((k) => /^word\/media\/.+\.png$/.test(k)).length, 2);
    const xml = strFromU8(zip["word/document.xml"]!);
    assert.ok(xml.includes("Our banner")); assert.ok(xml.includes("Teal banner"));
    const [banner, red] = [...xml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"/g)].map((m) => Number(m[1]) / Number(m[2]));
    assert.ok(Math.abs(banner! - 3) < 0.05, `banner keeps its 3:1 aspect ratio (${banner})`);
    assert.ok(Math.abs(red! - 2) < 0.05, `PNG keeps its 2:1 aspect ratio (${red})`);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("bundled fonts per heading level reach the PDF and are embedded in the Word file; rounded corners and an inverted callout in both", { skip: !enabled || !existsSync("build/doculizer-linux-x64/fonts/Lora-Regular.ttf"), timeout: 180000 }, async () => {
  const cfg = await testConfig({ fontPaths: bundledFonts }), service = new DocumentService(cfg);
  await service.init();
  try {
    const svg = join(cfg.dataDir, "tile.svg");
    await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#C81E1E"/></svg>');
    await assert.rejects(service.design({ ...sample(), typography: { font: "Lora", heading_fonts: { h2: "No Such Font" } } }), /'No Such Font': no such font is bundled or installed/);
    const { record, documentKey } = await service.design({ title: "Clinic handbook", corners: "rounded", typography: { font: "Lora", heading_fonts: { title: "Bebas Neue", h1: "Montserrat" } }, blocks: [
      { type: "heading", level: 1, text: "Before you arrive" },
      { type: "callout", inverted: true, title: "Nothing to eat after midnight", text: [{ text: "Water is fine until 6 am, " }, { text: "coffee is not", italic: true }, { text: "." }] },
      { type: "image", path: svg, alt: "Red tile", width_pct: 40, wrap: "none" },
    ] }), dir = service.store.dir(record.id);
    const [page] = await readPdfPages(new Uint8Array(await readFile(join(dir, "document.pdf"))), cfg.pdfjsData, 1);
    const fontOf = (text: string) => page!.words.find((w) => w.text === text)?.font.replace(/^[A-Z]{6}\+/, "");
    assert.deepEqual([fontOf("Clinic"), fontOf("arrive"), fontOf("midnight"), fontOf("coffee")], ["BebasNeue-Regular", "Montserrat-Bold", "Lora-Bold", "Lora-Italic"]);
    const shot = PNG.sync.read(await readFile(join(dir, "page-1.png"))), at = (x: number, y: number) => [...shot.data.subarray((y * shot.width + x) * 4, (y * shot.width + x) * 4 + 3)];
    let tile = { x0: shot.width, y0: shot.height };
    for (let y = 0; y < shot.height; y++) for (let x = 0; x < shot.width; x++) if (at(x, y).join() === "200,30,30") { tile = { x0: Math.min(tile.x0, x), y0: Math.min(tile.y0, y) }; }
    assert.ok(tile.x0 < shot.width, "the tile is drawn");
    assert.notEqual(at(tile.x0 + 1, tile.y0 + 1).join(), "200,30,30", "its corner is rounded off");
    const { info } = await service.export(documentKey, "editable"), zip = unzipSync(await readFile(join(dir, info.file)));
    assert.match(info.warnings.join(" "), /fonts are embedded in the file/);
    const table = strFromU8(zip["word/fontTable.xml"]!);
    assert.deepEqual([...table.matchAll(/<w:font w:name="([^"]+)">((?:<w:embed\w+ [^>]+\/>)+)<\/w:font>/g)].map((m) => [m[1], [...m[2]!.matchAll(/<w:embed(\w+) /g)].map((e) => e[1]).join(" ")]),
      [["Bebas Neue", "Regular"], ["Lora", "Regular Bold Italic BoldItalic"], ["Montserrat", "Regular Bold Italic BoldItalic"]]);
    assert.equal(Object.keys(zip).filter((k) => /^word\/fonts\/font\d+\.odttf$/.test(k)).length, 9);
    assert.match(strFromU8(zip["word/settings.xml"]!), /<w:embedTrueTypeFonts\/>/);
    const styles = strFromU8(zip["word/styles.xml"]!);
    assert.match(styles, /w:styleId="Title"[\s\S]*?w:ascii="Bebas Neue"/); assert.match(styles, /w:styleId="Heading1"[\s\S]*?w:ascii="Montserrat"/);
    assert.match(strFromU8(zip["word/document.xml"]!), /<w:shd [^>]*w:fill="163B50"/, "the inverted callout's cell");
    const picture = PNG.sync.read(Buffer.from(zip[Object.keys(zip).find((k) => /^word\/media\/.+\.png$/.test(k))!]!));
    assert.equal(picture.data[3], 0, "the Word picture's corner is transparent");
    assert.equal(picture.data[(Math.floor(picture.height / 2) * picture.width + Math.floor(picture.width / 2)) * 4 + 3], 255);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("wrapped images: PDF text flows beside the image then full width below it; Word wraps an anchored picture and a floating captioned one", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  try {
    const svg = join(cfg.dataDir, "panel.svg");
    await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400" viewBox="0 0 300 400"><rect width="300" height="400" fill="#087E8B"/></svg>');
    const prose = (n: number) => "Reading rooms stay open late so neighbours can study, meet and borrow. ".repeat(n).trim();
    const { record, documentKey } = await service.design({ title: "Wrapped images", blocks: [
      { type: "image", path: svg, alt: "Teal panel", width_pct: 35, wrap: "left" },
      { type: "paragraph", text: prose(5) }, { type: "list", items: [prose(1), prose(2)] }, { type: "paragraph", text: prose(12), align: "justify" },
      { type: "heading", level: 2, text: "Captioned" },
      { type: "image", path: svg, alt: "Teal panel again", caption: "Caption stays with its picture", width_pct: 25, wrap: "right" },
      { type: "paragraph", text: prose(8) },
    ] });
    const page = PNG.sync.read(await readFile(join(service.store.dir(record.id), "page-1.png")));
    const at = (x: number, y: number) => page.data.subarray((y * page.width + x) * 4, (y * page.width + x) * 4 + 3);
    const teal = (x: number, y: number) => { const [r, g, b] = at(x, y); return Math.abs(r! - 8) < 8 && Math.abs(g! - 126) < 8 && Math.abs(b! - 139) < 8; };
    const ink = (x: number, y: number) => { const [r, g, b] = at(x, y); return r! + g! + b! < 300; };
    // The left image's bounding box, from its teal pixels in the left half of the page.
    let top = Infinity, bottom = -1, left = Infinity, right = -1;
    for (let y = 0; y < page.height; y++) for (let x = 0; x < page.width / 2; x++) if (teal(x, y)) { top = Math.min(top, y); bottom = Math.max(bottom, y); left = Math.min(left, x); right = Math.max(right, x); }
    const px = cfg.dpi / 72, columnRight = Math.round(page.width - 54 * px);
    assert.ok(bottom > top && Math.abs(left - 54 * px) <= 2, `image sits at the left margin (${left})`);
    const inkRow = (y: number, from: number, to: number) => { for (let x = from; x < to; x++) if (ink(x, y)) return true; return false; };
    const beside = (y: number) => inkRow(y, right + Math.round(12 * px), columnRight);
    const rows = Array.from({ length: bottom - top + 1 }, (_, i) => beside(top + i));
    assert.ok(rows.filter(Boolean).length > rows.length * 0.5, "text fills the column beside the image");
    assert.ok(rows.slice(-Math.round(rows.length * 0.15)).some(Boolean), "text runs beside the image down to its bottom");
    let below = bottom + 1;
    while (below < page.height && !inkRow(below, left, right)) below++;
    assert.ok(below - bottom < 25 * px, `text continues full width right below the image (gap ${((below - bottom) / px).toFixed(1)}pt)`);

    const { info } = await service.export(documentKey, "editable");
    const xml = strFromU8(unzipSync(await readFile(join(service.store.dir(record.id), info.file)))["word/document.xml"]!);
    assert.match(xml, /<wp:anchor [^>]*>(?:(?!<\/wp:anchor>).)*<wp:wrapSquare wrapText="right"\/>(?:(?!<\/wp:anchor>).)*descr="Teal panel"/s, "square-wrapped picture anchored on the left");
    assert.match(xml, /<w:tblpPr [^>]*w:tblpXSpec="right"[^>]*\/>(?:(?!<\/w:tbl>).)*descr="Teal panel again"(?:(?!<\/w:tbl>).)*Caption stays with its picture/s, "captioned picture floats right in a table with its caption");
    assert.ok(xml.indexOf("Caption stays with its picture") < xml.lastIndexOf("Reading rooms"), "the wrapped paragraph follows its image");
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

// Bounding boxes of one color, and rows with text ink in a column range, on a page image.
const colorBox = (png: PNG, rgb: number[]) => {
  let top = Infinity, bottom = -1, left = Infinity, right = -1;
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
    const i = (y * png.width + x) * 4;
    if (rgb.every((v, c) => Math.abs(png.data[i + c]! - v) < 6)) { top = Math.min(top, y); bottom = Math.max(bottom, y); left = Math.min(left, x); right = Math.max(right, x); }
  }
  return bottom < 0 ? null : { top, bottom, left, right };
};
const inkRows = (png: PNG, from: number, to: number, x0: number, x1: number) => {
  const rows: number[] = [];
  for (let y = from; y <= to; y++) for (let x = x0; x < x1; x++) {
    const i = (y * png.width + x) * 4;
    if (png.data[i]! + png.data[i + 1]! + png.data[i + 2]! < 300) { rows.push(y); break; }
  }
  return rows;
};
test("step guide: icons before their headings wrap beside heading and text by default; image_layout finds blank bands and its suggested widths remove them; Word anchors each icon in its heading", { skip: !enabled, timeout: 240000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  try {
    const colors = [[166, 217, 205], [208, 200, 237], [249, 219, 144], [250, 200, 171]];
    const icons = await Promise.all(colors.map(async (c, i) => {
      const path = join(cfg.dataDir, `icon-${i + 1}.svg`), hex = `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      await writeFile(path, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect x="4" y="4" width="112" height="112" rx="24" fill="${hex}"/><circle cx="60" cy="60" r="30" fill="#163B50"/></svg>`);
      return path;
    }));
    const steps = [
      ["1. Tell your care team about your health", "Tell the team about any health conditions, allergies, and past problems with sedation. Mention sleep apnea or if you might be pregnant."],
      ["2. Check your medicines", "Ask what to take or skip, and when. List all your medicines, vitamins, and supplements. Check with the team before changing any doses."],
      ["3. Follow your food and drink times", "Use the times your team gives you. Ask when to stop eating and drinking. Check which drinks are allowed. Ask about gum and candy if your instructions don't say."],
      ["4. Line up your ride home", "Ask a trusted adult to take you home. Do not drive yourself home. Call the clinic early if you need help making a plan."],
    ];
    const guide = (widths: number[]) => ({ title: "Getting ready for sedation", page: { size: "letter" }, blocks: [
      { type: "paragraph", text: "Sedation is medicine that helps you relax. Follow your care team's instructions." },
      ...steps.flatMap(([heading, text], i) => [{ type: "image", path: icons[i], alt: `Step ${i + 1} icon`, width_pct: widths[i] }, { type: "heading", level: 2, text: heading }, { type: "paragraph", text }]),
    ] });
    const line = 11 * 1.25, px = cfg.dpi / 72;
    const first = await service.design(guide([28, 28, 28, 28]));
    const before = first.imageLayout!;
    assert.deepEqual(before.images.map((i) => [i.block, i.wrapped, i.side, i.text_blocks]), [[1, true, "right", [2, 3]], [4, true, "right", [5, 6]], [7, true, "right", [8, 9]], [10, true, "right", [11, 12]]], "auto wraps on the right; the heading after each icon is part of its run");
    assert.ok(before.images.every((i) => Math.abs(i.width_pt - 504 * 0.28) < 0.1 && Math.abs(i.height_pt - i.width_pt) < 0.1), "square icons measured at their laid-out size");
    assert.ok(before.images.every((i) => i.blank_band_pt! > line && i.suggested_width_pct! >= 12 && i.suggested_width_pct! < 28), JSON.stringify(before.images));
    assert.equal(before.warnings.length, 4);
    for (const [k, w] of before.warnings.entries()) assert.match(w, new RegExp(`^Blank band of \\d+ pt beside the image at block ${before.images[k]!.block}: use width_pct ${before.images[k]!.suggested_width_pct} so it is about as tall as its text`));

    // The agent applies the suggested widths: no band over a line left, in the query and on the page.
    const fixed = await service.design(guide(before.images.map((i) => i.suggested_width_pct!)), { replaces: first.documentKey });
    const after = fixed.imageLayout!;
    assert.deepEqual(after.warnings, []);
    assert.ok(after.images.every((i) => i.blank_band_pt! <= line), JSON.stringify(after.images));
    const dir = service.store.dir(fixed.record.id), pages = new Map<number, PNG>();
    for (const [k, placed] of after.images.entries()) {
      if (!pages.has(placed.page)) pages.set(placed.page, PNG.sync.read(await readFile(join(dir, `page-${placed.page}.png`))));
      const page = pages.get(placed.page)!, icon = colorBox(page, colors[k]!)!;
      // The icon's rounded square is inset 4/120 of the image on each side.
      assert.ok(icon && Math.abs(page.width - 54 * px - icon.right - (icon.right - icon.left) * 4 / 112) <= 2, `icon ${k + 1} sits at the right margin`);
      const rows = inkRows(page, icon.top, icon.bottom, Math.round(54 * px), icon.left - Math.round(12 * px));
      assert.ok(rows[0]! - icon.top <= 8 * px, `icon ${k + 1}: its heading starts level with it (${((rows[0]! - icon.top) / px).toFixed(1)} pt)`);
      assert.ok(icon.bottom - rows.at(-1)! <= line * px, `icon ${k + 1}: its text runs to within a line of its bottom (${((icon.bottom - rows.at(-1)!) / px).toFixed(1)} pt)`);
    }

    // Word: each icon floats with square wrap, anchored in its heading paragraph, and WordCraft draws it beside the heading.
    const { info } = await service.export(fixed.documentKey, "editable");
    const xml = strFromU8(unzipSync(await readFile(join(dir, info.file)))["word/document.xml"]!);
    for (const [k, [heading]] of steps.entries()) {
      const para = xml.split("</w:p>").find((p) => p.includes(`descr="Step ${k + 1} icon"`))!;
      assert.ok(para.includes('<w:pStyle w:val="Heading2"/>') && para.includes("<wp:anchor ") && para.includes('<wp:wrapSquare wrapText="left"/>') && para.includes(heading!.replace(/&/g, "&amp;")), `icon ${k + 1} anchored in its heading`);
    }
    await run(cfg.wordcraft, ["render", info.file, "word-1.png", "--page", "1", "--scale", String(px)], dir);
    const word = PNG.sync.read(await readFile(join(dir, "word-1.png"))), icon = colorBox(word, colors[0]!)!;
    const rows = inkRows(word, icon.top, icon.bottom, Math.round(54 * px), icon.left - Math.round(12 * px));
    assert.ok(icon.left > word.width / 2 && rows.length && rows[0]! - icon.top <= 8 * px, `WordCraft puts the first icon beside its heading (${rows[0]! - icon.top} px)`);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("image_layout warns about wide strips between headings and their text and about narrow images left unwrapped", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  try {
    const strip = join(cfg.dataDir, "strip.svg"), mark = join(cfg.dataDir, "mark.svg");
    await writeFile(strip, '<svg xmlns="http://www.w3.org/2000/svg" width="530" height="74" viewBox="0 0 530 74"><rect width="530" height="74" fill="#EAF4F5"/><circle cx="265" cy="37" r="20" fill="#087E8B"/></svg>');
    await writeFile(mark, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#087E8B"/></svg>');
    const { imageLayout } = await service.design({ title: "Strips", blocks: [
      ...[1, 2, 3].flatMap((n) => [{ type: "heading", level: 2, text: `Step ${n}` }, { type: "image", path: strip, alt: `Strip ${n}`, width_pct: 100 }, { type: "paragraph", text: "Do this step calmly." }]),
      { type: "image", path: mark, alt: "Mark", width_pct: 30, wrap: "none" }, { type: "paragraph", text: "After the mark." },
    ] });
    assert.deepEqual(imageLayout!.images.map((i) => [i.block, i.wrapped, i.side]), [[1, false, "center"], [4, false, "center"], [7, false, "center"], [9, false, "center"]]);
    assert.ok(Math.abs(imageLayout!.images[0]!.height_pt - 487.276 * 74 / 530) < 0.2, `strip measured at ${imageLayout!.images[0]!.height_pt} pt`);
    assert.equal(imageLayout!.warnings.length, 2, JSON.stringify(imageLayout));
    assert.match(imageLayout!.warnings[0]!, /^The image at block 9 is narrow \(30%\) but not wrapped: it leaves blank space on both sides\. Wrap text around it \(set wrap to auto\)/);
    assert.match(imageLayout!.warnings[1]!, /^3 wide strips \(3:1 or wider, across the column\) sit between headings and their text \(blocks 1, 4, 7\)[\s\S]*spot illustration/);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("source files: a Typst PDF and a WordCraft DOCX open, read in every mode, and preview through Typst at the positions read", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), dir = cfg.dataDir;
  await service.init();
  try {
    const red = new PNG({ width: 40, height: 20 });
    for (let i = 0; i < red.data.length; i += 4) red.data.set([200, 30, 30, 255], i);
    await writeFile(join(dir, "red.png"), PNG.sync.write(red));
    await writeFile(join(dir, "fixture.typ"), [
      '#set document(title: "Fixture report", author: "Ada Example", keywords: ("alpha", "beta"))',
      '#set page(paper: "a4", margin: 72pt)', "#set text(size: 12pt)",
      "= Quarterly fixture", "Plain paragraph text for reading order.",
      '#table(columns: (120pt, 80pt), stroke: 0.8pt + rgb("#333333"), [Item], [Cost], [Paper], [4], [Ink], [9])',
      '#image("red.png", width: 100pt)',
      '#page(flipped: true)[Landscape page #link("https://example.com")[Example link]]',
    ].join("\n\n"));
    await run(cfg.typst, ["compile", ...cfg.fontPaths.flatMap((p) => ["--font-path", p]), "fixture.typ", "fixture.pdf"], dir);
    await writeFile(join(dir, "notes.md"), "# Quarterly report\n\nSome **bold** text.\n\n| Item | Cost |\n| --- | --- |\n| Paper | 4 |\n| Ink | 9 |\n");
    await run(cfg.wordcraft, ["convert", "notes.md", "notes.docx"], dir);

    const { sources } = await service.sources.open([{ path: join(dir, "fixture.pdf") }, { path: join(dir, "notes.docx") }]);
    const [pdf, docx] = sources as Record<string, any>[];
    assert.equal(pdf!.status, "ok", pdf!.error); assert.equal(docx!.status, "ok", docx!.error);
    assert.deepEqual([pdf!.metadata.title, pdf!.metadata.author, pdf!.metadata.keywords, pdf!.metadata.creator], ["Fixture report", "Ada Example", "alpha, beta", "Typst 0.15.1"]);
    assert.deepEqual(pdf!.pages.map((p: Record<string, number>) => [p.width_pt, p.height_pt, p.image_count]), [[595.28, 841.89, 1], [841.89, 595.28, 0]]);
    const read = (key: string, mode: Parameters<typeof service.sources.read>[1]) => service.sources.read(key, mode) as Promise<Record<string, any>>;
    assert.match((await read(pdf!.source_key, "text")).pages[0].text, /^Quarterly fixture\nPlain paragraph text for reading order\./);
    const words = (await read(pdf!.source_key, "words")).pages[0].words as Record<string, any>[];
    assert.deepEqual([words[0]!.text, words[0]!.x, words[0]!.bold], ["Quarterly", 72, true]);
    const vectors = (await read(pdf!.source_key, "vectors")).pages[0].vectors as Record<string, any>[];
    assert.ok(vectors.length >= 7 && vectors.every((v) => v.stroke === "#333333" && v.stroke_width === 0.8), "the table's rules");
    const [table] = (await read(pdf!.source_key, "tables")).pages[0].tables as Record<string, any>[];
    assert.deepEqual([table!.method, table!.rows, table!.column_bounds], ["ruled", [["Item", "Cost"], ["Paper", "4"], ["Ink", "9"]], [72, 192, 272]]);
    const [image] = (await read(pdf!.source_key, "images")).pages[0].images as Record<string, any>[];
    assert.deepEqual([image!.x, image!.width, image!.height, image!.pixel_width, image!.pixel_height], [72, 100, 50, 40, 20]);
    assert.deepEqual([...PNG.sync.read(await readFile(image!.path)).data.subarray(0, 4)], [200, 30, 30, 255]);
    assert.deepEqual((await read(pdf!.source_key, "annotations")).pages[1].annotations.map((a: Record<string, unknown>) => [a.type, a.url]), [["Link", "https://example.com/"]]);

    // The preview is the file's page rendered by Typst; read positions land on its ink.
    const record = await service.store.authorizeSource(pdf!.source_key), pages = service.sources.pageSource(record);
    const first = await service.pagePreview(pages, 1), px = cfg.dpi / 72;
    assert.ok(Math.abs(first.page_width - 595.28 * px) <= 1 && Math.abs(first.page_height - 841.89 * px) <= 1, "A4 at the preview resolution");
    assert.ok((await stat(join(service.store.dir(record.id), "page-1.png"))).isFile(), "rendered pages are cached");
    const landscape = await service.pagePreview(pages, 2);
    assert.ok(landscape.page_width > landscape.page_height);
    const ink = (png: PNG, r: { x: number; y: number; width: number; height: number }) => { let n = 0; for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) { const i = (y * png.width + x) * 4; if (png.data[i]! + png.data[i + 1]! + png.data[i + 2]! < 300) n++; } return n; };
    const page = PNG.sync.read(first.png), box = (w: Record<string, number>) => ({ x: Math.round(w.x! * px), y: Math.round(w.y! * px), width: Math.round(w.width! * px), height: Math.round(w.height! * px) });
    const title = box(words[0]!);
    assert.ok(ink(page, title) > title.width * title.height * 0.1, "the title's box holds its lettering");
    assert.equal(ink(page, { ...title, x: title.x - 30, width: 25 }), 0, "nothing left of the title's box");
    const zoom = await service.pagePreview(pages, 1, { x: title.x, y: title.y, width: title.width, height: title.height }, 2);
    assert.deepEqual([pngSize(zoom.png).width, pngSize(zoom.png).height], [title.width * 2, title.height * 2]);
    assert.ok(ink(PNG.sync.read(zoom.png), { x: 0, y: 0, width: title.width * 2, height: title.height * 2 }) > title.width * title.height * 0.4, "the zoomed title is sharp lettering");

    // The DOCX reads through WordCraft's reference PDF and its own structure.
    assert.equal(docx!.kind, "docx"); assert.match(docx!.reference_pdf, /WordCraft/);
    const structure = await read(docx!.source_key, "structure");
    assert.ok(structure.blocks.some((b: Record<string, unknown>) => b.text === "Quarterly report" && b.style === "Heading1"));
    assert.ok(structure.blocks.some((b: Record<string, unknown>) => b.type === "table"));
    assert.match((await read(docx!.source_key, "text")).pages[0].text, /Quarterly report\nSome bold text\./);
    assert.deepEqual((await read(docx!.source_key, "tables")).pages[0].tables[0].rows, [["Item", "Cost"], ["Paper", "4"], ["Ink", "9"]]);
    const docxPage = await service.pagePreview(service.sources.pageSource(await service.store.authorizeSource(docx!.source_key)), 1);
    assert.ok(docxPage.page_width > 1000, "the reference PDF renders");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Typst designs are sandboxed: no reading outside typst/, no package downloads or user package folders", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), dir = cfg.dataDir;
  await service.init();
  const saved = { ...process.env };
  try {
    const design = (typst: string) => service.designTypst({ title: "Sandbox", typst });
    await assert.rejects(design('#read("/etc/passwd")'), /file not found[\s\S]*can read only document\.typ and its assets/);
    await assert.rejects(design('#image("../record.json")'), /escape the project root/);
    await assert.rejects(design('#read("../../preferences.json")'), /escape the project root/);
    await assert.rejects(design('#page(width: 1600pt, height: 100pt)[Too wide to render]'), /Page 1 is 1600 x 100 pt; a Typst design's pages may be at most 1584 pt/);
    // User package folders that Typst would otherwise use: a cached @preview package
    // and a @local one, each importable by Typst run without Doculizer's sandbox.
    const cache = join(dir, "user-cache"), local = join(dir, "user-packages");
    for (const [root, ns, name] of [[cache, "preview", "example"], [local, "local", "fake"]] as const) {
      const pkg = join(root, ns, name, "0.1.0");
      await mkdir(pkg, { recursive: true });
      await writeFile(join(pkg, "typst.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\nentrypoint = "lib.typ"\nauthors = ["test"]\nlicense = "MIT"\ndescription = "test"\n`);
      await writeFile(join(pkg, "lib.typ"), "#let add(a, b) = a + b\n");
    }
    await writeFile(join(dir, "plain.typ"), '#import ("@prev" + "iew/example:0.1.0"): add\n#import "@local/fake:0.1.0"\n#add(1, 2)\n');
    await run(cfg.typst, ["compile", "plain.typ", "plain.pdf"], dir, 60000, { ...process.env, TYPST_PACKAGE_CACHE_PATH: cache, TYPST_PACKAGE_PATH: local });
    Object.assign(process.env, { TYPST_PACKAGE_CACHE_PATH: cache, TYPST_PACKAGE_PATH: local, NO_PROXY: "*", no_proxy: "*" });
    // An import built at run time passes the early check; it must still fail offline.
    await assert.rejects(design('#import ("@prev" + "iew/example:0.1.0"): add\n#add(1, 2)'), /failed to download package[\s\S]*nothing is downloaded/);
    await assert.rejects(design('#import ("@lo" + "cal/fake:0.1.0"): add\n#add(1, 2)'), /package not found|not found/);
    assert.deepEqual((await readdir(dir)).filter((f) => /^[a-f0-9]{32}$/.test(f)), [], "failed designs leave no job");
    if (cfg.typstPackages) {
      const { record } = await service.designTypst({ title: "Bundled", typst: '#import "@doculizer/meander:0.4.6"\nBundled packages load.' });
      const job = service.store.dir(record.id);
      assert.deepEqual(await readdir(join(job, "typst")), ["document.typ"], "the readable folder holds only the design's own files");
      assert.deepEqual(await readdir(join(job, "package-cache")), [], "nothing was downloaded");
    }
  } finally {
    for (const name of ["TYPST_PACKAGE_CACHE_PATH", "TYPST_PACKAGE_PATH", "NO_PROXY", "no_proxy"]) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
    await rm(dir, { recursive: true, force: true });
  }
});

test("recreations in Typst pass the source comparison; rotate, merge, reorder, crop, skip and watermark by editing the Typst; visual Word export and editable Word copy", { skip: !enabled, timeout: 300000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), dir = cfg.dataDir;
  await service.init();
  try {
    const red = new PNG({ width: 40, height: 20 });
    for (let i = 0; i < red.data.length; i += 4) red.data.set([200, 30, 30, 255], i);
    await writeFile(join(dir, "red.png"), PNG.sync.write(red));
    await writeFile(join(dir, "fixture.typ"), [
      '#set document(title: "Fixture report")', '#set page(paper: "a4", margin: 72pt)', '#set text(font: "Noto Sans", size: 11pt)',
      '#text(size: 18pt, weight: "bold", fill: rgb("#163B50"))[Quarterly fixture]', "Plain paragraph text for reading order, long enough to wrap onto a second line of the page so that recreation is tested properly.",
      '#table(columns: (120pt, 80pt), stroke: 0.8pt + rgb("#333333"), fill: (x, y) => if y == 0 { rgb("#EAF4F5") }, [*Item*], [*Cost*], [Paper], [4], [_Ink_], [9])',
      '#image("red.png", width: 100pt)', '#rect(width: 200pt, height: 30pt, fill: rgb("#087E8B"))', '#circle(radius: 12pt, fill: rgb("#BA3862"), stroke: 1pt + rgb("#312456"))',
      '#page(flipped: true)[Landscape page with a #text(fill: rgb("#BA3862"))[colored] word. #place(top + left, dx: 300pt, dy: 300pt, rotate(-30deg, origin: bottom + left)[Tilted note])]',
    ].join("\n\n"));
    await run(cfg.typst, ["compile", ...cfg.fontPaths.flatMap((p) => ["--font-path", p]), "fixture.typ", "fixture.pdf"], dir);
    await writeFile(join(dir, "notes.md"), "# Quarterly notes\n\nSome **bold** text and a list:\n\n- first\n- second\n");
    await run(cfg.wordcraft, ["convert", "notes.md", "notes.docx"], dir);
    const { sources } = await service.sources.open([{ path: join(dir, "fixture.pdf") }, { path: join(dir, "notes.docx") }]);
    const [fixtureKey, notesKey] = (sources as Record<string, any>[]).map((s) => s.source_key as string);
    // What the agent reads per page: words, vectors and images (exported as PNG files).
    const read = async (key: string) => {
      const [words, vectors, images] = [await service.sources.read(key, "words"), await service.sources.read(key, "vectors"), await service.sources.read(key, "images")] as Record<string, any>[];
      return (words!.pages as ReadPage[]).map((p, k) => ({ ...p, vectors: vectors!.pages[k].vectors, images: images!.pages[k].images })) as ReadPage[];
    };
    const [fixture, notes] = [await read(fixtureKey!), await read(notesKey!)];
    assert.ok(fixture[0]!.vectors!.some((v) => v.kind === "path"), "the circle is a path");
    assert.deepEqual(fixture[1]!.words!.filter((w) => w.angle).map((w) => [w.text, w.angle, w.origin![0]]), [["Tilted", -30, 372], ["note", -30, fixture[1]!.words!.find((w) => w.text === "note")!.origin![0]]], "turned words carry their baseline's start (72 pt margin + 300 pt)");
    const assets: { name: string; path: string }[] = [];
    const functions = (prefix: string, pages: ReadPage[], drop = "") => pages.map((p) => pageFunction(`${prefix}${p.page}`, { ...p, words: p.words!.filter((w) => w.text !== drop) }, (image, i) => {
      const name = `${prefix}${p.page}-${i + 1}.png`;
      if (!assets.some((a) => a.name === name)) assets.push({ name, path: image.path });
      return name;
    })).join("");
    const typst = PREAMBLE + functions("fixture", fixture) + functions("notes", notes);
    const [a4, landscape, notesSize] = [[595.28, 841.89], [841.89, 595.28], [notes[0]!.width_pt, notes[0]!.height_pt]] as const;
    const recreate = (body: string, compare_to: Record<string, unknown>, prefix = typst) => service.designTypst({ title: "Fixture recreation", typst: prefix + body, assets, compare_to });
    const passes = async (label: string, body: string, compare_to: Record<string, unknown>) => {
      const made = await recreate(body, compare_to);
      assert.equal(made.record.comparison!.pass, true, `${label}: ${JSON.stringify(made.record.comparison)}`);
      assert.equal(made.diffs.length, 0);
      return made;
    };

    const whole = await passes("recreation", pageCall("fixture1", ...a4) + pageCall("fixture2", ...landscape), { sources: [{ source_key: fixtureKey }] });
    assert.deepEqual(whole.record.comparison!.pages.map((p) => [p.page, p.source_page, p.size_match, p.text_chars]), [[1, 1, true, { source: 141, design: 141 }], [2, 2, true, { source: 40, design: 40 }]]);
    assert.deepEqual(whole.record.sizes, [[...a4], [...landscape]]);
    assert.deepEqual(whole.warnings, []);
    assert.deepEqual((await readdir(join(service.store.dir(whole.record.id), "typst"))).sort(), ["document.typ", "fixture1-1.png"], "only the Typst and its assets are readable; never the source PDF");

    // A careless recreation: a word left out and the title recolored.
    const broken = await recreate(pageCall("fixture1", ...a4), { sources: [{ source_key: fixtureKey, pages: [1] }] }, PREAMBLE + functions("fixture", fixture, "Paper").replace('rgb("#163b50")', 'rgb("#2050c0")'));
    const [check] = broken.record.comparison!.pages;
    assert.equal(check!.pass, false); assert.ok(check!.largest_patch_px! > 40 && check!.missing_pct! > 0);
    const paper = fixture[0]!.words!.find((w) => w.text === "Paper")!, title = fixture[0]!.words![0]!;
    const covers = (word: ReadWord & { y?: number; width?: number }) => check!.differences!.some((d) => d.x <= word.x + 2 && d.x + d.width >= word.x + 2 && d.y <= word.baseline && d.y + d.height >= word.baseline - 4);
    assert.ok(covers(paper) && covers(title), `differences mark the missing word and the recolored title: ${JSON.stringify(check!.differences)}`);
    assert.deepEqual(broken.diffs.map((d) => d.page), [1]);
    assert.equal(pngSize(broken.diffs[0]!.png).width, Math.ceil(a4[0] * cfg.dpi / 72));

    await passes("rotate", rotatedCall("fixture1", ...a4) + pageCall("fixture2", ...landscape), { sources: [{ source_key: fixtureKey }], pages: [{ page: 1, rotate: 90 }] });
    const merged = await passes("merge", pageCall("fixture1", ...a4) + pageCall("fixture2", ...landscape) + pageCall("notes1", ...notesSize), { sources: [{ source_key: fixtureKey }, { source_key: notesKey }] });
    await passes("reorder", pageCall("fixture2", ...landscape) + pageCall("fixture1", ...a4), { sources: [{ source_key: fixtureKey, pages: [2, 1] }] });
    const table = { x: 60, y: 135, width: 230, height: 70 };
    await passes("crop", `#page(width: ${table.width}pt, height: ${table.height}pt, margin: 0pt, place(top + left, dx: ${-table.x}pt, dy: ${-table.y}pt, block(width: ${a4[0]}pt, height: ${a4[1]}pt, fixture1())))\n`, { sources: [{ source_key: fixtureKey, pages: [1] }], pages: [{ page: 1, crop: table }] });
    await passes("cover page", `#page(width: ${a4[0]}pt, height: ${a4[1]}pt, align(center + horizon, text(size: 30pt, "Cover")))\n` + pageCall("fixture1", ...a4), { sources: [{ source_key: fixtureKey, pages: [1] }], pages: [{ page: 1, skip: true }] });
    const watermark = `, background: place(center + horizon, rotate(-45deg, text(size: 90pt, fill: rgb(200, 30, 30, 60), "DRAFT")))`;
    const marked = pageCall("fixture1", ...a4, watermark) + pageCall("fixture2", ...landscape, watermark);
    const area = (w: number, h: number) => ({ x: w / 2 - 200, y: h / 2 - 200, width: 400, height: 400, allow: "added" });
    await passes("watermark", marked, { sources: [{ source_key: fixtureKey }], pages: [{ page: 1, regions: [area(...a4)] }, { page: 2, regions: [area(...landscape)] }] });
    const unannounced = await recreate(marked, { sources: [{ source_key: fixtureKey }] });
    assert.equal(unannounced.record.comparison!.pass, false, "without its region the watermark is extra ink");
    assert.ok(unannounced.record.comparison!.pages.every((p) => p.extra_pct! > 0 && p.missing_pct === 0));

    // The merged recreation mixes portrait and landscape pages: its visual Word file keeps each page's size.
    const key = merged.documentKey;
    const visual = await service.export(key, "visual");
    assert.equal(visual.info.page_count, 3); assert.match(visual.info.verification, /All 3 pages checked/);
    // Its editable copy: text boxes and a Word table placed as on the pages, every
    // page checked. Page 2's turned note is a turned text box, which WordCraft's
    // renderer draws unturned, so that page is reported as differing.
    const copy = await service.export(key, "editable");
    assert.deepEqual(copy.info.pages!.map((p) => [p.page, p.pass, p.layout]), [[1, true, "structured"], [2, false, "lines"], [3, true, "structured"]], JSON.stringify(copy.info.pages));
    assert.match(copy.info.pages![1]!.notes!.join(), /turned text box/);
    assert.match(copy.info.verification, /2 of 3 match; page\(s\) 2 differ/);
    assert.ok(copy.info.warnings.some((w) => /Page\(s\) 2 do not match/.test(w)));
    const copyXml = strFromU8(unzipSync(await readFile(join(service.store.dir(merged.record.id), copy.info.file)))["word/document.xml"]!);
    assert.match(copyXml, /<wp:anchor [^>]*>(?:(?!<\/wp:anchor>).)*<wp:positionH relativeFrom="page">(?:(?!<\/wp:anchor>).)*<wps:txbx>(?:(?!<\/wp:anchor>).)*Quarterly/s, "text sits in page-anchored text boxes");
    assert.match(copyXml, /<w:tblpPr [^>]*w:horzAnchor="page"[^>]*\/>(?:(?!<\/w:tbl>).)*<w:trHeight [^>]*w:hRule="exact"(?:(?!<\/w:tbl>).)*Paper/s, "the ruled table is a Word table floating at its place");
    assert.match(copyXml, /<w:spacing [^>]*w:lineRule="exact"/);
    assert.match(copyXml, /<w:kern w:val="2"\/>/);
    assert.match(copyXml, /<a:xfrm rot="-?\d+"/, "the turned note's box is turned");
    assert.equal((copyXml.match(/<w:pgSz /g) ?? []).length, 3, "a section per page size change");
    for (const word of ["Quarterly fixture", "Paper", "colored", "Tilted note", "Quarterly notes"]) assert.ok(wordText(copyXml).includes(word), word);
    const zoom = await service.pagePreview(service.designPages(merged.record), 2, { x: 100, y: 100, width: 200, height: 100 }, 2);
    assert.deepEqual([pngSize(zoom.png).width, pngSize(zoom.png).height], [400, 200]);
    const { saved: files } = await service.saveFiles(key, ["pdf", "typst", "docx_visual"]);
    assert.equal(await readFile(files[1]!.path, "utf8"), typst + pageCall("fixture1", ...a4) + pageCall("fixture2", ...landscape) + pageCall("notes1", ...notesSize));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a Typst design's editable Word copy matches every page: columns, justified text, scripts, a header band, translucent and dashed shapes, a ruled table", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  try {
    const typst = [
      '#set page(paper: "us-letter", margin: (x: 54pt, y: 60pt), header: rect(width: 100%, height: 24pt, fill: rgb("#163B50"), inset: 6pt, text(fill: white, weight: "bold")[Annual report]))',
      '#set text(font: "Noto Sans", size: 10.5pt)', "#set par(justify: true)", '#set heading(numbering: "1.")',
      "= Introduction", "#lorem(60) Water is H#sub[2]O and E = mc#super[2], see note#super[1].",
      '#columns(2, gutter: 18pt)[== Left column\n#lorem(90)\n\n#rect(width: 100%, height: 20pt, radius: 4pt, fill: rgb("#EAF4F5"), stroke: (paint: rgb("#087E8B"), dash: "dashed"))\n== Right column\n#lorem(70) #box(fill: rgb(255, 0, 0, 80), width: 60pt, height: 12pt)]',
      '#table(columns: (120pt, 80pt), stroke: 0.8pt + rgb("#333333"), fill: (x, y) => if y == 0 { rgb("#EAF4F5") }, [*Item*], [*Cost*], [Paper], [4], [_Ink_], [9])',
      "- First point\n- Second point", '#align(right, text(size: 20pt, weight: "bold", fill: rgb("#BA3862"))[Closing title])',
      "#pagebreak()", "#lorem(300)",
    ].join("\n\n");
    const { record, documentKey } = await service.designTypst({ title: "Annual report", typst });
    assert.equal(record.pages, 2);
    const { info } = await service.export(documentKey, "editable");
    assert.deepEqual(info.pages!.map((p) => [p.pass, p.layout]), [[true, "structured"], [true, "structured"]], JSON.stringify(info.pages));
    assert.match(info.verification, /2 of 2 match\./);
    assert.ok(!info.warnings.some((w) => /do not match|Not installed/.test(w)), JSON.stringify(info.warnings));
    const dir = service.store.dir(record.id), xml = strFromU8(unzipSync(await readFile(join(dir, info.file)))["word/document.xml"]!);
    const boxes = (xml.match(/<wps:txbx>/g) ?? []).length, breaks = (xml.match(/<w:br\/>/g) ?? []).length;
    assert.ok(boxes >= 6 && boxes < 30 && breaks > 30, `lines grouped into paragraphs in a few text boxes: ${boxes} boxes, ${breaks} line breaks`);
    assert.match(xml, /<w:tblpPr /);
    assert.match(xml, /<w:spacing w:val="-?\d+"\/>/, "justified spaces carry character spacing");
    assert.match(xml, /<a:alpha val="\d+"\/>/, "the translucent box keeps its transparency");
    assert.match(xml, /<a:prstDash val="dash"\/>/, "the dashed outline stays dashed");
    for (const word of ["Annual report", "Introduction", "Left column", "Closing title", "Paper"]) assert.ok(wordText(xml).includes(word), word);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("user edits: Word and PDF edits map to exact blocks; proposals apart; copies, conflicts, revisions, replaced attempts and restored expired designs", { skip: !enabled, timeout: 300000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), dir = cfg.dataDir;
  await service.init();
  try {
    const spec = { title: "Edit probe", header: "Head text", blocks: [
      { type: "heading", level: 1, text: "Introduction" },
      { type: "paragraph", text: [{ text: "The quick brown fox jumps over the lazy dog. " }, { text: "Second span", italic: true }] },
      { type: "list", items: ["first item", "second item", "third item"] },
      { type: "table", headers: ["Item", "Cost"], rows: [["Paper", "4"], ["Ink", "9"]] },
      { type: "paragraph", text: "Closing paragraph." },
    ] };
    const first = await service.design(spec), key = first.documentKey;
    assert.deepEqual(first.record.positions!.map(([id, page]) => [id, page]), [["title", 1], [0, 1], [1, 1], [2, 1], [3, 1], [4, 1]], "Typst records where each block starts");
    const check = async (documentKey: string, paths?: string[]) => await service.checkUserEdits(documentKey, paths) as Record<string, any>;
    assert.equal((await check(key)).checked, 0, "nothing delivered yet");
    await service.export(key, "editable");
    const { saved } = await service.saveFiles(key, ["pdf", "docx_editable"]);
    const pdf = saved.find((s) => s.file === "pdf")!.path, docx = saved.find((s) => s.file === "docx_editable")!.path;
    assert.deepEqual((await check(key)).files.map((f: Record<string, unknown>) => f.status), ["unchanged", "unchanged"]);

    // The user's own edits in Word: a word changed, a word bolded, a paragraph added, a table cell edited, a list item deleted.
    await run(cfg.wordcraft, ["run", "--file", docx, "--cmd", 'select.text={"text":"quick"}', "--cmd", 'text.insert={"text":"slow"}',
      "--cmd", 'select.text={"text":"lazy"}', "--cmd", 'format.bold={"value":true}',
      "--cmd", 'select.text={"text":"Closing paragraph."}', "--cmd", "caret.end", "--cmd", "text.newParagraph", "--cmd", 'text.insert={"text":"A brand new paragraph."}',
      "--cmd", 'select.text={"text":"Paper"}', "--cmd", 'text.insert={"text":"Card"}',
      "--cmd", 'select.text={"text":"second item"}', "--cmd", "select.paragraph", "--cmd", "text.delete", "--save", docx], dir);
    const edited = await check(key), word = edited.files.find((f: Record<string, unknown>) => f.file === "docx_editable");
    assert.equal(word.status, "modified");
    const summary = (changes: Record<string, any>[]) => changes.map((c) => [c.type, c.what, c.where, c.before ?? null, c.after ?? null]);
    assert.deepEqual(summary(word.changes), [
      ["changed", "text", { block: 1, span: 0 }, "The quick brown fox jumps over the lazy dog. Second span", "The slow brown fox jumps over the lazy dog. Second span"],
      ["changed", "formatting", { block: 1, span: 0 }, "lazy", null],
      ["deleted", "text", { block: 2, item: 1 }, "second item", null],
      ["changed", "cell", { block: 3, row: 1, column: 0 }, "Paper", "Card"],
      ["inserted", "text", { after: { block: 4 } }, null, "A brand new paragraph."],
    ], JSON.stringify(word.changes));
    assert.deepEqual(word.changes[1].detail.after, [{ text: "lazy", bold: true }]);
    assert.ok(word.changes.every((c: Record<string, unknown>) => c.representable));

    // A copy elsewhere, with a reviewer's tracked change and comment: identified by the design property, proposals listed apart.
    const copy = join(dir, "Reviewed copy.docx");
    await run(cfg.wordcraft, ["run", "--file", docx, "--author", "Reviewer", "--cmd", 'review.trackChanges={"value":true}', "--cmd", 'select.text={"text":"Ink"}', "--cmd", 'text.insert={"text":"Toner"}',
      "--cmd", 'review.trackChanges={"value":false}', "--cmd", 'select.text={"text":"Closing"}', "--cmd", 'review.newComment={"text":"Shorter, please."}', "--save", copy], dir);
    const reviewed = (await check(key, [copy])).files.find((f: Record<string, unknown>) => f.path === copy);
    assert.deepEqual([reviewed.origin, reviewed.file, reviewed.revision, reviewed.changes.length], ["given", "docx_editable", 1, 5], "the copy carries the same edits");
    assert.deepEqual(reviewed.tracked_changes.map((t: Record<string, any>) => [t.where, t.if_accepted, t.changes.map((c: Record<string, string>) => [c.type, c.text, c.author])]), [[{ block: 3, row: 2, column: 0 }, "Toner", [["insert", "Toner", "Reviewer"], ["delete", "Ink", "Reviewer"]]]]);
    assert.deepEqual(reviewed.comments.map((c: Record<string, unknown>) => [c.text, c.on, c.where, c.author]), [["Shorter, please.", "Closing", { block: 4 }, "Reviewer"]]);

    // The PDF edited differently (a word changed to another word): placed by the recorded block starts, and a conflict.
    const other = await service.design({ ...spec, blocks: spec.blocks.map((b, i) => i === 1 ? { ...b, text: [{ text: "The speedy brown fox jumps over the lazy dog. " }, { text: "Second span", italic: true }] } : b) });
    await writeFile(pdf, await readFile(join(service.store.dir(other.record.id), "document.pdf")));
    const both = await check(key), pdfFile = both.files.find((f: Record<string, unknown>) => f.file === "pdf");
    assert.deepEqual(summary(pdfFile.changes), [["changed", "text", { block: 1, span: 0, page: 1 }, "quick", "speedy"]]);
    assert.deepEqual(both.conflicts.map((c: Record<string, any>) => [c.where, c.files.map((f: Record<string, any>) => f.edits[0])]), [[{ block: 1 }, [{ before: "quick", after: "speedy" }, { before: "quick", after: "slow" }]], [{ block: 2 }, [undefined, { before: "second item", after: "" }]], [{ block: 3 }, [undefined, { before: "Paper", after: "Card" }]], [{ block: 4 }, [undefined, { before: "", after: "A brand new paragraph." }]]]);

    // A revision folds the edits in; earlier revisions' files are still checked from the new key.
    const revised = await service.design({ ...spec, blocks: [...spec.blocks, { type: "paragraph", text: "A brand new paragraph." }] }, { revises: key });
    assert.deepEqual([revised.record.ancestors, service.view(revised.record, revised.documentKey).revision], [[first.record.id], 2]);
    const fromRevision = await check(revised.documentKey);
    assert.deepEqual(fromRevision.files.map((f: Record<string, unknown>) => [f.file, f.revision, f.status]), [["pdf", 1, "modified"], ["docx_editable", 1, "modified"]]);
    assert.match((await check(key)).superseded, /later revision/);
    // A failed attempt replaced by a retry is discarded; a saved one is kept.
    const attempt = await service.design({ ...spec, title: "Attempt" }, { revises: revised.documentKey });
    const retry = await service.design({ ...spec, title: "Retry" }, { replaces: attempt.documentKey });
    assert.deepEqual([retry.replaced, retry.record.ancestors], ["discarded", [revised.record.id, first.record.id]]);
    await assert.rejects(service.store.authorize(attempt.documentKey), /Unknown or expired/);
    const kept = await service.design({ ...spec, title: "Kept" }, { replaces: key });
    assert.match(kept.replaced!, /^kept/); assert.ok((await service.store.authorize(key)).pages);
    await assert.rejects(service.design(spec, { revises: key, replaces: key }), /not both/);

    // The first design expires: its key restores it from the ledger, edits are still found, and every tool works on it again.
    const record = await service.store.authorize(key);
    record.expiresAt = Date.now() - 1; await service.store.save(record); await service.store.cleanup();
    await assert.rejects(service.store.authorize(key), /Unknown or expired/);
    await rm(pdf);
    const restored = await check(key);
    assert.match(restored.restored, /restored from the edit ledger/);
    assert.deepEqual(restored.files.map((f: Record<string, unknown>) => [f.file, f.status]), [["pdf", "missing"], ["docx_editable", "modified"]]);
    const back = await service.authorize(key);
    assert.deepEqual([back.pages, back.exports.editable?.file, (await service.pageImage(back, 1)).length > 1000], [1, "document-editable.docx", true]);
    assert.equal((await service.export(key, "editable")).info.bookmarks, true, "the saved export came back with it");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("user edits to a Typst design: its Word copy's text boxes, its PDF and its saved Typst map to the Typst lines", { skip: !enabled, timeout: 240000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), dir = cfg.dataDir;
  await service.init();
  try {
    const words = [["Quarterly", 72, 90, 18, true], ["report", 165, 90, 18, true], ["Revenue", 72, 130, 11, false], ["grew", 120, 130, 11, false], ["strongly", 148, 130, 11, false], ["Costs", 72, 400, 11, false], ["fell", 105, 400, 11, false]]
      .map(([text, x, baseline, size, bold]) => ({ text: text as string, x: x as number, baseline: baseline as number, size: size as number, font: "NotoSans", bold: bold as boolean, color: "#000000" }));
    const page = (w: typeof words) => PREAMBLE + pageFunction("p1", { page: 1, width_pt: 595.28, height_pt: 841.89, words: w, vectors: [{ kind: "rect", x: 72, y: 200, width: 100, height: 20, fill: "#087e8b", stroke: null }] }, () => "") + pageCall("p1", 595.28, 841.89);
    const { record, documentKey } = await service.designTypst({ title: "Typst probe", typst: page(words) });
    await service.export(documentKey, "editable");
    const { saved } = await service.saveFiles(documentKey, ["pdf", "docx_editable", "typst"]);
    const [pdf, docx, typ] = ["pdf", "docx_editable", "typst"].map((f) => saved.find((s) => s.file === f)!.path) as [string, string, string];
    // Word's own commands can't reach text boxes: edit the copy through WordCraft's JSON.
    await run(cfg.wordcraft, ["convert", docx, join(dir, "copy.json")], dir);
    const json = JSON.parse(await readFile(join(dir, "copy.json"), "utf8"));
    replaceText(json, "strongly", "slowly"); formatText(json, "Costs", { italic: true });
    await writeFile(join(dir, "copy.json"), JSON.stringify(json));
    await run(cfg.wordcraft, ["convert", join(dir, "copy.json"), docx], dir);
    await writeFile(typ, (await readFile(typ, "utf8")).replace('"fell"', '"rose"'));
    const changedPdf = await service.designTypst({ title: "Edited PDF", typst: page(words.map((w) => w.text === "grew" ? { ...w, text: "rose" } : w)) });
    await writeFile(pdf, await readFile(join(service.store.dir(changedPdf.record.id), "document.pdf")));
    const result = await service.checkUserEdits(documentKey) as Record<string, any>, of = (file: string) => result.files.find((f: Record<string, unknown>) => f.file === file).changes as Record<string, any>[];
    const source = (await service.typstSource(record)).typst, lineOf = (word: string) => source.split("\n").findIndex((l) => l.includes(`"${word}"`)) + 1;
    assert.deepEqual(of("docx_editable").map((c) => [c.what, c.where.page, c.where.typst.map((t: { line: number }) => t.line)]), [["text", 1, [lineOf("strongly")]], ["formatting", 1, [lineOf("Costs")]]]);
    assert.deepEqual(of("pdf").map((c) => [c.before, c.after, c.where.typst.map((t: { line: number }) => t.line)]), [["grew", "rose", [lineOf("grew")]]]);
    assert.deepEqual(of("typst").map((c) => [c.where.line, c.after.includes('"rose"')]), [[lineOf("fell"), true]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// Dark pixels in a rectangle of a page image.
const darkIn = (png: PNG, r: { x: number; y: number; width: number; height: number }) => {
  let n = 0;
  for (let y = Math.max(0, Math.round(r.y)); y < Math.min(png.height, Math.round(r.y + r.height)); y++) for (let x = Math.max(0, Math.round(r.x)); x < Math.min(png.width, Math.round(r.x + r.width)); x++) {
    const i = (y * png.width + x) * 4; if (png.data[i]! + png.data[i + 1]! + png.data[i + 2]! < 300) n++;
  }
  return n;
};
// A form's recreation from what read_source reads (reference/forms.md): every
// page without what its fields draw, its images as exported, for compare_to form.
async function recreateForm(service: DocumentService, source_key: string) {
  const read = async (mode: "words" | "vectors" | "images") => ((await service.sources.read(source_key, mode)) as { pages: Record<string, any>[] }).pages;
  const [words, vectors, images] = [await read("words"), await read("vectors"), await read("images")];
  const pages: ReadPage[] = words.map((p, i) => ({ page: i + 1, width_pt: p.width_pt, height_pt: p.height_pt, words: p.words, vectors: vectors[i]!.vectors, images: images[i]!.images }));
  const assets = [...new Map(images.flatMap((p) => p.images as ReadImage[]).map((i) => [basename(i.path), { name: basename(i.path), path: i.path }])).values()];
  return { pages, typst: formTypst(pages), assets };
}
// A PDF's fields as pdf.js reads them.
async function formFieldsOf(bytes: Uint8Array, pdfjsData: string) {
  const doc = await loadPdf(bytes.slice(), pdfjsData);
  try { return await formFields(doc); } finally { await doc.loadingTask.destroy(); }
}
test("forms: a fillable form recreated under the strict form check, its fields copied into the recreation and filled (Unicode in Noto Sans), read back, previewed and zoomed page by page, copied to Word, saved, edited in a viewer, revised from its recreation, restored and flattened", { skip: !enabled, timeout: 300000 }, async () => {
  const cfg = await testConfig(bundledFonts.length ? { fontPaths: bundledFonts } : {}), service = new DocumentService(cfg), dir = cfg.dataDir;
  await service.init();
  try {
    await writeFile(join(dir, "pages.typ"), fillablePagesTypst);
    await run(cfg.typst, ["compile", ...cfg.fontPaths.flatMap((p) => ["--font-path", p]), "pages.typ", "pages.pdf"], dir);
    await writeFile(join(dir, "application.pdf"), await fillableForm(new Uint8Array(await readFile(join(dir, "pages.pdf")))));
    const { sources } = await service.sources.open([{ path: join(dir, "application.pdf") }]), opened = sources[0] as Record<string, any>;
    assert.equal(opened.status, "ok", opened.error);
    assert.deepEqual([opened.has_form_fields, opened.fillable_fields], [true, 7]);
    const fields = ((await service.sources.read(opened.source_key, "fields")) as { pages: Record<string, any>[] }).pages;
    const office = fields[0]!.fields.find((f: Record<string, any>) => f.field_id === "office.use"), px = cfg.dpi / 72;
    const scaled = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x * px + 4, y: b.y * px + 4, width: b.width * px - 8, height: b.height * px - 8 });
    // Typst draws no annotations; the source preview renders the view copy, so the read-only value shows.
    const source = await service.store.authorizeSource(opened.source_key), sourcePage = PNG.sync.read((await service.pagePreview(service.sources.pageSource(source), 1)).png);
    assert.ok(darkIn(sourcePage, scaled(office.box)) > 50, "the field's current value is drawn in the source preview");
    const nameBox = fields[0]!.fields.find((f: Record<string, any>) => f.field_id === "applicant.name").box;
    assert.equal(darkIn(sourcePage, scaled(nameBox)), 0, "the empty field is empty");

    // Step 2: the recreation. Drawing what the fields draw fails the strict check (it is compared without them); leaving it out passes.
    const name = bundledFonts.length ? "Łukasz Żółć" : "Ada Lovelace";
    const values = [{ field_id: "applicant.name", page: 1, value: name }, { field_id: "agree", page: 1, value: "Yes" }, { field_id: "color", page: 1, value: "Blue" }, { field_id: "country", page: 1, value: "CA" }, { field_id: "code", page: 2, value: "AB12" }];
    await assert.rejects(service.fillForm({ source_key: opened.source_key, values }), /Pass both source_key[\s\S]*recreation_key[\s\S]*form: true/);
    const { pages, typst } = await recreateForm(service, opened.source_key);
    assert.ok(pages[0]!.words!.some((w) => w.text === "X12" && w.field) && pages[0]!.words!.some((w) => w.text === "Name" && !w.field));
    const careless = await service.designTypst({ title: "application", typst: formTypst(pages.map((p) => ({ ...p, words: p.words!.map(({ field, ...w }) => w), vectors: p.vectors!.map(({ field, ...v }) => v) }))), compare_to: { sources: [{ source_key: opened.source_key }], form: true } });
    assert.deepEqual([careless.record.comparison!.pass, careless.record.comparison!.form, careless.record.form_source], [false, true, undefined]);
    assert.ok(careless.record.comparison!.pages[0]!.extra_pct! > 1, "the fields' borders and values are extra ink");
    await assert.rejects(service.fillForm({ source_key: opened.source_key, recreation_key: careless.documentKey, values }), /not a form recreation that passed the strict form check/);
    const recreated = await service.designTypst({ title: "application", typst, compare_to: { sources: [{ source_key: opened.source_key }], form: true }, replaces: careless.documentKey });
    const comparison = recreated.record.comparison!;
    assert.deepEqual([comparison.pass, comparison.form, comparison.tolerance_px, comparison.pages.length], [true, true, 2, 2], JSON.stringify(comparison));
    const recreation_key = recreated.documentKey;

    // Step 3: filled on the recreation, the form's own fields copied in.
    await assert.rejects(service.fillForm({ source_key: opened.source_key, recreation_key, values: [...values, { field_id: "langs", page: 1, value: "Latin" }, { field_id: "color", page: 2, value: "Red" }] }), /3 problem\(s\); nothing was written[\s\S]*Latin[\s\S]*more than once[\s\S]*not page 2/);
    const filled = await service.fillForm({ source_key: opened.source_key, recreation_key, values });
    const { record, documentKey } = filled;
    assert.deepEqual([record.kind, record.pages, record.title, filled.filled, filled.unfilled_required, record.view], ["pdf", 2, "application (filled)", 5, undefined, "view.pdf"]);
    assert.deepEqual(filled.read_back, [
      { field_id: "applicant.name", page: 1, value: name }, { field_id: "office.use", page: 1, value: "X12", not_given: true }, { field_id: "agree", page: 1, value: "Yes" },
      { field_id: "color", page: 1, value: "Blue" }, { field_id: "country", page: 1, value: "CA" }, { field_id: "code", page: 2, value: "AB12" },
    ], "the values as the filled PDF holds them, and the form's own");
    const page1 = PNG.sync.read(await service.pageImage(record, 1));
    assert.ok(darkIn(page1, scaled(nameBox)) > 200, "the filled value shows in the design's preview");
    assert.ok(darkIn(page1, scaled(office.box)) > 50);
    // Other pages render on first use; zooms re-render from the view copy.
    const page2 = await service.pagePreview(service.designPages(record), 2);
    assert.ok(darkIn(PNG.sync.read(page2.png), { x: 100 * px, y: (792 - 722) * px, width: 100 * px, height: 22 * px }) > 50, "page 2's value");
    const zoom = await service.pagePreview(service.designPages(record), 1, { x: Math.round(nameBox.x * px), y: Math.round(nameBox.y * px), width: Math.round(nameBox.width * px), height: Math.round(nameBox.height * px) }, 3);
    assert.deepEqual(zoom.crop, { x: Math.round(nameBox.x * px), y: Math.round(nameBox.y * px), width: Math.round(nameBox.width * px), height: Math.round(nameBox.height * px) });
    assert.ok(darkIn(PNG.sync.read(zoom.png), { x: 0, y: 0, width: 10000, height: 10000 }) > 1000, "the zoomed value is sharp lettering");
    // The filled PDF is the Typst recreation, still fillable, with the form's fields where the form has them.
    const delivered = await readFile(join(service.store.dir(record.id), "document.pdf")), reread = await PDFDocument.load(delivered);
    assert.match((await PDFDocument.load(delivered, { updateMetadata: false })).getCreator() ?? "", /Typst/, "made by Typst, not the original");
    assert.deepEqual([reread.getForm().getTextField("applicant.name").getText(), reread.getForm().getCheckBox("agree").isChecked(), reread.getForm().getFields().length], [name, true, 7]);
    const placed = (await readPdfPages(new Uint8Array(delivered), cfg.pdfjsData, 5)).flatMap((p) => p.words).filter((w) => !w.field).map((w) => w.text);
    assert.deepEqual(placed, ["Name"], "the recreation's own text; the values are the fields'");
    const before = (await service.sources.formFields(source)).map((f) => [f.field_id, f.page, f.rect ?? f.radio_options!.map((o) => o.rect)]);
    const after = (await formFieldsOf(new Uint8Array(delivered), cfg.pdfjsData)).map((f) => [f.field_id, f.page, f.rect ?? f.radio_options!.map((o) => o.rect)]);
    assert.deepEqual(after, before, "every field at the form's place");
    assert.deepEqual(service.view(record, documentKey).saveable_files, ["pdf"]);
    await assert.rejects(service.saveFiles(documentKey, ["pdf", "typst"]), /delivered as its PDF/);

    // A Word copy on request: the view copy's pages rebuilt, values as text.
    const { info } = await service.export(documentKey, "editable");
    assert.equal(info.pages?.length, 2); assert.match(info.verification, /of 2 match/);
    const xml = strFromU8(unzipSync(await readFile(join(service.store.dir(record.id), info.file)))["word/document.xml"]!);
    assert.ok(wordText(xml).includes(name.split(" ")[0]!) && wordText(xml).includes("Canada"), "values are text in the Word copy");

    // Saved, then changed in a viewer: the field edit is found and is revisable, from the recreation the filled form keeps.
    const saved = await service.saveFiles(documentKey, ["pdf"]);
    assert.equal(saved.edit_tracking, undefined);
    const edited = await PDFDocument.load(await readFile(saved.saved[0]!.path));
    edited.getForm().getTextField("code").setText("ZZ99");
    await writeFile(saved.saved[0]!.path, await edited.save());
    const check = await service.checkUserEdits(documentKey);
    const file = check.files[0] as Record<string, any>;
    assert.equal(file.status, "modified");
    assert.deepEqual(file.changes.filter((c: Record<string, any>) => c.what === "field").map((c: Record<string, any>) => [c.where.field, c.before, c.after, c.representable]), [["code", "AB12", "ZZ99", true]]);
    const changed = values.map((v) => v.field_id === "code" ? { ...v, value: "ZZ99" } : v);
    const revised = await service.fillForm({ values: changed, revises: documentKey });
    assert.equal(service.view(revised.record, revised.documentKey).revision, 2);
    const form = (revised.record as { form: { tool: string; source: string; values: unknown[] } }).form;
    assert.deepEqual([form.tool, form.source, form.values.length, revised.record.title], ["fill_form", "application.pdf", 5, "application (filled)"]);
    assert.ok(revised.read_back.some((f) => f.field_id === "code" && f.value === "ZZ99"));

    // Expired: restored from the ledger with its key; pages render again on demand, and it is revised from the base the ledger kept.
    await service.store.remove(record.id);
    const restored = await service.authorize(documentKey);
    assert.equal(restored.kind, "pdf");
    assert.ok(darkIn(PNG.sync.read(await service.pageImage(restored, 1)), scaled(nameBox)) > 200);
    await service.store.remove(record.id);
    assert.equal((await service.fillForm({ values: changed, revises: documentKey })).record.pages, 2, "revised after expiry, from the ledger");

    // Flattened on request: values fixed in the page content, no fields left.
    const flat = await service.fillForm({ source_key: opened.source_key, recreation_key, values, flatten: true });
    const flatPdf = await PDFDocument.load(await readFile(join(service.store.dir(flat.record.id), "document.pdf")));
    assert.equal(flatPdf.getForm().getFields().length, 0);
    assert.equal(flat.record.view, null, "nothing left to draw for previews");
    assert.ok(flat.read_back.some((f) => f.field_id === "code" && f.value === "AB12"), "read back before flattening");
    assert.ok(darkIn(PNG.sync.read(await service.pageImage(flat.record, 1)), scaled(nameBox)) > 200);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("forms without fields: recreated with their JPEG logo copied byte for byte, structure read, boxes in image pixels checked with a validation image, entries written on the recreation where they belong and read back", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), dir = cfg.dataDir;
  await service.init();
  try {
    await writeFile(join(dir, "logo.jpg"), jpegLogo);
    await writeFile(join(dir, "flat.typ"), `${flatFormTypst}#place(top + left, dx: 480pt, dy: 48pt, image("logo.jpg", width: 64pt, height: 48pt))\n`);
    await run(cfg.typst, ["compile", ...cfg.fontPaths.flatMap((p) => ["--font-path", p]), "flat.typ", "flat.pdf"], dir);
    const { sources } = await service.sources.open([{ path: join(dir, "flat.pdf") }]), opened = sources[0] as Record<string, any>;
    assert.deepEqual([opened.status, opened.has_form_fields, opened.fillable_fields], ["ok", false, undefined]);
    const structure = ((await service.sources.read(opened.source_key, "form_structure")) as { pages: Record<string, any>[] }).pages[0]!;
    const label = (text: string) => structure.labels.find((l: Record<string, any>) => l.text === text);
    assert.ok(label("Last") && label("First") && label("Yes"));
    assert.deepEqual(structure.lines.map((l: Record<string, number>) => [l.y, l.x0, l.x1]), [[112, 140, 340], [112, 420, 540], [130, 50, 562], [160, 50, 562]]);
    assert.deepEqual(structure.checkboxes.map((c: Record<string, number>) => [c.x0, c.top, c.center_x, c.center_y]), [[160, 140, 164.5, 144.5], [200, 140, 204.5, 144.5]]);
    assert.deepEqual(structure.row_boundaries, [{ row_top: 130, row_bottom: 160, row_height: 30 }]);

    // The recreation: the form's own JPEG, exported and placed byte for byte; any other image is refused.
    const { typst, assets } = await recreateForm(service, opened.source_key);
    assert.equal(assets.length, 1); assert.deepEqual(await readFile(assets[0]!.path), jpegLogo);
    await writeFile(join(cfg.imageDir, "drawn.png"), PNG.sync.write(new PNG({ width: 8, height: 6 })));
    await assert.rejects(service.designTypst({ title: "flat", typst, assets: [...assets, { name: "drawn.png", path: join(cfg.imageDir, "drawn.png") }], compare_to: { sources: [{ source_key: opened.source_key }], form: true } }), /drawn\.png is not an image read_source exported from this form/);
    const recreated = await service.designTypst({ title: "flat", typst, assets, compare_to: { sources: [{ source_key: opened.source_key }], form: true } });
    assert.deepEqual([recreated.record.comparison!.pass, recreated.record.comparison!.form], [true, true], JSON.stringify(recreated.record.comparison));
    const jpegs = async (pdf: string) => [...(await PDFDocument.load(await readFile(pdf))).context.enumerateIndirectObjects()].map(([, o]) => o).filter((o): o is PDFRawStream => o instanceof PDFRawStream && o.dict.get(PDFName.of("Filter"))?.toString() === "/DCTDecode").map((o) => Buffer.from(o.contents));
    assert.deepEqual(await jpegs(join(service.store.dir(recreated.record.id), "document.pdf")), [jpegLogo], "the recreation holds the form's JPEG unchanged");

    // Approach B: boxes in pixels of the full page image (144 DPI: two per point), measured on the form.
    const preview = await service.pagePreview(service.sources.pageSource(await service.store.authorizeSource(opened.source_key)), 1), k = preview.page_width / 612;
    const px = (b: number[]) => b.map((v) => Math.round(v * k));
    const fields = { pages: [{ page_number: 1, image_width: preview.page_width, image_height: preview.page_height }], form_fields: [
      { page_number: 1, description: "Last name", field_label: "Last name", label_bounding_box: px([72, 98, 119, 109.5]), entry_bounding_box: px([142, 96, 340, 112]), entry_text: { text: "Simpson" } },
      { page_number: 1, description: "First name", field_label: "First name", label_bounding_box: px([360, 98, 408, 109.5]), entry_bounding_box: px([422, 96, 540, 112]), entry_text: { text: "Homer Jay" } },
      { page_number: 1, description: "Member before: Yes", field_label: "Yes", label_bounding_box: px([172, 138, 189, 149]), entry_bounding_box: px([160, 140, 169, 149]), entry_text: { text: "X", font_size: 8 } },
    ] };
    const checked = await service.checkFormBoxes({ source_key: opened.source_key, fields, preview_page: 1 });
    assert.deepEqual([checked.result.valid, checked.result.coordinate_system, checked.result.errors], [true, "image", []]);
    const validation = PNG.sync.read(checked.png!), at = (x: number, y: number) => [...validation.data.subarray((Math.round(y * k) * validation.width + Math.round(x * k)) * 4, (Math.round(y * k) * validation.width + Math.round(x * k)) * 4 + 3)];
    assert.deepEqual(at(240, 96), [255, 0, 0], "entry boxes outlined red"); assert.deepEqual(at(90, 98), [0, 0, 255], "label boxes blue");
    await assert.rejects(service.annotateForm({ source_key: opened.source_key, fields }), /Pass both source_key/);
    const made = await service.annotateForm({ source_key: opened.source_key, recreation_key: recreated.documentKey, fields });
    assert.deepEqual(made.written.map((w) => [w.box_pt, w.read_back]), [[[142, 96, 340, 112], "Simpson"], [[422, 96, 540, 112], "Homer Jay"], [[160, 140, 169, 149], "X"]], "pixels converted to points, and the text read back");
    const document = join(service.store.dir(made.record.id), "document.pdf"), pdfWords = (await readPdfPages(new Uint8Array(await readFile(document)), cfg.pdfjsData, 5))[0]!.words;
    const word = (t: string) => pdfWords.find((w) => w.text === t)!;
    assert.ok(word("Simpson").x >= 142 && word("Simpson").y >= 96 && word("Simpson").y + word("Simpson").height <= 113, JSON.stringify(word("Simpson")));
    assert.ok(word("Jay").x > 422 && word("Jay").x + word("Jay").width < 540);
    assert.ok(Math.abs(word("X").x + word("X").width / 2 - 164.5) < 0.6, "the checkbox mark is centered in its box");
    assert.deepEqual(await jpegs(document), [jpegLogo], "the filled form still holds the form's JPEG unchanged");
    const page = PNG.sync.read(await service.pageImage(made.record, 1));
    assert.ok(darkIn(page, { x: 142 * k, y: 98 * k, width: 60 * k, height: 12 * k }) > 100, "the entry is drawn on the page");
    assert.equal(made.record.view, null, "drawn text needs no view copy");
    const saved = await service.saveFiles(made.documentKey, ["pdf"]);
    assert.equal(((await service.checkUserEdits(made.documentKey)).files[0] as Record<string, unknown>).status, "unchanged");
    assert.match(saved.saved[0]!.path, /flat \(filled\)\.pdf$/);
    // A revision writes the complete entries again on the same recreation.
    const again = await service.annotateForm({ fields: { ...fields, form_fields: fields.form_fields.map((f, i) => i === 1 ? { ...f, entry_text: { text: "Homer" } } : f) }, revises: made.documentKey });
    assert.deepEqual(again.written.map((w) => w.read_back), ["Simpson", "Homer", "X"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// Protected, damaged and scanned files, with the bundled qpdf (QPDF_BIN) and OCR data (DOCULIZER_TESSDATA).
const memoTypst = `#set page(width: 420pt, height: 300pt, margin: 36pt)\n#set text(size: 14pt)\n= Quarterly memo\n\nInvoice number 48213 is due on 12 March 2026.\n\nThe library opens at nine every weekday.\n`;
async function memoPdf(cfg: Awaited<ReturnType<typeof testConfig>>, dir: string, name = "memo.pdf", typst = memoTypst) {
  await writeFile(join(dir, `${name}.typ`), typst);
  await run(cfg.typst, ["compile", "--root", dir, `${name}.typ`, name], dir);
  return join(dir, name);
}
test("passwords: protected PDFs and Word files unlocked only with the user's password, restrictions honoured, nothing kept", { skip: !enabled, timeout: 300000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), work = join(cfg.dataDir, "work");
  await service.init(); await mkdir(work);
  const secrets = ["open-sesame 1", "owner key 2", "wrong guess 3"], [user, owner, wrong] = secrets as [string, string, string];
  try {
    const memo = await memoPdf(cfg, work), qpdf = (args: string[]) => run(cfg.qpdf, args, work);
    // Test files are protected here with qpdf's own command line (test data only).
    await qpdf([memo, "--encrypt", `--user-password=${user}`, `--owner-password=${owner}`, "--bits=256", "--", join(work, "user.pdf")]);
    await qpdf([memo, "--encrypt", `--owner-password=${owner}`, "--bits=256", "--modify-other=n", "--extract=n", "--form=n", "--annotate=n", "--", join(work, "restricted.pdf")]);
    const opened = await service.sources.open([
      { path: join(work, "user.pdf") }, { path: join(work, "user.pdf"), password: wrong }, { path: join(work, "user.pdf"), password: user },
      { path: join(work, "user.pdf"), password: owner }, { path: join(work, "restricted.pdf") }, { path: memo, password: user },
    ]);
    const [none, bad, withUser, withOwner, restricted, plain] = opened.sources as Record<string, any>[];
    assert.deepEqual([none!.status, none!.encrypted], ["error", true]); assert.match(none!.error, /Ask the user for the password[\s\S]*Never guess/);
    assert.deepEqual([bad!.status, bad!.encrypted], ["error", true]); assert.match(bad!.error, /not correct/);
    assert.equal(withUser!.status, "ok"); assert.deepEqual([withUser!.protection.unlocked_with, withUser!.protection.method, withUser!.encrypted], ["user password", "AESv3", true]);
    assert.equal(withOwner!.protection.unlocked_with, "owner password");
    assert.deepEqual([restricted!.status, restricted!.protection.unlocked_with, restricted!.protection.permissions.modify, restricted!.protection.permissions.form], ["ok", "no password", false, false]);
    assert.match(restricted!.protection.restrictions, /modify[\s\S]*form[\s\S]*owner password/);
    assert.match(plain!.notes.join(" "), /not protected: the password was not needed/);
    assert.ok(!secrets.some((s) => JSON.stringify(opened).includes(s)), "no result repeats a password");
    assert.match(((await service.sources.read(withUser!.source_key, "text")) as Record<string, any>).pages[0].text, /Invoice number 48213/);
    // An unprotected copy needs the owner password when the author restricts the file; filling likewise.
    await assert.rejects(service.useSourcePdf(restricted!.source_key, undefined, {}), /doesn't allow an unprotected copy without its owner password/);
    const unlocked = await service.useSourcePdf(withUser!.source_key, undefined, {});
    assert.equal(unlocked.record.title, "user (unlocked)"); assert.match(unlocked.notes.join(" "), /not encrypted/);
    assert.equal(await run(cfg.qpdf, ["--show-encryption", join(service.store.dir(unlocked.record.id), "document.pdf")], work).then((o) => o.trim()), "File is not encrypted");
    const form = join(work, "form.pdf");
    await writeFile(join(work, "pages.typ"), fillablePagesTypst);
    await run(cfg.typst, ["compile", "pages.typ", "pages.pdf"], work);
    await writeFile(join(work, "open-form.pdf"), await fillableForm(new Uint8Array(await readFile(join(work, "pages.pdf")))));
    await qpdf([join(work, "open-form.pdf"), "--encrypt", `--owner-password=${owner}`, "--bits=256", "--form=n", "--annotate=n", "--", form]);
    const [locked, lifted] = (await service.sources.open([{ path: form }, { path: form, password: owner }])).sources as Record<string, any>[];
    assert.equal(locked!.fillable_fields, 7, "a restricted form still reads");
    await assert.rejects(service.fillForm({ source_key: locked!.source_key, values: [{ field_id: "applicant.name", page: 1, value: "Ada" }] }), /doesn't allow filling in its form/);
    const recreated = await service.designTypst({ title: "form", typst: (await recreateForm(service, lifted!.source_key)).typst, compare_to: { sources: [{ source_key: lifted!.source_key }], form: true } });
    assert.equal(recreated.record.comparison!.pass, true, JSON.stringify(recreated.record.comparison));
    const filled = await service.fillForm({ source_key: lifted!.source_key, recreation_key: recreated.documentKey, values: [{ field_id: "applicant.name", page: 1, value: "Ada" }] });
    assert.match(filled.notes.join(" "), /original PDF is protected; this copy is not encrypted/);
    // A Word file encrypted by WordCraft: its password goes to WordCraft as a private file.
    await writeFile(join(work, "note.md"), "# Private note\n\nThe vault code is in the drawer.\n");
    await run(cfg.wordcraft, ["run", "--file", "note.md", "--cmd", `file.encrypt=${JSON.stringify({ password: user })}`, "--save", "note.docx"], work);
    const words = (await service.sources.open([{ path: join(work, "note.docx") }, { path: join(work, "note.docx"), password: wrong }, { path: join(work, "note.docx"), password: user }])).sources as Record<string, any>[];
    assert.deepEqual(words.map((w) => [w.status, w.kind, w.encrypted]), [["error", "docx", true], ["error", "docx", true], ["ok", "docx", true]]);
    assert.match(words[1]!.error, /not correct/);
    assert.match(((await service.sources.read(words[2]!.source_key, "text")) as Record<string, any>).pages[0].text, /vault code/);
    // Nothing of any password is left in Doculizer's storage.
    for (const entry of await readdir(cfg.dataDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      assert.ok(!entry.name.startsWith(".secret-"), `a password file was left: ${entry.name}`);
      if (/\.(json|typ|txt|md)$/.test(entry.name) && !entry.parentPath.startsWith(work)) { const text = await readFile(join(entry.parentPath, entry.name), "utf8"); assert.ok(!secrets.some((s) => text.includes(s)), `${entry.name} holds a password`); }
    }
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("protect_pdf and optimize_pdf: AES-256 copies verified with the password, optimized copies checked; saved and tracked", { skip: !enabled, timeout: 240000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), work = join(cfg.dataDir, "work");
  await service.init(); await mkdir(work);
  const user = "blue Heron 42", owner = "owner-only-7";
  try {
    const { documentKey, record } = await service.design({ ...sample(), title: "Board pack", blocks: Array.from({ length: 30 }, (_, i) => ({ type: "paragraph", text: `Paragraph ${i + 1}: the quarterly figures and the minutes of the meeting.` })) });
    const optimized = await service.optimizePdf(documentKey, true, true);
    assert.equal(optimized.optimized.linearized, true); assert.ok(optimized.optimized.bytes_before > 0 && optimized.optimized.bytes_after > 0);
    const dir = service.store.dir(record.id), check = await run(cfg.qpdf, ["--check", "document-optimized.pdf"], dir);
    assert.match(check, /File is linearized/); assert.match(check, /No syntax or stream encoding errors/);
    const { copy } = await service.protectPdf(documentKey, user, owner, { print: "low", modify: false, extract: false, annotate: true, form: true, assemble: false });
    assert.deepEqual([copy.from, copy.owner_password, copy.permissions?.print], ["optimized", true, "low"]);
    assert.deepEqual(service.view(await service.authorize(documentKey), documentKey).saveable_files, ["pdf", "typst", "spec", "pdf_protected", "pdf_optimized"]);
    const saved = (await service.saveFiles(documentKey, ["pdf_protected", "pdf_optimized"])).saved;
    assert.deepEqual(saved.map((s) => s.path), [join(cfg.outputDir, "Board pack (protected).pdf"), join(cfg.outputDir, "Board pack (optimized).pdf")]);
    // Verified independently: qpdf with the password from a file.
    await writeFile(join(work, "pw"), `${user}\n`, { mode: 0o600 });
    const shown = await run(cfg.qpdf, ["--password-file=pw", "--show-encryption", saved[0]!.path], work);
    for (const line of ["R = 6", "file encryption method: AESv3", "Supplied password is user password", "print low resolution: allowed", "print high resolution: not allowed", "modify other: not allowed", "extract for any purpose: not allowed", "modify annotations: allowed", "modify document assembly: not allowed"]) assert.ok(shown.includes(line), `${line} in:\n${shown}`);
    const [closed, open] = (await service.sources.open([{ path: saved[0]!.path }, { path: saved[0]!.path, password: user }])).sources as Record<string, any>[];
    assert.deepEqual([closed!.encrypted, open!.status, open!.protection.permissions], [true, "ok", { print: "low", modify: false, extract: false, annotate: true, form: true, assemble: false }]);
    // Without an owner password the restrictions can't be lifted: a random one nobody knows.
    const again = await service.protectPdf(documentKey, user, undefined, { print: "none", modify: true, extract: true, annotate: true, form: true, assemble: true });
    assert.equal(again.copy.owner_password, false);
    await assert.rejects(service.protectPdf(documentKey, user, user, { print: "full", modify: true, extract: true, annotate: true, form: true, assemble: true }), /must differ/);
    // Saved copies are tracked: unchanged until the user edits them.
    const edits = await service.checkUserEdits(documentKey);
    assert.deepEqual(edits.files.map((f) => [(f as Record<string, unknown>).file, (f as Record<string, unknown>).status]), [["pdf_protected", "unchanged"], ["pdf_optimized", "unchanged"]]);
    for (const text of [await readFile(join(dir, "record.json"), "utf8"), ...await Promise.all((await readdir(service.ledger.dir(record.id), { recursive: true })).filter((f) => f.endsWith(".json")).map((f) => readFile(join(service.ledger.dir(record.id), f), "utf8")))]) assert.ok(!text.includes(user) && !text.includes(owner), "no password is recorded");
    assert.ok(!(await readdir(dir)).some((f) => f.startsWith(".secret-") || f.startsWith("protect-")));
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("damaged PDFs: a truncated file repaired by qpdf; a broken one beyond repair recovered from its bytes", { skip: !enabled, timeout: 240000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), work = join(cfg.dataDir, "work");
  await service.init(); await mkdir(work);
  try {
    const memo = (await readFile(await memoPdf(cfg, work))).toString("latin1");
    // Truncated: the download stopped before startxref.
    await writeFile(join(work, "truncated.pdf"), Buffer.from(memo.slice(0, memo.lastIndexOf("startxref")), "latin1"));
    // A bad cross-reference table: every offset wrong.
    await writeFile(join(work, "bad-xref.pdf"), Buffer.from(memo.replace(/^(\d{10}) (\d{5}) n/gm, (_, o: string, g: string) => `${String(Number(o) + 7).padStart(10, "0")} ${g} n`), "latin1"));
    // Beyond repair: garbage over the catalog and everything after it.
    const catalog = memo.lastIndexOf("obj", memo.indexOf("/Type/Catalog"));
    await writeFile(join(work, "garbage.pdf"), Buffer.from(memo.slice(0, memo.lastIndexOf("\n", catalog)) + "\n" + "\u0000ÿgarbage%%".repeat(80), "latin1"));
    const [truncated, badXref, garbage] = (await service.sources.open(["truncated.pdf", "bad-xref.pdf", "garbage.pdf"].map((f) => ({ path: join(work, f) })))).sources as Record<string, any>[];
    assert.equal(garbage!.status, "damaged");
    const checked = await service.sources.check(truncated!.source_key, true) as Record<string, any>;
    assert.equal(checked.status, "warnings"); assert.match(checked.messages.join("\n"), /can't find startxref/); assert.ok(!checked.messages.join("").includes("source.pdf"), "messages name no internal file");
    assert.equal(checked.repaired.status, "ok"); assert.equal(checked.repaired.repaired, "qpdf's repaired rewrite of the damaged file: read and recreate this one.");
    assert.match(((await service.sources.read(checked.repaired.source_key, "text")) as Record<string, any>).pages[0].text, /Invoice number 48213/);
    const delivered = await service.useSourcePdf(checked.repaired.source_key, undefined, {});
    assert.equal(delivered.record.title, "truncated (repaired)"); assert.equal(delivered.record.form.tool, "use_source_pdf");
    assert.match((await run(cfg.qpdf, ["--check", "document.pdf"], service.store.dir(delivered.record.id))), /No syntax or stream encoding errors/);
    const xref = await service.sources.check(badXref!.source_key, true) as Record<string, any>;
    assert.notEqual(xref.status, "ok"); assert.equal(xref.repaired.status, "ok");
    // Beyond qpdf: the content comes back from the raw bytes.
    const broken = await service.sources.check(garbage!.source_key, true) as Record<string, any>;
    assert.equal(broken.repaired.status, "error"); assert.match(broken.repaired.next, /read_source_bytes/); assert.match(broken.pdfjs, /pdf.js could not read it/);
    const pages = await service.sources.bytes(garbage!.source_key, { mode: "objects", type: "Page" }) as Record<string, any>;
    const page = await service.sources.bytes(garbage!.source_key, { mode: "object", object: pages.objects[0].n }) as Record<string, any>;
    const text = page.text_runs.map((r: { text: string }) => r.text).join(" ");
    assert.match(text, /Quarterly memo/); assert.match(text, /Invoice number 48213 is due on 12 March 2026/);
    assert.ok(page.text_runs.every((r: { x: number; y: number }) => r.x >= 36 && r.x < 420 && r.y > 0 && r.y < 300), "runs are placed on the page");
    assert.ok(Object.values(page.page.fonts).every((f) => (f as { to_unicode: number | null }).to_unicode !== null), "Typst's fonts carry ToUnicode maps");
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("OCR: a scanned page's words with boxes and confidence; check_lettering reads design pages, regions and images", { skip: !enabled, timeout: 240000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg), work = join(cfg.dataDir, "work");
  await service.init(); await mkdir(work); await mkdir(cfg.imageDir, { recursive: true });
  try {
    // A scan: the memo rendered to an image, then a PDF page holding only that image.
    await writeFile(join(work, "memo.typ"), memoTypst);
    await run(cfg.typst, ["compile", "--root", work, "--format", "png", "--ppi", "200", "memo.typ", "scan.png"], work);
    await writeFile(join(work, "scan.typ"), `#set page(width: 420pt, height: 300pt, margin: 0pt)\n#image("scan.png", width: 100%)\n`);
    await run(cfg.typst, ["compile", "--root", work, "scan.typ", "scan.pdf"], work);
    const scan = (await service.sources.open([{ path: join(work, "scan.pdf") }])).sources[0] as Record<string, any>;
    assert.equal(scan.pages[0].has_text_layer, false); assert.match(scan.no_text_layer, /mode ocr/);
    const started = Date.now(), ocr = await service.sources.read(scan.source_key, "ocr") as Record<string, any>, took = Date.now() - started;
    const page = ocr.pages[0];
    assert.match(ocr.ocr_note, /low_confidence/); assert.match(page.text, /Quarterly memo/); assert.match(page.text, /Invoice number 48213 is due on 12 March 2026/);
    assert.equal(page.ocr.dpi, 300); assert.ok(page.ocr.mean_confidence > 80, `mean confidence ${page.ocr.mean_confidence}`);
    const invoice = page.words.find((w: { text: string }) => w.text === "Invoice");
    // Typst sets the paragraph at the 36 pt margin, below the heading.
    assert.ok(Math.abs(invoice.x - 36) < 3 && invoice.y > 45 && invoice.y < 100 && invoice.height > 6 && invoice.height < 16, JSON.stringify(invoice));
    const again = Date.now();
    assert.deepEqual((await service.sources.read(scan.source_key, "ocr") as Record<string, any>).pages[0].words, page.words);
    assert.ok(Date.now() - again < took, "OCR results are kept in the job");
    // check_lettering: a design page, a region of it, and image files (PNG and SVG) in the image folder.
    const design = await service.design({ ...sample(), title: "Lettering check", blocks: [{ type: "heading", level: 1, text: "Harvest festival" }, { type: "paragraph", text: "Tickets cost twelve dollars." }] });
    const whole = await service.checkLettering({ document_key: design.documentKey, page: 1 }) as Record<string, any>;
    assert.match(whole.text, /Harvest festival/); assert.match(whole.text, /Tickets cost twelve dollars/);
    const heading = whole.words.find((w: { text: string }) => w.text === "Harvest");
    const region = { x: Math.max(0, Math.floor(heading.x - 10)), y: Math.max(0, Math.floor(heading.y - 10)), width: 400, height: 80 };
    const zoomed = await service.checkLettering({ document_key: design.documentKey, page: 1, region }) as Record<string, any>;
    const again2 = zoomed.words.find((w: { text: string }) => w.text === "Harvest");
    assert.ok(again2 && Math.abs(again2.x - heading.x) < 4 && Math.abs(again2.y - heading.y) < 4, `region boxes are in page preview pixels: ${JSON.stringify([heading, again2])}`);
    await writeFile(join(cfg.imageDir, "scan.png"), await readFile(join(work, "scan.png")));
    const image = await service.checkLettering({ image_path: join(cfg.imageDir, "scan.png") }) as Record<string, any>;
    assert.match(image.text, /The library opens at nine every weekday/); assert.equal(image.image_width, 1167);
    await writeFile(join(cfg.imageDir, "badge.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><rect width="300" height="100" fill="#EAF4F5"/><path d="M20 20h40v60h-40z" fill="#087E8B"/><text x="80" y="62" font-family="DejaVu Sans Mono" font-size="28" fill="#163B50">OPEN DAILY</text></svg>`);
    const svg = await service.checkLettering({ image_path: join(cfg.imageDir, "badge.svg") }) as Record<string, any>;
    assert.match(svg.text, /OPEN DAILY/); assert.ok(svg.rendered_ppi > 72);
    await assert.rejects(service.checkLettering({ image_path: join(work, "scan.png") }), /image folder/);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});
