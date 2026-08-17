/** Offline tests for AIRClient — the transport is a mock fetch. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { AIRClient, type FetchLike } from "../src/client.js";
import {
  AuthenticationError,
  LifecycleError,
  NotFoundError,
  PermissionDeniedError,
  PolicyViolation,
  RateLimitedError,
  SentnelOpsError,
  ValidationError,
} from "../src/errors.js";

interface Recorded {
  url: string;
  method: string;
  body?: unknown;
  headers: Record<string, string>;
}

/** A mock fetch that records the request and replies with a canned response. */
function mockFetch(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): { fetch: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(init.body as string) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    });
  };
  return { fetch: fetchImpl, calls };
}

function client(fetchImpl: FetchLike): AIRClient {
  return new AIRClient({
    apiKey: "snops_key_test",
    baseUrl: "https://api.sentnelops.test",
    fetch: fetchImpl,
  });
}

const AGENT = {
  id: "agt_01j9x4m2e8",
  name: "prod-billing",
  owner: "finance-team",
  environment: "production",
  status: "draft",
  risk_level: "high",
  allowed_mcp: ["stripe-mcp"],
  denied_mcp: ["payroll-mcp"],
  created_by: "priya@example.com",
};

// -- construction ----------------------------------------------------------

test("constructor throws without an api key", () => {
  const saved = process.env.SNOPS_API_KEY;
  delete process.env.SNOPS_API_KEY;
  try {
    assert.throws(() => new AIRClient(), SentnelOpsError);
    assert.throws(() => new AIRClient(), /SNOPS_API_KEY/);
  } finally {
    if (saved !== undefined) process.env.SNOPS_API_KEY = saved;
  }
});

// -- register ---------------------------------------------------------------

test("register posts snake_case body and returns the one-time token", async () => {
  const { fetch, calls } = mockFetch(201, { agent: AGENT, token: "eyJone.time" });
  const result = await client(fetch).register({
    name: "prod-billing",
    owner: "finance-team",
    environment: "production",
    createdBy: "priya@example.com",
    allowedMcp: ["stripe-mcp"],
    deniedMcp: ["payroll-mcp"],
    riskLevel: "high",
  });

  assert.equal(result.token, "eyJone.time");
  assert.equal(result.id, "agt_01j9x4m2e8");
  assert.equal(result.status, "draft"); // production agents start draft

  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.method, "POST");
  assert.equal(call.url, "https://api.sentnelops.test/agents");
  assert.deepEqual(call.body, {
    name: "prod-billing",
    owner: "finance-team",
    environment: "production",
    risk_level: "high",
    allowed_mcp: ["stripe-mcp"],
    denied_mcp: ["payroll-mcp"],
    created_by: "priya@example.com",
  });
  assert.equal(call.headers["Authorization"], "Bearer snops_key_test");
});

test("register defaults riskLevel=medium and empty MCP lists", async () => {
  const { fetch, calls } = mockFetch(201, { agent: AGENT, token: "t" });
  await client(fetch).register({
    name: "n",
    owner: "o",
    environment: "dev",
    createdBy: "dev@example.com",
  });
  const body = calls[0]!.body as Record<string, unknown>;
  assert.equal(body.risk_level, "medium");
  assert.deepEqual(body.allowed_mcp, []);
  assert.deepEqual(body.denied_mcp, []);
});

// -- read paths ---------------------------------------------------------------

test("get hits GET /agents/{id}", async () => {
  const { fetch, calls } = mockFetch(200, AGENT);
  const agent = await client(fetch).get("agt_01j9x4m2e8");
  assert.equal(agent.name, "prod-billing");
  assert.equal(calls[0]!.method, "GET");
  assert.equal(calls[0]!.url, "https://api.sentnelops.test/agents/agt_01j9x4m2e8");
});

test("list sends filters as query params", async () => {
  const { fetch, calls } = mockFetch(200, [AGENT]);
  const agents = await client(fetch).list({
    environment: "production",
    status: "active",
    riskLevel: "high",
    owner: "finance-team",
    limit: 10,
    offset: 5,
  });
  assert.equal(agents.length, 1);
  const url = new URL(calls[0]!.url);
  assert.equal(url.pathname, "/agents");
  assert.equal(url.searchParams.get("environment"), "production");
  assert.equal(url.searchParams.get("status"), "active");
  assert.equal(url.searchParams.get("risk_level"), "high");
  assert.equal(url.searchParams.get("owner"), "finance-team");
  assert.equal(url.searchParams.get("limit"), "10");
  assert.equal(url.searchParams.get("offset"), "5");
});

test("list omits absent filters, keeps limit/offset defaults", async () => {
  const { fetch, calls } = mockFetch(200, []);
  await client(fetch).list();
  const url = new URL(calls[0]!.url);
  assert.equal(url.searchParams.has("environment"), false);
  assert.equal(url.searchParams.has("status"), false);
  assert.equal(url.searchParams.get("limit"), "50");
  assert.equal(url.searchParams.get("offset"), "0");
});

