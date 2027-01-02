import { describe, expect, it } from 'vitest';

import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { executeWorkflowExperimentV1, WORKFLOW_EXPERIMENT_VERSION_LIMIT_ARM_V1, workflowExperimentCandidateBlocks, WorkflowExperimentInputV1Schema } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import type { WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowLoopOutcomeV1, type WorkflowProgressEnvelopeV1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRevisionAddressedReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';

import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { projectExperimentRun, type ExperimentInvocation } from '@/sync/domains/workflows/experimentRun';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';

import { describeExperimentEnd, describeExperimentHeadline, describeExperimentIdeas, describeExperimentSideBySide, describeExperimentMeasurementChanged, describeExperimentMeasurementUnverified, describeExperimentOutcome, describeExperimentReason } from './experimentCopy';
import { writeExperimentKeepInputs } from './experimentKeepInputs';
import { listExperimentOpenIds, listExperimentOpenTries, readExperimentIdeaBoard, readExperimentNextOrder, readExperimentTryBase, readExperimentTryMeasure } from './experimentView';
import { readExperimentView, readKeptExperimentVersion, type ExperimentViewLabels } from './experimentViewFromRun';

type Phase = Parameters<typeof executeWorkflowExperimentV1>[0];
type AdmittedRule = Extract<Awaited<ReturnType<typeof executeWorkflowExperimentV1>>, { samples: unknown }>;
type Measure = Extract<Extract<Phase, { phase: 'rule' }>['conditions'][number], { kind: 'measure' }>;
type Scope = WorkflowProgressEnvelopeV1['invocationPath']['scope'];

const speed = {
    kind: 'measure', id: 'speed', name: 'Checkout latency', measure: 'p95', unit: 's',
    subject: 'checkout', comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self',
} as const satisfies Measure;

const card = {
    ...speed, id: 'card', name: 'Paying with a card works', measure: 'success', unit: '%',
    subject: 'card payment', comparator: 'gte', target: '100', precision: 0, mustStay: true,
} as const satisfies Measure;
const receipt = { ...card, id: 'receipt', name: 'A receipt arrives', subject: 'receipt' } as const;

const revisions = ['a', 'b', 'c', 'd', 'e', 'f'].map((char) => char.repeat(40));

const labels: ExperimentViewLabels = {
    title: 'Checkout experiment', maxTries: 6, paused: false, tryName: (order) => `Try ${order}`,
    versionName: (order) => `Version ${order}`, brokeName: (name) => `Broke: ${name}`, notGoodEnough: (target) => `Not yet: ${target}`, unresolvedName: (name) => `Nobody knows: ${name}`, unanswered: 'No answer', endedUnmeasured: 'Ended unmeasured', endedUnjudged: 'Ended unjudged',
    measurementChanged: describeExperimentMeasurementChanged(),
    measurementUnverified: describeExperimentMeasurementUnverified(),
    target: (comparator, value) => `${comparator} ${value}`,
    describeUsage: () => null, describeUnmeasured: ({ reason }) => reason?.code,
    describeReadingProblem: (problem) => JSON.stringify(problem), nothingToCompare: 'Nothing to compare with',
};

const json = (value: unknown) => StrictJsonValueSchema.parse(JSON.parse(JSON.stringify(value)));
const at = (blockId: string, index: number) => ({ kind: 'iteration' as const, blockId, index });

function recipe(primary: Measure, guards: readonly Measure[], repeats: number) {
    return {
        objective: 'Improve checkout', conditions: [primary, ...guards], goodEnough: primary, aimFor: '',
        measurement: 'measure-checkout', measurementFiles: ['fixture.json'], confirmation: 'own-check', confirmationReset: '', repeats,
    };
}

// These are retained invocation rows, with the exact addressed readings the evaluator received.
// The experiment operation supplies every rule, evaluation and confirmation result.
function occurrence(readChangedPaths: Parameters<typeof executeWorkflowExperimentV1>[3] = async () => []) {
    const run = createWorkflowRunSummaryFixture();
    const rows: WorkflowInvocationBindingRowV1[] = [];
    const held = new Map<string, WorkflowInvocationBindingRowV1>();
    // Only a condition in someone's own words asks for the Run around an answer; these conditions are all measured.
    const opened = (row: WorkflowInvocationBindingRowV1) => ({ row, readRun: async () => { throw new Error('Nobody asked for this Run'); } });
    const execute = (input: Phase) => executeWorkflowExperimentV1(
        WorkflowExperimentInputV1Schema.parse(input),
        async (address) => {
            const saved = held.get(address.invocationRecordId) ?? rows.find(({ index }) => index.id === address.invocationRecordId);
            return saved?.index.runId === address.runId && saved.index.attempt === address.invocationAttempt ? opened(saved) : undefined;
        },
        async (blockId) => {
            const row = [...rows].reverse().find(({ progress }) => progress.invocationPath.blockId === blockId);
            return row && opened(row);
        },
        readChangedPaths,
    );

    function retainedRow(index: WorkflowInvocationBindingRowV1['index'], blockId: string, scope: Scope,
        progress: Partial<WorkflowProgressEnvelopeV1>): WorkflowInvocationBindingRowV1 {
        const envelope = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId, scope },
            attempt: index.attempt, logicalInvocationRecordId: index.id, ...progress,
        });
        return { index, progress: envelope };
    }

    function row(blockId: string, scope: Scope, progress: Partial<WorkflowProgressEnvelopeV1> = {},
        lifecycle: ExperimentInvocation['index']['lifecycle'] = 'completed') {
        const sequence = String(rows.length);
        const id = `${blockId}-${sequence}`;
        const index = createWorkflowInvocationIndexFixture({ id, runId: run.id, sequence, lifecycle });
        const { input, ...rest } = progress;
        // An Action's row keeps what it was given with its execution.
        rows.push(retainedRow(index, blockId, scope, input === undefined ? progress : { ...rest, execution: {
            kind: 'action', localInputId: id, actionId: 'workflow.experiment.evaluate', actionRequestId: id, input: input as Record<string, JsonValue>,
        } }));
    }

    function measurements(blockId: string, scope: Scope, revision: string, observations: readonly Observation[], repeatBlock: string, firstIndex = 0) {
        return Promise.all(observations.map(async ({ metric, value }, i) => {
            const reading: WorkflowRevisionAddressedReadingV1 = {
                source: { invocation: { runId: run.id, invocationRecordId: `${blockId}-${rows.length}`, invocationAttempt: '0' },
                    revision, environment: 'bench', runner: 'runner' },
                reading: { kind: 'value', measure: metric.measure, subject: metric.subject, unit: metric.unit,
                    period: { from: 100, to: 200 }, value, coverage: 'complete' },
            };
            row(blockId, [...scope, at(repeatBlock, firstIndex + i)], { reading });
            const evidence = await execute({ phase: 'sample', reading1: reading });
            const evidenceBlock = blockId === 'confirm-independent' ? 'confirm-measure' : blockId;
            return json({ results: { [`${evidenceBlock}-evidence`]: evidence } });
        }));
    }

    function heldVersion(index: number, name: string, primary: Measure, values: readonly number[], revision = revisions[index]!) {
        const invocations = values.map((value, sample) => {
            const saved = createWorkflowInvocationIndexFixture({
                runId: `saved-run-${index}`, id: `saved-${index}-${sample}`, sequence: String(sample), lifecycle: 'completed',
            });
            const invocation = { runId: saved.runId, invocationRecordId: saved.id, invocationAttempt: saved.attempt };
            held.set(saved.id, retainedRow(saved, 'measure', [at('repeat-measure', sample)], {
                execution: { kind: 'action', actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1,
                    localInputId: saved.id, actionRequestId: saved.id, input: { command: recipe(primary, [], 1).measurement } },
                reading: {
                    source: { invocation, revision, environment: 'bench', runner: 'runner' },
                    reading: { kind: 'value', measure: primary.measure, subject: primary.subject, unit: primary.unit,
                        period: { from: 100, to: 200 }, value, coverage: 'complete' },
                },
            }));
            return invocation;
        });
        return { revision, name, invocations };
    }

    /** One starter holds both ways; the Run records every step of the other way as skipped. */
    function skipOtherWay(other: 'compare' | 'improve') {
        for (const blockId of other === 'compare' ? ['compare-rule', 'compare-trials', 'compare-checks', 'evaluate-compared'] : ['baseline-rule', 'baseline-repeats', 'trials']) {
            row(blockId, [], {}, 'skipped');
        }
    }

    function loop(outcome: WorkflowLoopOutcomeV1) {
        row('trials', [], { blockKind: 'loop', container: { kind: 'loop', mode: 'until', nextMemberIndex: '0', nextBodyBlockOrdinal: '0',
            closing: { code: 'loop_completed', outcome } } });
    }

    const project = (state: WorkflowRunSummaryV1['state'] = 'succeeded') =>
        projectExperimentRun(createWorkflowRunSummaryFixture({ state }), rows);
    return { execute, row, measurements, heldVersion, loop, skipOtherWay, project,
        view: (state?: WorkflowRunSummaryV1['state'], copy = labels) => readExperimentView(project(state), copy),
    };
}

type Observation = { metric: Measure; value: number };
const samples = (metric: Measure, ...values: number[]): Observation[] => values.map((value) => ({ metric, value }));

