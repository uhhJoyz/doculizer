import express, { type ErrorRequestHandler } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "./mcp.js";
import { DocumentService } from "./service.js";
import { equal } from "./store.js";
import { oauthVerifier } from "./oauth.js";

export function createApp(service: DocumentService, options: { verifyToken?: (token: string) => Promise<void> } = {}) {
  const app = express(), cfg = service.cfg;
  app.disable("x-powered-by");
  const allowedHosts = new Set([new URL(cfg.publicBaseUrl).hostname, "localhost", "127.0.0.1", "[::1]"]);
  app.use((req, res, next) => {
    if (!allowedHosts.has(req.hostname)) { res.status(403).send("Host not allowed"); return; }
    res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" });
    next();
  });
  app.get("/healthz", (_req, res) => { res.json({ status: "ok" }); });
  const verify = cfg.oauth ? options.verifyToken ?? oauthVerifier(cfg.oauth) : undefined;
  const metadataUrl = `${cfg.publicBaseUrl}/.well-known/oauth-protected-resource/mcp`;
  if (cfg.oauth) {
    app.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (_req, res) => {
      res.json({ resource: cfg.oauth!.audience, authorization_servers: [cfg.oauth!.issuer], scopes_supported: [cfg.oauth!.scope], resource_name: "Doculizer" });
    });
  }
  // Private single-owner service. The MCP connection supplies the bearer token;
  // download URLs instead carry scoped, expiring signatures for browser access.
  app.use("/mcp", async (req, res, next) => {
    if (verify) {
      try {
        const match = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "");
        if (!match) throw new Error();
        await verify(match[1]!);
      } catch {
        res.set("WWW-Authenticate", `Bearer resource_metadata="${metadataUrl}", scope="${cfg.oauth!.scope}", error="invalid_token", error_description="Sign in to Doculizer"`).status(401).json({ error: "Unauthorized" }); return;
      }
    }
    if (cfg.apiKey && !equal(req.headers.authorization ?? "", `Bearer ${cfg.apiKey}`)) { res.status(401).json({ error: "Unauthorized" }); return; }
    const origin = req.headers.origin;
    if (origin && origin !== cfg.publicBaseUrl) { res.status(403).json({ error: "Origin not allowed" }); return; }
    next();
  });
  const requests = new Map<string, { start: number; count: number }>();
  app.use("/mcp", (req, res, next) => {
    const now = Date.now(), ip = req.ip ?? "unknown";
    for (const [key, value] of requests) if (now - value.start > 60000) requests.delete(key);
    const entry = requests.get(ip) ?? { start: now, count: 0 }; entry.count++; requests.set(ip, entry);
    if (entry.count > 60) { res.set("Retry-After", "60").status(429).json({ error: "Rate limit exceeded" }); return; }
    next();
  });
  app.post("/mcp", express.json({ limit: "512kb" }), async (req, res) => {
    const server = createMcpServer(service);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void transport.close(); void server.close(); });
    try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
    catch { if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "MCP request failed" } }); }
  });
  app.all("/mcp", (_req, res) => { res.set("Allow", "POST").status(405).end(); });
  app.get("/files/:id/:file", async (req, res) => {
    try {
      const { expires, signature } = req.query;
      if (typeof expires !== "string" || typeof signature !== "string") { res.status(404).end(); return; }
      const path = await service.store.download(req.params.id, req.params.file, expires, signature);
      const inline = req.params.file.endsWith(".png") || req.params.file.endsWith(".pdf");
      res.set("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${req.params.file}"`);
      if (req.params.file.endsWith(".typ")) res.type("text/plain");
      res.sendFile(path, { dotfiles: "deny" }, (e) => { if (e && !res.headersSent) res.status(404).end(); });
    } catch { res.status(404).end(); }
  });
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = error?.type === "entity.too.large" ? 413 : 400;
    if (!res.headersSent) res.status(status).json({ error: status === 413 ? "Request body too large" : "Invalid request" });
  };
  app.use(errors);
  return app;
}
