import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { computeCanonicalDomainSeparatedHexDigest } from '../../crypto/canonicalDigest.js';
import type { ReviewCommentEvidenceV1, ReviewCommentFingerprintV1, ReviewCommentV1 } from './v1.js';
import type { ReviewDocumentSubjectV1 } from '../reviewKindsV1.js';
import { isSameReviewEngineV1, readReviewRoundRangeV1, readReviewRoundReviewerEngineV1, type ReviewArtifactBodyV1, type ReviewRoundBindingV1,
  type ReviewRoundEngineRosterV1 } from '../reviewArtifactV1.js';

export type ReviewFindingRoundContextV1 = Readonly<ReviewRoundBindingV1 &
  Pick<ReviewArtifactBodyV1['rounds'][number], 'state' | 'reviewerIds' | 'comparisonCapture'>>;
export type ReviewFindingRoundStatusV1 = 'new' | 'still_there' | 'looks_addressed' | 'not_rechecked' | 'unknown';

/** Appearance evidence never changes the person's independent finding decision. */
export function projectReviewFindingRoundStatusV1(
  comment: Pick<ReviewCommentV1, 'reviewId' | 'findingIdentity' | 'parentCommentId' | 'appearances'>,
  round: ReviewFindingRoundContextV1,
  /** Every round's roster: a slot another engine took over rechecks nothing of the one before it. */
  rounds?: readonly ReviewRoundEngineRosterV1[],
): ReviewFindingRoundStatusV1 | null {
  if (comment.reviewId !== round.reviewId || !comment.findingIdentity || comment.parentCommentId) return null;
  const appearances = comment.appearances ?? [];
  const earlier = appearances.filter(appearance => appearance.roundOrdinal < round.roundOrdinal);
  if (appearances.some(appearance => appearance.roundOrdinal === round.roundOrdinal)) return earlier.length ? 'still_there' : 'new';
  if (earlier.length === 0) return 'unknown';
  if (readReviewRoundRangeV1(round)) return 'not_rechecked';
  if (round.state !== 'completed' || round.reviewerIds.length === 0) return 'unknown';
  const rechecked = earlier.some(({ reviewerId, roundOrdinal }) => {
    if (!round.reviewerIds.includes(reviewerId)) return false;
    const reported = readReviewRoundReviewerEngineV1(rounds, roundOrdinal, reviewerId);
    const present = readReviewRoundReviewerEngineV1(rounds, round.roundOrdinal, reviewerId);
    return !reported || !present || isSameReviewEngineV1(reported, present);
  });
  return rechecked ? 'looks_addressed' : 'not_rechecked';
}

/** Why a round opened a finding again, and what marks its reviewer's new words among the finding's replies. */
export function reviewFindingFoundAgainReasonV1(roundOrdinal: number): string {
  return `Found again in round ${roundOrdinal}`;
}

export function reviewFindingFoundAgainEvidenceV1(roundOrdinal: number): ReviewCommentEvidenceV1 {
  return { kind: 'reasoning', message: reviewFindingFoundAgainReasonV1(roundOrdinal) };
}

/** The reason a found-again reply carries, whichever round wrote it. */
export function readReviewFindingFoundAgainReasonV1(reply: Pick<ReviewCommentV1, 'evidence'>): string | undefined {
  return reply.evidence?.flatMap(item => item.kind === 'reasoning' && /^Found again in round \d+$/u.test(item.message) ? [item.message] : [])[0];
}

/** Whether a reply is what a reviewer wrote when this round found the finding again in other words. */
export function isReviewFindingFoundAgainReplyV1(reply: Pick<ReviewCommentV1, 'author' | 'evidence'>, roundOrdinal: number): boolean {
  const message = reviewFindingFoundAgainReasonV1(roundOrdinal);
  return reply.author.kind !== 'user' && Boolean(reply.evidence?.some(item => item.kind === 'reasoning' && item.message === message));
}

export type ReviewCommentFindingScopeV1 = readonly ['review', string, string] | readonly [
  readonly ['workspace', string, string] | readonly ['project', string | undefined],
  string,
  string | null,
];

/** A bound Review owns identity; private findings keep their workspace/Session scope. */
export function reviewCommentFindingScopeV1(comment: Pick<ReviewCommentV1,
  'reviewId' | 'findingIdentity' | 'parentCommentId' | 'workspace' | 'projectId' | 'sessionId'>): ReviewCommentFindingScopeV1 | null {
  if (!comment.findingIdentity || comment.parentCommentId) return null;
  if (comment.reviewId) return ['review', comment.reviewId, comment.findingIdentity];
  return [comment.workspace ? ['workspace', comment.workspace.machineId, comment.workspace.path] : ['project', comment.projectId],
    comment.findingIdentity, comment.sessionId ?? null];
}

/**
 * A finding comment's own explanation once someone revised it (the reviewer answering a question, a person editing).
 * Its first version is the reviewer's finding written out, which the finding's own fields already say, so a reader
 * shows the finding then; an unreadable body says nothing either.
 */
export function readReviewFindingRevisedBodyV1(comment: Pick<ReviewCommentV1, 'body' | 'bodyVersion' | 'finding'>): string | undefined {
  if (!comment.finding || comment.bodyVersion <= 1) return undefined;
  const body = comment.body;
  if (typeof body === 'string') return body;
  return body.t === 'plain' && typeof body.v === 'string' ? body.v : undefined;
}

export const ReviewFindingIdentityV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[a-f0-9]{64}$/)));
export type ReviewFindingIdentityV1 = z.infer<typeof ReviewFindingIdentityV1Schema>;

/** Whitespace and casing are presentation; file bytes, location and engine are currentness. */
export function normalizeReviewFindingTextV1(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function createReviewFindingMessageHashV1(message: string): string {
  return computeCanonicalDomainSeparatedHexDigest('happier.reviewFindingMessage.v1', [normalizeReviewFindingTextV1(message)]);
}

export function normalizeReviewFindingPathV1(path: string | undefined): string {
  return (path ?? '').normalize('NFC').replace(/\\/gu, '/').replace(/^(?:\.\/)+/u, '');
}

/** A code finding keeps its identity as lines change. A Document finding belongs to its saved edition. */
export function createReviewFindingIdentityV1(input: Readonly<{ toolFindingKey: string } | {
  path?: string;
  title: string;
  fingerprint: ReviewCommentFingerprintV1;
  documentSubject?: ReviewDocumentSubjectV1;
}>): ReviewFindingIdentityV1 {
  if ('toolFindingKey' in input) {
    return computeCanonicalDomainSeparatedHexDigest('happier.reviewToolFindingIdentity.v1', [input.toolFindingKey]);
  }
  const { documentSubject } = input;
  return computeCanonicalDomainSeparatedHexDigest('happier.reviewFindingIdentity.v1', [
    normalizeReviewFindingPathV1(input.path),
    input.fingerprint.ruleId ?? normalizeReviewFindingTextV1(input.title),
    input.fingerprint.normalizedMessageHash,
    ...(documentSubject ? [documentSubject.kind, documentSubject.artifactId, String(documentSubject.bodyVersion)] : []),
  ]);
}
