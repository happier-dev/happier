import { afterEach, expect, it } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import type { RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalProfileV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import { DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1, databaseActionLocalIdV1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { withMachineLocalDatabaseAgentLevelV1, type DatabaseMachineLocalAgentAccessV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { readRequestPluginData, requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { executeContributedAction } from './executeContributedAction';

afterEach(() => getSharedBlockingApprovalCoordinator().dispose());

it('retains the person-only decision on a deferred Agent access change', async () => {
  const localId = databaseActionLocalIdV1(DATABASE_ACCESS_SET_ACTION_ID_V1);
  let stored: TargetActionApprovalRequestV1 | null = null;
  const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
    read: async () => stored,
    create: async (request) => {
      stored = request;
      return { artifactId: 'access-change', request };
    },
  });
  const runtime = createExternalActionRuntime('global', DATABASE_PLUGIN_ID_V1, () => {
    throw new Error('Access cannot change before the person decides');
  }, undefined, () => ({ serverId: 'home', machineId: 'machine' }), undefined, undefined, 'writesRemote', undefined, { localId, surfaces: ['agent'] });
  const context = {
    surface: 'agent',
    authority: 'account_automation',
    runtimeAccountId: 'owner',
    serverId: 'home',
    actionCaller: { kind: 'session', sessionId: 'originating-agent', starterDepth: 0, turnDepth: 0 },
  } satisfies ActionExecutorContext;
  const result = await executeContributedAction({
    runtimeRegistry: runtime,
    actionId: `${DATABASE_PLUGIN_ID_V1}/${localId}`,
    input: { target: { kind: 'connection', ownerAccountId: 'owner', connectionId: 'connection' }, agentAccess: 'readWriteNoApproval' },
    context,
    approvalContext: context,
    requestCurrentIntent,
    actionsSettings: normalizeActionsSettingsV1({
      v: 1, actions: { [DATABASE_ACCESS_SET_ACTION_ID_V1]: { approvalWaivedSurfaces: ['agent'] } },
    }),
  });
  expect(result).toMatchObject({ matched: true, result: { ok: true, deferredApprovalArtifactId: 'access-change' } });
  expect(stored).toMatchObject({ status: 'open', qualifiedActionId: DATABASE_ACCESS_SET_ACTION_ID_V1, deciderRequirement: 'person' });
});

// F10 (Plugin platform ruling B, 2026-11-20): a live-only Ask keeps its operands in
// the daemon-held waiter. The Agent gets the operation receipt at admission, the
// operation waits for the person's decision, and it settles exactly once.
it.each([
  { decision: 'approve', state: 'succeeded', effects: 1 },
  { decision: 'reject', state: 'failed', effects: 0 },
] as const)(
  'returns the Agent receipt before a live-only Ask is decided, then settles once: $decision',
  async ({ decision, state, effects: expectedEffects }) => {
    let effects = 0;
    let stored: TargetActionApprovalRequestV1 | null = null;
    let waiterReady!: () => void;
    const waiting = new Promise<void>((resolve) => {
      waiterReady = resolve;
    });
    const artifactId = `held-ask-${decision}`;
    const operationId = `held-operation-${decision}`;
    const scope = { accountId: 'account', machineId: 'machine' };
    const read = async () => stored && structuredClone(stored);
    const update = async ({
      request,
    }: {
      request: TargetActionApprovalRequestV1;
    }) => {
      if (!stored) throw new Error('Missing approval Artifact');
      const admitted = admitTargetActionApprovalTransition(stored, request);
      if (admitted.ok) stored = request;
      return admitted;
    };
    // Only Artifact persistence and its change feed are substituted.
    const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
      read,
      update,
      create: async (request) => {
        stored = request;
        return { artifactId, request };
      },
      subscribeChanges: () => {
        waiterReady();
        return { dispose() {} };
      },
    });
    const runtime = createExternalActionRuntime(
      'global',
      'acme.held-operation',
      () => {
        effects++;
      },
      undefined,
      undefined,
      undefined,
      undefined,
      'writesRemote',
      undefined,
      {
        surfaces: ['agent'],
        operation: {
          version: 1,
          visibility: 'activity',
          progress: 'indeterminate',
          presentation: { onStart: 'activity' },
        },
      },
    );
    const host = createHostActionOperationRuntime({
      machineId: 'machine',
      serverId: 'home',
      resolveAccountId: async () => 'account',
      generateOperationId: () => operationId,
    });
    const approvalContext = {
      surface: 'agent',
      runtimeAccountId: 'account',
      serverId: 'home',
      authority: 'account_automation',
      actionCaller: {
        kind: 'session',
        sessionId: 'originating-agent',
        starterDepth: 0,
        turnDepth: 0,
      },
    } satisfies ActionExecutorContext;
    const context = {
      ...approvalContext,
      approvalInputCustody: 'live_only' as const,
      observePluginExecution: host.observePluginExecution,
    };
    let admission:
      | Awaited<ReturnType<typeof executeContributedAction>>
      | undefined;
    const pending = executeContributedAction({
      runtimeRegistry: runtime,
      actionId: 'acme.held-operation/inspect',
      input: {},
      context,
      approvalContext,
      requestCurrentIntent,
      daemonHoldsApprovalWaiter: true,
      actionsSettings: normalizeActionsSettingsV1({
        v: 1,
        actions: {
          'acme.held-operation/actions/inspect': {
            approvalRequiredSurfaces: ['agent'],
          },
        },
      }),
    }).then((result) => {
      admission = result;
      return result;
    });
    await waiting;
    // The Agent is not held for the person's decision.
    await expect
      .poll(() => admission, { timeout: 2_000 })
      .toMatchObject({
        matched: true,
        result: {
          ok: true,
          result: {
            status: 'accepted',
            operationId,
            machineId: 'machine',
          },
        },
      });
    expect(effects).toBe(0);
    expect(host.store.get(scope, operationId)).toMatchObject({
      progress: {
        phase: 'waiting_for_approval',
        approval: { kind: 'approval_request_created', artifactId },
      },
    });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      targetActionApprovalReplay: createTargetActionApprovalDecision({
        read,
        update,
      }),
    });
    expect(
      await executor.execute(
        'approval.request.decide',
        { artifactId, decision },
        {
          surface: 'cli',
          authority: 'present_user',
          runtimeAccountId: 'person',
        },
      ),
    ).toMatchObject({ ok: true });
    const terminal = await host.runner.waitForTerminal(scope, operationId);
    expect(terminal).toMatchObject({ state });
    if (state === 'failed')
      expect(terminal).toMatchObject({
        error: { errorCode: 'plugin_action_current_intent_rejected' },
      });
    expect(effects).toBe(expectedEffects);
    await pending;
  },
);

