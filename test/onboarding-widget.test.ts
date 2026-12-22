import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { onboardingWidget } from "../src/onboarding-widget.js";
import { BRIGHTNESS_CHOICES, type Preferences } from "../src/preferences.js";

type Handler = (event: Record<string, unknown>) => unknown;
class Element {
  textContent = ""; value = ""; name = ""; checked = false; disabled = false; required = false; hidden = false;
  readonly attributes: Record<string, string> = {};
  readonly listeners = new Map<string, Handler[]>();
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  addEventListener(name: string, fn: Handler) { this.listeners.set(name, [...this.listeners.get(name) ?? [], fn]); }
  async emit(name: string, event: Record<string, unknown> = {}) { await Promise.all((this.listeners.get(name) ?? []).map((fn) => fn(event))); }
}
type Rpc = { jsonrpc: string; id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown> } };
type Reply = { status: string; preferences: Preferences | null; saved?: boolean; error?: string };
const empty: Reply = { status: "not_configured", preferences: null };
const preferences: Preferences = { version: 1, image_source: "stock", brightness: "bright", background: { kind: "white" }, output: "both" };
const configured = (p = preferences): Reply => ({ status: "configured", preferences: p });
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness(options: {
  initial?: unknown; autoRead?: boolean; autoSave?: unknown; referrer?: string; origin?: string;
  initializeError?: string; initializeResult?: unknown; openai?: { theme?: string; toolOutput?: unknown; callTool?: (name: string, args: unknown) => Promise<unknown>; sendFollowUpMessage?: (message: unknown) => Promise<unknown> };
} = {}) {
  const nodes = new Map<string, Element>();
  for (const match of onboardingWidget.matchAll(/\bid="([^"]+)"/g)) nodes.set(match[1]!, new Element());
  const radios = [...onboardingWidget.matchAll(/<input type="radio" name="([^"]+)" value="([^"]+)" required>/g)].map((match) => Object.assign(new Element(), { name: match[1], value: match[2], required: true }));
  const fields = Array.from({ length: 4 }, () => Object.assign(new Element(), { disabled: true }));
  nodes.get("save")!.disabled = true; nodes.get("custom-background")!.hidden = true; nodes.get("custom-text")!.disabled = true;
  const events = new Map<string, Handler>();
  const sent: { message: Rpc; origin: string }[] = [];
  let timerId = 0;
  const timers = new Map<number, () => void>();
  const origin = options.origin ?? "https://chatgpt.com";
  const parent = { postMessage(message: Rpc, targetOrigin: string) {
    sent.push({ message, origin: targetOrigin });
    if (message.method === "ui/initialize") queueMicrotask(() => respond(message.id!, options.initializeResult ?? { protocolVersion: "2026-01-26", hostInfo: { name: "test-host", version: "1" }, hostCapabilities: { serverTools: {} } }, options.initializeError));
    if (message.method === "tools/call" && message.params?.name === "get_preferences" && options.autoRead !== false) queueMicrotask(() => respond(message.id!, { structuredContent: options.initial ?? empty }));
    if (message.method === "tools/call" && message.params?.name === "save_preferences" && options.autoSave !== undefined) queueMicrotask(() => respond(message.id!, options.autoSave));
  } };
  const window = { openai: options.openai, addEventListener(name: string, fn: Handler) { events.set(name, fn); } };
  function deliver(data: unknown, eventOrigin = origin, source: unknown = parent) { events.get("message")!({ source, origin: eventOrigin, data }); }
  function respond(id: number, result: unknown, error?: string) { deliver({ jsonrpc: "2.0", id, ...(error ? { error: { message: error } } : { result }) }); }
  const root = Object.assign(new Element(), { scrollHeight: 900 });
  const document = {
    referrer: options.referrer ?? "https://chatgpt.com/app", documentElement: root,
    getElementById(id: string) { const node = nodes.get(id); if (!node) throw new Error(`Missing test node ${id}`); return node; },
    querySelectorAll(selector: string) { return selector === "fieldset" ? fields : radios; },
  };
  const script = /<script>([\s\S]*)<\/script>/.exec(onboardingWidget)![1]!;
  runInNewContext(script, { window, document, parent, URL, Map, Error, setTimeout(fn: () => void) { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout(id: number) { timers.delete(id); } });
  const node = (id: string) => nodes.get(id)!;
  const form = node("preferences-form");
  return {
    nodes, radios, fields, sent, timers, node, respond, deliver, root,
    calls: () => sent.map((s) => s.message).filter((m) => m.method === "tools/call"),
    chatMessages: () => sent.map((s) => s.message).filter((m) => m.method === "ui/message"),
    async select(name: string, value: string) { for (const input of radios.filter((input) => input.name === name)) input.checked = input.value === value; await form.emit("change"); },
    async text(value: string) { node("custom-text").value = value; await node("custom-text").emit("input"); },
    submit() { return form.emit("submit", { preventDefault() {} }); },
    clickSave() { return node("save").emit("click", { preventDefault() {} }); },
    notification(reply: unknown, eventOrigin = origin, source: unknown = parent) { deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: reply }, eventOrigin, source); },
    globals(reply: unknown) { events.get("openai:set_globals")!({ detail: { globals: { toolOutput: reply } } }); },
    selected(name: string) { return radios.find((r) => r.name === name && r.checked)?.value; },
  };
}

