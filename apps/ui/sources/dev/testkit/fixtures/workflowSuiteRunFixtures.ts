import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowAcceptedTestSelectionV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import {
    WorkflowProgressEnvelopeV1Schema,
    type WorkflowInvocationLifecycleV1,
    type WorkflowProgressEnvelopeV1,
    type WorkflowRunInvocationIndexV1,
    type WorkflowTestOutcomeV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_BROWSER_SIZE_INPUT_V1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from './workflowRunFixtures';

type SuiteTest = Readonly<{
    id: string;
    name?: string;
    /** `running`/`waiting` while the Run goes on; `not_chosen` when its selection left the test out. */
    /** `uncertain`: its computer restarted in the middle of the step; `stopped`: a person stopped the Run there. Neither records an outcome. */
    outcome: WorkflowTestOutcomeV1 | 'running' | 'waiting' | 'not_chosen' | 'uncertain' | 'stopped';
    /** What the step that stopped the test left behind. */
    /** `message: null`: the step recorded its code alone. */
    stop?: Readonly<{ code: string; message?: string | null; stderr?: string; failureCause?: ActionFailureCauseV1; execution?: WorkflowProgressEnvelopeV1['execution'] }>;
    seconds?: number;
    /** A step with id `check`: what the test does where it can fail. */
    check?: WorkflowBlock;
    /** The data rows the suite repeats the test with, each with its own outcome. */
    rows?: readonly Omit<SuiteTest, 'id' | 'name' | 'rows'>[];
}>;

const LIFECYCLE: Readonly<Record<SuiteTest['outcome'], WorkflowInvocationLifecycleV1 | null>> = {
    passed: 'completed', flaky: 'completed', failed: 'failed', not_set_up: 'failed', skipped: 'skipped',
    running: 'running', uncertain: 'outcome_uncertain', stopped: 'cancelled', not_run: null, waiting: null, not_chosen: null,
};

const START_MS = Date.parse('2026-12-29T03:00:00.000Z');

function command(id: string, name: string): WorkflowBlock {
    return { kind: 'action', id, name, actionId: 'machine.command.run', input: {} } as WorkflowBlock;
}

/** `check`: the step a failed test stops at, when it isn't a command. */
function testDefinition(check?: WorkflowBlock, alwaysAtEnd?: readonly WorkflowBlock[]): WorkflowDefinitionV1 {
    return createWorkflowDefinitionFixture({ purpose: 'test', ...(alwaysAtEnd ? { alwaysAtEnd } : {}), blocks: [
        { kind: 'group', id: 'setup', purpose: 'setup', body: [command('seed', 'Seed the shop')] } as WorkflowBlock,
        check ?? command('check', 'Check the page'),
    ] });
}

/**
 * A suite's Run as its owners hand it to the App: the frozen definition, the invocation records with their opened
 * progress, and the outcomes `workflow.run.summaries` answers. `sharedSetup` is the suite's own Setup step.
 */
export function createWorkflowSuiteRunFixture(input: Readonly<{
    id?: string;
    tests: readonly SuiteTest[];
    /** The browser sizes the suite runs every test at: each test then has one row per size. */
    sizes?: readonly Readonly<{ name: string; width: number; height: number }>[];
    state: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'skipped' | 'outcome_uncertain';
    errorCode?: string;
    skippedReason?: string;
    sharedSetup?: Readonly<{ stop?: SuiteTest['stop'] }>;
    /** A step that always runs at the end, of the suite or of each test, and whether the Run reached the suite's. */
    atEnd?: Readonly<{ of: 'suite' | 'tests'; entered?: true }>;
    selection?: WorkflowAcceptedTestSelectionV1;
    /** The service, method and address the app asked for with no prepared answer. */
    unanswered?: string;
}>) {
    const runId = input.id ?? 'run-suite';
    const ref = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    const call = (test: SuiteTest, index: number): WorkflowBlock => ({
        kind: 'workflow', id: test.id, ...(test.name === undefined ? {} : { name: test.name }), workflowRef: ref(index), input: {},
    } as WorkflowBlock);
    const sizes = input.sizes;
    const sizesLoop = (body: readonly WorkflowBlock[]) => ({
        kind: 'loop', id: 'browser-sizes', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
            items: { kind: 'literal', value: sizes!.map(({ name, width, height }) => ({ name, emulation: { kind: 'custom', width, height } })) } },
        body: body.map((block) => ({ ...block, input: { [WORKFLOW_BROWSER_SIZE_INPUT_V1]: { kind: 'item', field: 'value', path: ['emulation'] } } })),
    } as unknown as WorkflowBlock);
    const definition = createWorkflowDefinitionFixture({
        purpose: 'suite',
        ...(input.atEnd?.of === 'suite' ? { alwaysAtEnd: [command('stop-app', 'Stop the app')] } : {}),
        blocks: [
            ...(input.sharedSetup ? [{ kind: 'group', id: 'shared-setup', purpose: 'setup', body: [command('start-app', 'Start the app')] } as WorkflowBlock] : []),
            ...sizes ? [sizesLoop(input.tests.map(call))] : input.tests.map((test, index): WorkflowBlock => test.rows === undefined ? call(test, index) : ({
                kind: 'loop', id: `${test.id}-rows`, repetition: { kind: 'items',
                    items: { kind: 'literal', value: test.rows.map((_, row) => `row ${row + 1}`) }, execution: 'sequential', failurePolicy: 'collect_outcomes' },
                body: [call(test, index)],
            } as unknown as WorkflowBlock)),
        ],
    });
    const invocations: WorkflowRunInvocationIndexV1[] = [];
    const progressById = new Map<string, WorkflowProgressEnvelopeV1>();
    const memberResults: WorkflowSuiteMemberResultV1[] = [];
    let clock = START_MS;
    const add = (row: Readonly<{ id: string; parent: string | null; path: Readonly<{ blockId: string; scope: readonly unknown[] }>; blockKind: string;
        lifecycle: WorkflowInvocationLifecycleV1; seconds?: number; extra?: Readonly<Record<string, unknown>> }>) => {
        const startedAt = new Date(clock).toISOString();
        const finishedAt = new Date(clock + (row.seconds ?? 1) * 1000).toISOString();
        invocations.push(createWorkflowInvocationIndexFixture({ id: row.id, runId, parentRecordId: row.parent,
            sequence: String(invocations.length), memberOrdinal: String(invocations.length), lifecycle: row.lifecycle,
            createdAt: startedAt, updatedAt: finishedAt }));
        progressById.set(row.id, WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', invocationPath: row.path, blockKind: row.blockKind, attempt: '0',
            logicalInvocationRecordId: row.id,
            timing: { startedAt, ...(row.lifecycle === 'running' ? {} : { finishedAt }) }, ...row.extra,
        }));
    };
    const stopExtra = (stop: SuiteTest['stop']) => ({
        reason: { code: stop?.code ?? 'command_failed', ...(stop?.message === null ? {} : { message: stop?.message ?? 'The command failed.' }), ...(stop?.failureCause ? { failureCause: stop.failureCause } : {}) },
        ...(stop?.execution ? { execution: stop.execution } : {}),
        ...(stop?.stderr === undefined ? {} : { result: { exitCode: 1, stdout: '', stderr: stop.stderr } }),
    });
    add({ id: 'root', parent: null, path: { blockId: '$root', scope: [] }, blockKind: 'root',
        lifecycle: input.state === 'succeeded' ? 'completed' : input.state,
        ...(input.unanswered === undefined ? {} : { extra: { reason: { code: 'browser_request_unanswered', message: input.unanswered } } }) });
    if (input.sharedSetup) {
        const stop = input.sharedSetup.stop;
        const lifecycle = stop ? 'failed' : 'completed';
        add({ id: 'shared-setup', parent: 'root', path: { blockId: 'shared-setup', scope: [] }, blockKind: 'group', lifecycle,
            ...(stop ? { extra: { reason: { code: 'workflow_not_set_up', message: 'The test setup failed.' } } } : {}) });
        add({ id: 'start-app', parent: 'shared-setup', path: { blockId: 'start-app', scope: [] }, blockKind: 'action', lifecycle, seconds: 9,
            ...(stop ? { extra: stopExtra(stop) } : {}) });
    }
    const addTest = (test: Omit<SuiteTest, 'rows'>, index: number, parent: string, key: string, scope: readonly unknown[], row?: WorkflowSuiteMemberResultV1['row']) => {
        const lifecycle = LIFECYCLE[test.outcome];
        if (lifecycle !== null) {
            const stop = test.outcome === 'not_set_up' ? { at: 'seed', code: 'workflow_not_set_up', message: 'The test setup failed.' }
                : test.outcome === 'uncertain' ? { at: 'check', code: 'outcome_uncertain', message: 'outcome_uncertain' }
                : test.outcome === 'failed' ? { at: 'check', code: 'workflow_tests_failed', message: 'One or more tests failed.' } : null;
            const inside = [...scope, { kind: 'workflow', blockId: test.id }];
            add({ id: key, parent, path: { blockId: test.id, scope }, blockKind: 'workflow', lifecycle, seconds: test.seconds ?? 12,
                ...(stop ? { extra: { reason: { code: stop.code, message: stop.message } } } : {}) });
            if (lifecycle !== 'skipped') {
                const setupLifecycle = test.outcome === 'not_set_up' ? 'failed' : 'completed';
                add({ id: `${key}-setup`, parent: key, path: { blockId: 'setup', scope: inside }, blockKind: 'group', lifecycle: setupLifecycle,
                    ...(setupLifecycle === 'failed' ? { extra: { reason: { code: 'workflow_not_set_up', message: 'The test setup failed.' } } } : {}) });
                add({ id: `${key}-seed`, parent: `${key}-setup`, path: { blockId: 'seed', scope: inside }, blockKind: 'action', lifecycle: setupLifecycle,
                    ...(setupLifecycle === 'failed' ? { extra: stopExtra(test.stop) } : {}) });
                if (setupLifecycle === 'completed') add({ id: `${key}-check`, parent: key, path: { blockId: 'check', scope: inside }, blockKind: 'action',
                    lifecycle, ...(test.outcome === 'failed' ? { extra: stopExtra(test.stop) }
                        : test.outcome === 'uncertain' ? { extra: { reason: { code: 'outcome_uncertain', message: 'outcome_uncertain' } } } : {}) });
            }
            clock += (test.seconds ?? 12) * 1000;
        }
        const settled = test.outcome !== 'running' && test.outcome !== 'waiting' && test.outcome !== 'uncertain' && test.outcome !== 'stopped';
        if (settled) memberResults.push({ workflowRef: ref(index), blockId: test.id, ...(row ? { row } : {}),
            outcome: test.outcome === 'not_chosen' ? 'skipped' : test.outcome as WorkflowTestOutcomeV1,
            ...(lifecycle === null ? {} : { invocationId: key }), at: new Date(clock).toISOString() });
    };
    if (sizes) add({ id: 'browser-sizes', parent: 'root', path: { blockId: 'browser-sizes', scope: [] }, blockKind: 'loop', lifecycle: 'completed' });
    sizes?.forEach((_, sizeIndex) => {
        const marker = { kind: 'iteration', blockId: 'browser-sizes', index: sizeIndex } as const;
        const frame = `browser-sizes-${sizeIndex}`;
        add({ id: frame, parent: 'browser-sizes', path: { blockId: 'browser-sizes', scope: [marker] }, blockKind: 'loop', lifecycle: 'completed',
            extra: { frame: { ownerBlockId: 'browser-sizes', source: { kind: 'item', index: String(sizeIndex) } } } });
        input.tests.forEach((test, index) => addTest({ ...test.rows?.[sizeIndex] ?? test, id: test.id }, index, frame, `test-${test.id}-${sizeIndex}`, [marker],
            [{ blockId: 'browser-sizes', index: sizeIndex }]));
    });
    if (!sizes) input.tests.forEach((test, index) => {
        if (test.rows === undefined) return addTest(test, index, 'root', `test-${test.id}`, []);
        const loop = `${test.id}-rows`;
        add({ id: loop, parent: 'root', path: { blockId: loop, scope: [] }, blockKind: 'loop', lifecycle: 'completed' });
        test.rows.forEach((row, rowIndex) => {
            const marker = { kind: 'iteration', blockId: loop, index: rowIndex } as const;
            const frame = `${loop}-${rowIndex}`;
            add({ id: frame, parent: loop, path: { blockId: loop, scope: [marker] }, blockKind: 'loop', lifecycle: 'completed',
                extra: { frame: { ownerBlockId: loop, source: { kind: 'item', index: String(rowIndex) } } } });
            addTest({ ...row, id: test.id }, index, frame, `test-${test.id}-${rowIndex}`, [marker], [{ blockId: loop, index: rowIndex }]);
        });
    });
    if (input.atEnd?.entered) add({ id: 'stop-app', parent: 'root', path: { blockId: 'stop-app', scope: [] }, blockKind: 'action', lifecycle: 'outcome_uncertain' });
    const ended = input.state !== 'running';
    return {
        run: createWorkflowRunSummaryFixture({ id: runId, state: input.state, workflowCustodyState: ended ? 'settled' : 'pending',
            origin: { kind: 'direct' }, errorCode: input.errorCode ?? null,
            ...(input.skippedReason === undefined ? {} : { skippedReason: input.skippedReason }),
            availability: { pause: !ended, cancel: !ended }, createdAt: new Date(START_MS).toISOString(),
            updatedAt: new Date(clock).toISOString(), finishedAt: ended ? new Date(clock).toISOString() : null } as Parameters<typeof createWorkflowRunSummaryFixture>[0]),
        definition,
        frozenChildren: Object.fromEntries(input.tests.map((test, index) => [ref(index), testDefinition(test.check,
            input.atEnd?.of === 'tests' ? [command('sign-out', 'Sign out')] : undefined)])),
        invocations,
        progressById,
        memberResults,
        selection: input.selection,
        firstFailedInvocationId: invocations.find((row) => row.lifecycle === 'failed' && row.id !== 'root')?.id ?? null,
    };
}

export type WorkflowSuiteRunFixture = ReturnType<typeof createWorkflowSuiteRunFixture>;
