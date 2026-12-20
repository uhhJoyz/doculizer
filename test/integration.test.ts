import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { DocumentService, comparePng } from "../src/service.js";
import { run } from "../src/process.js";
import { PNG } from "pngjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/http.js";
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
    ] };
    const { record, documentKey } = await service.design(input);
    assert.equal(record.pages, 1);
    const v = await service.export(documentKey, "visual"), e = await service.export(documentKey, "editable");
    assert.equal(v.info.page_count, 1);
    const dir = service.store.dir(record.id), text = await run(cfg.wordcraft, ["text", e.info.file], dir);
    assert.ok(text.includes("café 😀")); assert.ok(text.includes('#read("/etc/passwd")'));
    const zip = unzipSync(await readFile(join(dir, e.info.file)));
    assert.ok(strFromU8(zip["word/_rels/document.xml.rels"]!).includes("https://example.com/?a=1&amp;b=2"));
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
test("MCP over HTTP creates a real design, exports it and serves the signed DOCX", { skip: !enabled, timeout: 180000 }, async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  const http = createApp(service).listen(0, "127.0.0.1");
  await new Promise<void>((r) => http.once("listening", r));
  const address = http.address(); if (!address || typeof address === "string") throw new Error();
  const base = `http://127.0.0.1:${address.port}`, client = new Client({ name: "cli-integration", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    const designed = await client.callTool({ name: "design_document", arguments: { document: { title: "HTTP transport proof", blocks: [{ type: "paragraph", text: "A real Typst document from an MCP request." }] } } });
    assert.notEqual(designed.isError, true);
    const design = designed.structuredContent as Record<string, unknown>;
    assert.equal(design.page_count, 1);
    assert.ok((designed.content as { type: string }[]).some((c) => c.type === "image"));
    const exported = await client.callTool({ name: "export_docx", arguments: { document_key: design.document_key, mode: "visual" } });
    assert.notEqual(exported.isError, true);
    const data = exported.structuredContent as { export: { download_url: string; verification: string } };
    assert.match(data.export.verification, /All 1 pages checked/);
    const downloadUrl = new URL(data.export.download_url);
    const response = await fetch(base + downloadUrl.pathname + downloadUrl.search);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get("content-type")?.includes("wordprocessingml.document"));
    const zip = unzipSync(new Uint8Array(await response.arrayBuffer()));
    assert.ok(zip["word/document.xml"]);
  } finally { await client.close(); http.closeAllConnections(); await new Promise<void>((r) => http.close(() => r())); await rm(cfg.dataDir, { recursive: true, force: true }); }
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
