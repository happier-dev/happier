import { describe, expect, it } from 'vitest';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import {
  resolveWorkflowCanvasNodeList,
  resolveWorkflowCanvasSlot,
} from './workflowCanvasSlots';
import { projectWorkflowFlow } from './workflowFlowProjection';

const wait = (id: string) => ({
  kind: 'wait' as const,
  id,
  document: { text: id, references: [], attachments: [] },
});
const definition = createWorkflowDefinitionFixture({
  blocks: [
    wait('fetch'),
    { kind: 'group', id: 'group', body: [wait('draft')] },
    {
      kind: 'parallel',
      id: 'fork',
      failurePolicy: 'fail_stop',
      branches: [
        { id: 'notes', blocks: [wait('notes-step')] },
        { id: 'ci', blocks: [wait('ci-step')] },
      ],
    },
    {
      kind: 'if',
      id: 'risky',
      when: { kind: 'exists', value: { kind: 'literal', value: true } },
      then: [wait('ask')],
      otherwise: [],
    },
    wait('post'),
  ],
});
const projection = projectWorkflowFlow(definition);

describe('canvas slots', () => {
  it('places a connection after the block above it, before the block below it, or into its empty container', () => {
    const slot = (parentNodeId: string | null, index: number) =>
      resolveWorkflowCanvasSlot({ ...definition, name: 'Canvas slots' }, projection, {
        parentNodeId,
        index,
        count: 0,
      });
    expect(slot(null, 0)).toEqual({ list: { kind: 'root' }, index: 0 });
    expect(slot(null, 1)).toEqual({ list: { kind: 'root' }, index: 1 });
    expect(slot(null, 5)).toEqual({ list: { kind: 'root' }, index: 5 });
    expect(slot('group', 1)).toEqual({
      list: { kind: 'groupBody', groupId: 'group' },
      index: 1,
    });
    expect(slot('fork#notes', 0)).toEqual({
      list: { kind: 'parallelBranch', parallelId: 'fork', branchId: 'notes' },
      index: 0,
    });
    expect(slot('fork#ci', 1)).toEqual({
      list: { kind: 'parallelBranch', parallelId: 'fork', branchId: 'ci' },
      index: 1,
    });
    expect(slot('risky#then', 0)).toEqual({
      list: { kind: 'ifThen', ifId: 'risky' },
      index: 0,
    });
    // A child workflow's or an unknown container's connection is not this draft's to fill.
    expect(slot('missing', 0)).toBeNull();
  });

  it('offers lists only on containers this draft owns', () => {
    const listOf = (nodeId: string) =>
      resolveWorkflowCanvasNodeList(
        projection,
        projection.nodesById.get(nodeId)!,
      );
    expect(listOf('group')).toEqual({ kind: 'groupBody', groupId: 'group' });
    expect(listOf('fork#ci')).toEqual({
      kind: 'parallelBranch',
      parallelId: 'fork',
      branchId: 'ci',
    });
    expect(listOf('fork')).toBeNull();
    expect(listOf('risky')).toBeNull();
    expect(listOf('fetch')).toBeNull();
  });
});
