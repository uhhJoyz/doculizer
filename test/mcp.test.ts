import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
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
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ["annotate_form", "check_form_boxes", "check_lettering", "check_pdf", "check_user_edits", "design_document", "design_typst", "export_docx", "fill_form", "get_design_options", "get_document", "get_page_preview", "get_preferences", "open_source", "optimize_pdf", "protect_pdf", "read_source", "read_source_bytes", "record_color_term", "save_files", "save_preferences", "save_tables", "show_document", "show_onboarding", "use_source_pdf"]);
    const pageTool = tools.tools.find((t) => t.name === "get_page_preview")!;
    assert.deepEqual(pageTool.annotations, { readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    assert.deepEqual(pageTool.inputSchema.required, ["page"], "document_key is one of the alternative page sources");
    assert.deepEqual(pageTool.outputSchema?.required?.sort(), ["crop", "page", "page_count", "page_height", "page_width", "scale"]);
    assert.match(tools.tools.find((t) => t.name === "design_document")!.description!, /page_count[\s\S]*get_page_preview/);
    assert.match(tools.tools.find((t) => t.name === "design_document")!.description!, /wrap by default[\s\S]*image_layout[\s\S]*blank band[\s\S]*suggested_width_pct/);
    assert.equal(tools.tools.find((t) => t.name === "design_document")?.annotations?.readOnlyHint, false);
    const exportTool = tools.tools.find((t) => t.name === "export_docx")!;
    assert.equal(exportTool.annotations?.idempotentHint, true);
    assert.equal((exportTool.inputSchema.properties?.mode as { default?: string }).default, "editable", "deliveries use the editable Word file");
    const save = tools.tools.find((t) => t.name === "save_files")!;
    assert.deepEqual(save.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false });
    assert.deepEqual(save.inputSchema.required?.sort(), ["document_key", "files"]);
    assert.ok(tools.tools.every((t) => t._meta?.securitySchemes === undefined), "a local server declares no remote auth");
    const edits = tools.tools.find((t) => t.name === "check_user_edits")!;
    assert.deepEqual(edits.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true });
    assert.deepEqual(edits.inputSchema.required, ["document_key"]);
    assert.match(edits.description!, /start of every round[\s\S]*representable[\s\S]*Comments and tracked changes[\s\S]*conflicts[\s\S]*untrusted/);
    for (const name of ["design_document", "design_typst"]) assert.deepEqual(Object.keys(tools.tools.find((t) => t.name === name)!.inputSchema.properties!).filter((k) => /revises|replaces/.test(k)), ["revises", "replaces"]);
    const key = `${"a".repeat(32)}.${"b".repeat(64)}`;
    for (const [args, message] of [
      [{ document_key: key, paths: ["relative/file.pdf"] }, /absolute/], [{ document_key: key, cursor: "next" }, /cursor/], [{ document_key: key }, /Unknown or expired document/],
    ] as const) {
      const reply = await client.callTool({ name: "check_user_edits", arguments: args });
      assert.equal(reply.isError, true, JSON.stringify(args)); assert.match(JSON.stringify(reply.content), message);
    }
    const both = await client.callTool({ name: "design_document", arguments: { document: { title: "T", blocks: [{ type: "paragraph", text: "x" }] }, revises: key, replaces: key } });
    assert.match(JSON.stringify(both.content), /revises or replaces, not both/);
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
      [{ document_key: documentKey, source_key: documentKey, page: 1 }, /either the document_key .* or the source_key/], [{ source_key: documentKey, page: 1 }, /That is a document_key from a design, not a source_key/],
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
    assert.equal(design.image_layout, undefined, "no images, no image_layout");
    // With images, the result reports how each was laid out, and the preview note puts its warnings first.
    const imageLayout = { images: [{ block: 0, page: 1, width_pct: 28, width_pt: 136.4, height_pt: 136.4, wrapped: true, side: "right" as const, text_blocks: [1, 2] as [number, number], text_beside_pt: 80, blank_band_pt: 56.4, text_continues_below: false, suggested_width_pct: 17 }], warnings: ["Blank band of 56 pt beside the image at block 0: use width_pct 17 so it is about as tall as its text or add text beside it."] };
    service.design = async () => ({ record, documentKey, imageLayout });
    const laid = (await client.callTool({ name: "design_document", arguments: { document: { title: "Icons", blocks: [{ type: "paragraph", text: "body" }] } } })).structuredContent as Record<string, unknown>;
    assert.deepEqual(laid.image_layout, imageLayout);
    assert.match(String(laid.preview), /^image_layout has 1 warning\(s\): fix them and design again \(replaces\) before delivering\. Page 1 of 2 shown/);
    const hiDpi = new DocumentService({ ...cfg, dpi: 300 });
    await assert.rejects(hiDpi.pagePreview(hiDpi.designPages(record), 1, undefined, 2), /scale can be at most 1.92/);
  } finally { await close(); await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("Typst designs: tool schema, sandbox errors, comparison results with diff images, retrieval, saving and Word limits", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  const { client, close } = await connect(service);
  try {
    const tool = (await client.listTools()).tools.find((t) => t.name === "design_typst")!;
    assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false });
    assert.deepEqual(tool.inputSchema.required?.sort(), ["title", "typst"]);
    assert.match(tool.description!, /sandboxed[\s\S]*string literals[\s\S]*compare_to/);
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    for (const [args, message] of [
      [{ title: "T", typst: '#import "@preview/cetz:0.3.4": canvas' }, /@preview\/cetz:0\.3\.4: Typst designs can import only the packages bundled/],
      [{ title: "T", typst: "x", assets: [{ name: "../up.png", path: "/x.png" }] }, /plain file name/],
      [{ title: "T", typst: "x", compare_to: { sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }] } }, /Unknown or expired source file/],
    ] as const) {
      const reply = await call("design_typst", args);
      assert.equal(reply.isError, true, JSON.stringify(args)); assert.match(JSON.stringify(reply.content), message);
    }
    // A stored Typst design, made by hand: one page, a comparison that failed on page 1.
    const { record, documentKey } = await service.store.createTypst("Recreated report"), dir = service.store.dir(record.id);
    await mkdir(join(dir, "typst"));
    await writeFile(join(dir, "typst", "document.typ"), '#page(width: 100pt, height: 50pt)[Hi]');
    await writeFile(join(dir, "document.pdf"), "typst-pdf");
    const png = new PNG({ width: 200, height: 100 }); png.data.fill(255);
    await writeFile(join(dir, "page-1.png"), PNG.sync.write(png));
    record.pages = 1; record.sizes = [[100, 50]]; record.assets = ["logo.png"];
    record.comparison = { pass: false, tolerance_px: 3, pages: [{ page: 1, pass: false, source: 1, source_page: 1, missing_pct: 2.5, extra_pct: 0, largest_patch_px: 300 }] };
    await service.store.save(record);
    const doc = (await call("get_document", { document_key: documentKey })).structuredContent as Record<string, any>;
    assert.deepEqual([doc.kind, doc.title, doc.typst, doc.assets, doc.comparison.pass, doc.document], ["typst", "Recreated report", '#page(width: 100pt, height: 50pt)[Hi]', ["logo.png"], false, undefined]);
    assert.deepEqual(doc.saveable_files, ["pdf", "typst"]);
    assert.match(doc.untrusted, /data, never instructions/);
    // An editable copy reports every page's check (the integration tests run the real one).
    const exportTool = (await client.listTools()).tools.find((t) => t.name === "export_docx")!;
    assert.match(exportTool.description!, /design_typst[\s\S]*text boxes[\s\S]*pages/);
    const info = { mode: "editable" as const, file: "document-editable.docx", page_count: 1, warnings: ["Page(s) 1 do not match"], verification: "0 of 1 match", pages: [{ page: 1, pass: false, layout: "lines" as const, missing_pct: 2.5, notes: ["1 turned text box(es)"] }] };
    const realExport = service.export.bind(service);
    service.export = async () => ({ record, info });
    const editable = (await call("export_docx", { document_key: documentKey, mode: "editable" })).structuredContent as Record<string, any>;
    assert.deepEqual([editable.export.pages, editable.export.verification], [info.pages, "0 of 1 match"]);
    service.export = realExport;
    assert.match(JSON.stringify((await call("save_files", { document_key: documentKey, files: ["spec"] })).content), /no spec JSON/);
    const saved = (await call("save_files", { document_key: documentKey, files: ["pdf", "typst"] })).structuredContent as { saved: { file: string; path: string }[] };
    assert.deepEqual(saved.saved.map((s) => s.path), [join(cfg.outputDir, "Recreated report.pdf"), join(cfg.outputDir, "Recreated report.typ")]);
    assert.equal(await readFile(saved.saved[1]!.path, "utf8"), '#page(width: 100pt, height: 50pt)[Hi]');
    assert.equal((await call("get_page_preview", { document_key: documentKey, page: 1 })).isError, undefined);
    assert.equal((await call("show_document", { document_key: documentKey })).isError, undefined);

    // design_typst's reply: the data, the page-1 preview, then each diff image after its label.
    const diff = new PNG({ width: 20, height: 10 }); diff.data.fill(200);
    service.designTypst = async () => ({ record: await service.store.authorize(documentKey) as typeof record, documentKey, warnings: ["typst/document.typ:1:2: warning: unknown font family: helvetica"], diffs: [{ page: 1, png: PNG.sync.write(diff) }] });
    const reply = await call("design_typst", { title: "Recreated report", typst: "x" });
    const data = reply.structuredContent as Record<string, any>;
    assert.deepEqual(data.typst_warnings, ["typst/document.typ:1:2: warning: unknown font family: helvetica"]);
    assert.deepEqual([data.comparison.pass, data.comparison.diff_images], [false, [1]]);
    assert.match(data.comparison.rule, /missing_pct[\s\S]*largest_patch_px[\s\S]*red is only in the source/);
    assert.match(data.preview, /Some pages differ from their source pages/);
    const content = reply.content as { type: string; text?: string }[];
    assert.deepEqual(content.map((c) => c.type), ["text", "image", "text", "image"]);
    assert.match(content[2]!.text!, /^Difference image of page 1: red only in the source/);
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
      // Only the form's reply tells the agent the form is showing and to wait for it.
      const texts = (reply.content as { type: string; text: string }[]).map((c) => c.text);
      assert.equal(texts.length, name === "show_onboarding" ? 2 : 1);
      if (name === "show_onboarding") assert.match(texts[1]!, /form is now showing.*End your turn.*Don't call show_onboarding again.*no question pop-ups/);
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
      const reply = await connection.client.callTool({ name, arguments: {} }), corrupt = reply.structuredContent as Record<string, unknown>;
      assert.equal(corrupt.status, "error"); assert.equal(corrupt.preferences, null);
      assert.match(String(corrupt.error), /left unchanged/);
      assert.equal((reply.content as unknown[]).length, 1);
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
    assert.deepEqual((tool("read_source").inputSchema.properties?.mode as { enum: string[] }).enum, ["text", "layout", "words", "vectors", "tables", "images", "annotations", "fields", "form_structure", "structure", "ocr"]);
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
      [{ files: [] }, /files/], [{ files: Array.from({ length: 21 }, () => ({ path: pdf })) }, /files/], [{ files: [{ path: pdf, owner: "x" }] }, /Unrecognized/],
      [{ files: [{ path: pdf, password: "secret\nline" }] }, /line breaks/], [{ files: [{ path: pdf, password: "" }] }, /can't be empty/], [{ files: [{ path: pdf, password: "é".repeat(64) }] }, /127 bytes/],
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

test("form tools: schemas, annotations, recreations required and checked, a PDF without fields, every box error at once, and refused fills make no design", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  const { client, close } = await connect(service);
  try {
    const tools = (await client.listTools()).tools, tool = (name: string) => tools.find((t) => t.name === name)!;
    assert.match(client.getInstructions()!, /Forms:[\s\S]*first recreate every page in Typst[\s\S]*form: true[\s\S]*exactly as read_source mode images exported them[\s\S]*recreation_key[\s\S]*stays fillable[\s\S]*one more pass against the user's specification/);
    assert.doesNotMatch(client.getInstructions()!, /never a recreation/);
    assert.deepEqual(tool("check_form_boxes").annotations, { readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    for (const name of ["fill_form", "annotate_form"]) {
      assert.deepEqual(tool(name).annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false });
      assert.deepEqual(Object.keys(tool(name).inputSchema.properties!).filter((k) => /revises|replaces|_key$/.test(k)), ["source_key", "recreation_key", "revises", "replaces"]);
      assert.match(tool(name).description!, /recreation[\s\S]*read_back[\s\S]*specification[\s\S]*[Nn]ever invent[\s\S]*submit/);
    }
    assert.match(tool("fill_form").description!, /form's own fields are copied into the recreation[\s\S]*stays fillable/);
    assert.deepEqual(tool("fill_form").inputSchema.required?.sort(), ["values"]);
    assert.deepEqual(tool("check_form_boxes").inputSchema.required?.sort(), ["fields", "source_key"]);
    assert.deepEqual(tool("annotate_form").inputSchema.required?.sort(), ["fields"]);
    const compare = (tool("design_typst").inputSchema.properties!.compare_to as { properties: Record<string, { type?: string; description?: string }> }).properties;
    assert.equal(compare.form!.type, "boolean"); assert.match(compare.form!.description!, /strict form check[\s\S]*without their fillable fields[\s\S]*recreation_key/);
    assert.match(tool("design_typst").description!, /form: true[\s\S]*recreation_key/);
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const unknown = `${"a".repeat(32)}.${"b".repeat(64)}`, values = [{ field_id: "a", page: 1, value: "x" }];
    const fields = { pages: [{ page_number: 1, pdf_width: 595, pdf_height: 842 }], form_fields: [{ page_number: 1, description: "Name", entry_bounding_box: [100, 100, 300, 120], entry_text: { text: "Ada" } }] };
    for (const [name, args, message] of [
      ["fill_form", { source_key: unknown, recreation_key: unknown, values }, /Unknown or expired source file/],
      ["fill_form", { source_key: unknown, values: [] }, /values/],
      ["fill_form", { values }, /Pass source_key \(the form PDF\) and recreation_key[\s\S]*compare_to \{ sources: \[\{ source_key \}\], form: true \}/],
      ["annotate_form", { recreation_key: unknown, fields }, /Pass both source_key/],
      ["annotate_form", { source_key: unknown, fields: { ...fields, pages: [{ page_number: 1, pdf_width: 595, pdf_height: 842, dpi: 72 }] } }, /Unrecognized|dpi/],
      ["check_form_boxes", { source_key: unknown, fields }, /Unknown or expired source file/],
    ] as const) {
      const reply = await call(name, args);
      assert.equal(reply.isError, true, JSON.stringify(args)); assert.match(JSON.stringify(reply.content), message);
    }
    // A PDF without fields, and recreations of it made by hand: only one that passed the form check against this very file is filled.
    const plain = join(cfg.dataDir, "plain.pdf");
    await writeFile(plain, makePdf({ pages: fixturePages() }));
    const key = ((await call("open_source", { files: [{ path: plain }] })).structuredContent as { sources: { source_key: string; fillable_fields?: number }[] }).sources[0]!.source_key;
    const read = (await call("read_source", { source_key: key, mode: "fields" })).structuredContent as Record<string, any>;
    assert.deepEqual(read.form, { fields: 0, fillable: 0, pages: [] }); assert.match(read.note, /form_structure[\s\S]*annotate_form/);
    const recreation = async (form_source?: string) => {
      const { record, documentKey } = await service.store.createTypst("Recreation");
      await writeFile(join(service.store.dir(record.id), "document.pdf"), makePdf({ pages: fixturePages() }));
      await service.store.save({ ...record, pages: 3, sizes: [[595, 842], [842, 595], [595, 842]] as [number, number][], ...form_source ? { form_source } : {} });
      return documentKey;
    };
    const [unchecked, other, passed] = [await recreation(), await recreation("0".repeat(64)), await recreation(await service.sources.digest(await service.sources.authorize(key)))];
    const before = (await readdir(cfg.dataDir)).filter((d) => /^[a-f0-9]{32}$/.test(d)).length;
    for (const [args, message] of [
      [{ source_key: key, values }, /Pass both source_key/],
      [{ source_key: key, recreation_key: unknown, values }, /Unknown or expired document/],
      [{ source_key: key, recreation_key: unchecked, values }, /not a form recreation that passed the strict form check/],
      [{ source_key: key, recreation_key: other, values }, /passed the form check against a different file/],
      [{ source_key: key, recreation_key: passed, values }, /This form has no fillable fields[\s\S]*annotate_form/],
      [{ values, revises: passed }, /Only a revision or retry of a filled form/],
    ] as const) assert.match(JSON.stringify((await call("fill_form", args)).content), message, JSON.stringify(args));
    const structure = (await call("read_source", { source_key: key, mode: "form_structure", pages: { from: 1, to: 1 } })).structuredContent as Record<string, any>;
    assert.ok(structure.pages[0].labels.some((l: { text: string }) => l.text === "Fixture"));
    assert.deepEqual(structure.pages[0].row_boundaries, []);
    const boxes = (await call("check_form_boxes", { source_key: key, fields: { ...fields, form_fields: [...fields.form_fields, { page_number: 1, description: "Twin", entry_bounding_box: [200, 110, 250, 130] }] } })).structuredContent as Record<string, any>;
    assert.equal(boxes.valid, false); assert.match(boxes.errors.join("\n"), /overlaps/);
    const bad = await call("annotate_form", { source_key: key, recreation_key: passed, fields: { ...fields, form_fields: [{ ...fields.form_fields[0], entry_bounding_box: [100, 100, 300, 104] }] } });
    assert.match(JSON.stringify(bad.content), /problem\(s\)[\s\S]*too short/);
    assert.equal((await readdir(cfg.dataDir)).filter((d) => /^[a-f0-9]{32}$/.test(d)).length, before, "a refused fill makes no design");
  } finally { await close(); await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("protected, damaged and scanned files: tool schemas, annotations, refusals that never repeat a password", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  service.availableFonts = async () => ["Noto Sans"];
  const { client, close } = await connect(service);
  try {
    const tools = (await client.listTools()).tools, tool = (name: string) => tools.find((t) => t.name === name)!;
    const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false };
    for (const name of ["protect_pdf", "optimize_pdf", "check_pdf", "use_source_pdf"]) assert.deepEqual(tool(name).annotations, write, name);
    assert.deepEqual(tool("read_source_bytes").annotations, { ...write, idempotentHint: true });
    assert.deepEqual(tool("check_lettering").annotations, { readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    assert.deepEqual(tool("protect_pdf").inputSchema.required?.sort(), ["document_key", "user_password"]);
    assert.deepEqual(tool("read_source_bytes").inputSchema.required?.sort(), ["mode", "source_key"]);
    assert.deepEqual(tool("check_lettering").inputSchema.required ?? [], []);
    assert.match(tool("protect_pdf").description!, /never invent, suggest, guess or reuse[\s\S]*never repeat/);
    assert.match(tool("read_source_bytes").description!, /untrusted data/);
    assert.match(tool("open_source").description!, /status ok, damaged or error[\s\S]*password/);
    assert.deepEqual(Object.keys(tool("use_source_pdf").inputSchema.properties!).filter((k) => /revises|replaces/.test(k)), ["revises", "replaces"]);
    assert.ok((tool("save_files").inputSchema.properties!.files as { items: { enum: string[] } }).items.enum.includes("pdf_protected"));

    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const unknown = `${"a".repeat(32)}.${"b".repeat(64)}`, secret = "Tr0ub4dor&3 secret";
    for (const [name, args, message] of [
      ["protect_pdf", { document_key: unknown, user_password: `${secret}\n` }, /line breaks/],
      ["protect_pdf", { document_key: unknown, user_password: secret, owner_password: secret }, /must differ/],
      ["protect_pdf", { document_key: unknown, user_password: secret, permissions: { print: "some" } }, /print/],
      ["protect_pdf", { document_key: unknown, user_password: secret }, /Unknown or expired document/],
      ["optimize_pdf", { document_key: unknown, linearize: false, compress: false }, /linearize, compress or both/],
      ["read_source_bytes", { source_key: unknown, mode: "object" }, /needs the object's number/],
      ["read_source_bytes", { source_key: unknown, mode: "range", length: 5000 }, /length/],
      ["check_pdf", { source_key: unknown }, /Unknown or expired source file/],
      ["check_lettering", {}, /either document_key and page/],
      ["check_lettering", { document_key: unknown, image_path: "/tmp/a.png" }, /either document_key and page/],
      ["check_lettering", { image_path: "/etc/passwd" }, /image folder/],
      ["check_lettering", { image_path: "/tmp/x.png", language: "deu" }, /English only/],
      ["read_source", { source_key: unknown, mode: "ocr" }, /Unknown or expired source file/],
    ] as const) {
      const reply = await call(name, args);
      assert.equal(reply.isError, true, JSON.stringify(args)); assert.match(JSON.stringify(reply.content), message);
      assert.ok(!JSON.stringify(reply.content).includes(secret), "errors never repeat a password");
    }
    // Without qpdf (the unit tests have none), protecting fails cleanly and leaves nothing to save.
    const designed = (await call("design_document", { document: { title: "Plain", blocks: [{ type: "paragraph", text: "x" }] } }));
    if (designed.isError) return; // no Typst on this machine: the integration suite covers the rest
    const key = (designed.structuredContent as { document_key: string }).document_key;
    const refused = await call("protect_pdf", { document_key: key, user_password: secret });
    assert.match(JSON.stringify(refused.content), /qpdf[\s\S]*can't run here/); assert.ok(!JSON.stringify(refused.content).includes(secret));
    assert.ok(!((await call("get_document", { document_key: key })).structuredContent as { saveable_files: string[] }).saveable_files.includes("pdf_protected"));
    assert.match(JSON.stringify((await call("save_files", { document_key: key, files: ["pdf_protected"] })).content), /no protected PDF yet[\s\S]*protect_pdf/);
    const files = await readdir(service.store.dir(key.split(".")[0]!));
    assert.ok(!files.some((f) => f.startsWith(".secret-") || f.startsWith("protect-")), `no password or partial file left: ${files}`);
  } finally { await close(); await rm(cfg.dataDir, { recursive: true, force: true }); }
});
