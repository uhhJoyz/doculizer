import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp.js";
import { DocumentService } from "../src/service.js";
import { defaultPalette } from "../src/preference-defaults.js";
import { sample, testConfig } from "./helpers.js";
import { fixturePages, makePdf } from "./pdf-fixture.js";

async function connect(service: DocumentService) {
  const server = createMcpServer(service), client = new Client({ name: "doculizer-tests", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport); await client.connect(clientTransport);
  return { server, client, async close() { await client.close(); await server.close(); } };
}

test("MCP tools, schemas, preview resource, errors, saving and inline previews", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  service.availableFonts = async () => ["Noto Sans", "Arial"];
  const { client, close } = await connect(service);
  try {
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ["design_document", "export_docx", "get_design_options", "get_document", "get_page_preview", "get_preferences", "open_source", "read_source", "record_color_term", "save_files", "save_preferences", "save_tables", "show_document", "show_onboarding"]);
    const pageTool = tools.tools.find((t) => t.name === "get_page_preview")!;
    assert.deepEqual(pageTool.annotations, { readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    assert.deepEqual(pageTool.inputSchema.required, ["page"], "document_key is one of the alternative page sources");
    assert.deepEqual(pageTool.outputSchema?.required?.sort(), ["crop", "page", "page_count", "page_height", "page_width", "scale"]);
    assert.match(tools.tools.find((t) => t.name === "design_document")!.description!, /page_count[\s\S]*get_page_preview/);
    assert.equal(tools.tools.find((t) => t.name === "design_document")?.annotations?.readOnlyHint, false);
    const exportTool = tools.tools.find((t) => t.name === "export_docx")!;
    assert.equal(exportTool.annotations?.idempotentHint, true);
    assert.equal((exportTool.inputSchema.properties?.mode as { default?: string }).default, "editable", "deliveries use the editable Word file");
    const save = tools.tools.find((t) => t.name === "save_files")!;
    assert.deepEqual(save.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false });
    assert.deepEqual(save.inputSchema.required?.sort(), ["document_key", "files"]);
    assert.ok(tools.tools.every((t) => t._meta?.securitySchemes === undefined), "a local server declares no remote auth");
    const options = await client.callTool({ name: "get_design_options", arguments: {} });
    const optionData = options.structuredContent as Record<string, unknown>;
    assert.ok(optionData.palettes);
    assert.equal(optionData.image_folder, join(cfg.dataDir, "images"));
    assert.ok((optionData.supported_blocks as string[]).includes("image"));
    const invalid = await client.callTool({ name: "design_document", arguments: { document: { title: "Missing blocks" } } }); assert.equal(invalid.isError, true);
    const missing = await client.callTool({ name: "get_document", arguments: { document_key: `${"a".repeat(32)}.${"b".repeat(64)}` } }); assert.equal(missing.isError, true);
    const preview = (await client.listResources()).resources.find((r) => r.uri === "ui://doculizer/preview-v1.html")!;
    const resource = (await client.readResource({ uri: preview.uri })).contents[0]!;
    assert.equal(resource.mimeType, "text/html;profile=mcp-app");
    assert.deepEqual(resource._meta?.ui, { prefersBorder: true, csp: { resourceDomains: [], connectDomains: [] } });

    const { record, documentKey } = await service.store.create(sample()); record.pages = 2; await service.store.save(record);
    const dir = service.store.dir(record.id);
    await writeFile(join(dir, "document.pdf"), "test-pdf");
    // 600x800 page images whose pixels encode their own position, so crops are checkable.
    const pages = [1, 2].map((page) => {
      const png = new PNG({ width: 600, height: 800 });
      for (let y = 0; y < 800; y++) for (let x = 0; x < 600; x++) png.data.set([x % 256, y % 256, page, 255], (y * 600 + x) * 4);
      return PNG.sync.write(png);
    });
    for (const page of [1, 2]) await writeFile(join(dir, `page-${page}.png`), pages[page - 1]!);
    const doc = (await client.callTool({ name: "get_document", arguments: { document_key: documentKey } })).structuredContent as Record<string, unknown>;
    assert.equal(doc.title, "Project brief"); assert.deepEqual(doc.saveable_files, ["pdf", "typst", "spec"]);
    assert.ok(!JSON.stringify(doc).includes("_url"), "no download links in a local server");
    const word = await client.callTool({ name: "save_files", arguments: { document_key: documentKey, files: ["docx_visual"] } });
    assert.equal(word.isError, true); assert.match(JSON.stringify(word.content), /export_docx/);
    assert.equal((await client.callTool({ name: "save_files", arguments: { document_key: documentKey, files: [] } })).isError, true);
    const saved = (await client.callTool({ name: "save_files", arguments: { document_key: documentKey, files: ["pdf"] } })).structuredContent as { saved: { file: string; path: string }[] };
    assert.deepEqual(saved, { saved: [{ file: "pdf", path: join(cfg.outputDir, "Project brief.pdf") }] });
    assert.equal(await readFile(saved.saved[0]!.path, "utf8"), "test-pdf");
    const shown = await client.callTool({ name: "show_document", arguments: { document_key: documentKey } });
    const previews = pages.map((data) => `data:image/png;base64,${data.toString("base64")}`);
    assert.deepEqual(shown._meta, { "doculizer/previews": previews });
    assert.ok(!JSON.stringify(shown.content).includes("base64"), "page images stay out of the model's view");

    const page = await client.callTool({ name: "get_page_preview", arguments: { document_key: documentKey, page: 2 } });
    assert.deepEqual(page.structuredContent, { page: 2, page_count: 2, page_width: 600, page_height: 800, crop: { x: 0, y: 0, width: 600, height: 800 }, scale: 1 });
    assert.deepEqual((page.content as { type: string }[])[1], { type: "image", mimeType: "image/png", data: pages[1]!.toString("base64") });
    const zoom = await client.callTool({ name: "get_page_preview", arguments: { document_key: documentKey, page: 2, region: { x: 590, y: 700, width: 10, height: 100 } } });
    assert.deepEqual(zoom.structuredContent, { page: 2, page_count: 2, page_width: 600, page_height: 800, crop: { x: 590, y: 700, width: 10, height: 100 }, scale: 1 });
    const crop = PNG.sync.read(Buffer.from((zoom.content as { data?: string }[])[1]!.data!, "base64"));
    assert.deepEqual([crop.width, crop.height], [10, 100]);
    assert.deepEqual([...crop.data.subarray(0, 4)], [590 % 256, 700 % 256, 2, 255], "top-left pixel is page pixel (590, 700)");
    assert.deepEqual([...crop.data.subarray(crop.data.length - 4)], [599 % 256, 799 % 256, 2, 255]);
    for (const [args, message] of [
      [{ document_key: documentKey, page: 3 }, /Page 3 does not exist: this design has 2 page/],
      [{ document_key: documentKey, page: 0 }, /page/], [{ document_key: documentKey, page: 1.5 }, /page/],
      [{ document_key: documentKey, page: cfg.maxPages + 1 }, /page/],
      [{ page: 1 }, /document_key/], [{ document_key: `${"a".repeat(32)}.${"b".repeat(64)}`, page: 1 }, /Unknown or expired/],
      [{ document_key: documentKey, source_key: documentKey, page: 1 }, /either the document_key .* or the source_key/], [{ source_key: documentKey, page: 1 }, /That is a document_key from design_document, not a source_key/],
      [{ document_key: documentKey, page: 1, region: { x: 591, y: 0, width: 10, height: 10 } }, /within the page image, which is 600x800 pixels/],
      [{ document_key: documentKey, page: 1, region: { x: 0, y: 795, width: 10, height: 10 } }, /within the page image/],
      [{ document_key: documentKey, page: 1, region: { x: -1, y: 0, width: 10, height: 10 } }, /region/],
      [{ document_key: documentKey, page: 1, region: { x: 0, y: 0, width: 4, height: 10 } }, /region/],
      [{ document_key: documentKey, page: 1, region: { x: 0, y: 0, width: 10, height: 10, unit: "pt" } }, /region/],
      [{ document_key: documentKey, page: 1, scale: 4.5 }, /scale/], [{ document_key: documentKey, page: 1, scale: 0.5 }, /scale/],
      [{ document_key: documentKey, page: 1, region: { x: 0, y: 0, width: 501, height: 100 }, scale: 4 }, /at most 2000 pixels per side; this one would be 2004x400/],
      [{ document_key: documentKey, page: 1, scale: 3 }, /at most 2000 pixels per side/],
    ] as const) {
      const reply = await client.callTool({ name: "get_page_preview", arguments: args });
      assert.equal(reply.isError, true, JSON.stringify(args)); assert.match(JSON.stringify(reply.content), message);
    }
    service.design = async () => ({ record, documentKey });
    const designed = await client.callTool({ name: "design_document", arguments: { document: { title: "Two pages", blocks: [{ type: "paragraph", text: "body" }] } } });
    const design = designed.structuredContent as Record<string, unknown>;
    assert.equal(design.page_count, 2);
    assert.match(String(design.preview), /^Page 1 of 2 shown\. Before delivering, check page 2 with get_page_preview/);
    assert.equal((designed.content as { data?: string }[])[1]!.data, pages[0]!.toString("base64"));
    const hiDpi = new DocumentService({ ...cfg, dpi: 300 });
    await assert.rejects(hiDpi.pagePreview(hiDpi.designPages(record), 1, undefined, 2), /scale can be at most 1.92/);
  } finally { await close(); await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("onboarding tools are read-only until a full explicit save, restore on restart, and expose safe app permissions", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  const connect = async (instance: DocumentService) => {
    const server = createMcpServer(instance), client = new Client({ name: "onboarding-tests", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    return { server, client };
  };
  let connection = await connect(service);
  try {
    const { client } = connection;
    const tools = (await client.listTools()).tools;
    for (const name of ["get_preferences", "show_onboarding"]) {
      const tool = tools.find((tool) => tool.name === name)!;
      assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, openWorldHint: false });
      assert.deepEqual(tool.inputSchema.properties, {});
      assert.deepEqual(tool.outputSchema?.required, ["status", "preferences"]);
      assert.deepEqual(tool.outputSchema?.properties?.status, { type: "string", enum: ["configured", "not_configured", "error"] });
    }
    const save = tools.find((tool) => tool.name === "save_preferences")!;
    assert.deepEqual(save.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true });
    assert.deepEqual(save._meta?.ui, { visibility: ["model", "app"] });
    assert.equal(save._meta?.["openai/widgetAccessible"], true);
    assert.deepEqual(save.outputSchema?.required, ["status", "preferences", "saved"]);
    assert.deepEqual(save.outputSchema?.properties?.saved, { type: "boolean", const: true });
    const get = tools.find((tool) => tool.name === "get_preferences")!;
    assert.deepEqual(get._meta?.ui, { visibility: ["model", "app"] });
    assert.equal(get._meta?.["openai/widgetAccessible"], true);
    assert.deepEqual(save.inputSchema.required, ["preferences"]);
    const schema = save.inputSchema.properties?.preferences as { required: string[]; additionalProperties: boolean; properties: Record<string, unknown> };
    assert.deepEqual(schema.required.sort(), ["background", "brightness", "image_source", "output", "version"]);
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.properties.version, { type: "number", const: 1 });
    assert.ok(JSON.stringify(schema.properties.background).includes("custom_text"));

    const show = tools.find((tool) => tool.name === "show_onboarding")!;
    const uri = "ui://doculizer/onboarding-v1.html";
    assert.deepEqual(show._meta?.ui, { resourceUri: uri });
    assert.equal(show._meta?.["openai/outputTemplate"], uri);
    const before = await readdir(cfg.dataDir);
    for (const name of ["get_preferences", "show_onboarding"]) {
      const reply = await client.callTool({ name, arguments: {} });
      assert.deepEqual(reply.structuredContent, { status: "not_configured", preferences: null });
    }
    assert.deepEqual(await readdir(cfg.dataDir), before);
    const resources = await client.listResources();
    assert.ok(resources.resources.some((resource) => resource.uri === uri));
    const resource = (await client.readResource({ uri })).contents[0]!;
    assert.equal(resource.mimeType, "text/html;profile=mcp-app");
    assert.deepEqual(resource._meta?.ui, { prefersBorder: true, csp: { resourceDomains: [], connectDomains: [] } });
    assert.ok("text" in resource && resource.text.includes('name="brightness"'));
    assert.deepEqual(await readdir(cfg.dataDir), before);

    const preferences = { version: 1, image_source: "stock", brightness: "soft", background: { kind: "custom", custom_text: "  <b>warm ivory</b>  " }, output: "both" };
    for (const invalid of [
      { preferences: { version: 1 } },
      { preferences: { ...preferences, image_source: "auto" } },
      { preferences: { ...preferences, version: 2 } },
      { preferences: { ...preferences, background: { kind: "custom", custom_text: " " } } },
      { preferences: { ...preferences, background: { kind: "white", custom_text: "ignored" } } },
      { preferences: { ...preferences, extra: true } },
    ]) {
      assert.equal((await client.callTool({ name: "save_preferences", arguments: invalid })).isError, true);
      assert.deepEqual(await readdir(cfg.dataDir), before);
    }
    const saved = { ...preferences, background: { kind: "custom", custom_text: "<b>warm ivory</b>" } };
    const reply = await client.callTool({ name: "save_preferences", arguments: { preferences } });
    assert.equal(reply.isError, undefined);
    assert.deepEqual(reply.structuredContent, { status: "configured", preferences: saved, saved: true });
    const bytes = await readFile(service.preferences.path, "utf8"), mtime = (await stat(service.preferences.path)).mtimeMs;
    for (const name of ["get_preferences", "show_onboarding"]) {
      assert.deepEqual((await client.callTool({ name, arguments: {} })).structuredContent, { status: "configured", preferences: saved });
    }
    assert.equal((await stat(service.preferences.path)).mtimeMs, mtime);
    assert.equal(await readFile(service.preferences.path, "utf8"), bytes);
    await connection.client.close(); await connection.server.close();
    connection = await connect(new DocumentService(cfg));
    assert.deepEqual((await connection.client.callTool({ name: "show_onboarding", arguments: {} })).structuredContent, { status: "configured", preferences: saved });

    await writeFile(service.preferences.path, "{broken saved data");
    for (const name of ["get_preferences", "show_onboarding"]) {
      const corrupt = (await connection.client.callTool({ name, arguments: {} })).structuredContent as Record<string, unknown>;
      assert.equal(corrupt.status, "error"); assert.equal(corrupt.preferences, null);
      assert.match(String(corrupt.error), /left unchanged/);
    }
    assert.equal((await connection.client.callTool({ name: "save_preferences", arguments: { preferences } })).isError, true);
    assert.equal(await readFile(service.preferences.path, "utf8"), "{broken saved data");
  } finally {
    await connection.client.close(); await connection.server.close(); await rm(cfg.dataDir, { recursive: true, force: true });
  }
});

