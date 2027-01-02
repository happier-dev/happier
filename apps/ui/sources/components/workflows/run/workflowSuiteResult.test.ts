import { describe, expect, it, vi } from 'vitest';

import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';

import { projectWorkflowInvocationStructure } from './workflowInvocationStructure';
import { countWorkflowSuiteTests, describeWorkflowSuiteBasis, describeWorkflowSuiteOutcome, describeWorkflowTestOutcome, listWorkflowSuiteSizes, projectWorkflowRecordedStatuses, projectWorkflowSuiteTests } from './workflowSuiteResult';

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

    it.each([1, 2])('names rows from %i saved Run sizes before invocation rows are available', count => {
        const rows = ([{ outcome: 'passed' }, { outcome: 'failed' }] as const).slice(0, count);
        const { definition, memberResults } = createWorkflowSuiteRunFixture({
            state: 'failed', tests: [{ id: 'pay', outcome: 'failed', rows }],
        });
        const blocks = definition.blocks.map(block => block.kind === 'loop' && block.repetition.kind === 'items'
            ? { ...block, repetition: { ...block.repetition, items: {
                kind: 'literal' as const, value: [
                    { name: 'Phone', emulation: { kind: 'custom', width: 390, height: 844 } },
                    { name: '900 x 700', emulation: { kind: 'custom', width: 900, height: 700 } },
                ].slice(0, count),
            } }, body: block.body.map(member => member.kind === 'workflow' ? { ...member, input: {
                ...member.input, browser_size: { kind: 'item' as const, field: 'value' as const, path: ['emulation'] },
            } } : member) } : block);
        const tests = projectWorkflowSuiteTests({ definition: { ...definition, blocks }, settled: true,
            memberResults, invocations: [], structure: new Map() });
        expect(tests).toMatchObject([
            { rowLabel: 'Phone', status: 'passed' }, { rowLabel: '900 x 700', status: 'failed' },
        ].slice(0, count));
    });

    const SIZES = [{ name: 'Phone', width: 412, height: 839 }, { name: '900 x 700', width: 900, height: 700 }, { name: 'Till', width: 1024, height: 600 }];
    const places = (tests: ReturnType<typeof project>['tests']) => tests.map(({ blockId, rowLabel, status }) => [blockId, rowLabel, status]);

    it('counts every test at every size from the start, before any of them began', () => {
        const { counts, tests } = project({ state: 'running', sizes: SIZES, tests: [
            { id: 'a', outcome: 'running', rows: [{ outcome: 'passed' }, { outcome: 'running' }, { outcome: 'waiting' }] }, { id: 'b', outcome: 'waiting' }] });
        expect(places(tests)).toEqual([['a', 'Phone', 'passed'], ['a', '900 x 700', 'running'], ['a', 'Till', 'waiting'],
            ['b', 'Phone', 'waiting'], ['b', '900 x 700', 'waiting'], ['b', 'Till', 'waiting']]);
        expect(counts).toMatchObject({ total: 6, done: 1 });
    });

    it('says at which sizes a stopped Run never got to a test, and claims nothing before the outcomes are read', () => {
        const input = { state: 'cancelled', sizes: SIZES, tests: [
            { id: 'a', outcome: 'passed', rows: [{ outcome: 'passed' }, { outcome: 'stopped' }, { outcome: 'waiting' }] }] } as const;
        expect(places(project(input).tests)).toEqual([['a', 'Phone', 'passed'], ['a', '900 x 700', 'stopped'], ['a', 'Till', 'not_run']]);
        expect(project(input, false).tests.at(-1)?.status).toBeNull();
    });

    it('keeps the sizes a person left out of the Run apart from those it did not reach', () => {
        const { counts, tests } = project({ state: 'running', sizes: SIZES,
            selection: { request: { kind: 'failed_in_run', runId: 'before' }, testBlockIds: ['a', 'b', 'c'],
                tests: [{ blockId: 'a', scope: [{ kind: 'iteration', blockId: 'browser-sizes', index: 1 }] }, { blockId: 'b' }] },
            tests: [{ id: 'a', outcome: 'waiting' }, { id: 'b', outcome: 'waiting' }, { id: 'c', outcome: 'waiting' }] });
        expect(tests.map(({ blockId, rowIndex, status }) => [blockId, rowIndex, status])).toEqual([
            ['a', 0, 'not_chosen'], ['a', 1, 'waiting'], ['a', 2, 'not_chosen'], ['b', 0, 'waiting'], ['b', 1, 'waiting'], ['b', 2, 'waiting'], ['c', null, 'not_chosen']]);
        expect(counts.total).toBe(4);
    });

    it('names each size once, with its width unless the name says it', () => {
        const { definition } = project({ state: 'succeeded', sizes: SIZES, tests: [{ id: 'a', outcome: 'passed' }] });
        expect(listWorkflowSuiteSizes(definition).map(({ index, name, width }) => [index, name, width])).toEqual([
            [0, 'Phone', expect.stringContaining('412')], [1, '900 \u00d7 700', null], [2, 'Till', expect.stringContaining('1024')]]);
        expect(listWorkflowSuiteSizes(project({ state: 'succeeded', tests: [{ id: 'a', outcome: 'passed', rows: [{ outcome: 'passed' }, { outcome: 'passed' }] }] }).definition)).toEqual([]);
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

    it.each([
        ['waiting_for_review', { dateOnly: true }, 'workflows.review.waitUntil', 'clock'],
        ['skipped', {}, 'workflows.review.noAnswer', 'minus-circle'],
        ['skipped', { dateOnly: true }, 'workflows.review.waitedUntil', 'check-circle'],
    ] as const)('says the date of a Wait instead of its lifecycle: %s %j', (lifecycle, wait, label, icon) => {
        const id = 'pause';
        const status = projectWorkflowRecordedStatuses({ definition: null, reviewers: new Map(), tests: [], structure: new Map(),
            invocations: [createWorkflowInvocationIndexFixture({ id, lifecycle, waitDateOnly: 'dateOnly' in wait ? true : undefined })],
            progressById: new Map([[id, { blockKind: 'wait', wait: { waitEndsAt: '2035-02-04T09:00:00.000Z', ...wait } } as unknown as WorkflowProgressEnvelopeV1]]),
        }).get(id);
        expect(status).toMatchObject({ variant: 'neutral', named: true, marker: { icon } });
        expect(status?.label.split(':')[0]).toBe(label);
    });

    it.each([
        ['a question', { execution: { kind: 'session' } }, 'tools.askUserQuestion.trayWaits'],
        ['a permission', { execution: { kind: 'session' }, sessionPermissionPending: true }, undefined],
        ['an approval of an Action', { execution: { kind: 'action' } }, undefined],
    ] as const)('says that a step waits for an answer only for %s of its Session', (_name, progress, label) => {
        const statuses = projectWorkflowRecordedStatuses({ definition: null, reviewers: new Map(), tests: [], structure: new Map(),
            invocations: [createWorkflowInvocationIndexFixture({ id: 'held', lifecycle: 'waiting_for_approval' })],
            progressById: new Map([['held', { blockKind: 'step', ...progress } as unknown as WorkflowProgressEnvelopeV1]]) });
        expect(statuses.get('held')?.label).toBe(label);
    });

    const blocker = (machineId: string, reason: 'machine_busy' | 'session_target_reached' = 'machine_busy') => ({ machineId, reason });
    it.each([
        ['one busy computer', [blocker('m1')], 'busy:{"names":"Studio","count":1}'],
        ['one at its limit', [blocker('m1', 'session_target_reached')], 'sessionLimit:{"names":"Studio","count":1}'],
        ['both causes', [blocker('m1'), blocker('m2', 'session_target_reached')], 'busy:{"names":"Studio","count":1} · workflows.run.roomWait.sessionLimit:{"names":"Laptop","count":1}'],
        ['one that is off', [blocker('m1'), blocker('m3')], 'busy:{"names":"Studio","count":1} · workflows.run.roomWait.offline:{"names":"Attic","count":1}'],
        ['one this person can’t name', [blocker('gone')], 'busy:{"names":"workflows.run.roomWait.unnamed:{\\"count\\":1}","count":1}'],
    ])('names the computers a step waits for: %s', (_name, blockers, reason) => {
        const id = 'step';
        const status = (poolCapacityWait?: unknown) => projectWorkflowRecordedStatuses({ definition: null, reviewers: new Map(), tests: [], structure: new Map(),
            invocations: [createWorkflowInvocationIndexFixture({ id, lifecycle: 'waiting_for_capacity' })], roomWaitMachines: { names: { m1: 'Studio', m2: 'Laptop', m3: 'Attic' }, offlineIds: ['m3'] },
            progressById: new Map([[id, { blockKind: 'step', poolCapacityWait } as unknown as WorkflowProgressEnvelopeV1]]) }).get(id);
        expect(status({ kind: 'waiting_for_capacity', poolId: 'pool', blockers })).toMatchObject({ detail: 'workflows.run.roomWait.title',
            label: `workflows.run.roomWait.title · workflows.run.roomWait.${reason}`, reason: `workflows.run.roomWait.${reason}`, variant: 'neutral', named: true, marker: { icon: 'hourglass' } });
        // The Workflow's own limit has no computer to name and keeps the lifecycle's word.
        expect(status()).toBeUndefined();
    });

    it('names the start of a Session after its approval hold is released', () => {
        const id = 'start';
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', invocationPath: { blockId: id, scope: [] }, blockKind: 'action', attempt: '0',
            logicalInvocationRecordId: id, execution: {
                kind: 'action', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, actionRequestId: 'request', localInputId: 'request',
                input: { creationKey: 'request' }, awaitedOperations: [{ key: 'startup', serverId: 'home', machineId: 'computer', operationId: 'op' }],
            },
        });
        const status = (lifecycle: 'running' | 'waiting_for_approval' | 'completed') => projectWorkflowRecordedStatuses({
            definition: null, reviewers: new Map(), tests: [], structure: new Map(),
            invocations: [createWorkflowInvocationIndexFixture({ id, lifecycle })], progressById: new Map([[id, progress]]),
        }).get(id);
        expect(status('waiting_for_approval')).toBeUndefined();
        expect(status('running')).toMatchObject({ label: 'workflows.start.starting' });
        expect(status('completed')).toBeUndefined();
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

it.each([
    ['source', 'sourceUnavailable', 'notPosted', 'notConnected'],
    ['pending', 'head_advanced', 'notPosted', 'newerCommit'],
    ['pending', 'state_changed', 'notPosted', 'closed'],
    ['source', 'pull_request_approval_replay_unavailable', 'notPosted', 'otherComputer'],
    ['pending', 'plugin_action_unavailable', 'notPosted', 'turnedOff'],
    ['source', 'something_new', 'notPosted', 'notReached'],
    // Only the first update is known to have failed; the final one may have arrived.
    ['pending', 'pull_request_publication_uncertain', 'unclear', 'startUnconfirmed'],
] as const)('says beside the pull request why its result may be missing (%s, %s)', (phase, code, value, detail) => {
    const pullRequest = { title: '#128 Faster checkout', repository: 'acme/shop' };
    const facts = describeWorkflowSuiteBasis({ pullRequest, publication: { phase, code }, branch: null, commit: null, address: null }, []);
    expect(facts.map(fact => fact.key)).toEqual(['pullRequest', 'publication']);
    expect(facts[1]).toMatchObject({ value: `workflowSuites.publication.${value}`, detail: `workflowSuites.publication.${detail}` });
    expect(JSON.stringify(facts)).not.toContain(code);
});
