import { createHash } from 'node:crypto';
import type { Database } from '../../db/types.js';
import { FleetInbox, wakeFleet } from './fleet-inbox.js';
import { FleetStore, type FleetRow, type FleetTaskDraft } from './fleet-store.js';

export interface FleetHandoff {
  /** Fleet title when the project has no fleet yet. */
  title?: string | undefined;
  tasks?: ReadonlyArray<Omit<FleetTaskDraft, 'createdBy'>> | undefined;
  /** Owner text for the flagship (plan context, constraints, acceptance criteria). */
  message?: string | undefined;
}

/**
 * Hand owner-confirmed work to the project's fleet: the fleet is created on
 * first use (personal git project), tasks land on its board as owner tasks,
 * and the flagship is woken. Runs inside the caller's transaction; a paused
 * fleet keeps the work until the owner resumes it.
 */
export function handToFleet(db: Database, userId: string, projectId: string, handoff: FleetHandoff): FleetRow {
  const store = new FleetStore(db, userId);
  const fleet = store.getFleetByProject(projectId) ?? store.createFleet({ projectId, title: handoff.title });
  const inbox = new FleetInbox(db, userId);
  for (const draft of handoff.tasks ?? []) {
    const task = store.addTask(fleet.id, { ...draft, createdBy: 'owner' });
    inbox.enqueue(fleet.id, { kind: 'task_added', dedupeKey: `task:${task.id}`, taskId: task.id });
  }
  if (handoff.message) {
    const digest = createHash('sha256').update(handoff.message).digest('hex').slice(0, 32);
    inbox.enqueue(fleet.id, { kind: 'owner_message', dedupeKey: `handoff:${digest}:${Date.now()}`, payload: { text: handoff.message } });
  }
  wakeFleet(db, userId, fleet.id);
  return store.getFleet(fleet.id)!;
}
