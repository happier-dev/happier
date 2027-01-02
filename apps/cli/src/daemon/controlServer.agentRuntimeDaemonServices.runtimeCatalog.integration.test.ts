import { describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { configuration } from '@/configuration';
import { PluginError } from '@happier-dev/plugin-sdk';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ACCOUNT_KEY_NOT_HERE, assertAccountContentKeysAvailable } from '@/api/encryption/resourceDataKey';
import { logger } from '@/ui/logger';
import {
  AGENT_RUNTIME_DAEMON_SERVICES_PATH,
  AgentRuntimeDaemonServiceRequestV1Schema,
  AgentRuntimeDaemonServiceResponseV1Schema,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import {
  createAgentSessionRunnerFactoryBinding,
} from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { RunnerAgentDaemonFacetOperationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonFacetProtocol';
import { createRunnerAgentDaemonFacets } from '@/agent/runtime/session/process/runnerAgentDaemonFacets';
import { createExternalSessionHostOperationOwner } from '@/session/external/hostOperationOwner';
import { createRunnerAgentDaemonFacetService } from './agentRuntime/runnerAgentDaemonFacetService';
import { createDaemonControlApp, type AgentRuntimeDaemonServiceRoutes } from './controlServer';
import {
  createAgentRuntimeDaemonServiceAuthorityPath,
  hashAgentRuntimeSessionBridgeToken,
  publishAgentRuntimeDaemonServiceAuthority,
  removeAgentRuntimeDaemonServiceAuthorityIfOwned,
} from './agentRuntime/sessionBridgeAuthorization';
import type { TrackedSession } from './types';
import { clearTrackedRunnerAgentDaemonServiceAdmission } from './agentRuntime/clearTrackedRunnerAgentDaemonServiceAdmission';
import { createDaemonAdmissionDrain } from './lifecycle/admissionDrain';
import { MachineCarrierError } from './peer/iroh/machineCarrier';
import { buildSystemdScopedHappyCliLaunchSpec } from './platform/linux/linuxProcessLaunchScope';
import { adoptTrackedSessionRunnerIdentity } from './sessions/sessionReportCorrelation';
import { readProcessIdentityByPid } from './processIdentity';
import { hashProcessCommand } from './sessionRegistry';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { authorizeSessionModelTransitionProviderTargetWithLease } from '@/providers/sessions/authorizeSessionModelTransitionTarget';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { openSessionTeamCredentialProviderBinding } from '@/providers/broker/sessionTeamCredentialProviderBinding';
import { encodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { dispatchCurrentRunnerDaemonPluginService, openCurrentRunnerTeamCredentialProviderBinding, resolveCurrentAgentRuntimeDaemonTurnContributions } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { readSessionPreparationFailureDiagnostic } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import { registerManagedActivityRpcHandlers } from '@/api/machine/rpcHandlers.managedActivity';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import * as persistence from '@/persistence';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { createManagedActivityInventory } from './lifecycle/managedActivity';
import { createSessionLiveWorkProducer } from './lifecycle/sessionLiveWorkProducer';
import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import { createDeferred } from '@/testkit/async/deferred';
import { authorizeRunnerAgentTurnAdmission } from './agentRuntime/runnerAgentTurnAdmission';
import { writeSessionMarker, updateSessionMarkerActiveTurn, readSessionMarker, removeSessionMarker } from './sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { writeJsonAtomicSync } from '@/utils/fs/writeJsonAtomicSync';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    // The launch case is a daemon outside the worker's managed jobs slice.
    readFile: (...args: Parameters<typeof actual.readFile>) => args[0] === '/proc/self/cgroup'
      ? Promise.resolve('0::/\n')
      : actual.readFile(...args),
  };
});

type RecordAdmission = NonNullable<
  Parameters<typeof createDaemonControlApp>[0][
    'recordAgentRuntimeDaemonServiceAdmission'
  ]
>;
type RecordedAdmission = Parameters<RecordAdmission>[1];

const capabilityA = 'A'.repeat(43);
const capabilityB = 'B'.repeat(43);

function createRetainedAgent() {
  return createAgentSessionRunnerFactoryBinding({
    v: 1,
    pluginId: 'acme.plugin',
    pluginVersion: '1.2.3',
    agentId: 'acme-agent',
    localAgentId: 'acme-agent',
    sourceCustody: {
      kind: 'managed',
      immutableGenerationId: `sha256:${'1'.repeat(64)}`,
      installSource: 'npm',
    },
    locator: {
      module: './runtime.mjs',
      export: 'createRuntime',
      runtimeApiVersion: 1,
    },
    normalizedModulePath: '/immutable/acme/runtime.mjs',
    loadMode: 'immutable-js',
  });
}

