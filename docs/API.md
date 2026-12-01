# ForgeBadger API Contract

> Status: MVP-10 local-first release-candidate slice | Date: 2026-05-11

This document summarizes the current REST and WebSocket contract. `docs/TECH-ARCHITECTURE.md` remains the full architecture reference.

Current Copilot authority (2026-09-26): migration 0105 retired Copilot Grants.
Older sections mentioning `/copilot/grants`, `grantId` or Grant-bound scope are
historical references, not active API contracts. Current authorization uses
tenant scope, tool policy, run origin and exact platform-action receipts.

Conversation context (2026-11-02): migration 0147 moved channel project context
from `channel_routes` to `copilot_conversations`. Channels only map external
chats to Copilot conversations; Web and channel runs share conversation project
scope, tool preferences, security policy and exact approvals.

## 1. Base Rules

- Base path: `/api/v1`
- Auth: `Authorization: Bearer <jwt>`
- Content type: `application/json`
- Next.js does not serve API routes. All API and WebSocket behavior belongs to the Gateway service.

## 2. Response Envelope

This is the canonical API envelope. Gateway REST endpoints must return
this shape; frontend code should not consume alternate envelope variants.

Success:

```json
{
  "code": 0,
  "data": {},
  "message": ""
}
```

Error:

```json
{
  "code": 1,
  "message": "error description",
  "details": {}
}
```

HTTP status codes still carry transport semantics:

- `200` success
- `201` created
- `400` validation error
- `401` unauthenticated
- `403` unauthorized
- `404` not found
- `409` conflict
- `429` rate limited
- `500` server error
- `503` temporarily unavailable

## 3. REST Surface

### Host Directory Picker

- `GET /api/v1/system/desktop` returns `{ platform, directoryPickerSupported }`.
- `POST /api/v1/system/select-directory` opens a native folder-selection dialog
  on the Gateway host. Both endpoints require authentication.

Windows and macOS support directory picking; other platforms return
`{ supported: false, reason }`. A selected directory returns
`{ supported: true, path, cancelled: false }`; user cancellation returns
`{ supported: true, cancelled: true }` without changing the form's path.
The Windows dialog has a topmost owner so it can appear over the browser.
Windows launch failures and the 120-second dialog timeout return HTTP `500`
with the error envelope, rather than reporting cancellation. The web client
allows 130 seconds for this request and displays failures while keeping manual
path entry and retry available.

### Auth

