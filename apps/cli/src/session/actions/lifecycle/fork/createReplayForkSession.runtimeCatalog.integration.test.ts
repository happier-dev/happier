import { expectTeamAsk, startWithTeamAsk } from '@/session/creation/teamAsk.testkit';
import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';
import { createServer } from 'node:http';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { sourceAccountCollect, startingAccountCollect, withStartingAccountHome } from './forkCollectHome.testkit';

import type { ForkBackendResolution, ForkSpawnSession } from './forkLifecycleTypes';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import { withCliApiToken } from '@/auth/cliApiToken';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createForkSessionLifecycleActionHandler } from '../createForkSessionLifecycleActionHandler';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { resolveSessionForkBackendTarget } from '@/session/fork/backendTarget';
import { SPAWN_SESSION_ERROR_CODES } from '@/rpc/handlers/registerSessionHandlers';
import type { ForkSurfaceV1 } from '@happier-dev/agents';
import { deriveSessionCreationTagV1, ProviderConnectionIdSchema } from '@happier-dev/protocol';

const getOrCreateSessionByTagMock = vi.fn();
const fetchSessionByIdCompatMock = vi.fn();
const resolveReplaySeedDraftMock = vi.fn();
const archiveSessionOnceInactiveMock = vi.fn();
const fetchSessionOrganizationPlacementMock = vi.fn();
const validateStoredAuthTokenAgainstActiveServerMock = vi.fn();
const fetchAccountEncryptionCurrentnessMock = vi.fn();
const sendSessionMessageMock = vi.fn();

vi.mock('@/session/replay/resolveReplaySeedDraft', () => ({
  resolveReplaySeedDraft: (...args: unknown[]) => resolveReplaySeedDraftMock(...args),
}));

vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  getOrCreateSessionByTag: (...args: unknown[]) => getOrCreateSessionByTagMock(...args),
  fetchSessionByIdCompat: (...args: unknown[]) => fetchSessionByIdCompatMock(...args),
  fetchSessionOrganizationPlacement: (...args: unknown[]) => fetchSessionOrganizationPlacementMock(...args),
}));

vi.mock('@/auth/validateStoredAuthTokenAgainstActiveServer', () => ({
  validateStoredAuthTokenAgainstActiveServer: (...args: unknown[]) =>
    validateStoredAuthTokenAgainstActiveServerMock(...args),
}));

vi.mock('@/api/client/connectedServiceCredentialApi', () => ({
  fetchAccountEncryptionCurrentness: (...args: unknown[]) => fetchAccountEncryptionCurrentnessMock(...args),
}));

vi.mock('@/session/services/archiveSessionOnceInactive', () => ({
  archiveSessionOnceInactive: (...args: unknown[]) => archiveSessionOnceInactiveMock(...args),
}));

vi.mock('@/session/services/sendSessionMessage', () => ({
  sendSessionMessage: (...args: unknown[]) => sendSessionMessageMock(...args),
}));

import { createReplayForkSession } from './createReplayForkSession';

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
  id: 'csm_parent_replay_identity',
  createdAt: 100,
  source: 'first_spawn',
} as const;