// Another person's computer can open neither the saved connection nor its access level. Both need the person's App.
const closed = { ok: false as const, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable' };
const savedConnection: RequestPluginDataV1 = { pluginId: 'acme.saved-connection', kv: [{ key: 'connection', entry: { version: 1, value: 'shop' } }] };
/** A request of the encrypted member, as the computer's owner receives it. */
function memberRequest(requestId: string, pluginData: RequestPluginDataV1[] = []) {
  return Object.assign(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `root-${requestId}`, binding: {
    accountId: 'member', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home',
    machineId: 'machine', installationId: 'installation', actionId: 'action.invoke', requestId, target: { kind: 'machine', machineId: 'machine' },
    accountEncryptionMode: 'e2ee', admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43) } }),
  { requesterAccountProjection: { [requesterActionContext]: { savedSecretOperationContext: {}, retain: () => async () => {},
    invocation: { requesterPolicy: { pluginData } } } } as never });
}

const allowsSql = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [`${savedConnection.pluginId}/actions/run`]: ['agent'] } });

async function guestAgentRunsSql(mode: 'read' | 'write', level: DatabaseMachineLocalAgentAccessV1 | typeof closed = closed,
  { actionsSettings = normalizeActionsSettingsV1({ v: 1 }), session }: Readonly<{
    actionsSettings?: ReturnType<typeof normalizeActionsSettingsV1>;
    session?: Pick<ActionExecutorContext, 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived' | 'approvalProfile'>;
  }> = {}) {
  const pluginId = savedConnection.pluginId;
  const scope = { accountId: 'member', machineId: 'machine' };
  const authorization = memberRequest('agent-call');
  const ran: unknown[] = [];
  let stored: TargetActionApprovalRequestV1 | null = null;
  const read = async () => stored && structuredClone(stored);
  const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
    const admitted = admitTargetActionApprovalTransition(stored!, request);
    if (admitted.ok) stored = request;
    return admitted;
  };
  const readScope = withMachineLocalDatabaseAgentLevelV1(async () => { throw new Error('A connection has no Environment'); }, async () => level);
  const runtime = createExternalActionRuntime('global', pluginId, undefined, undefined, () => ({ serverId: 'home', machineId: 'machine' }),
    undefined, undefined, 'writesRemote', undefined, {
      localId: 'run', surfaces: ['agent'], approvalScope: 'environment', approvalInputCustody: 'live_only',
      inputSchema: { type: 'object', properties: { mode: { type: 'string' }, target: { type: 'object' } }, additionalProperties: true },
      confirmationWhen: { presentUserUi: false, default: { op: 'eq', path: 'mode', value: 'write' } },
      operation: { version: 1, visibility: 'activity', progress: 'indeterminate', cancellation: 'supported', presentation: { onStart: 'activity' } },
      run: async () => {
        const sent = readRequestPluginData(authorization).find(data => data.pluginId === pluginId);
        if (!sent) throw new PluginError({ code: closed.errorCode, message: closed.error });
        ran.push(sent.kv[0]?.entry);
        return null;
      },
      resolveEnvironmentApprovalScope: args => readScope({ ...args, actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1 }),
      requestDataAction: { id: 'request-data', title: 'Open saved data', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe',
        execution: { target: 'account', invokingUi: true, account: { artifactId: 'account', exportName: 'activate' }, requestDataFor: { actions: ['run'] } } },
    });
  const host = createHostActionOperationRuntime({ machineId: 'machine', serverId: 'home', resolveAccountId: async () => 'member',
    generateOperationId: () => 'sql' });
  const context = { surface: 'agent', runtimeAccountId: 'member', serverId: 'home', serverIdentityId: 'home', authority: 'account_automation',
    actionCaller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 },
    externalActionExecutionAuthorization: authorization, ...session } satisfies ActionExecutorContext;
  const result = await executeContributedAction({ runtimeRegistry: runtime, actionId: `${pluginId}/run`,
    input: { mode, target: { kind: 'connection', ownerAccountId: 'member', connectionId: 'connection' } },
    context: { ...context, observePluginExecution: host.observePluginExecution }, approvalContext: context, daemonHoldsApprovalWaiter: true,
    actionsSettings,
    requestCurrentIntent: createTargetActionCurrentIntentAdapter({ read, update,
      create: async request => { stored = request; return { artifactId: 'sql-question', request }; } }) });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }) });
  return { result, ran, readQuestion: () => stored,
    waitForQuestion: () => expect.poll(() => getSharedBlockingApprovalCoordinator().getLiveWaiterCount('sql-question'), { timeout: 5_000 }).toBe(1),
    decide: (device: string, pluginData: RequestPluginDataV1[], answer: object = { decision: 'approve' }) => executor.execute('approval.request.decide',
      { artifactId: 'sql-question', ...answer }, { surface: 'ui', authority: 'present_user', runtimeAccountId: 'member', serverIdentityId: 'home',
        externalActionExecutionAuthorization: memberRequest(device, pluginData) }),
    stop: () => host.runner.cancel(scope, 'sql'), ended: () => host.runner.waitForTerminal(scope, 'sql') };
}

