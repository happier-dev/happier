import { randomUUID } from 'node:crypto';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { createActionExecutor } from '@happier-dev/protocol';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { expect, it, onTestFinished, vi } from 'vitest';

import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { ExecutionRunNativeRequesterIdentity } from '@/agent/runtime/session/process/executionRunSnapshotProtocol';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { createWorkflowActionContextResolver } from '@/daemon/workflows/workflowActionContext';
import { createWorkflowRunMachineTransport } from '@/daemon/workflows/workflowMachineTransport';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { enableLocalSessionRpcCalls, registerLocalSessionRpcTarget } from '@/session/transport/rpc/localSessionRpcChannel';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { registerExecutionRunActionRpcHandlers } from './actionRpcRegistration';
import { createExecutionRunRpcActionExecutor } from './dispatchExecutionRunRpcAction';

vi.mock('@/subprocess/supervision/processCustody', async importOriginal => ({
  ...await importOriginal<typeof import('@/subprocess/supervision/processCustody')>(),
  resolveProcessCustodyPeerIdentityExecutable: () => '/fixture/peer-identity',
  observeLocalIpcPeerIdentity: async () => ({ pid: process.pid, uid: process.getuid?.() ?? null }),
}));

const serverId = 'home';
const serverIdentityId = 'srv_workflow';
const serverHttpBaseUrl = 'https://home.test';
const machineId = 'machine';
const backendTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;

it.each([
  { accountId: 'owner', role: 'manage', sessionOwner: 'owner', principal: 'host', separationRequired: false },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'host', separationRequired: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'session', separationRequired: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'owner', principal: 'host', separationRequired: true },
] as const)('starts $accountId’s claimed $principal Workflow only on their own Session ($sessionOwner)', async ({
  accountId, role, sessionOwner, principal, separationRequired,
}) => {
  const sessionId = randomUUID();
  const runId = randomUUID();
  const tokenFor = (id: string) => `h.${Buffer.from(JSON.stringify({
    sub: id, extras: { provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } },
  })).toString('base64url')}.s`;
  const token = tokenFor(accountId);
  const credentials = { token, encryption: null };
  let directory = '/project';
  const home = await createProjectSessionRuntimeFixture({
    accountId, credentials, storeTerminalSignIn: true, serverId, serverUrl: serverHttpBaseUrl,
    homeServerIdentityId: serverIdentityId, machineAccess: { custodianAccountId: 'owner', role },
    readAdditionalHttpResponse: async url => new URL(url).pathname === `/v2/sessions/${sessionId}`
      ? { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, active: true,
        activeAt: Date.now(), encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata({ machineId, path: directory })) }) } }
      : undefined,
  });
  directory = home.directory;
  const { installationId } = home.installation;
  const claimed = createWorkflowRunMachineTransport({
    runId, credentials, requesterWorkAttributionV1: home.bootstrap.attribution,
    machineAdmission: { machineId, installationId, actorAccountId: accountId, custodianAccountId: 'owner', role, encryptionMode: 'plain' },
    boundary: { serverId, serverHttpBaseUrl, happyHomeDir: directory, getObservedServerIdentityId: () => serverIdentityId },
    isCurrent: async () => home.isHomeCurrent(),
    signal: home.signal,
    transport: { machineId, invoke: async () => { throw new Error('No Machine hop for this attached Start'); } },
  });
  onTestFinished(() => claimed.dispose());

  const launched: Array<ExecutionRunNativeRequesterIdentity | null | undefined> = [];
  const manager = new ExecutionRunHostBridge({
    parentProvider: 'opencode', cwd: directory, sendAcp: async () => {}, machineId, runtimeAccountId: sessionOwner,
    resolveExecutionRunProfileCatalog: async (_target, _agent, requester) => {
      launched.push(requester);
      throw new Error('Stopped at the provider resolution boundary');
    },
  });
  onTestFinished(() => manager.dispose());
  const rpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId,
    encryptionMode: 'plain', logger: () => {} });
  registerExecutionRunActionRpcHandlers(rpc, {
    executor: createExecutionRunRpcActionExecutor({
      manager, context: { sessionId, cwd: directory, machineId, serverId, runtimeAccountId: sessionOwner,
        readHomeServerIdentityId: () => serverIdentityId },
      policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      isExecutionRunsEnabled: () => true,
    }),
    defaultSessionId: sessionId, machineId, serverId,
  });
  enableLocalSessionRpcCalls();
  const daemonBirth = await captureProcessBirthWitness(process.pid);
  expect(daemonBirth).not.toBeNull();
  const retire = await registerLocalSessionRpcTarget({
    sessionId, credentialToken: tokenFor(sessionOwner), readTrustedCaller: async () => daemonBirth,
    handleRequest: (request, context) => rpc.handleRequest(request, undefined, 'local_session_channel', context),
    cancelRequest: requestId => rpc.cancelTransportRequest(requestId),
    keepStopReason: () => { throw new Error('No Stop requested'); },
    readLiveWork: async () => ({ session: 'settled', input: 'settled' }),
  });
  onTestFinished(retire);

  const resolveContext = createWorkflowActionContextResolver(async () => ({
    agentStartPolicySnapshot: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4,
      allowLists: { allowedRoleIds: null, allowedAgentTargetKeys: null } },
  }) as Awaited<ReturnType<Parameters<typeof createWorkflowActionContextResolver>[0]>>,
  home.bootstrap.attribution, claimed.resolveActionRequesterContext);
  const originSessionId = principal === 'session' ? sessionId : undefined;
  const context = await resolveContext({ runId, workDepth: 0, workspace: { machineId, directory },
    ...(originSessionId ? { originSessionId, origin: { kind: 'direct', originSessionId } } : {}),
    authorization: { principal: originSessionId ? { kind: 'session', sessionId: originSessionId } : { kind: 'host' },
      admittedPermissionCeiling: 'default' } });
  const deps = createCliActionDeps({ credentials, token, sessionId: 'cli-global', serverId, serverIdentityId,
    serverHttpBaseUrl, machineActionDirectTargetTransport: claimed.transport });
  const result = await createActionExecutor(deps).execute(EXECUTION_RUN_START_ACTION_ID_V1, {
    sessionId, intent: 'agent', backendTarget,
    instructions: 'Reply with a marker', permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
  }, context);
  if (accountId !== sessionOwner) {
    expect(result).toMatchObject({ ok: false, errorCode: 'execution_run_target_unavailable',
      details: { reason: 'local_session_rpc_unavailable' } });
    expect(launched).toEqual([]);
  } else {
    expect(launched, JSON.stringify(result)).toEqual([{
      kind: 'isolated', separationRequired, requester: { serverId: serverIdentityId, accountId, machineId, installationId },
    }]);
  }
});
