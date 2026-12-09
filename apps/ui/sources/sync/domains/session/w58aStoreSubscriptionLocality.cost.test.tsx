import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import * as workspaceTargetResolver from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { useWorkspaceScopeForSession } from '@/sync/domains/session/resolveWorkspaceScopeForSession';
import * as preferenceRealmResolver from '@/sync/domains/settings/sessionLocalPreferenceKey';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionCompanionPreferenceSlot } from '@/sync/store/sessionCompanion';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/sync/domains/server/serverRuntime', () => ({
    subscribeActiveServer: () => () => {},
    getActiveServerSnapshot: () => ({ serverId: 'server-1', serverUrl: 'https://example.com', generation: 1 }),
}));

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
});

function buildSession(id: string, overrides?: Partial<Session>): Session {
    return {
        id,
        serverId: 'server-1',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        archivedAt: null,
        metadata: {
            host: 'localhost',
            machineId: 'machine-1',
            path: `/Users/alice/${id}`,
            homeDir: '/Users/alice',
        },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ...overrides,
    };
}

describe('W58-A store subscription locality cost contracts', () => {
    it('useWorkspaceScopeForSession executes 0 selector evaluations across 50 unrelated session & list-index updates, and still reacts to target changes', async () => {
        const previousState = storage.getState();
        try {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    'session-target': buildSession('session-target'),
                },
                machines: {
                    'machine-1': {
                        id: 'machine-1',
                        seq: 1,
                        createdAt: 1,
                        updatedAt: 1,
                        active: true,
                        activeAt: 1,
                        metadata: {
                            host: 'localhost',
                            platform: 'darwin',
                            happyCliVersion: '1',
                            happyHomeDir: '.happy',
                            homeDir: '/Users/alice',
                        },
                        metadataVersion: 1,
                        daemonState: null,
                        daemonStateVersion: 0,
                    },
                },
                sessionListRowsByServerId: {},
                ordinarySessionListMembershipByServerId: {},
                sessionListIndexByServerId: {},
                getProjectForSession: () => null,
            }));

            const resolveSpy = vi.spyOn(workspaceTargetResolver, 'resolveWorkspaceTargetForSessionFromState');
            const hook = await renderHook(
                () => useWorkspaceScopeForSession('session-target', 'server-1'),
                { flushOptions: { cycles: 1, turns: 4 } },
            );

            expect(hook.getCurrent()).toMatchObject({
                serverId: 'server-1',
                machineId: 'machine-1',
                rootPath: '/Users/alice/session-target',
            });

            resolveSpy.mockClear();

            await act(async () => {
                for (let i = 0; i < 50; i += 1) {
                    const otherId = `session-other-${i}`;
                    storage.setState((state) => ({
                        ...state,
                        sessions: markChangedStorageKeys(
                            { ...state.sessions, [otherId]: buildSession(otherId) },
                            state.sessions,
                            [otherId],
                        ),
                        ordinarySessionListMembershipByServerId: {
                            ...state.ordinarySessionListMembershipByServerId,
                            'server-1': ['session-target', otherId],
                        },
                        sessionListIndexByServerId: {
                            ...state.sessionListIndexByServerId,
                            'server-1': [],
                        },
                    }));
                }
            });

            expect(resolveSpy).toHaveBeenCalledTimes(0);

            // Real-change control: target session path mutation must propagate immediately.
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    sessions: markChangedStorageKeys(
                        {
                            ...state.sessions,
                            'session-target': buildSession('session-target', {
                                metadata: {
                                    host: 'localhost',
                                    machineId: 'machine-1',
                                    path: '/Users/alice/updated-repo',
                                    homeDir: '/Users/alice',
                                },
                                metadataVersion: 2,
                            }),
                        },
                        state.sessions,
                        ['session-target'],
                    ),
                }));
            });

            expect(hook.getCurrent()?.rootPath).toBe('/Users/alice/updated-repo');
            expect(resolveSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('useSessionCompanionPreferenceSlot executes 0 selector evaluations across 50 unrelated localSettings & sessions updates, and reacts to companion preference writes', async () => {
        const previousState = storage.getState();
        try {
            storage.setState((state) => ({
                ...state,
                profileScope: { serverId: 'server-1', accountId: 'account-1' },
                sessions: {
                    'session-target': buildSession('session-target'),
                },
            }));

            const realmSpy = vi.spyOn(preferenceRealmResolver, 'resolveSessionLocalPreferenceRealm');
            const hook = await renderHook(
                () => useSessionCompanionPreferenceSlot('session-target', 'server-1'),
                { flushOptions: { cycles: 1, turns: 4 } },
            );

            const storageKey = hook.getCurrent().storageKey;
            expect(storageKey).toBeTruthy();

            realmSpy.mockClear();

            await act(async () => {
                for (let i = 0; i < 50; i += 1) {
                    const otherId = `session-other-${i}`;
                    storage.setState((state) => ({
                        ...state,
                        localSettings: markChangedStorageKeys(
                            { ...state.localSettings, sidebarCollapsed: i % 2 === 0 },
                            state.localSettings,
                            ['sidebarCollapsed'],
                        ),
                        sessions: markChangedStorageKeys(
                            { ...state.sessions, [otherId]: buildSession(otherId) },
                            state.sessions,
                            [otherId],
                        ),
                    }));
                }
            });

            expect(realmSpy).toHaveBeenCalledTimes(0);

            // Real-change control: companion preference write propagates immediately.
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    localSettings: markChangedStorageKeys(
                        {
                            ...state.localSettings,
                            sessionCompanionPreferencesBySessionV1: {
                                ...state.localSettings.sessionCompanionPreferencesBySessionV1,
                                [storageKey!]: { v: 1 as const, edge: 'trailing' as const, density: 'comfortable' as const, items: [] },
                            },
                        },
                        state.localSettings,
                        ['sessionCompanionPreferencesBySessionV1'],
                    ),
                }));
            });

            expect(hook.getCurrent().stored?.density).toBe('comfortable');
            expect(realmSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });
});
