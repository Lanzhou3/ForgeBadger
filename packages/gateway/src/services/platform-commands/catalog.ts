import { executeTaskPacket, assertTaskDispatchable, assertTaskDependenciesResolved } from '../project-manager/task-execution.js';
import { taskCloseInput, closeTask } from '../project-manager/task-progress.js';
import { PlatformNoEffectError } from './errors.js';
import {mutateAssignedTask} from '../project-manager/tasks.js';
import {assertLegacyTaskExecution} from '../project-manager/access.js';
import { importProject, applyMcpConfig } from '../mcp/project-workflow.js';
import { createMcpLifecycleCommands } from '../mcp/lifecycle.js';
import { getAdapterLaunchStatus } from '../adapter-discovery.js';
import { createHash } from 'node:crypto';
import { createManagementCommands } from '../project-manager/management.js';
import { z } from 'zod';
import { mkdirSync, statSync } from 'node:fs';
import { ProjectRepository } from '../../db/repositories/project-repository.js';
import { CopilotMachineRootRepository } from '../../db/repositories/copilot-machine-root-repository.js';
import { validateProjectRoot } from '../../lib/safe-resolve.js';
import { SessionRepository } from '../../db/repositories/session-repository.js';
import { ProjectManagerRepository } from '../../db/repositories/project-manager-repository.js';
import { TemplateRepository } from '../../db/repositories/template-repository.js';
import { AgentMemoryRepository } from '../agent/memory.js';
import { buildTaskPacket, createTaskPacketContext, createTaskPacketSessionName, findWorkItemByTaskPacketSession, resolveTaskPacketSession, withTaskPacketSessionLink, toTaskPacketSessionDto } from '../project-manager/task-packets.js';
import { createSessionCommands } from './session-commands.js';
import { runShellCommand, runShellCommandInSession, openCopilotShell, closeCopilotShell, assertCopilotShellSession, SHELL_COMMAND_MAX_LENGTH, SHELL_COMMAND_MAX_TIMEOUT_MS } from '../shell-command-execution.js';
import { redactAgentValue } from '../agent/redaction.js';
import { dispatchSessionInput } from '../agent/platform-access.js';
import { normalizeAdapter } from '../session-launch-plan.js';
import { canonical, canonicalRoot } from './actions.js';
import type { CommandContext, PlatformCommand } from './types.js';
import { PlatformActionRepository } from '../../db/repositories/platform-action-repository.js';
const id = z.string().min(1).max(128);
const projectInput = z.object({ projectId: id }).strict();
export const projectCreateInput = z.object({ name: z.string().trim().min(1).max(200), path: z.string().trim().min(1).max(1024), description: z.string().max(2000).optional(), techStack: z.string().max(2000).optional(), templateId: id.optional() }).strict();
export const projectConfigApplyInput = z.object({ projectId: id, templateId: id, expectedDigest: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export const workItemCreateInput = z.object({ projectId: id, title: z.string().min(1).max(256), description: z.string().max(4000).nullable().optional(), priority: z.number().int().min(0).max(100).optional(), acceptanceCriteria: z.array(z.string().max(1000)).max(50).optional(), stageId: id.nullable().optional() }).strict();
const evidenceRef = z.object({ kind: z.string().trim().min(1).max(64).refine(value=>!/^(delivery|verified|verification|integrated)$/i.test(value),'Reserved delivery evidence kind').optional(), label: z.string().min(1).max(256).optional(), status: z.string().min(1).max(64).optional(), ref: z.string().min(1).max(512).optional(), path: z.string().min(1).max(512).optional(), sessionId: id.optional(), feishuChatId: id.optional(), feishuMessageId: id.optional(), createdAt: z.string().min(1).max(64).optional() }).strict();
const workItemWithEvidence = workItemCreateInput.extend({assigneeId:id.nullable().optional(),reviewerId:id.nullable().optional(), status: z.literal('todo').optional(), evidenceRefs: z.array(evidenceRef).max(20).optional() });
export const workItemUpdateInput = z.object({expectedRevision:z.number().int().positive().optional(),assigneeId:id.nullable().optional(),reviewerId:id.nullable().optional(), projectId: id, workItemId: id, title: z.string().min(1).max(256).optional(), description: z.string().max(4000).nullable().optional(), priority: z.number().int().min(0).max(100).optional(), acceptanceCriteria: z.array(z.string().max(1000)).max(50).optional(), stageId: id.nullable().optional() }).strict();
export const taskPrepareInput = z.object({ projectId: id, workItemId: id, aiTool: z.enum(['claude', 'opencode', 'codex', 'kimi', 'pi']).optional() }).strict();
export const sessionDispatchInput = z.object({ sessionId: id, message: z.string().min(1).max(4000) }).strict();
export const terminalRunInput = z.object({ projectId: id, command: z.string().min(1).max(SHELL_COMMAND_MAX_LENGTH), timeoutMs: z.number().int().min(1).max(SHELL_COMMAND_MAX_TIMEOUT_MS).optional(), sessionId: id.optional() }).strict();
export const terminalOpenInput = z.object({ projectId: id }).strict();
export const terminalCloseInput = z.object({ sessionId: id }).strict();

function terminalProgressEmitter(ctx: CommandContext, projectId: string, command: string, sessionId?: string) {
    const bus = ctx.eventBus;
    if (!bus) return undefined;
    const base = {
        type: 'terminal_command_progress' as const,
        userId: ctx.userId,
        projectId,
        commandPreview: command.slice(0, 120),
        ...(sessionId ? { sessionId } : {}),
        ...(typeof ctx.conversationId === 'string' ? { conversationId: ctx.conversationId } : {}),
        ...(typeof ctx.runId === 'string' ? { runId: ctx.runId } : {}),
        ...(typeof ctx.stepId === 'string' ? { stepId: ctx.stepId } : {})
    };
    return (outputTail: string, status: 'running' | 'completed' | 'timed_out' | 'user_took_over' | 'error') => {
        bus.emitEvent({ ...base, outputTail: String(redactAgentValue(outputTail)), status, occurredAt: new Date() });
    };
}
export const memoryWriteInput = z.object({ kind: z.enum(['fact', 'preference', 'decision', 'project_note', 'instruction']), scope: z.enum(['global', 'project', 'session']), text: z.string().min(1).max(8192), projectId: id.optional(), conversationId: id.optional(), metadata: z.record(z.unknown()).optional() }).strict();
export const machineRootRegisterInput = z.object({ label: z.string().trim().min(1).max(200), path: z.string().trim().min(1).max(1024) }).strict();
export const machineRootUnregisterInput = z.object({ rootId: id }).strict();
function project(ctx: CommandContext, id: string) {
    const p = new ProjectRepository(ctx.db, ctx.userId).getById(id);
    if (!p)
        throw new Error('Project not found');
    return p;
}
function projectResources(ctx: CommandContext, input: unknown) {
    const { projectId } = projectInput.passthrough().parse(input);
    const p = project(ctx, projectId);
    return { projectIds: [projectId], revision: createHash('sha256').update(canonical(p)).digest('hex') };
}
function itemResources(ctx: CommandContext, input: unknown) {
    const v = z.object({ projectId: id, workItemId: id }).passthrough().parse(input);
    const p = project(ctx, v.projectId);
    const item = new ProjectManagerRepository(ctx.db, ctx.userId).getWorkItem(v.projectId, v.workItemId);
    if (!item)
        throw new Error('Work item not found');
    const linked = resolveTaskPacketSession(ctx.db, ctx.userId, p.id, item);
    const binding = linked ? { id: linked.id, projectId: linked.projectId, aiTool: linked.aiTool, workingDir: linked.workingDir } : null;
    return { projectIds: [p.id], rootPaths: linked && linked.workingDir !== p.path ? [p.path, linked.workingDir] : [p.path], revision: createHash('sha256').update(canonical({ p, item, binding })).digest('hex') };
}
function sessionResources(ctx: CommandContext, input: unknown) {
    const v = z.object({ sessionId: id }).passthrough().parse(input);
    const s = new SessionRepository(ctx.db, ctx.userId).getById(v.sessionId);
    if (!s)
        throw new Error('Session not found');
    project(ctx, s.projectId);
    return { projectIds: [s.projectId], rootPaths: [s.workingDir], revision: createHash('sha256').update(canonical(s)).digest('hex') };
}
function taskAdapter(ctx: CommandContext, input: z.infer<typeof taskPrepareInput>) {
    const p = project(ctx, input.projectId);
    const item = new ProjectManagerRepository(ctx.db, ctx.userId).getWorkItem(input.projectId, input.workItemId);
    if (!item) throw new Error('Work item not found');
    const session = resolveTaskPacketSession(ctx.db, ctx.userId, p.id, item);
    if (input.aiTool && session && input.aiTool !== session.aiTool) throw new Error('Task adapter mismatch');
    return z.enum(['claude', 'opencode', 'codex', 'kimi', 'pi']).parse(session?.aiTool ?? input.aiTool ?? p.aiTool);
}
function command<T>(c: Omit<PlatformCommand, 'capability'>): PlatformCommand {
    return { ...c, capability: c.id };
}
import { assertNewProjectResource } from '../../db/repositories/managed-project-access.js';

export function createPlatformCommands(): Map<string, PlatformCommand> {
    const commands: PlatformCommand[] = [
        ...createMcpLifecycleCommands(),
        command({ id: 'project.create', effect: 'external', inputSchema: projectCreateInput,
            resolve(_ctx, input) {
                const v = projectCreateInput.parse(input);
                return { projectIds: [], rootPaths: [canonicalRoot(v.path)], revision: canonicalRoot(v.path) };
            },
            execute(ctx, input) {
                const v = projectCreateInput.parse(input);
                if (v.templateId) {
                    const template = new TemplateRepository(ctx.db, ctx.userId).getById(v.templateId);
                    if (!template)
                        throw new Error('Template not found');
                }
                const root = canonicalRoot(v.path);
                assertNewProjectResource(ctx.db,ctx.userId,root);
                mkdirSync(root, { recursive: true });
                if (!statSync(root).isDirectory())
                    throw new Error('Project root must be a directory');
                const finalRoot = canonicalRoot(root);
                ctx.externalAuthorize?.({ projectIds: [], rootPaths: [finalRoot], revision: finalRoot });
                return new ProjectRepository(ctx.db, ctx.userId).create({ ...v, path: finalRoot, aiTool: '' });
            } }),
        command({ id: 'project.import', effect: 'database', inputSchema: projectCreateInput,
            resolve(_ctx, input) {
                const root = canonicalRoot(projectCreateInput.parse(input).path);
                return { projectIds: [], rootPaths: [root], revision: root };
            },
            execute(ctx, input) { return importProject(ctx.db, ctx.userId, projectCreateInput.parse(input), root => ctx.externalAuthorize?.({ projectIds: [], rootPaths: [root], revision: root })); } }),
        command({ id: 'project.config.apply', effect: 'external', inputSchema: projectConfigApplyInput,
            resolve: projectResources,
            async execute(ctx, input) {
                const v = projectConfigApplyInput.parse(input);
                ctx.authorize?.();
                const result = await applyMcpConfig(ctx.db, ctx.userId, v.projectId, v.templateId, v.expectedDigest, () => ctx.authorize?.());
                ctx.authorize?.();
                return result;
            } }),
        command({ id: 'project.metadata.update', effect: 'database', inputSchema: projectInput.extend({ name: z.string().min(1).max(200).optional(), description: z.string().max(2000).optional() }), resolve: projectResources,
            execute(ctx, input) {
                const v = z.object({ projectId: id, name: z.string().optional(), description: z.string().optional() }).parse(input);
                return new ProjectRepository(ctx.db, ctx.userId).updateMetadata(v.projectId, v);
            } }),
        command({ id: 'pm.work_item.create', effect: 'database', inputSchema: workItemCreateInput, resolve: projectResources,
            execute(ctx, input) {
                const v = workItemCreateInput.parse(input);
                assertLegacyTaskExecution(ctx.db,v.projectId);
                return new ProjectManagerRepository(ctx.db, ctx.userId).createWorkItem(v.projectId, v);
            } }),
        command({ id: 'pm.work_item.create_with_evidence', effect: 'database', inputSchema: workItemWithEvidence, resolve: projectResources, execute(ctx, input) {
                const v = workItemWithEvidence.parse(input);
                assertLegacyTaskExecution(ctx.db,v.projectId);
                return mutateAssignedTask(ctx.db,ctx.userId,v.projectId,undefined,v);
            } }),
        command({ id: 'pm.work_item.update', effect: 'database', inputSchema: workItemUpdateInput, resolve: itemResources,
            execute(ctx, input) {
                const v = workItemUpdateInput.parse(input);
                assertLegacyTaskExecution(ctx.db,v.projectId);
                return mutateAssignedTask(ctx.db,ctx.userId,v.projectId,v.workItemId,v);
            } }),
        command({ id: 'pm.work_item.metadata', effect: 'database', inputSchema: workItemUpdateInput.omit({ acceptanceCriteria: true, stageId: true,assigneeId:true,reviewerId:true }), resolve: itemResources,
            execute(ctx, input) {
                const v = workItemUpdateInput.omit({ acceptanceCriteria: true, stageId: true,assigneeId:true,reviewerId:true }).parse(input);
                assertLegacyTaskExecution(ctx.db,v.projectId);
                return mutateAssignedTask(ctx.db,ctx.userId,v.projectId,v.workItemId,v);
            } }),
        command({ id: 'pm.task.prepare', effect: 'database', inputSchema: taskPrepareInput, resolve: itemResources,
            async prepare(ctx, input) {
                const v = taskPrepareInput.parse(input);
                assertLegacyTaskExecution(ctx.db,v.projectId);
                const adapter = taskAdapter(ctx, v);
                const status = await getAdapterLaunchStatus(adapter, ctx.adapterCommandRunner, ctx.sessionManager?.terminalBackendHealth());
                if (!status.launchEnabled)
                    throw new Error(`${status.label} is not available for launch`);
            },
            execute(ctx, input) {
                const v = taskPrepareInput.parse(input);
                assertLegacyTaskExecution(ctx.db,v.projectId);
                const p = project(ctx, v.projectId);
                const repo = new ProjectManagerRepository(ctx.db, ctx.userId);
                let item = repo.getWorkItem(v.projectId, v.workItemId)!;
                let session = resolveTaskPacketSession(ctx.db, ctx.userId, p.id, item);
                const existed = !!session;
                ctx.db.transaction(() => {
                if (!session) {
                    const adapter = z.enum(['claude', 'opencode', 'codex', 'kimi', 'pi']).parse(v.aiTool ?? p.aiTool);
                    session = new SessionRepository(ctx.db, ctx.userId).create({ projectId: p.id, name: createTaskPacketSessionName(item.title), aiTool: adapter, workingDir: p.path, credentialMode: 'host_environment' });
                    item = repo.updateWorkItem(p.id, item.id, { details: withTaskPacketSessionLink(item.details, session, p, createTaskPacketContext(item, p)) });
                }
                }).immediate();
                return { taskPacket: buildTaskPacket({ project: p, workItem: item, session }), session: toTaskPacketSessionDto(session!), existed };
            } }),
        command({ id: 'pm.task.execute', effect: 'external', inputSchema: taskPrepareInput,
            resolve(ctx, input) {
                const resources = itemResources(ctx, input);
                return resources;
            },
            async prepare(ctx, input) {
                const v = taskPrepareInput.parse(input);
                assertLegacyTaskExecution(ctx.db,v.projectId);
                const repo = new ProjectManagerRepository(ctx.db, ctx.userId);
                const item = repo.getWorkItem(v.projectId, v.workItemId)!;
                assertTaskDispatchable(item);
                assertTaskDependenciesResolved(repo, item);
                const adapter = taskAdapter(ctx, v);
                const status = await getAdapterLaunchStatus(adapter, ctx.adapterCommandRunner, ctx.sessionManager?.terminalBackendHealth());
                if (!status.launchEnabled)
                    throw new Error(`${status.label} is not available for launch`);
            },
            async execute(ctx, input) {
                return executeTaskPacket(ctx, taskPrepareInput.parse(input));
            } }),
        command({ id: 'pm.task.close', effect: 'database', inputSchema: taskCloseInput, resolve: itemResources,
            execute(ctx, input) { return closeTask(ctx, taskCloseInput.parse(input)); } }),
        command({ id: 'session.dispatch', effect: 'external', inputSchema: sessionDispatchInput,
            resolve(ctx, input) {
                const resources = sessionResources(ctx, input);
                const { sessionId } = sessionDispatchInput.parse(input);
                const session = new SessionRepository(ctx.db, ctx.userId).getById(sessionId)!;
                if (new ProjectManagerRepository(ctx.db, ctx.userId).hasTaskPacketSession(session.projectId, sessionId))
                    throw new PlatformNoEffectError('TASK_SESSION_REQUIRES_PACKET_EXECUTION: use pm_execute_task_packet for this linked task');
                const adapter = normalizeAdapter(session.aiTool);
                if (!adapter)
                    throw new Error('Unsupported session adapter');
                return resources;
            },
            async execute(ctx, input) {
                const { sessionId, message } = sessionDispatchInput.parse(input);
                const sessionRepo = new SessionRepository(ctx.db, ctx.userId);
                const session = sessionRepo.getById(sessionId)!;
                const adapter = normalizeAdapter(session.aiTool);
                if (!adapter)
                    throw new Error('Unsupported session adapter');
                const manager = ctx.sessionManager;
                if (!manager)
                    throw new Error('Session runtime unavailable');
                ctx.authorize?.();
                return dispatchSessionInput(manager, sessionId, adapter, message, { authorize: ctx.authorize });
            } }),
        command({ id: 'memory.write', effect: 'database', inputSchema: memoryWriteInput,
            resolve(ctx, input) {
                const v = memoryWriteInput.parse(input);
                // Standing instructions steer every later run: only the owner writes them, never a run or an MCP client.
                if (v.kind === 'instruction' && (v.scope !== 'global' || ctx.actionOrigin?.kind === 'copilot' || ctx.mcpTokenId))
                    throw new Error('PLATFORM_MEMORY_INSTRUCTION_OWNER_ONLY');
                if (v.scope === 'project') {
                    if (!v.projectId)
                        throw new Error('Project memory requires project');
                    return projectResources(ctx, v);
                }
                if (v.scope === 'session') {
                    if (!v.conversationId || !ctx.db.prepare('SELECT id FROM copilot_conversations WHERE user_id=? AND id=?').get(ctx.userId, v.conversationId))
                        throw new Error('Conversation not found');
                    if (ctx.actionOrigin?.kind === 'copilot') {
                        const origin = new PlatformActionRepository(ctx.db, ctx.userId).copilotOrigin(ctx.actionOrigin.runId, ctx.actionOrigin.stepId);
                        if (v.projectId !== undefined || origin?.conversation_id !== v.conversationId)
                            throw new Error('Session memory must match the originating conversation without a project scope');
                    }
                    return { projectIds: [], conversationId: v.conversationId, revision: v.conversationId };
                }
                return { projectIds: [], revision: 'global' };
            },
            execute(ctx, input) {
                const v = memoryWriteInput.parse(input);
                return new AgentMemoryRepository(ctx.db, ctx.userId).create({ kind: v.kind, scope: v.scope, text: v.text, ...(v.projectId ? { projectId: v.projectId } : {}), ...(v.conversationId ? { conversationId: v.conversationId } : {}), ...(v.metadata ? { metadata: v.metadata } : {}) });
            } }),
        command({ id: 'machine.register_root', effect: 'database', inputSchema: machineRootRegisterInput,
            resolve(_ctx, input) {
                const v = machineRootRegisterInput.parse(input);
                const root = canonicalRoot(v.path);
                return { projectIds: [], rootPaths: [root], revision: root };
            },
            execute(ctx, input) {
                const v = machineRootRegisterInput.parse(input);
                const root = canonicalRoot(v.path);
                if (!statSync(root, { throwIfNoEntry: false })?.isDirectory())
                    throw new Error('Machine root must be an existing directory');
                validateProjectRoot(root);
                const created = new CopilotMachineRootRepository(ctx.db, ctx.userId).register(v.label, root);
                if (!created)
                    throw new Error('MACHINE_ROOT_ALREADY_REGISTERED');
                return created;
            } }),
        command({ id: 'machine.unregister_root', effect: 'database', inputSchema: machineRootUnregisterInput,
            resolve(ctx, input) {
                const v = machineRootUnregisterInput.parse(input);
                const root = new CopilotMachineRootRepository(ctx.db, ctx.userId).getById(v.rootId);
                if (!root)
                    throw new Error('MACHINE_ROOT_NOT_FOUND');
                return { projectIds: [], rootPaths: [root.path], revision: root.path };
            },
            execute(ctx, input) {
                const v = machineRootUnregisterInput.parse(input);
                const ok = new CopilotMachineRootRepository(ctx.db, ctx.userId).unregister(v.rootId);
                if (!ok)
                    throw new Error('MACHINE_ROOT_NOT_FOUND');
                return { rootId: v.rootId, unregistered: true };
            } })
    ];
    commands.push(
        command({ id: 'terminal.run', effect: 'external', inputSchema: terminalRunInput,
            resolve(ctx, input) {
                const v = terminalRunInput.parse(input);
                const p = project(ctx, v.projectId);
                if (v.sessionId) assertCopilotShellSession(ctx.db, ctx.userId, v.sessionId);
                return { projectIds: [p.id], rootPaths: [p.path], revision: createHash('sha256').update(canonical(p)).digest('hex') };
            },
            async execute(ctx, input) {
                const v = terminalRunInput.parse(input);
                const p = project(ctx, v.projectId);
                const manager = ctx.sessionManager;
                if (!manager) throw new Error('Session runtime unavailable');
                ctx.authorize?.();
                const emit = terminalProgressEmitter(ctx, p.id, v.command);
                let result;
                try {
                    if (v.sessionId) {
                        result = await runShellCommandInSession({
                            db: ctx.db,
                            userId: ctx.userId,
                            sessionManager: manager,
                            projectId: p.id,
                            sessionId: v.sessionId,
                            command: v.command,
                            signal: ctx.signal,
                            authorize: ctx.authorize,
                            ...(v.timeoutMs ? { timeoutMs: v.timeoutMs } : {}),
                            ...(emit ? { onProgress: (tail: string) => emit(tail, 'running') } : {})
                        });
                    } else {
                        result = await runShellCommand({
                            db: ctx.db,
                            userId: ctx.userId,
                            sessionManager: manager,
                            projectId: p.id,
                            projectRoot: p.path,
                            command: v.command,
                            signal: ctx.signal,
                            authorize: ctx.authorize,
                            ...(v.timeoutMs ? { timeoutMs: v.timeoutMs } : {}),
                            ...(emit ? { onProgress: (tail: string) => emit(tail, 'running') } : {})
                        });
                    }
                } catch (error) {
                    emit?.("", 'error');
                    throw error;
                }
                emit?.(result.output.slice(-2000), result.userTookOver ? 'user_took_over' : result.timedOut ? 'timed_out' : 'completed');
                return { projectId: p.id, sessionId: result.sessionId, exitCode: result.exitCode, output: result.output, timedOut: result.timedOut, userTookOver: result.userTookOver };
            } }),
        command({ id: 'terminal.open', effect: 'external', inputSchema: terminalOpenInput,
            resolve(ctx, input) {
                const v = terminalOpenInput.parse(input);
                const p = project(ctx, v.projectId);
                return { projectIds: [p.id], rootPaths: [p.path], revision: createHash('sha256').update(canonical(p)).digest('hex') };
            },
            async execute(ctx, input) {
                const v = terminalOpenInput.parse(input);
                const p = project(ctx, v.projectId);
                const manager = ctx.sessionManager;
                if (!manager) throw new Error('Session runtime unavailable');
                ctx.authorize?.();
                const shell = await openCopilotShell(ctx.db, ctx.userId, manager, { id: p.id, path: p.path });
                return { projectId: p.id, sessionId: shell.sessionId, reused: shell.reused };
            } }),
        command({ id: 'terminal.close', effect: 'external', inputSchema: terminalCloseInput,
            resolve(ctx, input) {
                const v = terminalCloseInput.parse(input);
                const s = assertCopilotShellSession(ctx.db, ctx.userId, v.sessionId);
                project(ctx, s.projectId);
                return { projectIds: [s.projectId], rootPaths: [s.workingDir], revision: createHash('sha256').update(canonical(s)).digest('hex') };
            },
            async execute(ctx, input) {
                const v = terminalCloseInput.parse(input);
                const s = assertCopilotShellSession(ctx.db, ctx.userId, v.sessionId);
                const manager = ctx.sessionManager;
                if (!manager) throw new Error('Session runtime unavailable');
                ctx.authorize?.();
                await closeCopilotShell(ctx.db, ctx.userId, manager, s);
                return { projectId: s.projectId, sessionId: s.id, closed: true };
            } }),
        ...createSessionCommands(), ...createManagementCommands());
    return new Map(commands.map(c => [c.id, c]));
}
