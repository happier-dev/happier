import { describe, expect, it, vi } from 'vitest';

import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createStablePluginEventsBroker } from './invocation/services/events';
import { activatePluginRuntimeRegistry } from './lifecycle/manager';
import { resolveAgentCompositionThroughRuntimeRegistry } from './hooks/execution/dispatchAgentTurnHooks';
import type { PluginRuntimeOccurrenceId } from './runtimeSlots';

describe('W27-G Daemon Plugin Runtime Core performance contracts', () => {
    it('routes plugin and host events via O(matching) indexes without scanning unrelated subscriptions', async () => {
        const broker = createStablePluginEventsBroker();
        const disposables: Array<{ dispose(): unknown }> = [];
        let unrelatedPluginCurrentChecks = 0;
        let unrelatedHostCurrentChecks = 0;

        try {
            for (let i = 0; i < 200; i += 1) {
                const pluginId = `acme.other-${i % 40}`;
                disposables.push(broker.subscribe({
                    ref: { pluginId, localId: `ev-${i}` },
                    identity: {
                        pluginId,
                        pluginVersion: '1.0.0',
                        contributionId: `sub-${i}`,
                        contributionQualifiedId: `${pluginId}/events/sub-${i}`,
                        occurrenceId: `occ-${i}`,
                        correlationId: `corr-${i}`,
                        surface: 'cli',
                    },
                    isCurrent: () => {
                        unrelatedPluginCurrentChecks += 1;
                        return true;
                    },
                    listener: () => {},
                }));
            }

            const deliveredOrder: string[] = [];
            disposables.push(broker.subscribe({
                ref: { pluginId: 'acme.hot', localId: 'tick' },
                identity: {
                    pluginId: 'acme.hot',
                    pluginVersion: '1.0.0',
                    contributionId: 'sub-b',
                    contributionQualifiedId: 'acme.hot/events/sub-b',
                    occurrenceId: 'occ-hot-b',
                    correlationId: 'corr-hot-b',
                    surface: 'cli',
                },
                priority: 10,
                orderKey: 'b',
                isCurrent: () => true,
                listener: (event) => {
                    deliveredOrder.push(`b:${event.sequence}`);
                },
            }));
            disposables.push(broker.subscribe({
                ref: { pluginId: 'acme.hot', localId: 'tick' },
                identity: {
                    pluginId: 'acme.hot',
                    pluginVersion: '1.0.0',
                    contributionId: 'sub-a',
                    contributionQualifiedId: 'acme.hot/events/sub-a',
                    occurrenceId: 'occ-hot-a',
                    correlationId: 'corr-hot-a',
                    surface: 'cli',
                },
                priority: 1,
                orderKey: 'a',
                isCurrent: () => true,
                listener: (event) => {
                    deliveredOrder.push(`a:${event.sequence}`);
                },
            }));

            for (let i = 0; i < 50; i += 1) {
                await broker.emit({
                    event: { ref: { pluginId: 'acme.hot', localId: 'tick' }, payload: { i } },
                    identity: {
                        pluginId: 'acme.hot',
                        pluginVersion: '1.0.0',
                        contributionId: 'pub',
                        contributionQualifiedId: 'acme.hot/events/pub',
                        occurrenceId: 'occ-pub',
                        correlationId: 'corr-pub',
                        surface: 'cli',
                    },
                });
            }

            await vi.waitFor(() => expect(deliveredOrder).toHaveLength(100));
            expect(deliveredOrder[0]).toBe('a:1');
            expect(deliveredOrder[1]).toBe('b:1');
            // BEFORE: 200 * 50 = 10,000 unrelated checks; AFTER: 0.
            expect(unrelatedPluginCurrentChecks).toBe(0);

            for (let i = 0; i < 100; i += 1) {
                disposables.push(broker.subscribeHost({
                    target: { eventId: '@happier/automation/run-state-changed', scope: { kind: 'account' } },
                    isCurrent: () => {
                        unrelatedHostCurrentChecks += 1;
                        return true;
                    },
                    listener: () => {},
                }));
            }

            const matchedHostEvents: string[] = [];
            disposables.push(broker.subscribeHost({
                target: { eventId: '@happier/runtime/turn-complete', scope: { kind: 'session', sessionId: 'sess-1' } },
                isCurrent: () => true,
                listener: (event) => {
                    matchedHostEvents.push(event.eventId);
                },
            }));

            for (let i = 0; i < 40; i += 1) {
                broker.publishHostEvent({
                    sequence: i + 1,
                    emittedAtMs: i + 100,
                    kind: 'turn-complete',
                    sessionId: 'sess-1',
                    turnId: `turn-${i}`,
                });
            }

            await vi.waitFor(() => expect(matchedHostEvents).toHaveLength(40));
            // BEFORE: 100 * 40 = 4,000 unrelated host checks; AFTER: 0.
            expect(unrelatedHostCurrentChecks).toBe(0);
        } finally {
            await Promise.all(disposables.map((d) => d.dispose()));
        }
    });

    it('keeps activatedPluginIds identity-stable and resolves retained component occurrences in O(1)', async () => {
        const emptyContributes = createResolvedContributionRegistry({});
        const retainedRegistries = [];
        for (let i = 0; i < 25; i += 1) {
            const pluginId = `acme.retained-${i}`;
            const child = await activatePluginRuntimeRegistry({
                contributes: emptyContributes,
                generation: 1,
                occurrenceIdsByPluginId: new Map([[pluginId, `occ-${i}` as PluginRuntimeOccurrenceId]]),
            });
            retainedRegistries.push(child);
        }

        const occurrenceProbes = retainedRegistries.map((child) => vi.spyOn(child, 'readPluginOccurrenceId'));

        const composite = await activatePluginRuntimeRegistry({
            contributes: emptyContributes,
            generation: 2,
            retainedRegistries,
        });

        try {
            const firstSet = composite.activatedPluginIds;
            const secondSet = composite.activatedPluginIds;
            const firstFailed = composite.failedActivationPluginIds;
            const secondFailed = composite.failedActivationPluginIds;
            const firstFacts = composite.targetActivationFacts;
            const secondFacts = composite.targetActivationFacts;

            // BEFORE: every getter access allocates a brand new Set / frozen array.
            expect(secondSet).toBe(firstSet);
            expect(secondFailed).toBe(firstFailed);
            expect(secondFacts).toBe(firstFacts);

            for (const spy of occurrenceProbes) spy.mockClear();

            for (let i = 0; i < 40; i += 1) {
                expect(composite.readPluginOccurrenceId('acme.retained-24')).toBe('occ-24');
            }

            // BEFORE: probes registries 0..23 on every call (24 * 40 = 960 wasted probes).
            const wastedProbes = occurrenceProbes.slice(0, 24).reduce((sum, spy) => sum + spy.mock.calls.length, 0);
            expect(wastedProbes).toBe(0);
            expect(occurrenceProbes[24]!.mock.calls.length).toBe(40);
        } finally {
            await composite.dispose();
            await Promise.all(retainedRegistries.map((r) => r.dispose()));
        }
    });

    it('skips full tool-catalog and prompt-contribution scans when agent composition selects zero tools', async () => {
        let actionsGetterReads = 0;
        const contributes = {
            get actions() {
                actionsGetterReads += 1;
                return [];
            },
        };
        const runtimeRegistry = {
            hookHandlersByHookId: new Map(),
            contributes,
            targetActionInvocations: {
                listActions: () => [],
            },
            resolvePromptAssetBlocks: async () => [],
            readPluginOccurrenceId: () => null,
        } as unknown as Parameters<typeof resolveAgentCompositionThroughRuntimeRegistry>[0];

        const resolution = await resolveAgentCompositionThroughRuntimeRegistry(runtimeRegistry, {
            sessionId: 'sess-w27g',
            agentId: 'claude',
            runtimeFamily: 'hostSession',
        });

        expect(resolution.selectedTools).toEqual([]);
        expect(resolution.selectedToolBindings).toEqual([]);
        expect(resolution.toolPromptContributions).toEqual([]);
        // BEFORE: reads contributes.actions twice (projectExecutablePluginToolCatalog + resolvePluginToolPromptContributionsThroughRuntimeRegistry).
        expect(actionsGetterReads).toBe(0);
    });
});
