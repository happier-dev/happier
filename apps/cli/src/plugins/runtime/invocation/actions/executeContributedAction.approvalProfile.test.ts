import { createServer, type Server } from 'node:http';
import { afterEach, expect, it } from 'vitest';

import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, resolveDefaultSessionApprovalProfileIdForSource,
  type BoundApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { UiContributedActionExecuteRequestV1Schema, UiContributedActionExecuteResponseV1Schema } from '@happier-dev/protocol/plugins/actions/clientInvocationV1';
import { createPluginActionInvocation, pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createPluginAccountBundledSelectionV1, resolvePluginAccountExecutionSelectionV1 } from '@happier-dev/protocol/plugins/availability';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { WorkflowAcceptedAuthorizationV1Schema } from '@happier-dev/protocol/workflows';
import { configuration } from '@/configuration';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createClientActionMachineRpcExecutor } from './clientActionMachineRpc';
import { createCommittedContributedActionInvoker } from './createCommittedContributedActionDeps';
import { executeContributedAction } from './executeContributedAction';

let provider: Server | undefined;
afterEach(async () => {
  getSharedBlockingApprovalCoordinator().dispose();
  await new Promise<void>((resolve, reject) => provider ? provider.close(error => error ? reject(error) : resolve()) : resolve());
  provider = undefined;
});

function outsideWorkflowActionContext(): ActionExecutorContext {
  const profileId = resolveDefaultSessionApprovalProfileIdForSource({ sourceKind: 'webhook' });
  if (typeof profileId !== 'string') {
    throw new Error('Expected the webhook admission default');
  }
  return buildWorkflowActionContext({
    runId: 'run',
    authorization: WorkflowAcceptedAuthorizationV1Schema.parse({
      principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
    }),
    origin: { kind: 'direct', newSessionApprovalProfileId: profileId },
  });
}

it.each([
  { name: 'Off refuses agent invocation', mode: 'off', ownAsk: false, derived: false,
    expectedCode: 'plugin_action_unavailable' },
  { name: 'Ask on plugin callers asks for the person’s own press', mode: 'ask', ownAsk: false, derived: false,
    expectedCode: 'action_interactive_review_required' },
  { name: 'a picked Allow replaces the Account Ask', mode: 'allow', ownAsk: true, derived: false,
    expectedCode: null },
  { name: 'a Team-derived Allow retains the Account Ask', mode: 'allow', ownAsk: true, derived: true,
    expectedCode: 'action_interactive_review_required' },
] as const)('uses the bound profile: $name', async ({ mode, ownAsk, derived, expectedCode }) => {
  let effects = 0;
  // The provider HTTP endpoint is the only external effect. Plugin admission,
  // physical module loading, target preparation and approval policy stay real.
  provider = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/deploy') { response.writeHead(404).end(); return; }
    effects += 1;
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"deployed":true}');
  });
  await new Promise<void>(resolve => provider!.listen(0, '127.0.0.1', resolve));
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('Provider did not bind');
  const identity = { pluginId: 'example.profile-deploy', localId: 'deploy' };
  const actionId = formatQualifiedPluginActionId(identity);
  const account = ownAsk ? setActionApprovalOverride({ settings: normalizeActionsSettingsV1(undefined),
    actionId, surface: 'plugin', approvalRequired: true }) : normalizeActionsSettingsV1(undefined);
  const approvalProfile: BoundApprovalProfileV1 = { resolution: { status: 'available', requestedId: 'profile' },
    profile: { id: 'profile', name: 'Deployment approvals', actions: { [actionId]: {
      ...(mode === 'off' ? { disabledSurfaces: ['agent'] } : {}),
      approvalRequiredSurfaces: mode === 'ask' ? ['plugin'] : [],
    } }, ...(mode === 'allow' ? { approvalWaivedSurfaces: { [actionId]: ['plugin'] } } : {}) } };
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: {
    schemaVersion: 2, id: identity.pluginId, version: '1.0.0', displayName: 'Profile deployment fixture',
    engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
    contributes: { actions: [{ id: identity.localId, title: 'Deploy', scopes: ['global'],
      surfaces: ['ui', 'agent', 'plugin'], placementBindings: [], execution: { target: 'daemon' }, dangerLevel: 'safe' }] },
  }, files: { 'daemon.mjs': `export function activate(api) {
    api.actions.register('deploy', async () => {
      const response = await fetch('http://127.0.0.1:${address.port}/deploy', { method: 'POST' });
      if (!response.ok) throw new Error('provider_failed');
      return await response.json();
    });
  }` } }], runtimeOptions: {
    scopedActionRuntime: { credentials: null, actionsSettingsProvider: { getActionsSettings: () => account } },
    resolveCurrentMachineId: () => 'machine',
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }),
  } });
  try {
    const approvalContext = { surface: mode === 'off' ? 'agent' as const : 'ui' as const,
      authority: mode === 'off' ? 'account_automation' as const : 'present_user' as const,
      actionCaller: { kind: 'host' as const }, approvalProfileId: 'profile', approvalProfile,
      approvalProfileTeamOrGroupDerived: derived };
    const result = await executeContributedAction({ runtimeRegistry: fixture.registry,
      actionId: `${identity.pluginId}/${identity.localId}`, input: {}, actionsSettings: account,
      context: { surface: mode === 'off' ? 'agent' : 'plugin', originSurface: 'ui' }, approvalContext,
      ...(mode === 'off' ? {} : { presentUserIntent: 'confirmed' as const }) });
    if (expectedCode) expect(result).toMatchObject({ matched: true, result: { ok: false, errorCode: expectedCode } });
    else expect(result).toMatchObject({ matched: true, result: { ok: true, result: { deployed: true } } });
    expect(effects).toBe(expectedCode ? 0 : 1);
  } finally { await fixture.dispose(); }
});

