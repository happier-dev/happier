import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';

import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { CodingPromptBehaviorV1Schema } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { createWorkflowRunBirthKeysV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';

import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit/runtime';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { bindClaimedWorkflowBootstrap } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { retainScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveCliAgentStartContextV1 } from '@/session/actions/resolveCliAgentStartContextV1';

import type { RpcActionExecutorContext } from '../_actionDispatchAdapter';
import { createExecutionRunRpcActionExecutor } from './dispatchExecutionRunRpcAction';

const backendTarget = { kind: 'builtInAgent', agentId: 'codex' } as const;
const actionId = EXECUTION_RUN_START_ACTION_ID_V1;

it.each([
  ...(['pressed Workflow', 'scheduled Workflow', 'ordinary Run', 'agent Session'] as const).flatMap(source =>
    [true, false].map(ownerGuidance => ({ source, ownerGuidance, requesterGuidance: !ownerGuidance }))),
  { source: 'ordinary Run', ownerGuidance: false, requesterGuidance: undefined },
  { source: 'owner Run', ownerGuidance: false, requesterGuidance: undefined },
  { source: 'owner Run', ownerGuidance: true, requesterGuidance: undefined },
] as const)('uses the admitted prompt choice for $source with owner guidance $ownerGuidance', async ({
  source, ownerGuidance, requesterGuidance,
}) => {
  const owner = 'alice';
  const requester = source === 'owner Run' ? owner : 'bob';
  const machineId = 'machine';
  const serverId = 'home';
  const homeId = 'srv_prompt_home';
  const serverUrl = 'https://home.test';
  const home = await createProjectSessionRuntimeFixture({ accountId: requester, serverId, serverUrl,
    homeServerIdentityId: homeId, machineAccess: { custodianAccountId: owner, role: 'manage' } });
  const installationId = home.installation.installationId;
  const attribution = { accountId: requester, serverId, machineId, installationId };
  const machineAdmission = { actorAccountId: requester, custodianAccountId: owner, machineId, installationId,
    role: 'manage', encryptionMode: 'plain' } as const;
  const runId = randomUUID();
  const codingPromptBehaviorV1 = requesterGuidance === undefined ? undefined
    : CodingPromptBehaviorV1Schema.parse({ v: 1, visualSuggestions: requesterGuidance });
  const signIns = { defaultsByAgentTargetKey: {}, accounts: [], codingPromptBehaviorV1 };
  const isWorkflow = source === 'pressed Workflow' || source === 'scheduled Workflow';
  const callerInputAuthorization = !isWorkflow && requester !== owner
    ? ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-private-root', binding: {
      actionId, accountId: requester, custodianAccountId: owner, authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: homeId, machineId, installationId,
      requestId: runId, requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
    } }) : undefined;
  if (callerInputAuthorization) retainScopedRunSignIns(callerInputAuthorization, signIns);
  const credentials = source === 'pressed Workflow' ? { pressedWorkflowRun: { runId, requesterAccountId: requester, signIns } }
    : { heldWorkflowRun: { runId, requesterAccountId: requester, birth: {
      ...createWorkflowRunBirthKeysV1({ contentRoot: randomBytes(32), dataKey: randomBytes(32), homeId, runId, randomBytes }),
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
      codingPromptBehaviorV1,
    } } };
  const admittedHostWorkflowRequester = isWorkflow ? bindClaimedWorkflowBootstrap(machineAdmission, runId, {
    attribution, homeServerIdentityId: homeId, credentials,
  }) : undefined;
  const ingress: RpcHandlerContext = { signal: home.signal, callerInputAuthorization, admittedHostWorkflowRequester,
    ...(source !== 'agent Session' ? { machineAdmission } : {}) };
  const role = resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } });
  if (!role) throw new Error('Expected the admitted Reviewer role');
  const agentStartContext = resolveCliAgentStartContextV1({
    sessionId: 'requesting-session', machineId, directory: home.directory, backendTarget: readBackendTargetRefV2(backendTarget),
    metadata: {}, roles: { [role.roleId]: role }, appliedChildSelection: { status: 'applied', backendTarget, modelId: null, connectedServices: null },
    starterDepth: 0, turnDepth: 0, callerPermissionMode: 'read_only', settings: null,
  });
  if ('ok' in agentStartContext || agentStartContext.caller.kind !== 'session') throw new Error(JSON.stringify(agentStartContext));
  const caller: RpcActionExecutorContext = {
    serverId, runtimeAccountId: owner, callerInputAuthorization, admittedHostWorkflowRequester, agentStartContext,
    ...(source === 'agent Session'
      ? { surface: 'agent', authority: 'account_automation', actionCaller: agentStartContext.caller }
      : { surface: 'rpc', authority: 'present_user', machineAdmission }),
    ...(isWorkflow ? {
      ...buildWorkflowActionContext({ runId, authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } } }, attribution),
      executionRunWorkflowRunId: runId, admittedWorkflowStepStart: actionId,
    } : {}),
  };
  const plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
  onTestFinished(() => plugins.dispose());
  const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: plugins.registry });
  const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog();
  const manager = new ExecutionRunHostBridge({
    parentProvider: 'daemon.executionRuns', cwd: home.directory, sendAcp: async () => {},
    runtimeAccountId: owner, machineId,
    resolveExecutionRunProfileCatalog: () => ({ engineRegistry, profileCatalog }),
  });
  onTestFinished(() => manager.dispose());
  const prompts: Array<{ runtimeId: string; text: string }> = [];
  const resumedRuntimeIds: string[] = [];
  const providerSessionId = 'initial-provider-session';
  vi.spyOn(manager as unknown as { createExecutionRunRuntime(options: unknown): ExecutionRunHostRuntime }, 'createExecutionRunRuntime')
    .mockImplementation(() => ({ ...createTestExecutionRunHostRuntime({
      provisionRuntime: options => {
        if (options?.resumeRuntimeId) resumedRuntimeIds.push(options.resumeRuntimeId);
        return { runtimeId: options?.resumeRuntimeId ?? providerSessionId };
      },
      sendPrompt: (runtimeId, text, { emit }) => {
        prompts.push({ runtimeId, text });
        emit({ type: 'model-output', fullText: JSON.stringify({
          reviewOutcome: 'complete', summary: 'Reviewed the working tree.', overviewMarkdown: 'Reviewed the working tree.',
          findings: [], questions: [], assumptions: [],
        }) });
      },
    }).runtime, readProviderSessionId: () => providerSessionId }));
  const projectLaunchContext = { ingress, isCurrent: home.isHomeCurrent,
    requester: { bootstrap: home.bootstrap, isCurrent: home.bootstrap.isCurrent }, resolveRuntime: async () => null };
  const executor = createExecutionRunRpcActionExecutor({ manager, policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true,
    context: { sessionId: null, cwd: home.directory, machineId, serverId, serverUrl, runtimeAccountId: owner,
      resolveAccountSettings: async () => ({ codingPromptBehaviorV1: { v: 1, visualSuggestions: ownerGuidance } }),
      projectLaunchContext,
    },
  });
  const instructions = 'Describe the changes in the working tree.';
  const result = await executor.execute(actionId, { sessionId: null, intent: 'agent', backendTarget, instructions,
    roleId: role.roleId, permissionMode: 'read-only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
  }, caller);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  if (!result.ok) throw new Error('Expected the Run to start');
  const started = ExecutionRunStartResponseSchema.parse(result.result);
  await manager.waitForTerminal(started.runId);
  const firstPrompt = prompts[0]?.text;
  expect(firstPrompt, JSON.stringify(manager.getPublic(started.runId))).toContain(instructions);
  expect(firstPrompt).toContain('## Showing visuals');
  expect(firstPrompt?.includes('Show a chart for a trend')).toBe(source === 'owner Run' ? ownerGuidance : requesterGuidance ?? true);

  const message = 'Continue with the remaining files.';
  const resumeAuthorization = callerInputAuthorization && ExternalActionExecutionAuthorizationV1Schema.parse({
    ...callerInputAuthorization, binding: { ...callerInputAuthorization.binding,
      actionId: EXECUTION_RUN_ENSURE_ACTION_ID_V1, requestId: randomUUID(), restrictedRunResume: true },
  });
  if (resumeAuthorization) {
    retainScopedRunSignIns(resumeAuthorization, { ...signIns, codingPromptBehaviorV1:
      CodingPromptBehaviorV1Schema.parse({ v: 1, visualSuggestions: !(requesterGuidance ?? true) }) });
  }
  const continued = await manager.send(started.runId, { message, resume: true, localInputId: randomUUID(),
    projectLaunchContext: { ...projectLaunchContext, ingress: { ...ingress, callerInputAuthorization: resumeAuthorization,
      ...(admittedHostWorkflowRequester ? {
        requesterSessionBootstrap: { ...home.bootstrap, attribution, credentials: { ...home.bootstrap.credentials, ...credentials } },
      } : {}),
    } },
  });
  expect(continued, JSON.stringify(continued)).toMatchObject({ ok: true });
  await manager.waitForTerminal(started.runId);
  expect(resumedRuntimeIds).toEqual([providerSessionId]);
  expect(prompts.map(prompt => prompt.runtimeId)).toEqual([providerSessionId, providerSessionId]);
  expect(prompts[1]?.text).toContain(message);
  expect(prompts[1]?.text).not.toContain('## Showing visuals');
});
