import type { ReviewCommentPublicationEntryV1 } from '@happier-dev/plugin-sdk/reviews';

export type TriageReviewPublicationHeadLineSpanV1 = Readonly<{
  startLine: number;
  lineCount: number;
}>;

export type TriageReviewPublicationHeadAnchorV1 = Readonly<{
  path: string;
  startLine: number;
  endLine: number;
}>;

/** A captured base can differ, but a head coordinate belongs to just one commit. */
export function readTriageReviewPublicationHeadAnchorV1(
  entry: ReviewCommentPublicationEntryV1,
  headRevision: string | null,
): TriageReviewPublicationHeadAnchorV1 | null {
  const { anchor, snapshot } = entry;
  if (anchor.kind !== 'line' && anchor.kind !== 'range') return null;
  if (snapshot.kind !== 'text' || snapshot.diffContext === undefined || headRevision === null
    || (anchor.side ?? snapshot.diffContext.side) !== 'after'
    || snapshot.diffContext.headSha !== headRevision
    || (snapshot.commitSha !== undefined && snapshot.commitSha !== headRevision)) return null;
  return {
    path: anchor.filePath,
    startLine: anchor.kind === 'line' ? anchor.line : anchor.startLine,
    endLine: anchor.kind === 'line' ? anchor.line : anchor.endLine,
  };
}

/** The provider's confirmed file spans are ordered by head line. Every line must be covered. */
export function isTriageReviewPublicationHeadAnchorCoveredV1(
  anchor: TriageReviewPublicationHeadAnchorV1,
  spans: readonly TriageReviewPublicationHeadLineSpanV1[],
): boolean {
  let firstMissingLine = anchor.startLine;
  for (const { startLine, lineCount } of spans) {
    if (startLine > firstMissingLine) return false;
    firstMissingLine = Math.max(firstMissingLine, startLine + lineCount);
    if (firstMissingLine > anchor.endLine) return true;
  }
  return false;
}