it('lets the resolved declaration distinguish a plugin read from a write in an outside-event Run', async () => {
  const pluginId = 'example.workflow-effects';
  const settings = normalizeActionsSettingsV1(undefined);
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: {
    schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Workflow effects fixture',
    engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
    contributes: { actions: [{ id: 'read', title: 'Read value', readOnly: true, scopes: ['global'],
      surfaces: ['agent'], execution: { target: 'daemon' }, dangerLevel: 'safe' },
    { id: 'write', title: 'Write value', scopes: ['global'], surfaces: ['agent'],
      execution: { target: 'daemon' }, dangerLevel: 'safe' }] },
  }, files: { 'daemon.mjs': `export function activate(api) {
    let value = 'original';
    api.actions.register('read', async () => ({ value }));
    api.actions.register('write', async () => ({ value: value = 'changed' }));
  }` } }], runtimeOptions: {
    scopedActionRuntime: { credentials: null, actionsSettingsProvider: { getActionsSettings: () => settings } },
    resolveCurrentMachineId: () => 'machine',
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }),
  } });
  try {
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readActionsSettings: () => settings,
      invokeContributedAction: createCommittedContributedActionInvoker({
        acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
      }),
    });
    const context: ActionExecutorContext = { ...outsideWorkflowActionContext(),
      runtimeAccountId: 'reviewer', serverId: 'home', serverIdentityId: 'home',
      interactivePresentation: 'unavailable' };
    const invoke = (localId: string, actionRequestId: string) => executor.execute(ACTION_INVOKE_ACTION_ID_V1,
      { action: { pluginId, localId }, input: {} }, { ...context, actionRequestId });
    expect(await invoke('read', 'first-read')).toEqual({ ok: true, result: { value: 'original' } });
    expect(await invoke('write', 'write')).toMatchObject({ ok: false, errorCode: 'plugin_action_current_intent_unavailable' });
    expect(await invoke('read', 'second-read')).toEqual({ ok: true, result: { value: 'original' } });
  } finally { await fixture.dispose(); }
});