- `POST /api/v1/auth/register`
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/reset-password`
- `POST /api/v1/auth/logout`
- `GET /api/v1/auth/me`
- `GET /api/v1/auth/bootstrap-status`
- `POST /api/v1/auth/local-bootstrap`

Auth user payloads include `id`, `email`, `role`, and `status`. The first
registered local user is bootstrapped as `admin`; later registrations default
to `user`. Disabled users cannot log in or refresh `/auth/me`.

`POST /api/v1/auth/register` accepts
`{ email, password, recoveryKey, inviteCode? }`. When the production Gateway
provides local account recovery, registration requires a direct loopback socket
without proxy-forwarding headers and a valid key from
`<FORGEBADGER_STATE_DIR>/account-recovery.key`. Validation does not consume or
rotate the key. Existing `off` and `invite` registration policies still apply;
invite mode requires both the local recovery key and a valid invite for users
after the initial administrator.

With `forgebadger start --local`, `GET /api/v1/auth/bootstrap-status` reports
whether local single-user sign-in is available. `POST /api/v1/auth/local-bootstrap`
signs in the sole active user, or creates the first administrator if the instance
is empty. Both endpoints require a direct loopback connection and a loopback
Gateway host header. Browser calls must come from the configured Web console
origin, including its port. Use the Web URL printed by `forgebadger start`.
Opening the registration page leaves first-account creation to the form.

`POST /api/v1/auth/reset-password` is an unauthenticated, local-owner recovery
route. It accepts `{ email, recoveryKey, newPassword }`, but only over a direct
loopback socket without `Forwarded`/`X-Forwarded-*` proxy evidence. The key is
read from `<FORGEBADGER_STATE_DIR>/account-recovery.key`; a successful reset
rotates that key, revokes every session for the account, and requires a normal
login with the new password. Unknown users, disabled users, and invalid keys
share the same generic `401` response. Recovery attempts are limited to five
per 15 minutes.

### Admin Users

- `GET /api/v1/admin/users`
- `PATCH /api/v1/admin/users/:id`

These endpoints require an active authenticated admin user. `GET` returns all
local users with role/status metadata. `PATCH` accepts:

```json
{
  "role": "admin",
  "status": "active"
}
```

`role` is `admin` or `user`; `status` is `active` or `disabled`. Admins cannot
demote or disable their own account. PRD-mentioned `editor` and `readonly`
roles are intentionally out of scope for the local-first MVP; see the role
model decision in `docs/TECH-ARCHITECTURE.md`ï¼äºãæ°æ®æ¨¡åè®¾è®¡,`users` è¡¨ç»æä¸æ³¨éï¼ã

### Dashboard

- `GET /api/v1/dashboard/summary`
- `GET /api/v1/dashboard/stats`
- `GET /api/v1/dashboard/health`

Dashboard endpoints are tenant scoped and auth protected. `summary` returns
aggregate counts for projects, sessions, running sessions, Agents, Skills,
models, API Keys, and templates, plus health items for Gateway, database,
project config, models, credentials, sessions, Agents, and Skills.

### Diagnostics

- `GET /api/v1/diagnostics/export`

Diagnostics export is authenticated, tenant scoped, and local-only. It returns a
redacted report with app version, Node/platform metadata, tenant resource
counts, dashboard health, adapter definitions/runtime modes, Copilot capability
metadata, Provider SSOT readiness summaries, Copilot memory entry/note counts,
safe Feishu integration capability state, and selected ForgeBadger environment
values. It never uploads telemetry and redacts key, token, password,
credential, authorization, `sk-*`, and `Bearer ...` values.
Provider SSOT diagnostics include only bounded counts and status metadata:
provider/model/credential totals, active/default counts, api format
distribution, and per-provider readiness summaries. Plaintext secrets, encrypted
secrets, credential previews, default headers, and foreign-tenant providers are
not included.

### Project Manager Ledger

The Project Manager Ledger is Gateway-owned ForgeBadger control-plane state. It
does not make Feishu or terminal sessions an authority for project-manager
state; terminal sessions may be referenced only by safe identifiers or evidence
references. (The legacy `feishuRefs` collaboration-metadata slot was retired in
migration `0083_drop_pm_feishu_refs`.)

Phase 4 introduces migration-backed durable state in
`packages/gateway/src/db/migrations/0022_project_manager_ledger.sql` with these
exact tables:

- `project_manager_goals`
- `project_manager_work_items`
- `project_manager_ledger_events`

Every project-manager table includes `user_id`. Project-scoped rows also
include `project_id`; this includes project goals, work items, and ledger
events. Repository methods must be constructed with the authenticated
`user_id`, must filter by `user_id` internally, and must include `project_id`
for project-scoped reads and mutations. Route handlers must also verify that
`:projectId` is visible to the authenticated user before returning or mutating
project-manager data.

Authenticated REST endpoints are mounted under the project-scoped prefix
`/api/v1/projects/:projectId/project-manager`:

- `GET /api/v1/projects/:projectId/project-manager/goal`
- `PUT /api/v1/projects/:projectId/project-manager/goal`
- `DELETE /api/v1/projects/:projectId/project-manager/goal` returns `{deleted}` and preserves work items. Updating or deleting a shared project goal requires `manage`.
- `GET /api/v1/projects/:projectId/project-manager/work-items`
- `POST /api/v1/projects/:projectId/project-manager/work-items`
- `POST /api/v1/projects/:projectId/project-manager/work-items/batch/status`
- `GET /api/v1/projects/:projectId/project-manager/task-packets`
- `GET /api/v1/projects/:projectId/project-manager/starter-packs`
- `POST /api/v1/projects/:projectId/project-manager/starter-packs/:packId/task-packet`
- `GET /api/v1/projects/:projectId/project-manager/work-items/:workItemId`
- `GET /api/v1/projects/:projectId/project-manager/work-items/:workItemId/task-packet`
- `POST /api/v1/projects/:projectId/project-manager/work-items/:workItemId/task-packet/session-link`
- `POST /api/v1/projects/:projectId/project-manager/work-items/:workItemId/task-packet/start`
- `PATCH /api/v1/projects/:projectId/project-manager/work-items/:workItemId`
- `PATCH /api/v1/projects/:projectId/project-manager/work-items/:workItemId/status`
- `POST /api/v1/projects/:projectId/project-manager/work-items/:workItemId/evidence`
- `DELETE /api/v1/projects/:projectId/project-manager/work-items/:workItemId`
- `GET /api/v1/projects/:projectId/project-manager/stages`
- `POST /api/v1/projects/:projectId/project-manager/stages`
- `POST /api/v1/projects/:projectId/project-manager/stages/seed-template`
- `POST /api/v1/projects/:projectId/project-manager/stages/reorder`
- `PATCH /api/v1/projects/:projectId/project-manager/stages/:stageId`
- `DELETE /api/v1/projects/:projectId/project-manager/stages/:stageId`
- `GET /api/v1/projects/:projectId/project-manager/work-item-links`
- `POST /api/v1/projects/:projectId/project-manager/work-items/:workItemId/dependencies`
- `DELETE /api/v1/projects/:projectId/project-manager/work-items/:workItemId/dependencies/:blockerWorkItemId`
- `GET /api/v1/projects/:projectId/project-manager/ledger`

Development stages and work-item dependencies are durable state introduced by
`packages/gateway/src/db/migrations/0045_dev_task_stages.sql`:

- `project_manager_stages` â ordered SDLC lanes (`position`, status
  `active` / `completed` / `archived`). `POST /stages/seed-template` creates
  the standard éæ±åæ â æ¶æè®¾è®¡ â ç¼ç å®ç° â æµè¯éªè¯ â åå¸äº¤ä» flow once
  per project; `POST /stages/reorder` requires the exact stage id set and
  rewrites sequential positions; deleting a stage moves its work items back
  to the backlog (`stage_id = NULL`).
- `project_manager_work_items.stage_id` â optional stage assignment settable
  through work-item create/patch (`stageId`, `null` clears).
- `project_manager_work_item_links` â blocked-by edges
  (`blocker_work_item_id` blocks `blocked_work_item_id`) with a unique pair
  index. Self links, duplicates, and direct or transitive cycles are rejected
  (`400`); deleting a work item removes its links. Stage and dependency
  mutations write `stage_created` / `stage_updated` / `stage_deleted` /
  `dependency_added` / `dependency_removed` ledger events.

All Project Manager Ledger REST endpoints use the canonical ForgeBadger response
envelope. Success responses return:

```json
{
  "code": 0,
  "data": {},
  "message": ""
}
```

Error responses return:

```json
{
  "code": 1,
  "message": "error description",
  "details": {}
}
```

Inputs are zod validated at the Gateway boundary. Invalid `projectId`,
`workItemId`, pagination, status, evidence, or goal payloads return `400` with
the error envelope. Missing or cross-tenant projects and work items return
`404` without leaking whether another tenant owns the resource.

`POST /work-items` accepts either an omitted `status` or an explicit `todo`;
any other initial status returns `400`. The repository always persists a new
work item as `todo`. Moving it to another state requires a separate
`PATCH /work-items/:workItemId/status` mutation so the normal transition,
evidence, ledger, and audit guards cannot be bypassed during creation.

The Web create-work-item dialog does not collect or send initial evidence.
Evidence is attached later from the work-item detail and
acceptance flow through `POST /work-items/:workItemId/evidence`. The lower-level
Gateway create contract still accepts bounded `evidenceRefs`
as compatibility metadata for historical records and approved integrations;
their database and DTO fields remain intact. These references are pointers,
not verified evidence bodies. The former `feishuRefs` collaboration-metadata
slot was retired (migration `0083_drop_pm_feishu_refs`): the columns are
dropped and no API, tool, or DTO surface accepts or returns them anymore.

Task packet endpoints derive a bounded operator handoff from a work item:
project id/name, CLI adapter, template id, prompt, acceptance criteria,
expected verification, evidence requirements, a single linked session marker,
and a blocked reason when no running/detached session is linked. The prompt is
derived on read from safe Project Manager fields; the route must not expose or
persist raw work-item `details`, raw terminal output, provider payloads, Feishu
message bodies, attach tokens, API keys, or secret-like values.

`GET /task-packets` returns the bounded task packet list for the work queue.
Each packet includes the original work item status, a derived queue status
(`planned`, `running`, `waiting_for_review`, `blocked`, `completed`, or
`cancelled`), updated timestamp, runtime metadata, session link marker,
blocked reason, and the same bounded prompt/criteria/verification/evidence
fields as the single-packet endpoint. It does not expose raw work-item
`details` or unbounded evidence bodies.

`GET /starter-packs` returns the built-in pack catalog for repeatable AI CLI
work. The current catalog includes code review, bugfix, docs sync, test
generation, release notes, and first-user evidence. Each pack includes a
recommended CLI adapter, prompt frame, acceptance checklist, verification
guidance, and evidence fields.

`POST /starter-packs/:packId/task-packet` creates a normal Project Manager work
item from the selected pack and returns the pack, created work item, and
derived task packet. It stores only bounded pack metadata under
`details.taskPacket`, such as pack id, recommended adapter, prompt frame,
verification guidance, and evidence field names. It does not start a session,
write terminal input, collect provider secrets, store raw terminal output, or
create a parallel workflow outside Project Manager.

`POST /task-packet/session-link` links exactly one same-project session to the
task packet. Cross-project, cross-tenant, or missing sessions return `404`.
`POST /task-packet/start` creates one `idle` task session when no linked session
exists, stores only bounded context metadata such as a context reference,
prompt digest, counts, adapter/template, and session id in the work-item
details, and returns the derived task packet plus the created session. The
optional JSON body `{ "aiTool": "claude" | "opencode" | "codex" | "kimi" }`
selects the CLI for the new session; it falls back to the project's `aiTool`,
and returns `400` when neither is a known adapter. The selected adapter is
gated by adapter discovery (`available` + launch-enabled + terminal support)
and returns `409` with adapter details when unavailable. It does not start
terminal processes, write terminal input, inject secrets, or grant autonomous host execution
authority; the operator still starts/connects the session through the existing
session lifecycle.

The Web session detail page may read `GET /task-packets` for the session's
project and display the task packet linked to the current session as a manual
handoff panel: prompt, acceptance criteria, expected verification, evidence
requirements, runtime metadata, linked session marker, and a link back to the
Project Manager work item. This display remains read-only and must not write
the prompt into terminal input, capture terminal scrollback, or expand the
session execution authority.

The same session detail page can build a local Markdown handoff/evidence pack
from bounded task-packet fields, session runtime metadata, operator notes,
verification notes, and open review items. This is a Web-only manual export
surface, not a Gateway persistence route: it must not upload the packet,
store terminal history, write terminal input, or clear external evidence
gates. Before showing Markdown, the audit blocks empty required notes,
obvious secret-like values, placeholder text, and raw terminal dump patterns.

Copilot can explain project-manager state through these read-only tools:

- `forgebadger.get_project_goal`
- `forgebadger.list_project_work_items`
- `forgebadger.get_project_work_item`
- `forgebadger.get_project_development_ledger`

These tools are tenant-scoped, project-scoped, redacted, and read-only. They
return concise current state plus bounded evidence references only. They must
not return raw terminal transcripts, unbounded ledger details, Feishu webhook
verification material, provider credentials, attach tokens, or cross-tenant
mapping details.

Project Manager remains the task and evidence source of truth. The P1 governed
command contract below supersedes the older proposal-only write path: supported
writes use immutable platform-action intents and receipts. A matching grant can
authorize the action; otherwise an exact owner approval is required. Generic
metadata grants cannot change acceptance criteria, attach completion evidence or
mark work complete. Existing explicit owner routes retain their domain validation.

Work item status is a bounded product state. Allowed statuses are:

- `todo`
- `in_progress`
- `blocked`
- `ready_for_review`
- `done`
- `cancelled`

Allowed Phase 4 transitions are:

| From | To |
|------|----|
| `todo` | `in_progress`, `blocked`, `cancelled` |
| `in_progress` | `blocked`, `ready_for_review`, `done`, `cancelled` |
| `blocked` | `todo`, `in_progress`, `cancelled` |
| `ready_for_review` | `in_progress`, `done`, `cancelled` |
| `done` | terminal |
| `cancelled` | terminal |

Every state mutation updates the current projection and appends a
`project_manager_ledger_events` row atomically. The same mutation also writes
an `audit_logs` row with tenant-scoped, redacted details. Stored event and
audit details must summarize the mutation and counts only; they must not store
raw prompts, raw terminal transcripts, raw CLI stderr, provider request
payloads, or secret-bearing Feishu material.

Ledger event type is also bounded. Allowed event types are:

- `goal_updated`
- `work_item_created`
- `work_item_status_changed`
- `evidence_attached`
- `blocker_recorded`
- `blocker_resolved`
- `copilot_observation_recorded`
- `feishu_reference_linked`
- `next_step_proposed`
- `manual_completion_recorded`

Evidence references are structured references, not raw evidence blobs. A
reference may include only these fields:

- `kind`
- `label`
- `status`
- `ref`
- `path`
- `sessionId`
- `copilotRunId`
- `pendingActionId`
- `feishuChatId`
- `feishuMessageId`
- `createdAt`

Phase 14 workspace/terminal references use the same bounded structure:

- file path evidence uses `kind: "file_path"` plus a project-relative `path`;
- terminal snapshot evidence uses `kind: "terminal_snapshot"`, `sessionId`,
  and a marker-style `ref` such as `terminal-snapshot:<sessionId>:latest`;
- session evidence uses `kind: "session"`, `sessionId`, and optionally
  `ref: "session:<sessionId>"`.

These references are pointers only. They must not contain raw file contents,
terminal scrollback, CLI stdout/stderr, provider payloads, Feishu message
bodies, tokens, API keys, attach tokens, or other secrets.

Ledger route responses expose safe trace markers through
`ProjectManagerLedgerTrace`; raw `details` are never included in REST DTOs.
Trace fields are copied only from this allowlist:

```ts
interface ProjectManagerLedgerTrace {
  copilotRunId?: string;
  pendingActionId?: string;
  actionType?: string;
  targetType?: string;
  targetId?: string;
  evidenceRefCount?: number;
  approvalStatus?: string;
  executionStatus?: string;
}
```

The trace contract intentionally excludes raw prompt text, raw terminal output,
provider payloads, full approval diffs, full execution summaries, tokens, API
keys, JWTs, private keys, stdout, stderr, and other secret-looking fields. If a
future implementation needs a new trace field, it must add that field to the
allowlist and tests before exposing it.

Marking a work item `done` requires at least one evidence reference or a
non-empty manual completion reason. If completion uses the manual reason path,
the mutation must append a `manual_completion_recorded` ledger event and an
`audit_logs` row that records the presence of the manual completion reason
without storing sensitive raw details.

Editing a work item through `PATCH /work-items/:workItemId` may update title,
description, priority, and acceptance criteria only; status and evidence remain
separate operations so board interactions cannot bypass transition and evidence
guards. Deleting a work item requires `{ "confirm": true }`, appends a
`work_item_deleted` ledger event with a bounded `targetId` marker, writes an
audit row, and then deletes the projection row. Batch status updates are limited
to 20 work items, execute in one repository transaction, reject duplicate work
item ids, and use the same transition, completion, evidence, ledger, and audit
rules as single-item status updates.

Project-manager diagnostics expose counts and safe latest status markers only
for Project Manager Ledger state. Diagnostics may include goal, work item,
ledger event, and status totals, plus the latest safe marker timestamps. They
must not include raw ledger details, raw evidence details, raw terminal
transcripts, raw CLI stderr, raw Feishu messages, webhook signatures, event
encrypt keys, Feishu tokens, provider credentials, API keys, JWTs, attach
tokens, private keys, or cross-tenant mapping details.

Feishu free-form text is never an approval or execution channel for governed
work. It cannot approve decisions, send terminal input, mutate ledger records,
or bypass canonical decisions. The former Feishu outbound delivery runtime
(Portfolio bindings, canonical signed actions, and the durable Outbox) is
retired and not mounted; no live code path delivers Feishu channel messages,
and no channel text is routed into an assistant or terminal path.

### Integrations

Feishu account administration remains under `/api/v1/integrations/feishu/**`. Account secrets are write-only and encrypted; status and configuration responses contain only safe capability state.

- `GET /api/v1/integrations/feishu/status`
- `GET|PUT /api/v1/integrations/feishu/account`
- `GET|PUT /api/v1/integrations/feishu/config`
- `GET|PUT /api/v1/integrations/feishu/user-mappings`
- `POST /api/v1/integrations/feishu/emergency-stop`

Portfolio-based message ingress, signed actions, and delivery workers are retired. Feishu configuration never becomes terminal input or an approval decision.

### Copilot and retired runtime APIs

The native Copilot API is mounted at `/api/v1/copilot/**` and uses the Gateway-owned provider, conversation, memory, approval, tool, and event services. The DeepSeek Harness bridge under `/api/internal/v1/copilot-bridge/**` and the former Portfolio API under `/api/v1/portfolio/**` are not mounted.

Applied Portfolio migrations and historical schema declarations remain for migration continuity only. No live repository, route, scheduler, event publisher, or Web client reads or writes those records.

### Native Copilot run continuity (P0, 2026-09-05)

All responses use the standard `{code,data,message}` envelope and authenticated tenant ownership.

`POST /copilot/conversations` accepts `{title?,projectId?}`. Conversation create,
list and detail responses include `project_id`. `PATCH /copilot/conversations/:id`
accepts `{title?,projectId?,mode?}` with at least one field; `projectId: null` clears
the context. Project changes require an owned project and no active run,
unresolved write or queued follow-up. Conversation objects carry the persisted
`mode: "plan" | "execute"` (default `execute`). `PATCH {mode}` changes the default
for future admissions even while a run is active. The active run keeps its
admitted mode unless it calls `enter_plan_mode`.
A message/edit/follow-up that sends `mode` persists it as the conversation mode in
the admission transaction; an omitted `mode` makes owner-originated runs use the
stored mode (fleet, sub-run, scheduled and reactive runs are unaffected). A Plan Mode
run without an explicit `modelId` uses the `planModelId` preference when it is still
an active profile. In a direct owner conversation, a Plan Mode run may propose
Execute Mode. An Execute Mode run may enter Plan Mode or, with a selected
project, propose handing the work to the project's fleet. These tools are
available only to owner-driven top-level runs; fleet, delegated sub-run,
scheduled, reactive and channel-scoped runs cannot use them.
`enter_plan_mode` switches the conversation and the current run to Plan Mode from the
next model step (persisted in the run facts, trace event `mode_changed`);
`propose_mode_switch {target: execute|fleet, reason, title?, spec?}` only proposes.

`GET/PUT /copilot/preferences` return and accept `{modelId, thinkingEffort, planModelId, subagentModelId}`.
PUT fields are optional. Each model field accepts a profile ID or `null` to
clear it. Unknown or inactive model profiles return 400 `COPILOT_MODEL_INVALID`.
`thinkingEffort` accepts `off`, `low`, `medium` or `high`.

| Endpoint | Contract |
|---|---|
| `POST /api/v1/copilot/conversations/:id/messages` | `{content,modelId?,projectId?,clientRequestId?,mode?}`. `mode: "plan"` enables read-only planning and `submit_plan`. Omitted mode inherits the stored conversation mode. Returns 201 `{runId}` after durable admission. `projectId` may initialize an unbound conversation and must match its existing project. An active run returns 409 `COPILOT_CONVERSATION_BUSY`. Matching request-key retries return the original run, and conflicting payloads return 409 `COPILOT_REQUEST_CONFLICT`. |
| `GET /api/v1/copilot/conversations/:id/messages` | Successful Plan Mode proposals include `planProposal: {projectId,previousStepId?,supersededBy?,confirmation?}` on the tool result. `previousStepId` is the prior successful `submit_plan` step of the conversation; `supersededBy` is the next one and is set only while this proposal is unconfirmed (confirmed proposals are never superseded). `submit_plan` TODOs accept optional `dependsOn` (earlier 0-based indexes only, max 10), `files` (relative paths/globs, max 20), `risk` (`low|medium|high`), `parallelizable` and `executor` (`copilot|delegate|cli`). Use its `stepId` to identify the proposal for confirmation. A user-role row written by a non-owner run carries `runSource: "reactive" | "scheduled"` (the system wake-up turn of a reactive run, or an automation prompt); clients render it as a system event, not as the owner's words. |
| `POST /api/v1/copilot/conversations/:id/plans/:stepId/confirm` | `{action,todoIndexes,modelId?}`. Actions are `save`, `execute` and `fleet`. `todoIndexes` selects tasks by zero-based index. `modelId` applies to `execute`. `execute` is a plain Execute run (with or without a project; no goal or fleet is created) with step budget `min(64, 16+4*selectedTodos)`. It also replaces the conversation todo list with the selected TODOs as `pending` (see `GET /conversations/:id/todos`). `fleet` needs a project (`COPILOT_PLAN_PROJECT_REQUIRED`) and hands the plan to the project fleet: the fleet is created when missing (git project required, else 409 `FLEET_GIT_REQUIRED`), each selected TODO becomes a board work item and one owner fleet task adopting that work item, `task_added` events plus one `owner_message` carrying the plan text are queued, and the flagship is woken (a paused fleet keeps the work until resumed). With a project, `save` and `fleet` create the board work items. On a subset, `dependsOn` is remapped to the selected order (dependencies on unselected TODOs are dropped and noted in the execution text); dependencies become board work-item dependencies. The board description includes risk and executor and lists as many files as fit. The confirmed plan retains the full file list. Confirming a superseded proposal returns 409 `COPILOT_PLAN_SUPERSEDED`. The stored proposal supplies the project and task content. The first confirmation requires the proposal's original project context. Writes and the receipt commit together. Returns `{confirmation: {action,todoIndexes,runId?,fleetId?}}` (`runId` for `execute`, `fleetId` for `fleet`). Matching retries return this receipt. A different action, selection or model after confirmation returns 409. |
| `POST /api/v1/copilot/conversations/:id/mode-proposals/:stepId/confirm` | `{decision: "accept"|"dismiss"}`. Applies to a successful `propose_mode_switch` step of this conversation (`modeProposal: {target,receipt?,stale?}` on its tool result in the messages list). `accept` + `execute` sets the conversation to Execute Mode and enqueues an execute run ("The owner approved switching to Execute Mode. Continue the request discussed above.", original model). `accept` + `fleet` hands the proposed `title` and `spec` to the conversation's project fleet (created when missing; 409 `FLEET_GIT_REQUIRED` for a non-git project; `COPILOT_PLAN_PROJECT_REQUIRED` without a project, title or spec) as an `owner_message` and wakes the flagship; no run is enqueued on the current conversation. `dismiss` only records. Returns `{receipt: {decision,target,mode?,fleetId?,runId?}}`. Repeating the same decision returns the stored receipt. A different decision or first acceptance of an Execute proposal after a later turn returns 409 `COPILOT_REQUEST_CONFLICT`. Accepting during an active run returns 409 `COPILOT_CONVERSATION_BUSY` and records nothing. Unknown steps, other users' and other conversations' proposals return 404. |
| `GET /api/v1/copilot/conversations/:id/runs` | `{runs,activeRun}`; latest 50 runs and current active run, or null. |
| `GET /api/v1/copilot/runs/:id` | `{run,pendingActions,steps}`; run includes revision and stopReason, actions include full inputJson/inputDigest, stepId and toolCallId. Steps retain execution receipts. |
| `GET /api/v1/copilot/runs/:id/trace` | `{events}`; tenant-scoped per-run decision timeline ordered by `created_at,seq` (admission, claims/recovery, step start/complete, tool gates, approval parking/decisions, sub-run admissions, follow-up promotions, terminal states). Metadata only: rows carry monotonic `seq` (UNIQUE per run), the run-instance `fence`, optional `step_id` and whitelisted scalar `detail_json`; message contents, tool input plaintext and secrets are never stored. Unknown or foreign runs return 404. |
| `POST /api/v1/copilot/runs/:id/pending-actions/:actionId/decide` | `{approved}`; persists a single decision and returns `{resumed,runId}`. The original run continues asynchronously, including after rejection. |
| `POST /api/v1/copilot/runs/:id/cancel` | Awaits durable cancellation; returns `{cancelled,runId}`. It does not undo effects already sent to a CLI. |
| `POST /api/v1/copilot/conversations/:id/edit-message` | Accepts `{messageId,content,clientRequestId?,modelId?,projectId?,mode?}`. Validates a user text in the URL conversation. Active or unresolved writes return 409. Clears summary, preserves run/step receipts and admits the edit atomically. Matching request-key retries return the original run before truncation. Changed targets or context return 409 `COPILOT_REQUEST_CONFLICT`. |
| `DELETE /api/v1/copilot/conversations/:id` | Hides a conversation while retaining messages, runs, steps and receipts. Only `pending`, `running` or `awaiting_approval` runs return 409 `COPILOT_CONVERSATION_BUSY`; terminal runs (including `indeterminate` or cancelled unknown writes) can be hidden without replaying effects. Repeated deletion returns 404. |

`GET /api/v1/copilot/machine-roots` lists the caller's local search roots as
`{roots}`. `POST /api/v1/copilot/machine-roots` accepts `{label,path}` for an
existing local directory, canonicalizes it, and returns `201 {root}`; duplicate
canonical paths return 409. `DELETE /api/v1/copilot/machine-roots/:id` revokes
the caller's root and returns `{unregistered:true}`. Roots and IDs are
tenant-scoped. The owner-only `machine_search`, `read_machine_file` and
`machine_tree` tools use these grants for guarded, redacted reads; the
registered roots (id, label, path) ride the Copilot's cached prefix, and the
agent registers a new one with the approval-gated `register_machine_root`
tool. Listing and revocation are owner actions in Copilot settings (the routes
above). Channel-originated runs cannot see local root paths or invoke these
tools.

`machine_search` evaluates query and glob patterns in a memory-limited worker
with a two-second deadline for each page and supports run cancellation. Expensive
patterns fail with `MACHINE_SEARCH_TIMEOUT`; invalid regexes fail with
`MACHINE_SEARCH_INVALID_PATTERN`. At most four matching workers run concurrently;
additional searches return `MACHINE_SEARCH_BUSY` and can be retried. Matching
failures return no partial search results. File, tenant, pagination and redaction
guards still apply.

Run terminal states are `completed`, `failed`, `cancelled`, `stopped` (for example `step_budget_exhausted`) and `indeterminate` (unconfirmed side effects). `pending`, `running` and `awaiting_approval` remain active. Cancellation may retain an indeterminate write step; a later receipt records the outcome without reviving the run. There is no automatic retry endpoint for unknown writes.

Approval lifecycle (2026-10-04): a verified `awaiting_approval` interval is
persisted as approval-clock evidence; multiple intervals accumulate and
duplicate decisions do not double-count them. There is no run time budget:
a run continues until it completes, hits its step limit, fails, or is
cancelled by the owner — including read-only research started after approval.

The authenticated Web decision route can renew the original, still-unexecuted
platform intent's 15-minute admission deadline only after atomically rechecking
the exact input/digest, original resources, actor, tool, project and channel
authority. Changed resources require a fresh request. Rejected, executing,
indeterminate or receipted intents cannot be renewed. Decision origin is set
by the Gateway, never accepted from the request body. Feishu decisions retain
their signed original deadline; expired cards remain rejected.

Copilot session memory writes are restricted to the originating run's owned
conversation and cannot carry a project association. Global writes and other
projectless actions remain Web-only; scheduled and restricted runs do not gain
memory write authority. This change
does not alter running development tasks' existing intent deadline checks or
provide Shell cancellation/job recovery.
An older session-memory intent without the conversation resource fact must be
replaced by a fresh request; its original resource baseline is not rewritten.

`copilot_run_updated` includes `revision` and is a refresh hint; REST is authoritative. Memory endpoints accept `conversationId` for session scope. Global memory rejects project/conversation association; project/session writes require owned scope IDs. Unbound historical session memories are excluded from recall. `write_memory` is an operation, not a scheduled read.

Standing instructions are memory entries of kind `instruction`: global scope only, at most 20 entries of at most 2000 characters each (`COPILOT_INSTRUCTION_SCOPE` / `COPILOT_INSTRUCTION_TOO_LONG` → 400, `COPILOT_INSTRUCTION_LIMIT` → 409). Only the owner HTTP endpoint (`POST /api/v1/copilot/memory/entries`) writes them: `memory.write` refuses the kind from a Copilot run or an MCP client, and the model's `write_memory` schema does not accept it. Every owner run without an `executionMode` (chat, scheduled automation and fleet runs) carries them, oldest first, in the cached request prefix; channel-scoped runs and delegated sub-runs do not. Keyword recall and memory search skip them. `GET /api/v1/copilot/memory/entries` accepts an optional `kind` filter.

Scheduled automations each run in their own Copilot conversation (located through the latest run's `execution_id` link), so several due automations of one user run side by side. A scheduled run sends only its newest turn to the model plus the previous delivered report; the model may answer `[NO_UPDATE]`, and a quiet or verbatim-repeated report completes the run without a notification. While a run of the automation is unsettled (an unexpired claim, or a pending retry), the scheduler leaves the due slot in place and `POST /api/v1/copilot/automations/:id/run` returns 409 `AUTOMATION_RUN_BUSY`. A transient failure (anything but `no_model` / `inactive` / `blocked`) is retried on the same run row: status `pending` with `not_before` +1 min, then +5 min, at most 3 attempts (`attemptCount`), each attempt with its own Copilot request key; the last error stays in `lastErrorCode`/`lastErrorMessage`. A scheduled retry of a paused automation ends `cancelled` (`AUTOMATION_NOT_ENABLED`). Each scheduler tick first recovers attempts whose claim expired: a still-active Copilot turn keeps its claim, a completed one is settled and delivered once, and an attempt that never reached the model is retried (`AUTOMATION_LEASE_EXPIRED`).

Plain conversations have an event inbox (`copilot_events`, migration 0159) and self-set follow-ups (`copilot_timers`). Fleet and channel-owned conversations are not eligible (their events end `failed`, their timers are cancelled). The tools `set_followup({minutes: 1-1440, note})` and `cancel_followup({timerId})` are read-risk, need no approval and are visible only to owner and reactive runs of a plain conversation (not scheduled, Plan Mode, fleet, channel or sub-runs); at most 5 pending per conversation and 20 per user. Pending follow-ups are shown to the model in the volatile context suffix. A due timer enqueues `timer_due`; with the runtime setting `copilot_dispatch_review` (default off, Copilot settings → Execution & safety policy) a published PM task report also enqueues `dispatch_settled` once per dispatch attempt. A worker (5 s recovery pass plus wake-ups) admits one `source: "reactive"` run per idle conversation for a batch of up to 20 events, claimed in the admission transaction; queued owner follow-ups always go first. Reactive runs keep the existing non-user contract: no automatic write authority, every operate call parks for the owner's explicit approval (one `copilot_reactive` notification per parked run; the conversation waits like any run awaiting approval), and the wake-up turn tells the model to describe writes rather than start them. A completed run settles its events `done` and notifies once (`copilot_reactive`, link `/copilot?c=<conversationId>`) unless the reply is `[NO_UPDATE]`; a failed run returns them to `pending` with an attempt, `failed` after 3 attempts (one notification). At most 30 reactive runs per user per hour; further events wait.

### Governed platform actions and mixed-project management (P1, 2026-09-05)

All paths below are under `/api/v1`, require an active authenticated user and
return the standard `{code,data,message}` envelope. Grant and action handlers
return 400 for schema errors and 409 for rejected actions. Unknown fields and
unsupported grant capabilities are rejected.

| Method/path | Input and returned `data` |
|---|---|
| `GET /copilot/grants` | `{grants,capabilities}`; capabilities contain `id`, `capability`, `effect`. |
| `POST /copilot/grants` | `{name,projectIds,allOperations?,capabilities?,allowedRoots?,expiresAt,maxActions,maxConcurrency?}` â `{grant}`. Expiry is Unix milliseconds; concurrency defaults to 1. |
| `POST /copilot/grants/:id/revoke` | `{grant}`; advances the revision and cancels active bound runs. |
| `DELETE /copilot/grants/:id` | `{deleted:true}`; only revoked grants can be removed from lists. Repeated deletion is idempotent; active grants return 409. Historical bindings and audit references remain. |
| `POST /platform-actions/preview` | `{commandId,input,idempotencyKey,grantId?}` â `{intent}`. No effect is executed. |
| `GET /platform-actions/:id` | `{intent,receipt}`; receipt is null before an outcome exists. |
| `POST /platform-actions/:id/decide` | `{digest,approved}` â `{intent}`. Digest must match the immutable preview. |
| `POST /platform-actions/:id/execute` | `{receipt}`; requires a currently valid approved intent. Duplicate confirmed execution returns the stored receipt. |
| `GET /project-manager/overview?grantId=...` | `{projects,observedAt}`; an unavailable, revoked or expired requested grant returns 403. Omitted grant lists the owner's projects. |
| `PATCH /projects/:id/project-manager/management` | `{expectedRevision,ownerLabel?,nextAction?,freshnessHours?}` â `{management}`. Stale revisions conflict. |
| `GET /sessions/:id/writer` | `{sessionId,mode}`; mode is `manual` or `automated`. |
| `POST /sessions/:id/takeover` | `{sessionId,takenOver}`; invalidates the old automatic writer before manual input resumes. |

Grant scope contains explicit project IDs, capabilities and canonical allowed
roots. Empty project lists mean no existing projects; `project.create` separately
requires a permitted root and does not add the created project to the grant.
Budgets count actions and simultaneous executions, not tokens or money. Delegation
is currently to the same authenticated owner, with no remote actor mapping.

`POST /copilot/conversations` accepts `{title?,grantId?}`; conversation list and
creation responses include `grantId` or null. Message admission may bind a grant
only to an empty unbound conversation. Subsequent turns inherit the immutable
binding, including when `grantId` is omitted; revoked bindings cannot become
unrestricted conversations. Bound model tools, reads and memory recall are
restricted to that scope; global reads and global memory are excluded.

Intents expose snake-case storage fields including `command_id`, `input_json`,
`resources_json`, `grant_revision`, `authority`, `expires_at`, and `digest`.
Authority is `owner_action` or `delegated_grant`; previews expire after at most
15 minutes and no later than grant expiry. Receipts use
`{intentId,outcome,result,createdAt}`, with outcome `confirmed`, `no_effect` or
`unknown`. Unknown external effects remain indeterminate and are not replayed. External
execution claims expire after 30 seconds without their 10-second renewal; expired
claims recover conservatively, while late confirmed receipts retain actual outcomes.
Copilot pending approvals reference this same intent and resume the original run.

The delegatable commands are `project.create`, `project.metadata.update`,
`pm.work_item.create`, `pm.work_item.metadata`, `pm.task.prepare`,
`pm.task.execute`, `pm.management.update`, `memory.write`, `session.start`,
`session.stop`, and `session.dispatch`.
Task preparation creates/links an idle session and never launches or submits a
prompt. Prepare and execute both refuse a work item whose dependency blockers
are not `done` (or `cancelled`; `pm_review_task` acceptance uses the same rule) with `TASK_DEPENDENCIES_NOT_DONE` naming the
open blockers; Copilot fleet dispatch (`fleet_dispatch_task`) applies the same gate to board-linked
tasks (`COPILOT_GOAL_TASK_BLOCKED`). `pm.task.execute` composes prepare + session start + programmatic
prompt delivery and marks the work item in progress; `session.dispatch`
delivers a message into a live session. Copilot-origin dispatch is open for
every owned project; the guardrails are the security policy, the run origin
and the exact platform-action receipt (owner-origin actions are the owner
acting directly). There is deliberately no per-adapter allowlist: every
code CLI is equal. Delivery uses
bracketed-paste staging plus a single Enter with consumption confirmation;
indeterminate delivery surfaces as `COPILOT_DELIVERY_UNCONFIRMED` and is never
auto-retried. Claude folded multiline pastes are recognized only inside the
current composer, with the placeholder's additional-line count matching the
submitted prompt's newline count. The entire composer must be empty before
staging; a folded paste is confirmed consumed only when the composer returns
to empty. Footer changes, partial redraws and unknown screens are not receipts.
Remote replies distinguish indeterminate delivery, cancellation, budget stops
and invalid model responses instead of reporting them as task completion.
When `FORGEBADGER_PROJECT_MANAGER_AUTO_DISPATCH_ENABLED` is also
on, a dispatch supervisor advances dispatched work items to
`ready_for_review` (task completed) or `blocked` (task failed) from session
hook notifications; acceptance to `done` stays with the owner.
Explicit owner lifecycle actions remain available. Persistent Copilot memory
writes use `memory.write`, including the memory-entry HTTP creation endpoint;
automatic post-turn memory curation is disabled.

Overview projects contain `id`, `name`, `management`,
`counts`, `goal`, and `evidenceFreshness`. Management defaults are empty
owner/next action, 72-hour freshness and revision 0 before the first update.
Freshness uses declared evidence timestamps (`source=declared_evidence_timestamp`),
with fresh/stale/unknown counts and nullable `lastObservedAt`; it does not verify
evidence content or infer completion. Management metadata grants no CLI
execution permission; dispatch authorization is covered by the security policy
and the run origin.


### Terminal Runtime Dependencies

- `GET /api/v1/gate-a/dependencies`

Returns the current host dependency report. Optional AI CLI commands appear in
`data.dependencies`; there is no tmux/psmux dependency probe. `data.terminalRuntime` contains:

```json
{
  "persistence": "session-server",
  "mode": "ready",
  "supported": true,
  "message": "bounded readiness detail"
}
```

`mode` is `ready` or `unavailable`. Readiness checks the bundled terminal
capability; it does not prove a physical-host browser lifecycle. This endpoint
and `forgebadger doctor` remain read-only and install no system software.

### Adapter Discovery

- `GET /api/v1/adapters/discovery`

Returns local AI CLI command discovery for Claude Code, OpenCode, Codex, Kimi
Code, Pi, MiniMax Code, Grok, and Antigravity (`agy`). All eight adapters are launch-supported when the corresponding local
command is available. `launchEnabled` is false when the command check fails, and
session creation/start returns `409` before Session Server launch in that case. Every
adapter reports the `terminal` runtime mode; the former Codex
`app-server-stdio`/`app-server-websocket` prototype modes were removed on
2026-08-14.

- `GET /api/v1/adapters/updates` checks installed CLI versions against the
  latest version published by each CLI's official npm package, except Kimi
  Code, which uses its self-updater's official CDN channel, and a
  Homebrew-installed OpenCode CLI, which uses the published version of its
  official Homebrew tap or Homebrew core formula. It returns one
  status per adapter (`missing`, `check_failed`, `up_to_date`, or
  `update_available`), installed/latest versions and `latestSource` when known, the fixed official
  update and npm install commands, and `canUpdate`/`canInstall` for the
  authenticated user. Missing Kimi Code and Pi statuses include
  `installRequiresNode` when the `node` command on Gateway's `PATH` is below
  22.19.0. Version checks do not change installed software. Results are cached
  for 60 seconds across users; instance admins may pass `?refresh=true` to
  recheck immediately. Homebrew formula releases may lag npm releases.
  Kimi reports `latestSource: "official"`, reads the stable CDN manifest
  (`latest.json`, with the legacy `/latest` text fallback), or the canary
  feed when selected by `KIMI_CODE_UPDATE_CHANNEL` or the installed canary
  version. Canary failures never fall back to stable. npm publishing ahead
  of the official Kimi feed does not create an update offer.
- `POST /api/v1/adapters/:adapterId/update` requires an active instance admin
  with a Bearer credential; cookie-only requests are rejected. It starts a
  background operation and immediately returns `202` with an `operation` whose
  state is `running`. The operation rechecks availability, executes only the
  adapter's fixed official command (`claude update`, `codex update`,
  `kimi upgrade --yes`, or `pi update --self`; OpenCode, Grok, and MiniMax
  Code use their official npm install commands, with MiniMax pinned to
  `@latest`), then
  probes the installed version again. For a Homebrew OpenCode install, the
  command specifies the published formula version and `--method brew` so the
  CLI refreshes its tap before upgrading. A successful result reports whether
  the installed version is still behind its installation channel's available
  version. Existing terminal sessions are not restarted.
  Codex updates have a 15-minute outer deadline to accommodate the official
  standalone installer's large downloads and source fallback; npm commands
  for other CLIs retain their 5-minute deadline and other self-updaters their
  3-minute deadline.
- `POST /api/v1/adapters/:adapterId/install` requires the same admin Bearer
  authorization and returns `202` with a running background operation. It
  installs a missing CLI with its fixed official npm command, then checks
  whether the CLI command is visible on Gateway's `PATH`. An already installed
  CLI, uncertain discovery, missing npm, or unmet Node.js requirements produce
  a failed operation rather than a long-running HTTP error response.
- `GET /api/v1/adapters/operations` and
  `GET /api/v1/adapters/operations/:operationId` return background operations
  to authenticated users. Operation states are `running`, `succeeded`, or
  `failed`; settled operations include a result or a sanitized error, never raw
  subprocess output. Known failures include an optional `errorCode`:
  `timeout`, `network`, `permission`, `install_method`, or `cleanup_uncertain`.
  Only the last case requires a Gateway restart before retrying.
  Different CLIs may run concurrently. Submitting another
  operation for a CLI that is already running returns the existing operation,
  while the execution layer retains its host-wide per-CLI lock. Operations are
  held in Gateway memory so browser refreshes can recover them; a Gateway
  restart clears the records and never retries an interrupted command
  automatically. If a timed-out subprocess cannot be confirmed stopped, only
  that CLI remains locked until Gateway restarts. npm uses the Gateway host's
  npm registry configuration; npm version checks use `registry.npmjs.org`. The
  OpenCode adapter tracks the `@opencode/cli` package documented under
  OpenCode's `/v2/docs` channel. Grok tracks `@xai-official/grok`.

Official command audit (2026-10-31): the one-click npm installs use the packages
below. OpenCode includes optional dependencies and permits its postinstall
script; Pi disables lifecycle scripts as documented; MiniMax uses `@latest`,
the public npm registry, optional dependencies, and the two documented allowed
scripts (`@minimax-ai/code`, `better-sqlite3`).
MiniMax's `mcode update` requires terminal confirmation and, in the official
npm 0.7.4 release, only prints instructions without a TTY. Gateway therefore
uses the official npm command for its non-interactive update and validates
Node.js/npm before execution; native/custom installations may still require
their original install method if the npm binary does not replace the command
on `PATH` (reported as `versionStillBehind`).

| CLI | Official npm package | Official update command and reference |
| --- | --- | --- |
| Claude Code | `@anthropic-ai/claude-code` | [`claude update`](https://code.claude.com/docs/en/setup) |
| OpenCode 2 | [`@opencode/cli`](https://opencode.ai/v2/docs/) | The official npm install command with lifecycle-script opt-in; Homebrew installs use [`opencode upgrade <version> --method brew`](https://opencode.ai/docs/cli/#upgrade) |
| Codex | [`@openai/codex`](https://learn.chatgpt.com/docs/codex/cli) | [`codex update`](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-update) (release builds supporting self-update) |
| Kimi Code | [`@moonshot-ai/kimi-code`](https://moonshotai.github.io/kimi-code/en/guides/getting-started) | [`kimi upgrade --yes`](https://moonshotai.github.io/kimi-code/en/reference/kimi-command) |
| Pi | [`@earendil-works/pi-coding-agent`](https://pi.dev/docs/latest/quickstart) | [`pi update --self`](https://pi.dev/docs/latest/cli) (official alias of `pi update`) |
| MiniMax Code | [`@minimax-ai/code@latest`](https://github.com/MiniMax-AI/minimax-code/blob/main/README.md) | The same official npm install command (non-interactive update) |
| Grok | [`@xai-official/grok`](https://docs.x.ai/build/enterprise) | The official npm install command with lifecycle-script opt-in |
| Antigravity | Standalone official binary (`curl -fsSL https://antigravity.google/cli/install.sh \| bash` / `irm https://antigravity.google/cli/install.ps1 \| iex`) | [`agy update`](https://antigravity.google/docs/cli/reference) (version checked against the official release manifest) |

### Projects

- `GET /api/v1/projects`
- `POST /api/v1/projects`
- `GET /api/v1/projects/:id`
- `DELETE /api/v1/projects/:id`
- `PATCH /api/v1/projects/:id`
- `POST /api/v1/projects/scan`
- `POST /api/v1/projects/import`
- `POST /api/v1/projects/:id/templates`
- `POST /api/v1/projects/:id/config/preview`
- `POST /api/v1/projects/:id/config/write`
- `POST /api/v1/projects/:id/config/sync/preview`
- `POST /api/v1/projects/:id/config/sync/apply`
- `GET /api/v1/projects/:id/config/compliance`
- `GET /api/v1/projects/:id/ai-config`
- `GET /api/v1/projects/:id/ai-config/global`
- `PUT /api/v1/projects/:id/ai-config/files`
- `GET /api/v1/projects/:id/workspace/tree`
- `GET /api/v1/projects/:id/workspace/file`
- `GET /api/v1/projects/:id/git-changes`
- `GET /api/v1/projects/:id/git-diff`
- `GET /api/v1/projects/:id/git-branches`
- `POST /api/v1/projects/:id/git-checkout`
- `POST /api/v1/projects/:id/generate-config`
- `GET /api/v1/projects/:id/agent-sequence`
- `PUT /api/v1/projects/:id/agent-sequence`
- `POST /api/v1/projects/:id/agents/default-pack`
- `GET /api/v1/projects/:id/skills`
- `POST /api/v1/projects/:id/skills/:skillId`
- `GET /api/v1/projects/:id/graph/overview`
- `GET /api/v1/projects/:id/graph/search`
- `GET /api/v1/projects/:id/graph/symbols/:symbolId`
- `GET /api/v1/projects/:id/graph/symbols/:symbolId/impact`
- `GET /api/v1/projects/:id/graph/file-graph`
- `POST /api/v1/projects/:id/graph/affected`

Import behavior:

- `POST /api/v1/projects/import` registers an existing server directory as a
  project record. It does not delete, move, or rewrite the directory.
- Project create/import is CLI-agnostic: the stored `aiTool` hint stays empty
  until an explicit designation exists. An optional `templateId` in the
  request body binds a tenant template at create/import time; it must exist
  in the tenant or the request fails with `404` `Template not found`. When
  omitted, `templateId` starts as `null`. `PATCH /api/v1/projects/:id` can
  still bind or unbind a template later.
- Config sync preview/apply, like compliance, returns `404` with
  `TEMPLATE_NOT_TRACKED` when the project tracks no template and the request
  supplies no explicit `templateId`.

Template extraction:

- `POST /api/v1/projects/:id/templates` reads the project's AI CLI config
  files â according to the stored `aiTool` hint, or an explicit `adapter` in
  the body (`claude` | `opencode` | `codex` | `kimi`) â and creates a new
  tenant-owned custom template from them. CLI-agnostic projects must pass an
  explicit `adapter`; the request fails with `400` otherwise. Body:
  `{ name, description?, adapter?, bind? }`. On success (201) the response
  carries the created `template`, the `extracted` files (`filePath` +
  `sizeBytes`), and the `skipped` files that were ignored. `bind` defaults to
  `true`, so the project starts tracking the new template; pass
  `bind: false` to create the template without binding it. The request fails
  with `400` when no extractable AI config files exist in the project.

Project graph (read-only CodeGraph index):

- All five endpoints are read-only. The Gateway opens the project's local
  `{projectPath}/.codegraph/codegraph.db` with SQLite `readonly`; it never
  triggers indexing or writes to the index. Indexing stays owned by the user's
  CodeGraph CLI/daemon.
- Degraded states return `200` with
  `{ "available": false, "reason": "not_initialized" | "schema_unsupported" |
  "error" }` so clients can render setup guidance; the Gateway never treats a
  missing third-party index as a server error.
- A configured project path that resolves to a denied system root returns
  `400` ("Invalid project path configuration").
- `GET .../graph/search` accepts `q` (required, 1..100 chars), optional `kind`,
  and optional `limit` (<=50). Queries run through FTS5 phrase escaping plus a
  substring fallback; injection payloads are neutralized into literal text.
- `GET .../graph/symbols/:symbolId/impact` walks reverse call/reference edges
  as a recursive CTE bounded to `depth <= 3` and 500 affected nodes.
- `GET .../graph/file-graph?limit=` aggregates cross-file imports/references
  into file-level dependency pairs, keeping the top-N highest-degree files
  (`limit <= 200`) and flagging truncation. Each edge carries a per-kind
  weight breakdown so clients can filter by relation type.
- `POST .../graph/affected` takes `{ paths: string[1..50], depth?: 1..3 }`
  (project-relative changed paths, typically from git status), seeds with every
  symbol defined in those files, and returns the reverse call/reference closure
  plus `seededFiles`/`seededSymbols` counters. Traversal segments (`..`) and
  absolute paths are rejected with 400. This powers the Web "Change impact"
  view.
- Symbol ids are opaque CodeGraph node identifiers (`<kind>:<hash>`); clients
  must treat them as opaque strings and URL-encode them.
- Responses carry project-relative file paths only.

Project template binding:

- `PATCH /api/v1/projects/:id` updates the project's template tracking
  relationship. The body accepts an optional `templateId` field with three
  states: omitted (leave the binding unchanged), explicit `null` (untrack the
  project â the record keeps its files untouched and becomes "independent
  config"), or a non-empty template id (switch/bind to that template; the
  template must exist and belong to the same user, otherwise `404`).
- Untracking is a platform-level relationship change only: it never deletes,
  overwrites, or rolls back any project file. Untracked projects are excluded
  from the template usage list and from template bulk sync (preview/apply).
- `GET /api/v1/projects/:id/config/compliance` returns `404` with a
  `TEMPLATE_NOT_TRACKED` error code in `details` when the project tracks no
  template and no explicit `templateId` query parameter is supplied.

Config conflict behavior:

- `conflictType: "exists"` means the existing file content is byte-identical to
  the generated file. Config writes auto-skip this case when no explicit
  decision is supplied.
- `conflictType: "modified"` means the target file differs. Gateway returns
  `409` until the caller supplies an explicit `skip` or `overwrite` decision.
- `conflictType: "unsafe_path"` is always blocking and cannot be overridden.

Config generation uses the bound template's adapter:

- Claude Code projects write root `CLAUDE.md`, `.claude/agents/*`, and
  `.claude/skills/<skill-name>/SKILL.md`.
  New custom Claude templates use `CLAUDE.md`; shared-only `AGENTS.md`
  templates retain `AGENTS.md` and receive a root `CLAUDE.md` importing it.
  If a template explicitly
  includes both memory files, both are preserved.
- OpenCode projects adapt the shared instructions into root `AGENTS.md`,
  `.opencode/agents/*`, `.opencode/commands/*`, and
  `.opencode/skills/<skill-name>/SKILL.md`.
- Codex projects adapt the shared instructions into root `AGENTS.md`,
  `.codex/config.toml`, `.codex/agents/*`, and
  `.agents/skills/<skill-name>/SKILL.md`.

Project config sync endpoints reuse the same render plan, conflict detection,
backup, rollback, and skip/overwrite semantics as config write. Sync preview
can use the project's saved `templateId` when no explicit template is provided
and returns a summary of missing, identical, modified, unsafe, and
decision-required files. Sync apply records a `config_sync` activity.
Sync apply also writes a tenant-scoped `project.config_sync` audit row with the
template id and file outcome counts.

Project config compliance:

- `GET /api/v1/projects/:id/config/compliance` is a read-only report intended
  for the Web project detail page and CI scripts.
- Query parameters are optional: `templateId` overrides the project's saved
  template and `credentialMode` defaults to `host_environment`.
- When the project tracks no template and no explicit `templateId` query is
  given, Gateway returns `404` with `message` describing the untracked state
  and `details.code: "TEMPLATE_NOT_TRACKED"` so clients can render the
  "independent config" state instead of a generic error.
- The response includes `compliance`, `conflicts`, and generated file hashes.
  `compliance.status` is `compliant` only when there are no missing, modified,
  unsafe, or stale generated files.
- `staleFiles` are generated config files that exist locally but differ from
  the current render plan. They are also listed in `modifiedFiles` and require
  an explicit sync decision before Gateway will overwrite them.

Project AI config management:

- `GET /api/v1/projects/:id/ai-config` returns editable project-level config
  files for the selected adapter. Only common root-level files are managed:
  `CLAUDE.md`, `AGENTS.md`, `AGENTS.override.md`, `opencode.json`,
  and `opencode.jsonc`. Files under `.claude`, `.opencode`, `.codex`, and
  `.kimi-code` directories are not discovered, listed, or writable through this
  API.
- All three endpoints accept an optional `aiTool` query parameter (body field
  for the write route) with values `claude` | `opencode` | `codex` | `kimi`.
  For CLI-agnostic projects (the default for new records) the parameter is
  required and Gateway returns `400` when it is missing.
- `GET /api/v1/projects/:id/ai-config/global` returns read-only global config
  files from the matching local tool config root. Sensitive values are redacted
  before the response leaves Gateway.
- `PUT /api/v1/projects/:id/ai-config/files` writes one approved project config
  file by safe relative path. Only root-level files listed above are accepted;
  any other path (including traversal attempts and files under the CLI config
  directories) is rejected with `400`. It never writes outside the project root
  and does not modify global user config.
- The response contains only the file list; it carries no form/field metadata.
  The Web console renders each file with its raw content editor only.

Project workspace context:

- `GET /api/v1/projects/:id/workspace/tree` returns a read-only file tree
  rooted at the tenant-scoped project path. Optional query parameters are
  `path`, `depth` (1-3), and `limit` (1-500). The response includes safe
  project-relative POSIX paths, file sizes, update timestamps, and a `truncated`
  marker when the limit is reached.
- `GET /api/v1/projects/:id/workspace/file?path=<relative-path>` returns a
  bounded UTF-8 preview for one regular text file under the project root. The
  response includes `content`, `sizeBytes`, `truncated`, and `binary: false`.
- Workspace context routes reuse the same safe path boundary as config writes:
  project roots under sensitive system roots are rejected, absolute paths and
  traversal are rejected, and symbolic-link targets are not followed for tree
  traversal or file reads.
- `GET /api/v1/projects/:id/git-changes` returns the project's git state for
  the session side panel: `{ isGitRepo, branch?, changed, commits }` with
  all working-tree entries (porcelain status + staged flag, including individual
  untracked files) and up to 15 recent commits. The Web panel shows the full
  count, filters by path, and renders 100 entries per page. Git is invoked via
  `execFile` with the tenant-scoped
  project path as cwd (no shell interpolation, 5 s timeout, optional locks
  disabled, 64 MiB output buffer); non-git directories return `isGitRepo: false`
  instead of an error. A failed working-tree read (including timeout or output
  overflow) returns an error instead of an empty change list.
- `GET /api/v1/projects/:id/git-diff?path=<relative-path>&untracked=0|1`
  returns the unified diff (`git diff HEAD -- <path>`, falling back to staged +
  unstaged diffs when the repo has no commits) for one tracked file, capped at
  200 KB with a `truncated` flag. With `untracked=1` it returns the file
  preview through the workspace safe-path boundary instead (git has no diff
  for untracked files). Paths are validated segment-by-segment; absolute paths
  and `..` traversal are rejected.
- `GET /api/v1/projects/:id/git-branches` returns
  `{ isGitRepo, current, branches, workingTree }`: the current branch (`null`
  on detached HEAD), local branches with an `isCurrent` marker, and a
  working-tree summary `{ clean, changedCount, sample }` (up to 5 changed
  paths) so clients can warn before a checkout.
- `POST /api/v1/projects/:id/git-checkout` switches the working tree to a
  branch, body `{ branch, create? }`. With `create: true` the branch is
  created from HEAD first (`git switch -c`). The project root is re-validated
  (`validateProjectRoot`) and branch names are checked with
  `git check-ref-format --branch` (leading `-` rejected up front). Switching
  is refused when the working tree has any uncommitted change (tracked or
  untracked): `409` with `details: { changedCount, sample }`. Other failures:
  `400` invalid name / not a git repository, `404` branch not found, `409`
  branch already exists on `create: true`. Success returns
  `{ projectId, current, created }`.
- These routes are read-only except `git-checkout`. They do not store file
  contents, terminal scrollback, or evidence blobs in SQLite; later Project
  Manager evidence uses bounded references to these paths rather than copying
  raw content.

CI usage example:

```bash
curl -fsS \
  -H "Authorization: Bearer $FORGEBADGER_TOKEN" \
  "http://127.0.0.1:18332/api/v1/projects/$PROJECT_ID/config/compliance" \
  | jq -e '.data.compliance.status == "compliant"'
```

Project Agent orchestration:

- `GET /api/v1/projects/:id/agent-sequence` returns the tenant-scoped ordered
  Agent sequence for a project.
- `PUT /api/v1/projects/:id/agent-sequence` accepts:

```json
{
  "agentIds": ["agent-id-1", "agent-id-2"]
}
```

- The Gateway rejects duplicate Agent ids, Agents owned by another user, and
  Agents attached to another project.
- This is a planning and visibility primitive only. It stores display order for
  a project's Agents; it does not automate multi-Agent execution.
- `POST /api/v1/projects/:id/agents/default-pack` creates the default
  six-Agent project pack from built-in Agent templates and stores the default
  orchestration order. Re-running the endpoint is idempotent by Agent name and
  returns skipped existing Agents instead of duplicating them.

### Sessions

- `GET /api/v1/sessions`
- `POST /api/v1/sessions`
- `GET /api/v1/sessions/board`
- `GET /api/v1/sessions/work-state`
- `GET /api/v1/sessions/shells`
- `GET /api/v1/sessions/:id`
- `GET /api/v1/sessions/:id/summary`
- `PUT /api/v1/sessions/:id/last-prompt`
- `POST /api/v1/sessions/:id/connect`
- `POST /api/v1/sessions/:id/start`
- `POST /api/v1/sessions/:id/stop`
- `DELETE /api/v1/sessions/:id`
- `DELETE /api/v1/sessions/:id?force=true`
- `DELETE /api/v1/sessions/:id?onlyStopped=true`

`GET /api/v1/sessions/:id/summary` requires authentication and returns
`{ summary, latestResult, workState }` inside `data`; another tenant's session
returns `404`. `summary` is the current launch/round observation, not the last
arriving event. `latestResult` is a separate historical response-end record;
either may be `null`. `workState` is `working`, `idle`, or `unknown` and does
not imply task success. Old completions cannot replace a newer current round.

Version-1 observations include `runtimeEpoch`, `identityQuality`
(`exact_turn`, `session_only`, `unknown`), optional native session/turn IDs,
`state`, millisecond observation/start/end times, and bounded `request`,
`result`, `error`, `progress`, `verification`, and `nextAction` fields.
Excerpt fields carry `text` and source provenance. Replies are CLI reports;
tool-return events alone are not command or test verification. No command
verification contract is enabled by this change. Unidentified events never
borrow another event's request, progress, or result.

Migration `0127` adds tenant/session/launch/turn-scoped redacted observations,
bounded to 128 records per session and pruned after seven days on observation
or read. Full transcripts, reasoning, tool stdout and terminal history are
not stored. The server owns launch epochs; the attach-token fingerprint stays
internal. Supported final fields are Codex/Claude Stop replies, root OpenCode
completed assistant text with matching user parent, and Pi finalized text at
`agent_settled`. Kimi request/error fields are supported, but native final-file
reading remains disabled until source and round ownership can be established.
MiniMax Code's current fixed OSC signals provide status only. Missing result
or verification data is stated explicitly in cards and the Web summary panel.

Create body:

```json
{
  "projectId": "project-id",
  "aiTool": "codex"
}
```

Plain terminal creation also accepts `aiTool: "terminal"` and an optional
`shell` (`pwsh`, `powershell`, `cmd`, `bash`, `zsh`, `sh`). When omitted, the
Gateway probes its preferred shell and falls back to an installed native
shell; no supported shell returns `409` without creating a session row.
`GET /api/v1/sessions/shells` returns `{ platform, shells }` inside `data`,
where `platform` is the Gateway host's Node platform and each shell reports
`{ shell, available, command }`. Browser operating-system detection is only
an initial UI fallback; launch choices follow the Gateway host.

Copilot shell commands use temporary database-backed sessions or a reused
persistent Copilot shell. A command timeout stops the entire shell, preserves
the captured output tail and marks it exited; reopen a persistent shell to
continue. Post-submission monitoring errors also stop the shell. If shutdown
cannot be confirmed, `SHELL_SESSION_STOP_UNCONFIRMED` retains an error row
and blocks further Copilot shell commands for that project until the runtime
is verified stopped. Owner takeover transfers control and ends Copilot
monitoring; `userTookOver: true` does not imply the existing command stopped
and must not trigger an automatic retry. Copilot-only automatic shells skip
interactive profiles to avoid startup prompts consuming command input.

Delete semantics: a delete requires a confirmed stop receipt from the Session
Server daemon; while the stop is unconfirmed (the CLI exited but a descendant
still holds the process group, or the runtime is briefly unreachable) the
request fails with `409 SESSION_RUNTIME_STOP_UNCONFIRMED` and the row plus its
durable stop proof are kept â retry once the leftover processes exit. A
pending stop proof also blocks project deletion; force-delete the session
first in that case.

`?onlyStopped=true` deletes only idle, stopped, exited, completed, or lost sessions after checking their current status under the lifecycle lock and verifying a stop receipt without stopping the runtime. It returns `409 SESSION_NOT_STOPPED` if the session is active or has another status. With `force=true`, unconfirmed sessions use the force-delete gate described below; leftover processes may continue running.

`?force=true` is the operator escape hatch: it is rejected with
`409 SESSION_FORCE_DELETE_NOT_ALLOWED` while the daemon reports the runtime
leader still `running` (or the runtime state cannot be verified â the gate
fails closed). Once the leader has exited (`exited`/`error`, or the runtime is
absent from the daemon), force delete revokes the pending stop confirmation,
makes a best-effort kill, records a `session_force_deleted` activity, and
deletes the row. Leftover descendant processes are not terminated and remain
the operator's responsibility.

Sessions launch an explicitly selected runtime CLI: the request body carries
`aiTool` (`claude` | `opencode` | `codex` | `kimi`), and projects without a
stored adapter hint reject creation with `400` when `aiTool` is omitted.

Session launch is model-agnostic: sessions always run with host-environment
credentials, and ForgeBadger injects no provider, model, or credential
environment at launch. Model/provider setup is per-CLI and user-global
through the CLI Config API below; each CLI process reads its
own global config files when it starts. `POST /:id/start` re-launches the
adapter the same way and never restores a ForgeBadger-managed provider
environment.

`PUT /api/v1/sessions/:id/last-prompt` persists the last prompt submitted to a
session so read-only surfaces (session lists, board) can label it. Body:

```json
{ "prompt": "ä¿®ä¸ä¸ç»å½é¡µ" }
```

The prompt is trimmed and must be non-empty (`400` otherwise); values longer
than 500 characters are truncated to 500. The session must belong to the
caller (`404` otherwise). The response is `{ code: 0, data: { session } }`
with the stored `lastPrompt` on the session payload; repeated writes are
idempotent.

`GET /api/v1/sessions/board` returns the session board aggregation in one
request: `{ code: 0, data: { board } }` where `board` contains the caller's
`projects` (project repository shape), all `sessions` (standard session
payload including `projectName` and `lastPrompt`), and `sessionTasks`, a map
from session id to at most 10 linked Project Manager work item summaries
(`{ id, title, status, priority, projectId, updatedAt }`, ordered by
`updatedAt` descending). A work item is linked when its task-packet details
embed `taskPacket.sessionId`; only links to the caller's own sessions are
returned, and work items with unparseable details are skipped.

### ACP Chat Sessions

Structured "chat" sessions drive a CLI over the
[Agent Client Protocol](https://agentclientprotocol.com) (JSON-RPC 2.0 over
stdio) instead of a PTY. They share the session board, notifications and work
states with terminal sessions; the detail route is `/sessions/acp/:id`.
Transcripts persist under `<state dir>/acp-sessions/<id>.json` (mode 0600)
and survive Gateway restarts as `stopped` sessions that can be resumed.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/v1/acp/agents` | ACP entry point per CLI: `support` (`native`/`bridge`/`unsupported`), `available`, resolved `command`/`args`, `installHint` for missing bridges. |
| `GET` | `/api/v1/acp/sessions` | Summaries (no timeline), most recent activity first. |
| `POST` | `/api/v1/acp/sessions` | `{ projectId, agentId, workspaceMode?: "project" \| "worktree", prompt? }` → `201` with status `initializing`; the handshake runs in the background and `prompt` is queued until it finishes. `409 ACP_AGENT_NOT_INSTALLED` carries the install command in `message`. |
| `GET` | `/api/v1/acp/sessions/:id?since=<revision>` | Detail. With `since`, `timeline` holds only items whose `rev` is newer and `timelineComplete` is `false`. |
| `POST` | `/api/v1/acp/sessions/:id/prompt` | `{ text?, images?: [{ mimeType, data }] }` → `202`; `text` or at least one image is required (≤4 images, each ≤2 MB decoded, bare base64, `image/png` \| `image/jpeg` \| `image/webp` \| `image/gif`; the route takes a 16 MB body). Starts a turn when idle, otherwise appends to `queue` with its images; never blocks for the turn. |
| `DELETE` | `/api/v1/acp/sessions/:id/queue/:queueId` | Drop a queued prompt. |
| `POST` | `/api/v1/acp/sessions/:id/permissions/:requestId` | `{ optionId }` (one of the request's options) or `{ decision: "allow" \| "reject" }`. |
| `POST` | `/api/v1/acp/sessions/:id/cancel` | Answers open permission requests with `cancelled`, sends `session/cancel`, clears the queue. |
| `POST` | `/api/v1/acp/sessions/:id/mode` \| `/model` \| `/config` | `{ modeId }`, `{ modelId }`, `{ configId, value }` → `session/set_mode`, `session/set_model`, `session/set_config_option`. |
| `POST` | `/api/v1/acp/sessions/:id/stop` | Ends the agent process, keeps the transcript. |
| `POST` | `/api/v1/acp/sessions/:id/resume` | Relaunches; uses `session/load` when the agent advertises `loadSession` (replayed history is not duplicated), otherwise `session/new` with a `CONTEXT_RESET` notice. |
| `DELETE` | `/api/v1/acp/sessions/:id` | Stops and deletes the transcript. The worktree, if any, is left in place. |
| `GET` | `/api/v1/acp/sessions/:id/git/changes` | Git status of the session's working directory. |

Timeline items (`kind`): `user` (`text`, optional `images`), `agent`, `thought`, `tool` (title, `toolKind`,
`status`, `content` of `text`/`diff`/`terminal`/`resource`, `locations`,
`rawInput`/`rawOutput`), `plan`, `permission` (`state`: `pending` →
`approved`/`rejected`/`cancelled`/`expired`), `turn_end` (`stopReason`,
`durationMs`) and `notice`. Error codes on the session: `AUTH_REQUIRED`
(agent returned `-32000`; `authMethods` lists how to sign in),
`SPAWN_FAILED`, `INITIALIZE_FAILED`, `PROCESS_EXITED`.

Events: every change emits `acp_session_updated` on `/ws/events`
(`{ session_id, revision, status, pending_permission_count }`, throttled to
~80 ms per session); clients fetch `?since=<revision>`. Permission requests and
turn ends also emit `session_notification` (`hook_event_name` `acp_*`, link
`/sessions/acp/:id`) and `session_work_state_changed`.

### CLI Config and Provider Apply

Management of each code CLI's global config files
(Kimi `~/.kimi-code/config.toml`, Claude `~/.claude/settings.json`,
Codex `~/.codex/config.toml` + `~/.codex/auth.json`,
OpenCode `$XDG_CONFIG_HOME/opencode/opencode.json`,
Grok `$GROK_HOME/config.toml`, default `~/.grok/config.toml`;
Antigravity `$ANTIGRAVITY_CLI_HOME/settings.json`, default `~/.gemini/antigravity-cli/settings.json`;
`KIMI_CODE_HOME` / `CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `OPENCODE_CONFIG_DIR` /
`GROK_HOME` / `ANTIGRAVITY_CLI_HOME` overrides are honored):

Grok apply writes `[models].default` and one managed `[model.<key>]`.
`auth.json` and `mcp_credentials.json` are not managed targets.
Antigravity CLI manages models through its native Google account login and
supports settings inspection/editing (`settings.json`) without third-party
`apply-provider` writes.

- `GET /api/v1/cli-config/adapters`
- `GET /api/v1/cli-config/:adapter`
- `GET /api/v1/cli-config/:adapter/file?path=<name>`
- `PUT /api/v1/cli-config/:adapter/file` â raw file write (whitelisted file names, 128 KB cap, atomic write, mode `0600`)
- `GET /api/v1/cli-config/:adapter/fields` â static curated field schema
- `GET /api/v1/cli-config/:adapter/field-values` â current values with secrets redacted
- `PATCH /api/v1/cli-config/:adapter/fields` â body `{ "updates": { "<fieldKey>": value | null } }`; `null` deletes the key, unknown keys / enum / type mismatches are rejected before any write, and an empty `updates` object is a no-op that does not rewrite (and reformat) the file
- `PUT /api/v1/cli-config/:adapter/providers/:providerId`
- `DELETE /api/v1/cli-config/:adapter/providers/:providerId`
- `PUT /api/v1/cli-config/:adapter/models` â body carries `alias` (Kimi only; aliases may contain `/`)
- `DELETE /api/v1/cli-config/:adapter/models` â body carries `alias`
- `PUT /api/v1/cli-config/:adapter/default-model`
- `POST /api/v1/cli-config/:adapter/apply-provider/preview`
- `POST /api/v1/cli-config/:adapter/apply-provider`
- `POST /api/v1/cli-config/:adapter/rollback`

`/adapters` and `/:adapter/fields` expose only static non-sensitive metadata.
Every other operation reads or writes the shared host-global CLI config root
and therefore requires instance-admin authority. Raw file reads are always
redacted and `reveal=1` is removed/rejected.

For Claude Code, a configured `anthropicBaseUrl` takes precedence and is
applied directly, without requiring Gateway routing to be enabled, even when
an older client sends `routeThroughGateway: true`. Legacy providers with
`apiFormat: "anthropic"` and `baseUrl` also connect directly. Providers with
only an OpenAI / OpenAI-compatible endpoint require Gateway routing. A
successful direct apply clears the previous Claude routing assignment while
preserving the user's routing-enabled preference.

Provider apply maps a Model Center provider profile (plus a model profile and
credential) onto the adapter's native config format. Preview and apply share
the same body:

```json
{
  "providerProfileId": "provider-profile-id",
  "modelProfileId": "model-profile-id",
  "credentialId": "credential-id",
  "modelMapping": { "opus": "model-profile-id", "sonnet": "...", "haiku": "...", "fable": "...", "subagent": "..." },
  "reasoningEffort": "high"
}
```

Model selection is adapter-specific:

- **Claude**: `modelProfileId` is the primary model (`ANTHROPIC_MODEL`).
  `modelMapping` pins the alias roles `opus` / `sonnet` / `haiku` (unset roles
  fall back to the primary model) plus the optional `fable` / `subagent` slots;
  every value must be a model profile owned by the provider. The deprecated
  `ANTHROPIC_SMALL_FAST_MODEL` is removed, never written, and the official
  `ANTHROPIC_DEFAULT_<ROLE>_MODEL_NAME` display names are maintained alongside.
- **Codex**: `modelProfileId` selects `model`; `reasoningEffort`
  (`minimal|low|medium|high`) is written as `model_reasoning_effort` and
  removed when omitted. `modelMapping` is rejected.
- **OpenCode**: apply is additive â the provider entry is upserted with all
  active models of the provider, and the user-owned top-level `model` key is
  never touched. `modelProfileId` is ignored.
- **Kimi**: `modelProfileId` selects `default_model`; the profile's
  capability tags and thinking-effort fields are projected into the Kimi
  Code `config.toml` alias entries (see Model Providers below).

`modelProfileId` defaults to the provider's default model and `credentialId`
to its first active credential. Preview returns `{ preview }` with per-file
`targetPath`, redacted `current`/`proposed` content, `changedFields`, and
`warnings`, without touching disk; per-file `operation` is one of
`create | update | delete | none` (`delete` applies to a Codex `auth.json`
whose last managed field was removed â Codex errors on an empty `auth.json`
but shows the login screen when the file is missing). Apply validates the
provider base URL
through the SSRF guard, takes an exclusive cross-process target lock, writes
an AES-256-GCM-encrypted backup under the state directory, then atomically
writes each target file with mode `0600` â including the plaintext credential,
matching each CLI's native config format. Unsafe targets (for example
symlinks) are rejected
before any write, and a multi-file failure rolls back the files already
written. Apply returns `{ result: { adapter, backupId, changed, files } }`.
Rollback accepts an optional `{ "backupId": "..." }` and restores the given (or
latest) backup, returning `{ result: { adapter, backupId, restoredFiles } }`.

### Codex Provider Notes

For Claude Code sessions, both create and restart paths merge ForgeBadger command
hooks into `.claude/settings.local.json` before Session Server launch.

OpenAI is a normal verified provider. Applying a provider to Codex writes
`model`, `model_provider`, and a `model_providers.<id>` entry with `base_url`,
`wire_api = "responses"`, and `experimental_bearer_token` (the API key) into
`~/.codex/config.toml` â the Codex 0.149+ provider-table layout, where third-party
credentials live in the provider table. The legacy `OPENAI_API_KEY` slot is
removed from `~/.codex/auth.json` (other existing `auth.json` fields such as
ChatGPT login tokens are preserved); an `auth.json` left empty by that removal
is deleted outright. Provider/model configuration is user-global because
Codex does not permit those keys to be overridden by project configuration.
The retired `/api/v1/codex/subscription/**` route is not mounted and returns the
normal 404 behavior.

Before writing a chat-wire plan, preview and apply validate the planned
`config.toml` against the installed Codex binary: the Gateway runs `codex exec`
in a throwaway `CODEX_HOME` with every provider endpoint pointed at a dead
loopback URL, so only the config-load phase is exercised (no real gateway is
called and no credential leaves the module). When the installed Codex rejects
the chat-wire plan (Codex 0.157.x and later removed `wire_api = "chat"`), the
preview adds a `CODEX_WIRE_API_UNSUPPORTED` warning marker plus a
human-readable message, and apply refuses with typed `409
CLI_CONFIG_APPLY_CODEX_WIRE_API_UNSUPPORTED` without writing any file or
recording a backup. `responses`-wire plans skip the probe, and probe
infrastructure failures (missing CLI, timeout, unparseable plan) never block
an apply.

### Models

The legacy `/api/v1/models` endpoint and its flat `models` table were removed
in the two-model-system unification. `model_profiles` (owned by a provider
profile) is now the single source of truth for models, and every table that
references a model (`sessions.model_id`, `user_settings.model_id`,
`model_cost_rates.model_id`) points at `model_profiles.id`. Manage models
through the Model Providers API below; `GET /api/v1/model-providers` returns
the full provider/profile/model/credential inventory.

### Model Providers

- `GET /api/v1/model-providers/capabilities`
- `GET /api/v1/model-providers`
- `POST /api/v1/model-providers`
- `PATCH /api/v1/model-providers/:id`
- `DELETE /api/v1/model-providers/:id` â typed `409
  PROVIDER_IN_USE_BY_SESSION` takes precedence over
  `PROVIDER_IN_USE_BY_BINDING`; active and revoked references remain intact.
- `GET /api/v1/model-providers/:id/models`
- `POST /api/v1/model-providers/:id/models`
- `PATCH /api/v1/model-providers/:id/models/:modelId`
- `DELETE /api/v1/model-providers/:id/models/:modelId` â typed `409
  MODEL_IN_USE_BY_SESSION` takes precedence over `MODEL_IN_USE_BY_BINDING`.
- `POST /api/v1/model-providers/:id/models/sync`
- `GET /api/v1/model-providers/applied`
- `GET /api/v1/model-providers/applied/:adapter`
- `GET /api/v1/model-providers/:id/balance`
- `POST /api/v1/model-providers/:id/balance`

Model sync fetches the provider's model list through its OpenAI-compatible
`/v1/models` endpoint (version-segment aware, so bases like
`https://api.z.ai/api/paas/v4` resolve to `/paas/v4/models`). Authentication
follows the provider's API format: Anthropic-format providers send
`x-api-key` + `anthropic-version`, Google-format providers send
`x-goog-api-key`, and everything else sends `Authorization: Bearer`.
Anthropic-format responses are paginated (`has_more`/`last_id` cursors,
bounded at 20 pages) so full model inventories are collected. Sync only adds
missing models; existing model profiles are left untouched. When the
provider's model list reports a context size (`context_length`,
`context_window`, `max_context_length`, or `max_input_tokens`), sync fills it
into the created model profile's `contextWindow` â Claude applies inject it as
`CLAUDE_CODE_MAX_CONTEXT_TOKENS` (fill-only; `CLAUDE_CODE_AUTO_COMPACT_WINDOW`
is never written); Kimi Code, PI, MiniMax Code, and Grok applies also write
it into the CLI's native config.

Model profiles also carry `supportEfforts` â an array drawn from
`low | medium | high | xhigh | max` (Kimi Code's effort ladder; Codex uses
its own `minimal|low|medium|high` and is not part of this enum) â and
`defaultEffort`, one of the selected levels or `null`. Create and patch
reject a `defaultEffort` that is not among the profile's
`supportEfforts`. On PATCH, omitting either field keeps the stored value;
an explicit `[]` or `null` clears it. When a provider is applied to Kimi
Code, both fields are projected into the `~/.kimi-code/config.toml` alias
entries under `[models]`, keyed by the `<providerKey>/<modelId>` alias:
`supportEfforts` becomes `support_efforts` and `defaultEffort` becomes
`default_effort` (each removed on re-apply when unset, so a stale effort
is never pinned). The profile's capability tags are projected the same
way: `vision` â `image_in`, `video` â `video_in`, `audio` â `audio_in`,
`reasoning` â `thinking`, `tools` â `tool_use` (`chat`, `code`,
`embedding`, and `always_thinking` have no Kimi Code counterpart and are
not written). Alias entries are upserted by merge: every other
hand-written key survives, projected capabilities are unioned with any
hand-written ones (de-duplicated, first-seen order), and
`max_context_size` is the profile's `contextWindow` when positive,
otherwise the entry's existing positive value, otherwise the 262144
default.

`POST /api/v1/model-providers/:id/balance` checks the remaining balance or
subscription quota for providers with a known endpoint, detected from the
provider base URL host. Balance endpoints: DeepSeek, StepFun, SiliconFlow,
OpenRouter, Novita AI. Coding-plan quota windows: Kimi For Coding
(`limits[].detail` 5-hour window + `usage` weekly window) and MiniMax
(`coding_plan/remains`, general bucket 5-hour/weekly remaining percentages).
Quota entries may carry `limit` and `resetsAt`. The request body accepts an
optional `credentialId` and `timeoutMs`; the credential is decrypted only in
memory. The response is `{ supported, detectedProvider?, balances: [{ label,
remaining, unit, isAvailable?, limit?, resetsAt? }], checkedAt }`;
unsupported providers return `supported: false` with an empty list, and
upstream failures return `502` with a redacted message.

`GET /api/v1/model-providers/:id/balance` is the polling-friendly read twin:
it serves a 60-second in-memory cache per user and provider (marked
`cached: true` on a hit), while `POST` always queries upstream and repopulates
the cache. Both share the balance probe rate limit.

`GET /api/v1/model-providers/applied/:adapter` returns the provider last
applied to that adapter's global CLI config via
`/api/v1/cli-config/:adapter/apply-provider`, read from the per-user
`cli_config_applied_providers` pointer (written on apply, cleared on rollback,
cascade-deleted with the provider). The response is `{ appliedProvider:
{ providerProfileId, providerName, providerStatus, modelProfileId, appliedAt }
| null }`; it requires only authentication (not instance admin) so the session
sidebar can render the provider quota module.

`GET /api/v1/model-providers/applied` is the aggregate read twin: it returns
all four adapters (`claude`/`opencode`/`codex`/`kimi`) in one call as
`{ adapters: [{ adapter, applied, configDefaultModel, stale }] }`, where
`applied` extends the single-adapter payload with `modelId`/`modelName`
(nullable when the pointer references a deleted provider or model, which also
forces `stale: true`). For instance admins the response additionally compares
each adapter's CLI config `defaultModel` against the pointer (Kimi's
`<providerKey>/<modelId>` form is compared by its model segment) and sets
`stale: true` on mismatch; non-admins always receive `configDefaultModel: null`
and `stale: false`. Authentication only; never fails on unreadable CLI configs.

The retired provider-level `preview-apply`/`apply` routes are no longer
mounted and return the normal 404 behavior.

Provider profiles own metadata, models, and encrypted credentials. Applying a
provider to a CLI's global config files goes through
`/api/v1/cli-config/:adapter/apply-provider` (see above). The capabilities
endpoint is the server source of truth for adapter compatibility across all
four CLIs. Historical `PROVIDER_IN_USE_BY_BINDING` /
`MODEL_IN_USE_BY_BINDING` conflicts can still be returned for rows referenced
by pre-decoupling records; those references remain intact.

The web console ships a static, client-side list of provider presets
(endpoints, auth type, API format) that prefill the add-provider form.
Presets never carry model lists, there is no server-side
preset catalog API, and no models are seeded at creation â the model list is
always synced live from the configured provider endpoint.

Creating a Provider Profile:

```json
{
  "name": "Local Gateway",
  "providerKey": "local-gateway",
  "baseUrl": "https://gateway.example.com/v1",
  "authType": "api_key",
  "apiFormat": "anthropic",
  "supportedAdapters": ["claude"]
}
```

`name`, `providerKey`, `authType`, and `apiFormat` are required; at least one
of `baseUrl` / `openaiBaseUrl` / `anthropicBaseUrl` should be supplied for
model sync to work.

Model sync uses the selected Provider Profile's OpenAI-compatible base URL; an
Anthropic-format provider uses its Anthropic base URL instead. It uses the
saved credential and fails with an error instead of falling back to built-in
defaults when the model-list endpoint cannot be fetched.
Plaintext credentials are decrypted only inside Gateway memory for the
outbound provider request.

### API Keys And Credential Mode

- `GET /api/v1/api-keys`
- `POST /api/v1/api-keys`
- `POST /api/v1/api-keys/:id/rotate`
- `DELETE /api/v1/api-keys/:id`

Create body:

```json
{
  "provider": "anthropic",
  "name": "Claude Key",
  "plaintextKey": "sk-..."
}
```

Rotate body:

```json
{
  "plaintextKey": "sk-..."
}
```

API key responses must never include `plaintextKey` or encrypted ciphertext.
Plaintext is accepted only on create/rotate requests, encrypted with
AES-256-GCM at rest, and discarded after use.

Sessions always launch with host-environment credentials; no credential mode is
recorded or selectable at launch. Deleting a referenced provider
credential returns a disposition. Unreferenced credentials are physically
`deleted`; session-referenced credentials are `revoked`, remain addressable for
provenance, and make future start/recovery fail before decryption until the
credential is explicitly rotated/reactivated. Rotation increments the
credential generation; a running CLI environment is not mutated.

Revealing a stored credential is the only read path that returns the plaintext
secret. `POST /api/v1/model-providers/:id/credentials/:credentialId/reveal`
takes the caller's account password in the body and verifies it with a bcrypt
comparison on top of the session JWT; a wrong password answers 401 and does not
log the session out. Only the owning user's own `active` credentials can be
revealed: unknown or foreign provider/credential ids answer 404, revoked
credentials and provider/credential mismatches answer 400. The endpoint is
rate-limited to five attempts per user per minute, and each successful reveal
writes a `model_provider.credential.reveal` audit entry.

### Templates

- `GET /api/v1/templates`
- `GET /api/v1/templates/builtins`
- `GET /api/v1/templates/:id`
- `POST /api/v1/templates`
- `POST /api/v1/templates/:id/clone`
- `PUT /api/v1/templates/:id`
- `PUT /api/v1/templates/:id/files/*`
- `GET /api/v1/templates/:id/export`
- `POST /api/v1/templates/import`
- `POST /api/v1/templates/import/git`
- `GET /api/v1/templates/:id/versions`
- `POST /api/v1/templates/:id/versions/:versionId/restore`
- `GET /api/v1/templates/:id/usage`
- `POST /api/v1/templates/:id/sync/preview`
- `POST /api/v1/templates/:id/sync/apply`
- `DELETE /api/v1/templates/:id`

Built-in templates are read-only. Clone creates a tenant-owned custom template
that can be edited and applied to projects. Template file writes use the same
path safety and conflict pipeline as project config generation.
Every template must declare the CLI `adapter` its config files render for:
`POST /api/v1/templates` requires it (`400` otherwise), `PUT` may change it
but not clear it, package import requires it, and rendering/syncing a
template that somehow lacks one fails with `TEMPLATE_ADAPTER_MISSING`.
Custom templates may carry `visibility: "private" | "shared" | "admin"`.
Private remains the default; shared templates are readable by other users; admin
templates are readable by their owner and users with `role = "admin"`. Mutation
and deletion remain owner-scoped.
Version restore is owner-scoped, rejects built-in templates, snapshots the
current custom template state as `template.restore`, then replaces metadata and
files from the selected history record.
`usageCount` on template responses is derived in real time from the tenant's
projects referencing the template (`COUNT(projects WHERE template_id)`) rather
than a stored counter.
`GET /api/v1/templates/:id/usage` returns the projects using a template with a
per-project config status: `compliant`, `stale` (files differ from the
template), or `missing` (no generated files).
`POST /api/v1/templates/:id/sync/preview` dry-runs rendering the template for
one or more projects (optional `projectIds`, max 20) and reports missing,
identical, modified, and unsafe files per project without writing to disk.
`POST /api/v1/templates/:id/sync/apply` writes the template files into the
selected projects, applying per-project `decisions` (`skip`/`overwrite`) for
conflicting paths; each project is applied independently and failures are
reported per project. Results are recorded in the audit log and a
`template.config_sync` activity.
`POST /api/v1/templates/import/git` imports a template from a public Git
repository. The Gateway shallow-clones the `url` (optional `branch`, default
branch when omitted) into a temporary directory, reads every text file from
it, infers the `adapter` from well-known config filenames, and creates a
tenant-owned custom template. The import is rejected with `400` when no
well-known config filename identifies an adapter. The template is named after
the repository unless a `name` is supplied; `description` is optional. Body:
`{ url, branch?, name?, description? }`. Files that are binary, larger than
512 KiB, beyond a 5 MiB total, or past the 500-file cap are skipped rather
than failed. On success (201) the response carries `{ templateId, name,
adapter, fileCount, skippedFiles }`. Clone or URL errors return `400`; a
repository that contains no importable files returns `404`.

### Agents

- `GET /api/v1/agents`
- `GET /api/v1/agents/templates`
- `POST /api/v1/agents`
- `GET /api/v1/agents/:id`
- `PUT /api/v1/agents/:id`
- `DELETE /api/v1/agents/:id`

`GET /api/v1/agents/templates` returns static quick-create templates for
planner, backend, frontend, reviewer, and test-writer roles. Templates are
form seeds only; creating an Agent still uses `POST /api/v1/agents` and the
caller may edit all generated fields before saving.

Agent rows are tenant scoped. `projectId` and `modelId` references are validated
against the current user. Active project Agents are rendered into the adapter
agent directory during project config generation: `.claude/agents/*.md`,
`.opencode/agents/*.md`, or `.codex/agents/*.md`.

### Skills

- `GET /api/v1/skills`
- `GET /api/v1/skills/sources`
- `GET /api/v1/skills/templates`
- `POST /api/v1/skills/local-sync`
- `POST /api/v1/skills`
- `POST /api/v1/skills/install/preview`
- `POST /api/v1/skills/install`
- `POST /api/v1/skills/install/github/preview`
- `POST /api/v1/skills/install/github`
- `POST /api/v1/skills/check-updates`
- `POST /api/v1/skills/:id/check-update`
- `POST /api/v1/skills/:id/update`
- `GET /api/v1/skills/:id`
- `PUT /api/v1/skills/:id`
- `DELETE /api/v1/skills/:id`
- `POST /api/v1/skills/:id/toggle`
- `GET /api/v1/projects/:id/skills`
- `POST /api/v1/projects/:id/skills/:skillId`

Global Skill enablement controls whether the Skill is generally active.
Project Skill enablement controls whether it is rendered into the adapter skill
directory during config generation. Claude Code uses
`.claude/skills/<skill-name>/SKILL.md`; OpenCode uses
`.opencode/skills/<skill-name>/SKILL.md`; Codex uses the agent-compatible
`.agents/skills/<skill-name>/SKILL.md` location. Skill content is treated as
text when rendered by React and when written to config files.
Skills may carry `visibility: "private" | "shared" | "admin"`. Shared Skills
are readable by other users; admin Skills are readable by their owner and users
with `role = "admin"`. Owner-scoped write checks remain unchanged.

`GET /skills/sources` retains the legacy manual source definitions. Local manual
creation uses `/skills` or `/skills/install` with `sourceId: "local"`. Remote
installation uses the reviewed registry flow below. New remote Skills are saved
as private, disabled, tenant-owned records; optional project selection overrides
that project's selection only. Configuration preview/sync activates the files.

`GET /api/v1/skills/templates` returns static quick-create templates for plan,
review, verify, debug, and release workflows. Each template includes a Skill
name, title, description, source, version, and full `SKILL.md` content. The Web
console uses these records only to prefill the create form; it does not create a
Skill until the user saves.

`GET /api/v1/skills` also performs a best-effort local discovery pass before
returning the tenant Skill list. Discovery scans user-level Claude Code Skills
from `${CLAUDE_CONFIG_DIR:-~/.claude}/skills` and agent-compatible Skills from
`${AGENTS_HOME:-~/.agents}/skills`. ForgeBadger does not scan project ancestors,
command directories, OpenCode directories, Codex directories, plugin caches, or
plugin marketplace checkouts by default; use `FORGEBADGER_SKILL_DIRS` with a
platform path-delimited list when additional roots should be imported explicitly. Discovered
`SKILL.md` files are synced as `source: "local"`. Existing local Skills with
the same name have description, version, and content refreshed while preserving
enablement state; non-local Skills with the same name are left untouched. The
response includes a `discovery` summary with scanned roots and
created/updated/skipped counts.
`POST /api/v1/skills/local-sync` runs the same discovery explicitly for the Web
console rescan action.

#### Remote Skill discovery and reviewed packages

The Web console uses `/skills`, `/skills/discover` and `/skills/sources`.
`/skills/install` displays the discovery page for existing links.

| Endpoint | Input and result |
| --- | --- |
| `GET /api/v1/skills/registry/search` | `q` (max 160), `provider=all\|github\|clawhub\|skills-sh`, `page` (zero-based), `includeSkillsSh=true\|false`; returns `items`, `total`, `page`, `hasMore`, per-provider `statuses` |
| `GET /api/v1/skills/registry/sources` | Tenant-owned GitHub sources with sync status and refresh time |
| `POST /api/v1/skills/registry/bootstrap` | Starts bounded background refresh of curated sources; disabled sources stay disabled |
| `POST /api/v1/skills/registry/sources` | `{ repo: "owner/repo" }`; adds or refreshes a source (up to 20 configured sources) |
| `DELETE /api/v1/skills/registry/sources/:id` | Encoded `sourceId`, e.g. `github:owner/repo`; disables source and removes only its Skill catalog items, preserving installed Skills and Template items |
| `POST /api/v1/skills/registry/preview` | `{ locator }` to install, `{ skillId }` to update, `{ skillId, revisionId }` to restore; returns complete package, provenance, file changes, operation and a five-minute opaque token |
| `POST /api/v1/skills/registry/install` | `{ token, operation: "install"\|"update"\|"rollback", skillId?, projectId? }`; atomically consumes the exact reviewed package once; returns `{ skill, projectId? }` |
| `GET /api/v1/skills/:id/revisions` | Owner-only retained revision summaries, newest first; at most 20 versions |

Locators are `{ kind: "github", repo, path?, ref?, skillName? }`,
`{ kind: "clawhub", owner, slug, version? }`, or
`{ kind: "raw", url }` for an allowlisted standalone `SKILL.md` URL. GitHub
search uses tenant-owned cached indexes; ClawHub uses its public search API
when the query has at least two characters. skills.sh search is explicitly
opt-in and uses a compatibility adapter; it is not a guaranteed stable API.
Provider failures return partial results and status messages. Remote search
results are cached for 60 seconds; HTTP 429 honors bounded Retry-After backoff.
GitHub aliases are merged only when the full tenant catalog and installed
provenance identify a unique repository/path.

GitHub resolves refs using the small SHA representation, requests selected
subtrees directly, and fetches every package file at the same commit. Complete
CLI UTF-8 packages are limited to 257 files (including SKILL.md), 128 KiB per file
and 4 MiB total. Binary files, symlinks, submodules, unsafe paths, duplicate
case-insensitive paths and file/directory collisions reject the package.
Tree responses are bounded to 4 MiB and 10,000 entries; truncated trees reject
with an actionable error. All network requests validate public HTTPS endpoints
and pin validated DNS addresses to the actual socket. Redirects are refused.
`GITHUB_TOKEN`, if configured on the Gateway host, is sent only to
`api.github.com`, never to raw content hosts or other providers.

ClawHub resolution verifies publisher identity, pins a hosted version, checks
upstream block flags and verifies every file against its published SHA-256.
This is integrity checking, not a guarantee that Skill instructions are safe.
No downloaded scripts, hooks or dependency installers execute during installation.

Previews are owner-bound, held in bounded Gateway memory and expire after five
minutes or a Gateway restart. A newer preview replaces that user's prior one.
Install rechecks active ownership, project ownership and the current package
base before a transaction. It does not resolve the mutable upstream ref again.
Conflicts (including local edits, changed package, reused token or name conflict)
return 409; ownership misses return 404. Update checks compare the entire
package hash, including resource-only changes. `/skills/:id/check-update` and
`/skills/check-updates` retain their response shapes and persist `lastCheck`.

Snapshots live in tenant-scoped `cli_skill_revisions`; historical plain-Markdown
packages keep their original metadata and can be restored repeatedly. This
history is separate from Copilot Skill runtime revisions. Delete cascades the
CLI revision history. Update/rollback preserve current enablement and require
project config synchronization before existing exported files change.

Remote provenance adds `storage: "database"`, `packageHash`, `canonicalId`,
`locator` and `sourceUrl` to the existing origin fields. New remote installs do
not write or delete `${AGENTS_HOME}/skills`. Old directories bearing
`.forgebadger-managed.json` are excluded from local discovery and retained for
manual review. The UI warns that those legacy copies may still be loaded by a
CLI even after a ForgeBadger Skill is disabled/deleted; updating a legacy row
preserves that warning.

Legacy `/skills/install/preview`, `/skills/install/github`, `/skills/:id/update`,
the remote branch of `/skills/install`, and Skill catalog direct-install all
return `409` with `details.reason: "PREVIEW_REQUIRED"` and the new preview
endpoint. `/skills/install/github/preview` remains a repository file-list API.

### Remote Catalogs

- `GET /api/v1/catalog/sources`
- `GET /api/v1/catalog/items`
- `POST /api/v1/catalog/refresh`
- `POST /api/v1/catalog/marketplace-refresh`
- `POST /api/v1/catalog/items/:id/install`

Catalog refresh accepts `{ type, sourceId, label, url, timeoutMs? }`, fetches a
remote manifest with timeout and size limits, stores source refresh metadata,
and stores Skill or template catalog item metadata separately from installed
local content. Refresh never installs a Skill or imports a template; install
remains an explicit user action.

`POST /api/v1/catalog/marketplace-refresh` accepts `{ repo: "owner/repo", label?, timeoutMs? }`.
It discovers actual `SKILL.md` files, including nested plugin Skills and bounded
external GitHub plugin sources, under `sourceId: "github:<owner>/<repo>"`.
Bare plugin roots do not become installable Skills. Unsupported npm, archive
and command sources are reported as skipped. Metadata/file discovery failures
preserve corresponding prior entries with stale metadata; refresh does not
install anything. The discovery page bootstraps `anthropics/skills`,
`vercel-labs/agent-skills` and `openai/skills` on demand, not at Gateway startup.

Template catalog items use `itemType: "template"` and carry a `templatePackage`
metadata object with the same shape as template export/import packages.
`POST /api/v1/catalog/items/:id/install` imports a tenant-owned custom template
from a template catalog item. Catalog item reads and installs are tenant
scoped.

Skill catalog rows remain readable for migration compatibility. Direct Skill
catalog installation returns `PREVIEW_REQUIRED`; callers select an explicit
registry locator, review the complete package and consume its preview token.
Template catalog installation is unchanged.

### Audit Logs

- `GET /api/v1/audit-logs`

Query parameters:

- `action` filters to one action.
- `resourceType` filters to one resource type.
- `resourceId` filters to one resource id.
- `limit` returns 1 to 200 rows, defaulting to 50.

Audit logs are tenant scoped. Current audited actions include
`template.restore`, `project.config_sync`, `copilot.pending_action.approve`, and
`copilot.pending_action.reject`.
Template version audit rows are sanitized on read: ForgeBadger returns template
metadata, `fileCount`, and file paths, but not raw template file contents.
Copilot pending-action audit rows store redacted action input, the acting user
id, and bounded result details under `resourceType=copilot_run`.

### Notifications

- `GET /api/v1/notifications`
- `POST /api/v1/notifications/:id/read`
- `POST /api/v1/notifications/read-all`
- `DELETE /api/v1/notifications`

Query parameters:

- `category` filters the list to `session_event` (session lifecycle and AI CLI
  hook notifications) or `app_action` (user-initiated app action results such
  as apply-provider and provider model sync). Omit it to return all
  notifications.

Notifications are tenant-scoped and persisted in SQLite. Gateway stores session
lifecycle events, accepted AI CLI hook notifications from Claude Code,
OpenCode, Codex, Kimi Code and Pi (confirmed user-input prompts and main-session
completion/failure), and app action results before
broadcasting them on
`/ws/events`. The Web console uses these APIs to hydrate notification history
after reload, persist read state, mark all notifications read, and clear the
current user's notification list. AI CLI notification payloads include normalized
`notification_type`, `adapter`, `project_id`, `project_name`, `session_id`, and
`session_name` context. App action notifications carry `category=app_action`,
no session context (`sessionId` is null), and an `action`
(`apply_provider`/`model_sync`), `status`, `title_key`, and message in their
payload; they are also pushed live as `app_action_notification` events on
`/ws/events`.

CLI notifications are classified by lifecycle semantics rather than the selected
approval mode or arbitrary message keywords. `PermissionDenied`, `Interrupt`,
`SessionEnd`, subagent completion and background `Notification(task.completed)`
are accepted without broadcasting or creating notification rows. Main `Stop`
and `StopFailure` remain completion/failure signals; a CLI end-of-turn signal
cannot independently prove the whole user objective or acceptance checks passed.

- Claude uses `Notification(permission_prompt)` (the actual waiting dialog,
  normally delayed about six seconds), not the pre-decision `PermissionRequest`.
  The latter can be resolved by a hook or automatic reviewer. Child lifecycle
  events carrying `agent_id` are filtered, while real user-input notifications
  still reach the user even when a child agent initiated the request.
- Codex pre-review `PermissionRequest` lacks reliable reviewer identity, so it
  is not a notification. ForgeBadger launches its TUI with only
  `tui.notifications=["approval-requested"]`, OSC 9 delivery and the `always`
  notification condition. This changes notification settings, not approval
  policy. Structured `Stop` hooks provide main-session completion.
- Kimi Code keeps its documented just-before-user-prompt `PermissionRequest`.
  Generic `Notification` task events describe background work, so they are not
  promoted to main completion. Managed Kimi hooks live in its global config,
  not a project-local hook block.
- OpenCode checks native `parentID` through the SDK, emits root busy-to-idle
  transitions once and omits the idle echo after failure. Permission notices wait
  one second and recheck the server's pending list; replied/auto-resolved requests
  are dropped. Failed metadata lookup does not invent a root completion.
- Pi only forwards `agent_settled` and `ui_prompt_start` from contexts with a UI;
  headless child CLI processes inheriting ForgeBadger environment do not alert.

Unclassified terminal BEL and completion prose are not interpreted as approvals.
Known Codex approval OSC messages and OpenCode pending-input OSC 777 messages
remain supported. Reliable lifecycle alerts require managed hooks/plugins; when
hooks are disabled, a bare bell alone cannot establish completion or human input.
Existing CLI processes need restart to load the updated launch options/plugins;
the Gateway filter also handles older hook payloads without changing their
permission decisions or custom hook configuration.

Source contracts: [Claude hooks](https://code.claude.com/docs/en/hooks#notification),
[Codex TUI notifications](https://github.com/openai/codex/blob/main/codex-rs/tui/src/chatwidget/notifications.rs),
[Kimi Code hooks](https://moonshotai.github.io/kimi-code/en/customization/hooks),
[OpenCode notification lifecycle](https://github.com/anomalyco/opencode/blob/dev/packages/tui/src/feature-plugins/system/notifications.ts).

ForgeBadger bounds generated Codex `SessionEnd` handlers to Codex's three-second
maximum and aborts their local Gateway forwarding request after 2.5 seconds;
other generated Codex handlers retain a five-second timeout.
Claude hooks use `http` handlers and send the raw Claude hook payload as JSON
to ForgeBadger; Codex and Kimi use managed command scripts, while OpenCode uses a
managed plugin whose Gateway request aborts after 4.5 seconds. Headers interpolate
`FORGEBADGER_SESSION_ID` and
`FORGEBADGER_ATTACH_TOKEN` from the Session Server launch environment. The endpoint also
accepts the legacy wrapper payload used by older command-hook templates.

#### Feishu notification cards

- `GET /api/v1/notifications/feishu` returns `{ config, ready, blocker, targets }`.
- `PUT /api/v1/notifications/feishu` replaces the personal subscription with
  `{ enabled, targetId, types, webBaseUrl, revision }`.
  Result summaries are built-in notification content, with no extra opt-in.
  The retired `contentLevel` field accepts legacy `status`/`summary` inputs
  but normalizes both, and omitted fields, to `summary`. The revision must match
  the current version (initially `0`); stale updates return `409` with
  `details.code=CONFIG_CONFLICT`. Identical updates preserve the revision.
  Legacy `identityId` requests still select a private-chat target. Supplying
  conflicting `targetId` and `identityId` values is rejected as `TARGET_CONFLICT`.
  Arbitrary chat IDs, names, recipient types or availability fields are not accepted.
  Invalid Web addresses return `400`/`WEB_URL_INVALID`; unexpected server failures
  return `500`/`INTERNAL_ERROR`, without exposing internal messages.
- `POST /api/v1/notifications/feishu/targets/refresh` accepts `{}` and returns
  `{ targets }`. Private targets come from confirmed, current-account identities.
  Group candidates come from this user's configured chat IDs, authorized group
  routes and previously verified directory entries. The service intersects these
  with the current bot's group list using Feishu's `/im/v1/chats` API. Group names
  are bounded and redacted. Results are tenant/account-revision scoped. Each
  target includes `id`, `kind`, `name`, `chatId`, account/revision metadata,
  `available`, and `reason`. Reads use the cached directory; refreshes are explicit,
  coalesced per user, bounded to 20 seconds and 20 pages of 100 groups. Partial,
  failed or stale-account refreshes do not overwrite a complete directory.
- `GET /api/v1/notifications/feishu/deliveries` returns the latest 30 delivery
  metadata records: `id`, `type`, `status`, `errorCode`, and `createdAt`.
- `POST /api/v1/notifications/feishu/test` accepts only `{ requestId }` (UUID)
  and returns `202` with `{ id, status }`. Reusing the same request ID returns
  the existing record, including after configuration changes. It cannot
  supply arbitrary message content or a recipient.

The subscription defaults off. Types are `attention`, `failure`, `completion`
(selected by default), `lifecycle`, `app_action`, and `automation`. These map
to persisted CLI notifications, app-action results, and automation result
notifications; ordinary Copilot runs do not emit a notification merely by
finishing. Existing notification history is not backfilled.

CLI card headers contain the event state, with the request shown once in the
body. Result/error/pending-action information precedes secondary context.
Captured native reply, progress, and detailed-error excerpts appear by default
for enabled subscriptions. The settings UI explains that the selected
private-chat recipient or group members can see those excerpts; it has no
content-level selector. They are redacted before truncation and kept
as inert plain text within an 1800-Unicode-character body budget. The summary
is frozen before local notification/queue creation, rather than looked up
again when delivery occurs. CLI response completion is not task acceptance.

Saving an enabled subscription explicitly authorizes outbound notifications to
one selected private chat or verified group. Group targets are never selected
automatically; the UI identifies that group members can see the chosen notification
types. Inbound command allowlists and remote-operation routes
are independent and unchanged. A confirmed private chat does not need to be in
the inbound command allowlist to receive notifications.

Enablement and every send require an active user, current enabled Feishu account,
enabled integration, and valid target. Emergency stop prevents delivery. Private
targets retain identity-revocation checks. Group sends check the bot's current
membership through `/im/v1/chats/:chatId/members/is_in_chat`; missing group-read
permissions are reported in delivery records, and no message is sent. The app
needs access to the group-list and membership-check APIs for group notifications.
Settings and delivery metadata remain tenant scoped. Disabling is possible after
the target becomes stale. Configuration changes cancel pending deliveries; sends
recheck the exact subscription/target versions and source notification after
network waits and immediately before the message request.
Migration `0128` upgrades historical `status` rows to `summary`, cancels their
old pending work and increments revision. It preserves notification enablement,
target, types and Web address and does not backfill notification history.
Already-submitted Feishu requests cannot be recalled; their receipt retains
the existing delivered/failed/unknown semantics. Long-task progress
subscriptions and in-place card updates are not enabled by this change.

Target unavailability and recovery increment its revision so old queued work
cannot revive. Updating a group name or verification timestamp preserves the
revision. Migration `0120` retains existing private subscriptions and cancels
old pending entries (`TARGET_MIGRATED`) rather than redirecting them. Existing
in-flight and completed delivery records retain their prior outcome semantics.

The local notification and durable delivery entry are created in one SQLite
transaction. Invalid notification authority skips external delivery without
blocking local notification persistence. Queued attention and test cards expire
after 10 minutes; other types expire after 24 hours. Definite pre-send failures
and HTTP 429 receive bounded retries (up to five attempts). A send with no
reliable receipt, or an expired in-flight lease, becomes `unknown` and is not
automatically resent. Other statuses are `pending`, `sending`, `delivered`,
`failed`, and `cancelled`; `delivered` means Feishu acknowledged the message,
not that the user read it. Gateway restarts resume pending entries.

#### Telegram notification messages

Telegram notifications reuse the Feishu notification authority and queue model
with a separate, independent personal subscription (migration `0142`).

- `GET /api/v1/notifications/telegram` returns `{ config, ready, blocker, targets }`.
- `PUT /api/v1/notifications/telegram` replaces the subscription with exactly
  `{ enabled, targetId, types, webBaseUrl, revision }`; unknown fields return
  `400`/`INPUT_INVALID`. Revision, `CONFIG_CONFLICT`, `TYPES_REQUIRED`,
  `WEB_URL_INVALID` and `INTERNAL_ERROR` semantics match the Feishu endpoint.
- `GET /api/v1/notifications/telegram/deliveries` returns the latest 30 delivery
  metadata records: `id`, `type`, `status`, `errorCode`, and `createdAt`.
- `POST /api/v1/notifications/telegram/test` accepts only `{ requestId }` (UUID)
  and returns `202` with `{ id, status }`; reusing a request ID returns the
  existing record.

Targets are confirmed, active Telegram private-chat identities on the current
bot account revision (`private:<identityId>`). Group delivery is not supported,
and there is no target-refresh endpoint. The bot token is decrypted only inside
the worker. Types, defaults, expiry, the one-transaction enqueue alongside the
local notification, configuration-change cancellation and the send-time
recheck (active user, current enabled bot account, enabled integration without
emergency stop, unchanged subscription/target revisions and an existing source
notification, immediately before the request) follow the Feishu rules above.

Messages are sent with `sendMessage` as plain text without `parse_mode`, so
notification content cannot inject markup. The body is the same redacted,
1800-character-budgeted content as the Feishu card, prefixed with the
`ForgeBadger · <state>` title. When `webBaseUrl` is set, the message ends with
a view link instead of a button. Messages carry no approval actions. HTTP 429
honours `retry_after` within the five-attempt bound. A Telegram error payload
(for example, the user blocked the bot) is `failed`/`SEND_REJECTED`. Network
errors or 5xx after the request starts become `unknown`/`SEND_UNCERTAIN` and
are never resent. `delivered` means Telegram accepted the message and stores
its `message_id`.

Cards use Feishu JSON 2.0 `interactive` messages with bounded, redacted plain
text and no approval actions. An optional `webBaseUrl` enables view buttons
using canonical ForgeBadger paths; credentials, query strings, fragments,
and non-HTTP(S) schemes are rejected. Use an address reachable from the
receiving device. Leaving it empty sends summary cards without a button.

CLI cards lead with a recent user-request excerpt when available, falling back
to the session name; short/full session IDs remain available for identification.
The event appears once in the header (for example, “回复结束”), without repeated
progress or acceptance boilerplate. The original timestamp uses the Gateway's
local timezone with an explicit UTC offset. Existing notification title, tool
and error detail remain plain text.

Codex and Claude managed hooks include `UserPromptSubmit`. After session-token
authentication, the Gateway stores a redacted, bounded 600-character excerpt in
`sessions.last_prompt`; child-agent prompts do not replace it. Redaction happens
before truncation and is repeated when rendering older notification payloads.
Prompt submission does not generate a notification or wake Copilot. When valid
native session/turn metadata exists, a separate tenant- and ForgeBadger-session-
scoped snapshot is retained (up to 128 per session; cascades on session deletion).
Lifecycle notifications copy only the matching native session/turn excerpt into
their payload, labelled “最近请求”. Claude events without a turn ID match only
the same native session's no-turn snapshot. Unknown turns, invalid/missing native
metadata and child-agent events fall back to the session name, without borrowing
another request. Later requests cannot rewrite old cards. Existing CLI sessions
must reload/restart to load newly added hooks; other adapters without native
identity metadata fall back to the session name. Migration does not associate
preexisting `last_prompt` values with an inferred native identity.
No arbitrary transcript path or terminal history is read for this feature.

Before each Copilot model call, recent CLI notifications are projected as optional
historical observations. Channel conversations use their currently authorized
route's project; Web conversations use the selected project or projects referenced
by their prior tool calls. An unscoped fresh Web conversation receives none.
Queries require tenant ownership and agreement between the event's project and
the current session's project. Deleted sessions, revoked channel scopes and events
older than seven days are excluded. At most eight sessions' latest notifications
are included; small context budgets can omit observations without displacing the
user goal or tool evidence. Observations do not create model turns or duplicate
chat messages, and do not depend on successful Feishu delivery. CLI reply/session
end remains distinct from overall task acceptance in model context.

### Activities

- `GET /api/v1/activities`

Query parameters:

- `sessionId` filters to a single session.
- `projectId` filters to a single project.
- `agentId` filters to activities from sessions currently linked to an Agent.
- `limit` returns 1 to 200 rows, defaulting to 50.

Activities are tenant-scoped structured operation rows for session launch,
start, stop, reconnect, delete, model switch, config write, permission prompt,
permission denial, and adapter error events.
They intentionally do not store terminal scrollback; terminal pane history
remains in the Session Server.

### Session Snapshots (retired)

`/api/v1/snapshots` and the Web `/history` page were removed on 2026-11-15.
They only recorded a metadata row per session start and offered a restore
that duplicated `POST /api/v1/sessions/:id/start`. The `session_snapshots`
table stays declared for migration continuity and is no longer written.

### Usage Analytics

- `GET /api/v1/usage/summary`
- `GET /api/v1/usage/rates`
- `PUT /api/v1/usage/rates/:modelId`

Usage summary aggregates tenant-owned session duration by adapter, project, and
model. Optional per-model rates are user-configured hourly rates. Cost fields
are labeled `estimated` and are duration-based only; ForgeBadger does not claim
provider token billing accuracy from this endpoint.

`GET /api/v1/sessions/work-state` returns `{ states, snapshotAt }` for the
authenticated user's sessions. Each state is `{ sessionId, state, updatedAt }`,
where `state` is `working`, `idle`, or `unknown`; timestamps are epoch milliseconds.
This runtime snapshot repairs missed task lifecycle events after browser navigation,
refresh, or event-stream reconnect. A live CLI process does not imply active work.
Before a native task event is observed (including after Gateway restart), a running
session is `unknown` and its tab dot is static. Non-running sessions are `idle`.
No prompts or terminal history are retained in this runtime work-state cache.

### Session Hooks

- `POST /api/v1/session-hooks/cli-notification`
- `POST /api/v1/session-hooks/cli-notification/:sessionId`

This unauthenticated endpoint is for ForgeBadger-generated AI CLI hooks: Claude
Code HTTP hooks, the OpenCode notification plugin, Codex hooks, and Kimi hooks.
All integrations are materialized by the Gateway on session create/restart. It requires
`X-ForgeBadger-Session-Token` to match the session attach token and accepts
either legacy `{ sessionId, event }` payloads or raw Claude Code hook JSON sent
by Claude Code HTTP hooks / the OpenCode plugin. The session id may be supplied
in the path or `X-ForgeBadger-Session-Id`. The payload may carry an optional
`adapter` field (`"claude"` by default; other integrations send `"opencode"`,
`"codex"`, or `"kimi"`). Accepted hook payloads are normalized to
`permission_prompt`, `permission_denied`, `task_completed`, `task_interrupted`,
`task_failed`, or `session_ended` and emit a user-scoped `session_notification` event on
`/ws/events`.

Root `UserPromptSubmit`, `TaskStarted`, and `TurnStarted` hooks update the work
indicator to `working` without creating notifications. Root completion/failure,
interrupt, session-end, and process-stop events reset it to `idle`. Child-agent
completion and an older identified native turn cannot clear a newer task's work
indicator. Claude/Codex use their prompt hooks, OpenCode uses root busy/retry
status, Kimi uses prompt/turn-start hooks, and Pi uses interactive `agent_start`.
Changed hook bundles are loaded by CLI sessions on their next restart.

### External MCP Endpoint

- `POST /mcp` (MCP Streamable HTTP, JSON-RPC; not part of `/api/v1`)
- `POST /api/v1/mcp/tokens`
- `GET /api/v1/mcp/tokens`
- `PATCH /api/v1/mcp/tokens/:id`
- `DELETE /api/v1/mcp/tokens/:id`

The Gateway can expose a Model Context Protocol server for external AI agents
(Claude Code, Kimi Code, Cursor, â¦). It is mounted only when
`FORGEBADGER_MCP_ENABLED=true`; otherwise `/mcp` and the token routes return
`404`. The transport is Streamable HTTP in stateless mode: every `POST` is
independent, no SSE streams or session state are kept, and `GET`/`DELETE`
return `405`. Both protocol eras are served (MCP TypeScript SDK v2,
`@modelcontextprotocol/server`): 2026-07-28 clients send self-describing
requests (`server/discover`, per-request `_meta`, no `initialize`); 2025-era
clients keep the `initialize` handshake and negotiate up to `2025-11-25`
with unchanged SSE-framed responses. Modern `tools/list` results carry
`ttlMs: 0` and `cacheScope: "private"` because the list depends on the token
and the owner's tool switches. Cross-origin browser requests may include
`MCP-Protocol-Version`, `MCP-Method`, and `MCP-Name` in the preflight.
The endpoint uses the MCP JSON-RPC response envelope.

DNS-rebinding protection (per the MCP transport spec): a request carrying an
`Origin` header must present a loopback origin (`http`/`https` on
`127.0.0.1`, `localhost`, or `[::1]`, any port); any other present or
malformed origin is answered `403` with a JSON-RPC error before
authentication. Non-browser clients (Claude Code, Copilot CLI, curl) send no
`Origin` header and are unaffected.

Authentication uses access tokens managed through the REST routes
above (standard JWT/session auth + envelope). `POST /api/v1/mcp/tokens` accepts
`{ name, scopes?, projectIds, expiresInHours? }` for new project grants.
`projectIds` selects 1–200 existing projects owned by the caller; duplicates are
removed. The server stores IDs and canonical directory snapshots. Omitting
`expiresInHours` or passing `null` means permanent until revoked; an integer from 1 to
87600 selects a finite lifetime. Scopes are `read`, `operate`, `cli_dispatch`
and `lifecycle` (default `read`); `cli_dispatch` and `lifecycle` require `operate`.
`lifecycle` additionally requires selected projects. All selected-project scopes
support permanent authorization (`expiresInHours: null` or omitted); an optional
finite lifetime remains supported. Legacy directory tokens cannot gain lifecycle writes.
MCP tool inputs containing credential-shaped material (including `operationId`)
are rejected before durable intent creation. Lifecycle planning prose can describe
unsafe commands or traversal examples; paths, evidence references and unknown fields
remain subject to the security policy.

`PATCH /api/v1/mcp/tokens/:id` accepts only
`{projectIds, expectedProjectIds}` through the owner's JWT/session authentication.
It edits an active token's selected projects without regenerating its credential
or changing scopes/lifetime; returns `{token}` metadata, never plaintext/hash.
Supply the last listed `projectIds` as `expectedProjectIds` (or `null` for a legacy
grant). A stale selection or changed full authorization snapshot returns `409`;
reload the token list before retrying. New selections undergo the same tenant,
canonical-directory and nested-project checks as creation. Legacy tokens can
explicitly convert to selected-project grants; their legacy root is cleared.
Revoked/expired/foreign tokens are refused, and MCP Bearer tokens cannot edit
their own grants. Every subsequent MCP request and pending action rechecks the
updated grant, so removed projects lose platform authorization immediately.

All scopes on a project grant are limited to the selected projects. Missing,
foreign, moved, or retargeted project directories are refused. A parent project
cannot expose an unselected nested project: select nested projects together;
new nested projects or changed nested snapshots invalidate access to the parent.
Runtime working directories must match the resource's own selected project.

Legacy `{ name, scopes?, allowedRoot?, expiresInHours? }` requests remain
compatible: CLI grants require a canonical root and 1–168 hour expiry.
Legacy account read/operate grants reject root and expiry fields. Do not mix
`projectIds` with `allowedRoot`. Existing tokens retain their original scope
and expiration; migration never expands their authority. Token create/list
payloads include `projectIds` (null for legacy grants), `allowedRoot`, and
`expiresAt` (null for permanent tokens). It
returns the plaintext token (`fbmcp_â¦`) exactly once; only its SHA-256 hash is
stored. `GET` lists the caller's tokens without any secret material; `DELETE`
revokes immediately. MCP requests present the token as
`Authorization: Bearer fbmcp_â¦`; the owning user's status is re-read on every
request and revocation takes effect at once.

The tool surface reuses the native Copilot platform tools
(`services/agent/tools`) through an explicit MCP allowlist shared by listing, lookup and available-tool
validation. New native tools are not automatically granted to existing tokens.
The native Copilot's own shell tool (`terminal_run`, whose `persistent: true`
reuses the per-project persistent Copilot shell) remains unavailable for every
token type, including `operate` and CLI-scoped tokens.
`create_session` is the MCP equivalent of the console's "new session" button;
it is deliberately not the persistent Copilot shell, which reuses a single
project shell and cannot mint a session row.
Legacy account tokens without `cli_dispatch` expose read tools
(`list_projects`, `get_project`,
`list_sessions`, `get_session`, `get_session_output`, `list_playbooks`,
`load_playbook`, `read_skill_resource`, `search_memory`, `list_memory`, `get_usage_summary`,
`pm_overview`, `pm_list_task_packets`, `pm_get_task_packet`,
`project_graph_*`) subject to owner tool settings and runtime availability; operate tools
(`create_project`, `update_project`, `start_session`, `stop_session`,
`pm_create_work_item`, `pm_update_work_item`,
`pm_update_management`, `pm_prepare_task_packet`, `write_memory`) require the
`operate` scope and are hidden from `tools/list` without it. `pm_execute_task_packet`,
`import_project`, `apply_project_config`, `create_session`, and `dispatch_task_to_session`
require both `operate` and `cli_dispatch`.
`create_session { projectId, aiTool, shell?, name? }` creates **and launches** a new
session — the only MCP path that mints a session row (the native Copilot's
persistent shells stay MCP-invisible). `aiTool` is explicit: an adapter id
or `"terminal"` for a plain shell (`shell` selects `pwsh`/`powershell`/`cmd`/
`bash`/`zsh`/`sh`, defaulting to the platform shell); `name` defaults to the
project name. It runs through the `session.create` platform command, so it
needs a stable `operationId`, revalidates the token's project/root authority
before the row is written, and creates no session when the shell or adapter
probe fails. Use `start_session` to relaunch a stopped session rather than
creating a duplicate.
`dispatch_task_to_session { sessionId, message }` submits a free-form task
message (1–4000 chars, no control characters) to a running CLI session that is
not linked to a work-item Task Packet: start the session first with
`start_session`, and the CLI composer must reach its adapter-specific ready
state before staging. Delivery is confirmed only when the composer consumes the
staged paste (`delivery: "consumed"`); an unconfirmed delivery returns
`COPILOT_DELIVERY_UNCONFIRMED` — inspect the terminal and `get_mcp_operation`
before any retry, never retry automatically. Task-packet-linked sessions refuse
direct dispatch (`TASK_SESSION_REQUIRES_PACKET_EXECUTION`); use
`pm_execute_task_packet` for those.
Project grants of every scope and legacy CLI tokens use a narrower
development-workflow tool list. Project grants exclude global tools and
`create_project`, `import_project`, and `list_templates`: selecting existing
projects does not authorize new projects or the global template catalog.
CLI scope also exposes `preview_project_config` and `get_mcp_operation`.
Legacy CLI tokens additionally gain `list_templates`; their reads and writes
are limited to the selected root. `create_project`
accepts `templateId` and `techStack`.
The `operate`
scope is the owner's standing authorization: platform command intents are
previewed and approved inline with `owner_action` authority (the interactive
approval loop does not exist for MCP callers), and every call still passes zod
input validation, the security policy engine, the owner's per-tool enable
settings, and the 48KB output cap. Operations the security policy marks as
high-risk approval-gated (for example `create_project` outside the home directory
with an older token) are refused rather than auto-approved, and `write_memory` with
`scope: "session"` is rejected because session memory is bound to a Copilot
conversation. Error responses on this endpoint use JSON-RPC error envelopes
(`-32700` parse error, `-32603` internal error, `-32000`
unauthorized/forbidden), never the project REST
envelope; unauthenticated responses additionally carry a
`WWW-Authenticate: Bearer` challenge. Tenant isolation is unchanged â all tools
execute with the token owner's `userId`.

Each listed tool carries a human `title` plus MCP execution annotations
derived from its platform risk class: `readOnlyHint: true` for read tools,
`destructiveHint: true` for operate tools, `openWorldHint: true` for tools that
drive external CLI sessions, so external hosts can tier trust (hosts still
confirm before invoking). `idempotentHint` reports the **replay** guarantee, not
the risk class: every tool backed by a durable platform-command receipt is
idempotent by stable `operationId` (including `create_session`, `stop_session`
and `start_session`). Only writes whose effect cannot be replayed verbatim stay
`idempotentHint: false` — `dispatch_task_to_session` and
`pm_execute_task_packet` type into a live CLI, so a retry would deliver the
prompt twice. Successful object-shaped results are returned both as a JSON text
block and as `structuredContent`; the text block is kept for hosts that do
not parse structured results.

Every operate call made with a `cli_dispatch` or `lifecycle` token requires a stable
`operationId` (1–100 ASCII letters, digits, `_` or `-`, beginning with a letter
or digit). Reuse it with the same payload on retry. `get_mcp_operation` returns
the durable intent and receipt, including indeterminate outcomes without
replaying the effect. The token is rechecked at execution checkpoints before
terminal staging and Enter. The allowed root limits project paths and linked
session working directories Gateway selects; it does not sandbox a spawned
CLI's filesystem access or network traffic. It is checked against real paths;
credential directories are excluded. MCP terminal output and receipts receive
pattern-based secret redaction; errors are redacted too. Import registers an
existing directory. Configuration apply
requires a matching preview digest, uses host credentials, creates missing
files only, and refuses modified or unsafe files. Task-packet dispatch uses
Session Server. Completion evidence can
advance a task to `ready_for_review`, not independently verified or `done`.
Native CLI trust prompts require the owner at the terminal.

MCP live `get_session_output` returns a server-issued stop target. Copy
`target.observationId` and `target.taskTitle` into `stop_session` as
`observationId` and `expectedTitle`. Observations expire after 15 minutes and
are bound to the token, tenant, session, runtime generation and observed title.
They survive Gateway/database reopening. Only identity metadata is persisted;
terminal output is never stored in SQLite. Cached output cannot authorize stop.
Another token, a changed runtime/title, or unverified shared Codex daemon is
refused. A confirmed stop receipt can be replayed under the same operation ID
without another process stop.

Scoped credentials also expose existing `get_project_git_status`,
`read_project_diff`, `list_development_tasks`, `get_development_task` and two
planning reads: `pm_get_plan {projectId, offset?, limit?}` returns a full-plan
`planDigest`, compact goal summary, abbreviated task/stage labels and paged
arrays (max 50). `nextOffset` applies to each array; `counts` includes all rows.
`pm_get_handoff {projectId, workItemId, offset?, limit?}` pages acceptance criteria
and declared evidence (max 5) with task revision and outstanding delivery gates.
Both retain identity/digest/revision within the normal tool output limit.

The opt-in `lifecycle` scope adds these private-project writes. Every call uses
PlatformActions, a stable `operationId` and current token authority; settings
do not silently upgrade existing credentials.

| Tool | Required concurrency/effect boundary |
| --- | --- |
| `pm_set_goal` | `expectedPlanDigest`; goal summary, constraints and criteria |
| `pm_manage_stage` | `expectedPlanDigest`; `action=create/update/delete/reorder`; delete requires `confirm=true`; reorder lists unique IDs |
| `pm_manage_dependency` | `expectedPlanDigest`; task and blocker IDs, `action=add/remove`; cycles and done/cancelled target mutations rejected |
| `pm_update_task_plan` | `expectedRevision`; criteria, stage and metadata; done/cancelled plans immutable |
| `pm_attach_evidence` | `expectedRevision`; references are declared; reserved delivery/verification kinds and secret material rejected |
| `pm_review_task` | `expectedRevision`; ready-for-review task, `decision=accepted/changes_requested`, note; acceptance covers every current criterion by index and existing evidence reference, with all dependencies done |
| `pm_delete_work_item` | `expectedRevision`, `confirm=true`; no delivery history, live/unconfirmed execution or raced session binding |

The planning edits `pm_set_goal`, `pm_update_task_plan`, `pm_manage_stage`,
`pm_manage_dependency` and `pm_attach_evidence` (plus the reads `pm_get_plan`
/ `pm_get_handoff`) are also native Copilot tools — offered to fleet lead runs and discovery-mode
runs only, so plain chat keeps its default tool-schema budget: without an MCP token the
same `mcp.lifecycle.*` commands run only for intents created by a Copilot step
or the owner API (an intent minted under a token is never executable without
it), through the Copilot approval gate — `pm_update_task_plan` without
`acceptanceCriteria` is routine (auto-approved for user-sourced runs); criteria
edits, `pm_manage_dependency`, `pm_attach_evidence`, `pm_set_goal` and
`pm_manage_stage` need owner approval because they feed the owner's
acceptance and dispatch gates.
`pm_review_task` and `pm_delete_work_item` stay MCP-token-only
(`PM_LIFECYCLE_OWNER_ONLY` natively): the Copilot never accepts or deletes
board work.

`pm_review_task` acceptance records `completionSource=operator_declared`; it
does not create test, integration or deployment receipts. Changes requested
return the task to `in_progress`. Team-governed/managed-delivery projects must
use the native delivery workflow and cannot bypass its verifier/reviewer gates.
Task packet CLI execution remains the authorized code/check/Git execution path;
handoff does not publish a PR, merge a branch or deploy a release. Release stays
an explicit, target-specific owner approval.

JSON connection template for clients supporting `mcpServers` (other clients,
including Codex TOML configuration, use their own format for the same URL and
Bearer token). The Web console shows a placeholder normally and offers a
copyable configuration containing the token only in the creation dialog.

```json
{
  "mcpServers": {
    "forgebadger": {
      "type": "http",
      "url": "http://127.0.0.1:18332/mcp",
      "headers": { "Authorization": "Bearer <TOKEN>" }
    }
  }
}
```

## 4. WebSocket Contract

### Paths

- `/ws/terminal/:sessionId`
- `/ws/events`

Browser clients cannot set arbitrary WebSocket headers, so terminal access uses:

- `authToken=<jwt>` query parameter for browser clients, or `Authorization:
  Bearer <jwt>` for non-browser clients.
- `attachToken=<session attach token>` query parameter.

The Gateway must verify the JWT before attaching to Session Server, then require the JWT
subject to match the stored session owner and require the attach token to match
the session attach token.

The events channel uses `token=<jwt>` query authentication and currently emits
session lifecycle, Claude Code notification, and structured activity events.
The Web console consumes these events globally for cache invalidation, live
activity rows, and the notification center.

```json
{ "type": "session_created", "payload": { "session_id": "...", "project_id": "...", "name": "..." } }
{ "type": "session_status_changed", "payload": { "session_id": "...", "old_status": "starting", "new_status": "running" } }
{ "type": "session_work_state_changed", "payload": { "session_id": "...", "state": "working", "updated_at": 1777680000000 } }
{ "type": "session_deleted", "payload": { "session_id": "..." } }
{ "type": "session_notification", "payload": { "session_id": "...", "hook_event_name": "Notification", "notification_type": "permission_prompt", "message": "Claude needs your permission to use Bash", "tool_name": "Bash", "notification_id": "...", "created_at": "2026-05-02T00:00:00.000Z", "read": false } }
{ "type": "activity_created", "payload": { "activity_id": "...", "session_id": "...", "project_id": "...", "activity_type": "permission_prompt", "status": "warning", "message": "Permission prompt: Bash", "created_at": "2026-05-02T00:00:00.000Z" } }
```

### Message Envelope

```typescript
interface WSMessage {
  type: string;
  payload: Record<string, unknown>;
  id?: string;
}
```

### Terminal Messages

Client to server:

```json
{ "type": "terminal_input", "payload": { "data": "..." } }
```

While an automated workspace writer holds the lease, keyboard input, clicks,
motion reports and mixed chunks require takeover. Pure vertical SGR wheel
reports (buttons 64/65, 68/69, 72/73 or 80/81) remain available for viewer
scrolling. They retain session ownership and runtime/project authorization
checks, including buffered-input flush, and do not mark task evidence as
manual intervention. Input size and mouse rate limits still apply.

Server to client:

```json
{ "type": "terminal_output", "payload": { "data": "...", "sequence": 1 } }
```

Acknowledge output only after the browser xterm `write` callback completes:

```json
{ "type": "terminal_ack", "payload": { "sequence": 1 } }
```

Sequence is connection-local. The Gateway bounds unacknowledged output and
WebSocket send buffering. Reconnect is allowed for temporary 1011/4001 closes;
1000 (normal), 4000 (replaced), 4403 and 4404 do not auto-reconnect.

Resize:

```json
{ "type": "terminal_resize", "payload": { "cols": 120, "rows": 40 } }
```

Process exit:

```json
{ "type": "terminal_exit", "payload": { "code": 0 } }
```

Error:

```json
{ "type": "terminal_error", "payload": { "message": "error description" } }
```

## 5. WebSocket Safety Baseline

MVP-0 must enforce:

- JWT authentication before attaching to the Session Server.
- Session ownership check before terminal access.
- One active terminal WebSocket per session; new connection replaces old connection.
- 30 second ping/pong heartbeat.
- 90 second timeout disconnect.
- Message size limit.
- Malformed message rejection.
- Basic input rate limit: 50 terminal input messages per second per connection.

## 6. API Shape Gate

Before frontend implementation begins, `.claude/rules/api.md`, `AGENTS.md`, `docs/TECH-ARCHITECTURE.md`, and this file must agree on the response envelope.

## 7. Retired Legacy Internal APIs

The former DeepSeek Harness bridge under `/api/internal/v1/copilot-bridge/**` and the former Portfolio API under `/api/v1/portfolio/**` are retired and not mounted. Programmatic terminal submission remains an internal, approval-gated Project Manager/Copilot tool path with the standard session, tenant, and runtime authorization checks.

### Companion host, pairing, and device management (local foundation)

All endpoints below live under `/api/v1/companion`, require normal active-user
authentication, return the standard API envelope, and set `Cache-Control:
no-store`. Migration `0144` adds the installation-level host record and
tenant-scoped pairing/device tables. `FORGEBADGER_COMPANION_ENABLED` defaults to
`false`; this gate blocks host enablement and new pairing/confirmation while
leaving inspection, cancellation, and revocation available.

| Method | Path | Body / result |
|---|---|---|
| GET | `/host` | `{featureEnabled,host}`; public host metadata only, or `host: null` before configuration |
| PUT | `/host` | `{enabled,relayUrl,expectedRevision}` → `{host}`; active instance admin only |
| POST | `/pairings` | `{projectIds,capabilities}` → `{pairing,qr}`; 201, QR secret returned once, expires in 10 minutes |
| GET | `/pairings` | `{pairings}`; latest 100, excluding token hashes and QR secrets |
| POST | `/pairings/:id/confirm` | `{revision,sas}` after an internal trusted-transport claim → `{device}` |
| POST | `/pairings/:id/cancel` | `{}` → `{cancelled:true}` |
| GET | `/devices` | `{devices}`; latest 100 for the authenticated owner |
| PATCH | `/devices/:id` | `{expectedRevision,name?,projectIds?,capabilities?}` → `{device}` |
| POST | `/devices/:id/revoke` | `{}` → `{revoked:true}` |

Host configuration is installation-level and cannot be changed by an ordinary
tenant. Relay URLs must be credential-free `wss` URLs. Host Ed25519/X25519 private
keys are encrypted with the existing master-key secret-box and are never returned
by these APIs. Changing the Relay URL increments the host revision and revokes all
outstanding pairings and active devices. Re-enabling after a disable without a
Relay change retains the existing host identity and non-revoked device records.

Pairing is limited to explicitly selected personal projects owned by the caller;
foreign, missing, and `team_projects`-enrolled projects are rejected. Creating a
new pairing cancels the owner's previous pending/claimed pairing. The trusted
future Relay seam claims a one-time secret and device Ed25519/X25519 public keys;
there is deliberately no public HTTP claim endpoint. The owner must confirm the
current pairing revision and six-digit SAS before a device becomes active.
Device scope changes increment `authorityRevision`; name-only changes do not.
Revocation is tenant-scoped and idempotent.

The `@forgebadger/relay` package serves `/companion/v1` over WebSocket and
`/health` over HTTP. `FORGEBADGER_RELAY_HOST` defaults to `127.0.0.1` and
`FORGEBADGER_RELAY_PORT` to `18334`; production deployments must put the Relay
behind a TLS-terminating `wss` endpoint. Relay keeps only in-memory host/device
routes and opaque ciphertext; it is not a canonical database and has no project
authority. The Gateway HostRuntime makes the outbound connection, validates the
Relay host with the existing DNS/SSRF policy, and reconnects without affecting
local Web, Session Server, or CLI work.

Migration `0145` links confirmed pairings to devices and adds a bounded per-device
outbox. Pairing claims and query/event payloads use Ed25519 signatures plus X25519,
HKDF-SHA-256, and AES-256-GCM with host/device/message context. Owner confirmation
creates a durable `device.confirmed` event; the HostRuntime signs the corresponding
device registration, so Relay never needs the pairing secret or owner credentials.
After a successful claim, the host returns a `pairing.claimed` notice whose
signed/encrypted payload contains the SAS; the app independently derives and
compares it before asking the owner to confirm. Relay restarts cause the host to
replay registration and outbox events. Scope changes also emit `sync.reset`;
sequence gaps require a canonical snapshot reset.

The two Companion migrations retain their original SQL bytes and journal
timestamps after their filenames were renumbered to follow upstream Claude-route
migration `0143`. On startup, databases that already recorded the original
Companion foundation hash but lack the Claude-route migration hash are repaired
only when the assignment table still has its exact legacy column set. The
original upstream SQL and its journal record are applied together in a
transaction before normal migrations; already-upgraded candidate lists are
never rebuilt, and unexpected schema/history combinations stop startup.

Authenticated devices can currently make two encrypted read-only queries:
`snapshot` and `sync`, both carrying the current `authorityRevision`. Snapshots
include scoped project/session summaries and attention metadata. They exclude attach tokens, working paths,
terminal scrollback, and notification message bodies. Queries
recheck active user/device, current personal projects, capabilities, and revision.
Unknown methods, revoked devices, stale revisions, and cross-tenant resources fail
closed. The Expo Companion renders these projections in read-only Attention
and project screens. Invalid local management input returns 400
`COMPANION_INPUT_INVALID`; failures use stable `COMPANION_*` codes without private
keys or pairing secrets in error details.

Migration `0146` adds durable per-device commands with encrypted payloads and
parameter digests. Relay accepts only `approval.decide` and `run.stop`
(the `goal.*` command types were removed when Goals merged into Fleets; the
`goals.*` capabilities are still parsed for devices paired earlier but grant
nothing); arbitrary prompts,
Shell, terminal input, and generic HTTP forwarding are not methods. Admission and pre-effect checks revalidate
active user/device, project scope, capabilities, and `authorityRevision`.
Same-ID/same-payload retries return the stored receipt; conflicting reuse is
rejected. Offline commands are not queued.

Receipts use `accepted`, `running`, `succeeded`, `rejected`, `failed`, and
`unknown`, with independent `none`, `confirmed`, or `unknown` effect status.
Approval decisions additionally require the exact pending-action `inputDigest`.
Startup recovery reconciles only effects proven by canonical run/approval
records and marks everything else `unknown` (commands of the retired `goal.*` types cannot be proven any more); it never automatically replays an
uncertain write. Snapshots expose bounded approval detail and the latest 20 command
receipts. Exact
approval screens require device authentication before approval.

### Copilot channel identity and route management (P2a backend)

All endpoints below live under `/api/v1/copilot/channels`, require the normal
active-user authentication, return the standard API envelope, and set
`Cache-Control: no-store`. The native runtimes support Feishu and Telegram
private chats, allowlisted group chats and topics. The default Gateway connects enabled/configured accounts; these management
endpoints do not themselves expose a public inbound relay.

| Method | Path | Body / result |
|---|---|---|
| POST | `/pairings` | `{ channel: "feishu", accountId }` â `{ pairing, token }`; 201, token returned once, expires in 10 minutes |
| GET | `/pairings` | `{ pairings }`; latest 100, excludes token and hash |
| POST | `/pairings/:id/confirm` | `{ revision, externalUserId, chatId }` matching the claimed record â `{ identity }` |
| POST | `/pairings/:id/cancel` | `{}` â `{ cancelled: true }` |
| GET | `/identities` | `{ identities }`; latest 100 |
| POST | `/identities/:id/revoke` | `{}` â `{ revoked: true }`; also revokes identity routes and outstanding account pairings |
| POST | `/routes` | `{ identityId, conversationId?, projectId? }` â `{ route }`; 201, maps the identity to a new or existing Copilot conversation. `projectId` is a compatibility input that only initializes conversation context and is never stored on the route |
| GET | `/routes` | `{ routes }`; latest 100; each includes read-only `authorityValid` and the conversation's current nullable `projectId` |
| POST | `/routes/:id/revoke` | `{}` â `{ revoked: true }` |

A trusted SDK transport must first claim a pairing using the private sender/chat
and current account revision; there is deliberately no public claim/admission
HTTP endpoint. The owner then confirms the exact claimed identifiers and
revision. Pairing authenticates the external identity but does not select a
project or create a channel mapping. One pending/claimed pairing per account is
retained as actionable; issuing another cancels its predecessor.

Routes are immutable conversation mappings and one may be active per identity.
Replacement uses a new conversation. Project context belongs to the conversation
and is selected through the normal Copilot API or `/project`. Admission rechecks
active user, identity, route, account revision, account/config enabled flags,
emergency stop, chat allowlist and the conversation's project ownership. Native
run admission, recovery, approval resumption, model output and platform action
effect fences recheck this authority. Result access and delivery recheck it too.
Identity/account/conversation mismatch does not fall back to unrestricted owner
access.

Invalid input returns 400 (`CHANNEL_INPUT_INVALID`); authority mismatch returns
403 and database conflict returns 409 (`CHANNEL_AUTHORITY_REJECTED`). Responses
never echo raw SQL errors, pairing tokens from previous calls, or credentials.
The owner UI is `/copilot/channels`; the default runtime supplies authenticated SDK ingress.

### Native channel inbox (internal service)

`createFeishuNativeIngress` accepts normalized private SDK events using the
account and revision captured by its authenticated connection. It separates
`/pair` claims from conversation messages. It is an internal handler, not an
HTTP relay. The default Gateway composes it under supervisor generation fences.

`NativeChannelInbox.receive` checks the current route before storing an encrypted
payload. Account-scoped message IDs and event aliases prevent duplicate runs and
reject conflicting replay. A tenant can have at most 1000 pending messages;
valid duplicate receipts remain available at this limit. Encryption applies to
the inbox payload; the existing native transcript retains its current storage
contract.

`adoptNext` atomically binds one pending message to one native run, in receipt
order per conversation, skipping busy conversations so other chats and topics on the same authorization route can progress. The
native runtime owns execution and recovery after adoption. Channel ownership and
action provenance persist independently of route/step joins; missing authority
fails closed. Revocation prevents later outputs and authorized effects, but
cannot undo an external effect that has already started.

`result` returns an authorized snapshot from the native run ledger. No public
inbound approval endpoint is exposed. Feishu approvals use authenticated SDK
card callbacks; Telegram uses account-scoped long polling and Web approvals.

### Default native Feishu runtime and result delivery

Native Feishu and Telegram inputs support `/help`, `/new`, `/stop`, `/status` and `/model`
as gateway control commands. They require the same paired identity, current
account revision, allowed chat and project authority as ordinary input. They
execute transactionally after deduplication and enqueue encrypted `command`
receipts in `channel_deliveries`; no model or idle execution slot is required.
Unknown slash commands and unexpected arguments receive explicit local feedback.
`/skills` and `/playbooks` retain the existing Copilot local-reply behavior.
`/pair <code>` remains a separate private-chat pairing flow. Telegram accepts
`/command@CurrentBot`; commands addressed to other bots are ignored.

`/status` reports only the current conversation's active/research tasks and queued
inputs. `/stop` cancels that scope's active runs/research descendants, pending
channel inputs and Web follow-ups in one transaction, then aborts in-flight model
requests after commit. It does not kill CLI sessions or undo external operations.
`/new` creates a fresh current conversation while retaining history; it waits for
active tasks, queued inputs and unsettled/unprojected replies to finish. It does
not reset project/global memory. The original route remains the authority root.
Migration 0116 pins accepted inputs to their conversation and backfills adopted
inputs from their run. Adoption and delivery reject a changed conversation scope.
Duplicate control messages return the original receipt without reapplying their
effects, including after a Gateway restart. A reply failure does not roll back a
committed command; send authorization is still checked against current authority.

`/model` and `/model status` show the effective model and whether it is fixed for
this remote session or inherited from the existing Copilot preferences/default.
`/model list [page]` lists ten locally usable Model Center profiles per page;
it performs no provider discovery or remote connectivity test. Select with
`/model <provider-key/model-id>`, a unique exact model ID/name, or the unambiguous
profile UUID printed in the list. Model IDs containing `/` are supported.
Ambiguous, foreign, disabled or incompatible choices are rejected without changing
the selection. `/model default` clears the session choice even when no default is
usable. Model commands never disclose credentials, headers or endpoint URLs.

Migration 0117 stores the profile UUID on the tenant/chat/thread-scoped channel
session. `/new` preserves this choice, and no global preference is modified.
Changing it requires no active task/research descendant, pending channel input or
Web follow-up in that scope; viewing current/list remains available while busy.
Adoption copies a fixed choice into the durable run input. Runtime model resolution
rechecks profile/provider state, credentials and supported chat protocol; explicitly
non-chat profiles are rejected, while empty legacy capability metadata remains
compatible. Deleted or unusable fixed models produce a failed run and terminal
reply, with no silent fallback. The session pin survives deletion so the owner can
repair the configuration, select another model or clear it with `/model default`.
Web requests with their own explicit model and other remote scopes are unchanged.
This follows the session-scoped selection and explicit reset pattern described by
[OpenClaw](https://github.com/openclaw/openclaw/blob/main/docs/concepts/models.md),
and the busy-session switching guard in [Hermes](https://github.com/NousResearch/hermes-agent/blob/main/gateway/run.py).

`createGatewayApp` now constructs a native Feishu runtime by default, while
retaining runtime injection for tests. Only active users with enabled accounts,
enabled integration config and emergency stop cleared can connect. SDK handlers
capture the account revision of their connection. Four bounded scheduler lanes
adopt pending input and project results fairly across tenants. The existing
native recovery pump starts adopted tasks (currently on its five-second scan).

Results use `channel_deliveries`, never the historical Feishu inbox/outbox.
Completed tasks return only the final assistant text, excluding inline `<think>`
reasoning blocks (including an unclosed tail). Empty answers use a fixed Web
notice. Filtering also applies to older pending payloads without modifying the
native transcript. Other terminal states use a fixed status notice. Each pending
approval for a Feishu-originated task receives one `interactive` card with the
redacted request, exact tool parameters and single-action approve/reject buttons.
The `approval-card-v1:<pendingActionId>` phase uses the same durable outbox and
confirmed send receipts. Existing confirmed legacy text notices can receive the
new card once; unknown/in-flight legacy deliveries are not replayed. Telegram
continues to receive a text notice directing the owner to Web Copilot.

Enable `card.action.trigger` under Feishu's callback configuration using the
long-connection transport. The callback uses SDK-authenticated operator/chat
metadata, never identity fields from button values. It requires the original
paired sender, exact confirmed message receipt, current account revision,
active route/project authority and matching conversation (including topics).
HMAC values bind tenant, delivery, run, action, input/resources digest, decision
and expiry. Cards expire after 24 hours or the platform intent's earlier expiry.
Incomplete/oversized previews and missing stop-session target evidence omit the
approve button; Web remains available for full inspection. Free-form chat text
does not approve actions. This does not forward unrelated Web tasks to channels.

Web and Feishu use the same synchronous `recordApprovalDecision` transaction,
including tool availability and pending run/step/digest checks. The callback
does not run tools or wait for a model: it commits a decision, records an audit
entry, returns a toast and removes buttons while retaining the request/target
summary. The existing recovery pump resumes the native run. Repeated clicks,
conflicting Web decisions, revoked authority and changed inputs cannot repeat
effects. There is no new database migration or public HTTP approval relay.
Telegram's encoded JSON text remains capped at 12 KB with a continuation notice.
Feishu retains up to 64 KiB of UTF-8 reply text plus a Web continuation notice.
Its sender uses `post` messages with Markdown `md` rows, parsed into blocks with
a GFM lexer. Code blocks are separate rows; oversized individual blocks become
readable plain-text parts without splitting surrogate pairs or leaving broken
Markdown delimiters. Each serialized message fragment is bounded to 10 KB before
recipient/UUID fields. Formatted output is additionally bounded to 23 content
parts and 192 KiB, followed by at most one Web notice; unused reference definitions
are not copied to rows. The bounded notice is sent outside any cut code fence.
Payloads are encrypted, and uniqueness is scoped by tenant, input message and phase.

Feishu checkpoints each confirmed logical part. UUIDs derive from delivery ID,
formatter version, part index and format; only a definite post-content-format
rejection permits a plain-text fallback for that same part. Generic parameter
errors, rate limits, missing receipts, network failures and 5xx responses never
trigger fallback sends. A fallback preserves code literals and link destinations.
Between confirmed parts, batches yield after four sends or eight seconds without
consuming the failed-send retry budget. New workers resume from the persisted
part index. Authorization is checked before every part and fallback. An in-flight
timeout or failed checkpoint remains unknown, with no automatic resend.

Sending requires current route/project/account/chat authority, matching native
phase, an unexpired owned claim and a live runtime. Checks run again after token
and DNS awaits. Confirmed receipts are `delivered`; permanent provider rejection is `failed`. Definite rate limits and pre-send token failures schedule a bounded retry (up to five attempts) using `next_attempt_at`; `retry_after` is honored without holding a worker lease. Telegram checkpoints each accepted chunk and resumes from the first unsent chunk. Ambiguous message responses/network failures and expired
in-flight claims are `unknown`. Obsolete/unauthorized notices are `cancelled`.
Only `pending` records are sent. Neither failed nor unknown records are retried
automatically. Late receipts cannot overwrite an expired/replaced claim.

The sender uses the official [Feishu message creation API](https://open.feishu.cn/document/server-docs/im-v1/message/create)
with fixed domestic HTTPS endpoints, redirects disabled and a bounded request
timeout. Provider UUID is included, but recovery does not assume an unlimited
provider deduplication window. This change does not replay historical queues.
Live activation and an actual recipient-visible send require separate operator
verification; local composition tests use external I/O substitutes.

Accepted Feishu messages receive a `Typing` reaction on the original message.
Four independent feedback lanes keep reaction I/O out of ingress and text delivery.
Only recent inputs (within two minutes of admission) can create it; delivered
responses, including approval notices, end it. Rejected/cancelled/failed inputs,
failed or uncertain delivery, revoked authority and a 30-minute safety lifetime
also trigger cleanup. No Telegram reaction or extra chat message is introduced.
`feishu_typing_reactions` stores claims and reaction receipts. Uncertain creates
are reconciled by paginated lookup of the same application's `Typing`, never by
repeating the create. Cleanup retries use backoff; provider failures do not fail
the task or its response. An empty lookup after an uncertain create is rechecked
for two minutes from the attempt, allowing delayed provider visibility; responses
delayed beyond this bounded recovery window remain a provider-side limitation.
Reaction permissions must be granted to the Feishu app.
Cleanup is a limited compensating action after route revocation/account disable
or emergency stop: it requires the same tenant, active user and original app ID,
but not the old route or account revision. Changing app ID retains the old receipt
without using the replacement application's credentials to delete it.

### Owner channel management UI and delivery diagnostics

`/copilot/channels` is linked from Copilot settings. Owners configure a write-only
App Secret, check connection status, stop the channel, create a short-lived
pairing, explicitly acknowledge the exact claimed private sender/chat and confirm
the current revision. Candidate changes invalidate previous acknowledgement.
Secrets and one-time pairing tokens stay out of query/mutation cache, URL and
local storage. Identical account saves preserve the revision, connection state and pairing. Credential or enablement changes increment the revision and require new pairing/binding; existing stale identities are never reactivated automatically.

The page attaches a confirmed private identity to a Copilot conversation without
a separate project-authorization step. Invalid identities are not selectable.
Owners choose or change the project in that conversation or with `/project`.
Route status reflects account, identity and current conversation context. Owners
can revoke identities/routes or open the conversation using its existing `?c=`
navigation for Web approvals.

`GET /api/v1/copilot/channels/deliveries` requires active-user authentication and
returns `{ deliveries }` (standard envelope, `Cache-Control: no-store`). It lists
at most 100 newest records for that tenant, explicitly selecting only `id`,
`inboxId`, `accountId`, `channel`, `phase`, `status`, `createdAt`, and boolean `receiptRecorded`. Payload,
claim token, peer IDs and provider message IDs are never returned. The UI labels
unknown outcomes as uncertain and offers no resend action.

### Channel message reliability and conversation scope

`channel_route_sessions` maps each authorized route and `(chat_type, chat_id,
thread_id)` to a channel-owned Copilot conversation. Private history is preserved;
groups and topics receive separate histories. Every execution revalidates the
parent route, identity, account and chat allowlist. Telegram
retains `message_thread_id`; Feishu uses actual `thread_id` and replies to the
persisted inbound message. A Feishu quote `root_id` alone does not create a topic.
Admission persists a trusted snapshot of the conversation project and canonical
root, plus route/identity revisions for channel-owned conversations. Followups
and research/coding children inherit it. Reading, memory recall,
notifications, artifacts, approvals, execution and result delivery recheck that
snapshot against current authority; changes do not expand an existing run.
Resource lists contain only the original project set. Web and channel runs use
the same tool catalog, owner switches, security policy and approvals; global
memory and cross-project resources remain outside a project-scoped conversation.
Legacy channel runs and derived children without trustworthy snapshots are
fenced; unknown write outcomes remain indeterminate rather than being replayed.
Deleting the parent route conversation revokes all child conversation authority,
including Web admission, approval resumption and development effects; rejection
and cancellation remain available. The target child must also remain active.
Route listings project `authorityValid` through the same base authority check;
this does not prove a specific chat passes the allowlist or that live delivery
works. Older responses without this field are shown as unknown in the Web UI.
Setup controls explain missing connection configuration, current identity,
project selection or an existing binding. Configuration failures and emergency
stop block new pairing/confirmation/binding, while cancellation and revocation
remain available. Configuring credentials alone does not grant remote access.

Message deduplication uses `(user_id, account_id, chat_id, message_id)` plus the
provider event/alias key. Legacy rows without plaintext chat metadata are matched
against their encrypted source, never guessed from the paired private identity.
Telegram confirms a batch prefix only after durable admission and cursor commit;
a temporary storage failure stops that batch, while definite input/authorization
rejections may be acknowledged. Cursors are fenced by tenant/account/revision.
Ingress fenced during account reconciliation is a retryable lifecycle interruption,
not a definite authorization rejection: the client closes without advancing the
cursor and reconnects even for an unchanged account if an update was interrupted.

Migration `0114_channel_reliability` preserves transcripts. Before native or
development recovery starts, unfinished legacy channel runs with unknown stored
chat scope are cancelled through the run ledger, invalidating claims and pending
actions. Queued, unadopted messages acquire the correct scoped conversation on
adoption. This one-time interruption avoids resuming old mixed-context tasks.

`GET /api/v1/channels/:channel/diagnostics` adds `status` per check:
`passed | failed | untested | pending`; compatibility `ok` is true only for a
passed check. No delivery history is untested; pending/sending is in progress;
cancelled/failed/unknown is not success. Model configuration follows Copilot's
preferred active model, then the default fallback, and explicitly does not claim
live model connectivity. The UI scopes identities/routes/receipts to the selected
account, loads the two channels independently, and exposes chat allowlists for both.

### Copilot project Git status

`get_project_git_status({projectId})` is an owner-scoped read tool, available in
normal and project-scoped research runs and in the initial discovery tool set.
Use it to answer workspace cleanliness and uncommitted-count questions.
It returns `counts` (`total`, `staged`, `unstaged`, `untracked`, `conflicted`,
`stagedAndUnstaged`), `byStatus` (Git XY codes), `clean`, `complete`, `observedAt`,
`unit: unique_git_status_paths` and explicit scope notes. Total deduplicates raw
path bytes; renames count their destination once. Categories can overlap,
including staged deletions that remain untracked. Conflicts count separately.
No filenames or file contents are returned. Hidden, credential-shaped, binary,
large and symlink paths still contribute to counts; diff content filters and
pagination do not apply. Untracked directories expand into individual paths;
Git treats nested untracked repositories as one entry. Ignored files and submodule
worktree changes are excluded; staged gitlink changes are included without
entering submodules. `complete` means the bounded command output was fully parsed,
not that concurrent worktree edits were frozen.

The reader uses a temporary Git metadata directory containing a fixed HEAD,
index and allowlisted configuration snapshot, reusing only validated objects.
It preserves safe effective core configuration and exclusion/attribute settings,
never runs project filters/hooks/helpers, and never refreshes the source index.
Active clean/process/required filters or sparse checkout fail explicitly as
unsupported; linked/external gitdirs retain the existing unsupported-root boundary.
The 10-second deadline, metadata-size caps and 8 MiB output cap fail without
returning a misleading partial zero. Errors mean the count is unknown.
`read_project_diff` remains a content-page tool and returns
`repositoryStatus: not_assessed`; empty pages never establish workspace cleanliness.

### Copilot request identity and context

`clientRequestId` is optional, nonempty, and at most 128 characters. Its unique
scope is `(userId, conversationId, clientRequestId)`. Use a fresh key for each
intentional message; preserve it when retrying an uncertain response. The digest
covers content, explicit model/project, source, admission options and supplied
review/discovery/edit context. Current user, conversation, project and channel
scope are rechecked
before any cached run is returned. The key deduplicates message admission, not
conversation creation. Legacy callers without a key retain existing behavior.

The full Copilot chat offers explicit project context. The Gateway verifies
project ownership and channel scope, then includes the selected ID/name in the model
context. Selection grants no additional tool authority. JSON/SSE model replies
must be structurally valid; partial or unsuccessful tool batches are not committed.
Text deltas may be tentative until the durable run reaches a terminal state.

Complete assistant responses retain their text, tool-call batch and provider replay
fields as one model message. Private replay is encrypted in model-step receipts,
bound to tenant/conversation/run/step, and echoed only to the same provider endpoint,
model and profile. Summaries and different models receive public content instead.
The run inspector omits encrypted replay and exposes only versioned termination
diagnostics (`type: model_response`, `finishReason`, `toolCallCount`); parser failures
record `model_response_error` with a fixed diagnostic rather than raw provider data.
Connection failures record `model_connection_error` with `code`, a fixed safe
`reason`, and `diagnostic` (`category`, allowlisted `nativeCodes`, `stage`,
`delivery`, `attempts`, `elapsedMs`, `retryScope: connection_fetch`). Categories
separate DNS, TCP, TLS, timeout, cancellation and unclassified connection errors.
The same safe details appear as a durable error message in the Web conversation;
raw errors, hosts, credentials, request bodies and certificates are not retained.
Attempts count connections within one HTTP fetch, not the separate HTTP-status
retry loop. Only allowlisted transient errors with `delivery: not_sent` retry
(maximum three attempts, 100/200 ms backoff, shared deadline). The HTTP request
is released only after TCP / TLS connection establishment; once release starts,
connection errors never retry, including response interruption and synchronous
send errors. Existing HTTP 429/502/503/504 retry behavior is unchanged.

A normal text-only model stop ends the conversation turn, not the project task.
No fixed project-management sequence or natural-language completion heuristic is
imposed by the runtime.

The model-only `read_tool_result({messageId,projectId?,offset?,length?})` tool
returns up to 6,000 UTF-16 characters in the current conversation (offset up to
2,097,152). It verifies the source message/run/step, current/original authority,
source-tool visibility and referenced resources; restricted research additionally
requires its inherited projectId. Deleted, unrelated, legacy unassociated,
external MCP, Skill and nested readback receipts are rejected.

Oversized built-in project reads now retain a complete redacted, encrypted
snapshot alongside the <=48 KiB receipt preview: `get_project`,
`list_project_files`, `read_project_file`, `search_project_files` and
`read_project_diff` only. Limits are 2 MiB UTF-8 per artifact, 16 MiB per run,
64 MiB per user and seven days of retention. Archive publication and the source
receipt share a lease-fenced transaction. Storage failure preserves the preview
and never retries an operation. Readback revalidates the current project owner,
root and source paths; snapshots are historical evidence, not current file state.
Terminal output, aggregate queries and external tools are never archived.
`artifactStatus` distinguishes available, expired, missing, too_large, quota,
unavailable and legacy output. `nextOffset`, `totalChars` and
`originalOutputTruncated` describe the selected saved content; an archived tool
page can itself be truncated. Original outputs discarded before this change
cannot be recovered. No additional HTTP endpoint is introduced.

`read_project_diff({projectId,mode?,includeUntracked?,offset?})` is a model-only
read tool: working compares allowed source files to the index; staged compares
index to HEAD. It returns redacted display hunks and source hashes, not an
executable patch. Each page scans at most 40 candidate paths and returns at most
20 changed files; follow nextOffset even for an empty page. Metadata is bounded
at 2,000 candidate paths and 20,000 Git entries, with a 10-second overall deadline.
Files above 64 KiB, hidden/secret paths, symlinks, gitlinks and binary text are
excluded. External gitdirs, worktrees using gitdir indirection, alternates and
nested Git metadata links are unsupported. Lazy fetch and all remote transports
are disabled; no external diff, textconv, fsmonitor or hooks run. Concurrent
filesystem changes may invalidate the snapshot; skipped paths are not clean-file
evidence. This tool shares existing tenant/project and restricted-research checks.

### Copilot slash commands

`GET /api/v1/copilot/commands` (authenticated) returns the slash command
registry as `{commands:[{name,usage,description,category}]}` with category in
`session | model | info`; the registry is the single source of truth
for both the console command palette and the in-chat handlers. Commands are
matched case-insensitively at line start (`/name args...` — everything after
the name is passed as args). A bare `/` or an unknown command replies locally
with the closest suggestions (edit distance / subsequence) and a `/help`
hint instead of calling the model. Handlers short-circuit the run before any
model call and the reply is persisted as an ordinary assistant turn.

| command | category | behavior |
| --- | --- | --- |
| `/help` | info | all commands grouped by category |
| `/model [list\|<id>]` | model | show the current model, list provider/model profiles, or switch by persisting the server-side model preference |
| `/status` | info | active run and current model |
| `/stop` | session | cancel queued follow-ups (the single-active-run invariant leaves no other run to stop) |
| `/new` | session | guidance for starting a new conversation (a console action) |
| `/playbook <name>` | info | load a playbook's full text into the transcript (exact, case-insensitive name; lists candidates on miss) |
| `/playbooks`, `/skills` | info | playbook listing, Skills page pointer |

### Fleet execution tools, grants, delegation and dispatch

These tools run in fleet lead runs (and, for the sandbox tools, in their
`coding` sub-runs). They were named `goal_*` before the merge of goals into
fleets; migration 0166 renamed the persisted tool names (pending/deferred
approvals, run steps, transcript, owner tool preferences) to `fleet_*`. The
run's scope id (`copilot_runs.goal_id`) is the fleet id.
Outside a fleet run they fail with `COPILOT_GOAL_CONTEXT_REQUIRED`. They
mutate only Copilot-owned fleet state and run without owner approval, except
the operate-class ones named below. Tasks are the fleet's tasks (see
"Fleets"); a task `passes` only with evidence, and a task with a
`verifyCommand` only after `fleet_run_checks` recorded an exit-code-0 run for
that taskId whose command is exactly the declared verify command
(whitespace-trimmed; `COPILOT_GOAL_VERIFY_MISMATCH` otherwise,
`COPILOT_GOAL_INPUT_INVALID` for a taskId on a task without one).
`fleet_add_tasks` accepts description strings or objects
(`{description, verifyCommand?, details?, fileScope?, acceptance?}` or
`{workItemId, description?, ...}`); `fleet_update_task {taskId, status?,
evidence?, acceptance?}` (status or acceptance required; a delegated sub-run
cannot change acceptance, `COPILOT_GOAL_TASK_SCOPE`) updates the task (see
"Fleet task acceptance criteria and dispatch briefs"). The platform writes the
fleet journal; the lead has no journal tool and ends a run with
`write_handoff`. The Copilot
holds a task for an owner answer with `fleet_hold_task`; there is no
`goal_ask_user`.

Workspace: fleet runs edit inside a managed git worktree
`<FORGEBADGER_STATE_DIR>/goal-worktrees/<fleetId>/` on branch
`forgebadger/fleet-<fleetId>`, forked from the project HEAD and created lazily
on the first sandbox tool call or CLI dispatch (fleet DTO
`workspace: {kind, branch, baseCommit, targetBranch} | null`; filesystem paths
stay server-side). Only git projects are supported (no copy sandbox, no
manifest); shared/team projects are refused (`403 COPILOT_GOAL_SHARED_PROJECT`);
a worktree that cannot be created maps to `409 COPILOT_GOAL_WORKSPACE_FAILED`,
and a workspace removed from disk to `409 COPILOT_GOAL_SANDBOX_MISSING` (never
silently recreated). The workspace is kept after the owner merge. The sandbox
tools `fleet_file_read` (offset/limit in lines), `fleet_file_write`,
`fleet_file_edit` (exactly-one-match replacement) and `fleet_run_checks` (shell
command with the workspace as cwd, default 5-minute / maximum 10-minute
timeout, 48 KiB truncated output; `taskId` + exit 0 refreshes the task verify
record; operate-class) take workspace-relative paths only: absolute paths, `..`
traversal and symlink escapes are refused, as are any `.git` path component
and writes to CLI configuration (`.claude/settings.json`,
`.claude/settings.local.json`, `.mcp.json`, `.codex/`, `.opencode/`). Commands
run with a minimal secret-free environment: a small name allowlist
(PATH/HOME/LANG/TZ/TERM/USER/TMPDIR and friends) with every `FORGEBADGER_*` or
KEY/SECRET/TOKEN/PASSWORD-named variable stripped. By default they use the
host environment with no OS-level sandbox.

With check isolation on (admin switch in Copilot settings, runtime setting
`goal_check_sandbox`; macOS only, default off) every `fleet_run_checks` command
runs inside `sandbox-exec`: writes are limited to the workspace and a per-call
scratch directory (which is also `HOME` and `TMPDIR`); Git metadata and CLI
configuration stay read-only; the home directory, the ForgeBadger state
directory and the real project are unreadable apart from the shared `.git`
directory and toolchain install trees; there is no network (localhost
included), no Mach service beyond user lookup, and no view of other processes.
A host that cannot isolate refuses the check with
`COPILOT_GOAL_SANDBOX_UNAVAILABLE`; there is no fallback. The result then
carries `isolation: "seatbelt" | "none"`, a failed isolated check adds
`sandboxHint`, and the verify record notes `sandboxed` / `unsandboxed`. Input
`unsandboxed: true` runs the command on the host instead: it is never covered
by the `sandbox_checks` grant, needs the owner's approval of that exact call
(console or Feishu card; Companion shows it with `decisionAllowed: false` and
its `approval.decide` approval is rejected with
`COMPANION_AUTHORITY_REJECTED`), and is refused inside delegated coding
sub-runs. With isolation off, `unsandboxed` is accepted and ignored. The
sandbox constrains the check process, not workspace content: files the model
writes are still read by dispatched CLI sessions on the host.

Grants: `fleets.grants_json` (set with `POST /fleets` or `PATCH /fleets/:id`;
the fleet DTO carries `grants: string[]`) holds a one-time authorization
package from the whitelist `operate_sessions` (stop_session), `terminal_run`
(terminal_run), `pm_dispatch` (fleet_dispatch_task, fleet_review_task) and
`sandbox_checks` (fleet_run_checks, including inside
delegated coding sub-runs, which resolve the fleet from their run row). Inside
a user-sourced run of an ACTIVE fleet, a covered operate tool skips the
per-call pending-action approval and executes directly; every auto-execution
is journaled and traced as `tool_gate: auto_approved`. Grants of a paused
fleet cover nothing; operate tools outside the grant keep per-call approval
(or the deferred-approval flow when enabled; see "Fleets"); scheduled/reactive
write restrictions are unchanged.

`fleet_delegate {taskId, instructions}` (no approval) spawns a write-capable
coding sub-run: executionMode `coding`, 24 steps, own conversation, tool
surface limited to the workspace tools (fleet_file_*/fleet_run_checks,
fleet_update_task restricted to the delegated taskId) plus
read-only platform tools, and fleet_delegate itself (a nested delegate is
refused at admission). The sub-run writes only inside the fleet workspace; its
report returns as the delegating tool's result and a failed delegate does not
block the fleet. A cancelled or de-authorised parent cancels the delegate
child (no orphaned runs).

