import { describe, expect, it } from 'vitest';

import { WORKFLOW_NOT_SET_UP, WORKFLOW_TESTS_FAILED } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { projectWorkflowPullRequestReport, renderWorkflowPullRequestComment } from './workflowPullRequestReport';

const link = 'https://app.example.test/workflows/runs/run-1';

describe('Workflow pull request report', () => {
  it('uses the committed verdict and exposes only selected facts for each member', () => {
    const failed = { testId: 'smoke', attempts: [{
      index: { lifecycle: 'failed' as const, privateInput: 'secret input' },
      progress: { reason: { code: WORKFLOW_TESTS_FAILED, message: 'private transcript' }, recording: 'private recording' },
    }] };
    const unavailable = { testId: 'setup', attempts: [{
      index: { lifecycle: 'failed' as const },
      progress: { reason: { code: WORKFLOW_NOT_SET_UP }, setupInput: 'private setup' },
    }] };
    const passed = { testId: 'unit', attempts: [{
      index: { lifecycle: 'completed' as const },
      progress: { reason: undefined, authoredValue: 'private output' },
    }] };
    const facts = projectWorkflowPullRequestReport({
      purpose: 'suite', state: 'failed', reason: WORKFLOW_TESTS_FAILED, link, changedFilesIncomplete: true,
      tests: [failed, unavailable, passed],
    });
    expect(facts).toEqual({ purpose: 'suite', outcome: 'failed', status: 'failure', description: 'Failed', comment: 'upsert', link,
      changedFilesIncomplete: true, tests: [
        { testId: 'smoke', outcome: 'failed' },
        { testId: 'setup', outcome: 'not_set_up', setupReason: WORKFLOW_NOT_SET_UP },
        { testId: 'unit', outcome: 'passed' },
      ],
    });
    const body = renderWorkflowPullRequestComment(facts!);
    expect(body).toContain(link);
    expect(body).toContain('Change list incomplete');
    expect(body).not.toMatch(/private|secret/);
  });

  it('distinguishes setup failure, a passing recovery and a selection with no matches', () => {
    const base = { purpose: 'test' as const, link, tests: [], changedFilesIncomplete: false };
    expect(projectWorkflowPullRequestReport({ ...base, state: 'failed', reason: 'browser_request_unanswered' }))
      .toMatchObject({ outcome: 'not_set_up', status: 'error', setupReason: 'browser_request_unanswered', comment: 'upsert' });
    expect(projectWorkflowPullRequestReport({ ...base, state: 'skipped', skippedReason: 'unchanged' }))
      .toMatchObject({ status: 'error', setupReason: 'unchanged' });
    expect(projectWorkflowPullRequestReport({ ...base, state: 'interrupted', reason: 'run_interrupted' }))
      .toMatchObject({ status: 'error', setupReason: 'run_interrupted' });
    expect(projectWorkflowPullRequestReport({ ...base, state: 'succeeded' }))
      .toMatchObject({ outcome: 'passed', status: 'success', comment: 'update_only' });
    expect(projectWorkflowPullRequestReport({ ...base, state: 'cancelled', reason: 'private refusal detail' }))
      .toMatchObject({ outcome: 'cancelled', status: 'error', setupReason: 'cancelled', comment: 'upsert' });
    expect(projectWorkflowPullRequestReport({ ...base, state: 'skipped', skippedReason: 'no_matching_tests' }))
      .toMatchObject({ outcome: 'no_matching_tests', status: 'success', description: 'No matching tests', comment: null });
    expect(projectWorkflowPullRequestReport({ ...base, state: 'skipped', skippedReason: 'no_matching_tests',
      policy: { status: false, comment: 'always' } })).toMatchObject({ outcome: 'no_matching_tests', status: null, comment: 'upsert' });
  });
});
