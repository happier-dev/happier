import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createPartialStorageModuleMock } from '@/dev/testkit/mocks/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { act } from 'react-test-renderer';

import { installServerHookCommonModuleMocks } from '../server/serverHookModuleTestHelpers';

const useExecutionRunsBackendsForSessionSpy = vi.hoisted(() =>
    vi.fn<(...args: unknown[]) => { claude: { available: true; intents: ['review'] } }>(
        () => ({ claude: { available: true, intents: ['review'] } }),
    ),
);
const useSessionExecutionRunsSupportedSpy = vi.hoisted(() =>
    vi.fn<(sessionId: string, serverId?: string | null) => boolean>(() => true),
);
const resumeCapabilityOptionsSpy = vi.hoisted(() =>
    vi.fn<(args: unknown) => { resumeCapabilityOptions: unknown }>(() => ({ resumeCapabilityOptions: [] })),
);
const canLaunchExecutionRunsForSessionSpy = vi.hoisted(() => vi.fn());
const featureScopeSpy = vi.hoisted(() => vi.fn());
const machineReachabilitySpy = vi.hoisted(() => vi.fn((..._args: unknown[]): { machineReachable: boolean; machineReachability: 'reachable' | 'unreachable' | 'unknown' } =>
    ({ machineReachable: true, machineReachability: 'reachable' })));
const externalSessionRuntimeSpy = vi.hoisted(() => vi.fn((..._args: unknown[]) => ({
    takeoverRequired: false,
    status: { runnerActive: true },
})));
const sessionMachineTargetState = vi.hoisted(() => ({
    value: null as null | { machineId: string; basePath: string },
}));

const sessionState = vi.hoisted(() => ({
    value: null as Session | null,
}));

installServerHookCommonModuleMocks({
    storage: async (importOriginal) => createPartialStorageModuleMock(importOriginal, {
        useSession: () => sessionState.value,
        useProjectForSession: () => null,
    }),
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (_featureId: string, scope?: unknown) => {
        featureScopeSpy(scope);
        return true;
    },
}));

vi.mock('@/components/sessions/model/useSessionMachineReachability', () => ({
    useSessionMachineReachability: (...args: unknown[]) => machineReachabilitySpy(...args),
}));

vi.mock('@/components/sessions/model/useSessionMachineTarget', () => ({
    useSessionMachineControlTarget: () => sessionMachineTargetState.value && { ...sessionMachineTargetState.value, confidence: 'reachable' },
}));

vi.mock('@/hooks/server/useExecutionRunsBackendsForSession', () => ({
    useExecutionRunsBackendsForSession: (sessionId: string, serverId?: string | null) =>
        useExecutionRunsBackendsForSessionSpy(sessionId, serverId),
}));

vi.mock('@/hooks/server/useSessionExecutionRunsSupported', () => ({
    useSessionExecutionRunsSupported: (sessionId: string, serverId?: string | null) =>
        useSessionExecutionRunsSupportedSpy(sessionId, serverId),
}));

vi.mock('@/agents/hooks/useResumeCapabilityOptions', () => ({
    useResumeCapabilityOptions: (args: unknown) => resumeCapabilityOptionsSpy(args),
}));

vi.mock('@/components/sessions/model/useSessionExternalSessionRuntime', () => ({
    useSessionExternalSessionRuntime: (...args: unknown[]) => externalSessionRuntimeSpy(...args),
}));

vi.mock('@/sync/domains/executionRuns/canLaunchExecutionRunsForSession', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/executionRuns/canLaunchExecutionRunsForSession')>();
    return {
        ...actual,
        canLaunchExecutionRunsForSession: (input: Parameters<typeof actual.canLaunchExecutionRunsForSession>[0]) => {
            canLaunchExecutionRunsForSessionSpy(input);
            return actual.canLaunchExecutionRunsForSession(input);
        },
    };
});