Board link: a fleet task may adopt an open work item of the project's personal
board via `{workItemId}` (a work item belongs to at most one open fleet task;
the batch is atomic; adoption without a board is
`COPILOT_GOAL_BOARD_UNAVAILABLE`). `fleet_add_tasks` never creates work items;
plan confirmation and `POST /fleets/:id/tasks` do the board linking. Task
progress mirrors onto the adopted item along legal board transitions
(pending → todo, in_progress → in_progress, failed → blocked, passes →
ready_for_review with a `copilot_goal` evidence reference); the Copilot never
moves an item to `done`, items owned by a live board dispatch are left alone,
and board conflicts are journaled. The owner's board decisions do not flow
back into the fleet task: owner outcomes on the fleet go through the fleet
endpoints. Task DTOs carry `workItemId` and `boardStatus`. Shared/team
projects are not linked.

`fleet_dispatch_task {taskId, memberId?, aiTool?, instructions, parallel?}`
(operate risk; at least one of `memberId` / `aiTool`) hands a task to a real
CLI session working inside the fleet workspace: it reuses the task's previous
session while that session still runs there with the same adapter, otherwise
it creates a dedicated session (`workingDir` = the workspace) and starts it
through the shared session runtime (adapter launch gating and CLI lifecycle
hooks), then submits the instructions through the programmatic-terminal-submit
path with delivery confirmation. The target is a member of the Copilot team
roster (admin card "Team members" in Copilot settings, runtime setting
`copilot_team`: `{maxParallelWriters, members: [{id, name, title, description,
adapter, roles, enabled}]}`): the CLI must support programmatic submit
(`capabilities.programmaticDispatch` on `GET /runtime-settings`; the adapter
set is fixed in the Gateway) and have an enabled member with the `writer`
role, else `COPILOT_ADAPTER_AUTONOMY_DENIED`. `memberId` selects a member (its
name, title and description are appended to the instructions); `aiTool` picks
the first writer member for that CLI. When the CLI turn settles, the journal
note carries the CLI's own final message (unverified) and the changed files.
Without the `pm_dispatch` grant it goes through owner approval. On success the
session id is stored on the task (`dispatchedSessionId`, `dispatchStatus:
running`). The session's turn-end hook (`task_completed` / `task_failed`,
child-agent turns ignored) settles it as `completed`/`failed` and wakes the
flagship (`member_turn_ended`); a session that stops without a report settles
as `ended` (`member_session_ended`); a dispatch with no turn-end report for 60
minutes stops counting as running (`ended`). Dispatch and a finished turn are
never completion: the task's verify gate still applies. Tasks with unfinished
board blockers are refused (`COPILOT_GOAL_TASK_BLOCKED`).

