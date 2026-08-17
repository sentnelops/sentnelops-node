# Getting started

## Install

```bash
npm install sentnelops
```

Node.js 18+ (for the global `fetch`). Zero runtime dependencies — the SDK uses the
built-in `fetch` and `node:crypto`, nothing else. TypeScript types ship with the package.

## Authentication

The client authenticates with your **org API key** (`snops_key_...`). Get one by
registering an org at https://platform.sentnelops.com/register — it is shown exactly once.

Two ways to supply credentials:

```bash
# Environment (recommended — also what the CLI uses)
export SNOPS_API_KEY=snops_key_...
export SNOPS_BASE_URL=https://api.sentnelops.com   # optional; this is the default
```

```ts
// Or constructor options
import { AIRClient } from "sentnelops";

const client = new AIRClient({
  apiKey: "snops_key_...",                   // falls back to SNOPS_API_KEY
  baseUrl: "https://snops.internal.example", // falls back to SNOPS_BASE_URL,
                                             // then https://api.sentnelops.com
  timeoutMs: 10_000,                         // per-request timeout, milliseconds
});
```

Self-hosting? Point `baseUrl` / `SNOPS_BASE_URL` at your deployment — the SDK is
otherwise identical.

## No cleanup required

The client issues each request with the global `fetch` — there is no connection pool to
close and nothing to dispose. Construct it once and share it, or construct it per call;
both are fine. Each request is bounded by `timeoutMs` (via `AbortController`).

## Your first agent, end to end

**Dev agents start `active` immediately** — register and go:

```ts
import { AIRClient } from "sentnelops";

const client = new AIRClient();
const agent = await client.register({
  name: "local-experiment",
  owner: "ml-platform",
  environment: "dev",
  createdBy: "dev@example.com",
});
console.log(agent.status); // "active"
console.log(agent.token);  // the agent's JWT — shown exactly once
```

**Production agents start in `draft`** (dev and staging self-activate) and must pass
two more gates before policy will permit their calls:

```ts
const client = new AIRClient();

// 1. Register — createdBy records who is asking.
const agent = await client.register({
  name: "prod-billing",
  owner: "finance-team",
  environment: "production",
  createdBy: "priya@example.com",
  allowedMcp: ["stripe-mcp"],
  riskLevel: "high",
});
const token = agent.token; // store securely NOW — never shown again

// 2. Approve — MUST be a different person than createdBy.
//    Segregation of duties: self-approval is rejected with a
//    PermissionDeniedError (errorCode "segregation_of_duties").
await client.approve(agent.id, {
  approvedBy: "ciso@example.com",
  note: "reviewed scope, high-risk cadence applies",
});

// 3. Activate — approval cannot be skipped.
await client.activate(agent.id, { actor: "priya@example.com" });

// Now policy will consider its calls.
const d = await client.isPermitted(agent.id, "stripe-mcp", "refund.create");
console.log(d.permitted, d.reason);
```

A runnable version of this flow is in
[`examples/register-and-activate.ts`](../examples/register-and-activate.ts).

## Where next

- [Agent identity](agent-identity.md) — record fields, token semantics, rotation
- [Lifecycle](lifecycle.md) — the full state machine and its rules
- [Policy checks](policy-checks.md) — guarding code paths with `require`
- [CLI](cli.md) — the same flow from a terminal