function improve({
    primary = speed, goodEnough = primary, guards = [], repeats = 1, before = samples(primary, 3.4), retained, readChangedPaths, objective, measurementFiles = ['fixture.json'],
}: { objective?: string; measurementFiles?: string[]; retained?: { revision: string; observations: Observation[] }; primary?: Measure; goodEnough?: Measure | null; guards?: Measure[]; repeats?: number; before?: Observation[]; readChangedPaths?: Parameters<typeof executeWorkflowExperimentV1>[3] } = {}) {
    const run = occurrence(readChangedPaths);
    run.skipOtherWay('compare');
    const baseline = run.measurements('baseline', [], revisions[0]!, before, 'baseline-repeats');
    const config = { ...recipe(primary, guards, repeats), goodEnough, measurementFiles, ...(objective ? { objective } : {}) };
    /** On another computer the round measures there what the round before kept, and starts from it. */
    const retainedMeasurements = retained && run.measurements('retained', [], retained.revision, retained.observations, 'retained-repeats');
    const starting = retainedMeasurements && baseline.then(async (today) => {
        const checked = await run.execute({ phase: 'read_baseline', baseline: today, retained: await retainedMeasurements, conditions: config.conditions });
        if (!checked || !('starting' in checked) || !checked.starting) throw new Error('Expected the kept version to be the start');
        return checked.starting;
    });
    let previous: Extract<Phase, { phase: 'rule' }>['previous'];
    let priorRule: AdmittedRule | undefined;
    let answer: 'leave_out' | undefined;
    const trials: ReturnType<typeof json>[] = [];
    let misses = 0;
    let round = 0;

    function frame(index: number, lifecycle: ExperimentInvocation['index']['lifecycle'], reason?: WorkflowProgressEnvelopeV1['reason']) {
        const scope = [at('trials', index)];
        run.row('trials', scope, {
            blockKind: 'loop', frame: { ownerBlockId: 'trials', source: { kind: 'iteration', index: String(index) } },
            container: { kind: 'body', nextBlockOrdinal: '0' }, ...(reason ? { reason } : {}),
        }, lifecycle);
        return scope;
    }

    async function admit(scope: Scope) {
        const ruleInput = WorkflowExperimentInputV1Schema.parse({
            phase: 'rule', ...config, previous, starting: await starting, boldness: 'careful', misses, strikes: 3, round,
            ...(priorRule ? { priorRule } : {}), ...(answer ? { answer } : {}),
        });
        const rule = await run.execute(ruleInput);
        answer = undefined;
        run.row('what-counts-now', scope, { input: json(ruleInput), result: json(rule) });
        if (!rule || !('samples' in rule) || !rule.samples) throw new Error('Expected the experiment to admit a rule');
        return rule;
    }

    async function trial(observations: Observation[] | null, frameLifecycle: Parameters<typeof frame>[1] = 'completed', report?: JsonValue) {
        const scope = frame(round, frameLifecycle);
        const rule = await admit(scope);
        const build = { idea: `Change ${round + 1}`, change: 'Updated checkout', lesson: 'Watch payment success', ...(report === undefined ? {} : { report }) };
        run.row('build', scope, observations ? { blockKind: 'step', result: build } : { reason: { code: 'build_failed' } }, observations ? 'completed' : 'failed');
        const measurements = await run.measurements('measure', scope, revisions[round + 1]!, observations ?? [], 'repeat-measure');
        const result = await run.execute(WorkflowExperimentInputV1Schema.parse({ phase: 'evaluate', rule, round, baseline: await baseline, retained: await retainedMeasurements, measurements,
            ...(observations ? { build } : {}) }));
        run.row('evaluate', scope, { result: json(result) });
        if (!result || !('outcome' in result) || !('recentLessons' in result) || !result.recentLessons || result.olderLessons === undefined) {
            throw new Error('Expected the experiment to evaluate a try');
        }
        previous = { incumbent: 'incumbent' in result ? result.incumbent : undefined, recentLessons: result.recentLessons, olderLessons: result.olderLessons };
        priorRule = rule;
        misses = result.outcome === 'gain' ? 0 : misses + 1;
        trials.push(json({ 'what-counts-now': rule, 'trial-work': { evaluate: result } }));
        round++;
    }

    async function confirm(observations: Observation[], finishRun = true) {
        const input = { phase: 'select', baseline: await baseline, trials } as const;
        const picked = await run.execute(input);
        run.row('select-for-confirmation', [], { input: json(input), result: json(picked) });
        if (!picked || !('selection' in picked) || !picked.selection || !picked.revision) throw new Error('Expected a selected version');
        return confirmVersion(run, picked.selection, picked.revision, observations, picked.revision, finishRun);
    }

    /** The retained question after the last try, as the starter's own wait asks it. */
    function ask(lifecycle: 'waiting_for_review' | 'completed', result: 'finish' | 'leave_out' = 'finish') {
        run.row('ask-me', [at('trials', round - 1)], { blockKind: 'wait', ...(lifecycle === 'completed' ? { result } : {}) }, lifecycle);
    }

    function leaveOut() {
        answer = 'leave_out';
    }

    /** What a person changed while it runs: the next rule reads it. */
    function change(updates: NonNullable<Extract<Phase, { phase: 'rule' }>['updates']>) {
        Object.assign(config, { updates });
    }

    return { ...run, trial, frame, admit, confirm, ask, leaveOut, change };
}

async function finish(run: ReturnType<typeof occurrence>, keptVersion?: unknown) {
    run.row('experiment-result', [], { result: json(await run.execute(WorkflowExperimentInputV1Schema.parse({ phase: 'finish', mode: 'any',
        ...(keptVersion === undefined ? {} : { keptVersion }) }))) });
}

async function confirmVersion(run: ReturnType<typeof occurrence>, selection: unknown,
    revision: string, observed: Observation[], measuredRevision = revision, finishRun = true) {
    const first = await run.measurements('confirm-independent', [], measuredRevision, observed.slice(0, 1), 'confirmation-repeats');
    const pending = run.view('running');
    const rest = await run.measurements('confirm-independent', [], measuredRevision, observed.slice(1), 'confirmation-repeats', 1);
    const result = await run.execute(WorkflowExperimentInputV1Schema.parse({ phase: 'confirm', selection, measurements: [...first, ...rest] }));
    run.row('confirm', [], { result: json(result) });
    if (!result || !('keptVersion' in result)) throw new Error('Expected the evaluator to say which version it kept');
    if (finishRun) await finish(run, result.keptVersion);
    return pending;
}

async function compareRun(primary: Measure, values: readonly number[], confirmation?: number | null, keepVersion = '', measuredRevision?: string, versionRevisions = revisions) {
    const run = occurrence();
    run.skipOtherWay('improve');
    const config = recipe(primary, [], 1);
    const prepared = await run.execute({ phase: 'prepare_compare', ...config,
        versions: values.map((value, index) => run.heldVersion(index, ['Today', 'Tuned', 'Rebuilt'][index]!, primary, [value], versionRevisions[index]!)),
    });
    run.row('compare-rule', [], { input: json({ phase: 'prepare_compare', objective: 'Improve checkout' }), result: json(prepared) });
    if (!prepared || !('versions' in prepared) || !prepared.versions) throw new Error('Expected the named versions to be reopened');
    const input = { phase: 'evaluate_compared' as const, conditions: [primary], repeats: 1, measurementFiles: config.measurementFiles, versions: prepared.versions, keepVersion };
    const compared = await run.execute(input);
    run.row('evaluate-compared', [], { input: json(input), result: json(compared) });
    if (confirmation !== undefined) {
        const picked = await run.execute({ phase: 'select', compared: json(compared), compareRule: json(prepared) });
        if (!picked || !('selection' in picked) || !picked.selection || !picked.revision) throw new Error('Expected a selected comparison version');
        await confirmVersion(run, picked.selection, picked.revision, confirmation === null ? [] : samples(primary, confirmation), measuredRevision);
    } else {
        const picked = await run.execute({ phase: 'select', compared: json(compared), compareRule: json(prepared) });
        if (picked && 'selection' in picked && !picked.selection) await finish(run);
    }
    return run;
}

async function compare(...args: Parameters<typeof compareRun>) {
    return (await compareRun(...args)).view();
}

