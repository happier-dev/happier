import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sourceAccountCollect, startingAccountCollect, withStartingAccountHome } from './forkCollectHome.testkit';

import type {
  ForkBackendResolution,
  ForkInheritedOverrides,
  ForkSpawnSession,
} from './forkLifecycleTypes';
import type { ForkSurfaceV1 } from '@happier-dev/agents';
import { updateSessionMetadataTupleWithRetry } from '@happier-dev/cli-common/sessionMetadata';
import {
  createSessionOwnerMetadataV1,
  projectSessionMetadataAgentVocabularyWriteCompatibilityV1,
  projectSessionOwnerCompatibilityViewV1,
  projectSessionSharedMetadataV1,
  type SessionOwnerMetadataV1,
} from '@happier-dev/protocol';
import { SPAWN_SESSION_ERROR_CODES } from '@/rpc/handlers/registerSessionHandlers';
import type { ProviderNativeForkHandler } from '@/session/fork/providerNativeForkHandler';

const mocks = vi.hoisted(() => ({
  updateSessionMetadataWithRetry: vi.fn(),
  fetchForkChildSessionOrThrow: vi.fn(),
  cleanupForkChildBestEffort: vi.fn(),
  archiveSessionBestEffort: vi.fn(),
  createConfiguredAcpBackend: vi.fn(),
  materializeConfiguredAcpEnvironment: vi.fn(),
}));

vi.mock('@/session/metadata/updateSessionMetadataWithRetry', () => ({
  updateSessionMetadataWithRetry: (...args: unknown[]) => mocks.updateSessionMetadataWithRetry(...args),
}));

vi.mock('./forkChildSessionRecovery', () => ({
  fetchForkChildSessionOrThrow: (...args: unknown[]) => mocks.fetchForkChildSessionOrThrow(...args),
  cleanupForkChildBestEffort: (...args: unknown[]) => mocks.cleanupForkChildBestEffort(...args),
  archiveSessionBestEffort: (...args: unknown[]) => mocks.archiveSessionBestEffort(...args),
}));

vi.mock('@/agent/acp/catalog/configured/createConfiguredAcpBackend', () => ({
  createConfiguredAcpBackend: (...args: unknown[]) => mocks.createConfiguredAcpBackend(...args),
}));

vi.mock('@/agent/acp/catalog/configured/materializeEnvironment', () => ({
  materializeConfiguredAcpEnvironment: (...args: unknown[]) => mocks.materializeConfiguredAcpEnvironment(...args),
}));

import { attemptSurfaceNativeFork } from './attemptSurfaceNativeFork';

const CONNECTED_SERVICES = {
  v: 2,
  bindingsByServiceId: {
    'happier.agent.codex/openai-codex': {
      source: 'connected',
      selection: 'profile',
      profileId: 'codex-work',
    },
  },
} as const;

const PARENT_MATERIALIZATION_IDENTITY = {
  v: 1,
  id: 'csm_parent_native_identity',
  createdAt: 100,
  source: 'first_spawn',
} as const;

function createBuiltInForkResolution(): ForkBackendResolution {
  return {
    ok: true,
    catalogAgentId: 'codex',
    agentHintAgentId: 'codex',
    backendTargetV2: {
      kind: 'backend',
      backendId: 'codex',
      sourceKind: 'built_in',
    },
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    replayFlavor: 'codex',
    metadataOverlay: {},
  };
}

function createOpenCodeForkResolution(): ForkBackendResolution {
  return {
    ok: true,
    catalogAgentId: 'opencode',
    agentHintAgentId: 'opencode',
    backendTargetV2: {
      kind: 'backend',
      backendId: 'opencode',
      sourceKind: 'built_in',
    },
    backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
    replayFlavor: 'opencode',
    metadataOverlay: {},
  } as unknown as ForkBackendResolution;
}

