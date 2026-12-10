import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, deriveSessionCreationTagV1 } from '@happier-dev/protocol';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

// HTTP is the system boundary; Machine RPC and creation projection stay real.
const { httpGet, httpPost } = vi.hoisted(() => ({ httpGet: vi.fn(), httpPost: vi.fn() }));
vi.mock('axios', () => ({ default: { defaults: {}, get: httpGet, post: httpPost,
  interceptors: { request: { use: vi.fn() } },
} }));

afterEach(() => {
  httpGet.mockReset();
  httpPost.mockReset();
});

describe('session creation target preparation transport failures', () => {
  it('refuses a Cloud Session sandbox placement before preparing or spawning the vendor runtime', async () => {
    const serverId = 'srv_cloud_sandbox';
    const executionTarget = { serverId, machineId: 'controller' };
    httpGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v1/home/governance/get')) return { status: 200, data: { homeDefaults: null } };
      return { status: 404 };
    });
    httpPost.mockImplementation(async (url: string) => {
      if (url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
      return { status: 200, data: { status: 'ok', rows: [], nextCursor: null } };
    });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'cloud-controller-owner' })).toString('base64url')}.signature`;
    const prepare = vi.fn(async () => { throw new Error('unexpected directory preparation'); });
    const spawn = vi.fn(async () => { throw new Error('unexpected vendor launch'); });
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', serverId,
      serverIdentityId: serverId, mode: 'plain', ctx: null, serverHttpBaseUrl: 'https://cloud-sandbox.test',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
      machineAdmissionTransport: async () => { throw new Error('unexpected input admission'); },
      sessionSpawnDirectTargetTransport: { machineId: executionTarget.machineId,
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
        prepare, spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
      },
    });
    const creationKey = 'cloud-sandbox';
    const input = SessionSpawnNewInputV2Schema.parse({ creationKey, executionTarget,
      directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'none' } },
      managedTargetPlacement: { managedId: 'guest', workspaceRoot: '/guest/repo' },
      initialInput: { text: 'Read the README' },
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
        providerSessionResume: { kind: 'provider_session.v1', source: 'cloud', providerSessionId: '5db9d20b-19f9-41b8-a786-0f42369fd81d' } },
    });
    const result = await deps.sessionSpawnNew!({ ...input, creationKey, actionCaller: { kind: 'host' }, callerSurface: 'cli',
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
    });
    expect(result).toMatchObject({ type: 'error', code: 'cloud_placement_unsupported', retryable: false });
    expect(prepare).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('keeps the approved controller location in the new Session recipe', async () => {
    const serverId = 'srv_controller_target_home';
    const controller = { machineId: 'controller', installationId: 'installation' };
    const workspace = { v: 2 as const, kind: 'managed' as const, serverId, workspaceId: 'checkout',
      managedId: 'guest', controller, rootPath: '/guest/repo' };
    const { workspaceId: id, ...ref } = workspace;
    const key = { kind: 'workspace-ref', serverId, id };
    httpGet.mockReset().mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      return { status: 404 };
    });
    httpPost.mockReset().mockImplementation(async (url: string, input: { key?: unknown }) => {
      if (url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
      return { status: 200, data: input.key && JSON.stringify(input.key) === JSON.stringify(key)
        ? { status: 'present', row: { key, revision: 1, content: { t: 'plain', v: { key, value: { ...ref, id, createdAtMs: 1 } } } } }
        : input.key ? { status: 'absent' } : { status: 'ok', rows: [], nextCursor: null } };
    });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'controller-owner' })).toString('base64url')}.signature`;
    const spawn = vi.fn(async (_options: import('@/rpc/handlers/spawnSessionOptionsContract').SpawnDaemonSessionRequest) => ({
      type: 'error' as const, errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'Fixture launch refused',
    }));
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', serverId,
      serverIdentityId: serverId, mode: 'plain', ctx: null, serverHttpBaseUrl: 'https://controller-target.test',
      externalActionMachineInstallationId: controller.installationId,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
      sessionSpawnDirectTargetTransport: { machineId: controller.machineId,
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
        prepare: async () => ({ ok: true, directory: '/controller/runtime', directoryKind: 'managed', directoryCreationRequired: false, checkout: null }),
        spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
      },
    });
    const creationKey = 'controller-placement';
    const input = SessionSpawnNewInputV2Schema.parse({ creationKey, executionTarget: { serverId, machineId: controller.machineId },
      directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, sessionPlacement: { kind: 'in_place', workspace, agent: 'controller' },
    });
    if (!input.creationKey) throw new Error('Missing fixture creation key');
    const result = await deps.sessionSpawnNew!({ ...input, creationKey: input.creationKey, actionCaller: { kind: 'host' }, callerSurface: 'cli',
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
      invokeAgentReadinessAction: async () => ({ ok: true, result: { items: [], unavailable: [
        { agentId: 'codex', reason: 'probe_failed', errorCode: 'unknown-capability' },
      ] } }),
    });
    expect(spawn.mock.calls[0]?.[0], JSON.stringify(result)).toMatchObject({
      managedTargetPlacement: { managedId: 'guest', workspaceRoot: '/guest/repo' },
      sessionCreationCorrespondence: expect.objectContaining({ recipe: expect.objectContaining({
        inPlaceWorkspace: { ...workspace, agent: 'controller' },
      }) }),
    });
  });

  it.each([
    {
      label: 'machine RPC timeout',
      error: () => Object.assign(new Error('private timeout'), { code: MACHINE_RPC_TIMEOUT_ERROR_CODE }),
      code: MACHINE_RPC_TIMEOUT_ERROR_CODE,
    },
    {
      label: 'transport unavailable',
      error: () => Object.assign(new Error('private transport detail'), { rpcErrorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE }),
      code: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
    },
    {
      label: 'HTTP failure without an RPC code',
      error: () => Object.assign(new Error('private HTTP response'), { response: { status: 503, data: 'private body' } }),
      code: 'SPAWN_FAILED',
    },
    {
      label: 'target refusal',
      error: () => Object.assign(new Error('private refusal detail'), { rpcErrorCode: 'target_unavailable' }),
      code: 'target_unavailable',
    },
  ])('preserves the typed $label cause through the real creation preflight', async ({ error, code }) => {
    httpGet.mockReset().mockRejectedValue(error());
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'target-preparation-test' })).toString('base64url')}.signature`;
    const params = {
      token,
      credentials: { token, encryption: null },
      sessionId: 'target-preparation-session',
      serverId: 'target-preparation-home',
      serverIdentityId: 'target-preparation-home',
      mode: 'plain' as const,
      ctx: null,
      serverHttpBaseUrl: 'https://target-preparation.test',
      actionsSettingsProvider: createActionSettingsProvider({
        accountSettings: accountSettingsParse({ memoryUpkeepInNewBots: false }),
      }),
    } satisfies Parameters<typeof createCliActionDeps>[0];

    const deps = createCliActionDeps(params);
    const result = await deps.sessionSpawnNewDirectoryApprovalPreflight!({
      input: SessionSpawnNewInputV2Schema.parse({
        creationKey: 'target-preparation-failure',
        executionTarget: { serverId: 'target-preparation-home', machineId: 'target-preparation-machine' },
        directory: { kind: 'path', path: '/target-preparation/project' },
        organizationPlacement: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        connectedServices: { v: 2, bindingsByServiceId: {} },
      }),
    });

    expect(result).toMatchObject({
      type: 'error',
      result: {
        type: 'error',
        code: 'spawn_failed',
        launchError: {
          kind: 'launch_error',
          code,
          ...(code === 'target_unavailable' || code === 'SPAWN_FAILED' ? {} : { rpcErrorCode: code }),
        },
      },
    });
    if (code === 'SPAWN_FAILED') {
      expect(result).toMatchObject({ result: { failureCause: { phase: 'session.target_preparation',
        errorClass: 'Error', errorCode: null, httpStatus: 503 } } });
      expect(SessionSpawnNewResultV1Schema.parse('result' in result ? result.result : result)).toMatchObject({
        failureCause: { phase: 'session.target_preparation', httpStatus: 503 },
      });
    }
    expect(JSON.stringify(result)).not.toContain('private');
  });
});


it('keeps a typed catalog cause when the selected Agent contribution is absent', async () => {
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'missing-agent-test' })).toString('base64url')}.signature`;
  const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '',
    serverId: 'missing-agent-home', serverIdentityId: 'missing-agent-home', serverHttpBaseUrl: 'https://missing-agent.test', mode: 'plain', ctx: null,
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
    sessionSpawnDirectTargetTransport: { machineId: 'missing-agent-machine',
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
      prepare: async () => ({ ok: true, directory: '/tmp', directoryKind: 'path', directoryCreationRequired: false, checkout: null }),
      spawnedSession: { spawn: async () => { throw new Error('An absent Agent must not reach Session creation'); },
        resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) } },
  });
  const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'missing-agent-catalog',
    executionTarget: { serverId: 'missing-agent-home', machineId: 'missing-agent-machine' },
    directory: { kind: 'path', path: '/tmp' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'missing.agent.plugin', localId: 'missing-agent' } },
    connectedServices: { v: 2, bindingsByServiceId: {} },
  });
  if (!input.creationKey) throw new Error('Expected the fixture creation key');
  const result = await deps.sessionSpawnNew!({ ...input, creationKey: input.creationKey, actionCaller: { kind: 'host' }, callerSurface: 'cli',
    sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: input.creationKey }),
  });
  expect(SessionSpawnNewResultV1Schema.parse(result)).toMatchObject({ type: 'error', code: 'target_unavailable', retryable: false,
    failureCause: { phase: 'session.agent_target', errorClass: 'Error', errorCode: 'agent_contribution_unavailable', httpStatus: null },
  });
});


