import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runOpsCommand } from "../src/commands/ops.js";
import { loadOrCreateRuntimeConfig } from "../src/runtime/config.js";

function createMockFetch(
  routes: Record<string, { status?: number; body: unknown }>,
  calls: Array<{ method: string; url: string; auth?: string | null; body?: unknown }>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    let parsedBody: unknown;
    if (typeof init?.body === "string") {
      parsedBody = JSON.parse(init.body);
    }
    calls.push({
      method,
      url,
      auth: headers.get("authorization"),
      ...(parsedBody !== undefined ? { body: parsedBody } : {}),
    });

    const pathname = new URL(url).pathname;
    const hit = routes[`${method} ${pathname}`];
    if (!hit) {
      return new Response(JSON.stringify({ code: 1, message: `No mock for ${method} ${pathname}` }), {
        status: 404,
      });
    }
    return new Response(JSON.stringify(hit.body), {
      status: hit.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

describe("operational CLI commands (P1-3)", () => {
  it("bootstraps loopback token automatically and outputs --json for session, worktree, checkpoint, attention, and fleet", async () => {
    const calls: Array<{ method: string; url: string; auth?: string | null; body?: unknown }> = [];
    const fetchImpl = createMockFetch(
      {
        "POST /api/v1/auth/local-bootstrap": {
          body: { code: 0, data: { token: "loopback-jwt" } },
        },
        "GET /api/v1/sessions": {
          body: {
            code: 0,
            data: {
              sessions: [
                {
                  id: "s1",
                  name: "Demo",
                  aiTool: "claude",
                  status: "running",
                  workspaceBranch: "forgebadger/session-s1",
                },
              ],
            },
          },
        },
        "POST /api/v1/sessions/s1/worktree/merge": {
          body: {
            code: 0,
            data: { merge: { branch: "forgebadger/session-s1", targetBranch: "main", commit: "abcdef1234" } },
          },
        },
        "POST /api/v1/sessions/s1/checkpoints/2/restore": {
          body: {
            code: 0,
            data: {
              restored: { seq: 2, commit: "11112222" },
              backupCheckpoint: { seq: 3, commit: "33334444" },
            },
          },
        },
        "GET /api/v1/attention/inbox": {
          body: {
            code: 0,
            data: { items: [{ itemKey: "approval:a1", category: "copilot_approval", title: "Approve write" }] },
          },
        },
        "GET /api/v1/fleets": {
          body: {
            code: 0,
            data: { fleets: [{ id: "f1", title: "Core Fleet", status: "active" }] },
          },
        },
      },
      calls,
    );

    const outChunks: string[] = [];
    const errChunks: string[] = [];
    const deps = {
      fetchImpl,
      stdout: (s: string) => outChunks.push(s),
      stderr: (s: string) => errChunks.push(s),
      env: {},
    };

    assert.equal(await runOpsCommand("session", ["list", "--json", "--gateway-url", "http://127.0.0.1:18332"], deps), 0);
    const parsedSessionList = JSON.parse(outChunks.pop()!) as { sessions: Array<{ id: string }> };
    assert.equal(parsedSessionList.sessions[0]?.id, "s1");

    assert.equal(
      await runOpsCommand("worktree", ["merge", "s1", "--message", "ship it", "--gateway-url", "http://127.0.0.1:18332"], deps),
      0,
    );
    assert.match(outChunks.pop()!, /Merged forgebadger\/session-s1 -> main/);

    assert.equal(
      await runOpsCommand("checkpoint", ["restore", "s1", "2", "--gateway-url", "http://127.0.0.1:18332"], deps),
      0,
    );
    assert.match(outChunks.pop()!, /Restored checkpoint #2 \(backup #3\)/);

    assert.equal(await runOpsCommand("attention", ["--all", "--gateway-url", "http://127.0.0.1:18332"], deps), 0);
    assert.equal(outChunks.pop(), "[copilot_approval] Approve write (approval:a1)\n");
    assert.equal(new URL(calls.at(-1)!.url).search, "?includeSnoozed=true");

    assert.equal(await runOpsCommand("fleet", ["list", "--gateway-url", "http://127.0.0.1:18332"], deps), 0);
    assert.equal(outChunks.pop(), "f1\tactive\tCore Fleet\n");

    assert.equal(errChunks.length, 0);
    assert.equal(calls.some((c) => c.auth === "Bearer loopback-jwt"), true);
  });

  it("refuses non-loopback gateway URLs without --token / FORGEBADGER_TOKEN", async () => {
    const errChunks: string[] = [];
    const exitCode = await runOpsCommand("session", ["list", "--gateway-url", "https://hub.example.com"], {
      stderr: (s) => errChunks.push(s),
      stdout: () => {},
      env: {},
    });
    assert.equal(exitCode, 1);
    assert.match(errChunks.join(""), /FORGEBADGER_TOKEN/);
  });

  it("refuses remote plaintext before sending a bearer token", async () => {
    const calls: Array<{ method: string; url: string }> = [];
    const errors: string[] = [];
    const result = await runOpsCommand("session", ["list", "--gateway-url", "http://team.example.com"], {
      env: { FORGEBADGER_TOKEN: "fixture-token" },
      fetchImpl: createMockFetch({}, calls),
      stderr: (chunk) => errors.push(chunk),
    });
    assert.equal(result, 1);
    assert.equal(calls.length, 0);
    assert.match(errors.join(""), /HTTPS/i);
  });

  it("fails on invalid selected runtime config without contacting another instance", async (t) => {
    const stateDir = await mkdtemp(join(tmpdir(), "fb-ops-"));
    t.after(() => rm(stateDir, { recursive: true, force: true }));
    await writeFile(join(stateDir, "config.json"), "invalid");
    const calls: Array<{ method: string; url: string }> = [];
    const errors: string[] = [];
    const result = await runOpsCommand("session", ["stop", "s1"], {
      env: { FORGEBADGER_STATE_DIR: stateDir },
      fetchImpl: createMockFetch({}, calls),
      stderr: (chunk) => errors.push(chunk),
    });
    assert.equal(result, 1);
    assert.equal(calls.length, 0);
    assert.match(errors.join(""), /Invalid ForgeBadger runtime config JSON/);
  });

  it("contacts configured IPv6 loopback and wildcard bind hosts through a usable loopback URL", async (t) => {
    const stateDir = await mkdtemp(join(tmpdir(), "fb-ops-"));
    t.after(() => rm(stateDir, { recursive: true, force: true }));
    await loadOrCreateRuntimeConfig({ stateDir, env: {} });
    for (const [bindHost, urlHost] of [["::1", "[::1]"], ["::", "127.0.0.1"], ["0.0.0.0", "127.0.0.1"]]) {
      const calls: Array<{ method: string; url: string }> = [];
      const result = await runOpsCommand("session", ["list"], {
        env: { FORGEBADGER_STATE_DIR: stateDir, FORGEBADGER_HOST: bindHost, FORGEBADGER_PORT: "19001", FORGEBADGER_TOKEN: "fixture-token" },
        fetchImpl: createMockFetch({ "GET /api/v1/sessions": { body: { code: 0, data: { sessions: [] } } } }, calls),
        stdout: () => {},
        stderr: () => {},
      });
      assert.equal(result, 0, bindHost);
      assert.equal(calls[0]?.url, `http://${urlHost}:19001/api/v1/sessions`);
    }
  });

  it("supports FORGEBADGER_TOKEN and session create / stop / diff + worktree push / cleanup + checkpoint create / list", async () => {
    const calls: Array<{ method: string; url: string; auth?: string | null; body?: unknown }> = [];
    const fetchImpl = createMockFetch(
      {
        "POST /api/v1/sessions": {
          status: 201,
          body: {
            code: 0,
            data: { session: { id: "s2", aiTool: "codex", status: "running", workingDir: "/tmp/wt" } },
          },
        },
        "POST /api/v1/sessions/s2/stop": {
          body: { code: 0, data: { session: { id: "s2", status: "stopped" } } },
        },
        "GET /api/v1/sessions/s2/git/changes": {
          body: { code: 0, data: { git: { changed: [{ status: "M ", path: "src/index.ts" }] } } },
        },
        "POST /api/v1/sessions/s2/worktree/push": {
          body: {
            code: 0,
            data: { push: { branch: "forgebadger/session-s2", remote: "origin", commit: "9999aaaa", compareUrl: "https://github.com/a/b/compare/main...x" } },
          },
        },
        "POST /api/v1/sessions/s2/worktree/cleanup": {
          body: { code: 0, data: { removed: true, branch: "forgebadger/session-s2" } },
        },
        "POST /api/v1/sessions/s2/checkpoints": {
          status: 201,
          body: { code: 0, data: { checkpoint: { seq: 1, commit: "aaaabbbb" }, created: true } },
        },
        "GET /api/v1/sessions/s2/checkpoints": {
          body: { code: 0, data: { checkpoints: [{ seq: 1, commit: "aaaabbbb", label: "before refactor" }] } },
        },
      },
      calls,
    );

    const out: string[] = [];
    const deps = {
      fetchImpl,
      stdout: (s: string) => out.push(s),
      stderr: () => {},
      env: {
        FORGEBADGER_GATEWAY_URL: "https://team.example.com",
        FORGEBADGER_TOKEN: "explicit-jwt",
      },
    };

    assert.equal(await runOpsCommand("session", ["create", "--project", "p1", "--tool", "codex", "--worktree", "--setup"], deps), 0);
    assert.equal(await runOpsCommand("session", ["diff", "s2"], deps), 0);
    assert.equal(await runOpsCommand("checkpoint", ["create", "s2", "--label", "before refactor"], deps), 0);
    assert.equal(await runOpsCommand("checkpoint", ["list", "s2"], deps), 0);
    assert.equal(await runOpsCommand("worktree", ["push", "s2"], deps), 0);
    assert.equal(await runOpsCommand("session", ["stop", "s2"], deps), 0);
    assert.equal(await runOpsCommand("worktree", ["cleanup", "s2", "--force"], deps), 0);

    assert.equal(calls.every((c) => c.auth === "Bearer explicit-jwt"), true);
    assert.match(out.join("\n"), /before refactor/);
    assert.match(out.join("\n"), /PR: https:\/\/github\.com\/a\/b\/compare/);
  });
});
