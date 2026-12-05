import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { rm } from 'node:fs/promises';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Isolated Happier home: the host publishes its endpoint descriptor under the active server directory.
const testHome = vi.hoisted(() => {
  const home = `${process.env.TMPDIR ?? '/tmp'}/happier-session-host-${process.pid}-${Date.now()}`;
  process.env.HAPPIER_HOME_DIR = home;
  return home;
});

import { runBackendSessionCliCommand } from '@/cli/runBackendSessionCliCommand';

import { addLocalSessionHostSession, endLocalSessionHostSession, publishLocalSessionHostAccountCurrentness, publishLocalSessionHostHomeFeatures } from '@/session/transport/rpc/localSessionRpcChannel';
import { FeaturesResponseSchema, PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { createRunnerAgentSessionBootstrapAuthorization } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY } from '@/agent/runtime/session/process/agentRuntimeRunnerEnvironment';
import { readRunnerAgentSessionBootstrap } from '@/agent/runtime/session/process/runnerAgentSessionBootstrap';
import { PLUGIN_MANIFEST as codexManifest } from '../../../../../../packages/plugins/codex/src/manifest';
import { reportSessionRunnerFailure } from '@/cli/resolveSessionRunnerFailureExitCode';
import { logger } from '@/ui/logger';
import { endSessionCommand } from './runnerTerminationHandlers';