it('retains a typed failure when the target capability read fails before launch', async () => {
  httpGet.mockReset().mockRejectedValue(Object.assign(new Error('private capability response'), { code: 'ECONNRESET' }));
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'capability-test' })).toString('base64url')}.signature`;
  const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '',
    serverId: 'capability-home', serverIdentityId: 'capability-home', serverHttpBaseUrl: 'https://capability.test', mode: 'plain', ctx: null,
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }) });
  const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'capability-failure',
    executionTarget: { serverId: 'capability-home', machineId: 'capability-machine' },
    directory: { kind: 'path', path: '/tmp' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'missing.agent.plugin', localId: 'missing-agent' } },
    connectedServices: { v: 2, bindingsByServiceId: {} } });
  if (!input.creationKey) throw new Error('Expected the fixture creation key');
  const result = await deps.sessionSpawnNew!({ ...input, creationKey: input.creationKey, actionCaller: { kind: 'host' }, callerSurface: 'cli',
    sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: input.creationKey }),
  });
  expect(SessionSpawnNewResultV1Schema.parse(result)).toMatchObject({ type: 'error', code: 'machine_offline',
    failureCause: { phase: 'session.target_capabilities', errorCode: 'ECONNRESET', errorClass: 'Error' } });
  expect(JSON.stringify(result)).not.toContain('private');
});
