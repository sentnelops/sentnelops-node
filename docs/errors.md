# Errors

Every non-2xx API response maps to a typed error class, so you catch exactly the failure
you care about instead of parsing status codes. All of them subclass `SentnelOpsError`
and are importable from the package root:

```ts
import {
  SentnelOpsError, AuthenticationError, PermissionDeniedError,
  NotFoundError, LifecycleError, ValidationError,
  RateLimitedError, APIError, PolicyViolation, InvalidTokenError,
} from "sentnelops";
```

Every instance carries:

- `err.message` — the human-readable message from the API
- `err.statusCode` — the HTTP status (`undefined` for client-side errors)
- `err.errorCode` — a machine-readable code when the API provides one
  (e.g. `segregation_of_duties`, `terminal_state`)

> **Why `errorCode` and not `code`?** In Node, `err.code` conventionally carries
> system/transport codes (`ECONNREFUSED`, `ABORT_ERR`, ...). The API's governance codes
> live on `err.errorCode` so the two never collide.

## The table

| Error class | HTTP | When it happens | What to do |
|---|---|---|---|
| `AuthenticationError` | 401 | Missing, invalid, or revoked API key | Check `SNOPS_API_KEY`; if the key was rotated, fetch the new one from your secret manager |
| `PermissionDeniedError` | 403 | Authenticated but not allowed: your principal's role is too low, or a governance rule refused (self-approval carries `err.errorCode === "segregation_of_duties"`) | Use a principal with the required role — or, for SoD, have a *different person* approve |
| `NotFoundError` | 404 | Unknown id — or a resource belonging to another org (the API deliberately answers both identically) | Verify the agent id and that you're using the right org's key / base URL |
| `LifecycleError` | 409 | An invalid lifecycle transition — skipping approval, touching a terminal agent, editing frozen scope | Inspect `err.errorCode` and fix the workflow; see [Lifecycle](lifecycle.md) |
| `ValidationError` | 422 | The request body did not validate (bad enum value, missing field) | Fix the arguments; the message names the offending field |
| `RateLimitedError` | 429 | Too many requests | Wait `err.retryAfter` seconds (see below), then retry |
| `APIError` | 5xx / other | Any other non-2xx response, including server errors and unexpected shapes | Retry with backoff; if persistent, check platform status |
| `PolicyViolation` | — (client-side) | Thrown by `client.require(...)` when the policy verdict is a deny | Handle the deny: skip the operation, log `err.decision`, alert a human |
| `InvalidTokenError` | — (client-side) | Thrown by `verifyToken` on a bad signature, wrong algorithm/issuer, or expiry | Reject the caller (e.g. answer 401 from your MCP server) |
| `SentnelOpsError` | — | Base class; also thrown directly when the client is constructed with no API key at all | Catch-all; set `SNOPS_API_KEY` or pass `apiKey` |

## `RateLimitedError.retryAfter`

When the API rate-limits you it sends a `Retry-After` header; the SDK parses it into
`retryAfter` (a `number`, seconds — or `undefined` if the header was absent):

```ts
import { setTimeout as sleep } from "node:timers/promises";
import { RateLimitedError } from "sentnelops";

let agents;
try {
  agents = await client.list();
} catch (err) {
  if (err instanceof RateLimitedError) {
    await sleep((err.retryAfter ?? 1) * 1000);
    agents = await client.list();
  } else throw err;
}
```

## Branching on `err.errorCode`

Lifecycle and governance refusals carry a machine-readable code so you can
branch on the exact rule:

```ts
import { LifecycleError, PermissionDeniedError } from "sentnelops";

try {
  await client.approve(agentId, { approvedBy: me });
} catch (err) {
  if (err instanceof PermissionDeniedError) {
    if (err.errorCode === "segregation_of_duties") {
      console.log("someone else has to approve this one");
    } else throw err;
  } else if (err instanceof LifecycleError) {
    console.log(`invalid transition: ${err.errorCode} — ${err.message}`);
  } else throw err;
}
```

Known codes and their meanings are listed in [Lifecycle](lifecycle.md).

## `PolicyViolation.decision`

`PolicyViolation` carries the full `Decision` (`permitted`, `reason`, `policyRule`) —
see [Policy checks](policy-checks.md).

## One catch-all

Everything the SDK throws — including `PolicyViolation` and `InvalidTokenError` —
inherits from `SentnelOpsError`, so a single `instanceof SentnelOpsError` check at the
top of a script covers all failure modes (this is exactly what the CLI does).

Note: transport-level failures (DNS, connection refused, and `timeoutMs` aborts) come
from the runtime's `fetch` directly (e.g. `TypeError: fetch failed`, an `AbortError`
with `err.code === "ABORT_ERR"`) and are not wrapped.
