import { describe, expect, it, vi } from 'vitest';
import type { WorkflowAcceptedSnapshotV1 } from './workflowDefinitionV1.js';
import type { WorkflowDefinitionV1, WorkflowStep } from './workflowV1.js';
import { prepareWorkflowRunStartV1, resolveWorkflowContextInputsV1 } from './workflowStartPreparationV1.js';
import { readWorkflowInvocationMembersV1 } from './workflowInvocationMembersV1.js';
import { sameWorkflowDefinitionAuthoringContentV1, sameWorkflowResultFieldOrderV1 } from './workflowAuthoringEqualityV1.js';
import { projectWorkflowResultFields } from './workflowResultFieldsV1.js';

function makeStep(id: string): WorkflowStep {
  return {
    id,
    kind: 'step',
    title: `Step ${id}`,
    prompt: `Run ${id}`,
  };
}

describe('W10-A protocol workflow O(N) cost contracts', () => {
  it('prepareWorkflowRunStartV1 applies all materialized leaf execution targets in a single O(B) pass', () => {
    const N = 80;
    let idReads = 0;
    const rawSteps = Array.from({ length: N }, (_, i) => makeStep(`step-${i}`));
    const trackedBlocks = rawSteps.map(step =>
      new Proxy(step, {
        get(target, prop, receiver) {
          if (prop === 'id') idReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      }),
    );

    const definition: WorkflowDefinitionV1 = {
      schemaVersion: 1,
      defaults: {},
      inputs: [],
      blocks: trackedBlocks,
    };

    const acceptedContext = {
      schemaVersion: 1,
      inputs: {},
      workspaceTarget: { project: { kind: 'machine', machineId: 'm1', path: '/repo' } },
      executionTarget: { kind: 'current_session' },
      materializedLeaves: rawSteps.map(step => ({
        sourceKey: '$root',
        blockId: step.id,
        kind: 'step',
        executionTarget: { kind: 'fresh_session' },
      })),
    } as unknown as WorkflowAcceptedSnapshotV1;

    const prepared = prepareWorkflowRunStartV1({ definition, acceptedContext });

    expect(prepared.definition.blocks).toHaveLength(N);
    for (const block of prepared.definition.blocks) {
      expect(block.kind).toBe('step');
      if (block.kind === 'step') {
        expect(block.execution?.executionTarget?.kind).toBe('fresh_session');
      }
    }
    // Before fix: O(L * B) = 80 * 80 = 6,400+ id reads. After fix: O(B) = <= 2 * N.
    expect(idReads).toBeLessThanOrEqual(N * 2);
  });

  it('resolveWorkflowContextInputsV1 checks uniqueItems in O(N) instead of O(N^2) deep compares', async () => {
    const N = 120;
    let fieldReads = 0;
    const items = Array.from({ length: N }, (_, i) => ({
      kind: 'session',
      session: new Proxy({ serverId: 'home', sessionId: `s-${i}` }, {
        get(target, prop, receiver) {
          if (prop === 'sessionId') fieldReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      }),
    }));

    const definition: Pick<WorkflowDefinitionV1, 'inputs'> = {
      inputs: [
        {
          name: 'participants',
          valueType: 'json',
          multiple: true,
          uniqueItems: true,
          inputType: { hostType: 'agentParticipant' },
        },
      ],
    };

    const resolved = await resolveWorkflowContextInputsV1({
      definition,
      inputs: { participants: items as unknown as [] },
    });
    expect(Array.isArray(resolved.participants)).toBe(true);
    // Before fix: O(N^2) deep comparisons across all pairs. After fix: O(N) canonical Set.
    expect(fieldReads).toBeLessThanOrEqual(N * 12);

    // Still rejects duplicate objects regardless of key ordering.
    await expect(
      resolveWorkflowContextInputsV1({
        definition,
        inputs: {
          participants: [
            { kind: 'session', session: { serverId: 'home', sessionId: 'dup' } },
            { session: { sessionId: 'dup', serverId: 'home' }, kind: 'session' },
          ],
        },
      }),
    ).rejects.toThrow(/invalid_input/);
  });

  it('readWorkflowInvocationMembersV1 calls indexOf exactly once per row (no O(M log M) re-indexing in sort)', async () => {
    const M = 64;
    type Row = { id: string; parentRecordId: string; memberOrdinal: string; attempt: string };
    const rows: Row[] = [];
    for (let i = M - 1; i >= 0; i--) {
      rows.push({ id: `child-${i}-a0`, parentRecordId: 'root', memberOrdinal: String(i), attempt: '0' });
      if (i % 8 === 0) {
        rows.push({ id: `child-${i}-a1`, parentRecordId: 'root', memberOrdinal: String(i), attempt: '1' });
      }
    }

    const indexOf = vi.fn((row: Row) => row);
    const result = await readWorkflowInvocationMembersV1({
      parentRecordIds: ['root'],
      readChildren: async () => rows,
      readPreviousParents: async () => new Map([['root', undefined]]),
      indexOf,
    });

    const ordered = result.get('root')!;
    expect(ordered).toHaveLength(M);
    expect(ordered[0]!.id).toBe('child-0-a1');
    expect(ordered[M - 1]!.id).toBe(`child-${M - 1}-a0`);
    // Before fix: ~700+ indexOf calls during sort & attempt comparison. After fix: exact 1 per row.
    expect(indexOf).toHaveBeenCalledTimes(rows.length);
  });

  it('sameWorkflowDefinitionAuthoringContentV1 short-circuits on identical references without walking blocks', () => {
    let blockAccesses = 0;
    const rawBlocks = Array.from({ length: 40 }, (_, i) => makeStep(`s-${i}`));
    const blocksProxy = new Proxy(rawBlocks, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) blockAccesses += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const def: WorkflowDefinitionV1 = {
      schemaVersion: 1,
      defaults: {},
      inputs: [],
      blocks: blocksProxy,
    };

    expect(sameWorkflowDefinitionAuthoringContentV1(def, def)).toBe(true);
    expect(sameWorkflowResultFieldOrderV1(blocksProxy, blocksProxy)).toBe(true);
    // Before fix: walks blocksProxy 4 times (160 element accesses). After fix: 0.
    expect(blockAccesses).toBe(0);
  });

  it('projectWorkflowResultFields checks required membership in O(1) via Set instead of O(P * R) includes()', () => {
    const P = 60;
    const properties: Record<string, { type: 'string' }> = {};
    const rawRequired: string[] = [];
    for (let i = 0; i < P; i++) {
      const name = `field_${i}`;
      properties[name] = { type: 'string' };
      rawRequired.push(name);
    }

    let requiredElementReads = 0;
    const trackedRequired = new Proxy(rawRequired, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) requiredElementReads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });

    const projected = projectWorkflowResultFields({
      kind: 'json',
      schema: {
        type: 'object',
        properties,
        required: trackedRequired,
        additionalProperties: false,
      },
    });

    expect(projected.kind).toBe('fields');
    if (projected.kind === 'fields') {
      expect(projected.fields).toHaveLength(P);
      expect(projected.fields.every(f => f.required)).toBe(true);
    }
    // Before fix: O(P^2) ~1,950+ reads of trackedRequired elements. After fix: <= 2 * P (120).
    expect(requiredElementReads).toBeLessThanOrEqual(P * 2);
  });
});