Parallel writers: without `parallel` the CLI works in the shared fleet tree,
which has exactly one writer; a dispatch is refused
(`COPILOT_GOAL_INPUT_INVALID`) while another task has a running dispatch
there. `parallel: true` (the task needs a `verify_command`) gives the task its
own git worktree `<state>/goal-worktrees/tasks-<fleetId>/<taskId>` on
`forgebadger/goal-task-<taskId>`, forked from the fleet branch tip after
checkpoint-committing pending fleet-tree edits (CLI hook files excluded). The
worktree's existence on disk is the record (no schema); a task that has one
always dispatches there. Every dispatch is capped by `maxParallelWriters` of
the team roster (`COPILOT_GOAL_PARALLEL_LIMIT`), and fleet tasks with
overlapping `fileScope` cannot run in parallel (`COPILOT_GOAL_SCOPE_OVERLAP`).
The result's `workspace` is `task-worktree` or the fleet workspace kind, and
the settle report lists the task worktree's changed files.
`fleet_run_checks {taskId}` runs in that worktree (OS isolation, when enabled,
is scoped to it) and reports `workspace: task-worktree|goal`;
`fleet_file_read {taskId}` reads it. `fleet_integrate_task {taskId}` (no
approval and in no grant, since it only moves the Copilot-owned fleet branch;
not on the coding sub-run surface) requires the task worktree, a settled (not
`running`) dispatch and a recorded verify exit code 0, commits pending edits
of both trees, and merges the task branch into the fleet branch (`--no-ff`)
under the repository lock; it returns `{integrated, commit, changedFiles,
conflicts: []}`. A conflict aborts the merge, leaves both trees as they were
and fails with `COPILOT_GOAL_TASK_CONFLICT` naming the files.
`fleet_update_task` refuses `passes` for a task whose worktree is not
integrated (`COPILOT_GOAL_TASK_NOT_INTEGRATED`). None of this touches the
project branch or working tree; the owner's `POST /fleets/:id/merge` does.

