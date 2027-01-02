import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { sessionComposerProjectionSections } from '@/sync/domains/plugins/ui/projectionSections';
import {
    buildDeferredDaemonProjectionSections,
    DaemonContributionRegistryProjectionDescribeResponseSchema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';

const describeProjectionMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/ops/machineContributionRegistryProjection', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops/machineContributionRegistryProjection')>();
    return {
        ...actual,
        machineContributionRegistryProjectionDescribe: describeProjectionMock,
    };
});

vi.mock('@/text/usePreferredLanguage', () => ({
    usePreferredLanguage: () => 'en',
}));

const { useDaemonMergedProjectionInputs } = await import('./useDaemonMergedProjectionInputs');
const { clearDaemonMergedProjectionCacheForTests } = await import('./loadDaemonMergedProjectionInputs');

const ACCOUNT_LIFETIME = {
    scope: { serverId: 'srv-a', accountId: 'acct-a' },
    isCurrent: () => true,
    onRetire: () => ({ dispose: () => {} }),
} as unknown as NonNullable<Parameters<typeof useDaemonMergedProjectionInputs>[0]['accountLifetime']>;

describe('useDaemonMergedProjectionInputs section widening stability (fff91e4304a regression)', () => {
    beforeEach(() => {
        clearDaemonMergedProjectionCacheForTests();
        describeProjectionMock.mockReset();
    });

    afterEach(async () => {
        await standardCleanup();
        clearDaemonMergedProjectionCacheForTests();
        vi.restoreAllMocks();
    });

    it('keeps phase ready and generation intact when opening/closing pickers widens or narrows deferred sections on the same machine, while still fencing real machine switches', async () => {
        const baseInventory = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
        const expandedInventory = createReadyMachineAgentInventoryFixture([
            { agentId: 'codex', title: 'Codex' },
            { agentId: 'claude', title: 'Claude' },
        ]);
        const fullResponse = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1,
            projection: { ...expandedInventory.projection, generation: 1 },
            projectionDigest: 'a'.repeat(64),
        });
        const deferred = buildDeferredDaemonProjectionSections(fullResponse);
        const narrowSections = sessionComposerProjectionSections('codex', {
            includeProviders: false,
            includeAllAgents: false,
        });
        const wideSections = sessionComposerProjectionSections('codex', {
            includeProviders: true,
            includeAllAgents: true,
        });
        const widenedGate = createDeferred<void>();
        let widenedCalls = 0;

        describeProjectionMock.mockImplementation(async (
            _machineId: string,
            opts?: Readonly<{ sections?: readonly string[] }>,
        ) => {
            const asksAllAgents = opts?.sections?.includes('agentsById') ?? true;
            if (asksAllAgents) {
                widenedCalls += 1;
                await widenedGate.promise;
                return {
                    supported: true as const,
                    projection: fullResponse.projection,
                    projectionDigest: fullResponse.projectionDigest,
                    deferredProjection: {
                        manifest: deferred.manifest,
                        loadedSections: wideSections,
                    },
                };
            }
            return {
                supported: true as const,
                projection: DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                    protocolVersion: 1,
                    projection: { ...baseInventory.projection, generation: 1 },
                }).projection,
                projectionDigest: fullResponse.projectionDigest,
                deferredProjection: {
                    manifest: deferred.manifest,
                    loadedSections: narrowSections,
                },
            };
        });

        const observed: Array<Readonly<{ phase: string; generation: number | null }>> = [];

        const hook = await renderHook(
            (props: Readonly<{ machineId: string; sections: readonly string[] }>) => {
                const state = useDaemonMergedProjectionInputs({
                    accountLifetime: ACCOUNT_LIFETIME,
                    machineId: props.machineId,
                    serverId: 'srv-a',
                    sections: props.sections,
                });
                observed.push({
                    phase: state.phase,
                    generation: state.inputs?.pluginProjectionV2?.generation ?? null,
                });
                return state;
            },
            { initialProps: { machineId: 'm-1', sections: narrowSections } },
        );

        await vi.waitFor(() => expect(hook.getCurrent().phase).toBe('ready'));
        expect(hook.getCurrent().inputs?.pluginProjectionV2?.generation).toBe(1);
        expect(hook.getCurrent().inputs?.pluginProjectionV2?.agentsById?.claude).toBeUndefined();

        // Opening the Agent/Model/Effort picker widens deferred sections while a send may be in flight.
        observed.length = 0;
        await act(async () => {
            await hook.rerender({ machineId: 'm-1', sections: wideSections });
        });

        // Must trigger the widened section fetch while NEVER dropping to loading or null generation.
        await vi.waitFor(() => expect(widenedCalls).toBe(1));
        expect(observed.every((snap) => snap.phase === 'ready' && snap.generation === 1)).toBe(true);

        widenedGate.resolve();
        await vi.waitFor(() => expect(hook.getCurrent().inputs?.pluginProjectionV2?.agentsById?.claude).toBeDefined());
        expect(observed.every((snap) => snap.phase === 'ready' && snap.generation === 1)).toBe(true);

        // Closing the picker narrows sections back: still stays ready.
        observed.length = 0;
        await act(async () => {
            await hook.rerender({ machineId: 'm-1', sections: narrowSections });
        });
        expect(observed.every((snap) => snap.phase === 'ready' && snap.generation === 1)).toBe(true);

        // Switching to a different machine IS a true target scope change and MUST fence to loading.
        observed.length = 0;
        await act(async () => {
            await hook.rerender({ machineId: 'm-2', sections: narrowSections });
        });
        expect(observed[0]?.phase).toBe('loading');
        expect(observed[0]?.generation).toBeNull();
    });
});
