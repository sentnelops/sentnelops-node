/**
 * Register a production agent, then approve and activate it.
 *
 * Production agents start in `draft` and must clear two gates before policy
 * will permit their calls:
 *
 *   1. approve  — by a DIFFERENT person than the creator (segregation of duties)
 *   2. activate — approval cannot be skipped
 *
 * Run it:
 *
 *     export SNOPS_API_KEY=snops_key_...
 *     # optional, for self-hosted deployments:
 *     # export SNOPS_BASE_URL=https://snops.internal.example
 *     npx tsx examples/register-and-activate.ts
 */

import { AIRClient, PermissionDeniedError } from "sentnelops";

// Who is doing what. In a real workflow these are two different humans (or a
// human and a CI identity) — the API rejects self-approval.
const CREATOR = process.env.SNOPS_CREATOR ?? "priya@example.com";
const APPROVER = process.env.SNOPS_APPROVER ?? "ciso@example.com";

async function main(): Promise<number> {
  // The client picks up SNOPS_API_KEY / SNOPS_BASE_URL from the environment.
  const client = new AIRClient();

  // -- 1. Register -------------------------------------------------------
  // Production agents are born in "draft": registered, credentialed,
  // but not yet permitted to do anything.
  const agent = await client.register({
    name: "prod-billing",
    owner: "finance-team",
    environment: "production",
    createdBy: CREATOR,
    allowedMcp: ["stripe-mcp"],
    deniedMcp: ["payroll-mcp"],
    riskLevel: "high", // high risk => 30-day review cadence
  });
  console.log(`registered ${agent.id} (status: ${agent.status})`);

  // The token is shown EXACTLY ONCE — the server keeps only a hash.
  // In real code, write it to your secret manager here, not stdout.
  console.log(`one-time token: ${agent.token}`);
  console.log("(store it securely — it is never retrievable again)");

  // -- 2. Approve (as a second identity) ----------------------------------
  // Segregation of duties: approvedBy must differ from created_by, otherwise
  // the API answers 403 with errorCode "segregation_of_duties".
  try {
    await client.approve(agent.id, {
      approvedBy: APPROVER,
      note: "scope reviewed: stripe-mcp only",
    });
  } catch (err) {
    if (err instanceof PermissionDeniedError) {
      console.error(`approval rejected (${err.errorCode}): ${err.message}`);
      return 1;
    }
    throw err;
  }
  console.log(`approved by ${APPROVER}`);

  // -- 3. Activate ---------------------------------------------------------
  const updated = await client.activate(agent.id, { actor: CREATOR });
  console.log(`activated (status: ${updated.status})`);

  // The whole story is on the audit trail, newest first.
  for (const event of await client.audit(agent.id)) {
    console.log(`  audit: ${JSON.stringify(event)}`);
  }

  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
