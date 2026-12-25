import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { createPublicAcpRuntimeProtocols } from '@/agent/acp/runtime/publicSession/createPublicAcpRuntimeProtocols';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { cleanupBackendRunResources } from '@/agent/runtime/cleanupBackendRunResources';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { createRequesterSessionCredentialCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createOnChildExited } from '@/daemon/sessions/onChildExited';
import type { TrackedSession } from '@/daemon/types';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { HAPPIER_CONNECTED_SERVICE_ACCESS_ENDS_AT_MS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { createLifecycleParams, resolveEmptyLifecyclePromptPlan } from './lifecycle.testkit';
import { runSessionLoopLifecycle } from './lifecycle';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const startTimer = globalThis.setTimeout;

it.each(['refused reconnect', 'lent sign-in ends in the turn', 'lent sign-in ends between turns'] as const)('finishes the admitted requester turn, then exits and keeps its credential for a resume (%s)', async kind => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-requester-revocation-'));
    const environment = createEnvKeyScope(['HAPPIER_HOME_DIR', HAPPIER_CONNECTED_SERVICE_ACCESS_ENDS_AT_MS_ENV_KEY]);
    // Longer than one timer can wait, so the wait has to go on after the first one.
    const accessEndsAtMs = Date.now() + 30 * 24 * 3_600_000;
    environment.patch({ HAPPIER_HOME_DIR: directory, [HAPPIER_CONNECTED_SERVICE_ACCESS_ENDS_AT_MS_ENV_KEY]: kind === 'refused reconnect' ? undefined
        : String(accessEndsAtMs) });
    const longWaits: (() => void)[] = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
        if ((delay ?? 0) < 24 * 3_600_000) return startTimer(() => callback(...args), delay);
        longWaits.push(callback);
        return startTimer(() => undefined, 0);
    }) as typeof setTimeout);
    /** The clock moves on and the wait that is running comes back. */
    const passTo = (nowMs: number) => {
        vi.useFakeTimers({ toFake: ['Date'], now: nowMs });
        const due = longWaits.splice(0);
        expect(due).toHaveLength(1);
        due[0]!();
    };
    reloadConfiguration();
    const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
    const registry = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () =>
        resolveExecutablePluginRuntimeRegistry({ contributes: getResolvedContributionRegistry(), pluginIds: [] }) });
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const attribution = { serverId: 'home', accountId: 'bob', machineId: 'machine', installationId: 'installation' };
    const credentials = bindRequesterSessionCredentialScope({ token: 'requester-fixture', encryption: null }, {
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', requesterSession: { sessionId: 'session-1', attribution },
    });
    const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: directory, sessionId: 'session-1', attribution, credentials });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
        mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    queue.push({ text: 'Finish this turn', localId: 'admitted-input', userMessageSeq: 1 }, { permissionMode: 'default' });
    // The Home's socket state and the native Agent are the substituted external
    // boundaries; the prompt loop, runtime adapter and private custody stay real.
    const connection = new EventEmitter();
    const session = Object.assign(base.session, {
        subscribeToSessionConnectionState(listener: (state: { phase: string }) => void) {
            connection.on('state', listener);
            return () => { connection.off('state', listener); };
        },
    });
    const declaration = readAgentCatalogSnapshot().agentDefinitionsById.get('codex');
    if (!declaration?.richDefinition || !declaration.pluginId) throw new Error('Missing Agent declaration');
    const scope = new AbortController();
    const services = createUnavailablePluginServices();
    const context = createAcpSessionRuntimeContextFixture({ agent: declaration.richDefinition.definition,
        pluginId: declaration.pluginId, sessionId: 'session-1', directory, signal: scope.signal, session, services,
        protocols: createPublicAcpRuntimeProtocols({ pluginId: declaration.pluginId, agentId: 'codex',
            signal: scope.signal, isCurrent: () => !scope.signal.aborted, services }) });
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let turnId = '';
    let sequence = 0;
    let disposed = false;
    const emit = (event: Record<string, unknown>) => listener!(AgentSessionRuntimeEventSchema.parse({
        sequence: ++sequence, sessionId: 'session-1', emittedAtMs: Date.now(), ...event }));
    const native: AgentSessionRuntime = {
        async send(request) {
            turnId = request.delivery.turnId;
            emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
            emit({ kind: 'turn-start', turnId, startedBy: 'host' });
            return { status: 'admitted' };
        },
        watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
        dispose() { disposed = true; },
    };
    // The host opens the Agent in the Session's permission and tells its operations so.
    const openedIn = { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'default' as const, updatedAtMs: 0 }, options: {} };
    const runtime = createNativeAgentSessionOperations(native, 'session-1', undefined, undefined, undefined, openedIn, undefined, {
        context: context.context, cwd: directory, connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    let finished = false;
    const running = runSessionLoopLifecycle({ ...base, session, runtime, hookRuntime: runtime,
        // The native Agent here opens once, without a prompt plan that would open it again.
        resolveFreshSessionSystemPrompt: resolveEmptyLifecyclePromptPlan, opts: { ...base.opts, credentials }, runtimeMetadata: { ...base.runtimeMetadata, happyHomeDir: directory },
        permissionModeState: { ...base.permissionModeState, messageQueue: queue },
        config: { ...base.config, startRuntimeBeforeFirstPrompt: true },
        deps: { ...base.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources,
            registerRunnerTerminationHandlersFn: options => {
                termination = registerRunnerTerminationHandlers({ ...options, process: new EventEmitter(),
                    processLifecycleOwnership: 'caller', sessionExitReport: null, exit() {} });
                return termination;
            } },
    }).then(() => { finished = true; });
    try {
        await vi.waitFor(() => expect(turnId).not.toBe(''));
        connection.emit('state', { phase: 'offline' });
        expect(disposed).toBe(false);
        if (kind === 'refused reconnect') connection.emit('state', { phase: 'auth_failed' });
        if (kind === 'lent sign-in ends in the turn') { passTo(accessEndsAtMs - 25 * 24 * 3_600_000); passTo(accessEndsAtMs); }
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(finished).toBe(false);
        expect(disposed).toBe(false);
        await expect(access(custody.path)).resolves.toBeUndefined();
        emit({ kind: 'turn-complete', turnId });
        if (kind === 'lent sign-in ends between turns') {
            const first = turnId;
            queue.push({ text: 'Go on', localId: 'next-input', userMessageSeq: 2 }, { permissionMode: 'default' });
            await vi.waitFor(() => expect(turnId).not.toBe(first));
            expect(finished).toBe(false);
            emit({ kind: 'turn-complete', turnId });
            // The Session stands still: the loop waits for the next message.
            await vi.waitFor(() => expect(Reflect.get(queue, 'waiter')).not.toBeNull());
            expect(finished).toBe(false);
            passTo(accessEndsAtMs);
        }
        await vi.waitFor(() => expect(finished).toBe(true));
        await running;
        expect(disposed).toBe(true);
        expect(base.session.close).toHaveBeenCalled();
        if (kind !== 'refused reconnect') return;
        // The daemon receives the runner's clean OS exit only after the host
        // loop settles. It owns the private file and replacement custody.
        const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
        const pid = child.pid;
        if (pid === undefined) throw new Error('Missing runner process fixture');
        const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
            child.once('error', reject);
            child.once('exit', (code, signal) => resolve({ code, signal }));
        });
        const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: 'session-1', startedBy: 'daemon', requesterWorkAttributionV1: attribution };
        const onChildExited = createOnChildExited({ trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
            spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => null });
        await onChildExited(pid, { reason: 'process-exited', ...exit });
        // The person can still resume this Session; the Home refuses the kept sign-in once their access has ended.
        await expect(access(custody.path)).resolves.toBeUndefined();
        expect(connection.listenerCount('state')).toBe(0);
    } finally {
        if (!finished) termination?.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
        await running;
        scope.abort();
        await context.dispose();
        registry.release();
        restoreHttp();
        vi.useRealTimers();
        vi.restoreAllMocks();
        environment.restore();
        reloadConfiguration();
        await rm(directory, { recursive: true, force: true });
    }
});
