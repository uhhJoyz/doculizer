// A small MCP Apps UI: standard JSON-RPC bridge, no framework or external scripts.
export const widget = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; padding: 16px; background: light-dark(#f7f8fa,#202124); color: light-dark(#172b36,#eee); }
  header { display: flex; justify-content: space-between; align-items: start; gap: 12px; }
  h2 { font-size: 18px; margin: 0 0 6px; } p { margin: 6px 0; font-size: 13px; }
  img { display: block; width: 100%; height: auto; box-shadow: 0 2px 10px #0002; margin-top: 12px; }
  #pages { max-height: 560px; overflow-y: auto; padding: 4px; }
  #notice { opacity: .8; } #error { color: light-dark(#a40000,#ffabab); }
</style></head><body>
<header><div><h2 id="title">Doculizer</h2><p id="status" role="status">Loading document…</p></div></header>
<p id="notice">Preview only. Ask ChatGPT to save the PDF or Word file to your computer.</p><p id="error" role="alert"></p>
<div id="pages" aria-label="Document preview"></div>
<script>
  const pending = new Map(); let next = 1;
  function rpc(method, params) {
    const id = next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Host did not respond')); }, 15000);
      pending.set(id, { resolve, reject, timer });
      parent.postMessage({jsonrpc:'2.0', id, method, params}, '*');
    });
  }
  // Only inline PNG page images supplied by the server, never remote or script URLs.
  function safeImage(value) {
    return typeof value === 'string' && /^data:image\\/png;base64,[A-Za-z0-9+\\/]+=*$/.test(value) ? value : null;
  }
  function notifySize() {
    parent.postMessage({jsonrpc:'2.0', method:'ui/notifications/size-changed', params:{height:document.documentElement.scrollHeight}}, '*');
  }
  function render(d, meta) {
    const previews = meta && meta['doculizer/previews'];
    if (!d || !Array.isArray(previews)) return;
    document.getElementById('title').textContent = d.title || 'Document';
    document.getElementById('status').textContent = d.page_count + ' page(s) · Designed with Typst';
    const pages = document.getElementById('pages'); pages.replaceChildren();
    previews.forEach((value, i) => {
      const src = safeImage(value); if (!src) return;
      const img = document.createElement('img'); img.src = src; img.alt = 'Page ' + (i+1) + ' of ' + d.title; img.loading = 'lazy';
      img.onerror = () => { document.getElementById('error').textContent = 'A page preview could not be displayed.'; };
      pages.append(img);
    });
  }
  window.addEventListener('message', (e) => {
    if (e.source !== parent || e.data?.jsonrpc !== '2.0') return;
    const m = e.data, p = pending.get(m.id);
    if (p) { clearTimeout(p.timer); pending.delete(m.id); m.error ? p.reject(m.error) : p.resolve(m.result); }
    else if (m.method === 'ui/notifications/tool-result') render(m.params?.structuredContent, m.params?._meta);
  });
  (async () => {
    try {
      await rpc('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'Doculizer preview', version: '0.1.0' }, appCapabilities: {} });
      parent.postMessage({jsonrpc:'2.0', method:'ui/notifications/initialized', params:{}}, '*');
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(notifySize).observe(document.documentElement);
    } catch { if (window.openai?.toolOutput) render(window.openai.toolOutput, window.openai.toolResponseMetadata?.call_tool_result?._meta ?? window.openai.toolResponseMetadata); }
  })();
</script></body></html>`;