test("audit hits GET /agents/{id}/audit", async () => {
  const events = [{ event: "registered", actor: "priya@example.com" }];
  const { fetch, calls } = mockFetch(200, events);
  const trail = await client(fetch).audit("agt_1");
  assert.deepEqual(trail, events);
  assert.equal(calls[0]!.url, "https://api.sentnelops.test/agents/agt_1/audit");
});

test("update PATCHes mutable fields plus actor", async () => {
  const { fetch, calls } = mockFetch(200, AGENT);
  await client(fetch).update("agt_1", {
    actor: "priya@example.com",
    riskLevel: "low",
    allowedMcp: ["a-mcp"],
  });
  assert.equal(calls[0]!.method, "PATCH");
  assert.equal(calls[0]!.url, "https://api.sentnelops.test/agents/agt_1");
  assert.deepEqual(calls[0]!.body, {
    risk_level: "low",
    allowed_mcp: ["a-mcp"],
    actor: "priya@example.com",
  });
});

// -- lifecycle ---------------------------------------------------------------

test("approve posts approved_by and note", async () => {
  const { fetch, calls } = mockFetch(200, { ...AGENT, status: "approved" });
  const agent = await client(fetch).approve("agt_1", {
    approvedBy: "ciso@example.com",
    note: "scope reviewed",
  });
  assert.equal(agent.status, "approved");
  assert.equal(calls[0]!.url, "https://api.sentnelops.test/agents/agt_1/approve");
  assert.deepEqual(calls[0]!.body, {
    approved_by: "ciso@example.com",
    note: "scope reviewed",
  });
});

test("activate / suspend / reactivate / markReviewed use the right paths and bodies", async () => {
  {
    const { fetch, calls } = mockFetch(200, { ...AGENT, status: "active" });
    await client(fetch).activate("agt_1", { actor: "priya@example.com" });
    assert.equal(calls[0]!.url, "https://api.sentnelops.test/agents/agt_1/activate");
    assert.deepEqual(calls[0]!.body, { actor: "priya@example.com" });
  }
  {
    const { fetch, calls } = mockFetch(200, { ...AGENT, status: "suspended" });
    await client(fetch).suspend("agt_1", {
      actor: "soc@example.com",
      reason: "anomalous refund volume",
    });
    assert.equal(calls[0]!.url, "https://api.sentnelops.test/agents/agt_1/suspend");
    assert.deepEqual(calls[0]!.body, {
      actor: "soc@example.com",
      reason: "anomalous refund volume",
    });
  }
  {
    const { fetch, calls } = mockFetch(200, { ...AGENT, status: "active" });
    await client(fetch).reactivate("agt_1", { actor: "soc@example.com" });
    assert.equal(calls[0]!.url, "https://api.sentnelops.test/agents/agt_1/reactivate");
    assert.deepEqual(calls[0]!.body, { actor: "soc@example.com" });
  }
  {
    const { fetch, calls } = mockFetch(200, AGENT);
    await client(fetch).markReviewed("agt_1", { actor: "ciso@example.com" });
    assert.equal(calls[0]!.url, "https://api.sentnelops.test/agents/agt_1/review");
    assert.deepEqual(calls[0]!.body, { actor: "ciso@example.com" });
  }
});

test("decommission sends DELETE /agents/{id}?actor=...", async () => {
  const { fetch, calls } = mockFetch(200, { ...AGENT, status: "decommissioned" });
  await client(fetch).decommission("agt_1", { actor: "priya@example.com" });
  const call = calls[0]!;
  assert.equal(call.method, "DELETE");
  const url = new URL(call.url);
  assert.equal(url.pathname, "/agents/agt_1");
  assert.equal(url.searchParams.get("actor"), "priya@example.com");
  assert.equal(call.body, undefined); // actor rides the query string, not a body
});

test("rotate posts to /rotate?actor=... and returns the new one-time token", async () => {
  const { fetch, calls } = mockFetch(200, {
    agent: { ...AGENT, status: "active" },
    token: "eyJnew.token",
  });
  const out = await client(fetch).rotate("agt_1", { actor: "priya@example.com" });
  assert.equal(out.token, "eyJnew.token");
  assert.equal(out.id, "agt_01j9x4m2e8");
  const call = calls[0]!;
  assert.equal(call.method, "POST");
  const url = new URL(call.url);
  assert.equal(url.pathname, "/agents/agt_1/rotate");
  assert.equal(url.searchParams.get("actor"), "priya@example.com");
  assert.equal(call.body, undefined);
});

// -- error mapping -------------------------------------------------------------