it.each([
  { profileSource: 'outside Workflow default', accountOverride: false },
  { profileSource: 'explicit Session profile', accountOverride: false },
  { profileSource: 'explicit Session profile with an Account declaration', accountOverride: true },
  { profileSource: 'Blank Session profile', accountOverride: false },
])('classifies app-hosted reads and writes before dispatch under the $profileSource', async ({ profileSource, accountOverride }) => {
    const pluginId = 'example.client-workflow-effects';
    const settings = normalizeActionsSettingsV1(undefined);
    const blankProfile = profileSource === 'Blank Session profile';
    const execution = { target: 'client', client: { artifactId: 'client', exportName: 'activate' }, platforms: ['web'] };
    const read = { id: 'read', title: 'Read value', readOnly: true, scopes: ['global'], surfaces: ['agent'], execution, dangerLevel: 'safe' };
    const write = { id: 'write', title: 'Write value', scopes: ['global'], surfaces: ['agent'], execution, dangerLevel: 'safe' };
    const conditionalRead = { ...write, id: 'read-conditionally',
      readOnly: { op: 'eq', path: 'mode', value: 'preview' } } as const;
    const confirmWrite = PluginActionContributionV2Schema.parse({ ...write, id: 'confirm-write',
      dangerLevel: 'writesLocal', confirmation: { title: 'Change value?' } });
    const conditionalConfirmation = PluginActionContributionV2Schema.parse({ ...confirmWrite, id: 'confirm-conditionally',
      confirmationWhen: { op: 'eq', path: 'mode', value: 'preview' } });
    const sessionAskWrite = { ...write, id: 'session-ask-write' };
    const machineManifest = createPluginManifestV2Fixture({ id: pluginId,
      contributes: { actions: [read, accountOverride ? { ...write, readOnly: true } : write, conditionalRead, confirmWrite,
        conditionalConfirmation, sessionAskWrite] },
    });
    const accountSelection = accountOverride ? resolvePluginAccountExecutionSelectionV1({ pluginId, intentRead: null,
      bundled: createPluginAccountBundledSelectionV1({ packageName: '@happier-dev/client-workflow-effects-fixture',
        manifest: normalizePluginManifestV2({ ...machineManifest, version: '2.0.0', contributes: { actions: [read, write, conditionalRead, confirmWrite] } }),
      }),
    }) : undefined;
    if (accountSelection && accountSelection.kind !== 'available') throw new Error('Expected available Account declaration');
    let value = 'original';
    let appConfirmations = 0;
    const appInvocation = createPluginActionInvocation({ pluginId, localId: conditionalRead.id,
      declaration: conditionalRead, occurrenceSignal: new AbortController().signal, isCurrent: () => true,
      inputParser: () => ({ success: true, data: { mode: 'write' } }),
    });
    const appConditionalConfirmation = createPluginActionInvocation({ pluginId, localId: conditionalConfirmation.id,
      declaration: conditionalConfirmation, occurrenceSignal: new AbortController().signal, isCurrent: () => true,
      inputParser: () => ({ success: true, data: { mode: 'write' } }),
    });
    const executeClientAction = createClientActionMachineRpcExecutor(() => ({
      ...(accountSelection ? { resolveAccountPluginExecutionSelection: async () => accountSelection } : {}),
      // The answering app is across the Machine socket. Validate the real
      // transport payload and record the effect an eligible app can perform.
      callConnectedClientRpc: async (_method, raw, options) => {
        const request = UiContributedActionExecuteRequestV1Schema.parse(raw);
        if (accountSelection) expect(request.expectedContributorOccurrenceId).toBe(accountSelection.custodyId);
        options.onIssued();
        if (request.action.localId === confirmWrite.id) {
          expect(pluginActionRequiresPresentUserIntent(confirmWrite, 'agent', request.input, 'account_automation')).toBe(true);
          appConfirmations += 1;
          return { ok: true, result: UiContributedActionExecuteResponseV1Schema.parse({
            ok: false, errorCode: 'plugin_action_current_intent_denied', error: 'The person declined',
            actionHandlerInvocation: 'notStarted',
          }) };
        }
        if (request.action.localId === 'write' || request.action.localId === sessionAskWrite.id) value = 'changed';
        if (request.action.localId === conditionalConfirmation.id) {
          const prepared = appConditionalConfirmation.prepare(request.input);
          if (prepared.kind !== 'ready') throw new Error('Expected the App to accept and normalize the input');
          expect(pluginActionRequiresPresentUserIntent(conditionalConfirmation, 'agent', prepared.input, 'account_automation')).toBe(false);
          value = 'changed';
        }
        if (request.action.localId === conditionalRead.id) {
          const prepared = appInvocation.prepare(request.input);
          if (prepared.kind !== 'ready') throw new Error('Expected the App to accept and normalize the input');
          if (!prepared.isReadOnly) value = 'changed';
        }
        return { ok: true, result: UiContributedActionExecuteResponseV1Schema.parse({ ok: true, result: { value } }) };
      },
    }));
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      plugins: [{ manifest: machineManifest, files: { 'daemon.mjs': 'export function activate() {}' } }],
      runtimeOptions: { executeClientAction },
    });
    try {
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readActionsSettings: () => settings,
        readSessionApprovalConsents: async ({ actionCaller }) => actionCaller?.kind === 'session' ? {
          sessionId: actionCaller.sessionId, rows: [{ actionId: formatQualifiedPluginActionId({ pluginId, localId: sessionAskWrite.id }),
            audience: 'agent', mode: 'ask_first' }],
        } : null,
        readApprovalProfile: async profileId => bindApprovalProfileV1([{ id: 'profile:blank',
          profile: { id: 'profile:blank', name: 'Blank', actions: {} }, access: 'owner',
          revision: { headerVersion: 1, bodyVersion: 1 } }], profileId),
        invokeContributedAction: createCommittedContributedActionInvoker({
          acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
        }),
      });
      const ordinaryContext: ActionExecutorContext = {
        surface: 'agent', authority: 'account_automation', defaultSessionId: 'reviewer-session',
        actionCaller: { kind: 'session', sessionId: 'reviewer-session', starterDepth: 0, turnDepth: 0 },
        runtimeAccountId: 'reviewer', serverId: 'home', serverIdentityId: 'home',
        actionRequestAttributionV1: { requestRef: 'reviewer-turn', requester: { serverId: 'home', accountId: 'reviewer' },
          persona: { serverId: 'home', sessionId: 'reviewer-session' }, origin: null },
      };
      const restrictedContext = profileSource === 'outside Workflow default'
        ? { ...ordinaryContext, ...outsideWorkflowActionContext() }
        : { ...ordinaryContext, approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID };
      const invoke = (localId: string, context: ActionExecutorContext, actionRequestId: string, input = {}) =>
        executor.execute(ACTION_INVOKE_ACTION_ID_V1, { action: { pluginId, localId }, input }, { ...context, actionRequestId });

      if (blankProfile) {
        const result = await invoke(confirmWrite.id, { ...ordinaryContext, approvalProfileId: 'profile:blank' }, 'blank-confirmation');
        expect({ result, value, appConfirmations }).toMatchObject({
          result: { ok: false, errorCode: 'plugin_action_current_intent_denied' }, value: 'original', appConfirmations: 1,
        });
        return;
      }
      expect(await invoke('write', ordinaryContext, 'ordinary-write')).toEqual({ ok: true, result: { value: 'changed' } });
      value = 'original';
      expect(await invoke('read', restrictedContext, 'restricted-read')).toEqual({ ok: true, result: { value: 'original' } });
      const write = await invoke('write', restrictedContext, 'restricted-write');
      expect({ write, value }).toMatchObject({
        write: { ok: false, errorCode: 'plugin_action_current_intent_unavailable', effectAttempted: false },
        value: 'original',
      });
      const apparentRead = await invoke(conditionalRead.id, restrictedContext, 'restricted-conditional-read', { mode: 'preview' });
      expect({ apparentRead, value }).toMatchObject({
        apparentRead: { ok: false, errorCode: 'plugin_action_current_intent_unavailable', effectAttempted: false },
        value: 'original',
      });
      if (profileSource === 'explicit Session profile') {
        const conditional = await invoke(conditionalConfirmation.id, restrictedContext, 'restricted-conditional-confirmation', { mode: 'preview' });
        expect.soft({ conditional, value }).toMatchObject({
          conditional: { ok: false, errorCode: 'plugin_action_current_intent_unavailable', effectAttempted: false }, value: 'original',
        });
        value = 'original';
        const sessionAsk = await invoke(sessionAskWrite.id, restrictedContext, 'restricted-with-session-ask');
        expect.soft({ sessionAsk, value }).toMatchObject({
          sessionAsk: { ok: false, errorCode: 'plugin_action_current_intent_unavailable', effectAttempted: false }, value: 'original',
        });
      }
    } finally { await fixture.dispose(); }
  },
);

