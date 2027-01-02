import { executeWorkflowExperimentV1, workflowExperimentCandidateBlocks, WorkflowExperimentInputV1Schema, type WorkflowExperimentPicturesV1 } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import type { WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { createWorkflowInvocationIndexFixture } from './workflowRunFixtures';

const speed = { kind: 'measure', id: 'speed', name: 'Product page', measure: 'load', unit: 's', subject: 'page', comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self' } as const;
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const at = (blockId: string, index: number) => ({ kind: 'iteration' as const, blockId, index });

/**
 * The retained rows of an experiment that used both of its tries: 3.4 s, then 2.6 s, then 1.8 s, which didn't hold when
 * it was measured again. The experiment's own operation gives every rule, verdict and confirmation. `pictures`: what the
 * agent of each try delivered of the page before and with it; such a try is the one version of its round, `trials:<round × 3>`.
 */
export async function createFallenExperimentRows(runId: string, again: number | null = 2.4, pictures: readonly (WorkflowExperimentPicturesV1 | undefined)[] = []) {
    const rows: WorkflowInvocationBindingRowV1[] = [];
    const opened = (row: WorkflowInvocationBindingRowV1 | undefined) => row && { row, readRun: async () => { throw new Error('Nobody asked for this Run'); } };
    const execute = async (input: unknown) => json(await executeWorkflowExperimentV1(WorkflowExperimentInputV1Schema.parse(input),
        async (address) => opened(rows.find(({ index }) => index.id === address.invocationRecordId)),
        async (blockId) => opened([...rows].reverse().find(({ progress }) => progress.invocationPath.blockId === blockId)),
        async () => []) ?? null);
    const row = (blockId: string, scope: readonly object[], { input, ...progress }: Record<string, unknown>, lifecycle: WorkflowInvocationLifecycleV1 = 'completed') => {
        const id = `${blockId}-${rows.length}`;
        const index = createWorkflowInvocationIndexFixture({ id, runId, sequence: String(rows.length), lifecycle });
        rows.push({ index, progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId, scope }, attempt: index.attempt, logicalInvocationRecordId: id,
            ...(input === undefined ? {} : { execution: { kind: 'action', localInputId: id, actionId: 'workflow.experiment.evaluate', actionRequestId: id, input: json(input) } }), ...progress }) });
    };
    const measure = async (blockId: string, scope: readonly object[], repeats: string, revision: string, value: number) => {
        const reading = { source: { invocation: { runId, invocationRecordId: `${blockId}-${rows.length}`, invocationAttempt: '0' }, revision: revision.repeat(40), environment: 'shop', runner: 'shop' },
            reading: { kind: 'value', measure: speed.measure, subject: speed.subject, unit: speed.unit, period: { from: 100, to: 200 }, value, coverage: 'complete' } };
        row(blockId, [...scope, at(repeats, 0)], { reading });
        return [{ results: { [`${blockId === 'confirm-independent' ? 'confirm-measure' : blockId}-evidence`]: await execute({ phase: 'sample', reading1: reading }) } }];
    };
    const recipe = { objective: 'Product page under 2 seconds', conditions: [speed], goodEnough: speed, aimFor: '', measurement: 'measure', measurementFiles: ['measure'], confirmation: 'own-check', confirmationReset: '', repeats: 1 };
    for (const blockId of ['compare-rule', 'compare-trials', 'evaluate-compared']) row(blockId, [], {}, 'skipped');
    const baseline = await measure('baseline', [], 'baseline-repeats', 'a', 3.4);
    let carried: Record<string, unknown> = {};
    const trials: unknown[] = [];
    for (const [round, [idea, revision, value]] of ([['Send smaller pictures', 'b', 2.6], ['Load only this page', 'c', 1.8]] as const).entries()) {
        const scope = [at('trials', round)];
        const pair = pictures[round];
        row('trials', scope, { blockKind: 'loop', frame: { ownerBlockId: 'trials', source: { kind: 'iteration', index: String(round) } }, container: { kind: 'body', nextBlockOrdinal: '0' } });
        const input = { phase: 'rule', ...recipe, ...carried, boldness: 'careful', misses: 0, strikes: 3, round };
        const rule = await execute(input);
        row('what-counts-now', scope, { input, result: rule });
        const build = { idea, change: 'Less to load', lesson: 'Pictures were half of it', ...(pair ? { pictures: pair, report: { summary: idea, deliverables: [pair.before, pair.after].map(({ address }) => ({ kind: 'artifact', ...address, mime: 'image/png' })) } } : {}) };
        const { loop, settle } = workflowExperimentCandidateBlocks;
        const made = pair ? [...scope, at(loop, 0)] : scope;
        if (pair) row(loop, made, { blockKind: 'loop', frame: { ownerBlockId: loop, source: { kind: 'item', index: '0' } }, container: { kind: 'body', nextBlockOrdinal: '0' } });
        row('build', made, { blockKind: 'step', result: build });
        const measurements = await measure('measure', made, 'repeat-measure', revision, value);
        const settled = pair && await execute({ phase: 'settle_candidate', build, measurements });
        if (pair) row(settle, made, { result: settled });
        const evaluation = await execute({ phase: 'evaluate', rule, round, baseline, ...(pair ? { candidates: [{ status: 'completed', results: { [settle]: settled } }] } : { measurements, build }) });
        row('evaluate', scope, { result: evaluation });
        carried = { previous: { incumbent: evaluation.incumbent, recentLessons: evaluation.recentLessons, olderLessons: evaluation.olderLessons }, priorRule: rule };
        trials.push({ 'what-counts-now': rule, 'trial-work': { evaluate: evaluation } });
    }
    row('trials', [], { blockKind: 'loop', container: { kind: 'loop', mode: 'until', nextMemberIndex: '0', nextBodyBlockOrdinal: '0', closing: { code: 'loop_completed', outcome: { kind: 'exhausted', rounds: 2 } } } });
    const select = { phase: 'select', baseline, trials };
    const picked = await execute(select);
    row('select-for-confirmation', [], { input: select, result: picked });
    const confirmed = await execute({ phase: 'confirm', selection: picked.selection, measurements: again === null ? [] : await measure('confirm-independent', [], 'confirmation-repeats', 'c', again) });
    row('confirm', [], { result: confirmed });
    row('experiment-result', [], { result: await execute({ phase: 'finish', mode: 'any', keptVersion: confirmed.keptVersion }) });
    return rows.map((entry) => ({ ...entry, parentRevision: 4 }));
}
