# Lifecycle

Every agent moves through a strict state machine. Illegal transitions are rejected by
the API and thrown by the SDK as `LifecycleError` (409) — or `PermissionDeniedError`
(403) for self-approval — each with a machine-readable `errorCode` telling you exactly
which rule you hit.

## The state machine

```
                approve            activate
   draft ────────────────▶ approved ────────▶ active
     (production agents                         │  ▲
      start here; dev and               suspend │  │ reactivate
      staging agents start                      ▼  │ (< 30 days)
      active)                              suspended
                                                │
              any non-terminal state ───────────┴──▶ decommissioned
                          decommission               (terminal)
```

## Transitions

| Method | Transition | Rules |
|---|---|---|
| `approve(agentId, { approvedBy, note? })` | `draft → approved` | `approvedBy` **must differ from the creator** (segregation of duties) |
| `activate(agentId, { actor })` | `approved → active` | Approval cannot be skipped |
| `suspend(agentId, { actor, reason })` | `active → suspended` | `reason` is mandatory; scope freezes; policy denies the agent's calls |
| `reactivate(agentId, { actor })` | `suspended → active` | Only while the suspension is **under 30 days** old |
| `decommission(agentId, { actor })` | `* → decommissioned` | Terminal; revokes every token; history is kept |

Every transition is recorded in the append-only audit trail with the acting identity —
retrieve it with `client.audit(agentId)`.

## Errors for illegal transitions

Invalid transitions surface as `LifecycleError` (HTTP 409); self-approval is the
one exception — the API treats it as a permission refusal (HTTP 403), so it
surfaces as `PermissionDeniedError`. Both carry a machine-readable `err.errorCode`:

```ts
import { PermissionDeniedError } from "sentnelops";

try {
  // priya also created this agent
  await client.approve(agentId, { approvedBy: "priya@example.com" });
} catch (err) {
  if (err instanceof PermissionDeniedError) {
    console.log(err.errorCode); // "segregation_of_duties"
  } else throw err;
}
```

| `errorCode` | Thrown as | You tried to... |
|---|---|---|
| `segregation_of_duties` | `PermissionDeniedError` | Approve an agent you created yourself |
| `terminal_state` | `LifecycleError` | Transition a decommissioned agent — there is no way back |
| `scope_frozen` | `LifecycleError` | Change `allowed_mcp` / `denied_mcp` (via `update`) while suspended |

Other invalid jumps — activating a `draft` without approval, suspending a non-active
agent, reactivating something that isn't suspended — are also `LifecycleError`s; the
message names the current state and the transition you attempted.

## Suspension freezes scope

Suspension is an incident posture: policy denies the agent's calls **and** its scope is
frozen — `update` calls that touch `allowedMcp`/`deniedMcp` are rejected
(`scope_frozen`) so nobody widens permissions on a benched agent. Reactivation restores
the agent exactly as it was.

## The 30-day stale-suspension rule

`reactivate` works only while the suspension is under 30 days old. Older suspensions are
treated as effectively retired: they need a **fresh approval** (by someone other than the
creator, as always) before returning to service. This prevents long-forgotten agents from
quietly coming back with stale scope.

## Risk-based review cadence

Active agents are due for periodic access review, scheduled by `risk_level`:

| Risk | Review every |
|---|---|
| `high` | 30 days |
| `medium` | 90 days |
| `low` | 180 days |

When a review is done, record it — the next one is scheduled automatically:

```ts
await client.markReviewed(agentId, { actor: "ciso@example.com" });
```

Agents that blow past their review deadline get flagged by the platform's daily sweep and
show up in the dashboard; the audit trail records each flag once per deadline.

## See also

- [Getting started](getting-started.md) — the draft → approve → activate walkthrough
- [Errors](errors.md) — the full error-class table
- [CLI](cli.md) — every transition as a terminal command
