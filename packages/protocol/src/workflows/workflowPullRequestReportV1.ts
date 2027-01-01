import { isWorkflowNotSetUpCodeV1, WORKFLOW_TESTS_FAILED } from './workflowOperationErrorCodeV1.js';
import type { WorkflowInvocationPathV1 } from './workflowInvocationPathV1.js';
import {
  projectWorkflowLoopItemDisplayLabelV1,
  readWorkflowTestOutcomeV1,
  type WorkflowProgressEnvelopeV1,
  type WorkflowTestOutcomeV1,
} from './workflowProgressV1.js';
import {
  isWorkflowBrowserSizeItemBindingV1,
  readWorkflowBrowserSizeItemV1,
  WORKFLOW_BROWSER_SIZE_INPUT_V1,
} from './workflowReviewCaptureV1.js';
import type { WorkflowRunStateV1 } from './workflowRunStateV1.js';
import type { WorkflowSkippedReasonV1 } from './workflowSkippedReasonV1.js';
import { workflowBlockReferenceLabel } from './workflowStepLabel.js';
import { readWorkflowPullRequestPolicyV1, walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from './workflowV1.js';

type TestAttempt = Parameters<typeof readWorkflowTestOutcomeV1>[0][number];
type TestFact = Readonly<{ testId: string; title?: string; row?: number; rowLabel?: string; outcome: WorkflowTestOutcomeV1; setupReason?: string;
  /** The attempt this outcome comes from. */
  recordId?: string }>;
/** What the report reads of a Run's record, from the computer that ran it or from the Run's kept history. */
export type WorkflowPullRequestRecordV1 = Readonly<{
  recordId: string;
  logicalInvocationRecordId?: string;
  blockId: string;
  blockKind?: WorkflowProgressEnvelopeV1['blockKind'];
  path: Readonly<{ scope: WorkflowInvocationPathV1['scope'] }>;
  lifecycle: TestAttempt['index']['lifecycle'];
  reason?: string;
}>;
type ReportOutcome = 'passed' | 'failed' | 'not_set_up' | 'no_matching_tests' | 'cancelled' | 'interrupted' | 'skipped';
type ReportTests = readonly (Pick<TestFact, 'testId' | 'title' | 'row' | 'rowLabel'> & Readonly<{
  attempts: readonly (TestAttempt & Readonly<{ recordId?: string }>)[] }>)[];

export type WorkflowPullRequestReportV1 = Readonly<{
  /** The suite's or test's own name. */
  name: string;
  purpose: NonNullable<WorkflowDefinitionV1['purpose']>;
  outcome: ReportOutcome;
  setupReason?: string;
  description: string;
  status: 'success' | 'failure' | 'error' | null;
  comment: 'upsert' | 'update_only' | null;
  changedFilesIncomplete: boolean;
  link: string;
  tests: readonly TestFact[];
}>;

const terminalStatus = {
  passed: 'success', failed: 'failure', not_set_up: 'error',
  cancelled: 'error', interrupted: 'error', skipped: 'error',
} as const satisfies Record<Exclude<ReportOutcome, 'no_matching_tests'>, WorkflowPullRequestReportV1['status']>;

/** GitHub refuses a longer status description. */
const STATUS_DESCRIPTION_MAX_LENGTH = 140;

/** Only causes a colleague on the pull request can use; any other code leaves the state to speak for itself. */
const setupCauses: Readonly<Record<string, string>> = {
  browser_request_unanswered: 'The app asked for something that wasn’t prepared.',
  browser_request_rules_unsupported: 'The prepared answers couldn’t be used.',
  test_inbox_service_missing: 'No test mailbox is connected.',
  test_inbox_service_unavailable: 'The test mailbox couldn’t be reached.',
};

export function collectWorkflowPullRequestTests(records: readonly WorkflowPullRequestRecordV1[],
  definition: Parameters<typeof workflowDefinitionInvocationBlocksV1>[0]): ReportTests {
  const blocks = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
    .map(block => [block.id, block]));
  const tests = new Map<string, ReportTests[number] & { attempts: ReportTests[number]['attempts'][number][] }>();
  for (const record of records) {
    if (record.blockKind !== 'workflow' || record.path.scope.some(marker => marker.kind === 'workflow')) continue;
    const key = record.logicalInvocationRecordId ?? JSON.stringify([record.blockId, record.path.scope]);
    const block = blocks.get(record.blockId);
    const title = block && workflowBlockReferenceLabel(block);
    const iteration = [...record.path.scope].reverse().find(marker => marker.kind === 'iteration');
    const loop = iteration && blocks.get(iteration.blockId);
    // The innermost iteration owns the item binding. Comments may be public, so only name a bound browser size.
    const items = loop?.kind === 'loop' && loop.repetition.kind === 'items' ? loop.repetition.items : undefined;
    const size = iteration && items?.kind === 'literal' && Array.isArray(items.value) &&
      block?.kind === 'workflow' && isWorkflowBrowserSizeItemBindingV1(block.input[WORKFLOW_BROWSER_SIZE_INPUT_V1])
      ? readWorkflowBrowserSizeItemV1(items.value[iteration.index]) : undefined;
    const rowLabel = size && projectWorkflowLoopItemDisplayLabelV1(size.name);
    const test = tests.get(key) ?? { testId: record.blockId, ...(title === undefined ? {} : { title }),
      ...(iteration === undefined ? {} : { row: iteration.index }),
      ...(rowLabel === undefined ? {} : { rowLabel }), attempts: [] };
    tests.set(key, test);
    test.attempts.push({ recordId: record.recordId, index: { lifecycle: record.lifecycle },
      progress: { reason: record.reason ? { code: record.reason } : undefined } });
  }
  return [...tests.values()];
}

