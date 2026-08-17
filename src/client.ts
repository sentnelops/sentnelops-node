/**
 * SentnelOps — agent identity, lifecycle, and policy checks for AI agents.
 *
 * Quickstart:
 * ```ts
 * import { AIRClient } from "sentnelops";
 *
 * const client = new AIRClient({ apiKey: "snops_key_..." });
 * const agent = await client.register({
 *   name: "prod-billing", owner: "finance-team",
 *   environment: "production", createdBy: "priya@example.com",
 *   allowedMcp: ["stripe-mcp"], deniedMcp: ["payroll-mcp"],
 *   riskLevel: "high",
 * });
 * console.log(agent.id, agent.token); // token is shown exactly once
 *
 * const decision = await client.isPermitted(agent.id, "stripe-mcp", "refund.create");
 * if (!decision.permitted) console.log("denied:", decision.reason);
 * ```
 */

import {
  APIError,
  AuthenticationError,
  LifecycleError,
  NotFoundError,
  PermissionDeniedError,
  PolicyViolation,
  RateLimitedError,
  SentnelOpsError,
  ValidationError,
} from "./errors.js";
import { verifyToken } from "./verify.js";

export const DEFAULT_BASE_URL = "https://api.sentnelops.com";
export const VERSION = "0.2.0";

const ERROR_BY_STATUS: Record<
  number,
  new (message: string, options?: { statusCode?: number; errorCode?: string }) => SentnelOpsError
> = {
  401: AuthenticationError,
  403: PermissionDeniedError,
  404: NotFoundError,
  409: LifecycleError,
  422: ValidationError,
};

/** An agent record as returned by the API (fields are the API's snake_case). */
export interface Agent {
  /** The agent's stable identifier — use it in every other call. */
  id: string;
  name: string;
  /** The team or person accountable for the agent. */
  owner: string;
  /** `production`, `staging`, or `dev` — drives the starting lifecycle state. */
  environment: string;
  /** Lifecycle state: `draft`, `approved`, `active`, `suspended`, `decommissioned`. */
  status: string;
  /** `low`, `medium`, or `high` — drives review cadence. */
  risk_level: string;
  /** MCP servers the agent may call. */
  allowed_mcp: string[];
  /** MCP servers explicitly denied (deny wins). */
  denied_mcp: string[];
  /** Who registered it — matters for segregation of duties. */
  created_by: string;
  [key: string]: unknown;
}

/**
 * What `register` and `rotate` return: the agent record plus `token` — the
 * agent's JWT, shown exactly once.
 */
export interface RegisterResult extends Agent {
  token: string;
}

/** The verdict of a policy check. */
export interface Decision {
  permitted: boolean;
  /** Human-readable explanation, deny or allow. */
  reason: string;
  /** The rule that matched, when the engine names one. */
  policyRule?: string;
}

/** One entry in an agent's append-only audit trail. */
export interface AuditEvent {
  event: string;
  actor?: string;
  at?: string;
  [key: string]: unknown;
}

/** A `fetch`-compatible function — inject one to mock the transport in tests. */
export type FetchLike = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export interface AIRClientOptions {
  /**
   * Your org api key (`snops_key_...`). Falls back to the `SNOPS_API_KEY`
   * environment variable.
   */
  apiKey?: string;
  /**
   * API root. Falls back to `SNOPS_BASE_URL`, then the hosted platform
   * (`https://api.sentnelops.com`). Point this at your own deployment when
   * self-hosting.
   */
  baseUrl?: string;
  /** Per-request timeout in milliseconds (default 10000). */
  timeoutMs?: number;
  /** Custom fetch implementation (defaults to the global `fetch`). */
  fetch?: FetchLike;
}

export interface RegisterParams {
  name: string;
  owner: string;
  environment: string;
  createdBy: string;
  allowedMcp?: string[];
  deniedMcp?: string[];
  riskLevel?: string;
}

export interface ListParams {
  environment?: string;
  riskLevel?: string;
  status?: string;
  owner?: string;
  limit?: number;
  offset?: number;
}

export interface UpdateParams {
  actor: string;
  owner?: string;
  riskLevel?: string;
  allowedMcp?: string[];
  deniedMcp?: string[];
}