describe('daemon control server: runner-scoped Agent runtime services', () => {
  it.each([
    'daemon shutdown', 'early control publication after native completion',
    'early control publication during the native turn',
    'late follow installation after native completion',
    'late follow installation during the native turn',
    'late follow installation interrupted by shutdown', 'Session end', 'owner dispose',
  ] as const)(
    'follows a retained transcript through %s',
    async ending => {
      const sessionId = `session-follow-${randomUUID()}`;
      const root = await mkdtemp(join(tmpdir(), 'happier-replacement-follow-'));
      const place = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing };
      const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath(place);
      const retainedAgent = createRetainedAgent();
      const runner = { pid: 2243, processStartTimeMs: 1_717_171_717_700,
        processCommandHash: 'b'.repeat(64), snapshotIdentity: 'snapshot:replacement-follow' };
      const trackingKey = legacyPidSessionTrackingKey(runner.pid);
      const previousStateFile = configuration.daemonStateFile;
      const daemonStateFile = join(root, 'daemon.state.json');
      Object.assign(configuration, { daemonStateFile });

      // The external provider owns this transcript independently of the daemon.
      const transcript = ['before-shutdown'];
      const opens: Array<{ daemon: string; cursor: string | undefined }> = [];
      const publishControl = (httpPort: number, machineControlReady: boolean) => {
        writeJsonAtomicSync(daemonStateFile, {
          pid: process.pid, httpPort, startedAt: Date.now(), startedWithCliVersion: 'fixture', machineControlReady,
        });
      };
      const followOpenOutcomes: unknown[] = [];
      const startDaemon = async (daemon: string, capability: string, earlyControl = false, lateFollow = false) => {
        const acknowledged = createDeferred<void>();
        const pollReturned = createDeferred<number>();
        const openReturned = createDeferred<number>();
        const followClosed = createDeferred<void>();
        const controls = createDeferred<{ replay(): Promise<void>; end(): Promise<void> }>();
        let replayStarted = false;
        const owner = createExternalSessionHostOperationOwner();
        const installFollow = async () => await owner.install({
          followOperation: {
            async execute({ options, listener }) {
              const cursor = options.cursor ?? '0';
              let index = Number(cursor);
              controls.resolve({
                async replay() {
                  for (; index < transcript.length; index += 1) {
                    const id = transcript[index]!;
                    await listener({
                      kind: 'data',
                      items: [{ id, kind: 'agent', data: {
                        role: 'agent', content: { type: 'codex', data: { type: 'message', message: id } },
                      } }],
                      fromCursor: String(index),
                      nextCursor: String(index + 1),
                    });
                  }
                  acknowledged.resolve();
                },
                async end() {
                  await listener({ kind: 'terminated', reason: 'disposed', cursor: String(transcript.length) });
                },
              });
              return { status: 'following', startingCursor: cursor, subscription: { dispose: async () => {} } };
            },
          },
        });
        if (!lateFollow) await installFollow();
        const admissionDrain = createDaemonAdmissionDrain();
        const service = createRunnerAgentDaemonFacetService({
          externalSessionHostOperationOwner: owner, machineId: 'machine',
          authorizeCurrent: async () => true, authorizeActiveTurn: async () => false,
          snapshotVoiceAuthority: async () => ({ agentSourceCustody: retainedAgent.sourceCustody, providers: [] }),
          waitVoiceAuthorityRetired: async () => {},
        });
        const children: TrackedSession[] = [];
        const app = createDaemonControlApp({
          getChildren: () => children, machineId: 'machine', admissionDrain, controlToken: 'control-token',
          stopSession: async () => ({ status: 'not_found' }),
          spawnSession: async () => ({ type: 'success', sessionId }),
          requestShutdown() {}, onHappySessionWebhook() {},
          agentRuntimeDaemonServices: {
            dispatch: async (request, subject) => {
              const operation = RunnerAgentDaemonFacetOperationV1Schema.parse(request.operation);
              if (operation.kind === 'external_session.follow.open') opens.push({ daemon, cursor: operation.cursor });
              const result = service.dispatch({ ...subject, operation });
              if (operation.kind === 'external_session.follow.next' && !replayStarted) {
                replayStarted = true;
                void controls.promise.then(control => control.replay()).catch(error => acknowledged.reject(error));
              }
              const reply = await result;
              if (daemon === 'successor' && reply.kind === 'external_session.follow.open') {
                followOpenOutcomes.push(reply.result);
              }
              return { ok: true, result: reply };
            },
          },
        });
        app.addHook('onResponse', async (request, reply) => {
          const parsed = AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request.body);
          if (!parsed.success) return;
          const operation = parsed.data.operation;
          if (operation.kind === 'external_session.follow.open') openReturned.resolve(reply.statusCode);
          if (operation.kind === 'external_session.follow.next' && operation.acknowledgeEventId) {
            pollReturned.resolve(reply.statusCode);
          }
          if (operation.kind === 'external_session.follow.close' && reply.statusCode === 200) followClosed.resolve();
        });
        const httpPort = Number(new URL(await app.listen({ port: 0, host: '127.0.0.1' })).port);
        let authority: Awaited<ReturnType<typeof publishAgentRuntimeDaemonServiceAuthority>> | undefined;
        const attach = async () => {
          authority = await publishAgentRuntimeDaemonServiceAuthority({
            ...place, path: authorityPath, sessionId, runner, retainedAgent, httpPort, capability,
            readPluginHardRevocationRevision: async () => 0,
          });
          children.push({
            trackingKey, startedBy: 'daemon', pid: runner.pid, sessionRunnerPid: runner.pid, happySessionId: sessionId,
            processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
            agentRuntimeDaemonServiceAuthorityFilePath: authorityPath,
            agentRuntimeDaemonServiceCapabilityHash: authority.capabilityDigest,
            runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
            runnerAgentInvocationContext: { cwd: '/workspace', environment: {}, providerBindingActive: false },
          });
          publishControl(httpPort, !earlyControl);
        };
        if (earlyControl) publishControl(httpPort, false);
        else await attach();
        return { app, admissionDrain, service, owner, get authority() { return authority; }, attach, installFollow,
          controls, acknowledged, pollReturned, openReturned, followClosed };
      };
      await writeSessionMarker({
        trackingKey, pid: runner.pid, happySessionId: sessionId, startedBy: 'daemon', cwd: '/workspace',
      });
      const incumbent = await startDaemon('incumbent', capabilityA);
      let successor: Awaited<ReturnType<typeof startDaemon>> | undefined;
      const facets = await createRunnerAgentDaemonFacets({
        authority: { ...place, path: authorityPath, sessionId, runner, retainedAgent },
      });
      try {
        const observed: string[] = [];
        const follow = await facets.externalSessionHostOperations.bindSession(sessionId).executeFollow({
          ref: { agentId: retainedAgent.agentId, sourceId: 'default', remoteSessionId: 'native-session' },
          source: { kind: 'syntheticSource', value: 'test' },
          options: { cursor: '0' },
          listener: async event => {
            if (event.kind === 'data') observed.push(...event.items.map(item => item.id));
            if (event.kind === 'terminated') observed.push(event.reason);
          },
        });
        if (follow.status !== 'following') throw new Error(`Follow unavailable: ${follow.code}`);
        // The incumbent has acknowledged the first answer and is waiting for the next row.
        await incumbent.acknowledged.promise;
        expect(observed).toEqual(['before-shutdown']);

        if (ending !== 'Session end' && ending !== 'owner dispose') {
          const earlyControl = ending.startsWith('early control publication');
          const lateFollow = ending.startsWith('late follow installation');
          const nativeTurnStillRunning = ending.endsWith('during the native turn');
          incumbent.admissionDrain.beginShutdown();
          await incumbent.service.dispose();
          const gracefulReply = await incumbent.pollReturned.promise;
          await incumbent.app.close();
          if (!nativeTurnStillRunning) transcript.push('during-shutdown');
          expect(opens).toEqual([{ daemon: 'incumbent', cursor: '0' }]);
          successor = await startDaemon('successor', capabilityB, earlyControl, lateFollow);
          if (earlyControl) {
            // Keep the new control publication visible before retained Session custody is installed.
            await new Promise(resolve => setTimeout(resolve, 150));
            expect(observed).toEqual(['before-shutdown']);
            expect(opens).toEqual([{ daemon: 'incumbent', cursor: '0' }]);
            await successor.attach();
          }
          if (lateFollow) {
            // The new port and retained runner authority are already published.
            // Machine bootstrap has yet to install its External Session operations.
            await vi.waitFor(() => expect(opens).toContainEqual({ daemon: 'successor', cursor: '1' }));
            if (ending === 'late follow installation interrupted by shutdown') {
              successor.admissionDrain.beginShutdown();
              expect(await successor.openReturned.promise).toBe(503);
              expect(observed).toEqual(['before-shutdown']);
              return;
            }
            if (nativeTurnStillRunning) transcript.push('during-shutdown');
            await successor.installFollow();
            await vi.waitFor(() => expect(observed, JSON.stringify(followOpenOutcomes))
              .toEqual(['before-shutdown', 'during-shutdown']));
          }
          await successor.acknowledged.promise;
          if (nativeTurnStillRunning && !lateFollow) {
            transcript.push('during-shutdown');
            await (await successor.controls.promise).replay();
          }
          await vi.waitFor(() => expect(observed).toEqual(['before-shutdown', 'during-shutdown']));
          expect(opens).toEqual([{ daemon: 'incumbent', cursor: '0' }, { daemon: 'successor', cursor: '1' }]);
          expect(gracefulReply).toBe(503);
        } else {
          if (ending === 'Session end') {
            await (await incumbent.controls.promise).end().catch(error => {
              // The runner's acknowledgement disposes the provider subscription.
              expect(error).toMatchObject({ message: 'plugin_operation_aborted' });
            });
          } else {
            await follow.subscription.dispose();
          }
          await incumbent.followClosed.promise;
          expect(opens).toEqual([{ daemon: 'incumbent', cursor: '0' }]);
          expect(observed).toEqual(ending === 'Session end' ? ['before-shutdown', 'disposed'] : ['before-shutdown']);
        }
      } finally {
        try {
          await facets.dispose();
        } finally {
          await Promise.all([
            incumbent.app.close(), successor?.app.close(), incumbent.service.dispose(), successor?.service.dispose(),
            incumbent.owner.retire(), successor?.owner.retire(),
          ]);
          Object.assign(configuration, { daemonStateFile: previousStateFile });
          await removeSessionMarker(trackingKey);
          await removeAgentRuntimeDaemonServiceAuthorityIfOwned({
            ...place, path: authorityPath, capabilityDigest: (successor?.authority ?? incumbent.authority)!.capabilityDigest,
          });
          await rm(root, { force: true, recursive: true });
        }
      }
    },
  );

  // The runner authority is read once at admission; later currentness checks read tracked state.
  // A disconnect is retired at each remaining asynchronous phase.
  it.each(['drain wait', 'dispatch', 'admission record'] as const)(
    'retires a disconnected first-turn request during its %s', async (phase) => {
    const sessionId = 'session-disconnected-first-turn';
    const retainedAgent = createRetainedAgent();
    const runner = { pid: 2242, processStartTimeMs: 1_717_171_717_700,
      processCommandHash: 'b'.repeat(64), snapshotIdentity: 'snapshot:disconnected-first-turn' };
    const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing });
    const authority = await publishAgentRuntimeDaemonServiceAuthority({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      path: authorityPath, sessionId, runner, retainedAgent, httpPort: 46_008,
      capability: capabilityA, readPluginHardRevocationRevision: async () => 0 });
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', pid: runner.pid, sessionRunnerPid: runner.pid,
      happySessionId: sessionId, processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
      agentRuntimeDaemonServiceAuthorityFilePath: authorityPath, agentRuntimeDaemonServiceCapabilityHash: authority.capabilityDigest,
      runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
      runnerAgentInvocationContext: { cwd: '/workspace', environment: {}, providerBindingActive: false } };
    await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(runner.pid), pid: runner.pid, happySessionId: sessionId, startedBy: 'daemon', cwd: '/workspace' });
    const admissionDrain = createDaemonAdmissionDrain();
    const beforeDispatch = phase === 'drain wait';
    const releaseDrain = beforeDispatch ? admissionDrain.beginTemporaryDrain() : () => {};
    const authorityEntered = createDeferred<void>();
    const authorityReply = createDeferred<number>();
    const responseClosed = createDeferred<void>();
    const handlerSettled = createDeferred<void>();
    let settled = false;
    let activeWaiters = 0;
    const subscribe = admissionDrain.subscribe;
    const subscription = vi.spyOn(admissionDrain, 'subscribe').mockImplementation(listener => {
      activeWaiters++;
      const release = subscribe(listener);
      return () => { activeWaiters--; release(); };
    });
    // The drain, the service dispatch and the marker write are the asynchronous boundaries held
    // open here. Authority parsing, HTTP cancellation, turn decision and durable marker remain real.
    const dispatches: string[] = [];
    const hold = async () => { authorityEntered.resolve(); await authorityReply.promise; };
    const app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'guest', admissionDrain,
      stopSession: async () => ({ status: 'not_found' as const }), spawnSession: async () => ({ type: 'success' as const, sessionId }),
      requestShutdown() {}, onHappySessionWebhook() {}, controlToken: 'control-token',
      agentRuntimeDaemonServices: { dispatch: async (request, subject) => {
        dispatches.push(request.operation.kind);
        if (request.operation.kind !== 'turn.admission.authorize') throw new Error('Unexpected operation');
        const admitted = await authorizeRunnerAgentTurnAdmission({ retainedAgent: subject.retainedAgent, witness: request.operation.witness });
        if (phase === 'dispatch') await hold();
        return admitted;
      } }, recordAgentRuntimeDaemonServiceAdmission: async (session, admission) => {
        const recorded = await updateSessionMarkerActiveTurn({
          trackingKey: session.trackingKey, sessionId, activeTurnId: admission.turnId,
          agentRuntimeDaemonServiceActiveAdmission: admission });
        if (phase === 'admission record') await hold();
        return recorded;
      }, clearAgentRuntimeDaemonServiceAdmission: (session, admission) => updateSessionMarkerActiveTurn({
        trackingKey: session.trackingKey, sessionId, activeTurnId: session.activeTurnId ?? null,
        expectedAgentRuntimeDaemonServiceActiveAdmission: admission }) });
    app.addHook('onRequest', async (_request, reply) => {
      reply.raw.once('close', () => responseClosed.resolve());
    });
    app.addHook('onError', async () => { settled = true; handlerSettled.resolve(); });
    app.addHook('onSend', async () => { settled = true; handlerSettled.resolve(); });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const client = httpRequest(new URL(AGENT_RUNTIME_DAEMON_SERVICES_PATH, address), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-happier-daemon-token': capabilityA },
    });
    client.on('error', () => {}); // Expected native socket retirement after destroy.
    try {
      client.end(JSON.stringify({ v: 1, context: { token: capabilityA, sessionId },
        operation: { kind: 'turn.admission.authorize', requestId: 'disconnected-first-turn',
          witness: { turnId: 'turn-disconnected', inputId: 'input-disconnected', userMessageSeq: 1, userMessageSeqs: [1] } } }));
      if (phase === 'drain wait') {
        await vi.waitFor(() => expect(activeWaiters).toBe(1));
        authorityEntered.resolve();
      }
      await authorityEntered.promise;
      client.destroy();
      await responseClosed.promise;
      authorityReply.resolve(0);
      // Distinguish a retired handler from an abandoned waiter or stale effect.
      await vi.waitFor(() => expect(settled || activeWaiters > 0 || (beforeDispatch && dispatches.length > 0)).toBe(true));
      expect(activeWaiters).toBe(0);
      expect(dispatches).toEqual(beforeDispatch ? [] : ['turn.admission.authorize']);
      releaseDrain();
      await handlerSettled.promise;
      expect(dispatches).toEqual(beforeDispatch ? [] : ['turn.admission.authorize']);
      expect((await readSessionMarker(legacyPidSessionTrackingKey(runner.pid)))?.agentRuntimeDaemonServiceActiveAdmission).toBeUndefined();
      expect(tracked.activeTurnId).toBeUndefined();
    } finally {
      authorityReply.resolve(0); client.destroy(); admissionDrain.beginShutdown();
      await app.close(); subscription.mockRestore();
      await removeSessionMarker(legacyPidSessionTrackingKey(runner.pid));
      await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing, path: authorityPath, capabilityDigest: authority.capabilityDigest });
    }
  });
  it.each(['busy', 'unknown', 'temporary', 'handoff', 'shutdown', 'retired'] as const)(
    'retains an opened Session first turn across a managed activity probe: %s', async (outcome) => {
    const sessionId = 'session-managed-probe-first-turn';
    const retainedAgent = createRetainedAgent();
    const runner = { pid: 2241, processStartTimeMs: 1_717_171_717_600,
      processCommandHash: 'a'.repeat(64), snapshotIdentity: 'snapshot:managed-probe' };
    const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing });
    const authority = await publishAgentRuntimeDaemonServiceAuthority({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      path: authorityPath, sessionId, runner, retainedAgent, httpPort: 46_005,
      capability: capabilityA, readPluginHardRevocationRevision: async () => 0 });
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', pid: runner.pid, sessionRunnerPid: runner.pid,
      happySessionId: sessionId, processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
      agentRuntimeDaemonServiceAuthorityFilePath: authorityPath, agentRuntimeDaemonServiceCapabilityHash: authority.capabilityDigest,
      runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
      runnerAgentInvocationContext: { cwd: '/workspace', environment: {}, providerBindingActive: false } };
    await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(runner.pid), pid: runner.pid, happySessionId: sessionId, startedBy: 'daemon', cwd: '/workspace' });
    let handoffQuiescing = false;
    const admissionDrain = createDaemonAdmissionDrain({ isPluginHandoffQuiescing: () => handoffQuiescing });
    const activityEntered = createDeferred<void>();
    const activityReply = createDeferred<SessionInputLiveWork>();
    // The Session RPC is the transport boundary. The probe, inventory, drain,
    // control ingress, turn decision and durable marker consumer remain real.
    const sessions = createSessionLiveWorkProducer({ readSessions: () => [tracked],
      readActivity: async () => { activityEntered.resolve(); return await activityReply.promise; } });
    const activity = createManagedActivityInventory({ producers: [sessions] });
    const handlers = new Map<string, RpcHandler<unknown, unknown>>();
    registerManagedActivityRpcHandlers({ activity, admissionDrain,
      rpcHandlerManager: { registerHandler<TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) {
        handlers.set(method, (raw, context) => handler(raw as TRequest, context));
      } } });
    const context: RpcHandlerContext = { signal: new AbortController().signal,
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'guest',
        installationId: 'guest-installation', role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true };
    const app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'guest', admissionDrain,
      stopSession: async () => ({ status: 'not_found' as const }), spawnSession: async () => ({ type: 'success' as const, sessionId }),
      requestShutdown() {}, onHappySessionWebhook() {}, controlToken: 'control-token',
      agentRuntimeDaemonServices: { dispatch: async (request, subject) => {
        if (request.operation.kind !== 'turn.admission.authorize') throw new Error('Unexpected operation');
        return await authorizeRunnerAgentTurnAdmission({ retainedAgent: subject.retainedAgent, witness: request.operation.witness });
      } }, recordAgentRuntimeDaemonServiceAdmission: (session, admission) => updateSessionMarkerActiveTurn({
        trackingKey: session.trackingKey, sessionId, activeTurnId: admission.turnId,
        agentRuntimeDaemonServiceActiveAdmission: admission }) });
    const waitSubscriptions = vi.spyOn(admissionDrain, 'subscribe');
    try {
      const independentlyQuiescing = outcome === 'temporary' || outcome === 'handoff';
      const method = independentlyQuiescing ? MANAGED_ACTIVITY_READ_RPC_METHOD : MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD;
      const probe = handlers.get(method)!({ homeId: 'home', managedId: 'managed', expectedRevision: 1,
        controller: { machineId: 'controller', installationId: 'controller-installation' },
        ...(independentlyQuiescing ? {} : { action: 'begin' }) }, context);
      await activityEntered.promise;
      const releaseDrain = outcome === 'temporary' ? admissionDrain.beginTemporaryDrain() : () => {};
      if (outcome === 'handoff') { handoffQuiescing = true; admissionDrain.notifyPluginHandoffChanged(); }
      expect(admissionDrain.isQuiescing()).toBe(true);
      let completed = false;
      const firstTurn = app.inject({ method: 'POST', url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: { 'x-happier-daemon-token': capabilityA }, payload: { v: 1, context: { token: capabilityA, sessionId },
          operation: { kind: 'turn.admission.authorize', requestId: 'first-turn',
            witness: { turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1] } } } })
        .then(response => { completed = true; return response; });
      // Observe entry into the real event wait (or the old premature response),
      // without a sleep that could pass before authority-file IO completes.
      await vi.waitFor(() => expect(waitSubscriptions.mock.calls.length > 0 || completed).toBe(true));
      expect(completed).toBe(false);
      if (outcome === 'shutdown') admissionDrain.beginShutdown();
      if (outcome === 'retired') delete tracked.agentRuntimeDaemonServiceCapabilityHash;
      activityReply.resolve(outcome === 'unknown' ? { session: 'unknown', input: 'unknown' }
        : { session: 'settled', input: 'active', agents: 'settled', attention: 'settled' });
      // A daemon that is shutting down for good answers with its own refusal.
      expect(await probe).toMatchObject({ kind: outcome === 'shutdown' ? 'refused' : outcome === 'unknown' ? 'unknown' : 'busy' });
      if (outcome === 'temporary' || outcome === 'handoff') {
        expect(admissionDrain.isQuiescing()).toBe(true);
        expect(completed).toBe(false);
        if (outcome === 'temporary') releaseDrain();
        else { handoffQuiescing = false; admissionDrain.notifyPluginHandoffChanged(); }
      }
      const response = await firstTurn;
      if (outcome === 'shutdown' || outcome === 'retired') {
        expect(response.statusCode, response.body).toBe(outcome === 'shutdown' ? 503 : 403);
        expect(response.json()).toMatchObject(outcome === 'shutdown'
          ? { ok: false, errorCode: 'daemon_shutting_down' }
          : { ok: false, error: { code: 'agent_runtime_daemon_service_forbidden' } });
        expect((await readSessionMarker(legacyPidSessionTrackingKey(runner.pid)))?.agentRuntimeDaemonServiceActiveAdmission).toBeUndefined();
        return;
      }
      expect(response.statusCode, response.body).toBe(200);
      expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(response.json())).toMatchObject({
        ok: true, result: { kind: 'turn.admission', status: 'admitted', witness: { turnId: 'turn-1' } } });
      expect(await readSessionMarker(legacyPidSessionTrackingKey(runner.pid))).toMatchObject({
        agentRuntimeDaemonServiceActiveAdmission: { turnId: 'turn-1', inputId: 'input-1' } });
      expect(tracked.activeTurnId).toBe('turn-1');
    } finally {
      activityReply.resolve({ session: 'unknown', input: 'unknown' });
      admissionDrain.beginShutdown();
      waitSubscriptions.mockRestore();
      await app.close(); activity.dispose();
      await removeSessionMarker(legacyPidSessionTrackingKey(runner.pid));
      await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing, path: authorityPath, capabilityDigest: authority.capabilityDigest });
    }
  });
  it.each(['team_credential_provider_selection_not_current', 'resource_unavailable', 'broker_unavailable', 'grant_unknown_key'] as const)(
    'preserves a real Team selection refusal (%s) from the broker producer through the runner client', async code => {
    const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
    const sessionId = 'session-team-selection-refusal';
    const retainedAgent = createRetainedAgent();
    const runner = { pid: 2240, processStartTimeMs: 1_717_171_717_500,
      processCommandHash: 'f'.repeat(64), snapshotIdentity: 'snapshot:team-selection-refusal' };
    const path = await createAgentRuntimeDaemonServiceAuthorityPath({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing });
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', pid: runner.pid, sessionRunnerPid: runner.pid, happySessionId: sessionId,
      processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
      runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
      runnerAgentInvocationContext: { cwd: '/workspace', environment: {}, providerBindingActive: true },
    };
    const operation = { kind: 'provider_broker.binding.open', resourceId: 'resource-1',
      expectedResourceRevision: 2, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5.5' } as const;
    const app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'machine-1',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'control-token',
      // Real broker decision and HTTP route/client; only Home catalog/open network results are supplied.
      agentRuntimeDaemonServices: { dispatch: async () => {
        if (code === 'grant_unknown_key') {
          throw new MachineCarrierError(code, 'Provider broker authority was rejected.');
        }
        await openSessionTeamCredentialProviderBinding({ sessionId, machineId: 'machine-1', agentId: 'codex',
          agentTargetKey: operation.agentTargetKey, modelId: operation.modelId,
          binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: operation.resourceId,
            expectedResourceRevision: 2, teamId: 'team-1', deliveryMode: 'brokered' },
          lease, materializationBaseDir: configuration.happyHomeDir, signal: new AbortController().signal,
          readCatalog: async () => code === 'team_credential_provider_selection_not_current' ? [] : [{
            selection: { kind: 'team_credential_provider_model', resourceId: operation.resourceId, teamId: 'team-1',
              expectedResourceRevision: 2, deliveryMode: 'brokered', agentTargetKey: operation.agentTargetKey, modelId: operation.modelId },
            descriptor: { id: operation.modelId, name: 'Test model', capabilities: { toolRoundTrips: 'supported' } },
            availability: 'available', sourceRevision: 'source-2',
            application: { agentTargetKey: operation.agentTargetKey,
              implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
              endpointTemplateId: 'responses', protocol: 'openai-responses' },
            sourceFacts: ProviderModelBindingSourceV1Schema.parse({ endpoint: { id: 'responses', protocol: 'openai-responses',
              capabilities: { streaming: 'supported', toolRoundTrips: 'supported',
                statefulResponses: 'supported', reasoningControls: 'supported' } },
              compatibilityOverrides: [{ agentTargetKey: operation.agentTargetKey, protocol: 'openai-responses', status: 'verified',
                reason: 'Fixture contract', evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-21' } }] }),
          }],
          openBroker: async () => {
            if (code === 'team_credential_provider_selection_not_current') throw new Error('Absent selection must not open broker');
            return { ok: false, reasonCode: code };
          },
          openTunnel: async () => { throw new Error('Refused broker must not open tunnel'); },
        });
        throw new Error('Expected the absent Team model to refuse open');
      } },
    });
    let wireResponse: unknown;
    let wireStatus: number | undefined;
    app.addHook('onSend', async (_request, reply, payload) => {
      wireStatus = reply.statusCode;
      if (typeof payload === 'string') wireResponse = JSON.parse(payload);
      return payload;
    });
    let capabilityDigest: string | undefined;
    try {
      const url = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
      const authority = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
        path, sessionId, runner, retainedAgent };
      const published = await publishAgentRuntimeDaemonServiceAuthority({ ...authority,
        httpPort: Number(url.port), capability: capabilityA, readPluginHardRevocationRevision: async () => 0 });
      capabilityDigest = published.capabilityDigest;
      tracked.agentRuntimeDaemonServiceAuthorityFilePath = path;
      tracked.agentRuntimeDaemonServiceCapabilityHash = capabilityDigest;
      const refused = await openCurrentRunnerTeamCredentialProviderBinding({ authority, operation })
        .then(() => null, (error: unknown) => error);
      if (code === 'grant_unknown_key') {
        expect(wireStatus).toBe(403);
        expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(wireResponse)).toMatchObject({
          ok: false, error: { code },
        });
        expect(refused).toMatchObject({ code });
        return;
      }
      expect(wireStatus).toBe(200);
      expect(wireResponse).toEqual({ ok: false, error: { code, message: expect.any(String),
        failureCause: { phase: 'providers.team_credential.binding', errorClass: 'Error', errorCode: code, httpStatus: null },
      } });
      expect(wireResponse).not.toMatchObject({ error: { message: code } });
      expect(refused).toBeInstanceOf(Error);
      expect(refused).toMatchObject({ code, message: expect.any(String) });
      expect((refused as Error).message).not.toBe(code);
      expect(readSessionPreparationFailureDiagnostic(refused)).toEqual({
        originalCode: code, reason: 'unknown', contextSource: 'unknown',
        failureCause: { code, phase: 'authentication', failureReason: 'unknown', providerErrorCode: code,
          actionCause: { phase: 'providers.team_credential.binding', errorClass: 'Error', errorCode: code, httpStatus: null },
        },
      });
    } finally {
      await app.close();
      if (capabilityDigest) await removeAgentRuntimeDaemonServiceAuthorityIfOwned({
        happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing, path, capabilityDigest });
      await lease.release();
      await fixture.dispose();
    }
  });

  it.each(['missing', 'storage'] as const)('returns a real Provider authorization refusal through the strict model-transition service response (%s)', async source => {
    const managed = source === 'storage' ? await createManagedRunLaunchFixture({ remote: true, probeCatalog: true }) : null;
    const priorSnapshot = getActiveAccountSettingsSnapshot();
    const failureCause = { phase: 'provider.model_projection', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null } as const;
    const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
    const lease = managed?.lease ?? await acquireAuthoritativePluginRuntimeRegistryLease();
    const sessionId = 'session-provider-transition-refusal';
    const retainedAgent = createRetainedAgent();
    const runner = { pid: 2240, processStartTimeMs: 1_717_171_717_500,
      processCommandHash: 'f'.repeat(64), snapshotIdentity: 'snapshot:provider-transition' };
    const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing });
    const authority = await publishAgentRuntimeDaemonServiceAuthority({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      path: authorityPath, sessionId, runner, retainedAgent, httpPort: 46_007,
      capability: capabilityA, readPluginHardRevocationRevision: async () => 0 });
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', pid: runner.pid, sessionRunnerPid: runner.pid, happySessionId: sessionId,
      processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
      agentRuntimeDaemonServiceAuthorityFilePath: authorityPath,
      agentRuntimeDaemonServiceCapabilityHash: authority.capabilityDigest,
      runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
      runnerAgentInvocationContext: { cwd: '/workspace', environment: {}, providerBindingActive: true },
    };
    const selection = { agentTargetKey: managed?.agentTargetKey ?? 'agent:happier.agent.codex/codex',
      providerConnectionId: ProviderConnectionIdSchema.parse(managed ? 'run-gateway' : 'pc_missing'), modelId: managed ? 'model-a' : 'model' };
    if (managed) setActiveAccountSettingsSnapshot(managed.snapshot);
    const credentials = source === 'storage'
      ? vi.spyOn(persistence, 'readStoredCredentials').mockRejectedValue(Object.assign(new Error('private credential storage detail'),
          createProviderErrorV1('provider_endpoint_unavailable', { failureCause })))
      : null;
    const app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'machine-1',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'control-token',
      // Compose the production Provider producer, authority ingress and strict HTTP response.
      // No internal authorization, registry or error classifier is substituted.
      agentRuntimeDaemonServices: { dispatch: async () => {
        await authorizeSessionModelTransitionProviderTargetWithLease({
          sessionId, machineId: managed?.machineId ?? 'machine-1', agentId: managed?.agentId ?? 'codex', agentTargetKey: selection.agentTargetKey, lease,
          input: { selection, activeSelection: selection,
            ...(managed ? { managedPurposeBindingSnapshot: { v: 1 as const, bindings: [] } } : {}),
            activeSessionBindingMetadata: {
            v: 1, connectionId: selection.providerConnectionId, contributionKey: 'provider.test', connectionRevision: 1,
            model: { id: selection.modelId, name: selection.modelId }, protocol: 'openai-responses', materialization: 'engineConfig',
            compatibilityFingerprint: 'compatibility', bindingSecurityFingerprint: 'security',
            displaySnapshot: { providerName: 'Provider', connectionName: 'Provider', connectionRole: 'default', connectionDisplayNameMode: 'automatic' },
          } },
        });
        throw new Error('Expected the missing Account catalog to refuse authorization');
      } },
    });
    try {
      const response = await app.inject({ method: 'POST', url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: { 'x-happier-daemon-token': capabilityA }, payload: { v: 1,
          context: { token: capabilityA, sessionId },
          operation: { kind: 'model_transition.authorize', requestId: 'provider-refusal', selection } } });
      expect(response.statusCode).toBe(200);
      const result = AgentRuntimeDaemonServiceResponseV1Schema.parse(response.json());
      if (managed) {
        expect(credentials).toHaveBeenCalled();
        expect(result).toMatchObject({ ok: false, error: { failureCause } });
      }
      else expect(result).toEqual({ ok: false, error: { code: 'provider_connection_not_found', message: 'provider_connection_not_found' } });
    } finally {
      await app.close();
      await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing, path: authorityPath, capabilityDigest: authority.capabilityDigest });
      await lease.release();
      await fixture.dispose();
      credentials?.mockRestore();
      if (priorSnapshot) setActiveAccountSettingsSnapshot(priorSnapshot);
      else resetActiveAccountSettingsSnapshotForTests();
      await managed?.cleanup();
    }
  });

  it.skipIf(process.platform !== 'linux')('authorizes the witnessed child of a real launch without a user manager', async () => {
    const wrapperSource = `
      const { spawn } = require('node:child_process');
      const runner = spawn(process.execPath, ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'], { stdio: 'inherit' });
      process.once('SIGTERM', () => runner.kill('SIGTERM'));
      runner.once('exit', code => { process.exitCode = code ?? 1; });
    `;
    const launchSpec = { runtime: 'node' as const, filePath: process.execPath, args: ['-e', wrapperSource] };
    const scoped = await buildSystemdScopedHappyCliLaunchSpec({
      // systemd availability is an OS boundary; launch composition stays real.
      systemdUserResourceGovernorExecFile: async () => { throw new Error('No user manager'); },
      launchSpec,
    });
    expect(scoped).toBeNull();
    const spec = scoped ?? { ...launchSpec, env: undefined };
    const root = await mkdtemp(join(tmpdir(), 'happier-runner-auth-'));
    const child = spawn(spec.filePath, spec.args, { env: { ...process.env, ...spec.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    let app: ReturnType<typeof createDaemonControlApp> | undefined;
    let authority: Awaited<ReturnType<typeof publishAgentRuntimeDaemonServiceAuthority>> | undefined;
    let authorityPath: string | undefined;
    let runnerPid: number | undefined;
    try {
      const [line] = await Promise.race([once(lines, 'line'), closed.then(([code, signal]) => {
        throw new Error(`Launch exited before reporting its runner (exit=${String(code)}, signal=${String(signal)}): ${stderr.trim()}`);
      })]);
      runnerPid = Number(line);
      expect(runnerPid).not.toBe(child.pid);
      const wrapperFact = await readProcessIdentityByPid(child.pid!);
      const runnerFact = await readProcessIdentityByPid(runnerPid);
      if (typeof wrapperFact?.processStartTimeMs !== 'number' || typeof runnerFact?.processStartTimeMs !== 'number') {
        throw new Error('Expected live launch and runner process witnesses');
      }
      const wrapperIdentity = { pid: wrapperFact.pid, processStartTimeMs: wrapperFact.processStartTimeMs,
        processCommandHash: hashProcessCommand(wrapperFact.command) };
      const runnerIdentity = { pid: runnerFact.pid, processStartTimeMs: runnerFact.processStartTimeMs,
        processCommandHash: hashProcessCommand(runnerFact.command) };
      const sessionId = 'session-without-user-manager';
      const retainedAgent = createRetainedAgent();
      const tracked: TrackedSession = {
        trackingKey: legacyPidSessionTrackingKey(wrapperIdentity.pid), startedBy: 'daemon', pid: wrapperIdentity.pid, happySessionId: sessionId,
        processStartTimeMs: wrapperIdentity.processStartTimeMs,
        processCommandHash: wrapperIdentity.processCommandHash,
        runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
        runnerAgentInvocationContext: Object.freeze({ cwd: root, environment: Object.freeze({}), providerBindingActive: false }),
      };
      adoptTrackedSessionRunnerIdentity(tracked, runnerIdentity);
      authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({
        happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      });
      authority = await publishAgentRuntimeDaemonServiceAuthority({
        happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
        path: authorityPath, sessionId, runner: { pid: runnerIdentity.pid,
          processStartTimeMs: runnerIdentity.processStartTimeMs,
          processCommandHash: runnerIdentity.processCommandHash, snapshotIdentity: 'snapshot:unscoped-launch' },
        retainedAgent, httpPort: 46_006, capability: capabilityA, readPluginHardRevocationRevision: async () => 0,
      });
      tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
      tracked.agentRuntimeDaemonServiceCapabilityHash = authority.capabilityDigest;
      app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'machine-1',
        stopSession: async () => ({ status: 'not_found' as const }),
        spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
        requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'control-token' });
      const request = AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
        context: { token: capabilityA, sessionId },
        operation: { kind: 'turn_contributions.resolve', requestId: 'runner-auth-request', request: { kind: 'prompt' } },
      });
      const send = () => app!.inject({ method: 'POST', url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: { 'x-happier-daemon-token': capabilityA }, payload: request });
      // Reaching the unavailable service proves real ingress admission without
      // substituting an internal dispatcher or bypassing marker verification.
      const admitted = await send();
      expect(admitted.statusCode).toBe(501);
      expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(admitted.json())).toMatchObject({
        ok: false, error: { code: 'agent_runtime_daemon_service_unavailable' },
      });
      const witnessedRunner = tracked.runnerProcessIdentity;
      // Missing adoption and a witness wired to the launcher must both stay forbidden.
      for (const misbound of [undefined, wrapperIdentity]) {
        tracked.runnerProcessIdentity = misbound;
        const refused = await send();
        expect(refused.statusCode).toBe(403);
        expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(refused.json())).toMatchObject({
          ok: false, error: { code: 'agent_runtime_daemon_service_forbidden' },
        });
      }
      tracked.runnerProcessIdentity = witnessedRunner;
      expect((await send()).statusCode).toBe(501);
    } finally {
      lines.close();
      if (runnerPid && child.exitCode === null) process.kill(runnerPid, 'SIGTERM');
      else child.kill('SIGTERM');
      await closed;
      await app?.close();
      if (authority && authorityPath) await removeAgentRuntimeDaemonServiceAuthorityIfOwned({
        happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
        path: authorityPath, capabilityDigest: authority.capabilityDigest,
      });
      await rm(root, { recursive: true, force: true });
    }
  });

  it('authorizes the current runner past a retained predecessor and reports handoff draining separately from shutdown', async () => {
    const sessionId = 'session-drain-admission';
    const retainedAgent = createRetainedAgent();
    const runner = { pid: 2237, processStartTimeMs: 1_717_171_717_300,
      processCommandHash: 'd'.repeat(64), snapshotIdentity: 'snapshot:drain-admission' };
    const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing });
    const authority = await publishAgentRuntimeDaemonServiceAuthority({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      path: authorityPath, sessionId, runner, retainedAgent, httpPort: 46_004,
      capability: capabilityA, readPluginHardRevocationRevision: async () => 0 });
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', pid: runner.pid, sessionRunnerPid: runner.pid, happySessionId: sessionId,
      processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
      agentRuntimeDaemonServiceAuthorityFilePath: authorityPath,
      agentRuntimeDaemonServiceCapabilityHash: authority.capabilityDigest,
      runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
      runnerAgentInvocationContext: Object.freeze({ cwd: '/workspace', environment: Object.freeze({}), providerBindingActive: false }),
    };
    // Exit cleanup may retain the old generation after the same Session starts
    // its queued input in a successor. Its different capability is not a veto.
    const predecessor: TrackedSession = {
      ...tracked,
      trackingKey: legacyPidSessionTrackingKey(runner.pid - 1),
      pid: runner.pid - 1,
      sessionRunnerPid: runner.pid - 1,
      agentRuntimeDaemonServiceCapabilityHash: hashAgentRuntimeSessionBridgeToken(capabilityB),
    };
    let handoffQuiescing = false;
    const admissionDrain = createDaemonAdmissionDrain({ isPluginHandoffQuiescing: () => handoffQuiescing });
    const app = createDaemonControlApp({ getChildren: () => [predecessor, tracked], machineId: 'machine-1',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'control-token', admissionDrain });
    const send = (operation: unknown) => app.inject({ method: 'POST', url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
      headers: { 'x-happier-daemon-token': capabilityA }, payload: { v: 1,
        context: { token: capabilityA, sessionId }, operation } });
    const turn = { kind: 'turn.admission.authorize', requestId: 'turn-request',
      witness: { turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1] } };
    const managedProcess = { kind: 'managed_server.supervision.authorize', requestId: 'spawn-request',
      contributionId: 'acme-agent', serverId: 'native-server', executable: { kind: 'systemTool', id: 'native-cli' }, environmentKeys: [] };
    try {
      const staleResponse = await app.inject({ method: 'POST', url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: { 'x-happier-daemon-token': capabilityB }, payload: { v: 1,
          context: { token: capabilityB, sessionId }, operation: turn } });
      expect(staleResponse.statusCode).toBe(403);
      // No internal dispatcher is substituted. The real private authority gets
      // through ingress to the unavailable-service boundary when admission is open.
      for (const operation of [turn, managedProcess]) expect((await send(operation)).statusCode).toBe(501);
      handoffQuiescing = true;
      admissionDrain.notifyPluginHandoffChanged();
      const response = await send({ kind: 'managed_server.endpoint.release', requestId: 'release-request',
        pluginId: retainedAgent.pluginId, instanceId: 'accepted-instance', projectionToken: 'b'.repeat(64) });
      expect(response.statusCode).toBe(503);
      expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(response.json())).toMatchObject({
        ok: false, error: { code: 'daemon_draining' } });
      handoffQuiescing = false;
      admissionDrain.notifyPluginHandoffChanged();
      for (const operation of [turn, managedProcess]) expect((await send(operation)).statusCode).toBe(501);
      admissionDrain.beginShutdown();
      expect((await send(turn)).statusCode).toBe(503);
    } finally {
      await app.close();
      await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing, path: authorityPath, capabilityDigest: authority.capabilityDigest });
    }
  });

  it.each([
    { asks: 'a message', outcome: 'cancelled' }, { asks: 'a message', outcome: 'completed' },
    { asks: 'an Agent start', outcome: 'cancelled' }, { asks: 'an Agent start', outcome: 'completed' },
  ] as const)('prepares $asks once that arrives while the daemon is being replaced ($outcome)', async ({ asks, outcome }) => {
    const sessionId = `session-replacement-${asks === 'a message' ? 'message' : 'start'}-${outcome}`;
    const root = await mkdtemp(join(tmpdir(), 'happier-replacement-turn-'));
    const retainedAgent = createRetainedAgent();
    const runner = { pid: 2239, processStartTimeMs: 1_717_171_717_500,
      processCommandHash: 'f'.repeat(64), snapshotIdentity: 'snapshot:replacement-turn' };
    const place = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing };
    const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath(place);
    const previousStateFile = configuration.daemonStateFile;
    const daemonStateFile = join(root, 'daemon.state.json');
    Object.assign(configuration, { daemonStateFile });
    const prepared: string[] = [];
    let handoffQuiescing = false;
    const startDaemon = async (name: string, capability: string) => {
      const children: TrackedSession[] = [];
      const admissionDrain = createDaemonAdmissionDrain({ isPluginHandoffQuiescing: () => name === 'incumbent' && handoffQuiescing });
      const app = createDaemonControlApp({ getChildren: () => children, machineId: 'machine-1',
        stopSession: async () => ({ status: 'not_found' as const }),
        spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
        requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'control-token', admissionDrain,
        agentRuntimeDaemonServices: { dispatch: async ({ operation }) => {
          prepared.push(name);
          if (operation.kind === 'plugin_services.prepare_v1') return { ok: true, result: { kind: 'plugin_services.result_v1',
            requestId: operation.requestId, value: encodeRunnerDaemonPluginServiceWireValueV1({ input: name }) } };
          return { ok: true, result: { kind: 'turn_contributions', status: 'resolved',
            contributions: { kind: 'transformAgentContext', payload: { input: name } } } };
        } } });
      await app.listen({ port: 0, host: '127.0.0.1' });
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      const authority = await publishAgentRuntimeDaemonServiceAuthority({ ...place, path: authorityPath, sessionId, runner,
        retainedAgent, httpPort: address.port, capability, readPluginHardRevocationRevision: async () => 0 });
      children.push({ trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', pid: runner.pid, sessionRunnerPid: runner.pid,
        happySessionId: sessionId, processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
        agentRuntimeDaemonServiceAuthorityFilePath: authorityPath, agentRuntimeDaemonServiceCapabilityHash: authority.capabilityDigest,
        runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
        runnerAgentInvocationContext: Object.freeze({ cwd: '/workspace', environment: Object.freeze({}), providerBindingActive: false }) });
      writeJsonAtomicSync(daemonStateFile, { pid: process.pid, httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'fixture' });
      return { app, admissionDrain, capabilityDigest: authority.capabilityDigest };
    };
    const lifetime = new AbortController();
    const incumbent = await startDaemon('incumbent', capabilityA);
    let successor: Awaited<ReturnType<typeof startDaemon>> | undefined;
    try {
      handoffQuiescing = true;
      incumbent.admissionDrain.notifyPluginHandoffChanged();
      const authority = { ...place, path: authorityPath, sessionId, runner, retainedAgent };
      const preparation = asks === 'a message' ? resolveCurrentAgentRuntimeDaemonTurnContributions({ authority,
        requestId: 'during-replacement', request: { kind: 'transformAgentContext', payload: { input: 'prompt' } }, signal: lifetime.signal })
        : dispatchCurrentRunnerDaemonPluginService({ authority, signal: lifetime.signal,
          operation: { kind: 'plugin_services.prepare_v1', requestId: 'during-replacement', invocationId: 'invocation-1' } });
      const settled = vi.fn();
      void preparation.then(settled, settled);
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(settled.mock.calls).toEqual([]);
      if (outcome === 'cancelled') {
        handoffQuiescing = false;
        incumbent.admissionDrain.notifyPluginHandoffChanged();
      } else {
        incumbent.admissionDrain.beginShutdown();
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(settled.mock.calls).toEqual([]);
        await incumbent.app.close();
        successor = await startDaemon('successor', capabilityB);
      }
      const answeredBy = outcome === 'cancelled' ? 'incumbent' : 'successor';
      await expect(preparation).resolves.toEqual(asks === 'a message'
        ? { kind: 'transformAgentContext', payload: { input: answeredBy } } : { input: answeredBy });
      expect(prepared).toEqual([answeredBy]);
    } finally {
      lifetime.abort();
      await incumbent.app.close();
      await successor?.app.close();
      Object.assign(configuration, { daemonStateFile: previousStateFile });
      await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ ...place, path: authorityPath,
        capabilityDigest: (successor ?? incumbent).capabilityDigest });
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    { operation: { kind: 'admitted_facts.read', demand: { kind: 'role_overrides' } }, homeAway: true },
    { operation: { kind: 'plugin_services.subscription.next_v1', requestId: 'request', invocationId: 'invocation', subscriptionId: 'subscription' }, homeAway: false },
  ])('answers $operation.kind whose Home was away: asks the runner to read again is $homeAway', async ({ operation, homeAway }) => {
    const retainedAgent = createRetainedAgent();
    const app = createDaemonControlApp({
      getChildren: () => [], machineId: 'machine-1', stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'control-token',
      agentRuntimeDaemonServices: { dispatch: async () => { throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }); } },
      foregroundAgentRuntimeAdmission: { authorizeDaemonServiceRequest: () => ({
        retainedAgent, runner: { pid: 2239, processStartTimeMs: 1, processCommandHash: 'e'.repeat(64), snapshotIdentity: 'snapshot:home-away' },
        capabilityDigest: hashAgentRuntimeSessionBridgeToken(capabilityA),
        invocationContext: { cwd: '/workspace', environment: {}, providerBindingActive: false },
        readAdmission: () => null, recordAdmission: async () => false,
      }) } as never,
    });
    try {
      const response = await app.inject({ method: 'POST', url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: { 'x-happier-daemon-token': capabilityA },
        payload: { v: 1, context: { token: capabilityA, sessionId: 'session-home-away' }, operation } });
      expect(response.statusCode).toBe(homeAway ? 200 : 500);
      if (homeAway) expect(response.json()).toMatchObject({ ok: false, error: { code: 'project_requester_home_unavailable', retryable: true } });
    } finally {
      await app.close();
    }
  });

  it('logs one local-only route diagnostic when daemon-service dispatch fails', async () => {
    const sessionId = 'session-dispatch-failure';
    const retainedAgent = createRetainedAgent();
    const runner = {
      pid: 2238,
      processStartTimeMs: 1_717_171_717_400,
      processCommandHash: 'e'.repeat(64),
      snapshotIdentity: 'snapshot:dispatch-failure',
    };
    const invocationContext = Object.freeze({
      cwd: '/workspace',
      environment: Object.freeze({}),
      providerBindingActive: false,
    });
    const dispatchFailure = new Error('daemon-service dispatch failed');
    const dispatch = vi.fn(async () => {
      throw dispatchFailure;
    });
    const warnLocalFile = vi.spyOn(logger, 'warnLocalFile')
      .mockImplementation(() => {});
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'machine-1',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken: 'control-token',
      agentRuntimeDaemonServices: { dispatch },
      foregroundAgentRuntimeAdmission: {
        authorizeDaemonServiceRequest: () => ({
          retainedAgent,
          runner,
          capabilityDigest:
            hashAgentRuntimeSessionBridgeToken(capabilityA),
          invocationContext,
          readAdmission: () => null,
          recordAdmission: async () => false,
        }),
      } as never,
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: { 'x-happier-daemon-token': capabilityA },
        payload: {
          v: 1,
          context: { token: capabilityA, sessionId },
          operation: {
            kind: 'plugin_services.subscription.next_v1',
            requestId: 'request-dispatch-failure',
            invocationId: 'invocation-1',
            subscriptionId: 'subscription-1',
          },
        },
      });

      expect(response.statusCode).toBe(500);
      expect(dispatch).toHaveBeenCalledOnce();
      const failureLogs = warnLocalFile.mock.calls.filter(
        ([message]) => message
          === '[CONTROL SERVER] Agent runtime daemon service request failed',
      );
      expect(failureLogs).toEqual([[
        '[CONTROL SERVER] Agent runtime daemon service request failed',
        {
          route: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
          sessionId,
          error: dispatchFailure,
        },
      ]]);
      expect(JSON.stringify(warnLocalFile.mock.calls))
        .not.toContain(capabilityA);
    } finally {
      warnLocalFile.mockRestore();
      await app.close();
    }
  });

  it.each([
    ['retained Agent', 'acme.plugin', 'before'],
    ['retained Agent', 'acme.plugin', 'during'],
    ['adopted Provider', 'acme.provider', 'before'],
    ['adopted Provider', 'acme.provider', 'during'],
  ] as const)(
    // Plugins are trusted (ruling 2026-10-29): a hard revocation is enforced by its owner retiring the
    // tracked runner authority (refresh clears the capability; the fence stops the runner), not by a
    // per-request plugin-store read. The route refuses the next request and the in-flight effect.
    'refuses turn admission when the hard revocation of the %s %s retires the tracked authority %s dispatch',
    async (_label, revokedPluginId, revocationPhase) => {
      const sessionId = `session-revocation-${revokedPluginId}`;
      const retainedAgent = createRetainedAgent();
      const runner = {
        pid: revokedPluginId === 'acme.plugin' ? 2234 : 2235,
        processStartTimeMs: 1_717_171_717_100,
        processCommandHash: 'b'.repeat(64),
        snapshotIdentity: `snapshot:${revokedPluginId}`,
      };
      const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({
        happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing,
      });
      const currentRevisions = new Map<string, number>([
        [retainedAgent.pluginId, 7],
        ['acme.provider', 11],
      ]);
      const authority = await publishAgentRuntimeDaemonServiceAuthority({
        happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing,
        path: authorityPath,
        sessionId,
        runner,
        retainedAgent,
        httpPort: 46_002,
        capability: capabilityA,
        expectedPluginHardRevocationRevision: 7,
        readPluginHardRevocationRevision: async (pluginId) =>
          currentRevisions.get(pluginId) ?? 0,
      });
      const tracked: TrackedSession = {
        trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon',
        pid: runner.pid,
        sessionRunnerPid: runner.pid,
        happySessionId: sessionId,
        processStartTimeMs: runner.processStartTimeMs,
        processCommandHash: runner.processCommandHash,
        agentRuntimeDaemonServiceAuthorityFilePath: authorityPath,
        agentRuntimeDaemonServiceCapabilityHash: authority.capabilityDigest,
        runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
        runnerAgentInvocationContext: Object.freeze({
          cwd: '/workspace',
          environment: Object.freeze({}),
          providerBindingActive: true,
        }),
        runnerManagedDependencyRetentionV1: {
          v: 1,
          adoptedManagedProviderAuthority: {
            pluginId: 'acme.provider',
            sourceCustody: {
              kind: 'managed',
              immutableGenerationId: 'provider-generation',
              installSource: 'npm',
            },
            manifestAuthority: 'external',
            hardRevocationRevisionAtAdmission: 11,
          },
          sourceCustodies: [],
          qualifiedDependencyIds: [],
        },
      };
      // The revocation owner's effect on tracked state (refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority).
      const retireRevokedAuthority = () => {
        delete tracked.agentRuntimeDaemonServiceCapabilityHash;
        if (revokedPluginId === 'acme.provider' && tracked.runnerManagedDependencyRetentionV1) {
          const { adoptedManagedProviderAuthority: _retired, ...retention } = tracked.runnerManagedDependencyRetentionV1;
          tracked.runnerManagedDependencyRetentionV1 = retention;
        }
      };
      if (revocationPhase === 'before') retireRevokedAuthority();
      const dispatch = vi.fn(async (request: { operation: { kind: string } }) => {
        if (revocationPhase === 'during') retireRevokedAuthority();
        return {
          ok: true as const,
          result: {
            kind: 'turn.admission' as const,
            status: 'admitted' as const,
            witness: {
              turnId: 'turn-revoked',
              inputId: 'input-revoked',
              userMessageSeq: 8,
              userMessageSeqs: [8],
            },
          },
        };
      });
      const recordAdmission = vi.fn<RecordAdmission>(async () => true);
      const app = createDaemonControlApp({
        getChildren: () => [tracked],
        machineId: 'machine-1',
        stopSession: async () => ({ status: 'not_found' as const }),
        spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
        requestShutdown: () => {},
        onHappySessionWebhook: () => {},
        controlToken: 'control-token',
        agentRuntimeDaemonServices: { dispatch },
        recordAgentRuntimeDaemonServiceAdmission: recordAdmission,
      });

      try {
        const response = await app.inject({
          method: 'POST',
          url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
          headers: { 'x-happier-daemon-token': capabilityA },
          payload: {
            v: 1,
            context: { token: capabilityA, sessionId },
            operation: {
              kind: 'turn.admission.authorize',
              requestId: 'request-revoked',
              witness: {
                turnId: 'turn-revoked',
                inputId: 'input-revoked',
                userMessageSeq: 8,
                userMessageSeqs: [8],
              },
            },
          },
        });

        expect(response.statusCode).toBe(revocationPhase === 'before' ? 403 : 503);
        expect(recordAdmission).not.toHaveBeenCalled();
        expect(dispatch).toHaveBeenCalledTimes(
          revocationPhase === 'during' ? 1 : 0,
        );
      } finally {
        await app.close();
        await removeAgentRuntimeDaemonServiceAuthorityIfOwned({
          happyHomeDir: configuration.happyHomeDir,
          publicReleaseRing: configuration.publicReleaseRing,
          path: authorityPath,
          capabilityDigest: authority.capabilityDigest,
        });
      }
    },
  );

  it('refuses a non-admission effect result when adopted Provider authority is replaced during dispatch', async () => {
    const sessionId = 'session-secret-revocation';
    const retainedAgent = createRetainedAgent();
    const runner = {
      pid: 2236,
      processStartTimeMs: 1_717_171_717_200,
      processCommandHash: 'c'.repeat(64),
      snapshotIdentity: 'snapshot:secret-revocation',
    };
    const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({
      happyHomeDir: configuration.happyHomeDir,
      publicReleaseRing: configuration.publicReleaseRing,
    });
    const currentRevisions = new Map<string, number>([
      [retainedAgent.pluginId, 7],
      ['acme.provider', 11],
      ['acme.provider.next', 19],
    ]);
    const authority = await publishAgentRuntimeDaemonServiceAuthority({
      happyHomeDir: configuration.happyHomeDir,
      publicReleaseRing: configuration.publicReleaseRing,
      path: authorityPath,
      sessionId,
      runner,
      retainedAgent,
      httpPort: 46_003,
      capability: capabilityA,
      expectedPluginHardRevocationRevision: 7,
      readPluginHardRevocationRevision: async (pluginId) =>
        currentRevisions.get(pluginId) ?? 0,
    });
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon',
      pid: runner.pid,
      sessionRunnerPid: runner.pid,
      happySessionId: sessionId,
      processStartTimeMs: runner.processStartTimeMs,
      processCommandHash: runner.processCommandHash,
      agentRuntimeDaemonServiceAuthorityFilePath: authorityPath,
      agentRuntimeDaemonServiceCapabilityHash: authority.capabilityDigest,
      runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
      runnerAgentInvocationContext: Object.freeze({
        cwd: '/workspace',
        environment: Object.freeze({}),
        providerBindingActive: true,
      }),
      runnerManagedDependencyRetentionV1: {
        v: 1,
        adoptedManagedProviderAuthority: {
          pluginId: 'acme.provider',
          sourceCustody: {
            kind: 'managed',
            immutableGenerationId: 'provider-generation',
            installSource: 'npm',
          },
          manifestAuthority: 'external',
          hardRevocationRevisionAtAdmission: 11,
        },
        sourceCustodies: [],
        qualifiedDependencyIds: [],
      },
    };
    const dispatch = vi.fn(async () => {
      tracked.runnerManagedDependencyRetentionV1 = {
        v: 1,
        adoptedManagedProviderAuthority: {
          pluginId: 'acme.provider.next',
          sourceCustody: {
            kind: 'managed',
            immutableGenerationId: 'provider-generation-next',
            installSource: 'npm',
          },
          manifestAuthority: 'external',
          hardRevocationRevisionAtAdmission: 19,
        },
        sourceCustodies: [],
        qualifiedDependencyIds: [],
      };
      return {
        ok: true as const,
        result: {
          kind: 'managed_server.secret' as const,
          status: 'resolved' as const,
          requestId: 'request-secret-revoked',
          value: 'must-not-escape',
          revision: 'revision-1',
        },
      };
    });
    const app = createDaemonControlApp({
      getChildren: () => [tracked],
      machineId: 'machine-1',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken: 'control-token',
      agentRuntimeDaemonServices: { dispatch },
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: { 'x-happier-daemon-token': capabilityA },
        payload: {
          v: 1,
          context: { token: capabilityA, sessionId },
          operation: {
            kind: 'managed_server.secret.read',
            requestId: 'request-secret-revoked',
            phase: 'read',
            secretId: 'provider-api-key',
            canonicalOrigin: 'https://provider.example',
          },
        },
      });

      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('must-not-escape');
      expect(dispatch).toHaveBeenCalledOnce();
    } finally {
      await app.close();
      await removeAgentRuntimeDaemonServiceAuthorityIfOwned({
        happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing,
        path: authorityPath,
        capabilityDigest: authority.capabilityDigest,
      });
    }
  });

  it('authorizes direct retained-runner custody with a rotated capability and exact turn witness', async () => {
    const sessionId = 'session-1';
    const retainedAgent = createRetainedAgent();
    const runner = {
      pid: 1234,
      processStartTimeMs: 1_717_171_717_000,
      processCommandHash: 'a'.repeat(64),
      snapshotIdentity: 'snapshot:runner-a',
    };
    const authorityPath =
      await createAgentRuntimeDaemonServiceAuthorityPath({
        happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing,
      });
    const publishAuthority = async (capability: string) =>
      await publishAgentRuntimeDaemonServiceAuthority({
        happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing,
        path: authorityPath,
        sessionId,
        runner,
        retainedAgent,
        httpPort: 46_001,
        capability,
        readPluginHardRevocationRevision: async () => 0,
      });
    let authority = await publishAuthority(capabilityA);
    const invocationContext = Object.freeze({
      cwd: '/workspace',
      environment: Object.freeze({}),
      providerBindingActive: false,
    });
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon',
      pid: runner.pid,
      sessionRunnerPid: runner.pid,
      happySessionId: sessionId,
      processStartTimeMs: runner.processStartTimeMs,
      processCommandHash: runner.processCommandHash,
      agentRuntimeDaemonServiceAuthorityFilePath: authorityPath,
      agentRuntimeDaemonServiceCapabilityHash:
        authority.capabilityDigest,
      runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
      runnerAgentInvocationContext: invocationContext,
    };
    let actionIsCurrent: (() => Promise<boolean>) | undefined;
    const dispatch = vi.fn(async (
      request: { operation: { kind: string } },
      context: Parameters<AgentRuntimeDaemonServiceRoutes['dispatch']>[1],
    ) => request.operation.kind === 'turn.admission.authorize'
      ? {
          ok: true as const,
          result: {
            kind: 'turn.admission' as const,
            status: 'admitted' as const,
            witness: {
              turnId: 'turn-1',
              inputId: 'input-1',
              userMessageSeq: 7,
              userMessageSeqs: [7],
            },
          },
        }
      : request.operation.kind === 'session.open.attest'
        ? {
            ok: true as const,
            result: {
              kind: 'session.open.attestation' as const,
              status: 'recorded' as const,
            },
          }
        : request.operation.kind === 'action.execute'
          ? (() => {
              actionIsCurrent = context.isCurrent;
              return {
                ok: true as const,
                result: {
                  kind: 'action.execution' as const,
                  requestId: 'action-1',
                  outcome: { ok: true as const, result: { triggers: [] } },
                },
              };
            })()
        : {
            ok: true as const,
            result: {
              kind: 'managed_server.endpoint' as const,
              status: 'unavailable' as const,
            },
          });
    const authorizeForegroundDaemonServiceRequest = vi.fn(() => null);
    const recordAdmission = vi.fn<RecordAdmission>(async () => true);
    const clearAdmission = vi.fn<NonNullable<
      Parameters<typeof createDaemonControlApp>[0][
        'clearAgentRuntimeDaemonServiceAdmission'
      ]
    >>(async () => true);
    // Session RPC is a process boundary. Its live Run owner, not the parent
    // foreground admission, answers for this independently admitted child.
    let childCurrent = true;
    let childFailure: Error | null = null;
    const app = createDaemonControlApp({
      getChildren: () => [tracked],
      machineId: 'machine-1',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken: 'control-token',
      agentRuntimeDaemonServices: { dispatch,
        authorizeExecutionRunAction: async (request, context) => {
          if (childFailure) throw childFailure;
          return childCurrent
          && context.trackedSession === tracked
          && request.executionRun?.runId === 'child-run'
          && request.executionRun.occurrenceId === 'child-occurrence'
          && request.witness.turnId === 'child-turn';
        },
      },
      foregroundAgentRuntimeAdmission: {
        authorizeDaemonServiceRequest:
          authorizeForegroundDaemonServiceRequest,
      } as never,
      recordAgentRuntimeDaemonServiceAdmission:
        recordAdmission,
      clearAgentRuntimeDaemonServiceAdmission:
        clearAdmission,
    });
    const send = async (header: string, token = header) =>
      await app.inject({
        method: 'POST',
        url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: { 'x-happier-daemon-token': header },
        payload: {
          v: 1,
          context: {
            token,
            sessionId,
          },
          operation: {
            kind: 'turn.admission.authorize',
            requestId: 'request-1',
            witness: {
              turnId: 'turn-1',
              inputId: 'input-1',
              userMessageSeq: 7,
              userMessageSeqs: [7],
            },
          },
        },
      });
    const resolveEndpoint = async (
      inputId: string,
      token = capabilityB,
    ) =>
      await app.inject({
        method: 'POST',
        url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: {
          'x-happier-daemon-token': token,
        },
        payload: {
          v: 1,
          context: {
            token,
            sessionId,
          },
          operation: {
            kind: 'managed_server.endpoint.resolve',
            requestId: 'resolve-1',
            witness: {
              turnId: 'turn-1',
              inputId,
              userMessageSeq: 7,
              userMessageSeqs: [7],
            },
            selector: {
              kind: 'projectionToken',
              projectionToken: 'b'.repeat(64),
            },
          },
        },
      });
    const attestSessionOpen = async () =>
      await app.inject({
        method: 'POST',
        url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: {
          'x-happier-daemon-token': capabilityB,
        },
        payload: {
          v: 1,
          context: {
            token: capabilityB,
            sessionId,
          },
          operation: {
            kind: 'session.open.attest',
            requestId: 'attest-open-1',
            request: {
              kind: 'resume',
              sessionId,
              cwd: '/workspace',
              providerSessionId: 'provider-1',
            },
            providerSessionId: 'provider-1',
          },
        },
      });
    const executeAction = async (
      inputId: string,
      options: { token?: string; sessionId?: string; extra?: Record<string, unknown> } = {},
    ) => app.inject({
      method: 'POST',
      url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
      headers: { 'x-happier-daemon-token': options.token ?? capabilityB },
      payload: {
        v: 1,
        context: { token: options.token ?? capabilityB, sessionId: options.sessionId ?? sessionId },
        operation: {
          kind: 'action.execute',
          requestId: 'action-1',
          actionId: 'workflow.trigger.list',
          input: { workflowDefinitionId: 'workflow-1' },
          toolCallId: 'tool-call-1',
          witness: { turnId: 'turn-1', inputId, userMessageSeq: 7, userMessageSeqs: [7] },
          ...options.extra,
        },
      },
    });

    try {
      await app.ready();
      Object.assign(tracked, {
        activeTurnId: 'turn-1',
        reattachedInterruptedTurnId: 'turn-1',
      });
      expect(
        (await resolveEndpoint('input-1', capabilityA)).statusCode,
      ).toBe(403);
      delete (tracked as { activeTurnId?: string }).activeTurnId;
      delete (tracked as { reattachedInterruptedTurnId?: string })
        .reattachedInterruptedTurnId;

      expect((await send('control-token', capabilityA)).statusCode)
        .toBe(403);
      expect((await send(capabilityB)).statusCode).toBe(403);
      expect(authorizeForegroundDaemonServiceRequest)
        .not.toHaveBeenCalled();

      expect((await send(capabilityA)).statusCode).toBe(200);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: expect.objectContaining({
            witness: {
              turnId: 'turn-1',
              inputId: 'input-1',
              userMessageSeq: 7,
              userMessageSeqs: [7],
            },
          }),
        }),
        expect.objectContaining({
          sessionId,
          runner,
          retainedAgent,
          invocationContext,
          trackedSession: tracked,
        }),
      );
      expect(Object.keys(dispatch.mock.calls[0]?.[1] ?? {}).sort())
        .toEqual([
          'invocationContext',
          'isCurrent',
          'retainedAgent',
          'runner',
          'sessionId',
          'signal',
          'trackedSession',
        ]);

      authority = await publishAuthority(capabilityB);
      // The private authority document rotated before tracked custody did, so
      // neither the stale capability nor the not-yet-projected replacement can
      // reach dispatch during that handoff window.
      expect((await send(capabilityA)).statusCode).toBe(403);
      expect((await send(capabilityB)).statusCode).toBe(403);
      expect(dispatch).toHaveBeenCalledTimes(1);
      tracked.agentRuntimeDaemonServiceCapabilityHash =
        authority.capabilityDigest;
      expect((await send(capabilityA)).statusCode).toBe(403);
      expect((await send(capabilityB)).statusCode).toBe(200);
      expect((await attestSessionOpen()).statusCode).toBe(200);
      expect(dispatch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          operation: expect.objectContaining({
            kind: 'session.open.attest',
          }),
        }),
        expect.objectContaining({
          sessionId,
          runner,
          retainedAgent,
          invocationContext,
          trackedSession: tracked,
        }),
      );

      expect(
        (await resolveEndpoint('foreign-input')).statusCode,
      ).toBe(403);
      tracked.runnerAgentSourceCustodyV1 = {
        kind: 'managed',
        immutableGenerationId: 'forged-generation',
        installSource: 'npm',
      };
      expect(
        (await resolveEndpoint('input-1')).statusCode,
      ).toBe(403);
      tracked.runnerAgentSourceCustodyV1 = retainedAgent.sourceCustody;
      tracked.agentRuntimeDaemonServiceAdmittedUserMessageSeqs = [8];
      expect(
        (await resolveEndpoint('input-1')).statusCode,
      ).toBe(403);
      tracked.agentRuntimeDaemonServiceAdmittedUserMessageSeqs = [7];
      expect(
        (await resolveEndpoint('input-1')).statusCode,
      ).toBe(200);

      const actionResponse = await executeAction('input-1');
      expect(actionResponse.statusCode).toBe(200);
      expect(actionResponse.json()).toEqual({
        ok: true,
        result: { kind: 'action.execution', requestId: 'action-1', outcome: { ok: true, result: { triggers: [] } } },
      });
      expect(await actionIsCurrent?.()).toBe(true);
      tracked.agentRuntimeDaemonServiceAdmittedInputId = 'next-input';
      // Already-admitted work keeps runner custody; changing the active turn
      // only prevents admission of another request with the old witness.
      expect(await actionIsCurrent?.()).toBe(true);
      expect((await executeAction('input-1')).statusCode).toBe(403);
      tracked.agentRuntimeDaemonServiceAdmittedInputId = 'input-1';
      expect((await executeAction('input-1', { sessionId: 'foreign-session' })).statusCode).toBe(403);
      expect((await executeAction('input-1', { token: capabilityA })).statusCode).toBe(403);
      expect((await executeAction('input-1', { extra: {
        witness: {
          turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 7, userMessageSeqs: [7],
          agentStartCaller: { kind: 'session', sessionId: 'foreign-session', starterDepth: 0, turnDepth: 1 },
          workDepth: 1,
        },
      } })).statusCode).toBe(403);
      expect((await executeAction('input-1', { extra: { caller: { kind: 'host' } } })).statusCode).toBe(400);
      expect((await executeAction('input-1', { extra: { callerPermissionMode: 'yolo' } })).statusCode).toBe(400);

      const childAction = (occurrenceId = 'child-occurrence') => executeAction('child-input', { extra: {
        executionRun: { runId: 'child-run', occurrenceId },
        witness: { turnId: 'child-turn', inputId: 'child-input', userMessageSeq: null, userMessageSeqs: [],
          agentStartCaller: { kind: 'session', sessionId, starterDepth: 1, turnDepth: 1 }, workDepth: 1 },
      } });
      expect((await childAction()).statusCode).toBe(200);
      expect(await actionIsCurrent?.()).toBe(true);
      expect((await childAction('replaced-occurrence')).statusCode).toBe(403);
      // The runner reads a refusal status as a transport miss, so a decided refusal answers in the body.
      const dispatched = dispatch.mock.calls.length;
      childFailure = new PluginError({ code: 'execution_run_requester_refused', message: 'Not this person', retryable: false });
      const refusal = await childAction();
      expect(refusal.statusCode).toBe(200);
      expect(refusal.json()).toMatchObject({ ok: false, error: { code: 'execution_run_requester_refused', message: 'Not this person' } });
      childFailure = null;
      try {
        assertAccountContentKeysAvailable({ encryptionUnavailable: ACCOUNT_KEY_NOT_HERE });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        childFailure = error;
      }
      const missingKey = await childAction();
      expect(missingKey.statusCode).toBe(200);
      expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(missingKey.json())).toMatchObject({
        ok: true,
        result: { kind: 'action.execution', outcome: ACCOUNT_KEY_NOT_HERE },
      });
      childFailure = new RpcError('This Run is no longer current', RPC_ERROR_CODES.FORBIDDEN);
      const rpcRefusal = await childAction();
      expect(rpcRefusal.statusCode).toBe(200);
      expect(rpcRefusal.json()).toMatchObject({ ok: false, error: {
        code: RPC_ERROR_CODES.FORBIDDEN, message: 'This Run is no longer current',
      } });
      childFailure = Object.assign(new Error('private detail'), { code: 'ECONNRESET' });
      const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
      try {
        const unavailable = await childAction();
        expect(unavailable.json()).toMatchObject({ ok: false, error: { code: 'agent_runtime_daemon_service_unavailable',
          failureCause: { errorCode: 'ECONNRESET' } } });
        expect(unavailable.body).not.toContain('private detail');
        expect(log.mock.calls).toContainEqual(['[CONTROL SERVER] Run Action admission refused', {
          code: 'ECONNRESET', phase: 'execution_run.action.admission',
        }]);
      } finally {
        log.mockRestore();
      }
      expect(dispatch.mock.calls).toHaveLength(dispatched);
      childFailure = null;
      childCurrent = false;
      expect((await childAction()).statusCode).toBe(403);

      let markerAdmission: RecordedAdmission | null = null;
      let resolveRecordEntered: (() => void) | undefined;
      const recordEntered = new Promise<void>((resolve) => {
        resolveRecordEntered = resolve;
      });
      let resumeRecord: (() => void) | undefined;
      const recordGate = new Promise<void>((resolve) => {
        resumeRecord = resolve;
      });
      recordAdmission.mockImplementationOnce(
        async (_tracked, admission) => {
          resolveRecordEntered?.();
          await recordGate;
          markerAdmission = admission;
          return true;
        },
      );
      clearAdmission.mockImplementationOnce(
        async (_tracked, admission) => {
          if (
            markerAdmission
            && JSON.stringify(markerAdmission)
              === JSON.stringify(admission)
          ) {
            markerAdmission = null;
          }
          return true;
        },
      );

      const racedAdmission = send(capabilityB);
      await recordEntered;

      // Mirror the existing synchronous hard-revocation mutation while its
      // marker cleanup and runner termination continue asynchronously.
      tracked.agentRuntimeRunnerRestartDisposition =
        'runner_authority_unavailable';
      delete tracked.agentRuntimeDaemonServiceCapabilityHash;
      clearTrackedRunnerAgentDaemonServiceAdmission(tracked);

      resumeRecord?.();
      const racedResponse = await racedAdmission;
      expect(racedResponse.statusCode).toBe(503);
      expect(racedResponse.json()).toEqual({
        ok: false,
        error: {
          code:
            'agent_runtime_daemon_service_admission_custody_unavailable',
          message:
            'Agent runtime daemon service admission custody is unavailable',
        },
      });
      expect(markerAdmission).toBeNull();
      expect(clearAdmission).toHaveBeenCalledWith(
        tracked,
        {
          turnId: 'turn-1',
          inputId: 'input-1',
          userMessageSeq: 7,
          userMessageSeqs: [7],
        },
      );
      expect(tracked.agentRuntimeDaemonServiceAdmittedTurnId)
        .toBeUndefined();
      expect(tracked.agentRuntimeDaemonServiceAdmittedInputId)
        .toBeUndefined();

      const dispatchCountAfterRevocation = dispatch.mock.calls.length;
      expect((await send(capabilityB)).statusCode).toBe(403);
      expect(dispatch).toHaveBeenCalledTimes(
        dispatchCountAfterRevocation,
      );
    } finally {
      await app.close();
      await removeAgentRuntimeDaemonServiceAuthorityIfOwned({
        happyHomeDir: configuration.happyHomeDir,
        publicReleaseRing: configuration.publicReleaseRing,
        path: authorityPath,
        capabilityDigest: authority.capabilityDigest,
      });
    }
  });

  it('uses the foreground owner as the exact direct-custody and admission subject after V2 claim', async () => {
    const sessionId = 'session-foreground';
    const retainedAgent = createRetainedAgent();
    const runner = {
      pid: 4321,
      processStartTimeMs: 1_717_171_717_000,
      processCommandHash: 'a'.repeat(64),
      snapshotIdentity: 'snapshot:foreground',
    };
    const invocationContext = Object.freeze({
      cwd: '/workspace',
      environment: Object.freeze({}),
      providerBindingActive: false,
    });
    let admission: RecordedAdmission | null = null;
    const recordAdmission = vi.fn(async (next: RecordedAdmission) => {
      admission = next;
      return true;
    });
    const authorizeDaemonServiceRequest = vi.fn(
      ({ providedCapability }: { providedCapability: string }) =>
        providedCapability === 'F'.repeat(43)
          ? {
              retainedAgent,
              runner,
              capabilityDigest:
                hashAgentRuntimeSessionBridgeToken('F'.repeat(43)),
              invocationContext,
              readAdmission: () => admission,
              recordAdmission,
            }
          : null,
    );
    let actionIsCurrent: (() => Promise<boolean>) | undefined;
    const dispatch = vi.fn(async (
      request: { operation: { kind: string } },
      context: Parameters<AgentRuntimeDaemonServiceRoutes['dispatch']>[1],
    ) => request.operation.kind === 'action.execute'
      ? (() => {
          actionIsCurrent = context.isCurrent;
          return {
            ok: true as const,
            result: {
              kind: 'action.execution' as const,
              requestId: 'action-foreground',
              outcome: { ok: true as const, result: { sent: true } },
            },
          };
        })()
      : ({
      ok: true as const,
      result: {
        kind: 'turn.admission' as const,
        status: 'admitted' as const,
        witness: {
          turnId: 'turn-foreground',
          inputId: 'input-foreground',
          userMessageSeq: 9,
          userMessageSeqs: [9],
        },
      },
    }));
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'machine-1',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({
        type: 'success',
        sessionId: 'unused',
      }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken: 'control-token',
      agentRuntimeDaemonServices: { dispatch },
      foregroundAgentRuntimeAdmission: {
        authorizeDaemonServiceRequest,
      } as never,
    });

    try {
      await app.ready();
      const response = await app.inject({
        method: 'POST',
        url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: {
          'x-happier-daemon-token': 'F'.repeat(43),
        },
        payload: {
          v: 1,
          context: {
            token: 'F'.repeat(43),
            sessionId,
          },
          operation: {
            kind: 'turn.admission.authorize',
            requestId: 'request-foreground',
            witness: {
              turnId: 'turn-foreground',
              inputId: 'input-foreground',
              userMessageSeq: 9,
              userMessageSeqs: [9],
            },
          },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(authorizeDaemonServiceRequest)
        .toHaveBeenCalledOnce();
      expect(recordAdmission).toHaveBeenCalledWith({
        turnId: 'turn-foreground',
        inputId: 'input-foreground',
        userMessageSeq: 9,
        userMessageSeqs: [9],
      });
      expect(dispatch).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          sessionId,
          runner,
          retainedAgent,
          invocationContext,
        }),
      );
      expect(Object.keys(dispatch.mock.calls[0]?.[1] ?? {}).sort())
        .toEqual([
          'invocationContext',
          'isCurrent',
          'retainedAgent',
          'runner',
          'sessionId',
          'signal',
        ]);
      const executeAction = (inputId = 'input-foreground') => app.inject({
        method: 'POST',
        url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
        headers: { 'x-happier-daemon-token': 'F'.repeat(43) },
        payload: {
          v: 1,
          context: { token: 'F'.repeat(43), sessionId },
          operation: {
            kind: 'action.execute',
            requestId: 'action-foreground',
            actionId: 'notifications.notify_me',
            input: { message: 'Done' },
            witness: { turnId: 'turn-foreground', inputId, userMessageSeq: 9, userMessageSeqs: [9] },
          },
        },
      });
      expect((await executeAction()).statusCode).toBe(200);
      expect(await actionIsCurrent?.()).toBe(true);
      expect((await executeAction('foreign-input')).statusCode).toBe(403);
      admission = null;
      expect(await actionIsCurrent?.()).toBe(true);
      expect((await executeAction()).statusCode).toBe(403);
      authorizeDaemonServiceRequest.mockReturnValue(null);
      expect(await actionIsCurrent?.()).toBe(false);
    } finally {
      await app.close();
    }
  });
});
