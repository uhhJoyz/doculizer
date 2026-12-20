import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Config } from "./config.js";

// OAuth authorization/login/PKCE/refresh are handled by an established IdP.
// This server is only a resource server. No home-grown authorization server.
export function oauthVerifier(oauth: NonNullable<Config["oauth"]>, keys?: JWTVerifyGetKey) {
  const jwks = keys ?? createRemoteJWKSet(new URL(oauth.jwksUrl), { timeoutDuration: 5000 });
  return async (token: string) => {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: oauth.issuer, audience: oauth.audience, algorithms: ["RS256", "ES256"],
      requiredClaims: ["exp", "iat", "sub"], clockTolerance: 5,
    });
    if (!payload.sub || !oauth.subjects.includes(payload.sub)) throw new Error("Subject not authorized");
    const scopes = typeof payload.scope === "string" ? payload.scope.split(" ") : [];
    if (!scopes.includes(oauth.scope)) throw new Error("Required scope missing");
  };
}