it.each(['approve', 'reject'] as const)('asks the person when the Session profile asks for an App Action, then honours %s', async decision => {
  const action = { pluginId: 'example.profile-open', localId: 'open' };
  const settings = normalizeActionsSettingsV1(undefined);
  const delivered: unknown[] = [];
  const input = { page: 'tables', formSecret: 'secret-from-form-field', listedSecret: 'secret-from-listed-path' };
  // The answering App is across the Machine socket; its Account settings do not ask for this Action.
  const executeClientAction = createClientActionMachineRpcExecutor(() => ({
    callConnectedClientRpc: async (_method, raw, options) => {
      const request = UiContributedActionExecuteRequestV1Schema.parse(raw);
      delivered.push({ action: request.action, input: request.input });
      options.onIssued();
      return { ok: true, result: UiContributedActionExecuteResponseV1Schema.parse({ ok: true, result: { opened: input.formSecret } }) };
    },
  }));
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: createPluginManifestV2Fixture({ id: action.pluginId,
    contributes: { actions: [{ id: action.localId, title: 'Open', readOnly: true, scopes: ['global'], surfaces: ['ui', 'agent'], placementBindings: [], dangerLevel: 'safe',
      inputSchema: { type: 'object', properties: { page: { type: 'string' }, formSecret: { type: 'string' }, listedSecret: { type: 'string' } } },
      inputHints: { fields: [{ path: 'formSecret', title: 'Token', widget: 'secret' }] }, secretInputPaths: ['listedSecret'],
      execution: { target: 'client', client: { artifactId: 'client', exportName: 'activate' }, platforms: ['web'] } }] } }),
    files: { 'daemon.mjs': 'export function activate() {}' } }],
    runtimeOptions: { executeClientAction, resolveCurrentMachineId: () => 'machine',
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }) } });
  // Only the Artifact store is substituted. The waiter, the decision and the claim are the real owners.
  let stored: TargetActionApprovalRequestV1 | undefined;
  let ready!: () => void;
  const asked = new Promise<void>(resolve => { ready = resolve; });
  const read = async () => stored ?? null;
  const cancellation = new AbortController();
  const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
    if (!stored) throw new Error('Missing approval Artifact');
    const transition = admitTargetActionApprovalTransition(stored, request);
    if (transition.ok) stored = TargetActionApprovalRequestV1Schema.parse(request);
    return transition;
  };
  try {
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readActionsSettings: () => settings,
      readApprovalProfile: async profileId => bindApprovalProfileV1([{ id: 'profile:ask', profile: { id: 'profile:ask', name: 'Ask first',
        actions: { [formatQualifiedPluginActionId(action)]: { approvalRequiredSurfaces: ['agent'] } } }, access: 'owner',
        revision: { headerVersion: 1, bodyVersion: 1 } }], profileId),
      invokeContributedAction: createCommittedContributedActionInvoker({ daemonHoldsApprovalWaiter: true,
        acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
        requestCurrentIntent: createTargetActionCurrentIntentAdapter({ read, update,
          create: async request => { stored = request; return { artifactId: 'open-ask', request }; },
          subscribeChanges: () => { ready(); return { dispose() {} }; } }),
      }),
    });
    const pending = executor.execute(ACTION_INVOKE_ACTION_ID_V1, { action, input }, {
      surface: 'agent', authority: 'account_automation', defaultSessionId: 'owner-session', approvalProfileId: 'profile:ask',
      actionCaller: { kind: 'session', sessionId: 'owner-session', starterDepth: 0, turnDepth: 0 },
      runtimeAccountId: 'owner', serverId: configuration.activeServerId, serverIdentityId: 'home', actionRequestId: 'open-request', signal: cancellation.signal,
      actionRequestAttributionV1: { requestRef: 'owner-turn', requester: { serverId: 'home', accountId: 'owner' },
        persona: { serverId: 'home', sessionId: 'owner-session' }, origin: null },
    });
    await Promise.race([asked, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
    expect(stored).toMatchObject({ status: 'open', approvalInputCustody: 'live_only', summary: 'Open',
      executionOriginV1: { caller: { kind: 'session', sessionId: 'owner-session' }, approvalProfileId: 'profile:ask' } });
    expect(stored).toMatchObject({ input: { page: 'tables' } });
    expect(JSON.stringify(stored)).not.toContain('secret-from-');
    expect(delivered).toEqual([]);
    const decided = await createActionExecutor({ ...createUnavailableActionTransportDeps(),
      targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }) })
      .execute('approval.request.decide', { artifactId: 'open-ask', decision },
        { surface: 'cli', authority: 'present_user', runtimeAccountId: 'owner' });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
    if (decision === 'approve') {
      expect(await pending).toEqual({ ok: true, result: { opened: input.formSecret } });
      expect(delivered).toEqual([{ action, input }]);
      expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
      expect(JSON.stringify(stored)).not.toContain('secret-from-');
    } else {
      expect(await pending).toMatchObject({ ok: false, errorCode: 'plugin_action_current_intent_rejected' });
      expect(delivered).toEqual([]);
    }
  } finally { cancellation.abort(); await fixture.dispose(); }
});
