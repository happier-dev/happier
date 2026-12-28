import * as React from 'react';
import type { View as NativeView, ViewProps } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { DiscussionModelParticipantLaunchV1Schema } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

import { createMachineFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { WorkspaceNavigationProvider } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { AppShellPluginUiProjectionValueProvider, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { clearDiscussionRepositoryRegistryForTests } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { createDiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { storage } from '@/sync/domains/state/storageStore';

const viewCounters = vi.hoisted(() => new Map<string, ReturnType<typeof createRenderCommitCounter>>());
const route = vi.hoisted(() => ({ push: vi.fn(), pathname: '/discussions', params: {} as Record<string, string | string[]> }));
const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
const credentials = vi.hoisted(() => ({ serverId: '', accountId: 'discussions-perf-account' }));
const discussionApi = vi.hoisted(() => ({ list: vi.fn(), archive: vi.fn(), restore: vi.fn() }));
let restoreAppliedHome: (() => void) | undefined;

vi.mock('react-native', async () => {
    const React = await import('react');
    const { createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit/performance/counts');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeWebMock({ useWindowDimensions: () => viewport });
    const View = React.forwardRef<NativeView, ViewProps>((props, ref) => {
        const id = props.testID ?? '';
        const counter = React.useMemo(() => {
            const next = createRenderCommitCounter();
            if (id === 'discussions-column-unavailable' || id === 'session-discussion-activity-list') {
                viewCounters.set(id, next);
            }
            return next;
        }, [id]);
        useRenderCommitCounter(counter);
        return React.createElement(native.View, { ...props, ref });
    });
    return { ...native, View };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: route.push }, pathname: () => route.pathname, params: () => route.params }).module;
});
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    return createTokenStorageModuleMock({
        importOriginal,
        tokenStorage: {
            getCredentialsForServerUrl: async (_url, options) => options?.serverId === credentials.serverId ? {
                token: `header.${Buffer.from(JSON.stringify({ sub: credentials.accountId })).toString('base64')}.signature`,
                secret: 'test-secret',
            } : null,
        },
    });
});
vi.mock('@/sync/api/discussions/discussionActions', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/api/discussions/discussionActions')>()),
    createDiscussionClient: () => ({
        list: discussionApi.list,
        get: vi.fn(),
        read: vi.fn(),
        create: vi.fn(),
        post: vi.fn(),
        rename: vi.fn(),
        archive: discussionApi.archive,
        restore: discussionApi.restore,
        readState: vi.fn(),
        participants: vi.fn(),
    }),
}));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { DiscussionsColumn } = await import('./DiscussionsColumn');
const { DiscussionsList } = await import('./DiscussionsList');
const { useOpenDiscussion } = await import('./useOpenDiscussion');
const { useDiscussionWorkflowProject } = await import('./useDiscussionWorkflowProject');
const { useDiscussionParticipantManagement } = await import('./useDiscussionParticipantManagement');

const DISCUSSIONS_CATALOG: readonly CompactAppDestination[] = [
    {
        kind: 'builtin',
        id: 'discussions',
        title: 'Discussions',
        icon: 'chat-circle',
        order: 0,
        placement: { kind: 'rail', region: 'app' },
        activation: 'navigate',
        routePath: '/discussions',
        currentRoutePatterns: ['/discussions/[...rest]'],
        availability: 'available',
    },
];

const STABLE_WORKSPACE_OPS = {
    openHref: () => true,
    activateTab: () => {},
    closeTab: () => {},
    closeTabs: () => {},
    dispatch: () => {},
    navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
    registerBackStep: () => () => {},
    back: () => {},
    forward: () => {},
};

function createWorkspaceValue(kind: string, params: Record<string, string>) {
    return {
        active: true,
        catalog: DISCUSSIONS_CATALOG,
        state: createWorkspaceState({ id: 'tab-1', target: { kind, params }, pinned: false, preview: true }),
        canGoBack: false,
        canGoForward: false,
        ...STABLE_WORKSPACE_OPS,
    };
}

