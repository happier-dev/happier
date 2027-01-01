import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { ExternalActionExecutionAuthorizationV1Schema, normalizePluginAccountCollectionContractV1, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import type { PluginAccountCollectionContributionV1 } from '@happier-dev/protocol/plugins/data/collectionContributionV1';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/protocol/plugins/data/collectionQueryWireV1';
import type { RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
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
import { hasRequestPluginCollectionApproval, readApprovedAskResult, readRequestPluginData, requesterActionContext, retainRequestPluginCollectionQuery } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createAccountPluginDataStorageHost } from '@/plugins/runtime/context/accountPluginDataStorage';
import { createPluginInvocationServicesFactory } from '@/plugins/runtime/invocation/services/factory';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { withTempDir } from '@/testkit/fs/tempDir';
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
function memberRequest(requestId: string, pluginData: RequestPluginDataV1[] = [], accountId = 'member') {
  return Object.assign(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `root-${requestId}`, binding: {
    accountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home',
    machineId: 'machine', installationId: 'installation', actionId: 'action.invoke', requestId, target: { kind: 'machine', machineId: 'machine' },
    accountEncryptionMode: 'e2ee', admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43) } }),
  { requesterAccountProjection: { [requesterActionContext]: { savedSecretOperationContext: {}, retain: () => async () => {},
    invocation: { requesterPolicy: { pluginData } } } } as never });
}

it("takes the App's finished answer only for an Ask from the answering Account and Home", () => {
  const decider = memberRequest('answer-finished', [{ pluginId: 'acme.design', kv: [], result: { saved: true } }]);
  const origin = { accountId: decider.binding.accountId, serverIdentityId: decider.binding.serverIdentityId };
  expect(readApprovedAskResult(origin, decider, 'acme.design')).toEqual({ saved: true });
  expect(readApprovedAskResult(origin, decider, 'acme.other')).toBeUndefined();
  expect(readApprovedAskResult({ ...origin, accountId: 'owner' }, decider, 'acme.design')).toBeUndefined();
  expect(readApprovedAskResult({ ...origin, serverIdentityId: 'other-home' }, decider, 'acme.design')).toBeUndefined();
});

it('waits for the Collection continuation only for an Ask from the answering Account and Home', () => {
  const decider = memberRequest('answer-with-collection', [{ pluginId: 'acme.guest-issues', kv: [], queries: ['issues'] }]);
  const release = retainRequestPluginCollectionQuery(decider, async () => ({ rows: [] }));
  const origin = { accountId: decider.binding.accountId, serverIdentityId: decider.binding.serverIdentityId };
  try {
    expect(hasRequestPluginCollectionApproval(decider, origin)).toBe(true);
    expect(hasRequestPluginCollectionApproval(decider, { ...origin, accountId: 'other-account' })).toBe(false);
    expect(hasRequestPluginCollectionApproval(decider, { ...origin, serverIdentityId: 'other-home' })).toBe(false);
  } finally {
    release();
  }
});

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

// An own computer can miss one key too, for example of a Design that was shared a moment ago. No yes brings it there.
it.each((['artifact_encryption_material_unavailable', 'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE'] as const).flatMap(code => [
  { code, accountKeyMissing: true, asks: 'asks' }, { code, accountKeyMissing: undefined, asks: 'refuses' }] as const))(
  "$asks for a read that stops with $code (sign-in without its key: $accountKeyMissing)", async ({ code, accountKeyMissing, asks }) => {
  const pluginId = 'acme.saved-design';
  const created: TargetActionApprovalRequestV1[] = [];
  const runtime = createExternalActionRuntime('global', pluginId, undefined, undefined, () => ({ serverId: 'home', machineId: 'machine' }),
    undefined, undefined, 'safe', undefined, {
      localId: 'read', surfaces: ['agent'], readOnly: true, inputSchema: { type: 'object', additionalProperties: true },
      run: async () => { throw new PluginError({ code, message: code }); },
      requestDataAction: { id: 'request-data', title: 'Read it in the App', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe',
        execution: { target: 'account', invokingUi: true, account: { artifactId: 'account', exportName: 'activate' }, requestDataFor: { actions: ['read'] } } },
    });
  const context = { surface: 'agent', runtimeAccountId: 'member', serverId: 'home', serverIdentityId: 'home', authority: 'account_automation',
    actionCaller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 } } satisfies ActionExecutorContext;
  const attempt = await executeContributedAction({ runtimeRegistry: runtime, actionId: `${pluginId}/read`, input: {}, context, approvalContext: context,
    ...(accountKeyMissing ? { accountKeyMissing } : {}),
    requestCurrentIntent: createTargetActionCurrentIntentAdapter({ read: async () => created[0] ?? null,
      create: async request => { created.push(request); return { artifactId: 'design-question', request }; } }) });
  expect(attempt, JSON.stringify(attempt)).toMatchObject({ matched: true,
    result: asks === 'asks' ? { ok: true, deferredApprovalArtifactId: 'design-question' } : { ok: false, errorCode: code } });
  expect(created).toMatchObject(asks === 'asks' ? [{ status: 'open', askedForSavedData: true }] : []);
});

