import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { accountSettingsParse } from '@happier-dev/protocol';
import { writeFakeCodexAppServerThreadListScript } from '@/backends/codex/appServer/testkit/fakeCodexAppServer';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { withTempDir } from '@/testkit/fs/tempDir';
import type { SpawnSessionOptions, SpawnSessionResult, SpawnSessionRunnerAcceptanceHooks } from '@/rpc/handlers/registerSessionHandlers';
import type { RpcHandlerMap, RpcHandlerRegistrar } from '@/api/rpc/types';

const readCredentialsMock = vi.fn();
const fetchSessionByIdMock = vi.fn();
const commitSessionStoredMessageMock = vi.fn();
const updateSessionMetadataWithRetryMock = vi.fn();

const historyState = vi.hoisted(() => ({ serverDir: '/tmp/happier-test-active-server', homeDir: '/tmp/happier-test-home' }));

vi.mock('@/configuration', () => ({
  configuration: {
    get activeServerDir() { return historyState.serverDir; },
    get happyHomeDir() { return historyState.homeDir; },
    daemonStateFile: '/tmp/happier-test-home/daemon.state.json',
    logsDir: '/tmp',
    isDaemonProcess: false,
  },
}));

vi.mock('@/persistence', () => ({
  readCredentials: (...args: unknown[]) => readCredentialsMock(...args),
}));

vi.mock('@/session/transport/http/sessionsHttp', async () => {
  const actual = await vi.importActual<typeof import('@/session/transport/http/sessionsHttp')>('@/session/transport/http/sessionsHttp');
  return {
    ...actual,
    fetchSessionById: (...args: unknown[]) => fetchSessionByIdMock(...args),
    commitSessionStoredMessage: (...args: unknown[]) => commitSessionStoredMessageMock(...args),
  };
});

vi.mock('@/session/metadata/updateSessionMetadataWithRetry', () => ({
  updateSessionMetadataWithRetry: (...args: unknown[]) => updateSessionMetadataWithRetryMock(...args),
}));

import { registerMachineDirectSessionsRpcHandlers } from './rpcHandlers.directSessions';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';

function registerWithActionOperations(params: Parameters<typeof registerMachineDirectSessionsRpcHandlers>[0]) {
  const runner = createActionOperationRunner({ store: createActionOperationStore() });
  registerMachineDirectSessionsRpcHandlers({ ...params, actionOperations: {
    runner, getScope: async () => ({ accountId: 'account-1', machineId: 'm1' }),
  } });
}

function jsonlLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

describe('registerMachineDirectSessionsRpcHandlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    historyState.homeDir = '/tmp/happier-test-home';
  });

  it('previews shortening, rejects a stale approval and snoozes local logs without deleting them', () =>
    withTempDir('happier-direct-claude-history-', async configDir => {
      vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
      historyState.serverDir = configDir;
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      const dayMs = 86_400_000;
      const project = join(configDir, 'projects', 'project');
      const log = join(project, 'session.jsonl');
      const settingsPath = join(configDir, 'settings.json');
      try {
        await mkdir(project, { recursive: true });
        await writeFile(log, '{"type":"user"}\n');
        await utimes(log, new Date(now), new Date(now - 20 * dayMs));
        const activityMs = (await stat(log)).mtimeMs;
        await writeFile(settingsPath, '{"cleanupPeriodDays":30}');
        setActiveAccountSettingsSnapshot({
          source: 'network', settings: accountSettingsParse({ claudeSessionRetentionV1: null }),
          settingsVersion: 1, loadedAtMs: 0, settingsSecretsReadKeys: [],
        });
        const handlers: RpcHandlerMap = new Map();
        const publishKeptDueAtMs = vi.fn(async (_dueAtMs: number | null) => {});
        registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager: {
          registerHandler: (name, handler) => { handlers.set(name, handler); },
        }, publishKeptDueAtMs });
        const run = handlers.get(RPC_METHODS.DAEMON_LOCAL_HISTORY)!;
        const target = { providerId: 'claude', source: { kind: 'claudeConfig' } };
        const items = [{ remoteSessionId: 'session', projectId: 'project' }];
        expect(await run({ ...target, operation: 'retention.preview', days: 14 })).toMatchObject({
          ok: true, preview: { currentDays: 30, affectedCount: 1, shortening: true },
        });
        await writeFile(settingsPath, '{"cleanupPeriodDays":40}');
        expect(await run({ ...target, operation: 'retention.set', days: 14, expectedCurrentDays: 30 }))
          .toEqual({ ok: false, errorCode: 'retention_changed' });
        expect(await run({ ...target, operation: 'retention.set', days: 14, expectedCurrentDays: 40 }))
          .toMatchObject({ ok: true, retention: { currentDays: 14 } });
        expect(await run({ ...target, operation: 'keep', items })).toMatchObject({ ok: true, changed: 1, due: [] });
        const { mtimeMs } = await stat(log);
        expect(mtimeMs).toBeGreaterThan(now - 1000);
        const keptPath = join(configDir, 'daemon', 'agent-sessions-kept.json');
        if (process.platform !== 'win32') expect((await stat(keptPath)).mode & 0o777).toBe(0o600);
        expect(JSON.parse(await readFile(keptPath, 'utf8'))).toEqual([expect.objectContaining({
          agentId: 'claude', sourceKey: expect.any(String), remoteSessionId: 'session',
          activityMs, keptMs: now, touchedMtimeMs: mtimeMs,
        })]);
        expect(publishKeptDueAtMs).toHaveBeenLastCalledWith(mtimeMs + 7 * dayMs);
        const legacyRetention = handlers.get(RPC_METHODS.DAEMON_DIRECT_SESSION_RETENTION)!;
        expect(await legacyRetention({ ...target, operation: 'write', days: 15 })).toMatchObject({
          ok: true, retention: { currentDays: 15 },
        });
        expect(publishKeptDueAtMs).toHaveBeenLastCalledWith(mtimeMs + 8 * dayMs);
        clock.mockReturnValue(now + 8 * dayMs);
        expect(await run({ ...target, operation: 'due.list' })).toMatchObject({
          ok: true, due: [{ ...items[0], activityMs, leavesAt: mtimeMs + 15 * dayMs }],
        });
        expect(await run({ ...target, operation: 'letGo', items })).toMatchObject({ ok: true, changed: 1, due: [], keptDueAtMs: null });
        expect((await stat(log)).mtimeMs).toBe(mtimeMs);
        expect(publishKeptDueAtMs).toHaveBeenLastCalledWith(null);
        expect(await readFile(log, 'utf8')).toBe('{"type":"user"}\n');
        expect(await run({ ...target, operation: 'keep', items })).toMatchObject({ ok: true, changed: 1 });
        await appendFile(log, '{"type":"assistant"}\n');
        expect(await run({ ...target, operation: 'due.list' })).toMatchObject({ ok: true, due: [], keptDueAtMs: null });
        expect(JSON.parse(await readFile(keptPath, 'utf8'))).toEqual([]);
        expect(await run({ ...target, operation: 'keep', items: [{ remoteSessionId: '../outside' }] }))
          .toEqual({ ok: false, errorCode: 'invalid_request' });
      } finally {
        clock.mockRestore();
        resetActiveAccountSettingsSnapshotForTests();
        vi.unstubAllEnvs();
        historyState.serverDir = '/tmp/happier-test-active-server';
      }
    }));

  it('writes Never only to the selected machine Claude config when its legacy policy is unmanaged', () =>
    withTempDir('happier-direct-claude-retention-', async configDir => {
      vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
      const path = join(configDir, 'settings.json');
      await writeFile(path, '{"theme":"dark","cleanupPeriodDays":30}\n');
      const handlers: RpcHandlerMap = new Map();
      registerMachineDirectSessionsRpcHandlers({
        rpcHandlerManager: {
          registerHandler: (name, handler) => { handlers.set(name, handler); },
        },
      });
      const retain = handlers.get(RPC_METHODS.DAEMON_DIRECT_SESSION_RETENTION)!;
      const req = { providerId: 'claude', source: { kind: 'claudeConfig' } };
      const publish = (settings: Parameters<typeof accountSettingsParse>[0]) => setActiveAccountSettingsSnapshot({
        source: 'network', settings: accountSettingsParse(settings), settingsVersion: 1, loadedAtMs: 0, settingsSecretsReadKeys: [],
      });
      try {
        publish({ claudeSessionRetentionV1: { mode: 'days', days: 30 } });
        expect(await retain({ ...req, operation: 'write', days: 'never' }))
          .toMatchObject({ ok: true, retention: { currentDays: 30, writable: false, blockedReason: 'accountPolicy' } });
        expect(await retain({ ...req, operation: 'write', days: 0 })).toEqual({ ok: false, errorCode: 'invalid_request' });
        expect(await readFile(path, 'utf8')).toBe('{"theme":"dark","cleanupPeriodDays":30}\n');
        publish({ claudeSessionRetentionV1: null });
        expect(await retain({ ...req, operation: 'read' })).toMatchObject({ ok: true, retention: { currentDays: 30, writable: true } });
        expect(await retain({ ...req, operation: 'write', days: 'never' }))
          .toMatchObject({ ok: true, retention: { currentDays: 36500, never: true } });
        expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ theme: 'dark', cleanupPeriodDays: 36500 });
      } finally {
        resetActiveAccountSettingsSnapshotForTests();
        vi.unstubAllEnvs();
      }
    }));

  it('takes over a direct claude session using provider cwd and config dir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-takeover-'));
    const configDir = join(root, '.claude');
    const sessionFile = join(configDir, 'projects', 'proj-a', 'sess-claude-direct.jsonl');
    await mkdir(join(configDir, 'projects', 'proj-a'), { recursive: true });
    const resolvedConfigDir = await realpath(configDir).catch(() => configDir);
    await writeFile(
      sessionFile,
      [
        jsonlLine({
          type: 'queue-operation',
          operation: 'enqueue',
          sessionId: 'sess-claude-direct',
        }),
        jsonlLine({
          type: 'queue-operation',
          operation: 'dequeue',
          sessionId: 'sess-claude-direct',
        }),
        jsonlLine({
          type: 'user',
          uuid: 'u1',
          cwd: '/tmp/direct-claude-worktree',
          message: { content: 'hello' },
        }),
      ].join(''),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValueOnce({
      id: 'sess_happy_direct',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        claudeSessionId: 'sess-claude-direct',
        directSessionV1: {
          v: 1,
          providerId: 'claude',
          machineId: 'm1',
          remoteSessionId: 'sess-claude-direct',
          source: { kind: 'claudeConfig', configDir, projectId: 'proj-a' },
          linkedAtMs: Date.now(),
        },
      }),
    });

    const spawnSession = vi.fn(async (_options: SpawnSessionOptions): Promise<SpawnSessionResult> => ({
      type: 'success',
      sessionId: 'sess_happy_direct',
    }));
    const stopSession = vi.fn(async () => true);
    const registered = new Map<string, (params: unknown) => Promise<unknown>>();
    const rpcHandlerManager: RpcHandlerRegistrar = {
      registerHandler: (method, handler) => {
        // The registrar validates each method-specific handler before this heterogeneous test
        // map erases its key.
        registered.set(method, async (params) => handler(params as never));
      },
    };

    registerWithActionOperations({ rpcHandlerManager, spawnSession, stopSession });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER);
    expect(handler).toBeDefined();

    const terminal = { mode: 'tmux', tmux: { sessionName: 'takeover', isolated: true, tmpDir: '/tmp/takeover-tmux' } };
    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_direct',
      terminal,
    });

    expect(res).toEqual({ ok: true });
    expect(stopSession).not.toHaveBeenCalled();
    expect(spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({
        terminal,
        directory: '/tmp/direct-claude-worktree',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: 'sess_happy_direct',
        resume: 'sess-claude-direct',
        approvedNewDirectoryCreation: true,
        transcriptStorage: 'direct',
        environmentVariables: { CLAUDE_CONFIG_DIR: resolvedConfigDir },
      }),
    );
  });

  it.skipIf(process.platform === 'win32')('returns a workspace selection error before takeover and uses the selected directory on retry', async () => {
    await withTempDir('happier-direct-claude-workspace-', async (directory) => {
      readCredentialsMock.mockResolvedValue({
        token: 'token-direct',
        encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
      });
      fetchSessionByIdMock.mockResolvedValue({
        id: 'sess_happy_direct',
        metadataVersion: 1,
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          path: 'C:\\Users\\me\\work',
          machineId: 'm1',
          flavor: 'claude',
          claudeSessionId: 'sess-claude-direct',
          directSessionV1: {
            v: 1,
            providerId: 'claude',
            machineId: 'm1',
            remoteSessionId: 'sess-claude-direct',
            source: { kind: 'claudeConfig' },
            linkedAtMs: 1,
          },
        }),
      });
      const spawnSession = vi.fn(async (_options: SpawnSessionOptions): Promise<SpawnSessionResult> => ({
        type: 'success',
        sessionId: 'sess_happy_direct',
      }));
      const stopSession = vi.fn(async () => true);
      const handlers: RpcHandlerMap = new Map();
      registerWithActionOperations({
        rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
        spawnSession,
        stopSession,
      });
      const takeover = handlers.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER)!;
      const request = { machineId: 'm1', sessionId: 'sess_happy_direct' };

      expect(await takeover(request)).toMatchObject({
        ok: false,
        errorDetail: { kind: 'workspace_path_platform_mismatch' },
      });
      expect(spawnSession).not.toHaveBeenCalled();
      expect(stopSession).not.toHaveBeenCalled();

      expect(await takeover({ ...request, workspaceDirectory: directory })).toEqual({ ok: true });
      expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
        directory,
        existingSessionId: request.sessionId,
        resume: 'sess-claude-direct',
        attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
      }));

      historyState.homeDir = directory;
      const markerDir = join(directory, 'tmp', 'daemon-sessions');
      await mkdir(markerDir, { recursive: true });
      await writeFile(join(markerDir, `pid-${process.pid}.json`), JSON.stringify({
        pid: process.pid,
        happySessionId: request.sessionId,
        happyHomeDir: directory,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        flavor: 'claude',
        metadata: { flavor: 'claude', claudeSessionId: 'sess-claude-direct' },
      }));
      spawnSession.mockClear();
      expect(await takeover(request)).toEqual({ ok: true });
      expect(spawnSession).not.toHaveBeenCalled();

      // The daemon, which knows the live runner's workspace, refused adoption.
      spawnSession.mockResolvedValueOnce({ type: 'error', errorCode: 'INVALID_REQUEST', errorMessage: 'Runner uses a different workspace' });
      expect(await takeover({ ...request, workspaceDirectory: directory })).toMatchObject({ ok: false });
      expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
        directory, existingSessionId: request.sessionId, approvedNewDirectoryCreation: false,
      }));
      expect(stopSession).not.toHaveBeenCalled();

      const linkedSession = await fetchSessionByIdMock();
      fetchSessionByIdMock.mockResolvedValue({
        ...linkedSession,
        metadata: JSON.stringify({ ...JSON.parse(linkedSession.metadata), path: directory }),
      });
      expect(await takeover({ ...request, workspaceDirectory: directory + '/' })).toEqual({ ok: true });
      const differentDirectory = join(directory, 'elsewhere');
      await mkdir(differentDirectory);
      expect(await takeover({ ...request, workspaceDirectory: differentDirectory })).toMatchObject({
        ok: false, errorCode: 'invalid_request',
      });
    });
  });

  it('takes over a direct pi session using header cwd and the configured agent dir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-takeover-pi-'));
    const agentDir = join(root, '.pi', 'agent');
    const cwd = '/tmp/direct-pi-worktree';
    const sessionsDir = join(agentDir, 'sessions', '--tmp-direct-pi-worktree--');
    await mkdir(sessionsDir, { recursive: true });
    const piSessionId = '019f4a42-4617-767a-8e7c-189b454a0352';
    const sessionFile = join(sessionsDir, `2024-12-03T14-00-00-000Z_${piSessionId}.jsonl`);
    await writeFile(
      sessionFile,
      [
        jsonlLine({ type: 'session', id: piSessionId, timestamp: '2024-12-03T14:00:00.000Z', cwd, version: 3 }),
        jsonlLine({
          type: 'message',
          id: 'm1',
          parentId: null,
          timestamp: '2024-12-03T14:00:01.000Z',
          message: { role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: Date.parse('2024-12-03T14:00:01.000Z') },
        }),
      ].join(''),
      'utf8',
    );
    const resolvedAgentDir = await realpath(agentDir).catch(() => agentDir);
    vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValueOnce({
      id: 'sess_happy_direct_pi',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '/tmp/stale-linked-pi-worktree',
        machineId: 'm1',
        flavor: 'pi',
        piSessionId,
        directSessionV1: {
          v: 1,
          providerId: 'pi',
          machineId: 'm1',
          remoteSessionId: piSessionId,
          source: { kind: 'piAgentDir' },
          linkedAtMs: Date.now(),
        },
      }),
    });

    const spawnSession = vi.fn(async (_options: SpawnSessionOptions): Promise<SpawnSessionResult> => ({
      type: 'success',
      sessionId: 'sess_happy_direct_pi',
    }));
    const stopSession = vi.fn(async () => true);
    const registered = new Map<string, (params: unknown) => Promise<unknown>>();
    const rpcHandlerManager: RpcHandlerRegistrar = {
      registerHandler: (method, handler) => {
        // The registrar validates each method-specific handler before this heterogeneous test
        // map erases its key.
        registered.set(method, async (params) => handler(params as never));
      },
    };

    const markerDir = join('/tmp/happier-test-home', 'tmp', 'daemon-sessions');
    const markerPath = join(markerDir, `pid-${process.pid}.json`);
    await mkdir(markerDir, { recursive: true });
    await writeFile(markerPath, JSON.stringify({
      pid: process.pid,
      happySessionId: 'sess_existing_pi_owner',
      happyHomeDir: '/tmp/happier-test-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      flavor: 'pi',
      metadata: { flavor: 'pi', piSessionId },
    }), 'utf8');

    try {
      registerWithActionOperations({ rpcHandlerManager, spawnSession, stopSession });

      const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER);
      expect(handler).toBeDefined();

      const res = await handler!({
        machineId: 'm1',
        sessionId: 'sess_happy_direct_pi',
        forceStop: true,
      }) as { ok: boolean };

      expect(res).toEqual({ ok: true });
      expect(stopSession).toHaveBeenCalledWith('sess_existing_pi_owner');
      expect(spawnSession).toHaveBeenCalledWith(
        expect.objectContaining({
          directory: cwd,
          backendTarget: { kind: 'builtInAgent', agentId: 'pi' },
          existingSessionId: 'sess_happy_direct_pi',
          resume: piSessionId,
          approvedNewDirectoryCreation: true,
          transcriptStorage: 'direct',
          environmentVariables: expect.objectContaining({ PI_CODING_AGENT_DIR: resolvedAgentDir }),
        }),
      );
      expect(stopSession.mock.invocationCallOrder[0]).toBeLessThan(spawnSession.mock.invocationCallOrder[0]);
    } finally {
      await rm(markerPath, { force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  it('requires forceStop before taking over when a trusted local runner still owns the provider session', async () => {
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '/tmp/claude-direct');
    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValueOnce({
      id: 'sess_happy_direct_force',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '/tmp/direct-claude-worktree',
        machineId: 'm1',
        flavor: 'claude',
        claudeSessionId: 'remote_force_stop',
        directSessionV1: {
          v: 1,
          providerId: 'claude',
          machineId: 'm1',
          remoteSessionId: 'remote_force_stop',
          source: { kind: 'claudeConfig', configDir: '/tmp/claude-direct', projectId: null },
          linkedAtMs: Date.now(),
        },
      }),
    });

    const markerDir = join('/tmp/happier-test-home', 'tmp', 'daemon-sessions');
    const markerPath = join(markerDir, `pid-${process.pid}.json`);
    await mkdir(markerDir, { recursive: true });
    await writeFile(markerPath, JSON.stringify({
      pid: process.pid,
      happySessionId: 'sess_other_runner',
      happyHomeDir: '/tmp/happier-test-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      flavor: 'claude',
      metadata: { flavor: 'claude', claudeSessionId: 'remote_force_stop' },
    }), 'utf8');

    const spawnSession = vi.fn(async (_options: SpawnSessionOptions): Promise<SpawnSessionResult> => ({
      type: 'success',
      sessionId: 'sess_happy_direct_force',
    }));
    const stopSession = vi.fn(async () => true);
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    try {
      registerWithActionOperations({ rpcHandlerManager, spawnSession, stopSession });

      const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER);
      expect(handler).toBeDefined();

      const res = await handler!({
        machineId: 'm1',
        sessionId: 'sess_happy_direct_force',
      });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe('invalid_request');
      expect(String(res.error)).toContain('force');
      expect(stopSession).not.toHaveBeenCalled();
      expect(spawnSession).not.toHaveBeenCalled();
    } finally {
      await rm(markerPath, { force: true });
    }
  });

  it.each(['launch', 'adoption'] as const)('imports transcript before runner %s and flips persisted metadata afterwards', async (disposition) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-persist-'));
    const configDir = join(root, '.claude');
    const sessionFile = join(configDir, 'projects', 'proj-persist', 'sess-claude-persist.jsonl');
    await mkdir(join(configDir, 'projects', 'proj-persist'), { recursive: true });
    await writeFile(
      sessionFile,
      [
        jsonlLine({
          type: 'queue-operation',
          operation: 'enqueue',
          sessionId: 'sess-claude-persist',
        }),
        jsonlLine({
          type: 'queue-operation',
          operation: 'dequeue',
          sessionId: 'sess-claude-persist',
        }),
        jsonlLine({
          type: 'user',
          uuid: 'u1',
          cwd: '/tmp/direct-claude-persist-worktree',
          message: { content: 'hello' },
        }),
        jsonlLine({
          type: 'assistant',
          uuid: 'a1',
          cwd: '/tmp/direct-claude-persist-worktree',
          message: { model: 'm', content: [] },
        }),
      ].join(''),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    const metadata = {
      path: '',
      machineId: 'm1',
      flavor: 'claude',
      claudeSessionId: 'sess-claude-persist',
      directSessionV1: {
        v: 1,
        providerId: 'claude',
        machineId: 'm1',
        remoteSessionId: 'sess-claude-persist',
        source: { kind: 'claudeConfig', configDir, projectId: 'proj-persist' },
        linkedAtMs: Date.now(),
      },
    };

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValueOnce({
      id: 'sess_happy_persist',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify(metadata),
    });
    commitSessionStoredMessageMock.mockResolvedValue({
      didWrite: true,
      messageId: 'msg-1',
      seq: 1,
      createdAt: Date.now(),
    });
    updateSessionMetadataWithRetryMock.mockImplementation(async ({ updater }: { updater: (current: Record<string, unknown>) => Record<string, unknown> }) => ({
      version: 2,
      metadata: updater(metadata),
    }));

    const spawnSession = vi.fn(async (
      _options: SpawnSessionOptions,
      hooks?: SpawnSessionRunnerAcceptanceHooks,
    ): Promise<SpawnSessionResult> => {
      if (disposition === 'launch') await hooks?.onBeforeRunnerLaunchAccepted();
      else await hooks?.onBeforeExistingRunnerAccepted?.();
      return { type: 'success', sessionId: 'sess_happy_persist' };
    });
    const stopSession = vi.fn(async () => true);
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerWithActionOperations({ rpcHandlerManager, spawnSession, stopSession });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_PERSIST);
    expect(handler).toBeDefined();

    const terminal = { mode: 'tmux', tmux: { sessionName: '', isolated: false, tmpDir: null } };
    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_persist',
      terminal,
    });

    expect(res).toEqual({ ok: true, converted: true });
    expect(commitSessionStoredMessageMock).toHaveBeenCalledTimes(2);
    expect(spawnSession).toHaveBeenCalledTimes(1);
    expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
    expect(spawnSession.mock.invocationCallOrder[0]).toBeLessThan(updateSessionMetadataWithRetryMock.mock.invocationCallOrder[0]);
    expect(spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({
        terminal,
        directory: '/tmp/direct-claude-persist-worktree',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: 'sess_happy_persist',
        resume: 'sess-claude-persist',
        approvedNewDirectoryCreation: true,
      }),
      expect.any(Object),
    );
    expect(spawnSession.mock.calls[0]?.[0].transcriptStorage).toBe('persisted');
    const metadataUpdateArgs = updateSessionMetadataWithRetryMock.mock.calls[0]?.[0];
    const updatedMetadata = metadataUpdateArgs?.updater?.(metadata);
    expect(updatedMetadata.directSessionV1).toBeUndefined();
    expect(updatedMetadata.path).toBe('/tmp/direct-claude-persist-worktree');
    expect(updatedMetadata.externalHistoryImportV1).toMatchObject({
      v: 1,
      providerId: 'claude',
      remoteSessionId: 'sess-claude-persist',
      source: { kind: 'claudeConfig', projectId: 'proj-persist' },
    });
  });

  it.each([
    { targetConflict: false, expectedWrites: 2 },
    ...(process.platform === 'win32' ? [] : [{ targetConflict: true, expectedWrites: 0 }]),
  ])('keeps the direct link and commits $expectedWrites messages when spawn fails (workspace conflict: $targetConflict)', async ({ targetConflict, expectedWrites }) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-persist-fail-'));
    const configDir = join(root, '.claude');
    const sessionFile = join(configDir, 'projects', 'proj-persist', 'sess-claude-persist.jsonl');
    await mkdir(join(configDir, 'projects', 'proj-persist'), { recursive: true });
    await writeFile(
      sessionFile,
      [
        jsonlLine({ type: 'user', uuid: 'u1', cwd: '/tmp/direct-claude-persist-worktree', message: { content: 'hello' } }),
        jsonlLine({ type: 'assistant', uuid: 'a1', cwd: '/tmp/direct-claude-persist-worktree', message: { model: 'm', content: [] } }),
      ].join(''),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    const workspaceDirectory = join(root, 'selected');
    await mkdir(workspaceDirectory);
    const metadata = {
      path: targetConflict ? 'C:\\Users\\me\\work' : '',
      machineId: 'm1',
      flavor: 'claude',
      claudeSessionId: 'sess-claude-persist',
      directSessionV1: {
        v: 1,
        providerId: 'claude',
        machineId: 'm1',
        remoteSessionId: 'sess-claude-persist',
        source: { kind: 'claudeConfig', configDir, projectId: 'proj-persist' },
        linkedAtMs: Date.now(),
      },
    };

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValueOnce({
      id: 'sess_happy_persist',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify(metadata),
    });
    commitSessionStoredMessageMock.mockResolvedValue({
      didWrite: true,
      messageId: 'msg-1',
      seq: 1,
      createdAt: Date.now(),
    });

    const spawnSession = vi.fn(async (
      _options: SpawnSessionOptions,
      hooks?: SpawnSessionRunnerAcceptanceHooks,
    ): Promise<SpawnSessionResult> => {
      if (!targetConflict) await hooks?.onBeforeRunnerLaunchAccepted();
      return {
        type: 'error',
        errorCode: targetConflict ? 'INVALID_REQUEST' : 'UNEXPECTED',
        errorMessage: 'persisted_spawn_failed',
      };
    });
    const stopSession = vi.fn(async () => true);
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerWithActionOperations({ rpcHandlerManager, spawnSession, stopSession });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_PERSIST);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_persist',
      ...(targetConflict ? { workspaceDirectory } : {}),
    });

    expect(res).toEqual({ ok: false, errorCode: 'internal_error', error: 'persisted_spawn_failed' });
    expect(commitSessionStoredMessageMock).toHaveBeenCalledTimes(expectedWrites);
    expect(spawnSession).toHaveBeenCalledTimes(1);
    expect(updateSessionMetadataWithRetryMock).not.toHaveBeenCalled();
  });

  it('dispatches candidates.list to the claude adapter', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-'));
    const configDir = join(root, '.claude');
    const sessionFile = join(configDir, 'projects', 'proj-a', 'sess-1.jsonl');
    await mkdir(join(configDir, 'projects', 'proj-a'), { recursive: true });
    await writeFile(sessionFile, jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }), 'utf8');
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      providerId: 'claude',
      source: { kind: 'claudeConfig', configDir, projectId: null },
      limit: 10,
    });

    expect(res.ok).toBe(true);
    expect(res.candidates.map((c: any) => c.remoteSessionId)).toEqual(['sess-1']);
  });

  it('advertises ACP session listing as resume-only without granting adjacent direct-session operations', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const capability = registered.get('daemon.directSessions.acpSessionList.capability.get');
    expect(capability).toBeDefined();
    await expect(capability!({})).resolves.toEqual({
      ok: true,
      capability: 'acp_session_list_v1',
      protocolVersion: 1,
      sourceKind: 'acpSessionList',
      resumeOnly: true,
    });
    await expect(capability!({ unexpected: true })).resolves.toEqual(expect.objectContaining({
      ok: false,
      errorCode: 'invalid_request',
    }));
  });

  it('dispatches transcript.page to the claude adapter', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-page-'));
    const configDir = join(root, '.claude');
    const sessionFile = join(configDir, 'projects', 'proj-a', 'sess-1.jsonl');
    await mkdir(join(configDir, 'projects', 'proj-a'), { recursive: true });
    await writeFile(
      sessionFile,
      [jsonlLine({ type: 'user', uuid: 'u1', message: { content: 'hello' } }), jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } })].join(''),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_PAGE);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      providerId: 'claude',
      remoteSessionId: 'sess-1',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-a' },
      direction: 'older',
      maxItems: 10,
      maxBytes: 1024 * 1024,
    });

    expect(res.ok).toBe(true);
    expect(res.items.length).toBeGreaterThanOrEqual(2);
    expect(res.items[0].raw.role).toBe('user');
    expect(res.tailCursor).toBeTruthy();
    const readAfter = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_READ_AFTER);
    expect(await readAfter!({
      machineId: 'm1', providerId: 'claude', remoteSessionId: 'sess-1',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-a' }, cursor: 'invalid-cursor',
    })).toMatchObject({ ok: true, truncated: true, truncationReason: 'source_discontinuity' });
  });

  it('rejects provider/source mismatches as invalid_request', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      providerId: 'codex',
      source: { kind: 'claudeConfig', configDir: '/tmp', projectId: null },
      limit: 10,
    });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('invalid_request');
  });

  it('rejects claude source overrides outside the configured config dir', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '/safe/.claude');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      providerId: 'claude',
      source: { kind: 'claudeConfig', configDir: '/tmp/rogue-claude', projectId: null },
      limit: 10,
    });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('invalid_request');
    expect(String(res.error)).toContain('source');
  });

  it('rejects taking over a linked claude direct session when metadata points at an unconfigured config dir', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '/safe/.claude');

    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-takeover-rogue-'));
    const rogueConfigDir = join(root, '.claude-rogue');
    const sessionFile = join(rogueConfigDir, 'projects', 'proj-rogue', 'sess-rogue.jsonl');
    await mkdir(join(rogueConfigDir, 'projects', 'proj-rogue'), { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({
        type: 'user',
        uuid: 'u-rogue',
        cwd: '/tmp/rogue-claude-worktree',
        message: { content: 'hello from rogue source' },
      }),
      'utf8',
    );

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValueOnce({
      id: 'sess_happy_rogue',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        claudeSessionId: 'sess-rogue',
        directSessionV1: {
          v: 1,
          providerId: 'claude',
          machineId: 'm1',
          remoteSessionId: 'sess-rogue',
          source: { kind: 'claudeConfig', configDir: rogueConfigDir, projectId: 'proj-rogue' },
          linkedAtMs: Date.now(),
        },
      }),
    });

    const spawnSession = vi.fn(async (_options: SpawnSessionOptions): Promise<SpawnSessionResult> => ({
      type: 'success',
      sessionId: 'sess_happy_rogue',
    }));
    const stopSession = vi.fn(async () => true);
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerWithActionOperations({ rpcHandlerManager, spawnSession, stopSession });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_rogue',
    });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('invalid_request');
    expect(String(res.error)).toContain('source');
    expect(spawnSession).not.toHaveBeenCalled();
    expect(stopSession).not.toHaveBeenCalled();
  });

  it('reports canTakeOverPersist=false when a linked direct session cannot be resumed safely', async () => {
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '/tmp/claude-direct-status');
    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValueOnce({
      id: 'sess_happy_direct_status',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        claudeSessionId: 'sess-claude-status',
        directSessionV1: {
          v: 1,
          providerId: 'claude',
          machineId: 'm1',
          remoteSessionId: 'sess-claude-status',
          source: { kind: 'claudeConfig', configDir: '/tmp/claude-direct-status', projectId: 'missing-project' },
          linkedAtMs: Date.now(),
        },
      }),
    });

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_direct_status',
      providerId: 'claude',
      remoteSessionId: 'sess-claude-status',
      source: { kind: 'claudeConfig', configDir: '/tmp/claude-direct-status', projectId: 'missing-project' },
    });

    expect(res.ok).toBe(true);
    expect(res.canTakeOverPersist).toBe(false);
  });

  it('marks claude sessions with recent file activity as active_recently', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-status-'));
    const configDir = join(root, '.claude');
    const sessionFile = join(configDir, 'projects', 'proj-a', 'sess-1.jsonl');
    await mkdir(join(configDir, 'projects', 'proj-a'), { recursive: true });
    await writeFile(sessionFile, jsonlLine({ type: 'user', uuid: 'u1', message: { content: 'hello' } }), 'utf8');
    const expectedMtimeMs = Math.trunc((await stat(sessionFile)).mtimeMs);
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_1',
      providerId: 'claude',
      remoteSessionId: 'sess-1',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-a' },
    });

    expect(res.ok).toBe(true);
    expect(res.activity).toBe('active_recently');
    expect(typeof res.lastKnownActivityAtMs).toBe('number');
    expect(res.lastKnownActivityAtMs).toBe(expectedMtimeMs);
  });

  it('marks codex sessions with recent rollout activity as active_recently', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-status-codex-'));
    const codexHome = join(root, '.codex');
    const rolloutFile = join(codexHome, 'sessions', 'rollout-2026-03-05T00-00-00-remote_123.jsonl');
    await mkdir(join(codexHome, 'sessions'), { recursive: true });
    await writeFile(rolloutFile, jsonlLine({ any: 'line' }), 'utf8');
    const expectedMtimeMs = Math.trunc((await stat(rolloutFile)).mtimeMs);
    vi.stubEnv('CODEX_HOME', codexHome);

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_2',
      providerId: 'codex',
      remoteSessionId: 'remote_123',
      source: { kind: 'codexHome', home: 'user' },
    });

    expect(res.ok).toBe(true);
    expect(res.activity).toBe('active_recently');
    expect(res.lastKnownActivityAtMs).toBe(expectedMtimeMs);
  });

  it('marks app-server codex sessions as active_recently from thread metadata when no rollout file exists', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-status-codex-app-server-'));
    const codexHome = join(root, '.codex');
    const nowUpdatedAtMs = Date.now();
    const nowUpdatedAtSeconds = nowUpdatedAtMs / 1000;
    await mkdir(codexHome, { recursive: true });
    const fakeAppServerPath = await writeFakeCodexAppServerThreadListScript({
      dir: root,
      nonArchivedThreads: [{
        id: 'remote_456',
        updatedAt: nowUpdatedAtSeconds,
        cwd: '/tmp/from-app-server',
      }],
    });
    vi.stubEnv('CODEX_HOME', codexHome);
    vi.stubEnv('HAPPIER_CODEX_APP_SERVER_BIN', fakeAppServerPath);

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_2_app_server',
      providerId: 'codex',
      remoteSessionId: 'remote_456',
      source: { kind: 'codexHome', home: 'user' },
    });

    expect(res.ok).toBe(true);
    expect(res.activity).toBe('active_recently');
    expect(res.lastKnownActivityAtMs).toBe(Math.trunc(nowUpdatedAtMs));
  });

  it('marks opencode sessions as running when /session/status reports busy', async () => {
    let server: Server | null = null;
    try {
      server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
        if (req.method === 'GET' && url.pathname === '/global/health') {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ healthy: true, version: 'test' }));
          return;
        }
        if (req.method === 'GET' && url.pathname === '/session/status') {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ remote_123: { type: 'busy' } }));
          return;
        }
        if (req.method === 'GET' && url.pathname === '/session') {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify([{ id: 'remote_123', updatedAtMs: Date.now() }]));
          return;
        }
        res.statusCode = 404;
        res.end();
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to resolve test server address');
      }
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      vi.stubEnv('HAPPIER_OPENCODE_SERVER_URL', baseUrl);

      const registered = new Map<string, (params: any) => Promise<any>>();
      const rpcHandlerManager = {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
          registered.set(method, handler);
        },
      } as any;

      registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

      const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET);
      expect(handler).toBeDefined();

      const res = await handler!({
        machineId: 'm1',
        sessionId: 'sess_happy_3',
        providerId: 'opencode',
        remoteSessionId: 'remote_123',
        source: { kind: 'opencodeServer', baseUrl, directory: null },
      });

      expect(res.ok).toBe(true);
      expect(res.activity).toBe('running');
    } finally {
      if (server) {
        await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
      }
    }
  });

  it('rejects opencode baseUrl overrides outside the configured server url', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('HAPPIER_OPENCODE_SERVER_URL', 'http://127.0.0.1:4010');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_READ_AFTER);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      providerId: 'opencode',
      remoteSessionId: 'remote_123',
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4999', directory: null },
      cursor: 'tail',
    });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('invalid_request');
    expect(String(res.error)).toContain('source');
  });

  it('emits direct-session transcript deltas for an attached view and stops after detach', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-follow-'));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-follow');
    const sessionFile = join(sessionDir, 'sess-follow.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    vi.stubEnv('HAPPIER_DIRECT_SESSIONS_FOLLOW_POLL_MS', '10');

    const emitDirectSessionTranscriptUpdate = vi.fn();
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({
      rpcHandlerManager,
      emitDirectSessionTranscriptUpdate,
    });

    const attachHandler = registered.get((RPC_METHODS as any).DAEMON_DIRECT_SESSION_ATTACH);
    const detachHandler = registered.get((RPC_METHODS as any).DAEMON_DIRECT_SESSION_DETACH);
    expect(attachHandler).toBeDefined();
    expect(detachHandler).toBeDefined();

    const attached = await attachHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_follow',
      providerId: 'claude',
      remoteSessionId: 'sess-follow',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-follow' },
      ttlMs: 30_000,
    });

    expect(attached.ok).toBe(true);
    const leaseId = attached.leaseId;
    expect(typeof leaseId).toBe('string');

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a2', message: { model: 'm', content: [{ type: 'text', text: 'hello from push' }] } }),
      'utf8',
    );

    await vi.waitFor(() => {
      expect(emitDirectSessionTranscriptUpdate).toHaveBeenCalledWith(expect.objectContaining({
        type: 'direct-session-transcript-delta',
        sessionId: 'sess_happy_follow',
        truncated: false,
        items: expect.arrayContaining([
          expect.objectContaining({
            raw: expect.objectContaining({
              content: expect.objectContaining({
                data: expect.objectContaining({ uuid: 'a2' }),
              }),
            }),
          }),
        ]),
      }));
    }, { timeout: 1000 });

    const beforeDetachCalls = emitDirectSessionTranscriptUpdate.mock.calls.length;
    const detached = await detachHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_follow',
      leaseId,
    });

    expect(detached).toEqual({ ok: true, detached: true });

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a3', message: { model: 'm', content: [{ type: 'text', text: 'after detach' }] } }),
      'utf8',
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(emitDirectSessionTranscriptUpdate).toHaveBeenCalledTimes(beforeDetachCalls);
  });

  it('emits direct-session transcript deltas while background follow policy is enabled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-background-follow-'));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-background-follow');
    const sessionFile = join(sessionDir, 'sess-background-follow.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'b1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    vi.stubEnv('HAPPIER_DIRECT_SESSIONS_FOLLOW_POLL_MS', '10');

    const metadata = {
      directSessionV1: {
        v: 1,
        providerId: 'claude',
        machineId: 'm1',
        remoteSessionId: 'sess-background-follow',
        source: { kind: 'claudeConfig', configDir, projectId: 'proj-background-follow' },
        linkedAtMs: 1,
      },
    };
    readCredentialsMock.mockResolvedValue({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_background_follow',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify(metadata),
    });
    updateSessionMetadataWithRetryMock.mockImplementation(async ({ updater }: {
      updater: (current: Record<string, unknown>) => Record<string, unknown>;
    }) => ({
      version: 2,
      metadata: updater(metadata),
    }));

    const emitDirectSessionTranscriptUpdate = vi.fn();
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({
      rpcHandlerManager,
      emitDirectSessionTranscriptUpdate,
    });

    const policyHandler = registered.get((RPC_METHODS as any).DAEMON_DIRECT_SESSION_FOLLOW_POLICY_SET);
    expect(policyHandler).toBeDefined();

    const enabled = await policyHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_background_follow',
      providerId: 'claude',
      remoteSessionId: 'sess-background-follow',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-background-follow' },
      enabled: true,
    });

    expect(enabled).toEqual(expect.objectContaining({
      ok: true,
      enabled: true,
      leaseActive: true,
    }));

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'b2', message: { model: 'm', content: [{ type: 'text', text: 'background push' }] } }),
      'utf8',
    );

    await vi.waitFor(() => {
      expect(emitDirectSessionTranscriptUpdate).toHaveBeenCalledWith(expect.objectContaining({
        type: 'direct-session-transcript-delta',
        sessionId: 'sess_happy_background_follow',
        truncated: false,
        items: expect.arrayContaining([
          expect.objectContaining({
            raw: expect.objectContaining({
              content: expect.objectContaining({
                data: expect.objectContaining({ uuid: 'b2' }),
              }),
            }),
          }),
        ]),
      }));
    }, { timeout: 1000 });

    const callsBeforeDisable = emitDirectSessionTranscriptUpdate.mock.calls.length;
    const disabled = await policyHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_background_follow',
      providerId: 'claude',
      remoteSessionId: 'sess-background-follow',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-background-follow' },
      enabled: false,
    });

    expect(disabled).toEqual(expect.objectContaining({
      ok: true,
      enabled: false,
      leaseActive: false,
    }));

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'b3', message: { model: 'm', content: [{ type: 'text', text: 'after disable' }] } }),
      'utf8',
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(emitDirectSessionTranscriptUpdate).toHaveBeenCalledTimes(callsBeforeDisable);
  });

  it('persists background-follow policy metadata when enabling follow policy', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-directSessions-rpc-follow-policy-enable-'));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-follow-policy-enable');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      join(sessionDir, 'sess-follow-policy-enable.jsonl'),
      jsonlLine({ type: 'assistant', uuid: 'p1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    const metadata = {
      directSessionV1: {
        v: 1,
        providerId: 'claude',
        machineId: 'm1',
        remoteSessionId: 'sess-follow-policy-enable',
        source: { kind: 'claudeConfig', configDir, projectId: 'proj-follow-policy-enable' },
        linkedAtMs: 1,
      },
    };
    readCredentialsMock.mockResolvedValue({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_follow_policy_enable',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify(metadata),
    });
    updateSessionMetadataWithRetryMock.mockImplementation(async ({ updater }: {
      updater: (current: Record<string, unknown>) => Record<string, unknown>;
    }) => ({
      version: 2,
      metadata: updater(metadata),
    }));

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const policyHandler = registered.get((RPC_METHODS as any).DAEMON_DIRECT_SESSION_FOLLOW_POLICY_SET);
    expect(policyHandler).toBeDefined();

    const enabled = await policyHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_follow_policy_enable',
      providerId: 'claude',
      remoteSessionId: 'sess-follow-policy-enable',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-follow-policy-enable' },
      enabled: true,
    });

    expect(enabled).toEqual(expect.objectContaining({
      ok: true,
      enabled: true,
      leaseActive: true,
    }));
    expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
    const updateArgs = updateSessionMetadataWithRetryMock.mock.calls[0]?.[0];
    const nextMetadata = updateArgs.updater(metadata);
    expect(nextMetadata.directSessionV1.followPolicyV1).toEqual({
      v: 1,
      policy: 'background_follow',
      updatedAtMs: expect.any(Number),
    });
  });

  it('persists attached-only policy metadata before disabling follow policy', async () => {
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '/tmp');
    const metadata = {
      directSessionV1: {
        v: 1,
        providerId: 'claude',
        machineId: 'm1',
        remoteSessionId: 'sess-follow-policy-disable',
        source: { kind: 'claudeConfig', configDir: '/tmp', projectId: 'proj-follow-policy-disable' },
        linkedAtMs: 1,
        followPolicyV1: {
          v: 1,
          policy: 'background_follow',
          updatedAtMs: 10,
        },
      },
    };
    readCredentialsMock.mockResolvedValue({
      token: 'token-direct',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_follow_policy_disable',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify(metadata),
    });
    updateSessionMetadataWithRetryMock.mockImplementation(async ({ updater }: {
      updater: (current: Record<string, unknown>) => Record<string, unknown>;
    }) => ({
      version: 2,
      metadata: updater(metadata),
    }));

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

    const policyHandler = registered.get((RPC_METHODS as any).DAEMON_DIRECT_SESSION_FOLLOW_POLICY_SET);
    expect(policyHandler).toBeDefined();

    const disabled = await policyHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_follow_policy_disable',
      providerId: 'claude',
      remoteSessionId: 'sess-follow-policy-disable',
      source: { kind: 'claudeConfig', configDir: '/tmp', projectId: 'proj-follow-policy-disable' },
      enabled: false,
    });

    expect(disabled).toEqual(expect.objectContaining({
      ok: true,
      enabled: false,
      leaseActive: false,
    }));
    expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
    const updateArgs = updateSessionMetadataWithRetryMock.mock.calls[0]?.[0];
    const nextMetadata = updateArgs.updater(metadata);
    expect(nextMetadata.directSessionV1.followPolicyV1).toEqual({
      v: 1,
      policy: 'attached_only',
      updatedAtMs: expect.any(Number),
    });
  });

  it('sets runnerActive=true and activity=running when a happy session runner is active', async () => {
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '/tmp');
    const markerDir = join('/tmp/happier-test-home', 'tmp', 'daemon-sessions');
    const markerPath = join(markerDir, `pid-${process.pid}.json`);
    await mkdir(markerDir, { recursive: true });
    await writeFile(markerPath, JSON.stringify({
      pid: process.pid,
      happySessionId: 'sess_happy_runner',
      happyHomeDir: '/tmp/happier-test-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      flavor: 'claude',
      metadata: { flavor: 'claude', claudeSessionId: 'sess-1' },
    }), 'utf8');

    try {
      const registered = new Map<string, (params: any) => Promise<any>>();
      const rpcHandlerManager = {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
          registered.set(method, handler);
        },
      } as any;

      registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

      const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET);
      expect(handler).toBeDefined();

      const res = await handler!({
        machineId: 'm1',
        sessionId: 'sess_happy_runner',
        providerId: 'claude',
        remoteSessionId: 'sess-1',
        source: { kind: 'claudeConfig', configDir: '/tmp', projectId: null },
      });

      expect(res.ok).toBe(true);
      expect(res.runnerActive).toBe(true);
      expect(res.activity).toBe('running');
      expect(res.canTakeOverDirect).toBe(false);
    } finally {
      await rm(markerPath, { force: true });
    }
  });

  it('sets canForceStop=true when a trusted happy runner pid matches the provider session id', async () => {
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '/tmp');
    const markerDir = join('/tmp/happier-test-home', 'tmp', 'daemon-sessions');
    const markerPath = join(markerDir, `pid-${process.pid}.json`);
    await mkdir(markerDir, { recursive: true });
    await writeFile(markerPath, JSON.stringify({
      pid: process.pid,
      happySessionId: 'sess_other',
      happyHomeDir: '/tmp/happier-test-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      flavor: 'claude',
      metadata: { flavor: 'claude', claudeSessionId: 'remote_force_stop' },
    }), 'utf8');

    try {
      const registered = new Map<string, (params: any) => Promise<any>>();
      const rpcHandlerManager = {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
          registered.set(method, handler);
        },
      } as any;

      registerMachineDirectSessionsRpcHandlers({ rpcHandlerManager });

      const handler = registered.get(RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET);
      expect(handler).toBeDefined();

      const res = await handler!({
        machineId: 'm1',
        sessionId: 'sess_happy_direct',
        providerId: 'claude',
        remoteSessionId: 'remote_force_stop',
        source: { kind: 'claudeConfig', configDir: '/tmp', projectId: null },
      });

      expect(res.ok).toBe(true);
      expect(res.runnerActive).toBe(false);
      expect(res.canForceStop).toBe(true);
      expect(res.trustedPid).toBe(process.pid);
    } finally {
      await rm(markerPath, { force: true });
    }
  });
});
