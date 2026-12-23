import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { View } from 'react-native';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { getPreferredLanguage } from '@/text';
import { getMachineContributionRegistryProjectionRevision } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import {
    buildCacheKey,
    notifyDaemonMergedProjectionPublication,
    PROJECTION_CACHE,
    PROJECTION_SUMMARY_SUBSCRIPTIONS,
    publishProjectionSummaries,
} from '@/agents/backendCatalog/daemonMergedProjectionCache';
import { SessionListSurfaceDataActiveProvider } from './surface/sessionListSurfaceDataActive';
import {
    SessionListHeaderItemWithFacts,
    SessionListRowFactsProvider,
    SessionListRowOrderWithFacts,
    type SessionListRowFacts,
} from './sessionListRowFacts';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';

const headerRenderCounts = new Map<string, number>();
let headerMountCount = 0;
let headerUnmountCount = 0;

vi.mock('./sessionListHeaderItem', () => ({
    SessionListHeaderItem: React.memo((props: {
        item: { groupKey?: string };
        projectHeaderViewModel?: { displayTitle?: string };
    }) => {
        const key = props.item.groupKey ?? 'unknown';
        headerRenderCounts.set(key, (headerRenderCounts.get(key) ?? 0) + 1);
        React.useEffect(() => {
            headerMountCount += 1;
            return () => {
                headerUnmountCount += 1;
            };
        }, []);
        return React.createElement(View, {
            testID: `painted-header-${key}`,
            accessibilityLabel: props.projectHeaderViewModel?.displayTitle ?? key,
        });
    }),
}));

vi.mock('@/components/ui/lists/collection/useCollectionListExtensions', () => ({
    useCollectionListExtensions: () => ({ details: [] }),
}));

let iconRenderCount = 0;
let iconMountCount = 0;
let iconUnmountCount = 0;

vi.mock('@/agents/presentation/AgentCatalogIdentityIcon', () => ({
    AgentCatalogIdentityIcon: React.memo((props: { entry: { agentId: string }; current: boolean; testID?: string }) => {
        iconRenderCount += 1;
        React.useEffect(() => {
            iconMountCount += 1;
            return () => {
                iconUnmountCount += 1;
            };
        }, []);
        return React.createElement(View, {
            testID: props.testID ?? 'painted-agent-icon',
            accessibilityLabel: `${props.entry.agentId}:${props.current ? 'current' : 'stale'}`,
        });
    }),
}));

function makeVm(groupKey: string, title: string) {
    return {
        collapseKey: groupKey,
        legacyWorkspaceKey: groupKey,
        displayTitle: title,
        hasCustomLabel: false,
        scopeHint: null,
        seedSessionId: null,
        workspaceRefId: null,
    } as any;
}

function makeFacts(
    map: ReadonlyMap<string, any>,
    selectedSessionId: string | null = null,
): SessionListRowFacts {
    return {
        reachableSessionDisplayById: new Map(),
        reachableSessionDisplayByKey: new Map(),
        projectHeaderViewModelState: {
            projectHeaderViewModelByGroupKey: map,
            projectDisplayByKey: new Map(),
            groupProjectByGroupKey: new Map(),
        } as any,
        agentSwitchingByServerId: {},
        pinnedSessionKeys: new Set<string>(),
        nativeContextMenuRowId: null,
        draggedTreeRowId: null,
        webPointerDragActive: false,
        sessionTags: {},
        attentionStandingPolicy: { defaultStanding: false, overridesBySessionKey: {} },
        selection: { sessionId: selectedSessionId, serverId: 's1', unscopedSelectionIsUnique: true },
    };
}

