import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { createActivityLog } from '@/daemon/guard/activityLog';
import { watcherCount } from '@/daemon/lifecycle/parkWatch';
import { createDaemonPluginInvocationLogReadHandler } from '@/rpc/handlers/daemonPluginInvocationLogs';
import { registerDaemonMachineGuardRpcHandlers } from '@/rpc/handlers/daemonMachineGuard';
import { logger } from '@/ui/logger';

import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import {
    activateConnectedAccountRequestAuthForSpawn,
} from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import {
    createProviderLaunchResourceScope,
} from '@/providers/lifecycle/resourceScope';
import { createVersionRuntimeRefreshAttemptHandoff } from '../plannedRunnerRestart/versionRuntimeRefreshAttemptHandoff';
import { createBeforeShutdownDrain } from './createBeforeShutdownDrain';
import { createDaemonAdmissionDrain } from './admissionDrain';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

describe('createBeforeShutdownDrain', () => {
    it('releases idle plugin log and Guard activity followers before the RPC grace period', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'shutdown-activity-'));
        const request = new AbortController();
        const scopedPlugin = 'shutdown.fixture';
        const now = Date.now();
        const admissionDrain = createDaemonAdmissionDrain();
        const handlers = new Map<string, RpcHandler>();
        const pending: Promise<unknown>[] = [];
        let shutdown: Promise<void> | undefined;
        const target = { serverId: 'home', serverIdentityId: 'srv_shutdown', machineId: 'worker',
            installationId: 'installation', custodianAccountId: 'person' };
        const lifecycle = { shutdownSignal: admissionDrain.shutdownSignal };
        const context: RpcHandlerContext = { signal: request.signal, machineAdmission: {
            machineId: 'worker', installationId: 'installation', custodianAccountId: 'person',
            actorAccountId: 'person', role: 'manage', encryptionMode: 'plain',
        }, verifyMachineAdmissionCurrent: async () => true };
        try {
            const activity = await createActivityLog({ activeServerDir: directory, nowMs: () => now,
                resourceSummary: { reportAutomaticAction: () => {} } });
            const unused = async (): Promise<never> => { throw new Error('Unexpected Guard operation'); };
            registerDaemonMachineGuardRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
                target: () => target, activity, guard: { readView: unused, watch: unused, watchWarnings: unused },
                keepRunning: unused, ...lifecycle,
            });
            const logTarget = { serverIdentityId: target.serverIdentityId, machineId: target.machineId };
            const logRead = createDaemonPluginInvocationLogReadHandler({ resolveCurrentTarget: async () => logTarget, ...lifecycle });
            const readLogs = { version: 1, target: logTarget, query: { pluginId: scopedPlugin } };
            logger.appendPluginInvocationLogRecord({ version: 1, kind: 'plugin_invocation_log', level: 'info',
                message: 'caught-up fixture', context: { plugin: { id: scopedPlugin, version: '1.0.0' },
                    contribution: { id: 'run', qualifiedId: scopedPlugin + '/run' }, occurrenceId: 'fixture',
                    correlationId: 'fixture', surface: 'cli' }, occurredAtMs: now, sequence: 1 });
            const page = await logRead(readLogs, context);
            if (page.kind !== 'available') throw new Error('Fixture log read failed: ' + page.code);
            const parkedBefore = watcherCount();
            const settled: string[] = [];
            pending.push(logRead({ ...readLogs, waitForChanges: true,
                query: { ...readLogs.query, cursor: page.cursor, logId: page.logId } }, context).then(
                () => { settled.push('logs'); }, error => {
                    expect(error).toHaveProperty('name', 'AbortError');
                    settled.push('logs');
                },
            ));
            pending.push(Promise.resolve(handlers.get(RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH)!({
                serverId: target.serverId, machineId: target.machineId, range: '7d', since: activity.revision(),
            }, context)).then(outcome => {
                expect(outcome).toEqual({ changed: false });
                settled.push('activity');
            }));
            await vi.waitFor(() => expect(watcherCount()).toBe(parkedBefore + 1));
            expect(settled).toEqual([]);
            vi.useFakeTimers();
            shutdown = createBeforeShutdownDrain({
                admissionDrain, spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
                shutdownSpawnDrainGraceMs: 100, shutdownSpawnDrainPollMs: 10,
                getApiMachineForSessions: () => ({ awaitPendingRpcRequests: async () => { await Promise.allSettled(pending); } }),
                buildUnexpectedSpawnResult: errorMessage => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage }),
            })();
            await vi.advanceTimersByTimeAsync(0);
            expect(settled.sort()).toEqual(['activity', 'logs']);
            await shutdown;
            expect(request.signal.aborted).toBe(false);
        } finally {
            request.abort();
            await Promise.allSettled(pending);
            await shutdown;
            vi.useRealTimers();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('drains an already-signalled refresh before a replacement enters the spawn map', async () => {
        vi.useFakeTimers();
        const handoff = createVersionRuntimeRefreshAttemptHandoff({ timeoutMs: 60_000,
            timeoutCompletion: 'timeout', supersededCompletion: 'superseded', cancelledCompletion: 'cancelled' });
        const attempt = handoff.create({ sessionId: 'session', previousPid: 42,
            tracked: { trackingKey: legacyPidSessionTrackingKey(42), pid: 42, startedBy: 'daemon', happySessionId: 'session' } });
        let finished = false;
        const beforeShutdown = createBeforeShutdownDrain({
            spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
            shutdownSpawnDrainGraceMs: 100, shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => null, hasPendingRunnerRestarts: () => handoff.hasPending(),
            buildUnexpectedSpawnResult: (errorMessage) => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage }),
        });
        const shutdown = beforeShutdown().then(() => { finished = true; });
        try {
            await vi.advanceTimersByTimeAsync(10);
            expect(finished).toBe(false);
            handoff.transferPid('session', 42, 43);
            handoff.settle('session', 43, 'success');
            await vi.advanceTimersByTimeAsync(10);
            await shutdown;
            await expect(attempt.promise).resolves.toBe('success');
            expect(finished).toBe(true);
        } finally { handoff.settle('session', 42, 'cancelled'); handoff.settle('session', 43, 'cancelled'); vi.useRealTimers(); }
    });

    it.each(['no-machine', 'rpc-drained', 'rpc-grace-expired', 'machine-detached'] as const)(
        'retains finite process custody through unconfirmed Stop before plugin disposal (%s)',
        async (shutdownPath) => {
            const admissionDrain = createDaemonAdmissionDrain();
            const runtime = createHostActionOperationRuntime({
                machineId: 'worker',
                resolveAccountId: async () => 'account',
                generateOperationId: () => 'retained-finite',
            });
            const events: string[] = [];
            let settleProcess!: () => void;
            const processSettled = new Promise<void>((resolve) => { settleProcess = resolve; });
            // The process adapter reports Stop uncertainty independently of its
            // actual exit; the host runtime/retirement/store remain real.
            await runtime.observeExecution({
                actionId: 'projects.compute.exec', input: {}, actionRequestId: 'accepted-exec',
                execute: async ({ signal, operationOwnerUpdate, operationCancellation }) => {
                    operationCancellation?.onRequest(() => {
                        events.push('stop');
                        operationOwnerUpdate.update({
                            observation: { kind: 'stop_unconfirmed', code: 'stop_unconfirmed' },
                        });
                    });
                    operationOwnerUpdate.update({
                        state: 'running',
                        domainRef: { kind: 'projectCommand', purpose: 'exec', serverId: 'home',
                            machineId: 'worker', workspaceRefId: 'workspace', cwd: '/project' },
                    });
                    await processSettled;
                    events.push('process-settled');
                    return signal.aborted
                        ? { ok: false, errorCode: 'cancelled', error: 'cancelled' }
                        : { ok: true, result: {} };
                },
            });
            let machineReads = 0;
            const apiMachine = { awaitPendingRpcRequests: async () => undefined };
            const params = {
                admissionDrain,
                spawnAwaiterByKey: new Map<SessionTrackingKey, unknown>(),
                spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
                shutdownSpawnDrainGraceMs: shutdownPath === 'rpc-grace-expired' ? 0 : 100,
                shutdownSpawnDrainPollMs: 10,
                getApiMachineForSessions: () => {
                    machineReads++;
                    return shutdownPath === 'no-machine'
                        || (shutdownPath === 'machine-detached' && machineReads > 1) ? null : apiMachine;
                },
                buildUnexpectedSpawnResult: (errorMessage: string) => ({
                    type: 'error' as const, errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage,
                }),
                retireFiniteExecution: runtime.retireProjectFiniteOperations,
                disposePluginRuntimeRegistry: async () => { events.push('plugin-disposed'); },
            };
            const beforeShutdown = createBeforeShutdownDrain(params);
            let shutdownSettled = false;
            const shutdown = beforeShutdown().then(() => { shutdownSettled = true; });
            const repeatedShutdown = beforeShutdown();
            try {
                await new Promise<void>((resolve) => setImmediate(resolve));
                expect(admissionDrain.isFinalShutdown()).toBe(true);
                expect(events).toEqual(['stop']);
                expect(shutdownSettled).toBe(false);
                expect(await runtime.handlers.getV2({ operationId: 'retained-finite' })).toMatchObject({
                    kind: 'found', operation: { state: 'running', observation: { kind: 'stop_unconfirmed' } },
                });
                expect(await runtime.handlers.cancel({ operationId: 'retained-finite' })).toEqual({ kind: 'requested' });
                expect(await runtime.handlers.cancel({ operationId: 'retained-finite' })).toEqual({ kind: 'requested' });
                expect(events).toEqual(['stop', 'stop', 'stop']);
                expect(shutdownSettled).toBe(false);
                settleProcess();
                await Promise.all([shutdown, repeatedShutdown]);
                expect(await runtime.handlers.getV2({ operationId: 'retained-finite', waitForTerminal: true }))
                    .toMatchObject({ kind: 'found', operation: { state: 'cancelled' } });
                expect(events).toEqual(['stop', 'stop', 'stop', 'process-settled', 'plugin-disposed']);
                await beforeShutdown();
                expect(events).toEqual(['stop', 'stop', 'stop', 'process-settled', 'plugin-disposed']);
            } finally {
                settleProcess();
                await runtime.handlers.getV2({ operationId: 'retained-finite', waitForTerminal: true });
                await Promise.all([shutdown, repeatedShutdown]);
            }
        },
    );
    it('keeps temporary drain reversible until final shutdown owns disposal', async () => {
        const admissionDrain = createDaemonAdmissionDrain();
        const disposal: string[] = [];
        const beforeShutdown = createBeforeShutdownDrain({
            admissionDrain,
            spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
            shutdownSpawnDrainGraceMs: 0, shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => null,
            buildUnexpectedSpawnResult: (errorMessage) => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage }),
            disposePluginRuntimeRegistry: async () => { disposal.push('disposed'); },
        });
        const releaseDrain = admissionDrain.beginTemporaryDrain();
        releaseDrain();
        expect(admissionDrain.isQuiescing()).toBe(false);
        expect(disposal).toEqual([]);
        await beforeShutdown();
        releaseDrain();
        expect(admissionDrain.isFinalShutdown()).toBe(true);
        expect(disposal).toEqual(['disposed']);
        await beforeShutdown();
        expect(disposal).toEqual(['disposed']);
    });
    it('retires each exact tracked startup before resolving a grace-expired spawn', async () => {
        const pid = 44_001;
        const events: string[] = [];
        const cancelStartupLaunchBeforeAck = vi.fn(async () => {
            events.push('retire');
            return { status: 'stopped' as const };
        });
        const resolveSpawn = vi.fn(() => {
            events.push('resolve');
        });
        const beforeShutdown = createBeforeShutdownDrain({
            spawnAwaiterByKey: new Map([[legacyPidSessionTrackingKey(pid), {}]]),
            spawnResultResolverByKey:
                new Map([[legacyPidSessionTrackingKey(pid), resolveSpawn]]),
            spawnWebhookTimeoutByKey: new Map(),
            trackedSessionsByKey: new Map([[
                legacyPidSessionTrackingKey(pid),
                {
                    trackingKey: legacyPidSessionTrackingKey(pid), pid,
                    startedBy: 'daemon',
                    happySessionId: `PID-${pid}`,
                    cancelStartupLaunchBeforeAck,
                },
            ]]),
            shutdownSpawnDrainGraceMs: 0,
            shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => null,
            buildUnexpectedSpawnResult: (errorMessage) => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage,
            }),
            buildIncompleteRetirementResult: () => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
                errorMessage:
                    'startup_retirement_incomplete:exit_cleanup_incomplete',
            }),
        });

        await beforeShutdown();

        expect(events).toEqual(['retire', 'resolve']);
        expect(resolveSpawn).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            }),
        );
    });

    it('surfaces incomplete retirement when grace-expired startup cancellation cannot prove disposition', async () => {
        const pid = 44_002;
        const resolveSpawn = vi.fn();
        const beforeShutdown = createBeforeShutdownDrain({
            spawnAwaiterByKey: new Map([[legacyPidSessionTrackingKey(pid), {}]]),
            spawnResultResolverByKey:
                new Map([[legacyPidSessionTrackingKey(pid), resolveSpawn]]),
            spawnWebhookTimeoutByKey: new Map(),
            trackedSessionsByKey: new Map([[
                legacyPidSessionTrackingKey(pid),
                {
                    trackingKey: legacyPidSessionTrackingKey(pid), pid,
                    startedBy: 'daemon',
                    happySessionId: `PID-${pid}`,
                    cancelStartupLaunchBeforeAck: async () => ({
                        status: 'incomplete',
                        reason: 'process_still_running',
                    }),
                },
            ]]),
            shutdownSpawnDrainGraceMs: 0,
            shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => null,
            buildUnexpectedSpawnResult: (errorMessage) => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage,
            }),
            buildIncompleteRetirementResult: () => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
                errorMessage:
                    'startup_retirement_incomplete:exit_cleanup_incomplete',
            }),
        });

        await beforeShutdown();

        expect(resolveSpawn).toHaveBeenCalledWith({
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
            errorMessage:
                'startup_retirement_incomplete:exit_cleanup_incomplete',
        });
    });

    it('does not leak a request-auth descriptor when activation completes after grace-expiry retirement', async () => {
        const pid = 44_003;
        const descriptor = {
            path: '/materialized/.happier/request-auth-capability.json',
            materializationId: 'session-late',
            subjectScopeDigest: 'a'.repeat(64),
            capabilityDigest: 'b'.repeat(64),
        };
        let completeActivation!: (
            value: typeof descriptor,
        ) => void;
        const activationPaused = new Promise<typeof descriptor>(
            (resolve) => {
                completeActivation = resolve;
            },
        );
        const requestAuthRegistry = {
            activate: vi.fn(async () => await activationPaused),
            retire: vi.fn(async () => undefined),
        };
        const launchResourceScope =
            createProviderLaunchResourceScope();
        const activation = activateConnectedAccountRequestAuthForSpawn({
            materializationId: 'session-late',
            materializedRootDir: '/materialized',
            subject: {
                subjectId: 'agent-session:session-late',
                isCurrent: () => true,
                registerRedaction: () => undefined,
                resolvePurposeUse: () => null,
                listPurposeUses: () => [],
            },
            registry: requestAuthRegistry,
            httpPort: 43_123,
            launchResourceScope,
        });
        await vi.waitFor(
            () => expect(requestAuthRegistry.activate)
                .toHaveBeenCalledOnce(),
        );

        const resolveSpawn = vi.fn();
        const beforeShutdown = createBeforeShutdownDrain({
            spawnAwaiterByKey: new Map([[legacyPidSessionTrackingKey(pid), {}]]),
            spawnResultResolverByKey:
                new Map([[legacyPidSessionTrackingKey(pid), resolveSpawn]]),
            spawnWebhookTimeoutByKey: new Map(),
            trackedSessionsByKey: new Map([[
                legacyPidSessionTrackingKey(pid),
                {
                    trackingKey: legacyPidSessionTrackingKey(pid), pid,
                    startedBy: 'daemon',
                    happySessionId: `PID-${pid}`,
                    cancelStartupLaunchBeforeAck: async () => {
                        await launchResourceScope.retire();
                        return { status: 'stopped' };
                    },
                },
            ]]),
            shutdownSpawnDrainGraceMs: 0,
            shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => null,
            buildUnexpectedSpawnResult: (errorMessage) => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage,
            }),
        });

        await beforeShutdown();
        expect(resolveSpawn).toHaveBeenCalledOnce();
        completeActivation(descriptor);
        await expect(activation).rejects.toThrow(
            'Provider launch resource scope is no longer open',
        );
        expect(requestAuthRegistry.retire).toHaveBeenCalledOnce();
        expect(requestAuthRegistry.retire)
            .toHaveBeenCalledWith(descriptor);
    });

    it('defers shutdown completion until pending machine RPC requests settle', async () => {
        let resolvePendingRpc!: () => void;
        const apiMachineForSessions = {
            awaitPendingRpcRequests: vi.fn(async () => await new Promise<void>((resolve) => {
                resolvePendingRpc = resolve;
            })),
        };
        const beforeShutdown = createBeforeShutdownDrain({
            spawnAwaiterByKey: new Map(),
            spawnResultResolverByKey: new Map(),
            spawnWebhookTimeoutByKey: new Map(),
            shutdownSpawnDrainGraceMs: 1_000,
            shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => apiMachineForSessions,
            buildUnexpectedSpawnResult: () => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: 'unexpected',
            }),
        });

        let settled = false;
        const pendingDrain = beforeShutdown().then(() => {
            settled = true;
        });

        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(apiMachineForSessions.awaitPendingRpcRequests).toHaveBeenCalledTimes(1);
        expect(settled).toBe(false);

        resolvePendingRpc();
        await pendingDrain;

        expect(settled).toBe(true);
    });

    it('still retires the plugin runtime and background work when finite execution retirement fails', async () => {
        const drainBackgroundServerWork = vi.fn(async () => {});
        const disposePluginRuntimeRegistry = vi.fn(async () => {});
        const retirementFailure = new Error('finite retirement failed');
        const beforeShutdown = createBeforeShutdownDrain({
            spawnAwaiterByKey: new Map(),
            spawnResultResolverByKey: new Map(),
            spawnWebhookTimeoutByKey: new Map(),
            shutdownSpawnDrainGraceMs: 100,
            shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => null,
            buildUnexpectedSpawnResult: () => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: 'unexpected',
            }),
            retireFiniteExecution: async () => { throw retirementFailure; },
            drainBackgroundServerWork,
            disposePluginRuntimeRegistry,
        });

        await expect(beforeShutdown()).rejects.toBe(retirementFailure);

        expect(drainBackgroundServerWork).toHaveBeenCalledTimes(1);
        expect(disposePluginRuntimeRegistry).toHaveBeenCalledTimes(1);
    });

    it('runs background server-work drains even when no spawn or RPC work is pending', async () => {
        const drainBackgroundServerWork = vi.fn(async () => {});
        const beforeShutdown = createBeforeShutdownDrain({
            spawnAwaiterByKey: new Map(),
            spawnResultResolverByKey: new Map(),
            spawnWebhookTimeoutByKey: new Map(),
            shutdownSpawnDrainGraceMs: 100,
            shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => null,
            buildUnexpectedSpawnResult: () => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: 'unexpected',
            }),
            drainBackgroundServerWork,
        });

        await beforeShutdown();

        expect(drainBackgroundServerWork).toHaveBeenCalledTimes(1);
    });

    it('keeps background transports live until pending RPC requests drain, then disposes plugin runtime', async () => {
        const calls: string[] = [];
        const apiMachineForSessions = {
            awaitPendingRpcRequests: vi.fn(async () => {
                calls.push('rpcDrain');
            }),
        };
        const beforeShutdown = createBeforeShutdownDrain({
            spawnAwaiterByKey: new Map(),
            spawnResultResolverByKey: new Map(),
            spawnWebhookTimeoutByKey: new Map(),
            shutdownSpawnDrainGraceMs: 100,
            shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => apiMachineForSessions,
            buildUnexpectedSpawnResult: () => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: 'unexpected',
            }),
            drainBackgroundServerWork: async () => {
                calls.push('backgroundDrain');
            },
            releaseMachineConnectivityResources: async () => {
                await Promise.resolve();
                calls.push('machineConnectivityReleased');
            },
            disposePluginRuntimeRegistry: async () => {
                calls.push('pluginRuntimeDispose');
            },
        });

        await beforeShutdown();

        expect(calls).toEqual(['rpcDrain', 'backgroundDrain', 'machineConnectivityReleased', 'pluginRuntimeDispose']);
    });

    it('retires the plugins when a connectivity release never settles', async () => {
        const disposePluginRuntimeRegistry = vi.fn(async () => {});
        const beforeShutdown = createBeforeShutdownDrain({
            spawnAwaiterByKey: new Map(),
            spawnResultResolverByKey: new Map(),
            spawnWebhookTimeoutByKey: new Map(),
            shutdownSpawnDrainGraceMs: 100,
            shutdownSpawnDrainPollMs: 10,
            getApiMachineForSessions: () => null,
            buildUnexpectedSpawnResult: () => ({
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: 'unexpected',
            }),
            releaseMachineConnectivityResources: () => new Promise<void>(() => {}),
            disposePluginRuntimeRegistry,
        });

        await beforeShutdown();

        expect(disposePluginRuntimeRegistry).toHaveBeenCalledTimes(1);
    });
});
