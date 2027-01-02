import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AccountNoticeArtifactBodyV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { PromptDocReadResultV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { execFileSync } from 'node:child_process';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { bindReviewedExperimentCommandsV1, IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1 } from '@happier-dev/protocol/workflows/builtins/improveThroughExperiments';
import { createCoordinatorWorkspaceResolver } from './resolveWorkflowWorkspace';
import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { AUTOMATION_SHARED_CHART_CHECK_NOTICE_HTTP_PATH } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { sharedChartCheckConsentPathV1, SharedChartCheckConsentSuccessV1Schema,
  type SharedChartCheckConsentMutationV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { admitAgentStartV1, AUTH_TOKEN_KIND_AUTHORITIES, AutomationRunCauseSchema,
  DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, PluginManifestV2Schema } from '@happier-dev/protocol';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1, openEncryptedPushContentV1, resolveGenericPushTextV1 } from '@happier-dev/protocol/push/encryptedPushContentV1';
import type { ExpoPushMessage } from 'expo-server-sdk';
import { createActionExecutor, createWorkflowAccountRunActionOwner, createWorkflowActionExecutor,
  createWorkflowDefinitionActions } from '@happier-dev/protocol/actions';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACCOUNT_NOTICE_DATA_KEY_PURPOSE, deriveAccountContentRootV2, deriveDataKeySelfWrappingKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { readProjectManifestDocument } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/invokeActionIdV1';
import type { WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { ActionIdSchema, WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { ProjectScriptRunInputV1Schema } from '@happier-dev/protocol/actions/projectScriptRunInputV1';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { readPromptDocInLibrary } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { WorkflowAnomalyBacktestResultV1Schema } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowDefinitionV1, WorkflowStep } from '@happier-dev/protocol/workflows';
import { projectWorkflowRetainedRuntimeSelectionV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunAcceptedContextV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createWorkflowRunSummaryFixture } from '../../../../ui/sources/dev/testkit/fixtures/workflowRunFixtures';
import { openWorkflowProgressStoredEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactAccessRecipientCensusResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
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
import { createWorkflowRunBirthKeysV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { createAutomationClaimClient } from '../automation/automationClaimClient';
import { WorkflowRuntimeInterruption, workflowInvocationKey } from './coordinator';
import { readPriorWorkflowAlertHistory } from './production';
import { toWorkflowClaimForCoordination } from './worker';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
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

async function startNoticeHome(accountId: string, serverIdentityId: string, mode: 'plain' | 'e2ee', phone: boolean, restrictedMachineId?: string) {
  const restrictedToken = restrictedMachineId ? `e30.${Buffer.from(JSON.stringify({
    sub: accountId, sid: 'restricted-sign-in',
    provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
    restrictedMachine: { v: 1, homeId: serverIdentityId, machineId: restrictedMachineId, installationId: 'guest-installation' },
  })).toString('base64url')}.fixture` : undefined;
  const refusedArtifacts: string[] = [];
  const accountSecret = new Uint8Array(32).fill(17);
  const credentials = { token: accountToken(accountId, 'runner'),
    encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret: accountSecret } : null };
  const reader = { ...credentials, token: accountToken(accountId, 'second-device') };
  const currentRecipient = mode === 'e2ee'
    ? await createArtifactOwnerRecipientFixture({ homeId: serverIdentityId, accountId, accountSecret }) : undefined;
  const rows = new Map<string, { id: string } & Record<string, unknown>>();
  let inboxFull = false;
  const app = fastify();
  app.addHook('preHandler', async (request, reply) => {
    if (restrictedToken && request.headers.authorization === `Bearer ${restrictedToken}` && request.method === 'GET') {
      const match = /^\/v1\/artifacts\/([^/?]+)$/.exec(request.url);
      if (match) {
        refusedArtifacts.push(match[1]!);
        return reply.code(403).send({ error: 'access_denied' });
      }
    }
    if ([credentials.token, reader.token].every(token => request.headers.authorization !== `Bearer ${token}`)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
  });
  app.get('/v1/features/authenticated', async () => ({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } }));
  app.get('/v1/push-tokens', async () => ({
    tokens: phone ? [{ id: 'check-test-phone', token: 'ExponentPushToken[a]' }] : [],
  }));
  let refuseNotice = false;
  const noticeWriteIds: string[] = [];
  app.get('/v1/account/encryption', async () => ({ mode, updatedAt: 1 }));
  app.get('/v1/account/encryption/currentness', async () => ({
    ...createAccountEncryptionCurrentnessFixture({ mode, pqEnrollmentAvailable: true, accountScopedWriteV2At: mode === 'e2ee' ? 1 : null }),
    ...currentRecipient,
  }));
  app.get('/v1/artifacts', async request => artifactListResponse(request.url, [...rows.values()]));
  app.get<{ Params: { id: string } }>('/v1/artifacts/:id', async (request, reply) =>
    rows.get(request.params.id) ?? reply.code(404).send({ error: 'artifact_not_found' }));
  app.get<{ Params: { id: string } }>('/v1/artifacts/:id/access/recipients', async (request, reply) => {
    const row = rows.get(request.params.id);
    if (!row) return reply.code(404).send({ error: 'artifact_not_found' });
    const dataEncryptionKey = mode === 'e2ee' ? row.dataEncryptionKey : null;
    const provenanceDataEncryptionKey = mode === 'e2ee' ? row.provenanceDataEncryptionKey ?? null : null;
    return ArtifactAccessRecipientCensusResponseV1Schema.parse({
      artifactId: row.id, ownerAccountId: accountId, access: 'owner', encryptionMode: mode,
      dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey,
      provenanceDataEncryptionKey, callerProvenanceDataEncryptionKey: provenanceDataEncryptionKey,
      recipients: [],
    });
  });
  app.post('/v1/artifacts/read', async (request, reply) => {
    const response = artifactReadResponse(request.body, id => rows.get(id) ?? null);
    return reply.code(response.status).send(response.data);
  });
  app.post<{ Body: { id: string } & Record<string, unknown> }>('/v1/artifacts', async (request, reply) => {
    const { id } = request.body;
    noticeWriteIds.push(id);
    if (refuseNotice) return reply.code(503).send({ error: 'unavailable' });
    if (inboxFull) return reply.code(413).send({ error: 'quota_exceeded', budget: 'account', limitBytes: 10, usedBytes: 10 });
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
  return { restrictedToken, refusedArtifacts, credentials, serverHttpBaseUrl, readInbox, openNotice, rows,
    setNoticeUnavailable: (value: boolean) => { refuseNotice = value; }, setInboxFull: (value: boolean) => { inboxFull = value; },
    noticeWrites: () => noticeWriteIds.length, lastNoticeWrite: () => noticeWriteIds.at(-1) };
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
  { name: 'keeps the original crossing in the reopened Inbox after a later recovery', kind: 'catch-up',
    observed: [[-1, 25], [0, 40], [1, 80], [2, 30]],
    checks: [[0], [3, 40, 80, 30], [3]] },
  { name: 'latest crossing uses the authored text and older readings explain the look', kind: 'details',
    observed: [[-1, 25], [0, 40], [1, 30], [2, 41], [3, 30], [4, 42], [5, 62], [6, 30], [7, 80]],
    checks: [[0], [1, 40], [2, 30], [4, 41, 30], [6, 42], [7, 30], [8, 80]] },
  { name: 'hourly orders bind authored copy to the period that crossed', kind: 'hourly',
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

const investigationScenario = {
  name: 'ordered crossing and full Inbox',
  kind: 'investigation',
  observed: [[-1, 25], [0, 40], [1, 50], [2, 52], [3, 25], [4, 45], [5, 25], [6, 55], [7, 25], [8, 25], [9, 57], [10, 60]],
  checks: [],
} as const;

const owedInvestigationScenario = {
  ...investigationScenario,
  name: 'owed notice above unreadable history keeps paid work off',
} as const;

const investigationWithUnreadableHistoryScenario = {
  name: 'breach and recovery with unreadable history',
  kind: 'investigation',
  observed: [[-1, 40], [0, 25], [1, 25], [2, 25], [3, 40], [4, 25], [5, 40], [6, 25], [7, 25]],
  checks: [],
} as const;

const catchUpHistoryScenarios = ([
  { name: 'missed breach after failed reading', priorLook: 'failed',
    observed: [[-1, 40], [0, 25], [1, 40]] },
  { name: 'no replay after unreadable reading', priorLook: 'unreadable',
    observed: [[-1, 40], [0, 25], [1, 40]] },
  { name: 'catch up after first breach', priorLook: 'first-breach',
    observed: [[-1, 44], [0, 60], [1, 42]] },
  { name: 'tells on a fresh breach and skips its unconfirmed investigation', priorLook: 'fresh-breach',
    observed: [[-1, 70], [0, 70]] },
  { name: 'two bad days across unreadable history', priorLook: 'unreadable-streak',
    observed: [[-1, 44], [0, 42]], streakLookOffsets: [0, 1] },
  { name: 'investigates the second cold breach', priorLook: 'cold-streak',
    observed: [[-1, 44], [0, 42]], streakLookOffsets: [0, 1], investigates: true },
  { name: 'does not investigate across a missed day', priorLook: 'gap-streak',
    observed: [[-1, 44], [1, 42]], streakLookOffsets: [0, 1, 2] },
  { name: 'investigates the second breach after a healthy first look', priorLook: 'warm-streak',
    observed: [[-1, 60], [0, 44], [1, 42]], streakLookOffsets: [0, 1, 2], investigates: true },
] as const).map(scenario => ({ ...scenario, kind: 'investigation', checks: [] }) as const);

const sharedInboxScenario = {
  name: 'shared chart crossing and recovery',
  kind: 'legacy',
  observed: [[0, 40], [1, 10], [2, 45], [3, 10], [4, 50], [5, 10]],
  checks: [[0], [1, 40], [2, 10], [3, 45], [4, 10], [5, 50], [6, 10]],
} as const;

async function startSharedCheckHome(mode: 'plain' | 'e2ee') {
  const { createSharedChartCheckConsentFixture } = await import('../../../../server/sources/app/automations/sharedChartCheckConsent.testkit');
  const { createAuthenticatedTestApp } = await import('../../../../server/sources/app/api/testkit/sqliteFastify');
  const { registerAutomationV3Routes } = await import('../../../../server/sources/app/api/routes/automations/registerAutomationV3Routes');
  const { db } = await import('../../../../server/sources/storage/db');
  const { encodeAutomationRunCause } = await import('../../../../server/sources/app/automations/automationRunCauseCodec');
  const { createAccountTokenForTests } = await import('../../../../server/sources/testkit/lightSqliteHarness');
  const { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } = await import(
    '../../../../server/sources/testkit/pluginInstallationPublisherTestkit');
  const fixture = await createSharedChartCheckConsentFixture(mode);
  const triggerId = AutomationTriggerIdSchema.parse(fixture.triggerId);
  const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { revision: true } });
  onTestFinished(() => fixture.close());
  const machine = { machineId: randomUUID(), installationId: randomUUID(), keyPair: tweetnacl.sign.keyPair() };
  await createTrustedMachineInstallation({ accountId: fixture.ownerId, ...machine });
  const bearer = await createAccountTokenForTests(fixture.ownerId, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
  const app = createAuthenticatedTestApp({ authentication: 'real' });
  onTestFinished(() => app.close());
  const relayBodies: unknown[] = [];
  app.addHook('preValidation', async request => {
    if (request.routeOptions.url === AUTOMATION_SHARED_CHART_CHECK_NOTICE_HTTP_PATH) relayBodies.push(request.body);
  });
  registerAutomationV3Routes(app);
  const serverUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  const client = runWithServerHttpBaseUrl(serverUrl, () => createAutomationClaimClient({ token: bearer,
    createPublisherHeader: async ({ path, body }) => createSignedPluginInstallationPublisherHeader({
      ...machine, path, body, nonce: randomUUID(),
    }),
  }));
  const consentUrl = sharedChartCheckConsentPathV1(fixture);
  const triggerUrl = `/v3/automations/${fixture.automationId}/triggers`;
  const headersFor = async (accountId: string) => ({ authorization: `Bearer ${await createAccountTokenForTests(accountId, {
    kind: 'account', authority: 'present_user', signIn: 'new',
  })}` });
  const respond = async (accountId: string, operation: SharedChartCheckConsentMutationV1) => app.inject({
    method: 'POST', url: consentUrl, headers: await headersFor(accountId), payload: operation,
  });
  async function consent(accountId: string, operation: SharedChartCheckConsentMutationV1) {
    const response = await respond(accountId, operation);
    expect(response.statusCode, response.body).toBe(200);
    return SharedChartCheckConsentSuccessV1Schema.parse(response.json()).consent;
  }
  async function ask(accountId: string) {
    await fixture.grant(accountId);
    const question = await consent(accountId, { kind: 'ask' });
    if (question.kind !== 'viewer' || question.myConsent?.state !== 'asked') throw new Error('Expected an outstanding Chart viewer request');
    return { kind: 'answer', requestId: question.myConsent.requestId, decision: 'accept' } as const;
  }
  async function accept(accountId: string, strangerId?: string) {
    const answer = await ask(accountId);
    if (strangerId) {
      for (const operation of [{ kind: 'ask' } as const, answer]) {
        const refusal = await respond(strangerId, operation);
        expect(refusal.statusCode, refusal.body).toBe(404);
        expect(refusal.json()).toEqual({ ok: false, error: 'check_not_found' });
      }
    }
    await consent(fixture.ownerId, answer);
  }
  const otherViewer = await fixture.createViewer();
  if (mode === 'e2ee') {
    await accept(fixture.viewerId, await fixture.createViewer());
    await accept(otherViewer);
  }
  return {
    ...fixture, accept, ask, consent, otherViewer, machineId: machine.machineId,
    relayCalls: () => relayBodies.length, relayBodies,
    async claim(runId: string) {
      const claim = await client.claimRun({ machineId: machine.machineId, scope: 'workflow', leaseDurationMs: 30_000 });
      if (!claim.automation || claim.run.id !== runId) throw new Error('Expected the Computer to claim this Check Run');
      return claim;
    },
    async startExecution(runId: string, attempt: number) {
      // The in-memory coordinator starts its root below. Mirror that lifecycle at the Home storage boundary.
      await db.automationRun.update({ where: { id: runId, attempt, state: 'claimed' }, data: { state: 'running' } });
    },
    async repointAndDelete() {
      const headers = await headersFor(fixture.ownerId);
      const { artifactId, revision } = await fixture.createOtherChart();
      const repoint = await app.inject({ method: 'PATCH', url: triggerUrl, headers, payload: {
        triggerId, expectedRevision: trigger.revision, enabled: false, trigger: { kind: 'schedule',
          chartRef: { artifactId, revision }, schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } },
      } });
      expect(repoint.statusCode, repoint.body).toBe(200);
      const remaining = await app.inject({ url: consentUrl, headers });
      expect(remaining.statusCode, remaining.body).toBe(200);
      expect(SharedChartCheckConsentSuccessV1Schema.parse(remaining.json()).consent).toEqual({ kind: 'owner', recipients: [] });
      const deleted = await app.inject({ method: 'DELETE', url: triggerUrl, headers,
        payload: { triggerId, expectedRevision: trigger.revision + 1 } });
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect((await app.inject({ url: consentUrl, headers })).statusCode).toBe(404);
    },
    async admitRun(runId: string, scheduledFor: number, frozen?: {
      acceptedSnapshotEnvelope: string;
      definitionEnvelope: string;
    }) {
      const due = new Date(scheduledFor);
      await db.automationRun.create({ data: {
        id: runId, accountId: fixture.ownerId, linkedAccountId: fixture.ownerId, automationId: fixture.automationId,
        ...encodeAutomationRunCause({ kind: 'trigger', triggerId, triggerKind: 'schedule',
          triggerRevision: trigger.revision, occurredAt: scheduledFor, evidence: { scheduledFor },
          occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }),
        }),
        state: 'running', workflowCustodyState: 'pending', attempt: 1, claimedByMachineId: machine.machineId,
        workflowAcceptedSnapshotEnvelope: frozen?.acceptedSnapshotEnvelope ?? 'private',
        executionInputEnvelope: frozen?.definitionEnvelope,
        leaseExpiresAt: frozen ? new Date(0) : new Date(Date.now() + 60_000),
        scheduledAt: due, dueAt: new Date(Math.min(scheduledFor, Date.now())),
        admittedPresetPlacement: { kind: 'none', chartCheckArtifactId: fixture.chartRef.artifactId },
        assignments: { create: { machineId: machine.machineId, admittedMachineInstallationId: machine.installationId } },
      } });
    },
    tell: (
      runId: string,
      kind: 'noticed' | 'recovered',
      signal?: AbortSignal,
      attempt = 1,
      crossing?: Parameters<typeof client.tellSharedChartCheckRecipients>[0]['crossing'],
    ) => client.tellSharedChartCheckRecipients({
      runId, kind, mode, crossing, machineId: machine.machineId, attempt, ...(signal ? { signal } : {}),
    }),
  };
}


it.each(['action', 'script'] as const)('admits a crossing follow-up for a %s reading without a Data View', async kind => {
  const { validateWorkflowDefinition } = await import('@happier-dev/protocol/workflows/workflowValidationV1');
  const reading: WorkflowDefinitionV1['blocks'][number] = {
    kind: 'action', id: 'reading', report: { kind: 'reading' },
    ...(kind === 'action' ? { actionId: ACTION_INVOKE_ACTION_ID_V1, input: {
      action: { kind: 'literal', value: { pluginId: 'happier.reading.test', localId: 'read' } },
      requiredReadOnly: { kind: 'literal', value: true }, input: { kind: 'literal', value: {} },
    } } : { actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, input: {
      workspace: { kind: 'literal', value: { machineId: 'machine-1', rootPath: '/repo', workspaceId: 'shop', serverId: 'srv_metric_home' } },
      selection: { kind: 'literal', value: { kind: 'named', name: 'latency' } },
      expectedReading: { kind: 'literal', value: { measure: 'latency', unit: 'ms', subject: 'checkout' } },
    } }),
  };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [
    reading,
    { kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
      input: { title: { kind: 'literal', value: 'Latency' }, message: { kind: 'literal', value: 'Latency crossed' } },
      onlyWhen: { kind: 'threshold', direction: 'above', threshold: 35, consecutiveReadings: 1, cooldownMs: 0,
        seasonality: 'none', series: { kind: 'result', producer: { blockId: 'reading', scope: { kind: 'current' } }, path: ['reading'] } } },
    { kind: 'step', id: 'investigate', runWhen: 'always', metricReaction: { name: 'Latency', notifyBlockId: 'notice' },
      document: { text: 'Investigate the crossing.', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
  ] };
  expect(validateWorkflowDefinition(definition).issues).toEqual([]);
  const [, notice, reaction] = definition.blocks;
  if (notice?.kind !== 'action' || reaction?.kind !== 'step' || !notice.onlyWhen || !('series' in notice.onlyWhen)) {
    throw new Error('Expected the adjacent notice and response');
  }
  for (const blocks of [
    [reading, { ...notice, input: { ...notice.input, open: { kind: 'literal', value: { kind: 'data_view', artifactId: 'orders-view', revision: 1 } } } }, reaction],
    [reading, notice, { ...reaction, metricReaction: { name: 'Latency', notifyBlockId: 'notice', crossingInputs: { chart: 'view' } } }],
    [reading, { ...notice, onlyWhen: { kind: 'threshold', direction: 'above', threshold: 35, cooldownMs: 0,
      seasonality: 'none', series: notice.onlyWhen.series } }, reaction],
  ] satisfies WorkflowDefinitionV1['blocks'][]) {
    expect(validateWorkflowDefinition({ ...definition, blocks }).issues).toContainEqual(
      expect.objectContaining({ code: 'invalid_condition', path: '/blocks/2/metricReaction' }));
  }
});

const metricPromptScenarios = (['en', 'ja', 'with-amount-and-other-chip', 'without-chip'] as const).map(metricPrompt => ({
  scenario: { name: `starts with the crossing in its ${metricPrompt} prompt`, kind: 'investigation' as const,
    observed: [[-1, 25], [0, 42], [1, 50], [2, 25], [3, 47]] as const, checks: [] },
  mode: 'e2ee' as const, destination: 'inbox' as const, metricPrompt,
}));

const deliveries = [
  ...metricPromptScenarios,
  { mode: 'plain' as const, chartless: 'action' as const, destination: 'inbox' as const, followUp: 'prompt' as const, restrictedPrompt: true,
    scenario: { ...investigationScenario, name: 'refuses a Restricted computer access to the saved chartless prompt' } },
  { mode: 'plain' as const, chartless: 'action' as const, destination: 'inbox' as const, followUp: 'script' as const, askFirst: true,
    scenario: { ...investigationScenario, name: 'asks at each chartless crossing and honors either script decision' } },
  ...(['plain', 'e2ee'] as const).flatMap(mode => (['action', 'script'] as const).map(chartless => ({
    mode, chartless, destination: 'inbox' as const,
    scenario: { ...investigationScenario, name: `starts an answer for each comparable ${chartless} crossing without a chart` },
  }))),
  { scenario: { ...investigationScenario, name: 'runs the experiment once on a computer crossing' }, mode: 'plain', destination: 'inbox', experiment: true },
  { scenario: { ...investigationScenario, name: 'delivers two missed crossings but runs the selected Workflow for the standing one',
    observed: [[-1, 25], [0, 40], [1, 25], [2, 45], [3, 52]] }, mode: 'plain', destination: 'inbox', ownWorkflow: true },
  ...(['prompt', 'script', 'automation'] as const).map(followUp => ({
    scenario: { ...investigationScenario, name: `runs the saved ${followUp} for a crossing` },
    mode: 'plain' as const, destination: 'inbox' as const, followUp,
  })),
  { scenario: investigationScenario, mode: 'plain', destination: 'inbox' },
  { scenario: investigationScenario, mode: 'e2ee', destination: 'inbox' },
  { scenario: owedInvestigationScenario, mode: 'e2ee', destination: 'inbox' },
  { scenario: investigationWithUnreadableHistoryScenario, mode: 'e2ee', destination: 'inbox' },
  ...catchUpHistoryScenarios.map(scenario => ({ scenario, mode: 'e2ee', destination: 'inbox' } as const)),
  ...alertScenarios.map(scenario => ({ scenario, mode: 'plain', destination: 'email' } as const)),
  { scenario: inboxScenario, mode: 'plain', destination: 'email' },
  { scenario: inboxScenario, mode: 'e2ee', destination: 'phone' },
  { scenario: inboxScenario, mode: 'plain', destination: 'inbox' },
  { scenario: inboxScenario, mode: 'e2ee', destination: 'inbox' },
  { scenario: sharedInboxScenario, mode: 'plain', destination: 'inbox' },
  { scenario: sharedInboxScenario, mode: 'e2ee', destination: 'inbox' },
] as const;

it.each(deliveries)('matches a saved question to $destination for a $mode Account: $scenario.name', async ({ scenario, mode, destination, ...variation }) => {
  // A computer writes its own local time.
  vi.stubEnv('TZ', 'Europe/Berlin');
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const chartless = 'chartless' in variation ? variation.chartless : undefined;
  const ordered = scenario.kind !== 'legacy';
  const granularity = scenario.kind === 'hourly' ? 'hour' : 'day';
  const unit = granularity === 'hour' ? 3_600_000 : 86_400_000;
  const policy = 'priorLook' in scenario && scenario.priorLook === 'fresh-breach'
    ? { kind: 'threshold' as const, direction: 'above' as const, threshold: 55, consecutiveReadings: 1 }
    : 'priorLook' in scenario || scenario === investigationWithUnreadableHistoryScenario
    ? { kind: 'threshold' as const, direction: 'below' as const, threshold: 'streakLookOffsets' in scenario || ('priorLook' in scenario && scenario.priorLook === 'first-breach') ? 50 : 35,
      consecutiveReadings: 'streakLookOffsets' in scenario ? 2 : 1 }
    : scenario.kind === 'hourly'
    ? { kind: 'threshold' as const, direction: 'below' as const, threshold: 50, consecutiveReadings: 1, severeThreshold: 30 }
    : scenario.kind === 'streak'
    ? { kind: 'threshold' as const, direction: 'above' as const, threshold: 15, consecutiveReadings: 2, minimumSampleCount: 7 }
    : scenario.kind === 'catch-up' || scenario.kind === 'details' || scenario.kind === 'retry' || scenario.kind === 'investigation'
      ? { kind: 'threshold' as const, direction: 'above' as const, threshold: 35, consecutiveReadings: 1, severeThreshold: 70 }
      : scenario.kind === 'ordered'
      ? { kind: 'threshold' as const, direction: 'above' as const, threshold: 15, consecutiveReadings: 1, severeThreshold: 30 }
      : { kind: 'anomaly' as const, robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10 };
  const authoredMessage = 'Daily orders changed';
  const shared = scenario === sharedInboxScenario ? await startSharedCheckHome(mode) : null;
  const accountId = shared?.ownerId ?? 'metric-owner';
  const machineId = shared?.machineId ?? 'machine-1';
  const serverIdentityId = 'srv_metric_home';
  const checksInbox = scenario.kind === 'catch-up' || scenario === inboxScenario || destination === 'inbox';
  const hasPhone = scenario === inboxScenario || shared !== null;
  const restrictedPrompt = 'restrictedPrompt' in variation;
  const home = await startNoticeHome(accountId, serverIdentityId, mode, scenario.kind !== 'investigation', restrictedPrompt ? machineId : undefined);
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
    const viewRef = shared?.chartRef ?? { artifactId: 'orders-view', revision: { headerVersion: 1, bodyVersion: 1 } };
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
    const readingIdentity = { pluginId: manifest.id, localId: 'fixture-reading' };
    const reported = projectDaemonContributedActionDefinition(manifest, {
      ...manifest.contributes.actions.find(action => action.id === ANALYTICS_VIEW_ACTION_IDS.readSeries)!,
      id: readingIdentity.localId, inputSchema: { type: 'object', additionalProperties: false },
    });
    const listDefinitions = () => chartless === 'action' ? [readSeries, reported] : [readSeries];
    const basis = { measure: 'orders', subject: 'today', unit: 'orders' };
    let reading: WorkflowReadingV1;
    const scriptWorkspace = { machineId, rootPath: '/repo', workspaceId: 'orders-workspace', serverId: serverIdentityId };
    const reader: WorkflowDefinitionV1['blocks'][number] = chartless === 'action' ? {
      kind: 'action', id: 'series', actionId: ACTION_INVOKE_ACTION_ID_V1, report: { kind: 'reading' }, input: {
        action: { kind: 'literal', value: readingIdentity },
        requiredReadOnly: { kind: 'literal', value: true }, input: { kind: 'object', fields: {} },
      },
    } : chartless === 'script' ? {
      kind: 'action', id: 'series', actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, report: { kind: 'reading' }, input: {
        workspace: { kind: 'literal', value: scriptWorkspace }, selection: { kind: 'literal', value: { kind: 'named', name: 'orders' } },
        expectedReading: { kind: 'literal', value: basis },
      },
    } : {
      kind: 'action', id: 'series', actionId: readSeries.id, input: { viewRef: { kind: 'literal', value: viewRef },
        range: { kind: 'metric_series_range', granularity, seasonality: 'none', previewDays: 30 } },
    };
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
    const experiment = 'experiment' in variation;
    const ownWorkflow = 'ownWorkflow' in variation;
    const followUp = 'followUp' in variation ? variation.followUp : undefined;
    const askFirst = 'askFirst' in variation;
    const approvalArtifactId = 'chartless-script-approval';
    let scriptApproval: ApprovalRequestV2 | null = null;
    const investigation = scenario.kind === 'investigation' && !experiment && !ownWorkflow && !followUp;
    const fixtureAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;
    const childRef = 'b6b846ff-ec80-414c-99b9-f9a14457a29d';
    const commandText = 'console.log(JSON.stringify({revision:process.env.COMMIT,environment:"receipt",runner:"fixture",reading:{kind:"value",measure:"p95",subject:"price",unit:"ms",period:{from:0,to:1},value:Number(process.env.MEASURE),coverage:"complete"}}))';
    const command = JSON.stringify(process.execPath) + " -e '" + commandText + "'";
    const preparedRecipe = bindReviewedExperimentCommandsV1(IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, {
      objective: 'Reduce latency', conditions: [{ kind: 'measure', id: 'speed', name: 'Latency', measure: 'p95', unit: 'ms',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }], measurement: command,
      mode: 'keep_trying', boldness: 'careful', afterRound: 'ask_me', maxTries: 3, maxElapsedMs: 60_000,
    });
    const pictures = {
      before: { address: { artifactId: 'before-caching', bodyVersion: 1 }, width: 640, height: 480 },
      after: { address: { artifactId: 'after-caching', bodyVersion: 1 }, width: 640, height: 480 },
    };
    const pictureReport = { summary: 'Added caching', deliverables: [
      { kind: 'artifact', ...pictures.before.address }, { kind: 'artifact', ...pictures.after.address },
    ] };
    let candidates = 0;
    const measurements: number[] = [];
    const experiments: string[] = [];
    const link = { kind: 'data_view', artifactId: viewRef.artifactId, revision: viewRef.revision.bodyVersion } as const;
    const metricPrompt = 'metricPrompt' in variation ? variation.metricPrompt : undefined;
    const promptIn = metricPrompt === 'ja'
      ? (await import('../../../../ui/sources/text/translations/features/viewChecks.ja')).viewChecks.viewChecks
      : metricPrompt === 'en'
        ? (await import('../../../../ui/sources/text/translations/features/viewChecks.en')).viewChecks.viewChecks : undefined;
    const chartlessPrompts: string[] = [];
    const withAmount = metricPrompt === 'with-amount-and-other-chip';
    const otherRef = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '1');
    const otherToken = formatInlineReferenceTokenV1({ label: numberLabel, ref: otherRef });
    const expectedPrompt = (value: string) => withAmount ? `It was €${value} per month. Compare it with ${otherToken}.`
      : promptIn?.lookPrompt({ name: 'Daily orders', value }) ?? 'Find out what changed.';
    const stepNumber = checkMessage.input[0]!;
    if (stepNumber.kind !== 'result') throw new Error('Expected the checked number');
    const investigate: WorkflowStep = { kind: 'step', id: 'investigate', runWhen: 'always',
      metricReaction: { name: 'Daily orders', notifyBlockId: 'notice' },
      document: { text: metricPrompt ? expectedPrompt(numberToken) : 'Investigate the order count.',
        references: withAmount ? [...checkMessage.document.references,
          { kind: MENTION_KIND_V1.workflowInput, ref: otherRef, label: numberLabel, token: otherToken }]
          : promptIn ? checkMessage.document.references : [],
        attachments: [] },
      input: withAmount ? [stepNumber, { kind: 'literal', value: 'Previous plan' }] : promptIn ? [stepNumber] : [],
      result: { kind: 'text' } };
    const crossingInputs = { observed: 'value', allowed: 'limit', when: 'period', ...(chartless ? {} : { chart: 'view' as const }) } as const;
    const chosenWorkflow: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [
        { name: 'observed', valueType: 'number', required: true },
        { name: 'allowed', valueType: 'number', required: true },
        { name: 'when', valueType: 'json', required: true },
        { name: 'chart', valueType: 'json', required: true },
      ],
      defaults: { agentTarget: fixtureAgent },
      blocks: [{ ...investigate, id: 'my-step', metricReaction: undefined,
        input: Object.keys(crossingInputs).map(name => ({ kind: 'input', name })) }],
      finalOutput: { kind: 'result', producer: { blockId: 'my-step', scope: { kind: 'current' } }, path: [] },
    };
    const ownReaction = { ...investigate.metricReaction!, crossingInputs };
    const promptId = '4bf00e99-d323-4d02-8701-b05929130b94';
    const chosenAutomationId = '874dde09-d23f-402f-a586-531092a4f563';
    const savedChoice: WorkflowDefinitionV1['blocks'][number] | undefined = followUp === 'prompt'
      ? { ...investigate, promptArtifactId: promptId, metricReaction: ownReaction }
      : followUp === 'script' ? { kind: 'action', id: 'follow-up', runWhen: 'always', actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1,
        input: { workspace: { kind: 'literal', value: { machineId, rootPath: '/repo',
          workspaceId: 'orders-workspace', serverId: serverIdentityId } },
          selection: { kind: 'literal', value: { kind: 'named', name: 'orders' } } }, metricReaction: ownReaction }
      : followUp === 'automation' ? { kind: 'action', id: 'follow-up', runWhen: 'always', actionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID,
        input: { automationId: { kind: 'literal', value: chosenAutomationId } },
        metricReaction: investigate.metricReaction }
      : undefined;
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [
        reader,
        { kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
          input: { title: { kind: 'literal', value: 'Orders alert' }, message: granularity === 'hour' || scenario.kind === 'catch-up' ? checkMessage : { kind: 'literal', value: authoredMessage },
            ...(chartless ? {} : { open: { kind: 'literal', value: link } }),
            ...(destination === 'email' ? { channelDestinations: { kind: 'literal' as const, value: [{
              channelId: email.channelId, destination: { ...email.destination,
                newThread: { recipients: ['person@example.com'], subject: 'Happier health alert' } } }] } } : {}),
            ...(destination === 'phone' ? { channels: { kind: 'literal' as const, value: [BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID] } } : {}) },
          onlyWhen: { series: { kind: 'result', producer, path: chartless ? ['reading'] : [] },
            ...(chartless ? { notifyOnMissingUpdates: true } : {}),
            seasonality: 'none', cooldownMs: 7 * 86_400_000, ...policy } },
        ...(experiment ? [{ kind: 'workflow' as const, id: 'experiment', workflowRef: childRef, runWhen: 'always' as const,
          metricReaction: investigate.metricReaction,
          input: Object.fromEntries(Object.entries(preparedRecipe.inputs).map(([name, value]) => [name, { kind: 'literal' as const, value }])) }]
          : ownWorkflow ? [{ kind: 'workflow' as const, id: 'follow-up', workflowRef: childRef, runWhen: 'always' as const,
            metricReaction: ownReaction, input: {} }]
          : savedChoice ? [savedChoice] : investigation ? [investigate] : []),
      ] };
    const requesterAccountId = experiment || ownWorkflow ? 'check-requester-account' : accountId;
    const authorization = { admittedPermissionCeiling: 'default' as const, principal: (!chartless && investigation) || experiment || ownWorkflow
      ? { kind: 'api' as const, accountId: requesterAccountId, principalId: 'saved-check-requester', credentialId: 'approval-credential' }
      : { kind: 'host' as const } };
    const executionTarget = { kind: 'session' as const };
    const automationId = shared?.automationId ?? 'orders-check';
    const triggerId = shared?.triggerId ?? 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const accept = async (definition: WorkflowDefinitionV1, runId: string) => {
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
        ...(experiment ? { roleSelection: { defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(fixtureAgent) } } } : {}), context: {
        source: { kind: 'automation', automationId,
          ...(chartless ? { inlineSavedBy: { kind: 'person' as const, accountId } } : {}) }, inputs: {}, machineId, executionTarget,
        ...(chartless ? { origin: { kind: 'direct', authenticatedStarterV1: {
          requestRef: runId, requester: { serverId: serverIdentityId, accountId },
        } } } : {}),
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }, authorization,
      }, admission: { kind: 'trigger', workDepth: 0,
        admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
          caller: { kind: 'originless', runId, runDepth: 0 }, baseline: { machineId, directory: '/repo' },
          ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
          workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling,
        }),
      }, effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childRef
          ? { sourceKey: childRef, definition: ownWorkflow ? chosenWorkflow : preparedRecipe.definition } : null,
        readActionContract: async id => freezeWorkflowActionContractV1(id === readSeries.id ? readSeries
          : actionSpecToActionDefinitionV1(getActionSpec(experiment || followUp || chartless ? ActionIdSchema.parse(id) : NOTIFICATION_NOTIFY_ME_ACTION_ID))) } });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      return accepted.snapshot;
    };
    const snapshot = await accept(definition, automationId);
    const definitionEnvelope = shared && mode === 'plain' ? JSON.stringify({
      t: 'plain', v: AutomationStoredWorkflowDefinitionV2Schema.parse({
        inlineDefinition: definition, workspace: { directory: '/repo' }, executionTarget,
      }),
    }) : undefined;

    const notificationDeps = createCliNotificationActionDeps({
      credentials, serverHttpBaseUrl, resolvePluginNotifications: () => runtime.registry.pluginNotifications,
    }, async ({ actionId }) => {
      if (actionId !== 'workflow.run.get') throw new Error(`Unexpected ${actionId}`);
      return {};
    });
    const notify = vi.spyOn(notificationDeps, 'notificationsNotifyMe');
    let seriesUnavailable = false;
    const starts: { runId?: string; input: unknown }[] = [];
    const metricPrompts: { text: string; displayText?: string }[] = [];
    let retainedStepText: string | undefined;
    let followUpResult: unknown;
    const scriptOperation = ActionOperationSnapshotV1Schema.parse({ version: 1, revision: 1, operationId: 'orders-script',
      actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, state: 'accepted', scope: { accountId, machineId }, title: 'Run orders script',
      createdAt: 1, cancellation: 'supported', domainRef: { kind: 'projectCommand', purpose: 'script',
        serverId: serverIdentityId, machineId, workspaceRefId: 'orders-workspace', cwd: '/repo' } });
    const restrictedPromptExecutor = home.restrictedToken ? createActionExecutor(createCliActionDeps({
      token: home.restrictedToken, credentials: { token: home.restrictedToken, encryption: null },
      sessionId: '', mode: 'plain', ctx: null, serverId: serverIdentityId, serverHttpBaseUrl,
    })) : null;
    const executorDeps = { ...createUnavailableActionTransportDeps(), ...notificationDeps,
      ...(askFirst || chartless === 'script' ? {
        projectDefinitionAction: async () => ({
          definition: { basis: { kind: 'present', hash: '0'.repeat(64) }, document: readProjectManifestDocument(
            JSON.stringify({ version: 1, scripts: { orders: { source: { kind: 'command', command: 'print-orders' }, ...(chartless === 'script' ? { report: { kind: 'reading' } } : {}) } } })) },
          detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
        }),
        projectWorkerAction: async () => ({ status: 'ready', revision: 'absent', provenance: 'default',
          preference: { enabled: false, unavailable: 'fail', allowAdHoc: false, scriptOverrides: {} } }),
      } : {}),
      ...(askFirst ? {
        approvalsCreate: async ({ request }) => {
          scriptApproval = ApprovalRequestV2Schema.parse(request);
          return { artifactId: approvalArtifactId };
        },
        approvalsGet: async () => scriptApproval,
        approvalsUpdate: async ({ request }) => {
          scriptApproval = ApprovalRequestV2Schema.parse(request);
          return { ok: true as const };
        },
        isApprovalExecutionOriginCurrent: async () => true,
      } : {}),
      ...(followUp === 'prompt' ? { promptDocGet: ({ artifactId, signal }) => readPromptDocInLibrary({ artifactId, signal,
        store: { read: async id => id === promptId ? { id, revision: { headerVersion: 1, bodyVersion: 2 },
          header: { v: 1, kind: 'prompt_doc.v2', title: 'Saved orders' },
          body: JSON.stringify({ v: 1, markdown: 'Read the saved orders prompt', createdAtMs: 1, updatedAtMs: 2 }) } : null } }) } : {}),
      ...(followUp === 'script' || chartless === 'script' ? { projectAction: async ({ actionId, input }) => {
        expect(actionId).toBe(PROJECT_SCRIPT_RUN_ACTION_ID_V1);
        const project = ProjectScriptRunInputV1Schema.parse(input);
        if (followUp === 'script') starts.push({ input: project.scriptInput });
        else expect(project).toMatchObject({ workspace: scriptWorkspace, report: { kind: 'reading' }, expectedReading: basis });
        return { operation: scriptOperation };
      } } : {}),
      ...(followUp === 'automation' ? { workflowAction: async request => {
        if (request.actionId !== WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID) throw new Error('Unexpected Workflow action');
        starts.push({ input: request.input });
        return { run: { id: 'run-manual', automationId: request.input.automationId, revision: 1, triggerId: null,
          triggerRetired: false, state: 'queued', cause: { kind: 'manual', invokedAt: 1 }, dueAt: 1, claimedAt: null,
          startedAt: null, finishedAt: null, claimedByMachineId: null, leaseExpiresAt: null, attempt: 0, errorCode: null,
          producedSessionId: null, executionDispatchState: null, executionAttempt: 0, replyHandoffState: 'none',
          replyHandoffAttempt: 0, replyHandoffDueAt: null, createdAt: 1, updatedAt: 1 } };
      } } : {}),
      ...(experiment ? { machineCommandRun: async (request: { command: string }, context) => {
        expect(context.actionCaller).toMatchObject({ kind: 'workflowRun', authorization: {
          principal: { kind: 'api', accountId: requesterAccountId },
        } });
        expect(request.command).toBe(command);
        const value = candidates ? 3 : 9;
        const stdout = execFileSync(process.execPath, ['-e', commandText], { encoding: 'utf8',
          env: { ...process.env, MEASURE: String(value), COMMIT: (candidates ? 'b' : 'a').repeat(40) } });
        measurements.push(value);
        return { exitCode: 0, stdout, stderr: '', report: JSON.parse(stdout) };
      } } : {}),
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction: async request => ({ ok: true, result: request.action.localId === readingIdentity.localId
        ? reading : seriesUnavailable
        ? { unavailable: 'series_unavailable', provenance: { queryRef: {} } }
        : await invokeView(ANALYTICS_VIEW_ACTION_IDS.readSeries, request.input as JsonValue) }) } satisfies Parameters<typeof createActionExecutor>[0];
    const executor = createActionExecutor(executorDeps);
    let alertConditionStates: WorkflowProgressEnvelopeV1['alertConditionStates'];
    let checkReading: WorkflowProgressEnvelopeV1['checkReading'];
    let noticeSettlement: { lifecycle: string; reason?: string } | undefined;
    const sealedRoots = new Map<string, { recordId: string; contentEnvelope: string; key: Uint8Array; state: 'failed' | 'succeeded' }>();
    const sharedClaims = new Map<string, { sharedChartCheckArtifactId?: string }>();
    const runAt = async (runId: string, scheduledFor: number, beforeResume?: () => void, afterClaim?: () => Promise<void>) => {
      const frozen = definitionEnvelope ? {
        definitionEnvelope,
        acceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot,
        })),
      } : undefined;
      await shared?.admitRun(runId, scheduledFor, frozen);
      const claim = frozen && shared ? await shared.claim(runId) : undefined;
      if (claim) sharedClaims.set(runId, claim.run);
      const coordination = claim ? toWorkflowClaimForCoordination(claim) : undefined;
      await afterClaim?.();
      if (claim) await shared?.startExecution(runId, claim.run.attempt);
      const storage = createInMemoryWorkflowCoordinatorStore();
      let interrupted = false;
      const stopsAfterDelivery = runId === 'crossing-delivered-before-stop';
      const store = {
        ...storage,
        async commitFact(fact: Parameters<typeof storage.commitFact>[0]) {
          const result = await storage.commitFact(fact);
          const pendingCrossing = runId === 'crossing-refused' && result.blockId === '$root'
            && fact.alertConditionStates?.notice?.reaction?.evidence;
          if (!interrupted && pendingCrossing) {
            // Persist the observation at the interruption boundary, before Notify can settle it.
            const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId,
              recordId: result.recordId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' };
            const runDataKey = randomBytes(32);
            const envelope = sealWorkflowProgressStoredEnvelopeV1({
              ...(mode === 'e2ee' ? { mode, runDataKey, randomBytes } : { mode }), binding,
              progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: result.path,
                attempt: '0', logicalInvocationRecordId: result.recordId,
                alertConditionStates: result.alertConditionStates,
                ...(result.checkReading ? { checkReading: result.checkReading } : {}),
              },
            });
            expect(openWorkflowProgressStoredEnvelopeV1({ mode, binding, envelope,
              ...(mode === 'e2ee' ? { runDataKey } : {}),
            })).toMatchObject({ kind: 'available', content: {
              alertConditionStates: { notice: { reaction: { evidence: pendingCrossing, untold: { copy: {
                kind: 'threshold', latest: { value: String(pendingCrossing.value) },
              } } } } },
            } });
          }
          if (!interrupted && (pendingCrossing || ((beforeResume || stopsAfterDelivery) && result.blockId === 'notice'
            && result.lifecycle === 'completed' && result.execution?.kind === 'action'))) {
            interrupted = true;
            throw new WorkflowRuntimeInterruption();
          }
          return result;
        },
      };
      const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      store.records.set(rootKey, { key: rootKey, recordId: rootKey, runId, blockId: '$root', path: { blockId: '$root', scope: [] },
        memberOrdinal: '0', attempt: 0, acceptedAtMs: scheduledFor, lifecycle: 'running', ...(alertConditionStates ? { alertConditionStates } : {}) });
      const workflowExecutor = experiment ? createActionExecutor({ ...executorDeps, workflowAction: async request => {
        if (!('runId' in request.input) || request.input.runId !== runId) throw new Error('Unexpected Workflow Run');
        if (request.actionId === 'workflow.run.get') {
          return {
            run: createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: accountId, machineId,
              origin: { kind: 'automation', automationId } }),
            callerAccess: { canEdit: true }, definition: snapshot.definition, authoredDefinition: snapshot.authoredDefinition,
            acceptedContext: WorkflowRunAcceptedContextV1Schema.parse({
              startedBy: snapshot.startedBy, source: snapshot.source, inputs: snapshot.inputs, machineId: snapshot.machineId,
              executionTarget: snapshot.executionTarget, workspaceTarget: snapshot.workspaceTarget,
              materializedLeaves: snapshot.materializedLeaves, frozenChildren: snapshot.frozenChildren,
            }),
            checkpoint: null,
          };
        }
        if (request.actionId === 'workflow.run.invocations.get') {
          const row = await store.readInvocationBindingRow(request.input.invocationId);
          if (!row) throw new Error('Unknown retained invocation');
          return { invocation: { ...row, parentRevision: 0 } };
        }
        if (request.actionId !== 'workflow.run.invocations.list') throw new Error('Unexpected Workflow action');
        const { invocationId, parentRecordId, parentRecordIds, memberOrdinal } = request.input;
        const rows = await Promise.all((invocationId === undefined ? store.list().map(row => row.recordId) : [invocationId])
          .map(id => store.readInvocationBindingRow(id)));
        const details = rows.flatMap(row => row?.index.runId === runId
          && (parentRecordId === undefined || row.index.parentRecordId === parentRecordId)
          && (parentRecordIds === undefined || row.index.parentRecordId !== null && parentRecordIds.includes(row.index.parentRecordId))
          && (memberOrdinal === undefined || row.index.memberOrdinal === memberOrdinal)
          ? [{ ...row, parentRevision: 0 }] : []);
        return { invocations: details.map(row => row.index), parentRevision: 0, invocationDetails: details };
      } }) : executor;
      const coordinator = createTestWorkflowCoordinator({ store,
        readSavedPrompt: async (artifactId, signal) => {
          const result = await (restrictedPromptExecutor ?? executor).execute('prompt_doc.get', { artifactId }, {
            surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' }, bypassApprovals: true, signal,
          });
          if (!result.ok) throw createActionExecuteFailureError(result);
          return PromptDocReadResultV1Schema.parse(result.result).markdown;
        },
        ...(shared && (!coordination || coordination.sharedChartCheckArtifactId === viewRef.artifactId)
          ? { tellSharedChartCheckRecipients: ({ runId, kind, crossing, signal }) => shared.tell(runId, kind, signal, coordination?.attempt, crossing) }
          : {}),
        resolveWorkspace: experiment ? createCoordinatorWorkspaceResolver({
          projectWorkspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' },
          originalCommittedRevision: 'a'.repeat(40), store,
          scm: { verifyRecordedWorkspace: async () => 'available',
            realizeWorktree: async () => ({ directory: '/repo/candidate', checkoutRootPath: '/repo/candidate', branchName: 'candidate' }) },
        }) : async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
        executeStep: async ({ authorization: admitted, input, step, beforeInputAdmission,
          execution, executionTarget: target, invocationRecordId, onInputAccepted }) => {
          if (experiment) {
            expect(admitted).toEqual(snapshot.authorization);
            if (step.id === 'check-candidate' || step.id === 'check-confirmation') {
              expect(input.values[0]).toMatchObject({
                conditions: [expect.objectContaining({ id: 'measurement-basis' })],
              });
              expect(target.kind).toBe('detached_run');
              expect(execution.permissionMode).toBe('read-only');
              await beforeInputAdmission();
              await onInputAccepted({
                kind: 'detached_run', runId: `checker-${invocationRecordId}`, localInputId: `input-${invocationRecordId}`,
                runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(execution),
              });
              const result: JsonValue = {
                answers: [{ conditionId: 'measurement-basis', status: 'met', reason: 'Measures the same price workload' }],
              };
              return { kind: 'completed', resultEncoding: 'typed', result };
            }
            expect(step.id).toBe('build');
            await beforeInputAdmission();
            candidates++;
            experiments.push(runId);
            return { kind: 'completed', resultEncoding: 'typed', result: {
                idea: 'Cache prices', change: 'Added caching', lesson: 'Cache per currency',
              report: pictureReport, pictures,
            } };
          }
          if (ownWorkflow) {
            expect(step.id).toBe('my-step');
            expect(admitted).toEqual(authorization);
            starts.push({ runId, input: input.values });
            return { kind: 'completed', result: 'Checked' };
          }
          expect(step.id).toBe('investigate');
          if (followUp === 'prompt') expect(input.text).toContain('Read the saved orders prompt');
          expect(admitted).toEqual(snapshot.authorization);
          if (chartless) {
            chartlessPrompts.push(input.text);
            expect(input.text).not.toContain('Chart:');
          } else expect(input.text).toContain('orders-view');
          if (investigation) {
            expect(input.text).toMatch(/For period .* the number was/);
            expect(input.text).toContain('You wanted to know');
            expect(input.text.split('\n\n').find(part => part.startsWith('For '))).not.toContain('{');
          }
          starts.push({ runId, input: input.values });
          if (metricPrompt) metricPrompts.push({ text: input.text, displayText: input.displayText });
          return { kind: 'completed', result: 'Investigated' };
        },
        action: { executor: workflowExecutor,
          ...(followUp === 'script' || chartless === 'script' ? {
            observeOperation: async operation => {
              expect(operation.operationId).toBe(scriptOperation.operationId);
              return ActionOperationSnapshotV1Schema.parse({ ...scriptOperation, state: 'succeeded', startedAt: 2, settledAt: 3,
                result: chartless === 'script' ? { report: { revision: 'a'.repeat(40), environment: 'receipt', runner: 'fixture', reading } }
                  : { checked: 'orders' } });
            },
          } : {}),
          buildContext: async execution => {
          const homeContext = { runtimeAccountId: accountId, serverId: serverIdentityId, serverIdentityId,
            ...(askFirst ? { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
              actions: { [PROJECT_SCRIPT_RUN_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } },
            }) } : chartless ? { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) } : { bypassApprovals: true }),
          };
          if (chartless || (!investigation && !experiment && !ownWorkflow)) return { ...buildWorkflowActionContext(execution), ...homeContext,
            ...(followUp === 'automation' || chartless ? {
              externalActionTarget: { kind: 'machine' as const, machineId, project: { machineId, directory: execution.workspace.directory } },
              sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
              agentStartContext: { caller: { kind: 'originless' as const, runId: execution.runId, runDepth: execution.workDepth },
                baseline: { machineId, directory: execution.workspace.directory }, ledSubtreeSessionIds: [], roles: {},
                callerPermissionCeiling: execution.authorization.admittedPermissionCeiling, workDepthLimit: 4 },
            } : {}),
          };
          // The coordinator fixture starts with an admitted requester and supplies the Home transport context.
          const { source, automationCause } = execution;
          if (source?.kind !== 'automation' || !automationCause) throw new Error('Missing admitted check cause');
          return { ...homeContext, surface: 'agent', authority: 'account_automation',
            ...(experiment ? { externalActionTarget: { kind: 'machine' as const, machineId,
              project: { machineId, directory: execution.workspace.directory } } } : {}),
            actionCaller: {
              kind: 'workflowRun', runId: execution.runId, authorization: execution.authorization,
              automation: { automationId: source.automationId, cause: automationCause },
            },
          };
        },
          observeRun: async () => { throw new Error('No detached Run expected'); } } });
      const run = () => coordinator.run({ runId, definition: snapshot.definition, inputs: {}, executionTarget, authorization: snapshot.authorization,
        source: snapshot.source, origin: snapshot.origin, materializedLeaves: snapshot.materializedLeaves, frozenChildren: snapshot.frozenChildren,
        automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1,
          occurredAt: scheduledFor, evidence: { scheduledFor }, occurrenceKey: 'A'.repeat(43) }) });
      const savedMessage = () => {
        const notice = [...store.records.values()].find(record => record.blockId === 'notice');
        return notice?.execution?.kind === 'action' ? notice.execution.input?.message : undefined;
      };
      if (beforeResume) {
        await expect(run()).rejects.toThrow(WorkflowRuntimeInterruption);
        const admittedMessage = savedMessage();
        if (scenario.kind === 'retry') expect(admittedMessage).toBe(authoredMessage);
        beforeResume();
        const result = await run();
        expect(result.state, JSON.stringify([result, store.list()])).toBe('succeeded');
        expect(savedMessage()).toBe(admittedMessage);
        if (ownWorkflow) {
          const [item] = (await home.readInbox()).items;
          const entry = await home.openNotice(item!.artifactId);
          expect(entry.source).toMatchObject({ open: link, check: { automationId, triggerId } });
          expect(store.list().find(row => row.runId === runId && row.blockId === 'follow-up' && row.path.scope.length === 0))
            .toMatchObject({ lifecycle: 'completed', result: 'Checked' });
        }
        alertConditionStates = store.records.get(rootKey)?.alertConditionStates;
        checkReading = store.records.get(rootKey)?.checkReading;
        return admittedMessage;
      }
      if (runId === 'crossing-refused') {
        await expect(run()).rejects.toThrow(WorkflowRuntimeInterruption);
        expect(starts).toHaveLength(0);
        expect((await home.readInbox()).items).toHaveLength(0);
      }
      if (stopsAfterDelivery) await expect(run()).rejects.toThrow(WorkflowRuntimeInterruption);
      else {
        const result = await run();
        if (askFirst && (runId === 'chartless-2' || runId === 'chartless-5')) {
          const approved = runId === 'chartless-2';
          expect(result, JSON.stringify(result)).toMatchObject({ state: 'paused', reason: 'approval_required' });
          expect(scriptApproval).toMatchObject({ actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, status: 'open',
            actionArgs: { scriptInput: { observed: approved ? 50 : 47, allowed: 35,
              when: { from: scheduledFor - unit, to: scheduledFor } } },
            executionOriginV1: { caller: { kind: 'workflowRun', runId } },
          });
          expect(starts).toHaveLength(approved ? 0 : 1);
          const decision = await executor.execute('approval.request.decide', {
            artifactId: approvalArtifactId, decision: approved ? 'approve' : 'reject',
          }, { surface: 'ui', authority: 'present_user', serverId: serverIdentityId, serverIdentityId, runtimeAccountId: accountId });
          expect(decision.ok, JSON.stringify(decision)).toBe(true);
          const resumed = await run();
          if (approved) {
            expect(resumed, JSON.stringify(resumed)).toMatchObject({ state: 'succeeded' });
          } else {
            expect(store.list().find(row => row.blockId === 'follow-up')).toMatchObject({ lifecycle: 'failed', reason: 'approval_rejected' });
          }
        } else if (experiment && runId === 'experiment-crossing') {
          const checker = store.list().find(row => row.blockId === 'check-candidate');
          expect(checker).toMatchObject({
            lifecycle: 'completed', execution: { kind: 'detached_run', runtimeSelection: { permissionMode: 'read-only' } },
            result: { answers: [{ conditionId: 'measurement-basis', status: 'met' }] },
          });
          expect(result, JSON.stringify(store.list().map(row => [row.blockId, row.lifecycle, row.reason]))).toMatchObject({ state: 'waiting_for_review' });
          expect(measurements).toEqual([9, 3]);
          const builder = store.list().find(row => row.blockId === 'build');
          expect(store.list().find(row => row.blockId === 'settle-candidate')?.result).toMatchObject({
            check: { invocation: { runId, invocationRecordId: checker?.recordId } },
            reportInvocation: { runId, invocationRecordId: builder?.recordId },
            pictures,
          });
          const crossing = store.list().find(row => row.blockId === '$root')?.alertConditionStates?.notice?.reaction?.evidence;
          const child = store.list().find(row => row.blockId === 'experiment' && row.container?.kind === 'body');
          expect(crossing).toBeDefined();
          expect(child?.container).toMatchObject({ frameInputs: { crossing }, kind: 'body' });
          const waiting = store.list().find(row => row.blockId === 'ask-me' && row.lifecycle === 'waiting_for_review');
          if (!waiting) throw new Error('Expected the experiment to wait for an answer');
          await store.commitFact({ key: waiting.key, lifecycle: 'completed', result: 'finish',
            review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
          const resumed = await run();
          expect(resumed, JSON.stringify(resumed)).toMatchObject({ state: 'succeeded' });
        } else if (restrictedPrompt && runId === 'chartless-2') {
          // The production coordinator makes this terminal for a Restricted credential.
          expect(result).toMatchObject({ state: 'interrupted', reason: 'prompt_doc_not_found' });
        } else if (runId === 'crossing-refused') {
          expect(result).toMatchObject({ state: 'failed', reason: 'notification_delivery_unavailable' });
        } else if (runId === 'source-failed') {
          expect(result).toMatchObject({ state: 'failed' });
        } else {
          expect(result, JSON.stringify(store.list().map(row => [row.blockId, row.lifecycle, row.reason]))).toMatchObject({ state: 'succeeded' });
        }
      }
      const root = store.records.get(rootKey);
      alertConditionStates = root?.alertConditionStates;
      checkReading = root?.checkReading;
      noticeSettlement = [...store.records.values()].find(record => record.blockId === 'notice');
      retainedStepText = metricPrompt ? store.list().find(row => row.blockId === 'investigate')?.input?.document.text : undefined;
      if (followUp && runId === 'mine-crossing') {
        followUpResult = store.list().find(row => row.blockId === (followUp === 'prompt' ? 'investigate' : 'follow-up'))?.result;
      }
      if ((investigation || checksInbox) && root) {
        const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId, recordId: root.recordId,
          sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' };
        const key = randomBytes(32);
        const envelope = sealWorkflowProgressStoredEnvelopeV1({
          ...(mode === 'e2ee' ? { mode, runDataKey: key, randomBytes } : { mode }), binding,
          progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: root.path,
            attempt: '0', logicalInvocationRecordId: root.recordId, alertConditionStates, checkReading: root.checkReading },
        });
        expect(envelope.t).toBe(mode === 'e2ee' ? 'encrypted' : 'plain');
        if (mode === 'e2ee') {
          expect(JSON.stringify(envelope)).not.toContain('orders-view');
          expect(openWorkflowProgressStoredEnvelopeV1({ mode, binding, envelope })).toEqual({ kind: 'materialUnavailable' });
          sealedRoots.set(runId, { recordId: root.recordId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(envelope), key,
            state: runId === 'source-failed' ? 'failed' : 'succeeded' });
        }
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode, binding, envelope, ...(mode === 'e2ee' ? { runDataKey: key } : {}) });
        if (opened.kind !== 'available') throw new Error(opened.kind);
        alertConditionStates = opened.content.alertConditionStates;
        checkReading = opened.content.checkReading;
      }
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

    if (chartless) {
      const look = async (offset: number, value: number | null) => {
        const to = jump + offset * unit;
        const period = { from: to - unit, to };
        reading = value === null ? { kind: 'series', ...basis, period, series: {
          periods: [], missingPeriods: [period], provenance: { queryRef: 'orders', completeness: { complete: true } },
        } } : { kind: 'value', ...basis, period, value, coverage: 'complete' };
        const before = notify.mock.calls.length;
        await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt(`chartless-${offset}`, to));
        return { period, delivered: notify.mock.calls.length - before, evidence: alertConditionStates?.notice?.reaction?.evidence };
      };
      expect(await look(0, 40)).toMatchObject({ delivered: 1, evidence: undefined });
      expect(starts).toHaveLength(0);
      await look(1, 25);
      const first = await look(2, 50);
      expect(first.delivered).toBe(1);
      expect(first.evidence).toMatchObject({ value: 50, limit: 35, period: first.period });
      expect(first.evidence).not.toHaveProperty('link');
      if (restrictedPrompt) {
        expect(home.refusedArtifacts).toEqual([promptId]);
        expect(starts).toHaveLength(0);
        return;
      }
      expect(starts).toHaveLength(1);
      if (askFirst) {
        expect(starts).toEqual([{ input: { observed: 50, allowed: 35, when: first.period } }]);
      } else {
        expect(chartlessPrompts[0]).toContain('the number was 50');
        expect(chartlessPrompts[0]).toContain('35');
      }
      expect((await look(3, 52)).delivered).toBe(0);
      await look(4, 25);
      const second = await look(5, 47);
      expect(second.delivered).toBe(1);
      expect(second.evidence).toMatchObject({ value: 47, limit: 35, period: second.period });
      expect(starts).toHaveLength(askFirst ? 1 : 2);
      if (!askFirst) expect(chartlessPrompts[1]).toContain('the number was 47');
      expect((await look(6, null)).delivered).toBe(1);
      expect(checkReading).toMatchObject({ outcome: 'failed', reason: 'missing_updates', told: { title: 'Orders alert stopped updating' } });
      expect((await look(7, null)).delivered).toBe(0);
      expect(starts).toHaveLength(askFirst ? 1 : 2);
      return;
    }
    if (experiment) {
      const look = (label: string, offset: number) => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt(label, jump + offset * unit));
      await look('experiment-baseline', 0);
      expect(experiments).toEqual([]);
      await look('experiment-crossing', 1);
      expect(experiments).toEqual(['experiment-crossing']);
      const finishedMeasurements = [...measurements];
      await look('experiment-replayed-crossing', 1);
      expect(experiments).toEqual(['experiment-crossing']);
      expect(measurements).toEqual(finishedMeasurements);
      return;
    }
    if (ownWorkflow) {
      const look = (label: string, offset: number, beforeResume?: () => void) =>
        runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt(label, jump + offset * unit, beforeResume));
      await look('mine-baseline', 0);
      expect(starts).toEqual([]);
      const message = await look('mine-after-pause', 4, () => {});
      expect(message).toEqual(expect.stringContaining('Also 40'));
      expect(starts).toEqual([{ runId: 'mine-after-pause', input: [45, 35,
                { from: jump + 2 * unit, to: jump + 3 * unit },
        { ...link, chart: expect.objectContaining({ points: expect.arrayContaining([
          { periodStart: jump + 2 * unit, periodEnd: jump + 3 * unit, value: 45 },
        ]) }) }] }]);
      const notices = home.noticeWrites();
      expect(notices).toBeGreaterThan(0);
      await look('mine-same-crossing', 4);
      expect(starts).toHaveLength(1);
      expect(home.noticeWrites()).toBe(notices);
      return;
    }
    if (followUp) {
      const look = (label: string, offset: number) =>
        runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt(label, jump + offset * unit));
      await look('mine-baseline', 0);
      expect(starts).toHaveLength(0);
      await look('mine-crossing', 1);
      const reading = { observed: 40, chart: { ...link, chart: expect.objectContaining({
        points: expect.arrayContaining([{ periodStart: jump, periodEnd: jump + unit, value: 40 }]),
      }) }, when: { from: jump, to: jump + unit }, allowed: expect.any(Number) };
      expect(starts).toEqual([
        followUp === 'prompt' ? { runId: 'mine-crossing', input: expect.arrayContaining([reading]) }
          : followUp === 'script' ? { input: reading }
          : { input: { automationId: chosenAutomationId, idempotencyKey: expect.any(String) } },
      ]);
      if (followUp === 'prompt') expect(followUpResult).toBe('Investigated');
      else if (followUp === 'script') expect(followUpResult).toMatchObject({ operation: { result: { checked: 'orders' } } });
      else expect(followUpResult).toMatchObject({ run: { id: 'run-manual', automationId: chosenAutomationId } });
      await look('mine-replayed-crossing', 1);
      expect(starts).toHaveLength(1);
      return;
    }
    if (investigation) {
      const look = (label: string, offset: number) => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt(label, jump + offset * unit));
      const createHistory = (secret: Uint8Array) => {
        const contentRoot = deriveAccountContentRootV2(secret);
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
          material: { type: 'legacy', secret, contentRoot } });
        const witness = { mode: 'e2ee' as const, version: 2, contentKeyFingerprint:
          convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) };
        const retained = new Map<string, ReturnType<typeof createWorkflowRunStorageTestkit>>();
        const retainRoot = async (runId: string, key: 'available' | 'waiting' | 'lost') => {
          const root = sealedRoots.get(runId);
          if (!root) throw new Error(`Missing sealed root for ${runId}`);
          const dataEncryptionKey = key !== 'lost' ? createWorkflowRunBirthKeysV1({ contentRoot, dataKey: root.key,
            homeId: serverIdentityId, runId, randomBytes }).dataEncryptionKey : null;
          const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId, origin: { kind: 'automation', automationId },
            keyCensus: { ...createPlainWorkflowRunKeyCensusFixture({ runId, accountId }), encryptionMode: 'e2ee',
              ownerAccountCurrentness: witness, dataEncryptionKey, callerDataEncryptionKey: key === 'available' ? dataEncryptionKey : null } });
          await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'opaque-checkpoint',
            rootInvocation: { id: root.recordId, contentEnvelope: root.contentEnvelope } });
          await storage.execute({ operation: 'transition', runId, expectedRevision: storage.run().revision, state: root.state });
          retained.set(runId, storage);
        };
        const historyReads: string[] = [];
        const definitions = createWorkflowDefinitionActions({
          artifactStore: { list: unused, read: unused, create: unused, update: unused, delete: unused },
          encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unused,
        });
        const historyExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
          workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions,
            runs: createWorkflowAccountRunActionOwner({ definitions, resolveAccountId: async () => accountId,
              resolveEncryption: async () => ({ kind: 'available', witness, material }), normalizeAbsolutePath: path => path, randomBytes,
              storage: { execute: async operation => {
                if (operation.operation === 'list') {
                  return { projection: 'membership', runs: [...retained.values()].reverse().map(storage => storage.run()) };
                }
                const prior = typeof operation.runId === 'string' ? retained.get(operation.runId) : undefined;
                if (!prior) throw new Error(`Unexpected history operation ${operation.operation}`);
                if (operation.operation === 'invocations.list') historyReads.push(prior.run().id);
                return prior.execute(operation);
              } },
            }),
          }),
        });
        const historyContext = { surface: 'cli' as const, authority: 'account_automation' as const,
          runtimeAccountId: accountId, serverId: serverIdentityId, actionCaller: { kind: 'host' as const }, bypassApprovals: true };
        const readRetainedAlertHistory = () =>
          readPriorWorkflowAlertHistory({ automationId, triggerId, actionExecutor: historyExecutor, context: historyContext });
        const lookThroughHistory = async (label: string, offset: number) => {
          const prior = await readRetainedAlertHistory();
          if (prior.kind === 'unavailable') throw Object.assign(new Error(prior.reason), { code: prior.reason });
          alertConditionStates = prior.kind === 'found' ? prior.states : undefined;
          await look(label, offset);
        };
        return { retainRoot, historyReads, lookThroughHistory, readRetainedAlertHistory };
      };
      if (metricPrompt) {
        await look('healthy', 0);
        // Catch up across two bad periods: the live series ends at 50, while the response belongs to 42.
        await look('first-crossing', 2);
        await look('normal-again', 3);
        await look('second-crossing', 4);
        expect(starts.map(start => start.runId)).toEqual(['first-crossing', 'second-crossing']);
        for (const [index, value] of ['42', '47'].entries()) {
          expect(metricPrompts[index]?.text.split('\n\n')[0]).toBe(expectedPrompt(value));
          expect(metricPrompts[index]?.displayText).toBe(expectedPrompt(value));
          if (promptIn || withAmount) expect(starts[index]?.input).toEqual([
            Number(value), ...(withAmount ? ['Previous plan'] : []), expect.objectContaining({ value: Number(value) }),
          ]);
          if (withAmount) expect(metricPrompts[index]?.text).toContain('Previous plan');
        }
        expect(retainedStepText).toBe(expectedPrompt('47'));
        expect(investigate.document.text).toBe(expectedPrompt(numberToken));
        return;
      }
      const history = mode === 'e2ee' && credentials.encryption ? createHistory(credentials.encryption.secret) : null;
      if ('priorLook' in scenario) {
        if (!history) throw new Error('Expected encrypted Run history');
        const writesBeforeFirstReading = home.noticeWrites();
        await look('first-reading', 0);
        await history.retainRoot('first-reading', 'available');
        expect(starts).toHaveLength(0);
        if (scenario.priorLook === 'first-breach') {
          expect(checkReading).toMatchObject({ outcome: 'crossed', value: 44, limits: [50] });
          const firstNotices = (await home.readInbox()).items;
          expect(firstNotices).toHaveLength(1);
          const firstNoticeId = firstNotices[0]!.id;
          expect(home.noticeWrites()).toBe(writesBeforeFirstReading + 1);

          await history.lookThroughHistory('good-reading', 1);
          expect(checkReading).toMatchObject({ outcome: 'good', value: 60 });
          expect(starts).toHaveLength(0);
          const noticesAfterGoodReading = (await home.readInbox()).items;
          const writesAfterGoodReading = home.noticeWrites();
          await history.retainRoot('good-reading', 'available');

          await history.lookThroughHistory('second-breach', 2);
          expect(checkReading).toMatchObject({ outcome: 'crossed', value: 42, limits: [50],
            period: { from: jump + unit, to: jump + 2 * unit } });
          const secondNotices = (await home.readInbox()).items;
          expect(secondNotices).toHaveLength(noticesAfterGoodReading.length + 1);
          expect(secondNotices.map(item => item.id)).toContain(firstNoticeId);
          expect(home.noticeWrites()).toBe(writesAfterGoodReading + 1);
          expect(starts.map(start => start.runId)).toEqual(['second-breach']);

          await history.retainRoot('second-breach', 'available');
          await history.lookThroughHistory('repeat-second-breach', 2);
          expect(home.noticeWrites()).toBe(writesAfterGoodReading + 1);
          expect(starts.map(start => start.runId)).toEqual(['second-breach']);
          return;
        }
        if (scenario.priorLook === 'fresh-breach') {
          const notices = (await home.readInbox()).items;
          expect(notices).toHaveLength(1);
          const noticeId = notices[0]!.id;
          expect(checkReading).toMatchObject({ outcome: 'crossed', value: 70, limits: [55] });
          expect(home.noticeWrites()).toBe(writesBeforeFirstReading + 1);
          await history.lookThroughHistory('repeat-first-reading', 0);
          await history.retainRoot('repeat-first-reading', 'available');
          await history.lookThroughHistory('still-beyond-limit', 1);
          expect((await home.readInbox()).items.map(item => item.id)).toEqual([noticeId]);
          expect(home.noticeWrites()).toBe(writesBeforeFirstReading + 1);
          expect(starts).toHaveLength(0);
          return;
        }
        expect((await home.readInbox()).items).toHaveLength(0);
        if ('streakLookOffsets' in scenario) {
          if (scenario.priorLook === 'unreadable-streak') {
            await history.lookThroughHistory('repeat-first-day', 0);
            expect((await home.readInbox()).items).toHaveLength(0);
            await history.retainRoot('repeat-first-day', 'lost');
            await history.retainRoot('first-reading', 'lost');
            await expect.soft(history.readRetainedAlertHistory()).resolves.toEqual({ kind: 'comparison_unknown' });
            await history.retainRoot('first-reading', 'available');
          }
          const lastOffset = scenario.streakLookOffsets.at(-1)!;
          for (const offset of scenario.streakLookOffsets.slice(1)) {
            const runId = `look-${offset}`;
            await history.lookThroughHistory(runId, offset);
            await history.retainRoot(runId, 'available');
            if (offset !== lastOffset) expect(starts).toHaveLength(0);
          }
          if (scenario.priorLook !== 'gap-streak') expect((await home.readInbox()).items).toHaveLength(1);
          const due = jump + lastOffset * unit;
          expect(starts).toEqual('investigates' in scenario ? [{ runId: `look-${lastOffset}`, input: [
            expect.objectContaining({ value: 42, limit: 50, period: { from: due - unit, to: due } }),
          ] }] : []);
          return;
        }
        if (scenario.priorLook === 'failed') {
          seriesUnavailable = true;
          await history.lookThroughHistory('source-failed', 1);
          seriesUnavailable = false;
          expect(checkReading).toMatchObject({ outcome: 'failed', reason: 'series_unavailable', told: false });
          await history.retainRoot('source-failed', 'available');
          expect((await home.readInbox()).items).toHaveLength(0);
        } else if (scenario.priorLook === 'unreadable') {
          await history.lookThroughHistory('crossing-before-key-loss', 1);
          await history.retainRoot('crossing-before-key-loss', 'lost');
          expect((await home.readInbox()).items).toHaveLength(1);
        }

        const writesBeforeRead = home.noticeWrites();
        const startsBeforeRead = starts.length;
        await history.lookThroughHistory('next-reading', 2);
        const notices = (await home.readInbox()).items;
        expect(notices).toHaveLength(1);
        if (scenario.priorLook === 'unreadable') {
          expect(home.noticeWrites()).toBe(writesBeforeRead);
          expect(starts).toHaveLength(startsBeforeRead);
        } else {
          const { metricCurve } = await home.openNotice(notices[0]!.artifactId);
          const missedBreach = scenario.priorLook === 'failed';
          expect(metricCurve.points).toContainEqual(expect.objectContaining({
            value: 25, periodStart: jump + (missedBreach ? 0 : unit), periodEnd: jump + (missedBreach ? unit : 2 * unit),
          }));
          expect(starts).toHaveLength(missedBreach ? 0 : 1);
        }
        expect(checkReading).toMatchObject({ outcome: 'good' });
        await history.retainRoot('next-reading', 'available');
        const writesAfterRead = home.noticeWrites();
        await history.lookThroughHistory('repeat-next-reading', 2);
        expect(home.noticeWrites()).toBe(writesAfterRead);
        return;
      }
      await look('baseline', 0);
      expect(starts).toEqual([]);
      if (scenario === investigationWithUnreadableHistoryScenario) {
        if (!history) throw new Error('Missing encrypted history');
        const { retainRoot, lookThroughHistory } = history;
        await look('first-breach', 1);
        expect((await home.readInbox()).items).toHaveLength(1);
        expect(starts.map(start => start.runId)).toEqual(['first-breach']);
        await retainRoot('first-breach', 'available');
        await look('unreadable-during-breach', 2);
        await retainRoot('unreadable-during-breach', 'lost');

        const writesBeforeContinuedBreach = home.noticeWrites();
        await lookThroughHistory('continued-breach', 3);
        expect(home.noticeWrites()).toBe(writesBeforeContinuedBreach);
        expect(starts.map(start => start.runId)).toEqual(['first-breach']);
        expect.soft(alertConditionStates?.notice).toMatchObject({
          signal: 'active', lastDeliveredAt: expect.any(Number), reaction: { comparable: false },
        });

        await look('recovered-after-gap', 4);
        const writesBeforeNextBreach = home.noticeWrites();
        await look('breach-after-recovery', 5);
        expect(home.noticeWrites()).toBe(writesBeforeNextBreach + 1);
        expect(starts.map(start => start.runId)).toEqual(['first-breach', 'breach-after-recovery']);

        await look('healthy-before-gap', 6);
        await retainRoot('healthy-before-gap', 'available');
        await look('unreadable-after-healthy', 7);
        await retainRoot('unreadable-after-healthy', 'lost');

        const inboxBeforeBreach = (await home.readInbox()).items.length;
        const startsBeforeBreach = starts.length;
        await lookThroughHistory('breach-after-healthy-gap', 8);
        expect((await home.readInbox()).items).toHaveLength(inboxBeforeBreach + 1);
        expect(starts).toHaveLength(startsBeforeBreach);
        return;
      }
      home.setInboxFull(true);
      const writesBeforeCrossing = home.noticeWrites();
      await look('crossing-refused', 1);
      expect(home.noticeWrites()).toBe(writesBeforeCrossing + 1);
      const refusedNoticeId = home.lastNoticeWrite();
      expect((await home.readInbox()).items).toHaveLength(0);
      expect(starts).toEqual([{ runId: 'crossing-refused', input: [expect.objectContaining({
        name: 'Daily orders', link, value: 40, limit: 35, period: { from: jump, to: jump + unit },
        readings: expect.arrayContaining([{ period: { from: jump - unit, to: jump }, value: 25 }]),
      })] }]);
      home.setInboxFull(false);
      if (history) {
        // Home still retains the sealed Run and its key, but has yet to supply
        // the caller's envelope. The previous crossing remains owed while it waits.
        await history.retainRoot('crossing-refused', 'waiting');
        await expect(history.lookThroughHistory('waiting-for-history-key', 2)).rejects.toMatchObject({ code: 'waiting_for_keys' });
        expect(home.noticeWrites()).toBe(writesBeforeCrossing + 1);
        expect((await home.readInbox()).items).toHaveLength(0);
        expect(starts).toHaveLength(1);
        await history.retainRoot('crossing-refused', 'available');
        if (scenario === owedInvestigationScenario) {
          // Lose the key to a newer good look while the earlier notice is still owed.
          const alertReaction = () => alertConditionStates?.notice?.reaction;
          alertConditionStates = undefined;
          await look('unreadable-look-before-retry', 4);
          await history.retainRoot('unreadable-look-before-retry', 'lost');

          // This catch-up includes a normal reading and another breach after the gap.
          await history.lookThroughHistory('pay-owed-notice-after-key-loss', 5);
          expect(history.historyReads.slice(-2)).toEqual(['unreadable-look-before-retry', 'crossing-refused']);
          expect((await home.readInbox()).items.map(item => item.artifactId)).toEqual([refusedNoticeId]);
          expect(home.noticeWrites()).toBe(writesBeforeCrossing + 2);
          expect(starts.map(start => start.runId)).toEqual(['crossing-refused']);
          expect(alertReaction()).toMatchObject({ comparable: false });
          expect(alertReaction()?.untold).toBeUndefined();

          // The Inbox accepted the request. Losing the settlement Run must still avoid another write.
          await history.retainRoot('pay-owed-notice-after-key-loss', 'lost');
          await history.lookThroughHistory('after-owed-notice-was-accepted', 5);
          expect(history.historyReads.at(-1)).toBe('crossing-refused');
          expect((await home.readInbox()).items.map(item => item.artifactId)).toEqual([refusedNoticeId]);
          expect(home.noticeWrites()).toBe(writesBeforeCrossing + 2);
          expect(starts.map(start => start.runId)).toEqual(['crossing-refused']);
          return;
        }
        await history.lookThroughHistory('retry-on-continued-breach', 3);
      } else {
        await look('retry-on-continued-breach', 2);
      }
      const [retried] = (await home.readInbox()).items;
      expect(retried?.artifactId).toBe(refusedNoticeId);
      const retriedNotice = await home.openNotice(retried!.artifactId);
      expect(retriedNotice.source).toMatchObject({ open: link, check: { automationId, triggerId } });
      const { metricCurve } = retriedNotice;
      expect(metricCurve.points[metricCurve.pointIndex].value).toBe(40);
      await look('still-breaching', 3);
      expect(home.noticeWrites()).toBe(writesBeforeCrossing + 2);
      expect((await home.readInbox()).items).toHaveLength(1);
      expect(starts).toHaveLength(1);
      await look('recovered', 4);
      await look('crossed-again', 5);
      expect(starts.map(start => start.runId)).toEqual(['crossing-refused', 'crossed-again']);
      const beforeCatchUp = (await home.readInbox()).items.length;
      await look('caught-crossing-and-recovery-together', 8);
      expect((await home.readInbox()).items).toHaveLength(beforeCatchUp + 1);
      expect(starts.map(start => start.runId)).toEqual(['crossing-refused', 'crossed-again']);
      await look('healthy-before-another-crossing', 9);
      const beforeDelivery = (await home.readInbox()).items.length;
      await look('crossing-delivered-before-stop', 10);
      const afterDelivery = (await home.readInbox()).items;
      expect(afterDelivery).toHaveLength(beforeDelivery + 1);
      await look('next-look-after-interruption', 11);
      expect((await home.readInbox()).items.map(item => item.artifactId).sort())
        .toEqual(afterDelivery.map(item => item.artifactId).sort());
      expect(starts.map(start => start.runId)).toEqual(['crossing-refused', 'crossed-again']);
      if (history) {
        const { retainRoot, historyReads, lookThroughHistory } = history;
        historyReads.length = 0;
        await retainRoot('healthy-before-another-crossing', 'available');
        await retainRoot('crossing-delivered-before-stop', 'lost');
        const beforeFreshLook = home.noticeWrites();
        const beforeFreshStart = starts.length;
        workbench.recordPeriod(period(11), 24, 8);
        await lookThroughHistory('first-look-after-key-loss', 12);
        expect(historyReads).toEqual(['crossing-delivered-before-stop', 'healthy-before-another-crossing']);
        expect(home.noticeWrites()).toBe(beforeFreshLook);
        expect(starts).toHaveLength(beforeFreshStart);
        await retainRoot('first-look-after-key-loss', 'available');

        workbench.recordPeriod(period(12), 64, 8);
        await lookThroughHistory('crossing-after-fresh-look', 13);
        expect(historyReads).toEqual(['crossing-delivered-before-stop', 'healthy-before-another-crossing', 'first-look-after-key-loss']);
        expect(home.noticeWrites()).toBe(beforeFreshLook + 1);
        const noticeId = home.lastNoticeWrite()!;
        expect((await home.readInbox()).items.find(item => item.artifactId === noticeId)?.header.type).toBe('blocked');
        const { metricCurve: freshCurve } = await home.openNotice(noticeId);
        expect(freshCurve.points[freshCurve.pointIndex].value).toBe(64);
        expect(starts.slice(beforeFreshStart)).toEqual([{ runId: 'crossing-after-fresh-look', input: [expect.objectContaining({
          value: 64, limit: 35, period: { from: jump + 12 * unit, to: jump + 13 * unit },
        })] }]);
      }
      for (const { artifactId } of (await home.readInbox()).items) {
        expect(await home.openNotice(artifactId)).toMatchObject({ source: { check: { automationId, triggerId } } });
      }
      if (mode === 'e2ee') {
        const retainedRows = JSON.stringify([...home.rows.values()]);
        expect(retainedRows).not.toContain('Daily orders');
        expect(retainedRows).not.toContain('metricCurve');
        expect(retainedRows).not.toContain(triggerId);
      }
      return;
    }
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
      if (shared) {
        if (offset === 3) await shared.revoke();
        if (offset === 5) await shared.grant();
        if (offset === 6) {
          await shared.consent(shared.viewerId, { kind: 'stop' });
          await shared.consent(shared.ownerId, { kind: 'remove', accountId: shared.otherViewer });
        }
      }
      const readsBefore = workbench.readSecretsFor.length;
      const runId = shared ? randomUUID() : `check-${index}`;
      const relayCallsBefore = shared?.relayCalls() ?? 0;
      const asked = shared && mode === 'plain' && offset === 2 ? await shared.ask(shared.viewerId) : undefined;
      const afterClaim = shared && asked ? async () => {
        await shared.consent(shared.ownerId, asked);
        await shared.accept(shared.otherViewer);
      } : undefined;
      const sentMessage = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt(runId, due, beforeResume, afterClaim));
      if (shared && mode === 'plain') {
        const acceptedAtClaim = offset >= 3 && offset <= 5;
        if (acceptedAtClaim) expect(sharedClaims.get(runId)).toHaveProperty('sharedChartCheckArtifactId', shared.chartRef.artifactId);
        else expect.soft(sharedClaims.get(runId), `Chart id at look ${offset}`).not.toHaveProperty('sharedChartCheckArtifactId');
        expect.soft(shared.relayCalls() - relayCallsBefore, `relay calls at look ${offset}`).toBe(acceptedAtClaim ? 1 : 0);
        if (acceptedAtClaim) {
          const relayed = shared.relayBodies[relayCallsBefore];
          if (mode === 'plain') {
            expect(relayed).toHaveProperty('crossing');
          } else {
            expect(relayed).toHaveProperty('occurredAtMs');
            expect(relayed).not.toHaveProperty('crossing');
          }
        }
      }
      if (shared) {
        expect(workbench.readSecretsFor.slice(readsBefore)).toEqual([accountId]);
        const events = [
          { when: 1, event: 'noticed' }, { when: 2, event: 'recovered' },
          { when: 3, event: 'noticed' }, { when: 4, event: 'recovered' }, { when: 5, event: 'noticed' },
        ];
        for (const [recipient, held] of [[shared.viewerId, [3, 4]], [shared.otherViewer, []]] as const) {
          const expected = events.filter(({ when }) => (mode !== 'plain' || when >= 3) && when <= offset && !held.some(day => day === when)).map(({ when, event }) => ({
            kind: 'host', topic: 'shared_chart_check', event, occurredAtMs: jump + when * unit,
            chartRef: { artifactId: shared.chartRef.artifactId },
          }));
          const notices: { body: ReturnType<typeof AccountNoticeArtifactBodyV1Schema.parse>; curve?: WorkflowMetricNoticeCurveV1 }[]
            = await shared.readNumberNotices(recipient);
          expect(notices.map(({ body }) => body.source)).toEqual(expect.arrayContaining(expected));
          expect.soft(notices).toHaveLength(expected.length);
          for (const { body, curve } of notices) {
            expect(body).toMatchObject({ type: 'update', resolved: false });
            expect(body).not.toHaveProperty('body');
            if (mode === 'e2ee') {
              expect(curve).toBeUndefined();
              continue;
            }
            const source = body.source;
            if (source.kind !== 'host' || source.topic !== 'shared_chart_check') throw new Error('Expected a shared chart notice');
            const periodEnd = source.occurredAtMs;
            const readingOffset = (periodEnd - jump) / unit - 1;
            const reading = sharedInboxScenario.observed.find(([offset]) => offset === readingOffset)?.[1];
            expect(curve?.points[curve.pointIndex]).toMatchObject({ periodEnd, value: reading });
          }
        }
      }
      let currentNotice: Awaited<ReturnType<typeof home.openNotice>> | undefined;
      if (inboxUnavailable) expect(home.noticeWrites()).toBe(writesAtResume);
      if (checksInbox) {
        inboxCount += expected.length && !inboxUnavailable ? 1 : 0;
        const inbox = await home.readInbox();
        expect(inbox.items, `Inbox at look ${index + 1} for ${period(offset)}`).toHaveLength(inboxCount);
        if (expected.length && !inboxUnavailable) {
          const item = inbox.items.find(candidate => !capturedNotices.has(candidate.artifactId));
          if (!item) throw new Error(`Missing Inbox notice at look ${index + 1}`);
          expect(item.header).not.toHaveProperty('metricCurve');
          const body = currentNotice = await home.openNotice(item.artifactId);
          expect(body).toMatchObject({ type: item.header.type });
          const noticeOffset = scenario.kind === 'catch-up' ? 1 : offset;
          const points = Array.from({ length: 12 }, (_, index) => {
            const offsetForPoint = noticeOffset - 12 + index;
            return {
              value: scenario.observed.find(([observedOffset]) => observedOffset === offsetForPoint)?.[1]
                ?? (10 + (60 + offsetForPoint) % 2),
              periodStart: jump + offsetForPoint * unit,
              periodEnd: jump + (offsetForPoint + 1) * unit,
            };
          });
          if (scenario.kind === 'catch-up') {
            expect(body.metricCurve?.points[body.metricCurve.pointIndex]).toEqual({
              value: 40, periodStart: jump, periodEnd: jump + unit,
            });
            expect(checkReading).toMatchObject({ outcome: 'good', value: 30, period: { to: due } });
          } else {
            expect(body.metricCurve).toEqual({ points, pointIndex: 11 });
          }
          expect(checkReading?.told).toEqual({
            title: item.header.title,
            body: body.body,
            curve: body.metricCurve,
          });
          capturedNotices.set(item.artifactId, body.metricCurve);
          const receipt = await notify.mock.results.at(-1)?.value;
          expect(receipt).toMatchObject({
            attemptedChannels: expect.any(Number),
            deliveredChannels: destination === 'email' && hasPhone && !smtpUnavailable ? 2 : 1,
          });
          expect(receipt.attemptedChannels).toBeGreaterThan(0);
        } else {
          expect(checkReading?.told).toBe(false);
        }
      }
      const pushes = push.mock.calls.slice(priorPush).flatMap(([messages]) => messages);
      expect(pushes).toHaveLength(hasPhone && expected.length ? 1 : 0);
      if (mode === 'e2ee' && expected.length) {
        expect(pushes[0]).toMatchObject(resolveGenericPushTextV1('notify_me'));
        expect(pushes[0]?.data).toEqual(expect.objectContaining({
          topic: 'notify_me', [ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]: expect.any(Object),
        }));
        if (scenario === inboxScenario && destination === 'phone') {
          const wire = pushes[0]?.data;
          if (!wire || !credentials.encryption) throw new Error('Expected an encrypted Account push');
          expect(wire).not.toHaveProperty('crossing');
          const payload = await openEncryptedPushContentV1({
            sealed: wire[ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1], routing: wire,
            key: { kind: 'account_notice', selfWrappingKey: deriveDataKeySelfWrappingKeyV1(
              deriveAccountContentRootV2(credentials.encryption.secret), ACCOUNT_NOTICE_DATA_KEY_PURPOSE,
            ) },
          });
          const notice = currentNotice;
          if (!notice?.metricCurve || notice.source.kind !== 'host' || notice.source.topic !== 'notify_me') {
            throw new Error('Expected the Check notice in the Inbox');
          }
          expect(wire.numberCheck).toEqual(notice.source.check);
          expect(payload?.data?.crossing).toBe(notice.metricCurve.points[notice.metricCurve.pointIndex]!.periodEnd);
        }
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
            3: ['Orders alert', 'Order count is 44. The team is watching.'],
            4: ['Orders alert', "Order count is 28. The team is watching. It's also below 30."],
            5: ['Back to normal: Orders alert', 'Back to 62 at 11:00 UTC.'],
            6: ['Orders alert', 'Order count is 44. The team is watching.'],
            9: ['Orders alert', 'Order count is 40. The team is watching.'],
          } as Record<number, readonly [string, string]>)[offset]!;
          expect(sentMessage).toBe(expectedNotice[1]);
          expect(mail).toContain(`Subject: ${expectedNotice[0]}`);
          expect(mail.replace(/=\r?\n/g, '')).toContain(expectedNotice[1]);
        } else if (scenario.kind === 'details') {
          if (offset === 1) expect(sentMessage).toBe(authoredMessage);
          if (offset === 4 || offset === 6) expect(sentMessage).toBe(authoredMessage);
          if (offset === 8) expect(sentMessage).toBe(`${authoredMessage} It's also above 70.`);
        } else if (scenario.kind === 'streak' && offset === 0) {
          expect(sentMessage).toBe(authoredMessage);
        } else if (scenario.kind === 'streak') {
          expect(sentMessage).toBe('Back to 10 on Tuesday.');
        } else if (scenario.kind === 'ordered') {
          if (offset === 1 || offset === 15) expect(sentMessage).toBe(`${authoredMessage} It's also above 30.`);
          if (offset === 13) expect(sentMessage).toBe('Back to 10 on Saturday.');
        } else if (scenario.kind === 'catch-up') {
          expect(sentMessage).toBe("Order count is 80. The team is watching. It's also above 70.");
          expect(mail).toContain('Subject: Orders alert');
          expect(alertConditionStates?.notice).toMatchObject({ lastObservedPeriodTo: due, lastDeliveredAt: expect.any(Number) });
        }
        if (!ordered) {
          const recovery = isChannelRetry || (emailRecovery && index === 6);
          expect(mail).toContain(recovery ? 'Subject: Back to normal: Orders alert' : 'Subject: Orders alert');
          const recoveryDay = isChannelRetry ? 'Tuesday' : 'Thursday';
          expect(mail).toContain(recovery ? `Back to 10 on ${recoveryDay}.` : authoredMessage);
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
    if (shared) {
      await shared.accept(shared.viewerId);
      const staleRun = randomUUID();
      await shared.admitRun(staleRun, jump + 7 * unit);
      const count = (await shared.readNotices(shared.viewerId)).length;
      await shared.repointAndDelete();
      await shared.tell(staleRun, 'noticed');
      expect(await shared.readNotices(shared.viewerId)).toHaveLength(count);
      return;
    }
    if (destination !== 'inbox') return;

    const inbox = await home.readInbox();
    const crossings = inbox.items.filter(item => item.header.title === 'Orders alert');
    expect(crossings).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({
      header: expect.objectContaining({ title: 'Orders alert', type: 'blocked', body: 'Daily orders changed',
        source: expect.objectContaining({ kind: 'host', topic: 'notify_me', check: { automationId, triggerId } }) }),
    })));
    expect(inbox.items.filter(item => item.header.title === 'Back to normal: Orders alert')).toEqual(
      Array.from({ length: 2 }, () => expect.objectContaining({ header: expect.objectContaining({ type: 'update' }) })),
    );
    for (const { artifactId } of inbox.items) {
      expect(await home.openNotice(artifactId)).toMatchObject({ source: { check: { automationId, triggerId } } });
    }
    const look = (label: string, offset: number) => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runAt(label, jump + offset * unit));
    workbench.recordPeriod(period(4), 10, 8);
    await look('closed-period-in-range', 5);
    expect(checkReading).toMatchObject({ outcome: 'good', told: false });
    for (const [index, value] of [42, 43].entries()) {
      workbench.recordPeriod(period(4), value, 8);
      await look(`same-closed-period-corrected-${index}`, 5);
      expect(checkReading).toMatchObject({ outcome: 'crossed', value, told: false });
      expect(noticeSettlement).toMatchObject({ lifecycle: 'skipped', reason: 'condition_false' });
    }
    expect((await home.readInbox()).items).toHaveLength(inboxCount);

    workbench.recordPeriod(period(5), 46, 8);
    await look('new-period-crossed', 6);
    const afterCrossing = await home.readInbox();
    expect(afterCrossing.items).toHaveLength(inboxCount + 1);
    const newNotice = afterCrossing.items.find(candidate => !capturedNotices.has(candidate.artifactId));
    if (!newNotice) throw new Error('Missing Inbox notice for the new closed period');
    const newBody = await home.openNotice(newNotice.artifactId);
    expect(checkReading).toMatchObject({ outcome: 'crossed', value: 46,
      told: { title: newNotice.header.title, body: newBody.body, curve: newBody.metricCurve } });

    expect(email.sent).toEqual([]);
    if (mode === 'e2ee') {
      const retainedRows = JSON.stringify([...home.rows.values()]);
      expect(retainedRows).not.toContain('Daily orders changed');
      expect(retainedRows).not.toContain('metricCurve');
      expect(retainedRows).not.toContain(triggerId);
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
    expect(ordinaryBody).not.toHaveProperty('source.check');
  } finally {
    await runtime.dispose();
    await views.dispose();
    await workbench.dispose();
  }
}, 120_000); // Starts Channels, Email, the Database workbench and Analytics Views for real.
