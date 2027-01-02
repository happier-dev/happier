import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1 } from '../../../protocol/src/workflows/actionsV1.js';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { describe, expect, it, vi } from 'vitest';

import { EMPTY_QA_OVERVIEW, readQaOverview, type QaHostApi, type QaOverview } from './overview.js';
import { confirmedQaPasses, listQaNeedsYou, listQaTests, qaRunHref, qaTestHref } from './qaTests.js';
import { answerQaRead, fileRow, member, projectRow, run, savedRow, type QaHostFixture } from './qaFixtures.testSupport.js';

const timestamp = '2026-12-29T10:00:00.000Z';
const latest = {
    runId: 'run-latest',
    state: 'failed',
    attentionRequired: true,
    failureUnseen: true,
    invocationAttentionRequired: false,
    createdAt: timestamp,
    startedAt: timestamp,
    finishedAt: timestamp,
};

function saved(definitionId: string, purpose?: 'test' | 'suite') {
    return { definitionId, purpose, contentStatus: 'available', metadata: { title: definitionId } };
}

function fixture(overrides: {
    definitionPages?: (cursor?: string) => object;
    projects?: readonly object[];
    projectCoverage?: 'partial' | 'unknown' | 'complete';
    projectsTruncated?: boolean;
    checkout?: (path: string) => object | Promise<object>;
    remaining?: boolean;
} = {}) {
    const executeAction = vi.fn(async (
        id: string, input: { cursor?: string; repositoryOnly?: boolean; sourceArtifactIds?: string[]; runIds?: string[] },
        options?: { externalActionTarget?: { project?: { directory?: string } } },
    ) => {
        if (id === 'projects.list') return { items: overrides.projects ?? [], truncated: overrides.projectsTruncated ?? false, coverage: overrides.projectCoverage ?? 'complete' };
        if (id === 'workflow.definition.list') {
            if (input.repositoryOnly) return overrides.checkout?.(options?.externalActionTarget?.project?.directory ?? '') ?? { definitions: [] };
            return overrides.definitionPages?.(input.cursor) ?? { definitions: [] };
        }
        if (id === 'workflow.run.list') return answerQaRead({ runs: Object.fromEntries((input.sourceArtifactIds ?? [])
            .map(source => [source, run(`run-${source}`, 'failed', 0)])) }, id, input);
        if (id === 'workflow.run.summaries' && input.runIds) return { runSummaries: input.runIds.map(runId => ({ runId, outcome: 'failed', at: timestamp })) };
        if (id !== 'workflow.run.summaries' || !input.sourceArtifactIds) throw new Error(id);
        const [first, ...rest] = input.sourceArtifactIds;
        const remainingSourceArtifactIds = overrides.remaining && rest.length > 0 ? rest : [];
        const ids = remainingSourceArtifactIds.length > 0 ? [first] : input.sourceArtifactIds;
        return {
            summaries: ids.map(sourceArtifactId => ({
                sourceArtifactId, lastRun: { ...latest, canEdit: true, runId: `run-${sourceArtifactId}` }, recent: [{ ...latest, runId: `run-${sourceArtifactId}` }],
                needsYouCount: 2, needsYouRunId: 'run-needs-you',
            })),
            remainingSourceArtifactIds,
        };
    });
    // This fake implements only the Action transport operations this plugin calls.
    const hostApi = { executeAction } as unknown as QaHostApi;
    const read = async (options: { active?: boolean; signal?: AbortSignal; previous?: QaOverview } = {}, states: QaOverview[] = []) => {
        await readQaOverview({ hostApi, serverId: 'home', active: true, signal: new AbortController().signal, ...options,
            onChange: state => states.push(state) });
        return { states, last: states.at(-1) ?? EMPTY_QA_OVERVIEW };
    };
    return { executeAction, read };
}

const checkout = '/work/ledger';
const testFile = fileRow('payment', 'test');
const suiteFile = fileRow('release', 'suite');
const goingStates = ['queued', 'claimed', 'running', 'pause_requested', 'paused', 'interrupted', 'waiting_for_review'];

function fromHistory(source: 'saved' | 'repository', histories: Readonly<Record<string, readonly ReturnType<typeof run>[]>>,
    results: QaHostFixture['results'], includeSuite = false, extraTest?: 'never-run' | 'replacement'): QaHostFixture {
    if (source === 'saved') return {
        saved: [savedRow('payment', 'payment', 'test'), ...(includeSuite ? [savedRow('release', 'release', 'suite')] : []),
            ...(extraTest ? [savedRow(extraTest, extraTest, 'test')] : [])],
        runs: histories,
        results,
    };
    return {
        projects: [projectRow('ledger', checkout)], branches: { [checkout]: 'main' },
        files: { [checkout]: [testFile, ...(includeSuite ? [suiteFile] : []), ...(extraTest ? [fileRow(extraTest, 'test')] : [])] },
        fileRuns: { [checkout]: { [testFile.workflow]: histories.payment, [suiteFile.workflow]: histories.release,
            ...(extraTest ? { [fileRow(extraTest).workflow]: histories[extraTest] } : {}) } },
        results,
    };
}

function historyReader(boundary: QaHostFixture, beforeAnswer?: (id: string, input: Record<string, unknown>) => void | Promise<void>) {
    const executeAction = vi.fn(async (id: string, input: Record<string, unknown>, options?: { externalActionTarget?: { project?: { directory?: string } } }) => {
        await beforeAnswer?.(id, input);
        return answerQaRead(boundary, id, input, options?.externalActionTarget?.project?.directory);
    });
    const read = async (onChange?: (overview: QaOverview) => void, previous = EMPTY_QA_OVERVIEW) => {
        let last = previous;
        await readQaOverview({ hostApi: { executeAction } as unknown as QaHostApi, serverId: 'home', active: true, previous,
            signal: new AbortController().signal, confirmedPasses: confirmedQaPasses(previous),
            onChange: state => { last = state; onChange?.(state); } });
        return last;
    };
    const pages = () => executeAction.mock.calls.flatMap(([id, input]) => id === 'workflow.run.list' ? [input] : []);
    const opened = () => executeAction.mock.calls.flatMap(([id, input]) => id === 'workflow.run.summaries' && Array.isArray(input.runIds) ? input.runIds : []);
    return { executeAction, read, pages, opened };
}

const needsYou = (overview: QaOverview) => listQaNeedsYou(overview).rows.map(row => ({
    tests: row.tests.map(test => test.title), runs: row.runs.map(({ runId }) => runId),
}));

