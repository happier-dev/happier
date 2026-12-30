import { describe, expect, it } from 'vitest';
import {
  projectReviewCommentStructuralMutationV1,
  deriveReviewCommentStructuralMutationV1,
  applyReviewCommentPreparedSensitiveMutationV1,
  ReviewCommentStructuralMutationV1Schema,
  ReviewCommentPrepareMutationResponseV1Schema,
  ReviewCommentCommitMutationResponseV1Schema,
  reviewCommentTransitionTargetsV1,
  reviewCommentTransitionAllowedV1,
} from './mutation.js';
import { readReviewCommentSuggestionReasonV1 } from './v1.js';
import { splitReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1, openStoredReviewCommentV1 } from './content.js';
import { buildReviewTriageTransitionRequestV1 } from './triageTransition.js';
import { readReviewFindingDecisionV1 } from '../reviewTriageStatus.js';
import { admitAccountWritePolicy } from '../../crypto/accountScopedCipher.js';

const actor = { kind: 'user' as const, userId: 'user-1' };
const input = {
  projectId: 'project-1', clientMutationId: 'mutation-1', authorIntent: 'open',
  anchor: { kind: 'workspace', workspaceId: 'workspace-1' },
  snapshot: { kind: 'none', capturedAt: 1000 }, body: 'private body',
  metadata: { taxonomyIds: ['private taxonomy'] },
};
const runtime = { now: () => 1000, createId: (prefix: string) => `${prefix}-1` };