export function projectWorkflowPullRequestReport(input: Readonly<
  {
    state: WorkflowRunStateV1 | 'paused' | 'waiting_for_review';
    reason?: string;
    skippedReason?: WorkflowSkippedReasonV1;
    name: string;
    purpose: WorkflowPullRequestReportV1['purpose'];
    policy?: WorkflowDefinitionV1['pullRequests'];
    changedFilesIncomplete: boolean;
    /** The pull request may still say that this Run is running. */
    pendingPosted: boolean;
    link: string;
    tests: ReportTests;
  }
>): WorkflowPullRequestReportV1 | null {
  const { name, purpose, state, reason, skippedReason, policy, changedFilesIncomplete, pendingPosted, link } = input;
  const setupReason = state === 'cancelled' ? 'cancelled' : isWorkflowNotSetUpCodeV1(reason) ? reason : undefined;
  const outcome = state === 'succeeded' ? 'passed'
    : state === 'skipped' && skippedReason === 'no_matching_tests' ? 'no_matching_tests'
      : state === 'failed' && setupReason ? 'not_set_up'
        : state === 'failed' && reason === WORKFLOW_TESTS_FAILED ? 'failed'
          : state === 'cancelled' ? 'cancelled'
            : state === 'skipped' || state === 'interrupted' ? state
              : state === 'failed' || state === 'outcome_uncertain' ? 'not_set_up' : null;
  if (!outcome) return null;

  const { status: postsStatus, comment: commentPolicy } = readWorkflowPullRequestPolicyV1(policy);
  const comment = commentPolicy === 'off' ? null
    : commentPolicy === 'always' || outcome === 'failed' || outcome === 'not_set_up' || outcome === 'cancelled' ? 'upsert'
      : outcome === 'passed' ? 'update_only' : null;
  const tests = input.tests.flatMap(({ attempts, ...test }): TestFact[] => {
    const outcome = readWorkflowTestOutcomeV1(attempts);
    if (!outcome) return [];
    const current = attempts.filter(attempt => attempt.index.lifecycle !== 'superseded');
    const recordId = current[0]?.recordId;
    const setupReason = outcome === 'not_set_up'
      ? current.map(attempt => attempt.progress.reason?.code).find(isWorkflowNotSetUpCodeV1)
      : undefined;
    return [{ ...test, outcome, ...(setupReason ? { setupReason } : {}), ...(recordId ? { recordId } : {}) }];
  });
  const safeReason = outcome === 'not_set_up' ? setupReason ?? (state === 'outcome_uncertain' ? 'outcome_uncertain' : 'run_failed')
    : outcome === 'cancelled' ? setupReason
      : outcome === 'skipped' ? skippedReason ?? 'skipped'
        : outcome === 'interrupted' ? 'run_interrupted' : undefined;
  const facts: ReportFacts = { name, purpose, outcome, ...(safeReason ? { setupReason: safeReason } : {}), tests };
  // Nothing was checked: no passing claim, and no "Running" left behind.
  const status = outcome === 'no_matching_tests' ? pendingPosted ? 'error' : null : terminalStatus[outcome];
  return { ...facts, description: describeForStatus(facts),
    status: postsStatus ? status : null, comment, changedFilesIncomplete, link };
}

type ReportFacts = Pick<WorkflowPullRequestReportV1, 'name' | 'purpose' | 'outcome' | 'setupReason' | 'tests'>;

