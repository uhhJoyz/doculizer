import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from "jose";
import { rm } from "node:fs/promises";
import { oauthVerifier } from "../src/oauth.js";
import { config, type Config } from "../src/config.js";
import { createApp } from "../src/http.js";
import { DocumentService } from "../src/service.js";
import { testConfig } from "./helpers.js";

test("OAuth JWT validation checks signature, issuer, resource audience, expiry, scope and owner allowlist", async () => {
  const settings: NonNullable<Config["oauth"]> = { issuer: "https://issuer.example/", jwksUrl: "https://issuer.example/.well-known/jwks.json", audience: "https://docs.example/mcp", scope: "documents:write", subjects: ["owner-123"] };
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const key = { ...await exportJWK(publicKey), kid: "key-1", alg: "RS256" };
  const verify = oauthVerifier(settings, createLocalJWKSet({ keys: [key] }));
  const token = (claims: Record<string, unknown> = {}) => new SignJWT({ sub: "owner-123", scope: "documents:write", ...claims }).setProtectedHeader({ alg: "RS256", kid: "key-1" }).setIssuer(settings.issuer).setAudience(settings.audience).setIssuedAt().setExpirationTime("1h").sign(privateKey);
  await verify(await token());
  await assert.rejects(verify(await token({ sub: "other-user" })), /Subject/);
  await assert.rejects(verify(await token({ scope: "documents:read" })), /scope/);
  const wrongIssuer = oauthVerifier({ ...settings, issuer: "https://other.example/" }, createLocalJWKSet({ keys: [key] }));
  await assert.rejects(wrongIssuer(await token()), /iss/);
  const wrongAud = oauthVerifier({ ...settings, audience: "https://other.example/mcp" }, createLocalJWKSet({ keys: [key] }));
  await assert.rejects(wrongAud(await token()), /aud/);
  const expired = await new SignJWT({ sub: "owner-123", scope: "documents:write" }).setProtectedHeader({ alg: "RS256", kid: "key-1" }).setIssuer(settings.issuer).setAudience(settings.audience).setIssuedAt().setExpirationTime(1).sign(privateKey);
  await assert.rejects(verify(expired), /exp/);
  await assert.rejects(verify("forged.token.signature"));
  const cfg = await testConfig({ oauth: settings }), service = new DocumentService(cfg);
  await service.init();
  const server = createApp(service, { verifyToken: verify }).listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const address = server.address(); if (!address || typeof address === "string") throw new Error();
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const resource = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`);
    assert.deepEqual(await resource.json(), { resource: settings.audience, authorization_servers: [settings.issuer], scopes_supported: [settings.scope], resource_name: "Doculizer" });
    const rejected = await fetch(`${base}/mcp`, { method: "POST" });
    assert.equal(rejected.status, 401); assert.match(rejected.headers.get("www-authenticate")!, /resource_metadata=.*oauth-protected-resource\/mcp/);
    // Valid token reaches the transport (rather than the OAuth rejection).
    const approved = await fetch(`${base}/mcp`, { headers: { Authorization: `Bearer ${await token()}` } });
    assert.equal(approved.status, 405);
    const disallowed = await fetch(`${base}/mcp`, { headers: { Authorization: `Bearer ${await token({ sub: "other-user" })}` } });
    assert.equal(disallowed.status, 401);
  } finally { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); await rm(cfg.dataDir, { recursive: true, force: true }); }
});
test("OAuth deployment settings require secure provider URLs and a subject allowlist", () => {
  const env = { PUBLIC_BASE_URL: "https://docs.example", DOWNLOAD_SECRET: "a".repeat(32), OAUTH_ISSUER: "https://issuer.example/", OAUTH_ALLOWED_SUBJECTS: "owner-123" };
  assert.equal(config(env).oauth?.audience, "https://docs.example/mcp");
  assert.equal(config({ ...env, OAUTH_JWKS_URL: "" }).oauth?.jwksUrl, "https://issuer.example/.well-known/jwks.json");
  assert.throws(() => config({ ...env, OAUTH_ALLOWED_SUBJECTS: "" }), /OAUTH_ALLOWED_SUBJECTS/);
  assert.throws(() => config({ ...env, OAUTH_ISSUER: "http://issuer.example" }), /HTTPS/);
  assert.throws(() => config({ ...env, MCP_API_KEY: "a".repeat(32) }), /not both/);
});
