import * as React from 'react';
import { act } from 'react-test-renderer';
import { create } from 'zustand';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createMachineFixture,
    createSessionFixture,
    flushHookEffects,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import {
    createStorageStoreMock } from '@/dev/testkit/mocks/storage';
import { installSessionRouteCommonModuleMocks } from './sessionRouteTestHelpers';
import type { SessionRouteHydrationState } from '@/sync/domains/session/sessionRouteHydrationState';
import type { StorageState } from '@/sync/store/types';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type MachineReadSessionLogTailMockResponse =
    | Readonly<{ success: true; path: string; tail: string }>
    | Readonly<{ success: false; error: string }>;

const machineReadSessionLogTailMock = vi.fn(
    async (_machineId?: string, _params?: unknown, _options?: unknown): Promise<MachineReadSessionLogTailMockResponse> => ({
        success: true,
        path: '/tmp/.happier/logs/session.log',
        tail: 'tail line',
    }),
);

const machineGetBugReportLogTailMock = vi.fn(async (_machineId?: string, _params?: unknown, _options?: unknown) => ({
    ok: false,
    path: '/tmp/.happier/logs/session.log',
    tail: 'tail line',
}));
let sessionLogPath: string | null = null;
let routeHydrationState: SessionRouteHydrationState = { kind: 'available', sessionId: 'session-1' };
const machineTargetStorageFixture = createStorageStoreMock({
    sessions: {},
    machines: {},
});
const machineTargetStorage = create<StorageState>()(() => machineTargetStorageFixture.getState());

installSessionRouteCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                OS: 'ios',
                select: (spec: Record<string, unknown>) =>
                    spec && Object.prototype.hasOwnProperty.call(spec, 'ios')
                        ? (spec as Record<string, unknown> & { ios?: unknown }).ios
                        : (spec as Record<string, unknown> & { default?: unknown }).default,
            },
        });
    },
    storageModule: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            storage: machineTargetStorage,
            getStorage: () => machineTargetStorage,
            useSession: ((sessionId: string) => machineTargetStorage(
                (state) => state.sessions[sessionId] ?? null,
            )) as typeof import('@/sync/domains/state/storage')['useSession'],
        });
    },
});

vi.mock('@/hooks/session/useHydrateSessionForRoute', () => ({
    useHydrateSessionForRoute: (sessionId: string) => ({
        ...routeHydrationState,
        sessionId,
    }),
}));

vi.mock('@expo/vector-icons', async () => {
    const Ionicons = (props: any) => React.createElement('Ionicons', props);
    return { Ionicons };
});

vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemList: ({ children }: any) => React.createElement('ItemList', null, children),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children, title }: any) => React.createElement('ItemGroup', { title }, children),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: any) => React.createElement('Item', props),
}));

vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: ({ code }: { code: string }) => React.createElement('CodeView', { code }),
}));

vi.mock('@/sync/ops', () => ({
    machineReadSessionLogTail: (machineId: string, params?: unknown, options?: unknown) =>
        machineReadSessionLogTailMock(machineId, params, options),
    machineGetBugReportLogTail: (machineId: string, params?: unknown, options?: unknown) =>
        machineGetBugReportLogTailMock(machineId, params, options),
}));

function setRouteSession(logPath: string | null, machineId: string | null) {
    sessionLogPath = logPath;
    machineTargetStorage.setState({
        sessions: {
            'session-1': createSessionFixture({
                active: true,
                metadata: logPath
                    ? {
                          sessionLogPath: logPath,
                          machineId,
                          path: '/tmp',
                          host: 'tester.local',
                          homeDir: '/Users/tester',
                      } as ReturnType<typeof createSessionFixture>['metadata']
                    : null,
            }),
        },
    });
}

function setCanonicalMachineTarget(machineId: string | null, replaces?: string) {
    machineTargetStorage.setState({
        machines: machineId
            ? {
                  [machineId]: createMachineFixture({ id: machineId, active: true }),
                  // An explicit Machine identity reaches its replacement only through the canonical chain.
                  ...(replaces ? { [replaces]: createMachineFixture({
                      id: replaces, active: false, replacedByMachineId: machineId, replacedAt: 2,
                      replacementReason: 'manual_repair', replacementSource: 'manual',
                  }) } : {}),
              }
            : {},
    });
}

