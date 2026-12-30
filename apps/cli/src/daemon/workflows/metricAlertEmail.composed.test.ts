import fastify from 'fastify';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { AUTH_TOKEN_KIND_AUTHORITIES, AutomationRunCauseSchema, PluginManifestV2Schema } from '@happier-dev/protocol';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1, resolveGenericPushTextV1 } from '@happier-dev/protocol/push/encryptedPushContentV1';
import type { ExpoPushMessage } from 'expo-server-sdk';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowAnomalyBacktestResultV1Schema } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';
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
import { notificationCatalogFixture, notificationSettingsFixture } from '@/notifications/activity/activityNotification.testkit';
import { createConnectedEmailChannelFixture } from '@/notifications/activity/connectedEmailChannel.testkit';
import {
  createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition,
} from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliNotificationActionDeps } from '@/session/actions/cliActionDeps/notifications';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ANALYTICS_VIEW_ACTION_IDS } from '../../../../../packages/plugins/analytics-views/src/actionIds';
import { createRegisteredWorkbenchFixture } from '../../../../../packages/plugins/analytics-views/src/databaseWorkbench.testkit';
import { plugin as analyticsViews } from '../../../../../packages/plugins/analytics-views/src/manifest';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { MENTION_KIND_V1, buildMentionRefForKindV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import type { WorkflowActionTextBindingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { WorkflowRuntimeInterruption, workflowInvocationKey } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: vi.fn(async () => null),
}));

const push = vi.hoisted(() => vi.fn(async (messages: ExpoPushMessage[]) => messages.map(() => ({ status: 'ok' }))));
vi.mock('expo-server-sdk', () => ({
  Expo: class {
    static isExpoPushToken() { return true; }
    chunkPushNotifications(messages: ExpoPushMessage[]) { return [messages]; }
    sendPushNotificationsAsync = push;
  },
}));

afterEach(() => {
  push.mockClear();
  vi.mocked(readStoredCredentials).mockReset();
  resetActiveAccountSettingsSnapshotForTests();
});

function accountToken(accountId: string, signIn: string) {
  return `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: signIn,
    provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal } })).toString('base64url')}.fixture`;
}

async function startNoticeHome(accountId: string, serverIdentityId: string, mode: 'plain' | 'e2ee', phone: boolean) {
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
  app.get('/v1/push-tokens', async () => ({
    tokens: phone ? [{ id: 'check-test-phone', token: 'ExponentPushToken[a]' }] : [],
  }));
  let refuseNotice = false;
  let noticeWrites = 0;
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
    noticeWrites++;
    if (refuseNotice) return reply.code(503).send({ error: 'unavailable' });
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
  const openNotice = async (id: string) => {
    const artifact = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.read(id, { prepareRecipients: false }));
    if (typeof artifact?.body !== 'string') throw new Error(`Missing notice body for ${id}`);
    return JSON.parse(artifact.body);
  };
  return { credentials, serverHttpBaseUrl, readInbox, openNotice, rows,
    setNoticeUnavailable: (value: boolean) => { refuseNotice = value; }, noticeWrites: () => noticeWrites };
}

/**
 * A saved question runs against a real SQLite database. Only the Home (artifact, Collection HTTP)
 * and the SMTP and Expo transports are replaced.
 */