it.each(['read', 'write'] as const)("runs a guest Agent's %s SQL once, with what the person's App sends with the yes", async mode => {
  const call = await guestAgentRunsSql(mode);
  expect(call.result, JSON.stringify(call.result)).toMatchObject({ matched: true, result: { ok: true, result: { status: 'accepted' } } });
  await call.waitForQuestion();
  expect(call.readQuestion()).toMatchObject({ status: 'open', askedForSavedData: true });
  // Nothing they saved allows this change, so only the person answers it.
  if (mode === 'write') expect(await call.decide('open-app', [savedConnection], { decision: 'approve', bySettings: true }))
    .toMatchObject({ ok: false, errorCode: 'present_user_required' });
  expect(call.ran).toEqual([]);
  expect(await call.decide('phone', [savedConnection])).toMatchObject({ ok: true });
  expect(await call.ended()).toMatchObject({ state: 'succeeded' });
  await call.decide('laptop', [savedConnection]);
  expect(call.ran).toEqual([{ version: 1, value: 'shop' }]);
});

it("lets the person's open App answer a write by their settings when they allow it, and waits while the App is closed", async () => {
  const call = await guestAgentRunsSql('write', closed, { actionsSettings: allowsSql });
  await call.waitForQuestion();
  // The level is unread here. Only the App can tell "No approval" from "asks first", so the question doesn't claim either.
  expect(call.readQuestion()).toMatchObject({ status: 'open', askedForSavedData: true });
  expect(call.readQuestion()).not.toHaveProperty('targetAsksEveryTime');
  expect(call.ran).toEqual([]);
  expect(await call.decide('open-app', [savedConnection], { decision: 'approve', bySettings: true })).toMatchObject({ ok: true });
  expect(await call.ended()).toMatchObject({ state: 'succeeded' });
  expect(call.ran).toEqual([{ version: 1, value: 'shop' }]);
  expect(call.readQuestion()?.decision).toMatchObject({ kind: 'approve', decidedVia: 'settings' });
});

