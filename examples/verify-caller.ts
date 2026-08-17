/**
 * A self-hosted MCP server validating incoming agent JWTs.
 *
 * If you self-host SentnelOps, your MCP server can share the SentnelOps
 * signing secret and verify calling agents locally — no network round trip,
 * no API key. `AIRClient.verifyToken` (also exported standalone as
 * `verifyToken`) decodes + verifies (HS256) and returns the claims, or
 * throws `InvalidTokenError`. It is implemented with node:crypto only.
 *
 * Hosted-platform users don't need this: the hosted SentnelOps proxy
 * validates agent tokens before your MCP server ever sees the call.
 *
 * Run it (demo mode — mints a token locally, then verifies it):
 *
 *     export SNOPS_SIGNING_SECRET=your-shared-hs256-secret
 *     npx tsx examples/verify-caller.ts
 */

import { createHmac } from "node:crypto";

import { AIRClient, InvalidTokenError, type TokenClaims } from "sentnelops";

// The HS256 secret your SentnelOps deployment signs agent tokens with.
// Distribute it to your MCP servers via your secret manager — never hardcode.
const SECRET = process.env.SNOPS_SIGNING_SECRET ?? "demo-secret-do-not-use";

/**
 * What your MCP server does on every incoming call.
 *
 * Returns the verified claims, or throws InvalidTokenError — in a real
 * server you'd translate that into a 401 response.
 */
function handleMcpRequest(authorizationHeader: string): TokenClaims {
  const token = authorizationHeader.replace(/^Bearer /, "").trim();

  const claims = AIRClient.verifyToken(
    token,
    SECRET,
    "sentnelops.com", // the default; override if your deployment
  );                  // issues tokens under a different issuer

  const agentId = claims.sub; // `sub` is the calling agent's id
  console.log(`verified caller: agent ${agentId}`);
  return claims;
}

// --- demo only: mint a token the way SentnelOps would ----------------------
function mintDemoToken(): string {
  const b64url = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: "HS256", typ: "JWT" });
  const payload = b64url({
    sub: "agt_example",
    iss: "sentnelops.com",
    iat: now,
    exp: now + 300,
  });
  const sig = createHmac("sha256", SECRET)
    .update(`${head}.${payload}`)
    .digest("base64url");
  return `${head}.${payload}.${sig}`;
}

function main(): number {
  const demoToken = mintDemoToken();

  // --- the part that belongs in your MCP server ----------------------------
  try {
    const claims = handleMcpRequest(`Bearer ${demoToken}`);
    console.log(`claims: ${JSON.stringify(claims)}`);
  } catch (err) {
    if (err instanceof InvalidTokenError) {
      // Bad signature, wrong issuer, expired — reject the call with a 401.
      console.error(`rejected caller: ${err.message}`);
      return 1;
    }
    throw err;
  }

  // A tampered token must fail:
  try {
    handleMcpRequest(`Bearer ${demoToken.slice(0, -2)}xx`);
  } catch (err) {
    if (err instanceof InvalidTokenError) {
      console.log("tampered token correctly rejected");
    } else throw err;
  }

  return 0;
}

process.exit(main());
