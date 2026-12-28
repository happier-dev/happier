import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';

import { accountSettingsParse, type ExternalSessionTranscriptInvalidationV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { RpcHandler } from '@/api/rpc/types';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { removeTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import type { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { logger } from '@/ui/logger';
import { pruneLogs } from '@/utils/logs/pruneLogs';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';

// The real logger prunes during import, before beforeAll can isolate its directory.
const { privateLogsRoot, privateLogsDir, privateServerDir, privateSettingsFile } = await vi.hoisted(async () => {
  const { createTempDir } = await import('@/testkit/fs/tempDir');
  const { mkdir } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const privateLogsRoot = await createTempDir('happier-follow-lifecycle-logs-');
  const privateLogsDir = join(privateLogsRoot, 'logs');
  const privateServerDir = join(privateLogsRoot, 'server');
  const privateSettingsFile = join(privateLogsRoot, 'settings.json');
  await mkdir(privateLogsDir);
  return { privateLogsRoot, privateLogsDir, privateServerDir, privateSettingsFile };
});

const {
  readCredentialsMock,
  fetchSessionByIdMock,
  commitSessionStoredMessageMock,
  updateSessionMetadataWithRetryMock,
  dispatchActivityNotificationAsyncMock,
  fetchAccountEncryptionCurrentnessMock,
} = vi.hoisted(() => ({
  readCredentialsMock: vi.fn(),
  fetchSessionByIdMock: vi.fn(),
  commitSessionStoredMessageMock: vi.fn(),
  updateSessionMetadataWithRetryMock: vi.fn(),
  dispatchActivityNotificationAsyncMock: vi.fn(async () => ({
    attemptedChannels: 1,
    deliveredChannels: 1,
  })),
  fetchAccountEncryptionCurrentnessMock: vi.fn(),
}));

vi.mock('@/configuration', () => ({
  configuration: {
    activeServerDir: privateServerDir,
    activeServerId: 'external-session-follow-test',
    apiServerUrl: 'http://127.0.0.1:0',
    serverUrl: 'http://127.0.0.1:0',
    happyHomeDir: privateLogsRoot,
    logsDir: privateLogsDir,
    settingsFile: privateSettingsFile,
    publicReleaseRing: 'stable',
    isDaemonProcess: false,
    readHomeClientCertificateForUrl: () => undefined,
    organizationPolicy: { status: 'absent' },
  },
}));

vi.mock('@/api/client/credentialAxios', async importOriginal => {
  const { answerAccountEncryptionCurrentness } = await import('@/testkit/http/accountEncryptionCurrentnessHome');
  return answerAccountEncryptionCurrentness(await importOriginal<typeof import('@/api/client/credentialAxios')>(), fetchAccountEncryptionCurrentnessMock);
});

vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readCredentials: readCredentialsMock,
  readStoredCredentials: readCredentialsMock,
}));

vi.mock('@/session/transport/http/sessionsHttp', async () => {
  const actual = await vi.importActual<typeof import('@/session/transport/http/sessionsHttp')>('@/session/transport/http/sessionsHttp');
  return {
    ...actual,
    fetchSessionById: fetchSessionByIdMock,
    commitSessionStoredMessage: commitSessionStoredMessageMock,
  };
});

vi.mock('@/session/metadata/updateSessionMetadataWithRetry', () => ({
  updateSessionMetadataWithRetry: updateSessionMetadataWithRetryMock,
}));

vi.mock('@/notifications/activity/dispatchActivityNotification', () => ({
  dispatchActivityNotificationAsync: dispatchActivityNotificationAsyncMock,
}));

import { registerMachineExternalSessionsRpcHandlers } from '../rpcHandlers.externalSessions';

afterAll(async () => {
  try {
    logger.flushSync();
  } finally {
    await removeTempDir(privateLogsRoot);
  }
});

