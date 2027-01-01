import { describe, expect, it } from 'vitest';

import { WORKFLOW_NOT_SET_UP, WORKFLOW_TESTS_FAILED } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import type { WorkflowCoordinatorInvocation } from './coordinator';
import { collectWorkflowPullRequestTests, projectWorkflowPullRequestReport, renderWorkflowPullRequestComment } from './workflowPullRequestReport';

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
      name: 'Shop tests', purpose: 'suite', state: 'failed', reason: WORKFLOW_TESTS_FAILED, link, changedFilesIncomplete: true, pendingPosted: true,
      tests: [failed, unavailable, passed],
    });
    expect(facts).toEqual({ name: 'Shop tests', purpose: 'suite', outcome: 'failed', status: 'failure', description: 'Shop tests: 1 of 3 failed', comment: 'upsert', link,
      changedFilesIncomplete: true, tests: [
        { testId: 'smoke', outcome: 'failed' },
        { testId: 'setup', outcome: 'not_set_up', setupReason: WORKFLOW_NOT_SET_UP },
        { testId: 'unit', outcome: 'passed' },
      ],
    });
    const body = renderWorkflowPullRequestComment(facts!);
    expect(body).toContain(link);
    expect(body).toContain('changed files weren’t fully known');
    expect(body).not.toMatch(/private|secret/);
  });

  it('distinguishes setup failure, a passing recovery and a selection with no matches', () => {
    const base = { name: 'Sign in', purpose: 'test' as const, link, tests: [], changedFilesIncomplete: false, pendingPosted: true };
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
      .toMatchObject({ outcome: 'no_matching_tests', status: 'error', description: 'Sign in: no tests matched the changed files', comment: null });
    expect(projectWorkflowPullRequestReport({ ...base, pendingPosted: false, state: 'skipped', skippedReason: 'no_matching_tests' }))
      .toMatchObject({ outcome: 'no_matching_tests', status: null, comment: null });
    expect(projectWorkflowPullRequestReport({ ...base, state: 'skipped', skippedReason: 'no_matching_tests',
      policy: { status: false, comment: 'always' } })).toMatchObject({ outcome: 'no_matching_tests', status: null, comment: 'upsert' });
  });

  const attempt = (lifecycle: 'failed' | 'completed' | 'skipped', code?: string) => [{ index: { lifecycle },
    progress: { reason: code === undefined ? undefined : { code } } }];
  const suite = { name: 'Shop tests', purpose: 'suite' as const, link, changedFilesIncomplete: false, pendingPosted: true };

  it('tells a colleague what happened first, by name and in plain words', () => {
    const report = projectWorkflowPullRequestReport({ ...suite, state: 'failed', reason: WORKFLOW_TESTS_FAILED, tests: [
      { testId: 't1', title: 'Search', attempts: attempt('completed') },
      { testId: 't2', title: 'Checkout', attempts: attempt('failed', 'browser_request_unanswered') },
      { testId: 't3', title: 'Profile', attempts: attempt('failed', 'deployment_data_schema_only_unavailable') },
      { testId: 't4', title: 'Sign in', row: 1, attempts: attempt('failed', WORKFLOW_TESTS_FAILED) },
      { testId: 't5', title: 'Gift cards', attempts: attempt('skipped') },
    ] })!;
    expect(report.description).toBe('Shop tests: 1 of 4 failed');
    expect(renderWorkflowPullRequestComment(report)).toBe([
      '**Shop tests: 1 of 4 failed**', '',
      '- Sign in, row 2: failed',
      '- Checkout: couldn’t be set up. The app asked for something that wasn’t prepared.',
      '- Profile: couldn’t be set up', '',
      '1 passed, 1 skipped', '',
      `[Open in Happier](<${link}>)`,
    ].join('\n'));
  });

  const pay: Extract<WorkflowBlock, { kind: 'workflow' }> = {
    kind: 'workflow', workflowRef: '00000000-0000-4000-8000-000000000001', id: 'pay', name: 'Pay',
    input: { browser_size: { kind: 'item', field: 'value', path: ['emulation'] } },
  };
  const phone = { kind: 'custom', width: 390, height: 844 } as const;
  const phoneItem = { name: 'Phone', emulation: phone };
  const itemLoop = (id: string, value: JsonValue[], body: WorkflowBlock[]): WorkflowBlock => ({
    kind: 'loop', id, repetition: { kind: 'items', items: { kind: 'literal', value },
      execution: 'parallel', failurePolicy: 'collect_outcomes' }, body,
  });
  const iteration = (blockId: string, index = 0) => ({ kind: 'iteration' as const, blockId, index });
  const failedComment = (block: WorkflowBlock, scopes: WorkflowCoordinatorInvocation['path']['scope'][]) => {
    const records: WorkflowCoordinatorInvocation[] = scopes.map((scope, index) => ({
      key: `pay-${index}`, recordId: `pay-record-${index}`, runId: 'run-1', blockId: 'pay', blockKind: 'workflow',
      path: { blockId: 'pay', scope }, attempt: 0, acceptedAtMs: 1, lifecycle: 'failed', reason: WORKFLOW_TESTS_FAILED,
    }));
    const tests = collectWorkflowPullRequestTests(records, { blocks: [block] });
    return renderWorkflowPullRequestComment(
      projectWorkflowPullRequestReport({ ...suite, state: 'failed', reason: WORKFLOW_TESTS_FAILED, tests })!);
  };

  it('names bound browser sizes and numbers unlabeled rows in the comment', () => {
    const sizes = itemLoop('sizes', [
      phoneItem,
      { name: 'Desktop', emulation: { kind: 'custom', width: 1440, height: 900 } },
      { emulation: { kind: 'custom', width: 900, height: 700 } },
    ], [pay]);
    expect(failedComment(sizes, [0, 1, 2].map(index => [iteration('sizes', index)]))).toContain([
      '- Pay, Phone: failed', '- Pay, Desktop: failed', '- Pay, row 3: failed',
    ].join('\n'));
  });

  it.each<{ scenario: string; item: JsonValue; input: typeof pay.input }>([
    { scenario: 'scalar', item: 'jane@customer.example', input: {} },
    { scenario: 'named object', item: { name: 'jane@customer.example' }, input: {} },
    { scenario: 'non-size emulation', item: { name: 'jane@customer.example', emulation: { kind: 'fitViewer' } }, input: pay.input },
    { scenario: 'size item without a matching binding', item: { name: 'jane@customer.example', emulation: phone },
      input: { browser_size: { kind: 'literal', value: phone } } },
  ])('keeps a $scenario private in the comment', ({ item, input }) => {
    const data = itemLoop('data', [item], [{ ...pay, input }]);
    const comment = failedComment(data, [[iteration('data')]]);
    expect(comment).toContain('- Pay, row 1: failed');
    expect(comment).not.toContain('customer');
  });

  it('uses the size binding in the inner Loop without publishing outer data', () => {
    const data = itemLoop('data', [{ name: 'jane@customer.example' }], [itemLoop('sizes', [phoneItem], [pay])]);
    const comment = failedComment(data, [[iteration('data'), iteration('sizes')]]);
    expect(comment).toContain('- Pay, Phone: failed');
    expect(comment).not.toContain('customer');
  });

  it('keeps an inner data Loop private even with an outer browser size', () => {
    const sizes = itemLoop('sizes', [phoneItem], [
      itemLoop('data', [{ name: 'jane@customer.example' }], [{ ...pay, input: { browser_size: { kind: 'literal', value: phone } } }]),
    ]);
    const comment = failedComment(sizes, [[iteration('sizes'), iteration('data')]]);
    expect(comment).toContain('- Pay, row 1: failed');
    expect(comment).not.toContain('customer');
  });

  it('names no code when the Run stopped before any test', () => {
    const report = projectWorkflowPullRequestReport({ ...suite, state: 'failed', reason: 'workspace_conflict', tests: [] })!;
    expect(renderWorkflowPullRequestComment(report)).toBe(`**Shop tests: didn’t finish**\n\n[Open in Happier](<${link}>)`);
  });

  it('keeps names from formatting, linking or notifying anybody', () => {
    const title = '@ann see [docs](https://evil.test) or www.evil.test, #12, GH-7\n# **now** <img>';
    const body = renderWorkflowPullRequestComment(projectWorkflowPullRequestReport({ ...suite, name: '@team', state: 'failed',
      reason: WORKFLOW_TESTS_FAILED, tests: [{ testId: 't1', title, attempts: attempt('failed', WORKFLOW_TESTS_FAILED) }] })!)
      .replace(/\[Open in Happier\].*$/, '').replaceAll('&#8203;', '\u200B');
    expect(body.split('\n').filter(Boolean)).toHaveLength(2);
    expect(body).not.toMatch(/@[a-z]|#\d|:\/\/|www\\?\.|GH\\?-\d|(?<!\\)[[<]/);
  });

  it('keeps the result when a long name does not fit the commit status', () => {
    const { description } = projectWorkflowPullRequestReport({ ...suite, name: 'A very long name '.repeat(20), state: 'succeeded',
      tests: [{ testId: 't1', attempts: attempt('completed') }, { testId: 't2', attempts: attempt('completed') }] })!;
    expect(description.length).toBeLessThanOrEqual(140);
    expect(description).toMatch(/…: all 2 tests passed$/);
  });
});
