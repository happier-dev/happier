import { expect, it } from 'vitest';

import { describeApprovalActionFields } from './actionApprovalPresentation.js';
import { getActionSpec } from './actionSpecs.js';
import type { ActionId } from './actionIds.js';

const change = { expectedState: 'open', toState: 'resolved', reason: 'The regression test passes.', clientMutationId: 'change-1' };

it.each<readonly [ActionId, Record<string, unknown>, readonly string[]]>([
  ['reviews.comments.transition', { ...change, commentId: 'comment-1', expectedServerRevision: 1 }, ['comment-1']],
  ['reviews.comments.reply', { parentCommentId: 'comment-1', expectedParentServerRevision: 1, body: 'Done.', clientMutationId: 'reply-1' }, ['comment-1']],
  ['reviews.comments.bulkTransition', { ...change, commentIds: ['comment-1', 'comment-2'],
    expectedServerRevisions: { 'comment-1': 1, 'comment-2': 1 } }, ['comment-1', 'comment-2']],
])('names every comment %s is about and keeps retry and concurrency checks out of the readable request', (actionId, input, comments) => {
  const actionArgs = getActionSpec(actionId).inputSchema.parse({ workspace: { machineId: 'machine-1', path: '/repo' }, ...input });
  const { rows, unrepresentable } = describeApprovalActionFields({ actionId, actionArgs });
  expect(unrepresentable).toBeNull();
  const readable = rows.filter(row => row.kind === 'value' && !row.technical);
  expect(readable.flatMap(row => row.kind !== 'value' ? [] : [row.reference, ...(row.entries ?? []).map(entry => entry.reference)])
    .filter(reference => reference?.kind === 'reviewComment')).toEqual(comments.map(id => ({ kind: 'reviewComment', id })));
  const paths = new Set(readable.map(row => row.path));
  for (const check of ['clientMutationId', 'expectedServerRevisions', 'expectedState']) expect(paths).not.toContain(check);
});
