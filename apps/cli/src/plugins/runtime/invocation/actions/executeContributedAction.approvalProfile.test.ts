import { createServer, type Server } from 'node:http';
import { afterEach, expect, it } from 'vitest';

import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD } from '@happier-dev/protocol/actions/clientDispatchV1';
import type { MessageActionReferenceV1 } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, READ_ONLY_APPROVAL_PROFILE_ID, getBuiltInApprovalProfileV1,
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
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { PLUGIN_MANIFEST as WORKBENCH_MANIFEST } from '@happier-dev/plugins-database-workbench/manifest';
import { describeApprovalRequestFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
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
  return buildWorkflowActionContext({
    runId: 'run',
    authorization: WorkflowAcceptedAuthorizationV1Schema.parse({
      principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
    }),
    origin: { kind: 'direct', actionPolicy: { authority: 'account_automation',
      approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, approvalProfileSource: 'trigger' } },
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

it.each([
  { name: 'a saved Ask', account: { approvalRequiredSurfaces: ['plugin', 'ui'] }, profile: null, surface: 'plugin', expectedCode: null },
  { name: 'a saved Off', account: { enabled: false }, profile: null, surface: 'plugin', expectedCode: null },
  { name: 'an Ask in the bound profile', account: null, profile: { approvalRequiredSurfaces: ['plugin', 'ui'] }, surface: 'plugin', expectedCode: null },
  { name: 'a profile of selected Actions that cannot list it', account: null, profile: 'unlisted', surface: 'plugin', expectedCode: null },
  { name: 'Read only still refuses its change', account: null, profile: 'readOnly', surface: 'plugin', expectedCode: 'plugin_action_unavailable' },
  { name: 'a saved Off still applies when it is started on its own', account: { enabled: false }, profile: null, surface: 'api', expectedCode: 'plugin_action_unavailable' },
] as const)('runs an internal step by what its Action was allowed, not by settings of its own: $name', async ({ account, profile, surface, expectedCode }) => {
  const identity = { pluginId: 'example.internal-step', localId: 'publish-native' };
  const actionId = formatQualifiedPluginActionId(identity);
  const settings = normalizeActionsSettingsV1({ v: 1, actions: account ? { [actionId]: account } : {} });
  const approvalProfile = profile === null ? undefined : { resolution: { status: 'available', requestedId: 'profile' },
    profile: profile === 'readOnly' ? getBuiltInApprovalProfileV1(READ_ONLY_APPROVAL_PROFILE_ID) : { id: 'profile', name: 'Publishing', ...(profile === 'unlisted' ? { unlistedDefault: 'off', actions: {} }
      : { actions: { [actionId]: { approvalRequiredSurfaces: [...profile.approvalRequiredSurfaces] } } }) } } satisfies BoundApprovalProfileV1;
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: {
    schemaVersion: 2, id: identity.pluginId, version: '1.0.0', displayName: 'Internal step fixture',
    engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
    contributes: { actions: [{ id: identity.localId, title: 'Publish', scopes: ['global'],
      surfaces: ['plugin'], execution: { target: 'daemon' }, dangerLevel: 'safe' }] },
  }, files: { 'daemon.mjs': `export function activate(api) {
    api.actions.register('publish-native', async () => ({ published: true }));
  }` } }], runtimeOptions: {
    scopedActionRuntime: { credentials: null, actionsSettingsProvider: { getActionsSettings: () => settings } },
    resolveCurrentMachineId: () => 'machine',
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }),
  } });
  try {
    const own = surface === 'api';
    const result = await executeContributedAction({ runtimeRegistry: fixture.registry,
      actionId: `${identity.pluginId}/${identity.localId}`, input: {}, actionsSettings: settings,
      context: { surface, originSurface: own ? 'api' : 'ui' },
      approvalContext: { surface: own ? 'api' : 'ui', authority: own ? 'account_automation' : 'present_user', actionCaller: { kind: 'host' },
        ...(approvalProfile ? { approvalProfileId: 'profile', approvalProfile } : {}) },
      ...(own ? {} : { presentUserIntent: 'confirmed' as const }) });
    expect(result).toMatchObject({ matched: true, result: expectedCode
      ? { ok: false, errorCode: expectedCode } : { ok: true, result: { published: true } } });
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

it('records each executed write admitted by a Session Allow under the contributed Action identity', async () => {
  const pluginId = 'example.allowed-history';
  const sessionId = 'requester-session';
  const settings = normalizeActionsSettingsV1(undefined);
  const common = { scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' },
    dangerLevel: 'writesRemote', confirmation: { title: 'Update value?' } } as const;
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: {
    schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Value tools',
    engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
    contributes: { actions: [
      { ...common, id: 'save', title: 'Save value', readOnly: { op: 'eq', path: 'mode', value: 'preview' } },
      { ...common, id: 'reset', title: 'Reset value' },
      { ...common, id: 'refuse', title: 'Refuse update' },
    ] },
  }, files: { 'daemon.mjs': `export function activate(api) {
    let value = 'original';
    api.actions.register('save', async input => ({ value: input.mode === 'preview' ? value : value = 'saved' }));
    api.actions.register('reset', async () => ({ value: value = 'reset' }));
    api.actions.register('refuse', async () => { throw new Error('Refused by fixture'); });
  }` } }], runtimeOptions: {
    scopedActionRuntime: { credentials: null, actionsSettingsProvider: { getActionsSettings: () => settings } },
    resolveCurrentMachineId: () => 'machine',
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }),
  } });
  try {
    const qualified = (localId: string) => formatQualifiedPluginActionId({ pluginId, localId });
    const consents = { sessionId, rows: ['save', 'reset', 'refuse'].map(localId => ({
      actionId: qualified(localId), audience: 'agent' as const, mode: 'allowed' as const,
    })) };
    const invokeContributedAction = createCommittedContributedActionInvoker({
      acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readActionsSettings: () => settings,
      readSessionApprovalConsents: async () => consents, invokeContributedAction,
    });
    const rows: unknown[] = [];
    const context: ActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      runtimeAccountId: 'requester', serverId: 'home', serverIdentityId: 'home', actionsSettings: settings,
      sessionApprovalConsents: consents,
      actionRequestAttributionV1: { requestRef: 'requester-turn', requester: { serverId: 'home', accountId: 'requester' },
        persona: { serverId: 'home', sessionId }, origin: null },
      sessionAllowedActionHistory: { sessionId, commit: async (_id, event) => { rows.push(event); } },
    };
    const direct = (localId: string, input = {}) => invokeContributedAction({ action: { pluginId, localId }, input, context });
    expect(await direct('save', { mode: 'preview' })).toMatchObject({ ok: true, result: { value: 'original' } });
    expect(rows).toEqual([]);
    expect(await direct('save', { mode: 'write' })).toMatchObject({ ok: true, result: { value: 'saved' }, allowedInSession: true });
    expect(await direct('refuse')).toMatchObject({ ok: false });
    expect(await executor.execute(ACTION_INVOKE_ACTION_ID_V1, { action: { pluginId, localId: 'reset' }, input: {} }, context))
      .toMatchObject({ ok: true, result: { value: 'reset' } });
    expect(rows).toMatchObject([
      { type: 'allowed-action', actionId: qualified('save'), title: 'Save value · Value tools', outcome: 'done' },
      { type: 'allowed-action', actionId: qualified('reset'), title: 'Reset value · Value tools', outcome: 'done' },
    ]);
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
          profile: { id: 'profile:blank', name: 'Blank', actions: {} } }], profileId),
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

