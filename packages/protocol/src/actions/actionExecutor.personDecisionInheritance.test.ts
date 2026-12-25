import { describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { createActionExecutor } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { computeActionInputApprovalDigestV1 } from './decisionAuthority.js';
import type { ActionExecuteResult } from './actionExecutionResult.js';
import type { ActionExecutorContext } from './executor/types.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { createHostReviewedChildPortV1, readHostReviewedParentV1, type HostReviewedParentV1 } from './executor/deploymentRoleChild.js';

const adminAccess = 'machines.setup.adminAccess.set';
const acquire = 'machines.managed.acquire';
const childInput = (mode: 'preauthorized' | 'none' = 'preauthorized') => ({ serverId: 'home', machineId: 'guest', expectedMetadataVersion: 0,
  expectedAdminAccess: { version: 1, mode: 'none' }, adminAccess: { version: 1, mode }, comparison: 'field' }) as const;
const creation = (enrollmentIdentity: unknown = { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
  role: 'server', adminAccessAtCreation: 'preauthorized' }) => ({ enrollmentIdentity,
  selection: { kind: 'one-off', homeId: 'home', controller: { machineId: 'controller', installationId: 'installation' },
    launch: { provider: { pluginId: 'machine.example', localId: 'vm' }, schemaVersion: 1, name: 'Work VM', choices: {} },
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
/** The person set creating Machines, changing administrator access and deciding requests to Allowed for Agents. */
const allowed = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
  [acquire]: ['agent', 'mcp'], [adminAccess]: ['agent'], 'approval.request.decide': ['agent'] } });
const agent: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
  serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'owner', actionRequestId: 'create-request', defaultSessionId: 'worker',
  defaultSessionMachineId: 'controller', externalActionTarget: { kind: 'machine', machineId: 'controller' }, actionsSettings: allowed };
/** Another Session of the person, which they let decide requests. */
const manager: ActionExecutorContext = { ...agent, defaultSessionId: 'manager', actionRequestId: 'decide-request',
  actionCaller: { kind: 'session', sessionId: 'manager', starterDepth: 0, turnDepth: 0 } };
const person: ActionExecutorContext = { ...agent, surface: 'ui', authority: 'present_user' };

/** The new computer admits the step anew from the reviewed parent that travelled to it, without the approval itself. */
const onGuest: ActionExecutorContext = { ...agent, defaultSessionMachineId: 'guest', externalActionTarget: { kind: 'machine', machineId: 'guest' } };

const answerToAnotherRequest = (input: unknown) => ({ actionId: acquire, accountId: 'owner', serverId: 'home', requestId: 'other-request',
  target: { kind: 'machine' as const, machineId: 'controller' }, inputDigest: computeActionInputApprovalDigestV1(acquire, input) });

/** Approval storage, the controller and the administrator writer are the process boundaries; every decision stays real. */
function createJourney(child: ReturnType<typeof childInput> | null = childInput()) {
  const asks = new Map<string, ApprovalRequestV2>();
  const written: unknown[] = [];
  const steps: ActionExecuteResult[] = [];
  let created = 0;
  let travelled: HostReviewedParentV1 | null = null;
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
    managedMachineAction: async ({ context }) => {
      created += 1;
      travelled = readHostReviewedParentV1(context);
      if (child && travelled) steps.push(await createHostReviewedChildPortV1({ ...travelled, context: onGuest, reviewAdmitted: true,
        plan: { children: [{ action: adminAccess, role: adminAccess }] },
        policies: [{ action: adminAccess, role: adminAccess, surface: 'agent' }],
        execute: (input, childContext, actionId) => executor.execute(actionId, input, childContext),
      }).invoke({ action: adminAccess, role: adminAccess, input: child }));
      return { managedId: 'managed' };
    },
    machineAdminAccessAction: async ({ input }) => {
      written.push(input);
      return { status: 'applied', policy: { version: 1, mode: 'preauthorized' }, metadataVersion: 1 };
    },
  });
  return { executor, asks, written, steps, created: () => created,
    decide: (context: ActionExecutorContext) => executor.execute('approval.request.decide', { artifactId: 'ask-1', decision: 'approve' }, context) };
}

