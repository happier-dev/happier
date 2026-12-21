import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationDefinitionListItemSchema, AutomationV3RunListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';
import type { AutomationDefinition, AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';
import { storage } from '@/sync/domains/state/storageStore';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import { resetWorkflowLibraryReadsForTests } from '@/components/workflows/library/workflowLibraryReads';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const server = vi.hoisted(() => ({
    automations: [] as AutomationDefinition[],
    runs: [] as AutomationDefinitionRun[],
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('@/hooks/server/useFeatureDecision', () => ({
    useFeatureDecision: () => ({ state: 'enabled' }),
}));
vi.mock('@/sync/domains/state/storageStore', async () => {
    const { create } = await import('zustand');
    const { createAutomationsDomain } = await import('@/sync/store/domains/automations');
    const { createWorkflowRunsDomain } = await import('@/sync/store/domains/workflowRuns');
    const { scopeStorageSubscriptions } = await import('@/sync/domains/state/scopedStorage');
    type DomainArgs = Parameters<typeof createAutomationsDomain>[0];
    type ScopedStoreApi = Parameters<typeof scopeStorageSubscriptions>[0];
    const store = scopeStorageSubscriptions(create<Record<string, unknown>>()((set, get) => {
        const args = { set, get } as unknown as DomainArgs;
        return {
            isDataReady: true,
            localSettings: { uiItemDensity: 'cozy' },
            workflowRunsById: {},
            workflowRunListWindows: {},
            workflowRunInvocationsByRunId: {},
            ...createWorkflowRunsDomain(args as never),
            ...createAutomationsDomain(args),
        };
    }) as unknown as ScopedStoreApi);
    return { storage: store, getStorage: () => store, useStorage: store };
});

let lifetime: ServerAccountScopeLifetime;
vi.mock('@/sync/domains/state/storage', async () => {
    const ReactModule = await import('react');
    const { storage: store } = await import('@/sync/domains/state/storageStore');
    const { resolveWorkflowRunRows } = await import('@/sync/store/domains/workflowRuns');
    const { useShallow } = await import('zustand/react/shallow');
    const { createStorageModuleStub, createUseLocalSettingMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useLocalSetting: createUseLocalSettingMock({ values: { uiItemDensity: 'cozy' } }),
        storage: store,
        useActiveServerAccountScopeLifetime: (active?: boolean) => (active === false ? null : lifetime),
        useWorkflowRunRows: (ids: readonly string[], scope: ServerAccountScopeLifetime['scope']) =>
            store(useShallow((state) => resolveWorkflowRunRows(state.workflowRunsById, ids, scope))),
        useAutomations: () => {
            const byId = (store as unknown as (selector: (state: { automations: Record<string, AutomationDefinition> }) => unknown) => Record<string, AutomationDefinition>)(
                (state) => state.automations,
            );
            return ReactModule.useMemo(() => Object.values(byId), [byId]);
        },
    });
});
vi.mock('@/sync/sync', async () => {
    const { storage: store } = await import('@/sync/domains/state/storageStore');
    return {
        sync: {
            ensureAutomationsRead: async () => {
                store.getState().applyAutomations(server.automations, null);
            },
            refreshAutomations: async () => {
                store.getState().applyAutomations(server.automations, null);
            },
            readLatestAutomationRuns: async (_lifetime: ServerAccountScopeLifetime, limit: number) =>
                ({ runs: server.runs.slice(0, limit), nextCursor: server.runs.length > limit ? 'next' : null }),
        },
    };
});

const { AutomationsLatestRunsSection } = await import('./AutomationsLatestRunsSection');

function makeAutomation(id: string, name: string, updatedAt = 1_700_000_000_000): AutomationDefinition {
    return createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
        id,
        name,
        description: null,
        enabled: true,
        triggers: [],
        targetType: 'newSession',
        existingSessionId: null,
        templateVersion: 1,
        lastRunAt: updatedAt,
        createdAt: updatedAt,
        updatedAt,
        assignments: [],
    }));
}

function makeRun(id: string, automationId: string, createdAt: number, revision = 1): AutomationDefinitionRun {
    return AutomationV3RunListItemSchema.parse({
        id,
        automationId,
        revision,
        triggerId: null,
        triggerRetired: false,
        state: 'succeeded',
        cause: { kind: 'manual', invokedAt: createdAt },
        dueAt: createdAt,
        claimedAt: null,
        startedAt: null,
        finishedAt: createdAt + 1_000,
        claimedByMachineId: null,
        leaseExpiresAt: null,
        attempt: 0,
        errorCode: null,
        producedSessionId: null,
        executionDispatchState: null,
        executionAttempt: 0,
        replyHandoffState: 'none',
        replyHandoffAttempt: 0,
        replyHandoffDueAt: null,
        createdAt,
        updatedAt: createdAt + 1_000,
    });
}

