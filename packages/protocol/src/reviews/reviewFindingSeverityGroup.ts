import type { ReviewFindingSeverity } from './reviewFindingClassification.js';

/** The three groups a reader decides by, most urgent first: a Review page's sections and a forge summary's lists. */
export const REVIEW_FINDING_SEVERITY_GROUPS = ['blockers', 'shouldFix', 'nits'] as const;
export type ReviewFindingSeverityGroup = (typeof REVIEW_FINDING_SEVERITY_GROUPS)[number];

/** Blockers and nits keep their own group; every severity between them is something to fix before shipping. */
export function reviewFindingSeverityGroup(severity: ReviewFindingSeverity): ReviewFindingSeverityGroup {
  return severity === 'blocker' ? 'blockers' : severity === 'nit' ? 'nits' : 'shouldFix';
}
