import { describe, expect, it, vi } from 'vitest';

import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';

import { projectWorkflowInvocationStructure } from './workflowInvocationStructure';
import { countWorkflowSuiteTests, describeWorkflowSuiteOutcome, describeWorkflowTestOutcome, projectWorkflowRecordedStatuses, projectWorkflowSuiteTests } from './workflowSuiteResult';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) });
});

function project(input: Parameters<typeof createWorkflowSuiteRunFixture>[0], settledResults = true) {
    const suite = createWorkflowSuiteRunFixture(input);
    const structure = projectWorkflowInvocationStructure({ definition: suite.definition, frozenChildren: suite.frozenChildren,
        invocations: suite.invocations, progressByInvocationId: suite.progressById });
    const tests = projectWorkflowSuiteTests({ definition: suite.definition, settled: input.state !== 'running',
        memberResults: settledResults ? suite.memberResults : null, selection: suite.selection, invocations: suite.invocations, structure });
    return { ...suite, structure, tests, counts: countWorkflowSuiteTests(tests) };
}

describe('the tests of a suite', () => {
    it('gives every data row its own outcome and the step that stopped it', () => {
        const { tests } = project({ state: 'failed', errorCode: 'workflow_tests_failed', tests: [
            { id: 'pay', name: 'Pay', outcome: 'failed', rows: [{ outcome: 'passed' }, { outcome: 'failed' }] }] });
        expect(tests.map(({ rowIndex, status, stoppedInvocationId }) => [rowIndex, status, stoppedInvocationId])).toEqual([
            [0, 'passed', null], [1, 'failed', 'test-pay-1-check']]);
    });

    it('keeps a test nobody asked for apart from one the Run never reached', () => {
        const { tests, counts } = project({ state: 'failed', errorCode: 'workflow_not_set_up', sharedSetup: { stop: { code: 'command_failed' } },
            selection: { request: { kind: 'exact', tests: [{ blockId: 'a' }] }, testBlockIds: ['a', 'b'], tests: [{ blockId: 'a' }] },
            tests: [{ id: 'a', outcome: 'not_run' }, { id: 'b', outcome: 'not_chosen' }] });
        expect(tests.map((test) => test.status)).toEqual(['not_run', 'not_chosen']);
        expect(counts.total).toBe(1);
    });

    it('never guesses an outcome before its owner has answered', () => {
        const { tests, counts, run } = project({ state: 'failed', errorCode: 'workflow_tests_failed', tests: [{ id: 'a', outcome: 'failed' }] }, false);
        expect(tests[0]?.status).toBeNull();
        expect(describeWorkflowSuiteOutcome({ run, counts, stoppedStep: null })).toBeNull();
    });

    it.each([
        ['all passed', { state: 'succeeded', tests: [{ id: 'a', outcome: 'passed' }, { id: 'b', outcome: 'flaky' }] },
            'workflowSuites.headline.allPassed:{"count":2}', 'workflowSuites.headline.secondTry:{"count":1}'],
        ['one never got ready', { state: 'failed', errorCode: 'workflow_not_set_up', tests: [{ id: 'a', outcome: 'not_set_up' }, { id: 'b', outcome: 'passed' }] },
            'workflowSuites.word.notSetUp', 'workflowSuites.headline.couldNotStart:{"count":1} workflowSuites.headline.othersPassed:{"count":1}'],
        ['stopped by a person', { state: 'cancelled', tests: [{ id: 'a', outcome: 'passed' }, { id: 'b', outcome: 'not_run' }] },
            'workflowSuites.word.stopped', 'workflowSuites.headline.finishedBefore:{"done":1,"total":2}'],
        ['no test matched', { state: 'skipped', errorCode: 'no_matching_tests', tests: [{ id: 'a', outcome: 'not_run' }] },
            'workflowSuites.headline.nothingMatched', 'workflowSuites.headline.nothingRan'],
    ] as const)('reads a Run by its tests: %s', (_, input, word, sentence) => {
        const { run, counts } = project(input);
        expect(describeWorkflowSuiteOutcome({ run, counts, stoppedStep: null })).toEqual({ word, sentence });
    });

    it('names the step where a missing prepared answer was noticed, and none where the setup itself missed it', () => {
        const headline = (stoppedStep: string | null) => describeWorkflowTestOutcome({
            run: { state: 'failed', errorCode: 'browser_request_unanswered' }, stoppedStep })?.sentence;
        expect(headline('Check the page')).toBe('workflowSuites.headline.stepStoppedTest:{"step":"Check the page"}');
        expect(headline(null)).toBe('workflowSuites.headline.nothingKnown');
    });

    it('marks a test and its setup "Not set up" on their step rows, and leaves the step that stopped its own state', () => {
        const suite = project({ state: 'failed', errorCode: 'workflow_not_set_up', tests: [{ id: 'a', outcome: 'not_set_up' }] });
        const statuses = projectWorkflowRecordedStatuses({ definition: suite.definition, reviewers: new Map(), tests: suite.tests,
            invocations: suite.invocations, structure: suite.structure, progressById: suite.progressById });
        expect(statuses.get('test-a')).toMatchObject({ label: 'workflowSuites.word.notSetUp', variant: 'neutral', named: true });
        expect(statuses.get('test-a-setup')).toMatchObject({ label: 'workflowSuites.word.notSetUp' });
        expect(statuses.has('test-a-seed')).toBe(false);
    });

    it.each(['browser_request_unanswered', 'browser_request_rules_unsupported'])('marks the step that recorded %s "Not set up", and a failed step failed', (code) => {
        const suite = project({ state: 'failed', errorCode: 'workflow_tests_failed', tests: [{ id: 'a', outcome: 'not_set_up', stop: { code } }, { id: 'b', outcome: 'failed' }] });
        const [notSetUp, failed] = suite.tests.map((test) => test.stoppedInvocationId!);
        const statuses = projectWorkflowRecordedStatuses({ definition: suite.definition, reviewers: new Map(), tests: suite.tests,
            invocations: suite.invocations, structure: suite.structure, progressById: suite.progressById });
        expect(statuses.get(notSetUp!)).toMatchObject({ label: 'workflowSuites.word.notSetUp', named: true });
        expect(statuses.has(failed!)).toBe(false);
    });
});
