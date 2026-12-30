import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createSessionFixture,
    createSessionListRenderableSessionFixture,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { observeStorageSubscriptionDeliveries } from '@/dev/testkit/performance/storageSubscriptionCensus';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import {
    resetSessionSurfaceVisibilityForTests,
} from '@/sync/domains/session/sessionSurfaceVisibility';
import { getStorage, storage } from '@/sync/domains/state/storage';
import { createLocalDirectVoiceAdapter } from '@/voice/adapters/localDirect/localDirectAdapter';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { registerVoiceAdapters } from '@/voice/session/voiceAdapterRegistry';
import { resetVoiceSessionStoreForTests } from '@/voice/session/voiceSessionStore';
import type { VoiceSurfaceProps } from './voiceSurfaceTypes';

const routerState = vi.hoisted(() => ({
    pathname: '/session/target-session',
    usePathnameSpy: vi.fn(),
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const mock = createExpoRouterMock({ pathname: () => routerState.pathname });
    return {
        ...mock.module,
        usePathname: () => {
            routerState.usePathnameSpy();
            return mock.module.usePathname();
        },
    };
});

const initialStorageState = getStorage().getState();
const TARGET_SESSION_ID = 'voice-surface-target-session';
const TARGET_SERVER_ID = 'server-a';
const OTHER_SESSION_ID = 'voice-surface-other-session';
const OTHER_SERVER_ID = 'server-b';

function localDirectSettings() {
    return voiceSettingsParse({
        providerId: 'local_direct',
        providers: {
            local_direct: { schemaVersion: 1, config: {} },
        },
        ui: {
            activityFeedEnabled: false,
            scopeDefault: 'session',
            surfaceLocation: 'session',
        },
    });
}

describe('Voice surface model and target state scoped subscriptions (mounted React.Profiler)', () => {
    beforeEach(() => {
        routerState.pathname = '/session/target-session';
        routerState.usePathnameSpy.mockClear();
        getStorage().setState(initialStorageState, true);
        resetVoiceSessionStoreForTests();
        resetSessionSurfaceVisibilityForTests();
        registerVoiceAdapters([]);
        useVoiceTargetStore.setState({
            scope: 'global',
            primaryActionSessionAddress: null,
            voiceLiveContextSessionAddresses: [],
            lastFocusedSessionAddress: null,
        });
    });

    afterEach(() => {
        standardCleanup();
        registerVoiceAdapters([]);
        resetVoiceSessionStoreForTests();
        resetSessionSurfaceVisibilityForTests();
        getStorage().setState(initialStorageState, true);
    });

    it('does not subscribe mounted useVoiceSurfaceModel to expo-router usePathname', async () => {
        getStorage().setState((state) => ({
            ...state,
            isDataReady: true,
            settings: {
                ...state.settings,
                voice: voiceSettingsParse({
                    providerId: 'local_conversation',
                    ui: { activityFeedEnabled: false, scopeDefault: 'global' },
                }),
            },
        }));
        const { useVoiceSurfaceModel } = await import('./useVoiceSurfaceModel');

        const observed: { current: ReturnType<typeof useVoiceSurfaceModel> } = { current: null };
        let commits = 0;
        function Probe() {
            observed.current = useVoiceSurfaceModel({ variant: 'sidebar' });
            return null;
        }
        const screen = await renderScreen(
            <React.Profiler id="voice-surface-pathname-probe" onRender={() => { commits += 1; }}>
                <Probe />
            </React.Profiler>,
        );
        try {
            expect(commits).toBeGreaterThan(0);
            expect(observed.current).not.toBeNull();
            expect(routerState.usePathnameSpy).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it('proves all 4 controls on mounted useVoiceSurfaceModel: 0 commits on unrelated ticks, positive update, Home/scope switch, and removal/re-seed recovery', async () => {
        const metadata = { ...createSessionFixture().metadata!, path: '/repo', host: 'box-1', summaryText: 'Dashboard auth' };
        const otherMetadata = { ...createSessionFixture().metadata!, path: '/repo-b', host: 'box-2', summaryText: 'Billing audit' };
        getStorage().setState((state) => ({
            ...state,
            isDataReady: true,
            settings: {
                ...state.settings,
                voice: voiceSettingsParse({
                    providerId: 'local_conversation',
                    ui: {
                        activityFeedEnabled: false,
                        scopeDefault: 'session',
                        surfaceLocation: 'session',
                    },
                }),
            },
            sessions: {
                ...state.sessions,
                [TARGET_SESSION_ID]: createSessionFixture({
                    id: TARGET_SESSION_ID,
                    serverId: TARGET_SERVER_ID,
                    seq: 1,
                    active: true,
                    activeAt: 1_000,
                    updatedAt: 1_000,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 'online',
                    metadata,
                }),
                [OTHER_SESSION_ID]: createSessionFixture({
                    id: OTHER_SESSION_ID,
                    serverId: OTHER_SERVER_ID,
                    seq: 1,
                    active: true,
                    activeAt: 2_000,
                    updatedAt: 2_000,
                    thinking: true,
                    thinkingAt: 2_000,
                    presence: 'online',
                    metadata: otherMetadata,
                }),
            },
        }));

        const { useVoiceSurfaceModel } = await import('./useVoiceSurfaceModel');
        const observed: { current: ReturnType<typeof useVoiceSurfaceModel> } = { current: null };
        let commits = 0;
        function Probe(props: VoiceSurfaceProps) {
            observed.current = useVoiceSurfaceModel(props);
            return null;
        }
        const screen = await renderScreen(
            <React.Profiler id="voice-surface-model-probe" onRender={() => { commits += 1; }}>
                <Probe variant="session" sessionId={TARGET_SESSION_ID} serverId={TARGET_SERVER_ID} />
            </React.Profiler>,
        );

        try {
            expect(observed.current).not.toBeNull();
            expect(observed.current?.delegatedWork).toBeNull();
            // What a call can show arrives once, after its start.
            const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
            await act(async () => { await getRegisteredVoiceVisualFeature(); });
            const baselineCommits = commits;

            // Control 1: Unrelated store mutations (heartbeat/seq ticks on target + unrelated sibling session writes) -> 0 commits.
            for (let index = 2; index <= 6; index += 1) {
                await act(async () => {
                    const prev = storage.getState().sessions[TARGET_SESSION_ID]!;
                    const prevOther = storage.getState().sessions[OTHER_SESSION_ID]!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [TARGET_SESSION_ID]: {
                                ...prev,
                                seq: index,
                                activeAt: index * 1_000,
                                updatedAt: index * 1_000,
                            },
                            [OTHER_SESSION_ID]: {
                                ...prevOther,
                                seq: index + 10,
                                activeAt: index * 2_000,
                            },
                        },
                    }));
                });
            }

            expect(commits).toBe(baselineCommits);

            // Control 2: Changed-row positive update (thinking flips false -> true).
            await act(async () => {
                const prev = storage.getState().sessions[TARGET_SESSION_ID]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [TARGET_SESSION_ID]: {
                            ...prev,
                            thinking: true,
                            thinkingAt: 7_000,
                        },
                    },
                }));
            });

            expect(observed.current?.delegatedWork).toEqual({
                sessionId: TARGET_SESSION_ID,
                serverId: TARGET_SERVER_ID,
                statusText: null,
                thinking: true,
            });
            expect(commits).toBe(baselineCommits + 1);

            // Control 3: Scope / Home switch moves model to OTHER_SERVER_ID / OTHER_SESSION_ID and stops reacting to old session.
            await screen.update(
                <React.Profiler id="voice-surface-model-probe" onRender={() => { commits += 1; }}>
                    <Probe variant="session" sessionId={OTHER_SESSION_ID} serverId={OTHER_SERVER_ID} />
                </React.Profiler>,
            );
            expect(observed.current?.delegatedWork).toEqual({
                sessionId: OTHER_SESSION_ID,
                serverId: OTHER_SERVER_ID,
                statusText: null,
                thinking: true,
            });
            // The new Home's Voice controls load their module once; that is not the old Session's doing.
            await act(async () => { await vi.dynamicImportSettled(); });
            const commitsAfterSwitch = commits;
            await act(async () => {
                const prevOld = storage.getState().sessions[TARGET_SESSION_ID]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [TARGET_SESSION_ID]: {
                            ...prevOld,
                            thinking: false,
                            seq: 99,
                        },
                    },
                }));
            });
            expect(commits).toBe(commitsAfterSwitch);

            // Control 4: Removal / re-seed recovery.
            await act(async () => {
                storage.setState((state) => {
                    const nextSessions = { ...state.sessions };
                    delete nextSessions[OTHER_SESSION_ID];
                    return { sessions: nextSessions };
                });
            });
            expect(observed.current?.delegatedWork).toBeNull();

            await act(async () => {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [OTHER_SESSION_ID]: createSessionFixture({
                            id: OTHER_SESSION_ID,
                            serverId: OTHER_SERVER_ID,
                            seq: 50,
                            active: true,
                            thinking: true,
                            thinkingAt: 50_000,
                            metadata: otherMetadata,
                        }),
                    },
                }));
            });
            expect(observed.current?.delegatedWork).toEqual({
                sessionId: OTHER_SESSION_ID,
                serverId: OTHER_SERVER_ID,
                statusText: null,
                thinking: true,
            });
        } finally {
            await screen.unmount();
        }
    });

    it('proves all 4 controls on mounted useVoiceSurfaceTargetState: 0 deliveries/commits on unrelated or non-display edits, positive rename, Home/scope switch, and removal/re-seed recovery', async () => {
        registerVoiceAdapters([createLocalDirectVoiceAdapter()]);
        const voice = localDirectSettings();
        const addressA = { serverId: TARGET_SERVER_ID, sessionId: TARGET_SESSION_ID };
        const addressB = { serverId: OTHER_SERVER_ID, sessionId: OTHER_SESSION_ID };
        storage.setState((state) => ({
            sessions: {
                ...state.sessions,
                [TARGET_SESSION_ID]: createSessionFixture({
                    id: TARGET_SESSION_ID,
                    serverId: TARGET_SERVER_ID,
                    metadata: { ...createSessionFixture().metadata!, path: '/repo', host: 'box-1', name: 'Target work' },
                }),
                [OTHER_SESSION_ID]: createSessionFixture({
                    id: OTHER_SESSION_ID,
                    serverId: OTHER_SERVER_ID,
                    metadata: { ...createSessionFixture().metadata!, path: '/repo-b', host: 'box-2', name: 'Home B Target' },
                }),
                unrelated: createSessionFixture({
                    id: 'unrelated',
                    serverId: TARGET_SERVER_ID,
                    metadata: { ...createSessionFixture().metadata!, path: '/other', host: 'box-3', name: 'Other work' },
                }),
            },
        }));

        const { useVoiceSurfaceTargetState, useVoiceSurfaceTargetLabel } = await import('./useVoiceSurfaceTargetState');
        const delivery = observeStorageSubscriptionDeliveries();
        const observed: { current: (ReturnType<typeof useVoiceSurfaceTargetState> & { targetLabel: string | null }) | null } = { current: null };
        let commits = 0;
        function Probe(props: Readonly<{ address: { serverId: string; sessionId: string } }>) {
            const state = useVoiceSurfaceTargetState({
                pathname: '/',
                providerId: 'local_direct',
                sessionAddress: props.address,
                sessionId: props.address.sessionId,
                serverId: props.address.serverId,
                variant: 'session',
                voice,
            });
            observed.current = { ...state, targetLabel: useVoiceSurfaceTargetLabel(state.startSessionAddress) };
            return null;
        }
        const screen = await renderScreen(
            <React.Profiler id="voice-surface-target-probe" onRender={() => { commits += 1; }}>
                <Probe address={addressA} />
            </React.Profiler>,
        );

        try {
            expect(observed.current?.targetLabel).toBe('Target work');
            delivery.reset();
            const baselineCommits = commits;

            // Control 1: Unrelated session mutations + foreign Home list rows -> 0 storage deliveries & 0 commits.
            for (let index = 1; index <= 5; index += 1) {
                await act(async () => {
                    const prevOther = storage.getState().sessions.unrelated!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            unrelated: { ...prevOther, seq: index + 1, activeAt: index * 1_000 },
                        },
                        sessionListRowsByServerId: {
                            ...state.sessionListRowsByServerId,
                            'server-other': {
                                foreign: createSessionListRenderableSessionFixture({
                                    id: 'foreign',
                                    serverId: 'server-other',
                                    seq: index,
                                }),
                            },
                        },
                    }));
                });
            }

            expect(delivery.count).toBe(0);
            expect(commits).toBe(baselineCommits);

            // Non-display metadata edits on the target session keep the label stable without re-rendering.
            await act(async () => {
                const prevTarget = storage.getState().sessions[TARGET_SESSION_ID]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [TARGET_SESSION_ID]: {
                            ...prevTarget,
                            metadata: { ...prevTarget.metadata!, host: 'box-reconnected' },
                        },
                    },
                }));
            });

            expect(commits).toBe(baselineCommits);
            expect(observed.current?.targetLabel).toBe('Target work');

            // Control 2: Real rename updates targetLabel through a single scoped delivery.
            delivery.reset();
            await act(async () => {
                const prevTarget = storage.getState().sessions[TARGET_SESSION_ID]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [TARGET_SESSION_ID]: {
                            ...prevTarget,
                            metadata: { ...prevTarget.metadata!, name: 'Renamed Target' },
                        },
                    },
                }));
            });

            expect(observed.current?.targetLabel).toBe('Renamed Target');
            expect(delivery.count).toBe(1);
            const afterFirstRenameCommits = commits;
            expect(afterFirstRenameCommits).toBeGreaterThan(baselineCommits);

            delivery.reset();
            await act(async () => {
                const prevTarget = storage.getState().sessions[TARGET_SESSION_ID]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [TARGET_SESSION_ID]: {
                            ...prevTarget,
                            metadata: { ...prevTarget.metadata!, name: 'Renamed Target 2' },
                        },
                    },
                }));
            });

            expect(observed.current?.targetLabel).toBe('Renamed Target 2');
            expect(delivery.count).toBe(1);
            expect(commits).toBe(afterFirstRenameCommits + 1);

            // Control 3: Scope / Home switch moves targetLabel to OTHER_SERVER_ID / OTHER_SESSION_ID and detaches from old target.
            await screen.update(
                <React.Profiler id="voice-surface-target-probe" onRender={() => { commits += 1; }}>
                    <Probe address={addressB} />
                </React.Profiler>,
            );
            expect(observed.current?.targetLabel).toBe('Home B Target');

            delivery.reset();
            const commitsAfterSwitch = commits;
            await act(async () => {
                const prevOld = storage.getState().sessions[TARGET_SESSION_ID]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [TARGET_SESSION_ID]: {
                            ...prevOld,
                            metadata: { ...prevOld.metadata!, name: 'Old Home Rename Ignored' },
                        },
                    },
                }));
            });
            expect(delivery.count).toBe(0);
            expect(commits).toBe(commitsAfterSwitch);
            expect(observed.current?.targetLabel).toBe('Home B Target');

            // Control 4: Removal / re-seed recovery.
            await act(async () => {
                storage.setState((state) => {
                    const nextSessions = { ...state.sessions };
                    delete nextSessions[OTHER_SESSION_ID];
                    return { sessions: nextSessions };
                });
            });
            expect(observed.current?.targetLabel).toBeNull();

            await act(async () => {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [OTHER_SESSION_ID]: createSessionFixture({
                            id: OTHER_SESSION_ID,
                            serverId: OTHER_SERVER_ID,
                            metadata: { ...createSessionFixture().metadata!, path: '/repo-b', host: 'box-2', name: 'Reseeded Home B' },
                        }),
                    },
                }));
            });
            expect(observed.current?.targetLabel).toBe('Reseeded Home B');
        } finally {
            await screen.unmount();
            delivery.restore();
        }
    });
});
