import { inspectRuntimeConfig } from "../runtime/config.js";
import { buildBrowserUrl } from "../runtime/ports.js";

export const OPS_GROUPS = ["session", "worktree", "checkpoint", "attention", "fleet"] as const;
export type OpsGroup = (typeof OPS_GROUPS)[number];

export function isOpsGroup(value: string): value is OpsGroup {
  return (OPS_GROUPS as readonly string[]).includes(value);
}

export interface OpsCommandDeps {
  fetchImpl?: typeof fetch;
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

interface ParsedOpsFlags {
  json: boolean;
  gatewayUrl?: string;
  token?: string;
  positionals: string[];
  options: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  "--gateway-url",
  "--token",
  "--project",
  "--tool",
  "--message",
  "--remote",
  "--label",
]);

const BOOLEAN_FLAGS = new Set(["--json", "--worktree", "--setup", "--force", "--all"]);

function parseOpsFlags(args: readonly string[]): ParsedOpsFlags {
  const positionals: string[] = [];
  const options: Record<string, string | boolean> = {};
  let json = false;
  let gatewayUrl: string | undefined;
  let token: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const item = args[i]!;
    if (BOOLEAN_FLAGS.has(item)) {
      if (item === "--json") json = true;
      else options[item] = true;
      continue;
    }
    if (VALUE_FLAGS.has(item)) {
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for ${item}`);
      }
      if (item === "--gateway-url") gatewayUrl = next;
      else if (item === "--token") token = next;
      else options[item] = next;
      i += 1;
      continue;
    }
    if (item.startsWith("--")) {
      throw new Error(`Unknown option: ${item}`);
    }
    positionals.push(item);
  }

  return {
    json,
    ...(gatewayUrl ? { gatewayUrl } : {}),
    ...(token ? { token } : {}),
    positionals,
    options,
  };
}

async function resolveGatewayBaseUrl(
  explicitUrl: string | undefined,
  deps: OpsCommandDeps,
): Promise<string> {
  const env = deps.env ?? process.env;
  const candidate = explicitUrl?.trim() || env.FORGEBADGER_GATEWAY_URL?.trim();
  if (candidate) {
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      throw new Error("Invalid Gateway URL. Use --gateway-url with a complete HTTP or HTTPS URL.");
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new Error("Gateway URL must omit credentials, query parameters, and fragments.");
    }
    return url.href.replace(/\/+$/u, "");
  }
  const { gateway } = await inspectRuntimeConfig({
    env,
    ...(deps.homeDir ? { homeDir: deps.homeDir } : {}),
  });
  return buildBrowserUrl(gateway.host, gateway.port);
}

async function resolveAuthToken(
  baseUrl: string,
  explicitToken: string | undefined,
  fetchImpl: typeof fetch,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const url = new URL(baseUrl);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("Gateway connections require HTTPS or a loopback HTTP address");
  }
  const direct = explicitToken?.trim() || env.FORGEBADGER_TOKEN?.trim();
  if (direct) return direct;

  if (!loopback) {
    throw new Error(
      `Gateway ${url.origin} is not loopback and no auth token was provided; pass --token <token> or set FORGEBADGER_TOKEN`,
    );
  }

  const res = await fetchImpl(`${baseUrl}/api/v1/auth/local-bootstrap`, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const body = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { token?: string };
  };
  if (!res.ok || body.code !== 0 || !body.data?.token) {
    throw new Error(
      body.message
        ? `Authentication required (${body.message}); pass --token <token> or set FORGEBADGER_TOKEN`
        : `Authentication required (HTTP ${res.status}); pass --token <token> or set FORGEBADGER_TOKEN`,
    );
  }
  return body.data.token;
}

async function requestGateway<T>(
  baseUrl: string,
  token: string,
  path: string,
  fetchImpl: typeof fetch,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetchImpl(`${baseUrl}${path}`, {
    ...init,
    redirect: "error",
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: T;
  };
  if (!res.ok || body.code !== 0) {
    throw new Error(body.message || `Gateway request failed (HTTP ${res.status})`);
  }
  return (body.data ?? {}) as T;
}

function writeOut(out: (s: string) => void, payload: unknown, asJson: boolean, humanText: string): void {
  if (asJson) {
    out(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  out(`${humanText.endsWith("\n") ? humanText : `${humanText}\n`}`);
}

function stringOpt(options: Record<string, string | boolean>, key: string): string | undefined {
  const value = options[key];
  return typeof value === "string" ? value : undefined;
}

function boolOpt(options: Record<string, string | boolean>, key: string): boolean {
  return options[key] === true;
}

export async function runOpsCommand(
  group: OpsGroup,
  args: readonly string[],
  deps: OpsCommandDeps = {},
): Promise<number> {
  const out = deps.stdout ?? ((s: string) => process.stdout.write(s));
  const errOut = deps.stderr ?? ((s: string) => process.stderr.write(s));
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;

  try {
    const parsed = parseOpsFlags(args);
    const baseUrl = await resolveGatewayBaseUrl(parsed.gatewayUrl, deps);
    const token = await resolveAuthToken(baseUrl, parsed.token, fetchImpl, env);

    if (group === "session") {
      const [action = "list", targetId] = parsed.positionals;
      if (action === "list") {
        const projectId = stringOpt(parsed.options, "--project");
        const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
        const data = await requestGateway<{
          sessions: Array<{
            id: string;
            name: string;
            aiTool: string;
            status: string;
            workspaceKind?: string;
            workspaceBranch?: string | null;
          }>;
        }>(baseUrl, token, `/api/v1/sessions${query}`, fetchImpl);
        const lines = data.sessions.length
          ? data.sessions.map(
              (s) =>
                `${s.id}\t${s.aiTool}\t${s.status}\t${s.workspaceBranch ?? s.workspaceKind ?? "project"}\t${s.name}`,
            )
          : ["(no sessions)"];
        writeOut(out, data, parsed.json, lines.join("\n"));
        return 0;
      }

      if (action === "create") {
        const projectId = stringOpt(parsed.options, "--project");
        if (!projectId) throw new Error("session create requires --project <id>");
        const aiTool = stringOpt(parsed.options, "--tool");
        const workspaceMode = boolOpt(parsed.options, "--worktree") ? "worktree" : "project";
        const runSetup = boolOpt(parsed.options, "--setup");
        const data = await requestGateway<{
          session: { id: string; aiTool: string; status: string; workingDir: string; workspaceBranch?: string | null };
        }>(baseUrl, token, "/api/v1/sessions", fetchImpl, {
          method: "POST",
          body: JSON.stringify({
            projectId,
            ...(aiTool ? { aiTool } : {}),
            workspaceMode,
            runSetup,
          }),
        });
        writeOut(
          out,
          data,
          parsed.json,
          `Created session ${data.session.id} (${data.session.aiTool}, ${data.session.status}) at ${data.session.workingDir}`,
        );
        return 0;
      }

      if (action === "stop") {
        if (!targetId) throw new Error("session stop requires <sessionId>");
        const data = await requestGateway<{ session?: { id: string; status: string } }>(
          baseUrl,
          token,
          `/api/v1/sessions/${encodeURIComponent(targetId)}/stop`,
          fetchImpl,
          { method: "POST" },
        );
        writeOut(out, data, parsed.json, `Stopped session ${targetId}`);
        return 0;
      }

      if (action === "diff") {
        if (!targetId) throw new Error("session diff requires <sessionId>");
        const data = await requestGateway<{
          git: { branch?: string; changed: Array<{ status: string; path: string }> };
        }>(baseUrl, token, `/api/v1/sessions/${encodeURIComponent(targetId)}/git/changes`, fetchImpl);
        const lines = data.git.changed.length
          ? data.git.changed.map((item) => `${item.status}\t${item.path}`)
          : ["(clean working tree)"];
        writeOut(out, data, parsed.json, lines.join("\n"));
        return 0;
      }

      throw new Error(`Unknown session subcommand: ${action}`);
    }

    if (group === "worktree") {
      const [action, sessionId] = parsed.positionals;
      if (!action || !sessionId) {
        throw new Error("worktree requires <merge|cleanup|push> <sessionId>");
      }
      if (action === "merge") {
        const commitMessage = stringOpt(parsed.options, "--message");
        const data = await requestGateway<{
          merge: { branch: string; targetBranch: string; commit: string };
        }>(baseUrl, token, `/api/v1/sessions/${encodeURIComponent(sessionId)}/worktree/merge`, fetchImpl, {
          method: "POST",
          body: JSON.stringify(commitMessage ? { commitMessage } : {}),
        });
        writeOut(
          out,
          data,
          parsed.json,
          `Merged ${data.merge.branch} -> ${data.merge.targetBranch} (${data.merge.commit.slice(0, 8)})`,
        );
        return 0;
      }
      if (action === "cleanup") {
        const force = boolOpt(parsed.options, "--force");
        const data = await requestGateway<{ removed: boolean; branch: string }>(
          baseUrl,
          token,
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/worktree/cleanup`,
          fetchImpl,
          {
            method: "POST",
            body: JSON.stringify({ force }),
          },
        );
        writeOut(out, data, parsed.json, `Cleaned up worktree ${data.branch}`);
        return 0;
      }
      if (action === "push") {
        const remote = stringOpt(parsed.options, "--remote");
        const commitMessage = stringOpt(parsed.options, "--message");
        const data = await requestGateway<{
          push: { branch: string; remote: string; commit: string; compareUrl?: string };
        }>(baseUrl, token, `/api/v1/sessions/${encodeURIComponent(sessionId)}/worktree/push`, fetchImpl, {
          method: "POST",
          body: JSON.stringify({
            ...(remote ? { remote } : {}),
            ...(commitMessage ? { commitMessage } : {}),
          }),
        });
        writeOut(
          out,
          data,
          parsed.json,
          `Pushed ${data.push.branch} to ${data.push.remote} (${data.push.commit.slice(0, 8)})${
            data.push.compareUrl ? `\nPR: ${data.push.compareUrl}` : ""
          }`,
        );
        return 0;
      }
      throw new Error(`Unknown worktree subcommand: ${action}`);
    }

    if (group === "checkpoint") {
      const [action, sessionId, seq] = parsed.positionals;
      if (!action || !sessionId) {
        throw new Error("checkpoint requires <list|create|restore> <sessionId>");
      }
      if (action === "list") {
        const data = await requestGateway<{
          checkpoints: Array<{ seq: number; commit: string; label?: string }>;
        }>(baseUrl, token, `/api/v1/sessions/${encodeURIComponent(sessionId)}/checkpoints`, fetchImpl);
        const lines = data.checkpoints.length
          ? data.checkpoints.map((c) => `#${c.seq}\t${c.commit.slice(0, 8)}\t${c.label ?? ""}`)
          : ["(no checkpoints)"];
        writeOut(out, data, parsed.json, lines.join("\n"));
        return 0;
      }
      if (action === "create") {
        const label = stringOpt(parsed.options, "--label");
        const data = await requestGateway<{
          checkpoint: { seq: number; commit: string; label?: string };
          created: boolean;
        }>(baseUrl, token, `/api/v1/sessions/${encodeURIComponent(sessionId)}/checkpoints`, fetchImpl, {
          method: "POST",
          body: JSON.stringify(label ? { label } : {}),
        });
        writeOut(
          out,
          data,
          parsed.json,
          `Checkpoint #${data.checkpoint.seq} (${data.checkpoint.commit.slice(0, 8)}) ${
            data.created ? "created" : "reused"
          }`,
        );
        return 0;
      }
      if (action === "restore") {
        if (!seq || !/^\d+$/u.test(seq)) {
          throw new Error("checkpoint restore requires <sessionId> <seq>");
        }
        const data = await requestGateway<{
          restored: { seq: number; commit: string };
          backupCheckpoint: { seq: number; commit: string };
        }>(
          baseUrl,
          token,
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/checkpoints/${seq}/restore`,
          fetchImpl,
          { method: "POST" },
        );
        writeOut(
          out,
          data,
          parsed.json,
          `Restored checkpoint #${data.restored.seq} (backup #${data.backupCheckpoint.seq})`,
        );
        return 0;
      }
      throw new Error(`Unknown checkpoint subcommand: ${action}`);
    }

    if (group === "attention") {
      const includeSnoozed = boolOpt(parsed.options, "--all");
      const data = await requestGateway<{
        items: Array<{
          itemKey: string;
          category: string;
          title: string;
        }>;
      }>(baseUrl, token, `/api/v1/attention/inbox${includeSnoozed ? "?includeSnoozed=true" : ""}`, fetchImpl);
      const lines = data.items.length
        ? data.items.map((item) => `[${item.category}] ${item.title} (${item.itemKey})`)
        : ["(attention inbox empty)"];
      writeOut(out, data, parsed.json, lines.join("\n"));
      return 0;
    }

    if (group === "fleet") {
      const [action = "list"] = parsed.positionals;
      if (action !== "list") {
        throw new Error(`Unknown fleet subcommand: ${action}`);
      }
      const data = await requestGateway<{
        fleets: Array<{ id: string; title: string; status: string }>;
      }>(baseUrl, token, "/api/v1/fleets", fetchImpl);
      const lines = data.fleets.length
        ? data.fleets.map((fleet) => `${fleet.id}\t${fleet.status}\t${fleet.title}`)
        : ["(no fleets)"];
      writeOut(out, data, parsed.json, lines.join("\n"));
      return 0;
    }

    throw new Error(`Unsupported command group: ${group}`);
  } catch (error) {
    errOut(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
