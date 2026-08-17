/** Tests for verifyToken — HS256 verification with node:crypto only. */

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { AIRClient } from "../src/client.js";
import { InvalidTokenError, verifyToken } from "../src/verify.js";

const SECRET = "demo-secret-do-not-use";

function b64url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

/** Mint an HS256 JWT the way SentnelOps would. */
function mint(
  claims: Record<string, unknown>,
  secret = SECRET,
  header: Record<string, unknown> = { alg: "HS256", typ: "JWT" },
): string {
  const head = b64url(header);
  const payload = b64url(claims);
  const sig = createHmac("sha256", secret)
    .update(`${head}.${payload}`)
    .digest("base64url");
  return `${head}.${payload}.${sig}`;
}

const now = Math.floor(Date.now() / 1000);
const CLAIMS = {
  sub: "agt_example",
  iss: "sentnelops.com",
  iat: now,
  exp: now + 300,
};

test("round-trip: verifies a valid token and returns the claims", () => {
  const claims = verifyToken(mint(CLAIMS), SECRET);
  assert.equal(claims.sub, "agt_example");
  assert.equal(claims.iss, "sentnelops.com");
  assert.equal(claims.exp, CLAIMS.exp);
});

test("is also exposed as the AIRClient.verifyToken static", () => {
  assert.equal(AIRClient.verifyToken, verifyToken);
  const claims = AIRClient.verifyToken(mint(CLAIMS), SECRET);
  assert.equal(claims.sub, "agt_example");
});

test("rejects a token signed with the wrong secret", () => {
  const token = mint(CLAIMS, "some-other-secret");
  assert.throws(() => verifyToken(token, SECRET), InvalidTokenError);
  assert.throws(() => verifyToken(token, SECRET), /signature/);
});

test("rejects a tampered signature", () => {
  const token = mint(CLAIMS);
  const tampered = token.slice(0, -2) + "xx";
  assert.throws(() => verifyToken(tampered, SECRET), InvalidTokenError);
});

test("rejects alg=none even with an empty signature", () => {
  const head = b64url({ alg: "none", typ: "JWT" });
  const payload = b64url(CLAIMS);
  assert.throws(
    () => verifyToken(`${head}.${payload}.`, SECRET),
    /unsupported algorithm/,
  );
});

test("rejects any non-HS256 algorithm", () => {
  const token = mint(CLAIMS, SECRET, { alg: "RS256", typ: "JWT" });
  assert.throws(() => verifyToken(token, SECRET), /unsupported algorithm/);
});

test("rejects a wrong issuer", () => {
  const token = mint({ ...CLAIMS, iss: "evil.example" });
  assert.throws(() => verifyToken(token, SECRET), /issuer/);
});

test("honors a custom issuer argument", () => {
  const token = mint({ ...CLAIMS, iss: "snops.internal.example" });
  const claims = verifyToken(token, SECRET, "snops.internal.example");
  assert.equal(claims.iss, "snops.internal.example");
});

test("rejects an expired token", () => {
  const token = mint({ ...CLAIMS, exp: now - 10 });
  assert.throws(() => verifyToken(token, SECRET), /expired/);
});

test("rejects a not-yet-valid token (nbf in the future)", () => {
  const token = mint({ ...CLAIMS, nbf: now + 60 });
  assert.throws(() => verifyToken(token, SECRET), /not yet valid/);
});

test("rejects malformed tokens", () => {
  assert.throws(() => verifyToken("not-a-jwt", SECRET), InvalidTokenError);
  assert.throws(() => verifyToken("a.b", SECRET), /3 segments/);
  assert.throws(
    () => verifyToken(`garbage.${b64url(CLAIMS)}.sig`, SECRET),
    InvalidTokenError,
  );
});