function createConnectedServiceInheritedOverrides(): ForkInheritedOverrides {
  return {
    metadata: { connectedServices: CONNECTED_SERVICES },
    spawn: { connectedServices: CONNECTED_SERVICES },
  };
}

let updatedCanonicalMetadata: Record<string, unknown> | null = null;

function readUpdatedMetadata(): Record<string, unknown> {
  if (!updatedCanonicalMetadata) throw new Error('Expected canonical metadata update');
  return updatedCanonicalMetadata;
}

// The Agent minted the forked child's id. Its surrounding whitespace, embedded
// newline and `/`, `+`, `=` bytes are identity: the resume request and the fork
// lineage must carry exactly these bytes or the child cannot be resumed.
const OPAQUE_FORKED_PROVIDER_SESSION_ID = '  provider\nses/AB+cd==  ';

function readForkLineageSessionIds(metadata: Record<string, unknown>): Readonly<{
  agentSessionId: unknown;
  predecessorVendorSessionId: unknown;
  backendMode: unknown;
  predecessorBackendMode: unknown;
}> {
  const forkV1 = metadata.forkV1 as {
    agentHint?: { agentSessionId?: unknown; backendMode?: unknown };
  } | undefined;
  const predecessor = projectSessionMetadataAgentVocabularyWriteCompatibilityV1(metadata);
  const predecessorForkV1 = predecessor.forkV1 as {
    providerHint?: { vendorSessionId?: unknown; backendMode?: unknown };
  } | undefined;
  return {
    agentSessionId: forkV1?.agentHint?.agentSessionId,
    predecessorVendorSessionId: predecessorForkV1?.providerHint?.vendorSessionId,
    backendMode: forkV1?.agentHint?.backendMode,
    predecessorBackendMode: predecessorForkV1?.providerHint?.backendMode,
  };
}

