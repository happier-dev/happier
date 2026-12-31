import { WORKFLOW_RUN_MACHINE_ENDED_V1, readWorkflowOperationProblemCopyV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowSuiteRunFixture, type WorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { ModalProvider } from '@/modal';

import { WorkflowRunContent } from './WorkflowRunContent';

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in suite test'); },
}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsModuleMock();
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => (params ? `${key}(${Object.values(params).join(', ')})` : key) });
});
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItems: false }).module;
});

afterEach(async () => { await standardCleanup(); });

type ContentProps = React.ComponentProps<typeof WorkflowRunContent>;

async function renderSuite(suite: WorkflowSuiteRunFixture, overrides: Partial<ContentProps> = {}) {
    const props: ContentProps = {
        run: suite.run, definition: suite.definition, frozenChildren: suite.frozenChildren,
        invocations: suite.invocations, invocationsLoaded: true, invocationHistoryComplete: true, invocationProgressById: suite.progressById,
        suiteResults: { results: suite.memberResults },
        testBasis: { ...(suite.selection ? { selection: suite.selection } : {}), branch: null, commit: null, address: null },
        firstFailedInvocationId: suite.firstFailedInvocationId, firstFailedInvocationResolution: 'resolved',
        selectedInvocationId: null, onSelectInvocation: () => {}, view: 'activity', onChangeView: () => {},
        ...overrides,
    };
    return renderScreen(React.createElement(WorkflowRunContent, props), {
        wrapper: ({ children }) => <ModalProvider><AppPaneProvider>{children}</AppPaneProvider></ModalProvider>,
    });
}

const outcomeOf = (screen: Awaited<ReturnType<typeof renderSuite>>) => screen.getTextContent(screen.findHostByTestId('workflow-run-outcome')!);