import { onHostedSessionHandover, readHostedSessionScope } from './hostedSessionScope';
import { bindHostedSessionStop, registerRunnerTerminationHandlers } from './runnerTerminationHandlers';
import { startSessionHost, type SessionHost } from './sessionHost';
import { createSessionHostAccountCurrentness } from './sessionHostAccountCurrentness';
import { createSessionHostHomeFeatures, readSessionHostHomeFeatures } from '@/features/sessionHostHomeFeatures';
import { readAccountEncryptionCurrentnessForRead, readObservedAccountEncryptionCurrentnessWitness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

type Deferred = { promise: Promise<void>; resolve: () => void };
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** The settled value within `ms`, or 'pending'. */
async function settledWithin<T>(promise: Promise<T>, ms = 1_000): Promise<T | 'pending'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<'pending'>((resolve) => { timer = setTimeout(() => resolve('pending'), ms); });
  try {
    return await Promise.race([promise, pending]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Two Sessions in one session host. The OS process is the boundary: a fake process emitter carries
 * signals/fatal events and a spied exit; the host, the Session scopes, the termination owner and
 * the real runner command run unchanged.
 */
describe('session host', () => {
  const processExit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code}) called by a hosted Session`);
  }) as typeof process.exit);
  let hostProcess: EventEmitter;
  let hostExit: ReturnType<typeof vi.fn<(code: number) => void>>;
  let host: SessionHost | null = null;

  async function startHost(
    runSessionCommand: Parameters<typeof startSessionHost>[0]['runSessionCommand'],
    trustedCallerPid = process.pid,
    preloadSessionRunner?: () => Promise<unknown>,
    holdAccountCurrentness?: Parameters<typeof startSessionHost>[0]['holdAccountCurrentness'],
    holdHomeFeatures?: Parameters<typeof startSessionHost>[0]['holdHomeFeatures'],
  ): Promise<SessionHost> {
    const own = await captureProcessBirthWitness(process.pid);
    hostProcess = new EventEmitter();
    hostExit = vi.fn<(code: number) => void>();
    host = await startSessionHost({
      runSessionCommand,
      preloadSessionRunner,
      holdAccountCurrentness,
      holdHomeFeatures,
      readTrustedCaller: async () => own && { ...own, pid: trustedCallerPid },
      process: hostProcess,
      exit: hostExit,
    });
    return host;
  }

  /** A Session whose runtime registered with the termination owner and is in the middle of a turn. */
  function sessionInTurn(turn: Deferred): () => Promise<void> {
    return async () => {
      const termination = registerRunnerTerminationHandlers({ process: hostProcess, exit: hostExit, onTerminate: () => undefined });
      await Promise.race([turn.promise, termination.whenTerminated]);
      termination.dispose();
    };
  }

  // The runner command's failure path loads its reporting module on demand; load it once up front
  // so the assertions below time the Session's end, not a cold module transform.
  beforeAll(async () => { await import('@/cli/resolveSessionRunnerFailureExitCode'); }, 120_000);

  const add = (trackingKey: string) => host!.addSession({ trackingKey, argv: [trackingKey], env: {}, cwd: testHome });

  function observeInspector(available = true) {
    const disconnect = vi.fn();
    const post = vi.fn<(method: string, callback: (error: Error | null) => void) => void>();
    const getBuiltinModule = process.getBuiltinModule;
    const load = vi.spyOn(process, 'getBuiltinModule').mockImplementation(id => {
      if (id !== 'node:inspector' && id !== 'inspector') return getBuiltinModule(id);
      if (!available) return undefined;
      return { Session: class { connect() {} post = post; disconnect = disconnect; } };
    });
    return { load, post, disconnect };
  }

  it('reclaims once when the last admitted Session ends, and admits a warm Add while reclaim is pending', async () => {
    const inspector = observeInspector();
    const turns = { first: deferred(), sibling: deferred(), warm: deferred() };
    const started = deferred();
    await startHost(async argv => {
      if (argv[0] === 'warm') started.resolve();
      await turns[argv[0] as keyof typeof turns].promise;
    });
    const first = addLocalSessionHostSession({ hostPid: process.pid, request: {
      trackingKey: 'first', argv: ['first'], env: {}, cwd: testHome,
    } });
    const sibling = add('sibling');
    try {
      await expect(first.admitted).resolves.toBe(true);
      turns.sibling.resolve();
      await sibling;
      expect(inspector.post).not.toHaveBeenCalled();

      turns.first.resolve();
      await expect(first.ended).resolves.toMatchObject({ exitCode: 0 });
      expect(inspector.post).toHaveBeenCalledExactlyOnceWith('HeapProfiler.collectGarbage', expect.any(Function));

      const warm = addLocalSessionHostSession({ hostPid: process.pid, request: {
        trackingKey: 'warm', argv: ['warm'], env: {}, cwd: testHome,
      } });
      await expect(warm.admitted).resolves.toBe(true);
      await started.promise;
      expect(inspector.disconnect).toHaveBeenCalledOnce();
      expect(inspector.post).toHaveBeenCalledOnce();
      turns.warm.resolve();
      await expect(warm.ended).resolves.toMatchObject({ exitCode: 0 });
      expect(inspector.post).toHaveBeenCalledTimes(2);
      inspector.post.mock.calls[1][1](null);
      expect(inspector.disconnect).toHaveBeenCalledOnce();
      await Promise.resolve();
      expect(inspector.disconnect).toHaveBeenCalledTimes(2);
    } finally {
      for (const turn of Object.values(turns)) turn.resolve();
      inspector.load.mockRestore();
    }
  });

  it('skips reclaim under a hold or pending prestart without retrying when either clears', async () => {
    const inspector = observeInspector();
    inspector.post.mockImplementation((_method, callback) => callback(null));
    const preload = deferred();
    try {
      const running = await startHost(async () => {}, process.pid, () => preload.promise);
      const release = running.hold();
      await add('held');
      expect(inspector.post).not.toHaveBeenCalled();
      release();
      await add('prestarting');
      expect(inspector.post).not.toHaveBeenCalled();

      preload.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(inspector.post).not.toHaveBeenCalled();
      await add('available');
      expect(inspector.post).toHaveBeenCalledExactlyOnceWith('HeapProfiler.collectGarbage', expect.any(Function));
    } finally {
      preload.resolve();
      inspector.load.mockRestore();
    }
  });

  it('logs unavailable Inspector only once and keeps admitting Sessions', async () => {
    const inspector = observeInspector(false);
    const warn = vi.spyOn(logger, 'warnLocalFile');
    try {
      await startHost(async () => {});
      await expect(add('first')).resolves.toEqual({ exitCode: 0 });
      await expect(add('next')).resolves.toEqual({ exitCode: 0 });
      expect(warn.mock.calls.filter(([message]) => message === '[session-host] Idle memory reclaim unavailable')).toHaveLength(1);
    } finally {
      warn.mockRestore();
      inspector.load.mockRestore();
    }
  });

  it('ends a Session whose admitted policy is invalid without stranding the host or its healthy sibling', async () => {
    const turn = deferred();
    const running = await startHost(async () => { await turn.promise; });
    const healthy = add('healthy-policy');
    try {
      await expect(Promise.resolve().then(() => running.addSession({
        trackingKey: 'invalid-policy', argv: ['invalid'],
        env: { HAPPIER_ENCRYPTION_REQUIREMENT: 'invalid' }, cwd: testHome,
      }))).resolves.toEqual({ exitCode: 1 });
      expect(await settledWithin(healthy, 50)).toBe('pending');
    } finally {
      turn.resolve();
      await healthy;
    }
    expect(running.watchSession('healthy-policy')).toBeNull();
  });

  it.each(['command', 'background', 'before registration'] as const)('preserves a %s failure cause without ending the sibling Session', async delivery => {
    const failureCause = { code: 'ACCOUNT_SETTINGS_SCOPE_CHANGED', phase: 'client_start' as const,
      failureReason: 'account_changed' as const };
    const turn = deferred();
    const startupStop = vi.fn(async () => {});
    await startHost(async argv => {
      if (argv[0] === 'healthy') return await turn.promise;
      const error = Object.assign(new Error('PRIVATE_BODY'), { failureCause });
      if (delivery === 'command') {
        endSessionCommand(reportSessionRunnerFailure(error));
      } else if (delivery === 'background') {
        const termination = registerRunnerTerminationHandlers({ process: hostProcess, exit: hostExit, onTerminate: () => undefined });
        hostProcess.emit('unhandledRejection', error);
        await termination.whenTerminated;
      } else {
        hostProcess.emit('unhandledRejection', error);
        bindHostedSessionStop(startupStop);
      }
    });
    const healthy = add('healthy');
    const failed = addLocalSessionHostSession({ hostPid: process.pid, request: {
      trackingKey: 'failed-diagnostic', argv: ['failed'], env: {}, cwd: testHome,
    } });
    try {
      expect(await failed.admitted).toBe(true);
      expect(await failed.ended).toMatchObject({ exitCode: 1, failureCause });
      expect(await settledWithin(healthy, 50)).toBe('pending');
      if (delivery === 'before registration') expect(startupStop).toHaveBeenCalledOnce();
    } finally {
      turn.resolve();
      await healthy;
    }
  });

  afterEach(async () => {
    processExit.mockClear();
    if (host) {
      hostProcess.emit('SIGTERM');
      await host.whenEnded;
    }
    vi.useRealTimers();
    host = null;
  });
  afterAll(async () => {
    processExit.mockRestore();
    await rm(testHome, { recursive: true, force: true });
  });

  it('borrows the admitted daemon Account witness and retires it when the daemon connection ends', async () => {
    const held = createSessionHostAccountCurrentness();
    const account = { accountId: 'account-a', credentialEpoch: 0 };
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${encode({ alg: 'none' })}.${encode({ sub: account.accountId, tokenEpoch: 0 })}.sig`;
    const credentials = { token, encryption: null };
    const initial: AccountEncryptionCurrentnessResponse = {
      mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
    };
    let getCount = 0;
    const home = createServer((_request, response) => {
      getCount++;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ ...initial, version: 9 }));
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture Home');
    const origin = `http://127.0.0.1:${address.port}`;
    const retired = deferred();
    await startHost(async () => {}, process.pid, undefined, (scope, signal) => {
      signal.addEventListener('abort', retired.resolve, { once: true });
      return held.hold(scope, signal);
    });
    let update: ((witness: AccountEncryptionCurrentnessResponse | null) => void) | undefined;
    const connection = publishLocalSessionHostAccountCurrentness({
      hostPid: process.pid,
      scope: { ...account, serverId: configuration.activeServerId },
      subscribe(listener) {
        update = listener;
        listener(initial);
        return () => { update = undefined; };
      },
    });
    try {
      await expect(connection.admitted).resolves.toBe(true);
      await runWithServerHttpBaseUrl(origin, async () => {
        expect(held.attach({ ...account, credentialEpoch: 1 }, credentials)).toBeUndefined();
        const release = held.attach(account, credentials);
        expect(release).toBeTypeOf('function');
        try {
          const read = () => readAccountEncryptionCurrentnessForRead({ token, credentials });
          await expect(read()).resolves.toMatchObject({ version: 1 });
          await expect(read()).resolves.toMatchObject({ version: 1 });
          expect(getCount).toBe(0);
          const refresh = readObservedAccountEncryptionCurrentnessWitness({ serverBaseUrl: origin, token }, { refresh: true });
          void refresh?.catch(() => {});
          expect(refresh).toBeNull();
          update?.(null);
          await expect.poll(() => read().then(value => value.version)).toBe(9);
          update?.({ ...initial, version: 2 });
          await expect.poll(() => read().then(value => value.version)).toBe(2);

          connection.release();
          await retired.promise;
          await expect(read()).resolves.toMatchObject({ version: 9 });
          expect(getCount).toBeGreaterThan(1);
        } finally {
          release?.();
        }
      });
    } finally {
      connection.release();
      const closed = once(home, 'close');
      home.close();
      await closed;
    }
  });

  it('borrows only the exact protected Session bearer and retires its stream independently', async () => {
    const held = createSessionHostAccountCurrentness();
    const accountId = 'account-a';
    const serverId = configuration.activeServerId;
    const origin = 'http://127.0.0.1:7777';
    const makeCredentials = (sessionId: string, token: string) => ({
      token, encryption: null,
      requesterSessionCredentialScope: {
        serverId, serverHttpBaseUrl: origin,
        requesterSession: { sessionId, attribution: { accountId, serverId, machineId: 'machine', installationId: 'installation' } },
      },
    });
    const first = makeCredentials('session-a', 'protected-a');
    const second = makeCredentials('session-b', 'protected-b');
    const firstLifetime = new AbortController();
    const secondLifetime = new AbortController();
    const witness = { mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null } as const;
    const scope = (sessionId: string, token: string) => ({
      accountId, serverId,
      requester: { sessionId, bearerDigest: createHash('sha256').update(token).digest('hex') },
    });
    held.hold(scope('session-a', first.token), firstLifetime.signal)(witness);
    held.hold(scope('session-b', second.token), secondLifetime.signal)({ ...witness, version: 2 });

    await runWithServerHttpBaseUrl(origin, async () => {
      const account = { accountId, credentialEpoch: 0 };
      expect(held.attach(account, makeCredentials('session-a', second.token))).toBeUndefined();
      const releaseFirst = held.attach(account, first);
      const releaseSecond = held.attach(account, second);
      const observed = (token: string) => readObservedAccountEncryptionCurrentnessWitness({ serverBaseUrl: origin, token });
      try {
        expect(releaseFirst).toBeTypeOf('function');
        expect(releaseSecond).toBeTypeOf('function');
        await expect(observed(first.token)).resolves.toMatchObject({ version: 1 });
        await expect(observed(second.token)).resolves.toMatchObject({ version: 2 });
        firstLifetime.abort();
        expect(observed(first.token)).toBeNull();
        await expect(observed(second.token)).resolves.toMatchObject({ version: 2 });
      } finally {
        firstLifetime.abort();
        secondLifetime.abort();
        releaseFirst?.();
        releaseSecond?.();
      }
    });
  });

  it('reads Home capability changes from the daemon and withdraws them when it disconnects', async () => {
    const held = createSessionHostHomeFeatures();
    const origin = 'https://bound-home.example.test';
    const retired = deferred();
    await startHost(async () => {}, process.pid, undefined, undefined, (scope, signal) => {
      signal.addEventListener('abort', retired.resolve, { once: true });
      return held.hold(scope, signal);
    });
    const ready = (version: number) => FeaturesResponseSchema.parse({
      features: {},
      capabilities: { session: { pendingInput: { protocolVersion: version } } },
    });
    let update: ((features: ReturnType<typeof ready>) => void) | undefined;
    const connection = publishLocalSessionHostHomeFeatures({
      hostPid: process.pid,
      scope: configuration.activeServerId,
      subscribe(listener) {
        update = listener;
        listener(ready(1));
        return () => { update = undefined; };
      },
    });
    try {
      await expect(connection.admitted).resolves.toBe(true);
      await held.run(configuration.activeServerId, origin, async () => {
        const version = () => {
          const snapshot = readSessionHostHomeFeatures(origin);
          return snapshot?.status === 'ready'
            ? snapshot.features.capabilities.session.pendingInput?.protocolVersion : undefined;
        };
        expect(version()).toBe(1);
        expect(readSessionHostHomeFeatures('https://other-home.example.test')).toBeUndefined();
        update?.(ready(2));
        await expect.poll(version).toBe(2);
        connection.release();
        await retired.promise;
        expect(version()).toBeUndefined();
      });
    } finally {
      connection.release();
    }
  });

  it('refuses Account witness publication from a peer other than the owning daemon', async () => {
    const receive = vi.fn();
    await startHost(async () => {}, process.pid + 1, undefined, receive);
    const connection = publishLocalSessionHostAccountCurrentness({
      hostPid: process.pid,
      scope: { accountId: 'account-a', credentialEpoch: 0, serverId: configuration.activeServerId },
      subscribe(listener) {
        listener(null);
        return () => {};
      },
    });
    try {
      await expect(connection.admitted).resolves.toBe(false);
      expect(receive).not.toHaveBeenCalled();
    } finally {
      connection.release();
    }
  });

  it('reuses the host after its last Session ends and stays warm without a retirement request', async () => {
    const nextTurn = deferred();
    await startHost(async argv => {
      if (argv[0] === 'next') await nextTurn.promise;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await expect(add('first')).resolves.toEqual({ exitCode: 0 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hostExit).not.toHaveBeenCalled();

    const next = add('next');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hostExit).not.toHaveBeenCalled();
    nextTurn.resolve();
    await expect(next).resolves.toEqual({ exitCode: 0 });
    expect(hostExit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(hostExit).not.toHaveBeenCalled();
  });

  it('honors process termination while the host is idle', async () => {
    const running = await startHost(async () => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await add('ends-before-stop');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(hostExit).not.toHaveBeenCalled();

    hostProcess.emit('SIGTERM');
    await running.whenEnded;
    expect(hostExit).toHaveBeenCalledExactlyOnceWith(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hostExit).toHaveBeenCalledTimes(1);
  });

  it('distinguishes missing termination registration from an absent Session and transport refusal', async () => {
    const turn = deferred();
    await startHost(async () => { await turn.promise; });
    const ended = add('unregistered');
    try {
      await expect(endLocalSessionHostSession({ hostPid: process.pid, trackingKey: 'unregistered' }))
        .resolves.toEqual({ status: 'termination_unavailable' });
      await expect(endLocalSessionHostSession({ hostPid: process.pid, trackingKey: 'absent' }))
        .resolves.toEqual({ status: 'not_hosted' });
      await expect(endLocalSessionHostSession({ hostPid: 2147483647, trackingKey: 'absent' }))
        .resolves.toEqual({ status: 'host_unavailable' });
    } finally {
      turn.resolve();
      await ended;
    }
  });

  it('keeps startup Stop with its Session when a child delegates lifecycle to its caller', async () => {
    const stopped = deferred();
    const sibling = deferred();
    await startHost(async argv => {
      if (argv[0] === 'sibling') return await sessionInTurn(sibling)();
      bindHostedSessionStop(async () => { stopped.resolve(); });
      bindHostedSessionStop(async () => { throw new Error('Child must not own parent Stop'); }, 'caller');
      await stopped.promise;
    });
    const siblingEnded = add('sibling');
    const ended = add('startup');
    try {
      await expect(endLocalSessionHostSession({ hostPid: process.pid, trackingKey: 'startup' }))
        .resolves.toEqual({ status: 'termination_requested' });
      expect(await settledWithin(ended)).toEqual({ exitCode: 0 });
      expect(await settledWithin(siblingEnded, 50)).toBe('pending');
      expect(hostExit).not.toHaveBeenCalled();
    } finally {
      stopped.resolve(); sibling.resolve();
      await Promise.all([ended, siblingEnded]);
    }
  });

  it('passes a pre-birth Account checkpoint only into the admitted local Session scope', async () => {
    const received = new Map<string, unknown>();
    await startHost(async argv => {
      received.set(argv[0], readHostedSessionScope()?.accountChangesCheckpoint);
    });
    const checkpoint = { accountId: 'account-a', sessionId: 'newborn', serverHttpBaseUrl: 'http://home.example.test', after: 349 };
    await Promise.all(['newborn', 'unrelated'].map(async trackingKey => {
      const handle = addLocalSessionHostSession({ hostPid: process.pid, request: {
        trackingKey, argv: [trackingKey], env: {}, cwd: testHome,
        ...(trackingKey === 'newborn' ? { accountChangesCheckpoint: checkpoint } : {}),
      } });
      await expect(handle.admitted).resolves.toBe(true);
      await expect(handle.ended).resolves.toMatchObject({ exitCode: 0 });
    }));
    expect(received.get('newborn')).toEqual(checkpoint);
    expect(received.get('unrelated')).toBeUndefined();
  });

  it('runs an added Session from its daemon-admitted launch record: 0 bootstrap-file reads, the admitted Account handed to its command', async () => {
    const definition = PluginAgentContributionV2Schema.parse(codexManifest.contributes.agents?.[0]);
    // The daemon's real bootstrap producer writes the file the Session environment names.
    const issued = await createRunnerAgentSessionBootstrapAuthorization({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      descriptor: { v: 1, pluginId: codexManifest.id, pluginVersion: codexManifest.version, agentId: definition.id,
        backendId: 'codex', occurrenceId: 'recorded-admitted-runtime',
        sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'pinned_runner_snapshot', snapshotId: 'recorded' } },
        agentDeclaration: { provenance: 'first_party', source: { kind: 'bundled' }, definition } },
    });
    const path = issued.authorization.bootstrapFilePath;
    const account = { accountId: 'account-a', credentialEpoch: 2, machineId: 'machine-1' };
    let received: unknown = null;
    let readBootstrap: unknown = null;
    await startHost(async (_argv, launch) => {
      received = launch.account ?? null;
      readBootstrap = (await readRunnerAgentSessionBootstrap(path)).descriptor.agentId;
    });
    // The host never touches the file: it is gone before the Session starts.
    await issued.cleanupBootstrapFile();
    const session = addLocalSessionHostSession({ hostPid: process.pid, request: {
      trackingKey: 'launch-record', argv: ['codex'], env: { [HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY]: path }, cwd: testHome,
      launch: { account, runnerBootstrap: { path, bootstrap: issued.authorization.bootstrap! } },
    } });
    await expect(session.admitted).resolves.toBe(true);
    await expect(session.ended).resolves.toMatchObject({ exitCode: 0 });
    expect(received).toEqual(account);
    expect(readBootstrap).toBe(definition.id);
  });

  it('retains peer refusal without ending the Session', async () => {
    const turn = deferred();
    await startHost(async () => { await turn.promise; }, process.pid + 1);
    const ended = add('refused');
    try {
      await expect(endLocalSessionHostSession({ hostPid: process.pid, trackingKey: 'refused' }))
        .resolves.toEqual({ status: 'peer_refused' });
      expect(await settledWithin(ended, 50)).toBe('pending');
    } finally {
      turn.resolve();
      await ended;
    }
  });

  it('saves each Session\'s pending transcript before a planned hand-over exits, without ending the Session', { timeout: 30_000 }, async () => {
    // Update: the newer host replays only what this host never acknowledged, and every chunk this host
    // took is already acknowledged. Its Sessions' pending transcript checkpoints must be saved first.
    const turns = { a: deferred(), b: deferred() };
    const saved: string[] = [];
    const order: string[] = [];
    const session = (key: 'a' | 'b') => async () => {
      onHostedSessionHandover(async () => { await new Promise(resolve => setImmediate(resolve)); saved.push(key); order.push(`save ${key}`); });
      await turns[key].promise;
    };
    await startHost((argv) => session(argv[0] as 'a' | 'b')());
    void add('a'); void add('b');
    await new Promise(resolve => setImmediate(resolve));
    hostExit.mockImplementation(code => { order.push(`exit ${code}`); });

    expect(host!.handOver()).toBe(true);
    await vi.waitFor(() => expect(hostExit).toHaveBeenCalled());
    expect({ saved: [...saved].sort(), exitLast: order.at(-1) }).toEqual({ saved: ['a', 'b'], exitLast: 'exit 75' });
    turns.a.resolve(); turns.b.resolve();
  });

  it('ends only the Session whose runner command failed while another keeps its turn', { timeout: 30_000 }, async () => {
    const turnB = deferred();
    const commands: Record<string, () => Promise<void>> = {
      // The real runner command, failing before any runtime exists (no backend id).
      'session-a': () => runBackendSessionCliCommand({
        context: { args: [], rawArgv: [], terminalRuntime: null },
        backendIdForSessionRuntime: ' ',
        resolveSessionRuntimePreferences: null,
      }),
      'session-b': sessionInTurn(turnB),
    };
    await startHost((argv) => commands[argv[0]!]!());

    const endedB = add('session-b');
    const endedA = add('session-a');

    expect(await settledWithin(endedA, 20_000)).toEqual({ exitCode: 1 });
    expect(processExit).not.toHaveBeenCalled();
    expect(await settledWithin(endedB, 50)).toBe('pending');
    expect(hostExit).not.toHaveBeenCalled();

    turnB.resolve();
    expect(await settledWithin(endedB)).toEqual({ exitCode: 0 });
    expect(hostExit).not.toHaveBeenCalled();
  });

  it('ends only the Session whose own work raised a fatal error, and only on its own end', async () => {
    const turnB = deferred();
    const commands: Record<string, () => Promise<void>> = {
      'session-a': async () => {
        const termination = registerRunnerTerminationHandlers({ process: hostProcess, exit: hostExit, onTerminate: () => undefined });
        // A fatal error raised inside this Session's own work.
        hostProcess.emit('uncaughtException', new Error('Session A failed'));
        await termination.whenTerminated;
        // A terminated runtime never returns from its command on its own.
        await new Promise<void>(() => undefined);
      },
      'session-b': sessionInTurn(turnB),
    };
    await startHost((argv) => commands[argv[0]!]!());

    const endedB = add('session-b');
    const endedA = add('session-a');

    expect(await settledWithin(endedA)).toEqual({ exitCode: 1 });
    expect(await settledWithin(endedB, 50)).toBe('pending');
    expect(hostExit).not.toHaveBeenCalled();
    expect(processExit).not.toHaveBeenCalled();

    // The daemon's Stop of B ends B through the host.
    expect(host!.endSession('session-b')).toEqual({ status: 'termination_requested' });
    expect(await settledWithin(endedB)).toEqual({ exitCode: 0 });
    expect(hostExit).not.toHaveBeenCalled();
  });
});
