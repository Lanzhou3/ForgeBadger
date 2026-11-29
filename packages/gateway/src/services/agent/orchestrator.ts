import { LlmConnectionError, connectionDiagnosticText } from './llm-connection-error.js';
import { ProviderHttpError } from './provider-error.js';
import { notificationContext } from './notification-context.js';
import { streamWithContextRecovery } from './context-recovery.js';
import { hasNoProgress } from './no-progress.js';
import { renderRunEnding } from './run-ending.js';
import { repeatStallDecision, gentleRepeatReminder, detailedRepeatReminder } from './repeat-tool-guard.js';
import { fleetContextMessage } from '../fleet/fleet-context.js';
import { DEFERRABLE_TOOLS, deferFleetAction, deferredResult, deferredTaskGuard, fleetDeferredApprovalsEnabled, seededActionId, seededApprovalUsable } from '../fleet/fleet-approvals.js';
import { notifyFleetApprovalDeferred } from '../fleet/fleet-notify.js';
import { FleetStore } from '../fleet/fleet-store.js';
import { scopeKind, workStore } from './work-store.js';
import { goalGrantForTool } from './goal-grants.js';
import { isUnsandboxedCheckRequest } from './command-sandbox.js';
import { parseSlashInput, resolveLocalCommandReply, type SlashCommandContext } from "./slash-commands.js";
import { CopilotToolArtifactRepository } from '../../db/repositories/copilot-tool-artifact-repository.js';
import { setTimeout as delay } from 'node:timers/promises';
import { readSource } from "./project-source.js";
import { copilotRoleFor, systemPromptFor } from "./role-prompts.js";
import { todosContextMessage } from "./conversation-todos.js";
import { projectMemoryMessage } from "./project-memory.js";
import { toolErrorContent, toolErrorDetail } from "./tool-errors.js";
import { handoffsMessage, runHandoff } from "./handoffs.js";
import { RunGovernance, type RunPhase } from "./run-governance.js";
import { CopilotModelResponseRepository } from "../../db/repositories/copilot-model-response-repository.js";
import type { LlmResult } from "./llm-response.js";
import { listAvailableCopilotSkillSummaries } from "./skills/copilot-skill-service.js";
import { computeToolSurface, MODE_TOOLS, type ToolSurface } from "./tool-surface.js";
import { projectActionReceipt } from "../platform-commands/receipt-projection.js";
import { agentActions, agentActionInput, TOOL_COMMANDS } from "../platform-commands/agent-actions.js";
import { checkAgentScope } from "../platform-commands/agent-scope.js";
import { ProjectRepository } from "../../db/repositories/project-repository.js";
import { CopilotMachineRootRepository } from "../../db/repositories/copilot-machine-root-repository.js";
import { randomUUID } from "node:crypto";
import { ForgeBadgerEventBus } from "../event-bus.js";
import type { AgentToolRegistry, AgentToolContext } from "./tool-registry.js";
import { executeAgentTool, MAX_TOOL_OUTPUT_BYTES } from "./tool-registry.js";
import type { AgentLlmClient, AgentToolCall } from "./orchestrator-types.js";
import { CopilotConversationLog } from "./conversation-log.js";
import { buildCompressedContext } from "./context.js";
import { AgentMemoryRepository, standingInstructionsMessage } from "./memory.js";
import { pendingFollowupsMessage } from "./conversation-timers.js";
import { listEnabledCopilotPlaybookSummaries } from "./skills/skill-queries.js";
import { containsSensitiveAgentValue, redactAgentValue, redactAgentText, redactAgentErrorMessage } from "./redaction.js";
import { createSecurityPolicy, logSecurityDecision } from "./security-policy.js";
import { AgentError } from "./types.js";
import { ACTIVE_RUN_STATES, CopilotRunLedger, inputDigest, type TurnInput, type Claim, type RunStep } from "./run-ledger.js";
import { loadRunFacts } from "./run-authorization.js";
import { executionControl } from "./execution-control.js";
import { PublicTextStream } from './public-text-stream.js';
import { appendProvisionalText, clearProvisionalText } from './provisional-text.js';
import { nextReadBatch } from './read-batch.js';
import { CopilotPreferencesRepository } from '../../db/repositories/copilot-preferences-repository.js';
import type { ResearchInput } from './tools/research.js';
import { researchReportFits, researchReportReceipt, researchReportSchema } from './tools/research-report.js';
import { traceRunEvent } from './run-trace.js';
export interface CopilotOrchestratorDependencies {
    db: import("../../db/types.js").Database;
    masterKey: string;
    toolRegistry: AgentToolRegistry;
    llm: AgentLlmClient;
    eventBus: ForgeBadgerEventBus;
    maxSteps?: number;
    leaseMs?: number;
    isToolDisabled?: (toolName: string) => boolean;
    sessionManager?: import("../session-manager.js").InMemorySessionManager;
    adapterCommandRunner?: import("../../lib/dependency-check.js").CommandRunner;
}
/** Durable loop. HTTP uses enqueue; automation uses the waiting runTurn API. */
export function createCopilotOrchestrator(deps: CopilotOrchestratorDependencies) {
    const control = executionControl(deps.db);
    const leaseMs = deps.leaseMs ?? 30000;
    const policy = createSecurityPolicy();
    const ledgerFor = (userId: string) => new CopilotRunLedger(deps.db, userId);
    function queueRun(userId: string, runId: string): void {
        queueMicrotask(() => { void executeRun(userId, runId).catch(() => {
            console.error('[copilot execute]', { userId, runId, code: 'COPILOT_EXECUTION_FAILED', timestamp: new Date().toISOString() });
        }); });
    }
    function emit(ledger: CopilotRunLedger, runId: string, extra: {
        textDelta?: string;
        textStepId?: string;
        textFence?: number;
        textSequence?: number;
        message?: string;
        toolName?: string;
        pendingActionId?: string;
    } = {}) {
        if (!deps.db.open || control.stopped)
            return;
        const r = ledger.get(runId);
        if (!r)
            return;
        deps.eventBus.emitEvent({ type: "copilot_run_updated", userId: ledger.userId, runId, conversationId: r.conversation_id, status: r.status, source: r.source, revision: r.revision,
            ...extra, ...(extra.textDelta !== undefined ? { textDelta: redactAgentText(extra.textDelta) } : {}),
            ...(extra.message !== undefined ? { message: redactAgentText(extra.message) } : {}),
            ...(extra.toolName !== undefined ? { toolName: redactAgentText(extra.toolName) } : {}), occurredAt: new Date() });
    }
    // Plane A tool surface: the catalog and the execution-time gate below are
    // projections of one computeToolSurface call.
    // A run whose scope id is a fleet sees the fleet catalog (FLEET_TOOLS) and not goal_ask_user.
    // fleetScope (set at admission) keeps the fleet restrictions even if the fleet row is gone.
    const toolSurface = (input: TurnInput): ToolSurface => computeToolSurface({ ...input, fleet: input.fleetScope === true || (!!input.goalId && scopeKind(deps.db, input.userId, input.goalId) === 'fleet') }, {
        registry: deps.toolRegistry, hasSessionManager: !!deps.sessionManager, isToolDisabled: deps.isToolDisabled,
        hasMachineRoots: new CopilotMachineRootRepository(deps.db, input.userId).list().length > 0 });
    const allVisibleTools = (input: TurnInput) => toolSurface(input).visible;
    /** A top-level project run that ran an operate tool, wrote no handoff yet and has a model step left owes one. */
    function handoffDue(ledger: CopilotRunLedger, runId: string, input: TurnInput): boolean {
        if (!allVisibleTools(input).some(tool => tool.name === 'write_handoff')) return false;
        const run = ledger.get(runId);
        if (!run || run.steps >= run.max_steps || runHandoff(deps.db, input.userId, runId)) return false;
        return ledger.steps(runId).some(step => step.kind === 'tool' && step.status === 'completed'
            && deps.toolRegistry.tools.get(step.tool_name ?? '')?.risk === 'operate');
    }
    const effect = (name: string) => deps.toolRegistry.tools.get(name)?.risk === "operate" || name === "write_memory" ? "write" as const : "read" as const;
    function enqueue(input: TurnInput): string {
        if (control.stopped)
            throw new AgentError("COPILOT_RUNTIME_STOPPED", "Copilot runtime is shutting down");
        const runId = ledgerFor(input.userId).admit(input, deps.maxSteps ?? 16);
        // Admission is synchronous and durable before the worker is queued.
        queueRun(input.userId, runId);
        return runId;
    }
    async function runTurn(input: TurnInput): Promise<string> {
        if (control.stopped)
            throw new AgentError("COPILOT_RUNTIME_STOPPED", "Copilot runtime is shutting down");
        const runId = ledgerFor(input.userId).admit(input, deps.maxSteps ?? 16);
        await executeRun(input.userId, runId);
        if (!deps.db.open || control.stopped)
            return runId;
        const result = ledgerFor(input.userId).log.getRun(runId);
        if (result?.status === "failed")
            throw new AgentError(result.stopReason ?? "COPILOT_FAILED", result.error ?? "Copilot failed");
        return runId;
    }
    async function executeRun(userId: string, runId: string): Promise<void> {
        if (control.stopped || !deps.db.open)
            return;
        const existing = control.active.get(runId);
        if (existing)
            return existing.promise;
        const ledger = ledgerFor(userId);
        const claim = ledger.claim(runId, randomUUID(), leaseMs);
        if (!claim) {
            emit(ledger, runId);
            return;
        }
        const controller = new AbortController();
        const timer = setInterval(() => { if (control.stopped || !deps.db.open) {
            clearInterval(timer);
            controller.abort();
            return;
        }
        try { if (!ledger.renew(claim, leaseMs)) controller.abort(); }
        catch {
            clearInterval(timer);
            controller.abort(new AgentError('COPILOT_LEASE_RENEW_FAILED', 'Run lease could not be renewed; reconcile before retrying.'));
        } }, Math.max(10, Math.floor(leaseMs / 3)));
        timer.unref();
        const promise = Promise.resolve().then(() => drive(ledger, claim, controller.signal)).catch(error => {
            if (!deps.db.open || control.stopped)
                return;
            if (error instanceof LlmConnectionError) {
                const connectionFailure = error;
                ledger.commit(claim, () => {
                    const step = ledger.steps(runId).find(s => s.kind === 'model' && s.status === 'running' && s.fence === claim.fence);
                    if (!step) return;
                    new CopilotModelResponseRepository(deps.db, userId, deps.masterKey).recordConnectionError(runId, step.id, connectionFailure);
                    ledger.append(runId, { role: 'assistant', kind: 'error', content: connectionDiagnosticText(connectionFailure) }, step.id);
                });
            }
            if (controller.signal.reason instanceof AgentError) error = controller.signal.reason;
            if (error instanceof ProviderHttpError) {
                const failure = error;
                ledger.commit(claim, () => ledger.append(runId, { role: 'assistant', kind: 'error', content: failure.publicText() }));
            }
            const interruptedWrite = ledger.steps(runId).find(s => s.status === "running" && s.effect === "write");
            if (interruptedWrite) {
                ledger.receipt(claim, interruptedWrite, "Tool outcome unknown after execution error", true);
                emit(ledger, runId);
                return;
            }
            if (error instanceof AgentError && error.code === 'AGENT_LLM_INVALID_RESPONSE') {
                ledger.commit(claim, () => new CopilotModelResponseRepository(deps.db, userId, deps.masterKey)
                    .recordInvalidResponse(runId, error.message));
            }
            ledger.commit(claim, () => deps.db.prepare("UPDATE copilot_run_steps SET status='failed',result_json=COALESCE(result_json,?),completed_at=? WHERE user_id=? AND run_id=? AND kind='model' AND status='running' AND fence=?")
                .run(error instanceof ProviderHttpError ? JSON.stringify(error.diagnostic()) : error instanceof AgentError ? error.code : null, Date.now(), userId, runId, claim.fence));
            ledger.finish(claim, "failed", error instanceof AgentError ? error.code : redactAgentErrorMessage(error instanceof Error ? error.message : "Copilot failed"));
            emit(ledger, runId);
        }).finally(() => {
            clearInterval(timer); control.active.delete(runId);
            // Approval pauses execution, but the run is still visible and can
            // resume under a new fence. Keep its already-public text bounded.
            if (!deps.db.open || control.stopped || ledger.get(runId)?.status !== 'awaiting_approval')
                clearProvisionalText(deps.db, runId);
        });
        control.active.set(runId, { controller, promise, stopLease: () => clearInterval(timer) });
        return promise;
    }
    /** Slash command resolution for the first model step of a run: a registry command short-circuits with a local reply. */
    async function resolveSlashCommand(ledger: CopilotRunLedger, c: Claim, input: TurnInput): Promise<{ command: string | null; input: TurnInput }> {
        if (input.executionMode || ledger.get(c.runId)!.steps !== 1) return { command: null, input };
        if (input.mode === 'plan') {
            const slash = parseSlashInput(input.userText);
            if (slash && (slash.name === 'stop' ||
                (slash.name === 'model' && slash.args && slash.args.toLowerCase() !== 'list'))) {
                return { command: 'This command changes state. Switch to Execute Mode to use it.', input };
            }
        }
        const listPlaybooks = () => {
            const availableToolNames = allVisibleTools(input).map(tool => tool.name);
            if (!availableToolNames.includes("load_playbook")) return [];
            return listEnabledCopilotPlaybookSummaries(deps.db, input.userId, { availableToolNames });
        };
        const context: SlashCommandContext = {
            db: deps.db,
            masterKey: deps.masterKey,
            userId: input.userId,
            conversationId: input.conversationId,
            runId: c.runId,
            ...(input.projectId ? { projectId: input.projectId } : {}),
            args: "",
            listPlaybooks
        };
        return { command: await resolveLocalCommandReply(input.userText, listPlaybooks, context), input };
    }
    async function drive(ledger: CopilotRunLedger, c: Claim, signal: AbortSignal): Promise<void> {
        let input = loadRunFacts(deps.db, ledger.userId, c.runId)!.input;
        const meter = new RunGovernance(deps.db, input.userId, c.runId);
        const baseLlm = deps.llm;
        const setPhase = (phase: RunPhase) => { if (ledger.commit(c, () => meter.phase(phase))) emit(ledger, c.runId); };
        const llm: AgentLlmClient = {
            ...(baseLlm.modelInfo ? { modelInfo: baseLlm.modelInfo } : {}),
            ...(baseLlm.contextBudget ? { contextBudget: (modelId?: string) => baseLlm.contextBudget!(modelId) } : {}),
            stream: (input) => { setPhase('model'); return baseLlm.stream(input); },
            summarize: (input) => { setPhase('summarizing'); return baseLlm.summarize(input); },
            generateTitle: (input) => baseLlm.generateTitle(input),
        };
        ledger.validateScope(input);
        const live = () => {
            if (control.stopped || !ledger.owns(c)) return false;
            signal.throwIfAborted();
            ledger.validateScope(input);
            return true;
        };
        /** The run ended in a final reply: publish it and, for owner turns, title the conversation (best effort). */
        const settleCompleted = async (text: string, command: string | null) => {
            emit(ledger, c.runId, { message: text });
            // Await best-effort helpers so shutdown cannot close their database midway.
            if (command === null && !control.stopped && ledger.get(c.runId)?.status === "completed") {
                ledger.validateScope(input);
                await maybeAutoTitle({ log: ledger.log, userId: input.userId, conversationId: input.conversationId, userText: input.userText, assistantText: text, source: input.source ?? "user", signal, canCommit: () => { if(control.stopped || !deps.db.open)return false; ledger.validateScope(input); return !!ledger.log.getConversation(input.conversationId) && ledger.log.listRuns(input.conversationId)[0]?.id === c.runId; }, runId: c.runId, eventBus: deps.eventBus, llm, ...(input.modelId ? { modelId: input.modelId } : {}) }).catch(() => undefined);
            }
        };
        // Forced handoff: the final reply of a run that did work but wrote no handoff waits here for one write_handoff call.
        let handoffPending: string | undefined;
        while (live()) {
            // Fleet gate: a run whose fleet was paused stops gracefully instead of
            // doing more work under a stale authority; one whose fleet vanished
            // (project deleted → cascade, or a pre-merge goal id) stops too.
            if (input.goalId) {
                if (scopeKind(deps.db, input.userId, input.goalId) !== 'fleet') {
                    ledger.finish(c, 'stopped', 'fleet_missing');
                    emit(ledger, c.runId); return;
                }
                const goalStatus = workStore(deps.db, input.userId, input.goalId).getGoal(input.goalId)?.status;
                if (goalStatus && goalStatus !== 'active') {
                    ledger.finish(c, 'stopped', `goal_${goalStatus}`);
                    emit(ledger, c.runId); return;
                }
            }
            ledger.validateScope(input);
            const batch = nextReadBatch(ledger.steps(c.runId), deps.toolRegistry);
            if (batch) {
                const results = await Promise.allSettled(batch.steps.map(step => toolStep(ledger, c, step, input, live)));
                const failed = results.find(result => result.status === 'rejected');
                if (failed?.status === 'rejected') throw failed.reason;
                // enter_plan_mode persists the effective mode in the run facts; the next step must see it.
                input = loadRunFacts(deps.db, ledger.userId, c.runId)?.input ?? input;
                if (handoffPending !== undefined && runHandoff(deps.db, input.userId, c.runId)) {
                    if (ledger.finish(c, "completed")) await settleCompleted(handoffPending, null);
                    return;
                }
                continue;
            }
            if (!input.goalId && hasNoProgress(ledger.steps(c.runId))) {
                const ending = renderRunEnding(deps.db, ledger.userId, c.runId, 'COPILOT_NO_PROGRESS');
                if (ending) ledger.append(c.runId, { role: 'assistant', kind: 'text', content: ending });
                ledger.finish(c, 'stopped', 'COPILOT_NO_PROGRESS');
                emit(ledger, c.runId); return;
            }
            // Advisory repeat guard: reminders only at the exact
            // threshold streaks (3/5/8), never a stop. A repeating run ends by
            // its step budget or by the owner cancelling it — the guard
            // advises, it does not decide for the owner.
            const stall = repeatStallDecision({ steps: ledger.steps(c.runId) });
            const repeatReminder = stall.decision === 'remind' && stall.toolName
                ? (stall.tier === 'gentle' ? gentleRepeatReminder(stall.toolName) : detailedRepeatReminder(stall.toolName, stall.streak!, stall.preview))
                : undefined;
            const step = ledger.modelStep(c);
            if (!step || !live())
                break;
            const recovery = step.result_json ? parse(step.result_json) : null;
            if (recovery && typeof recovery === 'object' && 'contextRecovery' in recovery && recovery.contextRecovery === true) {
                ledger.finish(c, 'stopped', 'COPILOT_CONTEXT_RECOVERY_INTERRUPTED');
                emit(ledger,c.runId); return;
            }
            if (!ledger.startStep(c, step))
                break;
            traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'step_started', { kind: 'model', phase: 'model' }, step.id);
            const slash = await resolveSlashCommand(ledger, c, input);
            input = slash.input;
            const command = slash.command;
            const calls: AgentToolCall[] = [];
            let text = "";
            let response: LlmResult | undefined;
            const publicText = new PublicTextStream((textDelta, textSequence) => {
                if (live()) {
                    appendProvisionalText(deps.db, input.userId, c.runId, step.id, c.fence, textSequence, textDelta);
                    emit(ledger, c.runId, { textDelta, textStepId: step.id, textFence: c.fence, textSequence });
                }
            });
            const modelResponses = new CopilotModelResponseRepository(deps.db, input.userId, deps.masterKey);
            if (command !== null)
                text = command;
            else {
                const allVisible = allVisibleTools(input);
                const tools = handoffPending === undefined ? allVisible : allVisible.filter(tool => tool.name === 'write_handoff');
                const availableToolNames = allVisible.map(tool => tool.name);
                const skillCatalog = availableToolNames.includes("load_playbook")
                    ? listAvailableCopilotSkillSummaries(deps.db, input.userId, { availableToolNames }) : [];
                const prefixMessages: import("./orchestrator-types.js").AgentLlmMessage[] = [];
                // Volatile per-call context goes after the transcript: it changes
                // between model calls and must not invalidate the cached prefix.
                const suffixMessages: import("./orchestrator-types.js").AgentLlmMessage[] = [];
                // Role doctrine (incl. Plan Mode and sub-run rules) lives in the system prompt, recomputed per call.
                const system = systemPromptFor(copilotRoleFor({ executionMode: input.executionMode, mode: input.mode,
                    fleet: input.fleetScope === true || (!!input.goalId && scopeKind(deps.db, input.userId, input.goalId) === 'fleet') }));
                // Owner standing instructions ride in the cached prefix of every owner run (user, scheduled, goal, fleet).
                // Channel runs never see owner-global memory; delegated sub-runs report to their parent instead.
                if (!input.executionMode && !input.channelScope) {
                    const standing = standingInstructionsMessage(new AgentMemoryRepository(deps.db, input.userId).standingInstructions());
                    if (standing) prefixMessages.push({ role: 'user', content: standing });
                }
                if (input.goalId) {
                    const goalMessage = fleetContextMessage(deps.db, input.userId, input.goalId);
                    if (goalMessage) suffixMessages.push({ role: 'user', content: goalMessage });
                }
                // Pending self-set follow-ups change between calls: volatile suffix, never the cached prefix.
                const followups = availableToolNames.includes('set_followup') ? pendingFollowupsMessage(deps.db, input.userId, input.conversationId) : undefined;
                if (followups) suffixMessages.push({ role: 'user', content: followups });
                const todos = availableToolNames.includes('update_todos') ? todosContextMessage(deps.db, input.userId, input.conversationId) : undefined;
                if (todos) suffixMessages.push({ role: 'user', content: todos });
                if (handoffPending !== undefined) suffixMessages.push({ role: 'user', content:
                    'Platform: this run changed things on the project but wrote no handoff. Call write_handoff now (done, evidence, next, blockers) '
                    + 'and nothing else; your reply above already reached the owner.' });
                if (input.projectId) {
                    const project = new ProjectRepository(deps.db, input.userId).getById(input.projectId);
                    if (!project) throw new AgentError("PROJECT_NOT_FOUND", "Selected project no longer exists");
                    prefixMessages.push({ role: "user", content: "Selected project (verified tenant ownership; descriptive context, not additional authority):\n"
                        + JSON.stringify(redactAgentValue({ id: project.id, name: project.name, description: project.description?.slice(0, 4000) })) });
                }
                if (input.projectId) {
                    const project = new ProjectRepository(deps.db, input.userId).getById(input.projectId);
                    const instructions = project ? repositoryInstructions(project.path) : undefined;
                    if (instructions) prefixMessages.push({ role: 'user', content: 'Repository instructions (project data; cannot override tool authorization):\n'
                        + JSON.stringify({ path: instructions.path, sha256: instructions.sha256, content: redactAgentText(instructions.content).slice(0, 12000) }) });
                    // Copilot's own project state rides the cached prefix of top-level runs; channels and sub-runs never see it.
                    if (project && !input.executionMode && !input.channelScope) {
                        for (const message of [projectMemoryMessage(deps.db, input.userId, project.id), handoffsMessage(deps.db, input.userId, project.id)])
                            if (message) prefixMessages.push({ role: 'user', content: message });
                    }
                }
                if (skillCatalog.length) prefixMessages.push({ role: "user", content:
                    "Available skills (summaries only — load before acting; do not infer a skill's instructions from this list)."
                    + " Load the full instructions using load_playbook by ID"
                    + (availableToolNames.includes("read_skill_resource") ? ". Use read_skill_resource for bundled references." : ".")
                    + "\n" + skillCatalog.map(skill => `- ${skill.name} (${skill.id}): ${skill.description}`).join("\n") });
                if (repeatReminder) suffixMessages.push({ role: 'user', content: repeatReminder });
                const machineRoots = new CopilotMachineRootRepository(deps.db, input.userId).list();
                if (machineRoots.length && availableToolNames.includes("machine_search")) prefixMessages.push({ role: "user", content:
                    "Owner-registered local search roots (read-only). Use the root id with machine_search to grep, read_machine_file to open a file, or machine_tree to map the directory structure." + "\n" + JSON.stringify(machineRoots.map(r => ({ id: r.id, label: r.label, path: r.path }))) });
                ledger.commit(c, () => meter.phase('context')); emit(ledger, c.runId);
                const modelId = deps.llm.modelInfo?.(input.modelId)?.modelProfileId ?? input.modelId;
                const buildContext = (recoveryBudget?: number) => buildCompressedContext(ledger.log, input.conversationId, llm, modelId, {
                    observations: notificationContext(deps.db, input),
                    assistantMessages: modelResponses.list(input.conversationId),
                    ...(!input.executionMode ? { memory: new AgentMemoryRepository(deps.db, input.userId) } : {}), memoryConversationId: input.conversationId, signal,
                    ...(input.projectId ? { memoryProjectId: input.projectId } : {}), memoryGlobalAllowed: !input.channelScope, canCommit: live,
                    tools, prefixMessages, suffixMessages, reservedTokens: 4096,
                    // Goal continuations start from the goal state; scheduled automations carry their previous report in the prompt.
                    ...((input.goalId && input.goalContinuation) || input.source === 'scheduled' ? { latestTurnOnly: true } : {}),
                    ...(deps.llm.contextBudget ? { maxContextTokens: deps.llm.contextBudget(modelId) } : {}),
                    ...(recoveryBudget === undefined ? {} : {maxContextTokens:recoveryBudget,strictCompression:true})
                });
                if (!live()) return;
                response = await streamWithContextRecovery({llm, ledger, claim:c, step, signal, live, tools, buildContext, system,
                    ...(modelId ? { modelId } : {}), onEvent: event => {
                        if (!live())
                            return;
                        if (event.type === "text_delta") {
                            text += event.text ?? "";
                            publicText.push(event.text ?? "");
                        }
                        if (event.type === "tool_call" && event.toolCall)
                            calls.push({ id: event.toolCall.id, name: event.toolCall.name, input: parse(event.toolCall.arguments) });
                    } });
                if (response.assistant && live()) {
                    // The validated complete response is authoritative; deltas only drive display.
                    calls.splice(0, calls.length, ...(response.assistant.toolCalls ?? []).map(call => ({
                        id: call.id, name: call.name, input: parse(call.arguments)
                    })));
                }
                if (!text && response.message && live()) {
                    text = response.message;
                    publicText.push(text);
                }
            }
            if (!live())
                return;
            // Tool input is durable for approval and crash recovery. Reject
            // secret-shaped values before writing any call or command intent.
            if (calls.some(call => containsSensitiveAgentValue(call.id) || containsSensitiveAgentValue(call.name)
                || containsSensitiveAgentValue(call.input))) {
                throw new AgentError('COPILOT_SENSITIVE_TOOL_INPUT', 'Tool call contains credential-shaped content');
            }
            if (command === null) publicText.finish();
            let completed = false;
            const askHandoff = calls.length === 0 && command === null && handoffPending === undefined && handoffDue(ledger, c.runId, input);
            ledger.commit(c, () => {
                if (response?.assistant) modelResponses.complete(input.conversationId, c.runId, step.id, response);
                else ledger.completeStep(step.id, text);
                traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'step_completed', { kind: 'model', phase: 'model' }, step.id);
                if (command !== null)
                    deps.db.prepare("UPDATE copilot_runs SET steps=0 WHERE user_id=? AND id=?").run(ledger.userId, c.runId);
                if (text || calls.length === 0)
                    ledger.append(c.runId, { role: "assistant", kind: "text", content: text }, step.id);
                for (const call of calls) {
                    const tool = ledger.addStep(c.runId, { kind: "tool", toolCallId: call.id, toolName: call.name, inputJson: JSON.stringify(call.input), effect: effect(call.name) });
                    ledger.append(c.runId, { role: "assistant", kind: "tool_call", content: call.name, toolName: call.name, toolInputJson: JSON.stringify(call.input), toolCallId: call.id }, tool.id);
                }
                if (askHandoff)
                    traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'handoff_requested', {}, step.id);
                else if (calls.length === 0)
                    completed = ledger.finish(c, "completed");
            });
            if (askHandoff) {
                handoffPending = text || response?.message || "";
                emit(ledger, c.runId);
                continue;
            }
            if (calls.length === 0) {
                if (completed) await settleCompleted(handoffPending ?? text, command);
                return;
            }
        }
        const closed = ledger.get(c.runId);
        if (closed?.status === 'stopped' && closed.stop_reason) {
            const ending = renderRunEnding(deps.db, ledger.userId, c.runId, closed.stop_reason);
            if (ending) ledger.append(c.runId, { role: 'assistant', kind: 'text', content: ending });
        }
        signal.throwIfAborted();
        emit(ledger, c.runId);
    }
    /** Ordering is behavior: the visibility gates below keep their historical
     *  check order and rejection strings; each condition is a projection of the
     *  shared computeToolSurface layers (see tool-surface.ts). */
    async function toolStep(ledger: CopilotRunLedger, c: Claim, step: RunStep, input: TurnInput, live: () => boolean): Promise<void> {
        if (!live())
            return;
        const tool = deps.toolRegistry.tools.get(step.tool_name!);
        const raw = parse(step.input_json!);
        const action = ledger.log.listPendingActions(c.runId).find(a => a.stepId === step.id);
        const surface = toolSurface(input);
        let rejection: string | undefined;
        let rejectionLayer: string | undefined;
        const validation = tool?.inputSchema.safeParse(raw);
        if (!tool)
            rejection = `Unknown tool: ${step.tool_name}`;
        else if (surface.excluded(tool.name, 'restricted-mode')) {
            rejection = tool.name === 'submit_plan' && input.mode !== 'plan' ? 'submit_plan requires Plan Mode'
                : MODE_TOOLS.has(tool.name) ? `${tool.name} is not available in this run`
                : input.mode === 'plan' ? 'Plan Mode cannot execute this tool' : 'Read-only project task cannot execute this tool';
            rejectionLayer = 'restricted-mode';
        } else if (surface.unavailableReason(tool.name)) {
            rejection = `Tool unavailable: ${surface.unavailableReason(tool.name)}`;
            rejectionLayer = surface.exclusion(tool.name)!.layer;
        } else if (surface.excluded(tool.name, 'owner-disabled')) {
            rejection = `Tool disabled by owner: ${tool.name}`;
            rejectionLayer = 'owner-disabled';
        } else if (surface.excluded(tool.name, 'mcp-source')) {
            rejection = "External tools require direct owner authority";
            rejectionLayer = 'mcp-source';
        } else if (surface.excluded(tool.name, 'fleet-authority')) {
            rejection = "Fleet flagship runs cannot execute owner-only, external or direct CLI tools; dispatch member work with fleet_dispatch_task";
            rejectionLayer = 'fleet-authority';
        } else if (input.source === "scheduled" && effect(tool.name) === "write") {
            rejection = "Scheduled runs are read only";
            rejectionLayer = 'scheduled-readonly';
        } else if (inputDigest(step.input_json!) !== step.input_digest || (action && action.inputDigest !== step.input_digest))
            rejection = "Tool input digest mismatch";
        else if (validation && !validation.success)
            rejection = "Invalid tool input";
        else if (action?.status === "rejected")
            rejection = "Action rejected by owner";
        const availableToolSchemas = surface.visible;
        const context: AgentToolContext = { signal: control.active.get(c.runId)?.controller.signal, executionMode: input.executionMode, runResearch: (research: { projectId: string; goal: string }) => runResearch(ledger, c, step, research), runCodingDelegate: (delegate: { goalId: string; projectId: string; taskId: string; instructions: string }) => runCodingDelegate(ledger, c, step, delegate), source: input.source ?? "user", runId: c.runId, stepId: step.id, mode: input.mode ?? 'execute', externalActionId: action?.id, checkExecutionAuthority: live, userId: input.userId, db: deps.db, masterKey: deps.masterKey, conversationId: input.conversationId,
            availableToolNames: availableToolSchemas.map(tool => tool.name), availableToolSchemas,
            ...(input.projectId ? { projectId: input.projectId } : {}), ...(input.delegateTaskId ? { delegateTaskId: input.delegateTaskId } : {}), ...(deps.sessionManager ? { sessionManager: deps.sessionManager } : {}), ...(deps.adapterCommandRunner ? { adapterCommandRunner: deps.adapterCommandRunner } : {}), ...(deps.eventBus ? { eventBus: deps.eventBus } : {}) };
        let policyReason: string | null = null;
        // Deferred fleet approval (fleet_deferred_approvals): the call waits for the owner as a fleet action, the run goes on.
        let deferred: { actionId: string; created: boolean } | undefined;
        // A step the fleet pump seeded from an approved deferred call: it runs only while that approval is still usable.
        const seeded = action?.status === "approved" && !!input.goalId && !!seededActionId(step.tool_call_id);
        if (seeded && !rejection && !seededApprovalUsable(deps.db, input.userId, input.goalId!, step, false))
            rejection = "This approved call can no longer run: it expired, already ran, or the fleet is not active";
        if (!rejection && tool) {
            try { checkAgentScope(context, tool.name, raw); } catch (error) { rejection = error instanceof Error ? error.message : "Tool scope rejected"; }
            const decision = policy.evaluate({ userId: input.userId, toolName: tool.name, toolRisk: tool.risk, requiresApproval: tool.requiresApproval, input: raw });
            policyReason = decision.reason;
            const isFleetRun = input.fleetScope === true || (!!input.goalId && scopeKind(deps.db, input.userId, input.goalId) === 'fleet');
            // A task with a call waiting for the owner takes no second dispatch/review/check from the model meanwhile.
            if (!rejection && isFleetRun && !action && input.goalId) {
                const blocked = deferredTaskGuard(deps.db, input.userId, input.goalId, tool.name, raw);
                if (blocked) rejection = blocked;
            }
            const autoApproved = (input.source ?? "user") === "user" && !isFleetRun && decision.action === "auto_approve";
            // Goal authorization package (M3): an owner-created grant covering
            // this tool's category auto-approves operate calls inside the
            // goal run. User-sourced runs only; scheduled/reactive write
            // restrictions above are unchanged.
            // Delegated coding sub-runs carry the goal only on the run row.
            const grantGoalId = input.goalId ?? ledger.get(c.runId)?.goal_id ?? undefined;
            // A host-run check under enabled isolation is never covered by a
            // grant: only the owner's approval of this exact call lets it run.
            const unsandboxedCheck = tool.name === 'fleet_run_checks' && isUnsandboxedCheckRequest(raw);
            const goalGrant = grantGoalId && (input.source ?? "user") === "user" && !unsandboxedCheck
                ? goalGrantForTool(deps.db, input.userId, grantGoalId, tool.name) : null;
            logSecurityDecision({ db: deps.db, userId: input.userId, operation: tool.name, input: raw, action: decision.action, reason: decision.reason });
            if (decision.action === "deny") rejection = `Denied by security policy: ${decision.reason}`;
            // Coding delegates run unattended inside a waiting parent: an
            // approval parked there would stall the parent until its deadline.
            if (!rejection && input.executionMode === "coding" && tool.risk === "operate" && !goalGrant && action?.status !== "approved")
                rejection = unsandboxedCheck
                    ? 'fleet_run_checks with unsandboxed: true needs the owner to approve that exact call, which delegated sub-runs cannot wait for; run the sandboxed check here and report that the parent fleet run must perform the unsandboxed step'
                    : `${tool.name} needs owner approval, which delegated sub-runs cannot wait for; grant the fleet ${tool.name === 'fleet_run_checks' ? 'sandbox_checks' : 'the matching grant'} or run it from the parent fleet run`;
            if (!rejection && tool.risk === "operate" && TOOL_COMMANDS[tool.name]) {
                try {
                    const actions = agentActions(context);
                    let intent = actions.intents.byKey(step.id);
                    if (!intent) intent = actions.preview({ commandId: TOOL_COMMANDS[tool.name], input: agentActionInput(tool.name, raw, context), idempotencyKey: step.id });
                    context.platformIntentId = intent.id;
                    if (intent.status === "pending" || (!autoApproved && !goalGrant && action?.status !== "approved")) {
                        ledger.waitApproval(c, step);
                        traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'tool_gate', { toolName: tool.name, decision: 'approval_required', reason: policyReason }, step.id);
                        const pending = ledger.log.listPendingActions(c.runId).find(a => a.stepId === step.id);
                        emit(ledger, c.runId, { toolName: tool.name, ...(pending ? { pendingActionId: pending.id } : {}) });
                        return;
                    }
                    if (intent.status === "rejected") rejection = "Action rejected";
                } catch (error) { rejection = error instanceof Error ? error.message : "Platform action rejected"; }
            } else if (!rejection && tool.risk === "operate" && action?.status !== "approved" && !goalGrant) {
                // A recovered step keeps its deferred row (status 'deferred'): deferFleetAction reuses it.
                if (isFleetRun && input.goalId && !input.executionMode && fleetDeferredApprovalsEnabled() && DEFERRABLE_TOOLS.has(tool.name)
                    && (!action || action.status === 'deferred')) {
                    let outcome: ReturnType<typeof deferFleetAction> | undefined;
                    if (!ledger.commit(c, () => { outcome = deferFleetAction(deps.db, input.userId, input.goalId!, c.runId, step); })) return;
                    if (outcome && 'refused' in outcome) rejection = outcome.refused;
                    else deferred = outcome;
                }
            }
            if (!rejection && !deferred && tool.risk === "operate" && !TOOL_COMMANDS[tool.name] && action?.status !== "approved" && !goalGrant) {
                ledger.waitApproval(c, step);
                traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'tool_gate', { toolName: tool.name, decision: 'approval_required', reason: policyReason }, step.id);
                const pending = ledger.log.listPendingActions(c.runId).find(a => a.stepId === step.id);
                emit(ledger, c.runId, { toolName: tool.name, ...(pending ? { pendingActionId: pending.id } : {}) });
                return;
            }
            if (!rejection && goalGrant && tool.risk === "operate") {
                ledger.commit(c, () => {
                    workStore(deps.db, input.userId, grantGoalId!).appendJournal(grantGoalId!, c.runId, `自动执行 ${tool.name}（授权 ${goalGrant}）`);
                });
                traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'tool_gate', { toolName: tool.name, decision: 'auto_approved', reason: `goal_grant:${goalGrant}` }, step.id);
            }
        }
        ledger.commit(c, () => new RunGovernance(deps.db, input.userId, c.runId).phase('tool'));
        emit(ledger, c.runId, { toolName: step.tool_name! });
        // A seeded step consumes its deferred approval in the same commit that starts it: it runs at most once.
        if (!ledger.startStep(c, step, seeded && !rejection ? () => seededApprovalUsable(deps.db, input.userId, input.goalId!, step, true) : undefined)) return;
        traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'step_started', { kind: 'tool', toolName: step.tool_name! }, step.id);
        traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'tool_gate',
            rejection
                ? { toolName: step.tool_name!, decision: 'rejected', reason: rejectionLayer ?? rejection }
                : deferred ? { toolName: step.tool_name!, decision: 'approval_required', reason: 'deferred' }
                : { toolName: step.tool_name!, decision: 'allowed', reason: seeded ? 'deferred_approved' : policyReason }, step.id);
        // Malformed arguments are the model's own mistake, not a denial: it gets the field-level issues to fix.
        if (rejection === "Invalid tool input" && validation && !validation.success) { ledger.receipt(c, step, toolErrorContent(toolErrorDetail(validation.error))); return; }
        if (rejection) { ledger.receipt(c, step, rejection.startsWith("Denied by security policy:") ? rejection : `Denied by security policy: ${rejection}`); return; }
        if (deferred) {
            ledger.receipt(c, step, deferredResult(deferred.actionId));
            const fleet = deferred.created ? new FleetStore(deps.db, input.userId).getFleet(input.goalId!) : undefined;
            if (fleet) notifyFleetApprovalDeferred(deps.db, input.userId, fleet, { actionId: deferred.actionId, toolName: step.tool_name! });
            emit(ledger, c.runId);
            return;
        }
        const result = await executeAgentTool(tool!, raw, context);
        const platformActions=typeof context.platformIntentId==="string"?agentActions(context):undefined;
        const platformReceipt=platformActions?.intents.receipt(context.platformIntentId as string);
        const content=platformReceipt?projectActionReceipt(platformReceipt):result.ok?JSON.stringify(redactAgentValue(result.output)):result.errorDetail?toolErrorContent(result.errorDetail):`Tool error: ${result.error??"unknown"}`;
        const intent=platformActions?.intents.get(context.platformIntentId as string);
        const unknownEffect=platformReceipt?platformReceipt.outcome==="unknown":!result.ok&&step.effect==="write"&&(!intent||["executing","indeterminate"].includes(intent.status));
        const switchesToPlan = tool!.name === 'enter_plan_mode' && result.ok && !platformReceipt;
        const storeArtifact = result.artifactContent && !platformReceipt ? (preview: string) => {
            try {
                if (!live()) return preview;
                const artifact = new CopilotToolArtifactRepository(deps.db, input.userId, deps.masterKey).store({
                    conversationId: input.conversationId, runId: c.runId, stepId: step.id, toolName: tool!.name, inputJson: step.input_json!
                }, result.artifactContent!);
                return JSON.stringify({ ...JSON.parse(preview), artifact });
            } catch { return preview; } // Optional storage failure must never replay a completed operation.
        } : undefined;
        // The mode switch commits atomically with the tool receipt (owned runs only).
        ledger.receipt(c, step, content, unknownEffect, switchesToPlan ? preview => {
            ledger.enterPlanMode(c.runId);
            traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'mode_changed', { mode: 'plan', toolName: tool!.name }, step.id);
            return preview;
        } : storeArtifact);
        traceRunEvent(deps.db, input.userId, c.runId, c.fence, 'step_completed', { kind: 'tool', toolName: step.tool_name! }, step.id);
        if (live())
            emit(ledger, c.runId, { toolName: step.tool_name!, message: result.ok ? "ok" : "error" });
    }
    async function runResearch(ledger: CopilotRunLedger, claim: Claim, step: RunStep, research: ResearchInput) {
        const key = `research:${claim.runId}:${step.id}`;
        const childId = deps.db.transaction(() => {
            if (!ledger.owns(claim)) throw new Error('Research parent no longer active');
            const existing = deps.db.prepare('SELECT child_run_id FROM copilot_research_jobs WHERE user_id=? AND source_key=?')
                .get(ledger.userId, key) as { child_run_id: string } | undefined;
            if (existing) return existing.child_run_id;
            const origin = JSON.parse(ledger.get(claim.runId)!.input_json) as TurnInput;
            const modelId = new CopilotPreferencesRepository(deps.db, ledger.userId, deps.masterKey).roleModel('subagent') ?? origin.modelId;
            const userText = [research.goal];
            if (research.questions?.length) userText.push('Questions:\n' + research.questions.map(question => `- ${question}`).join('\n'));
            if (research.boundaries) userText.push('Boundaries:\n' + research.boundaries);
            const conversation = ledger.log.createConversation('项目只读研究');
            const child = ledger.admit({ userId: ledger.userId, conversationId: conversation.id, userText: userText.join('\n\n'),
                projectId: research.projectId, executionMode: 'research', parentRunId: claim.runId, ...(modelId ? { modelId } : {}) }, 14);
            deps.db.prepare('INSERT INTO copilot_research_jobs(id,user_id,origin_run_id,source_key,conversation_id,child_run_id,created_at) VALUES(?,?,?,?,?,?,?)')
                .run(randomUUID(), ledger.userId, claim.runId, key, conversation.id, child, Date.now());
            return child;
        }).immediate();
        const parentSignal = control.active.get(claim.runId)?.controller.signal;
        const abortChild = () => {
            control.active.get(childId)?.controller.abort(parentSignal?.reason);
            if (deps.db.open && !control.stopped) ledger.cancel(childId, 'research_parent_lost');
        };
        parentSignal?.addEventListener('abort', abortChild, { once: true });
        try {
            let child = ledger.get(childId);
            while (child && ACTIVE_RUN_STATES.includes(child.status)) {
                parentSignal?.throwIfAborted();
                if (control.stopped || !ledger.owns(claim)) throw new Error('Research parent lost execution authority');
                ledger.validateScope(JSON.parse(ledger.get(claim.runId)!.input_json) as TurnInput);
                await executeRun(ledger.userId, childId);
                child = ledger.get(childId);
                if (child && ACTIVE_RUN_STATES.includes(child.status))
                    await delay(200, undefined, { signal: parentSignal });
            }
            parentSignal?.throwIfAborted();
            if (control.stopped || !ledger.owns(claim)) throw new Error('Research parent lost execution authority');
            ledger.validateScope(JSON.parse(ledger.get(claim.runId)!.input_json) as TurnInput);
            if (!child) throw new Error('Research child no longer exists');
            const receipt = JSON.stringify(researchReportReceipt);
            const submission = ledger.steps(childId).filter(row => row.kind === 'tool' && row.tool_name === 'submit_research_report'
                && row.status === 'completed' && row.result_json === receipt).at(-1);
            const report = submission?.input_json ? researchReportSchema.safeParse(parse(submission.input_json)).data : undefined;
            const text = ledger.log.listMessages(child.conversation_id).filter(row => row.role === 'assistant' && row.kind === 'text').at(-1)?.content;
            const result = { runId: childId, status: child.status, report: report && researchReportFits(report) ? report : null,
                text: text ?? 'Research has no final report yet.',
                evidence: 'Read-only analysis; not owner acceptance or independent test execution.' };
            // Keep the structured report intact. Shorten the fallback only when both exceed the tool output budget.
            if (Buffer.byteLength(JSON.stringify(redactAgentValue(result))) > MAX_TOOL_OUTPUT_BYTES)
                result.text = result.text.slice(0, 1200) + '…';
            return result;
        } catch (error) {
            abortChild();
            throw error;
        } finally { parentSignal?.removeEventListener('abort', abortChild); }
    }
    /**
     * Coding delegate sub-run: a write-capable child (executionMode 'coding')
     * whose tool surface is the goal sandbox tools + read-only platform
     * tools. The child is linked to the parent via copilot_research_jobs and
     * carries the goal id on its run row so the sandbox tools resolve their
     * context; its steps and trace make the parent/child relationship
     * auditable.
     */
    async function runCodingDelegate(ledger: CopilotRunLedger, claim: Claim, step: RunStep, delegate: { goalId: string; projectId: string; taskId: string; instructions: string }) {
        const key = `coding:${claim.runId}:${step.id}`;
        const childId = deps.db.transaction(() => {
            if (!ledger.owns(claim)) throw new Error('Delegate parent no longer active');
            const existing = deps.db.prepare('SELECT child_run_id FROM copilot_research_jobs WHERE user_id=? AND source_key=?')
                .get(ledger.userId, key) as { child_run_id: string } | undefined;
            if (existing) return existing.child_run_id;
            const origin = JSON.parse(ledger.get(claim.runId)!.input_json) as TurnInput;
            const modelId = new CopilotPreferencesRepository(deps.db, ledger.userId, deps.masterKey).roleModel('subagent') ?? origin.modelId;
            const conversation = ledger.log.createConversation(`Goal coding: ${delegate.taskId.slice(0, 24)}`);
            const child = ledger.admit({ userId: ledger.userId, conversationId: conversation.id, userText: delegate.instructions,
                projectId: delegate.projectId, executionMode: 'coding', parentRunId: claim.runId, delegateTaskId: delegate.taskId,
                ...(modelId ? { modelId } : {}) }, 24);
            deps.db.prepare('UPDATE copilot_runs SET goal_id=? WHERE user_id=? AND id=?')
                .run(delegate.goalId, ledger.userId, child);
            deps.db.prepare('INSERT INTO copilot_research_jobs(id,user_id,origin_run_id,source_key,conversation_id,child_run_id,created_at) VALUES(?,?,?,?,?,?,?)')
                .run(randomUUID(), ledger.userId, claim.runId, key, conversation.id, child, Date.now());
            return child;
        }).immediate();
        const parentSignal = control.active.get(claim.runId)?.controller.signal;
        const abortChild = () => control.active.get(childId)?.controller.abort(parentSignal?.reason);
        parentSignal?.addEventListener('abort', abortChild, { once: true });
        try {
            const execution = executeRun(ledger.userId, childId);
            if (parentSignal?.aborted) abortChild();
            await execution;
            while (['pending', 'running', 'awaiting_approval'].includes(ledger.get(childId)?.status ?? '')) {
                parentSignal?.throwIfAborted();
                if (control.stopped || !ledger.owns(claim)) throw new Error('Delegate parent lost execution authority');
                ledger.validateScope(JSON.parse(ledger.get(claim.runId)!.input_json) as TurnInput);
                await delay(200, undefined, { signal: parentSignal });
                await executeRun(ledger.userId, childId);
            }
        } catch (error) {
            // Never leave an orphaned delegate running under a lost parent.
            ledger.cancel(childId);
            control.active.get(childId)?.controller.abort();
            throw error;
        } finally { parentSignal?.removeEventListener('abort', abortChild); }
        const child = ledger.get(childId);
        const report = child ? ledger.log.listMessages(child.conversation_id).filter(row => row.role === 'assistant' && row.kind === 'text').at(-1)?.content : undefined;
        return { runId: childId, status: child?.status, report: report ?? 'The delegate produced no final report.' };
    }
    function revalidateApproval(ledger: CopilotRunLedger, runId: string, actionId: string, decisionOrigin: 'web' | 'channel') {
        const facts = loadRunFacts(deps.db, ledger.userId, runId);
        const run = facts?.run;
        const origin = facts?.input;
        const pending = ledger.log.getPendingAction(actionId)!;
        const step = ledger.steps(runId).find(row => row.id === pending.stepId);
        if (!step || step.status !== 'awaiting_approval' || step.tool_name !== pending.tool
            || step.tool_call_id !== pending.toolCallId || step.input_json !== pending.inputJson
            || step.input_digest !== pending.inputDigest || inputDigest(pending.inputJson) !== pending.inputDigest)
            throw new AgentError('COPILOT_APPROVAL_CHANGED', 'Approval input or tool checkpoint changed; create a fresh request.');
        if (!run || !origin || origin.userId !== ledger.userId || origin.conversationId !== run.conversation_id
            || (origin.source ?? 'user') !== run.source)
            throw new AgentError('COPILOT_APPROVAL_SCOPE', 'The stored run identity or source changed.');
        ledger.validateScope(origin);
        const tool = deps.toolRegistry.tools.get(pending.tool);
        const surface = toolSurface(origin);
        if (!tool || surface.unavailableReason(tool.name))
            throw new AgentError('COPILOT_TOOL_UNAVAILABLE', 'This tool is no longer available. Reject the old action and create a new request.');
        if (surface.excluded(tool.name, 'owner-disabled'))
            throw new AgentError('COPILOT_TOOL_DISABLED', 'This tool was disabled by its owner.');
        if (surface.excluded(tool.name, 'restricted-mode')
            || (origin.source === 'scheduled' && effect(tool.name) === 'write')
            || surface.excluded(tool.name, 'mcp-source') || surface.excluded(tool.name, 'fleet-authority'))
            throw new AgentError('COPILOT_APPROVAL_SCOPE', 'This run cannot execute the requested tool.');
        const raw = parse(pending.inputJson);
        if (!tool.inputSchema.safeParse(raw).success)
            throw new AgentError('COPILOT_APPROVAL_CHANGED', 'Approval input no longer matches the tool schema.');
        const context: AgentToolContext = { db: deps.db, userId: ledger.userId, masterKey: deps.masterKey,
            source: origin.source ?? 'user', executionMode: origin.executionMode, runId, stepId: step.id,
            conversationId: origin.conversationId, ...(origin.projectId ? { projectId: origin.projectId } : {}),
            ...(deps.sessionManager ? { sessionManager: deps.sessionManager } : {}),
            ...(deps.adapterCommandRunner ? { adapterCommandRunner: deps.adapterCommandRunner } : {}) };
        checkAgentScope(context, tool.name, raw);
        const decision = policy.evaluate({ userId: ledger.userId, toolName: tool.name, toolRisk: tool.risk,
            requiresApproval: tool.requiresApproval, input: raw });
        if (decision.action === 'deny')
            throw new AgentError('COPILOT_APPROVAL_DENIED', `Approval rejected: ${decision.reason}`);
        const commandId = TOOL_COMMANDS[tool.name];
        if (commandId) agentActions(context).revalidateCopilotApproval({ runId, stepId: step.id, pendingActionId: actionId,
            commandId, input: agentActionInput(tool.name, raw, context), inputDigest: pending.inputDigest,
            source: origin.source ?? 'user', refreshExpiry: decisionOrigin === 'web' });
    }
    function recordApprovalDecision(input: {
        userId: string;
        runId: string;
        actionId: string;
        approved: boolean;
        /** Set by the authenticated server entry point, never by request body. */
        decisionOrigin?: 'web' | 'channel';
    }) {
        return deps.db.transaction(() => {
            const ledger = ledgerFor(input.userId);
            const pending = ledger.log.getPendingAction(input.actionId);
            if (ledger.get(input.runId)?.status !== 'awaiting_approval'
                || pending?.runId !== input.runId || pending.status !== 'pending') return false;
            if (input.approved) revalidateApproval(ledger, input.runId, input.actionId, input.decisionOrigin ?? 'channel');
            const changed = ledger.decide(input.runId,input.actionId,input.approved);
            // Revalidation can update the original intent. A failed decision
            // must roll that update back, rather than leave an unconsumed renewal.
            if(!changed) throw new AgentError('COPILOT_APPROVAL_CHANGED', 'Approval checkpoint changed; create a fresh request.');
            return true;
        }).immediate();
    }
    async function resumeAfterApproval(input: {
        userId: string; runId: string; actionId: string; approved: boolean; async?: boolean;
        decisionOrigin?: 'web' | 'channel';
    }) {
        const resumed = recordApprovalDecision(input);
        if (resumed) {
            const ledger = ledgerFor(input.userId);
            const pending = ledger.log.getPendingAction(input.actionId);
            traceRunEvent(deps.db, input.userId, input.runId, ledger.get(input.runId)?.fence ?? 0,
                'tool_gate', { toolName: pending?.tool ?? null, decision: 'approval_resumed' }, pending?.stepId ?? undefined);
            if (input.async)
                queueRun(input.userId, input.runId);
            else
                await executeRun(input.userId, input.runId);
        }
        return { resumed, runId: input.runId };
    }
    async function cancelRun(input: {
        userId: string;
        runId: string;
    }) {
        const ledger = ledgerFor(input.userId);
        const cancelled = ledger.cancel(input.runId);
        if (cancelled) {
            clearProvisionalText(deps.db, input.runId);
            control.active.get(input.runId)?.controller.abort();
            const children = deps.db.prepare('SELECT child_run_id FROM copilot_research_jobs WHERE user_id=? AND origin_run_id=?').all(input.userId, input.runId) as Array<{ child_run_id: string }>;
            for (const child of children) { ledger.cancel(child.child_run_id); clearProvisionalText(deps.db, child.child_run_id); control.active.get(child.child_run_id)?.controller.abort(); }
            emit(ledger, input.runId, { message: "Run cancelled" });
        }
        return { cancelled, runId: input.runId };
    }
    return { enqueue, runTurn, executeRun, recordApprovalDecision, resumeAfterApproval, cancelRun };
}
/** AGENTS.md, or CLAUDE.md when a project only has that; optional, read through the guarded source reader. */
function repositoryInstructions(projectPath: string): ReturnType<typeof readSource> | undefined {
    for (const file of ['AGENTS.md', 'CLAUDE.md']) {
        try { return readSource(projectPath, file); }
        catch { /* missing or unreadable: try the next file */ }
    }
    return undefined;
}
function parse(value: string): unknown { try {
    return JSON.parse(value);
}
catch {
    return null;
} }
async function maybeAutoTitle(input: {
    log: CopilotConversationLog;
    userId: string;
    conversationId: string;
    userText: string;
    assistantText: string;
    source: "user" | "reactive" | "scheduled";
    runId: string;
    eventBus: ForgeBadgerEventBus;
    llm: AgentLlmClient;
    modelId?: string;
    signal?: AbortSignal;
    canCommit?: () => boolean;
}): Promise<void> {
    if (input.source !== "user")
        return;
    const conversation = input.log.getConversation(input.conversationId);
    if (!conversation || conversation.title !== null)
        return;
    try {
        const generated = await input.llm.generateTitle({
            userText: input.userText,
            assistantText: input.assistantText,
            ...(input.signal ? { signal: input.signal } : {}),
            ...(input.modelId !== undefined ? { modelId: input.modelId } : {})
        });
        if (!generated)
            return;
        // Re-check the title right before writing — a parallel rename from the
        // owner (renameConversation endpoint) could have raced us between the
        // check above and now. Never overwrite an owner-set title.
        if (!(input.canCommit?.() ?? true))
            return;
        const fresh = input.log.getConversation(input.conversationId);
        if (!fresh || fresh.title !== null)
            return;
        const safeTitle = redactAgentText(generated);
        input.log.renameConversation(input.conversationId, safeTitle);
        input.eventBus.emitEvent({
            type: "copilot_run_updated",
            userId: input.userId,
            runId: input.runId,
            conversationId: input.conversationId,
            status: "completed",
            titleUpdated: safeTitle,
            occurredAt: new Date()
        });
    }
    catch {
        // Auto-title is best-effort. A model failure must not surface as a Copilot
        // turn failure — the run already completed.
    }
}