describe('a person\'s decision on an Action that changes permissions in one of its steps', () => {
  it('asks the person once for a creation with administrator access, even when creating Machines is Allowed', async () => {
    const journey = createJourney();
    expect(await journey.executor.execute(acquire, creation(), agent))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'ask-1' } });
    expect(journey.asks.get('ask-1')).toMatchObject({ actionId: acquire, deciderRequirement: 'person' });
    expect(journey.created()).toBe(0);
    // The other Agent may decide ordinary requests, but not this one.
    expect(await journey.decide(manager)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(journey.created()).toBe(0);
    const decided = await journey.decide(person);
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(journey.steps).toMatchObject([{ ok: true, result: { status: 'applied' } }]);
    expect(journey.written).toEqual([childInput()]);
    expect(journey.asks.size).toBe(1);
  });

  it('puts the same requirement on a request an Agent files itself', async () => {
    const journey = createJourney();
    expect(await journey.executor.execute('approval.request.create', { actionId: acquire, actionArgs: creation(),
      summary: 'Create a computer', createdBy: { surface: 'session_agent' } }, agent)).toMatchObject({ ok: true });
    expect(journey.asks.get('ask-1')).toMatchObject({ actionId: acquire, deciderRequirement: 'person' });
  });

  it('does not ask again when the person decided a request from before this requirement', async () => {
    const journey = createJourney();
    await journey.executor.execute(acquire, creation(), agent);
    const { deciderRequirement: _requirement, ...earlier } = journey.asks.get('ask-1')!;
    journey.asks.set('ask-1', ApprovalRequestV2Schema.parse(earlier));
    await journey.decide(person);
    expect(journey.written).toEqual([childInput()]);
    expect(journey.asks.size).toBe(1);
  });

  it.each([{ decided: 'an Agent', by: manager, asks: 2 }, { decided: 'the person', by: person, asks: 1 }])(
    'lets the step of a creation from a preset ask only when no person said yes ($decided decided)', async ({ by, asks }) => {
      const journey = createJourney();
      const askFirst = { ...agent, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'approval.request.decide': ['agent'] } }) };
      const fromPreset = { selection: { kind: 'preset', homeId: 'home', id: 'preset', revision: 1 },
        presetContentOverride: { content: { t: 'plain', v: { enrollmentIdentity: creation().enrollmentIdentity } } } };
      expect(await journey.executor.execute(acquire, fromPreset, askFirst)).toMatchObject({ ok: true, result: { artifactId: 'ask-1' } });
      const decided = await journey.decide({ ...by, actionsSettings: askFirst.actionsSettings });
      expect(journey.created(), JSON.stringify(decided)).toBe(1);
      expect(journey.asks.size).toBe(asks);
      expect(journey.written).toHaveLength(asks === 1 ? 1 : 0);
    });

  it('gives another person who asks the Agent nothing to approve on a computer of the owner', async () => {
    const journey = createJourney();
    expect(await journey.executor.execute(acquire, creation(), { ...agent, defaultSessionId: 'shared',
      actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 }, actionRequestAttributionV1: { requestRef: 'request',
        requester: { serverId: 'home', accountId: 'guest-person' }, persona: { serverId: 'home', sessionId: 'shared' }, origin: null } }))
      .toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(journey.asks.size).toBe(0);
    expect(journey.created()).toBe(0);
  });

  it.each([{ kind: 'existingUser', role: 'adopted' }, { ...creation().enrollmentIdentity as object, adminAccessAtCreation: 'none' }])(
    'keeps Allowed without a question for a creation that gives no administrator access (%o)', async identity => {
      const journey = createJourney(null);
      expect(await journey.executor.execute(acquire, creation(identity), agent)).toMatchObject({ ok: true, result: { managedId: 'managed' } });
      expect(journey.asks.size).toBe(0);
    });

  it('still asks when the person set the separation of Agents to Ask', async () => {
    const journey = createJourney(null);
    await journey.executor.execute(acquire, creation({ ...creation().enrollmentIdentity as object, adminAccessAtCreation: 'none' }),
      { ...agent, actionsSettings: ActionsSettingsV1Schema.parse({ ...allowed, actions: { 'machines.agentIsolation.set': { approvalRequiredSurfaces: ['agent'] } } }) });
    expect(journey.asks.size).toBe(1);
    expect(journey.created()).toBe(0);
  });

  it.each([
    { caller: 'an Agent', context: agent, asks: { ok: true, result: { kind: 'approval_request_created' } } },
    { caller: 'an API token', context: { ...agent, surface: 'api' as const, externalActionCredential: {
      accountId: 'owner', principalId: 'token', credentialId: 'token', grant: API_TOKEN_FULL_GRANT_V1 } },
    // It must ask too; only the signed origin that such an Ask is saved with is missing here.
    asks: { ok: false, errorCode: 'approval_origin_unavailable' } },
  ])('asks and makes no computer when $caller brings the person\'s answer to another request', async ({ context, asks }) => {
    const journey = createJourney(null);
    const input = creation({ ...creation().enrollmentIdentity as object, adminAccessAtCreation: 'none' });
    const result = await journey.executor.execute(acquire, input, { ...context, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
      presentUserConfirmation: answerToAnotherRequest(input) });
    expect(result, JSON.stringify(result)).toMatchObject(asks);
    expect(journey.created()).toBe(0);
  });

  it.each([{ access: 'none', created: 1 }, { access: 'preauthorized', created: 0 }])(
    'lets the person\'s own press create, and asks first when it gives administrator access ($access)', async ({ access, created }) => {
      const journey = createJourney(null);
      const input = creation({ ...creation().enrollmentIdentity as object, adminAccessAtCreation: access });
      const result = await journey.executor.execute(acquire, input, { ...person,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }), presentUserConfirmation: answerToAnotherRequest(input) });
      expect(journey.created(), JSON.stringify(result)).toBe(created);
      if (!created) expect(result).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    });

  it('keeps the step\'s own rule when it starts on its own', async () => {
    const journey = createJourney();
    expect(await journey.executor.execute(adminAccess, childInput(), onGuest))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(journey.asks.get('ask-1')).toMatchObject({ actionId: adminAccess, deciderRequirement: 'person' });
    expect(journey.written).toEqual([]);
  });

  it.each([{ waived: true, asks: 0 }, { waived: false, asks: 1 }])(
    'lets external MCP follow the person\'s own MCP row of the step (Allowed=$waived)', async ({ waived, asks }) => {
      const journey = createJourney(null);
      await journey.executor.execute(acquire, creation(), { ...agent, surface: 'mcp', actionsSettings: ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { [acquire]: ['mcp'], ...(waived ? { [adminAccess]: ['mcp'] } : {}) } }) });
      expect(journey.asks.size).toBe(asks);
      expect(journey.created()).toBe(waived ? 1 : 0);
    });
});
