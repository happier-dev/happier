import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { registerMachineSessionRpcHandlers } from './rpcHandlers.sessions';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import tweetnacl from 'tweetnacl';
import axios from 'axios';

import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import {
  accountSettingsParse,
  normalizeActionsSettingsV1,
  SPAWN_SESSION_ERROR_CODES,
} from '@happier-dev/protocol';
import { collectBugReportMachineDiagnosticsSnapshot } from '@/diagnostics/bugReportMachineDiagnostics';
import { removeExecutionRunMarker, writeExecutionRunMarker } from '@/daemon/executionRunRegistry';
import { registerMachineRpcHandlers as registerMachineRpcHandlersImpl } from './rpcHandlers';
import type { BackendExecutionSurfaces } from '@/agent/runtime/registry/engineRegistry';
import { registerMachineMemoryRpcHandlers } from './rpcHandlers.memory';
import type { Credentials } from '@/persistence';
import { DEFAULT_MEMORY_SETTINGS } from '@/settings/memorySettings';
import { setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createExternalSessionOperationExclusion } from '@/session/external/operationExclusion';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { createOwnerFilesystemEffectAdmission, createOwnerRpcHandlerContext } from '@/rpc/handlers/encryptedRpc.testkit';
import { configuration } from '@/configuration';

const {
  readCredentialsMock,
  resolveExecutionSurfacesMock,
} = vi.hoisted(() => ({
  readCredentialsMock: vi.fn<() => Promise<Credentials | null>>(async () => null),
  resolveExecutionSurfacesMock: vi.fn<
    (backendId?: string | null) => Promise<BackendExecutionSurfaces>
  >(),
}));

const { fetchServerFeaturesSnapshotMock } = vi.hoisted(() => ({
  fetchServerFeaturesSnapshotMock: vi.fn(async () => ({
    status: 'ready',
    features: {
      capabilities: {
        encryption: {
          storagePolicy: 'plaintext_only',
        },
      },
    },
  })),
}));

vi.mock('@/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  return {
    ...actual,
    readCredentials: readCredentialsMock,
    readStoredCredentials: readCredentialsMock,
    // Filesystem boundary: avoid noisy retries when configuration is mocked.
    readDaemonState: async () => null,
  };
});

vi.mock('@/configuration', () => ({
  configuration: {
    serverUrl: 'http://example.invalid',
    apiServerUrl: 'http://example.invalid',
    activeServerId: 'cloud',
    activeServerDir: '/tmp/happier-test-active-server',
    happyHomeDir: '/tmp/happier-test-home',
    logsDir: '/tmp',
    publicReleaseRing: 'stable',
    organizationPolicy: { status: 'absent' },
    daemonStateFile: '/tmp/happier-test-home/daemon.state.json',
    isDaemonProcess: false,
    replaySeedMaxChars: 50_000,
    replaySeedCandidateLimit: 500,
  },
}));

vi.mock('@/features/serverFeaturesClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/serverFeaturesClient')>(),
  fetchServerFeaturesSnapshot: fetchServerFeaturesSnapshotMock,
}));

function emptyExecutionSurfaces(
  overrides: Partial<BackendExecutionSurfaces> = {},
): BackendExecutionSurfaces {
  return {
    terminalRuntime: null,
    externalSession: null,
    attach: null,
    handoff: null,
    fork: null,
    ...overrides,
  };
}

function registerMachineRpcHandlers(
  params: Parameters<typeof registerMachineRpcHandlersImpl>[0],
): ReturnType<typeof registerMachineRpcHandlersImpl> {
  const registration = registerMachineRpcHandlersImpl({
    ...params,
    deps: {
      filesystemEffectAdmission: createOwnerFilesystemEffectAdmission(),
      // A started runner reports its Agent's opening; none runs here.
      awaitAgentSessionOpen: async () => ({ status: 'timeout' as const }),
      ...params.deps,
      resolveExecutionSurfaces: resolveExecutionSurfacesMock,
    },
  });
  // The active `sessions` Machine role registers the new-Session family on the same dispatcher.
  registerMachineSessionRpcHandlers({ rpcHandlerManager: params.rpcHandlerManager, ...registration.sessionsRoleFamily });
  return registration;
}

const ownerContext = createOwnerRpcHandlerContext('machine-test');

