import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/control/contract';
import { VOICE_CONVERSATION_SYSTEM_SESSION_KEY } from '@happier-dev/protocol/voice/sessionBinding';

import {
    createRootLayoutFeaturesResponse,
    createSessionFixture,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import {
    primeServerFeaturesSnapshot,
    resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { listServerProfiles } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { sessionRuntimeObservations } from '@/sync/domains/session/sessionRuntimeObservation';
import { resetSessionSurfaceVisibilityForTests } from '@/sync/domains/session/sessionSurfaceVisibility';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { getStorage, storage } from '@/sync/domains/state/storage';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { registerVoiceAdapters } from '@/voice/session/voiceAdapterRegistry';
import {
    resetVoiceSessionStoreForTests,
    setVoiceSessionSnapshot,
} from '@/voice/session/voiceSessionStore';
import {
    useVoiceAttemptControl,
    VOICE_ATTEMPT_IDLE_TARGET_GLOBAL,
    type VoiceAttemptControlProjection,
    type VoiceAttemptIdleTarget,
} from './useVoiceAttemptControl';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/' }).module;
});

const initialStorageState = getStorage().getState();
const initialBindingState = voiceSessionBindingStore.getState();
const SERVER_A = 'server-a';
const SERVER_B = 'server-b';
const SESSION_A = 'voice-attempt-session-a';
const SESSION_B = 'voice-attempt-session-b';

