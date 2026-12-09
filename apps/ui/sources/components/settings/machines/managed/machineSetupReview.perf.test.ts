import { describe, expect, it, vi } from 'vitest';
import {
    MachineSetupCombinedPlanResultV1Schema,
    MachineSetupPlanResultV1Schema,
} from '@happier-dev/protocol/machines/managed/actionsV1';

function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

let inFlight = 0;
let peakInFlight = 0;
let expectedTargetCount = 0;
let gates: Array<ReturnType<typeof createDeferred<void>>> = [];
let released = false;

vi.mock('@/sync/ops/machines/managedMachinePresetCustody', () => ({
    openManagedMachineSetupPlanSourcesV1: vi.fn(async (params: { plan: { sources: readonly unknown[] } }) => {
        const index = gates.findIndex((_gate, idx) => idx === inFlight);
        const gate = gates[index >= 0 ? index : 0];
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        if (inFlight >= expectedTargetCount && !released) {
            released = true;
            for (const pending of gates) pending.resolve();
        } else {
            setTimeout(() => gate?.resolve(), 10);
        }
        await gate?.promise;
        inFlight -= 1;
        return params.plan.sources.map((source) => ({
            kind: 'opened' as const,
            source,
        }));
    }),
}));

const { prepareMachineSetupSourcesApplyInput } = await import('./machineSetupReview');

describe('prepareMachineSetupSourcesApplyInput parallel script review & O(T) lookup cost contract (W34-K)', () => {
    it('opens script reviews concurrently across 10 combined targets and preserves deterministic order', async () => {
        const targetCount = 10;
        inFlight = 0;
        peakInFlight = 0;
        expectedTargetCount = targetCount;
        released = false;
        gates = Array.from({ length: targetCount }, () => createDeferred<void>());

        const sources = [{ kind: 'direct' as const, setup: { scripts: [{ body: 'echo ok' }] } }];
        const targets = Array.from({ length: targetCount }, (_, index) => ({
            homeId: 'home-1',
            machineId: `machine-${index}`,
            desiredRevision: index + 1,
            sources,
        }));

        const combinedTargets = targets.map((target) => ({
            homeId: target.homeId,
            machineId: target.machineId,
            plan: MachineSetupPlanResultV1Schema.parse({
                desiredRevision: target.desiredRevision,
                sources,
                exclusions: [],
                support: [],
                recipePlans: [],
                review: {
                    target: { homeId: target.homeId, machineId: target.machineId },
                    administratorRequired: null,
                    downtime: 'unknown',
                    steps: [{
                        planIndex: 0,
                        stepId: 'script:0',
                        label: { key: 'machinePresets.setup.scriptNumbered', fallback: 'Script {index}', params: { index: 1 } },
                    }],
                    presetUpdateEffects: { toolchain: false, scripts: [{ sourceIndex: 0, scriptIndex: 0 }] },
                },
            }),
        }));

        const combinedResult = MachineSetupCombinedPlanResultV1Schema.parse({
            targets: combinedTargets,
            review: {
                machineId: 'machine-0',
                machines: [{ machineId: 'machine-0', online: true }],
            },
        });

        const prepared = await prepareMachineSetupSourcesApplyInput({
            executeAction: (async () => ({ ok: true as const, result: combinedResult })) as never,
            context: { surface: 'ui', serverId: 'home-1', expectedAccountId: 'acct-1' },
            homeId: 'home-1',
            machineId: 'machine-0',
            combined: true,
            targets,
            isCurrent: () => true,
        });

        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;
        expect(prepared.input.targets.map((entry) => entry.machineId)).toEqual(
            targets.map((entry) => entry.machineId),
        );
        expect(prepared.facts.map((entry) => entry.machineId)).toEqual(
            targets.map((entry) => entry.machineId),
        );
        expect(prepared.sourcePresentations?.map((entry) => entry.machineId)).toEqual(
            targets.map((entry) => entry.machineId),
        );

        // Cost contract: all 10 target script reviews run in parallel (peak 10 vs serial peak 1).
        expect(peakInFlight).toBe(targetCount);
    });
});
