import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionMessagesFixture, flushHookEffects, renderScreen as renderActivityScreen, standardCleanup } from '@/dev/testkit';
import { captureMountedDesktopOverlayPresentation } from '@/components/appShell/workspace/desktopOverlayPresentationRuntime';
import { selectDesktopActivityOverlayQaFixture } from './desktopActivityOverlayQaFixtureSelection';
import type { DesktopActivityOverlaySyncPayload } from './desktopActivityOverlayBridge';
import { ActivityPersonalSessionMembershipProvider } from '@/activity/source/activityPersonalSessionMembership';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { AuthProvider, setCurrentAuth } from '@/auth/context/AuthContext';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { publishSessionListBotSelection } from '@/sync/store/domains/sessionListBotSelection';
import { localSettingsParse } from '@/sync/domains/settings/localSettings';
import { settingsParse } from '@/sync/domains/settings/settings';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { DesktopActivityOverlayRuntime as NativeDesktopActivityOverlayRuntime } from './DesktopActivityOverlayRuntime';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const syncDesktopActivityOverlayMock = vi.hoisted(
    () => vi.fn<(payload: DesktopActivityOverlaySyncPayload) => Promise<void>>(async () => {}),
);
const listenDesktopActivityOverlayInteractionMock = vi.hoisted(
    () => vi.fn<(handler: (payload: unknown) => void) => Promise<() => void>>(async () => () => {}),
);

vi.mock('@tauri-apps/api/event', () => ({
    listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
        if (event !== 'desktopWindow://action') return () => {};
        return listenDesktopActivityOverlayInteractionMock(payload => handler({
            payload: { windowLabel: 'activity_overlay', ...(payload && typeof payload === 'object' ? payload : {}) },
        }));
    },
}));

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative'))
    .createReactNativeWebMock({ Platform: { OS: 'web' } }));

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router'))
    .createExpoRouterMock().module);

const desktopHomes = createHomeGovernanceHarness();
let desktopCredentials: AuthCredentials | null = null;
const initialStorage = storage.getState();

function DesktopAuthFixture({ children }: React.PropsWithChildren): React.ReactElement {
    return (
        <AuthProvider initialCredentials={desktopCredentials}>
            <ActivityPersonalSessionMembershipProvider enabled={false}>
                {children}
            </ActivityPersonalSessionMembershipProvider>
        </AuthProvider>
    );
}

function canonicalSession(input: Partial<Session>): Session {
    const session = createSessionFixture({
        ...input,
        metadata: { machineId: 'machine-1', ...(input.metadata as Session['metadata']) },
    });
    return { ...session, viewer: createSessionOwnerViewerFixture(session) };
}

function createAttentionSession(params: Readonly<{
    id: string;
    serverId: string;
    title: string;
    now: number;
}>): Session {
    return canonicalSession({
        id: params.id,
        serverId: params.serverId,
        createdAt: 1,
        updatedAt: params.now,
        seq: 4,
        lastViewedSessionSeq: 2,
        active: true,
        activeAt: params.now - 50,
        archivedAt: null,
        presence: 'online',
        thinking: false,
        thinkingAt: null,
        latestTurnStatus: null,
        latestTurnStatusObservedAt: null,
        meaningfulActivityAt: params.now,
        lastRuntimeIssue: null,
        lastTurnCompletedAt: null,
        pendingVersion: 1,
        pendingCount: 1,
        pendingPermissionRequestCount: 1,
        pendingUserActionRequestCount: 0,
        pendingRequestObservedAt: params.now - 50,
        agentStateVersion: 1,
        agentState: {
            controlledByUser: null,
            requests: {
                [`permission-${params.id}`]: {
                    tool: 'Bash',
                    kind: 'permission',
                    arguments: {},
                    createdAt: params.now - 50,
                },
            },
        },
        metadata: {
            summary: { text: params.title, updatedAt: 1 },
            path: '/Users/tester/project',
            host: 'tester.local',
            homeDir: '/Users/tester',
        },
    });
}

await loadSyncSingletonForTests();

