/**
 * HS256 JWT verification with `node:crypto` — zero dependencies.
 *
 * For self-hosted deployments where your MCP server shares the SentnelOps
 * signing secret and wants to validate calling agents directly, without a
 * network round trip.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import { SentnelOpsError } from "./errors.js";

/** Thrown by {@link verifyToken} on any invalid token: bad signature, wrong
 * algorithm, wrong issuer, expiry, or a malformed token. */
export class InvalidTokenError extends SentnelOpsError {}

/** Verified JWT claims. `sub` is the calling agent's id. */
export interface TokenClaims {
  sub?: string;
  iss?: string;
  iat?: number;
  exp?: number;
  nbf?: number;
  [key: string]: unknown;
}

function decodeSegment(segment: string, what: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new InvalidTokenError(`malformed token: invalid ${what}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InvalidTokenError(`malformed token: ${what} is not an object`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * Decode and verify an agent JWT (HS256).
 *
 * - Rejects any `alg` other than `HS256` (including `none`).
 * - Verifies the signature with a constant-time comparison.
 * - Checks `iss` against `issuer` (default `"sentnelops.com"`), and `exp` /
 *   `nbf` when present.
 *
 * Returns the claims (`sub` is the agent id) or throws
 * {@link InvalidTokenError}.
 */
export function verifyToken(
  token: string,
  secret: string,
  issuer = "sentnelops.com",
): TokenClaims {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new InvalidTokenError("malformed token: expected 3 segments");
  }
  const [headerB64, payloadB64, signatureB64] = parts as [
    string,
    string,
    string,
  ];

  const header = decodeSegment(headerB64, "header");
  if (header.alg !== "HS256") {
    throw new InvalidTokenError(
      `unsupported algorithm: ${String(header.alg)} (only HS256 is accepted)`,
    );
  }

  const expected = createHmac("sha256", secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest();
  const given = Buffer.from(signatureB64, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new InvalidTokenError("signature verification failed");
  }

  const claims = decodeSegment(payloadB64, "payload") as TokenClaims;

  if (claims.iss !== issuer) {
    throw new InvalidTokenError(
      `invalid issuer: expected ${JSON.stringify(issuer)}`,
    );
  }
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === "number" && now >= claims.exp) {
    throw new InvalidTokenError("token has expired");
  }
  if (typeof claims.nbf === "number" && now < claims.nbf) {
    throw new InvalidTokenError("token is not yet valid");
  }
  return claims;
}