describe('registerMachineRpcHandlers', () => {
  it('rejects caller authority supplied in the detached permission response body', async () => {
    const registered = new Map<string, RpcHandler<unknown, unknown>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: RpcHandler<unknown, unknown>) => {
        registered.set(method, handler);
      },
    } as Parameters<typeof registerMachineRpcHandlersImpl>[0]['rpcHandlerManager'];
    registerMachineRpcHandlers({ rpcHandlerManager, handlers: {
      spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
      stopSession: async () => true, requestShutdown: () => {},
    } });
    const handler = registered.get(RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND)!;
    const params = { runId: 'missing-run', requestId: 'request', approved: true, callerAuthority: 'present_user' };
    expect(await handler(params, { signal: new AbortController().signal, callerAuthority: 'account_automation' }))
      .toMatchObject({ ok: false, errorCode: 'execution_run_invalid_action_input' });
  });
  beforeEach(() => {
    // Many tests spy on axios.get; restore between tests so mockResolvedValueOnce
    // chains cannot leak across cases.
    vi.restoreAllMocks();
    readCredentialsMock.mockReset();
    resolveExecutionSurfacesMock.mockReset();
    resolveExecutionSurfacesMock.mockResolvedValue(emptyExecutionSurfaces());
    fetchServerFeaturesSnapshotMock.mockClear();
    fetchServerFeaturesSnapshotMock.mockResolvedValue({
      status: 'ready',
      features: {
        capabilities: {
          encryption: {
            storagePolicy: 'plaintext_only',
          },
        },
      },
    } as any);
    setActiveAccountSettingsSnapshot({
      source: 'none',
      settings: accountSettingsParse({}),
      settingsVersion: 0,
      loadedAtMs: 0,
      settingsSecretsReadKeys: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers a spawn nonce resolver for recovering timed-out session creation', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;
    const resolveSpawnSessionByNonce = vi.fn(async (_spawnNonce: string) => ({
      status: 'success',
      sessionId: 'session-from-nonce',
    } as const));

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
        resolveSpawnSessionByNonce,
      },
    });

    const handler = registered.get('daemon.spawnSession.resolveByNonce');
    expect(handler).toBeDefined();
    await expect(handler!({ spawnNonce: ' spawn-nonce-1 ' })).resolves.toEqual({
      status: 'success',
      sessionId: 'session-from-nonce',
    });
    expect(resolveSpawnSessionByNonce).toHaveBeenCalledWith('spawn-nonce-1', undefined);
  });

  it('drops empty legacy model input when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_options: unknown) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelId: '',
      modelUpdatedAt: 123,
    });

    const [spawnOptions] = spawnSession.mock.calls[0] ?? [];
    expect(spawnOptions).not.toHaveProperty('modelSelection');
    expect(spawnOptions).not.toHaveProperty('modelId');
    expect(spawnOptions).not.toHaveProperty('modelUpdatedAt');
  });

  it('forwards account settings version hints when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_options: unknown) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      accountSettingsVersionHint: 295,
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      accountSettingsVersionHint: 295,
    }));
  });

  it('drops whitespace-only legacy model input when resuming a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_options: unknown) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      directory: '/tmp',
      sessionId: 'sess_old',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      modelId: '   ',
      modelUpdatedAt: 456,
    });

    const [spawnOptions] = spawnSession.mock.calls[0] ?? [];
    expect(spawnOptions).not.toHaveProperty('modelSelection');
    expect(spawnOptions).not.toHaveProperty('modelId');
    expect(spawnOptions).not.toHaveProperty('modelUpdatedAt');
  });

  it('passes through environmentVariables when resuming a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_options: unknown) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      directory: '/tmp',
      sessionId: 'sess_old',
      backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' },
      environmentVariables: {
        HAPPIER_OPENCODE_BACKEND_MODE: 'server',
        HAPPIER_OPENCODE_SERVER_URL: 'http://127.0.0.1:4096/',
      },
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'sess_old',
      environmentVariables: {
        HAPPIER_OPENCODE_BACKEND_MODE: 'server',
        HAPPIER_OPENCODE_SERVER_URL: 'http://127.0.0.1:4096/',
      },
    }));
  });

  it.each([
    ['a sign-in token', { token: 'happy-account-token' }],
    ['a first prompt', { initialPrompt: 'Summarize the repo' }],
    ['an unknown permission mode', { permissionMode: 'not-a-mode' }],
  ])('refuses a start that carries %s', async (_what, extra) => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_options: unknown) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await expect(handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' },
      ...extra,
    })).resolves.toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST });
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('injects one daemon operation exclusion owner into external-session and handoff handlers', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-machine-rpc-operation-owner-'));
    const operationExclusion = createExternalSessionOperationExclusion({
      activeServerDir,
      ownerId: 'machine-rpc-operation-owner',
    });
    const externalSessions = await import('./rpcHandlers.externalSessions');
    const sessionHandoff = await import('./sessionHandoff/handlers');
    const registerExternalSessionsSpy = vi
      .spyOn(externalSessions, 'registerMachineExternalSessionsRpcHandlers')
      .mockImplementation(() => ({
        hostExternalSessionActionExecutor: {
          execute: async () => ({
            ok: false as const,
            errorCode: 'test_fixture_unavailable',
            error: 'External Action ingress is not exercised by this fixture.',
          }),
        },
        dispose: async () => {},
      }));
    const registerSessionHandoffSpy = vi
      .spyOn(sessionHandoff, 'registerMachineSessionHandoffRpcHandlers')
      .mockImplementation(() => {});
    const rpcHandlerManager = {
      registerHandler: vi.fn(),
    } as any;

    let releaseRepair!: () => void;
    const repairRelease = new Promise<void>((resolve) => {
      releaseRepair = resolve;
    });
    let signalRepairStarted!: () => void;
    const repairStarted = new Promise<void>((resolve) => {
      signalRepairStarted = resolve;
    });
    let repair: ReturnType<
      typeof operationExclusion.withPassiveRepairClaimBarrier
    > | null = null;
    let acquisition: ReturnType<typeof operationExclusion.acquire> | null = null;
    try {
      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
          stopSession: async () => true,
          requestShutdown: () => {},
        } as any,
        deps: { externalSessionOperationExclusion: operationExclusion },
      });

      const externalSessionsInput = registerExternalSessionsSpy.mock.calls[0]?.[0];
      const sessionHandoffInput = registerSessionHandoffSpy.mock.calls[0]?.[0];
      expect(externalSessionsInput?.operationExclusion).toBe(operationExclusion);
      expect(sessionHandoffInput?.sessionOperationExclusion).toBe(
        externalSessionsInput?.operationExclusion,
      );

      repair = externalSessionsInput!.operationExclusion!.withPassiveRepairClaimBarrier({
        sessionId: 'shared-owner-session',
        operationClaimId: 'passive-repair-claim',
      }, async () => {
        signalRepairStarted();
        await repairRelease;
      });
      await repairStarted;
      let acquisitionSettled = false;
      acquisition = sessionHandoffInput!.sessionOperationExclusion!.acquire({
        kind: 'handoff',
        sessionId: 'shared-owner-session',
        requestId: 'handoff-request',
        sourceMachineId: 'source-machine',
        targetMachineId: 'target-machine',
        semanticRequest: 'handoff-semantic-request',
      }).then((result) => {
        acquisitionSettled = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 5_100));
      expect(acquisitionSettled).toBe(false);

      releaseRepair();
      await repair;
      const acquired = await acquisition;
      expect(acquired).toMatchObject({ status: 'acquired' });
      if (acquired.status === 'acquired') {
        await acquired.claim.release();
      }
    } finally {
      releaseRepair();
      await repair?.catch(() => undefined);
      await acquisition?.catch(() => undefined);
      await rm(activeServerDir, { recursive: true, force: true });
    }
  }, 10_000);

  it('normalizes legacy experimentalCodexAcp spawn requests onto runtimeDescriptorV1', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_options: unknown) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      experimentalCodexAcp: true,
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    }));
    expect(spawnSession).toHaveBeenCalledWith(expect.not.objectContaining({
      codexBackendMode: expect.anything(),
    }));
    expect(spawnSession).toHaveBeenCalledWith(expect.not.objectContaining({
      experimentalCodexAcp: true,
    }));
  });

  it('canonicalizes legacy built-in agent field into backendTarget for fresh spawn requests', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      agent: 'codex',
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    }));
  });

  it('fails closed for fresh spawn requests with no resolvable backend identity', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    const result = await handler!({
      directory: '/tmp',
    });

    expect(result).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
      errorMessage: 'Agent target is required for fresh session spawn.',
    });
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('fails closed when customAcp is provided through compat or canonical backend-target transport identities', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    const fromLegacyAgent = await handler!({
      directory: '/tmp',
      agent: 'customAcp',
    });
    expect(fromLegacyAgent).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
      errorMessage: 'Invalid session spawn request',
    });

    const fromBuiltInTarget = await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'customAcp', sourceKind: 'built_in' },
    });
    expect(fromBuiltInTarget).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
      errorMessage: 'Invalid session spawn request',
    });
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('canonicalizes V1 backendTarget carriers before invoking the spawn handler', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    const fromBuiltInTarget = await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    });
    expect(fromBuiltInTarget).toEqual({ type: 'success', sessionId: 's1' });
    expect(spawnSession).toHaveBeenNthCalledWith(1, expect.objectContaining({
      directory: '/tmp',
      backendTarget: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
    }));

    const fromConfiguredTarget = await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
    });
    expect(fromConfiguredTarget).toEqual({ type: 'success', sessionId: 's1' });
    expect(spawnSession).toHaveBeenNthCalledWith(2, expect.objectContaining({
      directory: '/tmp',
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      },
    }));

    const fromBuiltInKey = await handler!({
      directory: '/tmp',
      backendTarget: 'agent:codex',
    });
    expect(fromBuiltInKey).toEqual({ type: 'success', sessionId: 's1' });
    expect(spawnSession).toHaveBeenNthCalledWith(3, expect.objectContaining({
      directory: '/tmp',
      backendTarget: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
    }));

    const fromConfiguredKey = await handler!({
      directory: '/tmp',
      backendTarget: 'acpBackend:review-bot',
    });
    expect(fromConfiguredKey).toEqual({ type: 'success', sessionId: 's1' });
    expect(spawnSession).toHaveBeenNthCalledWith(4, expect.objectContaining({
      directory: '/tmp',
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      },
    }));
  });

  it('keeps existing-session resume attach path available without backendTarget', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      sessionId: 'sess_old',
      directory: '/tmp',
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'sess_old',
    }));
    expect(spawnSession.mock.calls.at(0)).not.toHaveProperty('0.backendTarget');
  });

  it('passes through mcpSelection when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      capabilitySelection: { mcp: {
        v: 1,
        managedServersEnabled: false,
        forceIncludeServerIds: ['portable-playwright'],
        forceExcludeServerIds: ['workspace-db'],
      } },
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      capabilitySelection: { mcp: {
        v: 1,
        managedServersEnabled: false,
        forceIncludeServerIds: ['portable-playwright'],
        forceExcludeServerIds: ['workspace-db'],
      } },
    }));
  });

  it('passes through sessionConfigOptionOverrides when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 123,
        overrides: {
          speed: { updatedAt: 123, value: 'fast' },
        },
      },
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 123,
        overrides: {
          speed: { updatedAt: 123, value: 'fast' },
        },
      },
    }));
  });

  it('passes canonical transport-backed spawn fields through when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_options: unknown) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      spawnNonce: 'spawn-nonce-1',
      agentModeId: 'plan',
      agentModeUpdatedAt: 321,
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          anthropic: { source: 'connected', profileId: 'work' },
        },
      },
      transcriptStorage: 'direct',
      windowsTerminalWindowName: 'happier-qa',
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      spawnNonce: 'spawn-nonce-1',
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: 'work' },
        },
      },
      transcriptStorage: 'direct',
      windowsTerminalWindowName: 'happier-qa',
    }));
    const firstSpawnCall = spawnSession.mock.calls.at(0) as [unknown] | undefined;
    const forwardedSpawn = firstSpawnCall?.[0] as
      | {
          workspaceId?: string;
          workspaceLocationId?: string;
          workspaceCheckoutId?: string;
        }
      | undefined;
    expect(forwardedSpawn?.workspaceId).toBeUndefined();
    expect(forwardedSpawn?.workspaceLocationId).toBeUndefined();
    expect(forwardedSpawn?.workspaceCheckoutId).toBeUndefined();
  });

  it('generates a recoverable nonce for a start without one', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_options: unknown) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    const result = await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    });

    expect(result).toEqual({ type: 'success', sessionId: 's1' });
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      spawnNonce: expect.stringMatching(/\S/),
    }));
  });

  it('passes canonical transport-backed spawn fields through when resuming a session and preserves sessionId aliasing', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_options: unknown) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      sessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      spawnNonce: 'resume-nonce-1',
      profileId: 'profile-work',
      agentModeId: 'plan',
      agentModeUpdatedAt: 654,
      terminal: {
        mode: 'tmux',
        tmux: { sessionName: 'happy', isolated: true },
      },
      windowsRemoteSessionConsole: 'visible',
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          openai: { source: 'connected', profileId: 'default' },
        },
      },
      transcriptStorage: 'direct',
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      spawnNonce: 'resume-nonce-1',
      profileId: 'profile-work',
      terminal: {
        mode: 'tmux',
        tmux: { sessionName: 'happy', isolated: true },
      },
      windowsRemoteSessionConsole: 'visible',
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          'happier.voice.openai/openai': { source: 'connected', selection: 'profile', profileId: 'default' },
        },
      },
      transcriptStorage: 'direct',
    }));
    const [spawnOptions] = spawnSession.mock.calls[0] ?? [];
    expect(spawnOptions).not.toHaveProperty('initialPrompt');
    const firstResumeCall = spawnSession.mock.calls.at(0) as [unknown] | undefined;
    const resumedSpawn = firstResumeCall?.[0] as
      | {
          workspaceId?: string;
          workspaceLocationId?: string;
          workspaceCheckoutId?: string;
        }
      | undefined;
    expect(resumedSpawn?.workspaceId).toBeUndefined();
    expect(resumedSpawn?.workspaceLocationId).toBeUndefined();
    expect(resumedSpawn?.workspaceCheckoutId).toBeUndefined();
  });

  it('normalizes legacy experimentalCodexAcp resume requests onto runtimeDescriptorV1', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      sessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      experimentalCodexAcp: true,
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    }));
    expect(spawnSession).toHaveBeenCalledWith(expect.not.objectContaining({
      codexBackendMode: expect.anything(),
    }));
    expect(spawnSession).toHaveBeenCalledWith(expect.not.objectContaining({
      experimentalCodexAcp: true,
    }));
  });

  it('passes runtimeDescriptorV1 through resume requests without a Codex-specific shadow', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      sessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        provider: {
          backendMode: 'mcp',
          providerSessionId: 'codex-session-legacy',
          providerExtra: {
            owner: 'codex',
            schemaId: 'codex.agentRuntimeDescriptorExtra',
            v: 1,
            runtimeAffinity: {
              backendMode: 'appServer',
              providerSessionId: 'codex-session-1',
            },
          },
        },
      },
    });

    expect(spawnSession).toHaveBeenCalledTimes(1);
    const spawnArgs = (spawnSession.mock.calls as any[][])[0]?.[0];
    expect(spawnArgs).toMatchObject({
      existingSessionId: 'sess_old',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'mcp',
          providerSessionId: 'codex-session-legacy',
          agentExtra: {
            owner: 'codex',
            schemaId: 'codex.agentRuntimeDescriptorExtra',
            v: 1,
            runtimeAffinity: {
              backendMode: 'appServer',
              providerSessionId: 'codex-session-1',
            },
          },
        },
      },
    });
    expect(spawnArgs).not.toHaveProperty('codexBackendMode');
  });

  it('passes configured ACP backend backend targets through when resuming a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      sessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: {
        kind: 'backend',
        backendId: ' custom-kiro ',
        configuredBackendId: ' custom-kiro ',
        sourceKind: 'configured',
      },
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: {
        kind: 'backend',
        backendId: 'custom-kiro',
        configuredBackendId: 'custom-kiro',
        sourceKind: 'configured',
      },
    }));
  });

  it('passes through valid permissionMode values when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      permissionMode: 'yolo',
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'yolo' }));
  });

  it('registers bug report diagnostics handlers', async () => {
    const registered = new Map<string, (params: any, context?: RpcHandlerContext) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS)).toBe(true);
    expect(registered.has(RPC_METHODS.BUGREPORT_GET_LOG_TAIL)).toBe(true);
    expect(registered.has(RPC_METHODS.BUGREPORT_UPLOAD_ARTIFACT)).toBe(true);
  });

  it('registers session log tail handler (machine-scoped)', async () => {
    const registered = new Map<string, (params: any, context?: RpcHandlerContext) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has(RPC_METHODS.DAEMON_SESSION_LOG_TAIL)).toBe(true);
    expect(registered.has(RPC_METHODS.SESSION_LOG_TAIL)).toBe(false);
  });

  it('reads session log tails from paths under happyHomeDir', async () => {
    const root = '/tmp/happier-test-home';
    const logPath = join(root, 'stacks', 'stack-1', 'cli', 'logs', 'session.log');
    await mkdir(join(root, 'stacks', 'stack-1', 'cli', 'logs'), { recursive: true });
    await writeFile(logPath, 'line 1\nline 2\nline 3\n', 'utf8');

    const registered = new Map<string, (params: any, context?: RpcHandlerContext) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.DAEMON_SESSION_LOG_TAIL);
    expect(handler).toBeDefined();
    const result = await handler!({ path: logPath, maxBytes: 128 }, ownerContext);
    expect(result).toMatchObject({ success: true });
    expect(String((result as any).tail ?? '')).toContain('line 3');
  });

  it('rejects session log tail reads for paths outside happyHomeDir', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'rpc-sessionlog-deny-'));
    const outsideLogPath = join(sandbox, 'outside.log');
    await writeFile(outsideLogPath, 'outside log\n', 'utf8');

    const registered = new Map<string, (params: any, context?: RpcHandlerContext) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.DAEMON_SESSION_LOG_TAIL);
    expect(handler).toBeDefined();
    const result = await handler!({ path: outsideLogPath, maxBytes: 2048 }, ownerContext);
    expect(result).toMatchObject({ success: false });
    expect(String((result as any).error ?? '')).toContain('allowed');
  });

  it('registers daemon terminal handlers (disabled when explicitly configured off)', async () => {
    const prev = process.env.HAPPIER_DAEMON_TERMINAL_ENABLED;
    process.env.HAPPIER_DAEMON_TERMINAL_ENABLED = '0';

    try {
      const registered = new Map<string, (params: any) => Promise<any>>();
      const rpcHandlerManager = {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
          registered.set(method, handler);
        },
      } as any;

      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const ensure = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_ENSURE);
      const read = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_STREAM_READ_BYTES);
      const input = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_INPUT);
      const resize = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_RESIZE);
      const close = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_CLOSE);
      const restart = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_RESTART);

      expect(ensure).toBeDefined();
      expect(read).toBeDefined();
      expect(input).toBeDefined();
      expect(resize).toBeDefined();
      expect(close).toBeDefined();
      expect(restart).toBeDefined();

      expect(await ensure!({ terminalKey: 'k', cols: 80, rows: 24 })).toEqual({
        ok: false,
        errorCode: 'terminal_disabled',
        error: 'terminal_disabled',
      });

      expect(await read!({ terminalId: 't1', byteOffset: 0 })).toEqual({
        ok: false,
        code: 'terminal_disabled',
        message: 'terminal_disabled',
      });
    } finally {
      if (typeof prev === 'string') {
        process.env.HAPPIER_DAEMON_TERMINAL_ENABLED = prev;
      } else {
        delete process.env.HAPPIER_DAEMON_TERMINAL_ENABLED;
      }
    }
  });

  it('registers daemon execution run listing handler', async () => {
    let effectiveCores = 0.5;
    const resolveHostHomeServerIdentityId = vi.fn(async () => 'srv_marker_home');
    const registered = new Map<string, (params: any, context?: Partial<RpcHandlerContext>) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any, context?: Partial<RpcHandlerContext>) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      deps: { readMachineEffectiveCores: () => effectiveCores, currentServerId: 'marker-home', resolveHostHomeServerIdentityId },
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has((RPC_METHODS as any).DAEMON_EXECUTION_RUNS_LIST)).toBe(true);
    expect(registered.has(RPC_METHODS.DAEMON_EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE)).toBe(true);

    const runId = `run-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      const marker = {
        pid: process.pid,
        happySessionId: 'sess-1',
        runId,
        callId: 'call-1',
        sidechainId: 'side-1',
        intent: 'review',
        backendTarget: { kind: 'backend', backendId: 'claude' },
        status: 'running',
        startedAtMs: Date.now(),
        updatedAtMs: Date.now(),
      } satisfies Parameters<typeof writeExecutionRunMarker>[0];
      await writeExecutionRunMarker(marker);

      const handler = registered.get((RPC_METHODS as any).DAEMON_EXECUTION_RUNS_LIST);
      expect(handler).toBeDefined();

      const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
      const res = await handler!({});
      expect(res).toEqual(expect.objectContaining({
        runs: expect.any(Array),
      }));
      expect((res.runs as any[]).some((entry) => entry?.runId === runId)).toBe(true);

      const entry = (res.runs as any[]).find((r) => r?.runId === runId);
      expect(entry?.process?.cmd).toBeUndefined();
      expect(entry?.process?.cpu).toBeUndefined();
      const requester = { actorAccountId: 'marker-requester', custodianAccountId: 'marker-owner',
        machineId: 'marker-machine', installationId: 'marker-installation', role: 'use' as const,
        encryptionMode: 'plain' as const };
      // Legacy unattributed markers belong to the custodian, never a Use member.
      expect((await handler!({}, { machineAdmission: requester })).runs.some(
        (run: { runId: string }) => run.runId === runId)).toBe(false);
      await writeExecutionRunMarker({ ...marker,
        requesterWorkAttributionV1: { serverId: 'marker-home', accountId: requester.actorAccountId,
          machineId: requester.machineId, installationId: requester.installationId } });
      const ownRun = (await handler!({}, { machineAdmission: requester })).runs.find(
        (run: { runId: string }) => run.runId === runId);
      expect(ownRun).toBeDefined();
      expect(ownRun).not.toHaveProperty('requesterWorkAttributionV1');
      await writeExecutionRunMarker({ ...marker,
        requesterWorkAttributionV1: { serverId: 'srv_marker_home', accountId: requester.actorAccountId,
          machineId: requester.machineId, installationId: requester.installationId } });
      const homeReadsBefore = resolveHostHomeServerIdentityId.mock.calls.length;
      expect((await handler!({}, { machineAdmission: requester })).runs.some(
        (run: { runId: string }) => run.runId === runId)).toBe(true);
      expect(resolveHostHomeServerIdentityId.mock.calls.length - homeReadsBefore).toBe(1);
      await writeExecutionRunMarker({ ...marker,
        requesterWorkAttributionV1: { serverId: 'another-marker-home', accountId: requester.actorAccountId,
          machineId: requester.machineId, installationId: requester.installationId } });
      expect((await handler!({}, { machineAdmission: requester })).runs.some(
        (run: { runId: string }) => run.runId === runId)).toBe(false);
      await writeExecutionRunMarker({ ...marker,
        requesterWorkAttributionV1: { serverId: 'marker-home', accountId: requester.actorAccountId,
          machineId: requester.machineId, installationId: requester.installationId } });
      expect((await handler!({}, { machineAdmission: { ...requester, actorAccountId: 'other-requester' } })).runs.some(
        (run: { runId: string }) => run.runId === runId)).toBe(false);
      expect((await handler!({ requesterWorkAttributionV1: { accountId: requester.actorAccountId } },
        { machineAdmission: { ...requester, actorAccountId: 'other-requester' } })).runs.some(
        (run: { runId: string }) => run.runId === runId)).toBe(false);
      expect((await handler!({}, { machineAdmission: { ...requester, installationId: 'another-installation' } })).runs.some(
        (run: { runId: string }) => run.runId === runId)).toBe(false);
      expect((await handler!({}, { machineAdmission: { ...requester, role: 'manage' } })).runs.some(
        (run: { runId: string }) => run.runId === runId)).toBe(true);
      if (process.platform === 'linux' || process.platform === 'darwin') {
        expect(entry?.process?.pid).toBe(process.pid);
        expect(entry?.process?.memory).toBeGreaterThan(0);
        clock.mockReturnValue(1_000_010);
        const tooClose = await handler!({});
        expect(tooClose.runs.find((run: { runId: string }) => run.runId === runId)?.process?.cpu).toBeUndefined();
        clock.mockReturnValue(1_001_000);
        const eligible = await handler!({});
        expect(eligible.runs.find((run: { runId: string }) => run.runId === runId)?.process?.cpu).toBeTypeOf('number');
        effectiveCores = 0.25;
        clock.mockReturnValue(1_002_000);
        const capacityChanged = await handler!({});
        expect(capacityChanged.runs.find((run: { runId: string }) => run.runId === runId)?.process?.cpu).toBeUndefined();
        clock.mockReturnValue(1_003_000);
        const recovered = await handler!({});
        expect(recovered.runs.find((run: { runId: string }) => run.runId === runId)?.process?.cpu).toBeTypeOf('number');
      }
    } finally {
      await removeExecutionRunMarker(runId);
    }
  });


  it('routes execution-run authority through the exact live Session owner', async () => {
    const registered = new Map<string, (params: unknown) => Promise<unknown>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: unknown) => Promise<unknown>) => {
        registered.set(method, handler);
      },
    } as any;
    const resolveExecutionRunLiveBrokerAuthority = vi.fn(async () => ({
      status: 'current' as const,
      executionRunId: 'run-live-authority',
      occurrenceId: 'occurrence-live',
      parentSessionId: 'session-live-authority',
      intent: 'agent' as const,
      runtimeState: 'active_turn' as const,
      teamCredentialProviderModel: null,
    }));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
      deps: {
        currentMachineId: 'machine-live',
        executionRunRuntimeAccountId: 'account-live',
        getServerFeaturesSnapshot: () => ({
          status: 'ready',
          features: { capabilities: { serverIdentity: { serverIdentityId: 'server-live' } } },
        } as never),
        resolveExecutionRunLiveBrokerAuthority,
      },
    });
    try {
      await writeExecutionRunMarker({
        pid: process.pid,
        happySessionId: 'session-live-authority',
        runId: 'run-live-authority',
        callId: 'call-live-authority',
        sidechainId: 'side-live-authority',
        intent: 'agent',
        backendTarget: { kind: 'backend', backendId: 'claude' },
        status: 'running',
        startedAtMs: Date.now(),
        updatedAtMs: Date.now(),
      });
      const handler = registered.get(RPC_METHODS.DAEMON_EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE);
      await expect(handler?.({
        v: 1,
        requestNonce: '11111111-1111-4111-8111-111111111111',
        serverIdentityId: 'server-live',
        requestingAccountId: 'account-live',
        workerMachineId: 'machine-live',
        executionRunId: 'run-live-authority',
        expectedOccurrenceId: null,
      })).resolves.toMatchObject({ status: 'current', occurrenceId: 'occurrence-live' });
      expect(resolveExecutionRunLiveBrokerAuthority).toHaveBeenCalledWith({
        sessionId: 'session-live-authority',
        requestingAccountId: 'account-live',
        executionRunId: 'run-live-authority',
        expectedOccurrenceId: null,
      });
      // The Home's direct-material expectation reaches the attached Run's live
      // owner, which is the only one that can check the Run's own selection.
      const expectedDirectMaterialUse = {
        resourceId: 'resource-direct',
        slot: { kind: 'provider_model' as const },
        sourceMemberKey: 'provider-member',
      };
      await handler?.({
        v: 1,
        requestNonce: '55555555-5555-4555-8555-555555555555',
        serverIdentityId: 'server-live',
        requestingAccountId: 'account-live',
        workerMachineId: 'machine-live',
        executionRunId: 'run-live-authority',
        expectedOccurrenceId: null,
        expectedDirectMaterialUse,
      });
      expect(resolveExecutionRunLiveBrokerAuthority).toHaveBeenLastCalledWith({
        sessionId: 'session-live-authority',
        requestingAccountId: 'account-live',
        executionRunId: 'run-live-authority',
        expectedOccurrenceId: null,
        expectedDirectMaterialUse,
      });
    } finally {
      await removeExecutionRunMarker('run-live-authority');
    }
  });

  it('binds detached execution-run Actions to the injected Account policy', async () => {
    const registered = new Map<string, (params: unknown) => Promise<unknown>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: unknown) => Promise<unknown>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
      deps: {
        actionsSettingsProvider: {
          getActionsSettings: () => normalizeActionsSettingsV1({
            v: 1,
            actions: {
              'execution.run.list': { enabled: false },
            },
          }),
        },
      },
    });

    const handler = registered.get(SESSION_RPC_METHODS.EXECUTION_RUN_LIST);
    expect(handler).toBeDefined();
    await expect(handler!({ limit: 1 })).resolves.toMatchObject({
      ok: false,
      error: 'action_disabled',
      errorCode: 'action_disabled',
      failureCause: { errorCode: 'action_disabled', nativeErrorReason: 'disabled_by_settings' },
    });
  });

  it('rejects message-level fork requests with an uncommitted seq (<= 0)', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    const stopSession = vi.fn(async () => true);
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValue({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const parentMetadataPlain = JSON.stringify({ path: '/repo', flavor: 'claude' });

    const getSpy = vi.spyOn(axios, 'get');
    getSpy
      // fetch parent session record (for fork handler)
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 3,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: parentMetadataPlain,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any)
      // hydrateReplayDialogFromForkChain -> fetchSessionById(startingSessionId)
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 3,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: parentMetadataPlain,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any)
      // hydrateReplayDialogFromForkChain -> fetchEncryptedTranscriptMessages (beforeSeq=1 yields empty)
      .mockResolvedValueOnce({
        status: 200,
        data: { messages: [] },
      } as any);

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'seq', upToSeqInclusive: 0 },
      strategy: 'replay',
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
    expect(String((result as any).errorMessage ?? '')).toMatch(/commit|uncommit|seq/i);
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('rejects unknown replay agent ids (fail closed)', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_new' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY);
    expect(handler).toBeDefined();

    const getSpy = vi.spyOn(axios, 'get').mockImplementation(() => {
      throw new Error('should not call axios.get for unknown agent ids');
    });

    const machineKey = new Uint8Array(32).fill(11);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    readCredentialsMock.mockResolvedValue({
      token: 'token-1',
      encryption: { type: 'dataKey', machineKey, publicKey },
    });

    const result = await handler!({
      directory: '/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'not-a-real-agent' },
      approvedNewDirectoryCreation: true,
      replay: {
        previousSessionId: 'sess_prev',
        strategy: 'recent_messages',
        recentMessagesCount: 2,
        seedMode: 'draft',
      },
    });

    expect(spawnSession).not.toHaveBeenCalled();
    expect(getSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ type: 'error' });
  });

  it('includes stack diagnostics context for bug report collection when stack env is set', async () => {
    const stackHome = await mkdtemp(join(tmpdir(), 'rpc-bugreport-stack-'));
    const stackName = 'qa-stack';
    const stackBaseDir = join(stackHome, stackName);
    const stackLogsDir = join(stackBaseDir, 'logs');
    const envPath = join(stackBaseDir, 'env');
    const runtimePath = join(stackBaseDir, 'stack.runtime.json');
    const runnerLogPath = join(stackLogsDir, 'dev.log');

    await mkdir(stackLogsDir, { recursive: true });
    await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
    await writeFile(
      runtimePath,
      JSON.stringify({
        stackName,
        logs: {
          runner: runnerLogPath,
        },
      }, null, 2),
      'utf8',
    );
    await writeFile(runnerLogPath, 'runner output\n', 'utf8');

    const registered = new Map<string, (params: any, context?: RpcHandlerContext) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const previousStackName = process.env.HAPPIER_STACK_STACK;
    const previousEnvPath = process.env.HAPPIER_STACK_ENV_FILE;
    const previousRuntimePath = process.env.HAPPIER_STACK_RUNTIME_STATE_PATH;
    process.env.HAPPIER_STACK_STACK = stackName;
    process.env.HAPPIER_STACK_ENV_FILE = envPath;
    process.env.HAPPIER_STACK_RUNTIME_STATE_PATH = runtimePath;

    try {
      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const collectHandler = registered.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS);
      expect(collectHandler).toBeDefined();
      const diagnostics = await collectHandler!({}, ownerContext);
      expect(diagnostics.stackContext?.stackName).toBe(stackName);
      expect(diagnostics.stackContext?.runtimeStatePath).toBe(runtimePath);
      expect(diagnostics.stackContext?.logCandidates).toContain(runnerLogPath);
      expect(diagnostics.doctorSnapshot).toBeDefined();
    } finally {
      if (previousStackName === undefined) {
        delete process.env.HAPPIER_STACK_STACK;
      } else {
        process.env.HAPPIER_STACK_STACK = previousStackName;
      }
      if (previousEnvPath === undefined) {
        delete process.env.HAPPIER_STACK_ENV_FILE;
      } else {
        process.env.HAPPIER_STACK_ENV_FILE = previousEnvPath;
      }
      if (previousRuntimePath === undefined) {
        delete process.env.HAPPIER_STACK_RUNTIME_STATE_PATH;
      } else {
        process.env.HAPPIER_STACK_RUNTIME_STATE_PATH = previousRuntimePath;
      }
    }
  });

  it('rejects bug report log tail reads for paths outside diagnostics candidates', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'rpc-bugreport-deny-'));
    const outsideLogPath = join(sandbox, 'outside.log');
    await writeFile(outsideLogPath, 'outside log\n', 'utf8');

    const registered = new Map<string, (params: any, context?: RpcHandlerContext) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const logTailHandler = registered.get(RPC_METHODS.BUGREPORT_GET_LOG_TAIL);
    expect(logTailHandler).toBeDefined();
    const result = await logTailHandler!({
      path: outsideLogPath,
      maxBytes: 2048,
    }, ownerContext);

    expect(result).toMatchObject({
      ok: false,
    });
    expect(String(result.error ?? '')).toContain('not allowed');
  });

  it('bounds UTF-8 log tails by maxBytes for allowed log paths', async () => {
    const stackHome = await mkdtemp(join(tmpdir(), 'rpc-bugreport-utf8-'));
    const stackName = 'utf8-stack';
    const stackBaseDir = join(stackHome, stackName);
    const stackLogsDir = join(stackBaseDir, 'logs');
    const envPath = join(stackBaseDir, 'env');
    const runtimePath = join(stackBaseDir, 'stack.runtime.json');
    const runnerLogPath = join(stackLogsDir, 'runner.log');

    await mkdir(stackLogsDir, { recursive: true });
    await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
    await writeFile(
      runtimePath,
      JSON.stringify({
        stackName,
        logs: {
          runner: runnerLogPath,
        },
      }, null, 2),
      'utf8',
    );
    await writeFile(runnerLogPath, `${'😀'.repeat(2_000)}\nEND\n`, 'utf8');

    const registered = new Map<string, (params: any, context?: RpcHandlerContext) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const previousStackName = process.env.HAPPIER_STACK_STACK;
    const previousEnvPath = process.env.HAPPIER_STACK_ENV_FILE;
    const previousRuntimePath = process.env.HAPPIER_STACK_RUNTIME_STATE_PATH;
    process.env.HAPPIER_STACK_STACK = stackName;
    process.env.HAPPIER_STACK_ENV_FILE = envPath;
    process.env.HAPPIER_STACK_RUNTIME_STATE_PATH = runtimePath;

    try {
      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const logTailHandler = registered.get(RPC_METHODS.BUGREPORT_GET_LOG_TAIL);
      expect(logTailHandler).toBeDefined();
      const result = await logTailHandler!({
        path: runnerLogPath,
        maxBytes: 1024,
      }, ownerContext);

      expect(result).toMatchObject({
        ok: true,
      });
      const byteLength = Buffer.byteLength(String(result.tail ?? ''), 'utf8');
      expect(byteLength).toBeLessThanOrEqual(1024);
      expect(String(result.tail ?? '')).toContain('END');
    } finally {
      if (previousStackName === undefined) {
        delete process.env.HAPPIER_STACK_STACK;
      } else {
        process.env.HAPPIER_STACK_STACK = previousStackName;
      }
      if (previousEnvPath === undefined) {
        delete process.env.HAPPIER_STACK_ENV_FILE;
      } else {
        process.env.HAPPIER_STACK_ENV_FILE = previousEnvPath;
      }
      if (previousRuntimePath === undefined) {
        delete process.env.HAPPIER_STACK_RUNTIME_STATE_PATH;
      } else {
        process.env.HAPPIER_STACK_RUNTIME_STATE_PATH = previousRuntimePath;
      }
    }
  });

  it('ignores stack runtime runner paths outside stack logs directory', async () => {
    const stackHome = await mkdtemp(join(tmpdir(), 'rpc-bugreport-stack-scope-'));
    const stackName = 'scope-stack';
    const stackBaseDir = join(stackHome, stackName);
    const stackLogsDir = join(stackBaseDir, 'logs');
    const envPath = join(stackBaseDir, 'env');
    const runtimePath = join(stackBaseDir, 'stack.runtime.json');
    const runnerLogPath = join(stackLogsDir, 'runner.log');
    const outsideRunnerPath = join(stackHome, 'outside-runner.log');

    await mkdir(stackLogsDir, { recursive: true });
    await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
    await writeFile(
      runtimePath,
      JSON.stringify({
        stackName,
        logs: {
          runner: outsideRunnerPath,
        },
      }, null, 2),
      'utf8',
    );
    await writeFile(runnerLogPath, 'runner output\n', 'utf8');
    await writeFile(outsideRunnerPath, 'outside output\n', 'utf8');

    const registered = new Map<string, (params: any, context?: RpcHandlerContext) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const previousStackName = process.env.HAPPIER_STACK_STACK;
    const previousEnvPath = process.env.HAPPIER_STACK_ENV_FILE;
    const previousRuntimePath = process.env.HAPPIER_STACK_RUNTIME_STATE_PATH;
    process.env.HAPPIER_STACK_STACK = stackName;
    process.env.HAPPIER_STACK_ENV_FILE = envPath;
    process.env.HAPPIER_STACK_RUNTIME_STATE_PATH = runtimePath;

    try {
      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const collectHandler = registered.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS);
      expect(collectHandler).toBeDefined();
      const diagnostics = await collectHandler!({}, ownerContext);

      expect(diagnostics.stackContext?.logCandidates).toContain(runnerLogPath);
      expect(diagnostics.stackContext?.logCandidates).not.toContain(outsideRunnerPath);
    } finally {
      if (previousStackName === undefined) {
        delete process.env.HAPPIER_STACK_STACK;
      } else {
        process.env.HAPPIER_STACK_STACK = previousStackName;
      }
      if (previousEnvPath === undefined) {
        delete process.env.HAPPIER_STACK_ENV_FILE;
      } else {
        process.env.HAPPIER_STACK_ENV_FILE = previousEnvPath;
      }
      if (previousRuntimePath === undefined) {
        delete process.env.HAPPIER_STACK_RUNTIME_STATE_PATH;
      } else {
        process.env.HAPPIER_STACK_RUNTIME_STATE_PATH = previousRuntimePath;
      }
    }
  });

  it('registers daemon memory handlers when memory worker is provided', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    registerMachineMemoryRpcHandlers({
      rpcHandlerManager,
      memoryWorker: {
        waitForReady: async () => {},
        stop: () => {},
        reloadSettings: async () => {},
        clearIndex: async () => {},
        ensureUpToDate: async () => {},
        removeSessions: async () => {},
        reconcileRetainedSessionAccess: async () => {},
        listIndexedSessionIds: () => [],
        applySessionArchivedState: async () => {},
        getEmbeddingsDiagnostics: () => ({
          mode: 'disabled' as const,
          presetId: null,
          providerKind: null,
          modelId: null,
          runtimeState: 'unavailable' as const,
          usingFallback: false,
          lastError: null,
        }),
        getWorkerStatus: () => ({
          state: 'idle' as const,
          lastTickAtMs: null,
          lastInventoryAtMs: null,
          currentSessionId: null,
          currentPhase: null,
        }),
        getSettings: () => ({
          ...DEFAULT_MEMORY_SETTINGS,
          v: 1,
          enabled: false,
          enabledAtMs: 0,
          indexMode: 'hints',
          defaultScope: { type: 'global' as const },
          backfillPolicy: 'new_only' as const,
          deleteOnDisable: false,
          hints: {
            ...DEFAULT_MEMORY_SETTINGS.hints,
            summarizerBackendId: 'claude',
            summarizerModelId: 'default',
            summarizerPermissionMode: 'no_tools',
            windowSizeMessages: 40,
            maxShardChars: 12_000,
            maxSummaryChars: 500,
            paddingMessagesOnVerify: 8,
            updateMode: 'onIdle',
            idleDelayMs: 30_000,
            maxRunsPerHour: 12,
            failureBackoffBaseMs: 60_000,
            failureBackoffMaxMs: 900_000,
            maxShardsPerSession: 250,
            maxKeywords: 12,
            maxEntities: 12,
            maxDecisions: 12,
          },
          deep: {
            ...DEFAULT_MEMORY_SETTINGS.deep,
            recentDays: 30,
            maxChunkChars: 12_000,
            maxChunkMessages: 50,
            minChunkMessages: 5,
            includeAssistantAcpMessage: true,
            includeToolOutput: false,
            candidateLimit: 200,
            previewChars: 800,
            failureBackoffBaseMs: 60_000,
            failureBackoffMaxMs: 3_600_000,
          },
          embeddings: {
            mode: 'disabled',
            presetId: 'balanced',
            custom: null,
            blend: {
              ftsWeight: 1,
              embeddingWeight: 1,
            },
          },
          budgets: {
            maxDiskMbLight: 64,
            maxDiskMbDeep: 512,
          },
          worker: {
            tickIntervalMs: 10_000,
            inventoryRefreshIntervalMs: 60_000,
            maxSessionsPerTick: 2,
            sessionListPageLimit: 50,
          },
        }),
        borrowSearchIndexReaders: () => { throw new Error('Memory search is outside this fixture'); },
        getTier1DbPath: () => null,
        getDeepDbPath: () => null,
      },
    });

    expect(registered.has((RPC_METHODS as any).DAEMON_MEMORY_SEARCH)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_MEMORY_GET_WINDOW)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_MEMORY_STATUS)).toBe(true);
  });

  it('registers direct sessions handlers', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has((RPC_METHODS as any).DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_EXTERNAL_SESSION_LINK_ENSURE)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_EXTERNAL_SESSION_ATTACH)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_EXTERNAL_SESSION_DETACH)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_EXTERNAL_SESSION_STATUS_GET)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_EXTERNAL_SESSION_TAKEOVER)).toBe(true);
  });

  it('drops stale direct transfer handlers when the machine rpc surface is re-registered without transfer capability', async () => {
    const { RpcHandlerManager } = await import('../rpc/RpcHandlerManager');

    const rpcHandlerManager = new RpcHandlerManager({
      scopePrefix: 'machine-test',
      encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy',
    });

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
        directTransferImport: {
          prepareImportSession: async () => ({
            uploadId: 'upload-1',
            destDisplayPath: 'payload.bin',
            expectedSizeBytes: 4,
            chunkSizeBytes: 8,
            recipientPublicKeyBase64: 'recipient-key',
            expiresAt: 5_000,
            endpointCandidates: [],
          }),
          abortImportSession: async () => {},
        },
        directTransferExport: {
          prepareExportSession: async () => ({
            transferId: 'transfer-1',
            endpointCandidates: [],
            expiresAt: 5_000,
          }),
        },
      },
    });

    expect(rpcHandlerManager.hasHandler(RPC_METHODS.SPAWN_HAPPY_SESSION)).toBe(true);
    expect(rpcHandlerManager.hasHandler(RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE)).toBe(true);
    expect(rpcHandlerManager.hasHandler(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE)).toBe(true);

    const socketEmit = vi.fn();
    (rpcHandlerManager as any).socket = {
      emit: socketEmit,
    };

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's2' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(rpcHandlerManager.hasHandler(RPC_METHODS.SPAWN_HAPPY_SESSION)).toBe(true);
    expect(rpcHandlerManager.hasHandler(RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE)).toBe(false);
    expect(rpcHandlerManager.hasHandler(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE)).toBe(false);
    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.UNREGISTER, {
      method: `machine-test:${RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE}`,
    });
    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.UNREGISTER, {
      method: `machine-test:${RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE}`,
    });
  });

  it('registers session handoff handlers', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_START_V3)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_COMMIT_V3)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_ABORT_V3)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_STATUS_GET_V3)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_START)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_PREPARE_TARGET)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_COMMIT)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_ABORT)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_STATUS_GET)).toBe(true);
  });

});
