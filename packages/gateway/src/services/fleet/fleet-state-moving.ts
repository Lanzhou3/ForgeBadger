import { createFleetTools } from '../agent/tools/fleet.js';
import { createFleetTaskTools } from '../agent/tools/fleet-task-tool.js';
import { createFleetDispatchTools } from '../agent/tools/fleet-dispatch-tool.js';
import { createFleetIntegrateTools } from '../agent/tools/fleet-integrate-tool.js';
import { createFleetReviewTools } from '../agent/tools/fleet-review-tool.js';
import { createFleetSandboxTools } from '../agent/tools/fleet-sandbox-tool.js';
import type { AgentTool } from '../agent/tool-registry.js';

/**
 * Which tools count as board progress for the no-progress guard.
 *
 * The guard used to compare `tool_name` against a hard-coded list inside the
 * worker. The fleet tool rename (0166) showed how silently that rots: rename a
 * tool and the guard stops firing without any error. The names now come from
 * each tool's own `stateMoving` declaration, so the declaration travels with the
 * tool. A test pins the expected set, so renaming still fails loudly.
 *
 * Composed from the tool factories (pure: no db, no clock) and cached once.
 */
const FACTORIES: ReadonlyArray<() => AgentTool[]> = [
  createFleetTaskTools, createFleetDispatchTools, createFleetIntegrateTools,
  createFleetReviewTools, createFleetSandboxTools, createFleetTools
];

let cached: ReadonlySet<string> | undefined;

export function stateMovingToolNames(): ReadonlySet<string> {
  if (cached) return cached;
  const names = new Set<string>();
  for (const factory of FACTORIES) for (const tool of factory()) if (tool.stateMoving === true) names.add(tool.name);
  cached = names;
  return names;
}

/** `?, ?, …` for an `IN (…)` clause. */
export function sqlPlaceholders(size: number): string {
  return Array.from({ length: size }, () => '?').join(',');
}