type OpenApp = Readonly<{ id: string; label: string; focusedAt?: number }>;

/** A Session whose approval profile asks for this App Action. Only the App and the Artifact store are substituted. */
async function profileAskHarness(action: Readonly<{ pluginId: string; localId: string }>, respond: (input: unknown) => unknown,
  open: (executeClientAction: ReturnType<typeof createClientActionMachineRpcExecutor>) =>
    Promise<Pick<Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>, 'controller' | 'dispose'>>,
  readApps: () => readonly OpenApp[] = () => [{ id: 'app', label: 'Studio Mac' }]) {
  const delivered: unknown[] = [];
  const deliveredTo: string[] = [];
  const fixture = await open(createClientActionMachineRpcExecutor(() => ({
    callConnectedClientRpc: async (method, raw, options) => {
      // Home's own choice among the Apps that are open right now.
      const { selectRpcTarget } = await import('../../../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
      const selected = selectRpcTarget({ answeringClient: options.answeringClient, targets: readApps().map(app => ({ id: app.id,
        data: { rpcDeviceLabel: app.label, ...(app.focusedAt === undefined ? {} : { uiLastFocusedAt: app.focusedAt }) },
        timeout: () => ({ emitWithAck: async () => undefined }) })) });
      if (selected.type === 'ambiguous') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_AMBIGUOUS, answeringClients: selected.clients };
      if (selected.type !== 'target') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
      const answered = { answeringClientId: selected.target.id, ...(selected.clients ? { answeringClients: selected.clients } : {}) };
      if (method === BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD) return { ok: true, result: { v: 1, sessionId: null }, ...answered };
      const request = UiContributedActionExecuteRequestV1Schema.parse(raw);
      delivered.push({ action: request.action, input: request.input,
        ...(request.messageActionReference ? { messageActionReference: request.messageActionReference } : {}) });
      deliveredTo.push(selected.target.id);
      options.onIssued();
      return { ok: true, result: UiContributedActionExecuteResponseV1Schema.parse(respond(request.input)), ...answered };
    },
  })));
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
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readActionsSettings: () => normalizeActionsSettingsV1(undefined),
    readApprovalProfile: async profileId => bindApprovalProfileV1([{ id: 'profile:ask', profile: { id: 'profile:ask', name: 'Ask first',
      actions: { [formatQualifiedPluginActionId(action)]: { approvalRequiredSurfaces: ['agent'] } } } }], profileId),
    invokeContributedAction: createCommittedContributedActionInvoker({ daemonHoldsApprovalWaiter: true,
      acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
      requestCurrentIntent: createTargetActionCurrentIntentAdapter({ read, update,
        create: async request => { stored = request; return { artifactId: 'open-ask', request }; },
        subscribeChanges: () => { ready(); return { dispose() {} }; } }),
    }),
  });
  return {
    delivered, deliveredTo, readStored: () => stored,
    invoke: (input: unknown, clientId?: string, messageActionReference?: MessageActionReferenceV1) =>
      executor.execute(ACTION_INVOKE_ACTION_ID_V1, { action, input, ...(clientId ? { clientId } : {}),
        ...(messageActionReference ? { messageActionReference } : {}) }, {
        surface: 'agent', authority: 'account_automation', defaultSessionId: 'owner-session', approvalProfileId: 'profile:ask',
        actionCaller: { kind: 'session', sessionId: 'owner-session', starterDepth: 0, turnDepth: 0 },
        runtimeAccountId: 'owner', serverId: configuration.activeServerId, serverIdentityId: 'home', actionRequestId: 'open-request', signal: cancellation.signal,
        actionRequestAttributionV1: { requestRef: 'owner-turn', requester: { serverId: 'home', accountId: 'owner' },
          persona: { serverId: 'home', sessionId: 'owner-session' }, origin: null },
      }),
    untilAsked: (pending: Promise<unknown>) => Promise.race([asked, pending.then(result => { throw new Error(JSON.stringify(result)); })]),
    decide: async (decision: 'approve' | 'reject') => {
      const decided = await createActionExecutor({ ...createUnavailableActionTransportDeps(),
        targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }) })
        .execute('approval.request.decide', { artifactId: 'open-ask', decision },
          { surface: 'cli', authority: 'present_user', runtimeAccountId: 'owner' });
      expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
    },
    dispose: async () => { cancellation.abort(); await fixture.dispose(); },
  };
}

