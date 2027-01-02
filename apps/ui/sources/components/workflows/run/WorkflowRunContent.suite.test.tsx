import { WORKFLOW_RUN_MACHINE_ENDED_V1, readWorkflowOperationProblemCopyV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowSuiteRunFixture, type WorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { ModalProvider } from '@/modal';

import { ResultMatrix, ResultMatrixCell } from '@/components/ui/lists/ResultMatrix';
import { WorkflowRunStateMark } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import type { WorkflowTestFilm } from './workflowTestFilm';
import { WorkflowRunContent } from './WorkflowRunContent';
import type { WorkflowSuiteFilmSource } from './WorkflowSuiteReplay';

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

const SIZES = [{ name: 'Phone', width: 412, height: 839 }, { name: 'Tablet', width: 712, height: 1138 }, { name: 'Till', width: 1024, height: 600 }];
const at = (id: string, name: string, ...outcomes: readonly ('passed' | 'failed' | 'flaky' | 'stopped' | 'running' | 'waiting' | 'not_run' | 'not_set_up' | 'not_chosen')[]) =>
    ({ id, name, outcome: 'passed' as const, rows: outcomes.map((outcome) => ({ outcome })) });
type Screen = Awaited<ReturnType<typeof renderSuite>>;
const hosts = (screen: Screen, label: string) => screen.findAll((node) => typeof node.type === 'string' && node.props['aria-label'] === label || node.props.accessibilityLabel === label);
/** The Home's answer about one test's film: the external system. */
const filmsOf = (answer: (invocationId: string) => WorkflowTestFilm | Error) => {
    const asked: string[] = [];
    const source: WorkflowSuiteFilmSource = { lifetime: { scope: { serverId: 'home', accountId: 'a' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        readFile: async () => new Uint8Array(), address: null, isActive: true, revision: '0',
        actions: { getInvocation: async ({ invocationId }: { invocationId: string }) => {
            asked.push(invocationId);
            const film = answer(invocationId);
            if (film instanceof Error) throw film;
            return { film };
        } } as unknown as WorkflowSuiteFilmSource['actions'] };
    return { asked, source };
};

describe('a suite that ran at several browser sizes', () => {
    it('lists each test once, the worst first, and opens exactly the pressed test at the pressed size', async () => {
        const onSelectInvocation = vi.fn();
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_tests_failed', sizes: SIZES, tests: [
            at('green', 'Search', 'passed', 'passed', 'flaky'), at('red', 'Checkout', 'passed', 'failed', 'passed')] }), { onSelectInvocation });
        const matrix = screen.findAllByType(ResultMatrix)[0]!;
        expect(matrix.props.rows.map((row: { title: string }) => row.title)).toEqual(['Checkout', 'Search']);
        expect(matrix.props.columns.map((column: { name: string }) => column.name)).toEqual(expect.arrayContaining(['Till']));
        await screen.pressByTestIdAsync('workflow-run-suite-test-red|browser-sizes:1');
        await screen.pressByTestIdAsync('workflow-run-suite-test-green|browser-sizes:0');
        // A failure opens at the step that has its reason, as its line does in a suite without sizes.
        expect(onSelectInvocation.mock.calls.map(([id]) => id)).toEqual(['test-red-1-check', 'test-green-0']);
    });

    it('says result, test and size of every crossing, and offers nothing to press where nothing ran', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'cancelled', sizes: SIZES, tests: [at('a', 'Checkout', 'passed', 'stopped', 'not_run')] }));
        const label = (key: number) => String(screen.findByTestId(`workflow-run-suite-test-a|browser-sizes:${key}`)?.props.accessibilityLabel);
        expect(label(0)).toMatch(/^workflowSuites\.word\.passed, Checkout, /);
        expect(label(1)).toMatch(/^workflowSuites\.word\.stopped, Checkout, /);
        expect(screen.findByTestId('workflow-run-suite-test-a|browser-sizes:2')).toBeNull();
        expect(hosts(screen, 'workflowSuites.word.notRun, Checkout, Till').length).toBeGreaterThan(0);
    });

    it('marks what broke as bad, and not what a person stopped', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'cancelled', sizes: SIZES, tests: [at('a', 'Checkout', 'failed', 'stopped', 'not_set_up')] }));
        const bad = (key: number) => screen.findAllByType(ResultMatrixCell).find((cell) => cell.props.testID === `workflow-run-suite-test-a|browser-sizes:${key}`)?.props.bad;
        expect([0, 1, 2].map(bad)).toEqual([true, false, true]);
    });

    it('marks a test that could not start alike in the grid, in Replay and in the lines of a single size', async () => {
        const run = (sizes: typeof SIZES) => renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_not_set_up', sizes,
            tests: [at('a', 'Checkout', ...sizes.map(() => 'not_set_up' as const))] }), { suiteFilms: filmsOf(() => ({ status: 'saving' })).source });
        const tones = (screen: Screen) => [...new Set(screen.findHostByTestId('workflow-run-suite')!.findAllByType(WorkflowRunStateMark).map((mark) => mark.props.presentation.variant))];
        expect(tones(await run(SIZES.slice(0, 1)))).toEqual(['danger']);
        const screen = await run(SIZES);
        expect(tones(screen)).toEqual(['danger']);
        await screen.pressByTestIdAsync('workflow-run-suite-view:replay');
        expect(tones(screen)).toEqual(['danger']);
    });

    it('says which result is open beside it', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'succeeded', sizes: SIZES, tests: [at('a', 'Checkout', 'passed', 'passed', 'passed')] }), { selectedInvocationId: 'test-a-1' });
        expect([0, 1, 2].map((size) => screen.findByTestId(`workflow-run-suite-test-a|browser-sizes:${size}`)?.props['aria-pressed'])).toEqual([false, true, false]);
    });

    it('keeps the written order while it runs', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'running', sizes: SIZES, tests: [
            at('a', 'First', 'passed', 'running', 'waiting'), at('b', 'Second', 'failed', 'waiting', 'waiting')] }));
        expect(screen.findAllByType(ResultMatrix)[0]!.props.rows.map((row: { title: string }) => row.title)).toEqual(['First', 'Second']);
        expect(outcomeOf(screen)).toContain('workflowSuites.headline.doneSoFar(2, 6)');
    });

    it('keeps the tests left out of the Run out of the comparison', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'succeeded', sizes: SIZES, tests: [at('a', 'Checkout', 'passed', 'passed', 'passed'), at('b', 'Search', 'not_chosen', 'not_chosen', 'not_chosen')],
            selection: { request: { kind: 'exact', tests: [{ blockId: 'a' }] }, testBlockIds: ['a', 'b'], tests: [{ blockId: 'a' }] } }));
        expect(screen.findAllByType(ResultMatrix)[0]!.props.rows.map((row: { title: string }) => row.title)).toEqual(['Checkout']);
        expect(screen.findByTestId('workflow-run-suite-fold-not_chosen')).not.toBeNull();
    });

    it('keeps its lines at a single size, and offers no comparison', async () => {
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_tests_failed', sizes: SIZES.slice(0, 1), tests: [at('a', 'Checkout', 'failed')] }),
            { suiteFilms: filmsOf(() => ({ status: 'saving' })).source });
        expect(screen.findAllByType(ResultMatrix)).toHaveLength(0);
        expect(screen.findByTestId('workflow-run-suite-view:replay')).toBeNull();
        expect(screen.findByTestId('workflow-run-suite-test-a|browser-sizes:0')).not.toBeNull();
    });

    it('plays one test at a time: the first failure, then the same test at another size, and closes the step beside it', async () => {
        const onDeselectInvocation = vi.fn();
        const { asked, source } = filmsOf((id) => id === 'test-red-1' ? { status: 'saving' } : { status: 'dropped', reason: 'passed' });
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_tests_failed', sizes: SIZES, tests: [
            at('green', 'Search', 'passed', 'passed', 'passed'), at('red', 'Checkout', 'passed', 'failed', 'passed')] }), { suiteFilms: source, onDeselectInvocation });
        // Comparing reads no film.
        expect(asked).toEqual([]);
        await screen.pressByTestIdAsync('workflow-run-suite-view:replay');
        expect(onDeselectInvocation).toHaveBeenCalledTimes(1);
        expect(asked).toEqual(['test-red-1']);
        const stepText = () => screen.getTextContent(screen.findHostByTestId('workflow-run-suite-replay-step')!);
        expect(stepText()).toContain('Check the page');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflowSuites.recording.'));
        await screen.pressByTestIdAsync('workflow-run-suite-replay-size:2');
        expect(asked).toEqual(['test-red-1', 'test-red-2']);
        expect(stepText()).toContain('Checkout');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflowSuites.recording.passedNotKept'));
        await screen.pressByTestIdAsync('workflow-run-suite-replay-test-green|browser-sizes:2');
        expect(asked.at(-1)).toBe('test-green-2');
        await screen.pressByTestIdAsync('workflow-run-suite-view:grid');
        expect(screen.findAllByType(ResultMatrix)).toHaveLength(1);
    });

    it('starts at the step that is open on the page', async () => {
        const { asked, source } = filmsOf(() => ({ status: 'dropped', reason: 'passed' }));
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'failed', errorCode: 'workflow_tests_failed', sizes: SIZES, tests: [
            at('green', 'Search', 'passed', 'passed', 'passed'), at('red', 'Checkout', 'passed', 'failed', 'passed')] }), { suiteFilms: source, selectedInvocationId: 'test-green-2-check' });
        await screen.pressByTestIdAsync('workflow-run-suite-view:replay');
        expect(asked).toEqual(['test-green-2']);
        expect(screen.findByTestId('workflow-run-suite-replay-step-test-green-2-check')?.props['aria-current']).toBe(true);
        // What happened first stands first, also when it stands in a group of its own.
        const outline = screen.getTextContent(screen.findHostByTestId('workflow-run-suite-replay-tests')!);
        expect(outline.indexOf('Seed the shop')).toBeGreaterThan(-1);
        expect(outline.indexOf('Seed the shop')).toBeLessThan(outline.indexOf('Check the page'));
    });

    it('starts at the test that broke while the Run still goes on', async () => {
        const { asked, source } = filmsOf(() => ({ status: 'saving' }));
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'running', sizes: SIZES, tests: [
            at('green', 'Search', 'passed', 'passed', 'running'), at('red', 'Checkout', 'passed', 'failed', 'waiting')] }), { suiteFilms: source });
        await screen.pressByTestIdAsync('workflow-run-suite-view:replay');
        expect(asked).toEqual(['test-red-1']);
    });

    it('offers to read a film again that could not be read', async () => {
        let fails = true;
        const { asked, source } = filmsOf(() => fails ? new Error('offline') : { status: 'dropped', reason: 'passed' });
        const screen = await renderSuite(createWorkflowSuiteRunFixture({ state: 'succeeded', sizes: SIZES, tests: [at('a', 'Checkout', 'passed', 'passed', 'passed')] }), { suiteFilms: source });
        await screen.pressByTestIdAsync('workflow-run-suite-view:replay');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflowSuites.recording.unreadable'));
        fails = false;
        await screen.pressByTestIdAsync('workflow-run-suite-replay-missing-action');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflowSuites.recording.passedNotKept'));
        expect(asked).toEqual(['test-a-0', 'test-a-0']);
    });
});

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
