import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { configuration } from '@/configuration';

const mocks = vi.hoisted(() => ({
  createExecutor: vi.fn(),
  readCredentials: vi.fn(),
  readSettings: vi.fn(),
  readStoredCredentials: vi.fn(),
}));

vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readCredentials: mocks.readCredentials,
  readSettings: mocks.readSettings,
  readStoredCredentials: mocks.readStoredCredentials,
}));

vi.mock('@/session/actions/createCliActionExecutorFromCredentials', () => ({
  createCliActionExecutorFromCredentials: mocks.createExecutor,
}));

import { registerApprovalRpcHandlers } from './approvals';
import { registerSessionPermissionRpcHandlers } from './sessionPermissions';
import { registerSessionSpawnNewRpcHandlers } from './sessionLifecycle';
import { registerSubagentRpcHandlers } from './subagents';

function createRegistrar() {
  const handlers = new Map<string, RpcHandler>();
  const rpcHandlerManager: RpcHandlerRegistrar = {
    registerHandler(method, handler) {
      handlers.set(method, handler);
    },
  };
  return {
    handlers,
    rpcHandlerManager,
  };
}

describe('plain-account RPC action ingress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readCredentials.mockResolvedValue(null);
    mocks.readSettings.mockResolvedValue({ servers: { [configuration.activeServerId]: { serverUrl: 'https://home.example' } } });
    mocks.readStoredCredentials.mockResolvedValue({
      token: 'token-only',
      encryption: null,
    });
    mocks.createExecutor.mockReturnValue({
      execute: async (actionId: string) => ({
        ok: true,
        result: { actionId },
      }),
    });
  });

  it.each([
    { method: RPC_METHODS.APPROVAL_REQUEST_LIST, register: registerApprovalRpcHandlers },
    { method: RPC_METHODS.SESSIONS_SUBAGENTS_LIST, register: registerSubagentRpcHandlers },
  ])('reuses the registered Action executor for $method until live custody changes', async ({ method, register }) => {
    const { handlers, rpcHandlerManager } = createRegistrar();
    register({ rpcHandlerManager });
    const invoke = handlers.get(method)!;
    await invoke({});
    mocks.readStoredCredentials.mockResolvedValue({ token: 'token-only', encryption: null });
    await invoke({});
    expect(mocks.readStoredCredentials).toHaveBeenCalledTimes(2);
    expect(mocks.createExecutor).toHaveBeenCalledTimes(1);
    mocks.readStoredCredentials.mockResolvedValue({ token: 'replacement-token', encryption: null });
    await invoke({});
    expect(mocks.createExecutor).toHaveBeenCalledTimes(2);
    mocks.readSettings.mockResolvedValue({ servers: { [configuration.activeServerId]: {
      serverUrl: 'https://home.example', homeConnectionDescriptor: { serverIdentityId: 'rotated-descriptor' },
    } } });
    await invoke({});
    expect(mocks.createExecutor).toHaveBeenCalledTimes(3);
    mocks.readStoredCredentials.mockResolvedValue(null);
    await invoke({});
    mocks.readStoredCredentials.mockResolvedValue({ token: 'replacement-token', encryption: null });
    await invoke({});
    expect(mocks.createExecutor).toHaveBeenCalledTimes(4);
  });

  it.each([
    {
      name: 'approvals',
      method: RPC_METHODS.APPROVAL_REQUEST_LIST,
      register: (rpcHandlerManager: ReturnType<typeof createRegistrar>['rpcHandlerManager']) =>
        registerApprovalRpcHandlers({ rpcHandlerManager }),
    },
    {
      name: 'permissions',
      method: RPC_METHODS.SESSION_PERMISSION_MODE_SET,
      register: (rpcHandlerManager: ReturnType<typeof createRegistrar>['rpcHandlerManager']) =>
        registerSessionPermissionRpcHandlers({ rpcHandlerManager }),
    },
    {
      name: 'subagents',
      method: RPC_METHODS.SESSIONS_SUBAGENTS_LIST,
      register: (rpcHandlerManager: ReturnType<typeof createRegistrar>['rpcHandlerManager']) =>
        registerSubagentRpcHandlers({ rpcHandlerManager }),
    },
    {
      name: 'session creation',
      method: RPC_METHODS.SESSION_SPAWN_NEW,
      input: SessionSpawnNewInputV2Schema.parse({
        creationKey: 'manual:stored-credentials-1',
        executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
        directory: { kind: 'path', path: '/tmp/project' },
        organizationPlacement: { folderId: null, tagIds: [] },
        agentTarget: {
          kind: 'agent',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
        },
      }),
      register: (rpcHandlerManager: ReturnType<typeof createRegistrar>['rpcHandlerManager']) =>
        registerSessionSpawnNewRpcHandlers({ rpcHandlerManager }),
    },
  ])('uses token-only stored credentials for $name actions', async ({ method, input, register }) => {
    const { handlers, rpcHandlerManager } = createRegistrar();
    register(rpcHandlerManager);

    await expect(handlers.get(method)?.(input ?? {})).resolves.toBeDefined();
    expect(mocks.createExecutor).toHaveBeenCalledWith(expect.objectContaining({
      credentials: {
        token: 'token-only',
        encryption: null,
      },
    }));
    expect(mocks.readCredentials).not.toHaveBeenCalled();
  });

  it('binds approval decisions to the daemon currentness owner for authenticated Account credentials', async () => {
    const accountPayload = Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url');
    mocks.readStoredCredentials.mockResolvedValue({
      token: `header.${accountPayload}.signature`,
      encryption: null,
      credentialProvenance: 'stored_session',
    });
    const { handlers, rpcHandlerManager } = createRegistrar();
    registerApprovalRpcHandlers({ rpcHandlerManager });

    await expect(handlers.get(RPC_METHODS.APPROVAL_REQUEST_LIST)?.({})).resolves.toBeDefined();
    expect(mocks.createExecutor).toHaveBeenCalledWith(expect.objectContaining({
      workflowAcceptedAuthorizationCurrentness: expect.any(Function),
    }));
  });

});