test("MCP options expose saved defaults/output and preserve omitted palettes through tool validation", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  service.availableFonts = async () => ["Noto Sans"];
  const server = createMcpServer(service), client = new Client({ name: "defaults-tests", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const options = async () => (await client.callTool({ name: "get_design_options", arguments: {} })).structuredContent as Record<string, unknown>;
    const absent = await options();
    assert.deepEqual(absent.saved_defaults, { status: "not_configured", preferences: null });
    assert.equal(absent.output_preference, null); assert.equal(absent.default_palette, null);
    assert.deepEqual(absent.delivery, ["pdf", "docx_editable"], "no saved output attaches both");
    assert.equal((absent.brightness_choices as unknown[]).length, 3);
    for (const output of ["pdf", "word", "both"] as const) {
      const saved = await service.preferences.save({ version: 1, image_source: "stock", brightness: "soft", background: { kind: "black" }, output });
      const result = await options();
      assert.deepEqual(result.saved_defaults, { status: "configured", preferences: saved });
      assert.equal(result.output_preference, output);
      assert.deepEqual(result.delivery, { pdf: ["pdf"], word: ["docx_editable"], both: ["pdf", "docx_editable"] }[output]);
      assert.deepEqual(result.default_palette, defaultPalette(saved));
      assert.equal(result.requires_palette_resolution, false);
    }
    await service.preferences.save({ version: 1, image_source: "generated", brightness: "bright", background: { kind: "custom", custom_text: "ivory" }, output: "word" });
    const custom = await options();
    assert.equal(custom.default_palette, null); assert.equal(custom.requires_palette_resolution, true);
    const before = await readFile(service.preferences.path, "utf8");
    let captured: unknown;
    service.design = async (input) => { captured = input; throw new Error("Capture only"); };
    await client.callTool({ name: "design_document", arguments: { document: { title: "Omitted palette", blocks: [{ type: "paragraph", text: "body" }] } } });
    assert.equal((captured as Record<string, unknown>).palette, undefined);
    await client.callTool({ name: "design_document", arguments: { document: { title: "Explicit palette", palette: "forest", blocks: [{ type: "paragraph", text: "body" }] } } });
    assert.equal((captured as Record<string, unknown>).palette, "forest");
    assert.equal(await readFile(service.preferences.path, "utf8"), before);
    await writeFile(service.preferences.path, "{broken");
    const broken = await options();
    assert.equal((broken.saved_defaults as Record<string, unknown>).status, "error");
    assert.equal(broken.default_palette, null); assert.equal(broken.output_preference, null);
    assert.equal(await readFile(service.preferences.path, "utf8"), "{broken");
  } finally { await client.close(); await server.close(); await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("source tools: schemas, annotations, batches, bounded reads, cached source previews and CSV saving", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  const { client, close } = await connect(service);
  try {
    const tools = (await client.listTools()).tools, tool = (name: string) => tools.find((t) => t.name === name)!;
    assert.deepEqual(tool("open_source").annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false });
    assert.deepEqual(tool("read_source").annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true });
    assert.deepEqual(tool("save_tables").annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false });
    assert.deepEqual(tool("read_source").inputSchema.required?.sort(), ["mode", "source_key"]);
    assert.deepEqual((tool("read_source").inputSchema.properties?.mode as { enum: string[] }).enum, ["text", "layout", "words", "vectors", "tables", "images", "annotations", "structure"]);
    assert.match(tool("read_source").description!, /untrusted data/); assert.match(tool("open_source").description!, /untrusted data/);
    assert.deepEqual(tool("get_page_preview").inputSchema.required, ["page"]);

    const pdf = join(cfg.dataDir, "fixture.pdf");
    await writeFile(pdf, makePdf({ pages: fixturePages(), info: { Title: "Fixture report" } }));
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const opened = await call("open_source", { files: [{ path: pdf }, { path: join(cfg.dataDir, "missing.pdf") }] });
    assert.notEqual(opened.isError, true);
    const data = opened.structuredContent as { sources: Record<string, any>[]; opened: number; failed: number; untrusted: string };
    assert.deepEqual([data.opened, data.failed, data.sources[1]!.status], [1, 1, "error"]);
    assert.ok((opened.content as { text: string }[])[0]!.text.includes("untrusted data"), "the model sees the untrusted-content notice");
    const key = data.sources[0]!.source_key as string;
    for (const [args, message] of [
      [{ files: [] }, /files/], [{ files: Array.from({ length: 21 }, () => ({ path: pdf })) }, /files/], [{ files: [{ path: pdf, password: "x" }] }, /password|Unrecognized/],
    ] as const) {
      const reply = await call("open_source", args);
      assert.equal(reply.isError, true, JSON.stringify(args)); assert.match(JSON.stringify(reply.content), message);
    }
    for (const [args, message] of [
      [{ source_key: key, mode: "text", pages: { from: 1, to: 21 } }, /at most 20 pages/], [{ source_key: key, mode: "text", cursor: "next" }, /cursor/],
      [{ source_key: key, mode: "summary" }, /mode/], [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}`, mode: "text" }, /Unknown or expired source file/],
      [{ source_key: key, mode: "text", pages: { from: 1, to: 2, step: 1 } }, /pages/],
    ] as const) {
      const reply = await call("read_source", args);
      assert.equal(reply.isError, true, JSON.stringify(args)); assert.match(JSON.stringify(reply.content), message);
    }
    const text = (await call("read_source", { source_key: key, mode: "text", pages: { from: 2, to: 3 } })).structuredContent as Record<string, any>;
    assert.deepEqual(text.pages.map((p: Record<string, unknown>) => [p.page, p.text]), [[2, "Landscape page"], [3, "Rotated page"]]);
    assert.equal(text.next_cursor, undefined);
    assert.equal((await call("save_tables", { source_key: key })).isError, true, "nothing extracted yet");
    await call("read_source", { source_key: key, mode: "tables", pages: { from: 1, to: 1 } });
    const saved = (await call("save_tables", { source_key: key, tables: ["p1-t1"] })).structuredContent as { saved: { table: string; path: string }[] };
    assert.deepEqual(saved, { saved: [{ table: "p1-t1", path: join(cfg.outputDir, "fixture - page 1 table 1.csv") }] });

    // Source previews come from the file's own page images, cached in its job folder.
    const record = await service.store.authorizeSource(key), page = new PNG({ width: 300, height: 200 });
    page.data.fill(255);
    await writeFile(join(service.store.dir(record.id), "page-2.png"), PNG.sync.write(page));
    const preview = await call("get_page_preview", { source_key: key, page: 2, region: { x: 10, y: 10, width: 50, height: 40 } });
    assert.deepEqual(preview.structuredContent, { page: 2, page_count: 3, page_width: 300, page_height: 200, crop: { x: 10, y: 10, width: 50, height: 40 }, scale: 1 });
    const missingPage = await call("get_page_preview", { source_key: key, page: 4 });
    assert.match(JSON.stringify(missingPage.content), /Page 4 does not exist: this file has 3 page/);
  } finally { await close(); await rm(cfg.dataDir, { recursive: true, force: true }); }
});
