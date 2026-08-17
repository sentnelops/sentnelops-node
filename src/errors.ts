/**
 * Typed errors for the SentnelOps SDK.
 *
 * Every non-2xx API response maps to one of these, so callers can catch
 * exactly the failure they care about instead of parsing status codes.
 */

import type { Decision } from "./client.js";

export interface SentnelOpsErrorOptions {
  /** The HTTP status of the failed response (undefined for client-side errors). */
  statusCode?: number;
  /**
   * Machine-readable error code when the API provides one
   * (e.g. `segregation_of_duties`, `terminal_state`).
   *
   * Named `errorCode` (not `code`) on purpose: in Node, `err.code` is
   * conventionally a system/transport code (`ECONNREFUSED`, `ABORT_ERR`, ...),
   * and we don't want the API's governance codes colliding with that.
   */
  errorCode?: string;
}

/** Base class for every error thrown by this SDK. */
export class SentnelOpsError extends Error {
  readonly statusCode?: number;
  readonly errorCode?: string;

  constructor(message: string, options: SentnelOpsErrorOptions = {}) {
    super(message);
    this.name = new.target.name;
    this.statusCode = options.statusCode;
    this.errorCode = options.errorCode;
  }
}

/** 401 — missing, invalid, or revoked credential. */
export class AuthenticationError extends SentnelOpsError {}

/**
 * 403 — authenticated, but not allowed: the principal's role is too low, or
 * a governance rule refused the action (e.g. self-approval —
 * `errorCode === "segregation_of_duties"`).
 */
export class PermissionDeniedError extends SentnelOpsError {}

/**
 * 404 — unknown id, or a resource that belongs to another org
 * (the API deliberately answers both the same way).
 */
export class NotFoundError extends SentnelOpsError {}

/**
 * 409 — an invalid lifecycle transition, e.g. activating a draft agent
 * without approval. `errorCode` carries the API's machine-readable reason
 * (`terminal_state`, `scope_frozen`, `illegal_transition`, ...).
 */
export class LifecycleError extends SentnelOpsError {}

/** 422 — the request body did not validate. */
export class ValidationError extends SentnelOpsError {}

/** 429 — slow down; `retryAfter` is the wait in seconds. */
export class RateLimitedError extends SentnelOpsError {
  /** Seconds to wait before retrying, parsed from the `Retry-After` header. */
  readonly retryAfter?: number;

  constructor(
    message: string,
    options: SentnelOpsErrorOptions & { retryAfter?: number } = {},
  ) {
    const { retryAfter, ...rest } = options;
    super(message, rest);
    this.retryAfter = retryAfter;
  }
}

/** Any other non-2xx response (5xx, unexpected shapes). */
export class APIError extends SentnelOpsError {}

/**
 * Thrown by {@link AIRClient.require} when the policy decision is a deny.
 * Carries the decision for logging.
 */
export class PolicyViolation extends SentnelOpsError {
  readonly decision?: Decision;

  constructor(
    message: string,
    options: SentnelOpsErrorOptions & { decision?: Decision } = {},
  ) {
    const { decision, ...rest } = options;
    super(message, rest);
    this.decision = decision;
  }
}
