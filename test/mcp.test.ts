import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { request } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp.js";
import { createApp } from "../src/http.js";
import { DocumentService } from "../src/service.js";
import { defaultPalette } from "../src/preference-defaults.js";
import { sample, testConfig } from "./helpers.js";

test("real streamable HTTP handshake, tools, schemas, UI resource, errors and access control", async () => {
  const cfg = await testConfig({ apiKey: "test-key-32-characters-long-for-mcp" }), service = new DocumentService(cfg);
  await service.init();
  service.availableFonts = async () => ["Noto Sans", "Arial"];
  const http = createApp(service).listen(0, "127.0.0.1");
  await new Promise<void>((r) => http.once("listening", r));
  const address = http.address(); if (!address || typeof address === "string") throw new Error();
  const base = `http://127.0.0.1:${address.port}`;
  const client = new Client({ name: "doculizer-tests", version: "1.0.0" });
  try {
    const unauth = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); assert.equal(unauth.status, 401);
    const origin = await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${cfg.apiKey}`, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" }); assert.equal(origin.status, 403);
    const hostStatus = await new Promise<number | undefined>((resolve, reject) => { const req = request(`${base}/healthz`, { headers: { Host: "evil.example" } }, (res) => { res.resume(); resolve(res.statusCode); }); req.on("error", reject); req.end(); }); assert.equal(hostStatus, 403);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${cfg.apiKey}` } } }));
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ["design_document", "export_docx", "get_design_options", "get_document", "get_preferences", "record_color_term", "save_preferences", "show_document", "show_onboarding"]);
    assert.equal(tools.tools.find((t) => t.name === "design_document")?.annotations?.readOnlyHint, false);
    assert.equal(tools.tools.find((t) => t.name === "export_docx")?.annotations?.idempotentHint, true);
    const options = await client.callTool({ name: "get_design_options", arguments: {} });
    assert.ok((options.structuredContent as Record<string, unknown>)?.palettes);
    const invalid = await client.callTool({ name: "design_document", arguments: { document: { title: "Missing blocks" } } }); assert.equal(invalid.isError, true);
    const missing = await client.callTool({ name: "get_document", arguments: { document_key: `${"a".repeat(32)}.${"b".repeat(64)}` } }); assert.equal(missing.isError, true);
    const resources = await client.listResources();
    const resource = await client.readResource({ uri: resources.resources[0]!.uri });
    assert.equal(resource.contents[0]?.mimeType, "text/html;profile=mcp-app");
    const { record, documentKey } = await service.store.create(sample()); record.pages = 1; await service.store.save(record);
    await writeFile(join(service.store.dir(record.id), "document.pdf"), "test-pdf");
    const doc = await client.callTool({ name: "get_document", arguments: { document_key: documentKey } });
    const data = doc.structuredContent as Record<string, unknown>;
    assert.equal(data?.title, "Project brief");
    const signed = new URL(data.pdf_url as string);
    const download = await fetch(base + signed.pathname + signed.search); assert.equal(download.status, 200);
    assert.equal(await download.text(), "test-pdf"); assert.equal(download.headers.get("cache-control"), "no-store");
    assert.equal((await fetch(base + signed.pathname + signed.search.replace(/signature=./, "signature=x"))).status, 404);
    assert.equal((await fetch(`${base}/files/${record.id}/record.json${signed.search}`)).status, 404);
    const oversized = await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" }, body: JSON.stringify({ text: "x".repeat(600000) }) }); assert.equal(oversized.status, 413);
  } finally {
    await client.close(); http.closeAllConnections(); await new Promise<void>((r) => http.close(() => r()));
    await rm(cfg.dataDir, { recursive: true, force: true });
  }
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
      assert.deepEqual(tool._meta?.securitySchemes, [{ type: "noauth" }]);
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

test("onboarding tools inherit the configured OAuth scope", async () => {
  const cfg = await testConfig({ oauth: { issuer: "https://issuer.example/", jwksUrl: "https://issuer.example/jwks", audience: "https://docs.example/mcp", scope: "documents:write", subjects: ["owner"] } });
  const server = createMcpServer(new DocumentService(cfg)), client = new Client({ name: "metadata-tests", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    for (const tool of (await client.listTools()).tools.filter((tool) => ["get_preferences", "show_onboarding", "save_preferences"].includes(tool.name))) {
      assert.deepEqual(tool._meta?.securitySchemes, [{ type: "oauth2", scopes: ["documents:write"] }]);
    }
  } finally { await client.close(); await server.close(); await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("color vocabulary is recorded without confirmation or saved-default changes and returned by design options", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  service.availableFonts = async () => ["Noto Sans"];
  const server = createMcpServer(service), client = new Client({ name: "color-terms-tests", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const tool = (await client.listTools()).tools.find((tool) => tool.name === "record_color_term")!;
    assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true });
    assert.deepEqual(tool.inputSchema.required?.sort(), ["meaning", "term"]);
    const options = async () => (await client.callTool({ name: "get_design_options", arguments: {} })).structuredContent as Record<string, unknown>;
    assert.deepEqual((await options()).color_terms, { status: "ok", terms: [] });
    assert.equal((await client.callTool({ name: "record_color_term", arguments: { term: "bright" } })).isError, true);
    assert.deepEqual(await readdir(cfg.dataDir), []);

    const recorded = [{ term: "bright", meaning: "pastel: low saturation, high lightness", examples: ["#F8C8DC"] }];
    const reply = await client.callTool({ name: "record_color_term", arguments: { term: "Bright", meaning: "pastel: low saturation, high lightness", examples: ["#F8C8DC"] } });
    assert.deepEqual(reply.structuredContent, { status: "recorded", color_terms: recorded });
    const after = await options();
    assert.deepEqual(after.color_terms, { status: "ok", terms: recorded });
    assert.deepEqual(after.saved_defaults, { status: "not_configured", preferences: null });
    assert.deepEqual(await readdir(cfg.dataDir), ["color-terms.json"]);
    assert.deepEqual((await new DocumentService(cfg).colorTerms.read())?.terms, recorded);

    await writeFile(service.colorTerms.path, "{broken");
    const broken = await options();
    assert.equal((broken.color_terms as Record<string, unknown>).status, "error");
    assert.match(String((broken.color_terms as Record<string, unknown>).error), /left unchanged/);
    assert.ok(broken.palettes);
    assert.equal((await client.callTool({ name: "record_color_term", arguments: { term: "muted", meaning: "greyed" } })).isError, true);
    assert.equal(await readFile(service.colorTerms.path, "utf8"), "{broken");
  } finally { await client.close(); await server.close(); await rm(cfg.dataDir, { recursive: true, force: true }); }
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
    assert.equal((absent.brightness_choices as unknown[]).length, 3);
    for (const output of ["pdf", "word", "both"] as const) {
      const saved = await service.preferences.save({ version: 1, image_source: "stock", brightness: "soft", background: { kind: "black" }, output });
      const result = await options();
      assert.deepEqual(result.saved_defaults, { status: "configured", preferences: saved });
      assert.equal(result.output_preference, output);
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
