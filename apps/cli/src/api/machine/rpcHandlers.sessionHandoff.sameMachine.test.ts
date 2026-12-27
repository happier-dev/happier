import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionHandoffPrepareTargetResultGetResponseSchema, SessionHandoffStartResponseSchema } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';
import { createApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createProviderCliFixture } from '@/testkit/process/providerCliFixture';
import { openSqliteDatabaseSync } from '@/utils/sqlite/sqliteSync';

afterEach(() => { vi.doUnmock('@/configuration'); vi.unstubAllEnvs(); vi.resetModules(); });

async function withLocalHandoff(run: (fixture: Awaited<ReturnType<typeof createFixture>>) => Promise<void>) {
  const root = await mkdtemp(join(os.tmpdir(), 'happier-local-handoff-'));
  try { await run(await createFixture(root)); } finally {
    // A cancelled prepare job can still write its last record while the tree is removed; rm retries ENOTEMPTY.
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function createFixture(root: string) {
  vi.resetModules();
  vi.doMock('@/configuration', async () => {
    const actual = await vi.importActual<typeof import('@/configuration')>('@/configuration');
    return { ...actual, configuration: { ...actual.configuration, activeServerDir: join(root, 'server'), activeServerId: 'local-handoff-test' } };
  });
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'));
  const sourcePath = join(root, 'code');
  const targetPath = join(sourcePath, 'my-app');
  await mkdir(targetPath, { recursive: true });
  const transcript = '{"type":"user","sessionId":"native-session","message":{"role":"user","content":"keep this history"}}\n';
  const transcriptPath = join(root, 'source.jsonl');
  await writeFile(transcriptPath, transcript);
  const registered = new Map<string, (raw: unknown) => unknown>();
  // The registry is the network boundary; domain handlers, stores and provider import/export stay real.
  const rpcHandlerManager = {
    registerHandler: (method: string, handler: (raw: unknown) => unknown) => registered.set(method, handler),
    invokeLocal: async (method: string, raw: unknown) => {
      const handler = registered.get(method);
      if (!handler) throw new Error(`Missing RPC ${method}`);
      return await handler(raw);
    },
  } as unknown as RpcHandlerManager;
  let running = true;
  let stopCount = 0;
  let launchedDirectory: string | undefined;
  let beforeSpawn: ((options: SpawnSessionOptions) => Promise<void>) | undefined;
  const metadata: Record<string, unknown> = { machineId: 'local', path: sourcePath, flavor: 'claude', claudeSessionId: 'native-session', claudeTranscriptPath: transcriptPath };
  const { registerMachineSessionHandoffRpcHandlers } = await import('./rpcHandlers.sessionHandoff');
  registerMachineSessionHandoffRpcHandlers({
    rpcHandlerManager,
    loadSessionMetadata: async () => metadata,
    probeHandoffCapability: async () => ({ protocolVersion: 2, atomicTargetResume: true, targetCleanup: true, sameMachineHandoff: true, existingState: true }),
    stopSessionForHandoff: async () => { stopCount++; const result = running ? 'stopped' : 'already_inactive'; running = false; return result; },
    spawnSessionForHandoff: async (options, hooks) => {
      await hooks.onBeforeRunnerLaunchAccepted?.();
      await beforeSpawn?.(options);
      running = true;
      launchedDirectory = options.directory;
      return { type: 'success', sessionId: 'session', runnerAcceptance: 'newly_accepted' };
    },
  });
  const call = async (method: string, raw: unknown): Promise<unknown> => {
    const handler = registered.get(method);
    if (!handler) throw new Error(`Missing RPC ${method}`);
    return await handler(raw);
  };
  const startRequest = { sessionId: 'session', sourceMachineId: 'local', targetMachineId: 'local', targetPath, sessionStorageMode: 'persisted', preferredTransportStrategies: ['direct_peer'], negotiatedTransportStrategy: 'direct_peer' };
  const startAndPrepare = async (options: Readonly<{ stateTransfer?: 'existing'; targetSessionStorageMode?: 'direct' | 'persisted' }> = {}) => {
    // Load the real catalog before the bounded result wait; transpilation is fixture setup,
    // not native preparation time in the already-loaded daemon.
    if (options.stateTransfer === 'existing') await import('@/backends/catalog');
    const started = SessionHandoffStartResponseSchema.parse(await call(RPC_METHODS.DAEMON_SESSION_HANDOFF_START, { ...startRequest, ...options }));
    await call(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V2, {
      handoffId: started.handoffId, sessionId: 'session', sourceMachineId: 'local', targetMachineId: 'local', targetPath,
      sourceSessionStorageMode: 'persisted', negotiatedTransportStrategy: 'direct_peer', allowServerRoutedFallback: false, endpointCandidates: started.endpointCandidates, handoffMetadataV2: started.handoffMetadataV2,
      ...options,
    });
    const prepared = await vi.waitFor(async () => {
      const response = await call(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V2, { handoffId: started.handoffId, sessionId: 'session' });
      if (response && typeof response === 'object' && 'error' in response) throw new Error(String(response.error));
      return SessionHandoffPrepareTargetResultGetResponseSchema.parse(response);
    }, { timeout: 5000, interval: 10 });
    return { started, prepared };
  };
  return { root, metadata, call, startRequest, startAndPrepare, targetPath, sourcePath, transcript,
    observeSpawn: (observer: NonNullable<typeof beforeSpawn>) => { beforeSpawn = observer; },
    state: () => ({ running, stopCount, launchedDirectory }) };
}

describe('same-machine session handoff', () => {
  it('keeps an unsupported OpenCode source running when capable peers request existing state', async () => {
    await withLocalHandoff(async (fixture) => {
      fixture.metadata.flavor = 'opencode';
      fixture.metadata.opencodeSessionId = 'native-opencode';
      const result = await fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_START, {
        ...fixture.startRequest, targetMachineId: 'other-machine', stateTransfer: 'existing',
      });
      expect(result).toMatchObject({ ok: false, errorCode: 'existing_state_unsupported' });
      expect(fixture.state()).toMatchObject({ running: true, stopCount: 0 });
    });
  });

  it('uses the existing-state lifecycle for a Codex folder move without copying or rewriting native state', async () => {
    await withLocalHandoff(async (fixture) => {
      const codexHome = join(fixture.root, 'codex');
      vi.stubEnv('CODEX_HOME', codexHome);
      vi.stubEnv('CODEX_SQLITE_HOME', codexHome);
      await mkdir(join(codexHome, 'sessions'), { recursive: true });
      const id = '00000000-0000-4000-8000-000000000043';
      const rolloutPath = join(codexHome, 'sessions', `rollout-2026-10-10T12-00-00-${id}.jsonl`);
      await writeFile(rolloutPath, '{}\n');
      const indexPath = join(codexHome, 'state_5.sqlite');
      const database = openSqliteDatabaseSync(indexPath);
      try {
        database.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)');
        database.prepare('INSERT INTO threads (id, rollout_path) VALUES (?, ?)').run(id, rolloutPath);
      } finally {
        database.close();
      }
      Object.assign(fixture.metadata, { flavor: 'codex', codexSessionId: id, codexBackendMode: 'appServer' });
      const beforeIndex = await readFile(indexPath);
      const beforeRollout = await stat(rolloutPath);
      const { started, prepared } = await fixture.startAndPrepare({ stateTransfer: 'existing', targetSessionStorageMode: 'direct' });
      expect(prepared.resume).toMatchObject({ directory: fixture.targetPath, resume: id, transcriptStorage: 'direct' });
      const attempt = { handoffId: started.handoffId, sessionId: 'session', attemptId: 'existing-local-attempt' };
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_RESUME_V2, attempt)).resolves.toMatchObject({ disposition: 'started_for_handoff' });
      await fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_CONFIRM_V2, attempt);
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V2, { ...attempt, mode: 'target' })).resolves.toMatchObject({ status: { status: 'completed' } });
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT, { handoffId: started.handoffId, mode: 'source_cleanup' })).resolves.toMatchObject({ status: { status: 'completed' } });
      expect(fixture.state()).toEqual({ running: true, stopCount: 1, launchedDirectory: fixture.targetPath });
      expect(await readFile(indexPath)).toEqual(beforeIndex);
      expect(await readFile(rolloutPath, 'utf8')).toBe('{}\n');
      expect((await stat(rolloutPath)).mtimeMs).toBe(beforeRollout.mtimeMs);
    });
  });

  it('keeps the resumed runner and native transcript through target commit, source cleanup and retries', async () => {
    await withLocalHandoff(async (fixture) => {
      const { started, prepared } = await fixture.startAndPrepare();
      const attempt = { handoffId: started.handoffId, sessionId: 'session', attemptId: 'local-attempt' };
      expect(prepared.resume).toMatchObject({ directory: fixture.targetPath, resume: 'native-session' });
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_RESUME_V2, attempt)).resolves.toMatchObject({ disposition: 'started_for_handoff' });
      await fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_CONFIRM_V2, attempt);
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V2, { ...attempt, mode: 'target' })).resolves.toMatchObject({ status: { status: 'completed' } });
      for (let retry = 0; retry < 2; retry++) {
        await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT, { handoffId: started.handoffId, mode: 'source_cleanup' })).resolves.toMatchObject({ status: { status: 'completed' } });
      }
      expect(fixture.state()).toEqual({ running: true, stopCount: 1, launchedDirectory: fixture.targetPath });
      const source = prepared.directSource as { configDir: string; projectId: string };
      expect(await readFile(join(source.configDir, 'projects', source.projectId, 'native-session.jsonl'), 'utf8')).toBe(fixture.transcript);
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V2, { handoffId: started.handoffId, sessionId: 'session', reason: 'late-cancel' })).resolves.toMatchObject({ status: { status: 'completed' } });
      expect(fixture.state().running).toBe(true);
    });
  });

  it('uses the imported Claude transcript during target startup and a later persisted resume', async () => {
    await withLocalHandoff(async (fixture) => {
      const { HAPPIER_CLAUDE_PATH } = await createProviderCliFixture(['claude']);
      vi.stubEnv('HAPPIER_CLAUDE_PATH', HAPPIER_CLAUDE_PATH);
      const [{ Session }, { MessageQueue2 }, { resolveSpawnChildEnvironment }, { getProjectPath },
        { buildSessionHandoffTargetMetadata }, { resolveClaudeNativeSessionLogPath }] = await Promise.all([
        import('@/backends/claude/session'),
        import('@/agent/runtime/modeMessageQueue'),
        import('@/daemon/spawn/resolveSpawnChildEnvironment'),
        import('@/backends/claude/utils/path'),
        import('@/session/handoff/orchestration/sessionHandoffTargetBinding'),
        import('@/backends/claude/utils/resolveClaudeNativeSessionLogPath'),
      ]);
      const configDir = join(fixture.root, 'claude');
      const sessionId = 'native-session';
      const sourceProject = getProjectPath(fixture.sourcePath, configDir);
      await mkdir(sourceProject, { recursive: true });
      const sourceTranscript = join(sourceProject, `${sessionId}.jsonl`);
      await writeFile(sourceTranscript, fixture.transcript);
      Object.assign(fixture.metadata, {
        claudeTranscriptPath: sourceTranscript,
        claudeLastAssistantUuid: 'source-assistant',
        claudeLastCheckpointId: 'source-checkpoint',
        directSessionV1: {
          v: 1, providerId: 'claude', machineId: 'local', remoteSessionId: sessionId, linkedAtMs: 1,
          source: { kind: 'claudeConfig', configDir, projectId: basename(sourceProject) },
        },
      });
      const { started, prepared } = await fixture.startAndPrepare({ targetSessionStorageMode: 'persisted' });
      const targetTranscript = await realpath(join(getProjectPath(fixture.targetPath, configDir), `${sessionId}.jsonl`));
      const startupIdentities: ReturnType<InstanceType<typeof Session>['getResumableSessionIdentity']>[] = [];

      fixture.observeSpawn(async (options) => {
        const childEnv = await resolveSpawnChildEnvironment({
          options,
          profileEnvironmentVariables: options.environmentVariables ?? {},
          daemonSpawnHooks: null,
          processEnv: process.env,
          logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
        });
        if (!childEnv.ok) throw new Error(childEnv.errorMessage);
        for (const [key, value] of Object.entries(childEnv.extraEnvForChild)) vi.stubEnv(key, value);
        const session = new Session({
          client: createApiSessionClientFixture({ metadata: createTestMetadata(fixture.metadata) }),
          path: options.directory,
          logPath: join(fixture.root, 'log'),
          sessionId: options.resume ?? null,
          messageQueue: new MessageQueue2(() => ''),
          onModeChange: () => {},
          hookSettingsPath: join(fixture.root, 'hooks.json'),
          startedBy: 'daemon',
        });
        try {
          await session.prepareRecordedResumeTranscript();
          startupIdentities.push(session.getResumableSessionIdentity());
        } finally {
          session.cleanup();
        }
      });

      const attempt = { handoffId: started.handoffId, sessionId: 'session', attemptId: 'claude-transcript-resume' };
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_RESUME_V2, attempt))
        .resolves.toMatchObject({ disposition: 'started_for_handoff' });
      expect(startupIdentities).toEqual([{ sessionId, transcriptPath: targetTranscript }]);
      expect(await readFile(sourceTranscript, 'utf8')).toBe(fixture.transcript);
      expect(fixture.metadata.claudeTranscriptPath).toBe(sourceTranscript);

      const boundMetadata = buildSessionHandoffTargetMetadata({
        metadata: fixture.metadata,
        request: { sessionId: 'session', sourceMachineId: 'local', targetMachineId: 'local', sessionStorageMode: 'persisted' },
        started,
        prepared,
        completedAtMs: 1,
      });
      await expect(resolveClaudeNativeSessionLogPath({ vendorResumeId: sessionId, metadata: boundMetadata }))
        .resolves.toBe(targetTranscript);
      expect(boundMetadata).not.toHaveProperty('claudeLastAssistantUuid');
      expect(boundMetadata).not.toHaveProperty('claudeLastCheckpointId');
    });
  });

  it.each([undefined, ' ', 'same-directory'])('rejects invalid local destination %s before stopping the source', async (destination) => {
    await withLocalHandoff(async (fixture) => {
      const targetPath = destination === 'same-directory' ? join(fixture.sourcePath, 'my-app', '..') : destination;
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_START, { ...fixture.startRequest, targetPath })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_target_path' });
      expect(fixture.state()).toMatchObject({ running: true, stopCount: 0 });
    });
  });

  it('aborts the source-only stage through the same v2 owner before a target job exists', async () => {
    await withLocalHandoff(async (fixture) => {
      const started = SessionHandoffStartResponseSchema.parse(await fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_START, fixture.startRequest));
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V2, { handoffId: started.handoffId, sessionId: 'session', reason: 'cancel' })).resolves.toMatchObject({ status: { status: 'aborted' } });
      expect(fixture.state()).toMatchObject({ running: false, stopCount: 1 });
    });
  });

  it('cancels a local prepare job before its v2 runner ownership is created', async () => {
    await withLocalHandoff(async (fixture) => {
      const started = SessionHandoffStartResponseSchema.parse(await fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_START, fixture.startRequest));
      await fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V2, {
        handoffId: started.handoffId, sessionId: 'session', sourceMachineId: 'local', targetMachineId: 'local', targetPath: fixture.targetPath,
        sourceSessionStorageMode: 'persisted', negotiatedTransportStrategy: 'direct_peer', allowServerRoutedFallback: false, endpointCandidates: started.endpointCandidates, handoffMetadataV2: started.handoffMetadataV2,
      });
      const abort = { handoffId: started.handoffId, sessionId: 'session', reason: 'cancel' };
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V2, abort)).resolves.toMatchObject({ status: { status: 'aborted' } });
      await expect(fixture.call(RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V2, abort)).resolves.toMatchObject({ status: { status: 'aborted' } });
      expect(fixture.state()).toMatchObject({ running: false, stopCount: 1 });
    });
  });
});