describe('covered Session List zero-unmount freeze', () => {
    afterEach(() => {
        headerRenderCounts.clear();
        headerMountCount = 0;
        headerUnmountCount = 0;
        iconRenderCount = 0;
        iconMountCount = 0;
        iconUnmountCount = 0;
        PROJECTION_CACHE.clear();
        vi.restoreAllMocks();
        standardCleanup();
    });

    it('keeps covered Session List rows mounted and painted with 0 re-renders during background updates and syncs on focus return', async () => {
        const groupKeys = ['proj-1', 'proj-2'];
        const initialMap = new Map(groupKeys.map((key) => [key, makeVm(key, `${key}-v1`)]));
        const headerProps = {
            collapsedKeys: {},
            onOpenProject: () => {},
            onCreateSessionFromWorkspaceScope: () => {},
            onAddFolderToWorkspace: () => {},
            onRenameWorkspace: () => {},
            onResetWorkspaceName: () => {},
            onToggleCollapse: () => {},
        };
        const items = groupKeys.map((key) => ({
            type: 'header' as const,
            headerKind: 'project' as const,
            groupKey: key,
            title: key,
        }));

        const orderChildRender = vi.fn(() => React.createElement(View, { testID: 'painted-order-row' }));
        const OrderChild = React.memo(orderChildRender);
        const stableOrderChild = <OrderChild />;

        let setDataActiveRef!: (next: boolean) => void;
        let setFactsRef!: (next: SessionListRowFacts) => void;

        function Harness() {
            const [dataActive, setDataActive] = React.useState(true);
            const [facts, setFacts] = React.useState(() => makeFacts(initialMap, null));
            setDataActiveRef = setDataActive;
            setFactsRef = setFacts;
            return (
                <SessionListSurfaceDataActiveProvider dataActive={dataActive}>
                    <SessionListRowFactsProvider value={facts}>
                        {items.map((item) => (
                            <SessionListHeaderItemWithFacts key={item.groupKey} item={item as any} {...headerProps} />
                        ))}
                        <SessionListRowOrderWithFacts followed nextSessionId="sess-streaming" nextServerId="s1">
                            {stableOrderChild}
                        </SessionListRowOrderWithFacts>
                    </SessionListRowFactsProvider>
                </SessionListSurfaceDataActiveProvider>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            // Initial painted state while focused on Home
            expect(headerMountCount).toBe(2);
            expect(headerUnmountCount).toBe(0);
            expect(screen.findHostByTestId('painted-header-proj-1')?.props.accessibilityLabel).toBe('proj-1-v1');
            expect(screen.findHostByTestId('painted-order-row')).not.toBeNull();
            headerRenderCounts.clear();
            orderChildRender.mockClear();

            // Push a full-screen Session over Home: dataActive becomes false, list MUST remain mounted & painted!
            await act(async () => {
                setDataActiveRef(false);
            });
            expect(headerUnmountCount).toBe(0);
            expect(screen.findHostByTestId('painted-header-proj-1')?.props.accessibilityLabel).toBe('proj-1-v1');
            expect(screen.findHostByTestId('painted-order-row')).not.toBeNull();

            // Simulate 5 background updates during active streaming on another session
            for (let tick = 2; tick <= 6; tick += 1) {
                const nextMap = new Map(initialMap);
                nextMap.set('proj-1', makeVm('proj-1', `proj-1-v${tick}`));
                await act(async () => {
                    setFactsRef(makeFacts(nextMap, tick % 2 === 0 ? 'sess-streaming' : null));
                });
            }

            // ZERO unmounts, ZERO re-renders while covered, last-painted snapshot preserved for instant swipe-back!
            expect(headerUnmountCount).toBe(0);
            expect(headerMountCount).toBe(2);
            expect(headerRenderCounts.get('proj-1') ?? 0).toBe(0);
            expect(headerRenderCounts.get('proj-2') ?? 0).toBe(0);
            expect(orderChildRender).toHaveBeenCalledTimes(0);
            expect(screen.findHostByTestId('painted-header-proj-1')?.props.accessibilityLabel).toBe('proj-1-v1');

            // User swipes back to Home: dataActive becomes true -> ZERO remounts, changed row updates cleanly!
            await act(async () => {
                setDataActiveRef(true);
            });
            expect(headerUnmountCount).toBe(0);
            expect(headerMountCount).toBe(2);
            expect(screen.findHostByTestId('painted-header-proj-1')?.props.accessibilityLabel).toBe('proj-1-v6');
            expect(headerRenderCounts.get('proj-1')).toBe(1);
            expect(headerRenderCounts.get('proj-2') ?? 0).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps covered SessionAgentCatalogIdentityIcon mounted and painted with 0 live projection subscriptions and 0 re-renders while covered, then syncs on focus return', async () => {
        const machineId = 'machine-covered-freeze';
        const serverId = 'server-covered-freeze';
        const cacheKey = buildCacheKey(machineId, serverId);
        let setDataActiveRef!: (next: boolean) => void;

        function Harness() {
            const [dataActive, setDataActive] = React.useState(true);
            setDataActiveRef = setDataActive;
            return (
                <SessionListSurfaceDataActiveProvider dataActive={dataActive}>
                    <SessionAgentCatalogIdentityIcon
                        agentId="claude"
                        machineId={machineId}
                        serverId={serverId}
                        testID="painted-icon-claude"
                    />
                </SessionListSurfaceDataActiveProvider>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(iconMountCount).toBe(1);
            expect(iconUnmountCount).toBe(0);
            expect(PROJECTION_SUMMARY_SUBSCRIPTIONS.has(cacheKey)).toBe(true);
            expect(screen.findHostByTestId('painted-icon-claude')?.props.accessibilityLabel).toBe('claude:stale');
            iconRenderCount = 0;

            // Cover Home behind pushed Session: icon stays mounted & painted, live projection subscription withdrawn
            await act(async () => {
                setDataActiveRef(false);
            });
            expect(iconUnmountCount).toBe(0);
            expect(screen.findHostByTestId('painted-icon-claude')).not.toBeNull();
            expect(PROJECTION_SUMMARY_SUBSCRIPTIONS.has(cacheKey)).toBe(false);

            // Publish fresh projection cache entries while covered
            const revision = getMachineContributionRegistryProjectionRevision({ machineId, serverId });
            const fakeInputs = {
                mergedBackendProjectionById: {},
                mergedProviderProjectionById: {},
                pluginProjectionV2: { agentsById: {} },
            } as any;
            for (let tick = 1; tick <= 5; tick += 1) {
                await act(async () => {
                    PROJECTION_CACHE.set(cacheKey, {
                        kind: 'ready',
                        inputs: fakeInputs,
                        summaries: publishProjectionSummaries(fakeInputs),
                        fetchedAtMs: Date.now(),
                        projectionRevision: revision,
                        locale: getPreferredLanguage(),
                        sections: 'complete',
                        accountCurrentness: {
                            isCurrent: () => true,
                            onRetire: () => ({ dispose: () => {} }),
                        },
                        workflowActionCatalog: { current: null },
                        workflowEventCatalog: { current: null },
                    } as any);
                    notifyDaemonMergedProjectionPublication(cacheKey);
                });
            }

            // ZERO re-renders and ZERO unmounts while covered; last painted icon retained
            expect(iconRenderCount).toBe(0);
            expect(iconUnmountCount).toBe(0);
            expect(screen.findHostByTestId('painted-icon-claude')?.props.accessibilityLabel).toBe('claude:stale');

            // User swipes back to Home: re-subscribes and updates smoothly with 0 remounts
            await act(async () => {
                setDataActiveRef(true);
            });
            expect(iconMountCount).toBe(1);
            expect(iconUnmountCount).toBe(0);
            expect(PROJECTION_SUMMARY_SUBSCRIPTIONS.has(cacheKey)).toBe(true);
            expect(screen.findHostByTestId('painted-icon-claude')?.props.accessibilityLabel).toBe('claude:current');
            expect(iconRenderCount).toBe(1);
        } finally {
            await screen.unmount();
        }
    });
});