vi.mock('@/sync/domains/session/external/resolveSessionMachineId', () => ({
    resolveSessionMachineId: () => 'machine-1',
}));

describe('useSessionExecutionRunLaunchability', () => {
    const initialStorageState: { sessions: Record<string, Session> } = { sessions: {} };
    beforeEach(async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        initialStorageState.sessions = storage.getState().sessions;
        storage.setState({ sessions: {} });
        sessionState.value = createSessionFixture({ id: 'session-1', active: true, serverId: 'server-explicit', metadata: { path: '/tmp/project', host: 'tester.local', flavor: 'claude' } });
    });
    afterEach(async () => {
        await standardCleanup();
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ sessions: initialStorageState.sessions });
        useExecutionRunsBackendsForSessionSpy.mockReset();
        useSessionExecutionRunsSupportedSpy.mockReset();
        resumeCapabilityOptionsSpy.mockReset();
        canLaunchExecutionRunsForSessionSpy.mockReset();
        featureScopeSpy.mockClear();
        machineReachabilitySpy.mockClear();
        externalSessionRuntimeSpy.mockClear();
        sessionMachineTargetState.value = null;
        sessionState.value = null;
    });

    it('says why agents cannot start here instead of only hiding the launcher', async () => {
        const { useSessionExecutionRunLaunchability } = await import('./useSessionExecutionRunLaunchability');

        const live = await renderHook(() => useSessionExecutionRunLaunchability('session-1', sessionState.value));
        expect(live.getCurrent().launchUnavailableReason).toBeNull();
        await live.unmount();

        // An inactive Session whose Machine is unreachable cannot resume, so it cannot start agents.
        machineReachabilitySpy.mockImplementation(() => ({ machineReachable: false, machineReachability: 'unreachable' }));
        sessionState.value = createSessionFixture({ id: 'session-1', active: false, serverId: 'server-explicit', metadata: { path: '/tmp/project', host: 'tester.local', flavor: 'claude' } });
        const offline = await renderHook(() => useSessionExecutionRunLaunchability('session-1', sessionState.value));
        expect(offline.getCurrent()).toMatchObject({ canShowExecutionRunLauncher: false, launchUnavailableReason: 'machineOffline' });
        await offline.unmount();

        // Presence not answered yet is not an offline Machine: only the stopped Session is known.
        machineReachabilitySpy.mockImplementation(() => ({ machineReachable: false, machineReachability: 'unknown' }));
        const unobserved = await renderHook(() => useSessionExecutionRunLaunchability('session-1', sessionState.value));
        expect(unobserved.getCurrent()).toMatchObject({ canShowExecutionRunLauncher: false, launchUnavailableReason: 'sessionInactive' });
        await unobserved.unmount();

        // Reachable but not resumable: the Session itself is what stops it.
        machineReachabilitySpy.mockImplementation(() => ({ machineReachable: true, machineReachability: 'reachable' }));
        const stopped = await renderHook(() => useSessionExecutionRunLaunchability('session-1', sessionState.value));
        expect(stopped.getCurrent()).toMatchObject({ canShowExecutionRunLauncher: false, launchUnavailableReason: 'sessionInactive' });
        await stopped.unmount();

        // A running Session still needs takeover before Happier can launch agents.
        sessionState.value = createSessionFixture({ id: 'session-1', active: true, serverId: 'server-explicit', metadata: { path: '/tmp/project', host: 'tester.local', flavor: 'claude' } });
        externalSessionRuntimeSpy.mockImplementation(() => ({
            takeoverRequired: true,
            status: { runnerActive: true },
        }));
        const external = await renderHook(() => useSessionExecutionRunLaunchability('session-1', sessionState.value));
        expect(external.getCurrent()).toMatchObject({ canShowExecutionRunLauncher: false, launchUnavailableReason: 'externalRunnerInactive' });
        await external.unmount();

        // One that Happier itself ran is an ordinary Session, also while its computer doesn't recognize the runner.
        externalSessionRuntimeSpy.mockImplementation(() => ({ takeoverRequired: false, status: { runnerActive: false } }));
        const own = await renderHook(() => useSessionExecutionRunLaunchability('session-1', sessionState.value));
        expect(own.getCurrent()).toMatchObject({ canShowExecutionRunLauncher: true, launchUnavailableReason: null });
        await own.unmount();
        externalSessionRuntimeSpy.mockImplementation(() => ({ takeoverRequired: false, status: { runnerActive: true } }));
    });

    it.each([false, true])('uses the Session input grant for the shared launcher (Can edit: %s)', async (submitAgentInput) => {
        const { useSessionExecutionRunLaunchability } = await import('./useSessionExecutionRunLaunchability');
        const shared = createSessionFixture({
            id: 'session-1', active: true, serverId: 'server-explicit', accessLevel: submitAgentInput ? 'edit' : 'view', metadata: null,
        });
        const hook = await renderHook(() => useSessionExecutionRunLaunchability('session-1', shared));
        expect(hook.getCurrent()).toMatchObject({ canShowExecutionRunLauncher: submitAgentInput,
            launchUnavailableReason: submitAgentInput ? null : 'sharedSession' });
        await hook.unmount();
    });

    it('exposes the canonical session server id for consumers and backend lookup', async () => {
        const { useSessionExecutionRunLaunchability } = await import('./useSessionExecutionRunLaunchability');
        const hook = await renderHook(() => useSessionExecutionRunLaunchability('session-1', sessionState.value));

        expect(useExecutionRunsBackendsForSessionSpy).toHaveBeenCalledWith('session-1', 'server-explicit');
        expect(hook.getCurrent()).toMatchObject({
            sessionServerId: 'server-explicit',
            executionRunsSupported: true,
            executionRunsBackends: { claude: { available: true, intents: ['review'] } },
        });

        await hook.unmount();
    });

    it('refreshes backend lookup when the exact session Home changes', async () => {
        const { useSessionExecutionRunLaunchability } = await import('./useSessionExecutionRunLaunchability');
        const hook = await renderHook((session: typeof sessionState.value) => useSessionExecutionRunLaunchability('session-1', session), {
            initialProps: sessionState.value,
        });

        expect(useExecutionRunsBackendsForSessionSpy).toHaveBeenLastCalledWith('session-1', 'server-explicit');

        sessionState.value = createSessionFixture({ ...sessionState.value, serverId: 'server-updated' });
        await hook.rerender(sessionState.value);

        expect(useExecutionRunsBackendsForSessionSpy).toHaveBeenLastCalledWith('session-1', 'server-updated');

        await hook.unmount();
    });

    it('uses the direct session Home without requiring a legacy bare-id lookup', async () => {
        const { useSessionExecutionRunLaunchability } = await import('./useSessionExecutionRunLaunchability');
        const hook = await renderHook(() => useSessionExecutionRunLaunchability('session-1', sessionState.value));

        expect(useSessionExecutionRunsSupportedSpy).toHaveBeenCalledWith('session-1', 'server-explicit');
        expect(useExecutionRunsBackendsForSessionSpy).toHaveBeenCalledWith('session-1', 'server-explicit');
        expect(hook.getCurrent().sessionServerId).toBe('server-explicit');

        await hook.unmount();
    });

    it('uses the explicit Home for feature, Machine, runtime and backend decisions even when the same-id Session points at another Home', async () => {
        sessionState.value = createSessionFixture({
            id: 'same-session',
            active: true,
            serverId: 'home-a',
            metadata: { path: '/tmp/project', host: 'tester.local', flavor: 'claude', machineId: 'machine-a' },
        });
        sessionMachineTargetState.value = { machineId: 'machine-b', basePath: '/home-b/workspace' };

        const { useSessionExecutionRunLaunchability } = await import('./useSessionExecutionRunLaunchability');
        const hook = await renderHook(() => useSessionExecutionRunLaunchability('same-session', sessionState.value, 'home-b'));

        expect(featureScopeSpy).toHaveBeenCalledWith({ scopeKind: 'spawn', serverId: 'home-b' });
        expect(useSessionExecutionRunsSupportedSpy).toHaveBeenCalledWith('same-session', 'home-b');
        expect(useExecutionRunsBackendsForSessionSpy).toHaveBeenCalledWith('same-session', 'home-b');
        expect(machineReachabilitySpy).toHaveBeenCalledWith('same-session', 'home-b');
        expect(externalSessionRuntimeSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'same-session',
            serverId: 'home-b',
        }));
        expect(resumeCapabilityOptionsSpy).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-b',
            serverId: 'home-b',
        }));
        expect(hook.getCurrent().sessionServerId).toBe('home-b');
        await hook.unmount();
    });

    it('builds resume capability options from the resolved session machine target', async () => {
        sessionMachineTargetState.value = { machineId: 'machine-reachable', basePath: '/tmp/reachable' };
        sessionState.value = createSessionFixture({
            id: 'session-1',
            active: false,
            serverId: 'server-explicit',
            metadata: {
                host: 'tester.local',
                flavor: 'claude',
                machineId: 'machine-stale',
                path: '/tmp/stale',
            },
        });

        const { useSessionExecutionRunLaunchability } = await import('./useSessionExecutionRunLaunchability');
        const hook = await renderHook(() => useSessionExecutionRunLaunchability('session-1', sessionState.value));

        expect(resumeCapabilityOptionsSpy).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-reachable',
            enabled: true,
        }));
        await hook.unmount();
    });

    it('lets an inactive external session launch only after resume support and a live execution-runs tool agree', async () => {
        sessionState.value = createSessionFixture({
            id: 'session-1',
            active: false,
            serverId: 'server-explicit',
            metadataLayoutVersion: 1,
            metadata: { path: '', host: '' },
            ownerMetadataView: {
                path: '/tmp/project',
                host: 'devbox',
                machineId: 'machine-1',
                runtimeDescriptorV1: {
                    v: 1,
                    agentId: 'acme-lifecycle',
                    agent: { providerSessionId: 'acme-session-1' },
                },
                nativeResumeIdentityV1: { v: 1, vendorResumeId: 'acme-session-1' },
            },
        });
        resumeCapabilityOptionsSpy.mockReturnValue({
            resumeCapabilityOptions: {
                currentAgentCapabilities: {
                    agentId: 'acme-lifecycle',
                    identity: { pluginId: 'acme.lifecycle', localId: 'acme-lifecycle' },
                    generation: 42,
                    capabilities: {
                        sessions: {
                            open: ['resume'],
                            delivery: ['newTurn'],
                            cancel: true,
                        },
                    },
                },
            },
        });
        useSessionExecutionRunsSupportedSpy.mockReturnValue(false);

        const { useSessionExecutionRunLaunchability } = await import('./useSessionExecutionRunLaunchability');
        const hook = await renderHook((session: typeof sessionState.value) => (
            useSessionExecutionRunLaunchability('session-1', session)
        ), { initialProps: sessionState.value });

        expect(hook.getCurrent().canLaunchExecutionRuns).toBe(false);
        expect(canLaunchExecutionRunsForSessionSpy).toHaveBeenLastCalledWith(expect.objectContaining({
            allowWhileInactive: true,
            executionRunsSupported: false,
        }));

        useSessionExecutionRunsSupportedSpy.mockReturnValue(true);
        await hook.rerender(sessionState.value);

        expect(hook.getCurrent().canLaunchExecutionRuns).toBe(true);
        expect(canLaunchExecutionRunsForSessionSpy).toHaveBeenLastCalledWith(expect.objectContaining({
            allowWhileInactive: true,
            executionRunsSupported: true,
        }));
        await hook.unmount();
    });
});