it("reads the encrypted guest's Collection when their App answers their Agent's Ask", async () => {
  await withTempDir('guest-collection-ask-', async scratch => {
    const pluginId = 'acme.guest-issues';
    const artifactId = 'guest-issues-ask';
    const accountId = 'member';
    const operationId = 'guest-issues-scan';
    const definition = {
      id: 'issues', schemaVersion: 1, rowIdField: 'id', identityFields: [],
      schema: { type: 'object', properties: { id: { type: 'string', maxLength: 64 } }, required: ['id'], additionalProperties: false },
      serverReadable: ['id'], indexes: [], uiQueries: [], relations: [], migrations: [],
    } satisfies PluginAccountCollectionContributionV1;
    const guestIssue = { id: 'guest-issue' };
    const installedIssue = { id: 'owner-issue' };
    const guestHome = 'https://guest.example.test';
    const guestToken = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.guest`;
    const guestAccount = createInvocationSavedSecretOperationContextV1({
      credentials: { token: guestToken, encryption: null }, snapshot: null, serverHttpBaseUrl: guestHome,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'owner' }, isCurrent: async () => true,
    });
    const readInstalledCredentials = vi.fn(async () => ({ token: 'installed', encryption: null }));
    const installedPage = {
      rows: [{ rowId: installedIssue.id, revision: 1, value: installedIssue }],
      changeCursor: 1,
    };
    const readInstalledCollection = vi.fn(async () => ({ status: 200, data: installedPage }));
    const accountStorage = createAccountPluginDataStorageHost({
      contracts: [normalizePluginAccountCollectionContractV1({ pluginId, contribution: definition })],
      readCredentials: readInstalledCredentials,
      resolveAccountScopeKey: () => 'installed-scope',
      http: { get: readInstalledCollection, post: readInstalledCollection },
    });
    const currentness = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(url).toBe(guestHome + '/v1/account/encryption/currentness');
      expect(config?.headers?.Authorization).toBe(`Bearer ${guestToken}`);
      return { status: 200, data: {
        mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'available' },
      } };
    });
    const homeVerify = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe(guestHome + bindExternalActionExecutionAuthorizationVerifyHttpPathV1('approval.request.decide'));
      expect(body).toMatchObject({ v: 1, binding: { accountId, actionId: 'approval.request.decide' } });
      return { status: 200, data: { ok: true } };
    });
    const createServices = createPluginInvocationServicesFactory({
      loggerSink: { write: () => {} }, storagePaths: resolvePluginStorePaths({ happyHomeDir: scratch }), accountStorage,
    });
    let handlerError: unknown;
    const runtime = createExternalActionRuntime('global', pluginId, undefined, undefined,
      () => ({ serverId: 'home', machineId: 'machine' }), undefined, {
        createServices: (seed, binding) => createServices({ ...seed, requesterAccount: guestAccount }, binding),
        resolveHostBinding: createTargetActionHostBindingResolver(),
      }, 'safe', undefined, {
        surfaces: ['agent'], approvalInputCustody: 'live_only',
        inputSchema: { type: 'object', properties: { ask: { type: 'boolean' } }, required: ['ask'], additionalProperties: false },
        operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
        run: async (_input, context) => {
          try {
            const page = await context.services.storage.account!.collection(definition).query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' });
            return { rows: page.rows.map(row => row.value) };
          } catch (error) {
            handlerError = error;
            throw error;
          }
        },
      });
    const host = createHostActionOperationRuntime({
      machineId: 'machine', serverId: 'home', resolveAccountId: async () => accountId, generateOperationId: () => operationId,
    });
    let stored: TargetActionApprovalRequestV1 | null = null;
    const claimReached = Promise.withResolvers<void>();
    const allowClaim = Promise.withResolvers<void>();
    const read = async () => stored && structuredClone(stored);
    const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
      if (request.status === 'executing') {
        claimReached.resolve();
        await allowClaim.promise;
      }
      if (!stored) throw new Error('Expected the guest Ask');
      const transition = admitTargetActionApprovalTransition(stored, request);
      if (transition.ok) stored = request;
      return transition;
    };
    const context = {
      surface: 'agent', runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home',
      authority: 'account_automation',
      actionCaller: { kind: 'session', sessionId: 'guest-session', starterDepth: 0, turnDepth: 0 },
    } satisfies ActionExecutorContext;
    try {
      const result = await executeContributedAction({
        runtimeRegistry: runtime, actionId: `${pluginId}/inspect`, input: { ask: true },
        context: { ...context, approvalInputCustody: 'live_only', observePluginExecution: host.observePluginExecution },
        approvalContext: context, daemonHoldsApprovalWaiter: true,
        actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
          [`${pluginId}/actions/inspect`]: { approvalRequiredSurfaces: ['agent'] },
        } }),
        requestCurrentIntent: createTargetActionCurrentIntentAdapter({ read, update,
          create: async (request, onReady) => {
            stored = request;
            const created = { artifactId, request };
            onReady?.(created);
            return created;
          } }),
      });
      expect(result).toMatchObject({ matched: true, result: { ok: true, result: { status: 'accepted' } } });
      await expect.poll(read).toMatchObject({
        status: 'open', executionOriginV1: { accountId, serverIdentityId: 'home', caller: { kind: 'session' } },
      });
      expect(await read()).not.toHaveProperty('askedForSavedData');
      const answer = (authorization: ReturnType<typeof memberRequest>) => {
        const decisionDeps = {
          // The Home only opens the guest's approval Artifact for the guest.
          read: () => authorization.binding.accountId === accountId ? read() : Promise.resolve(null),
          update,
          hasDecisionCollectionContinuation: hasRequestPluginCollectionApproval,
        };
        return createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          targetActionApprovalReplay: createTargetActionApprovalDecision(decisionDeps),
        }).execute('approval.request.decide', { artifactId, decision: 'approve' },
          { surface: 'ui', authority: 'present_user', runtimeAccountId: authorization.binding.accountId, serverIdentityId: 'home',
            externalActionExecutionAuthorization: authorization });
      };
      const owner = memberRequest('owner-app', [], 'owner');
      expect(await answer(owner)).toMatchObject({ ok: false });
      expect(await read()).toMatchObject({ status: 'open' });
      const isCurrent = async () => true;
      const guestApp = memberRequest('guest-app', [{ pluginId, kv: [], queries: [definition.id] }]);
      const binding = { ...guestApp.binding, actionId: 'approval.request.decide' as const };
      const appRoot = { v: guestApp.v, token: guestApp.token, binding };
      const guest = retainVerifiedExternalActionRequester({ isCurrent, authorization: Object.defineProperties(appRoot, {
        requesterAccountProjection: { value: {
          accountId, serverId: 'home', accountEncryptionMode: 'e2ee', isCurrent,
          [requesterActionContext]: {
            authorization: appRoot, savedSecretOperationContext: guestAccount,
            invocation: { requesterPolicy: { pluginData: [{ pluginId, kv: [], queries: [definition.id] }] } },
          },
        } },
        requesterHttpProjection: { value: {
          accountId, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: guestHome,
          accountEncryptionMode: 'e2ee', isCurrent, createRequestHeaders: async () => null,
        } },
      }) });
      const receivingExecutor = createCliActionExecutor({
        token: guestToken, credentials: { token: guestToken, encryption: null, credentialProvenance: 'stored_session' },
        sessionId: 'guest-session', mode: 'plain', ctx: null,
        serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: guestHome,
        runtimeActionMachineId: binding.machineId,
        externalActionMachineInstallationId: 'installation',
        externalActionMachineRequestPrivateKey: nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(5)).secretKey,
        pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
        targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update,
          hasDecisionCollectionContinuation: hasRequestPluginCollectionApproval }),
      });
      const release = retainRequestPluginCollectionQuery(guest, async () => ({
        rows: [{ rowId: guestIssue.id, revision: 1, value: guestIssue }], changeCursor: 1,
      }));
      // The App's request owns the port. It closes when the decision RPC returns.
      const decision = receivingExecutor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        actionRequestId: binding.requestId, runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home',
        defaultSessionMachineId: binding.machineId, externalActionTarget: binding.target,
        verifyMachineAdmissionCurrent: isCurrent, externalActionExecutionAuthorization: guest,
      }).finally(release);
      await Promise.race([claimReached.promise, decision]);
      allowClaim.resolve();
      const answerResult = await decision;
      expect(homeVerify).toHaveBeenCalled();
      expect(answerResult, JSON.stringify(answerResult)).toMatchObject({ ok: true });
      const terminal = await host.runner.waitForTerminal({ accountId, machineId: 'machine' }, operationId);
      expect(terminal, handlerError instanceof Error ? handlerError.stack : JSON.stringify(terminal?.error)).toMatchObject({ state: 'succeeded' });
      expect(await read()).toMatchObject({ status: 'executed', execution: { ok: true, result: { rows: [guestIssue] } } });
      expect(readInstalledCredentials).not.toHaveBeenCalled();
      expect(readInstalledCollection).not.toHaveBeenCalled();
    } finally {
      allowClaim.resolve();
      host.runner.cancel({ accountId, machineId: 'machine' }, operationId);
      currentness.mockRestore();
      homeVerify.mockRestore();
    }
  });
});
