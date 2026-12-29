import {
  isWorkflowNotSetUpCodeV1,
  readWorkflowTestOutcomeV1,
  WORKFLOW_TESTS_FAILED,
  type WorkflowTestOutcomeV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { workflowInvocationKey, type WorkflowCoordinatorInvocation, type WorkflowCoordinatorResult } from './coordinator';

type TestAttempt = Parameters<typeof readWorkflowTestOutcomeV1>[0][number];
type TestFact = Readonly<{ testId: string; outcome: WorkflowTestOutcomeV1; setupReason?: string }>;
type ReportOutcome = 'passed' | 'failed' | 'not_set_up' | 'no_matching_tests' | 'cancelled' | 'interrupted' | 'skipped';
type ReportTests = readonly Readonly<{ testId: string; attempts: readonly TestAttempt[] }>[];

type PullRequestReport = Readonly<{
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

const terminal = {
  passed: { status: 'success', caption: 'Passed' },
  failed: { status: 'failure', caption: 'Failed' },
  not_set_up: { status: 'error', caption: 'Not set up' },
  no_matching_tests: { status: 'success', caption: 'No matching tests' },
  cancelled: { status: 'error', caption: 'Cancelled' },
  interrupted: { status: 'error', caption: 'Interrupted' },
  skipped: { status: 'error', caption: 'Skipped' },
} as const;

const testCaption = {
  passed: terminal.passed.caption,
  failed: terminal.failed.caption,
  not_set_up: terminal.not_set_up.caption,
  flaky: 'Flaky',
  skipped: 'Skipped',
  not_run: 'Not run',
} satisfies Record<WorkflowTestOutcomeV1, string>;

export function collectWorkflowPullRequestTests(records: readonly WorkflowCoordinatorInvocation[]): ReportTests {
  const tests = new Map<string, { testId: string; attempts: TestAttempt[] }>();
  for (const record of records) {
    if (record.blockKind !== 'workflow' || record.path.scope.some(marker => marker.kind === 'workflow')) continue;
    const key = record.logicalInvocationRecordId ?? workflowInvocationKey({
      runId: record.runId, blockId: record.blockId, scope: record.path.scope, attempt: 0,
    });
    const test = tests.get(key) ?? { testId: record.blockId, attempts: [] };
    tests.set(key, test);
    test.attempts.push({ index: { lifecycle: record.lifecycle },
      progress: { reason: record.reason ? { code: record.reason } : undefined } });
  }
  return [...tests.values()];
}

export function projectWorkflowPullRequestReport(input: Readonly<
  Pick<WorkflowCoordinatorResult, 'state' | 'reason' | 'skippedReason'> & {
    purpose: PullRequestReport['purpose'];
    policy?: WorkflowDefinitionV1['pullRequests'];
    changedFilesIncomplete: boolean;
    link: string;
    tests: ReportTests;
  }
>): PullRequestReport | null {
  const { purpose, state, reason, skippedReason, policy, changedFilesIncomplete, link } = input;
  const setupReason = state === 'cancelled' ? 'cancelled' : isWorkflowNotSetUpCodeV1(reason) ? reason : undefined;
  const outcome = state === 'succeeded' ? 'passed'
    : state === 'skipped' && skippedReason === 'no_matching_tests' ? 'no_matching_tests'
      : state === 'failed' && setupReason ? 'not_set_up'
        : state === 'failed' && reason === WORKFLOW_TESTS_FAILED ? 'failed'
          : state === 'cancelled' ? 'cancelled'
            : state === 'skipped' || state === 'interrupted' ? state
              : state === 'failed' || state === 'outcome_uncertain' ? 'not_set_up' : null;
  if (!outcome) return null;

  const commentPolicy = policy?.comment ?? 'on_failure';
  const comment = commentPolicy === 'off' ? null
    : commentPolicy === 'always' || outcome === 'failed' || outcome === 'not_set_up' || outcome === 'cancelled' ? 'upsert'
      : outcome === 'passed' ? 'update_only' : null;
  const tests = input.tests.flatMap(({ testId, attempts }): TestFact[] => {
    const outcome = readWorkflowTestOutcomeV1(attempts);
    if (!outcome) return [];
    const setupReason = outcome === 'not_set_up'
      ? attempts.filter(attempt => attempt.index.lifecycle !== 'superseded')
        .map(attempt => attempt.progress.reason?.code).find(isWorkflowNotSetUpCodeV1)
      : undefined;
    return [{ testId, outcome, ...(setupReason ? { setupReason } : {}) }];
  });
  const safeReason = outcome === 'not_set_up' ? setupReason ?? (state === 'outcome_uncertain' ? 'outcome_uncertain' : 'run_failed')
    : outcome === 'cancelled' ? setupReason
      : outcome === 'skipped' ? skippedReason ?? 'skipped'
        : outcome === 'interrupted' ? 'run_interrupted' : undefined;
  return { purpose, outcome, ...(safeReason ? { setupReason: safeReason } : {}),
    description: safeReason ?? terminal[outcome].caption,
    status: policy?.status === false ? null : terminal[outcome].status, comment, changedFilesIncomplete, link, tests };
}

export function renderWorkflowPullRequestComment(report: PullRequestReport): string {
  const subject = report.purpose === 'suite' ? 'Suite' : 'Test';
  const setup = (reason?: string) => reason ? ` (${reason})` : '';
  return [
    `**${subject}** · ${terminal[report.outcome].caption}${setup(report.setupReason)}`,
    '',
    ...report.tests.map(test => {
      const id = test.testId.replace(/[^\w./ -]/g, '_');
      return `- \`${id}\` · ${testCaption[test.outcome]}${setup(test.setupReason)}`;
    }),
    ...(report.changedFilesIncomplete ? ['', 'Change list incomplete.'] : []),
    `[Open Run](<${report.link}>)`,
  ].join('\n');
}
