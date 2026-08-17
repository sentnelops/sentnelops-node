# Agent identity

Every agent in SentnelOps is a first-class identity: owned, scoped, auditable, and
revocable. This page covers the agent record, token semantics, and how self-hosted MCP
servers can validate callers directly.

## The agent record

`client.register({...})` creates the record and mints the credential.
`client.get(agentId)` and `client.list({...})` return records with these fields
(record fields keep the API's snake_case; method *parameters* are camelCase):

| Field | Set by | Meaning |
|---|---|---|
| `id` | server | The agent's stable identifier — use it in every other call |
| `name` | you | Human-readable name |
| `owner` | you | The team or person accountable for the agent |
| `environment` | you | `production`, `staging`, or `dev` — drives the starting lifecycle state |
| `status` | server | Lifecycle state (see [Lifecycle](lifecycle.md)) |
| `risk_level` | you | `low`, `medium` (default), or `high` — drives review cadence |
| `allowed_mcp` | you | MCP servers the agent may call |
| `denied_mcp` | you | MCP servers explicitly denied (deny wins) |
| `created_by` | you | Who registered it — matters for segregation of duties |

Mutable fields (`owner`, `risk_level`, `allowed_mcp`, `denied_mcp`) change via
`client.update(agentId, { actor, ... })` — pass them as `owner`, `riskLevel`,
`allowedMcp`, `deniedMcp`. Status never changes via `update` — only through the
lifecycle methods. Scope changes are rejected while the agent is suspended.

## One-time tokens

Registration returns the agent record **plus one extra key, `token`** — the agent's JWT:

```ts
const agent = await client.register({
  name: "etl-bot", owner: "data", environment: "dev",
  createdBy: "dev@example.com",
});
const token = agent.token; // shown exactly once
```

- The token is shown **exactly once**. It is stored only as a hash server-side and can
  never be retrieved again — not by you, not by support.
- Store it in a secret manager immediately. If you lose it, rotate.
- The token is what the *agent* presents when calling MCP tools through the SentnelOps
  proxy. It is distinct from your org API key (which authenticates *you*, the SDK/CLI).

## Rotation

```ts
const out = await client.rotate(agentId, { actor: "priya@example.com" });
const newToken = out.token; // again: shown once
```

`rotate` revokes the agent's current tokens and mints a new one. The old token stops
working at the proxy **within seconds** — rotation is the fast path when a credential
leaks. Rotate routinely, and always pass a real `actor` so the audit trail says who did it.

## Decommission revokes everything

`client.decommission(agentId, { actor })` is terminal: every token the agent ever had is
revoked, and the record plus full audit history is kept forever. There is no
un-decommission — register a new agent instead. See [Lifecycle](lifecycle.md).

## `verifyToken` — for self-hosted MCP servers

If you self-host SentnelOps and your MCP server shares the SentnelOps signing secret, it
can validate calling agents directly without a network round trip:

```ts
import { AIRClient, InvalidTokenError } from "sentnelops";
// (also exported standalone: import { verifyToken } from "sentnelops")

try {
  const claims = AIRClient.verifyToken(
    incomingBearerToken,
    process.env.MY_SIGNING_SECRET!, // the shared HS256 secret
    "sentnelops.com",               // default issuer; override if you changed it
  );
  const agentId = claims.sub; // the calling agent's id
} catch (err) {
  if (err instanceof InvalidTokenError) {
    // reject the request
  } else throw err;
}
```

Notes:

- It is a static method — no client instance or API key required. Implemented with
  `node:crypto` (constant-time signature comparison), no JWT library involved.
- Verification is **HS256 with a shared secret**. Any other `alg` — including `none` —
  is rejected outright. Hosted-platform users don't need this: the hosted proxy
  validates tokens for you and never shares its signing secret.
- Throws `InvalidTokenError` on bad signature, wrong algorithm, wrong issuer, or expiry.

Runnable example: [`examples/verify-caller.ts`](../examples/verify-caller.ts).

## See also

- [Lifecycle](lifecycle.md) — what `status` can be and how it changes
- [Policy checks](policy-checks.md) — how scope becomes decisions
