import fastify from 'fastify';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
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
import { decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readStoredCredentials } from '@/persistence';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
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

function accountToken(accountId: string, signIn: string) {
  return `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: signIn,
    provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal } })).toString('base64url')}.fixture`;
}

async function startNoticeHome(accountId: string, serverIdentityId: string, mode: 'plain' | 'e2ee') {
  const accountSecret = new Uint8Array(32).fill(17);
  const credentials = { token: accountToken(accountId, 'runner'),
    encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret: accountSecret } : null };
  const reader = { ...credentials, token: accountToken(accountId, 'second-device') };
  const currentRecipient = mode === 'e2ee'
    ? await createArtifactOwnerRecipientFixture({ homeId: serverIdentityId, accountId, accountSecret }) : undefined;
  const rows = new Map<string, { id: string } & Record<string, unknown>>();
  const app = fastify();
  app.addHook('preHandler', async (request, reply) => {
    if ([credentials.token, reader.token].every(token => request.headers.authorization !== `Bearer ${token}`)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
  });
  app.get('/v1/features/authenticated', async () => ({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } }));
  app.get('/v1/account/encryption', async () => ({ mode, updatedAt: 1 }));
  app.get('/v1/account/encryption/currentness', async () => ({
    ...createAccountEncryptionCurrentnessFixture({ mode, pqEnrollmentAvailable: true, accountScopedWriteV2At: mode === 'e2ee' ? 1 : null }),
    ...currentRecipient,
  }));
  app.get('/v1/artifacts', async request => artifactListResponse(request.url, [...rows.values()]));
  app.get<{ Params: { id: string } }>('/v1/artifacts/:id', async (request, reply) =>
    rows.get(request.params.id) ?? reply.code(404).send({ error: 'artifact_not_found' }));
  app.post('/v1/artifacts/read', async (request, reply) => {
    const response = artifactReadResponse(request.body, id => rows.get(id) ?? null);
    return reply.code(response.status).send(response.data);
  });
  app.post<{ Body: { id: string } & Record<string, unknown> }>('/v1/artifacts', async (request, reply) => {
    const { id } = request.body;
    if (rows.has(id)) return reply.code(409).send({ error: 'conflict' });
    const kind = decodeArtifactKindV1(request.body.kind);
    const row = { ...request.body, ...kind, ownerAccountId: accountId, access: 'owner', encryptionMode: mode,
      publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, created: true };
    rows.set(id, row);
    return row;
  });
  const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  onTestFinished(() => app.close());
  if (mode === 'e2ee') {
    const channel = await createRequesterCurrentnessSocketHarness();
    const holder = acquireRequesterAccountEncryptionCurrentness({ accountId, token: credentials.token, serverBaseUrl: serverHttpBaseUrl });
    onTestFinished(async () => { await holder.dispose(); await channel.close(); });
    await holder.read();
  }
  const store = createCredentialedAccountArtifactStore(reader, { serverIdentityId });
  const readInbox = () => runWithServerHttpBaseUrl(serverHttpBaseUrl,
    () => store.list({ kinds: [ACCOUNT_NOTICE_ARTIFACT_KIND_V1] }));
  return { credentials, serverHttpBaseUrl, readInbox, rows };
}

/**
 * A saved question runs against a real SQLite database. Only the Home (artifact, Collection HTTP)
 * and the SMTP transport are replaced.
 */
it.each([
  { mode: 'plain' as const, destination: 'email' },
  { mode: 'plain' as const, destination: 'inbox' },
  { mode: 'e2ee' as const, destination: 'inbox' },
])('delivers the saved question alert to $destination for a $mode Account', async ({ mode, destination }) => {
  const day = 86_400_000;
  const accountId = 'metric-owner';
  const machineId = 'machine-1';
  const serverIdentityId = 'srv_metric_home';
  const home = await startNoticeHome(accountId, serverIdentityId, mode);
  const { credentials, serverHttpBaseUrl } = home;
  const email = createConnectedEmailChannelFixture({ credentials, serverHttpBaseUrl, serverIdentityId, machineId });
  if (destination === 'email') await email.seedConnection();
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
          input: { title: { kind: 'literal', value: 'Orders alert' }, message: { kind: 'literal', value: 'Daily orders changed' },
            ...(destination === 'email' ? { channelDestinations: { kind: 'literal' as const, value: [{
              channelId: email.channelId, destination: { ...email.destination,
                newThread: { recipients: ['person@example.com'], subject: 'Happier health alert' } } }] } } : {}) },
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
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt('steady-day', jump));
    expect(email.sent).toEqual([]);
    expect((await home.readInbox()).items).toEqual([]);
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt('jump-day', jump + day));
    if (destination === 'email') {
      expect(email.sent).toEqual([expect.objectContaining({ envelope: { from: email.mailbox, to: ['person@example.com'] } })]);
      const mail = Buffer.from(email.sent[0]!.mimeBase64, 'base64').toString('utf8');
      expect(mail).toContain('Subject: Orders alert');
      expect(mail).toContain('Daily orders changed');
      await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt('retried-jump-day', jump + day));
      expect(email.sent).toHaveLength(1);
      expect((await home.readInbox()).items).toEqual([]);
      return;
    }

    const inbox = await home.readInbox();
    expect(inbox.items).toEqual([expect.objectContaining({
      header: expect.objectContaining({ title: 'Orders alert', body: 'Daily orders changed',
        source: expect.objectContaining({ kind: 'host', topic: 'notify_me' }) }),
    })]);
    if (mode === 'e2ee') {
      expect(JSON.stringify([...home.rows.values()])).not.toContain('Daily orders changed');
    }

    // A separate Run with the same observation produces its own entry.
    alertConditionStates = undefined;
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt('another-look', jump + day));
    expect((await home.readInbox()).items).toHaveLength(2);
  } finally {
    await runtime.dispose();
    await views.dispose();
    await workbench.dispose();
  }
}, 120_000); // Starts Channels, Email, the Database workbench and Analytics Views for real.
