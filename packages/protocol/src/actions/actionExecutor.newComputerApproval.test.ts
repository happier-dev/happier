import { describe, expect, it } from 'vitest';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { SessionSpawnNewActionInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import { createActionExecutor } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { invokeHostReviewedChildV1 } from './executor/deploymentRoleChild.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './executor/types.js';

const start = 'session.spawn_new';
const acquire = 'machines.managed.acquire';
const input = (extra: object = {}) => SessionSpawnNewActionInputV2Schema.parse({ creationKey: 'agent-start',
  executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'managed' },
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, ...extra });
const selection = { kind: 'preset' as const, homeId: 'home', id: 'preset', revision: 1 };
const controller = { machineId: 'machine', installationId: 'installation' };
/** Creating Sessions is Allowed for Agents; `computers` is the person's choice for creating Machines. */
const settings = (computers: 'untouched' | 'ask' | 'allowed' | 'off') => ActionsSettingsV1Schema.parse({ v: 1,
  actions: computers === 'ask' ? { [acquire]: { approvalRequiredSurfaces: ['agent'] } }
    : computers === 'off' ? { [acquire]: { disabledSurfaces: ['agent'] } } : {},
  approvalWaivedSurfaces: { [start]: ['agent'], ...(computers === 'allowed' ? { [acquire]: ['agent'] } : {}) } });

const startContext = { caller: { kind: 'session' as const, sessionId: 'asking', starterDepth: 0, turnDepth: 0 },
  baseline: { machineId: 'machine', directory: '/work' }, ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'safe-yolo' as const };

/** Approval storage and the native computer are the process boundaries; every decision stays real. */
function createJourney(madeBy: 'home' | 'computer' | 'nobody', computers: Parameters<typeof settings>[0],
  caller: Partial<ActionExecutorContext> = {}, person = false) {
  const asks = new Map<string, ApprovalRequestV2>();
  let made = 0;
  let started = 0;
  const acquisition = { selection, ...(madeBy === 'computer' ? { controller } : {}) };
  const context: ActionExecutorContext = { surface: person ? 'ui' : 'agent', authority: person ? 'present_user' : 'account_automation',
    actionCaller: person ? { kind: 'host' } : { kind: 'session', sessionId: 'asking', starterDepth: 0, turnDepth: 0 },
    ...(person ? {} : { defaultSessionId: 'asking', defaultSessionMachineId: 'machine', callerPermissionMode: 'safe-yolo' }), serverId: 'home', serverIdentityId: 'home',
    runtimeAccountId: 'owner', actionRequestId: 'request', actionsSettings: settings(computers), ...caller };
  const defaults = { context: {}, authoredChoices: {}, ...(madeBy === 'nobody' ? {} : { managedPresetAcquisition: acquisition }) };
  const executor: ReturnType<typeof createActionExecutor> = createActionExecutor({
    approvalsCreate: async ({ request }) => {
      const artifactId = `ask-${asks.size + 1}`;
      asks.set(artifactId, ApprovalRequestV2Schema.parse(request));
      return { artifactId };
    },
    approvalsGet: async ({ artifactId }) => asks.get(artifactId) ?? null,
    approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
      const next = ApprovalRequestV2Schema.parse(request);
      const transition = decideApprovalRequestTransition(asks.get(artifactId)!, next, { expectedStatus });
      if (!transition.ok) return transition;
      asks.set(artifactId, next);
      return { ok: true };
    },
    actionAutomations: createEmptyActionAutomationPortV1('owner'),
    isApprovalExecutionOriginCurrent: async () => true,
    managedMachineAction: async () => { made += 1; return { managedId: 'managed', operation: { operationId: 'operation' } }; },
    sessionSpawnNew: async args => {
      if (madeBy !== 'nobody') {
        const acquired = await invokeHostReviewedChildV1({ parent: { actionId: start, input: args.admittedInput as never }, context: args.context!,
          child: { action: acquire, role: 'acquire-session-sandbox', input: acquisition as never },
          execute: (childInput, childContext) => args.executeSessionIsolationAcquire!(childInput as never, childContext) });
        if (!acquired.ok) return acquired as never;
      }
      started += 1;
      return { type: 'success', disposition: 'created', sessionId: 'session', executionTarget: { serverId: 'home', machineId: 'machine' },
        organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
    },
    prepareSessionSpawnNewInput: async (request: object) => ({ input: { ...input(), ...request }, defaults }),
    sessionSendMessage: async ({ localId }: { localId: string }) => ({ status: 'accepted', localId }),
    resolveAgentStartContext: async () => startContext,
  } as Parameters<typeof createActionExecutor>[0]);
  return { asks, made: () => made, started: () => started,
    start: () => executor.execute(start, input(), context),
    approve: () => executor.execute('approval.request.decide', { artifactId: 'ask-1', decision: 'approve' },
      { ...context, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }) };
}

