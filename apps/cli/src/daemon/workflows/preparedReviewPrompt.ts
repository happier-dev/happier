import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { ReviewPreparedRoundV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import { renderDiscussionContextBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';

import { describeEarlierReviewFindings } from '../../agent/reviews/prompt/earlierReviewFindings';

type ReviewFile = ScmComparison['inventory']['files'][number];

const promptBytes = (text: string) => Buffer.byteLength(
  renderDiscussionContextBlockV1([{ kind: 'host_reference_metadata', text }]), 'utf8');

function describeFile(file: ReviewFile): string {
  const lines = file.linesAdded === undefined || file.linesRemoved === undefined ? '' : `, +${file.linesAdded} -${file.linesRemoved}`;
  return `- ${file.path} (${file.changeKind}${file.previousPath ? ` from ${file.previousPath}` : ''}${lines})`;
}

/**
 * What a reviewer reads instead of the prepared round's stored record: the change itself, without
 * forge routing and host bookkeeping. Changes that don't fit the input are named, never cut in half.
 */
export function describePreparedReviewForPrompt(value: unknown, reservedBytes = 0): string | null {
  const prepared = ReviewPreparedRoundV1Schema.safeParse(value);
  if (!prepared.success || !prepared.data.comparison) return null;
  const { comparison, reviewRound, scmReviewScope, earlierFindings = [] } = prepared.data;
  const { before, after } = comparison.endpoints;
  const files = comparison.inventory.files;
  const selected = scmReviewScope?.selectedPaths ?? [];
  const inScope = new Set(selected.length ? selected : files.map(file => file.path));
  const indexed = new Set(files.map(file => file.path));
  const context = files.filter(file => !inScope.has(file.path));
  const head = [
    `Review ${reviewRound.reviewId}, round ${reviewRound.roundOrdinal}`,
    ...(comparison.pullRequest?.title ? [`Pull request: ${comparison.pullRequest.title}`] : []),
    ...(comparison.pullRequest?.url ? [`Address: ${comparison.pullRequest.url}`] : []),
    `Repository folder: ${comparison.repository.rootPath}`,
    `Before revision: ${before ?? 'not recorded'}`,
    `After revision: ${after ?? 'not recorded'}`,
    '',
    'Files to review:',
    ...files.filter(file => inScope.has(file.path)).map(describeFile),
    ...selected.filter(path => !indexed.has(path)).map(path => `- ${path}`),
    ...(context.length ? ['', 'Other changed files, for context only:', ...context.map(describeFile)] : []),
    ...(comparison.inventory.reasons.length ? ['', ...comparison.inventory.reasons] : []),
    ...(earlierFindings.length ? ['', ...describeEarlierReviewFindings(earlierFindings)] : []),
  ].join('\n');
  let remaining = MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES - reservedBytes - promptBytes(head);
  const changes: string[] = [];
  const omitted = selected.filter(path => !indexed.has(path));
  for (const file of files) {
    if (!inScope.has(file.path)) continue;
    const diff = file.evidence.unifiedDiff;
    const section = diff ? `Changes in ${file.path}:\n${diff}` : null;
    const bytes = section ? promptBytes(section) : 0;
    // The names of what is left out need room too.
    if (section && bytes + promptBytes(file.path) <= remaining) {
      changes.push(section);
      remaining -= bytes;
    } else omitted.push(file.path);
  }
  return [head, ...changes,
    ...(omitted.length ? [`Changes not shown here: ${omitted.join(', ')}. Read them by comparing the before and after revisions in the repository folder. If you can't, say so and return a partial review.`] : []),
  ].join('\n\n');
}
