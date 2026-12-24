import { expect, it, onTestFinished, vi } from 'vitest';
import { admitAgentStartV1, AutomationRunCauseSchema, AutomationTriggerIdSchema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
  deriveAutomationOccurrenceKeyV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { SessionModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { ProviderSettingsV1Schema } from '@happier-dev/protocol/providers/settings/v1';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { prepareDaemonProviderLaunch } from '@/daemon/spawn/prepareDaemonProviderLaunch';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveProviderModelCompatibility } from '@/providers/catalog/compatibility';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createProductionWorkflowRunCoordinator } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

// The DNS system boundary returns a public address without network access.
vi.mock('node:dns/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:dns/promises')>(),
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

/**
 * Nobody is there when a schedule starts, so a model must not be refused only because Happier has no proof
 * that it works with the Agent. The scheduled Run, its Session step and the Provider admission are real; Home's
 * storage, the Session's process and its answer are the boundaries. The unknown model shows that a refusal arrives.
 */
it.each([
  { model: 'listed-model', from: 'the Provider list', starts: true },
  { model: 'typed-model', from: 'the person, by hand', starts: true },
  { model: 'unknown-model', from: 'nowhere', starts: false },
])('starts a scheduled Session on an unverified model from $from', { timeout: 60_000 }, async ({ model, starts }) => {
  const fixture = await createManagedRunLaunchFixture({ controller: pluginReloadController, externalProvider: true, credentiallessProvider: true, experimental: true,
    catalogModels: [{ id: 'listed-model' }], manualModelPolicy: 'allowed' });
  onTestFinished(() => fixture.cleanup());
  const { agentId, agentTargetKey, machineId, record } = fixture;
  const settings = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings,
    manualModelsByConnectionId: { [record.connectionId]: [{ id: 'typed-model', name: 'Typed model', addedAt: 1 }] } });
  const adapter = readLeasedAgentProviderBindingAdapter({ lease: fixture.lease, agentId });
  if (!adapter) throw new Error('Missing fixture Agent adapter');
  expect(resolveProviderModelCompatibility({ record, providerSettings: settings, agentTargetKey, support: adapter.support,
    adapterVersion: adapter.adapter.adapterVersion, model: { id: model, name: model } }).result.status).toBe('experimental');
  expect(settings.experimentalBindingConfirmations).toEqual([]);

  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'acme.managed-run', localId: 'agent' } };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget,
    modelSelection: SessionModelSelectionSchema.parse({ v: 1, updatedAt: 1,
      ref: { agentTargetKey, providerConnectionId: record.connectionId, modelId: model } }) },
    blocks: [{ kind: 'step', id: 'work', document: { text: 'Check the build.', references: [], attachments: [] },
      input: [], result: { kind: 'text' } }] };
  const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
  const accountId = 'run-account';
  const automationId = 'automation-1';
  const accountCurrentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
  const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1,
    occurredAt: 1, evidence: { scheduledFor: 1 }, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId,
      evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }) });
  const launches: Array<Awaited<ReturnType<typeof prepareDaemonProviderLaunch>>> = [];
  const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId,
    storage: createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'automation', automationId } }),
    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
    resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
    isAcceptedAuthorizationCurrent: async () => true, onCommittedTransition: () => {},
    resolveMaterializationHost: async ({ workDepth, directory }) => ({ effects: { resolveTargetAvailability: async () => true },
      admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
        caller: { kind: 'originless', runId, runDepth: workDepth }, baseline: { machineId, directory }, ledSubtreeSessionIds: [],
        roles: {}, workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling }) }),
    prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: { project: { machineId,
      directory: fixture.happyHomeDir, checkoutRootPath: fixture.happyHomeDir } } }),
    workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    execution: { credentials: { token: 'token', encryption: null }, serverId: 'server-1',
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'local-1' }),
      resolveExistingSessionConversation: async ({ sessionId }) => ({ sessionId, machineId, directory: fixture.happyHomeDir }),
      sessionInput: {
        enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
        observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } }),
      },
      detachedRun: { actionExecutor: createActionExecutor(createUnavailableActionTransportDeps()),
        buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) },
      action: { executor: createActionExecutor(createUnavailableActionTransportDeps()),
        buildContext: async execution => buildWorkflowActionContext(execution),
        observeRun: async () => { throw new Error('Unexpected child Run'); } },
      sessionStartup: async ({ request }) => {
        if (!request.modelSelection) throw new Error('The scheduled step lost its model');
        const backendTarget = readBackendTargetRefV2(request.backendTarget);
        const scope = createProviderLaunchResourceScope();
        try {
          const launch = await prepareDaemonProviderLaunch({ options: { directory: request.directory, machineId, backendTarget },
            effectiveBackendTarget: backendTarget, catalogAgentId: agentId,
            modelSelection: SessionModelSelectionSchema.parse(request.modelSelection), profileEnvironmentVariables: {},
            daemonSpawnHooks: null, persistedProviderBinding: null, normalizedExistingSessionId: '',
            pluginRuntimeLease: { currentRegistry: fixture.lease.registry, acquire: async () => fixture.lease, release: async () => {} },
            launchResourceScope: scope, resolveProvidersFeatureEnabled: () => true, processEnv: {},
            accountSettingsSnapshot: { ...fixture.snapshot,
              providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog } },
            providerRuntimeHomeDir: fixture.happyHomeDir });
          launches.push(launch);
          if (!launch.ok) throw new Error(launch.result.errorCode);
          launch.attempt?.cleanupOnFailure();
          return { sessionId: 'scheduled-session' };
        } finally { await scope.release(); }
      } },
  });
  const settled = await coordinate({ runId, attempt: 0, expectedRevision: 0, automationId, automationCause, causeWorkDepth: 0,
    accountCurrentness, definitionEnvelope: JSON.stringify({ t: 'plain', v: {
      workspace: { directory: fixture.happyHomeDir }, executionTarget: { kind: 'session' }, inlineDefinition: definition } }) }).catch((error: unknown) => error);

  expect(launches, JSON.stringify(settled)).toHaveLength(1);
  const [launch] = launches;
  if (starts) {
    expect(launch, JSON.stringify(launch)).toMatchObject({ ok: true,
      attempt: { authorization: { binding: { selection: { connectionId: record.connectionId, model: { id: model } } } } } });
    expect(settled).toMatchObject({ state: 'succeeded' });
  } else {
    expect(launch).toMatchObject({ ok: false, result: { errorDetail: { providerError: { code: 'provider_model_not_found' } } } });
    expect(settled).not.toMatchObject({ state: 'succeeded' });
  }
});
