import { test } from "node:test";
import assert from "node:assert/strict";
import { rm, writeFile, readFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../src/config.js";
import { Store } from "../src/store.js";
import { Gate, run } from "../src/process.js";
import { sample, testConfig } from "./helpers.js";

test("public deployment requires HTTPS, strong API key and signing secret", () => {
  assert.throws(() => config({}), /MCP_API_KEY/);
  assert.throws(() => config({ PUBLIC_BASE_URL: "https://docs.example.com", ALLOW_ANONYMOUS_LOCAL: "true" }), /MCP_API_KEY/);
  assert.throws(() => config({ MCP_API_KEY: "short" }), /32 characters/);
  assert.throws(() => config({ MCP_API_KEY: "a".repeat(32), PUBLIC_BASE_URL: "http://docs.example.com" }), /HTTPS/);
  assert.throws(() => config({ MCP_API_KEY: "a".repeat(32), PUBLIC_BASE_URL: "https://docs.example.com" }), /DOWNLOAD_SECRET/);
  assert.throws(() => config({ ALLOW_ANONYMOUS_LOCAL: "true", RENDER_DPI: "1000" }), /RENDER_DPI/);
  assert.throws(() => config({ ALLOW_ANONYMOUS_LOCAL: "true", PUBLIC_BASE_URL: "http://user:secret@localhost/" }), /origin/);
  assert.ok(config({ ALLOW_ANONYMOUS_LOCAL: "true", TYPST_BIN: "./.tools/typst" }).typst.startsWith("/"));
});
test("document capabilities and scoped download signatures prevent cross-document and file access", async () => {
  const cfg = await testConfig(), store = new Store(cfg);
  try {
    await store.init();
    const { record, documentKey } = await store.create(sample()); record.pages = 1; await store.save(record);
    assert.equal((await store.authorize(documentKey)).id, record.id);
    await assert.rejects(store.authorize(documentKey.slice(0, -1) + (documentKey.endsWith("0") ? "1" : "0")));
    await writeFile(join(store.dir(record.id), "document.pdf"), "test");
    const url = new URL(store.url(record, "document.pdf")), exp = url.searchParams.get("expires")!, sig = url.searchParams.get("signature")!;
    assert.equal(await readFile(await store.download(record.id, "document.pdf", exp, sig), "utf8"), "test");
    await assert.rejects(store.download(record.id, "document.typ", exp, sig));
    await assert.rejects(store.download(record.id, "../record.json", exp, sig));
    await assert.rejects(store.download(record.id, "record.json", exp, sig));
    await assert.rejects(store.download(record.id, "document.pdf", "1000000000000", sig));
    await symlink(join(store.dir(record.id), "record.json"), join(store.dir(record.id), "document.typ"));
    const u = new URL(store.url(record, "document.typ"));
    await assert.rejects(store.download(record.id, "document.typ", u.searchParams.get("expires")!, u.searchParams.get("signature")!));
    record.expiresAt = Date.now() - 1; await store.save(record);
    await assert.rejects(store.authorize(documentKey));
    await store.cleanup(); await assert.rejects(store.read(record.id));
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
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