describe('external-session follow fixture log isolation', () => {
  it('keeps real logger writes and pruning inside its owned private directory', async () => {
    const foreignLogPath = join(privateLogsRoot, 'foreign.log');
    const obsoleteLogPath = join(privateLogsDir, 'obsolete.log');
    await writeFile(foreignLogPath, 'outside logger custody');
    await writeFile(obsoleteLogPath, 'obsolete fixture log');
    logger.warn('private follow fixture log witness');
    logger.flushSync();

    expect(dirname(logger.getLogPath())).toBe(privateLogsDir);
    expect(await readFile(logger.getLogPath(), 'utf8')).toContain('private follow fixture log witness');
    await pruneLogs({ dir: privateLogsDir, suffix: '.log', keepCount: 0, keepPath: logger.getLogPath() });
    await expect(stat(obsoleteLogPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(foreignLogPath, 'utf8')).toBe('outside logger custody');
  });
});

function jsonlLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function createClaudeLinkedSessionV1(input: Readonly<{
  configDir: string;
  projectId: string;
  remoteSessionId: string;
  linkedAtMs?: number;
}>) {
  return {
    v: 1 as const,
    agentId: 'claude' as const,
    machineId: 'm1',
    remoteSessionId: input.remoteSessionId,
    source: {
      kind: 'claudeConfig' as const,
      configDir: input.configDir,
      projectId: input.projectId,
    },
    qualifiedIdentity: {
      v: 1 as const,
      agent: {
        pluginId: 'happier.agent.claude',
        localId: 'claude',
      },
      source: {
        kind: 'claudeConfig',
        contractVersion: 1 as const,
      },
    },
    linkData: {
      projectId: input.projectId,
    },
    linkedAtMs: input.linkedAtMs ?? 1_700_000_000_000,
  };
}

async function waitForExpectation(assertion: () => void | Promise<void>, timeoutMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  let lastError: unknown = null;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      await assertion();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Expectation was not met before timeout');
}

describe('registerMachineExternalSessionsRpcHandlers', () => {
  let runtimeFixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | null = null;
  let installation: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;

  async function registerFollowHandlers(options: Pick<
    Parameters<typeof registerMachineExternalSessionsRpcHandlers>[0],
    'emitExternalSessionTranscriptUpdate'
  > = {}) {
    const registered = new Map<string, RpcHandler>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: RpcHandler) => {
        registered.set(method, handler);
      },
    } as Parameters<typeof registerMachineExternalSessionsRpcHandlers>[0]['rpcHandlerManager'];
    installation = registerMachineExternalSessionsRpcHandlers({
      ...options,
      deviceLocalSecretStorage: await readOrCreateDeviceLocalSecretStorage({ path: join(privateServerDir, 'refresh-key.json') }),
      rpcHandlerManager,
      statusDemand: {
        machineId: 'm1',
        channel: {
          onExternalSessionStatusDemand: () => () => {},
          onConnectionStateChange: () => () => {},
        },
      },
    });
    await installation.connectivityResource?.resume();
    return registered;
  }

  afterEach(async () => {
    await installation?.dispose();
    installation = undefined;
  });

  beforeAll(async () => {
    const pluginIds = [
      'happier.agent.claude',
      'happier.agent.opencode',
      // OpenCode declares these Connected Account descriptor dependencies.
      'happier.agent.codex',
      'happier.voice.openai',
    ];
    const contributes = createResolvedContributionRegistry(resolveBuiltInContributions({ pluginIds }));
    runtimeFixture = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { contributes },
    });
  });

  afterAll(async () => {
    readCredentialsMock.mockReset();
    await runtimeFixture?.dispose();
    await pluginReloadController.shutdown();
    resetActiveAccountSettingsSnapshotForTests();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    readCredentialsMock.mockReset().mockResolvedValue({
      token: 'token-direct',
      // The Account is plain now; its earlier keys stay for older encrypted history.
      accountE2eeCustody: 'historical',
      encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
    });
    fetchSessionByIdMock.mockReset();
    // Model the Home's persisted metadata so the daemon can reconcile its policy write.
    updateSessionMetadataWithRetryMock.mockReset().mockImplementation(async (
      { sessionId, updater }: Parameters<typeof updateSessionMetadataWithRetry>[0],
    ) => {
      const session = await fetchSessionByIdMock({ sessionId });
      const metadata = await updater(JSON.parse(session.metadata));
      const version = session.metadataVersion + 1;
      fetchSessionByIdMock.mockResolvedValue({
        ...session,
        metadata: JSON.stringify(metadata),
        metadataVersion: version,
      });
      return { version, metadata };
    });
    vi.unstubAllEnvs();
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settingsVersion: 1,
      loadedAtMs: 1,
      settings: accountSettingsParse({
        notificationsSettingsV1: {
          v: 1,
          pushEnabled: true,
          ready: true,
          permissionRequest: false,
        },
      }),
      settingsSecretsReadKeys: [],
    });
    fetchAccountEncryptionCurrentnessMock.mockResolvedValue({
      mode: 'plain',
      version: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      updatedAt: 1,
    });
  });

  it('registers direct-session attach leases and detaches them', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-attach-')));
    const configDir = join(root, '.claude');
    const sessionFile = join(configDir, 'projects', 'proj-attach', 'sess-attach.jsonl');
    await mkdir(join(configDir, 'projects', 'proj-attach'), { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    fetchSessionByIdMock.mockResolvedValue({
      id: 'happy-session-1',
      metadataVersion: 1,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-attach',
          remoteSessionId: 'sess-attach',
        }),
      }),
    });
    const registered = await registerFollowHandlers();

    const attachHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH);
    const detachHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH);
    expect(attachHandler).toBeDefined();
    expect(detachHandler).toBeDefined();

    const attached = await attachHandler!({
      machineId: 'm1',
      sessionId: 'happy-session-1',
      agentId: 'claude',
      remoteSessionId: 'sess-attach',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-attach' },
      ttlMs: 30_000,
    });

    expect(attached.ok).toBe(true);
    expect(typeof attached.leaseId).toBe('string');
    expect(attached.expiresAtMs).toBeGreaterThan(Date.now());

    const detached = await detachHandler!({
      machineId: 'm1',
      sessionId: 'happy-session-1',
      leaseId: attached.leaseId,
    });

    expect(detached).toEqual({ ok: true, detached: true });
  });

  it('writes lightweight background-follow policy metadata without transcript bodies', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-follow-policy-')));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-policy');
    const sessionFile = join(sessionDir, 'sess-claude-policy.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_policy',
      metadataVersion: 7,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-policy',
          remoteSessionId: 'sess-claude-policy',
        }),
      }),
    });

    const registered = await registerFollowHandlers();

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_policy',
      agentId: 'claude',
      remoteSessionId: 'sess-claude-policy',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-policy' },
      enabled: true,
    });

    expect(res.ok).toBe(true);
    expect(res.enabled).toBe(true);
    expect(res.leaseActive).toBe(true);
    const session = await fetchSessionByIdMock({ sessionId: 'sess_happy_policy' });
    const updatedMetadata = JSON.parse(session.metadata);
    expect(updatedMetadata.externalSessionV1.followPolicyV1).toEqual({
      v: 1,
      policy: 'background_follow',
      updatedAtMs: expect.any(Number),
    });
    expect(updatedMetadata.externalSessionV1.followStatusV1).toMatchObject({ status: 'active', reason: 'background_follow' });
    expect(updatedMetadata.externalSessionV1.lastKnownActivityAtMs).toBeUndefined();
  });

  it('persists archived background-follow intent without acquiring live follow', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-follow-policy-archived-')));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-policy-archived');
    const sessionFile = join(sessionDir, 'sess-claude-policy-archived.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_policy_archived',
      archivedAt: 1_000,
      metadataVersion: 7,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-policy-archived',
          remoteSessionId: 'sess-claude-policy-archived',
        }),
      }),
    });

    const registered = await registerFollowHandlers();

    try {
      const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET);
      expect(handler).toBeDefined();

      const res = await handler!({
        machineId: 'm1',
        sessionId: 'sess_happy_policy_archived',
        agentId: 'claude',
        remoteSessionId: 'sess-claude-policy-archived',
        source: {
          kind: 'claudeConfig',
          configDir,
          projectId: 'proj-policy-archived',
        },
        enabled: true,
      });

      expect(res).toEqual(expect.objectContaining({
        ok: true,
        enabled: true,
        leaseActive: false,
      }));
      expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
      const session = await fetchSessionByIdMock({ sessionId: 'sess_happy_policy_archived' });
      const updatedMetadata = JSON.parse(session.metadata);
      expect(updatedMetadata.externalSessionV1.followPolicyV1).toEqual({
        v: 1,
        policy: 'background_follow',
        updatedAtMs: expect.any(Number),
      });
      expect(commitSessionStoredMessageMock).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('returns an error and does not keep background follow enabled when follow-policy persistence fails', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-follow-policy-fail-')));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-policy-fail');
    const sessionFile = join(sessionDir, 'sess-claude-policy-fail.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_policy_fail',
      metadataVersion: 7,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-policy-fail',
          remoteSessionId: 'sess-claude-policy-fail',
        }),
      }),
    });
	    updateSessionMetadataWithRetryMock.mockRejectedValueOnce(new Error('persist failed; token=abc123'));

    const registered = await registerFollowHandlers();

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_policy_fail',
      agentId: 'claude',
      remoteSessionId: 'sess-claude-policy-fail',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-policy-fail' },
      enabled: true,
    });

	    expect(res.ok).toBe(false);
	    expect(res.errorCode).toBe('internal_error');
	    expect(res.error).toBe('follow_policy_persist_failed');
	    expect(res.error).not.toContain('token=abc123');
	  });

  it('retains the requested policy when the admitted provider cannot acquire a live follow lease', async () => {
    const source = { kind: 'opencodeServer', managedEndpoint: true, directory: '/tmp/workspace' } as const;
    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_opencode_policy',
      metadataVersion: 3,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'opencode',
        externalSessionV1: {
          v: 1,
          agentId: 'opencode',
          machineId: 'm1',
          remoteSessionId: 'remote-open',
          source,
          qualifiedIdentity: {
            v: 1,
            agent: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
            source: { kind: 'opencodeServer', contractVersion: 1 },
          },
          linkedAtMs: Date.now(),
        },
      }),
    });

    const registered = await registerFollowHandlers();

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET);
    expect(handler).toBeDefined();

    const home = fastify();
    home.get('/v1/account/plugin-settings/happier.agent.opencode', async () => ({ status: 'absent' }));
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    await home.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: 'http://127.0.0.1:0' });
    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_opencode_policy',
      agentId: 'opencode',
      remoteSessionId: 'remote-open',
      source,
      enabled: true,
    }).finally(async () => {
      restoreHttp();
      await home.close();
    });

    expect(res).toEqual(expect.objectContaining({
      ok: false,
      errorCode: 'agent_unavailable',
      error: 'agent_unavailable',
      retryable: true,
    }));
    const session = await fetchSessionByIdMock({ sessionId: 'sess_happy_opencode_policy' });
    const metadata = JSON.parse(session.metadata);
    expect(metadata.externalSessionV1).toMatchObject({
      followPolicyV1: { policy: 'background_follow' },
      followStatusV1: { status: 'error' },
    });
    expect(commitSessionStoredMessageMock).not.toHaveBeenCalled();
  });

  it('fails the follow-policy RPC when persisted metadata update fails', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-follow-policy-fail-')));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-policy-fail');
    const sessionFile = join(sessionDir, 'sess-claude-policy-fail.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_policy_fail',
      metadataVersion: 7,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-policy-fail',
          remoteSessionId: 'sess-claude-policy-fail',
        }),
      }),
    });
    updateSessionMetadataWithRetryMock.mockRejectedValueOnce(new Error('metadata write failed'));

    const registered = await registerFollowHandlers();

    const handler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET);
    expect(handler).toBeDefined();

    const res = await handler!({
      machineId: 'm1',
      sessionId: 'sess_happy_policy_fail',
      agentId: 'claude',
      remoteSessionId: 'sess-claude-policy-fail',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-policy-fail' },
      enabled: true,
    });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('internal_error');
    expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
  });

  it('persists lightweight progress markers for detached background-follow sessions when transcript updates arrive', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-background-follow-')));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-background');
    const sessionFile = join(sessionDir, 'sess-background.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', parentUuid: null, sessionId: 'sess-background', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: 'initial reply' }] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_background',
      metadataVersion: 7,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-background',
          remoteSessionId: 'sess-background',
        }),
      }),
    });

    const registered = await registerFollowHandlers();

    const policyHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET);
    expect(policyHandler).toBeDefined();

    const res = await policyHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_background',
      agentId: 'claude',
      remoteSessionId: 'sess-background',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-background' },
      enabled: true,
    });

    expect(res.ok).toBe(true);

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a2', parentUuid: 'a1', sessionId: 'sess-background', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: 'background delta' }] } }),
      'utf8',
    );

    await waitForExpectation(async () => {
      expect(updateSessionMetadataWithRetryMock).toHaveBeenCalled();
      const session = await fetchSessionByIdMock({ sessionId: 'sess_happy_background' });
      const updated = JSON.parse(session.metadata);
      expect(updated.externalSessionV1.followPolicyV1).toEqual(expect.objectContaining({
        policy: 'background_follow',
      }));
      expect(updated.externalSessionV1.lastKnownActivityAtMs).toEqual(expect.any(Number));
      expect(updated.externalSessionAttentionV1).toEqual(expect.objectContaining({
        observedProgressToken: expect.any(String),
        observedAtMs: expect.any(Number),
      }));
    });
  });

  it('persists lightweight progress markers after an attached viewer lease expires into background follow', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-background-expiry-')));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-background-expiry');
    const sessionFile = join(sessionDir, 'sess-background-expiry.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    vi.stubEnv('HAPPIER_EXTERNAL_SESSIONS_ATTACH_LEASE_TTL_MS', '1000');
    vi.stubEnv('HAPPIER_CLAUDE_JSONL_SESSION_STORE_DETACHED_GRACE_MS', '250');

    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_background_expiry',
      metadataVersion: 7,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-background-expiry',
          remoteSessionId: 'sess-background-expiry',
        }),
      }),
    });

    const registered = await registerFollowHandlers();

    const attachHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH);
    const policyHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET);
    expect(attachHandler).toBeDefined();
    expect(policyHandler).toBeDefined();

    const attached = await attachHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_background_expiry',
      agentId: 'claude',
      remoteSessionId: 'sess-background-expiry',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-background-expiry' },
      ttlMs: 1_000,
    });
    expect(attached.ok).toBe(true);

    const policyResult = await policyHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_background_expiry',
      agentId: 'claude',
      remoteSessionId: 'sess-background-expiry',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-background-expiry' },
      enabled: true,
    });
    expect(policyResult.ok).toBe(true);
    const metadataCallCountBeforeExpiry = updateSessionMetadataWithRetryMock.mock.calls.length;

    await new Promise((resolve) => setTimeout(resolve, 1_500));

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a2', message: { model: 'm', content: [{ type: 'text', text: 'post-expiry delta' }] } }),
      'utf8',
    );

    await waitForExpectation(async () => {
      expect(updateSessionMetadataWithRetryMock.mock.calls.length).toBeGreaterThan(metadataCallCountBeforeExpiry);
      const session = await fetchSessionByIdMock({ sessionId: 'sess_happy_background_expiry' });
      const updated = JSON.parse(session.metadata);
      expect(updated.externalSessionAttentionV1).toEqual(expect.objectContaining({
        observedProgressToken: expect.any(String),
        observedAtMs: expect.any(Number),
      }));
    });
  });

  it('continues detached background-follow updates after an attached lease expires naturally', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-background-follow-expiry-')));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-background-expiry');
    const sessionFile = join(sessionDir, 'sess-background-expiry.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_background_expiry',
      metadataVersion: 7,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-background-expiry',
          remoteSessionId: 'sess-background-expiry',
        }),
      }),
    });

    const registered = await registerFollowHandlers();

    const attachHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH);
    const policyHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET);
    expect(attachHandler).toBeDefined();
    expect(policyHandler).toBeDefined();

    const attached = await attachHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_background_expiry',
      agentId: 'claude',
      remoteSessionId: 'sess-background-expiry',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-background-expiry' },
      ttlMs: 1_000,
    });
    expect(attached.ok).toBe(true);

    const policyResult = await policyHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_background_expiry',
      agentId: 'claude',
      remoteSessionId: 'sess-background-expiry',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-background-expiry' },
      enabled: true,
    });
    expect(policyResult).toEqual(expect.objectContaining({
      ok: true,
      enabled: true,
    }));

    updateSessionMetadataWithRetryMock.mockClear();

    await new Promise((resolve) => setTimeout(resolve, 1_200));

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a2', message: { model: 'm', content: [{ type: 'text', text: 'background expiry delta' }] } }),
      'utf8',
    );

    await waitForExpectation(async () => {
      expect(updateSessionMetadataWithRetryMock).toHaveBeenCalled();
      const session = await fetchSessionByIdMock({ sessionId: 'sess_happy_background_expiry' });
      const updated = JSON.parse(session.metadata);
      expect(updated.externalSessionV1.lastKnownActivityAtMs).toEqual(expect.any(Number));
      expect(updated.externalSessionAttentionV1).toEqual(expect.objectContaining({
        observedProgressToken: expect.any(String),
        observedAtMs: expect.any(Number),
      }));
    });
  });

  it('pushes content-free transcript invalidations for attached external sessions and stops after detach', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-push-')));
    const configDir = join(root, '.claude');
    const sessionFile = join(configDir, 'projects', 'proj-push', 'sess-push.jsonl');
    await mkdir(join(configDir, 'projects', 'proj-push'), { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', message: { model: 'm', content: [] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    fetchSessionByIdMock.mockResolvedValue({
      id: 'happy-session-push',
      metadataVersion: 7,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-push',
          remoteSessionId: 'sess-push',
        }),
      }),
    });
    const emitExternalSessionTranscriptUpdate = vi.fn(
      async (_payload: ExternalSessionTranscriptInvalidationV1) => {},
    );
    const registered = await registerFollowHandlers({ emitExternalSessionTranscriptUpdate });

    const attachHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH);
    const detachHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH);
    expect(attachHandler).toBeDefined();
    expect(detachHandler).toBeDefined();

    const attached = await attachHandler!({
      machineId: 'm1',
      sessionId: 'happy-session-push',
      agentId: 'claude',
      remoteSessionId: 'sess-push',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-push' },
      ttlMs: 30_000,
      acceptedTailCursor: 'happier_external_cursor_v1:YzA',
    });

    expect(attached.ok).toBe(true);

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a2', message: { model: 'm', content: [{ type: 'text', text: 'hello from push' }] } }),
      'utf8',
    );

    await waitForExpectation(() => {
      expect(emitExternalSessionTranscriptUpdate).toHaveBeenCalledWith(expect.objectContaining({
        type: 'external-session-transcript-invalidated',
        binding: expect.objectContaining({ sessionId: 'happy-session-push' }),
      }));
      expect(emitExternalSessionTranscriptUpdate.mock.calls.at(-1)?.[0]).not.toHaveProperty('items');
    });

    emitExternalSessionTranscriptUpdate.mockClear();

    const detached = await detachHandler!({
      machineId: 'm1',
      sessionId: 'happy-session-push',
      leaseId: attached.leaseId,
    });

    expect(detached).toEqual({ ok: true, detached: true });

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a3', message: { model: 'm', content: [{ type: 'text', text: 'after detach' }] } }),
      'utf8',
    );

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(emitExternalSessionTranscriptUpdate).not.toHaveBeenCalled();
  });

  it('suppresses detached background-follow metadata writes and ready notifications while a viewer is attached', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-externalSessions-rpc-attached-suppression-')));
    const configDir = join(root, '.claude');
    const sessionDir = join(configDir, 'projects', 'proj-attached-suppression');
    const sessionFile = join(sessionDir, 'sess-attached-suppression.jsonl');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a1', parentUuid: null, sessionId: 'sess-attached-suppression', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: 'initial reply' }] } }),
      'utf8',
    );
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

    fetchSessionByIdMock.mockResolvedValue({
      id: 'sess_happy_attached_suppression',
      metadataVersion: 7,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '',
        machineId: 'm1',
        flavor: 'claude',
        externalSessionV1: createClaudeLinkedSessionV1({
          configDir,
          projectId: 'proj-attached-suppression',
          remoteSessionId: 'sess-attached-suppression',
        }),
      }),
    });

    const emitExternalSessionTranscriptUpdate = vi.fn(
      async (_payload: ExternalSessionTranscriptInvalidationV1) => {},
    );
    const registered = await registerFollowHandlers({ emitExternalSessionTranscriptUpdate });

    const policyHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET);
    const attachHandler = registered.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH);
    expect(policyHandler).toBeDefined();
    expect(attachHandler).toBeDefined();

    const policyResult = await policyHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_attached_suppression',
      agentId: 'claude',
      remoteSessionId: 'sess-attached-suppression',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-attached-suppression' },
      enabled: true,
    });

    expect(policyResult).toEqual(expect.objectContaining({
      ok: true,
      enabled: true,
      leaseActive: true,
    }));

    updateSessionMetadataWithRetryMock.mockClear();
    dispatchActivityNotificationAsyncMock.mockClear();

    const attached = await attachHandler!({
      machineId: 'm1',
      sessionId: 'sess_happy_attached_suppression',
      agentId: 'claude',
      remoteSessionId: 'sess-attached-suppression',
      source: { kind: 'claudeConfig', configDir, projectId: 'proj-attached-suppression' },
      ttlMs: 30_000,
      acceptedTailCursor: 'happier_external_cursor_v1:YzA',
    });

    expect(attached).toEqual(expect.objectContaining({ ok: true }));

    await appendFile(
      sessionFile,
      jsonlLine({ type: 'assistant', uuid: 'a2', parentUuid: 'a1', sessionId: 'sess-attached-suppression', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: 'attached suppression delta' }] } }),
      'utf8',
    );

    await waitForExpectation(() => {
      expect(emitExternalSessionTranscriptUpdate).toHaveBeenCalledWith(expect.objectContaining({
        type: 'external-session-transcript-invalidated',
        binding: expect.objectContaining({
          sessionId: 'sess_happy_attached_suppression',
        }),
      }));
      expect(emitExternalSessionTranscriptUpdate.mock.calls.at(-1)?.[0]).not.toHaveProperty('items');
    });

    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(updateSessionMetadataWithRetryMock).not.toHaveBeenCalled();
    expect(dispatchActivityNotificationAsyncMock).not.toHaveBeenCalled();
  });

});