describe('useVoiceAttemptControl scoped session subscriptions (mounted React.Profiler)', () => {
    beforeEach(() => {
        getStorage().setState(initialStorageState, true);
        voiceSessionBindingStore.setState(initialBindingState, true);
        resetVoiceSessionStoreForTests();
        resetSessionSurfaceVisibilityForTests();
        sessionRuntimeObservations.clear();
        resetServerFeaturesClientForTests();
        const features = createRootLayoutFeaturesResponse();
        const serverIdsToPrime = new Set<string | undefined>([
            getActiveServerSnapshot().serverId || undefined,
            ...listServerProfiles().map((profile) => profile.id),
            SERVER_A,
            SERVER_B,
        ]);
        for (const serverId of serverIdsToPrime) {
            primeServerFeaturesSnapshot({
                serverId,
                snapshot: { status: 'ready', features },
            });
        }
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
        sessionRuntimeObservations.clear();
        resetServerFeaturesClientForTests();
        voiceSessionBindingStore.setState(initialBindingState, true);
        getStorage().setState(initialStorageState, true);
    });

    it('proves all 4 controls on mounted connected attempt: 0 commits on streaming ticks, real status transitions, target switch detach, and deleteSession/re-seed recovery', async () => {
        const now = Date.now();
        storage.setState((state) => ({
            ...state,
            isDataReady: true,
            profileScope: { serverId: SERVER_A, accountId: 'acct-voice-attempt' },
            settings: {
                ...state.settings,
                voice: voiceSettingsParse({
                    providerId: 'local_conversation',
                    ui: { activityFeedEnabled: false, scopeDefault: 'global' },
                }),
            },
            sessions: {
                ...state.sessions,
                [SESSION_A]: createSessionFixture({
                    id: SESSION_A,
                    serverId: SERVER_A,
                    seq: 1,
                    active: true,
                    presence: 'online',
                    activeAt: now,
                    updatedAt: now,
                    thinking: false,
                    thinkingAt: 0,
                    draft: '',
                    metadata: {
                        path: '/repo-a',
                        host: 'box-a',
                        name: 'Attempt Session A',
                        summary: { text: 'Initial summary A', updatedAt: now },
                    },
                }),
                [SESSION_B]: createSessionFixture({
                    id: SESSION_B,
                    serverId: SERVER_B,
                    seq: 1,
                    active: true,
                    presence: 'online',
                    activeAt: now,
                    updatedAt: now,
                    thinking: true,
                    thinkingAt: now,
                    draft: '',
                    metadata: {
                        path: '/repo-b',
                        host: 'box-b',
                        name: 'Attempt Session B',
                    },
                }),
            },
        }));

        const bindingA = {
            adapterId: 'local_conversation' as const,
            controlSessionId: SESSION_A,
            conversationSessionId: SESSION_A,
            conversationSessionAddress: { serverId: SERVER_A, sessionId: SESSION_A },
            targetSessionAddress: { serverId: SERVER_A, sessionId: SESSION_A },
            lifetime: 'runtime_attempt' as const,
            transcriptMode: 'synthetic' as const,
            updatedAt: now,
        };
        voiceSessionBindingStore.getState().bind(bindingA);
        setVoiceSessionSnapshot(
            {
                adapterId: 'local_conversation',
                sessionId: SESSION_A,
                status: 'connected',
                mode: 'listening',
                canStop: true,
            },
            bindingA,
            {
                accountScope: { serverId: SERVER_A, accountId: 'acct-voice-attempt' },
                targetSessionAddress: { serverId: SERVER_A, sessionId: SESSION_A },
                conversationScope: null,
            },
        );

        const observed: { current: VoiceAttemptControlProjection | null } = { current: null };
        let commits = 0;
        function Probe(props: Readonly<{ idleTarget: VoiceAttemptIdleTarget }>) {
            observed.current = useVoiceAttemptControl(props.idleTarget);
            return null;
        }
        const screen = await renderScreen(
            <React.Profiler id="voice-attempt-control-probe" onRender={() => { commits += 1; }}>
                <Probe idleTarget={VOICE_ATTEMPT_IDLE_TARGET_GLOBAL} />
            </React.Profiler>,
        );

        try {
            expect(observed.current?.live).toBe(true);
            expect(observed.current?.openConversationSessionId).toBe(SESSION_A);
            expect(observed.current?.statusCell).toBeNull();
            const baselineCommits = commits;

            // Control 1: Streaming ticks (seq, draft, updatedAt, activeAt while online, meaningfulActivityAt, metadata.summary) -> 0 commits.
            for (let index = 2; index <= 6; index += 1) {
                await act(async () => {
                    const prevA = storage.getState().sessions[SESSION_A]!;
                    const prevB = storage.getState().sessions[SESSION_B]!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_A]: {
                                ...prevA,
                                seq: index,
                                draft: `draft chunk ${index}`,
                                updatedAt: now + index * 100,
                                activeAt: now + index * 100,
                                meaningfulActivityAt: now + index * 100,
                                metadata: {
                                    ...prevA.metadata!,
                                    summary: { text: `Streaming summary ${index}`, updatedAt: now + index * 100 },
                                },
                            },
                            [SESSION_B]: {
                                ...prevB,
                                seq: index + 10,
                                updatedAt: now + index * 200,
                            },
                        },
                    }));
                });
            }

            expect(commits).toBe(baselineCommits);
            expect(observed.current?.statusCell).toBeNull();

            // Control 2: Real status transitions (thinking -> 'working'; pending permission request -> 'needs_you') trigger >= 1 commit with exact output.
            await act(async () => {
                const prevA = storage.getState().sessions[SESSION_A]!;
                const thinkingAt = Date.now();
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevA,
                            thinking: true,
                            thinkingAt,
                        },
                    },
                }));
            });

            expect(commits).toBeGreaterThanOrEqual(baselineCommits + 1);
            expect(observed.current?.statusCell).toBe('working');

            const commitsAfterWorking = commits;
            await act(async () => {
                const prevA = storage.getState().sessions[SESSION_A]!;
                const reqAt = Date.now();
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevA,
                            pendingPermissionRequestCount: 1,
                            pendingUserActionRequestCount: 0,
                            pendingRequestObservedAt: reqAt,
                            agentState: {
                                requests: {
                                    'perm-1': {
                                        tool: 'Bash',
                                        kind: 'permission',
                                        arguments: { command: 'ls' },
                                        createdAt: reqAt,
                                    },
                                },
                                completedRequests: null,
                            },
                        },
                    },
                }));
            });

            expect(commits).toBeGreaterThanOrEqual(commitsAfterWorking + 1);
            expect(observed.current?.statusCell).toBe('needs_you');

            // Control 3: Target session switch to SESSION_B updates status cleanly and detaches from old SESSION_A (0 commits on old session changes).
            const bindingB = {
                adapterId: 'local_conversation' as const,
                controlSessionId: SESSION_B,
                conversationSessionId: SESSION_B,
                conversationSessionAddress: { serverId: SERVER_B, sessionId: SESSION_B },
                targetSessionAddress: { serverId: SERVER_B, sessionId: SESSION_B },
                lifetime: 'runtime_attempt' as const,
                transcriptMode: 'synthetic' as const,
                updatedAt: now + 1_000,
            };
            await act(async () => {
                voiceSessionBindingStore.getState().bind(bindingB);
                setVoiceSessionSnapshot(
                    {
                        adapterId: 'local_conversation',
                        sessionId: SESSION_B,
                        status: 'connected',
                        mode: 'listening',
                        canStop: true,
                    },
                    bindingB,
                    {
                        accountScope: { serverId: SERVER_B, accountId: 'acct-voice-attempt' },
                        targetSessionAddress: { serverId: SERVER_B, sessionId: SESSION_B },
                        conversationScope: null,
                    },
                );
            });

            expect(observed.current?.openConversationSessionId).toBe(SESSION_B);
            expect(observed.current?.statusCell).toBe('working');

            const commitsAfterSwitch = commits;
            await act(async () => {
                const prevOld = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevOld,
                            seq: 99,
                            draft: 'old draft ignored',
                            thinking: false,
                            pendingPermissionRequestCount: 0,
                            pendingRequestObservedAt: null,
                            agentState: null,
                        },
                    },
                }));
            });

            expect(commits).toBe(commitsAfterSwitch);
            expect(observed.current?.statusCell).toBe('working');

            // Control 4: Removal via canonical deleteSession & re-seed recovery.
            await act(async () => {
                storage.getState().deleteSession(SESSION_B, SERVER_B);
            });
            expect(observed.current?.statusCell).toBeNull();

            await act(async () => {
                const reseededAt = Date.now();
                storage.getState().applySessions([
                    createSessionFixture({
                        id: SESSION_B,
                        serverId: SERVER_B,
                        seq: 40,
                        active: true,
                        presence: 'online',
                        activeAt: reseededAt,
                        updatedAt: reseededAt,
                        thinking: true,
                        thinkingAt: reseededAt,
                        metadata: {
                            path: '/repo-b',
                            host: 'box-b',
                            name: 'Reseeded Session B',
                        },
                    }),
                ]);
            });
            expect(observed.current?.statusCell).toBe('working');

            const commitsAfterReseed = commits;
            for (let index = 41; index <= 43; index += 1) {
                await act(async () => {
                    const prevB = storage.getState().sessions[SESSION_B]!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_B]: {
                                ...prevB,
                                seq: index,
                                draft: `reseed draft ${index}`,
                                updatedAt: Date.now() + index,
                                metadata: {
                                    ...prevB.metadata!,
                                    summary: { text: `Reseed summary ${index}`, updatedAt: Date.now() + index },
                                },
                            },
                        },
                    }));
                });
            }
            expect(commits).toBe(commitsAfterReseed);
        } finally {
            await screen.unmount();
        }
    });

    it('proves all 4 controls on target custody selector: 0 commits on streaming ticks, custody transition hides target, target switch detaches, and deleteSession/re-seed recovers', async () => {
        const now = Date.now();
        const scopeA = { serverId: SERVER_A, accountId: 'acct-custody' };
        const scopeB = { serverId: SERVER_B, accountId: 'acct-custody' };
        storage.setState((state) => ({
            ...state,
            isDataReady: true,
            profileScope: scopeA,
            settings: {
                ...state.settings,
                voice: voiceSettingsParse({
                    providerId: 'local_conversation',
                    ui: { activityFeedEnabled: false, scopeDefault: 'global' },
                }),
            },
            sessions: {
                ...state.sessions,
                [SESSION_A]: createSessionFixture({
                    id: SESSION_A,
                    serverId: SERVER_A,
                    seq: 1,
                    active: true,
                    presence: 'online',
                    activeAt: now,
                    updatedAt: now,
                    metadata: {
                        path: '/repo-a',
                        host: 'box-a',
                        name: 'Target A',
                    },
                }),
                [SESSION_B]: createSessionFixture({
                    id: SESSION_B,
                    serverId: SERVER_B,
                    seq: 1,
                    active: true,
                    presence: 'online',
                    activeAt: now,
                    updatedAt: now,
                    metadata: {
                        path: '/repo-b',
                        host: 'box-b',
                        name: 'Target B',
                    },
                }),
            },
        }));

        const bindingA = {
            adapterId: 'local_conversation' as const,
            controlSessionId: SESSION_A,
            conversationSessionId: SESSION_A,
            conversationSessionAddress: { serverId: SERVER_A, sessionId: SESSION_A },
            targetSessionAddress: { serverId: SERVER_A, sessionId: SESSION_A },
            lifetime: 'runtime_attempt' as const,
            transcriptMode: 'synthetic' as const,
            updatedAt: now,
        };
        setVoiceSessionSnapshot(
            {
                adapterId: 'local_conversation',
                sessionId: SESSION_A,
                status: 'connected',
                mode: 'listening',
                canStop: true,
            },
            bindingA,
            {
                accountScope: scopeA,
                targetSessionAddress: { serverId: SERVER_A, sessionId: SESSION_A },
                conversationScope: null,
            },
        );
        setVoiceSessionSnapshot({
            adapterId: null,
            sessionId: null,
            status: 'disconnected',
            mode: 'idle',
            canStop: false,
        });

        const observed: { current: VoiceAttemptControlProjection | null } = { current: null };
        let commits = 0;
        function Probe(props: Readonly<{ idleTarget: VoiceAttemptIdleTarget }>) {
            observed.current = useVoiceAttemptControl(props.idleTarget);
            return null;
        }
        const screen = await renderScreen(
            <React.Profiler id="voice-attempt-target-custody-probe" onRender={() => { commits += 1; }}>
                <Probe idleTarget={VOICE_ATTEMPT_IDLE_TARGET_GLOBAL} />
            </React.Profiler>,
        );

        try {
            expect(observed.current?.targetSessionAddress).toEqual({ serverId: SERVER_A, sessionId: SESSION_A });
            const baselineCommits = commits;

            // Control 1: Streaming ticks on ended target session -> 0 commits.
            for (let index = 2; index <= 6; index += 1) {
                await act(async () => {
                    const prevA = storage.getState().sessions[SESSION_A]!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_A]: {
                                ...prevA,
                                seq: index,
                                draft: `target draft ${index}`,
                                updatedAt: now + index * 100,
                                activeAt: now + index * 100,
                                metadata: {
                                    ...prevA.metadata!,
                                    summary: { text: `Target summary ${index}`, updatedAt: now + index * 100 },
                                },
                            },
                        },
                    }));
                });
            }
            expect(commits).toBe(baselineCommits);
            expect(observed.current?.targetSessionAddress).toEqual({ serverId: SERVER_A, sessionId: SESSION_A });

            // Control 2: Real custody metadata transition hides targetSessionAddress immediately.
            await act(async () => {
                const prevA = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevA,
                            metadata: {
                                ...prevA.metadata!,
                                ...buildSystemSessionMetadataV1({
                                    key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY,
                                    hidden: true,
                                }),
                            },
                        },
                    },
                }));
            });
            expect(commits).toBeGreaterThanOrEqual(baselineCommits + 1);
            expect(observed.current?.targetSessionAddress).toBeNull();

            // Control 3: Switch ended target to SESSION_B and verify old SESSION_A changes cause 0 commits.
            const bindingB = {
                adapterId: 'local_conversation' as const,
                controlSessionId: SESSION_B,
                conversationSessionId: SESSION_B,
                conversationSessionAddress: { serverId: SERVER_B, sessionId: SESSION_B },
                targetSessionAddress: { serverId: SERVER_B, sessionId: SESSION_B },
                lifetime: 'runtime_attempt' as const,
                transcriptMode: 'synthetic' as const,
                updatedAt: now + 1_000,
            };
            await act(async () => {
                storage.setState({ profileScope: scopeB });
                setVoiceSessionSnapshot(
                    {
                        adapterId: 'local_conversation',
                        sessionId: SESSION_B,
                        status: 'connected',
                        mode: 'listening',
                        canStop: true,
                    },
                    bindingB,
                    {
                        accountScope: scopeB,
                        targetSessionAddress: { serverId: SERVER_B, sessionId: SESSION_B },
                        conversationScope: null,
                    },
                );
                setVoiceSessionSnapshot({
                    adapterId: null,
                    sessionId: null,
                    status: 'disconnected',
                    mode: 'idle',
                    canStop: false,
                });
            });
            expect(observed.current?.targetSessionAddress).toEqual({ serverId: SERVER_B, sessionId: SESSION_B });

            const commitsAfterSwitch = commits;
            await act(async () => {
                const prevOld = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevOld,
                            seq: 120,
                            metadata: {
                                path: '/repo-a',
                                host: 'box-a',
                                name: 'Target A Restored',
                            },
                        },
                    },
                }));
            });
            expect(commits).toBe(commitsAfterSwitch);
            expect(observed.current?.targetSessionAddress).toEqual({ serverId: SERVER_B, sessionId: SESSION_B });

            // Control 4: Removal via deleteSession & re-seed with hidden custody metadata recovers cleanly.
            await act(async () => {
                storage.getState().deleteSession(SESSION_B, SERVER_B);
            });
            expect(observed.current?.targetSessionAddress).toEqual({ serverId: SERVER_B, sessionId: SESSION_B });

            await act(async () => {
                storage.getState().applySessions([
                    createSessionFixture({
                        id: SESSION_B,
                        serverId: SERVER_B,
                        seq: 30,
                        active: true,
                        presence: 'online',
                        metadata: {
                            path: '/repo-b',
                            host: 'box-b',
                            ...buildSystemSessionMetadataV1({
                                key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY,
                                hidden: true,
                            }),
                        },
                    }),
                ]);
            });
            expect(observed.current?.targetSessionAddress).toBeNull();
        } finally {
            await screen.unmount();
        }
    });
});
