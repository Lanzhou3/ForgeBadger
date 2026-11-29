import { isUnsandboxedCheckRequest } from '../agent/command-sandbox.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Database } from '../../db/types.js';
import { decryptSecret, encryptSecret, type EncryptedSecret } from '../../crypto/secret-box.js';
import { CompanionCommandRepository, type CompanionCommandRecord } from '../../db/repositories/companion-command-repository.js';
import { CompanionError, CompanionService } from './companion-service.js';
import { companionCommandTypes } from './protocol.js';
import { canonicalCompanionJson } from './transport-crypto.js';
import { CopilotConversationLog } from '../agent/conversation-log.js';
import { buildAgentStack, type AgentStackDeps } from '../agent/agent-stack.js';
import { AgentError } from '../agent/types.js';
import { AuditLogRepository } from '../../db/repositories/audit-log-repository.js';

const commandSchemas = {
  'approval.decide': z.object({
    runId: z.string().uuid(), actionId: z.string().uuid(), approved: z.boolean(),
    inputDigest: z.string().regex(/^[a-f0-9]{64}$/)
  }).strict(),
  'run.stop': z.object({ runId: z.string().uuid() }).strict()
} as const;

const capabilities = {
  'approval.decide': 'approvals.decide',
  'run.stop': 'runs.stop'
} as const;

const remoteCommandSchema = z.object({
  protocolVersion: z.literal(1),
  hostId: z.string().regex(/^[a-f0-9]{64}$/),
  deviceId: z.string().uuid(),
  commandId: z.string().uuid(),
  authorityRevision: z.number().int().positive(),
  type: z.enum(companionCommandTypes),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  payloadDigest: z.string().regex(/^[a-f0-9]{64}$/),
  payload: z.unknown()
}).strict();

export function companionPayloadDigest(payload: unknown): string {
  return createHash('sha256').update(canonicalCompanionJson(payload)).digest('hex');
}

export class CompanionCommandService {
  private readonly companion: CompanionService;
  constructor(
    private readonly db: Database,
    private readonly masterKey: string,
    private readonly agentDeps: AgentStackDeps,
    private readonly now: () => number = Date.now
  ) {
    this.companion = new CompanionService(db, masterKey, true);
  }

  async execute(raw: unknown): Promise<CompanionCommandRecord> {
    const input = remoteCommandSchema.parse(raw);
    const now = this.now();
    if (input.expiresAt <= now || input.createdAt > now + 300_000) throw new CompanionError('COMPANION_COMMAND_EXPIRED', 409);
    if (input.payloadDigest !== companionPayloadDigest(input.payload)) throw new CompanionError('COMPANION_COMMAND_CONFLICT', 409);
    const { device, userId } = this.companion.authorizeDevice(input.deviceId, input.authorityRevision);
    const host = this.companion.getHostStatus().host;
    if (!host || host.hostId !== input.hostId) throw new CompanionError('COMPANION_AUTHORITY_REJECTED');
    if (!device.capabilities.includes(capabilities[input.type])) throw new CompanionError('COMPANION_AUTHORITY_REJECTED');
    const repository = new CompanionCommandRepository(this.db, userId);
    const existing = repository.get(device.id, input.commandId);
    if (existing) {
      if (existing.payloadDigest !== input.payloadDigest || existing.type !== input.type) {
        throw new CompanionError('COMPANION_COMMAND_CONFLICT', 409);
      }
      return existing;
    }
    const payload = commandSchemas[input.type].parse(input.payload);
    const resultReference = (payload as { runId: string }).runId;
    const accepted = repository.create({
      id: input.commandId,
      deviceId: device.id,
      type: input.type,
      payloadEncrypted: JSON.stringify(encryptSecret(canonicalCompanionJson(payload), { key: this.masterKey })),
      payloadDigest: input.payloadDigest,
      authorityRevision: input.authorityRevision,
      resultReference,
      now
    });
    repository.update(accepted, { status: 'running', effectStatus: 'unknown', now: this.now() });
    try {
      this.companion.authorizeDevice(input.deviceId, input.authorityRevision);
      await this.apply(userId, device.projectIds, input.type, payload);
      this.audit(userId, input.type, input.commandId);
      return repository.update(accepted, { status: 'succeeded', effectStatus: 'confirmed', now: this.now() });
    } catch (error) {
      if (error instanceof AgentError || error instanceof CompanionError || error instanceof z.ZodError) {
        return repository.update(accepted, {
          status: 'failed', effectStatus: 'none', errorCode: stableCode(error), now: this.now()
        });
      }
      return repository.update(accepted, {
        status: 'unknown', effectStatus: 'unknown', errorCode: 'COMPANION_COMMAND_UNKNOWN', now: this.now()
      });
    }
  }

