import { afterEach, expect, it, vi } from 'vitest';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { AUTH_TOKEN_KIND_AUTHORITIES, AutomationRunCauseSchema } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readStoredCredentials } from '@/persistence';
import { notificationCatalogFixture } from '@/notifications/activity/activityNotification.testkit';
import { createConnectedEmailChannelFixture } from '@/notifications/activity/connectedEmailChannel.testkit';
import { loadBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import {
  createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition,
} from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliNotificationActionDeps } from '@/session/actions/cliActionDeps/notifications';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ANALYTICS_VIEW_ACTION_IDS } from '../../../../../packages/plugins/analytics-views/src/actionIds';
import { createRegisteredWorkbenchFixture } from '../../../../../packages/plugins/analytics-views/src/databaseWorkbench.testkit';
import { plugin as analyticsViews } from '../../../../../packages/plugins/analytics-views/src/manifest';
import { workflowInvocationKey } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: vi.fn(async () => null),
}));

afterEach(() => {
  vi.mocked(readStoredCredentials).mockReset();
  resetActiveAccountSettingsSnapshotForTests();
});

/**
 * A person's saved question, read on a schedule from a real SQLite database, reaches their mailbox when its number jumps.
 * Only the Home (artifact, Collection HTTP) and the SMTP transport are replaced.
 */
