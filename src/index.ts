import { config } from "./config.js";
import { DocumentService } from "./service.js";
import { createApp } from "./http.js";

const cfg = config();
const service = new DocumentService(cfg);
await service.init();
const app = createApp(service);
const server = app.listen(cfg.port, cfg.host, () => { console.log(`Doculizer listening on ${cfg.host}:${cfg.port}; MCP: ${cfg.publicBaseUrl}/mcp`); });
const cleanup = setInterval(() => { void service.store.cleanup().catch(() => console.error("Document retention cleanup failed")); }, 15 * 60 * 1000);
cleanup.unref();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { clearInterval(cleanup); server.close(); });