describe.each(['saved', 'repository'] as const)('%s Needs you history', source => {
    const paymentRef = source === 'saved' ? 'payment' : testFile.workflow;
    const failed = run('failure', 'failed', 20);
    const failedSuite = run('suite-failure', 'failed', 20);
    const passed = run('pass', 'succeeded', 1);
    const retry = run('suite-retry', 'succeeded', 1);
    const redTest = [{ tests: ['payment'], runs: ['failure'] }];
    const redMember = [{ tests: ['payment'], runs: ['suite-failure'] }];
    const results = {
        failure: { purpose: 'test', outcome: 'failed', at: failed.startedAt },
        'suite-failure': { purpose: 'suite', outcome: 'failed', at: failedSuite.startedAt, failedStepInvocationId: 'failed-step',
            origin: { kind: 'automation' as const, automationId: 'nightly' }, ownerAccountId: 'alice', memberResults: [member(paymentRef, 'failed', 20)] },
        pass: { purpose: 'test', outcome: 'passed', at: passed.startedAt },
    } satisfies QaHostFixture['results'];

    it.each([
        ['a stopped rerun', [run('stopped', 'cancelled', 1)]],
        ['nine stopped or running reruns', Array.from({ length: 9 }, (_, i) => run(`neutral-${i}`, i % 2 ? 'cancelled' : 'running', 1 + i))],
    ])('keeps a failed test after %s, including on reload', async (_scenario, neutral) => {
        expect(needsYou(await historyReader(fromHistory(source, { payment: [failed] }, results)).read())).toEqual(redTest);
        const reopened = historyReader(fromHistory(source, { payment: [...neutral, failed] }, results));
        expect(needsYou(await reopened.read())).toEqual(redTest);
        expect(needsYou(await reopened.read())).toEqual(redTest);
    });

    it.each(['omitted', 'not_run', 'skipped', 'passed', 'flaky'] as const)('handles a suite rerun with its previously failed test %s', async outcome => {
        expect(needsYou(await historyReader(fromHistory(source, { release: [failedSuite] }, results, true)).read())).toEqual(redMember);
        const rerun = historyReader(fromHistory(source, { release: [retry, failedSuite] }, {
            ...results,
            'suite-retry': { purpose: 'suite', outcome: 'passed', at: retry.startedAt,
                memberResults: outcome === 'omitted' ? [] : [member(paymentRef, outcome, 1)] },
        }, true));
        const current = await rerun.read();
        const cleared = outcome === 'passed' || outcome === 'flaky';
        expect(needsYou(current)).toEqual(cleared ? [] : redMember);
        expect(listQaTests(current).find(test => test.title === 'release')?.lastRun?.runId).toBe('suite-retry');
        expect(needsYou(await rerun.read())).toEqual(cleared ? [] : redMember);
    });

    it('clears a failed test when it passes alone', async () => {
        expect(needsYou(await historyReader(fromHistory(source, { payment: [failed] }, results)).read())).toEqual(redTest);
        const reopened = historyReader(fromHistory(source, { payment: [passed, failed] }, results));
        expect(needsYou(await reopened.read())).toEqual([]);
        expect(needsYou(await reopened.read())).toEqual([]);
    });

    it('clears the failed suite when its failed member passes alone', async () => {
        expect(needsYou(await historyReader(fromHistory(source, { release: [failedSuite] }, results, true)).read())).toEqual(redMember);
        const earlier = run('suite-earlier', 'failed', 30);
        const reopened = historyReader(fromHistory(source, { payment: [passed], release: [failedSuite, earlier] }, {
            ...results, 'suite-earlier': { purpose: 'suite', outcome: 'failed', at: earlier.startedAt },
        }, true));
        const current = await reopened.read();
        expect(needsYou(current)).toEqual([]);
        expect(listQaTests(current).find(test => test.title === 'release')).toMatchObject({ status: 'failed', lastRun: {
            runId: 'suite-failure', failedStepInvocationId: 'failed-step', origin: { kind: 'automation', automationId: 'nightly' }, ownerAccountId: 'alice',
        } });
        expect(needsYou(await reopened.read())).toEqual([]);
    });

    it('keeps an unnamed suite failure until the suite itself passes', async () => {
        const history = { ...results, 'suite-failure': { ...results['suite-failure'], memberResults: [] },
            'suite-retry': { purpose: 'suite', outcome: 'passed', at: retry.startedAt } };
        expect(needsYou(await historyReader(fromHistory(source, { payment: [passed], release: [failedSuite] }, history, true)).read()))
            .toEqual([{ tests: ['release'], runs: ['suite-failure'] }]);
        expect(needsYou(await historyReader(fromHistory(source, { payment: [passed], release: [retry, failedSuite] }, history, true)).read()))
            .toEqual([]);
    });

    it('publishes the first page before older verdicts are ready', async () => {
        const recent = run('suite-recent', 'failed', 1);
        const noVerdict = Array.from({ length: 7 }, (_, i) => run(`skipped-${i}`, 'succeeded', 2 + i));
        const history = fromHistory(source, { payment: [...noVerdict, failed], release: [recent] }, {
            ...results, ...Object.fromEntries(noVerdict.map(({ runId, startedAt }) => [runId, { outcome: 'skipped', at: startedAt }])),
            'suite-recent': { purpose: 'suite', outcome: 'failed', at: recent.startedAt },
        }, true);
        const olderPage = Promise.withResolvers<void>();
        const reachedOlderPage = Promise.withResolvers<void>();
        const reader = historyReader(history, (id, input) => {
            if (id === 'workflow.run.list' && input.cursor !== undefined) {
                reachedOlderPage.resolve();
                return olderPage.promise;
            }
        });
        const snapshots: QaOverview[] = [];
        const reading = reader.read(state => snapshots.push(state));
        try {
            await vi.waitFor(() => {
                expect(reader.executeAction.mock.calls.filter(([id]) => id === 'workflow.run.list')).toHaveLength(3);
            });
            await reachedOlderPage.promise;
            const first = snapshots.at(-1)!;
            expect(listQaNeedsYou(first).complete).toBe(false);
            expect(needsYou(first)).toEqual([{ tests: ['release'], runs: ['suite-recent'] }]);
        } finally {
            olderPage.resolve();
        }
        const final = listQaNeedsYou(await reading);
        expect(final.complete).toBe(true);
        expect(final.rows.flatMap(row => row.tests.map(test => test.title)).sort()).toEqual(['payment', 'release']);
        expect(reader.executeAction.mock.calls.filter(([id, input]) => id === 'workflow.run.summaries' && input.runIds)).toHaveLength(2);
    });

    it.each([[2, 2], [2, 200], [2, 500], [20, 500], [2, 2000]])('stops the cold history read once a suite provides all %i test verdicts across %i Runs', async (size, count) => {
        const tests = Array.from({ length: size }, (_, i) => `check-${i}`);
        const older = Array.from({ length: count - 1 }, (_, i) => run(`old-${i}`, 'succeeded', 2 + i));
        const suite = run('last-suite', 'failed', 1);
        const suiteHistory = [suite, ...older];
        const results = { 'last-suite': { purpose: 'suite', outcome: 'failed', at: suite.startedAt,
            memberResults: tests.map(name => member(source === 'saved' ? name : fileRow(name).workflow, 'failed', 1)) } };
        const history = source === 'saved'
            ? { saved: [savedRow('release', 'release', 'suite'), ...tests.map(name => savedRow(name, name, 'test'))], runs: { release: suiteHistory }, results }
            : { projects: [projectRow('ledger', checkout)], branches: { [checkout]: 'main' },
                files: { [checkout]: [suiteFile, ...tests.map(name => fileRow(name, 'test'))] },
                fileRuns: { [checkout]: { [suiteFile.workflow]: suiteHistory } }, results };
        const cold = historyReader(history);
        const first = await cold.read();
        const warm = historyReader(history);
        const refreshed = await warm.read(undefined, first);
        console.info(`QA history cost ${source} ${count} Runs, cold ${cold.pages().length} list / ${cold.opened().length} opened, warm ${warm.pages().length} list / ${warm.opened().length} opened`);

        const verdicts = listQaNeedsYou(first);
        expect(verdicts.complete).toBe(true);
        expect(verdicts.rows.flatMap(row => row.tests.map(test => test.title)).sort()).toEqual([...tests].sort());
        expect(listQaNeedsYou(refreshed)).toEqual(verdicts);
        expect(listQaTests(refreshed)).toEqual(listQaTests(first));
        expect.soft(cold.pages()).toMatchObject([
            { projection: 'membership', states: goingStates },
            { projection: 'membership', limit: 8, order: 'finished_at', states: ['succeeded', 'failed'] },
        ]);
        expect.soft(cold.executeAction.mock.calls.filter(([id, input]) => id === 'workflow.run.summaries' && input.runIds)).toHaveLength(1);
        expect.soft(cold.opened()).toHaveLength(Math.min(8, count));
        expect(warm.pages()).toEqual(cold.pages());
        expect(warm.opened()).toEqual([]);
    });

    it.each([2, 20])('uses the later finish beyond 136 newer-created Runs for %i members', async size => {
        const tests = Array.from({ length: size }, (_, i) => `check-${i}`);
        const older = Array.from({ length: 135 }, (_, i) => run(`old-${i}`, 'succeeded', 2 + i));
        const late = run('older-created-later-finished', 'failed', 200, { finishedAt: run('finish-time', 'failed', 0).finishedAt });
        const suite = run('last-suite', 'succeeded', 1);
        const tail = Array.from({ length: 128 }, (_, i) => run(`tail-${i}`, 'succeeded', 201 + i));
        const going = run(late.runId, 'running', 200);
        const memberRef = (name: string) => source === 'saved' ? name : fileRow(name).workflow;
        const results = {
            ...Object.fromEntries([...older, ...tail].map(({ runId }) => [runId, { purpose: 'suite', outcome: 'passed' }])),
            'last-suite': { purpose: 'suite', outcome: 'passed',
                memberResults: tests.map(name => member(memberRef(name), 'passed', 1)) },
            [late.runId]: { purpose: 'suite', outcome: 'failed',
                memberResults: [member(memberRef(tests[0]), 'failed', 0)] },
        };
        const history = (suiteHistory: readonly ReturnType<typeof run>[]) => source === 'saved'
            ? { saved: [savedRow('release', 'release', 'suite'), ...tests.map(name => savedRow(name, name, 'test'))], runs: { release: suiteHistory }, results }
            : { projects: [projectRow('ledger', checkout)], branches: { [checkout]: 'main' },
                files: { [checkout]: [suiteFile, ...tests.map(name => fileRow(name, 'test'))] },
                fileRuns: { [checkout]: { [suiteFile.workflow]: suiteHistory } }, results };
        const beforeSettlement = historyReader(history([suite, ...older, going, ...tail]));
        const previous = await beforeSettlement.read();
        expect(listQaNeedsYou(previous)).toEqual({ complete: true, rows: [] });
        expect(beforeSettlement.pages()).toHaveLength(2);

        const settledHistory = history([suite, ...older, late, ...tail]);
        const cold = historyReader(settledHistory);
        const first = await cold.read();
        expect(needsYou(first)).toEqual([{ tests: [tests[0]], runs: [late.runId] }]);
        expect(listQaNeedsYou(first).complete).toBe(true);
        expect(cold.pages()).toHaveLength(2);
        expect(cold.pages()[1]).toMatchObject({ order: 'finished_at', limit: 8 });
        expect(cold.opened()).toEqual([suite.runId, late.runId, ...older.slice(0, 6).map(({ runId }) => runId)]);

        const warm = historyReader(settledHistory);
        const refreshed = await warm.read(undefined, previous);
        expect(listQaNeedsYou(refreshed)).toEqual(listQaNeedsYou(first));
        expect(listQaTests(refreshed)).toEqual(listQaTests(first));
        expect(warm.pages()).toEqual(cold.pages());
        expect(warm.opened()).toEqual([late.runId]);

        const unchanged = historyReader(settledHistory);
        expect(listQaTests(await unchanged.read(undefined, refreshed))).toEqual(listQaTests(first));
        expect(unchanged.opened()).toEqual([]);
    });

    it('rechecks all membership pages and opens no addressed results on refresh after 500 settled Runs', async () => {
        const older = Array.from({ length: 499 }, (_, index) => run(`older-${index}`, 'succeeded', 21 + index));
        const history = fromHistory(source, { payment: [failed, ...older] }, {
            ...results, ...Object.fromEntries(older.map(row => [row.runId, { outcome: 'passed', at: row.startedAt }])),
        }, false, 'never-run');
        const cold = historyReader(history);
        const coldStart = performance.now();
        const first = await cold.read();
        const coldMs = performance.now() - coldStart;
        const warm = historyReader(history);
        const warmStart = performance.now();
        const refreshed = await warm.read(undefined, first);
        const warmMs = performance.now() - warmStart;
        console.info(`QA Action fixture ${source} history, cold ${cold.pages().length} pages / ${cold.opened().length} addressed Runs / ${coldMs.toFixed(1)} ms, warm ${warm.pages().length} page(s) / ${warm.opened().length} addressed Runs / ${warmMs.toFixed(1)} ms`);

        expect(listQaNeedsYou(first).complete).toBe(true);
        expect(needsYou(first)).toEqual(redTest);
        expect(listQaNeedsYou(refreshed)).toEqual(listQaNeedsYou(first));
        expect(listQaTests(refreshed)).toEqual(listQaTests(first));
        expect(cold.pages()).toHaveLength(6);
        expect(cold.pages()[0]).toEqual(expect.objectContaining({ states: goingStates }));
        expect(cold.pages()[1]).toMatchObject({ limit: 8, states: ['succeeded', 'failed'] });
        for (const page of cold.pages().slice(2)) expect(page.cursor).toBeDefined();
        expect(new Set(cold.opened()).size).toBe(500);
        expect(cold.executeAction.mock.calls.filter(([id, input]) => id === 'workflow.run.summaries' && input.runIds)).toHaveLength(5);
        // A newly settled Run can appear on any page. Recheck membership without reopening results.
        expect(warm.pages()).toEqual(cold.pages());
        expect(warm.pages()[0]).toMatchObject({ states: goingStates });
        expect(warm.pages()[1]).toMatchObject({ limit: 8, states: ['succeeded', 'failed'] });
        expect(warm.opened()).toEqual([]);
    });

    it('updates verdicts from Runs before the previous head on history refresh', async () => {
        const original = fromHistory(source, { payment: [failed] }, results, false, 'never-run');
        const previous = await historyReader(original).read();
        expect(needsYou(previous)).toEqual(redTest);
        const newPass = run('new-pass', 'succeeded', 10);
        const skipped = Array.from({ length: 8 }, (_, index) => run(`new-${index}`, 'succeeded', 1 + index));
        const current = historyReader({
            ...fromHistory(source, { payment: [...skipped, newPass, failed] }, {
                ...results, 'new-pass': { outcome: 'passed', at: newPass.startedAt },
                ...Object.fromEntries(skipped.map(row => [row.runId, { outcome: 'skipped', at: row.startedAt }])),
            }, false, 'never-run'),
        });
        const refreshed = await current.read(undefined, previous);

        expect(listQaNeedsYou(refreshed)).toEqual({ complete: true, rows: [] });
        expect(current.pages()).toHaveLength(3);
        expect(current.pages()[0]).toMatchObject({ states: goingStates });
        expect(current.pages()[2]?.cursor).toBeDefined();
        expect(current.opened()).toContain(newPass.runId);
        expect(current.opened()).not.toContain(failed.runId);
    });

    it('clears a suite on history refresh using its new and previously known member passes', async () => {
        const replacementRef = source === 'saved' ? 'replacement' : fileRow('replacement').workflow;
        const olderSuite = run('older-suite', 'failed', 30);
        const suiteResults = { ...results,
            'suite-failure': { ...results['suite-failure'], memberResults: [
                member(paymentRef, 'failed', 20), member(replacementRef, 'failed', 20),
            ] },
            'older-suite': { purpose: 'suite', outcome: 'failed', at: olderSuite.startedAt },
        };
        const original = { payment: [passed], release: [failedSuite, olderSuite] };
        const previous = await historyReader(fromHistory(source, original, suiteResults, true, 'replacement')).read();
        expect(listQaNeedsYou(previous).complete).toBe(true);
        expect(needsYou(previous)).toEqual([{ tests: ['replacement'], runs: ['suite-failure'] }]);

        const otherPass = run('other-pass', 'succeeded', 0);
        const history = {
            ...fromHistory(source, { ...original, replacement: [otherPass] }, {
                ...suiteResults, 'other-pass': { outcome: 'passed', at: otherPass.startedAt },
            }, true, 'replacement'),
        };
        const current = historyReader(history);
        const cleared = await current.read(undefined, previous);
        expect(listQaNeedsYou(cleared)).toEqual({ complete: true, rows: [] });
        expect(current.opened()).toEqual([otherPass.runId]);
        expect(listQaTests(cleared).find(test => test.title === 'release')).toMatchObject({
            status: 'failed', lastRun: { runId: failedSuite.runId, failedStepInvocationId: 'failed-step' },
        });

        const unchanged = historyReader(history);
        expect(listQaNeedsYou(await unchanged.read(undefined, cleared))).toEqual({ complete: true, rows: [] });
        expect(unchanged.opened()).toEqual([]);
    });

    it('finds an older Run that stopped going and settled red behind the head', async () => {
        const head = run('suite-head', 'succeeded', 1);
        const running = run('late-failure', 'running', 30);
        const suiteResults = { ...results, 'suite-head': { purpose: 'suite', outcome: 'passed', at: head.startedAt } };
        const previous = await historyReader(fromHistory(source, { payment: [running], release: [head] }, suiteResults, true)).read();
        expect(listQaNeedsYou(previous)).toEqual({ complete: true, rows: [] });

        const lateFailure = { ...running, state: 'failed' as const, finishedAt: timestamp, workflowCustodyState: 'settled' as const };
        const current = historyReader({
            ...fromHistory(source, { payment: [lateFailure], release: [head] }, {
                ...suiteResults, 'late-failure': { outcome: 'failed', at: timestamp },
            }, true),
        });
        const refreshed = await current.read(undefined, previous);
        expect(listQaNeedsYou(refreshed).complete).toBe(true);
        expect(needsYou(refreshed)).toEqual([{ tests: ['payment'], runs: ['late-failure'] }]);
        expect(current.pages()[0]).toMatchObject({ states: goingStates });
        expect(current.opened()).toContain(lateFailure.runId);
    });

    it('starts history refresh over when the catalog swaps a source with the same count', async () => {
        const previous = await historyReader(fromHistory(source, { payment: [passed] }, results, false, 'never-run')).read();
        expect(listQaNeedsYou(previous)).toEqual({ complete: true, rows: [] });
        const replacement = run('replacement-failure', 'failed', 30);
        const current = historyReader(fromHistory(source, { payment: [passed], replacement: [replacement] }, {
            ...results, 'replacement-failure': { outcome: 'failed', at: replacement.startedAt },
        }, false, 'replacement'));
        const refreshed = await current.read(undefined, previous);
        expect(listQaNeedsYou(refreshed).complete).toBe(true);
        expect(needsYou(refreshed)).toEqual([{ tests: ['replacement'], runs: ['replacement-failure'] }]);
        expect(current.opened()).not.toHaveLength(0);
    });

    it('starts history refresh over when the previous scan stopped at an unavailable page', async () => {
        const skipped = Array.from({ length: 8 }, (_, index) => run(`skipped-${index}`, 'succeeded', 1 + index));
        const history = fromHistory(source, { payment: [...skipped, failed] }, {
            ...results, ...Object.fromEntries(skipped.map(row => [row.runId, { outcome: 'skipped', at: row.startedAt }])),
        }, false, 'never-run');
        const incomplete = historyReader(history, (id, input) => {
            if (id === 'workflow.run.list' && input.cursor !== undefined) throw new Error('Membership page unavailable');
        });
        const previous = await incomplete.read();
        expect(listQaNeedsYou(previous)).toEqual({ complete: false, rows: [] });

        const current = historyReader(history);
        const refreshed = await current.read(undefined, previous);
        expect(listQaNeedsYou(refreshed).complete).toBe(true);
        expect(needsYou(refreshed)).toEqual(redTest);
        expect(current.opened()).not.toHaveLength(0);
    });

    it('walks the whole settled history when the unfinished Runs need another page', async () => {
        const history = fromHistory(source, { payment: [failed] }, results, false, 'never-run');
        const previous = await historyReader(history).read();
        const running = Array.from({ length: 129 }, (_, index) => run(`running-${index}`, 'running', index + 1));
        const current = historyReader(fromHistory(source, { payment: [...running, failed] }, results, false, 'never-run'));
        expect(needsYou(await current.read(undefined, previous))).toEqual(redTest);
        expect(current.pages()).toHaveLength(2);
        expect(current.opened()).toContain(failed.runId);
    });

});

