import { describe, expect, it } from 'vitest';

import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readWorkflowActionFieldRequests } from './workflowActionFieldRequests';
import { findWorkflowActionSpec } from './workflowActionCatalog';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';

function reviewStep(
  input: WorkflowActionLeafV1['input'],
): WorkflowActionLeafV1 {
  return {
    kind: 'action',
    id: 'review',
    actionId: 'review.start',
    input,
  } as WorkflowActionLeafV1;
}

function requestedPaths(
  input: WorkflowActionLeafV1['input'],
): readonly string[] {
  const spec = findWorkflowActionSpec('review.start', undefined, {
    authored: true,
  });
  expect(spec).not.toBeNull();
  return readWorkflowActionFieldRequests({ blocks: [reviewStep(input)] }, [
    spec!,
  ]).requests.map(({ field }) => field.path);
}

describe('readWorkflowActionFieldRequests', () => {
  it('derives fields for the saved Action without opening unrelated Action schemas', () => {
    const unrelated = getActionSpec('teams.archive');
    const deferred = Object.getOwnPropertyDescriptor(unrelated, 'inputHints')?.get;
    expect(deferred).toBeTypeOf('function');

    const { hasActionBlocks, requests } = readWorkflowActionFieldRequests({ blocks: [reviewStep({})] });

    expect(hasActionBlocks).toBe(true);
    expect(requests.map(({ field }) => field.path)).toContain('changeType');
    expect(Object.getOwnPropertyDescriptor(unrelated, 'inputHints')?.get).toBe(deferred);
  });

  it('does not ask a repository Review step which changes to review', () => {
    expect(
      requestedPaths({ scope: { kind: 'literal', value: 'repository' } }),
    ).not.toContain('changeType');
  });

  it('asks a changes Review step which changes to review', () => {
    expect(requestedPaths({})).toContain('changeType');
    expect(
      requestedPaths({ scope: { kind: 'literal', value: 'changes' } }),
    ).toContain('changeType');
  });
});
