import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import fs from 'node:fs/promises';
import os from 'node:os';
import { dirname, join } from 'node:path';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, deriveSessionCreationTagV1 } from '@happier-dev/protocol';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { createAvailableSessionSpawnMachineSnapshot } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { prepareSessionCreationTarget } from './prepareSessionCreationTarget';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createMachineSessionSpawnRpcHandler } from '@/session/actions/sessionLifecycleActions';
import { launchDetachedHappierProcess } from '@/daemon/spawn/launchDetachedHappierProcess';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { projectAccountRowReadResponse } from '@/testkit/http/projectAccountRows';
import { withTempHappyCliEntrypoint } from '@/testkit/process/spawnHappyCliHarness';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

vi.mock('node:fs/promises', async (importOriginal) => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  // An ordinary computer's daemon runs outside the test host's jobs slice.
  return { ...filesystem, readFile: (...args: Parameters<typeof filesystem.readFile>) => args[0] === '/proc/self/cgroup'
    ? Promise.resolve('0::/user.slice\n') : filesystem.readFile(...args) };
});

// Home HTTP is the boundary. Keep Axios's credential and request helpers available.
beforeEach(() => {
  vi.spyOn(axios, 'get').mockRejectedValue(new Error('Unexpected Home GET'));
  vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected Home POST'));
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected Home Fetch'));
  installAxiosRequestMethodAdapter();
});

afterEach(() => { vi.restoreAllMocks(); });

function serveAccountProfile(accountId: string): void {
  vi.mocked(fetch).mockImplementation(async request => {
    const url = new URL(request instanceof Request ? request.url : request);
    if (url.pathname !== '/v1/account/profile' || url.searchParams.get('projection') !== 'self') {
      throw new Error('Unexpected Home Fetch');
    }
    return Response.json({ id: accountId });
  });
}

