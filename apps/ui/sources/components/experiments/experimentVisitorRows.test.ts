import { createElement } from 'react';
import { describe, expect, it } from 'vitest';

import { DeploymentVersionReadableItemV1Schema, DeploymentVersionWriteResultV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { executeWorkflowVisitorPhaseV1 } from '@happier-dev/protocol/workflows/workflowVisitorReleaseV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { renderScreen } from '@/dev/testkit';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { projectExperimentRun, type ExperimentInvocation, type ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import type { ExperimentVisitorStop } from '@/sync/domains/workflows/experimentVisitorRows';
import { t } from '@/text';

import { compareVersions } from '../../../../../packages/plugins/telemetry/src/analytics/versionComparison';

import { ExperimentNow } from './ExperimentNow';
import { describeExperimentHeadline, EXPERIMENT_VISITOR_WORDS } from './experimentCopy';
import { readExperimentStart, writeExperimentStartInputs } from './experimentStartInputs';
import { readExperimentView } from './experimentViewFromRun';
import { readExperimentVisitorView } from './experimentVisitorRun';
import { EXPERIMENT_BEFORE_ID, readExperimentTryBase, type ExperimentView } from './experimentView';

const DAY = 86_400_000;
const END = 20 * DAY;
const address = { kind: 'visitors', serverId: 'home', environmentId: 'site', key: 'signup' } as const;
const comparison = { goal: { id: 'signup', unit: 'rate', direction: 'higher' as const, kind: 'rate' as const, windowMs: DAY, step: { event: 'signup' } }, furtherGoals: [], limits: [] };
const GOOD_ENOUGH = { kind: 'measure' as const, id: 'signup', name: 'Sign-ups', mustStay: false, proof: 'self' as const, measure: 'signup', subject: 'start page', unit: 'rate', comparator: 'gte' as const, target: '0.1', precision: 2 };
const timing = { roundDays: 2, readingAfterDays: 1, endsAtMs: END };
type Lifecycle = ExperimentInvocation['index']['lifecycle'];
type Phase = Parameters<typeof executeWorkflowVisitorPhaseV1>[0];
type Winner = 'person' | 'results';

const BARE: ExperimentView = {
    title: 'More sign-ups', measure: { lowerIsBetter: false, target: 10, targetIncluded: true, aim: null, format: String, formatBare: String, formatSpelled: String, formatChange: () => '', formatTarget: String },
    before: { value: null, readings: [] }, tries: [], current: null, bestId: null, maxTries: null, reached: false, paused: false, end: null, confirmed: null,
};

/** The rows a Run retains, each result made by the same step that makes it in a Run; only the site itself is simulated. */
function visitorRun(winner: Winner = 'person', environmentName = 'Shop, live') {
    const runId = 'run-a';
    const rows: ExperimentInvocation[] = [];
    const put = (blockId: string, round: number | null, value?: unknown, lifecycle: Lifecycle = 'completed', reason?: NonNullable<ExperimentInvocation['progress']>['reason'], inner: readonly { kind: 'iteration'; blockId: string; index: number }[] = [], input?: unknown) => {
        const id = `${blockId}-${rows.length}`;
        const index = createWorkflowInvocationIndexFixture({ id, runId, sequence: String(rows.length), lifecycle });
        rows.push({ index, progress: WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: index.attempt, logicalInvocationRecordId: id,
            invocationPath: { blockId, scope: round === null ? [] : [{ kind: 'iteration', blockId: 'visitor-rounds', index: round - 1 }, ...inner] },
            ...(value === undefined ? {} : { result: StrictJsonValueSchema.parse(JSON.parse(JSON.stringify(value))) }), ...(reason ? { reason } : {}),
            ...(input === undefined ? {} : { execution: { kind: 'action', actionId: 'workflow.experiment.evaluate', actionRequestId: id, localInputId: id, input: StrictJsonValueSchema.parse(JSON.parse(JSON.stringify(input))) } }),
        }) });
        return id;
    };
    const phase = async (nowMs: number, blockId: string, round: number, input: Phase, inner?: Parameters<typeof put>[5]) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the union of every phase's answer
        const value: any = await executeWorkflowVisitorPhaseV1(input, { nowMs, runId });
        put(blockId, round, value, 'completed', undefined, inner, input);
        return value;
    };
    let revision = 12;
    const shares = [50, 25, 25];
    const serving = { originalVersionId: 'original', allowedOrigins: ['https://site.test'], rules: [{ id: 'ordinary', kind: 'everyone', off: false, versionId: 'original' }] };
    const site = (test: unknown, versions: readonly string[]) => DeploymentVersionReadableItemV1Schema.parse({
        environmentId: 'site', environmentName, key: 'signup', production: true, mayChange: true, revision, content: null, changedAtMs: 1, lastAskedOnDay: null,
        serving: { ...serving, test, versions: ['original', ...versions].map((id) => ({ id, value: { kind: 'branch', name: id === 'original' ? 'main' : id } })) },
    });
    let item = site(null, []);
    let started: { serverId: string; environmentId: string; key: string; revision: number; testId: string; round: number; allocationRevision: number } | undefined;
    let shown: string[] = [];
    let baseline = 'original';
    put('visitor-environment', null, { ok: true, environment: { id: address.environmentId, serverId: address.serverId, projectSourceId: 'shop-project' } });

    async function plan(nowMs: number, round: number, reading?: { state: string; revision?: number }) {
        const list = { items: [item] };
        put('visitor-admission-list', round, list);
        return phase(nowMs, 'visitor-plan', round, { phase: 'visitor_plan', address, round, shares, maxRounds: 5, timing, list, ...(started ? { previous: started as never } : {}), ...(reading ? { reading } : {}) });
    }
    async function make(nowMs: number, round: number, reading?: { state: string; revision?: number }, fallback = true) {
        const planned = await plan(nowMs, round, reading);
        put('visitor-build', round, {});
        const checked = { fallback, previews: [baseline, ...planned.versions.map(({ id }: { id: string }) => id)].map((id) =>
            ({ versionId: id, available: id !== baseline || fallback, picture: { uri: `https://site.test/${id}.png` } })) };
        put('visitor-check', round, checked);
        const previews = await phase(nowMs, 'visitor-previews', round, { phase: 'visitor_previews', planned: planned.versions, baselineShare: 50,
            ...checked });
        return { planned, previews, checked };
    }
    async function show(nowMs: number, round: number, made: Awaited<ReturnType<typeof make>>, nextBaseline = 'original') {
        baseline = nextBaseline;
        put('visitor-push', round, {});
        shown = made.planned.versions.map(({ id }: { id: string }) => id);
        revision += 2;
        started = { serverId: 'home', environmentId: 'site', key: 'signup', revision, testId: 'test', round, allocationRevision: revision };
        item = site({ id: 'test', ruleId: 'ordinary', round, allocationRevision: revision, state: 'running', startedAtMs: nowMs, newVisitorsUntilMs: made.planned.newVisitorsUntilMs, resultOnMs: made.planned.resultOnMs, endsAtMs: END,
            endedAtMs: null, keptVersionId: null, shares: [baseline, ...shown].map((versionId, index) => ({ versionId, percent: shares[index]! })) }, [...new Set([...(baseline === 'original' ? [] : [baseline]), ...shown])]);
        put('visitor-switch', round, started);
        put('visitor-running-list', round, { items: [item] });
        const view = await phase(nowMs, 'visitor-view', round, { phase: 'visitor_view', address, list: { items: [item] }, started: started as never, ideas: made.previews.ideas, baselinePreviews: made.checked.previews });
        return view;
    }
    const record = (nowMs: number, round: number, input: object) => phase(nowMs, 'visitor-record', round, { phase: 'visitor_record', address, round, endsAtMs: END, ...input } as Phase);
    async function first() {
        const made = await make(DAY, 1);
        const view = await show(DAY, 1, made);
        await record(DAY, 1, { view, previews: made.previews });
        put('visitor-reading-date', 2, undefined, 'waiting_for_review');
        return made;
    }
    /** The site’s own finished reading: one clear winner, or versions nobody can tell apart. */
    async function read(nowMs: number, outcome: 'winner' | 'close' | 'refused' | 'walk' | 'clear-loss' = 'winner', value = 0.09, goodEnough: unknown = GOOD_ENOUGH, baseValue = 0.03) {
        const { testId, round, allocationRevision } = started!;
        const best = outcome === 'winner' ? shown[0]! : null;
        const counted = { choice: winner === 'results' && best ? { kind: 'keep', versionId: best } : { kind: 'ask' }, result: {
            testId, round, allocationRevision, readAt: nowMs, case: best ? 'one-winner' : 'too-close', keepVersion: best, qualifyingVersions: best ? [best] : [], gaps: [],
            versions: [baseline, ...shown].map((version) => ({ version, assigned: 100 })), arrival: [], display: [], limits: [], cohorts: [],
            goals: [{ id: 'signup', unit: 'rate', purpose: 'main', versions: [baseline, ...shown].map((version, index) => ({ version, value: index === 1 ? value : baseValue, n: 100, range: null })), contrasts: [] }],
        } };
        const walkCounts = outcome === 'clear-loss' ? [[98, 71], [45, 4], [50, 36]] as const : [[76, 7], [54, 37], [25, 2]] as const;
        const walk = outcome === 'walk' || outcome === 'clear-loss' ? compareVersions({
            partition: 'shop', testId, round, allocationRevision, readAt: nowMs, state: 'running', mode: 'concurrent',
            enrollmentStartsAt: nowMs - 3 * DAY, enrollmentEndsAt: nowMs - 2 * DAY, evidenceEndsAt: nowMs - DAY,
            ...comparison, versions: [baseline, ...shown].map((version, index) => ({ version, share: shares[index]! * 100, needed: null })), gaps: [],
        }, [baseline, ...shown].map((version, index) => {
            const [assigned, sum] = walkCounts[index]!;
            return { at: nowMs - 3 * DAY, version, assigned, displayed: assigned, couldntShow: 0, waiting: 0, measures: [{ n: assigned, sum, squares: sum, missing: 0 }] };
        })) : undefined;
        if (walk) expect(walk).toMatchObject({ case: outcome === 'clear-loss' ? 'too-close' : 'uneven', keepVersion: null });
        const listed = { ...item, ...(outcome === 'refused' ? { countedCloseRefusal: 'analytics_store_unavailable' } : { countedResults: [walk ? { choice: { kind: 'ask' }, result: walk } : counted] }) };
        const inner = [{ kind: 'iteration' as const, blockId: 'visitor-reading', index: 0 }];
        put('visitor-reading-list', round + 1, { items: [listed] }, 'completed', undefined, inner);
        return phase(nowMs, 'visitor-read', round + 1, { phase: 'visitor_read', address, list: { items: [listed] } as never, started: started as never, baselineVersionId: baseline, endsAtMs: END, comparison, goodEnough: goodEnough as never }, inner);
    }
    async function ask(nowMs: number, round: number, reading: Awaited<ReturnType<typeof read>>, made: Awaited<ReturnType<typeof make>>, nextRound: 'ask' | 'continue' = 'ask') {
        const question = await phase(nowMs, 'visitor-question', round, { phase: 'visitor_question', address, winner, nextRound, endsAtMs: END, versions: shown.map((id) => ({ id, branch: id, share: 25 })), baselineVersionId: baseline,
            ...(reading.favouredVersionId ? { favouredVersionId: reading.favouredVersionId } : {}), ...(reading.autoKeptVersionId ? { autoKeptVersionId: reading.autoKeptVersionId } : {}),
            revision: reading.revision, nextVersions: made.previews.checkedVersions, nextResultOnMs: made.planned.resultOnMs });
        return question;
    }
    const answer = (round: number, lifecycle: Lifecycle, value?: unknown, blockId = 'visitor-answer') => {
        const last = rows.at(-1)!;
        if (last.progress!.invocationPath.blockId === blockId) rows.pop();
        return put(blockId, round, value, lifecycle);
    };
    const decide = (nowMs: number, round: number, question: { askWinner: boolean; askNext: boolean; eligibleVersions: string[] }, explicitAnswer: object, reading?: Awaited<ReturnType<typeof read>>) => phase(nowMs, 'visitor-decision', round, {
        phase: 'visitor_decision', address, question: { askWinner: question.askWinner, askNext: question.askNext, eligibleVersions: question.eligibleVersions }, revision: reading?.revision ?? revision, split: reading?.split, explicitAnswer } as Phase);
    const look = (state: WorkflowRunSummaryV1['state'] = 'running', cancel = !['succeeded', 'failed', 'cancelled'].includes(state), stop?: ExperimentVisitorStop) => {
        const run = createWorkflowRunSummaryFixture({ id: runId, state });
        const experiment = projectExperimentRun({ ...run, availability: { ...run.availability, cancel } }, rows, stop);
        const view = experiment.visitors && readExperimentVisitorView({ ...BARE, end: ['succeeded', 'failed'].includes(state) ? 'time' : state === 'cancelled' ? 'stopped' : null }, experiment.visitors, EXPERIMENT_VISITOR_WORDS);
        return { experiment, view, now: view?.visitors?.now };
    };
    return { put, plan, make, show, first, read, ask, answer, decide, record, look };
}

