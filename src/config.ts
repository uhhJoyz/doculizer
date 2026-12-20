import { randomBytes } from "node:crypto";
import { resolve } from "node:path";

export interface Config {
  port: number; host: string; publicBaseUrl: string; dataDir: string;
  apiKey?: string; downloadSecret: string; typst: string; wordcraft: string;
  ttlMs: number; maxDocuments: number; maxPages: number; dpi: number;
  concurrency: number; timeoutMs: number;
  oauth?: { issuer: string; jwksUrl: string; audience: string; scope: string; subjects: string[] };
}
export function config(env: NodeJS.ProcessEnv = process.env): Config {
  const integer = (name: string, fallback: number, min: number, max: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
    return value;
  };
  const port = integer("PORT", 3000, 1, 65535), host = env.HOST ?? "127.0.0.1";
  const base = new URL(env.PUBLIC_BASE_URL ?? `http://localhost:${port}`);
  if (!/^https?:$/.test(base.protocol) || base.pathname !== "/" || base.search || base.hash || base.username || base.password) throw new Error("PUBLIC_BASE_URL must be a plain HTTP(S) origin");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) && ["localhost", "127.0.0.1", "::1"].includes(host);
  const apiKey = env.MCP_API_KEY || undefined;
  let oauth: Config["oauth"];
  if (env.OAUTH_ISSUER) {
    const issuer = new URL(env.OAUTH_ISSUER), jwks = new URL(env.OAUTH_JWKS_URL || `${issuer.href.replace(/\/$/, "")}/.well-known/jwks.json`);
    if ([issuer, jwks].some((u) => u.protocol !== "https:" || u.username || u.password || u.search || u.hash)) throw new Error("OAuth issuer and JWKS must be plain HTTPS URLs");
    const subjects = (env.OAUTH_ALLOWED_SUBJECTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!subjects.length) throw new Error("Set OAUTH_ALLOWED_SUBJECTS to the identity provider subject(s) allowed to use this private server");
    const scope = env.OAUTH_REQUIRED_SCOPE ?? "documents:write";
    if (!/^[\w:.-]+$/.test(scope)) throw new Error("OAUTH_REQUIRED_SCOPE must be one scope string");
    oauth = { issuer: issuer.href, jwksUrl: jwks.href, audience: `${base.origin}/mcp`, scope, subjects };
    if (apiKey) throw new Error("Choose OAuth for ChatGPT or MCP_API_KEY for other clients, not both");
  }
  if (!apiKey && !oauth && !(local && env.ALLOW_ANONYMOUS_LOCAL === "true")) throw new Error("Configure OAuth for ChatGPT, set MCP_API_KEY for other clients, or opt into ALLOW_ANONYMOUS_LOCAL=true for loopback development");
  if (apiKey && apiKey.length < 32) throw new Error("MCP_API_KEY must contain at least 32 characters");
  if (!local && base.protocol !== "https:") throw new Error("A public deployment requires HTTPS in PUBLIC_BASE_URL");
  const downloadSecret = env.DOWNLOAD_SECRET || (local ? randomBytes(32).toString("hex") : "");
  if (downloadSecret.length < 32) throw new Error("Set DOWNLOAD_SECRET to at least 32 characters for public deployments");
  const binary = (s: string) => /[/\\]/.test(s) ? resolve(s) : s;
  return {
    port, host, publicBaseUrl: base.origin, dataDir: resolve(env.DATA_DIR ?? "data"), apiKey, downloadSecret, oauth,
    typst: binary(env.TYPST_BIN || "typst"), wordcraft: binary(env.WORDCRAFT_BIN || "wordcraft-cli"),
    ttlMs: integer("DOCUMENT_TTL_HOURS", 24, 1, 168) * 3600000,
    maxDocuments: integer("MAX_DOCUMENTS", 100, 1, 10000), maxPages: integer("MAX_PAGES", 20, 1, 50),
    dpi: integer("RENDER_DPI", 144, 72, 300), concurrency: integer("MAX_CONCURRENT_JOBS", 2, 1, 8),
    timeoutMs: integer("PROCESS_TIMEOUT_MS", 60000, 1000, 180000),
  };
}