describe('DesktopActivityOverlayRuntime pinned session scope cost contract', () => {
    beforeEach(async () => {
        selectDesktopActivityOverlayQaFixture(null);
        syncDesktopActivityOverlayMock.mockReset();
        syncDesktopActivityOverlayMock.mockImplementation(async () => {});
        listenDesktopActivityOverlayInteractionMock.mockReset();
        listenDesktopActivityOverlayInteractionMock.mockImplementation(async () => () => {});

        const secureStorage = createDesktopSecureStorageBoundary();
        const callbacks = new Map<number, (payload: unknown) => void>();
        const eventDisposers = new Map<number, () => void>();
        let nextCallbackId = 0;
        const desktopBridge = {
            transformCallback: (callback: (payload: unknown) => void) => {
                const id = ++nextCallbackId;
                callbacks.set(id, callback);
                return id;
            },
            invoke: async (command: string, args?: Record<string, unknown>) => {
                if (command === 'plugin:event|listen') {
                    const event = String(args?.event);
                    const id = Number(args?.handler);
                    const handler = callbacks.get(id);
                    if (!handler) throw new Error('Native event callback was not registered');
                    if (event === 'desktopWindow://action') {
                        eventDisposers.set(id, await listenDesktopActivityOverlayInteractionMock(payload => handler({
                            payload: { windowLabel: 'activity_overlay', ...(payload && typeof payload === 'object' ? payload : {}) },
                        })));
                    }
                    return id;
                }
                if (command === 'plugin:event|unlisten') {
                    const id = Number(args?.eventId);
                    eventDisposers.get(id)?.();
                    eventDisposers.delete(id);
                    callbacks.delete(id);
                    return;
                }
                if (command === 'desktop_host_get_availability') {
                    return {
                        activity: { kind: 'available' },
                        pet: { kind: 'available' },
                        windows: { kind: 'available' },
                    };
                }
                if (command.startsWith('desktop_secure_storage_')) return secureStorage.invoke(command, args);
                if (command === 'desktop_activity_overlay_sync') {
                    return syncDesktopActivityOverlayMock(args?.payload as DesktopActivityOverlaySyncPayload);
                }
                if (command === 'desktop_activity_overlay_request_presentation') return;
                if (command === 'desktop_activity_overlay_set_expanded') return;
                if (command === 'desktop_capture_read_state') return { status: 'idle' };
                throw new Error(`Unexpected desktop IPC command: ${command}`);
            },
        };
        vi.stubGlobal('__TAURI_INTERNALS__', desktopBridge);
        const windowEvents = new EventTarget();
        vi.stubGlobal('window', {
            __TAURI_INTERNALS__: desktopBridge,
            __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
            location: { href: 'https://app.example.test/' },
            addEventListener: windowEvents.addEventListener.bind(windowEvents),
            removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
            dispatchEvent: windowEvents.dispatchEvent.bind(windowEvents),
            localStorage: globalThis.localStorage,
        });

        for (const serverId of ['server-1', 'server-2'] as const) {
            await desktopHomes.addHome({
                name: serverId,
                serverUrl: `https://${serverId}`,
                accountId: `account-${serverId}`,
                currentAccount: true,
                active: serverId === 'server-1',
            });
            desktopHomes.answer(serverId, '/v2/account/session-delivery-mutes', { body: { scopes: [] } });
        }
        desktopCredentials = await TokenStorage.getCredentialsForServerUrl('https://server-1', { serverId: 'server-1' });
        if (!desktopCredentials) throw new Error('Desktop fixture Home did not persist its Account credential');
        installHomeGovernanceBoundaries(desktopHomes);
        installSessionActionRpcBoundary(() => undefined);

        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        storage.setState({ isDataReady: false });
        await restoreConnectionToActiveServer(desktopCredentials);
        await desktopHomes.selectHomes(['server-1', 'server-2']);
        storage.getState().activateProfileScope({ serverId: 'server-1', accountId: 'account-server-1' });
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));

        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const allowedSettings = settingsParse({
            attentionDeliveryPolicyV1: { v: 1, privacy: { surfaces: { desktop_overlay: 'include_preview' } } },
        });
        saveAccountSettings({ serverId: 'server-1', accountId: 'account-server-1' }, allowedSettings, 2);
        saveAccountSettings({ serverId: 'server-2', accountId: 'account-server-2' }, allowedSettings, 2);

        const now = Date.now();
        const pinnedSession = createAttentionSession({
            id: 'session-1',
            serverId: 'server-1',
            title: 'Primary session',
            now,
        });
        const outsideSession = createAttentionSession({
            id: 'session-outside',
            serverId: 'server-1',
            title: 'Outside overview session',
            now,
        });
        const home2Session = createAttentionSession({
            id: 'session-home-2',
            serverId: 'server-2',
            title: 'Home 2 session',
            now,
        });
        const unrelatedSession = createAttentionSession({
            id: 'session-unrelated',
            serverId: 'server-1',
            title: 'Unrelated session',
            now,
        });
        const rows = {
            'server-1': {
                'session-1': buildSessionListRenderableFromSession(pinnedSession),
            },
            'server-2': {
                'session-home-2': buildSessionListRenderableFromSession(home2Session),
            },
        };
        storage.setState({
            isDataReady: true,
            sessions: {
                'session-1': pinnedSession,
                'session-outside': outsideSession,
                'session-home-2': home2Session,
                'session-unrelated': unrelatedSession,
            },
            settings: allowedSettings,
            localSettings: localSettingsParse({
                activitySurfacesEnabled: true,
                desktopOverlayEnabled: true,
                desktopOverlayVisibilityMode: 'attention_only',
                activitySurfacePrivacyMode: 'include_preview',
            }),
            sessionMessages: {
                'session-1': createSessionMessagesFixture({
                    isLoaded: true,
                    messageIdsOldestFirst: ['reply-1'],
                    messagesById: {
                        'reply-1': {
                            kind: 'agent-text',
                            id: 'reply-1',
                            localId: null,
                            createdAt: 1,
                            text: 'Pinned reply',
                        },
                    },
                }),
                'session-outside': createSessionMessagesFixture({
                    isLoaded: true,
                    messageIdsOldestFirst: ['reply-outside'],
                    messagesById: {
                        'reply-outside': {
                            kind: 'agent-text',
                            id: 'reply-outside',
                            localId: null,
                            createdAt: 1,
                            text: 'Outside overview reply',
                        },
                    },
                }),
                'session-home-2': createSessionMessagesFixture({
                    isLoaded: true,
                    messageIdsOldestFirst: ['reply-home-2'],
                    messagesById: {
                        'reply-home-2': {
                            kind: 'agent-text',
                            id: 'reply-home-2',
                            localId: null,
                            createdAt: 1,
                            text: 'Home 2 reply',
                        },
                    },
                }),
            },
            sessionListRowsByServerId: rows,
            sessionListBotRowsByServerId: publishSessionListBotSelection(
                storage.getState().sessionListRowsByServerId,
                rows,
                storage.getState().sessionListBotRowsByServerId,
            ),
            ordinarySessionListMembershipByServerId: {
                'server-1': ['session-1'],
                'server-2': ['session-home-2'],
            },
            sessionListIndexByServerId: {
                'server-1': [{ type: 'session', sessionId: 'session-1', serverId: 'server-1' }],
                'server-2': [{ type: 'session', sessionId: 'session-home-2', serverId: 'server-2' }],
            },
            concurrentSessionListCacheByServerId: {},
        });
    });

    afterEach(async () => {
        setScreenSharingPrivacyActive(false);
        await standardCleanup();
        const { stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
        stopConcurrentSessionCacheSync();
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
        setCurrentAuth(null);
        desktopCredentials = null;
        await desktopHomes.reset();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        storage.setState(initialStorage, true);
        selectDesktopActivityOverlayQaFixture(null);
    });

    it('keeps DesktopActivityOverlayRuntime at 0 re-renders for non-attention pinned-session writes while preserving changed-row, scope-switch, and recovery controls', async () => {
        let commits = 0;
        const screen = await renderActivityScreen(
            <React.Profiler id="desktop-activity-overlay" onRender={() => { commits += 1; }}>
                <NativeDesktopActivityOverlayRuntime />
            </React.Profiler>,
            { wrapper: DesktopAuthFixture },
        );
        try {
            await waitForHomeGovernance(() => {
                expect(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0]).toMatchObject({ visible: true });
            });
            const present = captureMountedDesktopOverlayPresentation();
            expect(present).not.toBeNull();
            await act(async () => {
                const result = await present!({
                    serverId: 'server-1',
                    accountId: 'account-server-1',
                    sessionId: 'session-1',
                });
                expect(result).toMatchObject({ ok: true });
            });
            await flushHookEffects();
            expect(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0]).toMatchObject({
                model: {
                    conversation: {
                        serverId: 'server-1',
                        accountId: 'account-server-1',
                        sessionId: 'session-1',
                        reply: {
                            state: 'ready',
                            messages: [{ id: 'reply-1', role: 'agent', text: 'Pinned reply' }],
                        },
                        refreshing: false,
                    },
                },
            });

            // 1. Unrelated store mutations -> 0 re-renders on mounted component.
            commits = 0;
            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    const currentPinned = storage.getState().sessions['session-1']!;
                    const currentUnrelated = storage.getState().sessions['session-unrelated']!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            'session-1': {
                                ...currentPinned,
                                draft: `Draft step ${step}`,
                                permissionMode: step % 2 === 0 ? 'default' : 'plan',
                                modelMode: step % 2 === 0 ? 'default' : 'fast',
                                metadataVersion: (currentPinned.metadataVersion ?? 1) + 1,
                            },
                            'session-unrelated': {
                                ...currentUnrelated,
                                draft: `Unrelated draft ${step}`,
                                metadataVersion: (currentUnrelated.metadataVersion ?? 1) + 1,
                            },
                        },
                    }));
                });
            }
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> title change updates overlay immediately.
            await act(async () => {
                const current = storage.getState().sessions['session-1']!;
                const renamed: Session = {
                    ...current,
                    metadata: {
                        ...current.metadata!,
                        summary: { text: 'Renamed pinned session', updatedAt: 2 },
                    },
                };
                const prevRows = storage.getState().sessionListRowsByServerId;
                const nextRows = {
                    ...prevRows,
                    'server-1': {
                        ...(prevRows['server-1'] ?? {}),
                        'session-1': buildSessionListRenderableFromSession(renamed),
                    },
                };
                storage.setState((state) => ({
                    sessions: { ...state.sessions, 'session-1': renamed },
                    sessionListRowsByServerId: nextRows,
                    sessionListBotRowsByServerId: publishSessionListBotSelection(
                        state.sessionListRowsByServerId,
                        nextRows,
                        state.sessionListBotRowsByServerId,
                    ),
                }));
            });
            await flushHookEffects();
            expect(commits).toBeGreaterThan(0);
            expect(JSON.stringify(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0])).toContain('Renamed pinned session');

            // 3a. Scope switch control -> pin an explicit-open session outside overview (uses useSession fallback).
            await act(async () => {
                const result = await present!({
                    serverId: 'server-1',
                    accountId: 'account-server-1',
                    sessionId: 'session-outside',
                });
                expect(result).toMatchObject({ ok: true });
            });
            await flushHookEffects();
            expect(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0]).toMatchObject({
                model: {
                    conversation: {
                        serverId: 'server-1',
                        accountId: 'account-server-1',
                        sessionId: 'session-outside',
                        reply: {
                            state: 'ready',
                            messages: [{ id: 'reply-outside', role: 'agent', text: 'Outside overview reply' }],
                        },
                        refreshing: false,
                    },
                },
            });
            expect(JSON.stringify(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0])).toContain('Outside overview session');

            await act(async () => {
                const currentOutside = storage.getState().sessions['session-outside']!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        'session-outside': {
                            ...currentOutside,
                            metadata: {
                                ...currentOutside.metadata!,
                                summary: { text: 'Outside overview renamed', updatedAt: 3 },
                            },
                        },
                    },
                }));
            });
            await flushHookEffects();
            expect(JSON.stringify(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0])).toContain('Outside overview renamed');

            // 3b. Scope switch control -> switch to a second Home/Account session present in overview.
            await act(async () => {
                const result = await present!({
                    serverId: 'server-2',
                    accountId: 'account-server-2',
                    sessionId: 'session-home-2',
                });
                expect(result).toMatchObject({ ok: true });
            });
            await flushHookEffects();
            expect(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0]).toMatchObject({
                model: {
                    conversation: {
                        serverId: 'server-2',
                        accountId: 'account-server-2',
                        sessionId: 'session-home-2',
                        reply: {
                            state: 'ready',
                            messages: [{ id: 'reply-home-2', role: 'agent', text: 'Home 2 reply' }],
                        },
                        refreshing: false,
                    },
                },
            });
            commits = 0;
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    const currentHome2 = storage.getState().sessions['session-home-2']!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            'session-home-2': {
                                ...currentHome2,
                                draft: `Home 2 draft ${step}`,
                                metadataVersion: (currentHome2.metadataVersion ?? 1) + 1,
                            },
                        },
                    }));
                });
            }
            expect(commits).toBe(0);

            // 4. Recovery control -> drop from overview (fallback stays pinned), remove completely (unpins cleanly), then re-seed and recover.
            const savedHome2 = storage.getState().sessions['session-home-2']!;
            await act(async () => {
                const prevRows = storage.getState().sessionListRowsByServerId;
                const nextRows = { 'server-1': prevRows['server-1'] ?? {} };
                storage.setState((state) => ({
                    sessionListRowsByServerId: nextRows,
                    sessionListBotRowsByServerId: publishSessionListBotSelection(
                        state.sessionListRowsByServerId,
                        nextRows,
                        state.sessionListBotRowsByServerId,
                    ),
                    ordinarySessionListMembershipByServerId: {
                        'server-1': state.ordinarySessionListMembershipByServerId['server-1'] ?? [],
                    },
                    sessionListIndexByServerId: {
                        'server-1': state.sessionListIndexByServerId['server-1'] ?? [],
                    },
                }));
            });
            await flushHookEffects();
            expect(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0]).toMatchObject({
                model: {
                    conversation: {
                        serverId: 'server-2',
                        accountId: 'account-server-2',
                        sessionId: 'session-home-2',
                    },
                },
            });

            await act(async () => {
                storage.setState((state) => {
                    const nextSessions = { ...state.sessions };
                    delete nextSessions['session-home-2'];
                    return { sessions: nextSessions };
                });
            });
            await flushHookEffects();
            expect(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0]).toMatchObject({
                model: { conversation: null },
            });

            const recoveredHome2: Session = {
                ...savedHome2,
                metadata: {
                    ...savedHome2.metadata!,
                    summary: { text: 'Recovered Home 2 session', updatedAt: 4 },
                },
            };
            await act(async () => {
                const prevRows = storage.getState().sessionListRowsByServerId;
                const nextRows = {
                    ...prevRows,
                    'server-2': {
                        'session-home-2': buildSessionListRenderableFromSession(recoveredHome2),
                    },
                };
                storage.setState((state) => ({
                    sessions: { ...state.sessions, 'session-home-2': recoveredHome2 },
                    sessionListRowsByServerId: nextRows,
                    sessionListBotRowsByServerId: publishSessionListBotSelection(
                        state.sessionListRowsByServerId,
                        nextRows,
                        state.sessionListBotRowsByServerId,
                    ),
                    ordinarySessionListMembershipByServerId: {
                        ...state.ordinarySessionListMembershipByServerId,
                        'server-2': ['session-home-2'],
                    },
                    sessionListIndexByServerId: {
                        ...state.sessionListIndexByServerId,
                        'server-2': [{ type: 'session', sessionId: 'session-home-2', serverId: 'server-2' }],
                    },
                }));
            });
            await act(async () => {
                const result = await present!({
                    serverId: 'server-2',
                    accountId: 'account-server-2',
                    sessionId: 'session-home-2',
                });
                expect(result).toMatchObject({ ok: true });
            });
            await flushHookEffects();
            expect(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0]).toMatchObject({
                model: {
                    conversation: {
                        serverId: 'server-2',
                        accountId: 'account-server-2',
                        sessionId: 'session-home-2',
                        reply: {
                            state: 'ready',
                            messages: [{ id: 'reply-home-2', role: 'agent', text: 'Home 2 reply' }],
                        },
                        refreshing: false,
                    },
                },
            });
            expect(JSON.stringify(syncDesktopActivityOverlayMock.mock.calls.at(-1)?.[0])).toContain('Recovered Home 2 session');

            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    const currentRecovered = storage.getState().sessions['session-home-2']!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            'session-home-2': {
                                ...currentRecovered,
                                draft: `Recovered draft ${step}`,
                                metadataVersion: (currentRecovered.metadataVersion ?? 1) + 1,
                            },
                        },
                    }));
                });
            }
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
