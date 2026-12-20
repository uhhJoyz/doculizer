import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { DocumentService, comparePng, pngSize } from "../src/service.js";
import { run } from "../src/process.js";
import { PNG } from "pngjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { sample, testConfig } from "./helpers.js";
import { defaultPalette } from "../src/preference-defaults.js";

const enabled = process.env.DOCULIZER_INTEGRATION === "1";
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
