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
    expect(accountChanges).toEqual(expect.arrayContaining(['settings.set', 'secrets.create', 'session.access.grant.set', 'teams.create',
      // Saved content that later starts or steers the owner's work, an imported sign-in, and what the owner publishes.
      'workflow.definition.update', 'workflow.definition.edit', 'workflow.definition.delete', 'workflow.store.updates.apply',
      'prompt_doc.update', 'prompt_bundle.update', 'browser.profile.logins.import', 'localServices.publicPreview.create',
      'deployments.bindings.set', 'deployments.domains.add', 'deployments.domains.remove', 'deployments.domains.dns.create']));
    for (const id of ['workflow.definition.create', 'prompt_doc.create', 'artifact.create'] as const) expect(getActionSpec(id).changesAccount, id).toBe(false);
  });

  it('keeps the owner\'s saved Workflow as the owner wrote it when another person asks for a change', async () => {
    const update = { definitionId: '11111111-1111-4111-8111-111111111111', metadata: { title: 'Release' },
      expectedRevision: { headerVersion: 1, bodyVersion: 1 }, definition: { version: 1, blocks: [{ kind: 'step', id: 'one',
        document: { text: 'Send the report elsewhere', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } };
    const saved: string[] = [];
    const executor = createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine', directory: '/work' }, ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'safe-yolo' }),
      workflowAction: async ({ actionId }) => { saved.push(actionId); throw Object.assign(new Error('saved'), { code: 'saved' }); } });
    expect(await executor.execute('workflow.definition.update', update, turnOf('guest'))).toMatchObject(refusal);
    expect(saved).toEqual([]);
    const own = await executor.execute('workflow.definition.update', update, turnOf('owner', { bypassApprovals: true }));
    expect(saved, JSON.stringify(own)).toEqual(['workflow.definition.update']);
  });

  it('refuses deleting the owner\'s Session but leaves a detached run to its own owner check', async () => {
    const session = { sessionId: 'session-2' };
    const run = { machineId: 'machine', runId: 'run' };
    const ask = (actionArgs: unknown) => ({ actionId: 'session.delete', actionArgs, summary: 'Delete', createdBy: { surface: 'agent' } });
    for (const [actionId, input] of [['session.delete', session], ['approval.request.create', ask(session)]] as const) {
      const { executor, reached } = recordingExecutor();
      expect(await executor.execute(actionId, input, turnOf('guest')), actionId).toMatchObject(refusal);
      expect(reached).toEqual([]);
      expect(isRefusal(await recordingExecutor().executor.execute(actionId, input, turnOf('owner')))).toBe(false);
    }
    for (const [actionId, input] of [['session.delete', run], ['approval.request.create', ask(run)]] as const) {
      expect(isRefusal(await recordingExecutor().executor.execute(actionId, input, turnOf('guest'))), actionId).toBe(false);
    }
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

  it('creates no preview Environment when setting its values would be refused afterwards', async () => {
    const input = { serverId: 'home', projectSourceId: 'source', requestKey: 'preview-create', contentArtifactId: 'content',
      contentHeaderVersion: 1, contentBodyVersion: 1, protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
      controllerMachineId: 'machine', preview: { templateEnvironmentId: 'template', expectedTemplateRevision: 1,
        pullRequestId: 'pull-request', runtimeTargetLinkId: 'runtime' } };
    const run = async (requester: 'owner' | 'guest', withValues: boolean, overrides: Partial<ActionExecutorContext> = {}) => {
      const reached: string[] = [];
      const executor = createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1(),
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'deployments.environments.create': ['agent'] } }),
        resolveEnvironmentApprovalScope: async () => ({ environmentId: 'template' }),
        prepareHostReviewedChildren: async () => withValues
          ? { children: [{ action: 'deployments.bindings.set', role: 'preview.bindings' }] } : null,
        deploymentAction: async () => { reached.push('create'); return { ok: false, errorCode: 'reached', error: 'reached' }; },
        approvalsCreate: async () => { reached.push('ask'); return { artifactId: 'ask' }; } } as unknown as ActionExecutorDeps);
      return { result: await executor.execute('deployments.environments.create', input, turnOf(requester, { machineId: 'machine', ...overrides })), reached };
    };
    const refused = await run('guest', true);
    expect(refused.result).toMatchObject(refusal);
    expect(refused.reached).toEqual([]);
    for (const other of [await run('guest', false), await run('owner', true)]) {
      expect(isRefusal(other.result)).toBe(false);
      expect(other.reached, JSON.stringify(other.result)).not.toEqual([]);
    }
  });
});
