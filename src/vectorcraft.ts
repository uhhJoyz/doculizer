import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { config } from "./config.js";

// The plugin's second MCP server: VectorCraft's own stdio server, launched
// headless and confined to Doculizer's image folder, where design_document reads
// the artwork it exports. MCP messages pass straight through.
const cfg = config();
await mkdir(cfg.imageDir, { recursive: true });
const child = spawn(cfg.vectorcraft, ["mcp", "--headless", "--automation-read-root", cfg.imageDir, "--automation-write-root", cfg.imageDir], { stdio: "inherit" });
child.on("error", (e) => { console.error(`Cannot start VectorCraft (${cfg.vectorcraft}): ${e.message}`); process.exit(1); });
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
