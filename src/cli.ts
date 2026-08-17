#!/usr/bin/env node
/**
 * `sentnelops` CLI — the full agent lifecycle from a terminal.
 *
 * Credentials come from the environment:
 *
 *     export SNOPS_API_KEY=snops_key_...
 *     export SNOPS_BASE_URL=https://api.sentnelops.com   # or your deployment
 *
 *     sentnelops register --name prod-billing --owner finance-team \
 *         --env production --allowed-mcp stripe-mcp --risk-level high
 *     sentnelops list --env production --status active
 *     sentnelops approve <agent-id> --by ciso@example.com
 *     sentnelops activate <agent-id>
 *     sentnelops check <agent-id> stripe-mcp --tool refund.create
 */

import { AIRClient } from "./client.js";
import { SentnelOpsError } from "./errors.js";

const ME = process.env.USER || "cli";

const USAGE = `usage: sentnelops <command> [options]

SentnelOps agent identity registry

commands:
  register       register an agent (token shown once)
                   --name <n> --owner <o> --env production|staging|dev
                   [--allowed-mcp a,b] [--denied-mcp a,b]
                   [--risk-level low|medium|high] [--created-by <who>]
  list           list agents
                   [--env <e>] [--status <s>] [--risk-level <r>]
                   [--owner <o>] [--limit <n>] [--offset <n>]
  show           show one agent:            show <agent-id>
  audit          show an agent's audit trail: audit <agent-id>
  approve        approve a draft agent (SoD enforced):
                   approve <agent-id> --by <approver> [--note <text>]
  activate       approved -> active:        activate <agent-id> [--actor <who>]
  suspend        active -> suspended (reason required):
                   suspend <agent-id> --reason <text> [--actor <who>]
  reactivate     suspended -> active (<30 days): reactivate <agent-id> [--actor <who>]
  decommission   terminal: revoke all tokens: decommission <agent-id> [--actor <who>]
  rotate         revoke tokens, mint a new one: rotate <agent-id> [--actor <who>]
  check          ask policy for a verdict (exits 2 on deny):
                   check <agent-id> <mcp-server> [--tool <name>]

environment:
  SNOPS_API_KEY   org api key (required)
  SNOPS_BASE_URL  API root (default https://api.sentnelops.com)`;

interface ParsedArgs {
  positionals: string[];
  options: Record<string, string>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const options: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        fail(`option --${name} requires a value`);
      }
      options[name] = value;
      i++;
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, options };
}

function fail(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

function requireOption(
  options: Record<string, string>,
  name: string,
  hint = "",
): string {
  const value = options[name];
  if (value === undefined) fail(`--${name} is required${hint}`);
  return value;
}

function requirePositional(
  positionals: string[],
  index: number,
  name: string,
): string {
  const value = positionals[index];
  if (value === undefined) fail(`missing argument: ${name}`);
  return value;
}

function requireChoice(value: string, name: string, choices: string[]): string {
  if (!choices.includes(value)) {
    fail(`--${name} must be one of: ${choices.join(", ")}`);
  }
  return value;
}

function splitCsv(value: string | undefined): string[] {
  return (value ?? "").split(",").filter((s) => s);
}

function printJson(obj: unknown): void {
  console.log(JSON.stringify(obj, null, 2));
}

async function run(
  client: AIRClient,
  cmd: string,
  { positionals, options }: ParsedArgs,
): Promise<void> {
  switch (cmd) {
    case "register": {
      const agent = await client.register({
        name: requireOption(options, "name"),
        owner: requireOption(options, "owner"),
        environment: requireChoice(requireOption(options, "env"), "env", [
          "production",
          "staging",
          "dev",
        ]),
        createdBy: options["created-by"] ?? ME,
        riskLevel: requireChoice(
          options["risk-level"] ?? "medium",
          "risk-level",
          ["low", "medium", "high"],
        ),
        allowedMcp: splitCsv(options["allowed-mcp"]),
        deniedMcp: splitCsv(options["denied-mcp"]),
      });
      const { token, ...record } = agent;
      console.log("agent registered");
      console.log(`  id:     ${record.id}`);
      console.log(`  status: ${record.status}`);
      console.log(`  token:  ${token}`);
      console.log("  (token is shown once — store it securely)");
      break;
    }
    case "list": {
      printJson(
        await client.list({
          environment: options["env"],
          status: options["status"],
          riskLevel: options["risk-level"],
          owner: options["owner"],
          limit: options["limit"] ? Number.parseInt(options["limit"], 10) : 50,
          offset: options["offset"]
            ? Number.parseInt(options["offset"], 10)
            : 0,
        }),
      );
      break;
    }
    case "show":
      printJson(
        await client.get(requirePositional(positionals, 0, "agent-id")),
      );
      break;
    case "audit":
      printJson(
        await client.audit(requirePositional(positionals, 0, "agent-id")),
      );
      break;
    case "approve":
      printJson(
        await client.approve(requirePositional(positionals, 0, "agent-id"), {
          approvedBy: requireOption(
            options,
            "by",
            " (approver identity — must differ from the creator)",
          ),
          note: options["note"] ?? "",
        }),
      );
      break;
    case "activate":
      printJson(
        await client.activate(requirePositional(positionals, 0, "agent-id"), {
          actor: options["actor"] ?? ME,
        }),
      );
      break;
    case "suspend":
      printJson(
        await client.suspend(requirePositional(positionals, 0, "agent-id"), {
          actor: options["actor"] ?? ME,
          reason: requireOption(options, "reason"),
        }),
      );
      break;
    case "reactivate":
      printJson(
        await client.reactivate(
          requirePositional(positionals, 0, "agent-id"),
          { actor: options["actor"] ?? ME },
        ),
      );
      break;
    case "decommission":
      printJson(
        await client.decommission(
          requirePositional(positionals, 0, "agent-id"),
          { actor: options["actor"] ?? ME },
        ),
      );
      break;
    case "rotate": {
      const out = await client.rotate(
        requirePositional(positionals, 0, "agent-id"),
        { actor: options["actor"] ?? ME },
      );
      console.log(`new token: ${out.token}`);
      console.log("(shown once — the old token is revoked)");
      break;
    }
    case "check": {
      const d = await client.isPermitted(
        requirePositional(positionals, 0, "agent-id"),
        requirePositional(positionals, 1, "mcp-server"),
        options["tool"],
      );
      const verdict = d.permitted ? "PERMITTED" : "DENIED";
      console.log(
        `${verdict}: ${d.reason}` +
          (d.policyRule ? `  [rule: ${d.policyRule}]` : ""),
      );
      if (!d.permitted) process.exit(2);
      break;
    }
    default:
      process.stderr.write(`error: unknown command: ${cmd}\n\n${USAGE}\n`);
      process.exit(1);
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(USAGE);
    process.exit(cmd ? 0 : 1);
  }
  const parsed = parseArgs(argv.slice(1));
  try {
    const client = new AIRClient();
    await run(client, cmd, parsed);
  } catch (err) {
    if (err instanceof SentnelOpsError) {
      process.stderr.write(`error: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
}

main().catch((err) => {
  process.stderr.write(`error: ${err instanceof Error ? err.message : err}\n`);
  process.exit(1);
});
