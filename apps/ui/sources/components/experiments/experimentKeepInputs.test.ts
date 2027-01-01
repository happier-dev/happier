import { describe, expect, it } from 'vitest';

import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { executeWorkflowExperimentV1, WorkflowExperimentInputV1Schema } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import type { WorkflowRevisionAddressedReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';

import type { ExperimentAttempt, ExperimentRun } from '@/sync/domains/workflows/experimentRun';

import type { ExperimentTry, ExperimentView } from './experimentView';
import { writeExperimentKeepInputs } from './experimentKeepInputs';

const speed = { kind: 'measure', id: 'speed', name: 'Product page', measure: 'p95', subject: 'product page', unit: 's', comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self' } as const;
const held = new Map<string, WorkflowRevisionAddressedReadingV1>();

const openHeld = (async ({ invocationRecordId }: Readonly<{ invocationRecordId: string }>) => ({
    row: { progress: {
        reading: held.get(invocationRecordId),
        execution: { kind: 'action', actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1,
            localInputId: invocationRecordId, actionRequestId: invocationRecordId, input: { command: original.measurement } },
    } },
})) as unknown as Parameters<typeof executeWorkflowExperimentV1>[1];

function readings(id: string, revision: string, ...values: readonly number[]): readonly WorkflowRevisionAddressedReadingV1[] {
    return values.map((value, index) => {
        const reading: WorkflowRevisionAddressedReadingV1 = {
            source: { invocation: { runId: 'first-run', invocationRecordId: `${id}-${index}`, invocationAttempt: '0' }, revision: revision.repeat(40), environment: 'bench', runner: 'runner' },
            reading: { kind: 'value', measure: speed.measure, subject: speed.subject, unit: speed.unit, period: { from: 100, to: 200 }, value, coverage: 'complete' },
        };
        held.set(reading.source.invocation.invocationRecordId, reading);
        return reading;
    });
}

const attempt = (index: number, own: readonly WorkflowRevisionAddressedReadingV1[]): ExperimentAttempt =>
    ({ scope: { blockId: 'trials', index }, state: 'completed', readings: own, conditions: [], usageCoverage: 'complete' });
const tried = (index: number, name: string, baseId: string | null): ExperimentTry =>
    ({ id: `trials:${index}`, order: index + 1, name, baseId, value: 1, outcome: 'kept', improved: true, readings: [] });

const first: ExperimentRun = {
    mode: 'improve', runId: 'first-run', machineId: 'first-machine', state: 'succeeded', keptVersion: { status: 'none' }, baselineReadings: readings('today', 'a', 3.4, 3.4),
    attempts: [attempt(0, readings('pictures', 'b', 2.8, 2.8)), attempt(1, readings('cache', 'c', 1.8, 1.8))],
};
const view = { tries: [tried(0, 'Smaller pictures', null), tried(1, 'Pages made in advance', 'trials:0')] } as unknown as ExperimentView;
const original: Readonly<Record<string, JsonValue>> = {
    objective: 'Get the product page under 2 seconds', conditions: [speed], goodEnough: speed, measurement: 'npm run bench', confirmation: '', confirmationReset: '',
    aimFor: '', repeats: 2, mode: 'keep_trying', maxTries: 12, maxElapsedMs: 3_600_000,
};

async function compareAgain(inputs: Readonly<Record<string, JsonValue>>) {
    const run = async (input: unknown) => StrictJsonValueSchema.parse(JSON.parse(JSON.stringify(await executeWorkflowExperimentV1(WorkflowExperimentInputV1Schema.parse(input),
        openHeld, async () => undefined)))) as Record<string, JsonValue>;
    const { objective, conditions, goodEnough, measurement, confirmation, confirmationReset, aimFor, repeats, versions, keepVersion } = inputs;
    const rule = await run({ phase: 'prepare_compare', objective, conditions, goodEnough, measurement, confirmation, confirmationReset, aimFor, repeats, versions });
    const compared = await run({ phase: 'evaluate_compared', conditions, repeats, versions: rule.versions, keepVersion });
    const selected = await run({ phase: 'select', compared, compareRule: rule });
    return { gaps: rule.gaps, selected, run };
}

describe('Keep it', () => {
    it('measures nothing but the version it keeps, and takes the one before it along', async () => {
        const inputs = writeExperimentKeepInputs(first, view, 'trials:1', original, 'Today')!;
        expect(inputs.versions).toMatchObject([{ name: 'Today' }, { name: 'Smaller pictures' }, { name: 'Pages made in advance' }]);
        const { gaps, selected } = await compareAgain(inputs);
        expect(gaps).toEqual([]);
        expect(selected.revision).toBe('c'.repeat(40));
    });

    it('keeps an earlier version although a later one was better', async () => {
        const { selected } = await compareAgain(writeExperimentKeepInputs(first, view, 'trials:0', original, 'Today')!);
        expect(selected.revision).toBe('b'.repeat(40));
    });

    it('names the version to keep, so a slower one is measured again too', async () => {
        const slower = { ...first, attempts: [attempt(0, readings('slower', 'd', 3.9, 3.9))] };
        const { selected } = await compareAgain(writeExperimentKeepInputs(slower, view, 'trials:0', original, 'Today')!);
        expect(selected.revision).toBe('d'.repeat(40));
    });

    it.each([
        { status: 'held', values: [1.8, 1.8], keep: 'kept' },
        { status: 'did_not_hold', values: [2.4, 2.4], keep: 'none' },
        { status: 'not_known', values: [], keep: 'none' },
    ])('only keeps the requested commit when the recheck holds ($status)', async ({ status, values, keep }) => {
        const { run, selected } = await compareAgain(writeExperimentKeepInputs(first, view, 'trials:1', original, 'Today')!);
        const measurements = readings('again', 'c', ...values).map(reading => ({ results: { 'confirm-measure-evidence': reading } }));
        const confirmation = await run({ phase: 'confirm', selection: selected.selection, measurements });

        expect(confirmation).toMatchObject({
            status,
            keptVersion: keep === 'kept' ? { status: keep, revision: 'c'.repeat(40) } : { status: keep },
            chosenReadings: first.attempts[1]!.readings,
            readings: measurements.map(row => row.results['confirm-measure-evidence']),
        });
    });

    it('takes along who answered what must stay, so nobody is asked again', () => {
        const opinion = { runId: 'first-run', invocationRecordId: 'checker', invocationAttempt: '0' };
        const answered: ExperimentAttempt = { ...attempt(0, readings('pictures', 'b', 2.8, 2.8)), conditions: [{ id: 'paying', address: opinion,
            result: { conditionId: 'paying', status: 'met', evidence: [{ kind: 'invocation', invocation: opinion }] } }] };
        const inputs = writeExperimentKeepInputs({ ...first, attempts: [answered] }, view, 'trials:0', original, 'Today')!;
        expect(inputs.versions).toMatchObject([{}, { invocations: [{ invocationRecordId: 'pictures-0' }, { invocationRecordId: 'pictures-1' }, opinion] }]);
    });

    it('names the earlier build with a versioned report when keeping it', () => {
        const earlier = first.attempts[0]!;
        const later = first.attempts[1]!;
        const address = { runId: first.runId, invocationRecordId: 'earlier-build', invocationAttempt: '2' };
        const laterAddress = { ...address, invocationRecordId: 'later-build' };
        const result = { report: { summary: 'Finished', deliverables: [
            { kind: 'artifact', artifactId: '3031dd55-f18f-50de-a9ba-23c9adc4ffdf', bodyVersion: 3 },
        ] } };
        const inputs = writeExperimentKeepInputs({
            ...first, attempts: [
                { ...earlier, build: { address, lifecycle: 'completed', result } },
                { ...later, build: { address: laterAddress, lifecycle: 'completed', result } },
            ],
        }, view, 'trials:0', original, 'Today')!;
        expect(inputs.versions).toMatchObject([
            { revision: 'a'.repeat(40) },
            { revision: 'b'.repeat(40), invocations: [...earlier.readings.map(reading => reading.source.invocation), address] },
        ]);
    });

    it('has nothing to keep without a commit it was measured on', () => {
        expect(writeExperimentKeepInputs({ ...first, attempts: [attempt(1, [])] }, view, 'trials:1', original, 'Today')).toBeNull();
    });
});