async function raiseFor(response: Response): Promise<void> {
  if (response.ok) return;
  const status = response.status;
  let errorCode: string | undefined;
  let detail: unknown;
  const text = await response.text();
  try {
    const body: unknown = JSON.parse(text);
    detail =
      body !== null && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>).detail
        : text;
  } catch {
    detail = text; // not JSON / not an object
  }
  let message: string;
  if (detail !== null && typeof detail === "object" && !Array.isArray(detail)) {
    // lifecycle errors: {code, detail}
    const d = detail as Record<string, unknown>;
    if (typeof d.code === "string") errorCode = d.code;
    message = typeof d.detail === "string" && d.detail
      ? d.detail
      : JSON.stringify(detail);
  } else {
    message = detail ? String(detail) : `HTTP ${status}`;
  }
  if (status === 429) {
    const retryAfterHeader = response.headers.get("Retry-After");
    throw new RateLimitedError(message, {
      statusCode: status,
      retryAfter: retryAfterHeader ? Number.parseFloat(retryAfterHeader) : undefined,
    });
  }
  const ErrorClass = ERROR_BY_STATUS[status] ?? APIError;
  throw new ErrorClass(message, { statusCode: status, errorCode });
}

/**
 * Client for the SentnelOps Agent Identity Registry.
 *
 * Uses the global `fetch` (Node 18+) — no connection pool to close, no
 * cleanup required.
 */
