import { describe, expect, it } from 'vitest';

import { ReviewNewRoundInputV1Schema, resolveReviewRunContinuityV1 } from './reviewRoundActionsV1.js';

describe('native Review round continuity', () => {
  it('lets a Try it round request failed expectations without admitting conflicting scopes', () => {
    const input = { runId: 'original-workflow', continuedReviewId: 'review', tryItScope: 'failed_only' };
    expect(ReviewNewRoundInputV1Schema.safeParse(input)).toMatchObject({ success: true, data: input });
    expect(ReviewNewRoundInputV1Schema.safeParse({ ...input, scope: 'new_commits' }).success).toBe(false);
    expect(ReviewNewRoundInputV1Schema.safeParse({ ...input, reviewerIds: ['tester'] }).success).toBe(false);
  });
  it('continues a reviewer the host can resume and starts it fresh without recovery evidence', () => {
    const run = { status: 'succeeded', retentionPolicy: 'resumable',
      lifecycle: { v: 1, state: 'recoverable_with_input' } } as const;
    expect(resolveReviewRunContinuityV1(run, { kind: 'new_round' }))
      .toEqual({ ok: true, continuity: 'continues' });
    expect(resolveReviewRunContinuityV1({ ...run, lifecycle: undefined }, { kind: 'new_round' }))
      .toEqual({ ok: true, continuity: 'fresh' });
    expect(resolveReviewRunContinuityV1({ ...run, lifecycle: undefined }, { kind: 'follow_up' }))
      .toMatchObject({ ok: false, errorCode: 'review_follow_up_resume_unavailable' });
  });

  it('starts an ended reviewer fresh in a new round and refuses it a follow-up question', () => {
    const run = { status: 'failed', retentionPolicy: 'resumable',
      lifecycle: { v: 1, state: 'unavailable' } } as const;
    expect(resolveReviewRunContinuityV1(run, { kind: 'new_round' }))
      .toEqual({ ok: true, continuity: 'fresh' });
    expect(resolveReviewRunContinuityV1(run, { kind: 'follow_up' }))
      .toMatchObject({ ok: false, errorCode: 'review_follow_up_ended' });
  });

  it('continues a stopped reviewer with a saved conversation only for a new round', () => {
    const run = { status: 'cancelled', retentionPolicy: 'resumable',
      lifecycle: { v: 1, state: 'recoverable_with_input' } } as const;
    expect(resolveReviewRunContinuityV1(run, { kind: 'new_round' }))
      .toEqual({ ok: true, continuity: 'continues' });
    expect(resolveReviewRunContinuityV1(run, { kind: 'follow_up' }))
      .toMatchObject({ ok: false, errorCode: 'review_follow_up_ended' });
    expect(resolveReviewRunContinuityV1({ ...run, lifecycle: { v: 1, state: 'unavailable' } }, { kind: 'new_round' }))
      .toEqual({ ok: true, continuity: 'fresh' });
  });

  it('retries prepared finite work after cancellation and keeps an explicit fresh round available', () => {
    const run = { status: 'cancelled', retentionPolicy: 'resumable', reviewSavedWorkAvailable: true,
      lifecycle: { v: 1, state: 'unavailable' } } as const;
    expect(resolveReviewRunContinuityV1(run, { kind: 'new_round' }))
      .toEqual({ ok: true, continuity: 'continues', savedWork: true });
    expect(resolveReviewRunContinuityV1(run, { kind: 'new_round', fresh: true }))
      .toEqual({ ok: true, continuity: 'fresh' });
    expect(resolveReviewRunContinuityV1(run, { kind: 'follow_up' }))
      .toMatchObject({ ok: false, errorCode: 'review_follow_up_ended' });
  });

  it('starts ephemeral reviewers fresh while preserving the retained follow-up requirement', () => {
    const run = { status: 'succeeded', retentionPolicy: 'ephemeral',
      lifecycle: { v: 1, state: 'unavailable' } } as const;
    expect(resolveReviewRunContinuityV1(run, { kind: 'new_round' }))
      .toEqual({ ok: true, continuity: 'fresh' });
    expect(resolveReviewRunContinuityV1(run, { kind: 'follow_up' }))
      .toMatchObject({ ok: false, errorCode: 'review_follow_up_not_resumable' });
  });
});
