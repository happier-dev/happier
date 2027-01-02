import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunAcceptedContextV1, WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowPullRequestPublicationDiagnosticV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowAcceptedTestSelectionV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import {
    isWorkflowNotSetUpCodeV1,
    type WorkflowInvocationPathV1,
    type WorkflowProgressEnvelopeV1,
    type WorkflowRunInvocationIndexV1,
    type WorkflowTestOutcomeV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { isTerminalWorkflowInvocationLifecycle } from '@/components/work/status/resolveWorkStatusTone';
import { describeBrowserSize } from '@/components/browser/browserSizePresentation';
import type { IconName } from '@/components/ui/icons/Icon';
import type { RecordFact } from '@/components/ui/lists/RecordFacts';
import { createWorkflowSuiteSizeLabelReader, readSuiteTestRows } from '@/sync/domains/workflows/workflowSuiteTestGroups';
import { t, type TranslationKeyNoParams } from '@/text';

import {
    describeWorkflowInvocationLifecycle,
    describeWorkflowRoomWaitStatus,
    type WorkflowRoomWaitMachines,
    describeWorkflowWaitDateStatus,
    isWorkflowQuestionHold,
    NOT_SET_UP_MARKER,
    type WorkflowRecordedStatus,
} from '../presentation/workflowLifecyclePresentation';
import { readWorkflowAuthoredWait, type WorkflowInvocationStructureEntry } from './workflowInvocationStructure';

/**
 * One test's state in a suite's Run: its recorded outcome, or where it stands while the Run goes on. A test the Run
 * ended in the middle of never gets an outcome: `stopped` by a person, or `uncertain` after its computer restarted.
 * `null` is a settled test whose outcome has not been read yet; it is never guessed from a lifecycle.
 */
export type WorkflowSuiteTestStatus = WorkflowTestOutcomeV1 | 'running' | 'waiting' | 'not_chosen' | 'stopped' | 'uncertain';

/** Lifecycles that end a test without an outcome, so none is still to be read. */
const ENDED_WITHOUT_OUTCOME: Partial<Record<WorkflowRunInvocationIndexV1['lifecycle'], WorkflowSuiteTestStatus>> = {
    cancelled: 'stopped', outcome_uncertain: 'uncertain',
};

export type WorkflowSuiteTest = Readonly<{
    key: string;
    blockId: string;
    /** The data row the test ran with (zero-based), when the suite repeats it. */
    rowIndex: number | null;
    rowLabel?: string;
    status: WorkflowSuiteTestStatus | null;
    /** The attempt that decided it, absent for a test the Run never entered. */
    invocationId: string | null;
    /** The step inside the test that stopped it, when its record is loaded. */
    stoppedInvocationId: string | null;
}>;

type Scope = WorkflowInvocationPathV1['scope'];

function iterationKey(scope: Scope): string {
    return scope.flatMap((marker) => marker.kind === 'iteration' ? [`${marker.blockId}:${marker.index}`] : []).join('/');
}

/** A browser size the suite runs its tests at. */
export type WorkflowSuiteSize = Readonly<{
    /** Its place among the sizes: the `rowIndex` of the tests that ran at it. */
    index: number;
    icon: IconName;
    name: string;
    /** "412 px", unless the name already says it. */
    width: string | null;
}>;

/** A size nobody named is stored under its two sides. */
const SIDES = /^(\d+) [x\u00d7] (\d+)$/u;

/** The browser sizes every test of the suite runs at, as its author listed them; none for a suite without them. */
export function listWorkflowSuiteSizes(definition: WorkflowDefinitionV1): readonly WorkflowSuiteSize[] {
    return (readSuiteTestRows(definition).sizes?.sizes ?? []).map((size, index) => {
        const described = describeBrowserSize(size);
        const own = size.name !== undefined && !SIDES.test(size.name) ? size.name : null;
        return { index, icon: described.icon, name: own ?? described.name,
            width: own === null ? described.width : t('reviewWalkthrough.detail.tryIt.width', { width: size.width }) };
    });
}

/**
 * Every test of a suite's Run in authored order. The outcomes are the owner's (`workflow.run.summaries`); the
 * loaded invocations only say what is running now and where a test's own record is. A suite with browser sizes has
 * one entry for each test and size from the start, so its total never grows while it runs.
 */
export function projectWorkflowSuiteTests(params: Readonly<{
    definition: WorkflowDefinitionV1;
    settled: boolean;
    memberResults: readonly WorkflowSuiteMemberResultV1[] | null;
    selection?: WorkflowAcceptedTestSelectionV1;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
}>): readonly WorkflowSuiteTest[] {
    const authored = listWorkflowSuiteTestsV1(params.definition).map((test) => test.id);
    const isTest = new Set(authored);
    const chosen = params.selection ? new Set(params.selection.tests.map((test) => test.blockId)) : null;
    const results = new Map<string, Map<string, WorkflowSuiteMemberResultV1>>();
    for (const result of params.memberResults ?? []) {
        if (!isTest.has(result.blockId)) continue;
        const rows = results.get(result.blockId) ?? new Map<string, WorkflowSuiteMemberResultV1>();
        rows.set((result.row ?? []).map((row) => `${row.blockId}:${row.index}`).join('/'), result);
        results.set(result.blockId, rows);
    }
    const current = new Map<string, Map<string, WorkflowRunInvocationIndexV1>>();
    const stopped = new Map<string, string>();
    for (const invocation of params.invocations) {
        if (invocation.lifecycle === 'superseded') continue;
        const entry = params.structure.get(invocation.id);
        const path = entry?.invocationPath;
        if (!entry || !path) continue;
        const nested = path.scope.findIndex((marker) => marker.kind === 'workflow');
        if (nested === -1) {
            if (entry.isFrame || !isTest.has(path.blockId)) continue;
            const rows = current.get(path.blockId) ?? new Map<string, WorkflowRunInvocationIndexV1>();
            rows.set(iterationKey(path.scope), invocation);
            current.set(path.blockId, rows);
        } else if (invocation.lifecycle === 'failed' && entry.coverageKind === 'executable') {
            const key = `${path.scope[nested]!.blockId}|${iterationKey(path.scope.slice(0, nested))}`;
            if (!stopped.has(key)) stopped.set(key, invocation.id);
        }
    }
    const sizeLabelOf = createWorkflowSuiteSizeLabelReader(params.definition);
    const sizes = readSuiteTestRows(params.definition).sizes;
    const sizeKeys = sizes?.sizes.map((_, index) => `${sizes.block.id}:${index}`) ?? [];
    /** The selection names this test at other sizes only. */
    const leftOut = (blockId: string, rowKey: string) => {
        const asked = params.selection?.tests.filter((test) => test.blockId === blockId) ?? [];
        return asked.length > 0 && asked.every((test) => test.scope !== undefined && iterationKey(test.scope) !== rowKey);
    };
    const untouched = !params.settled ? 'waiting' : params.memberResults ? 'not_run' : null;
    return authored.flatMap((blockId): WorkflowSuiteTest[] => {
        const test = (rowKey: string, rowIndex: number | null, status: WorkflowSuiteTest['status'], invocationId: string | null,
            rowLabel?: string): WorkflowSuiteTest => ({
            key: `${blockId}|${rowKey}`, blockId, rowIndex, status, invocationId, ...(rowLabel === undefined ? {} : { rowLabel }),
            stoppedInvocationId: status === 'failed' || status === 'not_set_up' ? stopped.get(`${blockId}|${rowKey}`) ?? null : null,
        });
        if (chosen !== null && !chosen.has(blockId)) return [test('', null, 'not_chosen', null)];
        const read = results.get(blockId);
        const live = current.get(blockId);
        // An answer for the test as a whole stands for every size it never reached.
        const whole = sizeKeys.length > 0 ? read?.get('') : undefined;
        const rowKeys = [...new Set([...sizeKeys, ...read?.keys() ?? [], ...live?.keys() ?? []])].filter((key) => sizeKeys.length === 0 || key !== '');
        if (rowKeys.length === 0) return [test('', null, untouched, null)];
        return rowKeys.map((rowKey) => {
            const invocation = live?.get(rowKey);
            const result = read?.get(rowKey) ?? (invocation === undefined ? whole : undefined);
            const index = rowKey === '' ? null : Number(rowKey.slice(rowKey.lastIndexOf(':') + 1));
            const rowLabel = sizeLabelOf(result?.row ?? (sizes && index !== null ? [{ blockId: sizes.block.id, index }] : undefined));
            if (result === undefined && invocation === undefined) {
                return test(rowKey, index, leftOut(blockId, rowKey) ? 'not_chosen' : untouched, null, rowLabel);
            }
            const running = invocation !== undefined && !isTerminalWorkflowInvocationLifecycle(invocation.lifecycle);
            const status = running && !params.settled
                ? invocation.lifecycle === 'pending' || invocation.lifecycle === 'waiting_for_capacity' ? 'waiting' : 'running'
                : result?.outcome === 'skipped' && params.selection ? 'not_chosen' : result?.outcome ?? null;
            const ended = params.settled && params.memberResults !== null && invocation ? ENDED_WITHOUT_OUTCOME[invocation.lifecycle] ?? null : null;
            return test(rowKey, index, status ?? ended, invocation?.id ?? result?.invocationId ?? null, rowLabel);
        }).sort((left, right) => (left.rowIndex ?? 0) - (right.rowIndex ?? 0));
    });
}

export type WorkflowSuiteCounts = Readonly<Record<WorkflowSuiteTestStatus, number> & {
    /** The tests this Run was asked for; the ones left out on purpose are not among them. */
    total: number;
    /** Those that came to an end of their own. */
    done: number;
    /** False while a settled test's outcome is still being read. */
    known: boolean;
}>;

export function countWorkflowSuiteTests(tests: readonly WorkflowSuiteTest[]): WorkflowSuiteCounts {
    const counts: Record<WorkflowSuiteTestStatus, number> = {
        passed: 0, flaky: 0, failed: 0, not_set_up: 0, skipped: 0, not_run: 0, running: 0, waiting: 0, not_chosen: 0, stopped: 0, uncertain: 0,
    };
    for (const test of tests) if (test.status !== null) counts[test.status] += 1;
    return {
        ...counts,
        total: tests.length - counts.not_chosen,
        done: counts.passed + counts.flaky + counts.failed + counts.not_set_up,
        known: tests.every((test) => test.status !== null),
    };
}

/** What a finished suite shows first: what is wrong with the app, then what could not be tested, then the rest. */
const SETTLED_ORDER: Readonly<Record<WorkflowSuiteTestStatus, number>> = {
    failed: 0, not_set_up: 1, flaky: 2, uncertain: 3, stopped: 3, running: 3, waiting: 3, passed: 4, not_run: 5, skipped: 6, not_chosen: 7,
};

/** Rows never move while the Run goes on, so nothing changes place under the pointer. */
export function orderWorkflowSuiteTests<T extends WorkflowSuiteTest>(tests: readonly T[], settled: boolean): readonly T[] {
    return settled ? [...tests].sort((left, right) => (left.status === null ? 3 : SETTLED_ORDER[left.status])
        - (right.status === null ? 3 : SETTLED_ORDER[right.status])) : tests;
}

/** The Run's headline: the words it leads with, and the rest of the sentence. */
export type WorkflowSuiteHeadline = Readonly<{ word: string; sentence: string }>;

/**
 * How a suite's Run ended, from its tests. `null` leaves the Run's own words: nothing is known about the tests yet,
 * or the Run ended some other way (it is asked to stop, it waits for the person, it was interrupted).
 */
export function describeWorkflowSuiteOutcome(params: Readonly<{
    run: Readonly<{ state: string; errorCode?: string | null; skippedReason?: string | null }>;
    counts: WorkflowSuiteCounts;
    /** The setup step that stopped the tests, by name. */
    stoppedStep: string | null;
}>): WorkflowSuiteHeadline | null {
    const { counts, run } = params;
    const lines = (word: string, ...rest: readonly (string | null)[]): WorkflowSuiteHeadline =>
        ({ word, sentence: rest.filter((part): part is string => part !== null).join(' ') });
    if (run.state === 'skipped') {
        return run.skippedReason === 'no_matching_tests' || run.errorCode === 'no_matching_tests'
            ? lines(t('workflowSuites.headline.nothingMatched'), t('workflowSuites.headline.nothingRan')) : null;
    }
    if (run.state === 'running') {
        return counts.done === 0 ? null : lines(t('workflowSuites.word.running'),
            t('workflowSuites.headline.doneSoFar', { done: counts.done, total: counts.total }),
            counts.failed === 0 ? null : t('workflowSuites.headline.failedSoFar', { count: counts.failed }));
    }
    if (!counts.known) return null;
    const notSetUp = counts.not_set_up === 0 ? null : t('workflowSuites.headline.couldNotStart', { count: counts.not_set_up });
    if (run.state === 'cancelled') return lines(t('workflowSuites.word.stopped'),
        t('workflowSuites.headline.finishedBefore', { done: counts.done, total: counts.total }),
        counts.failed === 0 ? null : t('workflowSuites.headline.failedSoFar', { count: counts.failed }));
    if (run.state === 'succeeded') return counts.passed + counts.flaky !== counts.total || counts.total === 0 ? null
        : lines(t('workflowSuites.headline.allPassed', { count: counts.total }),
            counts.flaky === 0 ? null : t('workflowSuites.headline.secondTry', { count: counts.flaky }));
    if (run.state !== 'failed') return null;
    if (counts.failed > 0) return lines(t('workflowSuites.headline.failed', { count: counts.failed, total: counts.total }), notSetUp);
    if (!isWorkflowNotSetUpCodeV1(run.errorCode)) return null;
    const passed = counts.passed + counts.flaky;
    return lines(t('workflowSuites.word.notSetUp'), ...notSetUp !== null
        ? [notSetUp, passed === 0 ? null : t('workflowSuites.headline.othersPassed', { count: passed })]
        : passed > 0 ? [t('workflowSuites.headline.passedButUnanswered', { count: passed })]
            : [params.stoppedStep === null ? t('workflowSuites.headline.noTestRan')
                : t('workflowSuites.headline.stepStoppedAll', { step: params.stoppedStep })]);
}

/** A single test's Run, in the same words as in its suite. */
export function describeWorkflowTestOutcome(params: Readonly<{
    run: Readonly<{ state: string; errorCode?: string | null }>;
    stoppedStep: string | null;
}>): WorkflowSuiteHeadline | null {
    if (params.run.state === 'succeeded') return { word: t('workflowSuites.word.passed'), sentence: '' };
    if (params.run.state !== 'failed') return null;
    if (isWorkflowNotSetUpCodeV1(params.run.errorCode)) return { word: t('workflowSuites.word.notSetUp'),
        sentence: params.stoppedStep === null ? t('workflowSuites.headline.nothingKnown')
            : t('workflowSuites.headline.stepStoppedTest', { step: params.stoppedStep }) };
    return params.run.errorCode === 'workflow_tests_failed' ? { word: t('workflowSuites.word.failed'),
        sentence: params.stoppedStep === null ? '' : t('workflowSuites.headline.failedAt', { step: params.stoppedStep }) } : null;
}

export type WorkflowSuiteTestPresentation = WorkflowRecordedStatus & Readonly<{
    /** It didn't run, so it stands back beside the ones that did. */
    quiet: boolean;
}>;

/** One word and one mark per test state, for the suite's list and the Run's step rows alike. */
export function describeWorkflowSuiteTestStatus(status: WorkflowSuiteTestStatus): WorkflowSuiteTestPresentation {
    const shape = (lifecycle: Parameters<typeof describeWorkflowInvocationLifecycle>[0]) => describeWorkflowInvocationLifecycle(lifecycle).marker;
    switch (status) {
        case 'passed': return { label: t('workflowSuites.word.passed'), variant: 'neutral', marker: shape('completed'), named: false, quiet: false };
        case 'flaky': return { label: t('workflowSuites.word.secondTry'), variant: 'neutral', marker: shape('superseded'), named: true, quiet: false };
        case 'failed': return { label: t('workflowSuites.word.failed'), variant: 'danger', marker: shape('failed'), named: false, quiet: false };
        case 'not_set_up': return { label: t('workflowSuites.word.notSetUp'), variant: 'neutral', marker: NOT_SET_UP_MARKER, named: true, quiet: false };
        case 'running': return { label: t('workflowSuites.word.running'), variant: 'neutral', marker: shape('running'), named: false, quiet: false };
        case 'waiting': return { label: t('workflowSuites.word.waiting'), variant: 'neutral', marker: shape('pending'), named: false, quiet: true };
        case 'not_run': return { label: t('workflowSuites.word.notRun'), variant: 'neutral', marker: NOT_SET_UP_MARKER, named: false, quiet: true };
        case 'skipped': return { label: t('workflowSuites.word.skipped'), variant: 'neutral', marker: shape('skipped'), named: false, quiet: true };
        case 'stopped': return { label: t('workflowSuites.word.stopped'), variant: 'neutral', marker: shape('cancelled'), named: true, quiet: false };
        case 'uncertain': return { ...describeWorkflowInvocationLifecycle('outcome_uncertain'), named: true, quiet: false };
        case 'not_chosen': return { label: t('workflowSuites.word.notChosen'), variant: 'neutral', marker: shape('skipped'), named: false, quiet: true };
    }
}

/** What went wrong with a test by itself; one a person or a restart ended did not. */
export function isBrokenWorkflowSuiteTest(status: WorkflowSuiteTestStatus | null): boolean {
    return status === 'failed' || status === 'not_set_up';
}

/** A test among the results of its Run, where the ones to look at stand out. */
export function describeWorkflowSuiteResult(status: WorkflowSuiteTestStatus): WorkflowSuiteTestPresentation {
    const presentation = describeWorkflowSuiteTestStatus(status);
    return isBrokenWorkflowSuiteTest(status) ? { ...presentation, variant: 'danger' } : presentation;
}

/** "1 failed · 1 not set up · 12 passed", in the order the list shows them. */
export function formatWorkflowSuiteCounts(counts: WorkflowSuiteCounts): string {
    return ([['failed', 'countFailed'], ['not_set_up', 'countNotSetUp'], ['flaky', 'countSecondTry'],
        ['uncertain', 'countUncertain'], ['stopped', 'countStopped'], ['running', 'countRunning'],
        ['passed', 'countPassed'], ['waiting', 'countWaiting'], ['not_run', 'countNotRun'], ['skipped', 'countSkipped']] as const)
        .flatMap(([status, key]) => counts[status] === 0 ? [] : [t(`workflowSuites.counts.${key}`, { count: counts[status] })]).join(' · ');
}

/**
 * What a Run's step rows say instead of their lifecycle, by invocation: a reviewer its coverage, a test its outcome,
 * and what stopped its test before it could judge the app "Not set up". Any other failed step keeps its own state.
 */
export function projectWorkflowRecordedStatuses(params: Readonly<{
    definition: WorkflowDefinitionV1 | null;
    reviewers: ReadonlyMap<string, WorkflowRecordedStatus>;
    tests: readonly WorkflowSuiteTest[];
    invocations: readonly WorkflowRunInvocationIndexV1[];
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    progressById: ReadonlyMap<string, WorkflowProgressEnvelopeV1> | undefined;
    frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>>;
    roomWaitMachines?: WorkflowRoomWaitMachines;
    inAttentionWindow?: false;
}>): ReadonlyMap<string, WorkflowRecordedStatus & Readonly<{ sessionStarting?: true }>> {
    const statuses = new Map<string, WorkflowRecordedStatus & Readonly<{ sessionStarting?: true }>>();
    for (const { id, lifecycle, waitDateOnly } of params.invocations) {
        const progress = params.progressById?.get(id);
        const execution = progress?.execution;
        if (lifecycle === 'running' && execution?.kind === 'action' && execution.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
            && execution.awaitedOperations?.some(operation => operation.key === 'startup')) {
            const { variant, marker } = describeWorkflowInvocationLifecycle(lifecycle);
            statuses.set(id, { label: t('workflows.start.starting'), variant, marker, named: false, sessionStarting: true });
        }
        if (params.inAttentionWindow !== false && isWorkflowQuestionHold(lifecycle, progress)) {
            const { variant, marker } = describeWorkflowInvocationLifecycle(lifecycle);
            statuses.set(id, { label: t('tools.askUserQuestion.trayWaits'), variant, marker, named: false });
        }
        const roomWait = describeWorkflowRoomWaitStatus(lifecycle, progress?.poolCapacityWait, params.roomWaitMachines);
        if (roomWait !== null) statuses.set(id, roomWait);
        if (lifecycle !== 'skipped' && waitDateOnly !== true) continue;
        const status = describeWorkflowWaitDateStatus(lifecycle, progress?.wait ?? (lifecycle === 'skipped' ? undefined
            : readWorkflowAuthoredWait(params.definition, params.frozenChildren, params.structure.get(id))));
        if (status !== null) statuses.set(id, status);
    }
    const testing = params.definition?.purpose !== undefined;
    if (!testing && params.reviewers.size === 0) return statuses;
    for (const invocation of params.invocations) {
        const blockId = params.structure.get(invocation.id)?.blockId;
        const reviewer = blockId == null ? undefined : params.reviewers.get(blockId);
        if (reviewer) statuses.set(invocation.id, reviewer);
        else if (testing && invocation.lifecycle === 'failed' && isWorkflowNotSetUpCodeV1(params.progressById?.get(invocation.id)?.reason?.code)) {
            statuses.set(invocation.id, describeWorkflowSuiteTestStatus('not_set_up'));
        }
    }
    for (const test of params.tests) {
        if (test.invocationId !== null && test.status !== null && test.status !== 'running' && test.status !== 'waiting'
            // Here the step's own lifecycle already says it.
            && test.status !== 'stopped' && test.status !== 'uncertain') {
            statuses.set(test.invocationId, describeWorkflowSuiteTestStatus(test.status));
        }
    }
    return statuses;
}

/** The last thing a stopped command said, when its step kept that output: the concrete reason under "The command failed." */
export function readWorkflowCommandLastLine(result: JsonValue | undefined): string | null {
    if (result === null || typeof result !== 'object' || Array.isArray(result)) return null;
    const { stderr, stdout } = result as Readonly<Record<string, JsonValue | undefined>>;
    for (const output of [stderr, stdout]) {
        const line = typeof output === 'string' ? output.trim().split('\n').at(-1)?.trim() : undefined;
        if (line) return line;
    }
    return null;
}

/** Which tests a Run was asked for and what they ran against, as far as the Run recorded it. */
export type WorkflowSuiteBasis = Readonly<{
    selection?: WorkflowAcceptedTestSelectionV1;
    /** The pull request that started the Run. */
    pullRequest?: Readonly<{ title: string; repository: string | null }>;
    /** Why the result may be missing on that pull request, as far as the Run knows. */
    publication?: WorkflowPullRequestPublicationDiagnosticV1;
    /** The committed Workflow file the Run used, when it was read apart from the code (a pull request's base). */
    version?: Readonly<{ branch: string | null; commit: string }>;
    branch: string | null;
    commit: string | null;
    address: string | null;
}>;

export function readWorkflowSuiteBasis(context: WorkflowRunAcceptedContextV1): WorkflowSuiteBasis {
    const target = context.workspaceTarget;
    const addresses = Object.values(context.inputs).filter((value): value is string =>
        typeof value === 'string' && /^https?:\/\/\S+$/i.test(value));
    const { source } = context;
    return {
        ...(source.kind === 'repo' && source.commit !== undefined
            ? { version: { branch: source.branch ?? null, commit: source.commit.slice(0, 7) } } : {}),
        ...('testSelection' in context && context.testSelection !== undefined ? { selection: context.testSelection } : {}),
        ...('pullRequestPublication' in context && context.pullRequestPublication !== undefined ? { publication: context.pullRequestPublication } : {}),
        branch: target?.project.checkout?.branchName ?? null,
        commit: (target?.expectedHeadSha ?? target?.originalCommittedRevision ?? null)?.slice(0, 7) ?? null,
        address: addresses.length === 1 ? addresses[0]! : null,
    };
}

const PUBLICATION_REASONS: Readonly<Record<string, TranslationKeyNoParams>> = {
    sourceUnavailable: 'workflowSuites.publication.notConnected',
    head_advanced: 'workflowSuites.publication.newerCommit',
    state_changed: 'workflowSuites.publication.closed',
    pull_request_approval_replay_unavailable: 'workflowSuites.publication.otherComputer',
    plugin_action_unavailable: 'workflowSuites.publication.turnedOff',
};

export function describeWorkflowSuiteBasis(basis: WorkflowSuiteBasis, tests: readonly WorkflowSuiteTest[]): readonly RecordFact[] {
    const facts: RecordFact[] = [];
    const { selection, pullRequest, publication, version } = basis;
    const committed = (key: string, label: string, branch: string | null, commit: string | null) => {
        const sentence = commit === null ? null : t('workflowSuites.basis.commit', { commit });
        if (branch !== null) facts.push({ key, label, value: branch, ...(sentence ? { detail: sentence } : {}) });
        else if (sentence !== null) facts.push({ key, label, value: sentence });
    };
    if (pullRequest !== undefined) facts.push({ key: 'pullRequest', label: t('workflowSuites.basis.pullRequest'), value: pullRequest.title,
        ...(pullRequest.repository === null ? {} : { detail: pullRequest.repository }) });
    if (publication !== undefined) {
        const why = Object.hasOwn(PUBLICATION_REASONS, publication.code) ? PUBLICATION_REASONS[publication.code] : undefined;
        // Without the pull request nothing is posted. A failed first update says nothing about the final one.
        const unclear = why === undefined && publication.phase === 'pending';
        facts.push({ key: 'publication', label: t('workflowSuites.publication.label'),
            value: unclear ? t('workflowSuites.publication.unclear') : t('workflowSuites.publication.notPosted'),
            detail: unclear ? t('workflowSuites.publication.startUnconfirmed') : t(why ?? 'workflowSuites.publication.notReached') });
    }
    if (selection !== undefined) {
        const why = selection.request.kind === 'failed_in_run' ? t('workflowSuites.basis.onlyFailed')
            : selection.request.kind === 'exact' ? t('workflowSuites.basis.onlyChosen')
                : selection.changedFilesIncomplete ? t('workflowSuites.basis.changesUnknown') : t('workflowSuites.basis.onlyChanged');
        const gone = selection.missingTests?.length ?? 0;
        facts.push({ key: 'tests', label: t('workflowSuites.basis.chosenTests'),
            value: t('workflowSuites.basis.chosenOf', { chosen: new Set(selection.tests.map((test) => test.blockId)).size,
                total: new Set(tests.map((test) => test.blockId)).size }),
            detail: gone === 0 ? why : `${why} · ${t('workflowSuites.basis.gone', { count: gone })}` });
    }
    if (version !== undefined) committed('version', t('workflowSuites.basis.version'), version.branch, version.commit);
    committed('code', t('workflowSuites.basis.code'), basis.branch, basis.commit);
    if (basis.address !== null) facts.push({ key: 'address', label: t('workflowSuites.basis.address'), value: basis.address, code: true });
    return facts;
}