function installAutomationsPathDeliverySpy() {
    let deliveries = 0;
    let activeWholeAutomationsMapSubs = 0;
    const origSubscribePaths = storageSubscriptions.subscribeStoragePaths;
    vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        const watchesAutomations = paths.some((path) => path.length >= 2 && path[0] === 'state' && path[1] === 'automations');
        const watchesWholeAutomationsMap = paths.some((path) => path.length === 2 && path[0] === 'state' && path[1] === 'automations');
        if (watchesWholeAutomationsMap) {
            activeWholeAutomationsMapSubs += 1;
        }
        const dispose = origSubscribePaths(paths, (event) => {
            if (watchesAutomations && event.kind === 'state') {
                deliveries += 1;
            }
            listener(event);
        });
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            if (watchesWholeAutomationsMap) {
                activeWholeAutomationsMapSubs -= 1;
            }
            dispose();
        };
    });
    return {
        get deliveries() {
            return deliveries;
        },
        get activeWholeMapSubs() {
            return activeWholeAutomationsMapSubs;
        },
        resetDeliveries() {
            deliveries = 0;
        },
    };
}

describe('AutomationsLatestRunsSection scoped storage subscription cost contracts (mounted React.Profiler + 4 controls)', () => {
    beforeEach(() => {
        resetWorkflowLibraryReadsForTests();
        const retireListeners = new Set<() => void>();
        lifetime = {
            scope: { serverId: 'srv-home-1', accountId: 'acc-home-1' },
            isCurrent: () => true,
            onRetire: (listener) => {
                retireListeners.add(listener);
                return { dispose: () => { retireListeners.delete(listener); } };
            },
        } as unknown as ServerAccountScopeLifetime;
        server.automations = [
            makeAutomation('auto-visible', 'Visible Workflow'),
            makeAutomation('auto-second', 'Second Workflow'),
            ...Array.from({ length: 20 }, (_, i) => makeAutomation(`auto-other-${i}`, `Other ${i}`)),
        ];
        server.runs = [makeRun('run-1', 'auto-visible', 1_700_000_000_000, 1)];
        storage.setState({ isDataReady: true });
        storage.getState().applyAutomations(server.automations, null);
    });

    afterEach(async () => {
        await standardCleanup();
        vi.restoreAllMocks();
    });

    it('scopes useVisibleAutomationDefinitions to visible IDs and EMPTY_STORAGE_SCOPE when hidden with 0 unrelated deliveries/commits and 4 controls', async () => {
        const spy = installAutomationsPathDeliverySpy();
        let commits = 0;

        const renderHost = (presented: boolean) => (
            <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
                <React.Profiler id="home-automations-latest-runs" onRender={() => { commits += 1; }}>
                    <AutomationsLatestRunsSection />
                </React.Profiler>
            </PluginSurfaceFocusEligibilityProvider>
        );

        const screen = await renderScreen(renderHost(true));
        try {
            await flushHookEffects({ cycles: 4 });
            expect(screen.findByTestId('home-automations.run.run-1')).toBeTruthy();
            expect(screen.getTextContent()).toContain('Visible Workflow');
            // With visible run IDs present, subscription must be key-scoped (never whole-map ['state', 'automations']).
            expect(spy.activeWholeMapSubs).toBe(0);

            spy.resetDeliveries();
            commits = 0;

            // 1. Unrelated automation updates (15 updates across other catalog IDs) -> 0 deliveries & 0 commits.
            for (let i = 0; i < 15; i += 1) {
                await act(async () => {
                    storage.getState().applyAutomations([
                        server.automations[0]!,
                        server.automations[1]!,
                        ...server.automations.slice(2).map((item, idx) => (
                            idx === i ? makeAutomation(item.id, `Other ${idx} v${i + 2}`, 1_700_000_010_000 + i) : item
                        )),
                    ], null);
                });
            }
            expect(spy.deliveries).toBe(0);
            expect(commits).toBe(0);
            expect(screen.getTextContent()).toContain('Visible Workflow');

            const upsertAutomationInStoreAndServer = (definition: AutomationDefinition) => {
                const idx = server.automations.findIndex((item) => item.id === definition.id);
                if (idx >= 0) {
                    server.automations[idx] = definition;
                } else {
                    server.automations.push(definition);
                }
                storage.getState().upsertAutomation(definition);
            };

            // 2. Positive control: visible automation rename delivers & commits immediately.
            await act(async () => {
                upsertAutomationInStoreAndServer(
                    makeAutomation('auto-visible', 'Visible Workflow Renamed', 1_700_000_099_000),
                );
            });
            expect(spy.deliveries).toBeGreaterThan(0);
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Visible Workflow Renamed');

            // 3. Hidden presentation & visible-ID scope switch: 0 deliveries while hidden or on retired automation IDs.
            await screen.update(renderHost(false));
            await flushHookEffects({ cycles: 2 });
            expect(spy.activeWholeMapSubs).toBe(0);

            spy.resetDeliveries();
            commits = 0;
            for (let i = 0; i < 8; i += 1) {
                await act(async () => {
                    upsertAutomationInStoreAndServer(
                        makeAutomation('auto-visible', `Hidden Rename ${i}`, 1_700_000_200_000 + i),
                    );
                    upsertAutomationInStoreAndServer(
                        makeAutomation('auto-other-0', `Hidden Other ${i}`, 1_700_000_210_000 + i),
                    );
                });
            }
            expect(spy.deliveries).toBe(0);
            expect(commits).toBe(0);

            // Re-present -> catches up immediately to latest visible automation name.
            await screen.update(renderHost(true));
            await flushHookEffects({ cycles: 2 });
            expect(screen.getTextContent()).toContain('Hidden Rename 7');

            // Switch visible run from auto-visible -> auto-second.
            server.runs = [makeRun('run-2', 'auto-second', 1_700_000_500_000, 2)];
            await act(async () => {
                publishHomeAccountChange(lifetime.scope.serverId, ['automation:auto-second'], { changeKinds: ['automation'] });
            });
            await flushHookEffects({ cycles: 4 });
            expect(screen.findByTestId('home-automations.run.run-2')).toBeTruthy();
            expect(screen.getTextContent()).toContain('Second Workflow');
            expect(spy.activeWholeMapSubs).toBe(0);

            spy.resetDeliveries();
            commits = 0;
            for (let i = 0; i < 5; i += 1) {
                await act(async () => {
                    upsertAutomationInStoreAndServer(
                        makeAutomation('auto-visible', `Retired Visible ${i}`, 1_700_000_600_000 + i),
                    );
                });
            }
            expect(spy.deliveries).toBe(0);
            expect(commits).toBe(0);

            await act(async () => {
                upsertAutomationInStoreAndServer(
                    makeAutomation('auto-second', 'Second Workflow Renamed', 1_700_000_700_000),
                );
            });
            expect(spy.deliveries).toBeGreaterThan(0);
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Second Workflow Renamed');

            // 4. Removal & re-seed recovery: clearing runs + automations enters empty state; re-seed recovers & stays scoped.
            server.runs = [];
            server.automations = [];
            await act(async () => {
                publishHomeAccountChange(lifetime.scope.serverId, ['automation:auto-second'], { changeKinds: ['automation'] });
                storage.getState().applyAutomations([], null);
            });
            await flushHookEffects({ cycles: 4 });
            expect(screen.findByTestId('home-automations.empty')).toBeTruthy();
            expect(screen.findByTestId('home-automations.empty-action')).toBeTruthy();

            const recovered = makeAutomation('auto-recovered', 'Recovered Workflow', 1_700_000_800_000);
            const recoveredOther = makeAutomation('auto-recovered-other', 'Recovered Other', 1_700_000_800_000);
            server.automations = [recovered, recoveredOther];
            server.runs = [makeRun('run-3', 'auto-recovered', 1_700_000_900_000, 3)];
            commits = 0;
            await act(async () => {
                storage.getState().applyAutomations(server.automations, null);
                publishHomeAccountChange(lifetime.scope.serverId, ['automation:auto-recovered'], { changeKinds: ['automation'] });
            });
            await flushHookEffects({ cycles: 4 });
            expect(commits).toBeGreaterThan(0);
            expect(screen.findByTestId('home-automations.run.run-3')).toBeTruthy();
            expect(screen.getTextContent()).toContain('Recovered Workflow');
            expect(spy.activeWholeMapSubs).toBe(0);

            spy.resetDeliveries();
            commits = 0;
            for (let i = 0; i < 5; i += 1) {
                await act(async () => {
                    storage.getState().upsertAutomation(
                        makeAutomation('auto-recovered-other', `Recovered Other ${i}`, 1_700_000_950_000 + i),
                    );
                });
            }
            expect(spy.deliveries).toBe(0);
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
