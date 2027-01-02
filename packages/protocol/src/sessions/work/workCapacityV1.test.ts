import { expect, it } from 'vitest';

import {
  forgetSessionWorkflowWorkCapacityV1,
  readSessionWorkCapacityV1,
  retainSessionWorkflowWorkCapacityApprovalV1,
} from './workCapacityV1.js';

it('retains every distinct approval on its Workflow loan until the loan is returned', () => {
  const capacity = { workCapacityV1: { v: 1, limit: 3, workflowShares: { first: 2, second: 1 } } };
  const initial = retainSessionWorkflowWorkCapacityApprovalV1(capacity, { runId: 'first', artifactId: 'first-ask' });
  const unrelated = retainSessionWorkflowWorkCapacityApprovalV1(initial, { runId: 'second', artifactId: 'unrelated-ask' });
  const repeated = retainSessionWorkflowWorkCapacityApprovalV1(unrelated, { runId: 'first', artifactId: 'second-ask' });

  expect(retainSessionWorkflowWorkCapacityApprovalV1(repeated, { runId: 'first', artifactId: 'first-ask' })).toBe(repeated);
  expect(readSessionWorkCapacityV1(repeated)?.workflowApprovalArtifactIds).toEqual({
    first: ['first-ask', 'second-ask'],
    second: ['unrelated-ask'],
  });
  const returned = forgetSessionWorkflowWorkCapacityV1(repeated, new Set(['first']));
  expect(readSessionWorkCapacityV1(returned)).toEqual({
    v: 1, limit: 3, workflowShares: { second: 1 }, workflowApprovalArtifactIds: { second: ['unrelated-ask'] },
  });
});
