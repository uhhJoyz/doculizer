import { BACKGROUND_CHOICES, BRIGHTNESS_CHOICES, BRIGHTNESS_QUESTION, IMAGE_SOURCE_CHOICES, OUTPUT_CHOICES, PREFERENCES_VERSION, type Preferences } from "./preferences.js";

// Only trusted static labels/colors enter the HTML. Saved/user text is assigned to
// input.value/textContent in the browser, never interpolated into markup or CSS.
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
function radios(name: string, choices: readonly { id: string; label: string }[]) {
  return choices.map(({ id, label }) => `<label class="option"><input type="radio" name="${name}" value="${id}" required><span>${escapeHtml(label)}</span></label>`).join("\n");
}
const brightness = BRIGHTNESS_CHOICES.map((choice) => `<label class="option brightness-choice">
  <span class="choice-name"><input type="radio" name="brightness" value="${choice.id}" required><span>${escapeHtml(choice.label)}</span></span>
  <span class="swatches" aria-hidden="true">${choice.swatches.map((swatch) => `<span class="swatch" data-hue-row="${swatch.id}" style="background-color:${swatch.css}"></span>`).join("")}</span>
  <span class="sr-only">${escapeHtml(choice.description)}; red, amber, green, cyan, blue and violet swatches.</span>
</label>`).join("\n");
// Words for the chat message the form sends after a save. Custom background
// text stays out of it: the agent reads saved values with get_preferences.
const summaryLabels: { [K in "image_source" | "brightness" | "output"]: Record<Preferences[K], string> } & { background: Record<Preferences["background"]["kind"], string> } = {
  image_source: { bring_your_own: "my own images", stock: "stock photos", generated: "generated images" },
  brightness: { vivid: "vivid colors", bright: "bright colors", soft: "soft colors" },
  background: { black: "black background", white: "white background", custom: "custom background" },
  output: { pdf: "PDF", word: "Word", both: "PDF and Word" },
};

