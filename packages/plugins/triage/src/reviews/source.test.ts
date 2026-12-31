import { describe, expect, it } from 'vitest';
import {
  REVIEW_TRIAGE_SOURCE_V1,
  reviewTriageLocalRefV1,
} from '@happier-dev/triage-protocol/v1';
import { getReviewV1, readOneReviewAttentionV1 } from './source.js';

type Facts = Readonly<{
  needsYou: boolean;
  requestedVerdict: boolean;
  pendingDecisions: boolean;
  continuationRequested?: boolean;
}>;

// Host Actions are the transport boundary; the real source projects the Review owner's facts.
function context(facts: Facts, bundled = false) {
  return {
    signal: new AbortController().signal,
    services: {
      actions: {
        execute: async (id: string, input: { reviewIds?: string[] }) => {
          if (id === 'reviews.list') {
            expect(input.reviewIds).toEqual(['review-a']);
            return { items: [{ reviewId: 'review-a', subjectKind: 'pull_request', counts: { total: 0, needsDecision: 0 },
              needsYou: { ...facts, reviewId: 'review-a', reason: 'review_needs_you', canSubmitVerdict: true } }], cursor: null };
          }
          if (id === 'artifact.list') {
            if (bundled) throw new Error('Review title fetched twice');
            return {
              items: [
                {
                  artifactId: 'review-a',
                  ownerAccountId: 'owner',
                  header: { title: 'Fix settings modal remount' },
                },
              ],
            };
          }
          return {
            ...(bundled ? { reviewHeader: { title: 'Fix settings modal remount' } } : {}),
            review: {
              reviewId: 'review-a',
              createdAt: 1,
              updatedAt: 2,
              subjectKind: 'pull_request',
              counts: { total: 0, needsDecision: 0 },
            },
            human: {
              needsYou: {
                reviewId: 'review-a',
                roundOrdinal: 1,
                reason: 'review_needs_you',
                canSubmitVerdict: true,
                ...facts,
              },
            },
          };
        },
      },
    },
  } as unknown as Parameters<typeof getReviewV1>[1];
}
const read = (facts: Facts) =>
  getReviewV1(
    { v: 1, localRef: reviewTriageLocalRefV1('review-a') } as Parameters<
      typeof getReviewV1
    >[0],
    context(facts),
  );

describe('Review observation', () => {
  it('uses the bundled header for detail and the exact list for attention', async () => {
    const single = context({ needsYou: true, requestedVerdict: true, pendingDecisions: false }, true);
    await expect(getReviewV1({ v: 1, localRef: reviewTriageLocalRefV1('review-a') } as Parameters<typeof getReviewV1>[0], single))
      .resolves.toMatchObject({ kind: 'present', snapshot: { title: 'Fix settings modal remount' } });
    await expect(readOneReviewAttentionV1('review-a', context({ needsYou: true, requestedVerdict: true, pendingDecisions: false }))).resolves.toMatchObject({ title: 'Fix settings modal remount' });
  });
  it('names the Review by its subject and place, never its raw id', async () => {
    const result = await read({
      needsYou: true,
      requestedVerdict: true,
      pendingDecisions: false,
    });
    if (result.kind !== 'present') throw new Error('expected a present Review');
    expect(result.snapshot.title).toBe('Fix settings modal remount');
    expect(result.locator.displayPath).not.toContain('review-a');
    expect(result.locator.routingToken).toBe('review-a');
    expect(REVIEW_TRIAGE_SOURCE_V1.localId).toBe('reviews');
  });

  it('says a requested verdict the way every requested review is said, from the same Review fact', async () => {
    const result = await read({
      needsYou: true,
      requestedVerdict: true,
      pendingDecisions: true,
    });
    if (result.kind !== 'present') throw new Error('expected a present Review');
    expect(result.viewer.involvement).toEqual(['reviewRequested']);
    expect(result.viewer.sourceAttention).toBeUndefined();
  });

  it('says a pending decision without a request as a decision', async () => {
    const result = await read({
      needsYou: true,
      requestedVerdict: false,
      pendingDecisions: true,
    });
    if (result.kind !== 'present') throw new Error('expected a present Review');
    expect(result.viewer.involvement).toEqual([]);
    expect(result.viewer.sourceAttention).toMatchObject({
      level: 'required',
      reasonLabel: 'Needs your decision',
    });
  });

  it('keeps a Review somebody gave the reader open in the Inbox', async () => {
    const given = await readOneReviewAttentionV1('review-a', context({ needsYou: true, requestedVerdict: false, pendingDecisions: false, continuationRequested: true }));
    expect(given).toMatchObject({ resolved: false, noticeActivity: { verdictOwed: false } });
    expect(given?.noticeActivity).not.toHaveProperty('result');
  });

  it('keeps a settled Review quiet', async () => {
    const result = await read({
      needsYou: false,
      requestedVerdict: false,
      pendingDecisions: false,
    });
    if (result.kind !== 'present') throw new Error('expected a present Review');
    expect(result.viewer).toMatchObject({
      involvement: [],
      sourceAttention: { level: 'none' },
    });
  });
});