async function fill(h: ReturnType<typeof harness>, background = "white") {
  await h.select("image_source", "bring_your_own"); await h.select("brightness", "vivid");
  await h.select("background", background); await h.select("output", "pdf");
}

test("setup markup has the exact four questions, accessible native choices, and matching vertical hue rows in three horizontal columns", () => {
  assert.equal((onboardingWidget.match(/<fieldset disabled>/g) ?? []).length, 4);
  for (const question of ["How would you like to source images?", "Which colors make you think &quot;Bright&quot;?", "Would you like a black or white background on your documents?", "Do you want to save your results as..."]) assert.ok(onboardingWidget.includes(`<legend>${question}</legend>`));
  for (const label of ["Bring your own", "Internet stock photos (found by the agent)", "Generated images", "Black", "White", "Custom: you tell me", "PDF", "Word", "Both"]) assert.ok(onboardingWidget.includes(`<span>${label}</span>`));
  assert.equal((onboardingWidget.match(/<input type="radio"/g) ?? []).length, 12);
  assert.equal((onboardingWidget.match(/value="[a-z_]+" required/g) ?? []).length, 12);
  assert.doesNotMatch(onboardingWidget, /<input[^>]+\schecked[\s=>]|localStorage|sessionStorage|\bfetch\(|XMLHttpRequest|<img|<script\s+src=|innerHTML|insertAdjacentHTML/);
  assert.match(onboardingWidget, /grid-template-columns: repeat\(3, minmax\(82px, 1fr\)\)/);
  assert.match(onboardingWidget, /grid-template-rows: repeat\(6, 25px\)/);
  assert.match(onboardingWidget, /\.comparison \{ overflow-x: auto/);
  assert.match(onboardingWidget, /focus-within/); assert.match(onboardingWidget, /prefers-color-scheme: dark/);
  // Unlike a one-line input, a textarea preserves valid saved newlines on reopen.
  assert.match(onboardingWidget, /<textarea id="custom-text"[^>]+maxlength="500"/);
  assert.match(onboardingWidget, /<button id="save" type="button" disabled>Save/);
  // Save feedback sits right beside the button, not at the top of a scrolling card.
  assert.match(onboardingWidget, /<div class="actions"><button id="save"[^>]*>Save<\/button><p id="status" role="status"/);
  assert.ok(onboardingWidget.indexOf('id="error"') > onboardingWidget.indexOf('id="save"'));
  const columns = [...onboardingWidget.matchAll(/<label class="option brightness-choice">([\s\S]*?)<\/label>/g)];
  assert.equal(columns.length, 3);
  columns.forEach((column, index) => {
    const choice = BRIGHTNESS_CHOICES[index]!;
    const swatches = [...column[1]!.matchAll(/data-hue-row="([^"]+)" style="background-color:([^"]+)"/g)];
    assert.deepEqual(swatches.map((s) => [s[1], s[2]]), choice.swatches.map((s) => [s.id, s.css]));
  });
});

test("missing preferences start unselected; all choices and conditional custom text are required, and edits alone never save", async () => {
  const h = harness(); await flush();
  assert.equal(h.radios.filter((r) => r.checked).length, 0); assert.equal(h.node("save").disabled, true);
  assert.ok(h.fields.every((f) => !f.disabled));
  await h.select("image_source", "generated"); await h.select("brightness", "soft"); await h.select("output", "word");
  assert.equal(h.node("save").disabled, true);
  await h.select("background", "custom");
  assert.equal(h.node("custom-background").hidden, false); assert.equal(h.node("custom-text").required, true);
  assert.equal(h.node("custom-text").disabled, false); assert.equal(h.node("save").disabled, true);
  await h.text("   "); assert.equal(h.node("save").disabled, true);
  await h.text("ivory\u0000"); assert.equal(h.node("save").disabled, true);
  await h.text("x".repeat(501)); assert.equal(h.node("save").disabled, true);
  await h.text("  warm ivory  "); assert.equal(h.node("save").disabled, false);
  await h.select("background", "black");
  assert.equal(h.node("custom-background").hidden, true); assert.equal(h.node("custom-text").required, false);
  assert.equal(h.node("custom-text").disabled, true); assert.equal(h.node("save").disabled, false);
  assert.deepEqual(h.calls().map((call) => call.params?.name), ["get_preferences"]);
});

test("explicit Save waits for confirmation, prevents duplicates, and restores only the authoritative reply including literal custom text", async () => {
  const h = harness(); await flush(); await fill(h, "custom");
  await h.text("  <img src=x onerror=alert(1)>  ");
  const saving = h.clickSave(); await flush();
  const call = h.calls().find((call) => call.params?.name === "save_preferences")!;
  assert.ok(call); assert.equal(h.node("save").disabled, true); assert.equal(h.node("save").textContent, "Saving…");
  assert.equal(h.node("preferences-form").attributes["aria-busy"], "true"); assert.ok(h.fields.every((f) => f.disabled));
  assert.doesNotMatch(h.node("status").textContent, /Preferences saved/);
  assert.deepEqual(JSON.parse(JSON.stringify(call.params?.arguments)), { preferences: { version: 1, image_source: "bring_your_own", brightness: "vivid", background: { kind: "custom", custom_text: "<img src=x onerror=alert(1)>" }, output: "pdf" } });
  await h.submit(); assert.equal(h.calls().filter((call) => call.params?.name === "save_preferences").length, 1);
  const authoritative: Preferences = { ...preferences, background: { kind: "custom", custom_text: "<script>literal text</script>" } };
  assert.equal(h.chatMessages().length, 0);
  h.respond(call.id!, { structuredContent: { ...configured(authoritative), saved: true } }); await saving;
  assert.equal(h.node("status").textContent, "Saved on this computer. Doculizer will use these defaults in every chat.");
  assert.equal(h.selected("brightness"), "bright"); assert.equal(h.selected("image_source"), "stock");
  assert.equal(h.selected("output"), "both"); assert.equal(h.node("custom-text").value, "<script>literal text</script>");
  // Saved values leave nothing to click: the button says so until the next change.
  assert.equal(h.node("preferences-form").attributes["aria-busy"], "false");
  assert.equal(h.node("save").disabled, true); assert.equal(h.node("save").textContent, "Saved");
  // The saved message lets the waiting agent carry on; custom text stays out of it.
  const [chat] = h.chatMessages();
  assert.deepEqual(JSON.parse(JSON.stringify(chat!.params)), { role: "user", content: [{ type: "text", text: "I saved my Doculizer defaults in the setup form: stock photos, bright colors, custom background, PDF and Word." }] });
  h.respond(chat!.id!, {}); await flush();
  assert.equal(h.node("status").textContent, "Saved on this computer. Doculizer will use these defaults in every chat.");
  await h.select("output", "pdf"); assert.equal(h.node("save").disabled, false); assert.equal(h.node("save").textContent, "Save");
  const reopened = harness({ initial: configured(authoritative) }); await flush();
  assert.equal(reopened.selected("background"), "custom"); assert.equal(reopened.node("custom-text").value, authoritative.background.kind === "custom" ? authoritative.background.custom_text : "");
  assert.equal(reopened.selected("output"), "both"); assert.equal(reopened.calls().length, 1);
  assert.equal(reopened.node("save").disabled, true); assert.equal(reopened.node("save").textContent, "Saved");
});

test("when the chat message can't be posted, the saved status tells the user to return to the chat", async () => {
  const h = harness({ autoSave: { structuredContent: { ...configured(), saved: true } } }); await flush(); await fill(h);
  await h.submit(); await flush();
  h.respond(h.chatMessages()[0]!.id!, { isError: true }); await flush();
  assert.equal(h.node("status").textContent, "Saved on this computer. Doculizer will use these defaults in every chat. Return to the chat to continue.");
  const failed = harness({ autoSave: { structuredContent: { ...configured(), saved: true } } }); await flush(); await fill(failed);
  await failed.submit(); await flush();
  failed.respond(failed.chatMessages()[0]!.id!, undefined, "Method not supported"); await flush();
  assert.match(failed.node("status").textContent, /Return to the chat to continue\.$/); assert.equal(failed.node("error").textContent, "");
});

test("existing selections reopen without writes; switching from custom omits stale text from a save", async () => {
  const stored: Preferences = { ...preferences, background: { kind: "custom", custom_text: "Ivory" } };
  const h = harness({ initial: configured(stored), autoSave: { structuredContent: { ...configured(preferences), saved: true } } }); await flush();
  assert.equal(h.selected("brightness"), "bright"); assert.equal(h.selected("background"), "custom");
  assert.equal(h.node("custom-text").value, "Ivory"); assert.equal(h.node("custom-background").hidden, false);
  assert.equal(h.calls().length, 1); assert.match(h.node("status").textContent, /saved defaults/);
  assert.equal(h.node("save").disabled, true); assert.equal(h.node("save").textContent, "Saved");
  await h.submit(); assert.equal(h.calls().length, 1);
  await h.select("background", "white"); assert.equal(h.node("save").textContent, "Save"); await h.submit();
  const args = h.calls().find((call) => call.params?.name === "save_preferences")!.params?.arguments;
  assert.deepEqual(JSON.parse(JSON.stringify(args)), { preferences });
});

test("server save errors keep choices for retry and never claim success", async () => {
  const h = harness(); await flush(); await fill(h);
  const saving = h.submit(); await flush();
  h.respond(h.calls().at(-1)!.id!, { isError: true, content: [{ type: "text", text: "Storage is read-only" }] }); await saving;
  assert.match(h.node("status").textContent, /Save not confirmed/); assert.equal(h.node("error").textContent, "Storage is read-only");
  assert.equal(h.selected("image_source"), "bring_your_own"); assert.equal(h.node("save").disabled, false);
  const retry = h.submit(); await flush(); h.respond(h.calls().at(-1)!.id!, { structuredContent: { ...configured(), saved: true } }); await retry;
  assert.match(h.node("status").textContent, /^Saved on this computer/); assert.equal(h.node("error").textContent, "");
});

test("timeout and missing save confirmation are visible failures, not successful saves", async () => {
  const h = harness(); await flush(); await fill(h);
  const saving = h.submit(); await flush(); assert.equal(h.timers.size, 1);
  [...h.timers.values()][0]!(); await saving;
  assert.match(h.node("status").textContent, /not confirmed/); assert.match(h.node("error").textContent, /status may be unknown/);
  const retry = h.submit(); await flush(); h.respond(h.calls().at(-1)!.id!, { structuredContent: configured() }); await retry;
  assert.match(h.node("status").textContent, /not confirmed/); assert.match(h.node("error").textContent, /did not confirm/);
});

test("corrupt or invalid saved state is visible and cannot be silently replaced", async () => {
  const h = harness({ initial: { status: "error", preferences: null, error: "Saved file is corrupt; left unchanged. Ask the operator to repair it." } }); await flush();
  assert.match(h.node("error").textContent, /corrupt; left unchanged/); assert.match(h.node("status").textContent, /Nothing has been changed/);
  assert.ok(h.fields.every((f) => f.disabled)); assert.equal(h.node("save").disabled, true);
  await h.submit(); assert.deepEqual(h.calls().map((call) => call.params?.name), ["get_preferences"]);
  const invalid = harness({ initial: { status: "configured", preferences: { version: 1 } } }); await flush();
  assert.match(invalid.node("error").textContent, /invalid saved preferences/); assert.equal(invalid.node("save").disabled, true);
});

test("host bridge checks parent source and referrer origin, and pins origin when referrer is absent", async () => {
  const h = harness({ autoRead: false }); await flush();
  h.notification({ structuredContent: configured() }, "https://evil.example");
  h.notification({ structuredContent: configured() }, "https://chatgpt.com", {});
  assert.equal(h.radios.filter((r) => r.checked).length, 0); assert.equal(h.node("save").disabled, true);
  h.notification({ structuredContent: configured() }); assert.equal(h.selected("output"), "both");
  assert.ok(h.sent.every((sent) => sent.origin === "https://chatgpt.com"));
  const pinned = harness({ referrer: "", origin: "https://host.example", autoRead: false }); await flush();
  assert.equal(pinned.sent[0]?.origin, "*"); assert.equal(pinned.sent[1]?.origin, "https://host.example");
  pinned.notification({ structuredContent: configured() }, "https://evil.example"); assert.equal(pinned.selected("output"), undefined);
  pinned.notification({ structuredContent: configured() }); assert.equal(pinned.selected("output"), "both");
  // Resolve the deliberately pending read calls; they must not replace rendered values.
  h.respond(h.calls()[0]!.id!, { structuredContent: empty }); pinned.respond(pinned.calls()[0]!.id!, { structuredContent: empty }); await flush();
  assert.equal(h.selected("output"), "both"); assert.equal(pinned.selected("output"), "both");
});

test("late tool notifications cannot erase unsaved edits, in-flight saves or a confirmed save", async () => {
  const h = harness(); await flush(); await fill(h);
  h.notification({ structuredContent: configured() }); assert.equal(h.selected("output"), "pdf");
  const saving = h.submit(); await flush(); h.notification({ structuredContent: empty }); assert.equal(h.selected("output"), "pdf");
  h.respond(h.calls().at(-1)!.id!, { structuredContent: { ...configured(), saved: true } }); await saving;
  h.notification({ structuredContent: empty }); assert.equal(h.selected("output"), "both");
  assert.match(h.node("status").textContent, /^Saved on this computer/);
});

test("a late read failure does not replace state supplied by the host or discard edits", async () => {
  const h = harness({ autoRead: false }); await flush();
  h.notification({ structuredContent: configured() }); await h.select("output", "word");
  h.respond(h.calls()[0]!.id!, undefined, "Host read failed"); await flush();
  assert.equal(h.selected("output"), "word"); assert.equal(h.node("save").disabled, false);
  assert.equal(h.node("error").textContent, ""); assert.match(h.node("status").textContent, /Unsaved changes/);
});

test("ChatGPT compatibility bridge can read and explicitly save when MCP Apps initialization is unavailable", async () => {
  const calls: { name: string; args: unknown }[] = [], prompts: unknown[] = [];
  const h = harness({ initializeError: "MCP Apps unavailable", openai: { async callTool(name, args) {
    calls.push({ name, args }); return name === "get_preferences" ? configured() : { structuredContent: { ...configured({ ...preferences, output: "word" }), saved: true } };
  }, async sendFollowUpMessage(message) { prompts.push(message); } } }); await flush();
  assert.equal(h.selected("output"), "both"); assert.equal(h.node("save").disabled, true);
  await h.select("output", "word"); assert.equal(h.node("save").disabled, false);
  await h.submit(); await flush(); assert.deepEqual(calls.map((call) => call.name), ["get_preferences", "save_preferences"]);
  assert.equal(h.node("status").textContent, "Saved on this computer. Doculizer will use these defaults in every chat.");
  assert.deepEqual(JSON.parse(JSON.stringify(prompts)), [{ prompt: "I saved my Doculizer defaults in the setup form: stock photos, bright colors, white background, Word." }]);
  const output = harness({ initializeError: "MCP Apps unavailable", openai: { toolOutput: configured(), async callTool() { return { ...configured(), saved: true }; } } }); await flush();
  assert.equal(output.calls().length, 0); assert.equal(output.selected("brightness"), "bright");
  output.globals(empty); assert.equal(output.selected("output"), "both");
});

test("an unsupported host shows a visible error and cannot silently save", async () => {
  const h = harness({ initializeError: "This host does not support MCP Apps." }); await flush();
  assert.equal(h.node("save").disabled, true); assert.ok(h.fields.every((f) => f.disabled));
  assert.match(h.node("error").textContent, /does not support MCP Apps/);
  await h.submit(); assert.equal(h.calls().length, 0);
});

test("initialization requires the supported protocol and tool-call capability and declares inline display", async () => {
  const old = harness({ initializeResult: { protocolVersion: "2025-01-01", hostCapabilities: { serverTools: {} } } }); await flush();
  assert.equal(old.calls().length, 0); assert.equal(old.node("save").disabled, true);
  assert.match(old.node("error").textContent, /supported MCP Apps protocol/);
  const noTools = harness({ initializeResult: { protocolVersion: "2026-01-26", hostCapabilities: {} } }); await flush();
  assert.equal(noTools.calls().length, 0); assert.match(noTools.node("error").textContent, /does not support tool calls/);
  assert.deepEqual(JSON.parse(JSON.stringify(old.sent[0]!.message.params)), {
    protocolVersion: "2026-01-26", appInfo: { name: "Doculizer setup", version: "0.1.0" }, appCapabilities: { availableDisplayModes: ["inline"] },
  });
});

test("host requests with colliding ids cannot prematurely confirm saves; ping and teardown are acknowledged", async () => {
  const h = harness(); await flush(); await fill(h);
  const saving = h.submit(); await flush();
  const id = h.calls().at(-1)!.id!;
  h.deliver({ jsonrpc: "2.0", id, method: "ping" });
  assert.equal(h.node("save").textContent, "Saving…"); assert.equal(h.node("error").textContent, "");
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent.at(-1)!.message)), { jsonrpc: "2.0", id, result: {} });
  h.respond(id, { structuredContent: { ...configured(), saved: true } }); await saving;
  assert.match(h.node("status").textContent, /^Saved on this computer/);
  h.deliver({ jsonrpc: "2.0", id: 500, method: "ui/resource-teardown", params: {} });
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent.at(-1)!.message)), { jsonrpc: "2.0", id: 500, result: {} });
});

