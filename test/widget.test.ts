import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { widget } from "../src/widget.js";

test("preview initializes the MCP Apps bridge, renders host results as text, and shows only inline PNG pages", async () => {
  type Element = { textContent: string; children: Element[]; [key: string]: unknown };
  const element = (): Element => ({ textContent: "", children: [], replaceChildren() { this.children = []; }, append(child: Element) { this.children.push(child); } });
  const nodes = new Map<string, Element>();
  let listener!: (e: unknown) => void;
  const sent: { method: string; id?: number }[] = [];
  const parent = { postMessage(m: { method: string; id?: number }) { sent.push(m); if (m.id) queueMicrotask(() => listener({ source: parent, data: { jsonrpc: "2.0", id: m.id, result: {} } })); } };
  const window = { addEventListener(_event: string, fn: typeof listener) { listener = fn; } };
  const document = { getElementById(id: string) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); }, createElement: element };
  const js = /<script>([\s\S]*)<\/script>/.exec(widget)![1]!;
  runInNewContext(js, { window, document, parent, URL, setTimeout, clearTimeout, Map, Error });
  await new Promise((r) => setImmediate(r));
  assert.equal(sent[0]?.method, "ui/initialize"); assert.equal(sent[1]?.method, "ui/notifications/initialized");
  const previews = ["data:image/png;base64,iVBORw0KGgo=", "https://docs.example/page-2.png", "file:///private.txt", "javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", 'data:image/png;base64,AA=="><script>'];
  listener({ source: parent, data: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { title: "<script>inert</script>", page_count: 1 }, _meta: { "doculizer/previews": previews } } } });
  assert.equal(nodes.get("title")?.textContent, "<script>inert</script>");
  assert.deepEqual(nodes.get("pages")?.children.map((img) => img.src), ["data:image/png;base64,iVBORw0KGgo="]);
  listener({ source: parent, data: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { title: "No previews", page_count: 1 } } } });
  assert.equal(nodes.get("title")?.textContent, "<script>inert</script>", "results without previews are ignored");
});
