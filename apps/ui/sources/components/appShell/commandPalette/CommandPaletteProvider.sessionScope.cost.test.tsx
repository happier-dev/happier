import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { KeyboardShortcutHandlers } from '@/keyboard';
import { storage } from '@/sync/domains/state/storage';

const testState = vi.hoisted(() => ({
    routerPush: vi.fn(),
    keyboardHandlers: null as KeyboardShortcutHandlers | null,
    segments: [] as string[],
}));

const buildCommandPaletteCommandsSpy = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' } });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        router: { push: testState.routerPush },
        segments: () => testState.segments,
    }).module;
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ logout: vi.fn(async () => {}) }),
}));

vi.mock('@/hooks/session/useNavigateToSession', () => ({
    useNavigateToSession: () => vi.fn(),
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));

vi.mock('@/hooks/server/useFeatureDecision', async () => {
    const { createServerFeatureDecisionMock } = await import('@/dev/testkit/mocks/serverFeatureDecisions');
    return createServerFeatureDecisionMock();
});

vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: () => ({
        execute: vi.fn(async () => ({ ok: true, result: {} })),
    }),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
    resolvePreferredServerIdForSessionId: () => null,
}));

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/desktopHost')>()),
    isDesktopHost: () => false,
    desktopHostKind: () => null,
}));

vi.mock('@/activity/adapters/desktop/runtime/desktopActivityOverlayBridge', () => ({
    resetDesktopActivityOverlayPosition: vi.fn(async () => {}),
}));

vi.mock('@/components/settings/pets/petSettingsCommandEvents', () => ({
    requestCodexPetRefresh: vi.fn(),
}));

vi.mock('@/keyboard', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/keyboard')>();
    return {
        ...actual,
        KeyboardShortcutProvider: ({ children, handlers }: React.PropsWithChildren<{
            handlers: KeyboardShortcutHandlers;
        }>) => {
            testState.keyboardHandlers = handlers;
            return React.createElement('KeyboardShortcutProvider', null, children);
        },
    };
});

vi.mock('./buildCommandPaletteCommands', async () => {
    const actual = await vi.importActual<typeof import('./buildCommandPaletteCommands')>('./buildCommandPaletteCommands');
    return {
        ...actual,
        buildCommandPaletteCommands: ((params: Parameters<typeof actual.buildCommandPaletteCommands>[0]) => {
            buildCommandPaletteCommandsSpy(params);
            return actual.buildCommandPaletteCommands(params);
        }) satisfies typeof actual.buildCommandPaletteCommands,
    };
});

// Keep cold module transformation outside interaction assertions.
await import('@/components/appShell/search/UniversalSearchModal');