test("ChatGPT compatibility saves time out visibly, retain edits, and ignore a late confirmation", async () => {
  let late: ((value: unknown) => void) | undefined;
  const h = harness({ initializeError: "No MCP Apps", openai: { async callTool(name) {
    if (name === "get_preferences") return configured();
    return new Promise((resolve) => { late = resolve; });
  } } }); await flush(); await h.select("output", "word");
  const saving = h.submit(); await flush();
  assert.equal(h.node("save").disabled, true); assert.equal(h.timers.size, 1);
  [...h.timers.values()][0]!(); await saving;
  assert.match(h.node("status").textContent, /Save not confirmed/); assert.match(h.node("error").textContent, /status may be unknown/);
  assert.equal(h.selected("output"), "word"); assert.equal(h.node("save").disabled, false);
  late!({ ...configured(), saved: true }); await flush();
  assert.match(h.node("status").textContent, /Save not confirmed/); assert.equal(h.selected("output"), "word");
});

test("host theme overrides OS styling on initialization and trusted changes, with ChatGPT compatibility", async () => {
  const h = harness({ initializeResult: { protocolVersion: "2026-01-26", hostCapabilities: { serverTools: {} }, hostContext: { theme: "dark" } } }); await flush();
  assert.equal(h.root.attributes["data-theme"], "dark");
  const theme = (value: string, origin = "https://chatgpt.com") => h.deliver({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: value } }, origin);
  theme("light", "https://evil.example"); assert.equal(h.root.attributes["data-theme"], "dark");
  theme("light"); assert.equal(h.root.attributes["data-theme"], "light");
  theme("url(https://evil.example)"); assert.equal(h.root.attributes["data-theme"], "light");
  const fallback = harness({ initializeError: "Unsupported", openai: { theme: "dark", toolOutput: configured(), async callTool() { return configured(); } } }); await flush();
  assert.equal(fallback.root.attributes["data-theme"], "dark");
});