describe('session creation target preparation transport failures', () => {
  it.each([
    { reason: 'machine_offline', requiredFact: 'machine_online', code: 'machine_offline' },
    { reason: 'machine_operation_capability_unconfirmed', requiredFact: 'machine_operation_capability', code: 'target_unavailable' },
  ] as const)('reports $code on a Home preparation refusal classified as $reason', async ({ reason, requiredFact, code }) => {
    const machineId = 'reviewer-machine';
    const serverId = 'reviewer-home';
    const channel = await createRequesterCurrentnessSocketHarness();
    try {
      serveAccountProfile('review-requester');
      vi.mocked(axios.get).mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        if (url.endsWith(`/v1/machines/${machineId}`)) {
          return { status: 200, data: { machine: { ...createAvailableSessionSpawnMachineSnapshot(machineId),
            storageMode: 'plain', active: true, activeAt: Date.now() } } };
        }
        throw new Error('Unexpected Home GET');
      });
      const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: null };
      channel.server.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.CALL,
        ({ method }: SocketRpcRequestPayload, ack: (value: unknown) => void) => {
          expect(method).toBe(`${machineId}:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`);
          ack({ ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable', effectAttempted: false,
            failureCause, machineAvailabilityDiagnostic: { reason, requiredFact, remedy: 'reconnect_machine' } });
        }));
      const token = `e30.${Buffer.from(JSON.stringify({ sub: 'review-requester' })).toString('base64url')}.signature`;
      const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', serverId,
        serverIdentityId: serverId, mode: 'plain', ctx: null, serverHttpBaseUrl: channel.serverUrl,
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }) });
      const result = await deps.sessionSpawnNewDirectoryApprovalPreflight!({
        input: SessionSpawnNewInputV2Schema.parse({ executionTarget: { serverId, machineId }, creationKey: 'review-preparation',
          directory: { kind: 'path', path: '/review/project' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
          connectedServices: { v: 2, bindingsByServiceId: {} } }),
      });
      expect(result).toMatchObject({ type: 'error',
        result: { type: 'error', code, retryable: true, effectAttempted: false, failureCause } });
    } finally {
      await channel.close();
    }
  });

  it('keeps the approved controller location in the new Session recipe', async () => {
    const serverId = 'srv_controller_target_home';
    const controller = { machineId: 'controller', installationId: 'installation' };
    const workspace = { v: 2 as const, kind: 'managed' as const, serverId, workspaceId: 'checkout',
      managedId: 'guest', controller, rootPath: '/guest/repo' };
    const { workspaceId: id, ...ref } = workspace;
    const key = { kind: 'workspace-ref' as const, serverId, id };
    serveAccountProfile('controller-owner');
    vi.mocked(axios.get).mockImplementation(async url => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      throw new Error('Unexpected Home GET');
    });
    vi.mocked(axios.post).mockImplementation(async (url, input) => {
      if (url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
      if (url.endsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`)) return projectAccountRowReadResponse([
        { key, revision: 1, content: { t: 'plain', v: { key, value: { ...ref, id, createdAtMs: 1 } } } },
      ], input);
      throw new Error('Unexpected Home POST');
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

  it('retains the OS launch refusal through the Machine spawn handler and creation Action', async () => {
    await withTempHappyCliEntrypoint(async entrypoint => {
      const serverId = 'srv_native_launch_failure';
      const machineId = 'native-launch-machine';
      const vanishedDirectory = join(dirname(entrypoint), 'directory-removed-after-preparation');
      const token = `e30.${Buffer.from(JSON.stringify({ sub: 'native-launch-owner' })).toString('base64url')}.signature`;
      serveAccountProfile('native-launch-owner');
      vi.mocked(axios.post).mockImplementation(async url => {
        if (url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
        throw new Error('Unexpected Home POST');
      });
      const nativeLaunchRefusals: unknown[] = [];
      const handler = createMachineSessionSpawnRpcHandler({ handlers: {
        spawnSession: async ({ directory }) => {
          const environment = { ...process.env, HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: entrypoint,
            HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED: '0', HAPPIER_MANAGED_NODE_BIN: process.execPath,
            HAPPIER_CLI_SUBPROCESS_RUNTIME: 'node' };
          const launch = await launchDetachedHappierProcess({
            args: ['session-host'], directory, processEnv: {}, extraEnv: {},
            runnerLaunchOptions: { environment }, logDebug: () => {},
          });
          if (launch.status !== 'failed') throw new Error('Expected the OS to refuse a missing working directory');
          nativeLaunchRefusals.push(launch.result);
          return launch.result;
        },
      } });
      const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', serverId,
        serverIdentityId: serverId, mode: 'plain', ctx: null, serverHttpBaseUrl: 'https://native-launch.test',
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
        sessionSpawnDirectTargetTransport: { machineId,
          readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
          prepare: async () => ({ ok: true, directory: vanishedDirectory, directoryKind: 'managed', directoryCreationRequired: false, checkout: null }),
          spawnedSession: { spawn: (request, options) => handler(request, options), resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
        },
      });
      const creationKey = 'native-launch-failure';
      const input = SessionSpawnNewInputV2Schema.parse({ creationKey, executionTarget: { serverId, machineId },
        directory: { kind: 'managed' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        connectedServices: { v: 2, bindingsByServiceId: {} },
      });
      if (!input.creationKey) throw new Error('Missing fixture creation key');
      const result = await deps.sessionSpawnNew!({ ...input, creationKey: input.creationKey, actionCaller: { kind: 'host' }, callerSurface: 'cli',
        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
        invokeAgentReadinessAction: async () => ({ ok: true, result: { items: [], unavailable: [
          { agentId: 'codex', reason: 'probe_failed', errorCode: 'unknown-capability' },
        ] } }),
      });
      expect(nativeLaunchRefusals).toEqual([expect.objectContaining({ type: 'error', errorCode: 'SPAWN_NO_PID',
        errorDetail: expect.objectContaining({ kind: 'spawn_failure', errno: 'ENOENT' }),
      })]);
      expect(SessionSpawnNewResultV1Schema.parse(result)).toMatchObject({
        type: 'error', code: 'spawn_failed', retryable: true,
        launchError: { code: 'SPAWN_NO_PID', spawnFailure: { reason: 'other', errno: 'ENOENT' } },
      });
      expect(JSON.stringify(result)).not.toContain('directory-removed-after-preparation');
    });
  });

  it('refuses a Crew Session when the target reports its selected folder was removed', async () => {
    const serverId = 'srv_crew_folder_removed';
    const machineId = 'crew-folder-machine';
    const root = await fs.mkdtemp(join(os.tmpdir(), 'happier-crew-folder-'));
    const vanishedDirectory = join(root, 'selected-then-removed');
    try {
      await fs.mkdir(vanishedDirectory);
      await fs.rmdir(vanishedDirectory);
      const directory = { kind: 'path', path: vanishedDirectory } as const;
      const preparedTarget = await prepareSessionCreationTarget({ request: { directory } });
      if (!preparedTarget.ok) throw new Error('Expected the target to report a missing directory');

      const spawn = vi.fn(async () => { throw new Error('A missing Crew folder must not reach Session launch'); });
      const token = `e30.${Buffer.from(JSON.stringify({ sub: 'crew-folder-owner' })).toString('base64url')}.signature`;
      serveAccountProfile('crew-folder-owner');
      vi.mocked(axios.get).mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        throw new Error('Unexpected Home GET');
      });
      vi.mocked(axios.post).mockImplementation(async url => {
        if (url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
        throw new Error('Unexpected Home POST');
      });
      const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: 'crew-lead', serverId,
        serverIdentityId: serverId, mode: 'plain', ctx: null, serverHttpBaseUrl: 'https://crew-folder.test',
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
        sessionSpawnDirectTargetTransport: {
          machineId,
          readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
          prepare: request => prepareSessionCreationTarget({ request }),
          spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
        },
      });
      const creationKey = SessionCreationKeyV1Schema.parse('crew-folder-removed');
      const input = SessionSpawnNewInputV2Schema.parse({ creationKey, executionTarget: { serverId, machineId }, directory,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        crewRowId: 'worker', manager: { sessionId: 'crew-lead' }, connectedServices: { v: 2, bindingsByServiceId: {} },
      });
      const result = await deps.sessionSpawnNew!({ ...input, creationKey, actionCaller: { kind: 'host' }, callerSurface: 'ui',
        context: { surface: 'ui', authority: 'present_user', sessionCreationPreparedTarget: preparedTarget },
        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
        initialSessionRolesV1: { inheritedFrom: 'crew-lead', overrides: {}, sessionRoles: {}, notes: '',
          startedCrewRow: { rowId: 'worker', title: 'Worker', job: 'Run the saved Crew job' } },
        invokeAgentReadinessAction: async () => ({ ok: true, result: { items: [], unavailable: [
          { agentId: 'codex', reason: 'probe_failed', errorCode: 'unknown-capability' },
        ] } }),
      });
      expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters',
        details: { missing: 'directory', directory: vanishedDirectory }, effectAttempted: false });
      expect(spawn).not.toHaveBeenCalled();
      await expect(fs.stat(vanishedDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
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
      label: 'missing sign-in',
      error: () => Object.assign(new Error('private sign-in detail'), { code: 'not_authenticated' }),
      code: 'not_authenticated',
    },
    {
      label: 'unconfirmed Machine key',
      error: () => Object.assign(new Error('private Machine key detail'), { rpcErrorCode: 'machine_key_unconfirmed' }),
      code: 'machine_key_unconfirmed',
    },
    {
      label: 'target refusal',
      error: () => Object.assign(new Error('private refusal detail'), { rpcErrorCode: 'target_unavailable' }),
      code: 'target_unavailable',
    },
  ])('preserves the typed $label cause through the real creation preflight', async ({ error, code }) => {
    vi.mocked(axios.get).mockImplementation(async url => {
      if (url.endsWith('/v1/machines/target-preparation-machine')) throw error();
      throw new Error('Unexpected Home GET');
    });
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
          ...(code === 'target_unavailable' || code === 'not_authenticated' || code === 'SPAWN_FAILED' || code === 'machine_key_unconfirmed' ? {} : { rpcErrorCode: code }),
        },
      },
    });
    if (code === 'machine_key_unconfirmed') {
      expect(result).toMatchObject({ result: { retryable: true, launchError: {
        message: 'The owner of this computer needs to pair it again.',
      } } });
    }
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
  vi.mocked(axios.get).mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    if (url.endsWith('/v1/machines/capability-machine')) {
      throw Object.assign(new Error('private capability response'), { code: 'ECONNRESET' });
    }
    throw new Error('Unexpected Home GET');
  });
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
