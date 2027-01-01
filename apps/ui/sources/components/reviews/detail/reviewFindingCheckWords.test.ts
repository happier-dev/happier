import { afterEach, describe, expect, it } from 'vitest';

import { standardCleanup } from '@/dev/testkit';

import { presentReviewFindingCheck, reviewFindingChecksFact } from './reviewFindingCheckWords';
import type { ReviewDetailFindingCheck } from './reviewRoundFindingChecks';

afterEach(standardCleanup);

const reviewer = (displayName: string) => ({ kind: 'reviewer' as const, reviewerId: displayName, displayName });
const recorded: ReviewDetailFindingCheck = { kind: 'tried', by: reviewer('Codex'), evidence: { kind: 'tryIt', moment: null,
  ref: { reviewId: 'r', roundOrdinal: 1, reviewerId: 'Codex', scenarioId: 's', stepId: 'a', targetId: 'desktop', occurrence: 1, attempt: 1 },
  step: { scenarioId: 's', stepId: 'a', targetId: 'desktop', occurrence: 1, attempt: 1, title: 'Ordered a vase', verdict: 'failed', verification: 'checked', actions: [], moments: [] } } };
const reported = (name: string): ReviewDetailFindingCheck => ({ kind: 'tried', by: reviewer(name), at: 1,
  evidence: { kind: 'test', testResultRef: 'check', status: 'failed', summary: 'Renamed the filter', expected: 'Six', observed: 'All' } });
const read: ReviewDetailFindingCheck = { kind: 'read', by: { kind: 'workflow', runId: 'w' }, at: 1 };
const none = new Map<string, { name: string | null }>();
const fact = (counts: { tried: number; reported: number; read: number } | undefined, ...checks: ReviewDetailFindingCheck[]) =>
  reviewFindingChecksFact({ byFindingId: new Map(checks.map((check, index) => [String(index), check])), counts }, none);

describe('what was really tried', () => {
  it('says only what is known, and keeps a reviewer’s own report apart from a recorded try', () => {
    expect(fact({ tried: 2, reported: 0, read: 1 }, recorded, recorded, read)).toBe('2 really tried, 1 only read');
    expect(fact({ tried: 1, reported: 1, read: 0 }, recorded, reported('Codex'))).toBe('1 really tried, Codex says it tried 1 more');
    expect(fact({ tried: 0, reported: 2, read: 0 }, reported('Codex'), reported('Codex'))).toBe('Codex says it tried 2');
    expect(fact({ tried: 1, reported: 2, read: 0 }, recorded, reported('Codex'), reported('Claude'))).toBe('1 really tried, 2 more tried, by the reviewers’ own word');
    expect(fact(undefined, recorded)).toBeNull();
  });

  it('never calls a reported test really tried', () => {
    expect(presentReviewFindingCheck(recorded, none, null)).toMatchObject({ word: 'Really tried' });
    expect(presentReviewFindingCheck(reported('Codex'), none, null)).toMatchObject({ word: 'Codex says it tried this', lead: 'Codex says it ran a test' });
    expect(presentReviewFindingCheck(read, none, null)).toMatchObject({ word: 'Only read', lead: 'Read the code, didn’t run it' });
    expect(presentReviewFindingCheck(recorded, none, null)).toMatchObject({ picture: null });
    expect(presentReviewFindingCheck({ kind: 'unknown' }, none, null)).toBeNull();
  });

  it('shows the picture kept with the reviewer’s Session, and none that only its computer has', () => {
    const pictured = (storage: 'session' | 'daemon'): ReviewDetailFindingCheck => ({ kind: 'tried', by: reviewer('Codex'), at: 1,
      evidence: { kind: 'test', testResultRef: 'check', status: 'failed', summary: 'Renamed the filter', expected: 'Six', observed: 'All',
        picture: { mediaId: 'capture', mediaKind: 'image', width: 800, height: 600, sizeBytes: 37,
          file: { sessionId: 'reviewer-session', storage, path: 'media/capture.png', sha256: 'a'.repeat(64), mimeType: 'image/png' } } } });
    expect(presentReviewFindingCheck(pictured('session'), none, 'home-b')).toMatchObject({ picture: { width: 800, height: 600,
      source: { source: { kind: 'session', sessionId: 'reviewer-session', serverId: 'home-b', filePath: 'media/capture.png' } } } });
    expect(presentReviewFindingCheck(pictured('daemon'), none, 'home-b')).toMatchObject({ picture: null });
  });
});