describe('Session log screen', () => {
    beforeEach(() => {
        setRouteSession(null, null);
        setCanonicalMachineTarget('machine-1');
        routeHydrationState = { kind: 'available', sessionId: 'session-1' };
        machineReadSessionLogTailMock.mockClear();
        machineGetBugReportLogTailMock.mockClear();
    });

    afterEach(() => {
        standardCleanup();
        machineTargetStorage.setState({
            sessions: {},
            machines: {},
        });
    });

    it.each([
        ['loading', { kind: 'loading', sessionId: 'session-1', reason: 'store-miss' }],
        ['retrying', { kind: 'retrying', sessionId: 'session-1', cause: 'server_unavailable' }],
    ] as const satisfies ReadonlyArray<readonly [string, SessionRouteHydrationState]>)(
        'does not fetch log tail while route hydration is %s',
        async (_kind, hydrationState) => {
            routeHydrationState = hydrationState;
            setRouteSession('/tmp/.happier/logs/session.log', 'machine-1');
            const { default: SessionLogScreen } = await import('@/app/(app)/session/[id]/log');

            const screen = await renderScreen(React.createElement(SessionLogScreen));

            expect(screen.getTextContent()).toContain('common.loading');
            expect(machineReadSessionLogTailMock).not.toHaveBeenCalled();
            expect(machineGetBugReportLogTailMock).not.toHaveBeenCalled();
        },
    );

    it('renders terminal fallback when route hydration is missing', async () => {
        routeHydrationState = { kind: 'missing', sessionId: 'session-1', cause: 'not_found' };
        setRouteSession('/tmp/.happier/logs/session.log', 'machine-1');
        const { default: SessionLogScreen } = await import('@/app/(app)/session/[id]/log');

        const screen = await renderScreen(React.createElement(SessionLogScreen));

        expect(screen.findByProps({ testID: 'session-invalid-link' })).toBeDefined();
        expect(machineReadSessionLogTailMock).not.toHaveBeenCalled();
        expect(machineGetBugReportLogTailMock).not.toHaveBeenCalled();
    });

    it('does not keep the route loading once route hydration is available', async () => {
        setRouteSession('/tmp/.happier/logs/session.log', 'machine-1');
        const { default: SessionLogScreen } = await import('@/app/(app)/session/[id]/log');

        const screen = await renderScreen(React.createElement(SessionLogScreen));

        expect(screen.getTextContent()).not.toContain('common.loading');
        expect(machineReadSessionLogTailMock).toHaveBeenCalledWith('machine-1', { path: sessionLogPath, maxBytes: 200000 }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });

    it('withholds the previous log and its copy actions when the target changes', async () => {
        setRouteSession('/logs/first.log', 'machine-1');
        const { SessionLogScreen } = await import('@/app/(app)/session/[id]/log');
        const screen = await renderScreen(<SessionLogScreen />);
        const row = (title: string) => screen.findByProps({ title });
        const tail = () => row('sessionLog.copyVisibleTitle').props.copy;

        expect(tail()).toBe('tail line');
        let finishPreviousRead: ((result: MachineReadSessionLogTailMockResponse) => void) | undefined;
        machineReadSessionLogTailMock.mockImplementationOnce(() => new Promise(resolve => {
            finishPreviousRead = resolve;
        }));
        await act(async () => row('sessionLog.refreshTailTitle').props.onPress());
        expect(tail()).toBe('tail line');

        await act(async () => setRouteSession(null, null));
        expect(row('sessionLog.logPathTitle').props.copy).toBe(false);
        expect(tail()).toBe(false);
        expect(screen.findByProps({ code: 'sessionLog.noOutputYet' })).toBeDefined();

        machineReadSessionLogTailMock.mockResolvedValueOnce({ success: true, path: '/logs/second.log', tail: 'second tail' });
        await act(async () => setRouteSession('/logs/second.log', 'machine-1'));
        expect(tail()).toBe('second tail');
        await act(async () => finishPreviousRead?.({ success: true, path: '/logs/first.log', tail: 'late first tail' }));
        expect(row('sessionLog.logPathTitle').props.copy).toBe('/logs/second.log');
        expect(tail()).toBe('second tail');
    });

    it('does not fetch log tail when log path is unavailable', async () => {
        const { default: SessionLogScreen } = await import('@/app/(app)/session/[id]/log');

        await renderScreen(React.createElement(SessionLogScreen));

        expect(machineReadSessionLogTailMock).not.toHaveBeenCalled();
    });

    it('fetches session log tail when log path exists', async () => {
        setRouteSession('/tmp/.happier/logs/session.log', 'machine-1');
        const { default: SessionLogScreen } = await import('@/app/(app)/session/[id]/log');

        await renderScreen(React.createElement(SessionLogScreen));

        expect(machineReadSessionLogTailMock).toHaveBeenCalledWith('machine-1', { path: sessionLogPath, maxBytes: 200000 }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });

    it('fetches session log tail from the resolved live machine target instead of stale metadata', async () => {
        setRouteSession('/tmp/.happier/logs/session.log', 'old-machine');
        setCanonicalMachineTarget('replacement-machine', 'old-machine');
        const { default: SessionLogScreen } = await import('@/app/(app)/session/[id]/log');

        await renderScreen(React.createElement(SessionLogScreen));

        expect(machineReadSessionLogTailMock).toHaveBeenCalledWith('replacement-machine', { path: sessionLogPath, maxBytes: 200000 }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });

    it('fetches when only the machine record hydrates and the session identity stays stable', async () => {
        setRouteSession('/tmp/.happier/logs/session.log', 'machine-1');
        setCanonicalMachineTarget(null);
        const stableSession = machineTargetStorage.getState().sessions['session-1'];
        const { default: SessionLogScreen } = await import('@/app/(app)/session/[id]/log');

        await renderScreen(React.createElement(SessionLogScreen));
        expect(machineReadSessionLogTailMock).not.toHaveBeenCalled();

        await act(async () => {
            machineTargetStorage.setState({
                machines: {
                    'machine-1': createMachineFixture({ id: 'machine-1', active: true }),
                },
            });
        });
        await flushHookEffects();

        expect(machineTargetStorage.getState().sessions['session-1']).toBe(stableSession);
        expect(machineReadSessionLogTailMock).toHaveBeenCalledWith(
            'machine-1',
            { path: sessionLogPath, maxBytes: 200000 },
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
    });
});
