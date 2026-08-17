# Policy checks

The SDK gives you two ways to ask the policy engine "may agent X call tool Y on MCP
server Z?" — one that returns a verdict, and one that throws on deny.

## `isPermitted` — ask for a verdict

```ts
const decision = await client.isPermitted(agentId, "stripe-mcp", "refund.create");
```

- `agentId` — the agent whose scope and status are evaluated
- `mcpServer` — the MCP server name (as registered in your policy)
- `tool` — optional; omit it to check server-level access only

The result is a typed `Decision`:

```ts
interface Decision {
  permitted: boolean;
  reason: string;      // human-readable explanation, deny or allow
  policyRule?: string; // the rule that matched, when the engine names one
}
```

```ts
if (!decision.permitted) {
  console.warn(
    `policy denied ${agentId}: ${decision.reason} (rule=${decision.policyRule})`,
  );
}
```

The engine considers everything at once: the agent's lifecycle status (suspended and
decommissioned agents are denied), its `allowed_mcp` / `denied_mcp` scope, and tool-level
policy rules. Unlisted tools are denied by default.

## `require` — guard a code path in one line

`require` calls `isPermitted` and throws `PolicyViolation` on deny, so dangerous
operations read like an assertion:

```ts
import { PolicyViolation } from "sentnelops";

async function terminateInstance(client: AIRClient, agentId: string, instanceId: string) {
  await client.require(agentId, "aws-prod", "ec2.terminate"); // throws on deny
  // ...only reached when permitted...
  await doTerminate(instanceId);
}
```

The error carries the full decision for logging:

```ts
try {
  await client.require(agentId, "aws-prod", "ec2.terminate");
} catch (err) {
  if (err instanceof PolicyViolation) {
    console.log(err.message);               // the deny reason
    console.log(err.decision?.policyRule);  // which rule denied it
    // fail safe: skip the operation, page a human, etc.
  } else throw err;
}
```

On an allow, `require` resolves with the `Decision` — handy if you also want the
matched rule.

A runnable version of this pattern is
[`examples/policy-gate.ts`](../examples/policy-gate.ts). The CLI equivalent is
`sentnelops check`, which exits `2` on deny so it can gate CI — see [CLI](cli.md).

## Advisory checks vs. runtime enforcement

These SDK checks are the **advisory, client-side complement** to SentnelOps enforcement —
not the enforcement itself:

- **Server-side (authoritative):** the transparent MCP proxy sits between your agents and
  their MCP servers and evaluates the *same* policy engine on every real call. Depending
  on mode it observes (records what *would* be blocked), blocks outright, or holds a call
  for human approval. An agent cannot skip it by not calling the SDK.
- **Client-side (this SDK):** `isPermitted` / `require` ask that same engine for a
  verdict *without making the call* — perfect for failing fast, gating a code path before
  expensive work, pre-flight checks in CI, or explaining a deny to a user.

Because both paths evaluate one engine, an SDK verdict today matches what the proxy will
do at runtime. Use the SDK check for ergonomics; rely on the proxy for guarantees.

## See also

- [Agent identity](agent-identity.md) — how `allowed_mcp` / `denied_mcp` scope is set
- [Lifecycle](lifecycle.md) — why a suspended agent is always denied
- [Errors](errors.md) — `PolicyViolation` and friends