describe('canonical Review Comment structural mutations', () => {
  it.each([
    ['defer', 'single'], ['needs_refinement', 'single'],
    ['defer', 'bulk'], ['needs_refinement', 'bulk'],
  ] as const)('reopens ignored findings when %s is chosen through a %s transition', (decision, surface) => {
    const create = projectReviewCommentStructuralMutationV1('reviews.comments.create', input);
    const created = deriveReviewCommentStructuralMutationV1({ mutation: create, accountId: 'account-1', actor, current: [], runtime }).records[0]!.structural;
    const ignore = projectReviewCommentStructuralMutationV1('reviews.comments.transition',
      buildReviewTriageTransitionRequestV1({ comment: created, decision: 'reject', clientMutationId: 'ignore-first' }));
    const ignored = deriveReviewCommentStructuralMutationV1({ mutation: ignore, accountId: 'account-1', actor, current: [created], runtime }).records[0]!.structural;
    expect(readReviewFindingDecisionV1(ignored.reviewTriageStatus, ignored.state)).toBe('reject');
    const transition = buildReviewTriageTransitionRequestV1({ comment: ignored, decision, clientMutationId: 'choose-again' });
    const { commentId, expectedServerRevision, ...common } = transition;
    const mutation = surface === 'single'
      ? projectReviewCommentStructuralMutationV1('reviews.comments.transition', transition)
      : projectReviewCommentStructuralMutationV1('reviews.comments.bulkTransition', {
        ...common, commentIds: [commentId], expectedServerRevisions: { [commentId]: expectedServerRevision }, bulkActionId: 'choose-again',
      });
    const updated = deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'account-1', actor, current: [ignored], runtime }).records[0]!.structural;
    expect(updated).toMatchObject({ state: 'open', reviewTriageStatus: decision, serverRevision: 3 });
    expect(readReviewFindingDecisionV1(updated.reviewTriageStatus, updated.state)).toBe(decision === 'defer' ? 'defer' : 'undecided');
    expect(buildReviewTriageTransitionRequestV1({ comment: { ...updated, state: 'resolved' }, decision, clientMutationId: 'preserve-verified' }))
      .toMatchObject({ toState: 'resolved' });
  });

  it('names the missing Review instead of a stale revision when a Review comment is addressed by its folder', () => {
    const workspace = { machineId: 'machine-1', path: '/repo' };
    const create = projectReviewCommentStructuralMutationV1('reviews.comments.create', { ...input, projectId: undefined, reviewId: 'review-1', workspace });
    const current = deriveReviewCommentStructuralMutationV1({ mutation: create, accountId: 'account-1', actor, current: [], runtime }).records[0]!.structural;
    const resolve = (scope: object, expectedServerRevision: number) => () => deriveReviewCommentStructuralMutationV1({
      mutation: projectReviewCommentStructuralMutationV1('reviews.comments.transition', { ...scope, commentId: current.id,
        expectedServerRevision, expectedState: 'open', toState: 'resolved', reason: 'Fixed and tested', clientMutationId: 'resolve' }),
      accountId: 'account-1', actor, current: [current], runtime });
    // An Agent reads the message: re-reading the comment doesn't help when the scope is what is missing.
    expect(resolve({ workspace }, 1)).toThrow(expect.objectContaining({ code: 'review_comment_conflict', message: expect.stringContaining('reviewId') }));
    expect(resolve({ workspace, reviewId: 'review-1' }, 2)).toThrow(expect.objectContaining({ code: 'review_comment_conflict', message: expect.not.stringContaining('reviewId') }));
    expect(resolve({ workspace, reviewId: 'review-1' }, 1)().records[0]!.structural.state).toBe('resolved');
  });

  it('retains independent dispositions from two detached Runs of the same engine', () => {
    const create = projectReviewCommentStructuralMutationV1('reviews.comments.create', input);
    let current = deriveReviewCommentStructuralMutationV1({ mutation: create, accountId: 'account-1', actor, current: [], runtime }).records[0]!.structural;
    for (const runId of ['first-run', 'second-run']) {
      const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.setDisposition', {
        projectId: input.projectId, commentId: current.id, expectedServerRevision: current.serverRevision,
        disposition: 'working', clientMutationId: runId,
      });
      current = deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'account-1',
        actor: { kind: 'executionRun', agentId: 'coderabbit', runId }, current: [current], runtime }).records[0]!.structural;
    }
    expect(current.dispositions).toEqual({ 'executionRun:coderabbit:first-run': 'working', 'executionRun:coderabbit:second-run': 'working' });
  });

  it('derives offered transitions from the same graph that admits mutations', () => {
    const create = projectReviewCommentStructuralMutationV1('reviews.comments.create', { ...input, authorIntent: 'propose' });
    const first = deriveReviewCommentStructuralMutationV1({ mutation: create, accountId: 'account-1', actor, current: [], runtime }).records[0]!;
    expect(reviewCommentTransitionTargetsV1('proposed')).toEqual(['open', 'dismissed']);
    expect(reviewCommentTransitionTargetsV1('resolved')).toEqual(['open']);
    expect(reviewCommentTransitionTargetsV1('dismissed')).toEqual(['open']);
    for (const from of ['proposed', 'open', 'delegated', 'pending_review', 'resolved', 'dismissed'] as const) {
      for (const to of ['proposed', 'open', 'delegated', 'pending_review', 'resolved', 'dismissed'] as const) {
        const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.transition', {
          projectId: 'project-1', commentId: first.structural.id, expectedState: from, expectedServerRevision: 1,
          toState: to, reason: 'Reviewed evidence', clientMutationId: `${from}-${to}`,
        });
        const derive = () => deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'account-1', actor,
          current: [{ ...first.structural, state: from }], runtime });
        if (reviewCommentTransitionTargetsV1(from).includes(to)) {
          expect(derive().records[0]?.structural.state).toBe(to);
          expect(reviewCommentTransitionAllowedV1(from, to)).toBe(true);
        } else {
          expect(derive).toThrowError(expect.objectContaining({ code: 'review_comment_invalid_transition' }));
          expect(reviewCommentTransitionAllowedV1(from, to)).toBe(false);
        }
      }
    }
  });

  it('uses the canonical Review error codes in both prepared and committed failures', () => {
    const failed = [{ commentId: 'missing-comment', errorCode: 'review_comment_not_found', error: 'Missing comment' }];
    const prepared = { v: 1, receipt: 'receipt', request: { v: 1,
      mutation: projectReviewCommentStructuralMutationV1('reviews.comments.create', input),
      contentCommitment: 'a'.repeat(43) }, records: [], replayed: false, failed };
    const committed = { v: 1, comments: [], replayed: false, failed };
    expect(ReviewCommentPrepareMutationResponseV1Schema.safeParse(prepared).success).toBe(true);
    expect(ReviewCommentCommitMutationResponseV1Schema.safeParse(committed).success).toBe(true);
    const unknownFailure = [{ ...failed[0], errorCode: 'external_unknown_error' }];
    expect(ReviewCommentPrepareMutationResponseV1Schema.safeParse({ ...prepared, failed: unknownFailure }).success).toBe(false);
    expect(ReviewCommentCommitMutationResponseV1Schema.safeParse({ ...committed, failed: unknownFailure }).success).toBe(false);
  });

  it('admits no sensitive create fields and reconstructs the server-assigned record for sealing', () => {
    const finding = { id: 'f1', title: 'Private title', summary: 'private summary', category: 'security', severity: 'high', patch: 'private patch' };
    const createInput = { ...input, finding };
    const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.create', createInput);
    expect(JSON.stringify(mutation)).not.toContain('private');
    expect(ReviewCommentStructuralMutationV1Schema.safeParse({ ...mutation, input: { ...mutation.input, anchorIndex: { kind: 'file', filePath: 'private.ts' } } }).success).toBe(false);
    const { projectId: _project, ...withoutScope } = mutation.input;
    expect(ReviewCommentStructuralMutationV1Schema.safeParse({ ...mutation, input: withoutScope }).success).toBe(false);
    const prepared = deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'account-1', actor, current: [], runtime });
    const sensitive = applyReviewCommentPreparedSensitiveMutationV1({ mutation, input: createInput, prepared: prepared.records[0]!, previous: undefined });
    const stored = { v: 1 as const, structural: prepared.records[0]!.structural,
      sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ structural: prepared.records[0]!.structural, sensitive, mode: 'plain' }) };
    const opened = openStoredReviewCommentV1({ stored, mode: 'plain' });
    expect(opened.status).toBe('available');
    if (opened.status === 'available') {
      expect(opened.comment).toMatchObject({ id: 'review-comment-1', body: 'private body', finding, serverRevision: 1, author: actor });
      const redactInput = { projectId: input.projectId, commentId: opened.comment.id, expectedServerRevision: 1, clientMutationId: 'redact' };
      const redact = projectReviewCommentStructuralMutationV1('reviews.comments.redact', redactInput);
      const preparedRedact = deriveReviewCommentStructuralMutationV1({ mutation: redact, accountId: 'account-1', actor,
        current: [prepared.records[0]!.structural], runtime }).records[0]!;
      const redacted = applyReviewCommentPreparedSensitiveMutationV1({ mutation: redact, input: redactInput,
        prepared: preparedRedact, previous: opened.comment });
      expect(redacted.body).toBe('');
      expect(redacted.finding).toBeUndefined();
    }
  });

  it('reopens a sealed dismissal suggestion without dismissing the finding', () => {
    const scope = { projectId: input.projectId, reviewId: 'review-1' };
    const createInput = { ...input, ...scope, findingId: 'finding-1' };
    const create = projectReviewCommentStructuralMutationV1('reviews.comments.create', createInput);
    const created = deriveReviewCommentStructuralMutationV1({
      mutation: create, accountId: 'account-1', actor, current: [], runtime,
    }).records[0]!;
    const originalContent = applyReviewCommentPreparedSensitiveMutationV1({
      mutation: create, input: createInput, prepared: created,
    });
    const crypto = {
      mode: 'e2ee' as const,
      material: { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(7) },
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      randomBytes: (length: number) => new Uint8Array(length).fill(3),
    };
    const original = openStoredReviewCommentV1({ ...crypto, stored: { v: 1, structural: created.structural,
      sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...crypto, structural: created.structural, sensitive: originalContent }),
    } });
    expect(original).toMatchObject({ status: 'available', comment: { findingId: 'finding-1', state: 'open' } });
    if (original.status !== 'available') throw new Error('Review finding could not be opened');

    const verifier = { kind: 'workflow' as const, runId: 'workflow-1', executionRunId: 'verify-run-2' };
    const reason = 'The condition is ruled out by the caller.';
    const suggestionReason = { kind: 'duplicate', commentId: 'earlier-comment' } as const;
    const dispositionKey = 'workflow:workflow-1:executionRun:verify-run-2';
    const verdictInput = { ...scope, commentId: original.comment.id, expectedServerRevision: 1,
      disposition: 'suggest_ignore', reason, suggestionReason, clientMutationId: 'verifier-suggestion' };
    const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.setDisposition', verdictInput);
    const prepared = deriveReviewCommentStructuralMutationV1({
      mutation, accountId: 'account-1', actor: verifier, current: [created.structural], runtime,
    }).records[0]!;
    expect(JSON.stringify({ mutation, prepared })).not.toContain(reason);
    expect(JSON.stringify({ mutation, prepared })).not.toContain(suggestionReason.commentId);
    const sensitive = applyReviewCommentPreparedSensitiveMutationV1({
      mutation, input: verdictInput, prepared, previous: original.comment,
    });
    const stored = { v: 1 as const, structural: prepared.structural,
      sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...crypto, structural: prepared.structural, sensitive }),
    };

    const reopened = openStoredReviewCommentV1({ ...crypto, stored });
    expect(reopened).toMatchObject({ status: 'available', comment: {
      state: 'open', dispositions: { [dispositionKey]: 'suggest_ignore' },
      dispositionNotes: { [dispositionKey]: { reason, by: verifier, at: runtime.now() } },
    } });
    if (reopened.status !== 'available') throw new Error('Review finding with suggestion could not be reopened');
    expect(readReviewCommentSuggestionReasonV1(reopened.comment, dispositionKey)).toEqual(suggestionReason);
    expect(readReviewFindingDecisionV1(reopened.comment.reviewTriageStatus, reopened.comment.state)).toBe('undecided');
    const redactInput = { ...scope, commentId: reopened.comment.id, expectedServerRevision: 2, clientMutationId: 'redact-verdict' };
    const redact = projectReviewCommentStructuralMutationV1('reviews.comments.redact', redactInput);
    const redacted = deriveReviewCommentStructuralMutationV1({
      mutation: redact, accountId: 'account-1', actor, current: [prepared.structural], runtime,
    }).records[0]!;
    const redactedContent = applyReviewCommentPreparedSensitiveMutationV1({
      mutation: redact, input: redactInput, prepared: redacted, previous: reopened.comment,
    });
    const reopenedRedacted = openStoredReviewCommentV1({ ...crypto, stored: { v: 1, structural: redacted.structural,
      sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...crypto, structural: redacted.structural, sensitive: redactedContent }),
    } });
    expect(reopenedRedacted).toMatchObject({ status: 'available', comment: { flags: { redacted: true }, dispositions: {} } });
    expect(JSON.stringify(reopenedRedacted)).not.toContain(reason);
    expect(JSON.stringify(reopenedRedacted)).not.toContain(suggestionReason.commentId);
  });

  it('requires evidence or reason for delegated and pending-review state changes', () => {
    const create = projectReviewCommentStructuralMutationV1('reviews.comments.create', input);
    const first = deriveReviewCommentStructuralMutationV1({ mutation: create, accountId: 'account-1', actor, current: [], runtime }).records[0]!;
    for (const toState of ['delegated', 'pending_review']) {
      const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.transition', {
        projectId: 'project-1', commentId: first.structural.id, expectedState: 'open', expectedServerRevision: 1, toState, clientMutationId: `transition-${toState}`,
      });
      expect(() => deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'account-1', actor, current: [first.structural], runtime })).toThrow();
    }
  });

  it('does not turn an external runtime error into a Review bulk failure', () => {
    const create = projectReviewCommentStructuralMutationV1('reviews.comments.create', input);
    const first = deriveReviewCommentStructuralMutationV1({ mutation: create, accountId: 'account-1', actor, current: [], runtime }).records[0]!;
    const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.bulkTransition', {
      projectId: 'project-1', commentIds: [first.structural.id], expectedServerRevisions: { [first.structural.id]: 1 },
      expectedState: 'open', toState: 'dismissed', reason: 'No longer needed', clientMutationId: 'bulk-1', bulkActionId: 'bulk-action-1',
    });
    const externalError = Object.assign(new Error('ID source unavailable'), { code: 'EIO' });
    expect(() => deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'account-1', actor, current: [first.structural],
      runtime: { now: runtime.now, createId: () => { throw externalError; } },
    })).toThrow(externalError);
  });

  it('applies bulk triage decisions under the same CAS and history as a single decision', () => {
    const create = projectReviewCommentStructuralMutationV1('reviews.comments.create', input);
    const created = deriveReviewCommentStructuralMutationV1({ mutation: create, accountId: 'account-1', actor, current: [], runtime }).records[0]!.structural;
    const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.bulkTransition', {
      projectId: 'project-1', commentIds: [created.id, 'stale'], expectedServerRevisions: { [created.id]: 1, stale: 1 },
      expectedState: 'open', toState: 'open', reviewTriageStatus: 'defer', clientMutationId: 'bulk-defer', bulkActionId: 'bulk-action-1',
    });
    const result = deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'account-1', actor,
      current: [created, { ...created, id: 'stale', serverRevision: 2 }], runtime });
    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.structural).toMatchObject({ id: created.id, state: 'open', reviewTriageStatus: 'defer', serverRevision: 2,
      transitionHistory: [expect.anything(), expect.objectContaining({ reviewTriageStatus: 'defer', transitionedBy: actor, bulkActionId: 'bulk-action-1' })] });
    expect(result.failed).toMatchObject([{ commentId: 'stale', errorCode: 'review_comment_conflict' }]);
  });

  it('derives an edit from admitted currentness and preserves private history for its revised binding', () => {
    const create = projectReviewCommentStructuralMutationV1('reviews.comments.create', input);
    const first = deriveReviewCommentStructuralMutationV1({ mutation: create, accountId: 'account-1', actor, current: [], runtime }).records[0]!;
    const initialSensitive = applyReviewCommentPreparedSensitiveMutationV1({ mutation: create, input, prepared: first });
    const opened = openStoredReviewCommentV1({ stored: { v: 1, structural: first.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ structural: first.structural, sensitive: initialSensitive, mode: 'plain' }) }, mode: 'plain' });
    if (opened.status !== 'available') throw new Error('fixture unavailable');
    const editInput = { projectId: 'project-1', commentId: first.structural.id, expectedServerRevision: 1, expectedBodyVersion: 1, nextBody: 'private revision', reason: 'private rationale', clientMutationId: 'edit-1' };
    const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.edit', editInput);
    const edited = deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'account-1', actor, current: [first.structural], runtime }).records[0]!;
    const sensitive = applyReviewCommentPreparedSensitiveMutationV1({ mutation, input: editInput, prepared: edited, previous: opened.comment });
    expect(edited.structural).toMatchObject({ serverRevision: 2, bodyVersion: 2 });
    expect(sensitive.edits).toEqual([expect.objectContaining({ previousBody: 'private body', nextBody: 'private revision', reason: 'private rationale' })]);
    expect(() => sealReviewCommentSensitiveEnvelopeV1({ structural: edited.structural, sensitive, mode: 'plain' })).not.toThrow();
    expect(() => deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'account-1', actor, current: [{ ...first.structural, serverRevision: 2 }], runtime })).toThrow();
  });
});
