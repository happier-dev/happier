import '@/dev/testkit/harness/syncSingletonLoader';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { getActionSpec } from '@happier-dev/protocol/actions';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';

// Home HTTP and Machine RPC are the boundaries; the front door, the UI Action executor and the
// account Machine-action path stay real. AUTO-LIVE U1: Describe your app's runner read failed
// live with `unknown_agent` because the UI host answered this Action itself instead of asking the Machine.
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  async () => {
    const { createServerScopedMachineRpcBoundaryMock } =
      await import('@/dev/testkit/mocks/serverScopedRpc');
    const invoke = async (
      request: Readonly<{ method: string }>,
    ): Promise<unknown> => {
      if (
        request.method ===
        RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
      )
        return DaemonContributionRegistryProjectionDescribeResponseSchema.parse(
          {
            protocolVersion: 1,
            projection: { v: 2, generation: 1, familiesById: {} },
          },
        );
      return {};
    };
    return createServerScopedMachineRpcBoundaryMock(
      invoke as typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope,
    );
  },
);

const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } =
  await import('@/dev/testkit/harness/homeGovernanceHarness');
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { loadSyncSingletonForTests } =
  await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { installRealActionExecutorModuleLoader } =
  await import('@/dev/testkit/harness/actionHomesHttpHarness');
const disposeActionLoader = await installRealActionExecutorModuleLoader();
afterAll(disposeActionLoader);
const { createExternalActionAccountHttpBoundary } =
  await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { getStorage } = await import('@/sync/domains/state/storage');
const { createMachineFixture } =
  await import('@/dev/testkit/fixtures/machineFixtures');
const { standardCleanup } =
  await import('@/dev/testkit/cleanup/standardCleanup');
const { resolveWorkspaceLlmTaskRunner } =
  await import('./runLlmTaskInWorkspace');
