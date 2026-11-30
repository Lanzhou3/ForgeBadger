import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import express from "express";

import { loadEnv } from "../src/config/env.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { createAuthRouter } from "../src/routes/auth.js";

const secret = "0123456789abcdef0123456789abcdef";
const masterKey = "abcdef0123456789abcdef0123456789".repeat(2);

function createTestDb(stateDir: string): Database.Database {
  const db = new Database(path.join(stateDir, "test.db"));
  db.pragma("foreign_keys = ON");
  const drizzleDb = drizzle(db);
  const migrationsFolder = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/db/migrations",
  );
  migrate(drizzleDb, { migrationsFolder });
  return db;
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

describe("local single-user bootstrap (P0-4)", () => {
  const cleanupDirs: string[] = [];
  let db: Database.Database;
  let stateDir: string;

  beforeEach(() => {
    stateDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-local-auth-")));
    cleanupDirs.push(stateDir);
    db = createTestDb(stateDir);
  });

  afterEach(() => {
    db.close();
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses FORGEBADGER_LOCAL_SINGLE_USER when host is non-loopback or trustProxy is enabled", () => {
    assert.throws(
      () =>
        loadEnv({
          FORGEBADGER_STATE_DIR: stateDir,
          FORGEBADGER_MASTER_KEY: masterKey,
          FORGEBADGER_JWT_SECRET: secret,
          FORGEBADGER_HOST: "0.0.0.0",
          FORGEBADGER_LOCAL_SINGLE_USER: "true",
        }),
      /loopback/i,
    );

    assert.throws(
      () =>
        loadEnv({
          FORGEBADGER_STATE_DIR: stateDir,
          FORGEBADGER_MASTER_KEY: masterKey,
          FORGEBADGER_JWT_SECRET: secret,
          FORGEBADGER_HOST: "127.0.0.1",
          FORGEBADGER_TRUST_PROXY: "true",
          FORGEBADGER_LOCAL_SINGLE_USER: "true",
        }),
      /FORGEBADGER_TRUST_PROXY/i,
    );

    const okEnv = loadEnv({
      FORGEBADGER_STATE_DIR: stateDir,
      FORGEBADGER_MASTER_KEY: masterKey,
      FORGEBADGER_JWT_SECRET: secret,
      FORGEBADGER_HOST: "127.0.0.1",
      FORGEBADGER_LOCAL_SINGLE_USER: "true",
    });
    assert.equal(okEnv.FORGEBADGER_LOCAL_SINGLE_USER, true);
  });

  it("only advertises bootstrap to the configured console or a direct local CLI", async () => {
    const app = express();
    const localWebOrigin = "http://[::1]:19333";
    app.use("/auth", createAuthRouter(new UserRepository(db), secret, { db, localSingleUser: true, localWebOrigin }));
    const server = http.createServer(app);
    const baseUrl = await listen(server);
    try {
      const status = async (headers: Record<string, string>) => {
        const res = await fetch(baseUrl + "/auth/bootstrap-status", { headers });
        return (await res.json()).data.localSingleUser;
      };
      assert.equal(await status({ Origin: localWebOrigin }), true);
      assert.equal(await status({}), true);
      assert.equal(await status({ Origin: "http://[::1]:19334" }), false);
      assert.equal(await status({ Origin: "null" }), false);
      assert.equal(await status({ "Sec-Fetch-Site": "cross-site" }), false);
      const wrongHostStatus = await new Promise<number | undefined>((resolve, reject) => {
        const req = http.request(baseUrl + "/auth/local-bootstrap", {
          method: "POST", headers: { Host: "example.invalid" }
        }, (res) => { res.resume(); resolve(res.statusCode); });
        req.on("error", reject);
        req.end();
      });
      assert.equal(wrongHostStatus, 403);
      assert.equal(new UserRepository(db).count(), 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("concurrent first local sign-ins share a single admin", async () => {
    const users = new UserRepository(db);
    const app = express();
    app.use("/auth", createAuthRouter(users, secret, { db, localSingleUser: true }));
    const server = http.createServer(app);
    const baseUrl = await listen(server);
    try {
      const responses = await Promise.all([1, 2].map(() => fetch(baseUrl + "/auth/local-bootstrap", {
        method: "POST", signal: AbortSignal.timeout(5000)
      })));
      const payloads = await Promise.all(responses.map(res => res.json()));
      assert.deepEqual(responses.map(res => res.status), [200, 200]);
      assert.deepEqual(payloads.map(result => result.data.bootstrapped).sort(), [false, true]);
      assert.equal(payloads[0].data.user.id, payloads[1].data.user.id);
      assert.equal(users.count(), 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("racing registration and local sign-in establish only one admin", async () => {
    const users = new UserRepository(db);
    const app = express();
    app.use(express.json());
    app.use("/auth", createAuthRouter(users, secret, { db, localSingleUser: true }));
    const server = http.createServer(app);
    const baseUrl = await listen(server);
    try {
      const [boot, registration] = await Promise.all([
        fetch(baseUrl + "/auth/local-bootstrap", { method: "POST" }),
        fetch(baseUrl + "/auth/register", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "owner@example.org", password: "test-password" }) })
      ]);
      assert.equal(boot.status, 200);
      assert.equal(registration.status, 201);
      assert.equal(users.list().filter(user => user.role === "admin").length, 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("is disabled by default and returns 403", async () => {
    const app = express();
    app.locals.jwtSecret = secret;
    app.use(express.json());
    app.use("/api/v1/auth", createAuthRouter(new UserRepository(db), secret, { db }));
    const server = http.createServer(app);
    const baseUrl = await listen(server);
    try {
      const statusRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap-status`);
      const statusBody = (await statusRes.json()) as any;
      assert.equal(statusBody.data.localSingleUser, false);

      const bootRes = await fetch(`${baseUrl}/api/v1/auth/local-bootstrap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(bootRes.status, 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("bootstraps single owner on loopback, blocks proxied requests, and blocks multi-user DBs", async () => {
    const users = new UserRepository(db);
    const app = express();
    app.locals.jwtSecret = secret;
    app.locals.db = db;
    app.set("trust proxy", "loopback");
    app.use(express.json());
    app.use(
      "/api/v1/auth",
      createAuthRouter(users, secret, { db, localSingleUser: true }),
    );
    const server = http.createServer(app);
    const baseUrl = await listen(server);

    try {
      // Proxied request (X-Forwarded-For with trust proxy) must be rejected.
      const proxiedStatus = await fetch(`${baseUrl}/api/v1/auth/bootstrap-status`, {
        headers: { "X-Forwarded-For": "203.0.113.10" },
      });
      assert.equal(((await proxiedStatus.json()) as any).data.localSingleUser, false);

      const proxiedBoot = await fetch(`${baseUrl}/api/v1/auth/local-bootstrap`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10" },
        body: "{}",
      });
      assert.equal(proxiedBoot.status, 403);

      // Direct loopback bootstrap creates sole admin user and signs in.
      const firstStatus = await fetch(`${baseUrl}/api/v1/auth/bootstrap-status`);
      assert.equal(((await firstStatus.json()) as any).data.localSingleUser, true);

      const firstBoot = await fetch(`${baseUrl}/api/v1/auth/local-bootstrap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(firstBoot.status, 200);
      const firstBody = (await firstBoot.json()) as any;
      assert.equal(firstBody.data.bootstrapped, true);
      assert.equal(firstBody.data.user.role, "admin");
      assert.ok(firstBody.data.token);

      // Token works against /me.
      const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${firstBody.data.token}` },
      });
      assert.equal(meRes.status, 200);

      // Second bootstrap reuses sole user without creating another user.
      const secondBoot = await fetch(`${baseUrl}/api/v1/auth/local-bootstrap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(secondBoot.status, 200);
      assert.equal(((await secondBoot.json()) as any).data.bootstrapped, false);
      assert.equal(users.count(), 1);

      // Multi-user DB refuses local bootstrap.
      users.create("second@example.com", "hash");
      const multiStatus = await fetch(`${baseUrl}/api/v1/auth/bootstrap-status`);
      assert.equal(((await multiStatus.json()) as any).data.localSingleUser, false);

      const multiBoot = await fetch(`${baseUrl}/api/v1/auth/local-bootstrap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(multiBoot.status, 409);
      assert.equal(((await multiBoot.json()) as any).details.code, "LOCAL_SINGLE_USER_MULTI_TENANT_CONFLICT");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
