import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    CURRENT_SESSION_PRESENTATION_AGENT_STATE_KEY,
    CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD,
    CURRENT_SESSION_PRESENTATION_UNBIND_RPC_METHOD,
} from '@happier-dev/protocol/sessions';
import {
    createSessionFixture,
    flushHookEffects,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import {
    resetSessionSurfaceVisibilityForTests,
    retainVisibleSessionListSurfaces,
    setFocusedSessionId,
} from '@/sync/domains/session/sessionSurfaceVisibility';
import { storage } from '@/sync/domains/state/storage';

const sessionRpc = vi.hoisted(() => vi.fn());
const activeScopeState = vi.hoisted(() => ({
    value: null as Readonly<{ serverId: string; accountId: string }> | null,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return await createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return await createUnistylesMock();
});
vi.mock('@/platform/randomUUID', () => ({ randomUUID: () => 'client-scope-cost-1' }));
vi.mock('@/sync/domains/scope/activeServerAccountScope', () => ({
    getActiveServerAccountScope: () => activeScopeState.value,
    captureActiveServerAccountScopeLifetime: () => {
        const captured = activeScopeState.value;
        if (!captured) return null;
        return {
            scope: captured,
            isCurrent: () => activeScopeState.value?.serverId === captured.serverId
                && activeScopeState.value?.accountId === captured.accountId,
            onRetire: () => ({ dispose: () => {} }),
        };
    },
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope', () => ({
    sessionRpcWithPreferredSessionScope: (input: unknown) => sessionRpc(input),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { CurrentSessionPresentationRuntime } from './CurrentSessionPresentationRuntime';
import {
    registerSessionComposerPresentationTarget,
    type ComposerPresentationTarget,
} from './sessionComposerPresentationTargets';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initialStorage = storage.getState();

function createComposerTarget(sessionId: string): ComposerPresentationTarget {
    let revision = 1;
    let text = '';
    return {
        readRevision: () => revision,
        replace: (next, expectedRevision) => {
            if (expectedRevision !== revision) return revision;
            text = next;
            revision += 1;
            return revision;
        },
        readSnapshot: () => ({
            revision,
            ref: { kind: 'session', sessionId },
            text,
            references: [],
            attachments: [],
            layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: {
                focused: true,
                editable: true,
                submittable: true,
                submitting: false,
                running: false,
            },
        }),
        commitDocument: (input) => {
            if (input.expectedRevision !== revision) {
                return { status: 'conflict' as const, currentRevision: revision };
            }
            text = input.mutation.text;
            revision += 1;
            return { status: 'applied' as const, revision };
        },
    };
}

afterEach(async () => {
    vi.restoreAllMocks();
    await standardCleanup();
    resetSessionSurfaceVisibilityForTests();
    activeScopeState.value = null;
    sessionRpc.mockReset();
    storage.setState(initialStorage, true);
});

describe('CurrentSessionPresentationRuntime subscription scope cost contract', () => {
    it('binds once while a mounted Session still shows its previous host, then reacts to a new host', async () => {
        const serverId = 'home-presentation-host-echo';
        const sessionId = 'pres-host-echo';
        const scope = { serverId, accountId: 'acct-host-echo' };
        activeScopeState.value = scope;
        storage.setState({ profileScope: scope, sessions: {} });
        const hostState = (hostNonce: string) => ({
            [CURRENT_SESSION_PRESENTATION_AGENT_STATE_KEY]: { v: 1 as const, hostNonce, revision: 1, statuses: [], widgets: [] },
        });
        storage.getState().applySessions([createSessionFixture({ id: sessionId, active: true, serverId,
            agentState: hostState('previous-host') })]);
        setFocusedSessionId(sessionId, serverId);
        const unregister = registerSessionComposerPresentationTarget({ serverId, sessionId }, createComposerTarget(sessionId));
        let hostNonce = 'live-host';
        sessionRpc.mockImplementation(async ({ method }) => method === CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD
            ? { status: 'bound', sessionId, hostNonce, revision: 1 }
            : { status: 'retired' });
        const bindCount = () => sessionRpc.mock.calls.filter(([input]) =>
            input.method === CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD).length;
        const updateSession = async (nonce: string) => {
            await act(async () => {
                const session = storage.getState().sessions[sessionId]!;
                storage.getState().applySessions([{ ...session, seq: session.seq + 1, thinking: !session.thinking,
                    agentStateVersion: (session.agentStateVersion ?? 1) + 1, agentState: hostState(nonce) }]);
            });
            await flushHookEffects({ cycles: 4, turns: 2 });
        };
        const screen = await renderScreen(<CurrentSessionPresentationRuntime />);
        try {
            await flushHookEffects({ cycles: 4, turns: 2 });
            expect(bindCount()).toBe(1);
            for (let update = 0; update < 5; update += 1) await updateSession('previous-host');
            expect(bindCount()).toBe(1);
            await updateSession('live-host');
            expect(bindCount()).toBe(1);
            hostNonce = 'next-host';
            await updateSession('next-host');
            expect(bindCount()).toBe(2);
        } finally {
            await screen.unmount();
            unregister();
        }
    });

    it.each([2, 20])('keeps list-display membership from scanning %i live Sessions', async count => {
        const scope = { serverId: 'history-presentation-home', accountId: 'history-account' };
        activeScopeState.value = scope;
        const sessions = Object.fromEntries(Array.from({ length: count }, (_, index) => {
            const session = createSessionFixture({ id: `session-${index}`, serverId: scope.serverId, active: true });
            return [session.id, session];
        }));
        let scans = 0;
        storage.setState({
            profileScope: scope,
            sessions: new Proxy(sessions, { ownKeys(target) { scans++; return Reflect.ownKeys(target); } }),
        });
        const screen = await renderScreen(<CurrentSessionPresentationRuntime />);
        try {
            const before = scans;
            const release = retainVisibleSessionListSurfaces([{ serverId: scope.serverId, sessionId: 'history-row' }], 'list-display');
            release();
            expect.soft(scans - before).toBe(0);
            const beforeFocus = scans;
            setFocusedSessionId('session-0', scope.serverId);
            expect(scans).toBeGreaterThan(beforeFocus);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps 0 commits, 0 list-row wakes, and 0 full-session scans on unrelated churn while preserving changed-row, scope-switch, and recovery controls', async () => {
        const serverId1 = 'home-presentation-cost-1';
        const serverId2 = 'home-presentation-cost-2';
        activeScopeState.value = { serverId: serverId1, accountId: 'acct-cost-1' };
        storage.setState({
            profileScope: { serverId: serverId1, accountId: 'acct-cost-1' },
            sessions: {},
        });

        const sessionsHome1 = Array.from({ length: 40 }, (_, index) => createSessionFixture({
            id: `pres-session-${index}`,
            active: true,
            serverId: serverId1,
            metadata: { path: `/w/${index}`, host: 'devbox', homeDir: '/u', machineId: 'm1' } as never,
        }));
        storage.getState().applySessions(sessionsHome1);

        let bindSequence = 0;
        sessionRpc.mockImplementation(async (input: Readonly<{ method: string; sessionId: string; serverId?: string }>) => {
            if (input.method === CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD) {
                bindSequence += 1;
                return {
                    status: 'bound',
                    sessionId: input.sessionId,
                    hostNonce: `host-${bindSequence}`,
                    revision: bindSequence,
                };
            }
            if (input.method === CURRENT_SESSION_PRESENTATION_UNBIND_RPC_METHOD) {
                return { status: 'retired' };
            }
            throw new Error(`Unexpected session presentation RPC: ${input.method}`);
        });

        let commits = 0;
        let runtimeStorageWakes = 0;
        let runtimeFullSessionScans = 0;
        let inRuntimeListener = 0;

        const originalSubscribe = storage.subscribe.bind(storage);
        vi.spyOn(storage, 'subscribe').mockImplementation((listener, scope) => (
            originalSubscribe((state, previous) => {
                runtimeStorageWakes += 1;
                inRuntimeListener += 1;
                try {
                    listener(state, previous);
                } finally {
                    inRuntimeListener -= 1;
                }
            }, scope)
        ));
        const originalObjectValues = Object.values;
        vi.spyOn(Object, 'values').mockImplementation((target: unknown) => {
            if (inRuntimeListener > 0 && target === storage.getState().sessions) {
                runtimeFullSessionScans += 1;
            }
            return originalObjectValues(target as object);
        });

        const screen = await renderScreen(
            <React.Profiler id="current-session-presentation-runtime" onRender={() => { commits += 1; }}>
                <CurrentSessionPresentationRuntime />
            </React.Profiler>,
        );

        let unregisterHome1: (() => void) | null = null;
        let unregisterHome2: (() => void) | null = null;
        try {
            await flushHookEffects({ cycles: 3, turns: 2 });

            // 1. Unrelated churn control:
            //    (a) 10 list-row / list-index writes (including secondary Home rows) must produce 0 runtime wakes & 0 commits.
            //    (b) 10 streaming applySessions writes on an unrelated background session must produce 0 full-map scans & 0 commits.
            commits = 0;
            runtimeStorageWakes = 0;
            runtimeFullSessionScans = 0;

            const bgSession = storage.getState().sessions['pres-session-1']!;
            const bgRow = buildSessionListRenderableFromSession(bgSession);
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    storage.setState((state) => ({
                        ...state,
                        sessionListRowsByServerId: {
                            ...state.sessionListRowsByServerId,
                            [serverId2]: {
                                ...(state.sessionListRowsByServerId[serverId2] ?? {}),
                                'secondary-row': { ...bgRow, id: 'secondary-row', serverId: serverId2, updatedAt: 5_000 + step },
                            },
                        },
                        sessionListIndexByServerId: {
                            ...state.sessionListIndexByServerId,
                            [serverId2]: [],
                        },
                    }));
                });
            }
            expect(runtimeStorageWakes).toBe(0);
            expect(runtimeFullSessionScans).toBe(0);
            expect(commits).toBe(0);

            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    const liveBg = storage.getState().sessions['pres-session-1']!;
                    storage.getState().applySessions([{
                        ...liveBg,
                        thinking: step % 2 === 1,
                        seq: liveBg.seq + 1,
                        updatedAt: 6_000 + step * 10,
                        activeAt: 6_000 + step * 10,
                    }]);
                });
            }
            expect(runtimeFullSessionScans).toBe(0);
            expect(commits).toBe(0);
            expect(sessionRpc).not.toHaveBeenCalled();

            // 2. Changed-row positive control: mounting a composer target binds immediately, and a 1-step delta
            //    daemon hostNonce replacement on that exact session rebinds in O(1) with 0 full-map scans.
            setFocusedSessionId('pres-session-0', serverId1);
            unregisterHome1 = registerSessionComposerPresentationTarget(
                { serverId: serverId1, sessionId: 'pres-session-0' },
                createComposerTarget('pres-session-0'),
            );
            await flushHookEffects({ cycles: 4, turns: 2 });
            expect(sessionRpc.mock.calls.filter(([input]) => (
                (input as Readonly<{ method: string; sessionId: string }>).method === CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD
                && (input as Readonly<{ sessionId: string }>).sessionId === 'pres-session-0'
            ))).toHaveLength(1);

            runtimeFullSessionScans = 0;
            await act(async () => {
                const liveBound = storage.getState().sessions['pres-session-0']!;
                storage.getState().applySessions([{
                    ...liveBound,
                    seq: liveBound.seq + 1,
                    updatedAt: 9_000,
                    agentStateVersion: (liveBound.agentStateVersion ?? 1) + 1,
                    agentState: {
                        [CURRENT_SESSION_PRESENTATION_AGENT_STATE_KEY]: {
                            v: 1,
                            hostNonce: 'host-replacement-2',
                            revision: 2,
                            statuses: [],
                            widgets: [],
                        },
                    },
                }]);
            });
            await flushHookEffects({ cycles: 4, turns: 2 });
            expect(runtimeFullSessionScans).toBe(0);
            expect(sessionRpc.mock.calls.filter(([input]) => (
                (input as Readonly<{ method: string; sessionId: string }>).method === CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD
                && (input as Readonly<{ sessionId: string }>).sessionId === 'pres-session-0'
            ))).toHaveLength(2);

            // 3. Scope / Home switch control: switching active Account/Home retires home-1 binding, binds home-2
            //    focused session cleanly, and keeps 0 list-row wakes & 0 full scans on subsequent churn.
            const home2Session = createSessionFixture({
                id: 'pres-home2-session-0',
                active: true,
                serverId: serverId2,
                metadata: { path: '/w/home2', host: 'buildbox', homeDir: '/u', machineId: 'm2' } as never,
            });
            const home2BgSession = createSessionFixture({
                id: 'pres-home2-bg-1',
                active: true,
                serverId: serverId2,
                metadata: { path: '/w/home2-bg', host: 'buildbox', homeDir: '/u', machineId: 'm2' } as never,
            });
            setFocusedSessionId('pres-home2-session-0', serverId2);
            unregisterHome2 = registerSessionComposerPresentationTarget(
                { serverId: serverId2, sessionId: 'pres-home2-session-0' },
                createComposerTarget('pres-home2-session-0'),
            );

            commits = 0;
            await act(async () => {
                activeScopeState.value = { serverId: serverId2, accountId: 'acct-cost-2' };
                storage.setState((state) => ({
                    ...state,
                    profileScope: { serverId: serverId2, accountId: 'acct-cost-2' },
                }));
                storage.getState().applySessions([home2Session, home2BgSession]);
            });
            await flushHookEffects({ cycles: 4, turns: 2 });
            expect(commits).toBeGreaterThan(0);
            expect(sessionRpc.mock.calls.some(([input]) => (
                (input as Readonly<{ method: string; sessionId: string }>).method === CURRENT_SESSION_PRESENTATION_UNBIND_RPC_METHOD
                && (input as Readonly<{ sessionId: string }>).sessionId === 'pres-session-0'
            ))).toBe(true);
            expect(sessionRpc.mock.calls.some(([input]) => (
                (input as Readonly<{ method: string; sessionId: string; serverId?: string }>).method === CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD
                && (input as Readonly<{ sessionId: string }>).sessionId === 'pres-home2-session-0'
                && (input as Readonly<{ serverId?: string }>).serverId === serverId2
            ))).toBe(true);

            commits = 0;
            runtimeStorageWakes = 0;
            runtimeFullSessionScans = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.setState((state) => ({
                        ...state,
                        sessionListRowsByServerId: {
                            ...state.sessionListRowsByServerId,
                            [serverId1]: {
                                ...(state.sessionListRowsByServerId[serverId1] ?? {}),
                                'home1-row': { ...bgRow, id: 'home1-row', serverId: serverId1, updatedAt: 10_000 + step },
                            },
                        },
                    }));
                });
            }
            expect(runtimeStorageWakes).toBe(0);
            expect(commits).toBe(0);
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    const liveHome2Bg = storage.getState().sessions['pres-home2-bg-1']!;
                    storage.getState().applySessions([{
                        ...liveHome2Bg,
                        thinking: step % 2 === 1,
                        seq: liveHome2Bg.seq + 1,
                        updatedAt: 11_000 + step * 10,
                    }]);
                });
            }
            expect(runtimeFullSessionScans).toBe(0);
            expect(commits).toBe(0);

            // 4. Recovery control: deleting the bound session retires it (UNBIND); re-applying recovers BIND
            //    cleanly and returns to 0 list-row wakes, 0 full-session scans, and 0 commits on churn.
            const unbindsBeforeDelete = sessionRpc.mock.calls.filter(([input]) => (
                (input as Readonly<{ method: string; sessionId: string }>).method === CURRENT_SESSION_PRESENTATION_UNBIND_RPC_METHOD
                && (input as Readonly<{ sessionId: string }>).sessionId === 'pres-home2-session-0'
            )).length;
            await act(async () => {
                storage.getState().deleteSession('pres-home2-session-0', serverId2);
            });
            await flushHookEffects({ cycles: 4, turns: 2 });
            expect(sessionRpc.mock.calls.filter(([input]) => (
                (input as Readonly<{ method: string; sessionId: string }>).method === CURRENT_SESSION_PRESENTATION_UNBIND_RPC_METHOD
                && (input as Readonly<{ sessionId: string }>).sessionId === 'pres-home2-session-0'
            ))).toHaveLength(unbindsBeforeDelete + 1);

            const bindsBeforeReseed = sessionRpc.mock.calls.filter(([input]) => (
                (input as Readonly<{ method: string; sessionId: string }>).method === CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD
                && (input as Readonly<{ sessionId: string }>).sessionId === 'pres-home2-session-0'
            )).length;
            await act(async () => {
                storage.getState().applySessions([{
                    ...home2Session,
                    seq: 50,
                    updatedAt: 20_000,
                }]);
            });
            await flushHookEffects({ cycles: 4, turns: 2 });
            expect(sessionRpc.mock.calls.filter(([input]) => (
                (input as Readonly<{ method: string; sessionId: string }>).method === CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD
                && (input as Readonly<{ sessionId: string }>).sessionId === 'pres-home2-session-0'
            ))).toHaveLength(bindsBeforeReseed + 1);

            commits = 0;
            runtimeStorageWakes = 0;
            runtimeFullSessionScans = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    const liveHome2Bg = storage.getState().sessions['pres-home2-bg-1']!;
                    storage.getState().applySessions([{
                        ...liveHome2Bg,
                        thinking: step % 2 === 1,
                        seq: liveHome2Bg.seq + 1,
                        updatedAt: 21_000 + step * 10,
                    }]);
                });
            }
            expect(runtimeFullSessionScans).toBe(0);
            expect(commits).toBe(0);
        } finally {
            unregisterHome1?.();
            unregisterHome2?.();
            await screen.unmount();
        }
    });
});
