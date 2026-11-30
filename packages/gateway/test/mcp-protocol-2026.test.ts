import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { McpTokenRepository } from "../src/db/repositories/mcp-token-repository.js";
import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { InMemoryApiKeyStore } from "../src/secrets/api-key-store.js";
import { createServer } from "../src/server.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";
import type { InMemorySessionManager } from "../src/services/session-manager.js";
import { RuntimeAuthorizationInvalidator } from "../src/services/runtime-authorization-invalidation.js";

const jwtSecret = "0123456789abcdef0123456789abcdef";
const masterKey = "0123456789abcdef0123456789abcdef";
process.env.FORGEBADGER_JWT_SECRET = jwtSecret;
process.env.FORGEBADGER_MASTER_KEY = "abcdef0123456789abcdef0123456789";

const MODERN = "2026-07-28";
const meta = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientInfo": { name: "modern-test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {} };

/** A 2026-07-28 request: no initialize, protocol facts in _meta and the routing headers. */
async function modernRpc(port: number, token: string, method: string, params: Record<string, unknown> = {}, name?: string) {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`,
      "mcp-protocol-version": MODERN, "mcp-method": method, ...(name ? { "mcp-name": name } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }) });
  const text = await res.text();
  const data = text.split("\n").find(line => line.startsWith("data:"));
  return { status: res.status, body: JSON.parse(data ? data.slice(5) : text) as Record<string, any>, text };
}

describe("mcp endpoint, 2026-07-28 stateless revision", () => {
  let db: Database;
  let server: Server;
  let port: number;
  let token: string;

  before(async () => {
    db = new Database(":memory:");
    migrate(drizzle(db), { migrationsFolder: path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/db/migrations") });
    const userId = new UserRepository(db).create("modern@example.com", "hash", { role: "admin" }).id;
    token = new McpTokenRepository(db).create({ userId, name: "reader", scopes: ["read"] }).token;
    new ProjectRepository(db, userId).create({ name: "modern-demo", path: `/tmp/modern-demo-${randomUUID()}`, aiTool: "claude" });
    const app = createServer({ db, jwtSecret, masterKey, sessionManager: {} as InMemorySessionManager,
      apiKeyStore: new InMemoryApiKeyStore({ masterKey }), eventBus: new ForgeBadgerEventBus(), appVersion: "0.0.0-test",
      runtimeAuthorizationInvalidator: new RuntimeAuthorizationInvalidator(), mcpEnabled: true });
    await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", () => { port = (server.address() as { port: number }).port; resolve(); }); });
  });

  after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  });

  it("allows the protocol routing headers in browser preflight", async () => {
    const headers = ["authorization", "content-type", "mcp-protocol-version", "mcp-method", "mcp-name"];
    const origin = "https://localhost:8443";
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": headers.join(", ") }
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
    const allowed = res.headers.get("access-control-allow-headers")?.toLowerCase().split(/,\s*/);
    for (const name of headers) assert.ok(allowed?.includes(name), name);
  });

  it("answers server/discover with the modern revision and the tools capability", async () => {
    const res = await modernRpc(port, token, "server/discover");
    assert.equal(res.status, 200, res.text);
    assert.ok(res.body.result, res.text);
    assert.ok(JSON.stringify(res.body.result).includes(MODERN), res.text);
    assert.ok(JSON.stringify(res.body.result).includes('"tools"'), res.text);
  });

  it("lists and calls tools without an initialize handshake", async () => {
    const list = await modernRpc(port, token, "tools/list");
    assert.equal(list.status, 200, list.text);
    // Modern-only result fields: this went through the 2026-07-28 leg, not the legacy fallback.
    assert.equal(list.body.result?.resultType, "complete", list.text);
    assert.equal(list.body.result?._meta?.["io.modelcontextprotocol/serverInfo"]?.name, "forgebadger-gateway", list.text);
    const names = (list.body.result?.tools ?? []).map((tool: { name: string }) => tool.name);
    assert.ok(names.includes("list_projects"), list.text);
    const call = await modernRpc(port, token, "tools/call", { name: "list_projects", arguments: {} }, "list_projects");
    assert.equal(call.status, 200, call.text);
    assert.notEqual(call.body.result?.isError, true, call.text);
    assert.match(JSON.stringify(call.body.result), /modern-demo/);
  });

  it("still requires the bearer token", async () => {
    const res = await modernRpc(port, "fbmcp_deadbeef", "tools/list");
    assert.equal(res.status, 401);
  });
});