  recoverCommands(): void {
    const users = this.db.prepare("SELECT id FROM users WHERE status='active'").all() as Array<{ id: string }>;
    for (const user of users) {
      const repository = new CompanionCommandRepository(this.db, user.id);
      for (const command of repository.unfinished()) {
        try {
          const payload = JSON.parse(decryptSecret(JSON.parse(command.payloadEncrypted) as EncryptedSecret, { key: this.masterKey })) as any;
          const proven = this.effectProven(user.id, command, payload);
          repository.update(command, {
            status: proven ? 'succeeded' : 'unknown',
            effectStatus: proven ? 'confirmed' : 'unknown',
            errorCode: proven ? null : 'COMPANION_RECONCILIATION_REQUIRED',
            now: this.now()
          });
        } catch {
          repository.update(command, {
            status: 'unknown', effectStatus: 'unknown', errorCode: 'COMPANION_RECONCILIATION_REQUIRED', now: this.now()
          });
        }
      }
    }
  }

  private effectProven(userId: string, command: CompanionCommandRecord, payload: any): boolean {
    const targetId = command.resultReference;
    if (!targetId) return false;
    if (command.type === 'run.stop') {
      return new CopilotConversationLog(this.db, userId).getRun(targetId)?.status === 'cancelled';
    }
    if (command.type === 'approval.decide') {
      const expected = payload.approved ? 'approved' : 'rejected';
      return new CopilotConversationLog(this.db, userId).getPendingAction(payload.actionId)?.status === expected;
    }
    // Commands of retired types (goal.*) cannot be proven any more.
    return false;
  }

  private async apply(userId: string, projectIds: string[], type: string, payload: any): Promise<void> {
    if (type === 'approval.decide') {
      const run = this.db.prepare(`SELECT json_extract(input_json,'$.projectId') AS projectId FROM copilot_runs
        WHERE user_id=? AND id=?`).get(userId, payload.runId) as { projectId: string | null } | undefined;
      const pending = new CopilotConversationLog(this.db, userId).getPendingAction(payload.actionId);
      if (!run || !projectIds.includes(run.projectId ?? '') || !pending || pending.runId !== payload.runId
        || pending.inputDigest !== payload.inputDigest || pending.status !== 'pending') {
        throw new CompanionError(pending?.inputDigest === payload.inputDigest ? 'COMPANION_AUTHORITY_REJECTED' : 'COMPANION_APPROVAL_STALE', 409);
      }
      // The mobile screen cannot label a host-run (unsandboxed) goal check, so approving one stays a console decision.
      if (payload.approved && pending.tool === 'fleet_run_checks' && isUnsandboxedCheckRequest(parseJsonOrNull(pending.inputJson)))
        throw new CompanionError('COMPANION_AUTHORITY_REJECTED', 409);
      const resumed = await buildAgentStack(this.agentDeps, userId).orchestrator.resumeAfterApproval({
        userId,
        runId: payload.runId,
        actionId: payload.actionId,
        approved: payload.approved,
        decisionOrigin: 'channel',
        async: true
      });
      if (!resumed.resumed) throw new CompanionError('COMPANION_APPROVAL_STALE', 409);
      return;
    }
    if (type === 'run.stop') {
      const run = this.db.prepare(`SELECT json_extract(input_json,'$.projectId') AS projectId FROM copilot_runs
        WHERE user_id=? AND id=?`).get(userId, payload.runId) as { projectId: string | null } | undefined;
      if (!run || !projectIds.includes(run.projectId ?? '')) throw new CompanionError('COMPANION_AUTHORITY_REJECTED');
      await buildAgentStack(this.agentDeps, userId).orchestrator.cancelRun({ userId, runId: payload.runId });
      return;
    }
    throw new CompanionError('COMPANION_AUTHORITY_REJECTED');
  }

  private audit(userId: string, type: string, commandId: string): void {
    new AuditLogRepository(this.db, userId).create({
      action: `companion.command.${type}`,
      resourceType: 'companion_command',
      resourceId: commandId,
      details: {}
    });
  }
}

function stableCode(error: unknown): string {
  if (error instanceof AgentError) return error.code;
  if (error instanceof CompanionError) return error.code;
  return 'COMPANION_INPUT_INVALID';
}

function parseJsonOrNull(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}