it('mails the person once when the number behind a saved question jumps', async () => {
  const day = 86_400_000;
  const accountId = 'metric-owner';
  const machineId = 'machine-1';
  const serverIdentityId = 'srv_metric_home';
  const serverHttpBaseUrl = 'https://metric-home.example';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId,
    provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal } })).toString('base64url')}.fixture`, encryption: null };
  const email = createConnectedEmailChannelFixture({ credentials, serverHttpBaseUrl, serverIdentityId, machineId });
  await email.seedConnection();
  setActiveAccountSettingsSnapshot({ source: 'network', settings: email.settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    scopeKey: email.scopeKey, notificationChannelCatalog: notificationCatalogFixture(email.settings).notificationChannelCatalog });
  vi.mocked(readStoredCredentials).mockResolvedValue(credentials);

  // Steady orders, then a jump on the last day.
  const jump = Date.UTC(2026, 11, 10);
  const savedQuery = { ownerAccountId: accountId, rowId: 'orders-revision-1', revision: 1 };
  const workbench = await createRegisteredWorkbenchFixture([savedQuery], { queryViewers: [accountId], connectionViewers: [accountId] },
    Array.from({ length: 60 }, (_, index) => ({ period: new Date(jump - (59 - index) * day).toISOString().slice(0, 10),
      total: index === 59 ? 40 : 10 + index % 2 })));
  const views = await createPluginTestkit({ manifest: analyticsViews.manifest, module: analyticsViews });
  const runtime = await email.start();
  try {
    let saved: Record<string, unknown> | undefined;
    const viewRef = { artifactId: 'orders-view', revision: { headerVersion: 1, bodyVersion: 1 } };
    const execute = async (action: string | PluginContributionRef, input: JsonValue) => {
      if (typeof action === 'object') return workbench.invoke(action, input, accountId);
      if (action === 'artifact.create') { saved = input as Record<string, unknown>; return viewRef; }
      if (action === 'artifact.get') return { artifact: { ...saved, ...viewRef, ownerAccountId: accountId, access: 'owner',
        publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } };
      throw new Error(`Unexpected Home Action ${action}`);
    };
    const unused = (): never => { throw new Error('Unexercised Action service boundary'); };
    const invokeView = (localId: string, input: JsonValue) => views.invokeAction(localId, input, { requesterAccount: { accountId },
      services: { actions: { execute: execute as ActionsService['execute'], observe: unused, executeAdmittedTargetedOperation: unused,
        observeAdmittedTargetedOperation: unused, executeWithExecutionOrigin: unused,
        executeAdmittedTargetedOperationWithExecutionOrigin: unused } satisfies ActionsService } });
    await invokeView(ANALYTICS_VIEW_ACTION_IDS.create, { title: 'Daily orders', source: { kind: 'database-query', savedQuery },
      presentation: { kind: 'table', series: { periodColumn: 'period', measureColumn: 'total', granularity: 'day' } } });

    const pluginId = analyticsViews.manifest.id;
    const { loadedPlugins } = loadBundledPluginLocatorResult(BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.filter(locator => locator.pluginId === pluginId));
    const manifest = loadedPlugins[0]!.manifest;
    const readSeries = projectDaemonContributedActionDefinition(manifest,
      manifest.contributes.actions.find(action => action.id === ANALYTICS_VIEW_ACTION_IDS.readSeries)!);
    const listDefinitions = () => [readSeries];
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [
        { kind: 'action', id: 'series', actionId: readSeries.id, input: { viewRef: { kind: 'literal', value: viewRef },
          range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 } } },
        { kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
          input: { title: { kind: 'literal', value: 'Orders alert' }, message: { kind: 'literal', value: 'Daily orders changed' }, channelDestinations: { kind: 'literal', value: [{
            channelId: email.channelId, destination: { ...email.destination,
              newThread: { recipients: ['person@example.com'], subject: 'Happier health alert' } } }] } },
          onlyWhen: { kind: 'anomaly', series: { kind: 'result', producer: { blockId: 'series', scope: { kind: 'current' } }, path: [] },
            robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'none', cooldownMs: 7 * day } },
      ] };
    const authorization = { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } };
    const executionTarget = { kind: 'session' as const };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: { source: { kind: 'inline' }, inputs: {}, machineId,
      executionTarget, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' }, authorization }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(id === readSeries.id ? readSeries
        : actionSpecToActionDefinitionV1(getActionSpec(NOTIFICATION_NOTIFY_ME_ACTION_ID))) } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));

    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      ...createCliNotificationActionDeps({ credentials, serverHttpBaseUrl, resolvePluginNotifications: () => runtime.registry.pluginNotifications },
        // The mail links to its Run, which the Home answers for.
        async ({ actionId }) => { if (actionId !== 'workflow.run.get') throw new Error(`Unexpected ${actionId}`); return {}; }),
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction: async request => ({ ok: true, result: await invokeView(ANALYTICS_VIEW_ACTION_IDS.readSeries, request.input as JsonValue) }) });
    let alertConditionStates: WorkflowProgressEnvelopeV1['alertConditionStates'];
    const runAt = async (runId: string, scheduledFor: number) => {
      const store = createInMemoryWorkflowCoordinatorStore();
      const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      store.records.set(rootKey, { key: rootKey, recordId: rootKey, runId, blockId: '$root', path: { blockId: '$root', scope: [] },
        memberOrdinal: '0', attempt: 0, acceptedAtMs: scheduledFor, lifecycle: 'running', ...(alertConditionStates ? { alertConditionStates } : {}) });
      const coordinator = createTestWorkflowCoordinator({ store,
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
        executeStep: async () => { throw new Error('No Session step expected'); },
        action: { executor, buildContext: async () => ({ surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId,
          serverId: serverIdentityId, serverIdentityId, actionCaller: { kind: 'workflowRun', runId, authorization }, bypassApprovals: true }),
          observeRun: async () => { throw new Error('No detached Run expected'); } } });
      const result = await coordinator.run({ runId, definition, inputs: {}, executionTarget, authorization,
        materializedLeaves: accepted.snapshot.materializedLeaves,
        automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'daily', triggerRevision: 1,
          occurredAt: scheduledFor, evidence: { scheduledFor }, occurrenceKey: 'A'.repeat(43) }) });
      expect(result.state, JSON.stringify([result, store.list()])).toBe('succeeded');
      alertConditionStates = store.records.get(rootKey)?.alertConditionStates;
    };

    // The run at midnight reads the day before; the jump is complete only one day later.
    await runAt('steady-day', jump);
    expect(email.sent).toEqual([]);
    await runAt('jump-day', jump + day);
    expect(email.sent).toEqual([expect.objectContaining({ envelope: { from: email.mailbox, to: ['person@example.com'] } })]);
    const mail = Buffer.from(email.sent[0]!.mimeBase64, 'base64').toString('utf8');
    expect(mail).toContain('Subject: Orders alert');
    expect(mail).toContain('Daily orders changed');
    await runAt('retried-jump-day', jump + day);
    expect(email.sent).toHaveLength(1);
  } finally {
    await runtime.dispose();
    await views.dispose();
    await workbench.dispose();
  }
}, 120_000); // Starts Channels, Email, the Database workbench and Analytics Views for real.
