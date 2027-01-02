import { createSessionLiveWorkProducer } from '@/daemon/lifecycle/sessionLiveWorkProducer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { ChildProcess, spawn } from 'node:child_process';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { ProviderBoundModelRefSchema, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createDaemonControlApp, startDaemonStartupControl, type AgentRuntimeDaemonServiceRoutes } from '@/daemon/controlServer';
import { createDaemonLocalSessionControl } from '@/daemon/sessions/createDaemonLocalSessionControl';
import { createStopSession } from '@/daemon/sessions/stopSession';
import { createRunnerAgentDaemonFacetService } from '@/daemon/agentRuntime/runnerAgentDaemonFacetService';
import { createExternalSessionHostOperationOwner } from '@/session/external/hostOperationOwner';
import { notifyDaemonConnectedServiceRuntimeAuthFailure, recoverExecutionRunConnectedServiceRuntimeFailure } from '@/daemon/controlClient';
import { isValidConnectedServiceRunMaterializeToken } from '@/daemon/connectedServices/runs/capabilityToken';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { createConnectedServicePredictiveSwitchGuard } from '@/daemon/connectedServices/accountGroups/switching/connectedServicePredictiveSwitchGuard';
import { setImmediate } from 'node:timers/promises';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle, type SessionLoopLifecycleParams } from '../loop/lifecycle';
import { createLifecycleParams } from '../loop/lifecycle.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { createConnectedServiceContinuationMessageDispatcher } from '@/daemon/connectedServices/continuation/createConnectedServiceContinuationMessageDispatcher';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY } from './agentRuntimeRunnerEnvironment';
import { createAgentRuntimeDaemonServiceAuthorityFixture as createTestAuthority } from './agentRuntimeDaemonServiceAuthority.testkit';

import { hashProcessCommand, readSessionMarker } from '@/daemon/sessionRegistry';
import { adoptSessionsFromMarkers } from '@/daemon/reattach';
import { persistAcceptedSpawnMarker } from '@/daemon/spawn/persistAcceptedSpawnMarker';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { readConnectedServiceRuntimeAuthFailureSourceBinding } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { authorizeConnectedServiceRuntimeAuthFailureSource, handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { configuration } from '@/configuration';
import { writeJsonAtomicSync } from '@/utils/fs/writeJsonAtomicSync';
import { TeamCredentialDirectMaterialOperationError } from '@happier-dev/protocol/teams/credentials/directMaterialOpenerV1';
import {
  hashAgentRuntimeSessionBridgeToken,
  publishAgentRuntimeDaemonServiceAuthority,
} from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { sanitizeNativeAgentSessionBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { logger } from '@/ui/logger';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { awaitTrackedRunnerAgentSessionOpen } from '@/daemon/agentRuntime/runnerAgentSessionOpenAttestation';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import type { TrackedSession } from '@/daemon/types';
import * as privateBearerFile from '@/daemon/privateBearerFile';
import { projectRunnerDaemonPluginServicesFailure } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { prepareRunnerDaemonPluginServices } from './runnerDaemonPluginServices';
import { encodeRunnerDaemonPluginServiceWireValueV1, RunnerDaemonSharedGatewayHttpBindingV1Schema } from './agentRuntimeDaemonPluginServicesProtocol';
import {
  admitCurrentRunnerSessionInput,
  authorizeCurrentAgentRuntimeDaemonModelTransition,
  closeCurrentRunnerTeamCredentialProviderBinding,
  dispatchCurrentAgentRuntimeDaemonServiceRequest,
  dispatchCurrentRunnerDaemonPluginService,
  attestCurrentRunnerAgentSessionOpen,
  isCurrentRunnerAgentRuntimeDaemonServiceAuthorityTransition,
  openCurrentRunnerTeamCredentialProviderBinding,
  readCurrentRunnerTeamCredentialBrokerFailureEvidence,
  RUNNER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_TRANSITION_CODE,
  resolveCurrentAgentRuntimeDaemonTurnContributions,
} from './agentRuntimeDaemonServiceAuthorityClient';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { createSessionBrokerApplicationEvidence } from '@/providers/broker/sessionBrokerApplicationEvidence';
import { createRunnerManagedProviderConsumerAccess } from './runnerManagedProviderConsumerAccess';
import { managedProviderBootstrap } from './runnerManagedProviderBootstrap.testkit';
import { createRunnerAgentDaemonFacets } from './runnerAgentDaemonFacets';
import { RunnerAgentDaemonFacetOperationV1Schema } from './agentRuntimeDaemonFacetProtocol';
import { AgentRuntimeDaemonServiceRequestV1Schema } from './agentRuntimeDaemonServiceProtocol';

const sessionChanges = createSessionLiveWorkProducer({
  readSessions: () => [],
  readActivity: async () => ({ session: 'unknown', input: 'unknown' }),
});

const roots: string[] = [];
const processIdentityMock = vi.hoisted(() => vi.fn());
const runnerIdentityMock = vi.hoisted(() => vi.fn());

vi.mock('@/daemon/processIdentity', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/processIdentity')>(),
  readProcessIdentityByPid: processIdentityMock,
}));
vi.mock('@/utils/loadUndici', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/loadUndici')>();
  return {
    loadUndici: async () => {
      const undici = await actual.loadUndici();
      return vi.isMockFunction(globalThis.fetch) ? { ...undici, fetch: globalThis.fetch } : undici;
    },
  };
});
vi.mock(
  '@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity',
  () => ({
    resolveSessionRunnerEntrypointIdentityFromProcessCommand:
      runnerIdentityMock,
  }),
);

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
  })));
});