function createBuiltInForkResolution(): ForkBackendResolution {
  return {
    ok: true,
    catalogAgentId: 'codex',
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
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

async function withReplayHome<T>(
  machineId: string,
  run: () => Promise<T>,
  selectedMessage?: Readonly<{ sessionId: string; seq: number; replay?: boolean }>,
): Promise<T> {
  const server = createServer((request, response) => {
    let body: object;
    if (request.method === 'GET' && request.url === `/v1/access-keys/child-session/${machineId}`) {
      body = { accessKey: 'fixture-key' };
    } else if (request.method === 'POST' && request.url === '/v2/sessions/lookup-by-tags') {
      body = { sessions: [] };
    } else if (request.method === 'GET' && request.url === '/v1/account/encryption/currentness') {
      body = createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 1, updatedAt: 1 });
    } else if (request.method === 'GET' && selectedMessage) {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== `/v1/sessions/${selectedMessage.sessionId}/messages`
        || url.searchParams.get('beforeSeq') !== String(selectedMessage.seq + 1)
        || (!selectedMessage.replay && url.searchParams.get('limit') !== '1')) {
        response.writeHead(404).end();
        return;
      }
      const messages = [{
        id: 'selected-row', seq: selectedMessage.seq, createdAt: 2,
        content: { t: 'plain' as const, v: selectedMessage.replay
          ? { role: 'user', content: { type: 'text', text: 'Continue the fixture conversation' } }
          : { role: 'agent', content: { type: 'text', text: 'Completed turn' } } },
      }];
      body = selectedMessage.replay ? createReplayMessagesPage({ messages, hasMore: false }) : { messages };
    } else {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Expected a loopback listener');
    return await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, run);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

describe('createReplayForkSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getOrCreateSessionByTagMock.mockResolvedValue({ session: { id: 'child-session' }, created: true });
    resolveReplaySeedDraftMock.mockResolvedValue({
      status: 'seeded',
      seedDraft: 'Replay this conversation',
      dialog: [],
      summaryText: null,
      sourceCutoffSeqInclusive: 3,
      referencedSessionMediaWorkspacePaths: [],
    });
    fetchSessionOrganizationPlacementMock.mockResolvedValue({ folderId: null, tagIds: [] });
    validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue({ state: 'valid' });
    fetchAccountEncryptionCurrentnessMock.mockResolvedValue({ mode: 'plain', version: 1 });
    archiveSessionOnceInactiveMock.mockResolvedValue({ archivedAt: 1 });
  });

  afterEach(() => resetActiveAccountSettingsSnapshotForTests());

  it.each([
    ['cli', 'replay'],
    ['agent', 'auto'],
  ] as const)('refuses a %s fork using %s when the Account disables Replay', async (surface, strategy) => {
    setActiveAccountSettingsSnapshot({
      source: 'network', settings: accountSettingsParse({ sessionReplayEnabled: false }),
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    });
    const parentSessionId = 'parent-session';
    fetchSessionByIdCompatMock.mockResolvedValue({
      id: parentSessionId, seq: 3, encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'gemini', path: '/tmp/parent', machineId: 'machine' }),
    });
    const spawnSession = vi.fn<ForkSpawnSession>().mockResolvedValue({ type: 'success', sessionId: 'child-session' });
    const handler = createForkSessionLifecycleActionHandler({
      sessionHostBridge: getSessionHostBridge(),
      resolveExecutionSurfaces: async () => ({
        terminalRuntime: null, externalSession: null, attach: null, handoff: null, fork: null, checkpoint: null,
      }),
      handlers: { spawnSession, stopSession: async () => false },
    });
    const executor = createActionExecutor({
      sessionFork: ({ sessionId, strategy: requestedStrategy, forkPoint }) =>
        handler({ v: 1, parentSessionId: sessionId, strategy: requestedStrategy, forkPoint }),
    });
    const result = await withReplayHome('machine', () =>
      withCliApiToken(`hap_v1_123e4567-e89b-42d3-a456-426614174000_${'A'.repeat(43)}`, () =>
        executor.execute('session.fork', { sessionId: parentSessionId, strategy }, { surface, defaultSessionId: parentSessionId })));
    expect(result).toMatchObject({ ok: false, errorCode: 'action_disabled', error: 'disabled_by_settings', effectAttempted: false });
    expect(spawnSession).not.toHaveBeenCalled();
    expect(getOrCreateSessionByTagMock).not.toHaveBeenCalled();
  });

  it('applies Account Replay policy when a point fork has no persisted checkpoint', async () => {
    setActiveAccountSettingsSnapshot({
      source: 'network', settings: accountSettingsParse({ sessionReplayEnabled: false }),
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    });
    const parentSessionId = 'parent-session';
    fetchSessionByIdCompatMock.mockResolvedValue({
      id: parentSessionId, seq: 3, encryptionMode: 'plain', metadata: JSON.stringify({
        flavor: 'codex', path: '/tmp/parent', machineId: 'machine',
        nativeResumeIdentityV1: { v: 1, vendorResumeId: 'provider-parent' },
        agentRuntimeCapabilitiesV1: { sessionCapabilities: { sessionFork: { fromMessage: 'supported' } } },
      }),
    });
    const spawnSession = vi.fn<ForkSpawnSession>();
    const handler = createForkSessionLifecycleActionHandler({
      sessionHostBridge: getSessionHostBridge(),
      resolveExecutionSurfaces: async () => ({
        terminalRuntime: null, externalSession: null, attach: null, handoff: null, fork: null, checkpoint: null,
      }),
      handlers: { spawnSession, stopSession: async () => false },
    });
    const request = { v: 1, parentSessionId, forkPoint: { type: 'seq', upToSeqInclusive: 2 } } as const;
    await withReplayHome('machine', () => withCliApiToken(
      `hap_v1_123e4567-e89b-42d3-a456-426614174000_${'A'.repeat(43)}`, async () => {
        await expect(handler({ ...request, strategy: 'auto' })).resolves.toMatchObject({
          ok: false, errorCode: 'action_disabled', effectAttempted: false,
        });
        await expect(handler({ ...request, strategy: 'native' })).resolves.toMatchObject({
          ok: false, errorCode: 'agent_session_fork_unavailable', effectAttempted: false,
        });
      },
    ), { sessionId: parentSessionId, seq: request.forkPoint.upToSeqInclusive });
    expect(spawnSession).not.toHaveBeenCalled();
    expect(getOrCreateSessionByTagMock).not.toHaveBeenCalled();
  });

  it.each([
    { strategy: 'auto', effectAttempted: false, replays: true },
    { strategy: 'native', effectAttempted: false, replays: false },
    { strategy: 'auto', effectAttempted: undefined, replays: false },
  ] as const)('preserves the source limit and follows the child open refusal for $strategy with effectAttempted=$effectAttempted', async ({
    strategy, effectAttempted, replays,
  }) => {
    setActiveAccountSettingsSnapshot({
      source: 'network', settings: accountSettingsParse({ sessionReplayEnabled: true }),
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    });
    const parentSessionId = 'parent-session';
    const nativeChildId = 'native-child';
    fetchSessionByIdCompatMock.mockResolvedValue({
      id: parentSessionId, seq: 3, encryptionMode: 'plain', metadata: JSON.stringify({
        flavor: 'kiro', path: '/tmp/parent', machineId: 'machine',
        workCapacityV1: { v: 1, limit: 3, workflowShares: { 'active-run': 2 }, requestedWorkflowShares: { 'active-run': 1 } },
        nativeResumeIdentityV1: { v: 1, vendorResumeId: 'provider-parent' },
        agentRuntimeCapabilitiesV1: { sessionCapabilities: { sessionFork: { conversation: 'supported' } } },
      }),
    });
    const spawnSession = vi.fn<ForkSpawnSession>().mockImplementation(async options => ({
      type: 'success', sessionId: options.nativeForkSource ? nativeChildId : 'child-session',
    }));
    const handler = createForkSessionLifecycleActionHandler({
      sessionHostBridge: getSessionHostBridge(),
      resolveExecutionSurfaces: async () => ({
        terminalRuntime: null, externalSession: null, attach: null, handoff: null, fork: null, checkpoint: null,
      }),
      handlers: { spawnSession, stopSession: async () => true },
      deps: {
        awaitAgentSessionOpen: async ({ sessionId }) => {
          const launch = spawnSession.mock.calls[0]?.[0];
          if (!launch?.nativeForkSource) throw new Error('Expected the native fork launch');
          return {
            status: 'construction_failed',
            request: { kind: 'fork', sessionId, cwd: launch.directory, source: launch.nativeForkSource },
            expectedTrackedRunner: { tracked: {
              startedBy: 'daemon', trackingKey: legacyPidSessionTrackingKey(4321), pid: 4321, happySessionId: sessionId,
            } },
            failure: { phase: 'agent_runtime_open', code: 'agent_session_fork_unavailable',
              ...(effectAttempted === false ? { effectAttempted } : {}) },
          };
        },
      },
    });
    const executor = createActionExecutor({
      sessionFork: ({ sessionId, strategy: requestedStrategy, forkPoint }) =>
        handler({ v: 1, parentSessionId: sessionId, strategy: requestedStrategy, forkPoint }),
    });
    const result = await withReplayHome('machine', () => withCliApiToken(
      `hap_v1_123e4567-e89b-42d3-a456-426614174000_${'A'.repeat(43)}`, () => executor.execute('session.fork', {
        sessionId: parentSessionId, strategy, forkPoint: { type: 'latest' },
      }, { surface: 'cli', defaultSessionId: parentSessionId }),
    ));

    expect(spawnSession.mock.calls[0]?.[0].nativeForkSource).toMatchObject({
      sessionId: parentSessionId, providerSessionId: 'provider-parent',
    });
    if (replays) {
      expect(result).toMatchObject({ ok: true, result: { childSessionId: 'child-session' } });
      expect(getOrCreateSessionByTagMock).toHaveBeenCalledWith(expect.objectContaining({
        metadata: expect.objectContaining({ workCapacityV1: { v: 1, limit: 3 } }),
      }));
      expect(spawnSession.mock.calls[1]?.[0]).toMatchObject({ existingSessionId: 'child-session' });
      expect(spawnSession.mock.calls[1]?.[0]).not.toHaveProperty('initialWorkCapacityLimit');
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'agent_session_fork_unavailable' });
      if (effectAttempted === false) expect(result).toHaveProperty('effectAttempted', false);
      else expect(result).not.toHaveProperty('effectAttempted');
      expect(getOrCreateSessionByTagMock).not.toHaveBeenCalled();
    }
    expect(spawnSession.mock.calls[0]?.[0]).toHaveProperty('initialWorkCapacityLimit', 3);
  });

  it('uses provider replay child launch directory hints for spawning', async () => {
    const resolveReplayChildLaunch = vi.fn().mockResolvedValue({
        directory: '/tmp/provider-child-worktree',
        environmentVariables: { PROVIDER_CHILD: '1' },
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-session' });

    const input = {
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {
        model: 'fast',
        externalSessionOperation: { operationClaimId: 'legacy-private-claim' },
        externalSessionOperationV1: {
          v: 1,
          progress: { operationId: 'private-operation', revision: 4 },
        },
        externalSessionOperationPresentationV1: {
          v: 1,
          operationId: 'private-operation',
          revision: 4,
          kind: 'materialize',
          status: 'running',
          phase: 'publishing',
        },
        compatibilityMetadata: { owner: 'private' },
        ownerProjection: { owner: 'private' },
        operationClaimId: 'claim-private',
        fence: { token: 'private' },
        paths: { staging: '/private/staging' },
        host: { pid: 123 },
        runtime: { custody: 'private' },
        custody: { generation: 'private' },
      },
      directory: '/tmp/parent-worktree',
      effectiveCutoffSeqInclusive: 3,
      spawnNonce: 'nonce-1',
      forkPointType: 'latest' as const,
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: { resolveReplayChildLaunch } satisfies ForkSurfaceV1,
      spawnSession,
    };
    const result = await createReplayForkSession(input);

    expect(result).toEqual({ ok: true, childSessionId: 'child-session' });
    expect(resolveReplayChildLaunch).toHaveBeenCalledWith({
      parentSessionId: 'parent-session',
      parentMetadata: {
      },
      directory: '/tmp/parent-worktree',
      forkPoint: { kind: 'latest' },
    });
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/tmp/provider-child-worktree',
      environmentVariables: { PROVIDER_CHILD: '1' },
    }));
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'child-session',
    }));
  });

  it('fails closed before creating a replay child when launch hints contain owner-private Session state', async () => {
    const resolveReplayChildLaunch = vi.fn().mockResolvedValue({
      sessionStateUpdates: [{
        fieldId: 'runtime.externalSessionOperation',
        value: 'private-operation',
      }],
    });
    const spawnSession = vi.fn<ForkSpawnSession>();

    await expect(createReplayForkSession({
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/parent-worktree',
      effectiveCutoffSeqInclusive: 3,
      spawnNonce: 'private-state-replay',
      forkPointType: 'latest',
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: { metadata: {}, spawn: {} },
      forkSurface: { resolveReplayChildLaunch } as ForkSurfaceV1,
      spawnSession,
    })).rejects.toThrow(/unsupported field.*runtime\.externalSessionOperation/i);

    expect(resolveReplaySeedDraftMock).not.toHaveBeenCalled();
    expect(getOrCreateSessionByTagMock).not.toHaveBeenCalled();
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it.each([undefined, 'controller'] as const)('retains the guest checkout at replay fork for Agent placement %s', async agent => {
    const inPlaceWorkspace = {
      v: 2, kind: 'managed', serverId: 'home', managedId: 'guest', workspaceId: 'workspace',
      controller: { machineId: 'controller', installationId: 'install' }, rootPath: '/guest/shared',
      ...(agent ? { agent } : {}),
    } as const;
    const parentTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'test', creationKey: 'parent' });
    const spawnSession = vi.fn<ForkSpawnSession>().mockResolvedValue({ type: 'success', sessionId: 'child-session' });
    const resolveReplayChildLaunch = vi.fn().mockResolvedValue({ directory: '/controller/shared' });
    const credentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } };
    const parentMetadata = {
      flavor: 'grok',
      machineId: 'controller',
      sessionDirectoryV1: { v: 1, kind: 'managed' },
      sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
        identity: { sessionCreationTag: parentTag },
        recipe: {
          execution: { machineId: 'controller', directory: { kind: 'managed' } },
          organization: { folderId: null, tagIds: [] },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } },
          inPlaceWorkspace,
        },
      }),
    };
    const forkBackendResolution = await resolveSessionForkBackendTarget({ credentials, parentMetadata });
    if (!forkBackendResolution.ok) throw new Error(forkBackendResolution.errorMessage);
    const result = await withReplayHome('controller', () => createReplayForkSession({
      credentials,
      parentSessionId: 'parent-session',
      parentMetadata,
      directory: agent === 'controller' ? '/controller/parent-runtime' : '/guest/shared',
      effectiveCutoffSeqInclusive: 3,
      spawnNonce: 'fork-in-place',
      forkPointType: 'latest',
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution,
      inheritedForkOverrides: { metadata: {}, spawn: {} },
      forkSurface: { resolveReplayChildLaunch },
      spawnSession,
    }));

    expect(result).toEqual({ ok: true, childSessionId: 'child-session' });
    expect(resolveReplayChildLaunch).not.toHaveBeenCalled();
    expect(spawnSession.mock.calls[0]?.[0]).toMatchObject({
      backendTarget: { backendId: 'grok' },
      directoryKind: 'managed',
      managedTargetPlacement: { managedId: 'guest', workspaceRoot: '/guest/shared' },
      sessionCreationCorrespondence: { recipe: { inPlaceWorkspace, agentTarget: forkBackendResolution.agentTarget } },
    });
    expect(spawnSession.mock.calls[0]?.[0]).not.toHaveProperty('managedDirectorySeed');
    const childTag = spawnSession.mock.calls[0]?.[0]?.sessionCreationTag;
    expect(childTag).not.toBe(parentTag);
    expect(getOrCreateSessionByTagMock).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({
        sessionCreationCorrespondenceV1: expect.objectContaining({ sessionCreationTag: childTag, recipe: expect.objectContaining({
          inPlaceWorkspace,
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.grok', localId: 'grok' } },
        }) }),
      }),
    }));
  });

  it.each([
    ['the files its parent works in', {
      projectFiles: { kind: 'copy_once' as const },
      projectFilesOrigin: { sourceWorkspace: { serverId: 'home', machineId: 'controller', workspaceId: 'source', rootPath: '/controller/project' },
        targetWorkspace: { v: 2 as const, kind: 'managed' as const, serverId: 'home', managedId: 'guest', workspaceId: 'copy',
          controller: { machineId: 'controller', installationId: 'install' }, rootPath: '/guest/copy' }, contentPolicyDigest: 'b'.repeat(64) },
    }, { managedId: 'guest', workspaceRoot: '/guest/copy', projectFiles: { kind: 'none' } }],
    ['the copy its parent folder finds again', { projectFiles: { kind: 'copy_once' as const } },
      { managedId: 'guest', workspaceRoot: '/controller/project', projectFiles: { kind: 'copy_once' } }],
    ['the folder its parent started in', {}, { managedId: 'guest', workspaceRoot: '/controller/project' }],
    ['this Machine after the parent was handed off', { managedPlacementEnded: true as const }, undefined],
  ])('forks a Session of a managed target into %s', async (_where, recorded, placement) => {
    const spawnSession = vi.fn<ForkSpawnSession>().mockResolvedValue({ type: 'success', sessionId: 'child-session' });
    const credentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } };
    const parentMetadata = {
      flavor: 'grok', path: '/controller/project', machineId: 'controller',
      sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
        identity: { sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'test', creationKey: 'placed-parent' }) },
        recipe: {
          execution: { machineId: 'controller', directory: { kind: 'path', path: '/controller/project' } },
          organization: { folderId: null, tagIds: [] },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.grok', localId: 'grok' } },
          managedCreationOrigin: 'machine_policy',
          managedCreation: { homeId: 'home', managedId: 'guest', controller: { machineId: 'controller', installationId: 'install' } },
          ...recorded,
        },
      }),
    };
    const forkBackendResolution = await resolveSessionForkBackendTarget({ credentials, parentMetadata });
    if (!forkBackendResolution.ok) throw new Error(forkBackendResolution.errorMessage);
    const result = await withReplayHome('controller', () => createReplayForkSession({
      credentials, parentSessionId: 'parent-session', parentMetadata, directory: '/controller/project',
      effectiveCutoffSeqInclusive: 3, spawnNonce: 'fork-placed', forkPointType: 'latest', replaySummaryRunner: null,
      replayMaxSeedChars: undefined, maxTextChars: undefined, forkBackendResolution,
      inheritedForkOverrides: { metadata: {}, spawn: {} }, forkSurface: null, spawnSession,
    }));
    expect(result).toEqual({ ok: true, childSessionId: 'child-session' });
    const request = spawnSession.mock.calls[0]?.[0];
    expect(request?.managedTargetPlacement).toEqual(placement);
    expect(request?.directory).toBe('/controller/project');
    // The child keeps the place in its own record, so reopening the child returns there too.
    expect(request?.sessionCreationCorrespondence?.recipe.managedTargetPlacement).toEqual(placement);
  });

  it.each(['in place', 'by Machine policy'] as const)('refuses a legacy native fork of a guest placed %s without invoking its provider hook', async placed => {
    const inPlaceWorkspace = {
      v: 2, kind: 'managed', serverId: 'home', managedId: 'guest', workspaceId: 'workspace',
      controller: { machineId: 'controller', installationId: 'install' }, rootPath: '/guest/shared',
    } as const;
    const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'test', creationKey: 'parent' });
    fetchSessionByIdCompatMock.mockResolvedValueOnce({
      id: 'parent-session', seq: 3, encryptionMode: 'plain', metadata: JSON.stringify({
        flavor: 'gemini', path: '/guest/shared', machineId: 'controller',
        sessionDirectoryV1: { v: 1, kind: 'managed' },
        sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
          identity: { sessionCreationTag },
          recipe: {
            execution: { machineId: 'controller', directory: { kind: 'managed' } },
            organization: { folderId: null, tagIds: [] },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.gemini', localId: 'gemini' } },
            ...(placed === 'in place' ? { inPlaceWorkspace } : { managedCreationOrigin: 'machine_policy' as const,
              managedCreation: { homeId: 'home', managedId: 'guest', controller: inPlaceWorkspace.controller } }),
          },
        }),
      }),
    });
    const providerFork = vi.fn<NonNullable<ForkSurfaceV1['fork']>>().mockResolvedValue(null);
    const spawnSession = vi.fn<ForkSpawnSession>();
    const handler = createForkSessionLifecycleActionHandler({
      sessionHostBridge: getSessionHostBridge(),
      resolveExecutionSurfaces: async () => ({
        terminalRuntime: null, externalSession: null, attach: null, handoff: null,
        fork: { fork: providerFork }, checkpoint: null,
      }),
      handlers: { spawnSession, stopSession: async () => false },
    });
    const result = await withCliApiToken(`hap_v1_123e4567-e89b-42d3-a456-426614174000_${'A'.repeat(43)}`, () => handler({
      v: 1, parentSessionId: 'parent-session', forkPoint: { type: 'latest' }, strategy: 'native',
    }));
    expect(result).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST });
    expect(providerFork).not.toHaveBeenCalled();
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it.each(['person', 'Crew row'] as const)('keeps the Preset chosen by the %s when Replay starts in the provider’s child directory', async (chosenBy) => {
    const parentSessionId = 'parent-with-a-preset';
    const forkBackendResolution = createBuiltInForkResolution();
    const profileId = chosenBy === 'person' ? 'owner-preset' : null;
    const secretReferenceOverlay = { v: 1 as const, bindings: { EXAMPLE_API_KEY: { ref: 'saved-secret-1' } } };
    const admittedPresetSecretBindingsV1 = { ...(chosenBy === 'Crew row' ? { presetId: 'crew-preset' } : {}),
      requirements: [], bindings: secretReferenceOverlay.bindings };
    const directory = '/tmp/parent';
    const childDirectory = '/tmp/provider-child';
    const sessionCreationCorrespondenceV1 = buildSessionCreationCorrespondence({
      identity: { sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'test', creationKey: 'parent-preset' }) },
      recipe: {
        execution: { machineId: 'machine', directory: { kind: 'path', path: directory } },
        organization: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        profileId, secretReferenceOverlay, admittedPresetSecretBindingsV1,
      },
    });
    const parentMetadata = { flavor: 'codex', machineId: 'machine', path: directory, profileId, sessionCreationCorrespondenceV1 };
    fetchSessionByIdCompatMock.mockResolvedValue({
      id: parentSessionId, seq: 3, encryptionMode: 'plain', dataEncryptionKey: null, metadata: JSON.stringify(parentMetadata),
    });
    const { resolveReplaySeedDraft } = await vi.importActual<typeof import('@/session/replay/resolveReplaySeedDraft')>('@/session/replay/resolveReplaySeedDraft');
    resolveReplaySeedDraftMock.mockImplementationOnce(resolveReplaySeedDraft);
    const spawnSession = vi.fn<ForkSpawnSession>().mockResolvedValue({ type: 'success', sessionId: 'child-session' });
    const result = await withReplayHome('machine', () => createReplayForkSession({
      credentials: { token: 'machine-owner', encryption: null },
      parentSessionId, parentMetadata, directory, effectiveCutoffSeqInclusive: 3, spawnNonce: 'owner-replay',
      forkPointType: 'seq', replaySummaryRunner: null, replayMaxSeedChars: undefined, maxTextChars: undefined,
      forkBackendResolution,
      inheritedForkOverrides: resolveForkInheritedOverridesFromMetadata(parentMetadata, forkBackendResolution.backendTargetV2),
      forkSurface: { resolveReplayChildLaunch: async () => ({ directory: childDirectory }) },
      spawnSession,
    }), { sessionId: parentSessionId, seq: 3, replay: true });

    expect(result).toEqual({ ok: true, childSessionId: 'child-session' });
    expect(getOrCreateSessionByTagMock.mock.calls[0]?.[0]).toMatchObject({
      launchProfileId: profileId ?? undefined,
      metadata: {
        ...(profileId ? { profileId } : {}),
        path: childDirectory,
        sessionCreationCorrespondenceV1: { recipe: { profileId, admittedPresetSecretBindingsV1,
          execution: { directory: { kind: 'path', path: childDirectory } } } },
      },
    });
    expect(spawnSession.mock.calls[0]?.[0]).toMatchObject({
      ...(profileId ? { profileId, secretReferenceOverlay } : {}),
      directory: childDirectory,
      spawnActionContext: { admittedPresetSecretBindingsV1 },
    });
  });

  it('uses the caller spawn nonce and forwards the starting Account choice', async () => {
    const parentMetadata = { ...await startWithTeamAsk(), sessionMessageCollect: sourceAccountCollect };
    expectTeamAsk(parentMetadata);
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-session' });

    const result = await withStartingAccountHome((credentials) => createReplayForkSession({
      credentials,
      parentSessionId: 'parent-session',
      parentMetadata,
      directory: '/tmp/parent-worktree',
      effectiveCutoffSeqInclusive: 3,
      spawnNonce: 'fork:stable-nonce',
      forkPointType: 'latest',
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: resolveForkInheritedOverridesFromMetadata(parentMetadata, null),
      forkSurface: null,
      spawnSession,
    }));

    expect(result).toEqual({ ok: true, childSessionId: 'child-session' });
    expect(getOrCreateSessionByTagMock).toHaveBeenCalledWith(expect.objectContaining({
      tag: 'fork:stable-nonce',
    }));
    expect(getOrCreateSessionByTagMock.mock.calls[0]?.[0].metadata.sessionMessageCollect).toEqual(startingAccountCollect);
    expectTeamAsk(getOrCreateSessionByTagMock.mock.calls[0]?.[0].metadata);
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      spawnNonce: 'fork:stable-nonce',
    }));
  });

  it('targets the parent session machine when replaying a provider-bound fork', async () => {
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-session' });

    await withReplayHome('machine-a', () => createReplayForkSession({
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: { machineId: 'machine-a' },
      directory: '/tmp/parent-worktree',
      effectiveCutoffSeqInclusive: 3,
      spawnNonce: 'fork:provider-replay',
      forkPointType: 'latest',
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {
          modelSelection: {
            v: 1,
            updatedAt: 1,
            ref: {
              agentTargetKey: 'agent:happier.agent.codex/codex',
              providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'),
              modelId: 'provider-model',
            },
          },
        },
      },
      forkSurface: null,
      spawnSession,
    }));

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'machine-a' }));
  });

  it('does not archive the replay child when spawn times out waiting for webhook', async () => {
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
        errorMessage: 'Timed out waiting for session webhook',
      });

    const result = await createReplayForkSession({
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/parent-worktree',
      effectiveCutoffSeqInclusive: 3,
      spawnNonce: 'fork:timeout-nonce',
      forkPointType: 'latest',
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: null,
      spawnSession,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
    });
    expect(archiveSessionOnceInactiveMock).not.toHaveBeenCalled();
  });

  it('creates replay child metadata and spawn options with a fresh connected-service identity', async () => {
    const createdMetadata: Record<string, unknown>[] = [];
    getOrCreateSessionByTagMock.mockImplementationOnce(async (input: { metadata: Record<string, unknown> }) => {
      createdMetadata.push(input.metadata);
      return { session: { id: 'child-session' }, created: true };
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockImplementation(async (options) => {
        if (options.connectedServices && !options.connectedServiceMaterializationIdentityV1) {
          return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
            errorMessage: 'connected_service_materialization_identity_missing',
          };
        }
        return { type: 'success', sessionId: 'child-session' };
      });

    const result = await createReplayForkSession({
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {
        connectedServiceMaterializationIdentityV1: PARENT_MATERIALIZATION_IDENTITY,
      },
      directory: '/tmp/parent-worktree',
      effectiveCutoffSeqInclusive: 3,
      spawnNonce: 'nonce-1',
      forkPointType: 'seq',
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: { connectedServices: CONNECTED_SERVICES },
        spawn: { connectedServices: CONNECTED_SERVICES },
      },
      forkSurface: null,
      spawnSession,
    });

    const spawnOptions = spawnSession.mock.calls[0]?.[0];
    const spawnIdentity = spawnOptions?.connectedServiceMaterializationIdentityV1;
    expect(result).toEqual({ ok: true, childSessionId: 'child-session' });
    expect(spawnIdentity).toEqual(expect.objectContaining({
      v: 1,
      id: expect.stringMatching(/^csm_/),
    }));
    expect(spawnIdentity?.id).not.toBe(PARENT_MATERIALIZATION_IDENTITY.id);
    expect(createdMetadata[0]?.connectedServices).toEqual(CONNECTED_SERVICES);
    expect(createdMetadata[0]?.connectedServiceMaterializationIdentityV1).toEqual(spawnIdentity);
  });

  it('reopens the original latest Replay fork after the parent advances', async () => {
    const rowsByTag = new Map<string, Readonly<{
      sessionId: string;
      metadata: Record<string, unknown>;
    }>>();
    let nextSession = 1;
    getOrCreateSessionByTagMock.mockImplementation(async (input: { tag: string; metadata: Record<string, unknown> }) => {
      const existing = rowsByTag.get(input.tag);
      if (existing) {
        return {
          created: false,
          session: {
            id: existing.sessionId,
            encryptionMode: 'plain',
            metadata: JSON.stringify(existing.metadata),
          },
        };
      }
      const row = {
        sessionId: `child-session-${nextSession++}`,
        metadata: input.metadata,
      };
      rowsByTag.set(input.tag, row);
      return { created: true, session: { id: row.sessionId } };
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockImplementation(async (options) => ({ type: 'success', sessionId: options.existingSessionId! }));

    const create = async (spawnNonce: string, cutoffSeqInclusive: number) => await createReplayForkSession({
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {
        connectedServiceMaterializationIdentityV1: PARENT_MATERIALIZATION_IDENTITY,
      },
      directory: '/tmp/parent-worktree',
      effectiveCutoffSeqInclusive: cutoffSeqInclusive,
      spawnNonce,
      forkPointType: 'latest',
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: { connectedServices: CONNECTED_SERVICES },
        spawn: { connectedServices: CONNECTED_SERVICES },
      },
      forkSurface: null,
      spawnSession,
    });

    await expect(create('fork:retry', 3)).resolves.toEqual({ ok: true, childSessionId: 'child-session-1' });
    await expect(create('fork:retry', 4)).resolves.toEqual({ ok: true, childSessionId: 'child-session-1' });
    await expect(create('fork:next-attempt', 4)).resolves.toEqual({ ok: true, childSessionId: 'child-session-2' });

    expect(rowsByTag.size).toBe(2);
    expect(rowsByTag.get('fork:retry')?.metadata.forkV1).toMatchObject({ parentCutoffSeqInclusive: 3 });
    expect(rowsByTag.get('fork:next-attempt')?.metadata.forkV1).toMatchObject({ parentCutoffSeqInclusive: 4 });

    const firstAttemptIdentity = spawnSession.mock.calls[0]?.[0].connectedServiceMaterializationIdentityV1;
    const retryIdentity = spawnSession.mock.calls[1]?.[0].connectedServiceMaterializationIdentityV1;
    const nextAttemptIdentity = spawnSession.mock.calls[2]?.[0].connectedServiceMaterializationIdentityV1;
    expect(firstAttemptIdentity).toEqual(expect.objectContaining({ v: 1, source: 'fork' }));
    expect(retryIdentity).toEqual(firstAttemptIdentity);
    expect(nextAttemptIdentity).toEqual(expect.objectContaining({ v: 1, source: 'fork' }));
    expect(nextAttemptIdentity).not.toEqual(firstAttemptIdentity);
    expect(rowsByTag.get('fork:retry')?.metadata.connectedServiceMaterializationIdentityV1).toEqual(firstAttemptIdentity);
    expect(rowsByTag.get('fork:next-attempt')?.metadata.connectedServiceMaterializationIdentityV1).toEqual(nextAttemptIdentity);
  });

  it('does not add a connected-service identity to replay children without connected services', async () => {
    const createdMetadata: Record<string, unknown>[] = [];
    getOrCreateSessionByTagMock.mockImplementationOnce(async (input: { metadata: Record<string, unknown> }) => {
      createdMetadata.push(input.metadata);
      return { session: { id: 'child-session' }, created: true };
    });
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-session' });

    const result = await createReplayForkSession({
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {
        connectedServiceMaterializationIdentityV1: PARENT_MATERIALIZATION_IDENTITY,
      },
      directory: '/tmp/parent-worktree',
      effectiveCutoffSeqInclusive: 3,
      spawnNonce: 'nonce-1',
      forkPointType: 'latest',
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: {
        metadata: {},
        spawn: {},
      },
      forkSurface: null,
      spawnSession,
    });

    expect(result).toEqual({ ok: true, childSessionId: 'child-session' });
    expect(spawnSession.mock.calls[0]?.[0]).not.toHaveProperty('connectedServiceMaterializationIdentityV1');
    expect(createdMetadata[0]).not.toHaveProperty('connectedServiceMaterializationIdentityV1');
  });

  it('bounds a `latest` fork seed by the cutoff the lifecycle already admitted', async () => {
    const spawnSession = vi.fn<ForkSpawnSession>()
      .mockResolvedValue({ type: 'success', sessionId: 'child-session' });

    const result = await createReplayForkSession({
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/tmp/parent-worktree',
      effectiveCutoffSeqInclusive: 41,
      spawnNonce: 'latest-cutoff-bound',
      forkPointType: 'latest',
      replaySummaryRunner: null,
      replayMaxSeedChars: undefined,
      maxTextChars: undefined,
      forkBackendResolution: createBuiltInForkResolution(),
      inheritedForkOverrides: { metadata: {}, spawn: {} },
      forkSurface: null,
      spawnSession,
    });

    expect(result).toEqual({ ok: true, childSessionId: 'child-session' });
    // Retrieval must not re-resolve "latest": a row committed after the
    // lifecycle admitted seq 41 would otherwise enter the child's seed while
    // its recorded lineage still names 41.
    expect(resolveReplaySeedDraftMock).toHaveBeenCalledWith(expect.objectContaining({
      source: {
        kind: 'fork_chain',
        previousSessionId: 'parent-session',
        upToSeqInclusive: 41,
      },
    }));
  });
});