const alertScenarios = [
  { name: 'legacy anomaly', kind: 'legacy', observed: [[0, 40]], checks: [[0], [1, 40], [1]] },
  { name: 'severe repeat, gap and recovery', kind: 'ordered',
    observed: [[-1, 20], [0, 40], [1, 42], [2, 43], [3, 41], [11, 45], [12, 10], [13, 20], [14, 40]],
    checks: [[-1], [1, 20, 40], [2], [4], [12], [13, 10], [15, 20, 40], [15]] },
  { name: 'one look sees Monday and Tuesday cross and Wednesday recover', kind: 'catch-up',
    observed: [[-1, 25], [0, 40], [1, 80], [2, 30]],
    checks: [[0], [3, 40, 80, 30], [3]] },
  { name: 'latest crossing uses the authored text and older readings explain the look', kind: 'details',
    observed: [[-1, 25], [0, 40], [1, 30], [2, 41], [3, 30], [4, 42], [5, 62], [6, 30], [7, 80]],
    checks: [[0], [1, 40], [2, 30], [4, 41, 30], [6, 42], [7, 30], [8, 80]] },
  { name: 'hourly orders keep the newest value, one recovery and the authored single alert', kind: 'hourly',
    observed: [[-1, 66], [0, 44], [1, 42], [2, 41], [3, 28], [4, 62], [5, 44], [6, 62], [7, 40], [8, 66]],
    checks: [[0], [3, 44], [4, 28], [5, 62], [6, 44], [9, 62, 40, 66], [9]] },
  { name: 'interrupted send retains its admitted number', kind: 'retry',
    observed: [[-1, 25], [0, 40], [1, 42]], checks: [[0], [2, 40]] },
  { name: 'streak through a gap checked daily', kind: 'streak',
    observed: [[-5, 20], [-4, 10], [-3, 20], [-1, 20], [0, 42], [1, 10]],
    checks: [[-5], [-4], [-3], [-2], [-1], [0, 20], [0], [1], [2, 10]] },
  { name: 'streak through a gap checked after two days', kind: 'streak',
    observed: [[-5, 20], [-4, 10], [-3, 20], [-1, 20], [0, 42], [1, 10]],
    checks: [[-5], [-4], [-3], [-2], [0, 20], [0], [1], [2, 10]] },
] as const;

const inboxScenario = {
  name: 'Inbox crossing and recovery',
  kind: 'legacy',
  observed: [[0, 40], [1, 10], [2, 45], [3, 10]],
  checks: [[0], [1, 40], [1], [2, 10], [2], [3, 45], [4, 10], [4]],
} as const;

const deliveries = [
  ...alertScenarios.map(scenario => ({ scenario, mode: 'plain', destination: 'email' } as const)),
  { scenario: inboxScenario, mode: 'plain', destination: 'email' },
  { scenario: inboxScenario, mode: 'e2ee', destination: 'phone' },
  { scenario: inboxScenario, mode: 'plain', destination: 'inbox' },
  { scenario: inboxScenario, mode: 'e2ee', destination: 'inbox' },
] as const;