describe('QA overview', () => {
    it.each([1, 9, 136])('says the same after a refresh as after a reopen when a Run settles behind %i newer Runs', async newerCount => {
        const newer = Array.from({ length: newerCount }, (_, index) => run(`newer-skip-${index}`, 'succeeded', index + 1));
        const pending = { ...run('older-failure', 'failed', newerCount + 1), workflowCustodyState: 'pending' as const };
        const verdicts = {
            ...Object.fromEntries(newer.map(({ runId, startedAt }) => [runId, { outcome: 'skipped', at: startedAt }])),
            'older-failure': { outcome: 'failed', at: pending.startedAt },
        };
        const before = fromHistory('repository', { payment: [...newer, pending] }, verdicts, false, 'never-run');
        const previous = await historyReader(before).read();
        expect(needsYou(previous)).toEqual([]);

        const settled = { ...pending, workflowCustodyState: 'settled' as const };
        const after = fromHistory('repository', { payment: [...newer, settled] }, verdicts, false, 'never-run');
        const failure = [{ tests: ['payment'], runs: ['older-failure'] }];
        const refreshed = await historyReader(after).read(undefined, previous);
        expect(needsYou(refreshed)).toEqual(failure);
        expect(needsYou(await historyReader(after).read())).toEqual(failure);
        // Nothing new: the next refresh reuses what it knows.
        const unchanged = historyReader(after);
        expect(needsYou(await unchanged.read(undefined, refreshed))).toEqual(failure);
        expect(unchanged.opened()).toEqual([]);
    });

    it.each(['saved', 'repository'] as const)('reports a refused %s going read even when the settled verdict is readable', async source => {
        const failed = run('failed', 'failed', 1);
        const refusal = new PluginError({ code: 'permission_denied' });
        const reader = historyReader(fromHistory(source, { payment: [failed] }, { failed: { outcome: 'failed' } }), (id, input) => {
            if (id === 'workflow.run.list' && Array.isArray(input.states) && input.states.includes('running')) throw refusal;
        });
        const overview = await reader.read();
        const result = source === 'saved' ? overview.library?.value : overview.repositoryVerdicts?.get('ledger');
        expect(result).toHaveProperty('runSummariesError', refusal);
        expect(listQaNeedsYou(overview).complete).toBe(false);
        expect(needsYou(overview)).toEqual([{ tests: ['payment'], runs: ['failed'] }]);
    });

    it('keeps the existing repository verdict when an older Home refuses history, and marks it incomplete', async () => {
        const failed = run('latest-failure', 'failed', 1);
        const history = fromHistory('repository', { payment: [failed] }, { 'latest-failure': { outcome: 'failed' } });
        const current = listQaNeedsYou(await historyReader(history).read());
        expect(current).toMatchObject({ complete: true, rows: [{ tests: [{ title: 'payment' }], runs: [{ runId: 'latest-failure' }] }] });

        const older = historyReader(history, (id, input) => {
            if (id === 'workflow.run.list' && input.repositoryWorkflows) {
                throw new PluginError({ code: 'invalid_input', failureCause: {
                    phase: 'workflow.run.list', errorClass: 'Error', errorCode: 'invalid-params', httpStatus: 400,
                } });
            }
        });
        const read = await older.read();
        expect(listQaNeedsYou(read)).toMatchObject({ complete: false, rows: current.rows });
        expect(older.pages()).toHaveLength(1);
        expect(older.pages()[0]).toMatchObject({ states: goingStates });
    });

    it('does not read from an inactive or cancelled mount', async () => {
        const { read, executeAction } = fixture();
        await read({ active: false });
        await read({ signal: AbortSignal.abort() });
        expect(executeAction).not.toHaveBeenCalled();
    });

    it('only reads Run facts for QA definitions and retains the card attention summary', async () => {
        const definitions = [saved('qa-0', 'suite'), saved('qa-1', 'test')];
        const { read, executeAction } = fixture({ definitionPages: () => ({ definitions: [...definitions, saved('ordinary')] }) });
        expect((await read()).last.library?.value).toMatchObject({
            definitions: definitions.map(({ definitionId, purpose }) => ({ definitionId, purpose, lastRun: { ...latest, canEdit: true, runId: `run-${definitionId}` } })),
            needsYou: definitions.map(({ definitionId }) => ({ definitionId, runId: 'run-needs-you', count: 2 })),
        });
        expect(executeAction.mock.calls.map(([id, input]) => [id, input]).filter(([id]) => id !== 'projects.list')).toEqual([
            ['workflow.definition.list', {}],
            ['workflow.run.summaries', { sourceArtifactIds: ['qa-0', 'qa-1'], recent: 1 }],
            ['workflow.run.list', { sourceArtifactIds: ['qa-0', 'qa-1'], states: goingStates, projection: 'membership' }],
            ['workflow.run.list', { sourceArtifactIds: ['qa-0', 'qa-1'], states: ['succeeded', 'failed'], projection: 'membership', limit: 8, order: 'finished_at' }],
            ['workflow.run.summaries', { runIds: ['run-qa-0', 'run-qa-1'] }],
        ]);
    });

    it('follows library and Run continuation without individual definition reads', async () => {
        const { read, executeAction } = fixture({
            definitionPages: cursor => cursor
                ? { definitions: [saved('second', 'suite')] }
                : { definitions: [saved('first', 'test')], nextCursor: 'next' },
            remaining: true,
        });
        expect((await read()).last.library?.value?.definitions).toMatchObject([
            { definitionId: 'first', lastRun: { runId: 'run-first' } }, { definitionId: 'second', lastRun: { runId: 'run-second' } },
        ]);
        expect(executeAction.mock.calls.filter(([id]) => id !== 'projects.list').map(([, input]) => input)).toEqual([
            {}, { cursor: 'next' },
            { sourceArtifactIds: ['first', 'second'], recent: 1 }, { sourceArtifactIds: ['second'], recent: 1 },
            { sourceArtifactIds: ['first', 'second'], states: goingStates, projection: 'membership' },
            { sourceArtifactIds: ['first', 'second'], states: ['succeeded', 'failed'], projection: 'membership', limit: 8, order: 'finished_at' },
            { runIds: ['run-first', 'run-second'] },
        ]);
    });

    it('reads one checkout of each listed Project, on a computer that answers', async () => {
        const { read, executeAction } = fixture({ projects: [
            projectRow('ledger', '/work/asleep/ledger', { reachable: false, machineId: 'laptop', sourceId: 'source-ledger' }),
            projectRow('ledger', '/work/ledger', { sourceId: undefined }),
            projectRow('hidden', '/work/hidden', { hidden: true }),
            projectRow('brought-by-a-session', '/tmp/x', { listed: false }),
        ] });
        expect((await read()).last.projects?.value).toMatchObject([{ key: 'ledger', label: 'ledger' }]);
        expect(executeAction.mock.calls.filter(([, input]) => input.repositoryOnly).map(([, , options]) => options?.externalActionTarget)).toEqual([
            { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/work/ledger', workspaceRefId: 'ref-ledger' } },
        ]);
    });

    it('shows what answered while one Project is slow, and keeps the rest when another fails', async () => {
        const offline = new Error('target_unavailable');
        let release = (_page: object) => {};
        const slow = new Promise<object>(resolve => { release = resolve; });
        const page = (name: string) => ({ definitions: [], repoWorkflows: [
            { workflow: `repo:.happier/workflows/${name}.yaml`, path: `.happier/workflows/${name}.yaml`, status: 'available', consent: 'trusted', purpose: 'test' },
        ] });
        const { read } = fixture({
            projects: ['offline', 'healthy', 'slow'].map(name => projectRow(name, `/work/${name}`)),
            definitionPages: () => ({ definitions: [saved('first', 'test')] }),
            checkout: path => {
                if (path === '/work/offline') throw offline;
                return path === '/work/slow' ? slow : page('e2e');
            },
        });
        const states: QaOverview[] = [];
        const reading = read({}, states);
        await vi.waitFor(() => {
            expect(states.at(-1)?.library?.value).toBeDefined();
            expect([...states.at(-1)?.tests.keys() ?? []].sort()).toEqual(['healthy', 'offline']);
        });
        release(page('late'));
        const { last } = await reading;
        expect(last.tests.get('offline')).toEqual({ error: offline });
        expect(last.tests.get('healthy')?.value?.definitions).toMatchObject([{ path: '.happier/workflows/e2e.yaml' }]);
        expect(last.tests.get('slow')?.value?.definitions).toMatchObject([{ path: '.happier/workflows/late.yaml' }]);
        expect(last.library?.value?.definitions).toMatchObject([{ definitionId: 'first' }]);
    });

    it.each([
        { code: 'target_unavailable', retryable: true },
        { code: 'machine_unreachable' },
        { code: 'plugin_ui_action_read_failed', retryable: true },
    ])('retains the previous verdict after $code while publishing ready checkouts', async fault => {
        const slow = '/work/slow';
        const listed = Promise.withResolvers<void>();
        const waiting = new PluginError(fault);
        const result = (outcome: string) => ({ purpose: 'test', outcome, at: timestamp });
        const host = (latestRun: ReturnType<typeof run>, slowFiles: readonly object[] | Error): QaHostFixture => ({
            projects: [projectRow('ledger', checkout), projectRow('slow', slow)],
            branches: { [checkout]: 'main', [slow]: 'main' },
            files: { [checkout]: [testFile], [slow]: slowFiles },
            fileRuns: { [checkout]: { [testFile.workflow]: latestRun }, [slow]: { [testFile.workflow]: run('slow-red', 'failed', 1) } },
            results: { 'old-green': result('passed'), 'new-red': result('failed'), 'slow-red': result('failed') },
        });
        const previous = await historyReader(host(run('old-green', 'succeeded', 2), [testFile])).read();
        const refreshed = host(run('new-red', 'failed', 0), waiting);
        let last = previous;
        const executeAction = async (id: string, input: { repositoryOnly?: boolean }, options?: { externalActionTarget?: { project?: { directory?: string } } }) => {
            const directory = options?.externalActionTarget?.project?.directory;
            if (id === 'workflow.definition.list' && input.repositoryOnly && directory === slow) await listed.promise;
            return answerQaRead(refreshed, id, input, directory);
        };
        const reading = readQaOverview({ hostApi: { executeAction } as unknown as QaHostApi, active: true, serverId: 'home',
            previous, signal: new AbortController().signal, onChange: next => { last = next; } });
        const runs = () => needsYou(last).flatMap(row => row.runs).sort();
        try {
            await vi.waitFor(() => expect(runs()).toEqual(['new-red', 'slow-red']));
            expect(listQaNeedsYou(last).complete).toBe(false);
        } finally {
            listed.resolve();
            await reading;
        }
        expect(last.tests.get('slow')?.error).toBe(waiting);
        expect(runs()).toEqual(['new-red', 'slow-red']);
        expect(listQaTests(last).filter(test => test.project?.key === 'slow')).toHaveLength(1);
        const restored = await historyReader(host(run('new-red', 'failed', 0), [])).read(undefined, last);
        expect(listQaTests(restored).every(test => test.project?.key !== 'slow')).toBe(true);
        const denied = new PluginError({ code: 'permission_denied' });
        const withdrawn = await historyReader(host(run('new-red', 'failed', 0), denied)).read(undefined, last);
        expect(listQaTests(withdrawn).every(test => test.project?.key !== 'slow')).toBe(true);
        expect(listQaNeedsYou(last).complete).toBe(false);
    });

    it('keeps the previous Project catalog and repository verdicts during an interrupted Project read', async () => {
        const failed = run('catalog-failure', 'failed', 1);
        const host = fromHistory('repository', { payment: [failed] }, {
            'catalog-failure': { purpose: 'test', outcome: 'failed', at: timestamp },
        });
        const previous = await historyReader(host).read();
        const expected = listQaNeedsYou(previous);
        expect(expected.complete).toBe(true);
        expect(needsYou(previous)).toEqual([{ tests: ['payment'], runs: ['catalog-failure'] }]);
        const readWithError = (error: PluginError, prior: QaOverview) => historyReader(host, (id, input) => {
            if (id === 'projects.list') throw error;
            if (id === 'workflow.definition.list' && input.repositoryOnly) {
                throw new Error('an interrupted catalog read cannot authorize a checkout read');
            }
        }).read(undefined, prior);

        const interrupted = new PluginError({ code: 'plugin_ui_action_read_failed', retryable: true });
        const retained = await readWithError(interrupted, previous);
        expect(retained.projects?.error).toBe(interrupted);
        expect(retained.projects?.value).toEqual(previous.projects?.value);
        expect(listQaTests(retained)).toMatchObject(listQaTests(previous));
        expect(listQaNeedsYou(retained)).toMatchObject({ rows: expected.rows, complete: false });

        for (const code of ['permission_denied', 'sign_in_required']) {
            const refusal = new PluginError({ code });
            const withdrawn = await readWithError(refusal, retained);
            expect(withdrawn.projects?.error).toBe(refusal);
            expect(withdrawn.projects?.value).toEqual([]);
            expect(listQaTests(withdrawn)).toEqual([]);
            expect(listQaNeedsYou(withdrawn)).toEqual({ rows: [], complete: false });
        }
        const removed = await historyReader({}).read(undefined, retained);
        expect(listQaNeedsYou(removed)).toEqual({ rows: [], complete: true });
    });

    it.each([['partial', false], ['unknown', false], ['complete', true]] as const)(
        'reports an incomplete Project catalog (%s, truncated %s)',
        async (projectCoverage, projectsTruncated) => {
            const { last } = await fixture({ projectCoverage, projectsTruncated }).read();
            expect(listQaNeedsYou(last)).toEqual({ rows: [], complete: false });
        },
    );

    it('keeps a previously listed Project through an incomplete Project answer', async () => {
        const previous = await historyReader(fromHistory('repository', { payment: [run('known-red', 'failed', 0)] }, {
            'known-red': { outcome: 'failed' },
        })).read();
        const { last } = await fixture({ projectCoverage: 'partial' }).read({ previous });
        expect(listQaTests(last)).toMatchObject([{ title: 'payment', status: 'failed' }]);
        expect(listQaNeedsYou(last).complete).toBe(false);
        expect(listQaTests((await fixture().read({ previous: last })).last)).toEqual([]);
    });

    it.each([2, 20])('uses the same verdict reads per Project across %s Projects', async count => {
        const checkouts = Array.from({ length: count }, (_, i) => ({ key: `project-${i}`, path: `/work/project-${i}`, runId: `run-${i}` }));
        const reader = historyReader({
            projects: checkouts.map(({ key, path }) => projectRow(key, path)),
            files: Object.fromEntries(checkouts.map(({ path }) => [path, [testFile]])),
            branches: Object.fromEntries(checkouts.map(({ path }) => [path, 'main'])),
            fileRuns: Object.fromEntries(checkouts.map(({ path, runId }) => [path, { [testFile.workflow]: run(runId, 'failed', 0) }])),
            results: Object.fromEntries(checkouts.map(({ runId }) => [runId, { purpose: 'test', outcome: 'failed', at: timestamp }])),
        });
        expect(listQaNeedsYou(await reader.read()).complete).toBe(true);
        const calls = reader.executeAction.mock.calls;
        for (const { path, runId } of checkouts) {
            const matching = calls.filter(([, input]) => Array.isArray(input.repositoryWorkflows)
                && input.repositoryWorkflows[0]?.projectIdentity === path);
            expect(matching.map(([id]) => id)).toEqual(['workflow.run.summaries', 'workflow.run.list', 'workflow.run.list']);
            const addressed = calls.filter(([id, input]) => id === 'workflow.run.summaries'
                && Array.isArray(input.runIds) && input.runIds.includes(runId));
            expect(addressed.map(([, input]) => input.runIds)).toEqual([[runId]]);
        }
        console.info(`Project Actions (${count}): ${calls.length}; ${JSON.stringify(Object.fromEntries(
            [...new Set(calls.map(([id]) => id))].map(id => [id, calls.filter(call => call[0] === id).length]),
        ))}`);
        expect(calls.filter(([id]) => id === 'workflow.run.summaries')).toHaveLength(2 * count);
        expect(reader.pages()).toHaveLength(2 * count);
    });

    it('batches verdict reads within each Project regardless of its number of workflows', async () => {
        const measure = async (size: number) => {
            const filesFor = (prefix: string) => Array.from({ length: size }, (_, i) => ({
                workflow: `repo:.happier/workflows/${prefix}-${i}.yaml`,
                path: `.happier/workflows/${prefix}-${i}.yaml`,
                status: 'available',
                consent: 'trusted',
                purpose: i === 0 ? 'suite' : 'test',
            }));
            const ledgerFiles = filesFor('shared');
            const storeFiles = filesFor('shared');
            const fileRuns = {
                '/work/ledger': { [ledgerFiles[0]!.workflow]: run('run-ledger', 'failed', 0) },
                '/work/storefront': { [storeFiles[0]!.workflow]: run('run-store', 'failed', 0) },
            };
            const executeAction = vi.fn(async (
                id: string,
                input: { repositoryOnly?: boolean; repositoryWorkflows?: { projectIdentity: string; branch: string | null; normalizedRef: string }[]; runIds?: string[] },
                options?: { externalActionTarget?: { project?: { directory?: string } } },
            ) => {
                if (id === 'projects.list') return { items: [projectRow('ledger', '/work/ledger'), projectRow('storefront', '/work/storefront')], truncated: false, coverage: 'complete' };
                if (id === 'workflow.definition.list' && input.repositoryOnly) {
                    const dir = options?.externalActionTarget?.project?.directory ?? '';
                    const isLedger = dir === '/work/ledger';
                    return {
                        definitions: [],
                        repoWorkflows: isLedger ? ledgerFiles : storeFiles,
                        repoSource: { branch: isLedger ? 'main' : 'release', checkout: { projectKey: dir } },
                    };
                }
                if (id === 'workflow.definition.list') return { definitions: [] };
                if (id === 'workflow.run.list' || id === 'workflow.run.summaries' && input.repositoryWorkflows) {
                    return answerQaRead({ fileRuns }, id, input);
                }
                if (id === 'workflow.run.summaries' && input.runIds) {
                    return {
                        runSummaries: input.runIds.map(runId => ({
                            runId,
                            purpose: 'suite',
                            outcome: 'failed',
                            at: timestamp,
                            memberResults: [
                                { workflowRef: 'repo:.happier/workflows/shared-1.yaml', blockId: 'b1', outcome: 'failed', at: timestamp },
                                { workflowRef: 'repo:.happier/workflows/missing.yaml', blockId: 'b2', outcome: 'failed', at: timestamp },
                            ],
                        })),
                    };
                }
                return { summaries: [], remainingSourceArtifactIds: [] };
            });

            const OriginalSet = globalThis.Set;
            let workflowSetCount = 0;
            const TrackedSet = new Proxy(OriginalSet, {
                construct(target, args, newTarget) {
                    const first = args[0] && typeof args[0][Symbol.iterator] === 'function' ? [...args[0]][0] : undefined;
                    if (typeof first === 'string' && first.startsWith('repo:.happier/workflows/')) workflowSetCount += 1;
                    return Reflect.construct(target, args, newTarget);
                },
            });
            globalThis.Set = TrackedSet;
            let last: QaOverview = EMPTY_QA_OVERVIEW;
            try {
                await readQaOverview({
                    hostApi: { executeAction } as unknown as QaHostApi,
                    serverId: 'home',
                    active: true,
                    signal: new AbortController().signal,
                    onChange: next => { last = next; },
                });
            } finally {
                globalThis.Set = OriginalSet;
            }
            const summaryCalls = executeAction.mock.calls.filter(([id]) => id === 'workflow.run.summaries');
            const historyCalls = executeAction.mock.calls.filter(([id]) => id === 'workflow.run.list');
            return { workflowSetCount, summaryCalls, historyCalls, last };
        };

        const small = await measure(2);
        const large = await measure(20);
        for (const result of [small, large]) {
            for (const [project, runId] of [['/work/ledger', 'run-ledger'], ['/work/storefront', 'run-store']]) {
                expect(result.summaryCalls.filter(([, input]) => input.repositoryWorkflows?.[0]?.projectIdentity === project)).toHaveLength(1);
                expect(result.summaryCalls.filter(([, input]) => input.runIds?.includes(runId))).toHaveLength(1);
                expect(result.historyCalls.filter(([, input]) => input.repositoryWorkflows?.[0]?.projectIdentity === project)).toHaveLength(2);
            }
            expect(result.summaryCalls).toHaveLength(4);
            expect(result.historyCalls).toHaveLength(4);
        }
        expect(large.workflowSetCount).toBe(small.workflowSetCount);
        expect(large.workflowSetCount).toBe(2);
        expect(listQaNeedsYou(large.last).complete).toBe(true);
        expect(listQaTests(large.last).find(test => test.project?.key === 'ledger' && test.open.kind === 'repository' && test.open.workflow === 'repo:.happier/workflows/shared-1.yaml')?.verdict?.run.runId).toBe('run-ledger');
        expect(listQaTests(large.last).find(test => test.project?.key === 'storefront' && test.open.kind === 'repository' && test.open.workflow === 'repo:.happier/workflows/shared-1.yaml')?.verdict?.run.runId).toBe('run-store');
        expect(listQaTests(large.last).some(test => test.project?.key === 'ledger' && test.open.kind === 'repository' && test.open.workflow === 'repo:.happier/workflows/missing.yaml')).toBe(false);

        // Missing source on a Project with files marks complete: false; empty definitions without source keeps complete: true.
        const missingSource = async (withFile: boolean) => {
            const { read } = fixture({
                projects: [projectRow('ledger', '/work/ledger')],
                checkout: () => ({
                    definitions: [],
                    repoWorkflows: withFile ? [{ workflow: 'repo:.happier/workflows/a.yaml', path: '.happier/workflows/a.yaml', status: 'available', consent: 'trusted', purpose: 'test' }] : [],
                }),
            });
            return (await read()).last.repositoryVerdicts?.get('ledger')?.complete;
        };
        expect(await missingSource(true)).toBe(false);
        expect(await missingSource(false)).toBe(true);
    });
});

describe('suite failures in Needs you', () => {
    const failed = run('suite-run', 'failed', 20);
    const missing = (workflowRef: string, locator: string, invocation: string, row?: number) => ({
        ...member(workflowRef, 'failed', 20, row), missingControl: { locator, ambiguous: false },
        failedStepInvocationId: invocation,
    });

    it.each(['saved', 'repository'] as const)('shows both ref kinds from a %s suite with constant reads', async source => {
        const measure = async (count: number) => {
            const files = Array.from({ length: count - 1 }, (_, index) => fileRow(`repo-test-${index}`, 'test'));
            const repoSuite = source === 'repository';
            const reader = historyReader({
                projects: [projectRow('ledger', checkout)], branches: { [checkout]: 'main' },
                saved: [savedRow('saved-test', 'saved-test', 'test'), ...(!repoSuite ? [savedRow('release', 'release', 'suite')] : [])],
                files: { [checkout]: [...files, ...(repoSuite ? [suiteFile] : [])] },
                runs: repoSuite ? {} : { release: failed },
                fileRuns: repoSuite ? { [checkout]: { [suiteFile.workflow]: failed } } : {},
                results: { 'suite-run': { purpose: 'suite', outcome: 'failed',
                    workspaceRefId: 'ref-ledger',
                    memberResults: [
                        missing('saved-test', '#control', 'saved-step'),
                        ...files.map(({ workflow }, i) => missing(workflow, '#control', `repo-step-${i}`)),
                    ] } },
            });
            const overview = await reader.read();
            const rows = needsYou(overview);
            const titles = rows.flatMap(row => row.tests).sort();
            const expected = ['saved-test', ...files.map((_, i) => `repo-test-${i}`)].sort();
            return { titles, expected, rowCount: rows.length, reads: reader.executeAction.mock.calls.length, opened: reader.opened() };
        };
        const small = await measure(2);
        const large = await measure(20);
        expect(small.reads).toBe(large.reads);
        expect([small.rowCount, large.rowCount]).toEqual(source === 'repository' ? [2, 2] : [1, 1]);
        console.info(`Mixed ${source} suites, 2 and 20 members: ${small.reads} and ${large.reads} Action reads`);
        expect(small.opened).toEqual(['suite-run']);
        expect(large.opened).toEqual(['suite-run']);
        expect(small.titles).toEqual(small.expected);
        expect(large.titles).toEqual(large.expected);
    });

    it('opens both missing controls at their own steps without duplicating the test', async () => {
        const overview = await historyReader(fromHistory('saved', { release: [failed] }, {
            'suite-run': { purpose: 'suite', outcome: 'failed', memberResults: [
                missing('payment', '#first', 'first-step', 0),
                missing('payment', '#second', 'second-step', 1),
                missing('payment', '#second', 'repeated-second-step', 2),
            ] },
        }, true)).read();
        const tests = listQaTests(overview);
        expect(tests.filter(({ purpose }) => purpose === 'test').map(({ title }) => title)).toEqual(['payment']);
        expect(listQaNeedsYou(overview).rows.map(({ tests, runs, missingControl }) => ({
            tests: tests.map(({ title }) => title), control: missingControl?.locator,
            runs: runs.map(({ runId, failedStepInvocationId }) => [runId, failedStepInvocationId]),
        }))).toEqual([
            { tests: ['payment'], control: '#first', runs: [['suite-run', 'first-step']] },
            { tests: ['payment'], control: '#second', runs: [['suite-run', 'second-step']] },
        ]);
    });
});

describe.each(['saved', 'repository'] as const)('R1 %s suite result history', source => {
    const settings = fileRow('settings', 'test', { title: 'Settings' });
    const payment = fileRow('payment', 'test', { title: 'Payment' });
    const repoSuite = source === 'repository';
    const paymentRef = repoSuite ? payment.workflow : 'payment';
    const settingsRef = repoSuite ? settings.workflow : 'settings';
    const featureCheckout = '/work/ledger-feature';
    const suiteHistory = (runs: readonly ReturnType<typeof run>[], results: QaHostFixture['results'], repoMembers = repoSuite): QaHostFixture => ({
        ...(!repoSuite ? {
            saved: [savedRow('release', 'Release', 'suite'),
                ...(!repoMembers ? [savedRow('payment', 'Payment', 'test'), savedRow('settings', 'Settings', 'test')] : [])],
            runs: { release: runs },
        } : { fileRuns: { '["ledger","main"]': { [suiteFile.workflow]: runs } } }),
        ...(repoMembers ? {
            projects: [projectRow('ledger', checkout), projectRow('ledger', featureCheckout, {
                workspaceAddress: { serverId: 'home', workspaceId: 'ref-feature', machineId: 'machine', rootPath: featureCheckout },
            })],
            branches: { [checkout]: 'main', [featureCheckout]: 'feature' },
            projectKeys: { [checkout]: 'ledger', [featureCheckout]: 'ledger' },
            files: { [checkout]: [payment, settings, ...(repoSuite ? [suiteFile] : [])] },
        } : {}),
        results,
    });
    const failing = (ref: string, minutes: number, step: string) => ({
        ...member(ref, 'failed', minutes), failedStepInvocationId: step, missingControl: { locator: '#save', ambiguous: false },
    });

    it('keeps the previous red sibling in Tests and Needs you after a partial pass', async () => {
        const full = run('full', 'failed', 20);
        const partial = run('settings-only', 'succeeded', 5);
        const overview = await historyReader(suiteHistory([partial, full], {
            full: { purpose: 'suite', outcome: 'failed', memberResults: [
                failing(paymentRef, 22, 'payment-step'), member(settingsRef, 'passed', 21),
            ] },
            'settings-only': { purpose: 'suite', outcome: 'passed', memberResults: [member(settingsRef, 'passed', 6)] },
        })).read();
        expect.soft(needsYou(overview)).toEqual([{ tests: ['Payment'], runs: ['full'] }]);
        expect(listQaTests(overview).filter(test => test.purpose === 'test')).toMatchObject([
            { title: 'Payment', status: 'failed', lastRun: { runId: 'full', failedStepInvocationId: 'payment-step' } },
            { title: 'Settings', status: 'passed', lastRun: { runId: 'settings-only' } },
        ]);
    });

    it('keeps the earlier green sibling after a failed-only rerun and clears the repaired test', async () => {
        const full = run('full', 'failed', 20);
        const retry = run('payment-only', 'succeeded', 5);
        const overview = await historyReader(suiteHistory([retry, full], {
            full: { purpose: 'suite', outcome: 'failed', memberResults: [
                failing(paymentRef, 22, 'payment-step'), member(settingsRef, 'passed', 21),
            ] },
            'payment-only': { purpose: 'suite', outcome: 'passed', memberResults: [
                member(settingsRef, 'skipped', 5), member(paymentRef, 'passed', 6),
            ] },
        })).read();
        expect.soft(needsYou(overview)).toEqual([]);
        expect(listQaTests(overview).filter(test => test.purpose === 'test')).toMatchObject([
            { title: 'Payment', status: 'passed', lastRun: { runId: 'payment-only' } },
            { title: 'Settings', status: 'passed', lastRun: { runId: 'full' } },
        ]);
    });

    it('opens the first member that hit the control in the newest finished Run', async () => {
        const older = run('older-finish', 'failed', 25);
        const later = run('newer-finish', 'failed', 40, { finishedAt: timestamp });
        const overview = await historyReader(suiteHistory([older, later], {
            'older-finish': { purpose: 'suite', outcome: 'failed', memberResults: [
                failing(settingsRef, 30, 'settings-old'), failing(paymentRef, 28, 'payment-old'),
            ] },
            'newer-finish': { purpose: 'suite', outcome: 'failed', memberResults: [
                failing(paymentRef, 38, 'payment-last'), failing(settingsRef, 39, 'settings-last'),
            ] },
        })).read();
        const tests = listQaTests(overview).filter(test => test.purpose === 'test');
        expect.soft(tests.map(({ title, lastRun }) => [title, lastRun])).toEqual([
            ['Payment', expect.objectContaining({ runId: 'newer-finish', at: timestamp, failedStepInvocationId: 'payment-last' })],
            ['Settings', expect.objectContaining({ runId: 'newer-finish', at: timestamp, failedStepInvocationId: 'settings-last' })],
        ]);
        expect(listQaNeedsYou(overview).rows[0]?.runs).toMatchObject([
            { runId: 'newer-finish', failedStepInvocationId: 'settings-last' },
        ]);
    });

    it('keeps the file link on its own checkout and opens the original result', async () => {
        const suite = run('on-feature', 'failed', 20);
        const histories = suiteHistory([suite], {
            'on-feature': { purpose: 'suite', outcome: 'failed',
                workspaceRefId: repoSuite ? 'ref-ledger' : 'ref-feature', memberResults: [
                    failing(payment.workflow, 21, 'member-payment'),
                ] },
        }, true);
        const overview = await historyReader({ ...histories, files: { ...histories.files, [featureCheckout]: [payment] } }).read();
        const test = listQaTests(overview).find(test => test.title === 'Payment' && test.project?.branch === (repoSuite ? 'main' : 'feature'))!;
        const row = listQaNeedsYou(overview).rows[0]!;
        expect(row.tests.map(test => test.title)).toEqual(['Payment']);
        expect(row.runs[0]).toMatchObject({ runId: 'on-feature', failedStepInvocationId: 'member-payment' });
        expect(new URL(qaTestHref(test.open, 'home'), 'https://happier.invalid').searchParams.get('projectSourceId'))
            .toBe(repoSuite ? 'ref-ledger' : 'ref-feature');
        if (!repoSuite) {
            expect(test.verdict).toBeUndefined();
            expect(test.unassignedResults).toMatchObject([{ suiteTitle: 'Release', verdict: { outcome: 'failed' } }]);
            expect(row.project?.branch).toBeUndefined();
        }
    });

    it('ranks competing Needs you links for one control by the Run finish, using each member’s step', async () => {
        const older = run('older', 'failed', 5);
        const newer = run('newer', 'failed', 40, { finishedAt: timestamp });
        const overview = await historyReader(suiteHistory([older, newer], {
            older: { purpose: 'suite', outcome: 'failed', memberResults: [failing(paymentRef, 6, 'payment-stop')] },
            newer: { purpose: 'suite', outcome: 'failed', memberResults: [failing(settingsRef, 39, 'settings-stop')] },
        })).read();
        expect(listQaNeedsYou(overview).rows.map(row => row.runs.map(run => qaRunHref(run, { serverId: 'home' })))).toEqual([[
            '/workflows/runs/newer?invocationId=settings-stop&serverId=home',
            '/workflows/runs/older?invocationId=payment-stop&serverId=home',
        ]]);
    });
});

it.each([false, true])('reads the newest dated off-catalog member, including when a Run lacks a finish time: %s', async missingFinish => {
    const memberRef = fileRow('only-in-checkout').workflow;
    const head = run('latest-suite', 'succeeded', 1);
    const earlierMember = run('earlier-member', 'failed', 7);
    const finish = run('clock', 'failed', missingFinish ? 0 : 4).startedAt;
    const laterFinish = run('later-finish', 'failed', 20, { finishedAt: missingFinish ? null : finish });
    const filler = Array.from({ length: 6 }, (_, index) => run(`fill-${index}`, 'succeeded', 2 + index));
    const history = {
        saved: [savedRow('release', 'Release', 'suite')],
        runs: { release: [head, ...filler, earlierMember, laterFinish] },
        results: {
            [head.runId]: { purpose: 'suite', outcome: 'passed' },
            [earlierMember.runId]: { purpose: 'suite', outcome: 'failed', workspaceRefId: 'ledger-workspace',
                memberResults: [member(memberRef, 'failed', 7)] },
            [laterFinish.runId]: { purpose: 'suite', outcome: 'failed',
                workspaceRefId: 'ledger-workspace', memberResults: [member(memberRef, 'failed', 4)] },
        },
    };
    const reader = historyReader(history);
    const overview = await reader.read();
    expect(overview.library?.value?.verdicts.complete).toBe(true);
    expect(listQaNeedsYou(overview).rows.flatMap(row => row.runs.map(run => run.runId)))
        .toContain(missingFinish ? earlierMember.runId : laterFinish.runId);
    expect(reader.opened()).toHaveLength(8);
    expect(reader.opened()).not.toContain(missingFinish ? laterFinish.runId : earlierMember.runId);
});

it('keeps both repository failures visible when settled membership is interrupted on refresh', async () => {
    const open = fileRow('open', 'test', { title: 'Open' });
    const paid = fileRow('paid', 'test', { title: 'Paid' });
    const full = run('full', 'failed', 20);
    const chosen = run('paid-only', 'failed', 1);
    const missingControl = { locator: { kind: 'role', role: 'button', name: 'Save filter' }, ambiguous: false };
    const catalog = {
        projects: [projectRow('ledger', checkout)], branches: { [checkout]: 'main' },
        projectKeys: { [checkout]: 'ledger' }, files: { [checkout]: [suiteFile, open, paid] },
    };
    const fullResult = { purpose: 'suite', outcome: 'failed', missingControl, memberResults: [
        { ...member(open.workflow, 'failed', 20), blockId: 'open', failedStepInvocationId: 'full-open', missingControl },
        { ...member(paid.workflow, 'failed', 20), blockId: 'paid', failedStepInvocationId: 'full-paid', missingControl },
    ] };
    const refused = new PluginError({ code: 'plugin_ui_action_read_failed', retryable: true });
    const read = async (runs: readonly typeof full[], interrupted = false, previous?: QaOverview) => {
        const fixture = { ...catalog, fileRuns: { ledger: { [suiteFile.workflow]: runs } }, results: {
            full: fullResult,
            'paid-only': { purpose: 'suite', outcome: 'failed', missingControl, memberResults: [
                { ...member(open.workflow, 'skipped', 1), blockId: 'open' },
                { ...member(paid.workflow, 'failed', 1), blockId: 'paid', failedStepInvocationId: 'chosen-paid', missingControl },
            ] },
        } };
        const executeAction = async (id: string, input: { states?: string[]; repositoryWorkflows?: unknown },
            options?: { externalActionTarget?: { project?: { directory?: string } } }) => {
            if (id === 'workflow.run.list' || id === 'workflow.run.summaries') {
                const request = WorkflowActionInputSchemasV1[id].parse(input);
                if (interrupted && id === 'workflow.run.list' && input.repositoryWorkflows && input.states?.includes('failed')) throw refused;
                const answer = answerQaRead(fixture, id, request);
                // Repository summary cards carry only their addressed Run and state.
                if (id === 'workflow.run.summaries' && input.repositoryWorkflows) {
                    const page = answer as { repositoryWorkflowSummaries: readonly {
                        lastRun: { runId: string; state: string; errorCode: string | null } | null;
                    }[] };
                    return WorkflowActionOutputSchemasV1[id].parse({ repositoryWorkflowSummaries: page.repositoryWorkflowSummaries.map(row => {
                        const { lastRun } = row;
                        return { ...row, lastRun: lastRun && { runId: lastRun.runId, state: lastRun.state, errorCode: lastRun.errorCode } };
                    }) });
                }
                return WorkflowActionOutputSchemasV1[id].parse(answer);
            }
            return answerQaRead(fixture, id, input, options?.externalActionTarget?.project?.directory);
        };
        let latest = EMPTY_QA_OVERVIEW;
        await readQaOverview({ hostApi: { executeAction } as unknown as QaHostApi, serverId: 'home', active: true,
            signal: new AbortController().signal, previous, onChange: next => { latest = next; } });
        return latest;
    };
    const links = (overview: QaOverview) => listQaTests(overview).filter(test => test.purpose === 'test')
        .map(({ title, status, lastRun }) => [title, status, lastRun?.runId, lastRun?.failedStepInvocationId]);
    const initial = await read([full]);
    expect(links(initial)).toEqual([
        ['Open', 'failed', 'full', 'full-open'], ['Paid', 'failed', 'full', 'full-paid'],
    ]);
    const refreshed = await read([chosen, full], true, initial);
    expect(listQaNeedsYou(refreshed).complete).toBe(false);
    expect.soft(links(refreshed)).toEqual([
        ['Open', 'failed', 'full', 'full-open'], ['Paid', 'failed', 'paid-only', 'chosen-paid'],
    ]);
    expect.soft(needsYou(refreshed)).toEqual([{ tests: ['Open', 'Paid'], runs: ['paid-only', 'full'] }]);
    // The following complete scan is authoritative even if history was removed meanwhile.
    const reloaded = await read([chosen], false, refreshed);
    expect(listQaNeedsYou(reloaded).complete).toBe(true);
    expect(links(reloaded)).toEqual([
        ['Paid', 'failed', 'paid-only', 'chosen-paid'], ['Open', undefined, undefined, undefined],
    ]);
});

describe('repository branch results', () => {
    const other = '/work/ledger-feature';
    const branches = { [checkout]: 'main', [other]: 'feature' };
    const shared = {
        projects: [projectRow('ledger', checkout), projectRow('ledger', other, {
            workspaceAddress: { serverId: 'home', workspaceId: 'ref-feature', machineId: 'machine', rootPath: other },
        })],
        branches,
        projectKeys: { [checkout]: 'ledger-repo', [other]: 'ledger-repo' },
        files: { [checkout]: [testFile], [other]: [testFile] },
        fileRuns: {
            '["ledger-repo","main"]': { [testFile.workflow]: run('main-red', 'failed', 20) },
            '["ledger-repo","feature"]': { [testFile.workflow]: run('feature-green', 'succeeded', 1) },
        },
        results: {
            'main-red': { outcome: 'failed', at: timestamp, workspaceRefId: 'ref-ledger' },
            'feature-green': { outcome: 'passed', at: timestamp, workspaceRefId: 'ref-feature' },
        },
    } satisfies QaHostFixture;

    const branchResults = (overview: QaOverview) => listQaTests(overview).filter(test => test.project).map(test => ({
        ...test.project, status: test.status, run: test.lastRun?.runId,
    }));
    const expectBoth = (overview: QaOverview) => {
        expect(branchResults(overview)).toEqual([
            expect.objectContaining({ branch: 'main', status: 'failed', run: 'main-red' }),
            expect.objectContaining({ branch: 'feature', status: 'passed', run: 'feature-green' }),
        ]);
        expect(listQaNeedsYou(overview).rows[0]?.project).toMatchObject({ branch: 'main' });
    };

    it('shows opposite results for the same file and Project on two branches', async () => {
        expectBoth(await historyReader(shared).read());
    });

    it('reads only the Project checkout selected by the host and reports a stale branch selection', async () => {
        const reader = historyReader(shared);
        const read = async (branch: string) => {
            let last = EMPTY_QA_OVERVIEW;
            await readQaOverview({ hostApi: { executeAction: reader.executeAction } as unknown as QaHostApi,
                serverId: 'home', active: true, signal: new AbortController().signal,
                projectScope: { workspaceId: 'ref-feature', branch }, onChange: state => { last = state; } });
            return last;
        };
        expect(branchResults(await read('feature'))).toEqual([
            expect.objectContaining({ branch: 'feature', status: 'passed' }),
        ]);
        expect(reader.executeAction.mock.calls.filter(([id, input]) => id === 'workflow.definition.list' && input.repositoryOnly)
            .map(([, , options]) => options?.externalActionTarget?.project?.directory)).toEqual([other]);
        const mismatch = await read('main');
        expect(branchResults(mismatch)).toEqual([]);
        expect(mismatch.tests.get('ledger')?.value?.requestedBranchUnavailable).toBe(true);
    });

    it('credits a saved Suite member to its recorded branch even when its checkout is now on another branch', async () => {
        const suite = run('saved-suite', 'failed', 0);
        const overview = await historyReader({ ...shared, saved: [savedRow('nightly', 'Nightly', 'suite')], runs: { nightly: suite },
            results: { ...shared.results, 'saved-suite': {
                outcome: 'failed', workspaceRefId: 'ref-feature', memberResults: [
                    { ...member(testFile.workflow, 'failed', 0), failedStepInvocationId: 'main-stop',
                        repositorySource: { branch: 'main', checkout: { projectKey: 'ledger-repo',
                            workspace: { serverId: 'home', workspaceId: 'ref-feature' } } } },
                ],
            } },
        }).read();
        expect(branchResults(overview)).toEqual([
            expect.objectContaining({ branch: 'main', status: 'failed', run: 'saved-suite' }),
            expect.objectContaining({ branch: 'feature', status: 'passed', run: 'feature-green' }),
        ]);
        expect(listQaNeedsYou(overview).rows).toEqual([
            expect.objectContaining({ project: expect.objectContaining({ branch: 'main' }),
                runs: [expect.objectContaining({ runId: 'saved-suite', failedStepInvocationId: 'main-stop' })] }),
        ]);
    });

    it('drops the previous branch as soon as the same checkout reports switching branches', async () => {
        const previous = await historyReader({ ...shared, projects: shared.projects.slice(0, 1) }).read();
        const switched = await historyReader({ ...shared, projects: shared.projects.slice(0, 1),
            branches: { [checkout]: 'feature' } }).read(state => {
            if (branchResults(state).some(row => 'branch' in row && row.branch === 'feature')) {
                expect(branchResults(state).some(row => row.run === 'main-red')).toBe(false);
            }
        }, previous);
        expect(branchResults(switched)).toEqual([expect.objectContaining({ branch: 'feature', status: 'passed', run: 'feature-green' })]);
        expect(listQaNeedsYou(switched).rows).toEqual([]);
    });

    it('does not keep another branch’s verdicts when history refresh is interrupted after a switch', async () => {
        const single = { ...shared, projects: shared.projects.slice(0, 1) };
        const before = await historyReader(single).read();
        expect(branchResults(before)).toEqual([
            expect.objectContaining({ branch: 'main', status: 'failed', run: 'main-red' }),
        ]);
        expect(listQaNeedsYou(before).complete).toBe(true);

        const switched = await historyReader({
            ...single, branches: { [checkout]: 'feature' }, fileRuns: { ...shared.fileRuns, '["ledger-repo","feature"]': {} },
        }, (id, input) => {
            if (id === 'workflow.run.list' && input.repositoryWorkflows
                && Array.isArray(input.states) && input.states.includes('failed')) {
                throw new PluginError({ code: 'plugin_ui_action_read_failed', retryable: true });
            }
        }).read(undefined, before);
        expect(branchResults(switched)).toEqual([
            expect.objectContaining({ branch: 'feature', status: undefined, run: undefined }),
        ]);
        expect(listQaNeedsYou(switched)).toMatchObject({ complete: false, rows: [] });
    });

    it('finds an older-started later-finished failure without opening older results or borrowing another branch’s finish time', async () => {
        const head = run('main-green', 'succeeded', 1);
        const fillers = Array.from({ length: 7 }, (_, index) => run(`main-filler-${index}`, 'succeeded', index + 2));
        const late = run('main-late-red', 'failed', 20, { finishedAt: timestamp });
        const stale = run('main-stale-red', 'failed', 21);
        const feature = run('feature-newer-green', 'succeeded', 0, { finishedAt: '2026-12-29T10:01:00.000Z' });
        const reader = historyReader({ ...shared, fileRuns: {
            '["ledger-repo","main"]': { [testFile.workflow]: [head, ...fillers, late, stale] },
            '["ledger-repo","feature"]': { [testFile.workflow]: feature },
        }, results: {
            ...Object.fromEntries([head, ...fillers, feature].map(row => [row.runId, { outcome: 'passed' }])),
            [late.runId]: { outcome: 'failed' },
            [stale.runId]: { outcome: 'failed' },
        } });
        const overview = await reader.read();
        expect(branchResults(overview)).toEqual([
            expect.objectContaining({ branch: 'main', status: 'failed', run: late.runId }),
            expect.objectContaining({ branch: 'feature', status: 'passed', run: feature.runId }),
        ]);
        expect(listQaNeedsYou(overview)).toMatchObject({ complete: true, rows: [
            { project: { branch: 'main' }, runs: [{ runId: late.runId }] },
        ] });
        expect(reader.pages()).toContainEqual(expect.objectContaining({ order: 'finished_at', limit: 8,
            repositoryWorkflows: [expect.objectContaining({ projectIdentity: 'ledger-repo', branch: 'main' })],
        }));
        expect(reader.pages().filter(page => page.order === 'finished_at' && page.cursor)).toEqual([]);
        expect(reader.opened()).toContain(late.runId);
        expect(reader.opened()).not.toContain(stale.runId);
    });

    it('removes withdrawn checkout results even when a sibling checkout remains', async () => {
        const previous = await historyReader(shared).read();
        const retained = await historyReader({ ...shared, projects: shared.projects.slice(1) }).read(undefined, previous);
        expect(branchResults(retained)).toEqual([expect.objectContaining({ branch: 'feature', status: 'passed' })]);
        expect(listQaNeedsYou(retained).rows).toEqual([]);
    });

    it('retains the last proven branch for an interrupted checkout without borrowing its siblings’ results', async () => {
        const previous = await historyReader(shared).read();
        const offline = await historyReader({ ...shared, files: { ...shared.files, [checkout]: new PluginError({ code: 'machine_offline' }) } }).read(undefined, previous);
        expectBoth(offline);
        expect(listQaNeedsYou(offline).complete).toBe(false);
    });

    it('keeps an unknown-branch member and its failed occurrence in Needs you while the named branch stays green', async () => {
        const suite = run('saved-suite', 'failed', 0);
        const overview = await historyReader({ ...shared,
            saved: [savedRow('nightly', 'Nightly', 'suite')], runs: { nightly: suite },
            results: { ...shared.results, 'saved-suite': {
                outcome: 'failed', workspaceRefId: 'ref-feature', memberResults: [
                    { ...member(testFile.workflow, 'failed', 0), failedStepInvocationId: 'unknown-branch-stop' },
                ],
            } },
        }).read();
        expectBoth(overview);
        const feature = listQaTests(overview).find(test => test.lastRun?.runId === 'feature-green');
        expect(feature).toMatchObject({ unassignedResults: [{ suiteTitle: 'Nightly', verdict: { outcome: 'failed' } }] });
        expect(listQaNeedsYou(overview).rows).toEqual(expect.arrayContaining([
            expect.objectContaining({ runs: [expect.objectContaining({ runId: 'saved-suite', failedStepInvocationId: 'unknown-branch-stop' })] }),
        ]));
    });
});

function crossGroupHistory(source: 'saved' | 'repository', kind: 'named' | 'omitted' | 'never-member'): QaHostFixture {
    const repositorySuite = source === 'repository';
    const projectKey = 'ledger';
    const payment = fileRow('payment', 'test', { title: 'Payment' });
    const paymentRef = repositorySuite ? 'payment' : payment.workflow;
    const paymentSource = repositorySuite ? {} : {
        repositorySource: { branch: 'main', checkout: { projectKey, workspace: { serverId: 'home', workspaceId: 'ref-ledger' } } },
    };
    const green = run('payment-green', 'succeeded', 12);
    const red = run('suite-payment-red', 'failed', 11);
    const newer = Array.from({ length: 10 }, (_, index) => run(`suite-${index}`, 'succeeded', index + 1));
    const suiteRuns = [...newer, red];
    const results: NonNullable<QaHostFixture['results']> = {
        [green.runId]: { purpose: 'test', outcome: 'passed' },
        [red.runId]: { purpose: 'suite', outcome: 'failed', memberResults: [
            kind === 'never-member' ? member('unlisted', 'failed', 11) : { ...member(paymentRef, 'failed', 11), ...paymentSource },
        ] },
        ...Object.fromEntries(newer.map(({ runId }, index) => [runId, {
            purpose: 'suite', outcome: 'passed', memberResults: [
                member('sibling', 'passed', index + 1),
                ...(kind === 'named' ? [{ ...member(paymentRef, 'skipped', index + 1), ...paymentSource }] : []),
            ],
        }])),
    };
    return {
        projects: [projectRow(projectKey, checkout)],
        branches: { [checkout]: 'main' }, projectKeys: { [checkout]: projectKey },
        saved: repositorySuite ? [savedRow('payment', 'Payment', 'test')] : [savedRow('release', 'Release', 'suite')],
        files: { [checkout]: repositorySuite ? [suiteFile] : [payment] },
        runs: repositorySuite ? { payment: [green] } : { release: suiteRuns },
        fileRuns: { [projectKey]: repositorySuite ? { [suiteFile.workflow]: suiteRuns } : { [payment.workflow]: [green] } },
        results,
    };
}

describe.each(['saved', 'repository'] as const)('cross-group %s suite verdict', source => {
    it.each(['named', 'omitted'] as const)('keeps the latest failure when newer Runs leave the member %s', async kind => {
        const history = crossGroupHistory(source, kind);
        const first = historyReader(history);
        const partial: QaOverview[] = [];
        const overview = await first.read(state => partial.push(state));
        const warm = historyReader(history);
        const refreshed = await warm.read(state => partial.push(state), overview);
        const payment = (state: QaOverview) => listQaTests(state).find(test => test.title === 'Payment');
        expect.soft(partial.some(state => !listQaNeedsYou(state).complete && payment(state)?.lastRun?.runId === 'payment-green')).toBe(true);
        expect.soft(partial.filter(state => !listQaNeedsYou(state).complete).map(state => payment(state)?.status)).not.toContain('passed');
        for (const state of [overview, refreshed]) {
            expect.soft(payment(state)).toMatchObject({ status: 'failed', lastRun: { runId: 'suite-payment-red' } });
            const joined = listQaNeedsYou(state, listQaTests(state));
            expect.soft(joined.complete).toBe(true);
            expect.soft(joined.rows.flatMap(row => row.tests).filter(test => test.title === 'Payment').map(test => test.lastRun?.runId))
                .toEqual(['suite-payment-red']);
        }
        expect(warm.opened()).toEqual([]);
    });
});

it('keeps a test’s own pass when no Run of a suite in the other group included it', async () => {
    const overview = await historyReader(crossGroupHistory('saved', 'never-member')).read();
    expect(listQaNeedsYou(overview).complete).toBe(true);
    expect(listQaTests(overview).find(test => test.title === 'Payment'))
        .toMatchObject({ status: 'passed', lastRun: { runId: 'payment-green' } });
});

it('checks equal finishes and stops opening older suite results once the opposite test has a newer verdict', async () => {
    const history = crossGroupHistory('saved', 'never-member');
    const test = fileRow('payment', 'test');
    const suiteRuns = Array.from({ length: 140 }, (_, index) => run(`suite-age-${index}`, 'succeeded', index < 9 ? Math.min(index, 7) : index));
    // The ninth Run ties the test and must be opened. The first portion after the
    // initial page includes an older finish, so the rest of that list is unnecessary.
    suiteRuns[7] = { ...suiteRuns[7]!, runId: 'suite-tie-z' };
    suiteRuns[8] = { ...suiteRuns[8]!, runId: 'suite-tie-a' };
    const reader = historyReader({ ...history,
        runs: { release: suiteRuns },
        fileRuns: { ledger: { [test.workflow]: [run('payment-green', 'succeeded', 7)] } },
        results: { ...history.results, ...Object.fromEntries(suiteRuns.map(({ runId }) => [runId, { outcome: 'passed' }])) },
    });
    const overview = await reader.read();
    expect(listQaTests(overview).find(row => row.title === 'Payment')).toMatchObject({ status: 'passed' });
    expect(listQaNeedsYou(overview).complete).toBe(true);
    expect(reader.opened()).toContain('suite-tie-a');
    expect(reader.opened()).not.toContain('suite-age-16');
    expect(reader.pages().filter(page => page.order === 'finished_at' && page.cursor)).toEqual([
        expect.not.objectContaining({ limit: expect.anything() }),
    ]);
    const portions = reader.executeAction.mock.calls.filter(([id, input]) => id === 'workflow.run.summaries' && Array.isArray(input.runIds));
    expect(portions.every(([, input]) => (input.runIds as unknown[]).length <= 8)).toBe(true);
});

it('publishes a newly read failure during refresh before the other group answers', async () => {
    const history = crossGroupHistory('saved', 'never-member');
    const before = historyReader(history);
    const previous = await before.read();
    expect(previous.library?.value?.verdicts).toMatchObject({ complete: true, history: expect.anything() });
    expect(before.pages().some(page => page.sourceArtifactIds && page.cursor)).toBe(true);
    expect(listQaTests(previous).find(row => row.title === 'Payment')).toMatchObject({ status: 'passed' });

    const latest = run('new-suite-red', 'failed', 0);
    const slow = Promise.withResolvers<void>();
    const refreshing = historyReader({
        ...history,
        runs: { release: [latest, ...history.runs!.release as readonly ReturnType<typeof run>[]] },
        results: { ...history.results, [latest.runId]: { purpose: 'suite', outcome: 'failed', memberResults: [
            { ...member(testFile.workflow, 'failed', 0),
                repositorySource: { branch: 'main', checkout: { projectKey: 'ledger', workspace: { serverId: 'home', workspaceId: 'ref-ledger' } } } },
        ] } },
    }, (id, input) => {
        if (id === 'workflow.run.list' && input.repositoryWorkflows) return slow.promise;
    });
    let visible = previous;
    const pending = refreshing.read(state => { visible = state; }, previous);
    try {
        await vi.waitFor(() => {
            expect(visible.reading).toBe(true);
            expect(listQaTests(visible).find(row => row.title === 'Payment'))
                .toMatchObject({ status: 'failed', lastRun: { runId: latest.runId } });
        });
        expect(listQaNeedsYou(visible)).toMatchObject({ complete: false });
        expect(refreshing.opened()).toEqual([latest.runId]);
    } finally {
        slow.resolve();
        await pending;
    }
});

describe.each(['saved', 'repository'] as const)('incomplete %s reads and Run state', source => {
    const isSaved = source === 'saved';
    const payment = (overview: QaOverview) => listQaTests(overview).find(row => row.title === 'Payment');

    it.each(['passed', 'failed'] as const)('ignores a stopped suite card with a %s member', async outcome => {
        const fixture = crossGroupHistory(source, outcome === 'passed' ? 'omitted' : 'never-member');
        const prior = await historyReader(fixture).read();
        const expected = payment(prior);
        expect(expected?.status).toBe(outcome === 'passed' ? 'failed' : 'passed');
        const stopped = run('stopped-suite-card', 'cancelled', 0);
        const history = (isSaved ? fixture.runs!.release : fixture.fileRuns!.ledger![suiteFile.workflow]) as readonly ReturnType<typeof run>[];
        const cardMember = isSaved
            ? { ...member(testFile.workflow, outcome, 0), repositorySource: {
                branch: 'main', checkout: { projectKey: 'ledger', workspace: { serverId: 'home', workspaceId: 'ref-ledger' } },
            } }
            : member('payment', outcome, 0);
        const reader = historyReader({ ...fixture,
            ...(isSaved ? { runs: { release: [stopped, ...history] } }
                : { fileRuns: { ledger: { [suiteFile.workflow]: [stopped, ...history] } } }),
            results: { ...fixture.results, [stopped.runId]: { purpose: 'suite', memberResults: [cardMember], at: stopped.finishedAt! } },
        }, (id, input) => {
            if (id === 'workflow.run.list' && input.cursor && (isSaved ? input.sourceArtifactIds : input.repositoryWorkflows)) {
                throw new PluginError({ code: 'content_unavailable' });
            }
        });
        const final = await reader.read(undefined, prior);
        expect(payment(final)).toMatchObject({ status: expected?.status, lastRun: { runId: expected?.lastRun?.runId } });
        expect(listQaNeedsYou(final).complete).toBe(false);
    });

    it.each(['definition', 'changed catalog'] as const)('keeps prior results through a failed %s read', async stage => {
        const fixture = crossGroupHistory(source, 'omitted');
        const previous = await historyReader(fixture).read();
        expect(payment(previous)).toMatchObject({ status: 'failed' });
        const next = stage === 'definition' ? fixture : isSaved
            ? { ...fixture, saved: [...fixture.saved!, savedRow('extra', 'Extra', 'test')] }
            : { ...fixture, files: { [checkout]: [...(fixture.files![checkout] as readonly object[]), fileRow('extra', 'test')] } };
        const final = await historyReader(next, (id, input) => {
            const group = id === 'workflow.definition.list' ? Boolean(input.repositoryOnly) : Boolean(input.repositoryWorkflows);
            if (group === isSaved) return;
            if (stage === 'definition' ? id === 'workflow.definition.list'
                : id === 'workflow.run.list' && input.order === 'finished_at') {
                throw new PluginError({ code: 'content_unavailable' });
            }
        }).read(undefined, previous);
        expect(payment(final)).toMatchObject({ status: 'failed', lastRun: { runId: 'suite-payment-red' } });
        expect(listQaNeedsYou(final).complete).toBe(false);
    });
});

describe('failed refresh with a known suite failure', () => {
    const runId = 'suite-payment-red';
    const interrupted = new PluginError({ code: 'plugin_ui_action_read_failed', retryable: true });
    const payment = (overview: QaOverview) => listQaTests(overview).find(row => row.title === 'Payment');

    it.each(['saved history', 'saved catalog', 'saved and Project catalogs', 'repository continuation'] as const)(
        'keeps the failure and warns when the %s cannot be read', async failedRead => {
            const source = failedRead === 'repository continuation' ? 'repository' : 'saved';
            const history = crossGroupHistory(source, 'omitted');
            const previous = await historyReader(history).read();
            expect(listQaNeedsYou(previous).complete).toBe(true);
            expect(payment(previous)).toMatchObject({ status: 'failed', lastRun: { runId } });

            const error = source === 'repository' ? new PluginError({ code: 'content_unavailable' }) : interrupted;
            const reader = historyReader(history, (id, input) => {
                if ((failedRead === 'saved catalog' || failedRead === 'saved and Project catalogs')
                    && id === 'workflow.definition.list' && !input.repositoryOnly) throw error;
                if (failedRead === 'saved and Project catalogs' && id === 'projects.list') throw error;
                if (id === 'workflow.run.list' && input.order === 'finished_at') {
                    if (failedRead === 'saved history' && input.sourceArtifactIds) throw error;
                    if (failedRead === 'repository continuation' && input.repositoryWorkflows && input.cursor) throw error;
                }
            });
            const snapshots: QaOverview[] = [];
            const failed = await reader.read(state => snapshots.push(state), previous);
            expect.soft(snapshots.map(state => payment(state)?.status)).not.toContain('passed');
            expect.soft(payment(failed)).toMatchObject({ status: 'failed', lastRun: { runId } });
            expect.soft(needsYou(failed).flatMap(row => row.runs)).toContain(runId);
            expect(listQaNeedsYou(failed).complete).toBe(false);
            if (failedRead === 'saved catalog' || failedRead === 'saved and Project catalogs') {
                expect(failed.library).toMatchObject({ error, value: { definitions: [{ definitionId: 'release' }] } });
                if (failedRead === 'saved and Project catalogs') expect(failed.projects?.error).toBe(error);
            } else if (source === 'saved') {
                expect(failed.library?.value?.runSummariesError).toBe(error);
            } else {
                expect([...failed.repositoryVerdicts!.values()][0]?.runSummariesError).toBe(error);
            }
        },
    );

    it.each([
        ['definition list', 'permission_denied'],
        ['settled history', 'permission_denied'],
        ['settled history', 'action_forbidden'],
    ] as const)('removes earlier results when the saved %s returns %s', async (refusedRead, code) => {
        const history = crossGroupHistory('saved', 'omitted');
        const previous = await historyReader(history).read();
        expect(payment(previous)).toMatchObject({ status: 'failed', lastRun: { runId } });
        const error = new PluginError({ code });
        const failed = await historyReader(history, (id, input) => {
            if (refusedRead === 'definition list' && id === 'workflow.definition.list' && !input.repositoryOnly) throw error;
            if (refusedRead === 'settled history' && id === 'workflow.run.list' && input.sourceArtifactIds
                && input.order === 'finished_at') throw error;
        }).read(undefined, previous);
        expect(listQaNeedsYou(failed).complete).toBe(false);
        expect(needsYou(failed)).toEqual([]);
        expect(payment(failed)).toMatchObject({ status: 'passed', lastRun: { runId: 'payment-green' } });
        if (refusedRead === 'definition list') expect(failed.library).toEqual({ error });
        else expect(failed.library?.value?.runSummariesError).toBe(error);
    });
});

it.each(['saved', 'repository'] as const)('keeps an already confirmed %s pass through failed refreshes', async source => {
    const pass = run('confirmed-pass', 'succeeded', 1);
    const history = fromHistory(source, { payment: [pass] }, { [pass.runId]: { outcome: 'passed' } });
    const payment = (overview: QaOverview) => listQaTests(overview).find(row => row.title.toLowerCase() === 'payment');
    const previous = await historyReader(history).read();
    expect(payment(previous)).toMatchObject({ status: 'passed', lastRun: { runId: pass.runId } });
    const error = new PluginError({ code: 'plugin_ui_action_read_failed', retryable: true });
    const refresh = historyReader(history, (id, input) => {
        if (id === 'workflow.run.list' && input.order === 'finished_at') throw error;
    });
    const first = await refresh.read(undefined, previous);
    const second = await refresh.read(undefined, first);
    for (const failed of [first, second]) {
        expect(payment(failed)).toMatchObject({ status: 'passed', lastRun: { runId: pass.runId } });
        expect(listQaNeedsYou(failed).complete).toBe(false);
    }
});

it('does not confirm an earlier green from behind a running test when that Run fails on refresh', async () => {
    const pass = run('previous-pass', 'succeeded', 20);
    const going = run('live-then-red', 'running', 12);
    const formerReplacement = run('earlier-replacement', 'succeeded', 22);
    const old = fromHistory('saved', { payment: [going, pass], replacement: [formerReplacement] }, {
        [pass.runId]: { outcome: 'passed' }, [formerReplacement.runId]: { outcome: 'passed' },
    }, false, 'replacement');
    const previous = await historyReader(old).read();
    const payment = (state: QaOverview) => listQaTests(state).find(row => row.title === 'payment');
    expect(payment(previous)).toMatchObject({ status: 'running', lastRun: { runId: going.runId } });
    expect(previous.library?.value?.verdicts).toMatchObject({ complete: true, history: expect.anything() });
    const newer = Array.from({ length: 9 }, (_, index) => run(`new-${index}`, 'succeeded', index + 1));
    const failed = run(going.runId, 'failed', 12);
    const hold = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const reader = historyReader({
        ...old,
        runs: { payment: [failed, pass], replacement: [...newer, formerReplacement] },
        results: { ...old.results, [failed.runId]: { outcome: 'failed' },
            ...Object.fromEntries(newer.map(({ runId }) => [runId, { outcome: 'passed' }])) },
    }, (id, input) => {
        if (id === 'workflow.run.list' && input.cursor) {
            reached.resolve();
            return hold.promise;
        }
    });
    const snapshots: QaOverview[] = [];
    const refreshing = reader.read(state => snapshots.push(state), previous);
    try {
        await reached.promise;
        expect.soft(payment(snapshots.at(-1)!)?.status).not.toBe('passed');
    } finally {
        hold.resolve();
    }
    const final = await refreshing;
    expect(snapshots.map(state => payment(state)?.status)).not.toContain('passed');
    expect(payment(final)).toMatchObject({ status: 'failed', lastRun: { runId: failed.runId } });
});

it.each([
    ['saved', 'settled'], ['repository', 'settled'], ['saved', 'pending'],
] as const)('shows a newer %s failure with %s custody read from a card when continuation fails', async (source, custody) => {
    const pass = run('previous-pass', 'succeeded', 20);
    const failed = run('new-card-failure', 'failed', 12, { workflowCustodyState: custody });
    const old = fromHistory(source, { payment: [pass] }, { [pass.runId]: { outcome: 'passed' } }, false, 'replacement');
    const previous = await historyReader(old).read();
    const payment = (state: QaOverview) => listQaTests(state).find(row => row.title.toLowerCase() === 'payment');
    expect(payment(previous)).toMatchObject({ status: 'passed', lastRun: { runId: pass.runId } });

    const newer = Array.from({ length: 9 }, (_, index) => run(`new-${index}`, 'succeeded', index + 1));
    const hold = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const reader = historyReader(fromHistory(source, { payment: [failed, pass], replacement: newer }, {
        ...old.results, [failed.runId]: { outcome: 'failed' },
        ...Object.fromEntries(newer.map(({ runId }) => [runId, { outcome: 'passed' }])),
    }, false, 'replacement'), async (id, input) => {
        if (id !== 'workflow.run.list' || !input.cursor) return;
        reached.resolve();
        await hold.promise;
        throw new PluginError({ code: 'content_unavailable' });
    });
    let visible = previous;
    const refreshing = reader.read(state => { visible = state; }, previous);
    const expectFailure = (state: QaOverview) => {
        expect.soft(payment(state)).toMatchObject({ status: 'failed', lastRun: { runId: failed.runId } });
        expect.soft(needsYou(state).flatMap(row => row.runs)).toContain(failed.runId);
    };
    try {
        await reached.promise;
        expectFailure(visible);
    } finally {
        hold.resolve();
        await refreshing;
    }
    expectFailure(await refreshing);
    expect(listQaNeedsYou(visible).complete).toBe(false);
});

describe.each(['saved', 'repository'] as const)('first opening of %s test history', source => {
    const error = new PluginError({ code: 'content_unavailable' });
    const pass = run('old-pass', 'succeeded', 12);
    const red = run('newer-red', 'failed', 11);
    const ordered = run('ordered-pass', 'succeeded', 1);
    const newer = Array.from({ length: 8 }, (_, index) => run(`newer-${index}`, 'succeeded', index + 2));
    const history = fromHistory(source, { payment: [pass], release: [...newer, red], 'replacement': [ordered] }, {
        [pass.runId]: { outcome: 'passed' },
        [red.runId]: { outcome: 'failed', memberResults: [member(source === 'saved' ? 'payment' : testFile.workflow, 'failed', 11)] },
        [ordered.runId]: { outcome: 'passed' },
        ...Object.fromEntries(newer.map(({ runId }) => [runId, { outcome: 'passed' }])),
    }, true, 'replacement');

    it.each(['read', 'refused'] as const)('with a %s continuation, only shows passes confirmed by the ordered history', async continuation => {
        const hold = Promise.withResolvers<void>();
        const reached = Promise.withResolvers<void>();
        const reader = historyReader(history, async (id, input) => {
            if (id !== 'workflow.run.list' || !input.cursor) return;
            reached.resolve();
            await hold.promise;
            if (continuation === 'refused') throw error;
        });
        const snapshots: QaOverview[] = [];
        const reading = reader.read(state => snapshots.push(state));
        try {
            await reached.promise;
            const partial = listQaTests(snapshots.at(-1)!);
            expect.soft(partial.find(row => row.title === 'payment')?.status).toBeUndefined();
            expect.soft(partial.find(row => row.title === 'replacement')).toMatchObject({ status: 'passed', lastRun: { runId: ordered.runId } });
        } finally {
            hold.resolve();
        }
        const overview = await reading;
        const payment = (state: QaOverview) => listQaTests(state).find(row => row.title === 'payment');
        expect.soft(snapshots.map(state => payment(state)?.status)).not.toContain('passed');
        expect(listQaNeedsYou(overview).complete).toBe(continuation === 'read');
        if (continuation === 'read') {
            expect(payment(overview)).toMatchObject({ status: 'failed', lastRun: { runId: red.runId } });
        } else {
            expect(payment(overview)?.status).toBeUndefined();
            expect(listQaTests(overview).find(row => row.title === 'replacement')).toMatchObject({ status: 'passed' });
        }
    });

    it('keeps passes before an addressed-results gap and withholds an older pass behind it', async () => {
        let overview = EMPTY_QA_OVERVIEW;
        const executeAction = async (id: string, input: { cursor?: string; runIds?: string[] },
            options?: { externalActionTarget?: { project?: { directory?: string } } }) => {
            const directory = options?.externalActionTarget?.project?.directory;
            if (id === 'workflow.run.summaries') {
                if (input.cursor === 'refused-result') throw error;
                if (input.runIds?.includes(red.runId)) {
                    const page = answerQaRead(history, id, { runIds: input.runIds.filter(runId => runId !== red.runId) }, directory);
                    return { ...page as object, nextCursor: 'refused-result' };
                }
            }
            return answerQaRead(history, id, input, directory);
        };
        await readQaOverview({ hostApi: { executeAction } as unknown as QaHostApi, active: true, serverId: 'home',
            signal: new AbortController().signal, onChange: state => { overview = state; } });
        expect(listQaNeedsYou(overview).complete).toBe(false);
        const tests = listQaTests(overview);
        expect(tests.find(row => row.title === 'replacement')).toMatchObject({ status: 'passed' });
        expect(tests.find(row => row.title === 'payment')).toMatchObject({ status: undefined, lastRun: { runId: pass.runId } });
    });

    it('does not present a source summary pass as ordered when the first settled list fails', async () => {
        const reader = historyReader(history, (id, input) => {
            if (id === 'workflow.run.list' && input.order === 'finished_at') throw error;
        });
        const overview = await reader.read();
        expect(listQaNeedsYou(overview).complete).toBe(false);
        expect(listQaTests(overview).find(row => row.title === 'payment')?.status).toBeUndefined();
        expect(reader.opened()).toContain(pass.runId);
    });
});

it('shows a repository pass when the saved suite history fails to finish and keeps the coverage warning', async () => {
    const history = crossGroupHistory('saved', 'omitted');
    const reader = historyReader(history, (id, input) => {
        if (id === 'workflow.run.list' && input.sourceArtifactIds && input.cursor) {
            throw new PluginError({ code: 'content_unavailable' });
        }
    });
    const overview = await reader.read();
    expect(listQaNeedsYou(overview).complete).toBe(false);
    expect(overview.library?.value?.runSummariesError).toMatchObject({ code: 'content_unavailable' });
    expect(listQaTests(overview).find(row => row.title === 'Payment'))
        .toMatchObject({ status: 'passed', lastRun: { runId: 'payment-green' } });
});

it('shows a saved pass after an unreadable Project has settled and keeps the coverage warning', async () => {
    const history = crossGroupHistory('repository', 'omitted');
    const overview = await historyReader({ ...history, files: { [checkout]: new PluginError({ code: 'machine_offline' }) } }).read();
    expect(listQaNeedsYou(overview).complete).toBe(false);
    expect(overview.tests.values().next().value?.error).toMatchObject({ code: 'machine_offline' });
    expect(listQaTests(overview).find(row => row.title === 'Payment')).toMatchObject({ status: 'passed' });
});

it.each(['succeeded', 'failed'] as const)('shows no verdict for a saved %s card without a finish time', async state => {
    const undated = run('undated', state, 0, { finishedAt: null });
    const reader = historyReader(fromHistory('saved', { payment: [undated] }, {
        [undated.runId]: { outcome: state === 'succeeded' ? 'passed' : 'failed' },
    }));
    const published: QaOverview[] = [];
    await reader.read(overview => published.push(overview));
    const payment = published.flatMap(overview => listQaTests(overview)).filter(row => row.title === 'payment');
    expect(payment.length).toBeGreaterThan(0);
    for (const row of payment) {
        expect(row.verdict).toBeUndefined();
        expect(row.status).toBeUndefined();
    }
});