const machineOrigin = { resolveCurrentMachineId: () => 'machine',
  resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }) };

it.each([
  { decision: 'approve', scope: 'global', message: false }, { decision: 'approve', scope: 'session', message: false },
  { decision: 'reject', scope: 'global', message: false },
  { decision: 'refused unasked', scope: 'global', message: false, personOnly: true },
  { decision: 'approve', scope: 'session', message: true },
] as const)('asks the person when the Session profile asks for an App Action ($scope, Message: $message): $decision', async ({ decision, scope, message, ...declared }) => {
  const action = { pluginId: 'example.profile-open', localId: 'open' };
  const input = { page: 'tables', formSecret: 'secret-from-form-field', listedSecret: 'secret-from-listed-path',
    connection: { name: 'main', token: 'secret-from-nested-field' }, hosts: [{ name: 'a', key: 'secret-from-list-field' }] };
  const text = { type: 'string' };
  const h = await profileAskHarness(action, () => ({ ok: true, result: { opened: input.formSecret } }), executeClientAction =>
    createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: createPluginManifestV2Fixture({ id: action.pluginId,
      contributes: { actions: [{ id: action.localId, title: 'Open', readOnly: true, scopes: [scope], ...declared, surfaces: ['ui', 'agent'],
        placementBindings: message ? ['message.menu'] : [], dangerLevel: 'safe',
        inputSchema: { type: 'object', properties: { page: text, formSecret: text, listedSecret: text,
          connection: { type: 'object', properties: { name: text, token: text } },
          hosts: { type: 'array', items: { type: 'object', properties: { name: text, key: text } } } } },
        inputHints: { fields: [{ path: 'formSecret', title: 'Token', widget: 'secret' },
          { path: 'connection.token', title: 'Connection token', widget: 'secret' }] },
        secretInputPaths: ['listedSecret', 'hosts.[].key'],
        execution: { target: 'client', client: { artifactId: 'client', exportName: 'activate' }, platforms: ['web'] } }] } }),
      files: { 'daemon.mjs': 'export function activate() {}' } }], runtimeOptions: { executeClientAction, ...machineOrigin } }));
  try {
    const messageActionReference = message ? { v: 1 as const, sessionId: 'owner-session',
      messageId: 'target-message', observedRevision: 'displayed-revision' } : undefined;
    const pending = h.invoke(input, undefined, messageActionReference);
    if (decision === 'refused unasked') {
      expect(await pending).toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect({ stored: h.readStored(), delivered: h.delivered }).toEqual({ stored: undefined, delivered: [] });
      return;
    }
    await h.untilAsked(pending);
    expect(h.readStored()).toMatchObject({ status: 'open', approvalInputCustody: 'live_only', summary: 'Open',
      input: { page: 'tables', connection: { name: 'main' }, hosts: [{ name: 'a' }] },
      executionOriginV1: { caller: { kind: 'session', sessionId: 'owner-session' }, approvalProfileId: 'profile:ask' } });
    if (messageActionReference) {
      const asked = TargetActionApprovalRequestV1Schema.parse(h.readStored());
      expect(asked).toMatchObject({ messageActionReference });
      expect(describeApprovalRequestFields(asked).rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'value', path: 'messageActionReference.sessionId', value: 'owner-session' }),
        expect.objectContaining({ kind: 'value', path: 'messageActionReference.messageId', value: 'target-message' }),
      ]));
    }
    expect(JSON.stringify(h.readStored())).not.toContain('secret-from-');
    expect(h.delivered).toEqual([]);
    await h.decide(decision);
    if (decision === 'approve') {
      expect(await pending).toEqual({ ok: true, result: { opened: input.formSecret } });
      expect(h.delivered).toEqual([{ action, input, ...(messageActionReference ? { messageActionReference } : {}) }]);
      expect(h.readStored()).toMatchObject({ status: 'executed', execution: { ok: true },
        ...(messageActionReference ? { messageActionReference } : {}) });
      expect(JSON.stringify(h.readStored())).not.toContain('secret-from-');
    } else {
      expect(await pending).toMatchObject({ ok: false, errorCode: 'plugin_action_current_intent_rejected' });
      expect(h.delivered).toEqual([]);
    }
  } finally { await h.dispose(); }
});

