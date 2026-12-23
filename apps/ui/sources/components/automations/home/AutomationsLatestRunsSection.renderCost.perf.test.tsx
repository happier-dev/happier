import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationDefinitionListItemSchema, AutomationV3RunListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';
import type { AutomationDefinition, AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { resetWorkflowLibraryReadsForTests } from '@/components/workflows/library/workflowLibraryReads';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const server = vi.hoisted(() => ({
    automations: [] as AutomationDefinition[],
    runs: [] as AutomationDefinitionRun[],
    widgetFrameRenders: 0,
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
vi.mock('@/components/widgets/frame/WidgetFrame', async (importOriginal) => {
    const ReactModule = await import('react');
    const actual = await importOriginal<typeof import('@/components/widgets/frame/WidgetFrame')>();
    return {
        ...actual,
        WidgetFrame: (props: React.ComponentProps<typeof actual.WidgetFrame>) => {
            server.widgetFrameRenders += 1;
            return ReactModule.createElement(actual.WidgetFrame, props);
        },
    };
});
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

function makeRun(id: string, automationId: string, createdAt: number): AutomationDefinitionRun {
    return AutomationV3RunListItemSchema.parse({
        id,
        automationId,
        revision: 1,
        triggerId: null,
        triggerRetired: false,
        state: 'succeeded',
        cause: { kind: 'manual', invokedAt: createdAt },
        dueAt: createdAt,
        claimedAt: null,
        startedAt: null,
        finishedAt: createdAt + 1000,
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
        updatedAt: createdAt + 1000,
    });
}

describe('AutomationsLatestRunsSection render cost contract', () => {
    beforeEach(() => {
        resetWorkflowLibraryReadsForTests();
        server.widgetFrameRenders = 0;
        const retireListeners = new Set<() => void>();
        lifetime = {
            scope: { serverId: 'srv-1', accountId: 'acc-1' },
            isCurrent: () => true,
            onRetire: (listener) => {
                retireListeners.add(listener);
                return { dispose: () => { retireListeners.delete(listener); } };
            },
        } as unknown as ServerAccountScopeLifetime;
        server.automations = [
            makeAutomation('auto-visible', 'Visible Workflow'),
            ...Array.from({ length: 20 }, (_, i) => makeAutomation(`auto-other-${i}`, `Other ${i}`)),
        ];
        server.runs = [makeRun('run-1', 'auto-visible', 1_700_000_000_000)];
        storage.getState().applyAutomations(server.automations, null);
    });

    afterEach(() => {
        standardCleanup();
    });

    it('incurs 0 re-renders on unrelated automation updates while presented and 0 re-renders on any automation updates while hidden', async () => {
        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active presentationActive>
                <AutomationsLatestRunsSection />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        await flushHookEffects({ cycles: 4 });

        const baselineRenders = server.widgetFrameRenders;
        expect(baselineRenders).toBeGreaterThan(0);

        // 1. Mutate 15 unrelated automations while presented: must cause 0 re-renders.
        for (let i = 0; i < 15; i += 1) {
            await act(async () => {
                storage.getState().applyAutomations([
                    server.automations[0]!,
                    ...server.automations.slice(1).map((a, idx) => (
                        idx === i ? makeAutomation(a.id, `Other ${idx} v${i + 2}`, 1_700_000_010_000 + i) : a
                    )),
                ], null);
            });
        }
        expect(server.widgetFrameRenders).toBe(baselineRenders);

        // 2. Real change to the visible automation name DOES update the widget.
        await act(async () => {
            storage.getState().applyAutomations([
                makeAutomation('auto-visible', 'Visible Workflow Renamed', 1_700_000_099_000),
                ...server.automations.slice(1),
            ], null);
        });
        expect(server.widgetFrameRenders).toBeGreaterThan(baselineRenders);

        // 3. Hide the retained Home widget: mutations even to the visible automation must cause 0 re-renders while hidden.
        await screen.update(
            <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={false}>
                <AutomationsLatestRunsSection />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        await flushHookEffects({ cycles: 2 });
        const hiddenBaseline = server.widgetFrameRenders;

        for (let i = 0; i < 10; i += 1) {
            await act(async () => {
                storage.getState().applyAutomations([
                    makeAutomation('auto-visible', `Hidden Update ${i}`, 1_700_000_200_000 + i),
                    ...server.automations.slice(1),
                ], null);
            });
        }
        expect(server.widgetFrameRenders).toBe(hiddenBaseline);
    });
});
