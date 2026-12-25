import type { ReviewEarlierFindingV1 } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';

/** Both prepared-round readers show the same list: a Workflow's reviewers and a single reviewer's next round. */
export function describeEarlierReviewFindings(findings: readonly ReviewEarlierFindingV1[]): string[] {
  return findings.length === 0 ? [] : [
    'Earlier findings of this review, as id: title (place). They may be fixed by now, so check the code yourself. When a finding you report is the same problem as one of these, set its earlierFindingId to that id:',
    ...findings.map(({ id, title, filePath, startLine }) =>
      `- ${id}: ${title}${filePath ? ` (${filePath}${startLine ? `:${startLine}` : ''})` : ''}`),
  ];
}