it.each([
  { name: 'runs in the App chosen before asking, though the person approves on another', approveOn: 'phone' },
  { name: 'runs nothing when that App has gone, and names it', approveOn: 'phone', gone: true },
  { name: 'runs in the App the agent named', clientId: 'phone' },
  { name: 'asks nobody when it is unclear which App', unused: true, refusal: 'client_ambiguous' },
  { name: 'asks nobody when no App is open', closed: true, refusal: 'plugin_action_client_target_unavailable' },
])('$name', async scenario => {
  const action = { pluginId: WORKBENCH_MANIFEST.id, localId: 'ui/open' };
  let apps: readonly OpenApp[] = 'closed' in scenario ? [] : 'unused' in scenario
    ? [{ id: 'desktop', label: 'Studio Mac' }, { id: 'phone', label: 'Pixel 9' }]
    : [{ id: 'desktop', label: 'Studio Mac', focusedAt: 2 }, { id: 'phone', label: 'Pixel 9', focusedAt: 1 }];
  const h = await profileAskHarness(action, () => ({ ok: true, result: { status: 'opened', subPath: '' } }), executeClientAction =>
    createAdmittedPluginRuntimeFixture({ runtimeOptions: { contributes: createResolvedContributionRegistry(projectLoadedPluginContributes({ loadResult: {
      loadedPlugins: loadCurrentBundledPluginLocatorResult().loadedPlugins.filter(plugin => plugin.pluginId === action.pluginId), diagnosticsByPluginId: {},
    }, provenance: 'first_party' })), pluginIds: [action.pluginId], executeClientAction, ...machineOrigin } }), () => apps);
  try {
    const pending = h.invoke({}, scenario.clientId);
    if (scenario.refusal) {
      expect(await pending).toMatchObject({ ok: false, errorCode: scenario.refusal });
      expect({ stored: h.readStored(), deliveredTo: h.deliveredTo }).toEqual({ stored: undefined, deliveredTo: [] });
      return;
    }
    await h.untilAsked(pending);
    const chosen = scenario.clientId ? { id: 'phone', deviceLabel: 'Pixel 9' } : { id: 'desktop', deviceLabel: 'Studio Mac' };
    const asked = h.readStored();
    if (!asked) throw new Error('Missing approval');
    expect(asked.answeringApp).toEqual(chosen);
    expect(describeApprovalRequestFields(asked).rows).toContainEqual({ kind: 'value', path: 'answeringApp', title: 'App', value: chosen.deviceLabel });
    // Opening the phone to approve makes it the App used last.
    if (scenario.approveOn) apps = apps.map(app => app.id === scenario.approveOn ? { ...app, focusedAt: 3 } : app);
    // A reload gives an App a new address.
    if (scenario.gone) apps = apps.map(app => app.id === chosen.id ? { ...app, id: 'desktop-after-reload' } : app);
    await h.decide('approve');
    const result = await pending;
    if (scenario.gone) {
      expect(result).toMatchObject({ ok: false, errorCode: 'client_not_available', error: expect.stringContaining('Studio Mac') });
      expect(h.deliveredTo).toEqual([]);
      const execution = h.readStored()?.execution;
      expect(execution).toMatchObject({ ok: false, errorCode: 'client_not_available', effectAttempted: false });
      expect(execution?.error).toBe('client_not_available');
    } else {
      expect(result).toMatchObject({ ok: true });
      expect(h.deliveredTo).toEqual([chosen.id]);
    }
  } finally { await h.dispose(); }
});