describe('experiment Run page evidence', () => {
    it('shows every version of a running round with its own name and state, and follows the one being measured', async () => {
        const run = occurrence();
        await run.measurements('baseline', [], revisions[0]!, samples(speed, 4), 'baseline-repeats');
        const { loop, build, firstReading, refine, settle } = workflowExperimentCandidateBlocks;
        const scope = [at('trials', 0)];
        run.row('trials', scope, { blockKind: 'loop', frame: { ownerBlockId: 'trials', source: { kind: 'iteration', index: '0' } }, container: { kind: 'body', nextBlockOrdinal: '0' } }, 'running');
        run.row('what-counts-now', scope, { result: json(await run.execute({ phase: 'rule', ...recipe(speed, [], 2), boldness: 'big_steps',
            versionLimit: 6, round: 0, misses: 0, strikes: 3 })) });
        run.row('rank-ideas', scope, { blockKind: 'step' }, 'running');
        const collecting = run.view('running');
        expect(collecting).toMatchObject({ collectsIdeas: true, current: null, tries: [] });
        expect(describeExperimentSideBySide(collecting)).toEqual({ title: 'Collecting ideas', line: 'Really different ones first' });
        expect(describeExperimentHeadline(collecting).tally).toBeNull();

        run.row('rank-ideas', scope, { blockKind: 'step', result: { ideas: ['Prices', 'Pictures', 'Code'] } });
        run.row('plan-versions', scope, { result: json(await run.execute({ phase: 'plan_versions', count: 3, rankedIdeas: ['Prices', 'Pictures', 'Code'] })) });
        run.row(loop, scope, { blockKind: 'loop' }, 'running');
        const version = (index: number) => [...scope, at(loop, index)];
        const frame = (index: number, lifecycle: ExperimentInvocation['index']['lifecycle']) => run.row(loop, version(index), { blockKind: 'loop',
            frame: { ownerBlockId: loop, source: { kind: 'item', index: String(index) } }, container: { kind: 'body', nextBlockOrdinal: '0' } }, lifecycle);
        const builder = (index: number) => ({ kind: 'detached_run' as const, runId: `builder-${index}` });
        for (const index of [0, 1, 2]) { frame(index, 'running'); run.row(build, version(index), { blockKind: 'step', ...(index === 0 ? {} : { execution: { ...builder(index), localInputId: `input-${index}`, runtimeSelection: {} } }) }, 'running'); }
        const shown = () => { const view = run.view('running'); return { ...view, open: listExperimentOpenTries(view).map(({ name, stage }) => [name, stage]), now: describeExperimentSideBySide(view) }; };
        expect(shown()).toMatchObject({ open: [['Prices', 'making'], ['Pictures', 'making'], ['Code', 'making']], current: { id: 'trials:0', order: 1 },
            now: { title: 'The first three, at the same time', line: 'Each in its own copy of your project' } });
        expect(shown().waitsFor).toBeUndefined();

        const made = (idea: string) => ({ blockKind: 'step' as const, result: { idea, change: 'Updated checkout', lesson: 'Watch payment success' } });
        run.row(build, version(0), made('Prices'));
        run.row('measure', [...version(0), at('repeat-measure', 0)], {}, 'running');
        // From here the line names what is still being made, each with where its Agent works.
        expect(shown()).toMatchObject({ open: [['Prices', 'measuring'], ['Pictures', 'making'], ['Code', 'making']], current: { id: 'trials:0' },
            waitsFor: [{ id: 'trials:1', name: 'Pictures', builder: builder(1) }, { id: 'trials:2', name: 'Code', builder: builder(2) }], now: { title: 'Pictures and Code', line: 'Being made' } });
        run.row(build, version(1), made('Pictures'));
        run.row('measure', [...version(1), at('repeat-measure', 0)], {}, 'waiting_for_capacity');
        expect(shown()).toMatchObject({ open: [['Prices', 'measuring'], ['Pictures', 'waiting'], ['Code', 'making']],
            waitsFor: [{ name: 'Code' }], now: { title: 'Code', line: 'Being made' } });

        // One can't be built: it is over, beside the two that go on.
        run.row(build, version(2), { blockKind: 'step', reason: { code: 'build_failed' } }, 'failed');
        run.row(firstReading, version(2), { result: json(await run.execute({ phase: 'first_reading', idea: 'Code', measurements: [] })) });
        frame(2, 'completed');
        await run.measurements('measure', version(0), revisions[1]!, samples(speed, 3), 'repeat-measure');
        run.row('measure', [...version(0), at('repeat-measure', 1)], {}, 'waiting_for_capacity');
        const interleaved = shown();
        expect(interleaved.waitsFor).toBeUndefined();
        expect(interleaved).toMatchObject({ now: { title: 'Prices', line: 'Measuring, 2 of 2. One waits, so nothing slows it down' }, open: [['Prices', 'measuring'], ['Pictures', 'waiting']], current: { id: 'trials:0', readingsDone: 1 },
            tries: [{ id: 'trials:2', name: 'Code', outcome: 'unmeasured', reason: 'build_failed' }] });
        expect(describeExperimentHeadline(interleaved).tally).toBe('Nothing is better yet.');
        expect(listExperimentOpenIds(interleaved)).toEqual(['before', 'trials:0', 'trials:1', 'trials:2']);
        expect(readExperimentNextOrder(interleaved)).toBe(4);

        // Changed once more with what the others learned: what it measures now is the changed one.
        const refined = [...await run.measurements('measure', version(0), revisions[1]!, samples(speed, 3), 'repeat-measure', 1)];
        expect(refined).toHaveLength(1);
        // Everything of it is measured, and its next change has yet to begin.
        expect(shown().open[0]).toEqual(['Prices', 'measured']);
        run.row(refine, version(0), { blockKind: 'step', execution: { ...builder(4), localInputId: 'input-4', runtimeSelection: {} } }, 'running');
        expect(shown()).toMatchObject({ open: [['Prices', 'making'], ['Pictures', 'waiting']], waitsFor: [{ name: 'Prices', builder: builder(4) }] });
        run.row(refine, version(0), made('Prices, sooner'));
        const again = await run.measurements('measure-refined', version(0), revisions[2]!, samples(speed, 2.6), 'repeat-refined');
        expect(shown().current).toMatchObject({ id: 'trials:0', stage: 'measuring', readingsDone: 1 });
        run.row(settle, version(0), { result: json(await run.execute({ phase: 'settle_candidate', build: made('Prices').result, refinement: made('Prices, sooner').result, measurements: [], refinedMeasurements: again })) });
        frame(0, 'completed');
        run.row('measure', [...version(1), at('repeat-measure', 0)], {}, 'running');
        expect(shown()).toMatchObject({ open: [['Prices, sooner', 'measured'], ['Pictures', 'measuring']], current: { id: 'trials:1' }, now: { title: 'Pictures', line: 'Measuring, 1 of 2' } });
        // Keeping it means the changed one whose number is shown, not the one it was changed from.
        const kept = writeExperimentKeepInputs(run.project(), run.view(), 'trials:0', {}, 'Today');
        expect(kept).toMatchObject({ keepVersion: revisions[2], versions: [{ revision: revisions[0] }, { name: 'Prices, sooner', revision: revisions[2] }] });
    });

    it('names those still being made after another one of their round could not be built, and not while one needs the person', async () => {
        const run = occurrence();
        const { loop, build, firstReading } = workflowExperimentCandidateBlocks;
        const scope = [at('trials', 0)];
        const version = (index: number) => [...scope, at(loop, index)];
        const frame = (index: number, lifecycle: ExperimentInvocation['index']['lifecycle']) => run.row(loop, version(index), { blockKind: 'loop',
            frame: { ownerBlockId: loop, source: { kind: 'item', index: String(index) } }, container: { kind: 'body', nextBlockOrdinal: '0' } }, lifecycle);
        run.row('trials', scope, { blockKind: 'loop', frame: { ownerBlockId: 'trials', source: { kind: 'iteration', index: '0' } }, container: { kind: 'body', nextBlockOrdinal: '0' } }, 'running');
        run.row('plan-versions', scope, { result: json(await run.execute({ phase: 'plan_versions', count: 3, rankedIdeas: ['Prices', 'Pictures', 'Code'] })) });
        run.row(loop, scope, { blockKind: 'loop' }, 'running');
        for (const index of [0, 1, 2]) { frame(index, 'running'); run.row(build, version(index), { blockKind: 'step' }, index === 1 ? 'waiting_for_capacity' : 'running'); }
        expect(run.view('running').waitsFor).toBeUndefined();
        run.row(build, version(2), { blockKind: 'step', reason: { code: 'build_failed' } }, 'failed');
        run.row(firstReading, version(2), { result: json(await run.execute({ phase: 'first_reading', idea: 'Code', measurements: [] })) });
        frame(2, 'completed');
        const view = run.view('running');
        expect(view.waitsFor).toMatchObject([{ name: 'Prices', stage: 'making' }, { name: 'Pictures', stage: 'queued' }]);
        expect(describeExperimentSideBySide(view)).toEqual({ title: 'Prices and Pictures', line: 'Being made' });
        run.row(build, version(1), { blockKind: 'step' }, 'needs_attention');
        expect(run.view('running')).toMatchObject({ current: { name: 'Pictures', stage: 'needs_you' } });
        expect(run.view('running').waitsFor).toBeUndefined();
        expect(run.view('cancelled').waitsFor).toBeUndefined();
    });

    async function collecting(versionLimit = 6) {
        const run = occurrence();
        const baseline = await run.measurements('baseline', [], revisions[0]!, samples(speed, 4), 'baseline-repeats');
        const scope = [at('trials', 0)];
        run.row('trials', scope, { blockKind: 'loop', frame: { ownerBlockId: 'trials', source: { kind: 'iteration', index: '0' } }, container: { kind: 'body', nextBlockOrdinal: '0' } }, 'running');
        const rule = await run.execute({ phase: 'rule', ...recipe(speed, [], 1), boldness: 'big_steps', versionLimit, round: 0, misses: 0, strikes: 3 });
        run.row('what-counts-now', scope, { result: json(rule) });
        return { ...run, scope, baseline, rule };
    }
    const idea = (name: string, group = 'Send less') => ({ name, group, reason: `Why ${name}` });
    const five = [idea('Pictures'), idea('Reviews later', 'Do it later'), idea('Code'), idea('Memory', 'Ask less often'), idea('Fonts')];

    it('makes no parallel-build promise from two ideas and two tries', async () => {
        const run = await collecting(2);
        const two = five.slice(0, 2);
        run.row('rank-ideas', run.scope, { blockKind: 'step', provisionalResult: { ideas: two } }, 'running');
        const provisional = { ...run.view('running'), maxTries: 2 };
        expect.soft(describeExperimentIdeas(provisional, provisional.ideas!, 2).tally).toBeNull();

        run.row('rank-ideas', run.scope, { blockKind: 'step', result: { ideas: two } });
        const settled = { ...run.view('running'), maxTries: 2 };
        expect(readExperimentIdeaBoard(settled)?.found.filter(({ goesFirst }) => goesFirst)).toEqual([]);
        expect(describeExperimentIdeas(settled, settled.ideas!, 2).tally).toBeNull();

        run.row('rank-ideas', run.scope, { blockKind: 'step', result: { ideas: five.slice(0, 3) } });
        const usable = { ...run.view('running'), maxTries: 2 };
        expect(usable.ideas?.found.filter(({ goesFirst }) => goesFirst)).toHaveLength(2);
        expect(describeExperimentIdeas(usable, usable.ideas!, 1).tally).toBeNull();
        expect(describeExperimentIdeas(usable, usable.ideas!, 2).tally).toBe('The first two are made at the same time.');
    });

    it('shows each published idea at once, marks the first three only on the final list, and leaves the rest for the list of tries', async () => {
        const run = await collecting();
        run.row('rank-ideas', run.scope, { blockKind: 'step', provisionalResult: { ideas: five.slice(0, 1) } }, 'running');
        const one = run.view('running');
        expect(readExperimentIdeaBoard(one)).toMatchObject({ unfinished: true, found: [{ ...five[0], goesFirst: false }] });
        expect(describeExperimentIdeas(one, one.ideas!).sentence).toBe('One idea so far.');

        run.row('rank-ideas', run.scope, { blockKind: 'step', provisionalResult: { ideas: five.slice(0, 1) }, result: { ideas: five } });
        const all = run.view('running');
        expect(readExperimentIdeaBoard(all)?.found.filter((item) => item.goesFirst).map((item) => item.name)).toEqual(['Pictures', 'Reviews later', 'Code']);
        expect(describeExperimentIdeas(all, all.ideas!, 3)).toEqual({ sentence: 'Five ideas, as different as I can.', tally: 'The first three are made at the same time.' });

        // The first versions are being made: the page shows them, and the rest stays on the list.
        run.row('plan-versions', run.scope, { result: json(await run.execute({ phase: 'plan_versions', count: 3, rankedIdeas: five })) });
        const { loop } = workflowExperimentCandidateBlocks;
        run.row(loop, run.scope, { blockKind: 'loop' }, 'running');
        for (const index of [0, 1, 2]) run.row(loop, [...run.scope, at(loop, index)], { blockKind: 'loop', frame: { ownerBlockId: loop, source: { kind: 'item', index: String(index) } }, container: { kind: 'body', nextBlockOrdinal: '0' } }, 'running');
        const making = run.view('running');
        expect(readExperimentIdeaBoard(making)).toBeUndefined();
        expect(listExperimentOpenTries(making).map((item) => item.name)).toEqual(['Pictures', 'Reviews later', 'Code']);
        expect(making.ideas?.untried).toEqual(['Fonts', 'Memory']);
    });

    it('keeps the remaining ideas on the list in a later round that makes one version and collects nothing', async () => {
        const run = await collecting(4);
        const rule = run.rule;
        run.row('rank-ideas', run.scope, { blockKind: 'step', result: { ideas: five } });
        run.row('plan-versions', run.scope, { result: json(await run.execute({ phase: 'plan_versions', count: 3, rankedIdeas: five })) });
        const { loop } = workflowExperimentCandidateBlocks;
        for (const index of [0, 1, 2]) run.row(loop, [...run.scope, at(loop, index)], { blockKind: 'loop', frame: { ownerBlockId: loop, source: { kind: 'item', index: String(index) } }, container: { kind: 'body', nextBlockOrdinal: '0' } });
        run.row(loop, run.scope, { blockKind: 'loop' });
        const evaluated = await run.execute(WorkflowExperimentInputV1Schema.parse({ phase: 'evaluate', round: 0, rule, baseline: run.baseline, rankedIdeas: five,
            plannedVersions: five.slice(0, 3).map((item) => ({ idea: item.name })), candidates: [] }));
        run.row('evaluate', run.scope, { result: json(evaluated) });
        const later = [at('trials', 1)];
        run.row('trials', later, { blockKind: 'loop', frame: { ownerBlockId: 'trials', source: { kind: 'iteration', index: '1' } }, container: { kind: 'body', nextBlockOrdinal: '0' } }, 'running');
        const followUp = json(await run.execute(WorkflowExperimentInputV1Schema.parse({ phase: 'rule', ...recipe(speed, [], 1),
            boldness: 'big_steps', versionLimit: 4, round: 1, misses: 0, strikes: 3, previous: evaluated })));
        expect(followUp).toMatchObject({ versionCount: 1, collectIdeas: false });
        run.row('what-counts-now', later, { result: followUp });
        run.row('rank-ideas', later, { blockKind: 'step' }, 'skipped');
        run.row('build', later, { blockKind: 'step' }, 'running');
        const view = run.view('running');
        expect(readExperimentIdeaBoard(view)).toBeUndefined();
        expect(view.ideas?.untried).toEqual(['Fonts', 'Memory']);
    });

    it.each([['cancelled', 'stopped'], ['failed', 'failed']] as const)('keeps the ideas found so far as an unfinished list when collecting is %s', async (lifecycle, end) => {
        const run = await collecting();
        run.row('rank-ideas', run.scope, { blockKind: 'step', provisionalResult: { ideas: five.slice(0, 4) } }, lifecycle);
        const view = run.view(lifecycle);
        expect(view).toMatchObject({ end, tries: [], ideas: { unfinished: true, untried: ['Pictures', 'Code', 'Reviews later', 'Memory'] } });
        expect(readExperimentIdeaBoard(view)?.found.some((item) => item.goesFirst)).toBe(false);
        expect(describeExperimentIdeas(view, view.ideas!).tally).toBe('Four ideas, and the list isn’t finished.');
    });

    it('has no board for plain names, nor where only one version is made', async () => {
        const plain = await collecting();
        plain.row('rank-ideas', plain.scope, { blockKind: 'step', result: { ideas: ['Prices', 'Pictures', 'Code'] } });
        expect(plain.view('running')).toMatchObject({ collectsIdeas: true });
        expect(plain.view('running').ideas).toBeUndefined();
        const single = await collecting(1);
        single.row('rank-ideas', single.scope, { blockKind: 'step' }, 'skipped');
        expect(single.view('running').ideas).toBeUndefined();
        expect(single.view('running').collectsIdeas).toBeUndefined();
    });

    it('opens each version in its round and names the measured winner as the base of the next round', async () => {
        const run = occurrence();
        const baseline = await run.measurements('baseline', [], revisions[0]!, samples(speed, 4), 'baseline-repeats');
        const { loop, build, firstReading, settle } = workflowExperimentCandidateBlocks;
        let previous: Extract<Phase, { phase: 'rule' }>['previous'];

        for (const [round, values] of [[3, null, 2.4], [2.2]].entries()) {
            const scope = [at('trials', round)];
            const admitted = await run.execute({ phase: 'rule', ...recipe(speed, [], 1), boldness: 'big_steps',
                versionLimit: 4, round, previous, misses: 0, strikes: 3 });
            const rule = json(admitted);
            run.row('what-counts-now', scope, { result: rule });
            run.row(loop, scope, { blockKind: 'loop' });
            const candidates = [];
            for (const [index, value] of values.entries()) {
                const version = [...scope, at(loop, index)];
                run.row(loop, version, { blockKind: 'loop', frame: { ownerBlockId: loop, source: { kind: 'item', index: String(index) } },
                    container: { kind: 'body', nextBlockOrdinal: '0' } });
                const idea = `Idea ${round + 1}.${index + 1}`;
                const made = { idea, change: 'Updated checkout', lesson: 'Watch payment success' };
                run.row(build, version, value === null ? { reason: { code: 'build_failed' } } : { result: made },
                    value === null ? 'failed' : 'completed');
                const measurements = await run.measurements('measure', version, revisions[round * 3 + index + 1]!,
                    value === null ? [] : samples(speed, value), 'repeat-measure');
                const first = await run.execute({ phase: 'first_reading', idea, ...(value === null ? {} : { build: made }), measurements });
                run.row(firstReading, version, { result: json(first) });
                const result = await run.execute({ phase: 'settle_candidate', ...(value === null ? {} : { build: made }), measurements });
                run.row(settle, version, { result: json(result) });
                candidates.push(json({ results: { [settle]: result } }));
            }
            const result = await run.execute(WorkflowExperimentInputV1Schema.parse({ phase: 'evaluate', rule, round, baseline, candidates }));
            run.row('evaluate', scope, { result: json(result) });
            if (!result || !('recentLessons' in result) || !result.recentLessons || result.olderLessons === undefined) {
                throw new Error('Expected the experiment to settle the round');
            }
            previous = { incumbent: 'incumbent' in result ? result.incumbent : undefined,
                recentLessons: result.recentLessons, olderLessons: result.olderLessons,
                versionsTried: 'versionsTried' in result ? result.versionsTried : undefined };
        }

        expect(run.project().attempts.map(item => [item.scope.roundIndex, item.scope.versionIndex, item.state]))
            .toEqual([[0, 0, 'completed'], [0, 1, 'failed'], [0, 2, 'completed'], [1, 0, 'completed']]);
        expect(run.view('running')).toMatchObject({ bestId: 'trials:3', tries: [
            { id: 'trials:0', name: 'Idea 1.1', value: 3, improved: true }, { id: 'trials:1', name: 'Idea 1.2', value: null, reason: 'build_failed' },
            { id: 'trials:2', value: 2.4 }, { id: 'trials:3', baseId: 'trials:2', value: 2.2 },
        ] });
        const settled = run.view('running');
        expect(settled.tries.map((item) => describeExperimentOutcome(item, settled))).toEqual(['Better too, but not the best', 'Not measured', 'Kept', 'Kept']);
        expect(describeExperimentHeadline(settled).tally).toBe('Four tries, two of them helped.');
        run.loop({ kind: 'stop_condition', arm: WORKFLOW_EXPERIMENT_VERSION_LIMIT_ARM_V1 });
        expect(run.view().end).toBe('tries');
    });

    it('compares a round on another computer only with what the kept version took there', async () => {
        const run = improve({ before: samples(speed, 3.9), retained: { revision: revisions[5]!, observations: samples(speed, 2.6) } });
        await run.trial(samples(speed, 2.4));
        const view = run.view('running');
        expect(view.moved).toEqual({ value: 2.6, sameAsToday: false });
        expect(view.before).toMatchObject({ value: 2.6, readings: [2.6] });
        expect(view.tries[0]).toMatchObject({ value: 2.4, baseId: null, name: 'Change 1', readings: [{ label: 'before', value: 2.6, values: [2.6] }, { label: 'with', value: 2.4 }] });
        expect(describeExperimentHeadline(view).sentence).toBe(`${t('experiments.headlineBetterSoFar', { now: '2.4', before: '2.6 seconds' })}.`);
    });

    it('knows that the round before kept nothing when it measured the starting version twice', async () => {
        const run = improve({ before: samples(speed, 2.6), retained: { revision: revisions[0]!, observations: samples(speed, 2.6) } });
        await run.trial(samples(speed, 2.8));
        expect(run.view('running').moved).toEqual({ value: 2.6, sameAsToday: true });
    });

    it('ends before its first try, with the reason, when the kept version could not be measured there', async () => {
        const run = improve({ before: samples(speed, 3.9) });
        run.row('retained', [at('retained-repeats', 0)], { reason: { code: 'committed_revision_unavailable' } }, 'failed');
        const view = run.view();
        expect(view.moved).toEqual({ value: null, reason: 'committed_revision_unavailable', sameAsToday: false });
        expect([view.end, view.before.value]).toEqual(['failed', 3.9]);
    });

    it('does not count a catalog report as a measurement of the baseline version', async () => {
        const run = occurrence();
        run.row('baseline', [at('baseline-repeats', 0)], {
            reading: {
                source: { kind: 'catalog', invocation: { runId: 'catalog-run', invocationRecordId: 'catalog-report', invocationAttempt: '0' },
                    action: { pluginId: 'com.acme.metrics', localId: 'latency' } },
                reading: { kind: 'value', measure: speed.measure, subject: speed.subject, unit: speed.unit,
                    period: { from: 100, to: 200 }, value: 41, coverage: 'complete' },
            },
        });
        await run.measurements('baseline', [], revisions[0]!, samples(speed, 3.4), 'baseline-repeats', 1);
        expect(run.view().before).toMatchObject({ value: 3.4, readings: [3.4] });
    });

    it('shows the faster broken try and every must-stay answer beside the earlier kept version', async () => {
        const run = improve({ guards: [card, receipt], before: [...samples(speed, 3.4), ...samples(card, 100), ...samples(receipt, 100)] });
        await run.trial([...samples(speed, 1.8), ...samples(card, 100), ...samples(receipt, 100)]);
        await run.trial([...samples(speed, 1.2), ...samples(card, 0), ...samples(receipt, 100)]);
        const { title, before, tries, bestId } = run.view('running');
        expect(title).toBe('Improve checkout');
        expect(before.value).toBe(3.4);
        expect(bestId).toBe('trials:0');
        expect(tries).toMatchObject([
            { outcome: 'kept', value: 1.8 },
            { outcome: 'broke', value: 1.2, reason: 'Broke: Paying with a card works', mustStay: [
                { name: 'Paying with a card works', state: 'broke' },
                { name: 'A receipt arrives', state: 'held' },
            ] },
        ]);
    });

    it('shows the reading and the reason a try that edited its measurement cannot win', async () => {
        const run = improve({
            retained: { revision: revisions[5]!, observations: samples(speed, 2.6) },
            readChangedPaths: async (before, after, paths) => before === revisions[5] && after === revisions[1] ? paths : [],
        });
        await run.trial(samples(speed, 1.8));
        const view = run.view();
        expect(view).toMatchObject({ bestId: null, tries: [{ outcome: 'unresolved', value: 1.8 }] });
        expect(describeExperimentReason(view.tries[0]!, view)).toBe(t('experiments.measurementChanged'));
        // It was judged: it doesn't count, so "No try could be decided" would be wrong.
        expect(describeExperimentOutcome(view.tries[0]!, view)).toBe(t('experiments.measurementChangedOutcome'));
        expect(describeExperimentHeadline({ ...view, end: 'tries' }).tally).not.toBe(t('experiments.rounds.tallyUnresolved'));
    });

    it('uses the App labels for an unverified measurement reason and verdict', async () => {
        const run = improve({ measurementFiles: [] });
        await run.trial(samples(speed, 1.8));
        const previousLanguage = getPreferredLanguage();
        await preloadTranslations('de');
        setPreferredLanguageFromSettings('de');
        try {
            const view = run.view(undefined, { ...labels, measurementUnverified: describeExperimentMeasurementUnverified() });
            const reason = t('experiments.measurementUnverified');
            const verdict = { word: t('experiments.measurementChangedOutcome'), said: t('experiments.measurementUnverifiedBody') };
            expect(reason).toBe('Es ließ sich nicht prüfen, ob gleich gemessen wurde. Deshalb zählt der Messwert nicht.');
            expect(view).toMatchObject({ bestId: null, tries: [{ outcome: 'unresolved', value: 1.8, reason, verdict }] });
            expect(describeExperimentReason(view.tries[0]!, view)).toBe(reason);
            expect(describeExperimentOutcome(view.tries[0]!, view)).toBe(verdict.word);
        } finally {
            setPreferredLanguageFromSettings(previousLanguage);
        }
    });

    it('keeps a version that made a file as the best one, as it does without a file', async () => {
        const run = improve();
        await run.trial(samples(speed, 1.8), 'completed', { summary: 'The checkout notes are ready.',
            deliverables: [{ kind: 'artifact', artifactId: '00000000-0000-4000-8000-0000000000f1', bodyVersion: 1 }] });
        run.loop({ kind: 'exhausted', rounds: 1 });
        await run.confirm(samples(speed, 1.8));
        const view = run.view();
        expect([view.bestId, view.confirmed, view.tries[0]?.outcome]).toEqual(['trials:0', 'held', 'kept']);
    });

    it('keeps the same starting version through a tie, a loss and a failed build', async () => {
        const run = improve();
        for (const value of [2.4, 2.4, 2.8, null, 2.2]) await run.trial(value === null ? null : samples(speed, value));
        const { tries, bestId } = run.view('running');
        expect(bestId).toBe('trials:4');
        expect(tries.map(({ baseId, outcome, value }) => [baseId, outcome, value])).toEqual([
            [null, 'kept', 2.4],
            ['trials:0', 'tie', 2.4],
            ['trials:0', 'worse', 2.8],
            ['trials:0', 'unmeasured', null],
            ['trials:0', 'kept', 2.2],
        ]);
        expect(tries[3]?.readings.map(({ label }) => label)).toEqual(['before']);
    });

    it('asks about a try that is settled, and shows its result while it waits', async () => {
        const run = improve();
        await run.trial(samples(speed, 2.4), 'running');
        run.ask('waiting_for_review');
        expect(run.view('waiting_for_review')).toMatchObject({ asksAfterId: 'trials:0', current: null, end: null, bestId: 'trials:0', tries: [{ outcome: 'kept', value: 2.4 }] });
    });

    it('marks a left-out gain and starts the next try from the earlier base', async () => {
        const run = improve();
        await run.trial(samples(speed, 1.8));
        run.leaveOut();
        await run.trial(samples(speed, 2.8));
        const view = run.view('running');
        expect(view.bestId).toBe('trials:1');
        expect(view.tries.map(({ baseId, outcome, value }) => [baseId, outcome, value])).toEqual([
            [null, 'left_out', 1.8], [null, 'kept', 2.8],
        ]);
        run.loop({ kind: 'exhausted', rounds: 2 });
        await run.confirm(samples(speed, 2.7));
        expect(run.view('succeeded').bestId).toBe('trials:1');
    });

    it('calls a try that took longer slower, and one that counted less not better', async () => {
        const throughput = { ...speed, id: 'throughput', name: 'Checkouts per second', measure: 'rate', comparator: 'gte', target: '10', unit: 'checkouts/s' } as const;
        const words = async (primary: Measure, before: number, after: number) => {
            const run = improve({ primary, before: samples(primary, before) });
            await run.trial(samples(primary, after));
            const view = run.view('running');
            expect(view.tries[0]?.outcome).toBe('worse');
            return describeExperimentOutcome(view.tries[0]!, view);
        };
        expect(await words(speed, 3.4, 3.9)).toBe(t('experiments.outcomeSlower'));
        expect(await words(throughput, 6, 5)).toBe(t('experiments.outcomeWorse'));
        // More of a time can be what the person wants.
        expect(await words({ ...speed, comparator: 'gte' }, 3.4, 2.9)).toBe(t('experiments.outcomeWorse'));
    });

    it('says that the person left out the only try, and counts what helped once there are more', async () => {
        const run = improve();
        await run.trial(samples(speed, 1.8));
        run.ask('completed', 'leave_out');
        expect(describeExperimentHeadline(run.view('running')).tally).toBe(t('experiments.tallyLeftOut'));
        const two = improve();
        await two.trial(samples(speed, 3.9));
        await two.trial(samples(speed, 1.8));
        two.ask('completed', 'leave_out');
        expect(describeExperimentHeadline(two.view('running')).tally).toBe(t('experiments.tally', { count: 2, helped: 0 }));
    });

    it('keeps a final left-out fact and the earlier best when the run is reopened', async () => {
        const run = improve();
        await run.trial(samples(speed, 1.8));
        await run.trial(samples(speed, 1.4));
        run.ask('completed', 'leave_out');
        run.loop({ kind: 'stop_condition', arm: 3 });
        expect(run.project('cancelled').keptVersion).toMatchObject({ status: 'kept', revision: revisions[1] });
        for (const state of ['running', 'succeeded', 'cancelled'] as const) {
            expect(run.view(state)).toMatchObject({ bestId: 'trials:0', tries: [
                { outcome: 'kept', value: 1.8 }, { outcome: 'left_out', value: 1.4 },
            ] });
        }
    });

    it('says that the person ended it, not that the tries were used up', async () => {
        const run = improve();
        await run.trial(samples(speed, 2.4));
        run.ask('completed');
        run.loop({ kind: 'stop_condition', arm: 3 });
        const view = run.view();
        expect(view).toMatchObject({ end: 'stopped', bestId: 'trials:0' });
        expect(view.asksAfterId).toBeUndefined();
    });

    it.each([['cancelled', 'stopped'], ['failed', 'failed'], ['interrupted', 'failed'], ['outcome_uncertain', 'failed']] as const)('keeps the best one so far of an experiment that was %s before its last result', async (state, end) => {
        const run = improve();
        await run.trial(samples(speed, 2.4));
        await run.trial(samples(speed, 3.9));
        const view = run.view(state);
        expect(view).toMatchObject({ end, bestId: 'trials:0', confirmed: null });
        expect(describeExperimentHeadline(view).sentence).toContain(t('experiments.headlineBetter', { now: '2.4', before: '3.4 seconds' }));
    });

    it('does not offer the best one of an experiment that ended early once it did not hold', async () => {
        const run = improve();
        await run.trial(samples(speed, 1.8));
        await run.confirm(samples(speed, 3.9));
        expect(run.view('failed')).toMatchObject({ bestId: null, confirmed: 'did_not_hold' });
    });

    it.each(['cancelled', 'failed'] as const)('says what an open try had not reached when the experiment was %s', async (state) => {
        const run = improve({ guards: [card], before: [...samples(speed, 3.4), ...samples(card, 100)] });
        // Measured, and never judged.
        const measured = run.frame(0, 'cancelled', { code: 'action_canceled' });
        await run.admit(measured);
        await run.measurements('measure', measured, revisions[1]!, samples(speed, 1.8), 'repeat-measure');
        run.frame(1, 'running');
        run.frame(2, 'cancelled', { code: 'action_canceled' });
        expect(run.view(state).tries).toMatchObject([
            { outcome: 'unresolved', value: 1.8, reason: 'Ended unjudged' },
            { outcome: 'unmeasured', value: null, reason: 'Ended unmeasured' },
            { outcome: 'unmeasured', value: null, reason: 'Ended unmeasured' },
        ]);
    });

    it('does not call the best one broken because it is not good enough yet', async () => {
        const run = improve();
        await run.trial(samples(speed, 2.4));
        await run.confirm(samples(speed, 2.4));
        run.loop({ kind: 'exhausted', rounds: 1 });
        expect(run.view()).toMatchObject({ end: 'tries', bestId: 'trials:0', confirmed: 'held', tries: [{ outcome: 'kept', value: 2.4 }] });
        expect(run.view().tries[0]?.reason).toBeUndefined();
    });

    it('keeps the number of a try where nobody could say what must stay', async () => {
        const run = improve({ guards: [card], before: [...samples(speed, 3.4), ...samples(card, 100)] });
        await run.trial(samples(speed, 1.8));
        expect(run.view().tries).toMatchObject([{ outcome: 'unresolved', value: 1.8, reason: 'Nobody knows: Paying with a card works' }]);
        expect(run.view().bestId).toBeNull();
    });

    it('keeps the number of a try whose check broke off, and says why nothing was decided', async () => {
        const run = improve({ guards: [card] });
        const scope = run.frame(0, 'outcome_uncertain', { code: 'check_broke_off' });
        await run.admit(scope);
        await run.measurements('measure', scope, revisions[1]!, samples(speed, 1.8), 'repeat-measure');
        expect(run.view('outcome_uncertain').tries).toMatchObject([{ outcome: 'unresolved', value: 1.8, reason: 'check_broke_off' }]);
        expect(describeExperimentHeadline(run.view('outcome_uncertain'))?.tally).toBe(t('experiments.rounds.tallyUnresolved'));
    });

    it('never says a try did not help when it could not be measured', async () => {
        const run = improve();
        await run.trial(null);
        expect(describeExperimentHeadline(run.view())?.tally).toBe(t('experiments.tallyNotMeasured'));
        await run.trial(samples(speed, 3.6));
        expect(describeExperimentHeadline(run.view())?.tally).toBe(t('experiments.tally', { count: 2, helped: 0 }));
    });

    it('shows the evaluator values while retaining the individual baseline and try readings', async () => {
        const run = improve({ repeats: 2, before: samples(speed, 3.41, 3.44) });
        await run.trial(samples(speed, 2.41, 2.44));
        await run.trial(samples(speed, 1.81, 1.84));
        const { before, tries } = run.view();
        expect(before).toEqual({ value: 3.4, readings: [3.41, 3.44] });
        expect(tries.map(({ fullRevision, reviewComparison }) => ({ fullRevision, reviewComparison }))).toEqual([
            { fullRevision: revisions[1], reviewComparison: { kind: 'revisionRange', baseOid: revisions[0], headOid: revisions[1] } },
            { fullRevision: revisions[2], reviewComparison: { kind: 'revisionRange', baseOid: revisions[1], headOid: revisions[2] } },
        ]);
        expect(tries[0]?.readings).toEqual([
            { label: 'before', value: 3.4, values: [3.41, 3.44] },
            { label: 'with', value: 2.4, values: [2.41, 2.44] },
        ]);
        expect(tries[1]).toMatchObject({ value: 1.8, readings: [
            { label: 'before', value: 2.4, values: [2.41, 2.44] },
            { label: 'with', value: 1.8, values: [1.81, 1.84] },
        ] });
    });

    it('keeps the previous version if confirmation rejects a gain before a stopped Run writes its result', async () => {
        const run = improve();
        await run.trial(samples(speed, 2.4));
        await run.trial(samples(speed, 1.8));
        await run.confirm(samples(speed, 2.6), false);
        expect(run.project('cancelled').keptVersion).toMatchObject({ status: 'kept', revision: revisions[1] });
        expect(run.view('cancelled')).toMatchObject({ bestId: 'trials:0', tries: [
            { outcome: 'kept' }, { outcome: 'not_confirmed' },
        ] });
    });

    it('shows a failed automatic confirmation without keeping another improvement', async () => {
        const view = await compare(speed, [3.4, 1.9, 1.8], 2.4);
        expect(view).toMatchObject({ bestId: null, confirmed: 'did_not_hold', reached: false });
        expect(view.tries.map(({ outcome, value }) => [outcome, value])).toEqual([['worse', 1.9], ['not_confirmed', 2.4]]);
        expect(view.tries[1]?.readings.at(-1)).toEqual({ label: 'again', value: 2.4, values: [2.4] });
    });

    it.each([
        { values: [1.51, 1.54], status: 'held', bestId: 'trials:1', outcome: 'kept', value: 1.5, again: 1.5 },
        { values: [2.61, 2.64], status: 'did_not_hold', bestId: 'trials:0', outcome: 'not_confirmed', value: 2.6, again: 2.6 },
        { values: [], status: 'not_known', bestId: null, outcome: 'not_confirmed', value: 1.8, again: null },
    ] as const)('shows pending evidence and then $status from the independent confirmation', async ({ values, status, bestId, outcome, value, again }) => {
        const run = improve({ repeats: 2, before: samples(speed, 3.41, 3.44) });
        await run.trial(samples(speed, 2.41, 2.44));
        await run.trial(samples(speed, 1.81, 1.84));
        const pending = await run.confirm(samples(speed, ...values));
        expect(pending).toMatchObject({ confirmed: values.length > 0 ? 'not_known' : null, bestId: 'trials:1', end: null });
        expect(pending.confirmedByOwnCheck).toBeUndefined();
        expect(pending.tries[1]).toMatchObject({ outcome: 'kept', value: 1.8 });
        expect(pending.tries[1]?.readings.filter(({ label }) => label === 'again')).toEqual(
            values.length > 0 ? [{ label: 'again', value: values[0], values: [values[0]] }] : [],
        );
        const view = run.view();
        expect(view).toMatchObject({ confirmed: status, confirmedByOwnCheck: true, bestId });
        expect(view.tries[1]).toMatchObject({ outcome, value });
        expect(view.tries[1]?.readings.slice(1)).toEqual([
            { label: 'with', value: 1.8, values: [1.81, 1.84] },
            ...(again === null ? [] : [{ label: 'again', value: again, values }]),
        ]);
        expect(view.tries[1]?.reason).toBe(status === 'not_known' ? 'No answer' : undefined);
        if (status === 'did_not_hold') expect(describeExperimentReason(view.tries[1]!, view)).toBe(t('experiments.notHeld', { first: '1.8', again: '2.6 s' }));
        expect(view.reached).toBe(status === 'held');
    });

    it.each([
        { again: 1.9, confirmed: 'held', reached: true, outcome: 'kept', reason: undefined },
        { again: 3.9, confirmed: 'did_not_hold', reached: false, outcome: 'not_confirmed', reason: undefined },
    ] as const)('reopens the selected version and its confirmation when it is $confirmed', async ({ again, confirmed, reached, outcome, reason }) => {
        const view = await compare(speed, [3.4, 1.9, 1.8], again, revisions[1]);
        expect(view).toMatchObject({ bestId: confirmed === 'held' ? 'compare-trials:1' : null, chosen: true, confirmed, reached });
        expect(view.tries.map((item) => [item.outcome, item.value])).toEqual([[outcome, again], ['worse', 1.8]]);
        expect(view.tries[0]?.reason).toBe(reason);
        expect(view.tries[0]?.readings.slice(1)).toEqual([
            { label: 'with', value: 1.9, values: [1.9] },
            { label: 'again', value: again, values: [again] },
        ]);
        expect(view.tries[1]?.readings.map(({ label }) => label)).toEqual(['before', 'with']);
    });

    it('says of the only version, better than today and worse than while trying, that it was not kept', async () => {
        const view = await compare(speed, [3.4, 1.9], 2.4, revisions[1]);
        expect(view).toMatchObject({ bestId: null, confirmed: 'did_not_hold', tries: [{ outcome: 'not_confirmed', value: 2.4 }] });
        expect(describeExperimentHeadline(view).tally).toBe(t('experiments.compareTallyNotKept', { count: 1 }));
    });

    it('shows the selected version without keeping it when measuring again gives no answer', async () => {
        const view = await compare(speed, [3.4, 2, 1.8], null, revisions[1]);
        expect(view).toMatchObject({ bestId: null, chosen: true, confirmed: 'not_known', reached: false });
        expect(view.tries[0]).toMatchObject({ outcome: 'not_confirmed', reason: 'No answer' });
        // Nobody knows whether it holds, and it was better than today while trying.
        expect(describeExperimentOutcome(view.tries[0]!, view)).toBe(t('experiments.rounds.unresolved'));
        expect(describeExperimentHeadline(view).tally).toBe(t('experiments.compareTallyNotKept', { count: 2 }));
        expect(view.tries[0]?.readings.map(({ label }) => label)).toEqual(['before', 'with']);
    });

    it('shows a reading only on the revision measured when the chosen revision was not checked', async () => {
        const view = await compare(speed, [3.4, 1.9, 1.8], 1.1, revisions[1], revisions[2]);
        expect(view).toMatchObject({ bestId: null, chosen: true, confirmed: 'not_known', reached: false });
        expect(view.tries[0]?.readings.map(({ label }) => label)).toEqual(['before', 'with']);
        expect(view.tries[1]?.readings.at(-1)).toEqual({ label: 'again', value: 1.1, values: [1.1] });
    });

    it('reopens the readings for Today when it was selected and its confirmation failed', async () => {
        const view = await compare(speed, [3.4, 1.9, 1.8], 3.6, revisions[0]);
        expect(view).toMatchObject({ bestId: null, chosen: true, confirmed: 'did_not_hold', reached: false });
        expect(view.tries[0]).toMatchObject({ name: 'Today', outcome: 'not_confirmed' });
        expect(describeExperimentReason(view.tries[0]!, view)).toBe(t('experiments.notHeld', { first: '3.4', again: '3.6 s' }));
        expect(view.tries[0]?.readings.at(-1)).toEqual({ label: 'again', value: 3.6, values: [3.6] });
    });

    it('reopens the addressed result when two versions have the same revision', async () => {
        const view = await compare(speed, [3.4, 1.9, 1.8], 1.7, '', undefined, [revisions[0]!, revisions[1]!, revisions[1]!]);
        expect(view).toMatchObject({ bestId: 'compare-trials:2', confirmed: 'held', reached: true });
        expect(view.tries.find(({ id }) => id === view.bestId)).toMatchObject({ name: 'Rebuilt', value: 1.7 });
    });

    it.each([
        { target: 'a separate', options: { goodEnough: { ...speed, target: '1' } }, found: 1.8, again: 1.6 },
        // The start window writes good enough as one of the conditions too.
        { target: 'its own', options: {}, found: 2.8, again: 2.7 },
    ])('keeps a confirmed improvement that does not reach $target good-enough target', async ({ options, found, again }) => {
        const run = improve(options);
        await run.trial(samples(speed, found));
        run.loop({ kind: 'exhausted', rounds: 1 });
        await run.confirm(samples(speed, again));
        expect(run.view()).toMatchObject({ bestId: 'trials:0', confirmed: 'held', reached: false, end: 'tries' });
    });

    it('does not call it good enough when only the first of the two measurements was', async () => {
        const run = improve({ goodEnough: { ...speed, target: '1' } });
        await run.trial(samples(speed, 0.4));
        run.loop({ kind: 'stop_condition', arm: 0 });
        await run.confirm(samples(speed, 1.2));
        const view = run.view();
        expect(view).toMatchObject({ bestId: 'trials:0', confirmed: 'held', reached: false, end: 'fell_short', tries: [{ outcome: 'kept', value: 1.2 }] });
        expect(describeExperimentEnd(view.end!, view.measure)).toBe(t('experiments.notGoodEnough', { target: view.measure.formatTarget(1) }));
        expect(describeExperimentHeadline(view).sentence).toContain('1.2');
    });

    it('offers the confirmed number and its two readings when a kept version is measured before', async () => {
        const primary = { ...speed, unit: 'ms', target: '120', precision: 0 };
        const run = improve({ primary, repeats: 2, before: samples(primary, 150, 150) });
        await run.trial(samples(primary, 40, 40));
        await run.confirm(samples(primary, 99, 101));
        const projected = run.project();

        expect(projected.confirmation).toMatchObject({ status: 'held' });
        expect(readKeptExperimentVersion(projected)).toMatchObject({
            value: '100 ms',
            invocations: projected.confirmation!.readings.map(({ source }) => source.invocation),
        });
    });

    it('offers the second number of a version saved under the previous Keep rule', async () => {
        const run = await compareRun(speed, [3.4, 1.9, 1.8], 2.9, revisions[1]);
        const refused = run.project();
        expect(readKeptExperimentVersion(refused)).toBeUndefined();

        // Older persisted results could record a keep even when the confirmation failed.
        const chosen = refused.confirmation?.chosen;
        if (!chosen) throw new Error('Expected the addressed version selected before confirmation');
        await finish(run, { status: 'kept', revision: chosen.source.revision, invocation: chosen.source.invocation });
        const projected = run.project();
        expect(projected.keptVersion).toMatchObject({ status: 'kept', confirmationStatus: 'did_not_hold' });
        expect(readKeptExperimentVersion(projected)).toMatchObject({
            value: '2.9 s',
            invocations: projected.confirmation!.readings.map(({ source }) => source.invocation),
        });
    });

    it('tells the best one by its second number, and a later try by what that one was judged against', async () => {
        const run = improve();
        await run.trial(samples(speed, 1.2));
        await run.trial(samples(speed, 1.6));
        run.loop({ kind: 'exhausted', rounds: 2 });
        await run.confirm(samples(speed, 1.8));
        const view = run.view();
        expect(view.tries.map(({ outcome, value }) => [outcome, value])).toEqual([['kept', 1.8], ['worse', 1.6]]);
        expect(readExperimentTryBase(view, view.tries[1]!)).toBe(1.2);
        expect(view.tries[0]?.readings.slice(1).map(({ label, value }) => [label, value])).toEqual([['with', 1.2], ['again', 1.8]]);
    });

    it('keeps the previous try when the measured improvement no longer beats it', async () => {
        const primary = { ...speed, target: '3' };
        const run = improve({ primary });
        await run.trial(samples(primary, 2));
        await run.trial(samples(primary, 1.8));
        await run.trial(samples(primary, 2.8));
        await run.confirm(samples(primary, 2.4));
        const view = run.view();
        expect(view).toMatchObject({ bestId: 'trials:0', confirmed: 'did_not_hold', end: 'tries', reached: false });
        expect(view.tries[0]).toMatchObject({ outcome: 'kept', value: 2 });
        expect(view.tries[1]).toMatchObject({ outcome: 'not_confirmed', value: 2.4 });
        expect(writeExperimentKeepInputs(run.project(), view, view.bestId!, {}, 'Today'))
            .toMatchObject({ mode: 'compare', keepVersion: revisions[1], versions: [{ revision: revisions[0] }, { revision: revisions[1] }] });
    });

    it('keeps showing what was called good enough where the experiment goes on past it', async () => {
        const run = improve({ goodEnough: null });
        await run.trial(samples(speed, 1.8));
        expect(run.view('running')).toMatchObject({ measure: { target: 2 }, bestId: 'trials:0', reached: false, end: null });
        run.loop({ kind: 'exhausted', rounds: 1 });
        await run.confirm(samples(speed, 1.7));
        expect(run.view()).toMatchObject({ measure: { target: 2 }, confirmed: 'held', end: 'tries' });
    });

    it('uses Today as the baseline and shows the other improvement as unchosen', async () => {
        const view = await compare(speed, [3.4, 2.4, 1.8], 1.7);
        expect(view).toMatchObject({ title: 'Improve checkout', compared: true, before: { value: 3.4 }, bestId: 'compare-trials:2', confirmed: 'held' });
        expect(view.tries.map(({ name, outcome, value }) => [name, outcome, value])).toEqual([
            ['Tuned', 'worse', 2.4], ['Rebuilt', 'kept', 1.7],
        ]);
        expect(view.tries.map(({ reviewComparison }) => reviewComparison)).toEqual([
            { kind: 'revisionRange', baseOid: revisions[0], headOid: revisions[1] },
            { kind: 'revisionRange', baseOid: revisions[0], headOid: revisions[2] },
        ]);
        expect(view.tries[1]?.readings.at(-1)).toMatchObject({ label: 'again', values: [1.7] });
    });

    it('keeps Today when no version improves and supports larger-is-better', async () => {
        const equalOrSlower = await compare(speed, [3.4, 3.4, 4]);
        expect(equalOrSlower).toMatchObject({ bestId: null, end: 'nothing_better', confirmed: null });
        const throughput = { ...speed, id: 'throughput', name: 'Checkouts per second', measure: 'rate',
            comparator: 'gte', target: '10', unit: 'checkouts/s' } as const;
        const faster = await compare(throughput, [5, 6, 9]);
        expect(faster).toMatchObject({ bestId: null, reached: false, measure: { lowerIsBetter: false } });
        expect(faster.tries.at(-1)).toMatchObject({ name: 'Rebuilt', value: 9, outcome: 'worse', reason: `Not yet: ${faster.measure.formatTarget(10)}` });
        // It was better than today, and what was asked is more.
        expect(describeExperimentHeadline(faster).tally).toBe(t('experiments.compareTallyNotKept', { count: 2 }));
        expect(describeExperimentHeadline(equalOrSlower).tally).toBe(t('experiments.compareTally', { count: 2, best: null }));
        const qualifies = await compare(throughput, [5, 6, 11], 12);
        expect(qualifies).toMatchObject({ bestId: 'compare-trials:2', reached: true, confirmed: 'held' });
        expect(qualifies.tries.at(-1)).toMatchObject({ name: 'Rebuilt', value: 12, outcome: 'kept' });
    });

    it.each([
        ['printed a number and not its measurement', { reading: { kind: 'unavailable', reason: 'malformed_report' }, stdout: '\n400 ms per search\n', stderr: '' },
            { kind: 'unreadable', reason: 'malformed_report', wrote: '400 ms per search' }],
        ['failed', { reading: { kind: 'unavailable', reason: 'command_failed' }, stdout: 'start\n', stderr: 'at line 4\nNo such table\n' },
            { kind: 'unreadable', reason: 'command_failed', wrote: 'No such table' }],
        ['measured in another unit', { reading: { kind: 'value', measure: speed.measure, unit: 'ms', subject: speed.subject, period: { from: 100, to: 200 }, value: 3400, coverage: 'complete' }, stdout: '{}', stderr: '' },
            { kind: 'other', named: 'ms', asked: 's' }],
    ] as const)('says why today has no number when the command %s', async (_, { reading, stdout, stderr }, problem) => {
        const run = occurrence();
        run.skipOtherWay('compare');
        const rule = { phase: 'rule', ...recipe(speed, [card], 1), previous: undefined, boldness: 'careful', misses: 0, strikes: 3 } as const;
        run.row('baseline-rule', [], { input: json(rule), result: json(await run.execute(rule)) });
        run.row('baseline', [at('baseline-repeats', 0)], { result: { exitCode: 0, stdout, stderr }, reading: {
            source: { invocation: { runId: 'run', invocationRecordId: 'baseline', invocationAttempt: '0' }, revision: revisions[0]!, environment: 'bench', runner: 'runner' }, reading } });
        const { before, title, tries } = run.view();
        expect(title).toBe('Improve checkout');
        expect(tries).toEqual([]);
        expect(before.value).toBeNull();
        expect(JSON.parse(before.problem ?? 'null')).toEqual(problem);
    });

    it.each([
        { end: 'reached', state: 'succeeded', closing: { kind: 'stop_condition', arm: 0 }, values: [1.8] },
        { end: 'tries', state: 'succeeded', closing: { kind: 'exhausted', rounds: 2 }, values: [3.4, 3.8] },
        { end: 'time', state: 'succeeded', closing: { kind: 'time_limit', rounds: 1 }, values: [3.8] },
        { end: 'stuck', state: 'succeeded', closing: { kind: 'stop_condition', arm: 2 }, values: [3.4, 3.8, 3.6] },
        { end: 'stopped', state: 'cancelled', closing: undefined, values: [2.4] },
        { end: 'failed', state: 'failed', closing: undefined, values: [1.8] },
        { end: 'failed', state: 'interrupted', closing: undefined, values: [1.8] },
        { end: 'failed', state: 'outcome_uncertain', closing: { kind: 'stop_condition', arm: 0 }, values: [1.8] },
    ] as const)('shows the $end ending from the Run and loop', async ({ end, state, closing, values }) => {
        const run = improve();
        for (const value of values) await run.trial(samples(speed, value));
        if (closing) run.loop(closing);
        if (end === 'reached') {
            expect(run.view(state)).toMatchObject({ bestId: null, end: 'tries', reached: false });
            await run.confirm(samples(speed, 1.5));
        }
        expect(run.view(state).end).toBe(end);
    });

    it('says that the tries are over while the best one is measured again', async () => {
        const run = improve();
        await run.trial(samples(speed, 1.8));
        expect(run.view('running').triesOver).toBeUndefined();
        run.loop({ kind: 'stop_condition', arm: 0 });
        expect(run.view('running')).toMatchObject({ end: null, confirmed: null, triesOver: true, bestId: 'trials:0' });
    });

    it('shows no try as running once the experiment is over', async () => {
        const run = improve();
        const scope = run.frame(0, 'running');
        await run.admit(scope);
        run.row('build', scope, { blockKind: 'step', result: { idea: 'Try a cache', change: 'Cache rates', lesson: 'Profile' } });
        run.row('measure', [...scope, at('repeat-measure', 0)], {}, 'running');
        expect(run.view('running').current).toMatchObject({ name: 'Try a cache' });
        for (const state of ['cancelled', 'interrupted'] as const) {
            const over = run.view(state);
            expect(over.current, state).toBeNull();
            expect(over.tries.map(({ name, outcome }) => [name, outcome]), state).toEqual([['Try a cache', 'unmeasured']]);
        }
    });

    it('is done measuring once the only reading is there, although nobody judged it yet', async () => {
        const run = improve();
        const scope = run.frame(0, 'running');
        await run.admit(scope);
        run.row('build', scope, { blockKind: 'step', result: { idea: 'Try a cache', change: 'Cache rates', lesson: 'Profile' } });
        await run.measurements('measure', scope, revisions[1]!, samples(speed, 2.4), 'repeat-measure');
        expect(run.view('running').current).toMatchObject({ stage: 'checking', readingsDone: 1, readingsTotal: 1 });
    });

    it('keeps measuring the second of five readings until the evaluator opens', async () => {
        const run = improve({ repeats: 5, before: samples(speed, 3.4, 3.4, 3.4, 3.4, 3.4) });
        run.frame(0, 'waiting_for_capacity');
        expect(run.view('running')).toMatchObject({ end: null, current: { stage: 'queued', readingsDone: 0 } });

        const scope = run.frame(0, 'running');
        await run.admit(scope);
        run.row('build', scope, { blockKind: 'step' }, 'running');
        expect(run.view('running').current).toMatchObject({ stage: 'making', readingsDone: 0, readingsTotal: 5 });

        run.row('build', scope, { blockKind: 'step', result: { idea: 'Try a cache', change: 'Cache rates', lesson: 'Profile' } });
        await run.measurements('measure', scope, revisions[1]!, samples(speed, 2.4), 'repeat-measure');
        run.row('measure', [...scope, at('repeat-measure', 1)], {}, 'running');
        const measuring = run.view('running').current;
        expect(measuring).toMatchObject({ stage: 'measuring', readingsDone: 1, readingsTotal: 5 });

        await run.measurements('measure', scope, revisions[1]!, samples(speed, 2.4, 2.4, 2.4, 2.4), 'repeat-measure', 1);
        run.row('evaluate', scope, {}, 'running');
        expect(run.view('running').current).toMatchObject({ stage: 'checking', readingsDone: 5, readingsTotal: 5 });
    });

    it('judges a try by the number it began with, and shows the changed one from the next try on', async () => {
        const run = improve();
        await run.trial(samples(speed, 1.9));
        expect(run.view('running').measure.targetBefore).toBeUndefined();
        run.change({ goodEnough: { ...speed, target: '1.6' } });
        await run.trial(samples(speed, 1.8));
        const { measure } = run.view('running');
        expect(measure).toMatchObject({ target: 1.6, targetBefore: { value: 2, order: 1 } });
        expect([1, 2].map((order) => readExperimentTryMeasure(measure, order).target)).toEqual([2, 1.6]);
    });

    it.each([
        ['Checkout under 2 seconds', 'Checkout under 1.6 seconds'],
        ['Checkout 2.5 times as fast, for all 12 shops', 'Checkout 2.5 times as fast, for all 12 shops'],
    ])('names the changed number where "%s" names the one before', async (objective, title) => {
        const run = improve({ objective });
        await run.trial(samples(speed, 1.9));
        expect(run.view('running').title).toBe(objective);
        run.change({ goodEnough: { ...speed, target: '1.8' } });
        await run.trial(samples(speed, 1.85));
        run.change({ goodEnough: { ...speed, target: '1.6' } });
        await run.trial(samples(speed, 1.7));
        expect(run.view('running').title).toBe(title);
    });
});
