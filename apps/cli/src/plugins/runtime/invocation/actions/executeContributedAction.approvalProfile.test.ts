import { createServer, type Server } from 'node:http';
import { afterEach, expect, it } from 'vitest';

import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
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
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createClientActionMachineRpcExecutor } from './clientActionMachineRpc';
import { createCommittedContributedActionInvoker } from './createCommittedContributedActionDeps';
import { executeContributedAction } from './executeContributedAction';

let provider: Server | undefined;
afterEach(async () => {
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