it.each([
  { localId: 'ui/draft/read', input: { address: { mountId: 'mount' }, section: 'draft' }, shown: {},
    answer: { ok: true, result: { status: 'ready', sql: "select * from people where email = 'private-value'" } } },
  { localId: 'ui/navigate', input: { address: { mountId: 'mount' }, mode: 'data',
    filters: { kind: 'and', filters: [{ kind: 'comparison', column: 'email', operator: 'eq', value: { type: 'text', value: 'private-value' } }] } },
    shown: { filters: { filters: [{ column: 'email', operator: 'eq' }] } },
    answer: { ok: false, errorCode: 'database_navigation_failed', error: 'No row for private-value', data: { value: 'private-value' } } },
])('keeps row data and SQL out of the stored approval of $localId, and gives the Agent the full answer', async ({ localId, input, shown, answer }) => {
  const action = { pluginId: WORKBENCH_MANIFEST.id, localId };
  const h = await profileAskHarness(action, () => answer, executeClientAction => createAdmittedPluginRuntimeFixture({ runtimeOptions: {
    contributes: createResolvedContributionRegistry(projectLoadedPluginContributes({ loadResult: {
      loadedPlugins: loadCurrentBundledPluginLocatorResult().loadedPlugins.filter(plugin => plugin.pluginId === action.pluginId)
        .map(plugin => ({ ...plugin, manifest: normalizePluginManifestV2(WORKBENCH_MANIFEST) })), diagnosticsByPluginId: {},
    }, provenance: 'first_party' })), pluginIds: [action.pluginId], executeClientAction, ...machineOrigin } }));
  try {
    const pending = h.invoke(input);
    await h.untilAsked(pending);
    const asked = h.readStored();
    expect(asked).toMatchObject({ status: 'open', input: shown });
    if (!asked) throw new Error('Missing approval');
    const card = JSON.stringify(describeApprovalRequestFields(asked));
    if (localId === 'ui/navigate') expect(card).toContain('email');
    expect(card + JSON.stringify(asked)).not.toContain('private-value');
    await h.decide('approve');
    const result = await pending;
    expect(JSON.stringify(result)).toContain('private-value');
    expect(result).toMatchObject(answer.ok ? answer : { ok: false, errorCode: answer.errorCode, error: answer.error });
    expect(h.delivered).toEqual([{ action, input }]);
    expect(h.readStored()?.execution).toMatchObject(answer.ok ? { ok: true } : { ok: false, errorCode: answer.errorCode });
    expect(JSON.stringify(h.readStored())).not.toContain('private-value');
  } finally { await h.dispose(); }
});