it.each(deliveries)('matches a saved question to $destination for a $mode Account: $scenario.name', async ({ scenario, mode, destination }) => {
  // A computer writes its own local time.
  vi.stubEnv('TZ', 'Europe/Berlin');
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const ordered = scenario.kind !== 'legacy';
  const granularity = scenario.kind === 'hourly' ? 'hour' : 'day';
  const unit = granularity === 'hour' ? 3_600_000 : 86_400_000;
  const policy = scenario.kind === 'hourly'
    ? { kind: 'threshold' as const, direction: 'below' as const, threshold: 50, consecutiveReadings: 1, severeThreshold: 30 }
    : scenario.kind === 'streak'
    ? { kind: 'threshold' as const, direction: 'above' as const, threshold: 15, consecutiveReadings: 2, minimumSampleCount: 7 }
    : scenario.kind === 'catch-up' || scenario.kind === 'details' || scenario.kind === 'retry'
      ? { kind: 'threshold' as const, direction: 'above' as const, threshold: 35, consecutiveReadings: 1, severeThreshold: 70 }
      : scenario.kind === 'ordered'
      ? { kind: 'threshold' as const, direction: 'above' as const, threshold: 15, consecutiveReadings: 1, severeThreshold: 30 }
      : { kind: 'anomaly' as const, robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10 };
  const authoredMessage = 'Daily orders changed';
  const accountId = 'metric-owner';
  const machineId = 'machine-1';
  const serverIdentityId = 'srv_metric_home';
  const checksInbox = scenario === inboxScenario || destination === 'inbox';
  const hasPhone = scenario === inboxScenario;
  const home = await startNoticeHome(accountId, serverIdentityId, mode, true);
  const { credentials, serverHttpBaseUrl } = home;
  let smtpUnavailable = false;
  const email = createConnectedEmailChannelFixture({ credentials, serverHttpBaseUrl, serverIdentityId, machineId,
    refuseSubmission: () => smtpUnavailable });
  if (destination === 'email') await email.seedConnection();
  const settings = hasPhone || destination === 'inbox'
    ? notificationSettingsFixture({ notificationsSettingsV1: { pushEnabled: true } })
    : email.settings;
  setActiveAccountSettingsSnapshot({ source: 'network', settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    scopeKey: email.scopeKey, notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog });
  vi.mocked(readStoredCredentials).mockResolvedValue(credentials);

  // Use completed periods for the live Data View preview.
  const jump = Date.UTC(2026, 11, 14, granularity === 'hour' ? 6 : 0);
  const savedQuery = { ownerAccountId: accountId, rowId: 'orders-revision-1', revision: 1 };
  const period = (offset: number) => {
    const at = new Date(jump + offset * unit).toISOString();
    return granularity === 'hour' ? at : at.slice(0, 10);
  };
  const visitors = (offset: number) => scenario.kind === 'streak' && offset === 0 ? null : 8;
  const [first] = scenario.observed[0];
  const workbench = await createRegisteredWorkbenchFixture([savedQuery], { queryViewers: [accountId], connectionViewers: [accountId] }, [
    ...Array.from({ length: 60 + first }, (_, index) => ({ period: period(index - 60), total: (granularity === 'hour' ? 60 : 10) + index % 2, visitors: 8 })),
    ...scenario.observed.map(([offset, total]) => ({ period: period(offset), total, visitors: visitors(offset) })),
  ]);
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
      presentation: { kind: 'table', series: { periodColumn: 'period', measureColumn: 'total', countColumn: 'visitors', granularity } } });

    const manifest = PluginManifestV2Schema.parse(analyticsViews.manifest);
    const readSeries = projectDaemonContributedActionDefinition(manifest,
      manifest.contributes.actions.find(action => action.id === ANALYTICS_VIEW_ACTION_IDS.readSeries)!);
    const listDefinitions = () => [readSeries];
    const producer = { blockId: 'series', scope: { kind: 'current' as const } };
    const numberLabel = 'the number';
    const numberRef = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '0');
    const numberToken = formatInlineReferenceTokenV1({ label: numberLabel, ref: numberRef });
    const checkMessage: WorkflowActionTextBindingV1 = {
      kind: 'text',
      document: { text: `Order count is ${numberToken}. The team is watching.`,
        references: [{ kind: MENTION_KIND_V1.workflowInput, ref: numberRef, label: numberLabel, token: numberToken }] },
      input: [{ kind: 'result', producer, path: ['periods', 'last', 'value'] }],
    };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [
        { kind: 'action', id: 'series', actionId: readSeries.id, input: { viewRef: { kind: 'literal', value: viewRef },
          range: { kind: 'metric_series_range', granularity, seasonality: 'none', previewDays: 30 } } },
        { kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
          input: { title: { kind: 'literal', value: 'Orders alert' }, message: granularity === 'hour' ? checkMessage : { kind: 'literal', value: authoredMessage },
            ...(destination === 'email' ? { channelDestinations: { kind: 'literal' as const, value: [{
              channelId: email.channelId, destination: { ...email.destination,
                newThread: { recipients: ['person@example.com'], subject: 'Happier health alert' } } }] } } : {}),
            ...(destination === 'phone' ? { channels: { kind: 'literal' as const, value: [BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID] } } : {}) },
          onlyWhen: { series: { kind: 'result', producer, path: [] },
            seasonality: 'none', cooldownMs: 7 * 86_400_000, ...policy } },
      ] };
    const authorization = { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } };
    const executionTarget = { kind: 'session' as const };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: { source: { kind: 'inline' }, inputs: {}, machineId,
      executionTarget, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' }, authorization }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(id === readSeries.id ? readSeries
        : actionSpecToActionDefinitionV1(getActionSpec(NOTIFICATION_NOTIFY_ME_ACTION_ID))) } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));

    const notificationDeps = createCliNotificationActionDeps({
      credentials, serverHttpBaseUrl, resolvePluginNotifications: () => runtime.registry.pluginNotifications,
    }, async ({ actionId }) => {
      if (actionId !== 'workflow.run.get') throw new Error(`Unexpected ${actionId}`);
      return {};
    });
    const notify = vi.spyOn(notificationDeps, 'notificationsNotifyMe');
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...notificationDeps,
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction: async request => ({ ok: true, result: await invokeView(ANALYTICS_VIEW_ACTION_IDS.readSeries, request.input as JsonValue) }) });
    let alertConditionStates: WorkflowProgressEnvelopeV1['alertConditionStates'];
    const runAt = async (runId: string, scheduledFor: number, beforeResume?: () => void) => {
      const storage = createInMemoryWorkflowCoordinatorStore();
      let interrupted = false;
      const store = {
        ...storage,
        async commitFact(fact: Parameters<typeof storage.commitFact>[0]) {
          const result = await storage.commitFact(fact);
          if (beforeResume && !interrupted && result.blockId === 'notice'
            && result.lifecycle === 'completed' && result.execution?.kind === 'action') {
            interrupted = true;
            throw new WorkflowRuntimeInterruption();
          }
          return result;
        },
      };
      const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      store.records.set(rootKey, { key: rootKey, recordId: rootKey, runId, blockId: '$root', path: { blockId: '$root', scope: [] },
        memberOrdinal: '0', attempt: 0, acceptedAtMs: scheduledFor, lifecycle: 'running', ...(alertConditionStates ? { alertConditionStates } : {}) });
      const coordinator = createTestWorkflowCoordinator({ store,
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
        executeStep: async () => { throw new Error('No Session step expected'); },
        action: { executor, buildContext: async () => ({ surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId,
          serverId: serverIdentityId, serverIdentityId, actionCaller: { kind: 'workflowRun', runId, authorization }, bypassApprovals: true }),
          observeRun: async () => { throw new Error('No detached Run expected'); } } });
      const run = () => coordinator.run({ runId, definition, inputs: {}, executionTarget, authorization,
        materializedLeaves: accepted.snapshot.materializedLeaves,
        automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'daily', triggerRevision: 1,
          occurredAt: scheduledFor, evidence: { scheduledFor }, occurrenceKey: 'A'.repeat(43) }) });
      const savedMessage = () => {
        const notice = [...store.records.values()].find(record => record.blockId === 'notice');
        return notice?.execution?.kind === 'action' ? notice.execution.input?.message : undefined;
      };
      if (beforeResume) {
        await expect(run()).rejects.toThrow(WorkflowRuntimeInterruption);
        const admittedMessage = savedMessage();
        if (scenario.kind === 'retry') expect(admittedMessage).toBe("It's 42. You wanted to know above 35. Also 40 on Dec 14.");
        beforeResume();
        const result = await run();
        expect(result.state, JSON.stringify([result, store.list()])).toBe('succeeded');
        expect(savedMessage()).toBe(admittedMessage);
        alertConditionStates = store.records.get(rootKey)?.alertConditionStates;
        return admittedMessage;
      }
      const result = await run();
      expect(result.state, JSON.stringify([result, store.list()])).toBe('succeeded');
      alertConditionStates = store.records.get(rootKey)?.alertConditionStates;
      return savedMessage();
    };

    const check = async (previewTo: number, after: number) => {
      const preview = await executor.execute(WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, {
        viewRef, previewTo, granularity, seasonality: 'none', ...policy,
      }, { surface: 'cli', authority: 'account_automation', runtimeAccountId: accountId, serverId: serverIdentityId,
        actionCaller: { kind: 'host' }, bypassApprovals: true });
      if (!preview.ok) throw new Error(preview.errorCode);
      const output = WorkflowAnomalyBacktestResultV1Schema.parse(preview.result);
      if (output.kind !== 'available') throw new Error(output.reason);
      return output.points.filter(point => point.notice && point.period.to > after).map(point => ({
        periodTo: point.period.to,
        notice: point.notice,
        value: output.source.periods.find(observed => observed.period.to === point.period.to)?.value,
      }));
    };

    let lastDue = -Infinity;
    let backfilled = false;
    let inboxCount = 0;
    const capturedNotices = new Map<string, unknown>();
    for (const [index, [offset, ...expected]] of scenario.checks.entries()) {
      const due = jump + offset * unit;
      if (ordered && !backfilled) {
        const points = await check(due, lastDue);
        expect(points.map(point => point.value), `preview for ${period(offset)}`).toEqual(expected);
        if (scenario.kind === 'catch-up' && offset === 3 && expected.length) {
          expect(points).toEqual([
            { periodTo: jump + unit, notice: 'breach', value: 40 },
            { periodTo: jump + 2 * unit, notice: 'severe', value: 80 },
            { periodTo: jump + 3 * unit, notice: 'recovery', value: 30 },
          ]);
        }
      }
      const priorMail = email.sent.length;
      const priorPush = push.mock.calls.length;
      const priorNoticeWrites = home.noticeWrites();
      const emailRecovery = scenario === inboxScenario && destination === 'email';
      smtpUnavailable = emailRecovery && index === 3;
      const isChannelRetry = emailRecovery && index === 4;
      const inboxUnavailable = emailRecovery && index === 6;
      home.setNoticeUnavailable(inboxUnavailable);
      let writesAtResume = 0;
      const beforeResume = inboxUnavailable ? () => {
        expect(email.sent.length - priorMail).toBe(1);
        expect(push.mock.calls.length - priorPush).toBe(1);
        writesAtResume = home.noticeWrites();
        expect(writesAtResume).toBeGreaterThan(priorNoticeWrites);
        home.setNoticeUnavailable(false);
      } : scenario.kind === 'retry' && offset === 2
        ? () => {
          expect(email.sent.length - priorMail).toBe(1);
          workbench.recordPeriod(period(0), 99, 8);
        }
        : undefined;
      const sentMessage = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt(`check-${index}`, due, beforeResume));
      if (inboxUnavailable) expect(home.noticeWrites()).toBe(writesAtResume);
      if (checksInbox) {
        inboxCount += expected.length && !inboxUnavailable ? 1 : 0;
        const inbox = await home.readInbox();
        expect(inbox.items, `Inbox at look ${index + 1} for ${period(offset)}`).toHaveLength(inboxCount);
        if (expected.length && !inboxUnavailable) {
          const item = inbox.items.find(candidate => !capturedNotices.has(candidate.artifactId));
          if (!item) throw new Error(`Missing Inbox notice at look ${index + 1}`);
          expect(item.header).not.toHaveProperty('metricCurve');
          const body = await home.openNotice(item.artifactId);
          expect(body).toMatchObject({ type: item.header.type });
          const points = Array.from({ length: 12 }, (_, index) => {
            const offsetForPoint = offset - 12 + index;
            return {
              value: scenario.observed.find(([observedOffset]) => observedOffset === offsetForPoint)?.[1]
                ?? (10 + (60 + offsetForPoint) % 2),
              periodStart: jump + offsetForPoint * unit,
              periodEnd: jump + (offsetForPoint + 1) * unit,
            };
          });
          expect(body.metricCurve).toEqual({ points, pointIndex: 11 });
          capturedNotices.set(item.artifactId, body.metricCurve);
          const receipt = await notify.mock.results.at(-1)?.value;
          expect(receipt).toMatchObject({
            attemptedChannels: expect.any(Number),
            deliveredChannels: destination === 'email' && !smtpUnavailable ? 2 : 1,
          });
          expect(receipt.attemptedChannels).toBeGreaterThan(0);
        }
      }
      const pushes = push.mock.calls.slice(priorPush).flatMap(([messages]) => messages);
      expect(pushes).toHaveLength(hasPhone && expected.length ? 1 : 0);
      if (mode === 'e2ee' && expected.length) {
        expect(pushes[0]).toMatchObject(resolveGenericPushTextV1('notify_me'));
        expect(pushes[0]?.data).toEqual(expect.objectContaining({
          topic: 'notify_me', [ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]: expect.any(Object),
        }));
        const wireRows = JSON.stringify([...home.rows.values()]);
        expect(wireRows).not.toContain(authoredMessage);
        expect(wireRows).not.toContain('Daily orders');
        expect(wireRows).not.toContain('metricCurve');
      }
      if (destination !== 'email') continue;
      const notices = email.sent.slice(priorMail);
      expect(notices, `Machine for ${period(offset)}`).toHaveLength((expected.length && !smtpUnavailable) || isChannelRetry ? 1 : 0);
      if ((expected.length && !smtpUnavailable) || isChannelRetry) {
        const sent = notices[0]!;
        expect(sent).toMatchObject({ envelope: { from: email.mailbox, to: ['person@example.com'] } });
        const mail = Buffer.from(sent.mimeBase64, 'base64').toString('utf8');
        if (scenario.kind === 'hourly') {
          const expectedNotice = ({
            3: ['Orders alert', "It's 41. You wanted to know below 50. Also 44 at 08:00 and 42 at 09:00."],
            4: ['Orders alert', "Order count is 28. The team is watching. It's also below 30."],
            5: ['Back to normal: Orders alert', "It's 62."],
            6: ['Orders alert', 'Order count is 44. The team is watching.'],
            9: ['Back to normal: Orders alert', "It's 66. It was 40 at 15:00."],
          } as Record<number, readonly [string, string]>)[offset]!;
          expect(sentMessage).toBe(expectedNotice[1]);
          expect(mail).toContain(`Subject: ${expectedNotice[0]}`);
          expect(mail.replace(/=\r?\n/g, '')).toContain(expectedNotice[1]);
        } else if (scenario.kind === 'details') {
          if (offset === 1) expect(sentMessage).toBe(authoredMessage);
          if (offset === 4) expect(sentMessage).toBe("It's 30. It was 41 on Dec 16.");
          if (offset === 6) expect(sentMessage).toBe("It's 62. You wanted to know above 35. Also 42 on Dec 18.");
          if (offset === 8) expect(sentMessage).toBe(`${authoredMessage} It's also above 70.`);
        } else if (scenario.kind === 'streak' && offset === 0) {
          expect(sentMessage).toBe(authoredMessage);
        } else if (scenario.kind === 'streak') {
          expect(sentMessage).toBe("It's 10.");
        } else if (scenario.kind === 'ordered') {
          if (offset === 1) expect(sentMessage).toBe("It's 40. You wanted to know above 15. Also 20 on Dec 13. It's also above 30.");
          if (offset === 13) expect(sentMessage).toBe("It's 10.");
          if (offset === 15) expect(sentMessage).toBe("It's 40. You wanted to know above 15. Also 20 on Dec 27. It's also above 30.");
        } else if (scenario.kind === 'catch-up') {
          expect(sentMessage).toBe("It's 30. It was 40 on Dec 14 and 80 on Dec 15.");
          expect(mail).toContain('Subject: Back to normal: Orders alert');
          expect(alertConditionStates?.notice).toMatchObject({ lastObservedPeriodTo: due, lastDeliveredAt: expect.any(Number) });
        }
        if (!ordered) {
          const recovery = isChannelRetry || (emailRecovery && index === 6);
          expect(mail).toContain(recovery ? 'Subject: Back to normal: Orders alert' : 'Subject: Orders alert');
          expect(mail).toContain(recovery ? "It's 10." : authoredMessage);
        }
      }
      lastDue = due;
      if (scenario.kind === 'streak' && offset === 0 && !backfilled) {
        workbench.recordPeriod(period(-2), 10, 8);
        backfilled = true;
      }
    }


    if (destination === 'email' && hasPhone) {
      const priorMail = email.sent.length;
      const priorPush = push.mock.calls.length;
      const ordinary = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => executor.execute(NOTIFICATION_NOTIFY_ME_ACTION_ID,
        { title: 'Coffee ready', message: 'Break time', channelDestinations: [{ channelId: email.channelId, destination: {
          ...email.destination, newThread: { recipients: ['person@example.com'], subject: 'Coffee ready' },
        } }] }, { surface: 'cli', authority: 'account_automation', runtimeAccountId: accountId, serverId: serverIdentityId,
          actionCaller: { kind: 'host' }, bypassApprovals: true }));
      expect(ordinary.ok).toBe(true);
      expect(email.sent).toHaveLength(priorMail + 1);
      expect(push.mock.calls).toHaveLength(priorPush);
      expect((await home.readInbox()).items).toHaveLength(inboxCount);
    }
    if (destination !== 'inbox') return;

    const inbox = await home.readInbox();
    const crossings = inbox.items.filter(item => item.header.title === 'Orders alert');
    expect(crossings).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({
      header: expect.objectContaining({ title: 'Orders alert', type: 'blocked', body: 'Daily orders changed',
        source: expect.objectContaining({ kind: 'host', topic: 'notify_me' }) }),
    })));
    expect(inbox.items.filter(item => item.header.title === 'Back to normal: Orders alert')).toEqual(
      Array.from({ length: 2 }, () => expect.objectContaining({ header: expect.objectContaining({ type: 'update' }) })),
    );
    expect(email.sent).toEqual([]);
    if (mode === 'e2ee') {
      const retainedRows = JSON.stringify([...home.rows.values()]);
      expect(retainedRows).not.toContain('Daily orders changed');
      expect(retainedRows).not.toContain('metricCurve');
    } else {
      workbench.recordPeriod(period(0), 999, 8);
      for (const [id, curve] of capturedNotices) {
        expect((await home.openNotice(id)).metricCurve).toEqual(curve);
      }
    }

    const context = { surface: 'cli' as const, authority: 'account_automation' as const,
      runtimeAccountId: accountId, serverId: serverIdentityId, actionCaller: { kind: 'host' as const }, bypassApprovals: true };
    const ordinary = await runWithServerHttpBaseUrl(serverHttpBaseUrl,
      () => executor.execute(NOTIFICATION_NOTIFY_ME_ACTION_ID, { title: 'Coffee ready', message: 'Break time' }, context));
    expect(ordinary.ok).toBe(true);
    const ordinaryNotice = (await home.readInbox()).items.find(item => item.header.title === 'Coffee ready');
    if (!ordinaryNotice) throw new Error('Missing ordinary Inbox notice');
    expect(ordinaryNotice.header.type).toBe('update');
    const ordinaryBody = await home.openNotice(ordinaryNotice.artifactId);
    expect(ordinaryBody).toMatchObject({ type: 'update' });
    expect(ordinaryBody).not.toHaveProperty('metricCurve');
  } finally {
    await runtime.dispose();
    await views.dispose();
    await workbench.dispose();
  }
}, 120_000); // Starts Channels, Email, the Database workbench and Analytics Views for real.