async function flushMicrotasks(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe('CommandPaletteProvider session subscription scope cost contract', () => {
    const baselineState = storage.getState();

    beforeEach(() => {
        vi.clearAllMocks();
        testState.keyboardHandlers = null;
        testState.segments = [];
        storage.setState(baselineState, true);
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(baselineState, true);
        vi.restoreAllMocks();
    });

    it('avoids global sessions wakes when closed, open without a Session, or open on another Session, while tracking active Session fact changes, target switches, and removal/re-seed', async () => {
        const { Modal } = await import('@/modal');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');
        const { useUniversalSearchRuntime } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');

        const targetSession = createSessionFixture({
            id: 'session-target',
            serverId: 'home-a',
            updatedAt: 100,
            metadata: { name: 'Target Session', path: '/work/target', host: 'box-a' },
        });
        const siblingSession = createSessionFixture({
            id: 'session-sibling',
            serverId: 'home-a',
            updatedAt: 100,
            metadata: { name: 'Sibling Session', path: '/work/sibling', host: 'box-a' },
        });
        const secondSession = createSessionFixture({
            id: 'session-second',
            serverId: 'home-b',
            updatedAt: 100,
            metadata: { name: 'Second Session', path: '/work/second', host: 'box-b' },
        });

        storage.setState({
            profileScope: { serverId: 'home-a', accountId: 'account-a' },
            sessions: {
                [targetSession.id]: targetSession,
                [siblingSession.id]: siblingSession,
                [secondSession.id]: secondSession,
            },
        });

        const realSubscribe = storage.subscribe.bind(storage);
        let sessionSubscriberWakes = 0;
        vi.spyOn(storage, 'subscribe').mockImplementation((listener, scope) => {
            const watchesSessions = scope === undefined || scope.sessions !== undefined;
            if (!watchesSessions) {
                return realSubscribe(listener, scope);
            }
            return realSubscribe((state, previous) => {
                sessionSubscriberWakes += 1;
                listener(state, previous);
            }, scope);
        });

        let runtime: ReturnType<typeof useUniversalSearchRuntime> | null = null;
        function RuntimeCapture() {
            runtime = useUniversalSearchRuntime();
            return null;
        }

        let profilerCommits = 0;
        const onRender: React.ProfilerOnRenderCallback = () => {
            profilerCommits += 1;
        };

        await renderScreen(
            <React.Profiler id="command-palette-provider" onRender={onRender}>
                <CommandPaletteProvider>
                    <RuntimeCapture />
                </CommandPaletteProvider>
            </React.Profiler>,
        );
        expect(runtime).not.toBeNull();

        const mutateSession = async (
            sessionId: string,
            patch: Partial<ReturnType<typeof createSessionFixture>>,
        ) => {
            await act(async () => {
                const prev = storage.getState().sessions;
                const existing = prev[sessionId];
                if (!existing) return;
                storage.setState({
                    sessions: {
                        ...prev,
                        [sessionId]: { ...existing, ...patch },
                    },
                });
            });
        };

        const closeOpenPalette = async () => {
            const lastShowCall = vi.mocked(Modal.show).mock.lastCall?.[0];
            expect(lastShowCall?.onRequestClose).toBeTypeOf('function');
            await act(async () => {
                lastShowCall?.onRequestClose?.();
            });
        };

        // Control 1a: closed palette receives 0 session subscriber wakes and 0 Profiler commits on churn.
        sessionSubscriberWakes = 0;
        profilerCommits = 0;
        for (let tick = 1; tick <= 4; tick += 1) {
            await mutateSession(siblingSession.id, { updatedAt: 100 + tick, seq: tick, thinking: tick % 2 === 1 });
        }
        expect(sessionSubscriberWakes).toBe(0);
        expect(profilerCommits).toBe(0);

        // Control 1b: open palette with NO activeSessionId (Home/global scope) must not subscribe to sessions.
        await act(async () => {
            runtime!.open(undefined, {
                accountId: 'account-a',
                serverId: 'home-a',
                sessionId: null,
                machineId: null,
                rootPath: null,
            });
        });
        await flushMicrotasks();

        sessionSubscriberWakes = 0;
        profilerCommits = 0;
        vi.mocked(Modal.update).mockClear();
        buildCommandPaletteCommandsSpy.mockClear();

        for (let tick = 1; tick <= 4; tick += 1) {
            await mutateSession(siblingSession.id, {
                updatedAt: 200 + tick,
                metadata: { ...siblingSession.metadata!, name: `Sibling ${tick}` },
            });
        }
        expect(sessionSubscriberWakes).toBe(0);
        expect(vi.mocked(Modal.update)).toHaveBeenCalledTimes(0);
        expect(buildCommandPaletteCommandsSpy).toHaveBeenCalledTimes(0);
        expect(profilerCommits).toBe(0);

        await closeOpenPalette();

        // Control 1c: open palette on session-target receives 0 wakes on unrelated sibling Session churn.
        await act(async () => {
            runtime!.open(undefined, {
                accountId: 'account-a',
                serverId: 'home-a',
                sessionId: targetSession.id,
                machineId: null,
                rootPath: null,
            });
        });
        await flushMicrotasks();

        sessionSubscriberWakes = 0;
        profilerCommits = 0;
        vi.mocked(Modal.update).mockClear();
        buildCommandPaletteCommandsSpy.mockClear();

        for (let tick = 1; tick <= 5; tick += 1) {
            await mutateSession(siblingSession.id, {
                updatedAt: 300 + tick,
                seq: 10 + tick,
                thinking: tick % 2 === 0,
                metadata: { ...siblingSession.metadata!, name: `Sibling Churn ${tick}` },
            });
            await mutateSession(secondSession.id, {
                updatedAt: 300 + tick,
                seq: 20 + tick,
            });
        }
        expect(sessionSubscriberWakes).toBe(0);
        expect(vi.mocked(Modal.update)).toHaveBeenCalledTimes(0);
        expect(buildCommandPaletteCommandsSpy).toHaveBeenCalledTimes(0);
        expect(profilerCommits).toBe(0);

        // Non-fact ticks on the active Session keep Modal.update and buildCommands suppressed.
        for (let tick = 1; tick <= 3; tick += 1) {
            await mutateSession(targetSession.id, {
                updatedAt: 400 + tick,
                activeAt: 400 + tick,
                seq: 30 + tick,
                thinking: tick % 2 === 1,
                draft: `draft-${tick}`,
            });
        }
        expect(vi.mocked(Modal.update)).toHaveBeenCalledTimes(0);
        expect(buildCommandPaletteCommandsSpy).toHaveBeenCalledTimes(0);
        expect(profilerCommits).toBe(0);

        // Control 2: positive control — mutating the active Session's metadata refreshes open palette commands.
        sessionSubscriberWakes = 0;
        vi.mocked(Modal.update).mockClear();
        buildCommandPaletteCommandsSpy.mockClear();

        await mutateSession(targetSession.id, {
            metadata: { ...targetSession.metadata!, name: 'Target Session Renamed' },
        });
        expect(sessionSubscriberWakes).toBe(1);
        expect(vi.mocked(Modal.update)).toHaveBeenCalledTimes(1);
        expect(buildCommandPaletteCommandsSpy).toHaveBeenCalledTimes(1);
        expect(buildCommandPaletteCommandsSpy.mock.lastCall?.[0]).toMatchObject({
            activeSessionId: targetSession.id,
        });

        // Control 3: target/Home switch — reopening on session-second detaches from session-target.
        await closeOpenPalette();
        await act(async () => {
            storage.setState({ profileScope: { serverId: 'home-b', accountId: 'account-b' } });
            runtime!.open(undefined, {
                accountId: 'account-b',
                serverId: 'home-b',
                sessionId: secondSession.id,
                machineId: null,
                rootPath: null,
            });
        });
        await flushMicrotasks();

        sessionSubscriberWakes = 0;
        vi.mocked(Modal.update).mockClear();
        buildCommandPaletteCommandsSpy.mockClear();

        for (let tick = 1; tick <= 3; tick += 1) {
            await mutateSession(targetSession.id, {
                metadata: { ...targetSession.metadata!, name: `Old Target ${tick}` },
            });
        }
        expect(sessionSubscriberWakes).toBe(0);
        expect(vi.mocked(Modal.update)).toHaveBeenCalledTimes(0);

        await mutateSession(secondSession.id, {
            metadata: { ...secondSession.metadata!, name: 'Second Session Renamed' },
        });
        expect(sessionSubscriberWakes).toBe(1);
        expect(vi.mocked(Modal.update)).toHaveBeenCalledTimes(1);
        expect(buildCommandPaletteCommandsSpy).toHaveBeenCalledTimes(1);
        expect(buildCommandPaletteCommandsSpy.mock.lastCall?.[0]).toMatchObject({
            activeSessionId: secondSession.id,
        });

        // Control 4: removal and re-seed recovery for the active Session, followed by clean close teardown.
        sessionSubscriberWakes = 0;
        vi.mocked(Modal.update).mockClear();

        await act(async () => {
            const nextSessions = { ...storage.getState().sessions };
            delete nextSessions[secondSession.id];
            storage.setState({ sessions: nextSessions });
        });
        expect(sessionSubscriberWakes).toBe(1);
        expect(vi.mocked(Modal.update)).toHaveBeenCalledTimes(1);

        sessionSubscriberWakes = 0;
        vi.mocked(Modal.update).mockClear();

        await act(async () => {
            storage.setState({
                sessions: {
                    ...storage.getState().sessions,
                    [secondSession.id]: {
                        ...secondSession,
                        metadata: { ...secondSession.metadata!, name: 'Second Session Restored' },
                    },
                },
            });
        });
        expect(sessionSubscriberWakes).toBe(1);
        expect(vi.mocked(Modal.update)).toHaveBeenCalledTimes(1);

        await closeOpenPalette();
        sessionSubscriberWakes = 0;
        await mutateSession(secondSession.id, {
            metadata: { ...secondSession.metadata!, name: 'After Close' },
        });
        expect(sessionSubscriberWakes).toBe(0);
    });
});