Task worktree hardening: a task owns a worktree while its directory or its
`forgebadger/goal-task-<taskId>` branch exists; a deleted directory with a kept
branch is restored (`worktree prune` + `worktree add` on the existing branch)
by re-dispatch, `fleet_run_checks` / `fleet_file_read` with `taskId`, and
`fleet_integrate_task`, and `passes` stays gated on the branch tip being in the
fleet branch. Dispatch clears the task's verify record; `fleet_run_checks` in a
task worktree appends `verified-tree: <tree hash>` to the task evidence and
`fleet_integrate_task` refuses a tree that changed after that run. A parallel
fork or an integration (both checkpoint-commit the fleet tree) is refused
while a CLI is running in the shared fleet tree. Managed CLI hook files a
member committed are untracked again by a ForgeBadger commit on the task
branch and never reach the fleet branch; a merge left in progress by a crash
is aborted before the next fork/integrate; a conflicting integration restores
HEAD and index of both trees. Concurrent git operations on a fleet are waited
for up to about 3 s. Known limit: a task CLI can still read other branches'
committed content (`git show`) from its worktree.

Cross-CLI review: `fleet_review_task {taskId, memberId?, focus?}` (operate-class,
per-call approval or the `pm_dispatch` grant) has a team member with the
`reviewer` role review one task. The reviewer's CLI must support programmatic
submit and differ from the CLI of the task's dispatched session
(`COPILOT_GOAL_REVIEWER_UNAVAILABLE` when none qualifies). The gateway
snapshots the task's tree (its own worktree, else the shared fleet tree diffed
against the fleet base) into a dangling commit built in a throwaway index, so
no branch, index or working tree moves, and checks it out detached at
`<state>/goal-worktrees/reviews-<fleetId>/<taskId>-r<n>`. The reviewer session
starts there with the task description, the lead's `focus`, and the diff
(`FORGEBADGER_REVIEW.diff`); it gets nothing of the writer's conversation. It
answers by writing `FORGEBADGER_REVIEW.json`
(`{verdict, summary, findings: [{file, line, severity, message}]}`, severity
`critical|high|medium|low`), which is parsed leniently, redacted and capped
(50 findings, 256 KiB). The turn-end hook, the session ending or a 30 minute
timeout settles the attempt (waking the flagship with `review_settled`); the
reviewer session is then stopped and the checkout deleted. A task gets at most
2 reported rounds and 4 started attempts (`COPILOT_GOAL_REVIEW_LIMIT`);
running reviews count against `maxParallelWriters` together with dispatches.
Refused while the task's CLI turn runs and when there is no diff. An attempt
whose instructions could not be confirmed as delivered stays on the record as
`ended`. A file named `FORGEBADGER_REVIEW.json` inside the reviewed tree is
removed from the checkout before the reviewer starts. `fleet_get_review
{taskId}` (read) returns every attempt with its findings. Review state is a
JSON file `reviews-<fleetId>/<taskId>.json` in the state directory (no schema
yet); an unreadable file refuses further reviews. A review is evidence only: it
never touches a task's status, verify record or evidence, never satisfies
`verify_command`, and never integrates or merges.

