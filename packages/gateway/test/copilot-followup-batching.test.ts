import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { CopilotRunLedger } from "../src/services/agent/run-ledger.js";
import { CopilotFollowups, MAX_FOLLOWUP_BATCH } from "../src/services/agent/followups.js";
import { listRunTrace } from "../src/services/agent/run-trace.js";

function fixture() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  migrate(drizzle(db), { migrationsFolder: fileURLToPath(new URL("../src/db/migrations", import.meta.url)) });
  const userId = new UserRepository(db).create("batching@test.dev", "hash").id;
  const ledger = new CopilotRunLedger(db, userId);
  const queue = new CopilotFollowups(db, userId);
  const conversationId = ledger.log.createConversation().id;
  const busy = ledger.admit({ userId, conversationId, userText: "first" }, 2);
  let key = 0;
  const send = (userText: string, extra: Record<string, unknown> = {}) =>
    queue.enqueue({ userId, conversationId, userText, clientRequestId: `k${key++}`, ...extra });
  const messages = () => ledger.log.listMessages(conversationId).map(message => message.content);
  return { db, userId, ledger, queue, conversationId, busy, send, messages };
}

it("merges consecutive queued messages into one run and keeps each user message", () => {
  const f = fixture();
  try {
    const rows = [f.send("one"), f.send("two"), f.send("three")];
    f.ledger.cancel(f.busy);

    const admitted = f.queue.promote();

    assert.equal(admitted.length, 1);
    assert.deepEqual(f.messages(), ["first", "one", "two", "three"]);
    for (const row of rows) {
      const stored = f.queue.get(row.id)!;
      assert.equal(stored.status, "started");
      assert.equal(stored.run_id, admitted[0]);
    }
    const promoted = listRunTrace(f.db, f.userId, admitted[0]!).find(event => event.event === "followup_promoted")!;
    assert.equal((JSON.parse(promoted.detail_json!) as { batchSize: number }).batchSize, 3);
    assert.deepEqual(f.queue.promote(), []);
  } finally { f.db.close(); }
});

it("runs a slash command on its own batch", () => {
  const f = fixture();
  try {
    f.send("before");
    f.send("/help");
    f.send("after");
    f.ledger.cancel(f.busy);

    const first = f.queue.promote();
    assert.equal(first.length, 1);
    assert.deepEqual(f.messages(), ["first", "before"]);
    f.ledger.cancel(first[0]!);
    const second = f.queue.promote();
    assert.deepEqual(f.messages(), ["first", "before", "/help"]);
    f.ledger.cancel(second[0]!);
    f.queue.promote();
    assert.deepEqual(f.messages(), ["first", "before", "/help", "after"]);
  } finally { f.db.close(); }
});

it("does not merge messages that ask for different models or modes", () => {
  const f = fixture();
  try {
    f.send("default model");
    f.send("plan please", { mode: "plan" });
    f.ledger.cancel(f.busy);

    const first = f.queue.promote();
    assert.deepEqual(f.messages(), ["first", "default model"]);
    f.ledger.cancel(first[0]!);
    f.queue.promote();
    assert.deepEqual(f.messages(), ["first", "default model", "plan please"]);
  } finally { f.db.close(); }
});

it("merges a full queue but splits batches past the message size limit", () => {
  const f = fixture();
  try {
    for (let index = 0; index < MAX_FOLLOWUP_BATCH; index += 1) f.send(`m${index}`);
    f.ledger.cancel(f.busy);
    const first = f.queue.promote();
    assert.equal(f.messages().length, 1 + MAX_FOLLOWUP_BATCH);
    f.ledger.cancel(first[0]!);

    f.send("x".repeat(20 * 1024));
    f.send("y".repeat(20 * 1024));
    const second = f.queue.promote();
    assert.equal(f.messages().at(-1), "x".repeat(20 * 1024));
    f.ledger.cancel(second[0]!);
    f.queue.promote();
    assert.equal(f.messages().at(-1), "y".repeat(20 * 1024));
  } finally { f.db.close(); }
});

it("keeps a single queued message exactly as before", () => {
  const f = fixture();
  try {
    f.send("only one");
    f.ledger.cancel(f.busy);
    const [runId] = f.queue.promote();
    const run = f.ledger.get(runId!)!;
    const input = JSON.parse(run.input_json) as { userText: string; skipUserMessage?: boolean };
    assert.equal(input.userText, "only one");
    assert.notEqual(input.skipUserMessage, true);
  } finally { f.db.close(); }
});
