import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { logger } from '@/ui/logger';
import { createPreparedSessionStart } from '@/testkit/preparedSessionStart';
import { describe, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';

import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createSessionStartupProjectSpawn } from './sessionStartupProjectOperation';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { awaitTrackedRunnerAgentSessionOpen } from '@/daemon/agentRuntime/runnerAgentSessionOpenAttestation';
import { createDisconnectedTerminalHostResumeLifecycle } from '@/daemon/startup/disconnectedTerminalHostResumeLifecycle';
import { createSessionLiveWorkProducer } from '@/daemon/lifecycle/sessionLiveWorkProducer';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { resolveSessionStartupTimeoutMs } from '@/daemon/spawn/waitForSessionWebhook';
import { createSpawnNewSessionLifecycleActionHandler } from './createSpawnNewSessionLifecycleActionHandler';
import { createMachineSessionServerStartSpawnLifecycleTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';

describe('resume native startup observation', () => {
    it.each(['resume', 'cancel', 'native-timeout'] as const)('retains the original startup through a long setup review until %s', async decision => {
        vi.useFakeTimers();
        const timeoutMs = resolveSessionStartupTimeoutMs();
        const scope = { accountId: 'person', machineId: 'machine' };
        const details = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'setup',
            reviewedEffect: { commands: ['reviewed command'] } } as const;
        const admission = createProjectWorkerAdmission({ machineId: 'machine', admissionDrain: createDaemonAdmissionDrain(),
            readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'default', metadataVersion: 1 }) });
        const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(4321),
            startedBy: 'daemon', pid: 4321, happySessionId: 'session',
            agentRuntimeDaemonServiceAuthorityFilePath: '/fixture/runner-authority.json' };
        const changes = createSessionLiveWorkProducer({ readSessions: () => [tracked],
            readActivity: async () => ({ session: 'unknown', input: 'unknown' }) });
        const operations = createHostActionOperationRuntime({ machineId: 'machine',
            resolveAccountId: async () => 'person', generateOperationId: () => 'startup', supportsCoreCancellation: () => true });
        let observationStarted!: () => void;
        const started = new Promise<void>(resolve => { observationStarted = resolve; });
        let settled = false;
        let nativeOpens = 0;
        const stops: string[] = [];
        const observing = operations.observeExecution({ actionId: 'session.spawn_new',
            input: createPreparedSessionStart('creation'), execute: async operation => {
                const spawn = createSessionStartupProjectSpawn({
                    context: { signal: operation.signal, localActionContext: operation },
                    spawnSession: async options => {
                        const startup = options.projectSetupOperation!;
                        startup.operationOwnerUpdate.update({ domainRef: { kind: 'projectCommand', purpose: 'setup',
                            serverId: 'home', machineId: 'machine', workspaceRefId: 'workspace', cwd: '/repo' } });
                        void admission.execute({ operationId: 'startup', workspaceRefId: 'workspace', signal: operation.signal,
                            accept() {}, run: async reservation => {
                                reservation.phase('setup');
                                try {
                                    await startup.operationReview!.waitForResume(details);
                                    if (decision !== 'native-timeout') {
                                        nativeOpens++;
                                        tracked.agentRuntimeDaemonServiceSessionOpenAttestation = {
                                            request: { kind: 'create', sessionId: 'session', cwd: '/repo' }, providerSessionId: null };
                                        changes.notifySessionChanged('session');
                                    }
                                    return { kind: 'no_launch', result: { ok: true, result: {} } };
                                } catch {
                                    return { kind: 'no_launch', result: { ok: false, errorCode: 'cancelled', error: 'cancelled' } };
                                }
                            } });
                        return { type: 'success', sessionId: 'session' };
                    },
                    stopSession: async stopped => { stops.push(stopped); return true; },
                    awaitAgentSessionOpen: input => {
                        observationStarted();
                        return awaitTrackedRunnerAgentSessionOpen({ ...input,
                            getTrackedSessions: () => [tracked],
                            subscribeChanges: listener => changes.subscribe(listener, 'session') });
                    },
                });
                const result = await spawn({ directory: '/repo' });
                settled = true;
                return { ok: true, result };
            } });
        void observing.catch(() => undefined);
        try {
            await started;
            await vi.advanceTimersByTimeAsync(timeoutMs + 1_000);
            expect(settled).toBe(false);
            expect(operations.store.get(scope, 'startup')).toMatchObject({ state: 'running', setupReview: details });
            expect(admission.dependencies()).toMatchObject([{ operationId: 'startup', state: 'setup' }]);
            if (decision !== 'cancel') {
                // Exact re-entry resumes the existing review continuation.
                const replay = operations.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('creation'),
                    execute: async () => { throw new Error('Must not replay startup'); } });
                if (decision === 'native-timeout') {
                    await vi.advanceTimersByTimeAsync(timeoutMs - 1);
                    expect(settled).toBe(false);
                    await vi.advanceTimersByTimeAsync(1);
                    await expect(observing).resolves.toMatchObject({ result: { type: 'error',
                        errorDetail: { code: 'SESSION_WEBHOOK_TIMEOUT' } } });
                }
                await replay;
                await observing;
                expect(settled).toBe(true);
                expect(nativeOpens).toBe(decision === 'resume' ? 1 : 0);
            } else {
                operations.runner.cancel(scope, 'startup');
                await expect(observing).resolves.toMatchObject({ result: { type: 'error', errorCode: 'cancelled', sessionId: 'session' } });
                expect(stops).toEqual(['session']);
                await vi.advanceTimersByTimeAsync(0);
                expect(nativeOpens).toBe(0);
            }
            expect(admission.dependencies()).toEqual([]);
        } finally {
            // Native open is the process boundary; the tracked-runner wait and
            // original Action lifecycle above are the production owners.
            tracked.agentRuntimeDaemonServiceSessionOpenAttestation = {
                request: { kind: 'create', sessionId: 'session', cwd: '/repo' }, providerSessionId: null };
            changes.notifySessionChanged('session');
            operations.runner.cancel(scope, 'startup');
            try { await observing.catch(() => undefined); } finally { vi.useRealTimers(); }
        }
    });
    it('keeps the admitted Session requester on postbirth HTTP effects instead of spending the daemon credential', async () => {
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(19));
        const target = { kind: 'machine' as const, machineId: 'controller' };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-session-root', binding: {
            accountId: 'requester', custodianAccountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
            accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'session.spawn_new', requestId: 'creation',
            machineId: target.machineId, installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
        } });
        const operations = createHostActionOperationRuntime({ machineId: target.machineId,
            resolveAccountId: async () => 'requester', generateOperationId: () => 'startup-operation' });
        let signedByOriginalRequester = false;
        await operations.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('creation'), execute: async operation => {
            const lifecycle = createSpawnNewSessionLifecycleActionHandler({
                stopSession: async () => true,
                awaitAgentSessionOpen: async () => ({ status: 'opened', request: { kind: 'create', sessionId: 'committed-session', cwd: '/repo' } }),
                spawnSession: async options => {
                    const request = { method: 'POST', path: '/v1/machines/managed/controller/context',
                        body: { homeId: 'home', managedId: 'managed', sessionId: 'committed-session', expectedIntentRevision: 0,
                            controller: { machineId: target.machineId, installationId: 'installation' } } };
                    const resolved = resolveExternalActionServerRequestHeaders({ context: options.projectSetupOperation,
                        effectActionId: 'session.spawn_new', ...request, daemonToken: 'daemon-credential',
                        serverIdentityId: 'home', installationId: 'installation', privateKey: keys.secretKey });
                    signedByOriginalRequester = resolved.ok && verifyExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, target, installationId: 'installation', requestId: 'creation',
                        effectActionId: 'session.spawn_new', ...request,
                        signature: resolved.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER], publicKey: keys.publicKey });
                    return { type: 'success', sessionId: 'committed-session' };
                } });
            const transport = createMachineSessionServerStartSpawnLifecycleTransport({ spawnLifecycleHandler: lifecycle });
            // The canonical exact-daemon creator forwards its admitted root and
            // operation ports in localActionContext; no serialized RPC runs.
            expect(await transport.spawn({ directory: '/repo',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            }, { signal: operation.signal,
                localActionContext: { ...operation, externalActionExecutionAuthorization: authorization,
                    externalActionTarget: target } })).toMatchObject({ type: 'success', sessionId: 'committed-session' });
            return { ok: true, result: {} };
        } });
        expect(signedByOriginalRequester).toBe(true);
    });
    it.each(['their computer connection', "the owner's own ingress"] as const)(
        "carries a Team member's own request and what they signed through a start on another person's computer, over %s", async route => {
        const target = { kind: 'machine' as const, machineId: 'owner-machine' };
        const originalActionEnvelope = { v: 1 as const, requestId: 'member-start', target, input: { directory: '/repo' } };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'member-root', binding: {
            accountId: 'member', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
            accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'session.spawn_new', requestId: 'member-start',
            machineId: target.machineId, installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
        } });
        const operations = createHostActionOperationRuntime({ machineId: target.machineId, resolveAccountId: async () => 'member' });
        const launched: unknown[] = [];
        await operations.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('member-start'), execute: async operation => {
            await createSessionStartupProjectSpawn({ stopSession: async () => true,
                context: { signal: operation.signal, ...(route === 'their computer connection'
                    ? { callerInputAuthorization: authorization, originalActionEnvelope, localActionContext: operation }
                    : { localActionContext: { ...operation, externalActionExecutionAuthorization: authorization, originalActionEnvelope } }) },
                spawnSession: async options => { launched.push(options.projectSetupOperation); return { type: 'success', sessionId: 'started' }; },
                awaitAgentSessionOpen: async () => ({ status: 'opened', request: { kind: 'create', sessionId: 'started', cwd: '/repo' } }),
            })({ directory: '/repo' });
            return { ok: true, result: {} };
        } });
        expect(launched).toEqual([expect.objectContaining({ externalActionExecutionAuthorization: authorization, originalActionEnvelope })]);
    });
    it('refuses resume when native startup observation is unavailable', async () => {
        const spawn = createSessionStartupProjectSpawn({ context: undefined,
            spawnSession: async () => { throw new Error('must not launch without observation'); } });
        await expect(spawn({ directory: '/repo', existingSessionId: 'resumed-session' }))
            .resolves.toMatchObject({ type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE',
                errorDetail: { kind: 'launch_error', code: 'session_startup_observation_unavailable' } });
    });
    it.each(['complete', 'reject'] as const)(
        'returns the launch failure before exact runner cleanup can %s', async cleanupOutcome => {
            const sessionId = 'failed-session';
            const failureCause = { phase: 'client_start', failureReason: 'unclassified_provider_error',
                providerErrorCode: 'acp_process_exited', providerErrorMessage: 'exit 23: fixture closed on purpose' } as const;
            const tracked: TrackedSession = {
                trackingKey: legacyPidSessionTrackingKey(4321), startedBy: 'daemon', pid: 4321, happySessionId: sessionId,
                agentRuntimeDaemonServiceAuthorityFilePath: '/fixture/runner-authority.json',
                agentRuntimeDaemonServiceSessionOpenAttestation: {
                    request: { kind: 'create', sessionId, cwd: '/repo' }, providerSessionId: null,
                    failure: { phase: 'agent_runtime_open', code: 'agent_session_error', failureCause },
                },
            };
            const changes = createSessionLiveWorkProducer({ readSessions: () => [tracked],
                readActivity: async () => ({ session: 'unknown', input: 'unknown' }) });
            const stopOwner = createDisconnectedTerminalHostResumeLifecycle({
                unresolvedTerminalHostSessionIds: new Set(), clearUnresolvedTerminalHostSession() {},
                findDisconnectedCandidate: () => null,
                resolveResumeGateForCandidate: async () => { throw new Error('there is no terminal candidate'); },
                retireCandidate() {},
            });
            const cleanup = Promise.withResolvers<void>();
            const logged = vi.spyOn(logger, 'infoFile');
            const finishCleanup = () => cleanup.resolve();
            let witness: TrackedSession | undefined;
            const operations = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'person' });
            const observing = operations.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('creation'),
                execute: async operation => {
                    const spawn = createSessionStartupProjectSpawn({
                        context: { signal: operation.signal, localActionContext: operation },
                        spawnSession: async () => ({ type: 'success', sessionId }),
                        awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ ...input,
                            getTrackedSessions: () => [tracked],
                            subscribeChanges: listener => changes.subscribe(listener, sessionId) }),
                        stopSession: (id, options) => stopOwner.runStop(id, async () => {
                            witness = options?.expectedTrackedRunner?.tracked;
                            await cleanup.promise;
                            return { stopResult: { status: 'not_found' } };
                        }),
                    });
                    return { ok: true, result: await spawn({ directory: '/repo' }) };
                } });
            let observed: Awaited<typeof observing> | undefined;
            void observing.then(value => { observed = value; }, () => {});
            try {
                await new Promise<void>(resolve => { setImmediate(resolve); });
                expect(witness).toBe(tracked);
                expect(observed).toMatchObject({ result: { type: 'error', sessionId,
                    errorDetail: { code: 'agent_session_error', failureCause: { ...failureCause, retryable: false } } } });
                const resume = stopOwner.resolveResumePreGate(sessionId);
                let resumeSettled = false;
                void resume.then(() => { resumeSettled = true; }, () => { resumeSettled = true; });
                await new Promise<void>(resolve => { setImmediate(resolve); });
                expect(resumeSettled).toBe(false);
                if (cleanupOutcome === 'reject') {
                    cleanup.reject(new Error('physical cleanup failed'));
                    await expect(resume).rejects.toThrow('physical cleanup failed');
                    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith(
                        '[SESSION STARTUP] Refused runner retirement failed', { sessionId },
                    ));
                } else {
                    finishCleanup();
                    await expect(resume).resolves.toBeNull();
                }
            } finally {
                finishCleanup();
                await observing;
                logged.mockRestore();
            }
        },
    );

    it('does not report a webhook-acknowledged resume as opened before native authentication settles', async () => {
        let finishNativeOpen!: () => void;
        const nativeOpen = new Promise<void>(resolve => { finishNativeOpen = resolve; });
        let settled = false;
        const spawn = createSessionStartupProjectSpawn({
            context: undefined,
            stopSession: async () => true,
            spawnSession: async () => ({ type: 'success', sessionId: 'resumed-session' }),
            awaitAgentSessionOpen: async () => {
                await nativeOpen;
                return { status: 'runner_exited', code: 'acp_session_start_failed',
                    failureCause: { phase: 'authentication', failureReason: 'unclassified_provider_error',
                        providerErrorCode: 'acp_authenticate_timeout' } };
            },
        });
        const result = spawn({ directory: '/repo', existingSessionId: 'resumed-session' });
        void result.then(() => { settled = true; });
        await new Promise<void>(resolve => { setImmediate(resolve); });
        try {
            expect(settled).toBe(false);
        } finally { finishNativeOpen(); }
        await expect(result).resolves.toMatchObject({ type: 'error', errorDetail: {
            kind: 'launch_error', code: 'acp_session_start_failed',
            failureCause: { phase: 'authentication', providerErrorCode: 'acp_authenticate_timeout' },
        } });
    });

    it.each([
        ['alone when the Agent gave only the code behind it', 'agent_tool_list_unsupported', undefined, ''],
        ["with the Agent's own reason", 'acp_authenticate_timeout', 'No answer', ': acp_authenticate_timeout: No answer'],
    ] as const)('says why a start was refused in its sentence, %s', async (_case, providerErrorCode, providerErrorMessage, detail) => {
        const spawn = createSessionStartupProjectSpawn({
            context: undefined,
            stopSession: async () => true,
            spawnSession: async () => ({ type: 'success', sessionId: 'refused-session' }),
            awaitAgentSessionOpen: async () => ({ status: 'runner_exited', code: 'agent_tool_list_unsupported',
                failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error', providerErrorCode,
                    ...(providerErrorMessage ? { providerErrorMessage } : {}) } }),
        });
        const message = `${readSessionStartupFailurePreview('agent_tool_list_unsupported')}${detail}`;
        await expect(spawn({ directory: '/repo', existingSessionId: 'refused-session' })).resolves.toMatchObject({
            errorMessage: message, errorDetail: { code: 'agent_tool_list_unsupported', message } });
    });

    it('explains an unconfirmed daemon operation without displaying the diagnostic code', async () => {
        const providerErrorCode = 'native_agent_privileged_effect_outcome_unknown';
        const cause = { phase: 'client_start', failureReason: 'unknown', providerErrorCode } as const;
        const tracked: TrackedSession = {
            trackingKey: legacyPidSessionTrackingKey(4321), startedBy: 'daemon', pid: 4321, happySessionId: 'refused-session',
            agentRuntimeDaemonServiceAuthorityFilePath: '/fixture/runner-authority.json',
            agentRuntimeDaemonServiceSessionOpenAttestation: {
                request: { kind: 'create', sessionId: 'refused-session', cwd: '/repo' }, providerSessionId: null,
                failure: { phase: 'agent_runtime_open', code: 'agent_session_error', failureCause: cause },
            },
        };
        const changes = createSessionLiveWorkProducer({ readSessions: () => [tracked],
            readActivity: async () => ({ session: 'unknown', input: 'unknown' }) });
        const spawn = createSessionStartupProjectSpawn({
            context: undefined,
            stopSession: async () => true,
            spawnSession: async () => ({ type: 'success', sessionId: 'refused-session' }),
            awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ ...input,
                getTrackedSessions: () => [tracked],
                subscribeChanges: listener => changes.subscribe(listener, 'refused-session') }),
        });
        const result = await spawn({ directory: '/repo', existingSessionId: 'refused-session' });
        expect(result).toMatchObject({ type: 'error', errorMessage: expect.stringMatching(/check.*target machine/iu),
            errorDetail: { message: expect.not.stringContaining(providerErrorCode), failureCause: cause } });
        expect(result).toMatchObject({ errorMessage: expect.not.stringContaining(providerErrorCode) });
    });

    it.each([
        ['that computer refused', 'providers.runtime_start', true],
        ['this computer could not pass the model on to its Agent', 'providers.team_credential.consumer_endpoint', false],
    ] as const)('blames the computer behind a shared model only when %s', async (_case, phase, blamed) => {
        const errorCode = 'plugin_packaged_runtime_binary_unavailable';
        const spawn = createSessionStartupProjectSpawn({
            context: undefined,
            stopSession: async () => true,
            spawnSession: async () => ({ type: 'success', sessionId: 'refused-session' }),
            awaitAgentSessionOpen: async () => ({ status: 'runner_exited', code: 'provider_endpoint_unavailable',
                failureCause: { phase: 'authentication', failureReason: 'unknown', providerErrorCode: errorCode,
                    actionCause: { phase, errorClass: 'Error', errorCode, httpStatus: null } } }),
        });
        const result = await spawn({ directory: '/repo', existingSessionId: 'refused-session', modelSelection: { v: 2, updatedAt: 1, ref: {
            source: 'team_resource', resourceId: 'resource-1', teamId: 'team-1', expectedResourceRevision: 1, deliveryMode: 'brokered',
            agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5' } } });
        const sentence = 'The computer of the person who shares this model couldn\u2019t open it right now. Try again, or ask them.';
        if (blamed) expect(result).toMatchObject({ errorMessage: sentence, errorDetail: { message: sentence } });
        else expect(result).toMatchObject({ errorMessage: expect.not.stringContaining('who shares') });
    });

    it('preserves a successfully opened resume without a project setup operation', async () => {
        const spawn = createSessionStartupProjectSpawn({
            context: undefined,
            stopSession: async () => true,
            spawnSession: async () => ({ type: 'success', sessionId: 'resumed-session' }),
            awaitAgentSessionOpen: async () => ({ status: 'opened',
                request: { kind: 'create', sessionId: 'resumed-session', cwd: '/repo' } }),
        });
        await expect(spawn({ directory: '/repo', existingSessionId: 'resumed-session' }))
            .resolves.toEqual({ type: 'success', sessionId: 'resumed-session' });
    });

    it('answers a start stopped before anything was launched as cancelled, and passes any other failure on', async () => {
        const start = (stop: boolean) => {
            const controller = new AbortController();
            return createSessionStartupProjectSpawn({
                context: { signal: controller.signal },
                stopSession: async () => true,
                // The launch owner throws only while it still prepares: no Agent was started.
                spawnSession: async () => {
                    if (stop) controller.abort('person-stop');
                    controller.signal.throwIfAborted();
                    throw new Error('preparation failed');
                },
                awaitAgentSessionOpen: async () => { throw new Error('No Agent to observe'); },
            })({ directory: '/repo' });
        };
        await expect(start(true)).resolves.toEqual({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CANCELLED, errorMessage: 'cancelled' });
        await expect(start(false)).rejects.toThrow('preparation failed');
    });

    it('answers a new Session stopped while its Agent still opened as cancelled', async () => {
        const operations = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'person', generateOperationId: () => 'stopped-start' });
        let started: unknown;
        await operations.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('creation'), execute: async operation => {
            started = await createSessionStartupProjectSpawn({
                context: { signal: operation.signal, localActionContext: operation },
                stopSession: async () => true,
                spawnSession: async () => ({ type: 'success', sessionId: 'stopped-session' }),
                // Stop Session ended the runner; the start's own operation was not cancelled.
                awaitAgentSessionOpen: async () => ({ status: 'runner_exited', code: 'intent_changed', childExit: { code: 0, signal: null } }),
            })({ directory: '/repo' });
            return { ok: true, result: null };
        } });
        expect(started).toEqual({ type: 'error', sessionId: 'stopped-session', errorCode: SPAWN_SESSION_ERROR_CODES.CANCELLED, errorMessage: 'cancelled' });
    });

    it('retains the exact admitted spawn Action for setup autostart rather than inferring a new parent', async () => {
        const target = { kind: 'machine' as const, machineId: 'machine' };
        const originalInput = { directory: '/original-project', creationKey: 'original-creation' };
        const envelope = { v: 1 as const, requestId: 'spawn', target, input: originalInput };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted', binding: {
            serverIdentityId: 'home', accountId: 'person', authentication: { kind: 'account', tokenEpoch: 0 },
            actionId: 'session.spawn_new', requestId: 'spawn', requestEnvelopeDigest: 'a'.repeat(43),
            machineId: 'machine', custodianAccountId: 'person', installationId: 'installation', target, accountEncryptionMode: 'plain',
        } });
        const operations = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'person', generateOperationId: () => 'startup' });
        await operations.observeExecution({ actionId: 'session.spawn_new', input: originalInput, execute: async operation => {
            const retained = { parent: { actionId: 'session.spawn_new' as const, input: originalInput }, context: {
                surface: 'rpc' as const, authority: 'account_automation' as const,
                originalActionEnvelope: envelope, externalActionExecutionAuthorization: authorization, externalActionTarget: target,
                executeHostReviewedChildAction: async () => ({ ok: false as const, errorCode: 'unsupported_action', error: 'unsupported_action' }),
            } };
            const spawn = createSessionStartupProjectSpawn({ context: { signal: operation.signal,
                localActionContext: { ...operation, setupAutostart: retained } },
                awaitAgentSessionOpen: async () => ({ status: 'opened', request: { kind: 'create', sessionId: 'session', cwd: '/resolved-project' } }),
                stopSession: async () => true,
                spawnSession: async options => {
                    expect(options.projectSetupOperation?.setupAutostart?.parent).toEqual({ actionId: 'session.spawn_new', input: originalInput });
                    expect(options.projectSetupOperation?.setupAutostart?.context.externalActionExecutionAuthorization).toBe(authorization);
                    return { type: 'success', sessionId: 'session' };
                } });
            await spawn({ directory: '/resolved-project' });
            return { ok: true, result: {} };
        } });
    });
});
