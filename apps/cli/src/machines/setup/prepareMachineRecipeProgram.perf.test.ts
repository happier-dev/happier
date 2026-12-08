import { describe, expect, it } from 'vitest';
import { getMachineSetupDesiredV1 } from '@happier-dev/protocol';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { MachineRecipeV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { MachineSetupBackend } from '@happier-dev/cli-common/machineSetup';
import { prepareMachineRecipeProgramV1, prepareMachineSetupInOrder } from './prepareMachineRecipeProgram';
import { prepareMachineSetupPlanV1 } from './prepareMachineSetupPlan';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe('machine setup recipe & plan pass 3 cost contracts', () => {
    it('prepareMachineSetupInOrder uses a sliding window >= 4 for overlap-eligible items while keeping input order and serial barriers', async () => {
        const items = [
            { id: 0, overlap: true, ms: 40 },
            { id: 1, overlap: true, ms: 10 },
            { id: 2, overlap: true, ms: 10 },
            { id: 3, overlap: true, ms: 10 },
            { id: 4, overlap: true, ms: 10 },
            { id: 5, overlap: true, ms: 10 },
            { id: 6, overlap: false, ms: 15 },
            { id: 7, overlap: true, ms: 10 },
            { id: 8, overlap: true, ms: 10 },
        ];
        let inFlight = 0;
        let peakOverlap = 0;
        let inFlightDuringSerial = 0;
        const results: number[] = [];

        for await (const value of prepareMachineSetupInOrder(
            items,
            async item => {
                inFlight += 1;
                if (item.overlap) peakOverlap = Math.max(peakOverlap, inFlight);
                else inFlightDuringSerial = Math.max(inFlightDuringSerial, inFlight);
                try {
                    await delay(item.ms);
                    return item.id;
                } finally {
                    inFlight -= 1;
                }
            },
            { canOverlap: item => item.overlap },
        )) {
            results.push(value);
        }

        expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
        expect(peakOverlap).toBeGreaterThanOrEqual(4);
        expect(inFlightDuringSerial).toBe(1);
    });

    it('prepareMachineRecipeProgramV1 observes guaranteed first when-checks concurrently instead of serially', async () => {
        const checks = Array.from({ length: 6 }, (_, i) => ({
            id: `check-${i}`,
            kind: 'command' as const,
            executable: 'probe',
            args: [`${i}`],
            check: { executable: 'probe', args: [`${i}`], unsatisfiedExitCodes: [1] },
        }));
        const steps = Array.from({ length: 6 }, (_, i) => ({
            id: `step-${i}`,
            kind: 'command' as const,
            executable: 'apply',
            args: [`${i}`],
            check: { executable: 'check-step', args: [`${i}`], unsatisfiedExitCodes: [1] },
            when: [{ checkId: `check-${i}`, status: ['drifted' as const] }],
        }));
        const recipe = MachineRecipeV1Schema.parse({
            id: 'parallel-checks',
            revision: '1',
            title: 'Parallel checks',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            checks,
            steps,
        });

        let checkInFlight = 0;
        let peakCheckConcurrency = 0;
        const backend: Pick<MachineSetupBackend, 'observe' | 'readTargetFacts'> = {
            async observe(step) {
                if (step.id.startsWith('check-')) {
                    checkInFlight += 1;
                    peakCheckConcurrency = Math.max(peakCheckConcurrency, checkInFlight);
                    try {
                        await delay(20);
                        return { stepId: step.id, status: 'drifted', facts: {} };
                    } finally {
                        checkInFlight -= 1;
                    }
                }
                return { stepId: step.id, status: 'satisfied', facts: {} };
            },
        };

        const plan = await prepareMachineRecipeProgramV1({
            machineId: 'machine-1',
            desiredRevision: 1,
            recipe,
            program: 'steps',
            inputs: {},
            backend,
        });
        expect(plan?.steps).toHaveLength(6);
        expect(plan?.checks).toHaveLength(6);
        expect(peakCheckConcurrency).toBeGreaterThanOrEqual(4);
    });

    it('prepareMachineSetupPlanV1 overlaps executable recipes, candidate checks, and removal probes concurrently', async () => {
        const pluginId = 'com.example.perf-plan';
        const makeRecipe = (id: string, commandName: string) => MachineRecipeV1Schema.parse({
            id,
            revision: '1',
            title: id,
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            steps: [{
                id: `${id}-step`,
                kind: 'command',
                executable: commandName,
                args: ['apply'],
                check: { executable: commandName, args: ['check'], unsatisfiedExitCodes: [1] },
            }],
            removeSteps: [{
                id: `${id}-remove`,
                kind: 'command',
                executable: commandName,
                args: ['remove'],
                check: { executable: commandName, args: ['check-remove'], unsatisfiedExitCodes: [1] },
            }],
        });

        const execRecipe = makeRecipe('exec-r', 'probe-exec');
        const candRecipe = makeRecipe('cand-r', 'probe-cand');
        const remRecipe = makeRecipe('rem-r', 'probe-rem');
        const remItem = {
            kind: 'setupRecipe' as const,
            selection: { ref: { pluginId, recipeId: 'rem-r', revision: '1' }, inputs: {} },
        };
        const remItemKey = createCanonicalJsonSigningInput(remItem);

        const current = await getMachineSetupDesiredV1({
            read: async () => ({
                status: 'ready',
                metadataVersion: 1,
                metadata: {
                    setup: {
                        version: 1,
                        revision: 1,
                        sources: [
                            {
                                kind: 'accountPreset',
                                presetId: 'tools',
                                presetRevision: 1,
                                contentEncryptionMode: 'plain',
                                setup: { items: [remItem] },
                            },
                            { kind: 'direct', setup: {} },
                        ],
                        exclusions: [],
                        sourceFacts: {
                            'account:tools': { firstPresence: { [remItemKey]: 'absent' } },
                        },
                    },
                },
            }),
            compareAndSwap: async () => { throw new Error('Planning cannot mutate'); },
        });

        let inFlight = 0;
        let peak = 0;
        const result = await prepareMachineSetupPlanV1({
            current,
            input: {
                homeId: 'home-1',
                machineId: 'machine-1',
                mode: 'effects',
                sources: [{
                    kind: 'direct',
                    setup: {
                        items: [{
                            kind: 'setupRecipe',
                            selection: { ref: { pluginId, recipeId: 'exec-r', revision: '1' }, inputs: {} },
                        }],
                    },
                }],
                candidateCheckRecipes: [
                    { ref: { pluginId, recipeId: 'cand-r', revision: '1' }, inputs: {} },
                ],
            },
            readRecipes: async () => [execRecipe, candRecipe, remRecipe].map(definition => ({
                id: `${pluginId}/${definition.id}`,
                pluginId,
                pluginVersion: '1.0.0',
                definition,
            })),
            runNative: async () => {
                inFlight += 1;
                peak = Math.max(peak, inFlight);
                try {
                    await delay(25);
                    return { code: 0, stdout: '', stderr: '' };
                } finally {
                    inFlight -= 1;
                }
            },
        });

        expect('ok' in result).toBe(false);
        // All 3 waves (executable + candidate check + removal) should overlap concurrently (old code: 1 at a time across waves).
        expect(peak).toBeGreaterThanOrEqual(3);
    });
});
