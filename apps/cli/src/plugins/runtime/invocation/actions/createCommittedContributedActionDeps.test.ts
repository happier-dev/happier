import { accountSettingsParse } from '@happier-dev/protocol';
import { afterEach, expect, it, vi } from 'vitest';
import { definePlugin, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { prepareApprovalRequest } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { readContributedActionReviewV1 } from '@happier-dev/protocol/actions/contributedActionReviewV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import type { ActionSettlementV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { automationSubjectKeyV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { admitPluginContributionGraph } from '@/plugins/projection/registry/normalize/admission';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import axios from '@/api/client/credentialAxios';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { createPluginInvocationActionsService } from '../services/actions';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createDaemonPluginActionExecutor } from '@/session/actions/createDaemonPluginActionExecutor';
import { createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createCommittedContributedActionInvoker, createCommittedContributedActionSchemaReader,
  createRegistryInputTypeDeps, listRuntimeContributedActionDefinitions } from './createCommittedContributedActionDeps';

// Login storage is an external persistence boundary. Admission, activation,
// invocation, published error projection and public Action normalization stay real.
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => null }));
afterEach(() => vi.unstubAllEnvs());

it('carries an admitted Automation Workflow through the committed plugin bridge', async () => {
  const authored = definePlugin({ id: 'example.scheduled-publication', version: '1.0.0',
    entrypoints: { daemon: './daemon.mjs' },
    actions: { publish: {
      title: 'Publish scheduled draft', dangerLevel: 'safe', readOnly: true, scopes: ['global'], surfaces: ['agent'],
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: (_input: unknown, context: PluginInvocationContext) => {
        if (context.caller?.kind !== 'automationRun' || context.caller.automationId !== 'automation-1') {
          throw new PluginError({ code: 'scheduled_automation_required' });
        }
        return { automationId: context.caller.automationId, cause: context.caller.cause };
      },
    } },
  });
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
    plugins: [{ manifest: authored.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
      instantiateCommittedModule: () => ({ activate: authored.activate }) }],
  });
  const invoke = createCommittedContributedActionInvoker({
    acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
  });
  const run = { runId: 'workflow-run', authorization: {
    admittedPermissionCeiling: 'default', principal: { kind: 'host' },
  } } as const;
  const cause = AutomationRunCauseSchema.parse({
    kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule', triggerRevision: 1,
    occurredAt: 2000, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 2000 },
  });
  const target = { action: { pluginId: authored.manifest.id, localId: 'publish' }, input: {} };
  try {
    await expect(invoke({ ...target, context: { surface: 'agent' } })).resolves.toMatchObject({
      ok: false, errorCode: 'scheduled_automation_required',
    });
    await expect(invoke({ ...target, context: buildWorkflowActionContext({
      ...run, source: { kind: 'inline' }, automationCause: cause,
    }) })).resolves.toMatchObject({ ok: false, errorCode: 'scheduled_automation_required' });
    await expect(invoke({ ...target, context: buildWorkflowActionContext({
      ...run, source: { kind: 'automation', automationId: 'automation-1' }, automationCause: cause,
    }) })).resolves.toMatchObject({ ok: true, result: { automationId: 'automation-1', cause } });
  } finally { await fixture.dispose(); }
});