const words = () => '';
const drawn = (experiment: ExperimentRun) => readExperimentVisitorView(readExperimentView(experiment, {
    title: 'More sign-ups', maxTries: null, paused: false, tryName: String, versionName: String, brokeName: words, measurementChanged: { reason: '', verdict: { word: '', said: '' } }, measurementUnverified: { reason: '', verdict: { word: '', said: '' } }, notGoodEnough: words, unresolvedName: words, unanswered: '', endedUnmeasured: '', endedUnjudged: '',
    target: (comparator, value) => `${comparator} ${value}`, describeUsage: () => null, describeUnmeasured: () => undefined, describeReadingProblem: words, nothingToCompare: '',
}), experiment.visitors!, EXPERIMENT_VISITOR_WORDS);

describe('an experiment read from the rows its visitors’ rounds leave behind', () => {
    it('says nothing about visitors when they have no part in the Run', () => {
        const run = visitorRun();
        expect(projectExperimentRun(createWorkflowRunSummaryFixture({ id: 'run-a' }), [])).not.toHaveProperty('visitors');
        expect(run.look().experiment.visitors).toMatchObject({ rounds: [], versions: [] });
    });

    it('follows the first round from its making to the day its result is due', async () => {
        const run = visitorRun();
        await run.plan(DAY, 1);
        run.put('visitor-build', 1, undefined, 'running');
        expect(run.look().now).toEqual({ kind: 'making', round: 1 });
        run.put('visitor-check', 1, undefined, 'running');
        expect(run.look().now).toEqual({ kind: 'checking', round: 1 });

        const shown = visitorRun();
        const made = await shown.make(DAY, 1);
        shown.put('visitor-push', 1, undefined, 'running');
        expect(shown.look().now).toEqual({ kind: 'publishing', round: 1 });
        await shown.show(DAY, 1, made);
        // The round isn’t recorded yet, and its days are known already.
        const waiting = { kind: 'waiting', startedAtMs: DAY, newVisitorsUntilMs: 3 * DAY, resultOnMs: 4 * DAY };
        expect(shown.look().now).toEqual(waiting);
        expect(shown.look().view?.visitors?.rounds[0]).toMatchObject({ order: 1, best: { id: 'original', percent: 50 }, shown: [{ id: 'run-a-1-1', percent: 25 }, { id: 'run-a-1-2' }] });

        const recorded = visitorRun();
        await recorded.first();
        expect(recorded.look().now).toEqual(waiting);
    });

    it('keeps the versions shown before Stop even if no visitor results were counted', async () => {
        const run = visitorRun();
        const { planned } = await run.first();
        const ids: string[] = planned.versions.map(({ id }: { id: string }) => id);
        expect(ids).toHaveLength(2);
        expect(drawn(run.look().experiment).tries).toEqual([]);

        const reopened = drawn(run.look('cancelled', false).experiment);
        expect(reopened.current).toBeNull();
        expect(reopened.tries).toEqual(ids.map(id => expect.objectContaining({
            id: `round:1:${id}`, order: 1, outcome: 'unresolved', value: null, comparisonBase: null,
        })));
        for (const id of ids) {
            expect(reopened.visitors?.pictures[`round:1:${id}`]?.picture).toEqual({
                uri: `https://site.test/${id}.png`,
            });
        }
    });

    async function secondRound(retainedReading: 'current' | 'legacy' = 'current') {
        const run = visitorRun();
        const first = await run.first();
        const reading = await run.read(5 * DAY, 'winner', 0.70);
        const next = await run.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        const question = await run.ask(5 * DAY, 2, reading, next);
        const version = first.planned.versions[0].id;
        const choice = { choice: 'keep_and_show', versionId: version };
        run.answer(2, 'completed', choice);
        const decision = await run.decide(5 * DAY, 2, question, choice, reading);
        const kept = DeploymentVersionWriteResultV1Schema.parse({ environmentId: address.environmentId, key: address.key, revision: decision.keep.expectedRevision + 1 });
        run.put('visitor-keep', 2, kept);
        const view = await run.show(5 * DAY, 2, next, version);
        const record = await run.record(5 * DAY, 2, { reading, view, previews: next.previews, keepRequested: version, keep: kept });
        if (retainedReading === 'legacy') {
            // The older record omitted these fields even though the reading step retained the favourite.
            const { favouredVersionId: _favoured, readingCase: _case, ...legacyReading } = record.reading;
            run.put('visitor-record', 2, { ...record, reading: legacyReading });
        }
        return { run, version, next };
    }

    it('does not present the first Keep as the answer to the second question', async () => {
        const { run, next } = await secondRound();
        const reading = await run.read(10 * DAY, 'close', 0.6852, GOOD_ENOUGH, 0.0921);
        const more = await run.make(10 * DAY, 3, { state: 'settled', revision: reading.revision });
        const question = await run.ask(10 * DAY, 3, reading, more);
        run.answer(3, 'waiting_for_review');
        expect(run.look().now?.kind).toBe('question');
        const choice = { choice: 'keep', versionId: next.planned.versions[0].id };
        run.answer(3, 'completed', choice);
        expect(run.look().now).toBeNull();
        await run.decide(10 * DAY, 3, question, choice, reading);
        expect(run.look().now).toMatchObject({ kind: 'kept', state: 'asked', name: choice.versionId });
    });

    it('keeps the measured result visible while Only keep it is being applied', async () => {
        const run = visitorRun();
        const first = await run.first();
        const reading = await run.read(5 * DAY);
        const next = await run.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        await run.ask(5 * DAY, 2, reading, next);
        run.answer(2, 'waiting_for_review');
        const before = describeExperimentHeadline(drawn(run.look().experiment)).sentence;
        expect(before).toContain('instead of');
        run.answer(2, 'completed', { choice: 'keep', versionId: first.planned.versions[0].id });
        expect(run.look().now).toBeNull();
        expect(describeExperimentHeadline(drawn(run.look().experiment)).sentence).toBe(before);
    });

    it.each(['current', 'legacy'] as const)('compares a later kept version within its own round using a %s record', async (retainedReading) => {
        const { run, next } = await secondRound(retainedReading);
        const reading = await run.read(10 * DAY, 'close', 0.6852, GOOD_ENOUGH, 0.0921);
        const more = await run.make(10 * DAY, 3, { state: 'settled', revision: reading.revision });
        const question = await run.ask(10 * DAY, 3, reading, more);
        const choice = { choice: 'keep', versionId: next.planned.versions[0].id };
        run.answer(3, 'completed', choice);
        const decision = await run.decide(10 * DAY, 3, question, choice, reading);
        run.put('visitor-keep', 3, DeploymentVersionWriteResultV1Schema.parse({ environmentId: address.environmentId, key: address.key, revision: decision.keep.expectedRevision + 1 }));
        await run.record(10 * DAY, 3, { reading });
        const view = drawn(run.look('succeeded').experiment);
        const kept = view.tries.find(({ name }) => name === choice.versionId)!;
        expect(readExperimentTryBase(view, kept)).toBe(0.0921);
        expect(describeExperimentHeadline(view)).toMatchObject({
            sentence: `${t('experiments.headlineBetter', { now: view.measure.formatBare(0.6852), before: view.measure.formatSpelled(0.0921) })}.`,
            tally: t('experimentVisitors.tally', { count: 2, helped: 1 }),
        });
    });

    it('carries the uneven split verdict from the evaluator into the question', async () => {
        const { run } = await secondRound();
        const reading = await run.read(10 * DAY, 'walk');
        const more = await run.make(10 * DAY, 3, { state: 'settled', revision: reading.revision });
        await run.ask(10 * DAY, 3, reading, more);
        run.answer(3, 'waiting_for_review');
        const { experiment } = run.look();
        expect(experiment.visitors?.rounds[1]).toMatchObject({ readingCase: 'uneven' });
        const view = drawn(experiment);
        expect(view.visitors?.now).toMatchObject({ kind: 'question', favoured: null, readingCase: 'uneven' });
        const screen = await renderScreen(createElement(ExperimentNow, { view }));
        expect(screen.getTextContent()).toContain(t('visitorVersions.descUneven'));
    });

    it('shows a clearly worse version as worse even when the evaluator names no winner', async () => {
        const run = visitorRun();
        const first = await run.first();
        const reading = await run.read(5 * DAY, 'clear-loss');
        const next = await run.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        await run.ask(5 * DAY, 2, reading, next);
        run.answer(2, 'waiting_for_review');
        const { tries } = drawn(run.look().experiment);
        expect(tries).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: first.planned.versions[0].id, outcome: 'worse' }),
            expect.objectContaining({ name: first.planned.versions[1].id, outcome: 'unresolved' }),
        ]));
    });

    it('keeps the previous version’s name when it is offered as a choice in the next round', async () => {
        const { run, version } = await secondRound();
        const reading = await run.read(10 * DAY, 'close');
        const more = await run.make(10 * DAY, 3, { state: 'settled', revision: reading.revision });
        await run.ask(10 * DAY, 3, reading, more);
        run.answer(3, 'waiting_for_review');
        expect(run.look().now).toMatchObject({ kind: 'question', choices: [{ id: version, name: version }, expect.anything(), expect.anything()] });
        expect(run.look().now).not.toHaveProperty('beforeId', version);
    });

    it('shows the checked baseline picture and keeps the selected picture after Stop', async () => {
        const { run, version } = await secondRound();
        const view = drawn(run.look('cancelled', false).experiment);
        const retained = view.tries.find(({ name }) => name === version)!;
        expect(view.visitors?.pictures[EXPERIMENT_BEFORE_ID]?.picture).toEqual({ uri: 'https://site.test/original.png' });
        expect(view.visitors?.pictures[retained.id]?.picture).toEqual({ uri: `https://site.test/${version}.png` });
        expect(view.visitors?.rounds[1]?.best?.picture).toEqual({ uri: `https://site.test/${version}.png` });
    });

    it('preserves the fallback refusal when a second experiment cannot show its versions', async () => {
        const run = visitorRun();
        const made = await run.make(DAY, 1, undefined, false);
        expect(made.previews.reason).toBe('fallback_unverified');
        const record = await run.record(DAY, 1, { previews: made.previews });
        expect(record.startRefusal).toBe('fallback_unverified');
        const { experiment } = run.look('succeeded');
        expect(experiment.visitors).toMatchObject({ startRefusal: 'fallback_unverified' });
        const view = drawn(experiment);
        expect(describeExperimentHeadline(view).sentence).toBeNull();
        run.put('visitor-record', 1, { ...record, startRefusal: undefined, previews: { ideas: made.previews.ideas } });
        expect(run.look('succeeded').experiment.visitors).toMatchObject({ startRefusal: 'fallback_unverified' });
    });

    it('says the site’s shares as visitors of 100, with the aim, and which side of them is better', async () => {
        const run = visitorRun();
        await run.first();
        await run.read(5 * DAY, 'close');
        const { experiment } = run.look();
        const { measure, tries, before } = drawn(experiment);
        expect(measure).toMatchObject({ lowerIsBetter: false, target: 0.1, targetIncluded: true });
        expect([measure.format(before.value!), measure.formatBare(tries[0]!.value!), measure.formatTarget(measure.target!)]).toEqual([t('visitorVersions.ofHundred', { count: 3 }), '9', `gte ${t('visitorVersions.ofHundred', { count: 10 })}`]);
        expect(tries[0]!.verdict!.said).toContain(EXPERIMENT_VISITOR_WORDS.said('little_better'));
    });

    it.each([[0.12, true], [0.0996, false]] as const)('ends as good enough at the number that was drawn as "10 of 100": %s', async (value, met) => {
        const drawnGoal = { ...GOOD_ENOUGH, measure: 'Sign-ups', unit: 'of 100', target: '10', precision: 0 };
        const proposed = { objective: 'Get at least 10 of 100 visitors to sign up', conditions: [drawnGoal], goodEnough: drawnGoal, mode: 'keep_trying', answer: address, comparison, winner: 'person', nextRound: 'ask', maxRounds: 3, ...timing, shares: [50, 25, 25] };
        const start = readExperimentStart(proposed, undefined, DAY)!;
        expect(start.draft).toMatchObject({ goodEnough: '10', unit: t('visitorVersions.ofHundredPlain') });
        const written = writeExperimentStartInputs(start.subject, start.draft, proposed, DAY);
        // Opened again it stands there as it was drawn.
        expect(readExperimentStart(written, undefined, DAY)!.draft).toMatchObject({ goodEnough: '10', unit: start.draft.unit, objective: proposed.objective });
        const run = visitorRun();
        await run.first();
        expect(await run.read(5 * DAY, 'winner', value, written.goodEnough)).toMatchObject({ goalMet: met });
    });

    it('claims to measure nothing before a visitor saw a version', async () => {
        const run = visitorRun();
        await run.make(DAY, 1);
        run.put('visitor-push', 1, undefined, 'running');
        expect(describeExperimentHeadline(drawn(run.look().experiment))).toEqual({ sentence: null, tally: t('experimentVisitors.tally', { count: 0, helped: 0 }) });
        const shown = visitorRun();
        await shown.first();
        expect(describeExperimentHeadline(drawn(shown.look().experiment)).sentence).toBe(`${t('experiments.headlineMeasuring')}.`);
    });

    it('says by name why the numbers can’t be read', async () => {
        const run = visitorRun();
        await run.first();
        await run.read(5 * DAY, 'refused');
        expect(run.look().now).toMatchObject({ kind: 'reading', problem: expect.stringContaining('Insights') });
    });

    it('asks once, at its own wait, and carries on with what was answered', async () => {
        const run = visitorRun();
        await run.first();
        const reading = await run.read(5 * DAY);
        const next = await run.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        const question = await run.ask(5 * DAY, 2, reading, next);
        expect(run.look().now).toBeNull();
        run.answer(2, 'waiting_for_review');
        const asked = run.look();
        expect(asked.now).toMatchObject({ kind: 'question', favoured: { id: 'run-a-1-1' }, next: [{ id: 'run-a-2-1' }, { id: 'run-a-2-2' }], answerUntilMs: END });
        expect(asked.experiment.visitorAnswer).toMatchObject({ blockId: 'visitor-answer', address: { runId: 'run-a' } });

        const choice = { choice: 'keep_and_show', versionId: 'run-a-1-1' };
        run.answer(2, 'completed', choice);
        // An answered question is neither asked again nor called too late.
        expect(run.look().now).toBeNull();
        expect(run.look().experiment).not.toHaveProperty('visitorAnswer');
        await run.decide(5 * DAY, 2, question, choice);
        run.put('visitor-keep', 2, undefined, 'running');
        expect(run.look().now).toMatchObject({ kind: 'kept', by: 'person', state: 'asked' });
        run.put('visitor-keep', 2, { environmentId: 'site', key: 'signup', revision: 15 });
        expect(run.look().now).toMatchObject({ kind: 'kept', by: 'person', state: 'confirmed' });
        // Then the next round is the news, and what was kept stands in the path.
        await run.show(5 * DAY, 2, next);
        const second = run.look();
        expect(second.now).toMatchObject({ kind: 'waiting', startedAtMs: 5 * DAY });
        expect(second.view?.tries[0]).toMatchObject({ name: 'run-a-1-1', outcome: 'kept' });
    });

    it('asks for a version without naming a best one when nobody can tell them apart', async () => {
        const run = visitorRun();
        await run.first();
        const reading = await run.read(5 * DAY, 'close');
        const next = await run.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        await run.ask(5 * DAY, 2, reading, next);
        run.answer(2, 'waiting_for_review');
        expect(run.look().now).toMatchObject({ kind: 'question', favoured: null, choices: [{ id: 'original' }, { id: 'run-a-1-1' }, { id: 'run-a-1-2' }] });
    });

    it('shows the counted versions from the live allocation beside the next iteration’s previews', () => {
        // Trimmed results from visitor-round-r1. The capture was taken after Stop, so reopen its answer wait.
        const id = (suffix: string) => '73af4b01-eb49-4c91-83f4-e950a8cac7da-' + suffix;
        const baseline = '63c16e9f-6697-43a1-a439-70fb5753289e-1-1';
        const split = { serverId: "srv_qOIBQnpFERu9f6Z9or0PpbxJ5pAxGEat", environmentId: "ae67568d-6efe-819c-bb06-ba032c274434", key: "walk2-signup-1", testId: "954b9035-67fb-400a-aeaf-c3fa2b4cc253", round: 2, allocationRevision: 7 };
        const run = visitorRun();
        run.put('visitor-record', 1, {
            round: 1, keep: null,
            view: {
                stage: 'visitors', round: split.round, split, bestVersionId: baseline, shown: [id('1-1'), id('1-2')], shares: [50, 25, 25],
                enrollmentStartsAtMs: 1798732727271, newVisitorsUntilMs: 1798732906938, resultOnMs: 1798732966938,
                versions: [
                    { id: baseline, name: baseline, value: { kind: 'branch', name: baseline } },
                    { id: id("1-1"), name: "Get the first look at new paper", value: { kind: "branch", name: id("1-1") } },
                    { id: id("1-2"), name: "A letter with new paper, once a month", value: { kind: "branch", name: id("1-2") } },
                ],
                ideas: [{ versionId: id("1-1"), name: "Get the first look at new paper", fate: "shown" }, { versionId: id("1-2"), name: "A letter with new paper, once a month", fate: "shown" }],
            },
        });
        run.put('visitor-read', 2, {
            state: 'settled', split, revision: 8, limitReached: false,
            tries: [
                { round: split.round, split, ...{ versionId: id("1-1"), assigned: 8, confirmed: null, limits: [], value: 0.75, baseValue: 0.25, baseAssigned: 16 } },
                { round: split.round, split, ...{ versionId: id("1-2"), assigned: 5, confirmed: null, limits: [], value: 0.6, baseValue: 0.25, baseAssigned: 16 } },
            ],
        }, 'completed', undefined, [{ kind: 'iteration', blockId: 'visitor-reading', index: 0 }],
        { comparison: { goal: { id: "goal", kind: "rate", direction: "higher", unit: "rate", windowMs: 60000, step: { event: "signup_completed" } }, furtherGoals: [], limits: [] }, goodEnough: null });
        run.put('visitor-previews', 2, { ideas: [{ versionId: id("2-1"), name: "Get the first look at new paper" }, { versionId: id("2-2"), name: "A letter with new paper, once a month" }] });
        run.put('visitor-question', 2, {
            askWinner: true, askNext: true, eligibleVersions: [baseline, id('1-1'), id('1-2')], answerUntil: '2026-12-31T21:56:36.664Z',
            question: {
                asks: ["winner", "next_round"], answerUntilMs: 1798754196664, nextResultOnMs: 1798733212702,
                nextVersionIds: [id("2-1"), id("2-2")],
                choices: [{ id: "go_back", label: "Leave it out" }, { id: "keep", label: "Only keep it" }, { id: "keep_and_show", label: "Keep it and show the next ones" }],
            },
        });
        run.answer(2, 'waiting_for_review');

        const { experiment } = run.look();
        expect(experiment.visitorAnswer?.blockId).toBe('visitor-answer');
        expect(drawn(experiment).visitors?.now).toMatchObject({
            kind: 'question', favoured: null,
            choices: [
                { id: baseline, reading: { value: t('visitorVersions.ofHundred', { count: 25 }), visitors: 16 } },
                { id: id('1-1'), reading: { value: t('visitorVersions.ofHundred', { count: 75 }), visitors: 8 } },
                { id: id('1-2'), reading: { value: t('visitorVersions.ofHundred', { count: 60 }), visitors: 5 } },
            ],
            next: [{ id: id('2-1') }, { id: id('2-2') }],
        });
    });

    it('calls a question too late only when its day passed, and remembers one that was left out', async () => {
        const passed = visitorRun();
        await passed.first();
        const reading = await passed.read(5 * DAY);
        const next = await passed.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        await passed.ask(5 * DAY, 2, reading, next);
        passed.answer(2, 'skipped');
        for (const state of ['running', 'succeeded'] as const) expect(passed.look(state).now, state).toEqual({ kind: 'too_late' });

        const left = visitorRun();
        await left.first();
        const read = await left.read(5 * DAY);
        const made = await left.make(5 * DAY, 2, { state: 'settled', revision: read.revision });
        await left.ask(5 * DAY, 2, read, made);
        left.answer(2, 'completed', { choice: 'go_back' });
        const ended = left.look('succeeded');
        expect(ended.now).toBeNull();
        expect(ended.view?.tries[0]).toMatchObject({ name: 'run-a-1-1', outcome: 'left_out' });
        expect(describeExperimentHeadline(ended.view!).tally).toBe(t('experimentVisitors.tallyLeftOut'));
    });

    it.each([
        { stop: 'returned a write result', state: 'confirmed' },
        { stop: 'refused a newer allocation', state: 'unconfirmed' },
        { stop: 'left no result', state: 'unconfirmed' },
    ] as const)('shows a recorded Go back as $state when Stop $stop', async ({ stop, state }) => {
        const run = visitorRun();
        await run.first();
        const reading = await run.read(5 * DAY);
        const next = await run.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        const question = await run.ask(5 * DAY, 2, reading, next);
        const choice = { choice: 'go_back' };
        run.answer(2, 'completed', choice);
        const decision = await run.decide(5 * DAY, 2, question, choice, reading);
        expect(decision.stop).toMatchObject({ allocationRevision: reading.split.allocationRevision });
        const restored = stop === 'returned a write result'
            ? { environmentId: reading.split.environmentId, key: reading.split.key, revision: reading.revision + 1 } : undefined;
        if (restored) run.put('visitor-restore', 2, restored);
        if (stop === 'refused a newer allocation') run.put('visitor-restore', 2, undefined, 'failed', { code: 'deployment_conflict' });
        const row = await run.record(5 * DAY, 2, { reading, stopRequested: decision.stop.allocationRevision, restored });
        expect(row.restore).toEqual({ state });
        const reopened = run.look('succeeded');
        expect(reopened.now).toMatchObject({ kind: 'back', state, place: 'Shop, live' });
        if (state === 'confirmed') {
            const screen = await renderScreen(createElement(ExperimentNow, { view: reopened.view! }));
            try {
                expect(screen.getTextContent()).toContain(t('experimentVisitors.back.done'));
                expect(screen.getTextContent()).not.toContain(t('experiments.endStopped'));
            } finally {
                await screen.unmount();
            }
        }
    });

    it('says why the site didn’t keep the version', async () => {
        const run = visitorRun();
        await run.first();
        const reading = await run.read(5 * DAY);
        const next = await run.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        const question = await run.ask(5 * DAY, 2, reading, next);
        const choice = { choice: 'keep', versionId: 'run-a-1-1' };
        run.answer(2, 'completed', choice);
        const decision = await run.decide(5 * DAY, 2, question, choice);
        run.put('visitor-keep', 2, undefined, 'failed', { code: 'deployment_access_denied' });
        const refused = { kind: 'kept', state: 'refused', problem: expect.stringContaining('Shop, live') };
        expect(run.look().now).toMatchObject(refused);
        await run.record(5 * DAY, 2, { reading, question: question.question, previews: next.previews, keepRequested: decision.keep.versionId });
        expect(run.look('succeeded').now).toMatchObject(refused);
    });

    it('goes on by itself when the results decide, and tells at the end what they kept', async () => {
        const run = visitorRun('results');
        await run.first();
        const reading = await run.read(5 * DAY);
        const next = await run.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        await run.ask(5 * DAY, 2, reading, next, 'continue');
        run.put('visitor-push', 2, undefined, 'running');
        expect(run.look().now).toMatchObject({ kind: 'publishing', round: 2 });
        expect(run.look('succeeded').now).toMatchObject({ kind: 'kept', by: 'results', state: 'confirmed' });
    });

    it.each([
        ['while Stop is on its way', 'running', true, { pending: true }, { state: 'asked' }],
        ['while the site is asked once more', 'cancelled', true, { pending: true }, { state: 'asked', again: true }],
        ['once the site confirmed the write', 'cancelled', false, { pending: false, answer: { actionId: 'deployment.version.stop', status: 'confirmed', result: { environmentId: 'site', key: 'signup', revision: 14 } } }, null],
        ['when somebody else changed the site since', 'cancelled', false, { pending: false, answer: { actionId: 'stop', status: 'refused', result: { ok: false, error: 'deployment_conflict', details: { reason: 'deployment_version_allocation_changed' } } } }, { state: 'superseded', code: 'deployment_version_allocation_changed' }],
        ['with the reason when it isn’t confirmed', 'cancelled', true, { pending: false, answer: { actionId: 'stop', status: 'unconfirmed', result: { ok: false, error: 'deployment_access_denied' } } }, { state: 'unconfirmed', code: 'deployment_access_denied' }],
        ['also when the page is opened again', 'cancelled', true, undefined, { state: 'unconfirmed' }],
    ] as const)('says what Stop did to the visitors %s', async (_when, state, cancel, stop, back) => {
        const run = visitorRun();
        await run.first();
        const { now, view } = run.look(state, cancel, stop as ExperimentVisitorStop);
        expect(now).toEqual(back === null ? null : { kind: 'back', place: 'Shop, live', ...back });
        expect(view?.visitors?.site).toEqual({ serverId: 'home', projectSourceId: 'shop-project', environmentId: 'site' });
    });

    it('leaves the site’s name to the App where the Home can only list its ID', async () => {
        const run = visitorRun('person', 'site');
        await run.first();
        const { experiment, now } = run.look('cancelled', true, { pending: true });
        expect(experiment.visitors).toMatchObject({ unnamedPlaceId: 'site' });
        expect(experiment.visitors?.place).toBeUndefined();
        expect(now).toEqual({ kind: 'back', state: 'asked', again: true });
    });

    it.each(['failed', 'interrupted'] as const)('ends with the reason of the step that broke the round: %s', async (state) => {
        const run = visitorRun();
        await run.make(DAY, 1);
        const reason = { code: 'scm_hosting_unsupported', message: 'No supported SCM hosting provider detected for this repository' };
        run.put('visitor-pr', 1, undefined, 'failed', reason);
        run.put('visitor-record', 1, undefined, 'failed', { code: 'later' });
        expect(run.look(state).experiment.endReason).toEqual(reason);
    });

    it('shows the same kept version just after Stop and on reopening', async () => {
        const run = visitorRun();
        const first = await run.first();
        const reading = await run.read(5 * DAY);
        const next = await run.make(5 * DAY, 2, { state: 'settled', revision: reading.revision });
        const question = await run.ask(5 * DAY, 2, reading, next);
        const choice = { choice: 'keep_and_show', versionId: first.planned.versions[0].id };
        run.answer(2, 'completed', choice);
        const decision = await run.decide(5 * DAY, 2, question, choice, reading);
        const kept = DeploymentVersionWriteResultV1Schema.parse({ environmentId: address.environmentId, key: address.key, revision: decision.keep.expectedRevision + 1 });
        run.put('visitor-keep', 2, kept);
        await run.show(5 * DAY, 2, next, choice.versionId);
        const { now: reopened, experiment } = run.look('cancelled', false);
        expect(reopened).toMatchObject({ kind: 'kept', state: 'confirmed', name: choice.versionId });
        expect(run.look('cancelled', false, {
            pending: false, answer: { status: 'confirmed', actionId: 'deployment.version.stop', result: DeploymentVersionWriteResultV1Schema.parse({ ...kept, revision: kept.revision + 2 }) },
        }).now).toEqual(reopened);
        const screen = await renderScreen(createElement(ExperimentNow, { view: drawn(experiment) }));
        // It says what visitors see, never the number of the round that was running.
        expect(screen.getTextContent()).toContain(t('experiments.endStopped'));
        expect(screen.getTextContent()).toContain(t('experimentVisitors.now.still', { name: choice.versionId }));
        expect(screen.getTextContent()).not.toContain(t('experimentVisitors.now.round', { count: 2 }));
        const reason = { code: 'effect_in_progress' };
        run.put('visitor-deploy', 3, undefined, 'failed', reason);
        const refused = run.look('interrupted', true);
        expect(refused.now).toEqual(reopened);
        expect(refused.experiment.endReason).toEqual(reason);
    });

    it('shows the serving version and the saved build receipt when deployment fails at build', async () => {
        const run = visitorRun();
        await run.make(DAY, 1);
        const reason = { code: 'native_build_failed', failureCause: { phase: 'deployment.native.build.build_failed', errorClass: 'Error' as const, errorCode: 'native_build_failed', httpStatus: null } };
        run.put('visitor-deploy', 1, { deploymentId: 'failed-build', failure: { phase: 'build' } }, 'failed', reason);
        const { experiment } = run.look('failed');
        expect(experiment.visitors?.failedBuild).toEqual({ deploymentId: 'failed-build', serverId: 'home', environmentId: 'site', projectSourceId: 'shop-project', baselineVersionId: 'original' });
        const view = drawn(experiment);
        expect(view.visitors?.failedBuild?.online).toEqual({});
        const screen = await renderScreen(createElement(ExperimentNow, { view }));
        expect(screen.getTextContent()).toContain(t('experimentVisitors.now.stillToday'));
        const receipt = screen.findAll((node) => typeof node.props.href === 'string').find((node) => node.props.href.includes('deployment=failed-build'));
        expect(receipt?.props.href).toContain('/deployments/shop-project?');
        expect(receipt?.props.href).toContain('deploymentEnvironment=site');
        expect(receipt?.props.href).toContain('deploymentTab=history');
    });

    it('shows the versions made and retains the typed cause of a deploy with uncertain lifecycle', async () => {
        const run = visitorRun();
        const made = await run.make(DAY, 1);
        const reason = { code: 'native_build_failed', failureCause: { phase: 'deployment.native.build.build_failed', errorClass: 'Error' as const, errorCode: 'native_build_failed', httpStatus: null } };
        run.put('visitor-deploy', 1, undefined, 'outcome_uncertain', reason);
        const { experiment } = run.look('outcome_uncertain');
        const view = drawn(experiment);
        expect(experiment.endReason).toEqual(reason);
        expect(view.visitors?.rounds[0]?.ideas?.map(({ id }) => id)).toEqual(made.previews.ideas.map(({ versionId }: { versionId: string }) => versionId));
        expect(describeExperimentHeadline(view).sentence).toBeNull();
    });

    it('claims nothing it can’t know: nobody saw a version, or a finished Stop nobody recorded', async () => {
        const early = visitorRun();
        await early.make(DAY, 1);
        expect(early.look('cancelled', false).now).toEqual({ kind: 'back', state: 'not_needed' });
        const reopened = visitorRun();
        await reopened.first();
        expect(reopened.look('cancelled', false).now).toBeNull();
        expect(reopened.look('interrupted', true).now).toMatchObject({ kind: 'waiting' });
    });
});
