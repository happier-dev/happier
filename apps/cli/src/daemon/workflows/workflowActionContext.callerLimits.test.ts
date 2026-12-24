import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { expect, it, vi } from 'vitest';

import { createWorkflowActionContextResolver } from './workflowActionContext';

const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const runId = 'limited-run';

/** A step's start through the real context and Action owners; only the native starts are replaced. */
async function startFromStep(actionId: 'execution.run.start' | 'session.spawn_new',
  step: Readonly<{ allowedTools?: string[]; admitted: boolean; limited?: false }>) {
  const sessionSpawnNew = vi.fn(async () => ({ type: 'pending' as const, retryWithSameCreationKey: true as const, outcome: 'accepted' as const }));
  const executionRunStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () =>
    ({ runId: 'child', callId: 'child', sidechainId: 'child' }));
  const context = await createWorkflowActionContextResolver(async () => ({
    effects: { resolveTargetAvailability: async () => true },
    agentStartPolicySnapshot: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4,
      allowLists: { allowedRoleIds: null, allowedAgentTargetKeys: null } },
  }) as never)({ runId, workDepth: 1, workspace: { machineId: 'm1', directory: '/repo' },
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      ...(step.limited === false ? {} : { callerLimits: { workspaceWrites: 'deny', onlyTools: ['Read'] } }) } });
  const executor = createActionExecutor({ sessionSpawnNew, executionRunStart,
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'm1' }) } as unknown as ActionExecutorDeps);
  const tools = step.allowedTools ? { allowedTools: step.allowedTools } : {};
  const result = await executor.execute(actionId, actionId === 'session.spawn_new'
    ? { creationKey: 'step', executionTarget: { serverId: 'server', machineId: 'm1' }, directory: { kind: 'path', path: '/repo' }, agentTarget, ...tools }
    : { sessionId: null, intent: 'agent', backendTarget: agentTarget, instructions: 'Work', cwd: '/repo', permissionMode: 'default',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', ...tools },
  { ...context, serverId: 'server', bypassApprovals: true, executionRunTargetMachineId: 'm1',
    ...(step.admitted ? { agentStartWorkDepth: 2 } : {}) });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  if (actionId === 'session.spawn_new') {
    const [input] = sessionSpawnNew.mock.calls[0] as unknown as [{ allowedTools?: string[]; unlistedTools?: string; configuration?: { workspaceWrites?: string } }];
    return { allowedTools: input.allowedTools, unlistedTools: input.unlistedTools, workspaceWrites: input.configuration?.workspaceWrites };
  }
  const [, input, options] = executionRunStart.mock.calls[0]!;
  return { allowedTools: input.allowedTools, unlistedTools: input.unlistedTools, workspaceWrites: options?.workspaceWrites };
}

it.each([
  { actionId: 'execution.run.start', admitted: true }, { actionId: 'execution.run.start', admitted: false },
  { actionId: 'session.spawn_new', admitted: true }, { actionId: 'session.spawn_new', admitted: false },
] as const)('holds $actionId of a step to the limits of the Run that started the Workflow (admitted=$admitted)', async ({ actionId, admitted }) => {
  const held = { unlistedTools: 'deny', workspaceWrites: 'deny' };
  expect(await startFromStep(actionId, { admitted })).toEqual({ ...held, allowedTools: ['Read'] });
  expect(await startFromStep(actionId, { admitted, allowedTools: ['Read', 'Bash'] })).toEqual({ ...held, allowedTools: ['Read'] });
  expect(await startFromStep(actionId, { admitted, allowedTools: ['Read', 'Bash'], limited: false }))
    .toEqual({ allowedTools: ['Read', 'Bash'], unlistedTools: undefined, workspaceWrites: undefined });
});