const { captureServerCredentialAccountScopeLifetime, readCurrentServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
  await import('@/sync/domains/scope/serverCredentialAccountScope');
const { applyTeamCredentialResourceCatalog } =
  await import('@/sync/store/teams/teamsSnapshots');

const runner = {
  v: 1,
  modelSelection: {
    agentTargetKey: 'agent:happier.agent.codex/codex',
    providerConnectionId: null,
    modelId: 'gpt-6-luna',
  },
  permissionMode: 'no_tools',
} as const;

async function setup(refuseRunner = false) {
  const serverUrl = 'https://workspace-runner.example.test';
  const serverIdentityId = 'srv_workspace_runner';
  const accountId = 'workspace-runner-account';
  const token = `test.${Buffer.from(
    JSON.stringify({
      sub: accountId,
      tokenEpoch: 1,
      provenance: { v: 1, kind: 'account', authority: 'present_user' },
    }),
  ).toString('base64url')}.test`;
  const homeId = await homes.addHome({
    name: 'Workspace runner',
    serverUrl,
    serverIdentityId,
    accountId,
    credentials: { token },
    accountEncryptionMode: 'plain',
    currentAccount: true,
  });
  homes.answer(homeId, '/v1/account/encryption/currentness', {
    body: {
      mode: 'plain',
      version: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      updatedAt: 1,
    },
  });
  const machine = createMachineFixture({
    id: 'workspace-runner-machine',
    activeAt: Date.now(),
  });
  const inputs: Record<string, unknown>[] = [];
  // The Machine answers runner resolution for this workspace.
  const boundary = await createExternalActionAccountHttpBoundary({
    serverUrl,
    serverIdentityId,
    accountId,
    machineId: machine.id,
    actionId: 'agents.models.list',
    tokenEpoch: 1,
    execute(input) {
      inputs.push(input as Record<string, unknown>);
      return {
        items: [],
        llmTaskRunner: refuseRunner ? {
          ok: false,
          errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE',
          reason: 'no_matching_model',
          unavailableAgents: [],
        } : {
          ok: true,
          source: 'auto',
          title: 'GPT-6-Luna',
          runner,
        },
      };
    },
  });
  for (const path of [
    '/v1/machines',
    '/v1/machines/read-batch',
    '/v1/actions/agents.models.list/execution-authorization',
    '/v1/actions/agents.models.list',
  ]) {
    homes.answer(homeId, path, {
      select: async (input) => {
        const response = await boundary.handle(
          new URL(path, serverUrl),
          input === undefined
            ? undefined
            : { method: 'POST', body: JSON.stringify(input) },
        );
        if (!response) throw new Error(`Unexpected boundary path: ${path}`);
        return { body: await response.json() };
      },
    });
  }
  const scope = { serverId: homeId, accountId };
  getStorage().setState({
    settingsScope: scope,
    profileScope: scope,
    machines: { [machine.id]: machine },
    machineListByServerId: { [homeId]: [machine] },
  });
  return { homeId, machine, inputs };
}

const initialStorage = getStorage().getState();
beforeEach(async () => {
  await homes.reset();
});
afterEach(async () => {
  standardCleanup();
  getStorage().setState(initialStorage, true);
  await homes.reset();
});

it('a workspace task reads its Auto runner from the Machine it runs on, never the UI host', async () => {
  const env = await setup();
  const host = {
    kind: 'workspace',
    workspace: {
      serverId: env.homeId,
      machineId: env.machine.id,
      rootPath: '/home/dev/projects',
    },
  } as const;
  const resolved = await resolveWorkspaceLlmTaskRunner(
    host,
    null,
    'deploy_suggestion',
  );
  expect(resolved).toMatchObject({ ok: true, runner, title: 'GPT-6-Luna' });
  expect(env.inputs).toHaveLength(1);
  expect(env.inputs[0]).toMatchObject({
    purpose: 'llm_task_runner',
    task: 'deploy_suggestion',
    machineId: env.machine.id,
  });
  // The Machine admits only the Action's own input contract.
  expect(getActionSpec('agents.models.list').inputSchema.safeParse(env.inputs[0]).error?.issues).toBeUndefined();
});

it('presents the Machine refusal for an explicit no-tools runner', async () => {
  const env = await setup(true);
  const host = { kind: 'workspace', workspace: { serverId: env.homeId, machineId: env.machine.id, rootPath: '/projects' } } as const;
  const choice = { v: 1, modelSelection: { agentTargetKey: 'agent:happier.agent.muse/muse', providerConnectionId: null,
    modelId: 'meta/muse-spark-1.3-contributor' } } as const;
  expect(await resolveWorkspaceLlmTaskRunner(host, choice, 'deploy_suggestion')).toMatchObject({
    ok: false, errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE', reason: 'no_matching_model', error: expect.any(String),
  });
  expect(env.inputs).toEqual([expect.objectContaining({ task: 'deploy_suggestion', choice, machineId: env.machine.id })]);
});

it('keeps an explicit read-only runner without a Machine lookup', async () => {
  const env = await setup(true);
  const host = { kind: 'session', sessionId: 'summary-session', serverId: env.homeId, machineId: env.machine.id } as const;
  const choice = { ...runner, permissionMode: 'read_only' } as const;
  expect(await resolveWorkspaceLlmTaskRunner(host, choice, 'session_replay_summary')).toEqual({ ok: true, runner: choice });
  expect(env.inputs).toHaveLength(0);
});

it('preserves the Home policy refusal for a saved Team-only model on a standalone task', async () => {
  const { homeId, machine } = await setup(true);
  const selection = { source: 'team_resource', agentTargetKey: runner.modelSelection.agentTargetKey,
    teamId: 'runner-team', resourceId: 'runner-share', expectedResourceRevision: 7,
    deliveryMode: 'brokered', modelId: runner.modelSelection.modelId } as const;
  const resolvedScope = await resolveServerCredentialAccountScope(homeId);
  if (resolvedScope.kind !== 'bound') throw new Error(`Fixture Home scope: ${resolvedScope.kind}`);
  const lifetime = captureServerCredentialAccountScopeLifetime(resolvedScope);
  expect(readCurrentServerCredentialAccountScopeLifetime(homeId)).toBe(lifetime);
  const scope = lifetime.scope;
  applyTeamCredentialResourceCatalog({ scope, address: { serverId: scope.serverId, teamId: selection.teamId }, resources: [TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: selection.resourceId, resourceRevision: 7, teamId: selection.teamId, displayName: null,
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
    directMaterialState: 'never_delivered', sessionUsePolicy: 'team_context_required',
    providerModels: [], sourcePresentation: { kind: 'provider', provider: {
      identity: { pluginId: 'provider.openai', localId: 'openai' }, definitionRevision: 1,
    } },
  })], observedAt: 1 });
  const host = { kind: 'workspace', workspace: { serverId: homeId, machineId: machine.id, rootPath: '/projects' } } as const;
  expect(await resolveWorkspaceLlmTaskRunner(host, { ...runner, modelSelection: selection }, 'deploy_suggestion')).toMatchObject({
    ok: false, errorCode: 'session_team_credential_binding_rejected',
    runError: { code: 'session_team_credential_binding_rejected', details: { reason: 'team_context_required' } },
  });
});