const teamAsk = { id: 'team', name: 'Team', actions: { [`${savedConnection.pluginId}/actions/run`]: { approvalRequiredSurfaces: ['agent' as const] } } };
it.each([
  { rule: 'their own Ask', options: { actionsSettings: normalizeActionsSettingsV1({ v: 1,
    actions: { [`${savedConnection.pluginId}/actions/run`]: { approvalRequiredSurfaces: ['agent'] } } }) } },
  { rule: "their Team's Ask", options: { actionsSettings: allowsSql, session: { approvalProfileId: 'team', approvalProfileTeamOrGroupDerived: true,
    approvalProfile: { profile: ApprovalProfileV1Schema.parse(teamAsk), resolution: { status: 'available' as const, requestedId: 'team' } } } } },
])('leaves a write to the person for $rule, also when the level is unread', async ({ options }) => {
  const call = await guestAgentRunsSql('write', closed, options);
  await call.waitForQuestion();
  expect(await call.decide('open-app', [savedConnection], { decision: 'approve', bySettings: true }))
    .toMatchObject({ ok: false, errorCode: 'present_user_required' });
  expect(call.readQuestion()).toMatchObject({ status: 'open' });
  expect(call.ran).toEqual([]);
});

it.each([
  { answer: 'a no', act: (call: Awaited<ReturnType<typeof guestAgentRunsSql>>) => call.decide('phone', [], { decision: 'reject' }),
    ends: { state: 'failed', error: { errorCode: 'plugin_action_current_intent_rejected' } } },
  { answer: 'Stop, then a late yes', act: async (call: Awaited<ReturnType<typeof guestAgentRunsSql>>) => {
    call.stop();
    await expect.poll(() => call.readQuestion()?.status).toBe('canceled');
    expect(await call.decide('phone', [savedConnection])).toMatchObject({ ok: false, errorCode: 'approval_not_open' });
  }, ends: { state: 'failed' } },
  { answer: 'a yes without the saved data', act: (call: Awaited<ReturnType<typeof guestAgentRunsSql>>) => call.decide('phone', []),
    ends: { state: 'failed', error: { errorCode: closed.errorCode } } },
])("runs none of a guest Agent's SQL after $answer", async ({ act, ends }) => {
  const call = await guestAgentRunsSql('write');
  await call.waitForQuestion();
  await act(call);
  expect(await call.ended()).toMatchObject(ends);
  expect(call.ran).toEqual([]);
});

it.each([
  { rule: 'a level that is known and Off', level: { agentAccess: 'none' as const, access: { canRead: false, canWrite: false, reason: 'database_agent_access_none' as const } },
    errorCode: 'database_agent_access_none' },
  { rule: 'another failure to read the level', level: { ...closed, errorCode: 'database_target_unavailable', error: 'database_target_unavailable' }, errorCode: 'database_target_unavailable' },
])('refuses a write without a question for $rule', async ({ level, errorCode }) => {
  const call = await guestAgentRunsSql('write', level as Parameters<typeof guestAgentRunsSql>[1]);
  expect(call.result).toMatchObject({ matched: true, result: { ok: false, errorCode } });
  expect(call.readQuestion()).toBeNull();
  expect(call.ran).toEqual([]);
});
