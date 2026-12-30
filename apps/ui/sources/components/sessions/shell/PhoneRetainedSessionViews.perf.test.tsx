import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { Freeze } from 'react-freeze';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => [],
}));

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { PhoneRetainedSessionViews } from './PhoneRetainedSessionViews';
import { WorkspaceNavigationProvider } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { useSessionListRenderModels } from './useSessionListRenderModels';
import { storage } from '@/sync/domains/state/storageStore';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import * as sessionAgentCatalogIdentity from '@/agents/registry/useSessionAgentCatalogIdentity';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { machineAgentInventoryStore } from '@/agents/machineAgents/machineAgentInventoryStore';
import * as acpCatalogSnapshot from '@/sync/store/settings/acpCatalogSnapshot';

const routeMock = vi.hoisted(() => ({
    params: { id: 'session-1', serverId: 'home-a' } as Record<string, string>,
    pathname: '/session/session-1',
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return {
        ...createExpoRouterMock().module,
        useLocalSearchParams: () => routeMock.params,
        usePathname: () => routeMock.pathname,
    };
});

vi.mock('@/utils/navigation/useOptionalScreenIsFocused', async importOriginal => ({
    ...(await importOriginal<typeof import('@/utils/navigation/useOptionalScreenIsFocused')>()),
    useOptionalScreenIsFocused: () => true,
}));

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeRenderable(id: string, metadata: SessionListRenderableSession['metadata']): SessionListRenderableSession {
    return {
        id,
        seq: 0,
        createdAt: 0,
        updatedAt: 0,
        active: true,
        activeAt: 0,
        archivedAt: null,
        metadata,
        metadataVersion: 1,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        encryptionMode: 'plain',
    };
}

describe('Back-to-Home & retained session view performance contracts', () => {
    beforeAll(loadSyncSingletonForTests);

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        routeMock.params = { id: 'session-1', serverId: 'home-a' };
        routeMock.pathname = '/session/session-1';
    });

    it('RetainedPanelSurface avoids mounting dead Freeze/Suspense wrappers in activity and plain modes', async () => {
        let activityEffects = 0;
        function ActivityEffectProbe() {
            React.useEffect(() => {
                activityEffects += 1;
                return () => { activityEffects -= 1; };
            }, []);
            return React.createElement('ActivityChild');
        }
        const activityContent = <ActivityEffectProbe />;
        const activityTree = await renderScreen(
            <RetainedPanelSurface isActive hiddenMode="activity">
                {activityContent}
            </RetainedPanelSurface>,
        );
        try {
            expect(activityTree.tree.root.findAllByType(Freeze)).toHaveLength(0);
            expect(activityEffects).toBe(1);
            await activityTree.update(
                <RetainedPanelSurface isActive={false} hiddenMode="activity">
                    {activityContent}
                </RetainedPanelSurface>,
            );
            expect(activityTree.tree.root.findAllByType(Freeze)).toHaveLength(0);
            expect(activityEffects).toBe(0);
        } finally {
            await activityTree.unmount();
        }

        let plainEffects = 0;
        function PlainEffectProbe() {
            React.useEffect(() => {
                plainEffects += 1;
                return () => { plainEffects -= 1; };
            }, []);
            return React.createElement('PlainChild');
        }
        const plainContent = <PlainEffectProbe />;
        const plainTree = await renderScreen(
            <RetainedPanelSurface isActive>
                {plainContent}
            </RetainedPanelSurface>,
        );
        try {
            expect(plainTree.tree.root.findAllByType(Freeze)).toHaveLength(0);
            expect(plainEffects).toBe(1);
            await plainTree.update(
                <RetainedPanelSurface isActive={false}>
                    {plainContent}
                </RetainedPanelSurface>,
            );
            expect(plainTree.tree.root.findAllByType(Freeze)).toHaveLength(0);
            expect(plainEffects).toBe(1);
        } finally {
            await plainTree.unmount();
        }
    });

    it('PhoneRetainedSessionViews uses Activity mode to withdraw hidden session effects and mount zero Freeze wrappers', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://home-a', name: 'home-a' });
        const store = createStore(() => ({ tick: 0 }));
        const activeEffectsBySession = new Map<string, number>();
        const initializationsBySession = new Map<string, number>();
        const rendersBySession = new Map<string, number>();
        const { useDestinationParams } = await import('@/components/appShell/workspace/DestinationInstanceHost');

        function SessionProbe() {
            const { id = '' } = useDestinationParams<{ id?: string }>();
            const tick = useStore(store, s => s.tick);
            const [draft, setDraft] = React.useState(() => {
                initializationsBySession.set(id, (initializationsBySession.get(id) ?? 0) + 1);
                return `initial-${id}`;
            });
            React.useEffect(() => {
                activeEffectsBySession.set(id, (activeEffectsBySession.get(id) ?? 0) + 1);
                return () => {
                    activeEffectsBySession.set(id, (activeEffectsBySession.get(id) ?? 0) - 1);
                };
            }, [id]);
            rendersBySession.set(id, (rendersBySession.get(id) ?? 0) + 1);
            return React.createElement('SessionProbe', { id, tick, draft, setDraft });
        }

        const tab = (id: string, sessionId: string) => ({
            id,
            target: { kind: 'session' as const, params: { id: sessionId, serverId: 'home-a' } },
            pinned: false,
            preview: false,
        });
        const phoneWorkspace = {
            active: false,
            phone: { catalog: [], onTab: true, openHref: () => false, activateTab: () => {}, closeTab: () => {} },
            state: {
                v: 1 as const,
                tabs: { 'tab-1': tab('tab-1', 'session-1'), 'tab-2': tab('tab-2', 'session-2') },
                groups: { 'group:1': { id: 'group:1', tabIds: ['tab-1', 'tab-2'], activeTabId: 'tab-1', mru: ['tab-1', 'tab-2'] } },
                root: { id: 'group:1', kind: 'leaf' as const, leafKind: 'workspace-group' as const, payload: { groupId: 'group:1' } },
                focusedGroupId: 'group:1',
                maximizedGroupId: null,
                fallbackTitlesByTabId: {},
                tabPairs: [],
                recentlyClosed: [],
            },
            canGoBack: false, canGoForward: false, openHref: () => false,
            activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        };

        const body = <SessionProbe />;
        const renderFor = (sessionId: string) => (
            <InjectedAuthProvider credentials={null}>
                <WorkspaceNavigationProvider value={phoneWorkspace}>
                    <PhoneRetainedSessionViews address={{ serverId: 'home-a', sessionId }} body={body} />
                </WorkspaceNavigationProvider>
            </InjectedAuthProvider>
        );

        const screen = await renderScreen(renderFor('session-1'));
        try {
            expect(screen.tree.root.findAllByType(Freeze)).toHaveLength(0);
            expect(activeEffectsBySession.get('session-1')).toBe(1);
            await act(async () => {
                screen.findByType('SessionProbe').props.setDraft('unsent-message');
            });

            // Switch to session-2: session-1 stays retained in Activity hidden mode (0 active effects).
            routeMock.params = { id: 'session-2', serverId: 'home-a' };
            routeMock.pathname = '/session/session-2';
            await screen.update(renderFor('session-2'));
            expect(screen.tree.root.findAllByType(Freeze)).toHaveLength(0);
            expect(activeEffectsBySession.get('session-1')).toBe(0);
            expect(activeEffectsBySession.get('session-2')).toBe(1);

            // Store updates while hidden trigger 0 renders for hidden session-1.
            const hiddenRendersBefore = rendersBySession.get('session-1') ?? 0;
            await act(async () => {
                store.setState({ tick: 1 });
                store.setState({ tick: 2 });
            });
            expect(rendersBySession.get('session-1')).toBe(hiddenRendersBefore);

            // Switch back to session-1: preserved local draft state without re-initializing.
            routeMock.params = { id: 'session-1', serverId: 'home-a' };
            routeMock.pathname = '/session/session-1';
            await screen.update(renderFor('session-1'));
            const probe1 = screen.tree.root.findAllByType('SessionProbe').find(node => node.props.id === 'session-1');
            expect(probe1?.props.draft).toBe('unsent-message');
            expect(probe1?.props.tick).toBe(2);
            expect(initializationsBySession.get('session-1')).toBe(1);
            expect(activeEffectsBySession.get('session-1')).toBe(1);
            expect(activeEffectsBySession.get('session-2')).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('useSessionListRenderModels preserves rowFacts map identities across cover -> Back to Home focus cycles', async () => {
        const previousState = storage.getState();
        const base = createMachineFixture().metadata!;
        const machines = [
            createMachineFixture({
                id: 'e3b5c02b-0000-4000-8000-000000000001',
                active: true,
                metadata: { ...base, displayName: undefined, host: 'dev-box' },
            }),
            createMachineFixture({
                id: '18f6aa00-0000-4000-8000-000000000002',
                active: true,
                metadata: { ...base, displayName: undefined, host: 'dev-box' },
            }),
        ];
        const rows = machines.map((machine, index) => makeRenderable(`back-home-row-${index}`, {
            machineId: machine.id,
            host: 'dev-box',
            path: '/repo',
            name: `Row ${index}`,
        }));
        storage.setState({
            sessionListRowsByServerId: { 'back-home': Object.fromEntries(rows.map(row => [row.id, row])) },
            machineDisplayById: Object.fromEntries(machines.map(machine => [machine.id, machine])),
        });
        const listItems: SessionListIndexItem[] = machines.flatMap((machine, index) => [
            {
                type: 'header',
                headerKind: 'project',
                title: `/p${index}/Repo`,
                groupKey: `g${index}`,
                workspaceScopeHint: { serverId: 'back-home', machineId: machine.id, rootPath: `/p${index}/Repo` },
            },
            {
                type: 'session',
                serverId: 'back-home',
                sessionId: rows[index]!.id,
                groupKey: `g${index}`,
                groupKind: 'project',
            },
        ] as SessionListIndexItem[]);
        const paneState = {
            summary: { sessionsReady: true, sessionCount: 2 },
            visibleSessionListIndex: listItems,
            hasHiddenInactiveSessions: false,
            folderFeatureEnabledServerIds: [],
            showLoading: false,
            showEmptyState: false,
        };
        const emptyKeys: ReadonlySet<string> = new Set();
        const emptyRecord = {};
        const emptyArray: readonly never[] = [];
        const emptyPinned: ReadonlySet<string> = new Set();

        const hook = await renderHook(
            (props: Readonly<{ dataActive: boolean }>) => useSessionListRenderModels({
                paneState,
                collapsedGroupKeys: emptyRecord,
                workspaceLabels: emptyRecord,
                workspaceRefs: emptyArray,
                pinnedKeySet: emptyPinned,
                sessionTags: emptyRecord,
                selectedSessionId: null,
                showServerBadge: false,
                showPinnedServerBadge: false,
                rowSubscriptionKeys: props.dataActive ? null : emptyKeys,
                rowViewModelMode: 'deferred',
                clocksActive: props.dataActive,
            }),
            { initialProps: { dataActive: true } },
        );
        try {
            const beforeCover = hook.getCurrent();
            // Cover Home by opening a Session (dataActive: true -> false)
            await hook.rerender({ dataActive: false });
            const whileCovered = hook.getCurrent();
            // Return Back to Home (dataActive: false -> true)
            await hook.rerender({ dataActive: true });
            const afterBack = hook.getCurrent();

            expect(whileCovered.reachableSessionDisplayById).toBe(beforeCover.reachableSessionDisplayById);
            expect(whileCovered.reachableSessionDisplayByKey).toBe(beforeCover.reachableSessionDisplayByKey);
            expect(whileCovered.projectHeaderViewModelState).toBe(beforeCover.projectHeaderViewModelState);
            expect(afterBack.reachableSessionDisplayById).toBe(beforeCover.reachableSessionDisplayById);
            expect(afterBack.reachableSessionDisplayByKey).toBe(beforeCover.reachableSessionDisplayByKey);
            expect(afterBack.projectHeaderViewModelState).toBe(beforeCover.projectHeaderViewModelState);
        } finally {
            await hook.unmount();
            storage.setState(previousState);
        }
    });

    it('SessionAgentCatalogIdentityIcon skips ACP/inventory subscriptions for built-in agents and memoizes parent rerenders', async () => {
        const inventorySpy = vi.spyOn(machineAgentInventoryStore, 'subscribe');
        const acpSpy = vi.spyOn(acpCatalogSnapshot, 'subscribeAcpCatalogSnapshots');
        const identityHookSpy = vi.spyOn(sessionAgentCatalogIdentity, 'useSessionAgentCatalogIdentity');

        let triggerParent!: () => void;
        function Host() {
            const [, setTick] = React.useState(0);
            triggerParent = () => setTick(t => t + 1);
            return <SessionAgentCatalogIdentityIcon agentId="claude" machineId="machine-1" serverId={null} />;
        }

        const screen = await renderScreen(<Host />);
        try {
            expect(inventorySpy).toHaveBeenCalledTimes(0);
            expect(acpSpy).toHaveBeenCalledTimes(0);
            const rendersAfterMount = identityHookSpy.mock.calls.length;
            expect(rendersAfterMount).toBeGreaterThanOrEqual(1);
            await act(async () => {
                triggerParent();
            });
            await act(async () => {
                triggerParent();
            });
            // Memoized icon must bail out and not re-run when parent re-renders with identical props.
            expect(identityHookSpy.mock.calls.length).toBe(rendersAfterMount);
        } finally {
            await screen.unmount();
        }
    });
});