describe('a suite of tests on its Run page', () => {
    it.each([['suite', '-suite-basis'], ['workflow', '-basis']] as const)('names the pull request, the file version and the tested commit of a %s', async (purpose, testID) => {
        const suite = createWorkflowSuiteRunFixture({ state: 'succeeded', tests: [{ id: 'green', name: 'Search', outcome: 'passed' }] });
        const { purpose: _suite, ...workflow } = suite.definition;
        const screen = await renderSuite(suite, { definition: purpose === 'suite' ? suite.definition : workflow,
            ...(purpose === 'suite' ? {} : { suiteResults: undefined }),
            testBasis: { branch: null, commit: 'bbbbbbb', address: null, version: { branch: 'main', commit: 'aaaaaaa' },
                pullRequest: { title: '#42 Faster checkout', repository: 'acme/shop' } } });
        const basis = screen.getTextContent(screen.findHostByTestId(`workflow-run${testID}`)!);
        const order = ['#42 Faster checkout', 'acme/shop', 'workflowSuites.basis.version', 'main', 'aaaaaaa', 'workflowSuites.basis.code', 'bbbbbbb']
            .map(word => basis.indexOf(word));
        expect(order.every(index => index >= 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        // Said once, in the one place that says it.
        expect(screen.findHostByTestId(`workflow-run${purpose === 'suite' ? '-basis' : '-suite-basis'}`)).toBeNull();
    });

    it('leads with how many tests failed and lists the failure, then the unprepared test with its concrete reason', async () => {
        const onSelectInvocation = vi.fn();
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_tests_failed', tests: [
            { id: 'green', name: 'Search', outcome: 'passed' },
            { id: 'setup', name: 'Profile', outcome: 'not_set_up', stop: { code: 'command_failed', stderr: 'npm run seed\nlocal-setup-exit-19\n' } },
            { id: 'red', name: 'Checkout', outcome: 'failed' },
        ] }), { onSelectInvocation });
        const outcome = outcomeOf(screen);
        expect(outcome).toContain('workflowSuites.headline.failed(1, 3)');
        const text = screen.getTextContent();
        const at = (word: string) => text.indexOf(word, text.indexOf('workflowSuites.tests'));
        expect(at('Checkout')).toBeLessThan(at('Profile'));
        expect(at('Profile')).toBeLessThan(at('Search'));
        expect(text).toContain('Seed the shop · local-setup-exit-19');
        // The row opens the step that has the reason, not the test that only knows something inside it stopped.
        await screen.pressByTestIdAsync('workflow-run-suite-test-setup|');
        expect(onSelectInvocation).toHaveBeenCalledWith('test-setup-seed');
    });

    it('says a stopped shared setup kept every test from running, and never that a test failed', async () => {
        const onSelectInvocation = vi.fn();
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_not_set_up',
            sharedSetup: { stop: { code: 'command_failed' } }, tests: [
                { id: 'a', name: 'Checkout', outcome: 'not_run' }, { id: 'b', name: 'Search', outcome: 'not_run' }] }), { onSelectInvocation });
        const outcome = outcomeOf(screen);
        expect(outcome).toContain('workflowSuites.word.notSetUp');
        expect(outcome).toContain('workflowSuites.headline.stepStoppedAll(Start the app)');
        expect(outcome).not.toContain('runState.failed');
        expect(screen.getTextContent()).toContain('workflowSuites.counts.countNotRun(2)');
        expect(screen.getTextContent()).not.toContain('workflows.run.notReached');
        // The way to the reason leads to the step that has it, not to the Setup around it.
        await screen.pressByTestIdAsync('workflow-run-see-failures');
        expect(onSelectInvocation).toHaveBeenCalledWith('start-app');
    });

    it.each([
        ['some failed', ['passed', 'failed', 'not_set_up'], true],
        ['all chosen ones failed, while Run workflow again repeats the whole suite', ['failed', 'failed', 'not_chosen'], true],
        ['all failed, which Run workflow again repeats', ['failed', 'not_set_up'], false],
        ['none failed', ['passed', 'passed'], false],
    ] as const)('offers a Run of only the failed tests beside the whole suite: %s', async (_name, outcomes, offered) => {
        const onRunFailedTests = vi.fn();
        const failed = outcomes.some(outcome => outcome !== 'passed');
        const chosen = outcomes.flatMap((outcome, index) => outcome === 'not_chosen' ? [] : [{ blockId: `t${index}` }]);
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: failed ? 'failed' : 'succeeded',
            ...(failed ? { errorCode: 'workflow_tests_failed' as const } : {}),
            ...(chosen.length === outcomes.length ? {} : { selection: { request: { kind: 'exact', tests: chosen }, testBlockIds: outcomes.map((_, index) => `t${index}`), tests: chosen } }),
            tests: outcomes.map((outcome, index) => ({ id: `t${index}`, name: `Test ${index}`, outcome })) }), { onRunAgain: () => {}, onRunFailedTests });
        expect(screen.findHostByTestId('workflow-run-run-again')).not.toBeNull();
        expect(screen.findHostByTestId('workflow-run-run-failed-tests') !== null).toBe(offered);
        if (!offered) return;
        await screen.pressByTestIdAsync('workflow-run-run-failed-tests');
        expect(onRunFailedTests).toHaveBeenCalledTimes(1);
    });

    it('keeps the written order while tests still run, so no row moves under the pointer', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'running', tests: [
            { id: 'a', name: 'First', outcome: 'passed' }, { id: 'b', name: 'Second', outcome: 'running' },
            { id: 'c', name: 'Third', outcome: 'failed' }, { id: 'd', name: 'Fourth', outcome: 'waiting' }] }));
        const text = screen.getTextContent();
        const at = ['First', 'Second', 'Third', 'Fourth'].map((name) => text.indexOf(name, text.indexOf('workflowSuites.tests')));
        expect([...at].sort((left, right) => left - right)).toEqual(at);
        expect(outcomeOf(screen)).toContain('workflowSuites.headline.doneSoFar(2, 4)');
    });

    it('names the service and address the app asked for when no answer was prepared', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'browser_request_unanswered',
            unanswered: 'stripe · POST /v1/charges', tests: [{ id: 'a', name: 'Checkout', outcome: 'passed' }] }));
        expect(outcomeOf(screen)).toContain('workflowSuites.word.notSetUp');
        expect(screen.getTextContent(screen.findHostByTestId('workflow-run-failure-reason')!)).toBe('workflowSuites.unanswered(stripe · POST /v1/charges)');
    });

    it('says the same in the panel of the step that failed over the missing answer', async () => {
        const suite = createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'browser_request_unanswered',
            unanswered: 'stripe · POST /v1/charges', tests: [{ id: 'a', name: 'Checkout', outcome: 'not_set_up',
                stop: { code: 'browser_request_unanswered', message: 'stripe · POST /v1/charges' } }] });
        const stopped = suite.firstFailedInvocationId!;
        const screen = await renderSuite(suite, { selectedInvocationId: stopped, selectedInvocationProgress: suite.progressById.get(stopped) ?? null });
        expect(screen.getTextContent(screen.findHostByTestId('workflow-run-recovery-cause')!)).toContain('workflowSuites.unanswered(stripe · POST /v1/charges)');
    });

    it.each([
        ['a pause', null],
        ['a restart before the person allowed the step', readWorkflowOperationProblemCopyV1('browser_request_rules_unsupported').text],
    ])('says in the list and on the step that the prepared answers were gone after %s', async (_name, message) => {
        const suite = createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_not_set_up', tests: [
            { id: 'a', name: 'Checkout', outcome: 'not_set_up', stop: { code: 'browser_request_rules_unsupported', message } }] });
        const stopped = suite.firstFailedInvocationId!;
        const list = await renderSuite(suite);
        expect(list.getTextContent(list.findHostByTestId('workflow-run-suite')!)).toContain('workflowSuites.answersGone');
        const step = await renderSuite(suite, { selectedInvocationId: stopped, selectedInvocationProgress: suite.progressById.get(stopped) ?? null });
        expect(step.getTextContent(step.findHostByTestId('workflow-run-recovery-cause')!)).toContain('workflowSuites.answersGone');
    });

    it('shows the specific reason the selected sign-in cannot use prepared answers', async () => {
        const message = 'This sign-in has an extension switched on. Turn off its extensions or choose another sign-in, then try again.';
        const suite = createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_not_set_up', tests: [
            { id: 'a', name: 'Checkout', outcome: 'not_set_up', stop: { code: 'browser_request_rules_unsupported', message } }] });
        const stopped = suite.firstFailedInvocationId!;
        const list = await renderSuite(suite);
        expect(outcomeOf(list)).toContain('workflowSuites.word.notSetUp');
        expect(list.getTextContent(list.findHostByTestId('workflow-run-suite')!)).toContain(message);
        const step = await renderSuite(suite, { selectedInvocationId: stopped, selectedInvocationProgress: suite.progressById.get(stopped) ?? null });
        expect(step.getTextContent(step.findHostByTestId('workflow-run-recovery-cause')!)).toContain(message);
    });

    it.each([
        ['the suite’s steps at the end', { atEnd: { of: 'suite' } }, {}, true],
        ['the steps at the end of the test it stood in', { atEnd: { of: 'tests' } }, {}, true],
        ['nothing where the Workflow has no such steps', {}, {}, false],
        ['nothing once a step at the end was entered', { atEnd: { of: 'suite', entered: true } }, {}, false],
        ['nothing while part of the history is not loaded', { atEnd: { of: 'suite' } }, { invocationHistoryComplete: false }, false],
    ] as const)('after a restart in the middle of a page action, says what was left out: %s', async (_name, end, overrides, said) => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'outcome_uncertain', errorCode: 'outcome_uncertain', ...end, tests: [
            { id: 'a', name: 'Search', outcome: 'passed' }, { id: 'b', name: 'Checkout', outcome: 'uncertain' }, { id: 'c', name: 'Profile', outcome: 'not_run' },
        ] }), { machineReachable: false, ...overrides });
        const line = screen.findHostByTestId('workflow-run-consequence');
        expect(line === null ? null : screen.getTextContent(line)).toBe(said ? 'workflows.run.endStepsNotRunSentence' : null);
    });

    it.each([
        ['stopped by a person', 'stopped', 'cancelled', 'workflowSuites.word.stopped', 'workflowSuites.counts.countStopped(1)'],
        ['cut off by a restart of its computer', 'uncertain', 'outcome_uncertain', 'outcome_uncertain', 'workflowSuites.counts.countUncertain(1)'],
    ] as const)('names and counts the test a Run ended in the middle of: %s', async (_name, outcome, state, word, counted) => {
        const suite = createWorkflowSuiteRunFixture({ state, tests: [
            { id: 'a', name: 'Search', outcome: 'passed' }, { id: 'b', name: 'Checkout', outcome }, { id: 'c', name: 'Profile', outcome: 'not_run' },
        ] });
        const row = (screen: Awaited<ReturnType<typeof renderSuite>>) => screen.findHostByTestId('workflow-run-suite-test-b|')!;
        const screen = await renderSuite(suite);
        expect(screen.getTextContent(row(screen))).toContain(word);
        expect(screen.getTextContent()).toContain([counted, 'workflowSuites.counts.countPassed(1)', 'workflowSuites.counts.countNotRun(1)'].join(' · '));
        // Until the outcomes are read, nothing is claimed.
        const loading = await renderSuite(suite, { suiteResults: { results: null } });
        expect(loading.getTextContent(row(loading))).not.toContain(word);
    });

    it('says nothing about steps at the end when a failed Run went through them', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_tests_failed', atEnd: { of: 'suite' },
            tests: [{ id: 'a', name: 'Checkout', outcome: 'failed' }] }));
        expect(screen.findHostByTestId('workflow-run-consequence')).toBeNull();
    });

    it('keeps the recorded machine-end reason under a suite failure headline', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: WORKFLOW_RUN_MACHINE_ENDED_V1, tests: [
            { id: 'red', name: 'Checkout', outcome: 'failed' },
            { id: 'setup', name: 'Profile', outcome: 'not_set_up' },
        ] }));
        expect(outcomeOf(screen)).toContain('workflowSuites.headline.failed(1, 2)');
        const reason = screen.findHostByTestId('workflow-run-failure-reason');
        expect(reason).not.toBeNull();
        expect(screen.getTextContent(reason!)).toContain('workflows.run.machineEnded');
        expect(screen.getTextContent().split('workflows.run.machineEnded')).toHaveLength(2);
    });

    it('says what it can without the content, on a device that cannot open it', async () => {
        const suite = createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_not_set_up', tests: [{ id: 'a', outcome: 'not_set_up' }] });
        const screen = await renderSuite(suite, { definition: null, suiteResults: null, invocationProgressById: undefined, mapUnavailable: 'locked' });
        expect(outcomeOf(screen)).toContain('workflowSuites.word.notSetUp');
        expect(screen.findByTestId('workflow-run-suite')).toBeNull();
        expect(screen.findByTestId('workflow-run-failure-reason')).toBeNull();
    });
});