describe('fork connected-service child materialization identity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updatedCanonicalMetadata = null;
    mocks.cleanupForkChildBestEffort.mockResolvedValue({ status: 'stopped' });
    mocks.archiveSessionBestEffort.mockResolvedValue(undefined);
    mocks.fetchForkChildSessionOrThrow.mockResolvedValue({ id: 'child-session', metadata: '{}' });
    mocks.updateSessionMetadataWithRetry.mockImplementation(async (params: {
      updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
    }) => {
      const initialMetadata: Record<string, unknown> = {};
      const created = createSessionOwnerMetadataV1({ metadata: initialMetadata });
      if (!created.ok) throw new Error('Expected valid initial owner metadata');
      const result = await updateSessionMetadataTupleWithRetry<Record<string, unknown>, Record<string, unknown>>({
        initialSnapshot: {
          mode: 'owner',
          metadataLayoutVersion: 1,
          metadataVersion: 1,
          sharedMetadataCiphertext: 'shared-before',
          ownerMetadataEnvelope: { t: 'plain', v: created.ownerMetadata },
          agentStateVersion: 1,
          agentStateCiphertext: null,
          value: {
            metadata: initialMetadata,
            sharedMetadata: projectSessionSharedMetadataV1({ metadata: initialMetadata }),
            ownerMetadata: created.ownerMetadata,
            agentState: null,
          },
        },
        mutation: { kind: 'metadata', update: params.updater },
        crypto: {
          encryptPayload: async (value: unknown) => JSON.stringify(value),
          encodeOwnerMetadata: async (value: SessionOwnerMetadataV1) => ({ t: 'plain', v: value }),
        },
        commit: async () => ({ result: 'success', metadataVersion: 2, agentStateVersion: 2 }),
      });
      if (result.mode !== 'owner') throw new Error('Expected owner metadata result');
      updatedCanonicalMetadata = projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: result.value.sharedMetadata,
        ownerMetadata: result.value.ownerMetadata,
      });
    });
    mocks.materializeConfiguredAcpEnvironment.mockReturnValue({ env: {}, secretValues: [] });
  });

  it('uses a fresh identity and the starting Account choice for a provider-native child', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: OPAQUE_FORKED_PROVIDER_SESSION_ID,
      launch: {},
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-native' });

    const input = {
      route: 'surface' as const,
      parentSessionId: 'parent-session',
      parentMetadata: {
        sessionMessageCollect: sourceAccountCollect,
        connectedServiceMaterializationIdentityV1: PARENT_MATERIALIZATION_IDENTITY,
      },
      directory: '/tmp/project',
      forkPoint: { type: 'latest' as const },
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'native-nonce',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: createConnectedServiceInheritedOverrides(),
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    };
    const result = await withStartingAccountHome((credentials) => attemptSurfaceNativeFork({ ...input, credentials }));

    const spawnIdentity = spawnSession.mock.calls[0]?.[0].connectedServiceMaterializationIdentityV1;
    const updatedMetadata = readUpdatedMetadata();
    expect(result).toEqual({ ok: true, childSessionId: 'child-native' });
    expect(spawnSession.mock.calls[0]?.[0].sessionMessageCollect).toEqual(startingAccountCollect);
    expect(fork).toHaveBeenCalledWith({
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      forkPoint: { kind: 'latest' },
    });
    expect(spawnIdentity).toEqual(expect.objectContaining({
      v: 1,
      id: expect.stringMatching(/^csm_/),
    }));
    expect(spawnIdentity?.id).not.toBe(PARENT_MATERIALIZATION_IDENTITY.id);
    expect(updatedMetadata.connectedServices).toEqual(CONNECTED_SERVICES);
    expect(updatedMetadata.connectedServiceMaterializationIdentityV1).toEqual(spawnIdentity);
    expect(spawnSession.mock.calls[0]?.[0].resume).toBe(OPAQUE_FORKED_PROVIDER_SESSION_ID);
    expect(readForkLineageSessionIds(updatedMetadata)).toEqual({
      agentSessionId: OPAQUE_FORKED_PROVIDER_SESSION_ID,
      predecessorVendorSessionId: OPAQUE_FORKED_PROVIDER_SESSION_ID,
      backendMode: undefined,
      predecessorBackendMode: undefined,
    });
    expect(readForkLineageSessionIds(updatedMetadata).agentSessionId)
      .not.toBe(OPAQUE_FORKED_PROVIDER_SESSION_ID.trim());
  });

  it('reports an interrupted provider-native dispatch as an unknown outcome without spawning', async () => {
    const controller = new AbortController();
    const spawnSession = vi.fn<ForkSpawnSession>();
    const result = await attemptSurfaceNativeFork({
      route: 'surface',
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      forkPoint: { type: 'latest' },
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'interrupted-native-fork',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: { metadata: {}, spawn: {} },
      signal: controller.signal,
      forkSurface: { fork: async () => {
        controller.abort(new Error('RPC request cancelled by caller'));
        throw new DOMException('Vendor transport interrupted', 'AbortError');
      } },
      spawnSession,
      stopSession: vi.fn(),
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
      errorMessage: expect.stringContaining('outcome is unknown'),
    });
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('fails closed without spawning when provider-native fork returns an empty vendor session id', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: '   ',
      launch: {},
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-native' });

    const input = {
      route: 'surface' as const,
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      forkPoint: { type: 'latest' as const },
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'native-nonce',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    };

    const result = await attemptSurfaceNativeFork(input);

    expect(result).toEqual({
      ok: false,
      errorCode: expect.any(String),
      errorMessage: expect.stringContaining('providerSessionId'),
    });
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('returns an indeterminate no-spawn result when provider-native fork returns owner-private Session state', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: 'codex-child-thread',
      launch: {
        sessionStateUpdates: [{
          fieldId: 'runtime.externalSessionOperation',
          value: 'private-operation',
        }],
      },
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-native' });

    const result = await attemptSurfaceNativeFork({
      route: 'surface',
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      forkPoint: { type: 'latest' },
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'private-state-nonce',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: { metadata: {}, spawn: {} },
      forkSurface: { fork } as ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    });

    expect(result).toEqual({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
      errorMessage: expect.any(String),
    });
    expect(fork).toHaveBeenCalledTimes(1);
    expect(spawnSession).not.toHaveBeenCalled();
    expect(mocks.fetchForkChildSessionOrThrow).not.toHaveBeenCalled();
    expect(mocks.updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('does not fall back after provider-native auto fork times out waiting for webhook', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: 'codex-child-thread',
      launch: {},
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
        errorMessage: 'Timed out waiting for session webhook',
      });

    const result = await attemptSurfaceNativeFork({
      route: 'surface',
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      forkPoint: { type: 'latest' as const },
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'native-timeout-nonce',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
    });
    expect(mocks.archiveSessionBestEffort).not.toHaveBeenCalled();
    expect(mocks.cleanupForkChildBestEffort).not.toHaveBeenCalled();
  });

  it('does not fall back after provider-native auto fork commits but spawn returns a non-ambiguous error', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: 'codex-child-thread',
      launch: {},
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'spawn rejected after vendor fork',
      });

    const result = await attemptSurfaceNativeFork({
      route: 'surface',
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      forkPoint: { type: 'latest' as const },
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'native-error-nonce',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    });

    expect(result).toEqual({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
      errorMessage: 'spawn rejected after vendor fork',
    });
    expect(mocks.archiveSessionBestEffort).not.toHaveBeenCalled();
    expect(mocks.cleanupForkChildBestEffort).not.toHaveBeenCalled();
  });

  it('does not fall back after provider-native child finalization reaches a terminal archive failure', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: 'codex-child-thread',
      launch: {},
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-native' });
    const stopSession = vi.fn();
    mocks.updateSessionMetadataWithRetry.mockRejectedValueOnce(
      new Error('metadata finalization failed'),
    );
    mocks.archiveSessionBestEffort.mockRejectedValueOnce(
      Object.assign(new Error('still active'), { code: 'session_active' }),
    );

    const result = await attemptSurfaceNativeFork({
      route: 'surface',
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      forkPoint: { type: 'latest' as const },
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'native-finalization-failure',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
      errorMessage: 'metadata finalization failed',
    });
    expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledOnce();
    expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledWith({
      credentials: {
        token: 'token',
        encryption: { type: 'legacy', secret: new Uint8Array([1]) },
      },
      fallbackStopSession: stopSession,
      sessionId: 'child-native',
    });
    expect(mocks.archiveSessionBestEffort).toHaveBeenCalledOnce();
    expect(mocks.archiveSessionBestEffort).toHaveBeenCalledWith('token', 'child-native');
    expect(mocks.cleanupForkChildBestEffort.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.archiveSessionBestEffort.mock.invocationCallOrder[0]!,
    );
  });

  it('waits for one machine-local stop before propagating a provider-native post-spawn authentication error', async () => {
    const authenticationError = Object.assign(new Error('expired credentials'), {
      response: { status: 401 },
    });
    mocks.fetchForkChildSessionOrThrow.mockRejectedValueOnce(authenticationError);
    let releaseCleanup: (() => void) | undefined;
    mocks.cleanupForkChildBestEffort.mockImplementationOnce(
      async (input: Readonly<{
        fallbackStopSession: (sessionId: string) => Promise<unknown>;
        sessionId: string;
      }>) => {
        await input.fallbackStopSession(input.sessionId);
        await new Promise<void>((resolve) => {
          releaseCleanup = resolve;
        });
      },
    );
    const stopSession = vi.fn();
    const attempt = attemptSurfaceNativeFork({
      route: 'surface',
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      forkPoint: { type: 'latest' as const },
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'native-auth-failure',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: {
        fork: vi.fn().mockResolvedValue({
          providerSessionId: 'codex-child-thread',
          launch: {},
        }),
      } satisfies ForkSurfaceV1,
      spawnSession: vi.fn<ForkSpawnSession>()
        .mockResolvedValue({ type: 'success', sessionId: 'child-native' }),
      stopSession,
    });
    let settled = false;
    void attempt.finally(() => {
      settled = true;
    }).catch(() => undefined);

    await vi.waitFor(() => {
      expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledOnce();
    });
    expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledWith({
      credentials: {
        token: 'token',
        encryption: { type: 'legacy', secret: new Uint8Array([1]) },
      },
      fallbackStopSession: stopSession,
      sessionId: 'child-native',
    });
    expect(stopSession).toHaveBeenCalledOnce();
    expect(stopSession).toHaveBeenCalledWith('child-native');
    expect(settled).toBe(false);
    expect(mocks.archiveSessionBestEffort).not.toHaveBeenCalled();

    releaseCleanup?.();
    await expect(attempt).rejects.toBe(authenticationError);
    expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledOnce();
    expect(stopSession).toHaveBeenCalledOnce();
  });

  it('preserves non-Codex runtime backend mode in provider-native fork spawn and metadata', async () => {
    const runtimeDescriptorV1 = {
      v: 1,
      agentId: 'opencode',
      agent: {
        backendMode: 'server',
        providerSessionId: 'opencode-child-thread',
      },
    } as const;
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: 'opencode-child-thread',
      launch: {
        sessionStateUpdates: [
          {
            fieldId: 'identity.runtimeDescriptor',
            value: runtimeDescriptorV1,
          },
        ],
      },
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-opencode' });

    const result = await attemptSurfaceNativeFork({
      route: 'surface',
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      forkPoint: { type: 'latest' as const },
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'native-nonce',
      forkBackendResolution: createOpenCodeForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    });

    const updatedMetadata = readUpdatedMetadata();
    expect(result).toEqual({ ok: true, childSessionId: 'child-opencode' });
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      runtimeDescriptorV1,
    }));
    expect(updatedMetadata.forkV1).toMatchObject({
      agentHint: {
        agentId: 'opencode',
        backendMode: 'server',
        agentSessionId: 'opencode-child-thread',
      },
    });
    expect(readForkLineageSessionIds(updatedMetadata)).toEqual({
      agentSessionId: 'opencode-child-thread',
      predecessorVendorSessionId: 'opencode-child-thread',
      backendMode: 'server',
      predecessorBackendMode: 'server',
    });
  });

  it('uses a bridge-resolved built-in fork surface for ACP latest fork without catalog fallback', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: OPAQUE_FORKED_PROVIDER_SESSION_ID,
      launch: {
        directory: '/tmp/surface-child',
        environmentVariables: { SURFACE_FORK: '1' },
        sessionStateUpdates: [{
          fieldId: 'identity.runtimeDescriptor',
          value: {
            v: 1,
            agentId: 'codex',
            agent: { backendMode: 'acp' },
          },
        }],
      },
    });
    mocks.createConfiguredAcpBackend.mockReturnValue(null);
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-acp-surface' });

    const input = {
      route: 'acp_latest' as const,
      forkPoint: { type: 'latest' as const },
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {
        agentRuntimeDescriptorV1: {
          v: 1,
          agentId: 'codex',
          provider: { providerSessionId: 'vendor-parent' },
        },
      },
      directory: '/tmp/project',
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'built-in-acp-nonce',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    };

    const result = await attemptSurfaceNativeFork(input);

    expect(result).toEqual({ ok: true, childSessionId: 'child-acp-surface' });
    expect(fork).toHaveBeenCalledWith({
      parentSessionId: 'parent-session',
      parentMetadata: {
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'codex',
          agent: { providerSessionId: 'vendor-parent' },
        },
      },
      directory: '/tmp/project',
      forkPoint: { kind: 'latest' },
    });
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/tmp/surface-child',
      resume: OPAQUE_FORKED_PROVIDER_SESSION_ID,
      environmentVariables: { SURFACE_FORK: '1' },
    }));
    expect(readForkLineageSessionIds(readUpdatedMetadata())).toEqual({
      agentSessionId: OPAQUE_FORKED_PROVIDER_SESSION_ID,
      predecessorVendorSessionId: OPAQUE_FORKED_PROVIDER_SESSION_ID,
      backendMode: 'acp',
      predecessorBackendMode: 'acp',
    });
    expect(readForkLineageSessionIds(readUpdatedMetadata()).agentSessionId)
      .not.toBe(OPAQUE_FORKED_PROVIDER_SESSION_ID.trim());
  });

  it('fails closed without spawning when ACP latest fork returns an empty vendor session id', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: '   ',
      launch: {},
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-acp' });

    const result = await attemptSurfaceNativeFork({
      route: 'acp_latest',
      forkPoint: { type: 'latest' },
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'empty-acp-nonce',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    });

    expect(result).toEqual({
      ok: false,
      errorCode: expect.any(String),
      errorMessage: expect.stringContaining('providerSessionId'),
    });
    expect(fork).toHaveBeenCalled();
    expect(mocks.createConfiguredAcpBackend).not.toHaveBeenCalled();
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('fails closed before spawning when ACP latest fork returns owner-private Session state', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: 'vendor-child-acp',
      launch: {
        sessionStateUpdates: [{
          fieldId: 'runtime.externalSessionOperation',
          value: 'private-operation',
        }],
      },
    });
    const spawnSession = vi.fn<ForkSpawnSession>();

    const result = await attemptSurfaceNativeFork({
      route: 'acp_latest',
      forkPoint: { type: 'latest' },
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'private-state-acp',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: { metadata: {}, spawn: {} },
      forkSurface: { fork } as ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    });

    expect(result).toBeNull();
    expect(spawnSession).not.toHaveBeenCalled();
    expect(mocks.fetchForkChildSessionOrThrow).not.toHaveBeenCalled();
    expect(mocks.updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('does not fall back after ACP latest auto fork times out waiting for webhook', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: 'vendor-child-surface',
      launch: {},
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
        errorMessage: 'Timed out waiting for session webhook',
      });

    const result = await attemptSurfaceNativeFork({
      route: 'acp_latest',
      forkPoint: { type: 'latest' },
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'acp-timeout-nonce',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
    });
    expect(mocks.archiveSessionBestEffort).not.toHaveBeenCalled();
    expect(mocks.cleanupForkChildBestEffort).not.toHaveBeenCalled();
  });

  it('does not fall back after ACP latest auto fork commits but spawn returns a non-ambiguous error', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: 'vendor-child-surface',
      launch: {},
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'ACP spawn rejected after vendor fork',
      });

    const result = await attemptSurfaceNativeFork({
      route: 'acp_latest',
      forkPoint: { type: 'latest' },
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'acp-error-nonce',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession: vi.fn(),
    });

    expect(result).toEqual({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
      errorMessage: 'ACP spawn rejected after vendor fork',
    });
    expect(mocks.archiveSessionBestEffort).not.toHaveBeenCalled();
    expect(mocks.cleanupForkChildBestEffort).not.toHaveBeenCalled();
  });

  it('does not fall back after ACP child finalization reaches a terminal archive failure', async () => {
    const fork = vi.fn().mockResolvedValue({
      providerSessionId: 'vendor-child-surface',
      launch: {},
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-acp' });
    const stopSession = vi.fn();
    mocks.updateSessionMetadataWithRetry.mockRejectedValueOnce(
      new Error('metadata finalization failed'),
    );
    mocks.archiveSessionBestEffort.mockRejectedValueOnce(
      Object.assign(new Error('still active'), { code: 'session_active' }),
    );

    const result = await attemptSurfaceNativeFork({
      route: 'acp_latest',
      forkPoint: { type: 'latest' },
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'acp-finalization-failure',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { fork } satisfies ForkSurfaceV1,
      spawnSession,
      stopSession,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
      errorMessage: 'metadata finalization failed',
    });
    expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledOnce();
    expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledWith({
      credentials: {
        token: 'token',
        encryption: { type: 'legacy', secret: new Uint8Array([1]) },
      },
      fallbackStopSession: stopSession,
      sessionId: 'child-acp',
    });
    expect(mocks.archiveSessionBestEffort).toHaveBeenCalledOnce();
    expect(mocks.archiveSessionBestEffort).toHaveBeenCalledWith('token', 'child-acp');
    expect(mocks.cleanupForkChildBestEffort.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.archiveSessionBestEffort.mock.invocationCallOrder[0]!,
    );
  });

  it.each([
    ['Action operation Stop', new DOMException('Fork cancelled', 'AbortError')],
    ['RPC caller cancellation', new Error('RPC request cancelled by caller')],
  ])('cancels the in-flight ACP fork before a child can start on %s', async (_label, cancelled) => {
    const controller = new AbortController();
    const fork: ProviderNativeForkHandler = async ({ signal }) => {
      expect(signal).toBe(controller.signal);
      controller.abort(cancelled);
      signal?.throwIfAborted();
      return { providerSessionId: 'native-child', launch: {} };
    };
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-acp' });
    const input = {
      route: 'acp_latest' as const,
      forkPoint: { type: 'latest' as const },
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      effectiveCutoffSeqInclusive: 10,
      signal: controller.signal,
      spawnNonce: 'acp-fork-cancelled',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: { metadata: {}, spawn: {} },
      forkSurface: { fork },
      spawnSession,
      stopSession: vi.fn(),
    };

    await expect(attemptSurfaceNativeFork(input)).rejects.toBe(cancelled);
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('waits for one machine-local stop before propagating an ACP post-spawn authentication error', async () => {
    const authenticationError = Object.assign(new Error('expired credentials'), {
      response: { status: 403 },
    });
    mocks.fetchForkChildSessionOrThrow.mockRejectedValueOnce(authenticationError);
    let releaseCleanup: (() => void) | undefined;
    mocks.cleanupForkChildBestEffort.mockImplementationOnce(
      async (input: Readonly<{
        fallbackStopSession: (sessionId: string) => Promise<unknown>;
        sessionId: string;
      }>) => {
        await input.fallbackStopSession(input.sessionId);
        await new Promise<void>((resolve) => {
          releaseCleanup = resolve;
        });
      },
    );
    const stopSession = vi.fn();
    const attempt = attemptSurfaceNativeFork({
      route: 'acp_latest',
      forkPoint: { type: 'latest' },
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/project',
      effectiveCutoffSeqInclusive: 10,
      spawnNonce: 'acp-auth-failure',
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: {
        fork: vi.fn().mockResolvedValue({
          providerSessionId: 'vendor-child-surface',
          launch: {},
        }),
      } satisfies ForkSurfaceV1,
      spawnSession: vi.fn<ForkSpawnSession>()
        .mockResolvedValue({ type: 'success', sessionId: 'child-acp' }),
      stopSession,
    });
    let settled = false;
    void attempt.finally(() => {
      settled = true;
    }).catch(() => undefined);

    await vi.waitFor(() => {
      expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledOnce();
    });
    expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledWith({
      credentials: {
        token: 'token',
        encryption: { type: 'legacy', secret: new Uint8Array([1]) },
      },
      fallbackStopSession: stopSession,
      sessionId: 'child-acp',
    });
    expect(stopSession).toHaveBeenCalledOnce();
    expect(stopSession).toHaveBeenCalledWith('child-acp');
    expect(settled).toBe(false);
    expect(mocks.archiveSessionBestEffort).not.toHaveBeenCalled();

    releaseCleanup?.();
    await expect(attempt).rejects.toBe(authenticationError);
    expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledOnce();
    expect(stopSession).toHaveBeenCalledOnce();
  });
});
