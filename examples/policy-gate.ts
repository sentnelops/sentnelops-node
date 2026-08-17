/**
 * Guard a dangerous operation with client.require(...).
 *
 * `require` asks the SentnelOps policy engine for a verdict and throws
 * `PolicyViolation` on a deny — so the risky code path below it is only ever
 * reached when policy says yes. This is the advisory, client-side complement
 * to the server-side MCP proxy, which enforces the same policy on the real
 * calls.
 *
 * Run it:
 *
 *     export SNOPS_API_KEY=snops_key_...
 *     export SNOPS_AGENT_ID=agt_...        # an agent you registered
 *     npx tsx examples/policy-gate.ts
 */

import { AIRClient, PolicyViolation } from "sentnelops";

const AGENT_ID = process.env.SNOPS_AGENT_ID ?? "agt_example";

/** Terminate an EC2 instance — but only if policy permits it. */
async function terminateInstance(
  client: AIRClient,
  instanceId: string,
): Promise<void> {
  // One line, fail-closed: throws PolicyViolation on deny, resolves with the
  // Decision on allow. Nothing below runs unless the check passes.
  const decision = await client.require(AGENT_ID, "aws-prod", "ec2.terminate");
  console.log(
    `permitted (${decision.reason})` +
      (decision.policyRule ? ` [rule: ${decision.policyRule}]` : ""),
  );

  // ... the actual dangerous work would go here ...
  console.log(`terminating ${instanceId} (not really — this is a demo)`);
}

async function main(): Promise<number> {
  const client = new AIRClient();
  try {
    await terminateInstance(client, "i-0abc123def456");
  } catch (err) {
    if (err instanceof PolicyViolation) {
      // Fail safe: log the full decision and do NOT do the thing.
      console.error(`blocked by policy: ${err.message}`);
      if (err.decision?.policyRule) {
        console.error(`  matched rule: ${err.decision.policyRule}`);
      }
      return 2; // same convention as `sentnelops check`
    }
    throw err;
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
