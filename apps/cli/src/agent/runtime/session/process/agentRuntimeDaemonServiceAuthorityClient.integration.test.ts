import { createSessionLiveWorkProducer } from '@/daemon/lifecycle/sessionLiveWorkProducer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { ChildProcess } from 'node:child_process';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { ProviderBoundModelRefSchema } from '@happier-dev/protocol';
import { createAgentRuntimeDaemonServiceAuthorityFixture as createTestAuthority } from './agentRuntimeDaemonServiceAuthority.testkit';

import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { configuration } from '@/configuration';
import { writeJsonAtomicSync } from '@/utils/fs/writeJsonAtomicSync';
import { TeamCredentialDirectMaterialOperationError } from '@happier-dev/protocol/teams/credentials/directMaterialOpenerV1';
import {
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

const sessionChanges = createSessionLiveWorkProducer({
  readSessions: () => [],
  readActivity: async () => ({ session: 'unknown', input: 'unknown' }),
});

const roots: string[] = [];
const processIdentityMock = vi.hoisted(() => vi.fn());
const runnerIdentityMock = vi.hoisted(() => vi.fn());

vi.mock('@/daemon/processIdentity', () => ({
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
    expect(fetchMock).toHaveBeenCalledTimes(3);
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

  it('holds retained prompt preparation across the daemon attachment gap', async () => {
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
    const startDaemon = async () => {
      const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        requests.push(JSON.parse(Buffer.concat(chunks).toString()));
        response.writeHead(200, { 'content-type': 'application/json' });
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
    const incumbent = await startDaemon();
    const replacement = await startDaemon();
    const lifetime = new AbortController();
    const daemonStateFile = join(happyHomeDir, 'daemon.state.json');
    const previousDaemonStateFile = configuration.daemonStateFile;
    Object.assign(configuration, { daemonStateFile });
    const publishReadyDaemon = (httpPort: number) => writeJsonAtomicSync(daemonStateFile, {
      pid: process.pid, httpPort, startedAt: Date.now(), startedWithCliVersion: 'fixture',
    });
    const prepare = (requestId: string) => resolveCurrentAgentRuntimeDaemonTurnContributions({
      authority, requestId, signal: lifetime.signal,
      request: { kind: 'transformAgentContext', payload: { input: 'prompt' } },
    });
    try {
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: incumbent.port, capability: 'A'.repeat(43) });
      publishReadyDaemon(incumbent.port);
      const prepared = { kind: 'transformAgentContext', payload: { input: 'prepared' } };
      await expect(prepare('before-replacement')).resolves.toEqual(prepared);
      await incumbent.close();

      const pending = prepare('during-replacement');
      const settled = vi.fn();
      void pending.then(settled, settled);
      // Give the old loopback connection time to refuse while attachment is held.
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(settled).not.toHaveBeenCalled();
      expect(requests).toHaveLength(1);

      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: replacement.port, capability: 'B'.repeat(43) });
      expect(requests).toHaveLength(1);
      publishReadyDaemon(replacement.port);
      await expect(pending).resolves.toEqual(prepared);
      expect(requests).toEqual([
        expect.objectContaining({ operation: expect.objectContaining({ requestId: 'before-replacement' }) }),
        expect.objectContaining({ operation: expect.objectContaining({ requestId: 'during-replacement' }) }),
      ]);

      await replacement.close();
      const cancelled = prepare('runner-exits-during-replacement');
      const cancelledAssertion = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      await new Promise(resolve => setTimeout(resolve, 100));
      lifetime.abort();
      await cancelledAssertion;
      expect(requests).toHaveLength(2);
    } finally {
      lifetime.abort();
      Object.assign(configuration, { daemonStateFile: previousDaemonStateFile });
      await incumbent.close();
      await replacement.close();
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
