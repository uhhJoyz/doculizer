import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { config } from "./config.js";
import { DocumentService } from "./service.js";
import { createMcpServer } from "./mcp.js";

// Launched by the desktop host over stdio. Stdout carries MCP messages only;
// diagnostics go to stderr, including any a bundled library (pdf.js) logs.
console.log = console.info = console.debug = console.error;
const cfg = config();
const service = new DocumentService(cfg);
await service.init();
await createMcpServer(service).connect(new StdioServerTransport());
console.error(`Doculizer ready. Data: ${cfg.dataDir}; saved files: ${cfg.outputDir}; Typst: ${cfg.typst}; WordCraft: ${cfg.wordcraft}`);
const cleanup = setInterval(() => { void service.store.cleanup().catch(() => console.error("Document retention cleanup failed")); }, 15 * 60 * 1000);
cleanup.unref();
