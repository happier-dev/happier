import { describe, expect, it } from 'vitest';
import {
  materializeWorkflowAcceptedSnapshotV1,
  readWorkflowAcceptedAgentStartLeavesV1,
} from './materializeWorkflowAcceptedSnapshotV1.js';

const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
const context = {
  source: { kind: 'inline' as const },
  inputs: {},
  machineId: 'machine-1',
  executionTarget: { kind: 'session' as const },
  workspaceTarget: { project: { machineId: 'machine-1', directory: '/project', checkoutRootPath: '/project' } },
  origin: { kind: 'direct' as const },
  authorization: { principal: { kind: 'host' as const } },
};

describe('materializeWorkflowAcceptedSnapshotV1 W78 cost contracts', () => {
  it('checks target availability across independent workflow leaves concurrently while preserving earliest block refusal order', async () => {
    const blocks = Array.from({ length: 6 }, (_, i) => ({
      kind: 'step' as const,
      id: `step-${i}`,
      document: { text: `Step ${i}`, references: [], attachments: [] },
    }));
    const definition = { version: 1 as const, defaults: { agentTarget }, blocks };

    let inFlight = 0;
    let maxInFlight = 0;
    const result = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context,
      admission: { kind: 'user' },
      effects: {
        resolveTargetAvailability: async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 15));
          inFlight -= 1;
          return true;
        },
      },
    });
    expect(result.ok).toBe(true);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);

    // Deterministic first-failure precedence: step-1 fails slower than step-3, must still report step-1.
    const failureResult = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context,
      admission: { kind: 'user' },
      effects: {
        resolveTargetAvailability: async (leaf) => {
          if (leaf.blockId === 'step-1') {
            await new Promise((resolve) => setTimeout(resolve, 25));
            return false;
          }
          if (leaf.blockId === 'step-3') {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return false;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
          return true;
        },
      },
    });
    expect(failureResult).toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'step-1' } });
  });

  it('indexes authored leaves linearly in readWorkflowAcceptedAgentStartLeavesV1 instead of quadratic AST scans', async () => {
    const leafCount = 120;
    const blocks = Array.from({ length: leafCount }, (_, i) => ({
      kind: 'step' as const,
      id: `step-${i}`,
      document: { text: `Step ${i}`, references: [], attachments: [] },
    }));
    const definition = { version: 1 as const, defaults: { agentTarget }, blocks };
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context,
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true },
    });
    expect(materialized.ok).toBe(true);
    if (!materialized.ok) return;

    let blockReads = 0;
    const proxiedBlocks = new Proxy(materialized.snapshot.authoredDefinition.blocks, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) blockReads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const leaves = await readWorkflowAcceptedAgentStartLeavesV1({
      ...materialized.snapshot,
      authoredDefinition: { ...materialized.snapshot.authoredDefinition, blocks: proxiedBlocks },
    });
    expect(leaves).toHaveLength(leafCount);
    expect(blockReads).toBeLessThanOrEqual(leafCount * 4);
  });
});