test("403 with nested detail maps to PermissionDeniedError with errorCode", async () => {
  const { fetch } = mockFetch(403, {
    detail: {
      code: "segregation_of_duties",
      detail: "approver must differ from creator",
    },
  });
  await assert.rejects(
    client(fetch).approve("agt_1", { approvedBy: "priya@example.com" }),
    (err: unknown) => {
      assert.ok(err instanceof PermissionDeniedError);
      assert.equal(err.statusCode, 403);
      assert.equal(err.errorCode, "segregation_of_duties");
      assert.equal(err.message, "approver must differ from creator");
      return true;
    },
  );
});

test("401 maps to AuthenticationError", async () => {
  const { fetch } = mockFetch(401, { detail: "invalid api key" });
  await assert.rejects(client(fetch).list(), (err: unknown) => {
    assert.ok(err instanceof AuthenticationError);
    assert.equal(err.statusCode, 401);
    assert.equal(err.message, "invalid api key");
    return true;
  });
});

test("404 maps to NotFoundError", async () => {
  const { fetch } = mockFetch(404, { detail: "agent not found" });
  await assert.rejects(client(fetch).get("agt_missing"), (err: unknown) => {
    assert.ok(err instanceof NotFoundError);
    assert.equal(err.statusCode, 404);
    return true;
  });
});

test("409 maps to LifecycleError with errorCode", async () => {
  const { fetch } = mockFetch(409, {
    detail: { code: "terminal_state", detail: "agent is decommissioned" },
  });
  await assert.rejects(
    client(fetch).activate("agt_1", { actor: "x" }),
    (err: unknown) => {
      assert.ok(err instanceof LifecycleError);
      assert.equal(err.errorCode, "terminal_state");
      return true;
    },
  );
});

test("422 maps to ValidationError", async () => {
  const { fetch } = mockFetch(422, { detail: "risk_level must be low|medium|high" });
  await assert.rejects(
    client(fetch).register({
      name: "n",
      owner: "o",
      environment: "dev",
      createdBy: "d",
      riskLevel: "extreme",
    }),
    ValidationError,
  );
});

test("429 maps to RateLimitedError with retryAfter from Retry-After header", async () => {
  const { fetch } = mockFetch(429, { detail: "slow down" }, { "Retry-After": "7" });
  await assert.rejects(client(fetch).list(), (err: unknown) => {
    assert.ok(err instanceof RateLimitedError);
    assert.equal(err.statusCode, 429);
    assert.equal(err.retryAfter, 7);
    return true;
  });
});

test("429 without a Retry-After header leaves retryAfter undefined", async () => {
  const { fetch } = mockFetch(429, { detail: "slow down" });
  await assert.rejects(client(fetch).list(), (err: unknown) => {
    assert.ok(err instanceof RateLimitedError);
    assert.equal(err.retryAfter, undefined);
    return true;
  });
});

// -- policy ---------------------------------------------------------------------

test("isPermitted posts to /policy/check and returns a Decision", async () => {
  const { fetch, calls } = mockFetch(200, {
    permitted: true,
    reason: "agent scope allows stripe-mcp; tool rule matched",
    policy_rule: "stripe.refunds",
  });
  const d = await client(fetch).isPermitted("agt_1", "stripe-mcp", "refund.create");
  assert.equal(d.permitted, true);
  assert.equal(d.policyRule, "stripe.refunds");
  assert.equal(calls[0]!.url, "https://api.sentnelops.test/policy/check");
  assert.deepEqual(calls[0]!.body, {
    agent_id: "agt_1",
    mcp_server: "stripe-mcp",
    tool: "refund.create",
  });
});

test("isPermitted sends tool: null when tool is omitted", async () => {
  const { fetch, calls } = mockFetch(200, { permitted: true, reason: "ok" });
  const d = await client(fetch).isPermitted("agt_1", "stripe-mcp");
  assert.equal(d.policyRule, undefined);
  assert.deepEqual(calls[0]!.body, {
    agent_id: "agt_1",
    mcp_server: "stripe-mcp",
    tool: null,
  });
});

test("require throws PolicyViolation carrying the decision on deny", async () => {
  const { fetch } = mockFetch(200, {
    permitted: false,
    reason: "payroll-mcp is in the agent's denied_mcp list",
    policy_rule: "deny.payroll",
  });
  await assert.rejects(
    client(fetch).require("agt_1", "payroll-mcp"),
    (err: unknown) => {
      assert.ok(err instanceof PolicyViolation);
      assert.equal(err.message, "payroll-mcp is in the agent's denied_mcp list");
      assert.ok(err.decision);
      assert.equal(err.decision.permitted, false);
      assert.equal(err.decision.policyRule, "deny.payroll");
      return true;
    },
  );
});

test("require returns the Decision on allow", async () => {
  const { fetch } = mockFetch(200, { permitted: true, reason: "ok" });
  const d = await client(fetch).require("agt_1", "stripe-mcp", "refund.create");
  assert.equal(d.permitted, true);
});
