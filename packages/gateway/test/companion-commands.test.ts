import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { it } from 'node:test';
import Sqlite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';

import { UserRepository } from '../src/db/repositories/user-repository.js';
import { CompanionCommandRepository } from '../src/db/repositories/companion-command-repository.js';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { CompanionService } from '../src/services/companion/companion-service.js';
import { CompanionCommandService, companionPayloadDigest } from '../src/services/companion/command-service.js';
import { generateCompanionIdentity } from '../src/services/companion/keys.js';
import { CopilotConversationLog } from '../src/services/agent/conversation-log.js';
import { ForgeBadgerEventBus } from '../src/services/event-bus.js';
import type { InMemorySessionManager } from '../src/services/session-manager.js';

const migrationsFolder = fileURLToPath(new URL('../src/db/migrations', import.meta.url));
const masterKey = randomBytes(32).toString('hex');

function fixture() {
  const db = new Sqlite(':memory:');
  migrate(drizzle(db), { migrationsFolder });
  const users = new UserRepository(db);
  const admin = users.create('command-admin@test.dev', 'fixture', { role: 'admin' });
  const owner = users.create('command-owner@test.dev', 'fixture');
  const other = users.create('command-other@test.dev', 'fixture');
  const companion = new CompanionService(db, masterKey, true);
  companion.configureHost(admin.id, { enabled: true, relayUrl: 'wss://relay.example.test', expectedRevision: 1 });
  const now = Date.now();
  db.prepare('INSERT INTO projects(id,user_id,name,path,ai_tool,status,is_imported,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('command-project', owner.id, 'Command project', '/private/tmp/command-project', '', 'active', 0, now, now);
  const issued = companion.createPairing(owner.id, {
    projectIds: ['command-project'],
    capabilities: ['status.read', 'approvals.decide', 'runs.stop']
  });
  const identity = generateCompanionIdentity();
  const claimed = companion.claimPairing({
    pairingId: issued.qr.pairingId, secret: issued.qr.secret, deviceName: 'Command phone',
    signingPublicKey: identity.signingPublicKey, encryptionPublicKey: identity.encryptionPublicKey,
    claimNonce: randomBytes(32).toString('base64url')
  });
  const { device } = companion.confirmPairing(owner.id, issued.pairing.id, {
    revision: claimed.pairing.revision, sas: claimed.sas
  });
  const eventBus = new ForgeBadgerEventBus();
  const commands = new CompanionCommandService(db, masterKey, {
    db, masterKey, eventBus, sessionManager: {} as InMemorySessionManager
  });
  const conversation = new CopilotConversationLog(db, owner.id).createConversation('Command conversation');
  return { db, admin, owner, other, companion, commands, conversation, device };
}

function command(f: ReturnType<typeof fixture>, type: string, payload: unknown, commandId = randomUUID()) {
  return {
    protocolVersion: 1,
    hostId: f.companion.getHostStatus().host!.hostId,
    deviceId: f.device.id,
    commandId,
    authorityRevision: 1,
    type,
    createdAt: Date.now() - 1000,
    expiresAt: Date.now() + 60_000,
    payloadDigest: companionPayloadDigest(payload),
    payload
  };
}

function scopedRun(f: ReturnType<typeof fixture>, projectId = 'command-project') {
  const log = new CopilotConversationLog(f.db, f.owner.id);
  const run = log.createRun(f.conversation.id, {});
  f.db.prepare('UPDATE copilot_runs SET input_json=? WHERE id=?').run(JSON.stringify({ projectId }), run.id);
  return { log, run };
}

it('stops a run exactly once and rejects conflicting command-id reuse', async () => {
  const f = fixture();
  try {
    const { log, run } = scopedRun(f);
    const id = randomUUID();
    const first = await f.commands.execute(command(f, 'run.stop', { runId: run.id }, id));
    const second = await f.commands.execute(command(f, 'run.stop', { runId: run.id }, id));
    assert.equal(first.status, 'succeeded', first.errorCode ?? undefined);
    assert.equal(second.status, 'succeeded');
    assert.equal(second.updatedAt, first.updatedAt);
    assert.equal(log.getRun(run.id)?.status, 'cancelled');
    await assert.rejects(() => f.commands.execute(command(f, 'run.stop', { runId: randomUUID() }, id)), /COMPANION_COMMAND_CONFLICT/);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM companion_commands').get().n, 1);
  } finally { f.db.close(); }
});

it('refuses run-stop outside paired projects and retired goal.* command types', async () => {
  const f = fixture();
  try {
    const { log, run } = scopedRun(f, 'other-project');
    const outOfScope = await f.commands.execute(command(f, 'run.stop', { runId: run.id }));
    assert.equal(outOfScope.status, 'failed');
    assert.equal(outOfScope.errorCode, 'COMPANION_AUTHORITY_REJECTED');
    assert.notEqual(log.getRun(run.id)?.status, 'cancelled');
    const goalId = randomUUID();
    for (const type of ['goal.create', 'goal.answer', 'goal.pause', 'goal.resume', 'goal.cancel']) {
      await assert.rejects(() => f.commands.execute(command(f, type, { goalId })));
    }
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM companion_commands').get().n, 1);
  } finally { f.db.close(); }
});

it('requires exact approval scope and input digest before recording a decision', async () => {
  const f = fixture();
  try {
    const log = new CopilotConversationLog(f.db, f.owner.id);
    const run = log.createRun(f.conversation.id, {});
    log.updateRun(run.id, { status: 'awaiting_approval' });
    f.db.prepare('UPDATE copilot_runs SET input_json=? WHERE id=?').run(JSON.stringify({
      userId: f.owner.id, conversationId: f.conversation.id, projectId: 'command-project', source: 'user', userText: 'test'
    }), run.id);
    const inputJson = JSON.stringify({ path: 'note.txt', content: 'test' });
    const inputDigest = createHash('sha256').update(inputJson).digest('hex');
    const action = log.createPendingAction({ runId: run.id, tool: 'fleet_file_write', inputJson, inputDigest });
    const stepId = randomUUID();
    f.db.prepare(`INSERT INTO copilot_run_steps(id,user_id,run_id,ordinal,kind,status,tool_call_id,tool_name,input_json,input_digest,effect)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(stepId, f.owner.id, run.id, 1, 'tool', 'awaiting_approval', 'call-1', 'fleet_file_write', inputJson, inputDigest, 'write');
    f.db.prepare('UPDATE copilot_pending_actions SET step_id=?,tool_call_id=? WHERE id=?').run(stepId, 'call-1', action.id);
    const stale = await f.commands.execute(command(f, 'approval.decide', {
      runId: run.id, actionId: action.id, approved: true, inputDigest: randomBytes(32).toString('hex')
    }));
    assert.equal(stale.status, 'failed');
    assert.equal(stale.errorCode, 'COMPANION_APPROVAL_STALE');
    assert.equal(log.getPendingAction(action.id)?.status, 'pending');

    const decided = await f.commands.execute(command(f, 'approval.decide', {
      runId: run.id, actionId: action.id, approved: true, inputDigest
    }));
    assert.equal(decided.status, 'succeeded', decided.errorCode ?? undefined);
    assert.equal(log.getPendingAction(action.id)?.status, 'approved');

    const otherRun = log.createRun(f.conversation.id, {});
    otherRun && f.db.prepare('UPDATE copilot_runs SET input_json=? WHERE id=?').run(JSON.stringify({ projectId: 'other-project' }), otherRun.id);
    const otherAction = log.createPendingAction({ runId: otherRun.id, tool: 'fleet_file_write', inputJson, inputDigest });
    const outOfScope = await f.commands.execute(command(f, 'approval.decide', {
      runId: otherRun.id, actionId: otherAction.id, approved: false, inputDigest
    }));
    assert.equal(outOfScope.status, 'failed');
    assert.equal(outOfScope.errorCode, 'COMPANION_AUTHORITY_REJECTED');
  } finally { f.db.close(); }
});


it('reconciles proven effects during recovery without replaying uncertain commands', () => {
  const f = fixture();
  try {
    const log = new CopilotConversationLog(f.db, f.owner.id);
    const stoppedRun = log.createRun(f.conversation.id, {});
    log.updateRun(stoppedRun.id, { status: 'cancelled' });
    const liveRun = log.createRun(f.conversation.id, {});
    const repository = new CompanionCommandRepository(f.db, f.owner.id);
    const now = Date.now();
    const create = (type: string, payload: Record<string, string>, resultReference: string) => repository.create({
      id: randomUUID(), deviceId: f.device.id, type,
      payloadEncrypted: JSON.stringify(encryptSecret(JSON.stringify(payload), { key: masterKey })),
      payloadDigest: companionPayloadDigest(payload), authorityRevision: 1, resultReference, now
    });
    const proven = create('run.stop', { runId: stoppedRun.id }, stoppedRun.id);
    const uncertain = create('run.stop', { runId: liveRun.id }, liveRun.id);
    const retired = create('goal.pause', { goalId: randomUUID() }, randomUUID());

    f.commands.recoverCommands();
    assert.equal(repository.get(f.device.id, proven.id)?.status, 'succeeded');
    assert.equal(repository.get(f.device.id, uncertain.id)?.status, 'unknown');
    assert.equal(repository.get(f.device.id, retired.id)?.status, 'unknown');
    assert.notEqual(log.getRun(liveRun.id)?.status, 'cancelled');
  } finally { f.db.close(); }
});

import { setGoalCheckSandboxMode } from '../src/services/agent/command-sandbox.js';

it('keeps approving an unsandboxed goal check off the phone, in the snapshot and on the server', async () => {
  const f = fixture();
  setGoalCheckSandboxMode('on');
  try {
    const log = new CopilotConversationLog(f.db, f.owner.id);
    const run = log.createRun(f.conversation.id, {});
    log.updateRun(run.id, { status: 'awaiting_approval' });
    f.db.prepare('UPDATE copilot_runs SET input_json=? WHERE id=?').run(JSON.stringify({
      userId: f.owner.id, conversationId: f.conversation.id, projectId: 'command-project', source: 'user', userText: 'test'
    }), run.id);
    const inputJson = JSON.stringify({ command: 'pnpm install', unsandboxed: true });
    const inputDigest = createHash('sha256').update(inputJson).digest('hex');
    const action = log.createPendingAction({ runId: run.id, tool: 'fleet_run_checks', inputJson, inputDigest });
    const stepId = randomUUID();
    f.db.prepare(`INSERT INTO copilot_run_steps(id,user_id,run_id,ordinal,kind,status,tool_call_id,tool_name,input_json,input_digest,effect)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(stepId, f.owner.id, run.id, 1, 'tool', 'awaiting_approval', 'call-1', 'fleet_run_checks', inputJson, inputDigest, 'write');
    f.db.prepare('UPDATE copilot_pending_actions SET step_id=?,tool_call_id=? WHERE id=?').run(stepId, 'call-1', action.id);

    const projected = f.companion.getDeviceSnapshot(f.device.id, 1).approvals.find(entry => entry.id === action.id);
    assert.equal(projected?.decisionAllowed, false);

    // A forged or stale client that approves anyway is refused server-side.
    const approved = await f.commands.execute(command(f, 'approval.decide', { runId: run.id, actionId: action.id, approved: true, inputDigest }));
    assert.equal(approved.status, 'failed');
    assert.equal(approved.errorCode, 'COMPANION_AUTHORITY_REJECTED');
    assert.equal(log.getPendingAction(action.id)?.status, 'pending');

    // Rejecting from the phone stays allowed.
    const rejected = await f.commands.execute(command(f, 'approval.decide', { runId: run.id, actionId: action.id, approved: false, inputDigest }));
    assert.equal(rejected.status, 'succeeded', rejected.errorCode ?? undefined);
    assert.equal(log.getPendingAction(action.id)?.status, 'rejected');

    // With isolation off the same call is an ordinary approval again.
    setGoalCheckSandboxMode('off');
    const ordinary = log.createPendingAction({ runId: run.id, tool: 'fleet_run_checks', inputJson, inputDigest });
    assert.equal(f.companion.getDeviceSnapshot(f.device.id, 1).approvals.find(entry => entry.id === ordinary.id)?.decisionAllowed, true);
  } finally {
    setGoalCheckSandboxMode('off');
    f.db.close();
  }
});