describe('an Agent start that makes a new computer', () => {
  it.each((['home', 'computer'] as const).flatMap(madeBy => (['untouched', 'ask'] as const).map(computers => ({ madeBy, computers }))))(
    'asks once, for the start with its new computer, before anything is made (made by the $madeBy, creating computers $computers)', async ({ madeBy, computers }) => {
      const journey = createJourney(madeBy, computers);
      const asked = await journey.start();
      expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId: start } });
      expect([journey.made(), journey.started()]).toEqual([0, 0]);
      const decided = await journey.approve();
      expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed' } });
      expect([journey.made(), journey.started(), journey.asks.size]).toEqual([1, 1, 1]);
    });

  it('asks an outside Agent over MCP the same', async () => {
    const both = settings('untouched');
    const journey = createJourney('home', 'untouched', { surface: 'mcp', actionCaller: { kind: 'host' }, defaultSessionId: undefined,
      actionsSettings: { ...both, approvalWaivedSurfaces: { [start]: ['mcp'] } } });
    const asked = await journey.start();
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId: start } });
    expect([journey.made(), journey.asks.size]).toEqual([0, 1]);
  });

  it.each(['home', 'computer'] as const)('asks nothing when both are Allowed (made by the %s)', async madeBy => {
    const journey = createJourney(madeBy, 'allowed');
    const result = await journey.start();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
    expect([journey.made(), journey.started(), journey.asks.size]).toEqual([1, 1, 0]);
  });

  it.each(['home', 'computer'] as const)('makes and asks nothing when creating computers is Off for Agents (made by the %s)', async madeBy => {
    const journey = createJourney(madeBy, 'off');
    const result = await journey.start();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect([journey.made(), journey.started(), journey.asks.size]).toEqual([0, 0, 0]);
  });

  it('counts only the start when no new computer is made', async () => {
    const journey = createJourney('nobody', 'ask');
    expect(await journey.start()).toMatchObject({ ok: true, result: { type: 'success' } });
    expect(journey.asks.size).toBe(0);
  });

  it.each([{ by: 'agent' as const, computers: 'untouched' as const, asks: 1 }, { by: 'agent' as const, computers: 'allowed' as const, asks: 0 },
    { by: 'ui' as const, computers: 'ask' as const, asks: 0 }])(
    'asks the same once for a Workflow that makes its computer first ($by, creating computers $computers)', async ({ by, computers, asks }) => {
      const workflow = 'workflow.run.start';
      const saved: ApprovalRequestV2[] = [];
      let made = 0;
      const executor = createActionExecutor({ approvalsCreate: async ({ request }) => {
        saved.push(ApprovalRequestV2Schema.parse(request));
        return { artifactId: 'ask-1' };
      }, actionAutomations: createEmptyActionAutomationPortV1('owner'), resolveAgentStartContext: async () => startContext,
      // The Workflow owner prepares this start; the machine host makes the computer.
      prepareHostReviewedChildren: async () => ({ children: [], newComputerRole: 'acquire-workflow-placement', executeAdmittedAction: async () => {
        made += 1;
        return { ok: true, result: null };
      } }) } as Partial<ActionExecutorDeps> as ActionExecutorDeps);
      const allowed = settings(computers);
      const result = await executor.execute(workflow, { runId: '018f0000-0000-7000-8000-000000000001',
        source: { kind: 'saved', definitionId: 'definition', revision: { headerVersion: 1, bodyVersion: 1 } } }, {
        surface: by, authority: by === 'ui' ? 'present_user' : 'account_automation', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'owner',
        actionRequestId: 'request', actionCaller: by === 'ui' ? { kind: 'host' } : { kind: 'session', sessionId: 'asking', starterDepth: 0, turnDepth: 0 },
        ...(by === 'ui' ? {} : { defaultSessionId: 'asking', defaultSessionMachineId: 'machine', callerPermissionMode: 'safe-yolo' }),
        externalActionTarget: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/work',
          sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset' } } },
        actionsSettings: { ...allowed, approvalWaivedSurfaces: { ...allowed.approvalWaivedSurfaces, [workflow]: ['agent'] } } });
      expect([saved.length, made], JSON.stringify(result)).toEqual([asks, 1 - asks]);
    });

  it.each(['untouched', 'ask'] as const)("never asks the person about their own press (creating computers %s)", async computers => {
    const journey = createJourney('home', computers, {}, true);
    const result = await journey.start();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
    expect([journey.made(), journey.asks.size]).toEqual([1, 0]);
  });
});