describe('current Agent runtime daemon service authority client', () => {

  it('preserves a typed Session-open refusal through the native startup boundary without upstream prose', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-open-attestation-refusal-'));
    roots.push(happyHomeDir);
    const command = 'node /probe/.runner-snapshots/runner-a/index.mjs';
    const runner = { pid: process.pid, processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:runner-a' };
    processIdentityMock.mockResolvedValue({ pid: process.pid, processStartTimeMs: runner.processStartTimeMs, command });
    const { resolveSessionRunnerEntrypointIdentityFromProcessCommand } = await vi.importActual<
      typeof import('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity')
    >('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity');
    runnerIdentityMock.mockImplementation(resolveSessionRunnerEntrypointIdentityFromProcessCommand);
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: 31_001, capability: 'A'.repeat(43) });
    // Substitute OS observation and daemon HTTP; retain real runner parsing, authority and error projection.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      ok: false, error: { code: 'agent_runtime_daemon_service_session_open_attestation_unavailable',
        message: 'PRIVATE_DAEMON_RESPONSE_BODY' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const failure = await attestCurrentRunnerAgentSessionOpen({ authority, requestId: 'attest-refused',
      phase: 'prepare', request: { kind: 'create', sessionId: authority.sessionId, cwd: '/workspace' },
      providerSessionId: null,
    }).then(() => null, (error: unknown) => sanitizeNativeAgentSessionBoundaryError(error, true));
    expect(failure).toMatchObject({ code: 'native_agent_privileged_effect_authority_unavailable',
      failureCause: { phase: 'turn_start', actionCause: {
        phase: 'agent_runtime.daemon_result', errorClass: 'Error',
        errorCode: 'agent_runtime_daemon_service_session_open_attestation_unavailable', httpStatus: null } } });
    expect(JSON.stringify(failure)).not.toContain('PRIVATE_DAEMON_RESPONSE_BODY');
  });

  it('reports a failed Grok Team binding as before the native effect, with its daemon response status', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-grok-team-binding-refusal-'));
    roots.push(happyHomeDir);
    const command = 'node /probe/.runner-snapshots/runner-a/index.mjs';
    const runner = { pid: process.pid, processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:runner-a' };
    processIdentityMock.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
    const { resolveSessionRunnerEntrypointIdentityFromProcessCommand } = await vi.importActual<
      typeof import('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity')
    >('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity');
    runnerIdentityMock.mockImplementation(resolveSessionRunnerEntrypointIdentityFromProcessCommand);
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: 31_001, capability: 'A'.repeat(43) });
    // The failed daemon HTTP hop is outside the runner; the binding and runtime issue owners stay real.
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ statusCode: 500, error: 'Internal Server Error',
      message: 'PRIVATE_DAEMON_RESPONSE_BODY' }, { status: 500 })));
    const refusal = await openCurrentRunnerTeamCredentialProviderBinding({ authority,
      operation: { kind: 'provider_broker.binding.open', resourceId: 'resource-1', expectedResourceRevision: 3,
        agentTargetKey: 'agent:happier.agent.grok/grok', modelId: 'muse-spark-1.3-contributor' },
    }).then(() => null, (error: unknown) => sanitizeNativeAgentSessionBoundaryError(error, true));
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: refusal,
      occurredAt: runner.processStartTimeMs + 1 });
    expect(issue).toMatchObject({ code: 'native_agent_privileged_effect_authority_unavailable',
      failureCause: { code: 'native_agent_privileged_effect_authority_unavailable', phase: 'turn_start',
        actionCause: { phase: 'agent_runtime.daemon_response', errorClass: 'HttpStatusError', httpStatus: 500 } } });
    expect(JSON.stringify(issue)).not.toContain('PRIVATE_DAEMON_RESPONSE_BODY');
  });

  it.each([
    ['connected_service_credential_reconnect_required', 'team_credential'],
    ['provider_compatibility_unverified', 'agent_session_error'],
    ['broker_unavailable', 'team_credential'],
    ['update_required', 'team_credential'],
    ['team_credential_usage_limit', 'team_credential'],
    ['team_credential_provider_selection_not_current', 'agent_session_error'],
    ['provider_endpoint_unavailable', 'agent_session_error'],
  ] as const)('retains native binding refusal %s through exact-runner startup attribution', async (code, source) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-native-binding-refusal-'));
    roots.push(happyHomeDir);
    const command = `${process.execPath} /fixture/.runner-snapshots/runner-a/index.mjs daemon start-sync`;
    const runner = { pid: process.pid, processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:runner-a' };
    processIdentityMock.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
    const { resolveSessionRunnerEntrypointIdentityFromProcessCommand } = await vi.importActual<
      typeof import('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity')
    >('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity');
    runnerIdentityMock.mockImplementation(resolveSessionRunnerEntrypointIdentityFromProcessCommand);
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: 31_001, capability: 'A'.repeat(43) });
    // Only the daemon HTTP transport and OS child-exit observation are substituted.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      ok: false, error: { code, message: 'PRIVATE_UPSTREAM_DIAGNOSTIC' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const refusal = await openCurrentRunnerTeamCredentialProviderBinding({ authority,
      operation: { kind: 'provider_broker.binding.open', resourceId: 'resource-1',
        expectedResourceRevision: 3, agentTargetKey: 'agent:acme.plugin/acme-agent', modelId: 'model-1' },
    }).then(() => null, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(Error);
    if (code === 'connected_service_credential_reconnect_required' || code === 'provider_compatibility_unverified') {
      expect(refusal).toMatchObject({ code, retryable: false });
    } else if (code === 'provider_endpoint_unavailable') {
      expect(refusal).toMatchObject({ code, retryable: true, action: 'retry' });
    }
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: refusal,
      occurredAt: runner.processStartTimeMs + 1 });
    expect(issue).toMatchObject({ code, source });
    const childProcess = new ChildProcess();
    Object.defineProperty(childProcess, 'exitCode', { value: 1 });
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', pid: runner.pid, happySessionId: authority.sessionId,
      runnerProcessIdentity: runner, processStartTimeMs: runner.processStartTimeMs,
      processCommandHash: runner.processCommandHash, childProcess };
    const observed = await awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), sessionId: authority.sessionId,
      getTrackedSessions: () => [tracked], readStartupFailure: async () => issue, timeoutMs: null });
    expect(observed).toEqual({ status: 'runner_exited', code,
      ...(issue?.failureCause ? { failureCause: issue.failureCause } : {}) });
    if (observed.status !== 'runner_exited' || !observed.code) throw new Error('Missing native refusal attribution');
    if (code === 'connected_service_credential_reconnect_required' || code === 'provider_compatibility_unverified') {
      expect(projectSessionSpawnFailure({ errorCode: 'SPAWN_FAILED', errorMessage: 'Native startup refused',
        errorDetail: { kind: 'launch_error', code: observed.code, message: 'Native startup refused' },
      })).toMatchObject({ type: 'error', code: 'spawn_failed', retryable: false, launchError: { code } });
    }
  });

  it.each(['hit', 'miss', 'carrier', 'failed', 'cancelled', 'logger_failed'] as const)(
    'records a payload-free runner refusal read once without additional authority reads or RPCs (%s)',
    async outcome => {
      const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-runner-refusal-read-'));
      roots.push(happyHomeDir);
      const command = 'happier runner';
      const runner = { pid: process.pid, processStartTimeMs: 1_717_171_717_000,
        processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:runner-a' };
      processIdentityMock.mockResolvedValue({ pid: process.pid, processStartTimeMs: runner.processStartTimeMs, command });
      runnerIdentityMock.mockReturnValue({ status: 'known', comparableId: runner.snapshotIdentity });
      const authority = await createTestAuthority({ happyHomeDir, runner });
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: 31_001, capability: 'A'.repeat(43) });
      const denial = { v: 1, resourceId: 'PRIVATE_RESOURCE_ID', reasonCode: 'resource_forbidden' } as const;
      const cancellation = new AbortController();
      const fetchMock = vi.fn(async () => {
        if (outcome === 'cancelled') {
          cancellation.abort(new Error('PRIVATE_CANCELLATION'));
          throw cancellation.signal.reason;
        }
        return new Response(JSON.stringify(outcome === 'failed'
          ? { ok: false, error: { code: 'private_failure', message: 'PRIVATE_RESPONSE_BODY' } }
          : { ok: true, result: { kind: 'provider_broker.refusal', denial: outcome === 'miss' || outcome === 'carrier' ? null : denial,
            ...(outcome === 'carrier' ? { carrierFailure: { closingSide: 'initiator', closingStage: 'local_http_head' } } : {}) } }),
        { status: 200, headers: { 'content-type': 'application/json' } });
      });
      vi.stubGlobal('fetch', fetchMock);
      const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {
        if (outcome === 'logger_failed') throw new Error('PRIVATE_LOG_FAILURE');
      });
      const privateReads = vi.spyOn(privateBearerFile, 'readPrivateBearerFile');
      processIdentityMock.mockClear();
      try {
        const read = readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority, turnId: 'turn-1', signal: cancellation.signal });
        if (outcome === 'cancelled') await expect(read).rejects.toThrow('PRIVATE_CANCELLATION');
        else await expect(read).resolves.toEqual(outcome === 'failed' ? null : { denial: outcome === 'miss' || outcome === 'carrier' ? null : denial,
          ...(outcome === 'carrier' ? { carrierFailure: { closingSide: 'initiator', closingStage: 'local_http_head' } } : {}) });
        expect(log.mock.calls.filter(([message]) => message === '[provider-broker-application]')).toEqual([
          ['[provider-broker-application]', { stage: 'runner-refusal-read', sessionId: 'session-1', turnId: 'turn-1',
            pid: runner.pid, processStartTimeMs: runner.processStartTimeMs,
            outcome: outcome === 'failed' || outcome === 'cancelled' ? 'failed' : outcome === 'miss' || outcome === 'carrier' ? 'miss' : 'hit',
            ...(outcome === 'failed' || outcome === 'cancelled' ? { reason: 'read_failed' }
              : outcome === 'miss' || outcome === 'carrier' ? { reason: 'no_evidence' } : {}) }],
        ]);
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(privateReads).toHaveBeenCalledTimes(1);
        expect(processIdentityMock).not.toHaveBeenCalled();
      } finally { privateReads.mockRestore(); log.mockRestore(); }
    },
  );

  it.each(['preparation', 'invocation', 'caller', 'invocation-with-caller'] as const)(
    'cancels runner service %s through the real daemon transport',
    async phase => {
      const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-runner-service-cancellation-'));
      roots.push(happyHomeDir);
      const authority = await createTestAuthority({ happyHomeDir, runner: {
        pid: 1234, processStartTimeMs: 1_717_171_717_000,
        processCommandHash: 'a'.repeat(64), snapshotIdentity: 'snapshot:runner-a',
      } });
      const invocation = new AbortController();
      const caller = new AbortController();
      let requestStarted!: () => void;
      const started = new Promise<void>(resolve => { requestStarted = resolve; });
      let closeCompleted!: () => void;
      const closed = new Promise<void>(resolve => { closeCompleted = resolve; });
      const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const { operation } = JSON.parse(Buffer.concat(chunks).toString()) as {
          operation: { kind: string; requestId: string };
        };
        const reply = (value: Parameters<typeof encodeRunnerDaemonPluginServiceWireValueV1>[0]) => {
          response.end(JSON.stringify({ ok: true, result: {
            kind: 'plugin_services.result_v1', requestId: operation.requestId,
            value: encodeRunnerDaemonPluginServiceWireValueV1(value),
          } }));
        };
        if (operation.kind === 'plugin_services.close_v1') {
          reply(null);
          closeCompleted();
        } else if (operation.kind === 'plugin_services.prepare_v1' && phase !== 'preparation') {
          reply({ availability: { storage: { status: 'available' } },
            storageConsistency: { ephemeral: null, daemonSession: null, daemon: { kind: 'authoritativeSerializable' } },
            settingsDescriptors: { account: [], daemon: [] }, resourceDescriptors: {},
            subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
          });
        } else {
          // A connected daemon holds its reply. Only caller lifetime can end this wait.
          requestStarted();
        }
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing server address');
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority,
        httpPort: address.port, capability: 'A'.repeat(43) });
      const dispatchControllers: AbortController[] = [];
      let observation: Promise<void> | undefined;
      try {
        const preparation = prepareRunnerDaemonPluginServices({ invocationId: 'invocation-1',
          signal: invocation.signal, local: createUnavailablePluginServices(),
          dispatch: (operation, options) => {
            // The emergency transport controller only releases a failing test's owned HTTP wait.
            const transport = new AbortController();
            dispatchControllers.push(transport);
            return dispatchCurrentRunnerDaemonPluginService({ authority, operation, ...options,
              signal: options?.signal ? AbortSignal.any([options.signal, transport.signal]) : transport.signal });
          },
        });
        const pending = phase === 'preparation' ? preparation : (await preparation).storage.daemon.get('held',
          phase === 'invocation' ? undefined : { signal: caller.signal });
        observation = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        await started;
        (phase === 'caller' ? caller : invocation).abort();
        // Observe a real event-loop turn without imposing a production deadline.
        let settled = false;
        void observation.then(() => { settled = true; }, () => { settled = true; });
        await vi.waitFor(() => expect(settled).toBe(true));
        await observation;
        if (phase !== 'preparation') {
          invocation.abort();
          await closed;
        }
      } finally {
        invocation.abort();
        for (const controller of dispatchControllers) controller.abort();
        await observation?.catch(() => undefined);
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    },
  );

  it.each(['operation', 'deadline', 'cancellation'] as const)(
    'keeps native launch authorization under its %s lifetime beyond five minutes',
    async (lifetime) => {
      const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-launch-lifetime-'));
      roots.push(happyHomeDir);
      const authority = await createTestAuthority({ happyHomeDir, runner: {
        pid: 1234, processStartTimeMs: 1_717_171_717_000,
        processCommandHash: 'a'.repeat(64), snapshotIdentity: 'snapshot:runner-a',
      } });
      let releaseResponse = () => {};
      let requestStarted!: () => void;
      const started = new Promise<void>(resolve => { requestStarted = resolve; });
      const launch = { authorizationId: 'authorization-1', launch: {
        command: '/agent/native', args: [], env: {},
      } };
      const server = createServer((request, response) => {
        request.resume();
        // The test releases the reply once and again in cleanup; the second call is a no-op.
        releaseResponse = () => void (response.writableEnded || response.end(JSON.stringify({ ok: true, result: {
          kind: 'plugin_services.result_v1', requestId: 'launch-1',
          value: encodeRunnerDaemonPluginServiceWireValueV1(launch),
        } })));
        requestStarted();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing server address');
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority,
        httpPort: address.port, capability: 'A'.repeat(43) });
      // Only time is simulated: authority files, HTTP, request/response schemas
      // and the runner service adapter remain real.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
        return controller.signal;
      });
      const cancellation = new AbortController();
      try {
        const pending = dispatchCurrentRunnerDaemonPluginService({ authority,
          operation: { kind: 'plugin_exec.launch.authorize_v1', requestId: 'launch-1',
            invocationId: 'invocation-1', agentNativeLaunch: true,
            request: { executable: { kind: 'systemTool', id: 'fixture-agent' } } },
          ...(lifetime === 'deadline' ? { timeoutMs: 300_000 } : {}),
          signal: cancellation.signal,
        });
        const outcome = lifetime === 'operation' ? expect(pending).resolves.toEqual(launch)
          : lifetime === 'deadline' ? expect(pending.catch(error => {
            throw sanitizeNativeAgentSessionBoundaryError(error, true);
          })).rejects.toMatchObject({
            code: 'native_agent_privileged_effect_outcome_unknown',
            retryable: false,
            details: { cause: { code: 'TimeoutError', stage: 'dispatch' } },
          }) : expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        await started;
        if (lifetime === 'cancellation') cancellation.abort();
        await vi.advanceTimersByTimeAsync(301_000);
        releaseResponse();
        await outcome;
      } finally {
        cancellation.abort();
        releaseResponse();
        vi.useRealTimers();
        vi.restoreAllMocks();
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    },
  );

  it.each(['provider_endpoint_unavailable', 'agent_runtime_daemon_service_admission_invalid', 'not_found_or_not_visible'] as const)('preserves a settled Provider transition failure instead of reporting missing daemon authority (%s)', async code => {
    const failureCause = { phase: 'provider.model_projection', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null } as const;
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-provider-transition-error-'));
    roots.push(happyHomeDir);
    const authority = await createTestAuthority({ happyHomeDir, runner: {
      pid: 1234, processStartTimeMs: 1_717_171_717_000,
      processCommandHash: 'a'.repeat(64), snapshotIdentity: 'snapshot:runner-a',
    } });
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ ok: false, error: {
        code, message: code, failureCause,
      } }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback daemon port');
    await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: address.port, capability: 'A'.repeat(43) });
    const selection = ProviderBoundModelRefSchema.parse({ agentTargetKey: 'agent:acme.plugin/acme-agent', providerConnectionId: 'pc_test', modelId: 'model' });
    if (selection.providerConnectionId === null) throw new Error('Expected a Provider-bound model fixture');
    try { await expect(authorizeCurrentAgentRuntimeDaemonModelTransition({
      authority, requestId: 'model-transition-failure', timeoutMs: null,
      selection,
    })).rejects.toMatchObject(code === 'provider_endpoint_unavailable'
      ? { code, message: code, failureCause }
      : { code: 'native_agent_privileged_effect_authority_unavailable', failureCause: { actionCause: failureCause } });
      const binding = openCurrentRunnerTeamCredentialProviderBinding({ authority,
        operation: { kind: 'provider_broker.binding.open', resourceId: 'resource-1',
          expectedResourceRevision: 3, agentTargetKey: selection.agentTargetKey, modelId: selection.modelId },
      });
      if (code === 'not_found_or_not_visible') await expect(binding).rejects.toBeInstanceOf(TeamCredentialDirectMaterialOperationError);
      await expect(binding).rejects.toMatchObject(code === 'provider_endpoint_unavailable' || code === 'not_found_or_not_visible'
        ? { code, failureCause }
        : { code: 'native_agent_privileged_effect_authority_unavailable', failureCause: { actionCause: failureCause } });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('admits a new prompt after daemon replacement changes only the runner command witness', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-reattached-input-'));
    roots.push(happyHomeDir);
    const runner = {
      pid: process.pid,
      processStartTimeMs: 23_346,
      processCommandHash: hashProcessCommand('happier runner --launch-wrapper'),
      snapshotIdentity: 'snapshot:runner-a',
    };
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      httpPort: 31_001,
      capability: 'A'.repeat(43),
    });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      runner: {
        ...runner,
        processCommandHash: hashProcessCommand('happier runner --existing-session session-1'),
      },
      httpPort: 31_002,
      capability: 'B'.repeat(43),
    });
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({
        operation: { kind: 'session.input.admit' },
      });
      return new Response(JSON.stringify({
        ok: true,
        result: {
          kind: 'session.input.admission',
          status: 'resolved',
          admission: { status: 'alreadyAccepted', localId: 'local-reattached' },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(admitCurrentRunnerSessionInput({
      authority,
      requestId: 'admission-after-replacement',
      request: {
        v: 1,
        sessionId: authority.sessionId,
        targetMachineId: 'machine-1',
        localId: 'local-reattached',
        content: { t: 'plain', v: { role: 'user' } },
        requestedAction: { v: 1, kind: 'enqueue' },
      },
      timeoutMs: null,
    })).resolves.toEqual({ status: 'alreadyAccepted', localId: 'local-reattached' });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).port).toBe('31002');
  });

  it('opens the exact Team credential binding through the current daemon Session authority', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-team-provider-'));
    roots.push(happyHomeDir);
    const command = 'happier runner';
    const runner = {
      pid: process.pid,
      processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command),
      snapshotIdentity: 'snapshot:runner-a',
    };
    processIdentityMock.mockResolvedValue({
      pid: process.pid,
      processStartTimeMs: runner.processStartTimeMs,
      command,
    });
    runnerIdentityMock.mockReturnValue({ status: 'known', comparableId: runner.snapshotIdentity });
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      httpPort: 31_001,
      capability: 'A'.repeat(43),
    });
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { operation: Record<string, unknown> };
      if (request.operation.kind === 'provider_broker.binding.close') {
        expect(request.operation).toMatchObject({ bindingId: 'binding-run-1' });
        return new Response(JSON.stringify({
          ok: true,
          result: { kind: 'provider_broker.binding.closed', status: 'closed' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      expect(request.operation).toMatchObject({
        kind: 'provider_broker.binding.open',
        resourceId: 'resource-1',
        expectedResourceRevision: 3,
        agentTargetKey: 'agent:acme.plugin/acme-agent',
        modelId: 'model-1',
      });
      return new Response(JSON.stringify({
        ok: true,
        result: {
          kind: 'provider_broker.binding',
          status: 'opened',
          providerBinding: {
            source: { kind: 'team_resource', resourceId: 'resource-1', resourceRevision: 3 },
            model: { id: 'model-1', name: 'Model 1' },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:43123/v1', credential: 'apiKey' },
            materialization: { v: 1, kind: 'spawnEnv' },
          },
          environmentOverlay: [{ name: 'OPENAI_API_KEY', value: 'broker-authority', source: 'provider' }],
          additionalRedactionValues: ['broker-authority'],
          bindingId: 'binding-run-1',
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(openCurrentRunnerTeamCredentialProviderBinding({
      authority,
      operation: {
        kind: 'provider_broker.binding.open',
        resourceId: 'resource-1',
        expectedResourceRevision: 3,
        agentTargetKey: 'agent:acme.plugin/acme-agent',
        modelId: 'model-1',
      },
    })).resolves.toMatchObject({
      providerBinding: { source: { kind: 'team_resource', resourceId: 'resource-1' } },
    });
    await expect(closeCurrentRunnerTeamCredentialProviderBinding({
      authority,
      operation: { kind: 'provider_broker.binding.close', bindingId: 'binding-run-1' },
    })).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      ok: false,
      error: {
        code: 'provider_endpoint_unavailable',
        message: 'PRIVATE_PROVIDER_RESPONSE',
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const refusal = await openCurrentRunnerTeamCredentialProviderBinding({
      authority,
      operation: {
        kind: 'provider_broker.binding.open',
        resourceId: 'resource-1',
        expectedResourceRevision: 3,
        agentTargetKey: 'agent:acme.plugin/acme-agent',
        modelId: 'model-1',
      },
    }).then(() => null, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal).toMatchObject({
      message: 'provider_endpoint_unavailable',
      stack: expect.stringContaining('openCurrentRunnerTeamCredentialProviderBinding'),
      code: 'provider_endpoint_unavailable',
      retryable: true,
      action: 'retry',
      connectionId: 'resource-1',
    });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      ok: false,
      error: {
        code: 'team_authentication_required',
        message: 'team_authentication_required',
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await expect(openCurrentRunnerTeamCredentialProviderBinding({
      authority,
      operation: {
        kind: 'provider_broker.binding.open',
        resourceId: 'resource-1',
        expectedResourceRevision: 3,
        agentTargetKey: 'agent:acme.plugin/acme-agent',
        modelId: 'model-1',
      },
    })).rejects.toMatchObject({
      name: 'TeamCredentialDirectMaterialOperationError',
      code: 'team_authentication_required',
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('preserves durable Session admission truth and classifies a lost daemon response as outcome unknown', async () => {
    const happyHomeDir = await mkdtemp(
      join(tmpdir(), 'happier-agent-input-admission-'),
    );
    roots.push(happyHomeDir);
    const command = 'happier runner';
    const runner = {
      pid: process.pid,
      processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command),
      snapshotIdentity: 'snapshot:runner-a',
    };
    processIdentityMock.mockResolvedValue({
      pid: process.pid,
      processStartTimeMs: runner.processStartTimeMs,
      command,
    });
    runnerIdentityMock.mockReturnValue({
      status: 'known',
      comparableId: runner.snapshotIdentity,
    });
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      httpPort: 31_001,
      capability: 'A'.repeat(43),
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        result: {
          kind: 'session.input.admission',
          status: 'resolved',
          admission: { status: 'alreadyAccepted', localId: 'local-1' },
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
      .mockRejectedValueOnce(new TypeError('daemon response lost after dispatch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: false,
        error: {
          code: 'agent_runtime_daemon_service_generation_not_current',
          message: 'Runner generation is not current',
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const request = {
      v: 1 as const,
      sessionId: 'session-1',
      targetMachineId: 'machine-1',
      localId: 'local-1',
      content: { t: 'plain' as const, v: { role: 'user' as const } },
      requestedAction: { v: 1 as const, kind: 'enqueue' as const },
    };

    await expect(admitCurrentRunnerSessionInput({
      authority,
      requestId: 'admission-accepted',
      request,
      timeoutMs: null,
    })).resolves.toEqual({ status: 'alreadyAccepted', localId: 'local-1' });
    await expect(admitCurrentRunnerSessionInput({
      authority,
      requestId: 'admission-unknown',
      request,
      timeoutMs: null,
    })).resolves.toEqual({
      status: 'outcomeUnknown',
      localId: 'local-1',
      code: 'machine_admission_daemon_response_unknown',
    });
    await expect(admitCurrentRunnerSessionInput({
      authority,
      requestId: 'admission-stale-generation',
      request,
      timeoutMs: null,
    })).resolves.toEqual({ status: 'rejected', code: 'session_input_source_authority_mismatch' });

    const cancellation = new AbortController();
    cancellation.abort();
    await expect(admitCurrentRunnerSessionInput({
      authority,
      requestId: 'admission-cancelled',
      request,
      timeoutMs: null,
      signal: cancellation.signal,
    })).resolves.toEqual({
      status: 'rejected',
      code: 'session_input_cancelled',
    });
    fetchMock.mockImplementationOnce(async (_url: string, init?: RequestInit) => {
      const signal = init?.signal;
      if (!signal) throw new Error('The caller deadline did not reach the control request');
      await new Promise<void>((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      throw new Error('The held response should abort');
    });
    await expect(admitCurrentRunnerSessionInput({
      authority,
      requestId: 'admission-timed-out',
      request,
      timeoutMs: 100,
    })).resolves.toEqual({
      status: 'outcomeUnknown',
      localId: 'local-1',
      code: 'machine_admission_daemon_response_unknown',
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('preserves daemon-settled service errors while only the pre-service invocation miss enables safe reprepare', async () => {
    const happyHomeDir = await mkdtemp(
      join(tmpdir(), 'happier-agent-service-client-'),
    );
    roots.push(happyHomeDir);
    const runner = {
      pid: 1234,
      processStartTimeMs: 1_717_171_717_000,
      processCommandHash: 'a'.repeat(64),
      snapshotIdentity: 'snapshot:runner-a',
    };
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      httpPort: 31_001,
      capability: 'A'.repeat(43),
    });
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({
        ok: false,
        error: {
          code: 'plugin_services_invocation_unavailable',
          message: 'Runner PluginServices invocation is unavailable',
        },
      }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      })));

    await expect(dispatchCurrentRunnerDaemonPluginService({
      authority,
      timeoutMs: null,
      operation: {
        kind: 'plugin_storage.set_v1',
        requestId: 'request-1',
        invocationId: 'invocation-1',
        scope: 'daemonSession',
        key: 'key',
        value: { t: 'string', value: 'value' },
      },
    })).rejects.toMatchObject({
      code: 'plugin_services_invocation_unavailable',
    });

    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({
        ok: false,
        error: {
          code: 'plugin_settings_revision_conflict',
          message: 'Plugin settings revision conflicts',
        },
      }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      })));
    await expect(dispatchCurrentRunnerDaemonPluginService({
      authority,
      timeoutMs: null,
      operation: {
        kind: 'plugin_settings.set_v1',
        requestId: 'request-2',
        invocationId: 'invocation-1',
        scope: 'daemon',
        id: 'setting',
        value: { t: 'string', value: 'value' },
        expectedRevision: 'revision-1',
      },
    })).rejects.toMatchObject({
      code: 'plugin_settings_revision_conflict',
    });
  });

  it('hands a plugin the network failure of its own request, not a refusal by the daemon', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-service-client-'));
    roots.push(happyHomeDir);
    const authority = await createTestAuthority({ happyHomeDir, runner: {
      pid: 1234, processStartTimeMs: 1_717_171_717_000, processCommandHash: 'a'.repeat(64), snapshotIdentity: 'snapshot:runner-a',
    } });
    await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: 31_001, capability: 'A'.repeat(43) });
    const request = (failure: unknown) => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        ok: false, error: projectRunnerDaemonPluginServicesFailure(failure),
      }), { status: 200, headers: { 'content-type': 'application/json' } })));
      return dispatchCurrentRunnerDaemonPluginService({ authority, timeoutMs: null, operation: {
        kind: 'plugin_fetch.request_v1', requestId: 'request-1', invocationId: 'invocation-1',
        request: { url: 'https://vendor.example/messages', method: 'POST', redirect: 'error' },
      } }).then(() => null, (error: unknown) => error);
    };
    const refused = await request(new TypeError('fetch failed', { cause: Object.assign(new Error('PRIVATE'), { code: 'ECONNREFUSED' }) }));
    expect(refused).toMatchObject({ code: 'ECONNREFUSED' });
    expect(isPluginError(refused)).toBe(false);
    const denied = await request(new PluginError({ code: 'plugin_fetch_credential_binding_unavailable' }));
    expect(denied).toMatchObject({ code: 'plugin_fetch_credential_binding_unavailable' });
    expect(isPluginError(denied)).toBe(true);
  });

  it('recognizes only the narrow proven authority-transition error', () => {
    expect(
      isCurrentRunnerAgentRuntimeDaemonServiceAuthorityTransition(
        Object.assign(new Error('rotated'), {
          code:
            RUNNER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_TRANSITION_CODE,
        }),
      ),
    ).toBe(true);
    expect(
      isCurrentRunnerAgentRuntimeDaemonServiceAuthorityTransition(
        Object.assign(new Error('unavailable'), {
          code:
            'native_agent_privileged_effect_authority_unavailable',
        }),
      ),
    ).toBe(false);
    expect(
      isCurrentRunnerAgentRuntimeDaemonServiceAuthorityTransition({
        code:
          RUNNER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_TRANSITION_CODE,
      }),
    ).toBe(false);
  });

  it('retries exact session-open attestation once across proven daemon rotation', async () => {
    const happyHomeDir = await mkdtemp(
      join(tmpdir(), 'happier-agent-read-rotation-'),
    );
    roots.push(happyHomeDir);
    const command = 'happier runner';
    const runner = {
      pid: process.pid,
      processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command),
      snapshotIdentity: 'snapshot:runner-a',
    };
    processIdentityMock.mockResolvedValue({
      pid: process.pid,
      processStartTimeMs: runner.processStartTimeMs,
      command,
    });
    runnerIdentityMock.mockReturnValue({
      status: 'known',
      comparableId: runner.snapshotIdentity,
    });
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      httpPort: 31_001,
      capability: 'A'.repeat(43),
    });
    const operations: unknown[] = [];
    const fetchMock = vi.fn(async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      operations.push(
        JSON.parse(String(init?.body)).operation,
      );
      const attempt = operations.length;
      if (attempt === 1) {
        await publishAgentRuntimeDaemonServiceAuthority({
          ...authority,
          httpPort: 31_000 + attempt + 1,
          capability:
            'B'.repeat(43),
        });
        return new Response(null, { status: 503 });
      }
      return new Response(JSON.stringify({
        ok: true,
        result: {
          kind: 'session.open.attestation',
          status: 'recorded',
        },
      }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(attestCurrentRunnerAgentSessionOpen({
      authority,
      requestId: 'attest-1',
      request: {
        kind: 'create',
        sessionId: 'session-1',
        cwd: '/workspace',
        stateSharing: {
          configMode: 'isolated',
          stateMode: 'isolated',
        },
      },
      providerSessionId: 'provider-1',
      timeoutMs: null,
    })).resolves.toMatchObject({ status: 'recorded' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(operations).toEqual([
      expect.objectContaining({
        request: expect.objectContaining({
          stateSharing: {
            configMode: 'isolated',
            stateMode: 'isolated',
          },
        }),
      }),
      expect.objectContaining({
        request: expect.objectContaining({
          stateSharing: {
            configMode: 'isolated',
            stateMode: 'isolated',
          },
        }),
      }),
    ]);
  });

  it('hardened-rereads the atomic endpoint/capability pair once per operation without resending', async () => {
    const happyHomeDir = await mkdtemp(
      join(tmpdir(), 'happier-agent-service-client-'),
    );
    roots.push(happyHomeDir);
    const runner = {
      pid: 1234,
      processStartTimeMs: 1_717_171_717_000,
      processCommandHash: 'a'.repeat(64),
      snapshotIdentity: 'snapshot:runner-a',
    };
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      httpPort: 31_001,
      capability: 'A'.repeat(43),
    });

    const observations: Array<Readonly<{
      endpoint: string;
      header: string | undefined;
      bodyToken: string;
    }>> = [];
    const fetchMock = vi.fn(async (
      url: string | URL | Request,
      options?: RequestInit,
    ) => {
      const body = JSON.parse(String(options?.body));
      observations.push({
        endpoint: String(url),
        header: (options?.headers as Record<string, string>)[
          'x-happier-daemon-token'
        ],
        bodyToken: body.context.token,
      });
      return new Response(JSON.stringify({
        ok: true,
        result: {
          kind: 'turn.admission',
          status: 'admitted',
          witness: body.operation.witness,
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const dispatch = async () =>
      await dispatchCurrentAgentRuntimeDaemonServiceRequest({
        authority,
        timeoutMs: null,
        createRequest: (capability) => ({
          v: 1,
          context: {
            token: capability,
            sessionId: 'session-1',
          },
          operation: {
            kind: 'turn.admission.authorize',
            requestId: randomRequestId(),
            witness: {
              turnId: 'turn-1',
              inputId: 'input-1',
              userMessageSeq: 7,
              userMessageSeqs: [7],
            },
          },
        }),
      });

    await expect(dispatch()).resolves.toMatchObject({
      ok: true,
      result: {
        kind: 'turn.admission',
        status: 'admitted',
      },
    });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      httpPort: 31_002,
      capability: 'B'.repeat(43),
    });
    await expect(dispatch()).resolves.toMatchObject({
      ok: true,
      result: {
        kind: 'turn.admission',
        status: 'admitted',
      },
    });
    expect(observations).toEqual([
      {
        endpoint:
          'http://127.0.0.1:31001/agent-runtime/session/services/v1',
        header: 'A'.repeat(43),
        bodyToken: 'A'.repeat(43),
      },
      {
        endpoint:
          'http://127.0.0.1:31002/agent-runtime/session/services/v1',
        header: 'B'.repeat(43),
        bodyToken: 'B'.repeat(43),
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('distinguishes a dead stale endpoint before connect from an accepted request with a lost response', async () => {
    const happyHomeDir = await mkdtemp(
      join(tmpdir(), 'happier-agent-service-client-'),
    );
    roots.push(happyHomeDir);
    const runner = {
      pid: 1234,
      processStartTimeMs: 1_717_171_717_000,
      processCommandHash: 'a'.repeat(64),
      snapshotIdentity: 'snapshot:runner-a',
    };
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      httpPort: 31_001,
      capability: 'A'.repeat(43),
    });
    const refused = new TypeError('fetch failed', {
      cause: Object.assign(
        new Error('connect refused'),
        { code: 'ECONNREFUSED' },
      ),
    });
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(refused)
      .mockRejectedValueOnce(
        new TypeError(
          'connection closed after request acceptance',
        ),
      )
      .mockRejectedValueOnce(
        new TypeError(
          'connection closed while resolving pre-admission contributions',
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const dispatch = async () =>
      await dispatchCurrentAgentRuntimeDaemonServiceRequest({
        authority,
        timeoutMs: null,
        createRequest: (capability) => ({
          v: 1,
          context: {
            token: capability,
            sessionId: 'session-1',
          },
          operation: {
            kind: 'turn.admission.authorize',
            requestId: 'cancel-ambiguous',
            witness: {
              turnId: 'turn-1',
              inputId: 'input-1',
              userMessageSeq: 7,
              userMessageSeqs: [7],
            },
          },
        }),
      });
    await expect(dispatch()).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'native_agent_privileged_effect_authority_unavailable',
        message:
          'Native Agent privileged effect authority is unavailable before dispatch',
      },
    });
    await expect(dispatch()).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'native_agent_privileged_effect_outcome_unknown',
        message:
          'Native Agent privileged effect outcome is unknown after dispatch',
      },
    });
    await expect(
      resolveCurrentAgentRuntimeDaemonTurnContributions({
        authority,
        requestId: 'contributions-before-admission',
        timeoutMs: null,
        request: {
          kind: 'transformSessionInput',
          payload: { input: 'hello' },
        },
      }),
    ).rejects.toMatchObject({
      kind: 'authority_unavailable_before_effect',
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(['attached', 'refused'] as const)('settles a retained gateway request when the replacement is %s', async attachment => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retained-gateway-'));
    roots.push(happyHomeDir);
    const authority = await createTestAuthority({ happyHomeDir, runner: {
      pid: process.pid, processStartTimeMs: 23_346,
      processCommandHash: hashProcessCommand('happier runner --existing-session session-1'),
      snapshotIdentity: 'snapshot:runner-a',
    } });
    const inference = vi.fn();
    const gateway = createServer((request, response) => {
      inference(request.url);
      response.end('answer');
    });
    let binding: { endpointUrl: string; headers: Record<string, string> };
    const serveBinding = () => createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const { operation } = JSON.parse(Buffer.concat(chunks).toString()) as { operation: { requestId: string } };
      response.end(JSON.stringify({ ok: true, result: {
        kind: 'plugin_services.result_v1', requestId: operation.requestId,
        value: encodeRunnerDaemonPluginServiceWireValueV1(binding),
      } }));
    });
    const listen = async (server: ReturnType<typeof createServer>) => {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      return address.port;
    };
    const close = async (server: ReturnType<typeof createServer>) => {
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    };
    const incumbent = serveBinding();
    const successor = serveBinding();
    const lifetime = new AbortController();
    const daemonStateFile = join(happyHomeDir, 'daemon.state.json');
    const previousDaemonStateFile = configuration.daemonStateFile;
    const publishState = (httpPort: number) => writeJsonAtomicSync(daemonStateFile, {
      pid: process.pid, httpPort, startedAt: Date.now(), startedWithCliVersion: 'fixture',
      ...(httpPort === 0 ? { startupSource: 'self-restart', startedWithPublicReleaseChannel: authority.publicReleaseRing, machineControlReady: false } : {}),
    });
    const { scope, providerPluginHardRevocationRevisionAtAdmission } = managedProviderBootstrap('retained');
    const evidence = createSessionBrokerApplicationEvidence({ sessionId: 'session-1', pid: process.pid,
      readActiveTurnId: () => 'turn-1', isCurrent: () => true });
    const issues: unknown[] = [];
    const lifecycle = createSessionTurnLifecycle({
      session: { sessionId: 'session-1', enqueueSessionTurnMutation: mutation => {
        if (mutation.action === 'fail') issues.push(mutation.issue);
      } },
      readTeamCredentialFailureEvidence: evidence.readFailureEvidence,
    });
    const connectionRefused = Promise.withResolvers<void>();
    const diagnostics = channel('undici:request:error');
    let incumbentOrigin: string;
    const onError = (message: unknown) => {
      const event = message as { request?: { origin?: string }; error?: { code?: string } };
      if (event.request?.origin === incumbentOrigin && event.error?.code === 'ECONNREFUSED') connectionRefused.resolve();
    };
    Object.assign(configuration, { daemonStateFile });
    diagnostics.subscribe(onError);
    let consumer: Awaited<ReturnType<typeof createRunnerManagedProviderConsumerAccess>> | undefined;
    try {
      binding = { endpointUrl: `http://127.0.0.1:${await listen(gateway)}/v1`, headers: {} };
      const incumbentPort = await listen(incumbent);
      incumbentOrigin = `http://127.0.0.1:${incumbentPort}`;
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: incumbentPort, capability: 'A'.repeat(43) });
      publishState(incumbentPort);
      consumer = await createRunnerManagedProviderConsumerAccess({
        signal: lifetime.signal, beginRequest: evidence.beginManagedGatewayRequest,
        credentialTransport: { id: 'bearer', protocols: ['anthropic'], uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
        readAccess: async options => RunnerDaemonSharedGatewayHttpBindingV1Schema.parse(
          await dispatchCurrentRunnerDaemonPluginService({ authority, signal: options?.signal,
            operation: { kind: 'plugin_services.managed_provider.read_shared_gateway_access_v1',
              requestId: 'binding', invocationId: 'invocation-1',
              retained: { v: 1, custody: 'daemonShared', scope, providerPluginHardRevocationRevisionAtAdmission } },
          })),
        materialize: async ({ endpointUrl, credentialPlaceholder }) => ({ v: 1, kind: 'spawnEnv', env: [
          { name: 'URL', value: endpointUrl, source: 'provider' },
          { name: 'TOKEN', value: credentialPlaceholder, source: 'provider' },
        ] }),
      });
      const environment = consumer.transformLaunchEnvironment(Object.fromEntries(
        consumer.materialization.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]])));
      await close(incumbent);
      publishState(0);
      const turn = { sessionId: 'session-1', turnId: 'turn-1' };
      lifecycle.observeRuntimeEvent({ ...turn, kind: 'turn-start', sequence: 1, emittedAtMs: 1, startedBy: 'host' });
      const pending = fetch(`${environment.URL}/messages`, { method: 'POST', signal: lifetime.signal,
        headers: { authorization: `Bearer ${environment.TOKEN}` }, body: '{}' });
      void pending.catch(() => undefined);
      await Promise.race([connectionRefused.promise, pending.then(() => {
        throw new Error('The caller settled before the old daemon connection refused');
      })]);
      const successorPort = await listen(successor);
      if (attachment === 'attached') {
        await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: successorPort, capability: 'B'.repeat(43) });
      }
      publishState(successorPort);

      const response = await pending;
      if (attachment === 'attached') {
        expect([response.status, await response.text()]).toEqual([200, 'answer']);
        expect(inference.mock.calls).toEqual([['/v1/messages']]);
      } else {
        expect(response.status).toBe(503);
        await response.text();
        lifecycle.observeRuntimeEvent({ ...turn, kind: 'turn-failed', sequence: 2, emittedAtMs: 2, diagnostic: {
          code: 'provider.auth', severity: 'error', message: 'Authentication failed', details: { v: 1, source: 'auth_error' },
        } });
        await lifecycle.drainAcceptedLifecycle();
        expect(issues).toEqual([expect.objectContaining({ code: 'native_agent_privileged_effect_authority_unavailable' })]);
        expect(inference).not.toHaveBeenCalled();
      }
    } finally {
      diagnostics.unsubscribe(onError);
      lifetime.abort();
      lifecycle.dispose();
      await consumer?.cleanup();
      await Promise.all([close(incumbent), close(successor), close(gateway)]);
      Object.assign(configuration, { daemonStateFile: previousDaemonStateFile });
    }
  });

  it.each([
    { lostDaemons: 1, stop: false },
    { lostDaemons: 2, stop: false },
    { lostDaemons: 3, stop: false },
    { lostDaemons: 2, stop: true },
    { lostDaemons: 1, stop: false, precautionaryMove: true },
    { lostDaemons: 1, stop: false, reattachedPool: true },
  ])('retains the refused turn ($lostDaemons lost daemons, Stop: $stop, competing move: $precautionaryMove, reattached pool: $reattachedPool)', async scenario => {
    const { lostDaemons, stop } = scenario;
    const reattachedPool = 'reattachedPool' in scenario && scenario.reattachedPool;
    const precautionaryMove = 'precautionaryMove' in scenario && scenario.precautionaryMove;
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retained-refusal-'));
    roots.push(happyHomeDir);
    const command = 'happier runner --existing-session session-1';
    const runner = { pid: process.pid, processStartTimeMs: 23_346,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:runner-a' };
    processIdentityMock.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
    runnerIdentityMock.mockReturnValue({ status: 'known', comparableId: runner.snapshotIdentity });
    const authority = await createTestAuthority({ happyHomeDir, runner });
    const daemonStateFile = join(happyHomeDir, 'daemon.state.json');
    const previous = {
      daemonStateFile: configuration.daemonStateFile, happyHomeDir: configuration.happyHomeDir,
      publicReleaseRing: configuration.publicReleaseRing,
    };
    Object.assign(configuration, { daemonStateFile, happyHomeDir, publicReleaseRing: authority.publicReleaseRing });
    const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
    const publishReadyDaemon = async (port: number, generation: number, token: string) => {
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: port, capability: String(generation).repeat(43) });
      writeJsonAtomicSync(daemonStateFile, {
        pid: process.pid, httpPort: port, controlToken: token, startedAt: Date.now(), startedWithCliVersion: 'fixture',
      });
    };
    const base = createLifecycleParams({ sessionId: authority.sessionId,
      policyAgentId: 'happier.agent.antigravity/antigravity', runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    Object.assign(base.session, { getProjectKey: () => null });
    const queue = base.permissionModeState.messageQueue;
    const mode = { permissionMode: 'default' as const };
    const serviceId = reattachedPool ? 'happier.agent.codex/openai-codex' : 'happier.agent.antigravity/antigravity-account';
    const classification = { kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, quotaScope: 'account',
      groupId: 'pool', profileId: 'a', resetsAtMs: null, retryAfterMs: null, rateLimits: null,
      groupGeneration: 7, expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv', source: 'stable_provider_message' };
    const vendorInputs: string[] = [];
    const vendorProfiles: string[] = [];
    let installedProfile = 'a';
    const turnStarted = Promise.withResolvers<void>();
    const deliverRefusal = Promise.withResolvers<void>();
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let sequence = 0;
    const provider: AgentSessionRuntime = {
      async send(request) {
        vendorInputs.push(...request.inputIds);
        const emit = (event: Record<string, unknown>) => listener?.(AgentSessionRuntimeEventV1Schema.parse({
          sessionId: authority.sessionId, sequence: ++sequence, emittedAtMs: Date.now(), ...event,
        }));
        const turnId = request.delivery.turnId;
        emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
        emit({ kind: 'turn-start', turnId, startedBy: 'host' });
        vendorProfiles.push(installedProfile);
        if (request.inputIds.includes('message-2')) {
          turnStarted.resolve();
          if (reattachedPool) await deliverRefusal.promise;
          emit({ kind: 'turn-failed', turnId, diagnostic: {
            code: 'provider_usage_limit', severity: 'error', message: 'Usage limit reached',
            details: { v: 1, source: 'usage_limit', runtimeAuthClassification: classification },
          } });
        } else {
          emit({ kind: 'turn-complete', turnId });
        }
        return { status: 'admitted' };
      },
      watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const unset = { value: null, updatedAtMs: 0 };
    const runtime = createNativeAgentSessionOperations(provider, authority.sessionId, undefined, undefined, undefined,
      { mode: unset, model: unset, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} }, undefined, {
        context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
        cwd: '/tmp/project', connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      }, undefined, [], undefined, undefined, async () => ({ status: 'admitted' }));
    let continuationId: string | undefined;
    const dispatcher = createConnectedServiceContinuationMessageDispatcher({
      credentials: base.opts.credentials,
      // Home transport boundary. Honor the real continuation admission mode and preserve its ID.
      sendMessage: async input => {
        if (input.pendingAdmissionMode !== undefined) throw new Error('continuation must precede queued input');
        if (!input.localId) throw new Error('Expected the continuation identity');
        continuationId = input.localId;
        queue.unshift({ localId: input.localId, text: input.message }, mode);
        return { ok: true, sessionId: authority.sessionId, localId: input.localId, waited: false };
      },
    });
    const restartForSoftThreshold = vi.fn();
    const tracked = new Map<ReturnType<typeof legacyPidSessionTrackingKey>, TrackedSession>();
    const replacementRuntimeRegistry = new ConnectedServiceRuntimeRegistry();
    const sourceResolvers = {
      getChildren: () => [...tracked.values()],
      resolveRegisteredRuntimeAuthFailureSource: async () => {
        const target = replacementRuntimeRegistry.getBySessionId(authority.sessionId);
        return target ? readConnectedServiceRuntimeAuthFailureSourceBinding(target, serviceId) : null;
      },
    };
    let pool: ConnectedServiceAuthGroupSwitchState = {
      serviceId, groupId: 'pool', activeProfileId: 'a', generation: 7,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
      members: ['a', 'b'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map([['b', {
        quotaSnapshot: { capturedAtMs: Date.now(), staleAfterMs: 60_000, effectiveRemainingPercent: 60 },
      }]]),
    };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: Date.now,
      loadState: async () => pool,
      commitSwitch: async ({ toProfileId }) => {
        pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 };
        return pool;
      },
      applyGeneration: async ({ activeProfileId }) => {
        if (!activeProfileId) throw new Error('Expected the pool account to apply');
        installedProfile = activeProfileId;
        return { ok: true, mode: 'hot_apply' };
      },
    });
    type ControlRecoveryInput = Parameters<NonNullable<
      Parameters<typeof createDaemonControlApp>[0]['handleConnectedServiceRuntimeAuthFailure']
    >>[0];
    type RecoverInput = Omit<ControlRecoveryInput, 'switchesThisTurn'> & { switchesThisTurn?: number };
    const recover = vi.fn(async (input: RecoverInput) => {
      if (precautionaryMove && (await predictiveGuard(switchRequest)).status === 'allow') restartForSoftThreshold();
      const continueInterruptedInput = async (attemptId: string) => {
        await dispatcher.enqueueInterruptedOriginContinuation({
          sessionId: input.sessionId, attemptId, interruptedOriginId: input.interruptedOriginId!,
          interruption: 'provider_failed_turn', recoveryKind: 'usage_limit', resumePromptMode: 'standard',
        });
      };
      if (reattachedPool) {
        return await handleConnectedServiceRuntimeAuthFailureForSession({
          ...input, ...sourceResolvers, recoveryInvocationSource: 'daemon_report', switchCoordinator: coordinator,
          continueAfterRuntimeAuthSwitch: async ({ attemptId }) => await continueInterruptedInput(attemptId),
        });
      }
      await continueInterruptedInput(input.interruptedOriginId!);
      return { status: 'noop' };
    });
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: Date.now, recover });
    const predictiveGuard = createConnectedServicePredictiveSwitchGuard({ runtimeAuthRecovery: scheduler });
    const switchRequest = { sessionId: authority.sessionId, serviceId, groupId: 'pool',
      activeProfileId: 'a', reason: 'soft_threshold' } as const;
    const successor = createDaemonControlApp({
      getChildren: sourceResolvers.getChildren, machineId: 'machine', controlToken: 'replacement-token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      ...(reattachedPool ? {
        authorizeConnectedServiceRuntimeAuthFailure: input => authorizeConnectedServiceRuntimeAuthFailureSource({
          ...input, ...sourceResolvers, recoveryInvocationSource: 'daemon_report',
        }),
      } : {}),
      handleConnectedServiceRuntimeAuthFailure: recover, runtimeAuthRecoveryScheduler: scheduler,
    });
    const broken = Array.from({ length: lostDaemons }, () => {
      const report = Promise.withResolvers<unknown>();
      const server = createServer(async request => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const disconnected = once(request.socket, 'close');
        request.socket.destroy();
        await disconnected;
        report.resolve(JSON.parse(Buffer.concat(chunks).toString()));
      });
      return { server, report: report.promise };
    });
    const connect = async (index: number) => {
      const { server } = broken[index]!;
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      await publishReadyDaemon(address.port, index + 1, 'incumbent-token');
      return `http://127.0.0.1:${address.port}`;
    };
    const selection = serializeConnectedServiceChildSelectionValues([{
      kind: 'group', serviceId, groupId: 'pool', activeProfileId: 'a', fallbackProfileId: 'a',
      generation: 7, credentialRevision: 'csr_abcdefghijklmnopqrstuv', policy: null,
    }]);
    if (selection === null) throw new Error('Expected a serialized account selection');
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    const control: { stop: Parameters<SessionLoopLifecycleParams['setAbortRequestedCallback']>[0] } = { stop: null };
    let run: Promise<unknown> | undefined;
    const registry = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: getResolvedContributionRegistry(), pluginIds: [] }),
    });
    try {
      const incumbentOrigin = await connect(0);
      const trackingKey = legacyPidSessionTrackingKey(runner.pid);
      const processFact = { pid: runner.pid, command, processStartTimeMs: runner.processStartTimeMs };
      const deviceStorage = reattachedPool
        ? await readOrCreateDeviceLocalSecretStorage({ path: join(happyHomeDir, 'device-key.json') })
        : undefined;
      if (deviceStorage) {
        const launchSelection = serializeConnectedServiceChildSelectionValues([{
          kind: 'group', serviceId, groupId: 'pool', activeProfileId: 'b', fallbackProfileId: 'b',
          generation: 6, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb', policy: null,
        }]);
        if (!launchSelection) throw new Error('Expected a serialized launch selection');
        await persistAcceptedSpawnMarker({
          trackedSession: {
            trackingKey, pid: runner.pid, happySessionId: authority.sessionId, startedBy: 'daemon',
            spawnOptions: { directory: happyHomeDir, environmentVariables: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: launchSelection } },
          },
          deviceLocalSecretStorage: deviceStorage, readProcessIdentityByPidFn: async () => processFact,
        });
      }
      queue.pushIsolate({ text: 'Question 2', localId: 'message-2' }, mode);
      run = runInHostedSessionScope({ environment: {
        [HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]: authority.path,
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: selection,
      } }, () => runSessionLoopLifecycle({
        ...base, runtime, hookRuntime: { ...runtime, readSessionStartupInstructionsSupport: () => false },
        config: { ...base.config, lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
        setAbortRequestedCallback(callback) { control.stop = callback; },
        deps: { ...base.deps, registerRunnerTerminationHandlersFn: options => {
          termination = registerRunnerTerminationHandlers({ ...options, processLifecycleOwnership: 'caller',
            sessionExitReport: null, exit: () => undefined });
          return termination;
        } },
      }));
      if (reattachedPool) {
        await turnStarted.promise;
        const connectionRefused = Promise.withResolvers<void>();
        const diagnostics = channel('undici:request:error');
        const onError = (message: unknown) => {
          const event = message as { request?: { origin?: string; path?: string }; error?: { code?: string } };
          if (event.request?.origin === incumbentOrigin && event.request.path === '/connected-service-runtime-auth/failure'
            && event.error?.code === 'ECONNREFUSED') connectionRefused.resolve();
        };
        diagnostics.subscribe(onError);
        try {
          await new Promise<void>(resolve => broken[0]!.server.close(() => resolve()));
          deliverRefusal.resolve();
          await Promise.race([
            connectionRefused.promise,
            run.then(() => { throw new Error('Session ended before reporting the refusal'); }),
          ]);
        } finally {
          diagnostics.unsubscribe(onError);
        }
      }
      const failureAccepted = vi.mocked(base.session.enqueueSessionTurnMutation!);
      await vi.waitFor(() => {
        expect(vendorInputs).toEqual(['message-2']);
        expect(failureAccepted.mock.calls).toContainEqual([expect.objectContaining({
          action: 'fail', issue: expect.objectContaining({ source: 'usage_limit' }),
        })]);
      });
      const first = reattachedPool ? undefined : await Promise.race([
        broken[0]!.report,
        run.then(() => { throw new Error('Session ended before delivering the refusal'); }),
      ]);
      if (!reattachedPool) {
        expect(first).toMatchObject({ reportId: expect.any(String), inputLocalId: 'message-2',
          classification: { kind: 'usage_limit' } });
      }
      queue.pushIsolate({ text: 'Question 3', localId: 'message-3' }, mode);
      queue.pushIsolate({ text: 'Question 4', localId: 'message-4' }, mode);
      if (precautionaryMove) queue.pushIsolate({ text: 'Question 5', localId: 'message-5' }, mode);
      await setImmediate();
      expect(vendorInputs).toEqual(['message-2']);
      for (let index = 1; index < lostDaemons; index++) {
        await connect(index);
        expect(await broken[index]!.report).toEqual(first);
        await setImmediate();
        expect(vendorInputs).toEqual(['message-2']);
      }
      if (stop) {
        if (!control.stop) throw new Error('Expected the Session Stop handler');
        await control.stop();
        expect(vi.mocked(base.session.settleExplicitStopTurn)).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(vendorInputs).toEqual(['message-2', 'message-3', 'message-4']));
      }
      if (deviceStorage) {
        const marker = await readSessionMarker(trackingKey);
        if (!marker) throw new Error('Expected a persisted runner marker');
        await adoptSessionsFromMarkers({
          markers: [marker], trackedSessionsByKey: tracked, deviceLocalSecretStorage: deviceStorage,
          happyProcesses: [{ pid: runner.pid, command, type: 'daemon-spawned-session' }],
          processIdentityByPid: new Map([[runner.pid, processFact]]),
        });
        expect(tracked.get(trackingKey)?.reattachedFromDiskMarker).toBe(true);
      }
      const successorAddress = await successor.listen({ port: 0, host: '127.0.0.1' });
      await publishReadyDaemon(Number(new URL(successorAddress).port), lostDaemons + 1, 'replacement-token');
      if (reattachedPool) {
        await vi.waitFor(() => expect(pool).toMatchObject({ activeProfileId: 'b', generation: 8 }));
        expect(installedProfile).toBe('b');
      }
      await vi.waitFor(() => {
        if (stop) {
          expect(recover).not.toHaveBeenCalled();
          expect(vendorInputs).toEqual(['message-2', 'message-3', 'message-4']);
        } else {
          expect(recover).toHaveBeenCalledOnce();
          expect(continuationId).toBeTruthy();
          const waiting = precautionaryMove ? ['message-3', 'message-4', 'message-5'] : ['message-3', 'message-4'];
          expect(vendorInputs).toEqual(['message-2', continuationId, ...waiting]);
        }
      });
      expect(restartForSoftThreshold).not.toHaveBeenCalled();
      if (reattachedPool) expect(vendorProfiles).toEqual(['a', 'b', 'b', 'b']);
    } finally {
      deliverRefusal.resolve();
      termination?.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
      await run?.catch(() => undefined);
      Object.assign(configuration, previous);
      restoreHttp();
      await registry.release();
      scheduler.dispose();
      await successor.close();
      for (const { server } of broken) {
        server.closeAllConnections();
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      }
    }
  }, 15_000);

  it('returns the running daemon refusal after one dropped connection', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-running-refusal-'));
    roots.push(happyHomeDir);
    const command = 'happier runner --existing-session session-1';
    const runner = { pid: process.pid, processStartTimeMs: 23_346,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:runner-a' };
    processIdentityMock.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
    runnerIdentityMock.mockReturnValue({ status: 'known', comparableId: runner.snapshotIdentity });
    const authority = await createTestAuthority({ happyHomeDir, runner });
    const daemonStateFile = join(happyHomeDir, 'daemon.state.json');
    const previous = {
      daemonStateFile: configuration.daemonStateFile, happyHomeDir: configuration.happyHomeDir,
      publicReleaseRing: configuration.publicReleaseRing,
    };
    Object.assign(configuration, { daemonStateFile, happyHomeDir, publicReleaseRing: authority.publicReleaseRing });
    const reports: Array<{ reportId?: string }> = [];
    const daemon = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      reports.push(JSON.parse(Buffer.concat(chunks).toString()));
      if (reports.length === 1) {
        request.socket.destroy();
        return;
      }
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, errorCode: 'connected_service_runtime_auth_recovery_intake_failed' }));
    });
    const lifetime = new AbortController();
    try {
      daemon.listen(0, '127.0.0.1');
      await once(daemon, 'listening');
      const address = daemon.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: address.port, capability: 'r'.repeat(43) });
      writeJsonAtomicSync(daemonStateFile, {
        pid: process.pid, httpPort: address.port, controlToken: 'running-token', startedAt: Date.now(), startedWithCliVersion: 'fixture',
      });
      await expect(runInHostedSessionScope({
        environment: { [HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]: authority.path },
      }, () => notifyDaemonConnectedServiceRuntimeAuthFailure({
        reportId: 'report-1', sessionId: authority.sessionId, modelSourceFailure: { runtimeIssueFingerprint: 'issue-1' },
      }, { timeoutMs: null, signal: lifetime.signal }))).resolves.toMatchObject({
        errorCode: 'connected_service_runtime_auth_recovery_intake_failed',
      });
      expect(reports.map(report => report.reportId)).toEqual(['report-1', 'report-1']);
    } finally {
      lifetime.abort();
      daemon.closeAllConnections();
      await new Promise<void>(resolve => daemon.close(() => resolve()));
      Object.assign(configuration, previous);
    }
  });

  it.each(['reset', 'quiescing'] as const)('delivers the same retained Run failure after %s', async loss => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retained-run-'));
    roots.push(happyHomeDir);
    const command = 'happier runner --existing-session session-1';
    const runner = { pid: process.pid, processStartTimeMs: 23_346,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:runner-a' };
    processIdentityMock.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
    runnerIdentityMock.mockReturnValue({ status: 'known', comparableId: runner.snapshotIdentity });
    const authority = await createTestAuthority({ happyHomeDir, runner });
    const daemonStateFile = join(happyHomeDir, 'daemon.state.json');
    const previous = {
      daemonStateFile: configuration.daemonStateFile, happyHomeDir: configuration.happyHomeDir,
      publicReleaseRing: configuration.publicReleaseRing,
    };
    Object.assign(configuration, { daemonStateFile, happyHomeDir, publicReleaseRing: authority.publicReleaseRing });
    const publishReadyDaemon = async (port: number, token: string) => {
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: port, capability: token[0]!.repeat(43) });
      writeJsonAtomicSync(daemonStateFile, {
        pid: process.pid, httpPort: port, controlToken: token, startedAt: Date.now(), startedWithCliVersion: 'fixture',
      });
    };
    const body = {
      activationId: '5bea8fb2-79e4-4a3f-9f8c-f7875ba6b95c', runId: 'workflow-step-run', runnerPid: process.pid,
      nativeResumeId: 'native-session', interruptedOriginId: 'failed-turn', diagnostic: { code: 'provider_usage_limit' },
    };
    const answer = { status: 'continue' as const, input: 'Continue the interrupted step', rematerialize: true };
    const recover = vi.fn(async () => answer);
    const unexpectedRecovery = vi.fn(async () => answer);
    const createDaemon = (token: string, handler: typeof recover, admissionDrain?: ReturnType<typeof createDaemonAdmissionDrain>) =>
      createDaemonControlApp({
        getChildren: () => [], machineId: 'machine', controlToken: token, admissionDrain,
        stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
        requestShutdown: () => {}, onHappySessionWebhook: () => {},
        verifyRunMaterializeToken: provided => isValidConnectedServiceRunMaterializeToken(provided, token),
        recoverConnectedServiceRuntimeFailureForExecutionRun: handler,
      });
    const drain = createDaemonAdmissionDrain();
    drain.beginShutdown();
    const incumbent = createDaemon('incumbent-token', unexpectedRecovery, drain);
    const successor = createDaemon('replacement-token', recover);
    const received = Promise.withResolvers<unknown>();
    incumbent.addHook('onResponse', async request => { received.resolve(request.body); });
    const broken = createServer(async request => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const disconnected = once(request.socket, 'close');
      request.socket.destroy();
      await disconnected;
      received.resolve(JSON.parse(Buffer.concat(chunks).toString()));
    });
    const lifetime = new AbortController();
    try {
      let port: number;
      if (loss === 'reset') {
        broken.listen(0, '127.0.0.1');
        await once(broken, 'listening');
        const address = broken.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
        port = address.port;
      } else {
        port = Number(new URL(await incumbent.listen({ port: 0, host: '127.0.0.1' })).port);
      }
      await publishReadyDaemon(port, 'incumbent-token');
      const pending = runInHostedSessionScope({
        environment: { [HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]: authority.path },
      }, () => recoverExecutionRunConnectedServiceRuntimeFailure(body, {
        signal: lifetime.signal, onRecoveryWaiting: vi.fn(),
      }));
      expect(await received.promise).toEqual(body);
      expect(unexpectedRecovery).not.toHaveBeenCalled();
      const address = await successor.listen({ port: 0, host: '127.0.0.1' });
      await publishReadyDaemon(Number(new URL(address).port), 'replacement-token');
      await expect(pending).resolves.toEqual(answer);
      expect(recover).toHaveBeenCalledExactlyOnceWith(body, expect.any(AbortSignal), expect.any(Function));
    } finally {
      lifetime.abort();
      await incumbent.close();
      await successor.close();
      broken.closeAllConnections();
      if (broken.listening) await new Promise<void>(resolve => broken.close(() => resolve()));
      Object.assign(configuration, previous);
    }
  });

  it.each([
    { outage: 'disconnect', title: 'the daemon losing its listener' },
    { outage: 'shutdown', title: 'an explicit daemon shutdown refusal' },
    { outage: 'socket', title: 'one socket dropping on the same daemon' },
    { outage: 'twice', title: 'two socket drops followed by a successor daemon' },
  ] as const)('continues a retained External Session transcript across $title', async ({ outage }) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retained-follow-'));
    roots.push(happyHomeDir);
    const authority = await createTestAuthority({
      happyHomeDir,
      runner: {
        pid: process.pid,
        processStartTimeMs: 23_346,
        processCommandHash: hashProcessCommand('happier runner --existing-session session-1'),
        snapshotIdentity: 'snapshot:runner-a',
      },
    });
    const restartReady = Promise.withResolvers<void>();
    const finalAcknowledgement = Promise.withResolvers<void>();
    const opens: { daemon: 'incumbent' | 'successor'; id: string; cursor: string | undefined }[] = [];
    let droppedSockets = 0;
    const startDaemon = async (daemon: 'incumbent' | 'successor') => {
      const owner = createExternalSessionHostOperationOwner();
      const subscriptions = new Map<string, {
        emit(): Promise<void>;
        delivered: Promise<void>;
        dispose: () => Promise<void>;
      }>();
      await owner.install({
        followOperation: {
          async execute({ options, listener }) {
            const cursor = options.cursor ?? 'initial';
            const delivered = Promise.withResolvers<void>();
            const dispose = vi.fn(async () => {});
            subscriptions.set(cursor, {
              delivered: delivered.promise,
              dispose,
              async emit() {
                const beforeOutage = cursor === 'initial';
                const id = beforeOutage ? 'before-outage' : 'after-outage';
                await listener({
                  kind: 'data',
                  items: [{ id, kind: 'agent', data: {
                    role: 'agent', content: { type: 'codex', data: { type: 'message', message: id } },
                  } }],
                  fromCursor: cursor,
                  nextCursor: beforeOutage ? 'first-answer' : 'second-answer',
                });
                delivered.resolve();
                if (!beforeOutage) finalAcknowledgement.resolve();
              },
            });
            return { status: 'following', startingCursor: cursor, subscription: { dispose } };
          },
        },
      });
      const service = createRunnerAgentDaemonFacetService({
        externalSessionHostOperationOwner: owner,
        machineId: 'machine-1',
        authorizeCurrent: async () => true,
        authorizeActiveTurn: async () => false,
        snapshotVoiceAuthority: async () => ({ agentSourceCustody: authority.retainedAgent.sourceCustody, providers: [] }),
        waitVoiceAuthorityRetired: async () => {},
      });
      let closing: Promise<void> | undefined;
      const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString()));
        const operation = RunnerAgentDaemonFacetOperationV1Schema.parse(body.operation);
        if (operation.kind === 'external_session.follow.open') {
          opens.push({ daemon, id: operation.followId, cursor: operation.cursor });
        }
        const onIncumbent = daemon === 'incumbent';
        const firstAcknowledgement = onIncumbent && operation.kind === 'external_session.follow.next'
          && operation.followId === opens[0]?.id && operation.acknowledgeEventId !== undefined;
        if (outage === 'shutdown' && firstAcknowledgement) {
          response.writeHead(503, { 'content-type': 'application/json' })
            .end(JSON.stringify({ errorCode: 'daemon_shutting_down' }));
          restartReady.resolve();
          return;
        }

        const lifetime = new AbortController();
        // Mirror the control route's cancellation of a request whose reply socket closes.
        response.once('close', () => {
          if (!response.writableFinished) lifetime.abort();
        });
        try {
          const pending = service.dispatch({ ...authority, operation, signal: lifetime.signal });
          if (operation.kind === 'external_session.follow.next') {
            if (firstAcknowledgement || (onIncumbent && outage === 'twice' && droppedSockets === 1)) {
              void pending.catch(() => undefined);
              if (firstAcknowledgement) await subscriptions.get('initial')?.delivered;
              droppedSockets += 1;
              const shuttingDown = outage === 'disconnect' || (outage === 'twice' && droppedSockets === 2);
              if (shuttingDown) void close();
              request.socket.destroy();
              if (shuttingDown) restartReady.resolve();
              return;
            }
            if (!operation.acknowledgeEventId) {
              const cursor = opens.find(open => open.id === operation.followId)?.cursor ?? 'initial';
              void subscriptions.get(cursor)?.emit().catch(() => undefined);
            }
          }
          const result = await pending;
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ ok: true, result }));
        } catch {
          if (!lifetime.signal.aborted) response.writeHead(500).end();
        }
      });
      const close = () => closing ??= new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      return { port: address.port, close, service, subscriptions };
    };

    const incumbent = await startDaemon('incumbent');
    const successor = outage === 'socket' ? undefined : await startDaemon('successor');
    const previousDaemonStateFile = configuration.daemonStateFile;
    const daemonStateFile = join(happyHomeDir, 'daemon.state.json');
    Object.assign(configuration, { daemonStateFile });
    const publishReadyDaemon = async (httpPort: number, capability: string) => {
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort, capability });
      writeJsonAtomicSync(daemonStateFile, {
        pid: process.pid, httpPort, startedAt: Date.now(), startedWithCliVersion: 'fixture',
      });
    };
    const observed: string[] = [];
    let facets: Awaited<ReturnType<typeof createRunnerAgentDaemonFacets>> | undefined;
    try {
      await publishReadyDaemon(incumbent.port, 'A'.repeat(43));
      facets = await createRunnerAgentDaemonFacets({ authority });
      const follow = await facets.externalSessionHostOperations.bindSession(authority.sessionId)
        .executeFollow({
          ref: { agentId: authority.retainedAgent.agentId, sourceId: 'default', remoteSessionId: 'native-session' },
          source: { kind: 'syntheticSource', value: 'test' },
          options: { cursor: 'initial' },
          listener: async event => {
            if (event.kind === 'data') observed.push(...event.items.map(item => item.id));
            if (event.kind === 'terminated') observed.push(event.reason);
          },
        });
      expect(follow.status).toBe('following');
      if (successor) {
        await restartReady.promise;
        // Let the runner encounter the failed incumbent before publishing the replacement.
        await new Promise(resolve => setTimeout(resolve, 100));
        await publishReadyDaemon(successor.port, 'B'.repeat(43));
      }
      await vi.waitFor(() => expect(observed).toEqual(['before-outage', 'after-outage']));
      await finalAcknowledgement.promise;
      expect(opens.map(({ id: _id, ...open }) => open)).toEqual([
        { daemon: 'incumbent', cursor: 'initial' },
        ...(outage === 'twice' ? [{ daemon: 'incumbent', cursor: 'first-answer' }] : []),
        { daemon: successor ? 'successor' : 'incumbent', cursor: 'first-answer' },
      ]);
      expect(new Set(opens.map(open => open.id)).size).toBe(opens.length);
      expect(droppedSockets).toBe(outage === 'twice' ? 2 : outage === 'shutdown' ? 0 : 1);
      if (outage === 'socket') {
        await vi.waitFor(() => expect(incumbent.subscriptions.get('initial')?.dispose).toHaveBeenCalledOnce());
      }
    } finally {
      try {
        await facets?.dispose();
      } finally {
        Object.assign(configuration, { daemonStateFile: previousDaemonStateFile });
        await Promise.all([incumbent.close(), successor?.close(), incumbent.service.dispose(), successor?.service.dispose()]);
      }
    }
  });

  it('resumes a retained runner request once when the replacement opens full control', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retained-local-control-'));
    roots.push(happyHomeDir);
    const command = 'happier runner --existing-session session-1';
    const runner = { pid: process.pid, processStartTimeMs: 23_346,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:runner-a' };
    processIdentityMock.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
    runnerIdentityMock.mockReturnValue({ status: 'known', comparableId: runner.snapshotIdentity });
    const authority = await createTestAuthority({ happyHomeDir, runner });
    const daemonStateFile = join(happyHomeDir, 'daemon.state.json');
    const previous = { daemonStateFile: configuration.daemonStateFile, happyHomeDir: configuration.happyHomeDir,
      publicReleaseRing: configuration.publicReleaseRing };
    const incumbentCapability = 'A'.repeat(43);
    const replacementCapability = 'B'.repeat(43);
    const controlToken = 'replacement-daemon-token';
    const session = {
      trackingKey: legacyPidSessionTrackingKey(runner.pid),
      pid: runner.pid, startedBy: 'daemon', happySessionId: authority.sessionId,
      processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
      agentRuntimeDaemonServiceAuthorityFilePath: authority.path,
      agentRuntimeDaemonServiceCapabilityHash: hashAgentRuntimeSessionBridgeToken(incumbentCapability),
      runnerAgentSourceCustodyV1: authority.retainedAgent.sourceCustody,
      runnerAgentInvocationContext: { cwd: happyHomeDir, environment: {}, providerBindingActive: false },
    } satisfies TrackedSession;
    const trackedSessionsByKey = new Map([[session.trackingKey, session]]);
    const stop = createStopSession({ trackedSessionsByKey, onChildExited: async () => {} });
    const owner = createDaemonLocalSessionControl({
      credentials: { token: 'test-account', encryption: null },
      serverId: 'home', serverBaseUrl: 'https://home.example.test', machineId: 'machine', trackedSessionsByKey,
      mutationCustody: {}, stop,
    });
    const contributions = { kind: 'transformAgentContext', payload: { input: 'prepared' } } as const;
    const dispatch = vi.fn<AgentRuntimeDaemonServiceRoutes['dispatch']>(async (_request, context) => {
      expect(await context.isCurrent()).toBe(true);
      return { ok: true, result: { kind: 'turn_contributions', status: 'resolved', contributions } };
    });
    const full = createDaemonControlApp({
      getChildren: () => [session], machineId: 'machine', controlToken,
      stopSession: sessionId => stop(sessionId), requestShutdown: () => {}, onHappySessionWebhook: () => {},
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      agentRuntimeDaemonServices: { dispatch },
    });
    const signal = new AbortController();
    const responseHeaders = channel('undici:request:headers');
    const refused = Promise.withResolvers<number>();
    let origin: string | undefined;
    const observeEarlyResponse = (message: unknown) => {
      const event = message as { request?: { origin?: string }; response?: { statusCode?: number } };
      if (origin && event.request?.origin === origin && event.response?.statusCode !== undefined) {
        refused.resolve(event.response.statusCode);
      }
    };
    const listener = await startDaemonStartupControl({
      owner, custody: { serverIdentityId: 'home', accountId: 'account' },
      machineId: 'machine', controlToken, requestShutdown: () => {}, runtimeId: 'replacement',
    });
    Object.assign(configuration, { daemonStateFile, happyHomeDir, publicReleaseRing: authority.publicReleaseRing });
    responseHeaders.subscribe(observeEarlyResponse);
    try {
      origin = `http://127.0.0.1:${listener.port}`;
      const state = { pid: process.pid, startedAt: Date.now(), startedWithCliVersion: 'fixture' };
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: listener.port, capability: incumbentCapability });
      writeJsonAtomicSync(daemonStateFile, { ...state, httpPort: 0,
        startupSource: 'self-restart', startedWithPublicReleaseChannel: authority.publicReleaseRing, machineControlReady: false,
        localSessionControl: { httpPort: listener.port, controlToken } });
      const pending = resolveCurrentAgentRuntimeDaemonTurnContributions({
        authority, requestId: 'during-replacement', signal: signal.signal,
        request: { kind: 'transformAgentContext', payload: { input: 'prompt' } },
      });
      const settled = vi.fn();
      void pending.then(settled, settled);
      const initial = await Promise.race([refused.promise, pending.then(() => 'settled')]);
      expect(initial).toBe(503);
      expect(settled).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();

      session.agentRuntimeDaemonServiceCapabilityHash = hashAgentRuntimeSessionBridgeToken(replacementCapability);
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: listener.port, capability: replacementCapability });
      await listener.activate(full);
      writeJsonAtomicSync(daemonStateFile, { ...state, httpPort: listener.port, controlToken, machineControlReady: true });
      await expect(pending).resolves.toEqual(contributions);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ operation: expect.objectContaining({ requestId: 'during-replacement' }) }),
        expect.objectContaining({ sessionId: authority.sessionId, trackedSession: session }),
      );
    } finally {
      responseHeaders.unsubscribe(observeEarlyResponse);
      signal.abort();
      await listener.stop();
      await full.close();
      Object.assign(configuration, previous);
    }
  });

  it.each(['refused', 'broken', 'unpublished', 'stopped-then-started', 'stop-input-during-gap', 'unsafe', 'model', 'crashed'] as const)('holds retained prompt preparation across a %s daemon connection', async disconnect => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retained-turn-'));
    roots.push(happyHomeDir);
    const authority = await createTestAuthority({
      happyHomeDir,
      runner: {
        pid: process.pid,
        processStartTimeMs: 23_346,
        processCommandHash: hashProcessCommand('happier runner --existing-session session-1'),
        snapshotIdentity: 'snapshot:runner-a',
      },
    });
    const requests: unknown[] = [];
    const startDaemon = async (breakDuringReplacement = false) => {
      const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        requests.push(body);
        if (breakDuringReplacement && body.operation.requestId === 'during-replacement') {
          request.socket.destroy();
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        if (body.operation.kind === 'model_transition.authorize') {
          response.end(JSON.stringify({ ok: false, error: {
            code: 'provider_endpoint_unavailable', message: 'provider_endpoint_unavailable',
          } }));
          return;
        }
        response.end(JSON.stringify({
          ok: true,
          result: { kind: 'turn_contributions', status: 'resolved',
            contributions: { kind: 'transformAgentContext', payload: { input: 'prepared' } } },
        }));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      return {
        port: address.port,
        close: () => new Promise<void>(resolve => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
      };
    };
    const incumbent = await startDaemon(disconnect === 'broken');
    let replacement: Awaited<ReturnType<typeof startDaemon>> | undefined;
    const lifetime = new AbortController();
    const daemonStateFile = join(happyHomeDir, 'daemon.state.json');
    const previousDaemonStateFile = configuration.daemonStateFile;
    Object.assign(configuration, { daemonStateFile });
    const publishReadyDaemon = (httpPort: number) => writeJsonAtomicSync(daemonStateFile, {
      pid: process.pid, httpPort, startedAt: Date.now(), startedWithCliVersion: 'fixture',
      ...(httpPort === 0 ? { startupSource: 'self-restart', startedWithPublicReleaseChannel: authority.publicReleaseRing, machineControlReady: false } : {}),
    });
    const prepare = (requestId: string, signal = lifetime.signal) => resolveCurrentAgentRuntimeDaemonTurnContributions({
      authority, requestId, signal,
      request: { kind: 'transformAgentContext', payload: { input: 'prompt' } },
    });
    const selection = ProviderBoundModelRefSchema.parse({
      agentTargetKey: 'agent:acme.plugin/acme-agent', providerConnectionId: 'pc_test', modelId: 'model',
    });
    if (selection.providerConnectionId === null) throw new Error('Expected a Provider-bound model fixture');
    let crashedDaemon: ReturnType<typeof spawn> | undefined;
    let crashExit: Promise<unknown> | undefined;
    try {
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: incumbent.port, capability: 'A'.repeat(43) });
      publishReadyDaemon(incumbent.port);
      const prepared = { kind: 'transformAgentContext', payload: { input: 'prepared' } };
      await expect(prepare('before-replacement')).resolves.toEqual(prepared);
      if (disconnect !== 'broken') await incumbent.close();
      const serviceStopped = disconnect === 'stopped-then-started' || disconnect === 'stop-input-during-gap';
      // Normal service shutdown removes its state while the retained host and attachment live on.
      if (serviceStopped) await rm(daemonStateFile);
      if (disconnect === 'unpublished' || disconnect === 'unsafe') {
        publishReadyDaemon(0);
        await privateBearerFile.removePrivateBearerFile(authority.path);
      }
      if (disconnect === 'unsafe') {
        await privateBearerFile.writePrivateBearerFile({ path: authority.path, contents: 'unverified' });
        await expect(prepare('during-replacement')).rejects.toMatchObject({
          code: 'native_agent_privileged_effect_authority_unavailable',
        });
        expect(requests).toHaveLength(1);
        return;
      }

      if (disconnect === 'crashed') {
        const child = spawn(process.execPath, ['-e', String.raw`
          const { createServer } = require('node:http');
          const daemon = createServer(() => process.stdout.write('request\n'));
          daemon.listen(0, '127.0.0.1', () => process.stdout.write(String(daemon.address().port) + '\n'));
        `], { stdio: ['ignore', 'pipe', 'ignore'] });
        crashedDaemon = child;
        crashExit = once(child, 'exit');
        const [port] = await once(child.stdout, 'data');
        await publishAgentRuntimeDaemonServiceAuthority({
          ...authority, httpPort: Number(String(port).trim()), capability: 'C'.repeat(43),
        });
        publishReadyDaemon(Number(String(port).trim()));
        child.stdout.once('data', () => child.kill('SIGKILL'));
      }

      const inputStop = new AbortController();
      const pending = disconnect === 'model' ? authorizeCurrentAgentRuntimeDaemonModelTransition({
        authority, requestId: 'during-replacement', selection, signal: lifetime.signal,
      }) : prepare('during-replacement', AbortSignal.any([lifetime.signal, inputStop.signal]));
      if (crashExit) await crashExit;
      const settled = vi.fn();
      void pending.then(settled, settled);
      // Observe the failed connection while the replacement's readiness is still withheld.
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(settled).not.toHaveBeenCalled();
      const incumbentRequests = disconnect === 'broken' ? 2 : 1;
      expect(requests).toHaveLength(incumbentRequests);
      if (disconnect === 'stop-input-during-gap') {
        inputStop.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(requests).toHaveLength(incumbentRequests);
      }

      replacement = await startDaemon();
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: replacement.port, capability: 'B'.repeat(43) });
      expect(requests).toHaveLength(incumbentRequests);
      publishReadyDaemon(replacement.port);
      if (disconnect === 'model') {
        await expect(pending).rejects.toMatchObject({ code: 'provider_endpoint_unavailable' });
      } else if (disconnect === 'stop-input-during-gap') {
        await expect(prepare('after-stop')).resolves.toEqual(prepared);
      } else {
        await expect(pending).resolves.toEqual(prepared);
      }
      expect(requests).toEqual([
        expect.objectContaining({ operation: expect.objectContaining({ requestId: 'before-replacement' }) }),
        ...(disconnect === 'broken'
          ? [expect.objectContaining({ operation: expect.objectContaining({ requestId: 'during-replacement' }) })] : []),
        expect.objectContaining({ operation: expect.objectContaining({
          requestId: disconnect === 'stop-input-during-gap' ? 'after-stop' : 'during-replacement',
        }) }),
      ]);

      await replacement.close();
      const cancelled = prepare('runner-exits-during-replacement');
      const cancelledAssertion = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      await new Promise(resolve => setTimeout(resolve, 100));
      lifetime.abort();
      await cancelledAssertion;
      expect(requests).toHaveLength(incumbentRequests + 1);
    } finally {
      lifetime.abort();
      if (crashedDaemon && crashedDaemon.exitCode === null && crashedDaemon.signalCode === null) crashedDaemon.kill('SIGKILL');
      await crashExit;
      Object.assign(configuration, { daemonStateFile: previousDaemonStateFile });
      await incumbent.close();
      await replacement?.close();
    }
  });

  it.each(['stopped', 'stopping'] as const)('prepares an Agent start once at the next daemon when its own is %s', async incumbentState => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retained-start-'));
    roots.push(happyHomeDir);
    const authority = await createTestAuthority({ happyHomeDir, runner: {
      pid: process.pid, processStartTimeMs: 23_346,
      processCommandHash: hashProcessCommand('happier runner --existing-session session-1'),
      snapshotIdentity: 'snapshot:runner-a',
    } });
    const prepared = vi.fn();
    const asked = Promise.withResolvers<void>();
    const startDaemon = async (ready: boolean) => {
      const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const { operation } = JSON.parse(Buffer.concat(chunks).toString()) as { operation: { kind: string; requestId: string } };
        if (!ready) {
          response.writeHead(503).end(JSON.stringify({ errorCode: 'daemon_shutting_down' }));
          asked.resolve();
          return;
        }
        prepared(operation.kind, operation.requestId);
        response.end(JSON.stringify({ ok: true, result: { kind: 'plugin_services.result_v1', requestId: operation.requestId,
          value: encodeRunnerDaemonPluginServiceWireValueV1({ prepared: true }) } }));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      return { port: address.port, close: () => new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }) };
    };
    const incumbent = await startDaemon(false);
    const successor = await startDaemon(true);
    const lifetime = new AbortController();
    const daemonStateFile = join(happyHomeDir, 'daemon.state.json');
    const previousDaemonStateFile = configuration.daemonStateFile;
    const publishState = (httpPort: number) => writeJsonAtomicSync(daemonStateFile, {
      pid: process.pid, httpPort, startedAt: Date.now(), startedWithCliVersion: 'fixture',
      ...(httpPort === 0 ? { startupSource: 'self-restart', startedWithPublicReleaseChannel: authority.publicReleaseRing, machineControlReady: false } : {}),
    });
    const connectionRefused = (message: unknown) => {
      if ((message as { error?: { code?: string } }).error?.code === 'ECONNREFUSED') asked.resolve();
    };
    const diagnostics = channel('undici:request:error');
    diagnostics.subscribe(connectionRefused);
    Object.assign(configuration, { daemonStateFile });
    try {
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: incumbent.port, capability: 'A'.repeat(43) });
      publishState(incumbent.port);
      if (incumbentState === 'stopped') await incumbent.close();
      const pending = dispatchCurrentRunnerDaemonPluginService({ authority, signal: lifetime.signal,
        operation: { kind: 'plugin_services.prepare_v1', requestId: 'agent-start', invocationId: 'invocation-1' } });
      void pending.catch(() => undefined);
      await asked.promise;
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: successor.port, capability: 'B'.repeat(43) });
      publishState(successor.port);

      await expect(pending).resolves.toEqual({ prepared: true });
      expect(prepared.mock.calls).toEqual([['plugin_services.prepare_v1', 'agent-start']]);
    } finally {
      diagnostics.unsubscribe(connectionRefused);
      lifetime.abort();
      Object.assign(configuration, { daemonStateFile: previousDaemonStateFile });
      await Promise.all([incumbent.close(), successor.close()]);
    }
  });

  it('classifies a daemon-settled post-dispatch custody 503 as outcome unknown and keeps a quiescing 503 a proven pre-dispatch miss', async () => {
    const happyHomeDir = await mkdtemp(
      join(tmpdir(), 'happier-agent-service-client-'),
    );
    roots.push(happyHomeDir);
    const command = 'happier runner';
    const runner = {
      pid: process.pid,
      processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command),
      snapshotIdentity: 'snapshot:runner-a',
    };
    processIdentityMock.mockResolvedValue({
      pid: process.pid,
      processStartTimeMs: runner.processStartTimeMs,
      command,
    });
    runnerIdentityMock.mockReturnValue({
      status: 'known',
      comparableId: runner.snapshotIdentity,
    });
    const authority = await createTestAuthority({ happyHomeDir, runner });
    await publishAgentRuntimeDaemonServiceAuthority({
      ...authority,
      httpPort: 31_001,
      capability: 'A'.repeat(43),
    });
    const custody503 = () => new Response(JSON.stringify({
      ok: false,
      error: {
        code: 'agent_runtime_daemon_service_admission_custody_unavailable',
        message:
          'Agent runtime daemon service admission custody is unavailable',
      },
    }), { status: 503 });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(custody503())
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: false,
        error: {
          code: 'agent_runtime_daemon_service_unavailable',
          message: 'Agent runtime daemon service is unavailable',
        },
      }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: false,
        errorCode: 'daemon_shutting_down',
      }), { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const dispatch = (requestId: string) =>
      dispatchCurrentAgentRuntimeDaemonServiceRequest({
        authority,
        timeoutMs: null,
        createRequest: (capability) => ({
          v: 1,
          context: {
            token: capability,
            sessionId: 'session-1',
          },
          operation: {
            kind: 'turn.admission.authorize',
            requestId,
            witness: {
              turnId: 'turn-1',
              inputId: 'input-1',
              userMessageSeq: 7,
              userMessageSeqs: [7],
            },
          },
        }),
      });

    // The daemon settled the request after dispatch: the admission custody
    // effect may already have been recorded, so the closed typed outcome is
    // unknown — never "unavailable before dispatch".
    await expect(dispatch('custody-503')).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'native_agent_privileged_effect_outcome_unknown',
        message:
          'Native Agent privileged effect outcome is unknown after dispatch',
      },
    });
    // A merely typed 503 is not evidence that dispatch occurred.
    await expect(dispatch('typed-predispatch-503')).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'native_agent_privileged_effect_authority_unavailable',
        message:
          'Native Agent privileged effect authority is unavailable before dispatch',
      },
    });
    // The route refused before dispatch while quiescing: not attempted.
    await expect(dispatch('quiescing-503')).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'native_agent_privileged_effect_authority_unavailable',
        message:
          'Native Agent privileged effect authority is unavailable before dispatch',
      },
    });

    // MCP keeps the same effect classification, but its file-log evidence must
    // retain the control-route refusal before that classification collapses it.
    for (const [status, code, effectCode, diagnosticCode] of [
      [503, 'agent_runtime_daemon_service_admission_custody_unavailable', 'native_agent_privileged_effect_outcome_unknown', 'agent_runtime_daemon_service_admission_custody_unavailable'],
      [403, 'agent_runtime_daemon_service_forbidden', 'native_agent_privileged_effect_authority_unavailable', 'agent_runtime_daemon_service_forbidden'],
      [503, 'daemon_draining', 'native_agent_privileged_effect_authority_unavailable', 'daemon_draining'],
      [503, 'private-response-body', 'native_agent_privileged_effect_authority_unavailable', 'mcp_request_auth_unavailable'],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: false,
        error: { code, message: 'private-response-body' } }, { status })));
      const refused = await dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority,
        createRequest: token => ({ v: 1, context: { token, sessionId: 'session-1' },
          operation: { kind: 'mcp.request_auth.open', requestId: 'own-oauth', serverId: 'own-oauth',
            resource: 'https://private-resource.example.test/mcp', materializationId: 'own-oauth' } }) });
      expect(refused).toMatchObject({ ok: false, error: { code: effectCode,
        cause: { code: diagnosticCode, stage: 'dispatch' } } });
      expect(JSON.stringify(refused)).not.toContain('private-response-body');
      expect(JSON.stringify(refused)).not.toContain('private-resource');
    }

    // The effectful Plugin Services client owner consumes the same closed
    // distinction: a settled custody 503 is outcome unknown (never replayed),
    // not a safe pre-service miss.
    vi.stubGlobal('fetch', vi.fn(async () => custody503()));
    await expect(dispatchCurrentRunnerDaemonPluginService({
      authority,
      timeoutMs: null,
      operation: {
        kind: 'plugin_storage.set_v1',
        requestId: 'request-custody-503',
        invocationId: 'invocation-1',
        scope: 'daemonSession',
        key: 'key',
        value: { t: 'string', value: 'value' },
      },
    })).rejects.toMatchObject({
      kind: 'outcome_unknown_after_dispatch',
      retryable: false,
    });
  });
});

let requestSequence = 0;
function randomRequestId(): string {
  requestSequence += 1;
  return `request-${requestSequence}`;
}
