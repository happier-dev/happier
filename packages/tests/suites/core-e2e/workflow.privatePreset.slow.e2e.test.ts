import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { EXECUTION_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import {
  WorkflowDefinitionCreateResultV1Schema,
  WorkflowInvocationListResultV1Schema,
  WorkflowRunGetResultV1Schema,
  WorkflowRunStartResultV1Schema,
  type WorkflowRunStartRequestV1,
  WorkflowRunWaitResultV1Schema,
} from '@happier-dev/protocol/workflows/actionsV1';
import { prepareWorkflowRunStartV1 } from '@happier-dev/protocol/workflows';
import { expect, it, onTestFinished } from 'vitest';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { resolveAcpSdkTestRuntime } from '../../src/testkit/providers/acpSdkTestRuntime';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

it('runs the App’s saved Start run step with a private Custom ACP Preset and Agent defaults', async () => {
  const testDir = run.testDir('workflow-private-preset');
  const features = {
    HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
    HAPPIER_FEATURE_TEAMS__ENABLED: '1',
  };
  const fixture = await startFinJourneyFixture({ testDir, serverEnv: features });
  let client: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
  onTestFinished(async () => { try { await client?.close(); } finally { await fixture.stop(); } });
  const owner = await fixture.createAccount('workflow-private-preset');
  await fixture.claimHomeOwner(owner);
  const machine = await fixture.enrollDaemon(owner, { recoverMachineContentRoot: true, env: features });
  const ui = await connectUiPersonActionClient({ serverUrl: fixture.actionServerApiUrl,
    addressAnchorUrl: fixture.server.baseUrl, accountSecret: owner.auth.accountSigningSeed });
  client = ui;
  const { machineId } = machine.target;
  const directory = machine.workspaceDir;
  await waitFor(() => ui.isAccountReady() && ui.isMachineActive(machineId),
    { context: 'Workflow owner and enrolled Machine are visible in the App' });

  const act = async (actionId: ActionId, input: unknown) => {
    const result = await ui.executeConfirmed(actionId, input, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: ui.serverId, serverIdentityId: fixture.serverId, actionRequestId: randomUUID(),
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
    });
    if (!result.ok) throw new Error(`${actionId}: ${result.errorCode} ${JSON.stringify({ details: result.details, cause: result.failureCause })}`);
    return result.result;
  };

  const now = Date.now();
  const backendId = 'private-workflow-agent';
  const stub = fileURLToPath(new URL('../../fixtures/acp-stub-provider/acp-stub-provider.mjs', import.meta.url));
  const { sdkEntry } = resolveAcpSdkTestRuntime(repoRootDir());
  await act('agents.acp.backends.upsert', { backend: {
    id: backendId, name: backendId, title: 'Private Workflow Agent',
    launch: { kind: 'command', command: process.execPath,
      args: [stub, '--session-commands', join(testDir, 'acp-commands.jsonl'), '1', '1'] },
    env: { HAPPIER_E2E_ACP_SDK_ENTRY: { t: 'literal', v: sdkEntry } },
    capabilities: { supportsLoadSession: true, supportsModels: 'yes', supportsModes: 'yes',
      supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' },
    createdAt: now, updatedAt: now,
  } });
  const { agentTarget } = buildConfiguredAcpAgentSelectionV1(backendId);
  const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(),
    name: 'Private Workflow Preset', createdAt: now, updatedAt: now,
    preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget) });
  expect(await act('launch_profiles.create', { profile, expectedRevision: 'absent' }))
    .toMatchObject({ status: 'updated', id: profile.id });
  const saveWorkflow = async (presetId: string, title: string) => WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
    definitionId: randomUUID(), metadata: { title },
    definition: { version: 1, blocks: [{ kind: 'action', id: 'start-agent', actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: {
      intent: { kind: 'literal', value: 'agent' },
      presetId: { kind: 'literal', value: presetId },
      cwd: { kind: 'literal', value: directory },
      instructions: { kind: 'literal', value: 'Reply with the Workflow result.' },
      retentionPolicy: { kind: 'literal', value: 'ephemeral' },
      runClass: { kind: 'literal', value: 'bounded' },
      ioMode: { kind: 'literal', value: 'request_response' },
      waitForCompletion: { kind: 'literal', value: true },
    } }], finalOutput: { kind: 'result', producer: { blockId: 'start-agent', scope: { kind: 'current' } }, path: [] } },
  }));
  const startAndObserve = async (request: Omit<WorkflowRunStartRequestV1, 'runId'>) => {
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      ...request, runId: randomUUID(),
    }));
    const observed = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
      runId, conditions: ['terminal'], timeoutSeconds: 60,
    }));
    const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId, includeContent: true,
    }));
    const step = history.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'start-agent');
    expect(observed.run.state, JSON.stringify(step?.progress.reason)).toBe('succeeded');
    expect(step?.index.lifecycle).toBe('completed');
    const detail = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
    const child = ExecutionRunStartResponseSchema.parse(step?.progress.result);
    expect(child.wait).toMatchObject({ ok: true, status: 'succeeded', result: { run: {
      runId: child.runId, permissionMode: 'read_only', status: 'succeeded',
    } } });
    if (!child.wait?.ok || child.wait.status !== 'succeeded') throw new Error('The child Run did not succeed');
    expect(readBackendTargetKeyV2(child.wait.result.run.backendTarget)).toBe(buildBackendTargetKeyV2(agentTarget));
    expect(detail.result).toMatchObject({ runId: child.runId });
    return { ...detail, childRunId: child.runId };
  };

  const saved = await saveWorkflow(profile.id, 'Private Preset Workflow');
  const first = await startAndObserve({ source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision } });
  const { source, inputs, executionTarget, roleOverrides, metadata } = prepareWorkflowRunStartV1({
    definition: first.definition, acceptedContext: first.acceptedContext, replay: { runId: first.run.id },
  });
  const again = await startAndObserve({ source, inputs, executionTarget, roleOverrides, metadata });
  expect(again.run.id).not.toBe(first.run.id);
  expect(again.childRunId).not.toBe(first.childRunId);

  const author = await fixture.createAccount('workflow-team-preset-author');
  const ownerId = await fetchAccountId(fixture.server.baseUrl, owner.credentials.token);
  const authorId = await fetchAccountId(fixture.server.baseUrl, author.credentials.token);
  const { id: teamId } = TeamCreationResultV1Schema.parse(await act('teams.create', {
    v: 1, name: 'Workflow Preset Team', requestKey: randomUUID(), initialOwnerAccountId: ownerId,
  }));
  await act('teams.members.add', {
    v: 1, teamId, accountId: authorId, role: 'admin', historyAccess: 'all_existing',
  });
  const teamProfile = { ...profile, id: randomUUID(), name: 'Shared Team Workflow Preset' };
  const shared = await author.execute('launch_profiles.create', {
    owner: { kind: 'team', teamId }, profile: teamProfile, expectedRevision: 'absent',
  }, { presentUserConfirmation: { actionId: 'launch_profiles.create' } });
  if (!shared.ok) throw new Error(`Team Preset save: ${shared.errorCode} ${JSON.stringify(shared.failureCause)}`);
  expect(shared.result).toMatchObject({ status: 'updated', id: teamProfile.id });

  const teamWorkflow = await saveWorkflow(teamProfile.id, 'Shared Team Preset Workflow');
  await startAndObserve({
    source: { kind: 'saved', definitionId: teamWorkflow.definitionId, revision: teamWorkflow.revision },
  });
});