/** What happened, in the words of the Run page's headline; the name stands before it. */
function describeResult({ purpose, outcome, setupReason, tests }: ReportFacts): string {
  // A test left out of this Run is no part of "1 of 4".
  const ran = tests.filter(test => test.outcome !== 'skipped');
  const counted = (wanted: WorkflowTestOutcomeV1, verb: string) => {
    const count = ran.filter(test => test.outcome === wanted).length;
    return count === 0 || purpose === 'test' ? null : `${count} of ${ran.length} ${verb}`;
  };
  switch (outcome) {
    case 'passed': {
      const passed = ran.filter(test => test.outcome === 'passed' || test.outcome === 'flaky').length;
      return passed === 0 || purpose === 'test' ? 'passed'
        : passed < ran.length ? `${passed} of ${ran.length} passed` : passed === 1 ? '1 test passed' : `all ${passed} tests passed`;
    }
    case 'failed': return counted('failed', 'failed') ?? (purpose === 'suite' ? 'tests failed' : 'failed');
    case 'not_set_up':
      if (setupReason === 'run_failed' || setupReason === 'outcome_uncertain') return 'didn’t finish';
      return counted('not_set_up', 'couldn’t be set up')
        ?? (purpose === 'suite' ? 'couldn’t be set up, so no test ran' : 'couldn’t be set up');
    case 'no_matching_tests': return 'no tests matched the changed files';
    case 'cancelled': return 'stopped before it finished';
    case 'interrupted': return 'didn’t finish';
    case 'skipped': return setupReason === 'unchanged' ? 'not run, because nothing had changed' : 'not run';
  }
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function describeForStatus(facts: ReportFacts): string {
  const result = `: ${describeResult(facts)}`;
  const name = oneLine(facts.name);
  const room = STATUS_DESCRIPTION_MAX_LENGTH - result.length;
  return (name.length <= room ? name : `${name.slice(0, room - 1).trimEnd()}…`) + result;
}

/** A name as plain text: GitHub formats nothing in it, notifies nobody and links nothing. */
function plainMarkdown(text: string): string {
  return oneLine(text)
    .replace(/[\\`*_{}[\]()<>#+\-.!|~&]/g, '\\$&')
    // An invisible break after what starts a mention, a reference or an address.
    .replace(/@|#|:(?=\/)|\bwww|\bgh(?=\\-\d)/gi, '$&&#8203;');
}

const attention = ['failed', 'not_set_up', 'not_run', 'flaky'] as const satisfies readonly WorkflowTestOutcomeV1[];
const testWords = {
  failed: 'failed', not_set_up: 'couldn’t be set up', not_run: 'not run', flaky: 'passed on a second try',
} satisfies Record<(typeof attention)[number], string>;

const testTitle = (test: Pick<TestFact, 'testId' | 'title' | 'row' | 'rowLabel'>) =>
  plainMarkdown(test.title ?? test.testId)
    + (test.rowLabel !== undefined ? `, ${plainMarkdown(test.rowLabel)}` : test.row === undefined ? '' : `, row ${test.row + 1}`);

/** The tests whose picture the suite lets the pull request show. A test's own Run is that test. */
export function listWorkflowPullRequestPictures(report: WorkflowPullRequestReportV1, policy: WorkflowDefinitionV1['pullRequests']):
readonly Readonly<{ title: string; recordId?: string }>[] {
  const { pictures } = readWorkflowPullRequestPolicyV1(policy);
  if (pictures === 'none' || !report.comment) return [];
  if (report.purpose === 'test') return pictures === 'all' || report.outcome === 'failed' ? [{ title: plainMarkdown(report.name) }] : [];
  return report.tests.flatMap(test => test.recordId && (pictures === 'all' || test.outcome === 'failed')
    ? [{ title: testTitle(test), recordId: test.recordId }] : []);
}

export function renderWorkflowPullRequestComment(report: WorkflowPullRequestReportV1): string {
  const cause = (reason?: string) => reason && Object.hasOwn(setupCauses, reason) ? setupCauses[reason] : undefined;
  const count = (outcome: WorkflowTestOutcomeV1) => report.tests.filter(test => test.outcome === outcome).length;
  const lines = attention.flatMap(outcome => report.tests.filter(test => test.outcome === outcome).map(test => {
    const why = cause(test.setupReason);
    return `- ${testTitle(test)}: ${testWords[outcome]}${why ? `. ${why}` : ''}`;
  }));
  const quiet = [count('passed') > 0 ? `${count('passed')} passed` : null, count('skipped') > 0 ? `${count('skipped')} skipped` : null]
    .filter(part => part !== null).join(', ');
  const why = lines.length === 0 ? cause(report.setupReason) : undefined;
  return [
    `**${plainMarkdown(report.name)}: ${describeResult(report)}**`,
    ...(why ? [why] : []),
    ...(lines.length > 0 ? [lines.join('\n')] : []),
    // With nothing else to name, the first line has said how many passed.
    ...(quiet && (lines.length > 0 || count('skipped') > 0) ? [quiet] : []),
    ...(report.changedFilesIncomplete ? ['All tests ran, because the changed files weren’t fully known.'] : []),
    `[Open in Happier](<${report.link}>)`,
  ].join('\n\n');
}
