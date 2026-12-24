import type { ReviewCommentPublicationEntryV1 } from '@happier-dev/plugin-sdk/reviews';
import { parseUnifiedDiffHunks } from '@happier-dev/plugin-sdk/scm';

export type TriageReviewPublicationHeadLineSpanV1 = Readonly<{
  startLine: number;
  lineCount: number;
}>;

/** Projects safe head coordinates while the caller owns patch completeness. */
export function projectTriageReviewPublicationHeadLineSpanV1(
  startLine: number,
  lineCount: number,
): TriageReviewPublicationHeadLineSpanV1 | null {
  return startLine > 0 && lineCount > 0
    && Number.isSafeInteger(startLine) && Number.isSafeInteger(lineCount)
    && Number.isSafeInteger(startLine + lineCount)
    ? { startLine, lineCount }
    : null;
}

/** Reads publication spans from a textual patch after the provider has admitted the comparison and file. */
export function projectTriageReviewPublicationHeadLineSpansV1(
  patch: string,
): readonly TriageReviewPublicationHeadLineSpanV1[] {
  const spans: TriageReviewPublicationHeadLineSpanV1[] = [];
  for (const hunk of parseUnifiedDiffHunks(patch)) {
    const span = projectTriageReviewPublicationHeadLineSpanV1(hunk.newStart, hunk.newLines);
    if (span === null) continue;
    let oldCount = 0;
    let newCount = 0;
    for (const line of hunk.lines) {
      if (line.kind !== 'add') oldCount += 1;
      if (line.kind !== 'remove') newCount += 1;
    }
    if (oldCount === hunk.oldLines && newCount === hunk.newLines) spans.push(span);
  }
  return spans;
}

export type TriageReviewPublicationHeadAnchorV1 = Readonly<{
  path: string;
  startLine: number;
  endLine: number;
}>;

/** A captured base can differ, but a head coordinate belongs to just one commit. */
export function readTriageReviewPublicationHeadAnchorV1(
  entry: Pick<ReviewCommentPublicationEntryV1, 'anchor' | 'snapshot'>,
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

/** Where one comment can go on a pull request, before a service adds what only it can read. */
export type TriageReviewPublicationPlacementV1 =
  /** Captured on this very comparison, so its line is there. */
  | Readonly<{ kind: 'exact' }>
  /** Captured against another base: the service must still show the line. */
  | Readonly<{ kind: 'head'; anchor: TriageReviewPublicationHeadAnchorV1 }>
  /** No line of this comparison. It is still published, naming its file and line. */
  | Readonly<{ kind: 'none' }>;

/** The one placement rule for every service. `linesOnly` is a service that takes neither line ranges nor whole files. */
export function readTriageReviewPublicationPlacementV1(
  entry: Pick<ReviewCommentPublicationEntryV1, 'anchor' | 'snapshot'>,
  revisions: Readonly<{ baseRevision: string | null; headRevision: string | null }>,
  linesOnly = false,
): TriageReviewPublicationPlacementV1 {
  const { anchor, snapshot } = entry;
  if (anchor.kind !== 'line' && (linesOnly || (anchor.kind !== 'range' && anchor.kind !== 'file'))) return { kind: 'none' };
  if (snapshot.kind !== 'text' || snapshot.diffContext === undefined) return { kind: 'none' };
  const { baseSha, headSha } = snapshot.diffContext;
  if (baseSha === revisions.baseRevision && headSha === revisions.headRevision
    && (snapshot.commitSha === undefined || snapshot.commitSha === headSha)) return { kind: 'exact' };
  const head = readTriageReviewPublicationHeadAnchorV1(entry, revisions.headRevision);
  return head === null ? { kind: 'none' } : { kind: 'head', anchor: head };
}

/** What a comment without a line posts: its own words under the file and line they are about. */
export function buildTriageReviewPublicationUnplacedBodyV1(
  entry: Pick<ReviewCommentPublicationEntryV1, 'anchor' | 'body' | 'snapshot'>,
  headRevision: string | null,
): string {
  const { anchor, snapshot } = entry;
  if (!('filePath' in anchor)) return entry.body;
  const lines = anchor.kind === 'line' ? `:${anchor.line}`
    : anchor.kind !== 'range' ? ''
      : anchor.startLine === anchor.endLine ? `:${anchor.startLine}` : `:${anchor.startLine}-${anchor.endLine}`;
  const diff = snapshot.kind === 'text' ? snapshot.diffContext : undefined;
  const commit = diff?.headSha ?? (snapshot.kind === 'text' ? snapshot.commitSha : undefined);
  const about = lines !== '' && 'side' in anchor && (anchor.side ?? diff?.side) === 'before' ? ' (before the change)'
    : commit !== undefined && commit !== headRevision ? ` (at ${commit.slice(0, 7)})` : '';
  return `**\`${anchor.filePath.replaceAll('`', '')}${lines}\`${about}**\n\n${entry.body}`;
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