function createTestAccountLifetime(
    serverId: string,
    accountId: string,
    isCurrent: () => boolean = () => true,
): ServerAccountScopeLifetime {
    return {
        scope: { serverId, accountId },
        isCurrent,
        onRetire: () => ({ dispose: () => {} }),
    };
}

const initialStorage = storage.getState();

describe('Discussions subscription and route locality cost contracts', () => {
    beforeEach(() => {
        route.push.mockClear();
        route.pathname = '/discussions';
        route.params = {};
        viewport.width = 1440;
        credentials.serverId = '';
        viewCounters.clear();
        discussionApi.list.mockReset();
        discussionApi.list.mockResolvedValue({
            kind: 'succeeded',
            value: { v: 1, serverId: '', discussions: [], nextCursor: null, hasArchived: false, incomplete: false },
        });
    });

    afterEach(async () => {
        await standardCleanup();
        restoreAppliedHome?.();
        restoreAppliedHome = undefined;
        clearDiscussionRepositoryRegistryForTests();
        resetServerFeaturesClientForTests();
        storage.setState(initialStorage, true);
        vi.restoreAllMocks();
    });

    it('keeps DiscussionsColumn at 0 re-renders on unrelated focused-route param updates and recovers across serverId switches', async () => {
        const column = <DiscussionsColumn surface="plane" />;
        const renderShell = (params: Record<string, string>) => (
            <WorkspaceNavigationProvider value={createWorkspaceValue('discussions', params)}>
                {column}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderShell({
            workspacePathname: '/discussions/disc-1',
            serverId: 'srv-a',
            discussionId: 'disc-1',
            messageId: 'msg-0',
        }));
        const counter = viewCounters.get('discussions-column-unavailable');
        expect(counter).toBeDefined();
        counter!.reset();

        const routeChanges: Record<string, string>[] = [
            { workspacePathname: '/discussions/disc-2', serverId: 'srv-a', discussionId: 'disc-2', messageId: 'msg-1' },
            { workspacePathname: '/discussions/disc-2', serverId: 'srv-a', discussionId: 'disc-2', messageId: 'msg-2' },
            { workspacePathname: '/discussions/disc-3', serverId: 'srv-a', discussionId: 'disc-3', q: 'search' },
            { workspacePathname: '/discussions/disc-4', serverId: 'srv-a', discussionId: 'disc-4', view: 'compact' },
        ];
        for (const params of routeChanges) {
            await screen.update(renderShell(params));
        }

        expect(counter!.read().renders).toBe(0);

        // Positive control + scope switch recovery: changing serverId re-renders and returning restores srv-a cleanly.
        await screen.update(renderShell({
            workspacePathname: '/discussions/disc-4',
            serverId: 'srv-b',
            discussionId: 'disc-4',
        }));
        const rendersAfterSwitch = counter!.read().renders;
        expect(rendersAfterSwitch).toBeGreaterThanOrEqual(1);

        await screen.update(renderShell({
            workspacePathname: '/discussions/disc-5',
            serverId: 'srv-a',
            discussionId: 'disc-5',
        }));
        expect(counter!.read().renders).toBeGreaterThan(rendersAfterSwitch);
    });

    it('keeps useOpenDiscussion at 0 re-renders on unrelated focused-route param/path updates, updates on active discussion changes, and recovers across Home scope switches', async () => {
        let columnRenders = 0;
        let seenColumnKey: string | null = null;
        let paneRenders = 0;
        const address = { serverId: 'srv-a' };
        const anchor = { kind: 'session' as const, sessionId: 'sess-1' };

        function ColumnReader() {
            columnRenders += 1;
            seenColumnKey = useOpenDiscussion({ address }).activeDiscussionKey;
            return null;
        }
        function SessionPaneReader() {
            paneRenders += 1;
            useOpenDiscussion({ address, anchor, paneScopeId: 'session:srv-a:sess-1' });
            return null;
        }

        const readers = (
            <AppPaneProvider>
                <ColumnReader />
                <SessionPaneReader />
            </AppPaneProvider>
        );
        const renderShell = (kind: string, params: Record<string, string>) => (
            <WorkspaceNavigationProvider value={createWorkspaceValue(kind, params)}>
                {readers}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderShell('discussions', {
            workspacePathname: '/discussions/disc-1',
            serverId: 'srv-a',
            discussionId: 'disc-1',
            messageId: 'msg-0',
        }));
        expect(seenColumnKey).toBe('disc-1');

        const columnBeforeMessageUpdates = columnRenders;
        const paneBeforeRouteUpdates = paneRenders;

        // 4 messageId updates on the same discussion must not re-render either reader.
        for (const messageId of ['msg-1', 'msg-2', 'msg-3', 'msg-4']) {
            await screen.update(renderShell('discussions', {
                workspacePathname: '/discussions/disc-1',
                serverId: 'srv-a',
                discussionId: 'disc-1',
                messageId,
            }));
        }
        expect(columnRenders - columnBeforeMessageUpdates).toBe(0);
        expect(paneRenders - paneBeforeRouteUpdates).toBe(0);

        // Positive control: switching to disc-2 updates the column reader once, never the session pane reader.
        await screen.update(renderShell('discussions', {
            workspacePathname: '/discussions/disc-2',
            serverId: 'srv-a',
            discussionId: 'disc-2',
        }));
        expect(seenColumnKey).toBe('disc-2');
        expect(columnRenders - columnBeforeMessageUpdates).toBe(1);
        expect(paneRenders - paneBeforeRouteUpdates).toBe(0);

        // Scope switch recovery: navigating to a discussion on another Home clears activeDiscussionKey, returning restores it.
        await screen.update(renderShell('discussions', {
            workspacePathname: '/discussions/disc-foreign',
            serverId: 'srv-other',
            discussionId: 'disc-foreign',
        }));
        expect(seenColumnKey).toBeNull();
        await screen.update(renderShell('discussions', {
            workspacePathname: '/discussions/disc-2',
            serverId: 'srv-a',
            discussionId: 'disc-2',
        }));
        expect(seenColumnKey).toBe('disc-2');

        // Switching across unrelated non-discussion routes keeps column activeDiscussionKey === null at 0 extra renders.
        await screen.update(renderShell('session', { id: 'sess-1', serverId: 'srv-a' }));
        expect(seenColumnKey).toBeNull();
        const columnAfterNull = columnRenders;
        for (const id of ['sess-2', 'sess-3', 'sess-4']) {
            await screen.update(renderShell('session', { id, serverId: 'srv-a' }));
        }
        expect(columnRenders - columnAfterNull).toBe(0);
        expect(paneRenders - paneBeforeRouteUpdates).toBe(0);
    });

    it('keeps useDiscussionWorkflowProject and useDiscussionParticipantManagement at 0 re-renders on machine heartbeats, updates on renames, and recovers across scope/account switches', async () => {
        const serverId = 'srv-discussions-machines';
        const accountId = 'acct-discussions-machines';
        const scope = { serverId, accountId };
        const accountLifetime = createTestAccountLifetime(serverId, accountId);

        const initialMachine = createMachineFixture({
            id: 'model-machine',
            seq: 1,
            active: true,
            activeAt: Date.now(),
            updatedAt: Date.now(),
            metadataVersion: 1,
            daemonStateVersion: 1,
            metadata: {
                ...createMachineFixture().metadata!,
                displayName: 'Studio Alpha',
                host: 'studio.local',
                homeDir: '/Users/dev',
            },
            daemonState: {
                status: 'running',
                contributionRegistryProjectionRevision: 1,
            },
        });
        storage.setState((state) => ({
            ...state,
            profileScope: scope,
        }));
        storage.getState().applyMachines([initialMachine], true, { sourceServerId: serverId, sourceAccountId: accountId });

        let workflowRenders = 0;
        const workflowHook = await renderHook(
            (props: Readonly<{ lifetime: ServerAccountScopeLifetime }>) => {
                workflowRenders += 1;
                return useDiscussionWorkflowProject(props.lifetime, true);
            },
            { initialProps: { lifetime: accountLifetime } },
        );
        expect(workflowHook.getCurrent().machineName).toBe('Studio Alpha');

        const launch = DiscussionModelParticipantLaunchV1Schema.parse({
            executionTarget: { serverId, machineId: 'model-machine' },
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            configuration: {
                mode: { value: null, updatedAtMs: 1 },
                model: { value: 'gpt-6-luna', updatedAtMs: 1 },
                permissionIntent: { value: 'read-only', updatedAtMs: 1 },
                options: {},
            },
        });
        const rosterResponse = DiscussionParticipantsListResponseV1Schema.parse({
            discussionId: 'disc-model',
            ownerAccountId: accountId,
            access: 'owner',
            grants: [],
            participants: [{
                participant: { kind: 'model', participantSlotId: 'slot-1' },
                launch,
                sessionId: null,
                answerPolicy: 'when_addressed',
                createdAt: 1,
            }],
        });
        const client = createDiscussionClient({ scope, availability: 'available' });
        vi.spyOn(client, 'participants').mockResolvedValue({ kind: 'succeeded', value: rosterResponse });
        const repository = createDiscussionRepository({ scope, address: { serverId }, client });

        let participantRenders = 0;
        const participantHook = await renderHook(() => {
            participantRenders += 1;
            return useDiscussionParticipantManagement({
                repository,
                discussionId: 'disc-model',
                accountLifetime,
                summary: null,
                enabled: true,
            });
        });
        await act(async () => {
            await participantHook.getCurrent().ensureRoster();
        });
        expect(participantHook.getCurrent().modelParticipants[0]?.display.machineLabel).toBe('Studio Alpha');

        const workflowBefore = workflowRenders;
        const participantBefore = participantRenders;

        // Publish 6 machine heartbeats + daemon resource telemetry updates (with stable contributionRegistryProjectionRevision).
        for (let i = 1; i <= 6; i += 1) {
            await act(async () => {
                const current = storage.getState().machineRecordsByServerId[serverId]!['model-machine']!;
                storage.getState().applyMachines([{
                    ...current,
                    seq: current.seq + 1,
                    activeAt: current.activeAt + 1_000,
                    updatedAt: current.updatedAt + 1_000,
                    daemonStateVersion: current.daemonStateVersion + 1,
                    daemonState: {
                        status: 'running',
                        contributionRegistryProjectionRevision: 1,
                        resources: { cpuPercent: 10 + i },
                    },
                }], false, { sourceServerId: serverId, sourceAccountId: accountId });
            });
        }

        expect(workflowRenders - workflowBefore).toBe(0);
        expect(participantRenders - participantBefore).toBe(0);

        // Positive control: renaming displayName updates both consumers.
        await act(async () => {
            const current = storage.getState().machineRecordsByServerId[serverId]!['model-machine']!;
            storage.getState().applyMachines([{
                ...current,
                metadataVersion: current.metadataVersion + 1,
                metadata: { ...current.metadata!, displayName: 'Studio Beta' },
            }], false, { sourceServerId: serverId, sourceAccountId: accountId });
        });
        expect(workflowHook.getCurrent().machineName).toBe('Studio Beta');
        expect(participantHook.getCurrent().modelParticipants[0]?.display.machineLabel).toBe('Studio Beta');

        // Scope/account switch recovery: switching to a second Home/Account scope resolves its own machine name cleanly.
        const serverIdB = 'srv-discussions-machines-b';
        const accountIdB = 'acct-discussions-machines-b';
        const scopeB = { serverId: serverIdB, accountId: accountIdB };
        const accountLifetimeB = createTestAccountLifetime(serverIdB, accountIdB);
        const machineB = createMachineFixture({
            id: 'model-machine-b',
            seq: 1,
            active: true,
            activeAt: Date.now(),
            updatedAt: Date.now(),
            metadataVersion: 1,
            daemonStateVersion: 1,
            metadata: {
                ...createMachineFixture().metadata!,
                displayName: 'Studio Gamma',
                host: 'gamma.local',
                homeDir: '/Users/dev',
            },
            daemonState: {
                status: 'running',
                contributionRegistryProjectionRevision: 1,
            },
        });
        await act(async () => {
            storage.setState((state) => ({ ...state, profileScope: scopeB }));
            storage.getState().applyMachines([machineB], true, { sourceServerId: serverIdB, sourceAccountId: accountIdB });
        });
        await workflowHook.rerender({ lifetime: accountLifetimeB });
        expect(workflowHook.getCurrent().machineName).toBe('Studio Gamma');
    });

    it('keeps DiscussionsList at 0 re-renders on unrelated plugin UI declaration republishes and updates on Account lifetime switch', async () => {
        const profile = await upsertServerProfile({ serverUrl: 'https://discussions-list-perf.example.test', name: 'Perf' });
        const features = createRootLayoutFeaturesResponse();
        for (const feature of ['sharing.session', 'sessions.conversations'] as const) {
            if (!tryWriteServerEnabledBitInPlace(features, feature, true)) {
                throw new Error(`Unable to enable ${feature}`);
            }
        }
        primeServerFeaturesSnapshot({ serverId: profile.id, snapshot: { status: 'ready', features } });
        credentials.serverId = profile.id;
        await setActiveServerId(profile.id, { scope: 'device' });
        const scope = { serverId: profile.id, accountId: credentials.accountId };
        storage.setState((state) => ({ ...state, profileScope: scope, settingsScope: scope, settingsVersion: 1 }));
        discussionApi.list.mockResolvedValue({
            kind: 'succeeded',
            value: { v: 1, serverId: profile.id, discussions: [], nextCursor: null, hasArchived: false, incomplete: false },
        });

        const previousHome = getAppliedActiveServerSnapshot();
        const wasAvailable = isAppliedActiveServerRuntimeAvailable();
        restoreAppliedHome = () => publishAppliedActiveServerSnapshot(previousHome, wasAvailable);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        expect(accountLifetime).not.toBeNull();

        const listNode = (
            <DiscussionsList
                address={{ serverId: profile.id }}
                scope={scope}
                presentation="pane"
            />
        );
        const makeProjectionValue = (
            pluginUiProjection: AppShellPluginUiProjectionValue['pluginUiProjection'],
            lifetime: AppShellPluginUiProjectionValue['accountLifetime'] = accountLifetime,
        ): AppShellPluginUiProjectionValue => ({
            pluginUiProjection,
            pluginBrowserProjection: null,
            phase: 'current',
            interactionEnabled: true,
            machineId: null,
            serverId: profile.id,
            platform: 'web',
            accountLifetime: lifetime,
            reloadConnectedAccountProjection() {},
            clientExecutableActivation: { status: 'ready' },
            reloadClientExecutables() {},
        });

        const screen = await renderScreen(
            <AppShellPluginUiProjectionValueProvider value={makeProjectionValue(EMPTY_PLUGIN_UI_PROJECTION)}>
                {listNode}
            </AppShellPluginUiProjectionValueProvider>,
        );
        await vi.waitFor(() => expect(viewCounters.get('session-discussion-activity-list')).toBeDefined());
        await flushHookEffects();

        const counter = viewCounters.get('session-discussion-activity-list')!;
        counter.reset();

        // Publish 5 fresh plugin UI projection objects for the same Account with unchanged discussion extensions.
        for (let i = 0; i < 5; i += 1) {
            await screen.update(
                <AppShellPluginUiProjectionValueProvider value={makeProjectionValue({ ...EMPTY_PLUGIN_UI_PROJECTION })}>
                    {listNode}
                </AppShellPluginUiProjectionValueProvider>,
            );
            await flushHookEffects();
        }

        expect(counter.read().renders).toBe(0);

        // Positive control + account switch recovery: switching accountLifetime wakes DiscussionsListReady to re-evaluate scope.
        const nextLifetime = createTestAccountLifetime(profile.id, 'discussions-perf-account-next');
        await screen.update(
            <AppShellPluginUiProjectionValueProvider value={makeProjectionValue({ ...EMPTY_PLUGIN_UI_PROJECTION }, nextLifetime)}>
                {listNode}
            </AppShellPluginUiProjectionValueProvider>,
        );
        await flushHookEffects();
        expect(counter.read().renders).toBeGreaterThanOrEqual(1);
    });
});