### Fleets

A fleet is a standing agent team for one personal git project (one fleet per
user and project): a flagship (lead) Copilot run on the fleet's own
conversation, woken by events, plus the `copilot_team` roster members. It
is the only long-running Copilot mode (Goals were merged into fleets on
2026-11-27). A lead run carries the fleet id in `copilot_runs.goal_id`, so the
`fleet_*` execution tools (see "Fleet execution tools, grants, delegation and
dispatch") work on the fleet board. Integration branch
`forgebadger/fleet-<fleetId>` in `goal-worktrees/<fleetId>/`.

Hand-off: a confirmed plan (`action: "fleet"`) and an accepted mode proposal
(`target: "fleet"`) call the same hand-off. It creates the project's fleet when
missing (personal git project; 409 `FLEET_GIT_REQUIRED` otherwise), adds the
plan's TODOs as owner tasks (`task_added`), queues the plan or spec text as an
`owner_message` and wakes the flagship, all in the caller's transaction; a
paused fleet keeps the work until resumed. Migration `0160` dropped
`copilot_goals`, `copilot_goal_tasks` and `copilot_goal_journal` without
migrating data; goal runs that were still active were stopped with
`stop_reason: "goal_removed"` and their pending approvals expired. The
`/api/v1/copilot/goals*` routes no longer exist.

All routes live
under `/api/v1/fleets`, require JWT, and answer 404 for another user's fleet.
Times are epoch ms.

| Method / path | Body | Result |
| --- | --- | --- |
| `GET /fleets` | - | `{fleets: [{id, projectId, projectName, title, status, pausedReason, taskTotal, taskDone, taskHeld, taskRunning, updatedAt}]}` |
| `POST /fleets` | `{projectId, title?, instructions?, grants?}` | 201 `{fleet}`; creates the lead conversation. 409 `FLEET_EXISTS`, 409 `FLEET_GIT_REQUIRED`, 403 `COPILOT_GOAL_SHARED_PROJECT`, 404 unknown project |
| `GET /fleets/:id` | - | `{fleet, tasks, journal (latest 30: {id, runId, taskId, note, createdAt}), timers (pending: {id, taskId, dueAt, note}), pendingEvents, leadActive}` |
| `GET /fleets/:id/team` | - | owner's read of team work: `{members: [{id, name, title, adapter, roles}], maxParallelWriters, tasks: [{taskId, worker: {adapter, memberId, memberName, sessionId} \| null, workspace: "own"\|"shared", integrated: boolean \| null, review: {rounds, roundsLeft, attempts: [{attempt, status, reviewer, sessionId, startedAt, settledAt, verdict, summary, findings, droppedFindings}]} \| null}]}`. `members` are the enabled roster entries; `worker.memberId` prefers the stored `member_id`, else is matched from the session name and CLI (`null` when none matches). `integrated` is `null` for the shared fleet tree or when the worktree could not be inspected. It runs git per task worktree, so it is separate from `GET /fleets/:id` |
| `PATCH /fleets/:id` | `{title?, instructions?, grants?}` | `{fleet}` |
| `POST /fleets/:id/pause` / `resume` | - | `{fleet}`; resume enqueues `fleet_resumed` |
| `POST /fleets/:id/tasks` | `{description, details?, verifyCommand?, fileScope?, acceptance?, workItemId?, dependsOn?, maxAttempts?}` | 201 `{task}`; enqueues `task_added`; `dependsOn` takes task ids of this fleet, `maxAttempts` is 1-10 (default 3) |
| `PATCH /fleets/:id/tasks/:taskId` | `{acceptance: string[]}` (≤10, each ≤300 chars; `[]` clears) or `{maxAttempts: 1-10}` | `{task}`; an acceptance change is journaled, invalidates the verification receipt and enqueues one `owner_message`; `maxAttempts` raises the attempt budget (a task blocked on attempts unblocks on the next sweep); refused for passed or cancelled tasks |
| `POST /fleets/:id/tasks/:taskId/answer` | `{answer}` | `{task}`; clears the hold, appends Q/A to the task note and journal, enqueues `hold_answered`; 409 `FLEET_TASK_NOT_HELD` without an open hold |
| `POST /fleets/:id/tasks/:taskId/cancel` | - | `{task}`; final, enqueues `task_cancelled`; a running member session is not stopped |
| `POST /fleets/:id/messages` | `{text}` | `{accepted: true}`; enqueues `owner_message`. A copy of a message that is still pending is not queued again: `{accepted: true, duplicate: true}` |
| `GET /fleets/:id/plan` | - | `{plan, actions, summary, running, limit}`; `actions` is what a runner would do with the plan right now, from board state alone (`dispatch` / `verify` / `defer` with a reason) |
| `PUT /fleets/:id/plan` | `{nodes: [{taskId, memberId?, parallel?}], status?: "draft"\|"active"\|"paused"}` | Replaces the whole plan (version bumped, journaled), then returns the same preview shape. Unknown task ids and duplicate nodes are 400. `active` is the owner's authorisation for a runner; the runner itself lands with the execution operations |
| `GET /fleets/:id/diff` | - | `{files, truncated, unintegratedTasks: [{taskId, description}]}`; `files:[{path,status: added\|modified\|deleted,diff,truncated}]` is a per-file unified diff of the fleet branch against the recorded base commit (committed, working-tree and untracked changes; CLI hook files excluded), capped at 512 KiB per response (binary files appear as `(binary file omitted)`). `unintegratedTasks` lists non-cancelled tasks whose worktree work is not in the fleet branch. No workspace yields `{files:[],truncated:false,unintegratedTasks:[]}` |
| `POST /fleets/:id/merge` | - | `{merged, deleted, kept, commit, cleanedTaskWorktrees}`; enqueues `merge_done`. Commits pending edits on the fleet branch (author `ForgeBadger Goal`, CLI hook files excluded), merges a project branch that moved since the base into the fleet branch and fast-forwards the project branch, then advances the recorded base. Refused (409 `COPILOT_GOAL_MERGE_CONFLICT`, both trees untouched) when the project switched branches, the merge conflicts (paths listed; the fleet-branch merge is aborted), uncommitted project edits overlap incoming paths, or fleet-branch commits touch CLI hook files; 409 `COPILOT_GOAL_STATE` also lists `unintegratedTasks`. Known limits: git clean/smudge filters are disabled for fleet commits (LFS-tracked files are committed raw) and fleet-created files matching `.gitignore` are neither diffed nor merged. Task worktrees whose work is fully in the fleet branch (no uncommitted edits besides CLI hook files) are removed with their task branch after a successful merge, stopping a member session still inside one first; `cleanedTaskWorktrees` is the count. Anything else stays on disk |
| `GET /fleets/:id/approvals` | - | `{approvals: [{id, runId, tool, input, taskId, status, createdAt, decidedAt}]}` (open first, at most 20); `status` ∈ `pending` · `approved` (waiting for the next lead run) · `rejected` · `executed` · `expired` |
| `PATCH /fleets/:id/approvals/:actionId` | `{status: "approved"\|"rejected"}` | `{approval}`; enqueues `approval_decided`. 409 `FLEET_APPROVAL_STATE` when already decided, expired (24 h, changed input) or the fleet is not active; 404 for an unknown action |
| `GET /fleets/:id/diagnostics` | - | `{status, tasks, runs, journal, limits, sweep, runtime}`: board counts, per-task evidence freshness and attempt budget, recent runs with duration, the effective governance constants with their provenance, and sweep phase timings. Read-only: rows plus in-process timings, no git |

`fleet` = `{id, projectId, projectName, title, instructions, status
("active"|"paused"), pausedReason ("owner" | "run_rate_limit" | "no_progress" | null), grants,
workspace: {kind, branch, baseCommit, targetBranch} | null, createdAt,
updatedAt}`. A task is the stored task row DTO (`goalId` = fleet id; `boardStatus`
is the linked work item's status, else null) plus `details, memberId,
fileScope: string[], acceptance: string[], hold: {question, askedAt} | null, note` (task note
clipped to 600 chars, or null) and `createdBy` ("owner"|"lead"). Invalid input
is 400 (`COPILOT_INVALID_INPUT`, or `FLEET_INPUT_INVALID` for a bad file
scope). The merge holds a per-fleet merge lock from gate to cleanup (no
flagship run starts meanwhile; pending events are pumped right after; a second
merge is 409). Gate: 409 `COPILOT_GOAL_STATE` while a lead run is active or any
CLI session is still alive in the shared integration tree, whatever its
dispatch record says; in-flight tasks in their own worktrees do not block
(their work is not in the fleet branch). After the merge integrated task
worktrees are removed. `DELETE /api/v1/copilot/conversations/:id` on a fleet's
flagship conversation is 409 `COPILOT_FLEET_CONVERSATION`; a flagship
conversation that is nevertheless missing or deleted is replaced by a fresh one
(journaled) before the next lead run.

Inbox (`fleet_events`): every wake-up is a row, deduplicated per fleet by
`dedupe_key`. Kinds and keys: `task_added` (`task:<taskId>`), `owner_message`
(`message:<textHash>:<copies already picked up>`), `hold_answered`
(`answer:<taskId>:<holdAskedAt>`), `task_cancelled` (`cancel:<taskId>`),
`member_turn_ended` / `member_session_ended` (shared
`dispatch:<taskId>:<sessionId>:<dispatchedAt>`: one wake-up per dispatched
turn), `review_settled` (`review:<taskId>:<attempt>`), `timer_due`
(`timer:<timerId>`), `fleet_resumed` (`resume:<fleet updatedAt at pause>`),
`merge_done` (`merge:<fleet branch base after merge>`), `approval_decided`
(`approval:<actionId>`). The worker runs one lead
run per fleet at a time, claiming up to 20 pending events with the run id in
the admission transaction; completed → `done`; failed/stopped → back to
`pending` with one more attempt (retry after 15 s × attempts), `failed` after 3
with a journal line and a notification; a run stopped by an owner pause does
not count. A paused fleet accumulates events. More than 30 lead runs within an
hour (or since the last resume) pause the fleet with `run_rate_limit`; 6
completed lead runs in a row that changed no task (status, dispatch, verify
record, hold) and handled no owner event (`task_added`, `owner_message`,
`hold_answered`, `fleet_resumed`, `approval_decided`, which reset the count) pause it with
`no_progress` (counter `fleets.idle_lead_runs`). A run whose fleet was deleted
mid-way stops (`fleet_missing`). Processed events are pruned after 14 days. A
5-second pass fires due timers, ends member dispatches whose session died or
stayed silent for 60 minutes, settles reviews, recovers claims whose run
vanished or ended unseen, and pumps; the table alone drives recovery after a
restart.

Deferred approvals (runtime setting `fleet_deferred_approvals`, default off,
Copilot settings → Execution & safety policy): an uncovered
`fleet_dispatch_task` / `fleet_review_task` / `fleet_run_checks` call of a lead
run does not park the run. The step returns `{deferred: true, actionId}`, the
run continues, and the owner is notified once (`copilot_fleet`). An identical
open call is reused; at most 3 undecided calls per fleet (further ones are
refused with a tool result), and while a task has an open call the lead's
other dispatch/review/check calls on it are refused. The owner decides with
`PATCH /fleets/:id/approvals/:actionId`; the worker reads the decision from
the row (never from the event): the next lead run executes an approved call
as its first step, before any model call, through the normal tool gate, and
consumes it in the same commit that starts the step (at most once). A
rejected or expired call becomes an event line only. Approved calls expire
when not started within 15 minutes, undecided ones after 24 hours, and every
open call when the fleet leaves `active` (owner pause, `run_rate_limit`,
`no_progress`). Platform-command tools and the setting off keep the classic
`awaiting_approval` park.

Lead tools (fleet lead runs only, read risk, no approval; each refuses any
other run): `fleet_hold_task {taskId, question}` (holds one task, notifies the
owner; the fleet stays active and a held task cannot be dispatched),
`fleet_set_timer {minutes 1-1440, note, taskId?}` (one-shot, at most 20
pending), `fleet_cancel_timer {timerId}`, `fleet_write_note {scope
task|member, refId, body ≤4000}` (replaced whole) and `fleet_read_note
{scope, refId}`. The lead context carries only a 160-character note index.
The former `fleet` scope (the lead's project memo) is the project memory
document since migration 0162 (see "Copilot project memory and handoffs").
Lead runs keep source `user` (grants apply) but the `fleet-authority` tool
layer hides and refuses at execution every `mcp_*` tool and the owner-only
tools (`takeover_session`, `submit_development_task`,
`cancel_development_task`, `accept_development_task`).

Fleet semantics: there is no completion or blocked status machine (no
stagnation or failure cooldown); the lead dispatches and ends its run instead
of waiting for members; `goal_ask_user` does not exist (per-task hold
instead); `fleet_add_tasks` creates no project board work items (an optional
`workItemId` link adopts one) and tasks may carry `details` and `fileScope`; a
held task cannot change status (`FLEET_TASK_HELD`) and `fleet_delegate`,
`fleet_dispatch_task`, `fleet_integrate_task` and `fleet_review_task` refuse held
and cancelled tasks; a work item is linked to at most one unresolved fleet
task; `fleet_dispatch_task` records the member, refuses a `parallel: true`
dispatch whose `fileScope` overlaps a running dispatch
(`COPILOT_GOAL_SCOPE_OVERLAP`, path-segment prefix; tasks without a scope are
not checked), refuses a task without acceptance criteria
(`FLEET_TASK_ACCEPTANCE_REQUIRED`), and sends the member the platform task
brief, the member note (first 1500 chars) and the report format around the
lead's instructions. Notifications are type
`copilot_fleet`: task held (once per hold cycle), events given up, run-rate or
no-progress pause, and one digest
when every non-cancelled task passes.

### Historical reference: retired Copilot grants

`POST /api/v1/copilot/grants` requires explicit `expiresAt` and `maxActions`.
Each accepts a positive integer or `null`; `null` means no time expiry or no
cumulative action limit respectively. Omitted, zero and negative values are
rejected. `projectIds` selects existing owned projects. With `allOperations: true`,
at least one project is required; the server snapshots all currently delegatable
capabilities and derives canonical allowed roots from those projects' paths.
Supplying `capabilities` or nonempty `allowedRoots` with this mode is rejected.
Future capabilities and newly created projects do not automatically enter the grant.
Otherwise, `capabilities` must explicitly select at least one operation and
`allowedRoots` retains its custom-scope meaning. Permanence does not widen scope. Existing numeric
grants retain their expiry and budgets. `usedActions` continues increasing, and
`maxConcurrency` remains enforced. Action intents still expire within15minutes.

The owner form defaults to all operations and long-lived/unlimited cumulative
use. Owners select projects; the name is generated automatically. Advanced settings
allow a custom name, operations, roots and finite limits. Creation displays inline
validation, request errors and success feedback, and prevents duplicate submissions.
The channel page selects the newly created grant; creating its route remains explicit. A
revoked grant is rejected on subsequent admission/execution, including after
awaited external-operation preparation. Pairing codes retain their10minute TTL.

Storage uses zero only as an internal sentinel in the existing non-null columns;
repository reads expose null and writes encode null as zero. No migration was
needed; preactivation inspection found no historical zero-bound grants.


### Historical reference: Grant cleanup and channel activation

Deleted grants retain a non-active tombstone for immutable conversation, action and
channel references; they never restore owner authority. Tenant-scoped grant lists
exclude deleted records. The UI collapses revoked grants by default and exposes
individual deletion after expanding the revoked count. Deletion preserves audit
history and is not a physical purge of historical records.

Channel connection alone does not authorize remote operations. The channel page
shows whether a current, valid identity/grant route exists and provides an explicit
âå¯ç¨é£ä¹¦è¿ç¨æä½â action after selection. Creating a project grant alone does not
bind it to Feishu. Previously rejected messages are not replayed on activation;
send a new message after binding.

### Copilot Playbooks and CLI Skills (2026-09-17)

Copilot operating guides are managed as Skills at `/api/v1/copilot/skills`.
The legacy `/api/v1/copilot/playbooks` bridge uses the same versioned service; `/api/v1/skills` and
project Skill selection are exclusively for CLI packages. Both retain the normal
API envelope. A UUID from one runtime target cannot read or mutate the other.

| Method | Path | Contract |
| --- | --- | --- |
| GET | `/api/v1/copilot/playbooks` | `{ playbooks }`: ID, name, description, content, stored `version`, `currentVersion`, `isEnabled`, `requiredTools`, `available`, `unavailableReason`, `reviewRequired`, `editable` |
| PUT | `/api/v1/copilot/playbooks/:id` | `{ content, version }`, where `version` is the current bundled version explicitly reviewed by the owner; returns `{ playbook }`; stale version is 409 |
| PUT | `/api/v1/copilot/playbooks/:id/enabled` | `{ enabled }`; returns `{ playbook }`; enabling an unreviewed version is 409 |

`list_playbooks` and `load_playbook({ id })` list/load only enabled, reviewed
playbooks whose required tools are currently available. Grant-bound turns may
load only exact canonical bundled names, descriptions and bodies; edited or
shared global instructions cannot acquire Grant trust. `/playbooks` uses the
same query policy, including owner tool switches and scheduled read-only limits.
The old `/skills` chat command returns an explanation pointing to the separate
surfaces. `list_skills` and `load_skill` are retired native Copilot tool names.

`pm_prepare_task_packet` replaces `pm_start_task_packet` and only prepares a task
packet/linked idle session. It does not start a CLI or submit instructions.
`pm_execute_task_packet` additionally starts the linked session and delivers the
packet prompt. `dispatch_task_to_session` submits a message into an unlinked live session; linked Task Packets must use `pm_execute_task_packet`;
Copilot-origin dispatches are open for every owned project. MCP callers
present an `operate` + `cli_dispatch` token as the owner's standing
authorization for `dispatch_task_to_session`. The capability settings list reports every tool with
`available`/`unavailableReason`; attempts to toggle retired/unknown names return
404. `enabled` is a configured preference, `available` is runtime availability,
and `authorization` describes `read` or `approval_or_grant`.
Actual resource authorization is always checked again during execution. Copilot-origin intents (including legacy origins) recheck Copilot tool preferences at preview, execution and asynchronous checkpoints. These Copilot switches do not disable explicitly authenticated owner Web actions.

Direct user turns automatically approve routine scoped platform actions under
the risk policy; `approval_or_grant` is the capability family, not a promise
that every call prompts. High-risk/unknown actions keep exact approval, and
Grant/background/channel boundaries remain enforced. `pm_get_task_progress`
accepts `{projectId,workItemId,waitMs?}` (0-5000 ms, read-only).
Progress includes `dispatchStatus` (`unverified`, `in_flight`, `unknown`,
`not_sent`, `confirmed`), `evidenceStatus` (`missing_attempt`,
`awaiting_notification`, `available`, `interrupted`, `unverified`, `manual_intervention`), and
nullable `dispatchHistory` (`intentId`, `status`, `receiptOutcome`). Missing
attempts never establish non-delivery; inspect historical receipts before recovery.
`pm_close_task` accepts `{projectId,workItemId,attemptId,notificationId,summary?}`
and validates persisted evidence, advancing at most to `ready_for_review`.
A PM receipt with `executionStatus: incomplete` and `dispatch.status: not_sent`
records completed preparation only; resume requires a new authorized intent.
Unknown delivery never auto-replays. An attributed `task_interrupted` notification is
shown as `evidenceStatus: interrupted` with an inspection next step; it does not
complete, block, or automatically redispatch the task. Tool calls containing
credential-shaped values are rejected before a durable tool plan is created.
CLI hook messages, notification payloads and emitted event text are redacted at
their respective boundaries. See [task lifecycle review](COPILOT-AUTONOMY-REVIEW.md).


CLI Skill rows expose `runtimeTarget: "cli"` and nullable `resourceManifest`.
A null manifest denotes Markdown-only content, including remote Markdown imports;
it does not assert that referenced scripts/assets were installed. Local supported
packages snapshot up to 256 additional UTF-8 text files, 128 KiB per file, 4 MiB
combined including root `SKILL.md`, at most eight nested directory levels.
Local scanning excludes generated caches/dependencies (`__pycache__`, `.pytest_cache`,
`.mypy_cache`, `.ruff_cache`, `.cache`, `.git`, `node_modules`, `.DS_Store`,
and `.pyc`/`.pyo` files); source scripts remain included. Binary files, resource symlinks,
escapes and oversized packages are rejected whole and reported in
`discovery.rejectedSkills` (`path`, `reason`). `path` identifies the root `SKILL.md`;
resource encoding, size and count errors identify the offending relative resource
in `reason`. Export preserves frontmatter and
literal template syntax, copies supported text resources, rejects path collisions,
and records `.forgebadger-skill.json` for obsolete-file review. Script execution,
executable-bit installation and binary asset packaging are outside this text
resource contract. Rejected refreshes block export of affected enabled snapshots.

### Copilot extension management (2026-09-18)

All routes below use JWT active-owner authentication and the standard API envelope.
IDs and revisions are tenant-scoped; stale updates fail rather than overwrite.
The Web entrypoint `/copilot/extensions` contains Skills and Connections tabs.

| Method | Path below `/api/v1/copilot` | Request / response data |
| --- | --- | --- |
| GET | `/skills` | `{ skills }` summaries, without full bundle content |
| POST | `/skills/imports` | `{ source: { kind: "paste" or "upload", label? }, files: [{ path, content }] }` or `{ source: { kind: "url", url } }`; returns `{ skill }`, initially disabled |
| GET | `/skills/:id` | `{ skill }` with current revision, all files, and `bundled: { version, files }` for builtin comparison (null for imports) |
| PUT | `/skills/:id` | `{ expectedRevisionId, files, reviewedVersion? }`; returns `{ skill }` |
| POST | `/skills/:id/adopt-builtin` | `{ expectedRevisionId, version }`; replaces the entire package with the specified current builtin, preserving history and the enabled switch; stale revision/version is 409 |
| PUT | `/skills/:id/enabled` | `{ expectedRevisionId, enabled }`; returns `{ skill }` |
| GET | `/skills/:id/revisions` | `{ revisions }`, newest 100 retained revision summaries |
| GET | `/skills/:id/revisions/:revisionId` | `{ revision }`, including files |
| POST | `/skills/:id/rollback` | `{ expectedRevisionId, revisionId }`; appends a new revision and returns `{ skill }` |
| GET | `/connections` | `{ connections }`, builtin `forgebadger` plus owner MCP connections |
| POST | `/connections` | `{ name, endpoint, bearerToken? }`; `{ connection }`, initially disabled with no selected tools |
| PUT | `/connections/:id` | `{ revision, name?, endpoint?, bearerToken?, enabled?, enabledTools? }`; `{ connection }` |
| POST | `/connections/:id/discover` | `{ revision }`; atomically refreshed `{ connection }` |
| DELETE | `/connections/:id?revision=N` | `{ deleted: true }`; stale existing revision is 409 |

Skill summaries include `revisionId`, `source`, `kind`, `isEnabled`, `available`,
`unavailableReason`, `compatible`, `incompatibilityReasons`, `requiredTools`,
`reviewRequired`, `version`, `currentVersion`, `customized` and `reviewedBuiltinVersion`.
Ordinary saves preserve content version and do not acknowledge builtin updates.
Explicit `reviewedVersion` records compatibility review separately from package version;
the client must show the new bundle and obtain an explicit review decision. Saving a
new version string in frontmatter alone cannot bypass the review requirement.
Untouched builtin packages matching archived fingerprints upgrade automatically in an
append-only transaction. Modified/unknown packages and explicit edit/rollback heads
are retained for review. Pending review blocks loading even if the enabled switch is on.
Installation accepts up to 65
UTF-8 files, 128 KiB per file and 1 MiB combined, including root `SKILL.md`.
Paths, YAML and UTF-8 are validated; a rejected import writes nothing. Up to 32
non-builtin packages may be installed per owner. URL imports retrieve only the
single public HTTPS raw Markdown file; references must be supplied in a file bundle.
Unsupported executable packages remain disabled and report their incompatibility.
`read_skill_resource({ skillId, revisionId, relativePath, offset?, length? })` reads bounded
current-revision resources under the same availability and Grant policy as
`load_playbook`. Old function names and historical approval digests are preserved.

Connections expose `hasCredential`, never a credential value. Omitting
`bearerToken` retains it, a string replaces it, and `null` explicitly removes it.
Public HTTPS endpoints cannot include credentials, query parameters or fragments.
There are at most 20 connections and 100 discovered tools per connection.
Unsupported JSON Schemas are marked incompatible and cannot be selected.
Discovery alone does not enable tools; changed definitions are deselected.
External execution always requires exact interactive owner approval, regardless
of server annotations. Grants, scheduled and reactive turns cannot use these tools.
Indeterminate external writes are not replayed automatically.

The builtin connection is managed through existing `/capabilities` APIs. Those APIs
list platform tools only. Gateway `/mcp` token management remains the outward
platform integration surface and is separate from these outbound connections.

## Personal and small-team collaboration

All endpoints below are mounted at `/api/v1/collaboration` and require the existing
active-account authentication. The caller retains their own identity; project access
is checked before an owner-scoped repository reads or writes shared records. Private
projects become shared only through explicit membership. Managed backing projects do
not appear as source projects in this facade. See [workflow guide](PERSONAL-TEAM-WORKFLOWS.md)
and [ADR 0002](adr/0002-personal-team-delivery.md) for the trusted-host boundary.

### Capabilities and request rules

| Capability | Owner | Developer | Reviewer | Viewer |
| --- | --- | --- | --- | --- |
| Read project, task, run, committed diff and handoff | Yes | Yes | Yes | Yes |
| Comment | Yes | Yes | Yes | No |
| Create/edit tasks | Yes | Yes | No | No |
| Prepare execution | Yes | Yes | No | No |
| Edit links, recover | Own execution | Own execution | No | No |
| Review | Yes | No | Yes | No |
| Manage members, archive, integrate | Yes | No | No | No |
| Close execution | Any project execution | Own execution | No | No |
| Attach private terminal | Own ready execution | Own ready execution | No | No |

Preparation respects an assigned developer. Assignment accepts active owner/developer
accounts for `assigneeId` and active owner/reviewer accounts for `reviewerId`. Review
must come from the assigned reviewer when present. Once another active membership
exists, the executor cannot review their own run; a personal owner can self-review.
An owner does not inherit another executor's terminal, attach token or session ID.
Adding a member uses an existing active account's email; it sends no invitation.

All path IDs, `verificationId` and `idempotencyKey` are UUIDs. `expectedCommit` is a
40â64 character lowercase hexadecimal commit ID. Bodies are strict objects: unknown
fields are rejected, and archive/close require `{}`. Task updates require
`expectedRevision >= 1`. Refresh after
revision conflicts instead of silently overwriting newer data.

### REST endpoints

Paths in this table are relative to `/api/v1/collaboration`. Successful requests use
`{ code: 0, data: <below>, message: "" }`. Status is 200 except the three 201 create
endpoints. Operations complete before returning. Preparation creates an idle session; it does not
start the AI CLI or submit a prompt.

| Method | Path | Request body / query | Response `data` |
| --- | --- | --- | --- |
| GET | `/projects` | â | `{ projects: ProjectSummary[] }` |
| GET | `/projects/:projectId` | â | `{ project: ProjectDetail, members: Member[], tasks: Task[], events: Event[] }` |
| POST | `/projects/:projectId/archive` | `{}` | `{ archived: true }` |
| PUT | `/projects/:projectId/members` | `{ email, role: "developer" or "reviewer" or "viewer" }` | `{ members: Member[] }` |
| DELETE | `/projects/:projectId/members/:userId` | â | `{ revoked: true, pendingStops: number }` |
| POST | `/projects/:projectId/tasks` | `TaskCreate` | **201** `{ task: Task }` |
| PATCH | `/projects/:projectId/tasks/:taskId` | `{ expectedRevision, ...partial TaskCreate }` | `{ task: Task }` |
| GET | `/projects/:projectId/tasks/:taskId` | â | `{ task: Task, comments: Comment[], runs: Run[] }` |
| POST | `/projects/:projectId/tasks/:taskId/comments` | `{ text }` | **201** `{ comment: Comment }` |
| POST | `/projects/:projectId/tasks/:taskId/runs` | `{ aiTool, idempotencyKey }` | **201** `{ run: Run }` |
| GET | `/projects/:projectId/runs/:runId` | â | `{ run: Run, git: GitState, verifications: Receipt[], reviews: Review[] }` |
| GET | `/projects/:projectId/runs/:runId/diff` | `?path=<relative file path>` | `{ diff: string }` |
| PATCH | `/projects/:projectId/runs/:runId/links` | `{ previewUrl: string or null, prUrl: string or null }` | `{ run: Run }` |
| POST | `/projects/:projectId/runs/:runId/review` | `{ expectedCommit, verificationId, decision: "accepted" or "changes_requested", note }` | `{ review: Review }` |
| POST | `/projects/:projectId/runs/:runId/integrate` | `{ expectedCommit }` | `{ run: Run }` |
| POST | `/projects/:projectId/runs/:runId/recover` | `{ idempotencyKey }` | `{ run: Run }` for the **new** execution |
| POST | `/projects/:projectId/runs/:runId/close` | `{}` | `{ run: Run }` |
| GET | `/projects/:projectId/runs/:runId/handoff` | â | `{ markdown: string }` |

`TaskCreate` requires trimmed `title` (1â200 characters) and `acceptanceCriteria`
(up to 50 trimmed nonempty entries, each up to 1,000 characters). Optional
`description` is at most 10,000 characters; optional `assigneeId`/`reviewerId` may be
UUIDs or null.
Comments and review notes are trimmed, nonempty and at most 5,000 characters.
`aiTool` is `claude | opencode | codex | kimi`. An idempotency key belongs to the
actor; reusing it with the same preparation inputs returns the prior run, while
changing project/task/adapter/base/membership epoch conflicts. Only one active run
per actor/task is allowed.

`PUT /projects/:projectId/policy` and `POST /projects/:projectId/runs/:runId/verify`
are removed and return 404. There is no replacement command executor. Historical
`Policy` data (`command`, `args`, `timeoutSeconds`) and receipt DTOs remain read-only
for compatibility. Internal enrollment/archive operations may disable execution but
cannot configure programs or enable execution. Links must be
HTTP(S), at most 2,048 characters, with no embedded credentials; both link fields
are required on update, and null clears one. Links are user-supplied metadata;
ForgeBadger does not fetch, publish, validate remote contents or mutate PRs.
Diff paths are 1â512 characters, confined to the worktree, and only committed
changes from the run's recorded base are shared.

### Response DTOs

Timestamps are Unix milliseconds. Nullable fields are returned as null. No DTO exposes
workspace filesystem paths, host secrets or terminal history. The `sessionId` below
is the sole conditional link to the existing private session API.

| DTO | Fields |
| --- | --- |
| `ProjectSummary` | `id`, `name`, `description`, `role`, `memberCount` (active non-owner memberships whose accounts are active) |
| `ProjectDetail` | `id`, `name`, `role`, `revision`, `verificationRevision`, `executionEnabled`, `verification: Policy or null` |
| `ProjectPolicy` | `revision`, `verificationRevision`, `executionEnabled`, `verification: Policy or null` |
| `Member` | `userId`, `email`, `displayName: string or null`, `role`, `state`, `revision`; owner is implicit with revision 0; revoked rows are omitted |
| `Task` | `id`, `title`, `description: string or null`, `status`, `acceptanceCriteria: string[]`, `revision`, `assigneeId: string or null`, `reviewerId: string or null` |
| `Event` | `id`, `actorId`, `actorLabel`, `kind`, `body: object`, `createdAt` |
| `Comment` | `id`, `actorId`, `actorLabel`, `text`, `createdAt` |
| `Run` | `id`, `taskId`, `actorId`, `actorLabel`, `state`, `branch`, `baseCommit`, `sessionId: string or null`, `previewUrl: string or null`, `prUrl: string or null`, `error: string or null`, `createdAt` |
| `GitState` | `commit`, `dirty`, `files: { path, status }[]`, optional `error: "WORKSPACE_UNAVAILABLE"` |
| `Receipt` | `id`, `taskRevision`, `policyRevision`, `current`, `commit`, `status`, `command`, `args: string[]`, `exitCode: number or null`, `summary`, `createdAt`, `finishedAt: number or null` |
| `Review` | `id`, `actorId`, `actorLabel`, `commit`, `verificationId`, `taskDigest`, `taskRevision`, `policyRevision`, `decision`, `note`, `createdAt` |

Task status is `todo | in_progress | blocked | ready_for_review | done | cancelled`.
Run state is `provisioning | ready | failed | revoking | closed | integrated`.
Receipt status is `running | passed | failed | unknown`. Membership state is
`active | revoking | revoked` (revoking loses access immediately). Events are newest
first, at most 200; comments are the comment subset of the most recent 200 task
events in chronological order. Receipts and reviews are newest first, at most 50
of each. Runs are newest first. There are no pagination parameters on these routes.

Run `sessionId` is non-null only for the executor while the run is `ready`; server
session/terminal authorization still rechecks account, policy and membership epoch.
`GitState.error` means inspection failed, with `dirty: true` and no usable commit.
For closed/failed/provisioning runs inspection is skipped, so the base/empty-files
placeholder is not evidence that a workspace is clean or exists.

On run detail, a receipt's `current` means the run is ready, its worktree is clean,
its current HEAD matches the receipt, and the task digest and verification-policy
revision still match. It does **not** mean the check passed: clients must also require
`status === "passed"`. No new verification receipts can be created. This field is a
read-time hint, never an authorization token. Task title/description/criteria or
assignments changed through either task interface invalidate previous evidence.
The API rechecks actual commit, task, policy, membership and reviewer eligibility
before review/integration. Completed receipts and reviews are immutable; new decisions
append records, and integration uses the latest review.

### Lifecycle, fences and recovery

Review and integrate acquire a persistent operation fence and the private session
lifecycle mutex. Stop the run's CLI before those actions, and stop source project
CLI sessions before integration. Historical receipts retain their exact-commit and
task/policy checks; retiring verification does not bypass these gates. New test
results should be recorded in task comments and reviewed through the CLI/Git workflow.

Integration is owner-only, requires current passing verification plus current
acceptance, and requires clean source/worktree, exact expected HEAD, unchanged base
and source branch. It only fast-forwards; it never force-resets or automatically
resolves conflicts. The final authorization check persists applying intent and
freezes relevant authorization/evidence inputs until completion. After a crash,
reconciliation inspects actual Git state instead of replaying a merge.

Revocation first removes access and invalidates sessions, then stops processes.
`pendingStops > 0` means cleanup remains outstanding; it does not restore access.
A revoked member who rejoins receives a new membership epoch and cannot resume old
executions. Disabling execution triggers the same stop sweep. Archive disables
execution and reports pending stops until it can archive. Physical deletion of
projects/tasks/sessions with delivery history is blocked by the related legacy APIs.

Recover stops/fences the old execution and prepares a new run from its recorded
**base** commit, preserving the old workspace and branch; it neither copies dirty
files nor resumes conversation history or automatically replays completed commits.
Close removes only a clean worktree and keeps the branch. If files cannot safely be
removed, close returns a closed run with `error: "WORKTREE_RETAINED"`; files remain.
Other persisted run error markers include `WORKSPACE_PREPARATION_FAILED`,
`PREPARATION_INTERRUPTED`, `MEMBERSHIP_REVOKED`, `EXECUTION_AUTHORITY_REVOKED`,
`RECOVERED_TO_NEW_WORKSPACE` and `INTERRUPTED_INTEGRATION_NOT_APPLIED`.

Gateway restart changes interrupted verification receipts to unknown. A managed
supervisor confirms process-group exit through durable private identity state and
an authenticated control endpoint. If exit cannot be confirmed, an operation fence
continues to block terminal launch, recovery and cleanup; elapsed time,
a stale PID, or a missing state file is not exit proof. Git locks with live children
or ambiguous spawn state also remain blocked. There is no public force-unlock or
runner-control endpoint. No new supervisor can be started. See the workflow guide
for operator recovery.

### Errors

Authentication failures use the existing HTTP 401 envelope. Collaboration-handler
errors use `{ code: 1, message: "ERROR_CODE", details: { code: "ERROR_CODE" } }`.
Internal paths, command output and secret-bearing exception messages are not returned.
A non-member, disabled account/owner, archived source or inaccessible record does not
reveal shared data. Generic internal/constraint failures become HTTP 409
`COLLABORATION_OPERATION_FAILED`; inspect redacted server diagnostics rather than
assuming a request was safely applied or automatically retrying a write.

| HTTP | Codes | Meaning / handling |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | Invalid body, UUID, commit, URL or verification policy. |
| 400 | `OWNER_ROLE_IS_IMPLICIT`, `OWNER_CANNOT_BE_REVOKED` | The owner is not an editable membership. |
| 400 | `INVALID_TASK_ASSIGNEE`, `INVALID_TASK_REVIEWER` | Assignment is not an active member with the required role. |
| 403 | `PROJECT_CAPABILITY_DENIED`, `PRIVATE_EXECUTION_OWNER_REQUIRED`, `EXECUTOR_OR_OWNER_REQUIRED` | Caller lacks the requested role or private execution ownership. |
| 403 | `EXECUTION_REVOKED`, `TASK_ASSIGNED_TO_ANOTHER_MEMBER` | Old execution authority or a different assigned developer. |
| 403 | `ASSIGNED_REVIEWER_REQUIRED`, `INDEPENDENT_REVIEWER_REQUIRED` | Required reviewer/separation of duties is not satisfied. The latter can also be 409 when final integration revalidation fails. |
| 404 | `PROJECT_NOT_FOUND`, `TASK_NOT_FOUND`, `DELIVERY_NOT_FOUND`, `VERIFICATION_NOT_FOUND`, `ACTIVE_MEMBER_ACCOUNT_NOT_FOUND` | Missing/inaccessible record or no matching active membership account. |
| 409 | `STALE_PROJECT_REVISION`, `STALE_TASK_REVISION`, `DELIVERY_AUTHORITY_CHANGED` | Refresh state; do not overwrite a concurrent update. |
| 409 | `MEMBER_REVOCATION_PENDING`, `REVOKE_ACTIVE_EXECUTION_BEFORE_ROLE_CHANGE` | Complete revocation/stop before rejoining or changing role. |
| 409 | `HOST_EXECUTION_NOT_ENABLED`, `TASK_ALREADY_FINISHED`, `TASK_EXECUTION_ALREADY_ACTIVE`, `IDEMPOTENCY_KEY_CONFLICT` | Preparation policy/task/identity conflict. |
| 409 | `PROJECT_DIRECTORY_UNAVAILABLE`, `PROJECT_DIRECTORY_CHANGED`, `PROJECT_PATH_OWNERSHIP_CONFLICT`, `WORKSPACE_ROOT_SYMLINK`, `WORKSPACE_PREPARATION_FAILED`, `WORKSPACE_NOT_READABLE` | Path safety, ownership or workspace availability failure. |
| 409 | `COLLABORATION_WORKSPACE_BUSY`, `COLLABORATION_WORKSPACE_CONFLICT`, `COLLABORATION_GIT_FAILED` | Repository lease, exact-base/clean-tree conflict, or bounded Git failure. |
| 409 | `EXECUTION_STOP_PENDING`, `NO_RECORDED_CHECKPOINT` | Stop is unresolved, or recovery has no recorded base. |
| 409 | `DELIVERY_OPERATION_IN_PROGRESS`, `VERIFICATION_ALREADY_RUNNING`, `VERIFICATION_NO_LONGER_RUNNING` | An operation/receipt is concurrent or its state changed. |
| 409 | `STOP_CLI_BEFORE_VERIFICATION_OR_DELIVERY`, `STOP_SOURCE_CLI_BEFORE_DELIVERY` | Stop the relevant live CLI before proceeding. |
| 409 | `STALE_VERIFICATION_OR_TASK`, `PASSING_VERIFICATION_REQUIRED`, `CURRENT_ACCEPTANCE_REQUIRED`, `STALE_ACCEPTANCE` | Evidence does not authorize current delivery; verify/review the current inputs. |
| 409 | `VERIFICATION_RUNTIME_UNRESOLVED` | Previous process exit is not confirmed; retain the fence for operator investigation. |
| 409 | `COLLABORATION_OPERATION_FAILED` | Generic protected operation failure; no success may be inferred. |


Run DTOs additionally include `operation: null | { kind: "verify" | "review" |
"integrate", phase: "active" | "applying" | "interrupted" }`. While an operation
exists, `sessionId` is null even for the executor. The Web shows active/interrupted
state and polls until reconciliation completes; it cannot start a competing action.
`STOP_SOURCE_CLI_BEFORE_DELIVERY` means an actual source-checkout terminal must be
stopped before integration. `stats.acceptedDeliveries` on the dashboard counts
integrated runs where the authenticated user owns the source or executed the run.


### Governed Copilot development tasks and tool discovery (2026-09-20)

The owner UI is `/copilot/tasks`. These authenticated Gateway reads use the normal
envelope; project/task lookup requires the current tenant and explicit `projectId`.

| Method | Path below `/api/v1/copilot` | Data |
| --- | --- | --- |
| GET | `/development/capability` | `{ available, reason }`; actual local sandbox probe. Task execution requires macOS (Seatbelt `sandbox-exec`) plus Node >=22.8; other platforms fail closed with reason codes such as `DEVELOPMENT_SANDBOX_REQUIRES_MACOS` |
| GET | `/development/tasks?projectId=...` | `{ tasks }`, latest 50 for the project |
| GET | `/development/tasks/:id?projectId=...` | `{ task, evidence }`, finite diff/check receipts |
| POST | `/development/tasks/:id/reconcile` | Owner JWT; strict `{ projectId, expectedRevision }`. Returns `{ task }` after independent proof that the recorded execution ended. Never accepts client-provided stop evidence or queues another execution. |

`submit_development_task` maps to `development.task.submit`. Input contains
`projectId`, `goal`, explicit `sourceFiles`, `changes: [{ path, beforeSha256,
content }]` and `checks: [{ path, sha256 }]`. Null before-hash creates a previously
absent file; null content deletes it. Existing files require their original-byte
SHA256. Check hashes identify their approved post-edit content. Paths are bounded,
relative and non-hidden; symlinks, credentials, binaries and dependencies are
excluded. Limits: 200 source files, 64 changes, 10 checks, 64 KiB per file and
5 MiB snapshot. Test files must be `.js`, `.cjs` or `.mjs`.

`cancel_development_task` / `development.task.cancel` require `{ projectId,
taskId }`. `accept_development_task` / `development.task.accept` also require the
exact `artifactDigest`. All three are nondelegatable owner actions through the
existing Platform Actions preview â decide(digest) â execute â receipt API.
Submission returns `{ taskId, recipeDigest, status: "queued" }`; duplicate approved
execution returns its existing receipt. On hosts where the capability probe is
unavailable, submission is rejected at preview (and rechecked at execution) with the
host capability reason, so no task row is created there. Acceptance records an owner's decision
against unchanged source/workspace/evidence; it never merges or writes the source.

Task states: `queued`, `running`, `checks_passed`, `checks_failed`, `failed`,
`cancelled`, `indeterminate`, `accepted`. Check success does not prove the user's
semantic goal or imply acceptance. Indeterminate execution is not automatically
replayed and keeps the single host slot reserved for operator reconciliation.
Summaries expose IDs, goal, status, revision, digests, timestamps and safe error.
Reconciliation adds a safe `reconciliation` summary: `{ version: 1, outcome:
"unknown", basis: "supervisor_stopped" | "host_reboot", identityDigest,
observedAt }`. A reconciled task becomes `failed` and releases the host slot;
its result remains unknown and it is never automatically replayed. Same-boot
proof requires the private supervisor stop receipt plus an independent empty
process-group observation. A different trusted boot identity can prove the
recorded execution ended. Legacy records without complete execution identity,
missing receipts, active processes or stale revisions remain fenced. HTTP 409
returns `details.code` (`DEVELOPMENT_RECONCILIATION_*`) and `details.remedy`;
foreign or missing tasks return 404. PID, nonce and private evidence paths are
not exposed by task summaries.
Evidence includes file hashes, diff, check path/exit/output/timing/cancel fields.
`copilot_development_updated` events carry `taskId`, `status`, `revision`, `eventId`;
at-least-once delivery requires clients to deduplicate or refresh by revision.

Source tools: `list_project_files`, `read_project_file`; the latter reports a hash
of the original file but paginates the fully redacted text (`offsetSpace:
"redacted_text"`). `list_development_tasks` and `get_development_task` expose
scoped history and bounded evidence readback. Additional management tools are
`pm_get_goal`, `pm_get_work_item`, `pm_list_ledger`, `pm_get_management`,
`get_session_writer`, and exact interactive owner `takeover_session`. They retain
the existing platform-command, Grant and active-user checks.

Tool discovery mode (`toolDiscovery`, `discover_tools`) was removed in 2026-11:
every run receives its complete authorized tool catalog, and the request field is
rejected by the strict body schema.

## Team administration and invitation contracts

The following routes use the standard `{code:0,data,message:''}` envelope and
`{code:1,message,details:{code}}` error envelope. UUID identifiers, strict request
objects and integer revisions are validated by the Gateway. Timestamps below are
Unix milliseconds. System administrator and team administrator are distinct roles:
a system administrator does not acquire access to another user's projects.

`TeamRole = owner | admin | member`. `Team` is
`{id,name,role,ownerId,revision,state:'active'|'closed',capabilities}`. Its capability
object contains `manageMembers,manageAdmins,inviteMembers,inviteAdmins,
transferOwner,close,enrollOwnProjects` booleans. Team owner is unique; transferring
ownership leaves the previous owner as an administrator. Owner disable/removal is
rejected until ownership is transferred. Administrators cannot promote/demote
administrators, invite administrators, or remove an owner/administrator. Members
may leave through the same confirmed offboarding workflow.

`Member = {userId,email,displayName,role,state:'active'|'leaving'|'left',revision}`.
`TeamProject = {projectId,name,logicalOwnerId,revision,role,capabilities}`.
Project capability arrays are authoritative: `read,comment,develop,review,manage`.
A team administrator receives `read,manage` for explicitly enrolled projects;
`develop` and `review` require an explicit project grant or logical ownership.
Management allows task creation/edit/assignment, membership changes,
integration and archive, but never private execution or terminal
attachment by another actor. A displayed role must not be treated as a substitute
for the capability array. Project grants remain `developer | reviewer | viewer`. Every explicitly enrolled
team project requires a reviewer different from the executor, even when only one
member currently has a project grant; a personal project retains personal review rules.

| Method and path under `/api/v1/teams` | Input | `data` |
| --- | --- | --- |
| GET `/` | â | `{teams:Team[]}` |
| POST `/` | `{name}` | `{team}` (201) |
| GET `/:teamId` | â | `{team,members,projects}` |
| PATCH `/:teamId` | `{name,expectedRevision}` | `{team}` |
| POST `/:teamId/transfer-owner` | `{newOwnerId,expectedRevision}` | `{team}` |
| POST `/:teamId/close` | `{expectedRevision}` | `{team}` |
| PATCH `/:teamId/members/:userId` | `{role:'admin'|'member',expectedRevision}` | `{member,team}` |
| GET `/:teamId/enrollment-candidates` | â | `{projects:[{id,name,revision}]}` |
| POST `/:teamId/projects` | `{projectId,expectedProjectRevision,expectedTeamRevision}` | `{project}` (201) |
| POST `/:teamId/projects/:projectId/transfer-owner` | `{newOwnerId,expectedRevision}` | `{project}` |

Only the current personal project owner may enroll their project; a team manager
cannot enroll somebody else's private project. Enrolling refuses active execution,
including ancestor/descendant path aliases and members outside the team. It
installs source-path protection and initially disables execution. The retired
collaboration policy endpoint cannot re-enable execution. An enrolled source
cannot be opened through legacy private project/session routes; task worktrees
remain private to their executor. Team closure requires enrolled projects to be
archived and executions stopped. Existing storage tenant IDs and history never
change during enrollment, handoff or closure.

Existing `GET /api/v1/collaboration/projects` and `GET .../projects/:projectId`
include `teamId`, `logicalOwnerId` and `capabilities`. Existing collaboration
`PUT .../projects/:projectId/members {email,role}` and
`DELETE .../projects/:projectId/members/:userId` manage project grants, now requiring
active membership in the enrolled team. Logical owner permission is implicit and
cannot be removed through the grant endpoint.

### One-time invitations

`Invitation = {id,email,role:'admin'|'member',state:'pending'|'used'|'revoked'|
'expired',expiresAt,createdAt}`. The creation response returns a 32-byte random
base64url token exactly once. Only its SHA-256 digest is stored. Lists never return
tokens. Tokens are email-bound, expire, and are invalidated when the issuing
administrator loses the required membership/role. Disabling an issuer permanently
revokes their pending invitations, even if the account is later re-enabled. No
email is sent; the operator explicitly copies a link with the token in its fragment.

| Method and path | Input | `data` |
| --- | --- | --- |
| POST `/api/v1/teams/:teamId/invitations` | `{email,role,expiresInHours?:1..168}` (default 24) | `{invitation,token}` (201) |
| GET `/api/v1/teams/:teamId/invitations` | â | `{invitations}` |
| DELETE `/api/v1/teams/:teamId/invitations/:inviteId` | â | `{revoked:true}` |
| POST `/api/v1/auth/team-invitations/inspect` | `{token}` | `{invitation:{teamName,emailHint,role,expiresAt,registrationAllowed}}` |
| POST `/api/v1/teams/invitations/accept` | `{token}`; authenticated matching account | `{team,membership}` |
| POST `/api/v1/auth/team-invitations/register` | `{token,email,password}` | `{token,user,team,membership}` plus opaque session cookie (201) |

The `token` returned by registration is a login credential, not the consumed
invitation. Invited registration is a separate remote account-creation capability
on an already bootstrapped instance when registration is `open` or `invite`.
`off` forbids new accounts; an existing active matching account may still accept.
The ordinary registration endpoint retains its loopback/recovery-key restrictions.
Bcrypt completes before a single transaction rechecks the invitation and creates
the ordinary system `user`, membership and consumed token. Racing consumption
cannot leave an account without membership. Team administrator invitations do not
grant system administrator privileges. Credential-bearing endpoints are rate limited.

### Durable offboarding and handoff repair

`OffboardingPlan = {id,memberId,revision,state:'planned'|'stopping'|'completed',
expiresAt,createdAt,pendingStops,error}`. A handoff is
`{projectId,newOwnerId?:UUID,assigneeId:UUID|null,reviewerId:UUID|null}`.
A new logical owner is mandatory only when the departing member owns that project.
Task assignees/reviewers must have the corresponding project capability; null
clears the departing member's assignment. Historical actor attribution is preserved.

| Method and path under `/api/v1/teams/:teamId` | Input | `data` |
| --- | --- | --- |
| GET `/members/:userId/offboarding` | â | `{impact}` |
| POST `/offboarding-plans` | `{memberId,expectedMemberRevision,expectedImpactDigest,handoffs}` | `{plan,confirmationToken}` (201) |
| GET `/offboarding-plans` | â | `{plans}` (unfinished plans) |
| GET `/offboarding-plans/:planId` | â | `{plan,impact?}` |
| POST `/offboarding-plans/:planId/commit` | `{confirmationToken}` | `{plan,impact?}` |
| PATCH `/offboarding-plans/:planId` | `{expectedPlanRevision,expectedImpactDigest,handoffs}` | `{plan}` |
| POST `/offboarding-plans/:planId/resume` | `{}` | `{plan,impact?}` |

`impact` contains `member,teamRevision,impactDigest,projects,blockers`. Each project
includes `projectId,name,logicalOwnerId,revision,requiresOwnerTransfer,tasks,runs,
eligibleOwners,eligibleAssignees,eligibleReviewers`. Tasks carry
`id,title,revision,assigneeId,reviewerId`; runs carry `id,state`; eligible recipients
carry `userId,label`; blockers carry `code,projectId?,runId?`. `impactDigest` is an
opaque SHA-256 concurrency token: creation must match the exact displayed preview.
Planned confirmation expires after ten minutes and is bound to the creating actor.
Commit rechecks the complete preview before persisting `leaving`, grant revocation
and execution revocation; only then does it attempt process shutdown.

HTTP 200 with `state:'stopping'` is pending, not completed. The Gateway sweep and
an authorized administrator's explicit resume can continue after restart. It
cancels known verifier/PTY processes even if the source path or Git lease cannot
be resolved; unknown Git/runtime state prevents final handoff. Failed/closed run
history is checked for unresolved runtime residue. Team administrators can discover
pending plans; departing members can inspect only their own plan state, not resume
it. A new administrator may resume an existing plan without impersonating its
original creator; completed audit records retain the original initiating actor.

If a replacement account is disabled, departs or loses the necessary grant, the
plan stays revoked and reports `TEAM_HANDOFF_TARGET_CHANGED`. An authorized
administrator obtains the latest `impact`, explicitly confirms revised recipients
with PATCH (both revision and impact digest required), then separately resumes.
Repair never restores departing access. A drain begun before repair cannot apply
its stale recipients: finalization and progress/error writes are revision-fenced.

Errors include `TEAM_NOT_FOUND`, `TEAM_CAPABILITY_DENIED`,
`STALE_TEAM_REVISION`, `STALE_MEMBER_REVISION`, `STALE_PROJECT_REVISION`,
`TEAM_OWNER_TRANSFER_REQUIRED`, `TEAM_HAS_ACTIVE_PROJECTS`,
`TEAM_PROJECT_HAS_EXTERNAL_MEMBERS`, `TEAM_PROJECT_EXECUTION_ACTIVE`,
`TEAM_INVITATION_INVALID`, `TEAM_INVITATION_EMAIL_MISMATCH`,
`REGISTRATION_DISABLED`, `TEAM_OFFBOARDING_PLAN_STALE`,
`TEAM_OFFBOARDING_PLAN_EXPIRED`, `TEAM_CONFIRMATION_ACTOR_MISMATCH`,
`TEAM_CONFIRMATION_INVALID`, `TEAM_CONFIRMATION_REQUIRED`,
`TEAM_OFFBOARDING_NOT_STOPPING`, `TEAM_HANDOFF_REQUIRED`,
`TEAM_HANDOFF_TARGET_CHANGED`, `TEAM_STOP_PENDING`, and
`DELIVERY_INTEGRATION_IN_PROGRESS`. Missing resources generally use 404,
insufficient capability 403, invalid input 400 and stale/state conflicts 409.

### Credential revocation and delivery freshness

Administrative password reset, self password change and local recovery revoke
opaque auth sessions and increment a persisted credential epoch. HTTP and both
WebSocket channels reject pre-reset JWTs, including legacy JWTs without an epoch;
active sockets are invalidated. Password reset does not terminate CLI processes.
Disable/offboard operations provide execution revocation separately.

Execution authority includes team membership revision, explicit grant revision,
logical owner/project revision and account status generation. A disable/re-enable
or leave/rejoin cycle cannot resurrect an old worktree execution. Reviews also
record their reviewer's authority generation; restored reviewer membership requires
a fresh acceptance. An accepted receipt must still match the exact current commit,
work item digest and verification policy. Team membership, ownership and account
status mutations are rejected by durable database fences while integration is
applying or its result is uncertain. This is trusted-host coordination, not an OS
sandbox for arbitrary project commands.

### Latest-base reconciliation and GitHub draft pull requests

Authenticated endpoints use the existing `/api/v1/collaboration` envelope and project
capability checks. A project administrator cannot act as another executor.

- `POST /projects/:projectId/runs/:runId/reconcile`: `{expectedCommit,idempotencyKey}`.
  The caller must be the original executor with current develop authority and unchanged
  run authority epoch. Stops the old execution, preserves its files and prepares a new
  private worktree from current source HEAD, merging the selected immutable commit.
  Returns `{run}`. A repeat with the same key returns that run; different inputs conflict.
  A true merge conflict is a ready workspace, not a provisioning failure. Run details
  include `git.conflicts: string[]`. Resolve/commit in the new terminal, then obtain fresh
  verification/review. Unknown Git process state keeps stopping pending.
- `POST /projects/:projectId/runs/:runId/pull-request`: `{expectedCommit,verificationId,
  repository,headBranch,baseBranch,title,body,token}`. `repository` is public GitHub
  `owner/repo`; `expectedCommit` is a 40-character SHA; head/base must match the run's
  branch and target. Requires the executor, a clean stopped workspace and current passed
  receipt. The server independently checks remote head against the verified commit and
  remote base against the recorded base. Branches must already be pushed. No push or
  merge occurs. Returns `{pullRequest:{url,number,commit,draft},run}`.

The GitHub credential is transient, never persisted or included in responses/logs. The
request is allowed only over direct loopback or native HTTPS; spoofed forwarding headers
are not trusted. Public HTTPS GitHub requests use the DNS-pinned network policy transport,
bounded responses and no redirects. The API contract follows [GitHub Create a pull
request](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request).

Local `pull_request` operation fences prevent concurrent verification/terminal launch.
Persistent `delivery_pull_requests` records distinguish checking/creating/created/unknown.
After an uncertain POST or restart, retries perform exact remote lookup only; they do not
repeat creation. `GITHUB_REQUEST_PENDING` means the outcome remains unresolved.
`REMOTE_HEAD_MISMATCH`, `REMOTE_BASE_MISMATCH`, `CURRENT_VERIFICATION_REQUIRED` and
`PULL_REQUEST_BRANCH_MISMATCH` require refreshing the corresponding local/remote evidence.
Stored PR URLs are mutable remote artifacts, not replacements for the recorded commit SHA.


## Unified development tasks and artifact references

`/projects/:id?tab=project-manager` is the task UI; `/workspaces` is a redirect only.
Project Manager work-item IDs remain canonical. Team delivery runs attach to those IDs,
not to a second task list. Legacy Project Manager APIs remain under
`/api/v1/projects/:projectId/project-manager` and use the current actor's project
capabilities before opening tenant-scoped repositories.

`GET /context` returns `{project:{id,name,description,status},access:{role,capabilities,
teamId,logicalOwnerId},privateDetailAllowed,shared,revisionRequired,managedExecution}`.
Load this context before mounting private project queries. `privateDetailAllowed` is
server-derived; a display role is not a substitute. `revisionRequired` indicates governed
shared-task mutations even when the storage owner may still read private project details.
Task updates accept `expectedRevision`; governed requests require it and batch mutations
check each item atomically. Content/assignment semantic revision is separate from the
all-mutation concurrency revision; old approval cannot revive after requirements are
changed back. Manual completion is recorded distinctly from delivery verification.

Artifact paths below are relative to `/api/v1/collaboration` and require active-account
and current project authorization:

| Method | Path | Contract |
| --- | --- | --- |
| GET | `/projects/:projectId/tasks/:taskId/copilot-artifacts` | `{artifacts,candidates}`; read permission. Candidates are completed, digest-valid artifacts owned by the actor in this project, and require develop capability. |
| POST | `/projects/:projectId/tasks/:taskId/copilot-artifacts` | `{developmentTaskId,artifactDigest,expectedTaskRevision,shareSummary:true}` â `{artifact}`; requires develop plus original artifact ownership. |

Summary fields are `developmentTaskId,artifactDigest,status,filesCount,checksCount,
passedChecks`. Linked records additionally expose `id,linkedAt,current,canOpen`.
No goal, host path, diff, stdout/stderr, token or private session identity is returned.
`status` is a snapshot at link time. `current` checks the bound task semantic digest and
stored output digest, not the current source tree or a delivery acceptance decision.
`canOpen` requires the original actor's current private-project access; linking does not
broaden Copilot read/accept authority. Repeated identical links are idempotent; relinking
an already stale binding returns 409 `ARTIFACT_LINK_STALE`. Task deletion cascades link
rows, while artifact deletion is restricted while it is referenced. Linking does not
change task progress, Copilot acceptance or Git state.

### Copilot reliability APIs (2026-09-26)

All endpoints remain Gateway-owned, JWT authenticated, tenant scoped and use the
standard `{ code, data, message }` envelope. The optional post-completion model
review (`reviewTaskResults`) was removed in 2026-11; the deterministic task
completion report remains. Internal `executionMode` and `parentRunId` cannot be
supplied over HTTP.

| Method | Path below `/api/v1/copilot` | Contract |
|---|---|---|
| POST | `/conversations/:id/followups` | Same content/model/project options as messages; `clientRequestId` required. Returns `{ followup: { id, status, runId } }`. At most 10 queued per conversation; same key/body returns the same item; different body conflicts. When the conversation is idle, consecutive queued follow-ups with identical options (model, mode, project) are admitted as one run: each text stays its own user message, every merged follow-up reports the same `runId`, and the trace event `followup_promoted` carries `batchSize`. A slash command always runs alone; a batch stays within 32 KiB. |
| GET | `/conversations/:id/followups` | `{ followups }`; up to 100 rows, pending first. Rows expose redacted content, status, runId, error and createdAt; no internal request digest or authority metadata. |
| DELETE | `/followups/:id` | `{ cancelled: boolean }`; succeeds only for this owner's still-queued item. A promoted item must be cancelled via its run. |
| GET | `/conversations/:id/todos` | `{ todos, updatedAt }`: the conversation's live todo list (`[{ title, status: pending\|in_progress\|completed\|blocked, note? }]`, at most 30, at most one `in_progress`; empty when none). Copilot replaces it with the `update_todos` tool (top-level runs of a plain conversation outside Plan Mode); plan confirm `execute` seeds it with the selected TODOs as `pending`. Read-only for the owner. 404 for another user's or a deleted conversation. |
| GET | `/projects/:projectId/memory` | `{ memory, maxChars }`: the Copilot project memory document (`memory` = `{ revision, content, author: copilot\|owner, reason, runId, createdAt }`, or `null` before the first write; `maxChars` 8000). 404 for another user's project. |
| GET | `/projects/:projectId/memory/revisions` | `{ revisions }`: the kept revisions (at most 50), newest first, each with its full content. |
| PUT | `/projects/:projectId/memory` | `{ content, baseRevision, restoredFrom? }` → `{ memory }`. An owner edit (or a restore of `restoredFrom`, sent with that revision's content) becomes a new revision; unchanged content writes nothing. `baseRevision` must equal the current revision (0 = none yet), else 409 `COPILOT_REQUEST_CONFLICT`; over 8000 characters is 422 `COPILOT_PROJECT_MEMORY_TOO_LONG`. |
| GET | `/runs/:id` | Run additionally exposes `phase` and `phaseStartedAt`. |

Phases are `queued`, `context`, `summarizing`, `model`, `tool`,
`awaiting_approval`, `finished`. Queued input is added to history only when transactionally promoted after the
conversation's active run ends. Promotion rechecks current authorization.

Native tools add `search_project_files` (literal text, redacted snippets, line
numbers) and `research_project` (isolated read-only analysis). Search continuation
uses **both** `nextOffset` and `nextLineOffset`, passed back as `offset` and
`lineOffset`. Search scans up to 100 permitted files per call, each at most 64 KiB;
listing additionally bounds traversal to 20,000 entries and depth 10. These
results are not proof that excluded or oversized files have no matches.
`read_project_file` supports offset slices of permitted files up to 1 MiB;
controlled patch/test source limits remain 64 KiB per file.

`research_project` accepts a goal, up to eight optional questions and optional
boundaries. Up to four consecutive investigations from the same model step run
concurrently. Each gets a separate conversation and a 14-step budget. Research
and coding delegates use the user's active subagent model when configured and
otherwise inherit the parent model. Research results include `runId`, `status`,
`report` (structured findings with file evidence and confidence, or `null`),
`text` (assistant text fallback), and an `evidence` disclaimer. Only research
runs can submit a structured report through `submit_research_report`. Reports
are capped at 40 KiB of serialized, redacted UTF-8 JSON. If the combined
result reaches the standard tool-output limit, the fallback text is shortened
to keep the structured report intact.

### Copilot streaming

Controlled repair of failed development checks (`repairFailedChecks`,
`DELETE /runs/:runId/repairs`) was removed in 2026-11; a failed check is reported
and any follow-up is a new owner request.

`copilot_run_updated` public text frames include `text_step_id`, `text_fence` and
`text_sequence` alongside `text_delta`. The Web client orders/deduplicates frames,
replaces text for a higher execution fence, ignores older fences and replaces
provisional output with durable history at settlement. Incomplete tokens are
buffered; possible credential introducers freeze the remaining response until
redaction and valid completion. Private reasoning is never a public text stream.
`GET /runs/:id` may include `provisionalText: { steps: [{ stepId, fence, sequence,
text }] }`, in model-step order, to fill missing public frames. It contains only
text already released by the safe public stream, is tenant/run/fence scoped,
and is held in memory (32 runs, 256 Ki characters per run). Settlement and
shutdown clear it; overflow or restart may omit it. Final messages remain the
durable transcript. The client combines refreshes and does not fetch each delta.

Approval failures preserve a stable `details.code`; the client displays a remedy
and refreshes authoritative state without automatically resending the decision.
Model HTTP failures preserve safe `httpStatus`, `category` and optional numeric
`retryAfterSeconds` on the model step, plus a visible diagnostic message. Provider
response bodies and credentials are excluded. Model configuration and active
credentials are resolved for each call; `authType: "none"` needs no credential.

### Fleet task acceptance criteria and dispatch briefs (2026-11-29)

Migration 0165 adds `fleet_tasks.acceptance_json`: 1-10 checkable criteria
(each 1-300 characters, trimmed, duplicates collapse), the contract a task is
dispatched and reviewed against. The lead sets them with `fleet_add_tasks`
(`acceptance`) or `fleet_update_task {taskId, acceptance}` (journaled when they
change); the owner sets them on `POST /fleets/:id/tasks` and edits them with
`PATCH /fleets/:id/tasks/:taskId`. Passed and cancelled tasks are final.

`fleet_dispatch_task` and `fleet_delegate` refuse a task without criteria
(`FLEET_TASK_ACCEPTANCE_REQUIRED`, checked after the hold, scope and board
dependency gates). The member then receives a brief the platform builds from
the task record — `[ForgeBadger task brief] Task #n: description`, details
(4000 chars), the numbered criteria, the verify command and the file scope —
followed by the lead's instructions, the role preamble, member note,
concurrent-integration notice and workspace note, and finally a fixed report
format (`Acceptance: 1 ✓|✗, …` / `Checks:` / `Open:`) kept under 500
characters so it fits the CLI final-message excerpt. Bracketed `[ForgeBadger…]`
markers inside task text are neutralized. The reviewer instructions of
`fleet_review_task` list the criteria; an unmet one is a high-severity finding.

The lead context shows the criteria of every open task (each clipped to 200
characters, or `"missing: set it before dispatch"`) and, while the team roster
has no enabled writer, `teamSetupRequired`. The Web fleet page shows a banner
in that state; admins get a one-click setup that adds an enabled writer and
reviewer member for every installed CLI with programmatic dispatch support
(`PUT /runtime-settings` `copilot_team`), others are told to ask an admin.

### Copilot tool catalog consolidation (2026-11-29)

The Copilot's model-visible catalog drops tools that duplicated another tool
or a context message. Still registered for the external MCP surface (same
names, schemas and token rules) but excluded from every Copilot run
(`tool_gate` layer `retired`, reason `MCP_ONLY`): `pm_get_management`
(`pm_overview` carries management with its revision), `get_session_writer`
(`get_session` now returns `writer: "manual" | "automated"` when the session
runtime is available), `takeover_session` (an owner action in the terminal
view), `list_memory` (`search_memory` without `query` lists the scope, newest
first, up to 50), `project_graph_affected_paths` (`project_graph_impact` takes
exactly one of `symbolId` or `paths`), `pm_get_work_item` (`pm_get_task_packet`
adds `workItem: {description, priority, stageId, details, evidenceRefs}` and
`evidenceSource: "declared"`), `pm_prepare_task_packet` (`pm_execute_task_packet`
prepares when needed) and `list_playbooks` (the skill summaries ride the cached
prefix; `/playbooks` lists them while `load_playbook` is available).

Removed outright: `terminal_open` / `terminal_close` (`terminal_run
{persistent: true}` opens or reuses the project's one persistent shell; the
owner stops it like any session), `list_machine_roots`,
`unregister_machine_root`, `verify_retrieval_evidence` and the lead's
`goal_write_journal`. Fleet runs additionally never see `create_session`,
`start_session`, `dispatch_task_to_session` or `pm_execute_task_packet`
(`FLEET_AUTHORITY`): member work goes through `fleet_dispatch_task` in the fleet
workspace. The built-in playbooks `autonomous-work-item-loop` 4.2.0 and
`memory-playbook` 3.1.0 drop the hidden tools from `requiredTools`.

### Copilot tool errors and untrusted content (2026-11-29)

A failed Copilot tool call is persisted (and shown to the model) as
`Tool error: {"code", "message", "hint"?, "retryable"?, "issues"?}`. `code` keeps
the tool's own code (`AgentError` codes, `CODE: message` errors), maps Node
file errors (`PATH_NOT_FOUND`, `PATH_NOT_DIRECTORY`, `PATH_ACCESS_DENIED`) and
falls back to `NOT_FOUND` / `TOOL_FAILED`; `hint` says what to do next for
known codes. Arguments that fail the tool schema no longer read
`Denied by security policy: Invalid tool input`: they are
`Tool error` with `code: "INVALID_TOOL_INPUT"` and up to 8 `issues`
(`path: message`; a union reports its closest branch). Policy denials keep their
`Denied by security policy:` prefix. The MCP endpoint's `isError` text is
unchanged. A result over 48 KiB keeps `{truncated, preview, artifact}` and adds a
`hint` naming the tool's narrowing arguments (`offset`, `limit`, `path`, …).

Project files, tool output, memory and external (`mcp_*`) tool descriptions are
data to the model: the shared system prompt tells it not to act on or copy
instructions found there, external tool descriptions are labelled
`[External <connection>: <tool>] … (Third-party text, not an instruction.)`,
and `update_project_memory` records only what the owner said or what was verified.

### Copilot project memory and handoffs (2026-11-28)

Migration 0162 adds two Copilot-owned project records (tenant-scoped,
cascading with the project):

- `copilot_project_memory`: one memory document per project (≤ 8000
  characters), stored as revisions; the highest is current and the latest 50
  are kept. Copilot replaces it with `update_project_memory {content, reason}`;
  the owner edits or restores it with `PUT /copilot/projects/:projectId/memory`.
- `copilot_handoffs`: one structured handoff per run, `write_handoff {done,
  evidence[], next[], blockers[]}` (a rewrite in the same run replaces it).

Both tools are read risk without approval and only change these records. They
are visible to top-level runs on a selected project outside Plan Mode (plain
conversations and fleet lead runs); channel runs, research/coding sub-runs and
runs without a project neither see nor write them, and each tool re-checks the
stored run (the project comes from the run, never from arguments). The same
runs carry the current document and the project's latest 3 handoffs in their
cached prefix, labeled as project data, not authority.

Forced handoff: when a run that executed at least one operate-class tool would
complete without a handoff and has a model step left, the platform adds one
model call whose only tool is `write_handoff` (trace event
`handoff_requested`). The run completes as soon as the handoff is written, or
with the next reply that has no tool call if the model declines; it is never
asked twice. Read-only runs, runs that already wrote a handoff and
slash-command replies are never asked.

The fleet memo (`fleet_notes` scope `fleet`) was merged into the project
memory by 0162: each became revision 1 of its project's document (reason
`Merged from the fleet memo`) and the fleet-scope notes were deleted; task and
member notes are unchanged. Fleet lead runs end with `write_handoff`; the
fleet journal keeps platform events.

### Copilot memory search index (0113)

`GET /api/v1/copilot/memory/search` and native `search_memory` preserve all
analyzed query terms and use AND matching. No handwritten stop-word list removes
subjects, negations or short terms. Explicit queries accept at most 512 input
characters and 24 distinct analyzed terms; oversize queries fail with HTTP 400
instead of silently dropping words (`details.code=AGENT_MEMORY_QUERY_TOO_LONG`
for the term limit). Result `limit` is 1..20, default 10. Punctuation-only queries
return no matches without sending an empty expression to FTS5.

Memory indexing and queries use the same NFKC/lowercase/Intl word segmentation;
FTS5 then applies its existing tokenizer and BM25 ranking. This is lexical search,
not exact substring matching or semantic interpretation of negation/synonyms.
Full documents retain term order and repetitions; query budgets do not truncate
indexed documents. Automatic context recall separately bounds its free-form query,
uses OR matching, and keeps the existing scoped result allocation.

Migration 0113 adds tenant-bound tokenizer-version metadata, retaining original
memory text. Old/obsolete indexes rebuild in transactions of at most 64 entries.
New writes index immediately. If a requested scope set is not fully ready, search
returns HTTP 503, `Retry-After: 5`, and
`details.code=AGENT_MEMORY_INDEX_BUILDING`; it never presents a partial result as
complete or an unavailable index as an empty match set. Automatic context recall
is optional and defers while building. The runtime retries bounded batches in the
background; a failing tenant batch does not stop other users' recovery.
Readiness, ownership validation and all queries share one database read snapshot,
after committed rebuild progress, including multi-scope recall.


### Copilot bounded context recovery (2026-09-26)

Provider HTTP 400/413 is classified as context overflow only for bounded,
recognized structured rejections. The run may consume one recovery allowance for
that model step, use a smaller strict context and retry the same model. Completed
tools are never replayed. Ordinary HTTP errors and accepted-stream failures do
not enter context recovery. A repeated overflow fails with
`AGENT_CONTEXT_OVERFLOW`; an unchanged projection fails with
`COPILOT_CONTEXT_RECOVERY_NO_GAIN`. Existing character-budget errors still apply.

Runs interrupted after recovery was durably occupied stop on restart with
`COPILOT_CONTEXT_RECOVERY_INTERRUPTED`. They do not silently restart that recovery.
Three identical complete local-read rounds (AAA or ABABAB) stop with
`COPILOT_NO_PROGRESS`; one parallel batch is one round. Detection is limited to
`read_project_file`, `list_project_files`, and `get_project`; partial, redacted,
failed, external, polling and write results are barriers. Search/diff snippets
are excluded. These reasons use the existing run status/stop-reason envelope;
there is no new endpoint, approval bypass or migration.


### Copilot session stop target contract

`get_session_output` returns its own `sessionId` and, for a stable live screen,
a server-generated `target` with `observationId`, `taskTitle`, title source,
project/session labels, observation time, evidence excerpt and runtime revision.
The observation is stored in the existing run-step receipt; terminal text is
untrusted evidence, not a native Codex thread identifier.

Copilot `stop_session` requires `{ sessionId, observationId, expectedTitle }`.
The observation must be completed, live, within 15 minutes, owned by the same
user and Copilot conversation, and match the current runtime generation.
`expectedTitle` must equal the observed `taskTitle`. Title and generation are
checked before input cancellation and again inside the session lifecycle lock.
Approval displays the target saved in `platformIntent.resources_json.stopTarget`;
missing evidence in pre-upgrade approvals requires a fresh read and approval.

Legacy Codex terminals without a known `--no-daemon` launch plan are rejected
by Copilot with `SESSION_EXECUTION_SCOPE_UNVERIFIED`; no shared daemon is stopped.
Direct owner `POST /api/v1/sessions/:id/stop` keeps its ID-only request and
`data.session` response. The session result additionally reports
`terminalStopped: true`, `stopScope: "terminal_process_group"`, and
`externalExecutionStopped: null`; legacy Codex also returns a `warning` displayed
in the Web console. This receipt never claims detached work or a shared daemon
has stopped or released a native thread lock.

## Team hub coordination

For teams where every member keeps a personal clone and runs AI CLIs on their
own machine. The hub instance shares tasks, published submissions and review
confirmations only; code moves through the team's Git remote and the hub never
executes anything for these calls. Authority is re-read from team and project
grants on every request, so revoking a member or disabling an account takes
effect immediately regardless of token lifetime.

Two prefixes expose the same task operations:

| Prefix | Credential | Extra surface |
|---|---|---|
| `/api/v1/hub` | node token `Authorization: Bearer fbnode_…` | none |
| `/api/v1/hub-console` | browser session / JWT | tokens, settings, confirmations |

A node token is pinned to one project (any other project id answers
`404 PROJECT_NOT_FOUND`), is rate limited to 240 requests per minute and is
rejected by every other API. Only its SHA-256 is stored.

### Node tokens (`/api/v1/hub-console/tokens`)

- `POST` `{ projectId, name, expiresInDays? (1–90, default 30) }` →
  `201 { token, record }`. Requires read access to the project. `token` is
  shown once.
- `GET` → `{ tokens }` for the caller only; never includes the token.
- `DELETE /:tokenId` → `{ revoked }` (idempotent, caller's tokens only).

### Shared task operations (both prefixes)

- `GET /projects/:projectId` → `{ project: { id, name, role, capabilities }, actorId, settings }`.
  The hub filesystem path is never returned.
- `GET /projects/:projectId/tasks?assignee=me|all` → `{ tasks }`. Each task
  carries `revision`, `semanticRevision`, `assigneeId`, `reviewerId` and
  `latestSubmission` (`current` is false once requirements or assignments
  changed after it was recorded).
- `GET /projects/:projectId/tasks/:taskId` → `{ task, submissions, comments }`,
  each submission with its `confirmations`.
- `POST …/tasks/:taskId/claim` `{ expectedRevision }` → assigns an unassigned
  task to the caller and moves it to `in_progress` (`develop` capability).
- `PATCH …/tasks/:taskId/status` `{ expectedRevision, status: "in_progress" | "blocked" }`
  — assignee only. Review and completion are not reachable here.
- `POST …/tasks/:taskId/submissions`
  `{ expectedRevision, branch, commitSha, prUrl?, checksStatus: "passed" | "failed" | "not_run", checksSummary? }`
  → `201 { task, submission }`; assignee only; moves the task to
  `ready_for_review`. `prUrl` must be HTTPS without credentials. Submissions
  are immutable and bound to the task's semantic revision. A task with
  submissions cannot be deleted.
- `POST …/tasks/:taskId/comments` `{ text }` → `201 { comment }`.

Status changes advance the task `revision`; send the revision from the most
recent response.

### Console-only operations

- `PUT /projects/:projectId/settings`
  `{ expectedRevision, provider: "github" | "gitee", remoteUrl, defaultBranch, confirmationPolicy? }`
  → `{ settings }` (`manage` capability; first write uses `expectedRevision: 0`).
- `POST /projects/:projectId/tasks/:taskId/confirmations`
  `{ expectedRevision, submissionId, decision: "accepted" | "changes_requested", note }`
  → `201 { task, confirmation }`. Requires the `review` capability; the
  submitter can never confirm their own submission; when the task names a
  reviewer, only that reviewer or a project manager may confirm. Only the
  latest submission that still matches the task's semantic revision is
  reviewable. `accepted` completes the task, `changes_requested` returns it
  to `in_progress`.

Confirmation records are append-only and carry `actorKind`
(`human` | `copilot` | `system`) and `effect` (`binding` | `advisory`). The
project `confirmationPolicy` decides which kinds are binding; the only
supported policy is `human_only`, and HTTP confirmations are always recorded as
`human`. Non-binding kinds are stored as advisory opinions and never move the
task — this is the reserved seam for a later Copilot reviewer.

Errors use the project envelope with a stable `message` code, including
`STALE_TASK_REVISION`, `TASK_ASSIGNED_TO_ANOTHER_MEMBER`,
`TASK_ASSIGNEE_REQUIRED`, `TASK_ALREADY_FINISHED`, `TASK_REVIEWER_REQUIRED`,
`SELF_CONFIRMATION_DENIED`, `SUBMISSION_NOT_FOUND`, `SUBMISSION_SUPERSEDED`,
`SUBMISSION_STALE`, `SUBMISSION_ALREADY_CONFIRMED`,
`TASK_NOT_AWAITING_REVIEW`, `CONFIRMATION_POLICY_UNSUPPORTED`,
`STALE_HUB_SETTINGS_REVISION`, `PROJECT_CAPABILITY_DENIED` and `INVALID_INPUT`.

### Insights: modules, conflict radar, pull request and CI status

Console only (`/api/v1/hub-console`, browser session). Insights are derived,
refreshed-in-place hints for reviewers. They never gate confirmation and are
not evidence; the Git host's branch protection remains the merge gate.

- `GET /projects/:projectId/insights` (`read`) →
  `{ modules, taskModules, checks, sync, remote }`
  - `modules`: `[{ pattern, owners }]` parsed from `CODEOWNERS`
    (`.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS`) on the fetched
    default branch; before the first refresh, from the mirror's working tree.
    Symlinked or oversized files are ignored. Patterns with more than 16
    wildcards or 32 segments are dropped.
  - `taskModules`: `{ [taskId]: pattern }`.
  - `checks`: `[{ submissionId, taskId, kind, status, details, checkedAt }]`
    for each task's latest submission only. `status` is `ok`, `attention` or
    `unknown`.
  - `sync`: `{ mirrorFetchedAt, mirrorError, remotePolledAt, remoteError }`
    (error values are stable codes).
  - `remote`: `{ tokenConfigured }`.
- `PUT /projects/:projectId/tasks/:taskId/module` `{ pattern | null }`
  (`manage`) → `{ taskModules }`. The pattern must be a current CODEOWNERS
  pattern (`MODULE_PATTERN_UNKNOWN` otherwise).
- `POST /projects/:projectId/mirror/refresh` `{}` (`review` or `manage`) →
  the insights shape. Fetches the hub project's clone from its `origin`
  (which must equal the configured remote, else `MIRROR_REMOTE_MISMATCH`)
  using the host's Git credentials, then recomputes for in-flight submissions:
  - `base_conflict` `{ baseBranch, files, truncated }` — merge conflicts with
    the default branch.
  - `peer_conflict` `{ peers: [{ submissionId, taskId, files }] }` — conflicts
    with other tasks' in-flight submissions.
  - `scope` `{ pattern, outside, total }` — changed files outside the task's
    module (only when the task has one).
  A commit the mirror does not have yields `unknown` with
  `{ reason: "COMMIT_NOT_FETCHED" }`. Refreshes for one project share a run,
  repeat calls within 30 seconds return the current view, analysis stops at a
  time budget (`ANALYSIS_BUDGET_EXCEEDED`), and the route is limited to 6
  calls per minute per user. Requires the repository settings
  (`HUB_REPOSITORY_NOT_CONFIGURED`).
- `PUT /projects/:projectId/remote-credential` `{ token }` (`manage`) →
  `{ tokenConfigured: true }`; `DELETE` → `{ tokenConfigured: false }`. The
  optional Git host API token is write-only, AES-256-GCM encrypted and used
  only to read pull request and CI status. It must be sent over HTTPS or
  direct loopback (`SECURE_CREDENTIAL_TRANSPORT_REQUIRED`). Changing the
  project's provider or remote URL discards it.
- `POST /projects/:projectId/remote/refresh` `{}` (`review` or `manage`) →
  `{ checks }` for kinds:
  - `pull_request` `{ number, url, state, draft, headSha, matchesSubmission }`
    — found through the submission's PR URL or its branch; `attention` when
    closed unmerged or when the PR head is not the submitted commit;
    `unknown` `{ reason: "NOT_FOUND" }` when there is none.
  - `ci` `{ state, total, failed }` — `ok` only when the host affirmatively
    reports success.
  Only `github.com` and `gitee.com` repositories are supported
  (`REMOTE_REPOSITORY_UNSUPPORTED`). Works without a token for public
  repositories. Repeat calls within 60 seconds of a successful poll return the
  stored rows. Host failures surface as `REMOTE_AUTH_REJECTED`,
  `REMOTE_RATE_LIMITED`, `REMOTE_REPOSITORY_NOT_FOUND`, `REMOTE_UNREACHABLE`
  or `REMOTE_RESPONSE_INVALID`. Gitee commit-status support is best effort:
  any outcome that is not an explicit success is reported as `none`.

### Node side (`/api/v1/hub-links`, browser session)

Served by a member's own instance. It links one of the member's local projects
(their clone) to a hub project and relays explicit task actions; it never
writes to the working tree or runs project code.

All routes require the instance admin (`403 HUB_LINK_ADMIN_REQUIRED`
otherwise): linking makes the instance call an operator-chosen private
address. On a member's own machine the member is that admin. Replies from the
hub are schema-validated and unknown fields dropped before they are cached.

- `GET /` → `{ links }`. The stored node token is never returned.
- `POST /` `{ hubUrl, token, localProjectId }` → `201 { link }`. `hubUrl` is an
  origin; it must be HTTPS unless the host is loopback (an SSH port-forward to
  the hub). Private addresses are allowed for this endpoint only; cloud
  metadata hosts stay blocked. The hub project is discovered from the token
  via `GET /api/v1/hub/self` (`{ userId, projectId, tokenName, expiresAt }`).
  The token is stored AES-256-GCM encrypted. One link per local project.
- `DELETE /:linkId` → `{ removed }`.
- `POST /:linkId/sync` → `{ link, settings, tasks }`; refreshes the cached
  task list. A failure records its code in `link.lastError` and keeps the
  previous cache.
- `GET /:linkId/tasks` → `{ tasks }` from the cache. Each task adds `mine`,
  `localWorkItemId` and `suggestedBranch` (`fb/<short id>-<slug>`).
- `GET /:linkId/git` → `{ git: { branch, commit, dirty, pushed } }` read from
  the local clone with repository hooks disabled.
- `POST /:linkId/tasks/:taskId/claim`, `PATCH …/status` `{ status }` → relay
  to the hub with the freshly synced revision.
- `POST /:linkId/tasks/:taskId/submit` `{ prUrl?, checksStatus, checksSummary? }`
  → `{ task }`. Branch and commit always come from the clone. Refused with
  `LOCAL_HEAD_DETACHED`, `LOCAL_CHANGES_UNCOMMITTED`, `LOCAL_BRANCH_NOT_PUSHED`
  or `SUBMIT_FROM_DEFAULT_BRANCH`.
- `POST /:linkId/tasks/:taskId/local-task` → `201 { workItemId, suggestedBranch }`;
  creates (once) a private local work item mirroring the hub task.

Hub rule violations pass through with their hub code. Connectivity errors are
`HUB_UNREACHABLE`, `HUB_TOKEN_REJECTED`, `HUB_RESPONSE_INVALID`,
`HUB_URL_INVALID`, `HUB_URL_HTTPS_REQUIRED` and `HUB_URL_REJECTED`.