// Dependency-free MCP Apps form. Durable state lives exclusively on the server.
export const onboardingWidget = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; --bg: #fff; --fg: #18252e; --muted: #44515c; --border: #8996a2; --selected: #075fb5; --tint: #edf5ff; --error: #a11b1b; }
  @media (prefers-color-scheme: dark) { :root { --bg: #202124; --fg: #f2f4f7; --muted: #c4cbd4; --border: #8b98a7; --selected: #9dceff; --tint: #203951; --error: #ffb4b4; } }
  :root[data-theme="light"] { color-scheme: light; --bg: #fff; --fg: #18252e; --muted: #44515c; --border: #8996a2; --selected: #075fb5; --tint: #edf5ff; --error: #a11b1b; }
  :root[data-theme="dark"] { color-scheme: dark; --bg: #202124; --fg: #f2f4f7; --muted: #c4cbd4; --border: #8b98a7; --selected: #9dceff; --tint: #203951; --error: #ffb4b4; }
  * { box-sizing: border-box; } body { margin: 0; padding: 16px; background: var(--bg); color: var(--fg); }
  h2 { margin: 0 0 8px; font-size: 20px; } p { font-size: 14px; line-height: 1.45; margin: 8px 0; }
  form { max-width: 720px; } fieldset { border: 0; padding: 0; margin: 22px 0; min-width: 0; }
  legend { padding: 0; margin-bottom: 10px; font-weight: 650; line-height: 1.4; }
  .options { display: flex; flex-wrap: wrap; gap: 8px; } .option { border: 2px solid var(--border); border-radius: 8px; padding: 10px; display: flex; align-items: center; gap: 7px; cursor: pointer; }
  .option:has(input:checked) { border-color: var(--selected); background: var(--tint); }
  .option:focus-within, button:focus-visible, #custom-text:focus-visible { outline: 3px solid var(--selected); outline-offset: 3px; }
  input[type=radio] { width: 18px; height: 18px; margin: 0; flex: 0 0 auto; accent-color: var(--selected); }
  fieldset:disabled .option { cursor: default; } .comparison { overflow-x: auto; padding: 4px; margin: -4px; }
  .brightness-options { display: grid; grid-template-columns: repeat(3, minmax(82px, 1fr)); gap: 8px; min-width: 270px; }
  .brightness-choice { display: flex; flex-direction: column; align-items: stretch; padding: 8px; gap: 10px; }
  .choice-name { display: flex; align-items: center; justify-content: center; gap: 5px; min-height: 26px; font-size: 14px; }
  .swatches { display: grid; grid-template-rows: repeat(6, 25px); gap: 5px; }
  .swatch { display: block; border: 1px solid #0005; border-radius: 3px; forced-color-adjust: none; }
  .hint { color: var(--muted); } #custom-background { margin-top: 12px; } #custom-background label { display: block; margin-bottom: 6px; }
  #custom-text { width: 100%; padding: 10px; font: inherit; border: 1px solid var(--border); border-radius: 5px; background: var(--bg); color: var(--fg); }
  button { font: inherit; padding: 10px 20px; border: 2px solid var(--selected); border-radius: 7px; background: var(--selected); color: var(--bg); cursor: pointer; }
  button:disabled { opacity: .55; cursor: not-allowed; } #error { color: var(--error); white-space: pre-wrap; overflow-wrap: anywhere; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; } .actions #status { margin: 0; flex: 1 1 240px; }
  [hidden] { display: none !important; } .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style></head><body>
<h2>Make Doculizer yours</h2>
<p class="hint">Choose your defaults. Nothing is saved until you select Save.</p>
<form id="preferences-form">
  <fieldset disabled><legend>How would you like to source images?</legend><div class="options">${radios("image_source", IMAGE_SOURCE_CHOICES.map((choice) => ({ ...choice, label: choice.id === "stock" ? "Internet stock photos (found by the agent)" : choice.label })))}</div>
    <p class="hint">Generated images are drawn with the bundled VectorCraft, or ChatGPT's own image generation for styles it can't draw. Stock photo search isn't available yet.</p>
  </fieldset>
  <fieldset disabled><legend>${escapeHtml(BRIGHTNESS_QUESTION)}</legend><div class="comparison"><div class="brightness-options">${brightness}</div></div></fieldset>
  <fieldset disabled><legend>Would you like a black or white background on your documents?</legend><div class="options">${radios("background", BACKGROUND_CHOICES.map((choice) => ({ ...choice, label: choice.id === "custom" ? "Custom: you tell me" : choice.label })))}</div>
    <div id="custom-background" hidden><label for="custom-text">Your custom background</label><textarea id="custom-text" rows="3" maxlength="500" placeholder="For example: warm ivory or #FFF8E7" disabled></textarea><p class="hint">Describe a color or background, up to 500 characters.</p></div>
  </fieldset>
  <fieldset disabled><legend>Do you want to save your results as...</legend><div class="options">${radios("output", OUTPUT_CHOICES)}</div>
    <p class="hint">Both attaches a PDF and an editable Word file to each finished document.</p></fieldset>
  <!-- Feedback sits beside Save: the card may scroll, and the top is out of view. -->
  <div class="actions"><button id="save" type="button" disabled>Save</button><p id="status" role="status" aria-live="polite">Loading saved preferences…</p></div>
  <p id="error" role="alert"></p>
</form>
<script>
  // stored: the form was filled from saved preferences (or a confirmed save); with
  // no edits since, Save reads "Saved" and stays off, so a click is never a no-op.
  const pending = new Map(); let next = 1, bridgeReady = false, loaded = false, blocked = false, dirty = false, saving = false, stored = false;
  const summaryLabels = ${JSON.stringify(summaryLabels)};
  const form = document.getElementById('preferences-form'), status = document.getElementById('status'), error = document.getElementById('error');
  const save = document.getElementById('save'), custom = document.getElementById('custom-background'), customText = document.getElementById('custom-text');
  const radios = Array.from(document.querySelectorAll('input[type="radio"]')), fields = Array.from(document.querySelectorAll('fieldset'));
  // Referrer gives an origin on hosts that supply it. Otherwise pin the first
  // recognized parent bridge message; source checking is mandatory even then.
  let hostOrigin = null;
  try { const ref = new URL(document.referrer); if (/^https?:$/.test(ref.protocol)) hostOrigin = ref.origin; } catch {}
  function post(message) { parent.postMessage(message, hostOrigin && hostOrigin !== 'null' ? hostOrigin : '*'); }
  function hostTheme(theme) { if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme); }
  function rpc(method, params) {
    const id = next++;
    return new Promise((resolve, reject) => {
      if (parent === window) { reject(new Error('Open this form in an MCP Apps host.')); return; }
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Host did not respond. The save status may be unknown; reopen setup to check before retrying.')); }, 15000);
      pending.set(id, { resolve, reject, timer });
      try { post({ jsonrpc: '2.0', id, method, params }); }
      catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
    });
  }
  function notifySize() {
    if (!bridgeReady) return;
    try { post({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: document.documentElement.scrollHeight } }); } catch {}
  }
  function selected(name) { return radios.find((input) => input.name === name && input.checked)?.value; }
  function validPreferences(p) {
    if (!p || p.version !== ${PREFERENCES_VERSION} || !['bring_your_own','stock','generated'].includes(p.image_source) || !['vivid','bright','soft'].includes(p.brightness) || !['pdf','word','both'].includes(p.output)) return false;
    if (!p.background || !['black','white','custom'].includes(p.background.kind)) return false;
    if (p.background.kind !== 'custom') return Object.keys(p.background).length === 1;
    const text = p.background.custom_text;
    return Object.keys(p.background).length === 2 && typeof text === 'string' && text.trim().length > 0 && text.trim().length <= 500 && !/[\\u0000-\\u0008\\u000b-\\u001f\\u007f\\ufffc]/u.test(text);
  }
  function choices() {
    const kind = selected('background');
    return { version: ${PREFERENCES_VERSION}, image_source: selected('image_source'), brightness: selected('brightness'), background: kind === 'custom' ? { kind, custom_text: customText.value.trim() } : { kind }, output: selected('output') };
  }
  function update() {
    const isCustom = selected('background') === 'custom';
    custom.hidden = !isCustom; customText.required = isCustom; customText.disabled = !isCustom || !loaded || blocked || saving;
    for (const field of fields) field.disabled = !loaded || blocked || saving;
    const unchanged = stored && !dirty;
    save.disabled = !loaded || blocked || saving || unchanged || (!bridgeReady && typeof window.openai?.callTool !== 'function') || !validPreferences(choices());
    save.textContent = saving ? 'Saving…' : unchanged ? 'Saved' : 'Save'; form.setAttribute('aria-busy', saving ? 'true' : 'false');
    notifySize();
  }
  function message(e) { return typeof e?.message === 'string' ? e.message : 'The host or server could not complete this operation.'; }
  function decode(reply) {
    if (reply?.isError) throw new Error(reply.content?.filter((item) => item.type === 'text').map((item) => item.text).join('\\n') || 'The server rejected this operation.');
    if (reply?.structuredContent) return reply.structuredContent;
    if (reply?.status) return reply; // ChatGPT compatibility toolOutput/callTool.
    for (const item of reply?.content || []) { if (item.type === 'text') { try { return JSON.parse(item.text); } catch {} } }
    throw new Error('The server returned an invalid preferences reply.');
  }
  function render(data, force = false) {
    if (!force && (dirty || saving)) return;
    if (data?.status === 'error') throw new Error(typeof data.error === 'string' ? data.error : 'Saved preferences cannot be read. They were left unchanged.');
    if (data?.status !== 'configured' && data?.status !== 'not_configured') throw new Error('The server returned an invalid preferences status.');
    if (data.status === 'configured' && !validPreferences(data.preferences)) throw new Error('The server returned invalid saved preferences.');
    if (data.status === 'not_configured' && data.preferences !== null) throw new Error('The server returned an invalid empty preferences state.');
    const p = data.preferences;
    for (const input of radios) input.checked = Boolean(p && input.value === (input.name === 'background' ? p.background.kind : p[input.name]));
    customText.value = p?.background.kind === 'custom' ? p.background.custom_text : '';
    loaded = true; blocked = false; dirty = false; stored = Boolean(p); error.textContent = '';
    status.textContent = p ? 'These are your saved defaults. Change any choice, then select Save.' : 'Choose all four options, then select Save.';
    update();
  }
  function readFailed(e) { loaded = false; blocked = true; status.textContent = 'Preferences unavailable. Nothing has been changed.'; error.textContent = message(e); update(); }
  function compatibilityCall(name, args) {
    // Compatibility promises have no JSON-RPC id, but still need a finite wait.
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Host did not respond. The save status may be unknown; reopen setup to check before retrying.')), 15000);
      Promise.resolve().then(() => window.openai.callTool(name, args)).then(
        (reply) => { clearTimeout(timer); resolve(reply); },
        (e) => { clearTimeout(timer); reject(e); }
      );
    });
  }
  async function callTool(name, args) {
    if (bridgeReady) return rpc('tools/call', { name, arguments: args });
    if (typeof window.openai?.callTool === 'function') return compatibilityCall(name, args);
    throw new Error('This host cannot save from the form. Ask ChatGPT to read and save your preferences in the conversation.');
  }
  function hostResult(reply) {
    if (loaded || dirty || saving) return; // Late show/read notifications cannot erase edits or a confirmed save.
    try { render(decode(reply)); } catch (e) { readFailed(e); }
  }
  form.addEventListener('change', () => {
    if (!loaded || blocked || saving) return;
    dirty = true; error.textContent = ''; status.textContent = 'Unsaved changes. Select Save when ready.'; update();
  });
  customText.addEventListener('input', () => {
    if (!loaded || blocked || saving) return;
    dirty = true; error.textContent = ''; status.textContent = 'Unsaved changes. Select Save when ready.'; update();
  });
  async function submit(event) {
    event.preventDefault();
    if (save.disabled || saving || !validPreferences(choices())) return;
    const preferences = choices(); saving = true; error.textContent = ''; status.textContent = 'Saving preferences…'; update();
    try {
      const data = decode(await callTool('save_preferences', { preferences }));
      if (data.status !== 'configured' || data.saved !== true || !validPreferences(data.preferences)) throw new Error('The server did not confirm a successful save. Reopen setup to check your saved values.');
      render(data, true); status.textContent = 'Saved on this computer. Doculizer will use these defaults in every chat.';
      tellChat(data.preferences);
    } catch (e) { status.textContent = 'Save not confirmed. Your choices remain in this form.'; error.textContent = message(e); }
    finally { saving = false; update(); }
  }
  // The agent waits for the form, so a confirmed save posts a chat message that
  // lets it carry on. Without that, the user has to return to the chat.
  async function tellChat(p) {
    const text = 'I saved my Doculizer defaults in the setup form: ' + [summaryLabels.image_source[p.image_source], summaryLabels.brightness[p.brightness], summaryLabels.background[p.background.kind], summaryLabels.output[p.output]].join(', ') + '.';
    try {
      if (bridgeReady) { if ((await rpc('ui/message', { role: 'user', content: [{ type: 'text', text }] }))?.isError) throw new Error('Message rejected'); }
      else if (typeof window.openai?.sendFollowUpMessage === 'function') await window.openai.sendFollowUpMessage({ prompt: text });
      else throw new Error('No chat message support');
    } catch { if (stored && !dirty && !saving) status.textContent += ' Return to the chat to continue.'; }
  }
  // Saving is a bridge action, never an HTML form submission. Some supported
  // sandboxes omit allow-forms and suppress native submit events entirely.
  save.addEventListener('click', submit);
  form.addEventListener('submit', submit);
  window.addEventListener('message', (event) => {
    if (event.source !== parent || event.data?.jsonrpc !== '2.0' || (hostOrigin && event.origin !== hostOrigin)) return;
    const m = event.data;
    // Host requests have their own id space; they must never settle our requests.
    const p = m.method === undefined && ('result' in m || 'error' in m) ? pending.get(m.id) : undefined;
    const hostRequest = typeof m.method === 'string' && m.id !== undefined;
    if (!p && !hostRequest && !['ui/notifications/tool-result', 'ui/notifications/host-context-changed'].includes(m.method)) return;
    if (!hostOrigin && typeof event.origin === 'string') hostOrigin = event.origin;
    if (p) { clearTimeout(p.timer); pending.delete(m.id); m.error ? p.reject(m.error) : p.resolve(m.result); }
    else if (hostRequest) {
      if (m.method === 'ping' || m.method === 'ui/resource-teardown') post({ jsonrpc: '2.0', id: m.id, result: {} });
      else post({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not supported' } });
    }
    else if (m.method === 'ui/notifications/host-context-changed') hostTheme(m.params?.theme);
    else hostResult(m.params);
  });
  window.addEventListener('openai:set_globals', (event) => { hostTheme(event.detail?.globals?.theme); if (event.detail?.globals?.toolOutput) hostResult(event.detail.globals.toolOutput); });
  hostTheme(window.openai?.theme);
  if (window.openai?.toolOutput) hostResult(window.openai.toolOutput);
  (async () => {
    try {
      const initialized = await rpc('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'Doculizer setup', version: '0.1.0' }, appCapabilities: { availableDisplayModes: ['inline'] } });
      if (initialized?.protocolVersion !== '2026-01-26') throw new Error('This host did not negotiate a supported MCP Apps protocol version.');
      if (!initialized?.hostCapabilities?.serverTools) throw new Error('This host does not support tool calls from the setup form. Ask ChatGPT to save your confirmed choices in the conversation.');
      hostTheme(initialized.hostContext?.theme);
      bridgeReady = true; post({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }); update();
    } catch (e) {
      bridgeReady = false;
      if (typeof window.openai?.callTool !== 'function') { readFailed(e); return; }
    }
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(notifySize).observe(document.documentElement);
    if (!loaded) {
      try { hostResult(await callTool('get_preferences', {})); }
      catch (e) { if (!loaded && !dirty && !saving) readFailed(e); }
    }
  })();
</script></body></html>`;
