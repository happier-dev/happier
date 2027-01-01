import { createForegroundAdmissionError } from '@/cli/foregroundAdmissionFailure';
import { projectAgentCliSessionCommandCatalogEntry } from '@/plugins/projection/registry/agentCliSessionCommandCatalogEntry';
import { FOREGROUND_AGENT_RUNTIME_COMMIT_BIRTH_PATH, ForegroundAgentRuntimeAdmissionResponseV1Schema, ForegroundAgentRuntimeSessionOptionsResponseV1Schema } from './foregroundAdmissionContract';
import { createDaemonControlApp } from '../controlServer';
import { describe, expect, it, vi } from 'vitest';
import { createProviderErrorV1 } from '@happier-dev/protocol';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';

import { commitPendingBirth } from '@/agent/runtime/session/process/foregroundAgentRuntimeAdmissionClient';
import { configuration } from '@/configuration';
import { createForegroundAgentRuntimeBootstrapAuthorization, hashAgentRuntimeSessionBridgeToken } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { closeDaemonControlHttpDispatcher } from '@/daemon/controlHttp';
import { writeDaemonState } from '@/persistence';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';

import {
  createForegroundAgentRuntimeAdmissionOwner,
  type PreparedForegroundAgentRuntimeAdmission,
} from './foregroundAdmission';
import type {
  ForegroundAgentRuntimeAdmissionOwnerRequestV1,
  ForegroundAgentRuntimeClaimRequestV1,
} from './foregroundAdmissionContract';
import type { AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import {
  createAgentSessionRunnerFactoryBinding,
} from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';

const admissionRequest: ForegroundAgentRuntimeAdmissionOwnerRequestV1 = {
  v: 1,
  attemptId: 'attempt-1',
  sessionId: 'session-1',
  foregroundPid: 1234,
  machineId: 'machine-1',
  directory: '/workspace',
  agentId: 'codex',
  backendTarget: {
    kind: 'backend',
    backendId: 'codex',
    sourceKind: 'built_in',
  },
};

const runner = Object.freeze({
  pid: 1234,
  processStartTimeMs: 1_717_171_717_000,
  processCommandHash: 'a'.repeat(64),
  snapshotIdentity: 'snapshot:foreground-codex',
});

function retainedAgent() {
  return createAgentSessionRunnerFactoryBinding({
    v: 1,
    pluginId: 'codex-plugin',
    pluginVersion: '1.0.0',
    agentId: 'codex',
    localAgentId: 'codex',
    sourceCustody: {
      kind: 'managed',
      immutableGenerationId: 'immutable-1',
      installSource: 'localPath',
    },
    locator: {
      module: './runtime.mjs',
      export: 'createRuntime',
      runtimeApiVersion: 1,
    },
    normalizedModulePath: 'runtime.mjs',
    loadMode: 'immutable-js',
  });
}

function claimAuthority() {
  return {
    retainedAgent: retainedAgent(),
    runner,
    capabilityDigest: 'capability-digest-1',
    publish: async () => {},
    transferCleanupOwnership: vi.fn(),
  };
}

function invocationContext(
  environment: Readonly<Record<string, string>> = {
    PROVIDER_SECRET: 'secret-value',
  },
) {
  return {
    cwd: '/workspace',
    environment,
    providerBindingActive: true,
  };
}

function createPrepared(
  cleanup: () => Promise<void>,
  retirement: AbortController,
  claim: PreparedForegroundAgentRuntimeAdmission['claim'] =
    vi.fn(async () => ({
      ok: true as const,
      environment: { PROVIDER_SECRET: 'secret-value' },
      unsetEnvironmentVariableNames: ['NATIVE_AUTH'],
      sensitiveEnvironmentVariableNames: [],
      invocationContext: invocationContext(),
      authority: claimAuthority(),
    })),
): PreparedForegroundAgentRuntimeAdmission {
  return {
    authorization: {
      capabilityHash: hashAgentRuntimeSessionBridgeToken('correct-token'),
      foregroundAdmissionFilePath:
        '/private/foreground-admission.json',
      bootstrapFilePath: '/private/bootstrap.json',
      authorityFilePath: '/private/authority.json',
      descriptor: {
        v: 1,
        pluginId: 'codex-plugin',
        pluginVersion: '1.0.0',
        agentId: 'codex',
        backendId: 'codex',
        occurrenceId: 'occurrence:codex-plugin:1',
        sourceCustody: {
          kind: 'managed',
          immutableGenerationId: 'immutable-1',
          installSource: 'localPath',
        },
      },
    },
    reservedEnvironmentVariableNames: ['OPENAI_API_KEY'],
    profileSecretRequirementNamesMissingBinding: [],
    retirementSignal: retirement.signal,
    isCurrent: () => !retirement.signal.aborted,
    claim,
    cleanup,
  };
}

function claimRequest(
  token = 'correct-token',
): ForegroundAgentRuntimeClaimRequestV1 {
  return {
    v: 1,
    attemptId: 'attempt-1',
    provisionalSessionId: 'session-1',
    canonicalSessionId: 'session-1',
    foregroundPid: 1234,
    pluginId: 'codex-plugin',
    agentId: 'codex',
    occurrenceId: 'occurrence:codex-plugin:1',
    sourceCustody: {
      kind: 'managed',
      immutableGenerationId: 'immutable-1',
      installSource: 'localPath',
    },
    capability: token,
    foregroundSatisfiedProfileSecretRequirementNames: [],
  };
}

describe('foreground Agent runtime admission', () => {
  const birthAttach = { sessionId: 'home-session', attachFilePath: '/private/session-attach.json' };

  it('keeps pending birth on the authenticated start and reuses the result after a lost reply', async () => {
    const tag = deriveSessionCreationTagV1({ callerCreationNamespace: 'account', creationKey: 'typed-start' });
    const arrival = Promise.withResolvers<void>();
    let commits = 0;
    const onSessionBirthCommitted = vi.fn();
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      onSessionBirthCommitted,
      isProcessAlive: () => true,
      getHttpPort: () => 4000,
      prepare: async () => ({
        ok: true,
        prepared: {
          ...createPrepared(async () => {}, new AbortController()),
          sessionCreation: birthAttach,
          pendingBirth: {
            sessionCreationTag: tag,
            commit: async () => {
              await arrival.promise;
              commits++;
              return { kind: 'committed', sessionCreation: birthAttach };
            },
          },
        },
      }),
    });
    try {
      const admitted = await owner.admit({ ...admissionRequest, sessionBirth: { sessionCreationTag: tag } });
      expect(ForegroundAgentRuntimeAdmissionResponseV1Schema.parse(admitted)).toMatchObject({
        ok: true, sessionCreation: birthAttach, birth: { kind: 'pending', sessionCreationTag: tag },
      });
      expect(owner.pendingBirthSessionIds().has(birthAttach.sessionId)).toBe(true);
      if (!admitted.ok) throw new Error('Pending birth was not admitted');
      const { sessionCreation: attach, ...withoutAttach } = admitted;
      expect(attach).toEqual(birthAttach);
      expect(ForegroundAgentRuntimeAdmissionResponseV1Schema.safeParse(withoutAttach).success).toBe(false);

      const request = { attemptId: admissionRequest.attemptId, capability: 'correct-token' };
      await expect(owner.commitPendingBirth({ ...request, capability: 'wrong-token' })).resolves.toBeNull();
      await expect(owner.claimEnvironment(claimRequest())).rejects.toThrow();
      await expect(owner.claimEnvironment({
        ...claimRequest(), canonicalSessionId: birthAttach.sessionId,
      })).resolves.toMatchObject({ ok: true });

      const first = owner.commitPendingBirth(request);
      const replay = owner.commitPendingBirth(request);
      expect(onSessionBirthCommitted).not.toHaveBeenCalled();
      arrival.resolve();
      const committed = { kind: 'committed', sessionCreation: birthAttach };
      await expect(first).resolves.toEqual(committed);
      await expect(replay).resolves.toEqual(committed);
      await expect(owner.commitPendingBirth(request)).resolves.toEqual(committed);
      expect(commits).toBe(1);
      expect(onSessionBirthCommitted).toHaveBeenCalledExactlyOnceWith(birthAttach.sessionId);
      expect(owner.pendingBirthSessionIds().has(birthAttach.sessionId)).toBe(false);

      await expect(owner.claimEnvironment(claimRequest())).rejects.toThrow();
    } finally {
      arrival.resolve();
      await owner.dispose();
    }
  });

  it('withdraws an unfinished birth when the foreground owner exits', async () => {
    const tag = deriveSessionCreationTagV1({ callerCreationNamespace: 'account', creationKey: 'typed-stop' });
    const waiting = Promise.withResolvers<void>();
    const home = Promise.withResolvers<void>();
    const processExited = vi.fn();
    const createSession = vi.fn();
    let foregroundAlive = true;
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      isProcessAlive: () => foregroundAlive,
      getHttpPort: () => 4000,
      prepare: async () => ({
        ok: true,
        prepared: {
          ...createPrepared(processExited, new AbortController()),
          sessionCreation: birthAttach,
          pendingBirth: {
            sessionCreationTag: tag,
            commit: async signal => {
              waiting.resolve();
              await new Promise<void>((resolve, reject) => {
                const onAbort = () => reject(signal.reason);
                signal.addEventListener('abort', onAbort, { once: true });
                void home.promise.then(() => {
                  signal.removeEventListener('abort', onAbort);
                  resolve();
                });
              });
              signal.throwIfAborted();
              createSession();
              return { kind: 'committed', sessionCreation: birthAttach };
            },
          },
        },
      }),
    });
    try {
      await owner.admit({ ...admissionRequest, sessionBirth: { sessionCreationTag: tag } });
      const request = { attemptId: admissionRequest.attemptId, capability: 'correct-token' };
      const pending = owner.commitPendingBirth(request);
      const settlement = expect(pending).resolves.toBeNull();
      await waiting.promise;

      foregroundAlive = false;
      await owner.releaseExitedForegroundOwners();
      await settlement;
      expect(processExited).toHaveBeenCalledOnce();
      home.resolve();
      await expect(owner.commitPendingBirth(request)).resolves.toBeNull();
      expect(createSession).not.toHaveBeenCalled();
    } finally {
      home.resolve();
      await owner.dispose();
    }
  });

  it('uses the scoped handoff on the loopback route and preserves the Home refusal', async () => {
    const tag = deriveSessionCreationTagV1({ callerCreationNamespace: 'account', creationKey: 'typed-start' });
    const error = { kind: 'launch_error' as const, code: 'session_limit_reached', message: 'Session limit reached' };
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      isProcessAlive: () => true,
      prepare: async () => ({
        ok: true,
        prepared: {
          ...createPrepared(async () => {}, new AbortController()),
          sessionCreation: birthAttach,
          pendingBirth: { sessionCreationTag: tag, commit: async () => ({ kind: 'refused', error }) },
        },
      }),
    });
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: admissionRequest.machineId,
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
      requestShutdown: () => undefined,
      onHappySessionWebhook: () => undefined,
      controlToken: 'control-token',
      foregroundAgentRuntimeAdmission: owner,
    });
    try {
      await owner.admit({ ...admissionRequest, sessionBirth: { sessionCreationTag: tag } });
      const commit = (token: string, capability = token) => app.inject({
        method: 'POST',
        url: FOREGROUND_AGENT_RUNTIME_COMMIT_BIRTH_PATH,
        headers: { 'x-happier-daemon-token': token },
        payload: { attemptId: admissionRequest.attemptId, capability },
      });
      expect((await commit('control-token', 'correct-token')).statusCode).toBe(403);
      expect((await commit('wrong-token')).statusCode).toBe(403);
      const refused = await commit('correct-token');
      expect(refused.statusCode).toBe(200);
      expect(refused.json()).toEqual({ kind: 'refused', error });
    } finally {
      await app.close();
      await owner.dispose();
    }
  });

  it('commits through the protected admission handoff and returns the Home refusal to the host', () =>
    withConfiguredDaemonTestHome({ prefix: 'offlinebirth-host-' }, async ({ homeDir }) => {
      const tag = deriveSessionCreationTagV1({ callerCreationNamespace: 'account', creationKey: 'typed-host' });
      const retirement = new AbortController();
      const prepared = createPrepared(async () => {}, retirement);
      const handoff = await createForegroundAgentRuntimeBootstrapAuthorization({
        happyHomeDir: homeDir,
        publicReleaseRing: configuration.publicReleaseRing,
        capability: 'correct-token',
        descriptor: prepared.authorization.descriptor,
      });
      const error = { kind: 'launch_error' as const, code: 'session_limit_reached', message: 'Session limit reached' };
      const owner = createForegroundAgentRuntimeAdmissionOwner({
        isProcessAlive: () => true,
        prepare: async () => ({
          ok: true,
          prepared: {
            ...prepared,
            authorization: handoff.authorization,
            sessionCreation: birthAttach,
            pendingBirth: { sessionCreationTag: tag, commit: async () => ({ kind: 'refused', error }) },
            cleanup: handoff.cleanupBootstrapFiles,
          },
        }),
      });
      const app = createDaemonControlApp({
        getChildren: () => [],
        machineId: admissionRequest.machineId,
        stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
        requestShutdown: () => undefined,
        onHappySessionWebhook: () => undefined,
        controlToken: 'control-token',
        foregroundAgentRuntimeAdmission: owner,
      });
      try {
        const address = await app.listen({ host: '127.0.0.1', port: 0 });
        writeDaemonState({
          pid: process.pid,
          httpPort: Number(new URL(address).port),
          startedAt: Date.now(),
          startedWithCliVersion: 'test',
          controlToken: 'control-token',
        });
        const admitted = await owner.admit({ ...admissionRequest, sessionBirth: { sessionCreationTag: tag } });
        if (!admitted.ok || !admitted.birth) throw new Error('Pending birth was not admitted');
        await expect(commitPendingBirth(admitted.capability, new AbortController().signal))
          .resolves.toEqual({ kind: 'refused', error });
      } finally {
        await closeDaemonControlHttpDispatcher();
        await app.close();
        await owner.dispose();
      }
    }));

  it('retains one native input only in the current authenticated foreground authority', async () => {
    const retirement = new AbortController();
    const capability = 'R'.repeat(43);
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({ ok: true, prepared: createPrepared(async () => undefined, retirement,
        async () => ({ ok: true, environment: {}, unsetEnvironmentVariableNames: [], sensitiveEnvironmentVariableNames: [],
          invocationContext: invocationContext({}), authority: { ...claimAuthority(),
            capabilityDigest: hashAgentRuntimeSessionBridgeToken(capability) } })) }),
      isProcessAlive: () => true,
    });
    try {
      await owner.admit(admissionRequest);
      await owner.claimEnvironment(claimRequest());
      const request: AgentRuntimeDaemonServiceRequestV1 = { v: 1, context: { token: capability, sessionId: 'session-1' },
        operation: { kind: 'native_realtime.input.admit', admission: { admissionId: 'native-input', occurrenceId: 'occurrence', attemptId: 'attempt' } } };
      const subject = owner.authorizeDaemonServiceRequest({ request, providedCapability: capability });
      expect(subject).not.toBeNull();
      if (!subject || request.operation.kind !== 'native_realtime.input.admit') throw new Error('Missing native subject');
      const admission = request.operation.admission;
      expect(subject.readNativeRealtimeAdmission()).toBeNull();
      expect(subject.admitNativeRealtimeInput(admission)).toBe(true);
      expect(subject.admitNativeRealtimeInput(admission)).toBe(true);
      expect(subject.admitNativeRealtimeInput({ ...admission, attemptId: 'another-attempt' })).toBe(false);
      subject.retireNativeRealtimeInput({ ...admission, attemptId: 'another-attempt' });
      expect(subject.readNativeRealtimeAdmission()).toEqual(admission);
      expect(subject.readAdmission()).toBeNull();
      subject.retireNativeRealtimeInput(admission);
      expect(subject.readNativeRealtimeAdmission()).toBeNull();
      expect(subject.admitNativeRealtimeInput(admission)).toBe(true);
      retirement.abort();
      expect(subject.readNativeRealtimeAdmission()).toBeNull();
      expect(subject.admitNativeRealtimeInput(admission)).toBe(false);
      expect(owner.authorizeDaemonServiceRequest({ request, providedCapability: capability })).toBeNull();
    } finally { await owner.dispose(); }
  });
  it('reports only the current claimed foreground Session for approval replay', async () => {
    const retirement = new AbortController();
    let generationCurrent = true;
    const prepared = createPrepared(async () => undefined, retirement);
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: { ...prepared, isCurrent: () => generationCurrent },
      }),
      isProcessAlive: () => true,
    });
    try {
      await owner.admit(admissionRequest);
      expect(owner.isSessionCurrent('session-1')).toBe(false);
      await owner.claimEnvironment(claimRequest());
      expect(owner.isSessionCurrent('session-1')).toBe(true);
      expect(owner.isSessionCurrent('foreign-session')).toBe(false);
      generationCurrent = false;
      expect(owner.isSessionCurrent('session-1')).toBe(false);
      generationCurrent = true;
      expect(owner.isSessionCurrent('session-1')).toBe(true);
      await owner.releaseSession('session-1');
      expect(owner.isSessionCurrent('session-1')).toBe(false);
    } finally {
      await owner.dispose();
    }
  });

  it('claims runner-attested bundled custody after a daemon-current bootstrap', async () => {
    const retirement = new AbortController();
    const bootstrapCustody = {
      kind: 'bundled_first_party' as const,
      packagedRuntime: { kind: 'pinned_runner_snapshot' as const, snapshotId: 'daemon-b' },
    };
    const runnerCustody = {
      kind: 'bundled_first_party' as const,
      packagedRuntime: { kind: 'pinned_runner_snapshot' as const, snapshotId: 'foreground-codex' },
    };
    const prepared = createPrepared(
      vi.fn(async () => undefined),
      retirement,
      vi.fn(async () => ({
        ok: true as const,
        environment: {},
        unsetEnvironmentVariableNames: [],
        sensitiveEnvironmentVariableNames: [],
        invocationContext: invocationContext({}),
        authority: {
          ...claimAuthority(),
          retainedAgent: { ...retainedAgent(), sourceCustody: runnerCustody },
        },
      })),
    );
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true as const,
        prepared: {
          ...prepared,
          authorization: {
            ...prepared.authorization,
            descriptor: {
              ...prepared.authorization.descriptor,
              sourceCustody: bootstrapCustody,
            },
          },
        },
      }),
    });
    await owner.admit(admissionRequest);
    await expect(owner.claimEnvironment({
      ...claimRequest(),
      sourceCustody: bootstrapCustody,
    })).resolves.toMatchObject({ ok: true });
    await owner.dispose();
  });

  it('reserves an attempt before asynchronous preparation can admit a duplicate', async () => {
    const retirement = new AbortController();
    let settle!: () => void;
    const prepareGate = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const prepare = vi.fn(async () => {
      await prepareGate;
      return {
        ok: true as const,
        prepared: createPrepared(
          vi.fn(async () => undefined),
          retirement,
        ),
      };
    });
    const owner = createForegroundAgentRuntimeAdmissionOwner({ prepare });

    const first = owner.admit(admissionRequest);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    const duplicate = owner.admit({
      ...admissionRequest,
      sessionId: 'session-other',
    });

    settle();
    await first;
    await expect(duplicate).rejects.toThrow('already exists');
    expect(prepare).toHaveBeenCalledTimes(1);
    await owner.dispose();
  });

  it('reserves a session before asynchronous preparation can admit a different attempt', async () => {
    const retirement = new AbortController();
    let settle!: () => void;
    const prepareGate = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const prepare = vi.fn(async () => {
      await prepareGate;
      return {
        ok: true as const,
        prepared: createPrepared(
          vi.fn(async () => undefined),
          retirement,
        ),
      };
    });
    const owner = createForegroundAgentRuntimeAdmissionOwner({ prepare });

    const first = owner.admit(admissionRequest);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    const duplicate = owner.admit({
      ...admissionRequest,
      attemptId: 'attempt-other',
    });

    settle();
    await first;
    await expect(duplicate).rejects.toThrow('already exists');
    expect(prepare).toHaveBeenCalledTimes(1);
    await owner.dispose();
  });

  it('closes admission before awaiting pending preparation and cleans a late result', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    let settle!: () => void;
    const prepareGate = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const prepare = vi.fn(async () => {
      await prepareGate;
      return {
        ok: true as const,
        prepared: createPrepared(cleanup, retirement),
      };
    });
    const owner = createForegroundAgentRuntimeAdmissionOwner({ prepare });

    const admitting = owner.admit(admissionRequest);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    let disposed = false;
    const disposing = owner.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    const disposedBeforePreparationSettled = disposed;
    const lateAdmission = owner.admit({
      ...admissionRequest,
      attemptId: 'attempt-after-dispose',
      sessionId: 'session-after-dispose',
    });

    settle();
    expect(disposedBeforePreparationSettled).toBe(false);
    await expect(admitting).rejects.toThrow('disposed');
    await expect(lateAdmission).rejects.toThrow('disposed');
    await disposing;
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('requires the exact scoped bearer and permits one immediate environment claim', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const claim = vi.fn(async () => ({
      ok: true as const,
      environment: { PROVIDER_SECRET: 'secret-value' },
      unsetEnvironmentVariableNames: ['NATIVE_AUTH'],
      sensitiveEnvironmentVariableNames: [],
      invocationContext: invocationContext(),
      authority: claimAuthority(),
    }));
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: {
          ...createPrepared(cleanup, retirement, claim),
          nativeHomeSourceEnvironmentKey: 'CODEX_HOME',
        },
      }),
    });

    const admitted = await owner.admit(admissionRequest);
    expect(admitted).toMatchObject({
      ok: true,
      launchPolicy: {
        reservedEnvironmentVariableNames: ['OPENAI_API_KEY'],
        nativeHomeSourceEnvironmentKey: 'CODEX_HOME',
      },
    });
    expect(admitted).not.toHaveProperty('environment');
    expect(claim).not.toHaveBeenCalled();

    await expect(
      owner.claimEnvironment(claimRequest('wrong-token')),
    ).rejects.toThrow('unavailable');
    await expect(owner.claimEnvironment({
      ...claimRequest(),
      attemptId: 'attempt-other',
    })).rejects.toThrow('unavailable');
    await expect(owner.claimEnvironment({
      ...claimRequest(),
      nativeHomeSourceEnvironmentValue: '/configured/codex-home',
    })).resolves.toEqual({
      ok: true,
      environment: { PROVIDER_SECRET: 'secret-value' },
      unsetEnvironmentVariableNames: ['NATIVE_AUTH'],
      sensitiveEnvironmentVariableNames: [],
    });
    expect(claim).toHaveBeenCalledWith(expect.objectContaining({
      nativeHomeSourceEnvironmentValue: '/configured/codex-home',
    }));
    await expect(owner.claimEnvironment(claimRequest())).rejects.toThrow(
      'unavailable',
    );
    expect(cleanup).not.toHaveBeenCalled();

    await owner.release('attempt-1', 'session-1');
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('binds the one-shot claim to the canonical host session', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(
          cleanup,
          retirement,
          vi.fn(async () => ({
            ok: true as const,
            environment: {},
            unsetEnvironmentVariableNames: [],
            sensitiveEnvironmentVariableNames: [],
            invocationContext: invocationContext({}),
            authority: claimAuthority(),
          })),
        ),
      }),
    });

    await owner.admit(admissionRequest);
    await expect(owner.claimEnvironment({
      v: 1,
      attemptId: 'attempt-1',
      provisionalSessionId: 'session-1',
      canonicalSessionId: 'canonical-session-1',
      foregroundPid: 1234,
      pluginId: 'codex-plugin',
      agentId: 'codex',
      occurrenceId: 'occurrence:codex-plugin:1',
      sourceCustody: {
        kind: 'managed',
        immutableGenerationId: 'immutable-1',
        installSource: 'localPath',
      },
      capability: 'correct-token',
      foregroundSatisfiedProfileSecretRequirementNames: [],
    })).resolves.toMatchObject({
      ok: true,
    });

    await owner.releaseSession('canonical-session-1');
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('promotes exact foreground V2 custody before relinquishing admission cleanup ownership', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const transferCleanupOwnership = vi.fn();
    const retained = retainedAgent();
    const promoteDaemonServiceAuthority = vi.fn(async () => true);
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(
          cleanup,
          retirement,
          vi.fn(async () => ({
            ok: true as const,
            environment: {},
            unsetEnvironmentVariableNames: [],
            sensitiveEnvironmentVariableNames: [],
            invocationContext: {
              cwd: '/workspace',
              environment: {
                PROVIDER_SECRET: 'secret-value',
              },
              agentCliLaunch: {
                localAgentId: 'codex',
                spec: {
                  source: 'override' as const,
                  resolvedPath: '/workspace/.profile/bin/codex',
                  command: '/workspace/.profile/bin/codex',
                  args: [],
                },
              },
              configuredAcpLaunch: { definitionId: 'alpha', material: {
                command: '/opt/requester-acp', args: ['acp'], env: {}, launchEnv: { REQUESTER_ACP_KEY: 'requester-secret' } } },
              providerBindingActive: true,
            },
            authority: {
              retainedAgent: retained,
              runner,
              capabilityDigest: 'v2-capability-digest',
              publish: async () => {},
              transferCleanupOwnership,
            },
          })),
        ),
      }),
      getHttpPort: () => 40123,
      promoteDaemonServiceAuthority,
    });

    await owner.admit(admissionRequest);
    await expect(owner.claimEnvironment({
      ...claimRequest(),
      canonicalSessionId: 'canonical-session-promoted',
    })).resolves.toMatchObject({ ok: true });
    expect(promoteDaemonServiceAuthority).toHaveBeenCalledWith({
      canonicalSessionId: 'canonical-session-promoted',
      foregroundPid: admissionRequest.foregroundPid,
      authorityFilePath: '/private/authority.json',
      retainedAgent: retained,
      runner,
      capabilityDigest: 'v2-capability-digest',
      invocationContext: {
        cwd: '/workspace',
        environment: {},
        agentCliLaunch: {
          localAgentId: 'codex',
          spec: {
            source: 'override',
            resolvedPath: '/workspace/.profile/bin/codex',
            command: '/workspace/.profile/bin/codex',
            args: [],
          },
        },
        configuredAcpLaunch: { definitionId: 'alpha', material: {
          command: '/opt/requester-acp', args: ['acp'], env: {}, launchEnv: { REQUESTER_ACP_KEY: 'requester-secret' } } },
        providerBindingActive: false,
      },
    });
    expect(transferCleanupOwnership).toHaveBeenCalledOnce();
    expect(owner.authorizeDaemonServiceRequest({
      request: {
        context: {
          sessionId: 'canonical-session-promoted',
          token: 'correct-token',
        },
      } as unknown as AgentRuntimeDaemonServiceRequestV1,
      providedCapability: 'correct-token',
    })).toBeNull();

    await owner.release('attempt-1', 'session-1');
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('rejects a descriptor that respells the installed Agent identity and admits only the canonical host routing id', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const retained = createAgentSessionRunnerFactoryBinding({
      ...retainedAgent(),
      pluginId: 'acme.alpha',
      agentId: 'acme.alpha/assistant',
      localAgentId: 'assistant',
    });
    const createOwnerWithDescriptorAgentId = (agentId: string) => {
      const prepared = createPrepared(
        cleanup,
        retirement,
        vi.fn(async () => ({
          ok: true as const,
          environment: {},
          unsetEnvironmentVariableNames: [],
          sensitiveEnvironmentVariableNames: [],
          invocationContext: invocationContext({}),
          authority: {
            ...claimAuthority(),
            retainedAgent: retained,
          },
        })),
      );
      return createForegroundAgentRuntimeAdmissionOwner({
        prepare: async () => ({
          ok: true,
          prepared: {
            ...prepared,
            authorization: {
              ...prepared.authorization,
              descriptor: {
                ...prepared.authorization.descriptor,
                pluginId: 'acme.alpha',
                agentId,
                agentDeclaration: {
                  provenance: 'external',
                  source: { kind: 'path' },
                  definition: {
                    kindVersion: 1,
                    id: 'assistant',
                    title: 'Assistant',
                    runtime: { kind: 'custom' },
                    primary: 'sessions',
                    capabilities: {
                      sessions: {
                        open: ['create'],
                        delivery: ['newTurn'],
                        cancel: true,
                      },
                    },
                  },
                },
              },
            },
          },
        }),
      });
    };
    // Admit is descriptor-custody only; the retained runtime authority is
    // available only at claim time, where the respelled descriptor must refuse.
    const respelled = createOwnerWithDescriptorAgentId(
      'acme.alpha/agents/assistant',
    );
    await expect(respelled.admit({
      ...admissionRequest,
      agentId: 'acme.alpha/assistant',
      backendTarget: {
        ...admissionRequest.backendTarget,
        backendId: 'acme.alpha/assistant',
      },
    })).resolves.toMatchObject({ ok: true });
    await expect(respelled.claimEnvironment({
      ...claimRequest(),
      pluginId: 'acme.alpha',
      agentId: 'acme.alpha/agents/assistant',
    })).rejects.toThrow(
      'Foreground Agent runtime authority binding is invalid',
    );
    await respelled.dispose();
    const admittedOwner = createOwnerWithDescriptorAgentId(
      'acme.alpha/assistant',
    );
    const admitted = await admittedOwner.admit({
      ...admissionRequest,
      agentId: 'acme.alpha/assistant',
      backendTarget: {
        ...admissionRequest.backendTarget,
        backendId: 'acme.alpha/assistant',
      },
    });
    expect(admitted).toMatchObject({ ok: true });
    await expect(admittedOwner.claimEnvironment({
      ...claimRequest(),
      pluginId: 'acme.alpha',
      agentId: 'acme.alpha/assistant',
    })).resolves.toMatchObject({ ok: true });
    await admittedOwner.dispose();
  });

  it('resolves foreground session options for the exact attempt/session/pid and may recompute', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const input = {
      isExplicitCliSubcommand: false,
      parsed: { agentArgs: [] },
      settings: {},
      pluginSettings: {},
      environment: {},
      startOrigin: 'daemon' as const,
    };
    const resolver = vi.fn(async (seenInput: unknown) => {
      expect(seenInput).toBe(input);
      return { model: 'codex-latest', omitted: undefined };
    });
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: {
          ...createPrepared(cleanup, retirement),
          resolveSessionRuntimePreferences: resolver,
        },
      }),
    });

    await owner.admit(admissionRequest);
    await expect(owner.resolveSessionRuntimePreferences({
      v: 1,
      attemptId: 'attempt-1',
      sessionId: 'session-1',
      foregroundPid: 1234,
      input,
    })).resolves.toEqual({ ok: true, options: { model: 'codex-latest' } });
    await expect(owner.resolveSessionRuntimePreferences({
      v: 1,
      attemptId: 'attempt-1',
      sessionId: 'session-1',
      foregroundPid: 1234,
      input,
    })).resolves.toEqual({ ok: true, options: { model: 'codex-latest' } });
    await expect(owner.resolveSessionRuntimePreferences({
      v: 1,
      attemptId: 'attempt-1',
      sessionId: 'session-1',
      foregroundPid: 9999,
      input,
    })).rejects.toThrow('unavailable');
    expect(resolver).toHaveBeenCalledTimes(2);
    await owner.dispose();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('returns empty foreground session options when no resolver is declared', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(cleanup, retirement),
      }),
    });
    await owner.admit(admissionRequest);
    await expect(owner.resolveSessionRuntimePreferences({
      v: 1,
      attemptId: 'attempt-1',
      sessionId: 'session-1',
      foregroundPid: 1234,
      input: {
        isExplicitCliSubcommand: false,
        parsed: { agentArgs: [] },
        settings: {},
        pluginSettings: {},
        environment: {},
        startOrigin: 'daemon',
      },
    })).resolves.toEqual({ ok: true, options: {} });
    await owner.dispose();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("answers with the Agent command's own sentence when it refuses the options", async () => {
    const errorMessage = 'Invalid --happy-starting-mode: local. Use "terminal" or "remote".';
    const { resolveSessionRuntimePreferences } = projectAgentCliSessionCommandCatalogEntry({
      agentId: 'codex',
      cliSessionCommand: { buildSessionOptions: () => ({ ok: false, errorMessage }) },
    });
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: {
          ...createPrepared(vi.fn(async () => undefined), new AbortController()),
          resolveSessionRuntimePreferences: async (input) => await resolveSessionRuntimePreferences!(input),
        },
      }),
    });
    await owner.admit(admissionRequest);
    const answer = await owner.resolveSessionRuntimePreferences({
      v: 1,
      attemptId: 'attempt-1',
      sessionId: 'session-1',
      foregroundPid: 1234,
      input: {
        isExplicitCliSubcommand: true,
        parsed: { agentArgs: [], startingMode: 'local' },
        settings: {},
        pluginSettings: {},
        environment: {},
        startOrigin: 'terminal',
      },
    });
    const received = ForegroundAgentRuntimeSessionOptionsResponseV1Schema.parse(answer);
    expect(received).toEqual({ ok: false, error: { kind: 'launch_error', code: 'invalid_arguments', message: errorMessage } });
    if (received.ok) throw new Error('Expected a refusal');
    expect(createForegroundAdmissionError(received.error).message).toContain(errorMessage);
    await owner.dispose();
  });

  it('refuses and cleans up foreground session options that go stale while awaiting the callback', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    let settle!: () => void;
    const gate = new Promise<void>((resolve) => { settle = resolve; });
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: {
          ...createPrepared(cleanup, retirement),
          isCurrent: () => !retirement.signal.aborted,
          resolveSessionRuntimePreferences: async () => {
            await gate;
            return { model: 'stale-model' };
          },
        },
      }),
    });
    await owner.admit(admissionRequest);
    const resolving = owner.resolveSessionRuntimePreferences({
      v: 1,
      attemptId: 'attempt-1',
      sessionId: 'session-1',
      foregroundPid: 1234,
      input: {
        isExplicitCliSubcommand: false,
        parsed: { agentArgs: [] },
        settings: {},
        pluginSettings: {},
        environment: {},
        startOrigin: 'daemon',
      },
    });
    retirement.abort();
    settle();
    await expect(resolving).rejects.toThrow('retired plugin generation');
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('allows only one concurrent claimant before late preparation settles', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    let settle!: (result: {
      ok: true;
      environment: Record<string, string>;
      unsetEnvironmentVariableNames: string[];
      sensitiveEnvironmentVariableNames: string[];
      invocationContext: ReturnType<typeof invocationContext>;
      authority: ReturnType<typeof claimAuthority>;
    }) => void;
    const claim = vi.fn(() => new Promise<{
      ok: true;
      environment: Record<string, string>;
      unsetEnvironmentVariableNames: string[];
      sensitiveEnvironmentVariableNames: string[];
      invocationContext: ReturnType<typeof invocationContext>;
      authority: ReturnType<typeof claimAuthority>;
    }>((resolve) => {
      settle = resolve;
    }));
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(cleanup, retirement, claim),
      }),
    });

    await owner.admit(admissionRequest);
    const winner = owner.claimEnvironment(claimRequest());
    await expect(owner.claimEnvironment(claimRequest())).rejects.toThrow(
      'unavailable',
    );
    settle({
      ok: true,
      environment: { PROVIDER_SECRET: 'secret-value' },
      unsetEnvironmentVariableNames: [],
      sensitiveEnvironmentVariableNames: [],
      invocationContext: invocationContext(),
      authority: claimAuthority(),
    });
    await expect(winner).resolves.toMatchObject({
      ok: true,
      environment: { PROVIDER_SECRET: 'secret-value' },
    });
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('withholds a late claim result when its generation retires in flight', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    let settle!: (result: {
      ok: true;
      environment: Record<string, string>;
      unsetEnvironmentVariableNames: string[];
      sensitiveEnvironmentVariableNames: string[];
      invocationContext: ReturnType<typeof invocationContext>;
      authority: ReturnType<typeof claimAuthority>;
    }) => void;
    const claim = vi.fn(() => new Promise<{
      ok: true;
      environment: Record<string, string>;
      unsetEnvironmentVariableNames: string[];
      sensitiveEnvironmentVariableNames: string[];
      invocationContext: ReturnType<typeof invocationContext>;
      authority: ReturnType<typeof claimAuthority>;
    }>((resolve) => {
      settle = resolve;
    }));
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(cleanup, retirement, claim),
      }),
    });

    await owner.admit(admissionRequest);
    const claiming = owner.claimEnvironment(claimRequest());
    retirement.abort();
    expect(cleanup).not.toHaveBeenCalled();
    settle({
      ok: true,
      environment: { PROVIDER_SECRET: 'must-not-escape' },
      unsetEnvironmentVariableNames: [],
      sensitiveEnvironmentVariableNames: [],
      invocationContext: invocationContext({
        PROVIDER_SECRET: 'must-not-escape',
      }),
      authority: claimAuthority(),
    });

    await expect(claiming).rejects.toThrow('unavailable');
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1));
  });

  it.each([
    { name: 'a refused claim', claim: async () => ({ ok: false as const, error: createProviderErrorV1('provider_authorization_changed', {}) }) },
    { name: 'a failed claim', claim: async () => { throw new Error('claim failed'); } },
  ])('answers $name while its release still waits for the runner to end', async ({ claim }) => {
    // The release archives the Session it created, and that waits for the runner, which waits for this answer.
    let runnerEnded!: () => void;
    const cleanup = vi.fn(() => new Promise<void>((resolve) => { runnerEnded = resolve; }));
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({ ok: true, prepared: createPrepared(cleanup, new AbortController(), vi.fn(claim)) }),
    });

    await owner.admit(admissionRequest);
    const answer = owner.claimEnvironment(claimRequest()).then((result) => result.ok, () => 'failed');
    await expect(Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve('no answer'), 500))]))
      .resolves.not.toBe('no answer');
    expect(cleanup).toHaveBeenCalledTimes(1);
    runnerEnded();
  });

  it('returns a late typed refusal and releases all admission custody', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const error = createProviderErrorV1(
      'provider_authorization_changed',
      { connectionId: 'pc_gateway', machineId: 'machine-1' },
    );
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(
          cleanup,
          retirement,
          vi.fn(async () => ({ ok: false as const, error })),
        ),
      }),
    });

    await owner.admit(admissionRequest);
    await expect(owner.claimEnvironment(claimRequest())).resolves.toEqual({
      ok: false,
      error,
    });
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('releases an unclaimed admission when its applied generation retires', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(cleanup, retirement),
      }),
    });

    await owner.admit(admissionRequest);
    retirement.abort();
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1));

    await expect(owner.claimEnvironment(claimRequest())).rejects.toThrow(
      'unavailable',
    );
  });

  it('costs no liveness probe per idle minute while a foreground owner lives', async () => {
    vi.useFakeTimers();
    try {
      const isProcessAlive = vi.fn(() => true);
      const owner = createForegroundAgentRuntimeAdmissionOwner({
        prepare: async () => ({ ok: true, prepared: createPrepared(async () => undefined, new AbortController()) }),
        isProcessAlive,
      });
      await owner.admit(admissionRequest);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(isProcessAlive).toHaveBeenCalledTimes(0);
      await owner.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases admission custody of an exited foreground owner when the daemon observes exits', async () => {
    const exitedCleanup = vi.fn(async () => undefined);
    const liveCleanup = vi.fn(async () => undefined);
    const alive = new Map([[1234, true], [5678, true]]);
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async (request) => ({ ok: true, prepared: createPrepared(
        request.foregroundPid === 1234 ? exitedCleanup : liveCleanup, new AbortController()) }),
      isProcessAlive: (pid) => alive.get(pid) === true,
    });
    await owner.admit(admissionRequest);
    await owner.admit({ ...admissionRequest, attemptId: 'attempt-2', sessionId: 'session-2', foregroundPid: 5678 });
    alive.set(1234, false);

    await owner.releaseExitedForegroundOwners();

    expect({ exited: exitedCleanup.mock.calls.length, live: liveCleanup.mock.calls.length }).toEqual({ exited: 1, live: 0 });
    await owner.dispose();
  });

  it('admits a Session again at once when its previous foreground owner exited', async () => {
    const cleanup = vi.fn(async () => undefined);
    const alive = new Map([[1234, true]]);
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({ ok: true, prepared: createPrepared(cleanup, new AbortController()) }),
      isProcessAlive: (pid) => alive.get(pid) === true,
    });
    await owner.admit(admissionRequest);
    await expect(owner.admit({ ...admissionRequest, attemptId: 'attempt-2', foregroundPid: 5678 }))
      .rejects.toThrow('already exists');
    alive.set(1234, false);
    alive.set(5678, true);

    await expect(owner.admit({ ...admissionRequest, attemptId: 'attempt-3', foregroundPid: 5678 }))
      .resolves.toMatchObject({ ok: true });
    expect(cleanup).toHaveBeenCalledTimes(1);
    await owner.dispose();
  });

  it('releases a claimed admission through the foreground owner', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(cleanup, retirement),
      }),
    });
    await owner.admit(admissionRequest);
    await expect(owner.claimEnvironment(claimRequest())).resolves.toMatchObject({
      ok: true,
      environment: { PROVIDER_SECRET: 'secret-value' },
    });
    await owner.releaseSession('session-1');

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('releases a claimed admission exactly once when the owner shuts down', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(cleanup, retirement),
      }),
    });
    await owner.admit(admissionRequest);
    await owner.claimEnvironment(claimRequest());

    await Promise.all([owner.dispose(), owner.dispose()]);

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('withholds an in-flight claim result and waits to clean it exactly once on owner shutdown', async () => {
    const cleanup = vi.fn(async () => undefined);
    const retirement = new AbortController();
    let settle!: (result: {
      ok: true;
      environment: Record<string, string>;
      unsetEnvironmentVariableNames: string[];
      sensitiveEnvironmentVariableNames: string[];
      invocationContext: ReturnType<typeof invocationContext>;
      authority: ReturnType<typeof claimAuthority>;
    }) => void;
    const claim = vi.fn(() => new Promise<{
      ok: true;
      environment: Record<string, string>;
      unsetEnvironmentVariableNames: string[];
      sensitiveEnvironmentVariableNames: string[];
      invocationContext: ReturnType<typeof invocationContext>;
      authority: ReturnType<typeof claimAuthority>;
    }>((resolve) => {
      settle = resolve;
    }));
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async () => ({
        ok: true,
        prepared: createPrepared(cleanup, retirement, claim),
      }),
    });
    await owner.admit(admissionRequest);
    const claiming = owner.claimEnvironment(claimRequest());
    await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(1));
    let disposed = false;
    const disposing = owner.dispose().then(() => {
      disposed = true;
    });

    await Promise.resolve();
    expect(disposed).toBe(false);
    expect(cleanup).not.toHaveBeenCalled();
    settle({
      ok: true,
      environment: { PROVIDER_SECRET: 'must-not-escape' },
      unsetEnvironmentVariableNames: [],
      sensitiveEnvironmentVariableNames: [],
      invocationContext: invocationContext({
        PROVIDER_SECRET: 'must-not-escape',
      }),
      authority: claimAuthority(),
    });

    await expect(claiming).rejects.toThrow(
      'Foreground Agent runtime admission is unavailable',
    );
    await disposing;
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
