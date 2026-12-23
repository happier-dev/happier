import { describe, expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { ACTION_IDS, type ActionId } from './actionIds.js';
import { ActionRequestAttributionV1Schema } from './actionRequestAttributionV1.js';
import { getActionSpec } from './actionSpecs.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';

const accountChanges = ACTION_IDS.filter(id => getActionSpec(id).changesAccount === true);

/** An Agent's turn in the owner's Session, caused by `requester`. */
function turnOf(requester: 'owner' | 'guest' | null, overrides: Partial<ActionExecutorContext> = {}): ActionExecutorContext {
  return {
    surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'owner', actionRequestId: 'request',
    defaultSessionId: 'session', defaultSessionMachineId: 'machine', callerPermissionMode: 'safe-yolo',
    actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
    ...(requester ? { actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'turn',
      requester: { serverId: 'home', accountId: requester }, persona: { serverId: 'home', sessionId: 'session' }, origin: null }) } : {}),
    ...overrides,
  };
}

/** Hosts without Automations, a Workspace write policy or approval profiles leave these out; none of them asks or saves. */
const absentPorts = new Set(['interceptActionExecution', 'observeActionExecution', 'getCurrentWorkspaceWrites',
  'readActionApprovalProfileId', 'readSessionApprovalConsents']);

/** Every port is a boundary here; the names say which one an Action reached. */
function recordingExecutor() {
  const reached: string[] = [];
  const deps = new Proxy({}, { get: (_target, port) => typeof port !== 'string' || absentPorts.has(port) ? undefined
    : port === 'actionAutomations' ? createEmptyActionAutomationPortV1()
    : port === 'readActionsSettings' ? () => ActionsSettingsV1Schema.parse({ v: 1 }) : async () => {
    reached.push(port);
    return port === 'approvalsCreate' ? { artifactId: 'ask' } : { ok: false, errorCode: 'reached', error: 'reached' };
  } }) as ActionExecutorDeps;
  return { executor: createActionExecutor(deps), reached };
}

const refusal = { ok: false, errorCode: 'permission_denied', error: expect.stringContaining('Ask the Session owner to send this request') };
const isRefusal = (result: unknown) => JSON.stringify(result).includes('Ask the Session owner to send this request');
const answeredBy = (actionId: ActionId, decidingAccountId: string): Partial<ActionExecutorContext> => ({ bypassApprovals: true,
  approvedActionReplay: { artifactId: 'ask', origin: { surface: 'agent', caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } } },
  presentUserApproval: { artifactId: 'ask', actionId, requestId: 'request', inputDigest: 'digest', requestSurface: 'agent', decidingAccountId } });

describe('Actions that change what belongs to the executing Account', () => {
  it('makes every effect an Agent, MCP client or plugin can call say whether it does', () => {
    const undeclared = ACTION_IDS.map(id => getActionSpec(id)).filter(spec => spec.sideEffectClass !== 'read' && spec.sideEffectClass !== 'none'
      && spec.executionPlacement !== 'client' && (spec.surfaces.agent || spec.surfaces.mcp || spec.surfaces.plugin)
      && spec.changesAccount === undefined).map(spec => spec.id);
    expect(undeclared, 'answer `changesAccount` beside `sideEffectClass`').toEqual([]);
    expect(accountChanges.filter(id => ['read', 'none'].includes(getActionSpec(id).sideEffectClass ?? '')), 'a read changes nothing').toEqual([]);
    expect(accountChanges).toEqual(expect.arrayContaining(['settings.set', 'secrets.create', 'session.access.grant.set', 'teams.create']));
  });

  it.each(accountChanges)('%s: refuses another person\'s work before anyone is asked', async actionId => {
    const waived = { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }) };
    const workflow = { actionCaller: { kind: 'workflowRun' as const, runId: 'run',
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'safe-yolo' as const } } };
    for (const overrides of [{}, waived, workflow, answeredBy(actionId, 'guest')]) {
      const { executor, reached } = recordingExecutor();
      expect(await executor.execute(actionId, {}, turnOf('guest', overrides))).toMatchObject(refusal);
      expect(reached).toEqual([]);
    }
    for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', { runtimeAccountId: 'guest' }), turnOf('guest', answeredBy(actionId, 'owner'))]) {
      expect(isRefusal(await recordingExecutor().executor.execute(actionId, {}, context))).toBe(false);
    }
  });

  it('files no explicit Ask for another person\'s work either', async () => {
    const input = { actionId: 'teams.create', actionArgs: { v: 1, name: 'Team', requestKey: 'key' }, summary: 'Create a Team', createdBy: { surface: 'agent' } };
    const { executor, reached } = recordingExecutor();
    const filed = await executor.execute('approval.request.create', input, turnOf('guest'));
    expect(filed, reached.join()).toMatchObject(refusal);
    expect(reached).toEqual([]);
    expect(isRefusal(await recordingExecutor().executor.execute('approval.request.create', input, turnOf('owner')))).toBe(false);
  });
});
