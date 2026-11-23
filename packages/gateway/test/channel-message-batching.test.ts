import assert from "node:assert/strict";
import { it } from "node:test";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import Sqlite from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { TelegramChannelRepository } from "../src/db/repositories/telegram-channel-repository.js";
import { TelegramIntegrationRepository } from "../src/db/repositories/telegram-integration-repository.js";
import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { FeishuTypingRepository } from "../src/db/repositories/feishu-typing-repository.js";
import { ChannelIdentityService, type TrustedChannelPeer } from "../src/services/channels/channel-identity-service.js";
import { NativeChannelInbox, MAX_CHANNEL_BATCH } from "../src/services/channels/native-channel-inbox.js";
import { NativeChannelDelivery } from "../src/services/channels/native-channel-delivery.js";
import { CopilotRunLedger } from "../src/services/agent/run-ledger.js";

function fixture() {
  const db = new Sqlite(":memory:");
  migrate(drizzle(db), { migrationsFolder: fileURLToPath(new URL("../src/db/migrations", import.meta.url)) });
  const user = new UserRepository(db).create("channel-batch@test.dev", "fixture");
  const key = randomBytes(32).toString("hex");
  const account = new TelegramChannelRepository(db, user.id, key).upsertAccount({ botToken: "tg-token", botUsername: "fb_bot", enabled: true });
  const config = new TelegramIntegrationRepository(db, user.id);
  config.upsertConfig({ enabled: true, emergencyDisabled: false });
  const project = new ProjectRepository(db, user.id).create({ name: "p", path: "/private/tmp/tg-batch-project", aiTool: "claude" });
  const service = new ChannelIdentityService(db, user.id, key);
  const peer: TrustedChannelPeer = { channel: "telegram", accountId: account.id, accountRevision: account.configRevision, externalUserId: "123", chatId: "123", chatType: "p2p" };
  const claimed = service.claimPairing(service.createPairing({ channel: "telegram", accountId: account.id }).token, peer);
  const identity = service.confirmPairing(claimed.id, { revision: claimed.revision, externalUserId: "123", chatId: "123" });
  service.createRoute({ identityId: identity.id, projectId: project.id });
  config.upsertConfig({ allowedChatIds: ["123", "-1001"] });
  const inbox = new NativeChannelInbox(db, user.id, key);
  let event = 0;
  const say = (text: string, from: TrustedChannelPeer = peer) => {
    event += 1;
    return inbox.receive(from, { eventId: `e${event}`, messageId: `m${event}`, text }).id;
  };
  const ledger = new CopilotRunLedger(db, user.id);
  const status = (id: string) => (db.prepare("SELECT status, run_id FROM channel_messages WHERE id=?").get(id) as { status: string; run_id: string | null });
  return { db, user, key, peer, inbox, say, ledger, status };
}

it("adopts consecutive messages of one chat as one run with one reply target", () => {
  const f = fixture();
  try {
    const ids = [f.say("one"), f.say("two"), f.say("three")];

    const adopted = f.inbox.adoptNext();

    assert.equal(adopted.status, "adopted");
    if (adopted.status !== "adopted") return;
    assert.equal(adopted.messageId, ids[2]);
    assert.deepEqual(ids.map(id => f.status(id).status), ["merged", "merged", "adopted"]);
    assert.deepEqual(ids.map(id => f.status(id).run_id), [null, null, adopted.runId]);
    const run = f.ledger.get(adopted.runId)!;
    assert.deepEqual(f.ledger.log.listMessages(run.conversation_id).map(message => message.content), ["one", "two", "three"]);
    assert.equal(f.inbox.adoptNext().status, "idle");
  } finally { f.db.close(); }
});

it("delivers the reply once, on the adopted message", () => {
  const f = fixture();
  try {
    f.say("one");
    f.say("two");
    const adopted = f.inbox.adoptNext();
    if (adopted.status !== "adopted") throw new Error("adoption failed");
    f.db.prepare("UPDATE copilot_runs SET status='completed' WHERE id=?").run(adopted.runId);

    new NativeChannelDelivery(f.db, f.user.id, f.key, async () => ({ status: "delivered" })).project();

    const deliveries = f.db.prepare("SELECT inbox_id FROM channel_deliveries").all() as Array<{ inbox_id: string }>;
    assert.deepEqual(deliveries.map(row => row.inbox_id), [adopted.messageId]);
  } finally { f.db.close(); }
});

it("never merges messages from another chat and keeps a single message unchanged", () => {
  const f = fixture();
  try {
    const group = { ...f.peer, chatType: "group" as const, mentionedBot: true as const, chatId: "-1001" };
    const privateId = f.say("private");
    const groupId = f.say("group", group);

    const first = f.inbox.adoptNext();
    const second = f.inbox.adoptNext();

    if (first.status !== "adopted" || second.status !== "adopted") throw new Error("adoption failed");
    assert.deepEqual([first.messageId, second.messageId], [privateId, groupId]);
    assert.notEqual(first.runId, second.runId);
    const input = JSON.parse(f.ledger.get(first.runId)!.input_json) as { userText: string; skipUserMessage?: boolean };
    assert.equal(input.userText, "private");
    assert.notEqual(input.skipUserMessage, true);
  } finally { f.db.close(); }
});

it("caps one batch", () => {
  const f = fixture();
  try {
    const ids = Array.from({ length: MAX_CHANNEL_BATCH + 2 }, (_, index) => f.say(`m${index}`));
    const first = f.inbox.adoptNext();
    if (first.status !== "adopted") throw new Error("adoption failed");
    assert.equal(first.messageId, ids[MAX_CHANNEL_BATCH - 1]);
    assert.equal(f.status(ids[MAX_CHANNEL_BATCH]!).status, "pending");
  } finally { f.db.close(); }
});

it("keeps the typing indicator only on the message that carries the reply", () => {
  const f = fixture();
  try {
    const mergedId = f.say("one");
    f.say("two");
    const adopted = f.inbox.adoptNext();
    if (adopted.status !== "adopted") throw new Error("adoption failed");
    const typing = new FeishuTypingRepository(f.db, f.user.id);
    const job = (inboxId: string) => ({ inbox_id: inboxId, created_at: Date.now() }) as Parameters<FeishuTypingRepository["ended"]>[0];
    assert.equal(typing.ended(job(mergedId)), true);
    assert.equal(typing.ended(job(adopted.messageId)), false);
  } finally { f.db.close(); }
});