export class AIRClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: AIRClientOptions = {}) {
    const apiKey = options.apiKey ?? process.env.SNOPS_API_KEY;
    if (!apiKey) {
      throw new SentnelOpsError(
        "no api key: pass apiKey or set SNOPS_API_KEY",
      );
    }
    this.apiKey = apiKey;
    this.baseUrl = (
      options.baseUrl ?? process.env.SNOPS_BASE_URL ?? DEFAULT_BASE_URL
    ).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.fetchImpl =
      options.fetch ?? ((url, init) => fetch(url, init));
  }

  private async request(
    method: string,
    path: string,
    opts: {
      json?: Record<string, unknown>;
      query?: Record<string, string | number | undefined>;
      signal?: AbortSignal;
    } = {},
  ): Promise<unknown> {
    let url = this.baseUrl + path;
    if (opts.query) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(opts.query)) {
        if (value !== undefined) params.set(key, String(value));
      }
      const qs = params.toString();
      if (qs) url += `?${qs}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    if (opts.signal) {
      // Propagate a caller-supplied signal into our per-request controller.
      if (opts.signal.aborted) controller.abort(opts.signal.reason);
      else opts.signal.addEventListener(
        "abort",
        () => controller.abort(opts.signal!.reason),
        { once: true },
      );
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "User-Agent": `sentnelops-node/${VERSION}`,
    };
    const init: RequestInit = { method, headers, signal: controller.signal };
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.json);
    }

    try {
      const response = await this.fetchImpl(url, init);
      await raiseFor(response);
      return (await response.json()) as unknown;
    } finally {
      clearTimeout(timer);
    }
  }

  // -- identity ----------------------------------------------------------

  /**
   * Register an agent and mint its credential.
   *
   * Returns the agent record with one extra key, `token` — the agent's JWT,
   * shown exactly once. Store it securely; it is never retrievable again
   * (rotate to get a new one).
   *
   * Production agents start in `draft` and must be approved (by someone
   * other than `createdBy`) and activated before policy will permit their
   * calls; dev and staging agents start active.
   */
  async register(params: RegisterParams): Promise<RegisterResult> {
    const data = (await this.request("POST", "/agents", {
      json: {
        name: params.name,
        owner: params.owner,
        environment: params.environment,
        risk_level: params.riskLevel ?? "medium",
        allowed_mcp: params.allowedMcp ?? [],
        denied_mcp: params.deniedMcp ?? [],
        created_by: params.createdBy,
      },
    })) as { agent: Agent; token: string };
    return { ...data.agent, token: data.token };
  }

  /** Fetch one agent by id. */
  async get(agentId: string): Promise<Agent> {
    return (await this.request("GET", `/agents/${agentId}`)) as Agent;
  }

  /** List the org's agents, newest first, with optional filters. */
  async list(params: ListParams = {}): Promise<Agent[]> {
    return (await this.request("GET", "/agents", {
      query: {
        environment: params.environment,
        risk_level: params.riskLevel,
        status: params.status,
        owner: params.owner,
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
      },
    })) as Agent[];
  }

  /**
   * Update mutable fields (never status — use the lifecycle calls).
   *
   * Scope changes are rejected while the agent is suspended.
   */
  async update(agentId: string, params: UpdateParams): Promise<Agent> {
    const body: Record<string, unknown> = {};
    if (params.owner !== undefined) body.owner = params.owner;
    if (params.riskLevel !== undefined) body.risk_level = params.riskLevel;
    if (params.allowedMcp !== undefined) body.allowed_mcp = params.allowedMcp;
    if (params.deniedMcp !== undefined) body.denied_mcp = params.deniedMcp;
    body.actor = params.actor;
    return (await this.request("PATCH", `/agents/${agentId}`, {
      json: body,
    })) as Agent;
  }

  // -- lifecycle ---------------------------------------------------------

  /**
   * `draft → approved`. The approver must differ from the creator
   * (segregation of duties) or the API answers 403 — thrown as
   * {@link PermissionDeniedError} with `errorCode === "segregation_of_duties"`.
   */
  async approve(
    agentId: string,
    params: { approvedBy: string; note?: string },
  ): Promise<Agent> {
    return (await this.request("POST", `/agents/${agentId}/approve`, {
      json: { approved_by: params.approvedBy, note: params.note ?? "" },
    })) as Agent;
  }

  /** `approved → active`. Approval cannot be skipped. */
  async activate(agentId: string, params: { actor: string }): Promise<Agent> {
    return (await this.request("POST", `/agents/${agentId}/activate`, {
      json: { actor: params.actor },
    })) as Agent;
  }

  /**
   * `active → suspended`. Reason is mandatory; the agent's scope is frozen
   * and policy denies its calls until reactivation.
   */
  async suspend(
    agentId: string,
    params: { actor: string; reason: string },
  ): Promise<Agent> {
    return (await this.request("POST", `/agents/${agentId}/suspend`, {
      json: { actor: params.actor, reason: params.reason },
    })) as Agent;
  }

  /**
   * `suspended → active` while the suspension is under 30 days; older
   * suspensions require a fresh approval first.
   */
  async reactivate(
    agentId: string,
    params: { actor: string },
  ): Promise<Agent> {
    return (await this.request("POST", `/agents/${agentId}/reactivate`, {
      json: { actor: params.actor },
    })) as Agent;
  }

  /** Terminal state: revokes every token, keeps the full history. */
  async decommission(
    agentId: string,
    params: { actor: string },
  ): Promise<Agent> {
    return (await this.request("DELETE", `/agents/${agentId}`, {
      query: { actor: params.actor },
    })) as Agent;
  }

  /**
   * Revoke the agent's current tokens and mint a new one.
   *
   * Returns the agent record plus `token` (the new JWT, shown once).
   * The old token stops working at the proxy within seconds.
   */
  async rotate(
    agentId: string,
    params: { actor: string },
  ): Promise<RegisterResult> {
    const data = (await this.request("POST", `/agents/${agentId}/rotate`, {
      query: { actor: params.actor },
    })) as { agent: Agent; token: string };
    return { ...data.agent, token: data.token };
  }

  /**
   * Record a completed access review; the next review is scheduled by risk
   * level (high 30d / medium 90d / low 180d).
   */
  async markReviewed(
    agentId: string,
    params: { actor: string },
  ): Promise<Agent> {
    return (await this.request("POST", `/agents/${agentId}/review`, {
      json: { actor: params.actor },
    })) as Agent;
  }

  /** The agent's append-only audit trail, newest first. */
  async audit(agentId: string): Promise<AuditEvent[]> {
    return (await this.request(
      "GET",
      `/agents/${agentId}/audit`,
    )) as AuditEvent[];
  }

  // -- policy ------------------------------------------------------------

  /** Ask the policy engine for a verdict without making the call. */
  async isPermitted(
    agentId: string,
    mcpServer: string,
    tool?: string,
  ): Promise<Decision> {
    const d = (await this.request("POST", "/policy/check", {
      json: { agent_id: agentId, mcp_server: mcpServer, tool: tool ?? null },
    })) as { permitted: boolean; reason: string; policy_rule?: string | null };
    return {
      permitted: d.permitted,
      reason: d.reason,
      policyRule: d.policy_rule ?? undefined,
    };
  }

  /**
   * Like {@link isPermitted}, but throws {@link PolicyViolation} on deny —
   * for guarding a code path in one line:
   * ```ts
   * await client.require(agentId, "aws-prod", "ec2.terminate");
   * ```
   */
  async require(
    agentId: string,
    mcpServer: string,
    tool?: string,
  ): Promise<Decision> {
    const decision = await this.isPermitted(agentId, mcpServer, tool);
    if (!decision.permitted) {
      throw new PolicyViolation(decision.reason, { decision });
    }
    return decision;
  }

  // -- for MCP servers validating callers ---------------------------------

  /**
   * Decode and verify an agent JWT (HS256).
   *
   * For self-hosted deployments where your MCP server shares the SentnelOps
   * signing secret and wants to validate callers directly. Returns the
   * claims (`sub` is the agent id) or throws {@link InvalidTokenError}.
   *
   * Static — no client instance or API key required. Also exported as the
   * standalone {@link verifyToken} function.
   */
  static verifyToken = verifyToken;
}

/** Alias, if you prefer the product name over the registry name. */
export const SentnelOps = AIRClient;