it.each([false, true])('keeps input-sensitive plugin effects discoverable and settles only mutation inputs (Session bound: %s)', async sessionBound => {
  vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
  const common = { title: 'Catalog effect fixture', dangerLevel: 'safe', scopes: ['global'],
    surfaces: ['cli'], inputSchema: { type: 'object', properties: { mode: { type: 'string' } },
      additionalProperties: false }, run: (input: JsonValue): JsonValue => {
        if (input && typeof input === 'object' && 'mode' in input && typeof input.mode === 'string') {
          return { mode: input.mode };
        }
        return {};
      } } as const;
  const authored = definePlugin({ id: 'example.committed-effect-catalog', version: '1.0.0',
    entrypoints: { daemon: './daemon.mjs' }, actions: {
      conditional: { ...common, readOnly: { op: 'eq', path: 'mode', value: 'preview' } },
      read: { ...common, readOnly: true },
      effect: { ...common, readOnly: false },
      scoped: { ...common, readOnly: true, approvalScope: 'environment' },
      health: { ...common, readOnly: false, approvalScope: 'healthCheck', inputSchema: {
        type: 'object', properties: { sourceInstanceId: { type: 'string' }, checkId: { type: 'string' },
          webhookEndpointId: { type: 'string' } }, required: ['sourceInstanceId', 'checkId'], additionalProperties: false,
      } },
      undeclared: common,
      recursive: { ...common, readOnly: false, surfaces: ['cli', 'plugin'],
        run: async (input: unknown, context: PluginInvocationContext) => {
          if (input && typeof input === 'object' && 'mode' in input && input.mode === 'outer') {
            return context.services.actions.execute({ pluginId: 'example.committed-effect-catalog', localId: 'recursive' }, { mode: 'inner' });
          }
          return { mode: 'inner' };
        } },
    } });
  const fixture = await runWithServerHttpBaseUrl('http://127.0.0.1:1', () => createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: authored.manifest,
    files: { 'daemon.mjs': 'export function activate() {}' },
    instantiateCommittedModule: () => ({ activate: authored.activate }) }],
    resolveContributes: async happyHomeDir => {
      const loadResult = await loadInstalledPlugins({ happyHomeDir });
      return createResolvedContributionRegistry(projectLoadedPluginContributes({ loadResult, provenance: 'external',
        referenceGraph: admitPluginContributionGraph({ loadedPlugins: loadResult.loadedPlugins }) }));
    },
    runtimeOptions: { externalActionHomeBinding: { serverId: 'home', serverIdentityId: 'home' },
      scopedActionRuntime: { credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`, encryption: null },
      actionsSettingsProvider: createActionSettingsProvider() } },
  }));
  const events: ActionSettlementV1[] = [];
  const actionId = (localId: string) => formatQualifiedPluginActionId({ pluginId: authored.manifest.id, localId });
  const healthSubject = { kind: 'healthCheck', serverId: 'home', sourceInstanceId: 'saved-source', checkId: 'heartbeat' } as const;
  const skippedNotice = { code: 'action_automation_skipped', reason: 'machine_required',
    automationId: 'automation-effect', triggerId: 'after', workflowId: 'workflow' } as const;
  // The structural index and settlement transport are network boundaries; selection stays real.
  const index = { v: 1, rows: [...['conditional', 'read', 'effect', 'undeclared', 'recursive'].map(localId => ({
      automationId: `automation-${localId}`, triggerId: 'after', triggerRevision: 1,
      workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'account', actionIds: [actionId(localId)], phase: 'after',
    })), { automationId: 'automation-health', triggerId: 'after', triggerRevision: 1,
      workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'account', actionIds: [actionId('health')],
      phase: 'after', subjectKind: 'healthCheck', subjectKey: automationSubjectKeyV1(healthSubject) }] };
  // A plugin's own call goes through the plugin host's executor, which settles it with the Home.
  const nestedAutomationReads: string[] = [];
  const home = vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
    const { pathname } = new URL(url!);
    if (pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: index };
    nestedAutomationReads.push(pathname);
    return { status: 404, data: {} };
  });
  const port = createActionAutomationPortV1({ accountId: 'account',
    seed: async () => index,
    settle: async request => { events.push(request.event);
      return request.event.actionId === actionId('effect') ? [skippedNotice] : []; },
  });
  try {
    const listDefinitions = (selection: Parameters<typeof listRuntimeContributedActionDefinitions>[1]) =>
      listRuntimeContributedActionDefinitions(fixture.registry, selection);
    expect(listDefinitions({ id: actionId('health') })[0]).toMatchObject({ automation: {
      before: true, after: true, subjectKinds: ['healthCheck', 'approvalProfile'],
      primarySubject: { kind: 'healthCheck', field: 'checkId' },
    } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      actionAutomations: port,
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry() }),
    });
    const discover = async (localId: string) => {
      const result = await executor.execute('action.spec.get', {
        id: formatQualifiedPluginActionId({ pluginId: authored.manifest.id, localId }),
      }, { surface: 'cli' });
      if (!result.ok) throw new Error(`Action discovery refused (${result.errorCode}: ${result.error})`);
      return result;
    };
    expect(await discover('conditional')).toMatchObject({ ok: true, result: { actionSpec: { sideEffectClass: 'external' } } });
    expect(await discover('read')).toMatchObject({ ok: true, result: { actionSpec: { sideEffectClass: 'read' } } });
    expect(await discover('scoped')).toMatchObject({ ok: true, result: { actionSpec: { approvalScope: 'environment' } } });
    expect(await discover('scoped')).toMatchObject({ result: { actionSpec: { automation: {
      subjectKinds: ['environment', 'approvalProfile'],
    } } } });
    const healthDiscovery = await discover('health');
    expect(healthDiscovery).toMatchObject({ result: { actionSpec: { automation: {
      before: true, after: true, subjectKinds: ['healthCheck', 'approvalProfile'],
      primarySubject: { kind: 'healthCheck', field: 'checkId' },
    } } } });
    expect(await executor.execute('action.spec.search', { query: actionId('health'), purpose: 'automation', limit: null },
      { surface: 'cli' })).toMatchObject({ ok: true, result: { actionSpecs: expect.arrayContaining([
        expect.objectContaining({ id: actionId('health'), automation: expect.objectContaining({
          subjectKinds: ['healthCheck', 'approvalProfile'],
        }) }),
      ]) } });
    expect(await discover('effect')).toMatchObject({ ok: true, result: { actionSpec: { sideEffectClass: 'external' } } });
    const undeclared = await discover('undeclared');
    expect(undeclared).toMatchObject({ ok: true });
    expect(undeclared).not.toHaveProperty('result.actionSpec.sideEffectClass');
    expect(undeclared).toMatchObject({ result: { actionSpec: { automation: { subjectKinds: ['approvalProfile'] } } } });
    expect(undeclared).not.toHaveProperty('result.actionSpec.automation.primarySubject');
    const invoke = async (localId: string, mode: string) => {
      const result = await executor.execute('action.invoke', { action: { pluginId: authored.manifest.id, localId }, input: { mode } },
        { surface: 'cli', authority: 'present_user', actionRequestId: `${localId}-${mode}`, serverId: 'home', serverIdentityId: 'home',
          ...(sessionBound ? { defaultSessionId: 'session' } : {}), defaultSessionMachineId: 'machine' });
      expect(result).toMatchObject({ ok: true });
      return result;
    };
    await invoke('conditional', 'preview');
    expect(events).toEqual([]);
    await invoke('conditional', 'save');
    expect(events).toMatchObject([{ actionId: actionId('conditional'), status: 'succeeded' }]);
    await invoke('read', 'save');
    expect(events).toHaveLength(1);
    expect(await invoke('effect', 'save')).toMatchObject({ automationNotices: [skippedNotice] });
    await invoke('undeclared', 'save');
    expect(events.map(event => event.actionId)).toEqual([actionId('conditional'), actionId('effect'), actionId('undeclared')]);
    // Bound to a Session, the plugin's own call would first read that Session from the Home.
    await invoke('recursive', sessionBound ? 'inner' : 'outer');
    expect(events.slice(3).map(event => event.actionId)).toEqual([actionId('recursive')]);
    if (!sessionBound) await vi.waitFor(() => expect(nestedAutomationReads).toEqual(['/v3/automations/automation-recursive']));
    const invokeHealth = (checkId: string) => executor.execute('action.invoke', {
      action: { pluginId: authored.manifest.id, localId: 'health' },
      input: { sourceInstanceId: 'saved-source', checkId, webhookEndpointId: 'private-endpoint' },
    }, { surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', actionRequestId: `health-${checkId}`,
      ...(sessionBound ? { defaultSessionId: 'session' } : {}), defaultSessionMachineId: 'machine' });
    expect(await invokeHealth('other-check')).toMatchObject({ ok: true });
    expect(events).toHaveLength(4);
    expect(await invokeHealth('heartbeat')).toMatchObject({ ok: true });
    expect(events.slice(4)).toMatchObject([{ subjects: [{ role: 'operand', subject: healthSubject }] }]);
    expect(JSON.stringify(events.slice(4))).not.toContain('private-endpoint');
  } finally { home.mockRestore(); port.dispose(); await fixture.dispose(); }
});

it.each([
  { state: 'failed', human: false }, { state: 'succeeded', human: false },
  { state: 'failed', human: true }, { state: 'succeeded', human: true },
] as const)('settles its admitted before-wait before entering a contributed handler: $state, human=$human', async ({ state, human }) => {
  vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
  const settings = createActionSettingsProvider({ accountSettings: accountSettingsParse({
    actionsSettingsV1: { v: 1, actions: human ? {
      [formatQualifiedPluginActionId({ pluginId: 'example.committed-before', localId: 'effect' })]: { approvalRequiredSurfaces: ['cli'] },
    } : {} },
  }) }).getActionsSettings();
  let effects = 0;
  const authored = definePlugin({ id: 'example.committed-before', version: '1.0.0',
    entrypoints: { daemon: './daemon.mjs' }, actions: { effect: { title: 'Effect', dangerLevel: 'safe',
      readOnly: false, surfaces: ['cli'], inputSchema: { type: 'object', additionalProperties: false },
      ...(human ? { confirmation: { title: 'Apply effect' }, approvalInputCustody: 'live_only' as const } : {}),
      run: () => { effects++; return { applied: true }; } } } });
  const fixture = await runWithServerHttpBaseUrl('http://127.0.0.1:1', () => createAuthoredAdmittedPluginRuntimeFixture({
    plugins: [{ manifest: authored.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
      instantiateCommittedModule: () => ({ activate: authored.activate }) }],
    resolveContributes: async happyHomeDir => {
      const loadResult = await loadInstalledPlugins({ happyHomeDir });
      return createResolvedContributionRegistry(projectLoadedPluginContributes({ loadResult, provenance: 'external',
        referenceGraph: admitPluginContributionGraph({ loadedPlugins: loadResult.loadedPlugins }) }));
    }, runtimeOptions: { externalActionHomeBinding: { serverId: 'home', serverIdentityId: 'home' } },
  }));
  const actionId = formatQualifiedPluginActionId({ pluginId: authored.manifest.id, localId: 'effect' });
  const skippedNotice = { code: 'action_automation_skipped', reason: 'machine_required',
    automationId: 'skipped-automation', triggerId: 'before-skipped', workflowId: 'workflow' } as const;
  const port = createActionAutomationPortV1({ accountId: 'account',
    seed: async () => ({ v: 1, rows: [{ automationId: 'automation', triggerId: 'before', triggerRevision: 1,
      workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'account', actionIds: [actionId],
      phase: 'before', mode: 'wait', onFailure: 'refuse' }] }),
    start: async ({ selected }) => ({ runs: selected.map(row => ({ automationId: row.automationId,
      triggerId: row.triggerId, runId: 'failed-run' })), notices: [skippedNotice] }),
    settle: async () => {},
  });
  let stored: TargetActionApprovalRequestV1 | null = null;
  let changed: (() => void) | undefined;
  const read = async () => stored;
  const update: Parameters<typeof createTargetActionCurrentIntentAdapter>[0]['update'] = async ({ request }) => {
    if (!stored) throw new Error('Missing admitted target approval');
    const transition = admitTargetActionApprovalTransition(stored, request);
    if (transition.ok) { stored = request; changed?.(); }
    return transition;
  };
  const actionAutomations = { ...port, wait: async () => ({ state, ...(state === 'failed' ? { errorCode: 'step_failed' } : {}) }) };
  const decide = createTargetActionApprovalDecision({ read, update, actionAutomations, hasLiveInvocation: () => true });
  const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
    create: async (request, onReady) => {
      stored = request;
      expect(request.automaticChecks?.humanApprovalRequired).toBe(human);
      onReady?.({ artifactId: 'before-approval', request });
      if (human) setImmediate(() => { void decide({ artifactId: 'before-approval', decision: 'approve',
        context: { surface: 'ui', authority: 'present_user', runtimeAccountId: 'account' } }); });
      return { artifactId: 'before-approval' };
    },
    read, update,
    subscribeChanges: (_artifactId, onChange) => { changed = onChange; return { dispose() { changed = undefined; } }; },
  });
  try {
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      actionAutomations,
      isApprovalExecutionOriginCurrent: async () => true,
      invokeContributedAction: createCommittedContributedActionInvoker({
        requestCurrentIntent,
        acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry() }),
    });
    const result = await executor.execute('action.invoke', {
      action: { pluginId: authored.manifest.id, localId: 'effect' }, input: {},
    }, { surface: 'cli', authority: human ? 'account_automation' : 'present_user', actionCaller: { kind: 'host' },
      actionRequestId: 'contributed-before', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
      actionsSettings: settings,
      defaultSessionMachineId: 'machine' });
    expect(effects).toBe(state === 'failed' ? 0 : 1);
    expect(result).toMatchObject(state === 'failed'
      ? { ok: false, errorCode: 'action_interception_rejected', effectAttempted: false }
      : { ok: true, result: { applied: true } });
    expect(result.automationNotices).toEqual([skippedNotice]);
  } finally { port.dispose(); await fixture.dispose(); }
});

it.each(['provider_request_failed', 'plugin_disabled', 'authentication_required', 'present_user_required',
  'admission_unavailable', 'approval_execution_outcome_unknown', 'action_failed'])(
  'preserves only the canonical published PluginError envelope across committed Action normalization (%s)', async code => {
  vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
  const reviewStartRefusal = code === 'action_failed';
  const causeCode = reviewStartRefusal ? 'target_missing'
    : code === 'approval_execution_outcome_unknown' ? 'present_user_required' : code;
  const requestId = 'admitted-review-start';
  const phase = reviewStartRefusal ? 'execution_authorization' : 'send';
  const details: Record<string, JsonValue> = { phase, requestId: reviewStartRefusal ? requestId : 'adapter-authored-request' };
  if (reviewStartRefusal) details.reason = causeCode;
  const closed = { type: 'object', properties: {}, additionalProperties: false } as const;
  const shared = { title: 'Fail', dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'], inputSchema: closed } as const;
  const authored = definePlugin({ id: 'example.committed-failure', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
    actions: {
      published: { ...shared, run: async () => { throw new PluginError({ code, retryable: false,
        failureCause: { phase, errorClass: 'Error', errorCode: causeCode, httpStatus: null },
        details, remediation: { kind: 'openSettings', path: 'accounts/provider' } }); } },
      unpublished: { ...shared, run: async () => { throw Object.assign(new Error('unpublished transport failure'), {
        data: { name: 'PluginError', code: 'provider_request_failed', details: { phase: 'send', rawPayload: 'unpublished' } },
      }); } },
    } });
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: authored.manifest,
    files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: authored.activate }) }],
    resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
      loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
  });
  try {
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry() }) });
    const published = await executor.execute('action.invoke', { action: { pluginId: authored.manifest.id, localId: 'published' }, input: {} }, { surface: 'cli' });
    expect(ActionExecuteFailureSchema.parse(published)).toMatchObject({ ok: false, errorCode: code,
      ...(reviewStartRefusal ? { requestId } : {}),
      failureCause: { ...(reviewStartRefusal ? { phase } : {}), errorCode: causeCode },
      details: { name: 'PluginError', code, retryable: false,
        details, remediation: { kind: 'openSettings', path: 'accounts/provider' } } });
    const unpublished = await executor.execute('action.invoke', { action: { pluginId: authored.manifest.id, localId: 'unpublished' }, input: {} }, { surface: 'cli' });
    expect(ActionExecuteFailureSchema.parse(unpublished)).toMatchObject({ ok: false, errorCode: 'plugin_action_execution_failed' });
    expect(unpublished).not.toHaveProperty('details.details.rawPayload');
    expect(unpublished).not.toHaveProperty('details.details.phase');
  } finally { await fixture.dispose(); }
});


it.each(['committed CLI', 'daemon external', 'daemon current-process'] as const)(
    'captures a nested SDK with-origin call through %s and rejects mismatched routing', async path => {
  let effects = 0;
  const pluginId = 'example.committed-origin';
  const machineId = 'origin-machine';
  const serverIdentityId = 'srv_committed_origin';
  const authored = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
    actions: { read: { title: 'Read', dangerLevel: 'safe', surfaces: ['plugin'],
      inputSchema: { type: 'object', additionalProperties: false },
      run() { effects++; return { received: true }; },
    } } });
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: authored.manifest,
    files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: authored.activate }) }],
    resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
      loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
    runtimeOptions: { resolveCurrentMachineId: () => machineId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId, machineId }) },
  });
  try {
    const acquireRuntimeRegistryLease = () => fixture.controller.acquireRuntimeRegistry();
    const invoke = path === 'daemon external'
      ? createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease })
      : createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease });
    const localExecutor = createCliActionExecutor({ token: 'fixture-token', sessionId: 'cli-global', mode: 'plain', ctx: null,
      pluginActionExecutionOwner: 'current_process',
      listContributedActionDefinitions: selection => listRuntimeContributedActionDefinitions(fixture.registry, selection),
      invokeContributedAction: invoke });
    const actionExecutor = path === 'daemon current-process'
      ? createDaemonPluginActionExecutor({ base: localExecutor,
          executeInCurrentProcess: async (actionId, input, context) => {
            if (actionId !== 'action.invoke') throw new Error('Expected contributed Action dispatch');
            return { matched: true, result: await localExecutor.execute(actionId, input, context) };
          },
          requestPluginActionExecution: async () => { throw new Error('A bound plugin invocation must remain local'); } })
      : localExecutor;
    const service = createPluginInvocationActionsService({
      invokeContributedAction: async () => { throw new Error('Targeted operations are outside this ordinary-ref test'); },
      seed: { plugin: { id: pluginId, version: '1.0.0' }, contribution: { id: 'read', qualifiedId: `${pluginId}/actions/read` },
        occurrenceId: fixture.registry.readPluginOccurrenceId!(pluginId)!,
        sourceCustody: fixture.registry.readPluginSourceCustody!(pluginId)!,
        surface: 'cli', signal: new AbortController().signal, isOccurrenceCurrent: () => true },
      actionExecutor,
    });
    const action = { pluginId, localId: 'read' };
    const routing = { serverIdentityId, machineId, pluginId };
    await expect(service.executeWithExecutionOrigin(action, {}, { expectedExecutionRouting: routing }))
      .resolves.toMatchObject({ result: { received: true }, executionOrigin: { serverIdentityId } });
    expect(effects).toBe(1);
    await expect(service.executeWithExecutionOrigin(action, {}, { expectedExecutionRouting: { ...routing, machineId: 'other-machine' } }))
      .rejects.toMatchObject({ code: 'plugin_action_execution_origin_mismatch' });
    expect(effects).toBe(1);
  } finally { await fixture.dispose(); }
});

it('carries the computer Action question and keeps the existing review rows', async () => {
  const pluginId = 'example.workbook-copy';
  const authored = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
    actions: { edit: { title: 'Change workbook', description: 'Changes the selected cell.', dangerLevel: 'writesLocal',
      surfaces: ['ui'],
      inputSchema: { type: 'object', properties: { cell: { type: 'string' }, sheet: { type: 'string' } } },
      inputHints: { fields: [{ path: 'cell', title: 'Cell', widget: 'text' }, { path: 'sheet', title: 'Sheet', widget: 'text' }] },
      confirmation: { title: 'Change this cell?', body: 'The current value will be replaced.',
        inputFields: [{ path: 'cell', title: 'Cell to change' }] },
      confirmVerb: 'Replace',
      run() { return null; },
    } } });
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: authored.manifest,
    files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: authored.activate }) }],
    resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
      loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
  });
  try {
    const input = { action: { pluginId, localId: 'edit' }, input: { cell: 'B1', sheet: 'Revenue' } };
    const prepared = await prepareApprovalRequest({
      actionId: 'action.invoke', input, actionArgs: input, context: { surface: 'ui' },
      forCarriedReview: true, carriedContributedSecretInputPaths: [],
      deps: { listContributedActionDefinitions: selection => listRuntimeContributedActionDefinitions(fixture.registry, selection) },
    });
    expect(readContributedActionReviewV1(prepared && 'preview' in prepared ? prepared.preview : null)).toMatchObject({
      title: 'Change workbook', description: 'Changes the selected cell.', confirmVerb: 'Replace',
      confirmation: { title: 'Change this cell?', body: 'The current value will be replaced.' },
      fields: [{ path: 'cell', title: 'Cell to change' }, { path: 'sheet', title: 'Sheet' }],
    });
  } finally { await fixture.dispose(); }
});

it('forwards requesterAccountId and requesterContext.approvalContext when reading an inputType dynamic resource', async () => {
  const pluginId = 'example.input-type-brokered';
  const readUiResource = vi.fn(async () => ({
    kind: 'data' as const,
    contentType: 'application/json',
    digest: 'digest-1',
    bytes: new TextEncoder().encode(JSON.stringify({ choices: [{ value: 'proj-1', label: 'Project 1' }] })),
  }));
  const runtime = {
    readUiResource,
    contributes: {
      occurrenceIdsByPluginId: { [pluginId]: 'occ-1' },
      inputTypes: [{
        identity: { pluginId, localId: 'project-choice' },
        definition: {
          kindVersion: 1 as const,
          id: 'project-choice',
          title: 'Project',
          semantic: 'project',
          valueSchema: { type: 'string' as const },
          options: { resource: 'target-options' },
        },
      }],
      resources: [{
        pluginId,
        definition: {
          kindVersion: 1 as const,
          id: 'target-options',
          type: 'data' as const,
          source: 'dynamic' as const,
          scope: 'global' as const,
          contentType: 'application/json',
        },
      }],
    },
  };
  const deps = createRegistryInputTypeDeps(runtime as unknown as Parameters<typeof createRegistryInputTypeDeps>[0]);
  const externalContext = {
    surface: 'ui' as const,
    runtimeAccountId: 'fallback-account',
    externalActionExecutionAuthorization: {
      binding: { accountId: 'requester-account-1' },
    },
  } as unknown as Parameters<NonNullable<typeof deps.readInputTypeResource>>[0]['context'];

  const result = await deps.readInputTypeResource!({
    type: { identity: { pluginId, localId: 'project-choice' }, occurrenceId: 'occ-1', definition: runtime.contributes.inputTypes[0]!.definition },
    resource: { pluginId, localId: 'target-options' },
    query: { fieldPath: 'team:res-1' },
    context: externalContext,
  });

  expect(result).toEqual({ choices: [{ value: 'proj-1', label: 'Project 1' }] });
  expect(readUiResource).toHaveBeenCalledTimes(1);
  expect(readUiResource).toHaveBeenCalledWith(expect.objectContaining({
    requesterAccountId: 'requester-account-1',
    requesterContext: expect.objectContaining({
      agentCaller: false,
      approvalContext: externalContext,
    }),
    callerPluginId: pluginId,
    resourceId: 'target-options',
    expectedCallerOccurrenceId: 'occ-1',
    query: { fieldPath: 'team:res-1' },
  }));

  const agentContext = {
    surface: 'agent' as const,
    runtimeAccountId: 'agent-account-2',
  } as unknown as Parameters<NonNullable<typeof deps.readInputTypeResource>>[0]['context'];
  await deps.readInputTypeResource!({
    type: { identity: { pluginId, localId: 'project-choice' }, occurrenceId: 'occ-1', definition: runtime.contributes.inputTypes[0]!.definition },
    resource: { pluginId, localId: 'target-options' },
    context: agentContext,
  });
  expect(readUiResource).toHaveBeenLastCalledWith(expect.objectContaining({
    requesterAccountId: 'agent-account-2',
    requesterContext: expect.objectContaining({
      agentCaller: true,
      approvalContext: agentContext,
    }),
  }));

  const refusal = new PluginError({
    code: 'deployment_access_denied',
    message: 'Deployment choices could not be read',
    details: { field: 'project' },
    failureCause: { phase: 'deployment.vercel.options', errorClass: 'HttpStatusError', errorCode: null, httpStatus: 403 },
  });
  readUiResource.mockRejectedValueOnce(refusal);
  await expect(deps.readInputTypeResource!({
    type: { identity: { pluginId, localId: 'project-choice' }, occurrenceId: 'occ-1', definition: runtime.contributes.inputTypes[0]!.definition },
    resource: { pluginId, localId: 'target-options' },
    context: externalContext,
  })).resolves.toEqual({
    ok: false,
    errorCode: refusal.code,
    error: refusal.message,
    details: refusal.data.details,
    failureCause: refusal.data.failureCause,
  });
});
