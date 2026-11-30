import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createPlatformTools } from '../src/services/agent/tools/index.js';
import { createAgentToolRegistry } from '../src/services/agent/tool-registry.js';
import { sqlPlaceholders, stateMovingToolNames } from '../src/services/fleet/fleet-state-moving.js';

/**
 * No-progress guard metadata (docs/2026-11-30-fleet-hardening-plan.md Phase 2).
 *
 * The guard used to compare `tool_name` against a list of strings inside the
 * worker. `0166` renamed every fleet tool, which would have silently disabled
 * the guard. These tests fail loudly when the declaration and the tools drift.
 */

const EXPECTED = [
  'fleet_add_tasks', 'fleet_dispatch_task', 'fleet_hold_task', 'fleet_integrate_task',
  'fleet_review_task', 'fleet_run_checks', 'fleet_update_task'
];

describe('state-moving tool metadata', () => {
  it('derives exactly the tools that move fleet task state', () => {
    assert.deepEqual([...stateMovingToolNames()].sort(), EXPECTED);
  });

  it('keeps every declared name registrable, so the metadata cannot point at a ghost', () => {
    const registry = createAgentToolRegistry(createPlatformTools());
    for (const name of stateMovingToolNames()) {
      const tool = registry.tools.get(name);
      assert.ok(tool, `${name} is declared state-moving but not registered`);
      assert.equal(tool!.stateMoving, true, name);
    }
    // The reverse direction: no other tool may claim to move board state silently.
    const other = [...registry.tools.values()].filter(tool => tool.stateMoving === true).map(tool => tool.name).sort();
    assert.deepEqual(other, EXPECTED);
  });

  it('builds a placeholder list that matches the bound names', () => {
    assert.equal(sqlPlaceholders(3), '?,?,?');
    assert.equal(sqlPlaceholders(1), '?');
    assert.equal(sqlPlaceholders(0), '');
  });
});