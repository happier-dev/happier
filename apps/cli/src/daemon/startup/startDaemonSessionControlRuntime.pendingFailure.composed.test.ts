import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import childProcesses from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { once } from 'node:events';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { accountSettingsParse, FeaturesResponseSchema, V2SessionRecordSchema, type ActionExecutorContext } from '@happier-dev/protocol';
import { normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import { PendingActivationFailureDetailsV1Schema, PendingActivationFailureRequestV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { HomeTargetResolutionError } from '@happier-dev/cli-common/homeTarget';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { observeSessionHostAdd } from '@/daemon/testkit/hostedSession.testkit';
import { createSessionNotificationContextFixture, createSessionRecordFixture, createCompactSessionListQueryResponseFixture, createSessionReadBatchResponseFixture } from '@/testkit/backends/sessionFixtures';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { logger } from '@/ui/logger';
import * as cliProcess from '@/utils/spawnHappyCLI';
import { activatePendingInactiveSession } from '@/daemon/sessions/activatePendingInactiveSession';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { withTempHappyCliEntrypoint } from '@/testkit/process/spawnHappyCliHarness';
import { activateRequesterPendingSession } from '@/daemon/sessions/pendingSessionActivationRecovery';
import { releaseUnretainedRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { clearSessionMarkerConnectedServiceRestartIntent, hashProcessCommand, writeSessionMarker } from '@/daemon/sessionRegistry';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { SessionTeamCredentialBindingIntentV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialResourceDiscoverInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialDirectMaterialOpenRequestV1Schema, teamCredentialDirectMaterialPathV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { generateConnectedServiceMaterializationIdentityV1 } from '@/daemon/connectedServices/materialization/identity';
import { ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import { TEAM_CREDENTIAL_ACTION_PATHS_V1 } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TeamsPageV1Schema, resolveTeamAdmissionProjectionV1 } from '@happier-dev/protocol/teams/projections';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams';
import { projectAgentProviderBrokerApplications } from '@/providers/broker/applicationProjection';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readStoredCredentialsForServerId } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { resolveSessionAutoResumeAdmissionV1, SESSION_EXPLICIT_STOP_METADATA_KEY } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { ActionsSettingsV1Schema, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { resolveCliAgentStartContextV1 } from '@/session/actions/resolveCliAgentStartContextV1';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import { listHappierProcessRoots } from '@/daemon/processes/roots/listHappierProcessRoots';
import { createProcessActionExecutor } from '@/daemon/processes/actions/processActionExecutor';
import { createProcessActionOwnerAdapters } from '@/daemon/processes/actions/processActionOwnerAdapters';
import { createLeftBehindPass } from '@/daemon/processes/leftBehind/leftBehindPass';
import { createMachineProcessesView } from '@/daemon/processes/view/createMachineProcessesView';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createMinuteHistoryStore } from '@/daemon/vitals/history/minuteHistoryStore';
import { registerDaemonProcessesRpcHandlers } from '@/rpc/handlers/daemonProcesses';
import type { RpcHandlerMap } from '@/api/rpc/types';
import { processRef } from '@/daemon/processes/view/processRef';
import { resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { sessionStop as stopGuardSession } from '@/daemon/guard/actuators/sessionStop';
import { evaluateSessionEligibility } from '@/daemon/guard/sessionEligibility';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createMachineSessionStopLifecycleActionExecutor } from '@/session/actions/sessionLifecycleActions';
import { buildGuardStopWarningPushDataV1, readGuardStopWarningPushActionV1 } from '@happier-dev/protocol/activity/webhookPayload';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { requesterActionContext, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { MachineProcessesActionResultV1Schema, MachineProcessesAnswerV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';

vi.mock('node:fs/promises', async importOriginal => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...filesystem,
    // An ordinary computer's daemon runs outside the test host's jobs slice.
    readFile: (...args: Parameters<typeof filesystem.readFile>) => args[0] === '/proc/self/cgroup'
      ? Promise.resolve('0::/user.slice\n') : filesystem.readFile(...args),
  };
});

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
vi.mock('@/utils/spawnHappyCLI', async importOriginal => {
  const actual = await importOriginal<typeof import('@/utils/spawnHappyCLI')>();
  return { ...actual, spawnHappyCLI: vi.fn(() => { throw new Error('Fixture native launch'); }) };
});
// Only the OS listener is replaced; startup, exit supervision and requester custody remain real.
vi.mock('@/daemon/controlServer', async importOriginal => {
  const actual = await importOriginal<typeof import('@/daemon/controlServer')>();
  return { ...actual, startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43127, stop: async () => {} };
  } };
});
afterEach(() => { vi.restoreAllMocks(); syncBuiltinESMExports(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); boundary.control = null; });

it.each([
  { route: 'owner', stop: 'persisted' }, { route: 'owner', stop: 'absent' },
  { route: 'requester', stop: 'persisted' }, { route: 'requester', stop: 'absent' },
  { route: 'owner', stop: 'persisted', personMessageAt: 30 },
  { route: 'requester', stop: 'persisted', personMessageAt: 30 },
  { route: 'owner', stop: 'persisted', personMessageAt: 10 },
  { route: 'requester', stop: 'persisted', personMessageAt: 10 },
  { route: 'owner', stop: 'during-preparation' }, { route: 'owner', stop: 'then-person-resume' },
  { route: 'owner', stop: 'guard' },
  { route: 'owner', stop: 'guard-background' },
  { route: 'public', stop: 'guard' },
  { route: 'public', stop: 'guard-notification' },
  { route: 'public-broker', stop: 'guard' },
  { route: 'public', stop: 'processes' },
  { route: 'public', stop: 'processes-legacy' },
  { route: 'public-broker', stop: 'processes' },
  { route: 'public', stop: 'processes-held' },
  { route: 'public', stop: 'widget' },
  { route: 'public', stop: 'kill' },
  { route: 'public', stop: 'cli-stop' },
  { route: 'public', stop: 'agent-session' },
  { route: 'public', stop: 'agent-resource' },
  { route: 'public', stop: 'info' },
  { route: 'public', stop: 'archived' },
  { route: 'public', stop: 'authority-unavailable' },
  { route: 'public', stop: 'missing-session' },
  { route: 'public', stop: 'transient-session-read' },
  { route: 'public-later-stop', stop: 'processes' },
  { route: 'public', stop: 'persisted' },
  { route: 'public', stop: 'persisted', heldDeliveryAt: 10 },
  { route: 'public', stop: 'persisted', heldDeliveryAt: 30 },
  { route: 'public', stop: 'during-preparation' },
  { route: 'public-later-stop', stop: 'guard' },
  { route: 'owner', stop: 'mismatched-context' },
  { route: 'ordinary-owner', stop: 'guard-background' },
  { route: 'ordinary-owner', stop: 'absent' },
  { route: 'follow', stop: 'guard' },
  { route: 'follow', stop: 'persisted' },
] as const)('honors Stop for pending activation ($route / $stop / delivery $heldDeliveryAt / person message $personMessageAt)', async scenario => withTempHappyCliEntrypoint(async runner => {
  const brokered = scenario.route === 'public-broker';
  const heldDeliveryAt = 'heldDeliveryAt' in scenario ? scenario.heldDeliveryAt : undefined;
  const personMessageAt = 'personMessageAt' in scenario ? scenario.personMessageAt : undefined;
  const resourceStop = scenario.stop === 'processes' || scenario.stop === 'processes-held' || scenario.stop === 'processes-legacy'
    || scenario.stop === 'widget';
  const sessionActionStop = scenario.stop === 'info' || scenario.stop === 'agent-session' || scenario.stop === 'agent-resource'
    || scenario.stop === 'guard-notification';
  const personHold = scenario.stop === 'info' || scenario.stop === 'agent-session' || scenario.stop === 'cli-stop' || scenario.stop === 'kill';
  const usesEnvelope = brokered || resourceStop && scenario.stop !== 'processes-legacy' || sessionActionStop || personHold;
  const transientRead = scenario.stop === 'transient-session-read';
  const agentId = brokered ? 'codex' : 'claude';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, agentId, false, undefined, pluginReloadController,
    { processEnv: { HAPPIER_CLAUDE_PATH: process.execPath, HAPPIER_CODEX_PATH: process.execPath },
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_requester_home', machineId: 'machine' }),
      ...(scenario.route === 'ordinary-owner' ? { ordinaryAccountSession: true, externalActionAccountId: 'requester' } : {}),
      ...(brokered ? { additionalPluginIds: ['happier.provider.cliproxyapi'] } : {}),
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) } });
  const diagnostic = vi.spyOn(logger, 'infoFile');
  // The runner executable is an OS fixture, not a separately built CLI artifact.
  vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', runner);
  h.trackedSessionsByKey.clear();
  const stopped = scenario.stop !== 'absent' && scenario.stop !== 'guard' && scenario.stop !== 'guard-background'
    && scenario.stop !== 'mismatched-context' && scenario.stop !== 'processes' && scenario.stop !== 'info'
    && scenario.stop !== 'archived' && scenario.stop !== 'authority-unavailable' && scenario.stop !== 'missing-session'
    && scenario.stop !== 'processes-legacy'
    && scenario.stop !== 'widget' && scenario.stop !== 'kill' && scenario.stop !== 'cli-stop'
    && scenario.stop !== 'guard-notification'
    && scenario.stop !== 'agent-session' && scenario.stop !== 'agent-resource' && !transientRead;
  const stop = { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 20 };
  const agentTargetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: agentId, sourceKind: 'built_in' });
  const metadata = { ...(brokered ? createSessionMetadata({ flavor: agentId, machineId: 'machine', directory: h.cwd,
    startedBy: 'daemon', runtimeDescriptorV1: { v: 1, agentId, agent: { backendMode: 'appServer' } },
    launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
    modelSelectionIntent: { v: 1, updatedAt: 1, selection: { agentTargetKey, providerConnectionId: null, modelId: 'gpt-5.6-luna' } },
  }).metadata : { machineId: 'machine', path: h.cwd, flavor: agentId }),
    ...(brokered ? { codexSessionId: 'original-conversation' } : { claudeSessionId: 'original-conversation' }),
    ...(stopped && scenario.stop !== 'during-preparation' ? { sessionExplicitStopV1: stop } : {}) };
  const requestId = 'discussion-follow-v1:retained-original';
  const raw = createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain', metadata: JSON.stringify(metadata),
    machineId: 'machine', path: h.cwd, pendingCount: 1, pendingVersion: 1,
    pendingActivationAuthorization: { requestId, requestedAt: 30, status: 'waiting', admittedTarget: {
      homeId: 'srv_requester_home', accountId: 'requester', sessionId: h.sessionId, machineId: 'machine',
      installationId: h.f.installation.installationId } } });
  if (scenario.stop.startsWith('agent-')) raw.manager = { sessionId: 'lead-session' };
  // Default enqueue under online_only does not arm unattended activation.
  // Its current, authenticated public request must not borrow a waiting tuple.
  if (scenario.route.startsWith('public') || scenario.route === 'follow') delete raw.pendingActivationAuthorization;
  if (scenario.stop === 'archived') raw.archivedAt = 1;
  if (scenario.stop === 'authority-unavailable') raw.metadata = JSON.stringify({ ...metadata, sessionExplicitStopV1: {} });
  const updateEnvelopeMetadata = (current: Record<string, unknown>) => {
    const envelope = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: h.requester.bootstrap.credentials,
      accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata: current, agentState: null });
    raw.metadataLayoutVersion = envelope.metadataLayoutVersion;
    raw.metadata = envelope.sharedMetadata.ciphertext;
    raw.ownerMetadata = envelope.ownerMetadata;
    raw.share = null;
    V2SessionRecordSchema.parse(raw);
  };
  const brokerBinding = SessionTeamCredentialBindingIntentV1Schema.parse({ v: 1, slot: { kind: 'provider_model' },
    resourceId: 'pool', expectedResourceRevision: 2, deliveryMode: 'brokered', teamId: 'team' });
  const applications = brokered ? projectAgentProviderBrokerApplications({ registry: h.plugin.registry.contributes,
    agentTargetKey, acceptedProtocols: ['openai-responses'] }) : [];
  if (usesEnvelope) updateEnvelopeMetadata(metadata);
  if (brokered) {
    raw.acceptedTeamCredentialBinding = brokerBinding;
    if (!applications.length) throw new Error('Missing real Codex broker application');
  }
  const followedRun = { kind: 'workflow_run' as const, runId: 'followed-run' };
  const followInputs: unknown[] = [];
  let sessionReads = 0;
  const sessionReadPurposes: string[] = [];
  // Public wake reaches the canonical pre-preparation admission after its
  // requester lookup; Pending first performs its own authorization read.
  const launchAdmissionRead = scenario.route === 'public' ? 2 : 3;
  let stopAdmissionCurrentnessReads = 0;
  const ordinaryPendingHomeQuestions: string[] = [];
  const readStopSignalAuthorityPhase = () => {
    const phase = [...diagnostic.mock.calls].reverse().find(([message]) =>
      message === '[DAEMON STOP] Physical Stop phase started' || message === '[DAEMON STOP] Physical Stop phase settled');
    const detail = phase?.[1];
    return phase?.[0] === '[DAEMON STOP] Physical Stop phase started'
      && detail && typeof detail === 'object' && 'phase' in detail && detail.phase === 'signal_authority'
      ? phase : undefined;
  };
  const requesterCompatibilityHeaders = Object.keys(buildCurrentAccountStoredContentCompatibilityHttpHeaders());
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, ...args) => {
    const path = new URL(String(url)).pathname;
    if (scenario.route === 'ordinary-owner') {
      if (path === '/v1/machines/machine') ordinaryPendingHomeQuestions.push('machine');
      if (path === `/v2/sessions/${h.sessionId}/pending`) ordinaryPendingHomeQuestions.push('pending');
      if (path === `/v2/sessions/${h.sessionId}`) ordinaryPendingHomeQuestions.push(String(args[0]?.headers?.['X-Happier-Request-Purpose']));
    }
    if (path === `/v2/sessions/${h.sessionId}`) {
      sessionReadPurposes.push(String(args[0]?.headers?.['X-Happier-Request-Purpose']));
      // Home commits Stop after Pending's final authorization read, before the
      // canonical launch owner revalidates persisted admission.
      if (++sessionReads === launchAdmissionRead && scenario.stop === 'during-preparation') {
        raw.metadata = JSON.stringify({ ...metadata, sessionExplicitStopV1: stop });
      }
      if (sessionReads === launchAdmissionRead && scenario.stop === 'transient-session-read') throw new Error('Transient Session read failure');
      if (sessionReads === launchAdmissionRead && scenario.stop === 'missing-session') return { status: 404, data: {} };
      return { status: 200, data: { session: raw } };
    }
    if (path === '/v1/account/encryption/currentness') {
      // The physical phase also checks requester custody before and after
      // metadata admission. Those ordinary Account observations carry the
      // canonical compatibility declaration; metadata admission supplies its
      // Action-authorized headers instead (including in the former writer).
      const headers = args[0]?.headers;
      const requesterObservation = headers && requesterCompatibilityHeaders.every(header => header in headers);
      if (readStopSignalAuthorityPhase() && !requesterObservation) {
        stopAdmissionCurrentnessReads++;
      }
    }
    if (path === `/v2/sessions/${h.sessionId}/follows/sessions`) return { status: 200, data: { sources: [{ source: followedRun, deliveryState: 'eligible' }] } };
    if (path === `/v2/sessions/${h.sessionId}/pending`) return { status: 200, data: { pending: [
      { localId: requestId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' }, deliveryStatus: { status: 'queued' },
        ...(personMessageAt === undefined ? {} : { authorAccountId: 'requester', personMessageAt }) },
    ] } };
    if (path === `/v1/access-keys/${h.sessionId}/machine`) return { status: 200,
      data: { accessKey: { id: 'existing-session-machine-tuple' } } };
    return get(url, ...args);
  });
  const post = vi.mocked(axios.post).getMockImplementation()!;
  // Home PATCH is a system boundary. Persist the real Stop producer's output
  // so the later launch reads it through the canonical metadata/admission owners.
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body: unknown) => {
    if (new URL(String(url)).pathname !== `/v2/sessions/${h.sessionId}`) throw new Error('Unexpected Session mutation');
    const tuple = SessionMetadataTuplePatchV1Schema.safeParse(body);
    if (tuple.success && tuple.data.mode === 'owner') {
      expect(tuple.data.expectedOwnerMetadata).toEqual(raw.ownerMetadata);
      expect(tuple.data.sharedMetadata.expectedVersion).toBe(raw.metadataVersion);
      expect(tuple.data.agentState.expectedVersion).toBe(raw.agentStateVersion);
      raw.metadata = tuple.data.sharedMetadata.ciphertext;
      raw.ownerMetadata = tuple.data.ownerMetadata;
      raw.agentState = tuple.data.agentState.ciphertext;
      raw.metadataVersion++;
      raw.agentStateVersion++;
      V2SessionRecordSchema.parse(raw);
      return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: raw.metadataVersion }, agentState: { version: raw.agentStateVersion } }) };
    }
    throw new Error('Expected canonical owner metadata tuple patch');
  });
  const failureReports: unknown[] = [];
  vi.mocked(axios.post).mockImplementation(async (url, ...args) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v2/sessions/read-batch' && scenario.stop.startsWith('agent-')) return { status: 200, data: createSessionReadBatchResponseFixture({ request: args[0], sessions: [{ ...createSessionNotificationContextFixture(raw.id), ...raw }] }) };
    if (path === '/v2/sessions/query' && scenario.stop.startsWith('agent-')) {
      const query = SessionListQueryV1Schema.parse(args[0]);
      expect(query.underSessionId).toBe('lead-session');
      return { status: 200, data: createCompactSessionListQueryResponseFixture({
        sessions: query.storage === 'active' ? [{ ...createSessionNotificationContextFixture(raw.id), ...raw }] : [],
        nextCursor: null, hasNext: false,
        attentionNextCursor: null, attentionHasNext: false,
      }) };
    }
    if (brokered && path === '/v1/teams/list') return { status: 200, data: TeamsPageV1Schema.parse({
      items: [{ id: 'team', name: 'Team', description: null, logo: null, archivedAt: null, recovery: null,
        policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
          defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only',
          authenticationPolicy: null, authenticationPolicyStatus: 'available' }, viewerRole: 'member',
        capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true }, admission: resolveTeamAdmissionProjectionV1(), counts: null }],
      nextCursor: null }) };
    if (brokered && path === TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.entitled.list']) {
      const page = { resources: [TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'pool', teamId: 'team', displayName: { content: { t: 'plain', v: 'Pool' }, recipientEnvelope: null }, resourceRevision: 2,
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
        sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
        providerModels: applications.map(application => ({ selection: { kind: 'team_credential_provider_model',
          resourceId: 'pool', teamId: 'team', expectedResourceRevision: 2, deliveryMode: 'brokered', agentTargetKey, modelId: 'gpt-5.6-luna' },
          descriptor: { id: 'gpt-5.6-luna', name: 'Luna' }, sourceRevision: 'source-2', availability: 'available', application,
          // The worker decides itself, from the source's own facts, whether its Agent can use the model.
          sourceFacts: ProviderModelBindingSourceV1Schema.parse({ endpoint: { id: application.endpointTemplateId, protocol: application.protocol,
            capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported' } } }) })) })], nextCursor: null };
      // Several applications are read as one batch, answered with one page for each of them.
      const batch = TeamCredentialResourceDiscoverInputV1Schema.safeParse(args[0]);
      return { status: 200, data: batch.success ? { ...page, failures: [],
        ...(batch.data.applications ? { applicationPages: batch.data.applications.map(() => page) } : {}) } : page };
    }
    if (path.endsWith('/run-occurrence-routes')) return { status: 200, data: { ok: true, v: 1,
      original: { source: followedRun, revision: 3 }, event: { kind: 'failed_or_stopped' }, routes: [{ destinationSessionId: h.sessionId,
        relation: 'follower', attachedAt: 1, policy: { preset: 'important' }, expectedRevision: 3 }] } };
    if (scenario.route === 'follow' && path === `/v2/sessions/${h.sessionId}/pending`) {
      followInputs.push(args[0]);
      return { status: 200, data: { didWrite: true } };
    }
    if (new URL(String(url)).pathname.endsWith('/pending/activation/fail')) {
      failureReports.push(PendingActivationFailureRequestV1Schema.parse(args[0]));
      return { status: 200, data: { ok: true, didFail: true } };
    }
    return post(url, ...args);
  });
  if (scenario.stop === 'guard' || scenario.stop === 'guard-background' || resourceStop || sessionActionStop || personHold) {
    const child = childProcesses.spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    });
    await once(child, 'message');
    const identity = await readProcessIdentityByPid(child.pid!);
    if (!identity) throw new Error('Missing owned runner identity');
    const tracked = { ...h.tracked, pid: child.pid!, sessionRunnerPid: child.pid!, childProcess: child,
      processStartTimeMs: identity.processStartTimeMs, processCommandHash: hashProcessCommand(identity.command) };
    h.trackedSessionsByKey.set(tracked.trackingKey, tracked);
    raw.metadata = JSON.stringify({ ...metadata, hostPid: tracked.pid, hostProcessStartTimeMs: identity.processStartTimeMs });
    if (usesEnvelope) updateEnvelopeMetadata({ ...metadata, hostPid: tracked.pid, hostProcessStartTimeMs: identity.processStartTimeMs });
    await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: h.sessionId, startedBy: 'daemon',
      processStartTimeMs: identity.processStartTimeMs, processCommandHash: tracked.processCommandHash });
    const control = boundary.control;
    if (!control) throw new Error('Missing production control composition');
    const app = createDaemonControlApp({ ...control, controlToken: 'stop-journey-token' });
    onTestFinished(() => app.close());
    const ownership = createProcessOwnershipRuntime({ daemonScopeKey: resolveProcessOwnerScopeKey(h.f.directory),
      listRoots: snapshot => listHappierProcessRoots({ snapshot, trackedSessions: h.trackedSessionsByKey.values() }) });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: ownership });
    onTestFinished(() => leftBehind.dispose());
    const actions = createProcessActionExecutor({ ownership, leftBehind, allProcessesVisible: () => false,
      requesterForOwner: () => ({ accountId: 'requester' }), prepareKill: h.daemon.processActionLifecycle.prepareKill,
      stopOwner: (root, execution) => root.owner.kind === 'session'
        ? h.daemon.processActionLifecycle.stopExactSession({ sessionId: root.owner.sessionId,
          pid: root.pid, start: root.start, ...execution }) : Promise.resolve(false) });
    const sampler = createMachineVitalsSampler({ readers: { read: async () => ({ state: 'unavailable', reason: 'helper_missing' }) },
      historyStore: await createMinuteHistoryStore({ directory: join(h.f.directory, 'journey-vitals') }) });
    const view = createMachineProcessesView({ processOwnershipRuntime: ownership, leftBehind, machineVitals: sampler,
      platform: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux',
      allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'requester' }) });
    onTestFinished(() => view.dispose());
    const handlers: RpcHandlerMap = new Map();
    registerDaemonProcessesRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      view, actions, target: () => ({ serverId: 'session-home', machineId: 'machine',
        installationId: h.f.installation.installationId, custodianAccountId: 'requester' }) });
    // Home's forwarding/authentication is the transport boundary. The actual
    // Socket.IO client, Action executor, receiving routes and process owners run.
    h.f.channel.server.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.CALL,
      async (packet: { method: string; params: unknown }, ack: (value: unknown) => void) => {
        try {
          const handler = handlers.get(packet.method.replace(/^machine:/u, ''));
          if (!handler) throw new Error(`Missing production process route: ${packet.method}`);
          ack({ ok: true, result: await handler(packet.params, { signal: h.signal,
            callerAuthority: 'present_user', localActionContext: { surface: 'ui', authority: 'present_user' },
            machineAdmission: { machineId: 'machine', installationId: h.f.installation.installationId,
              custodianAccountId: 'requester', actorAccountId: 'requester', role: 'manage', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => h.f.isHomeCurrent() }) });
        } catch (error) { ack({ ok: false, error: error instanceof Error ? error.message : 'fixture_transport_failure' }); }
      }));
    const stopReceiver = createMachineSessionStopLifecycleActionExecutor({ stopSession: h.daemon.stopSession });
    const executor = createActionExecutor(createCliActionDeps({ token: h.requester.bootstrap.credentials.token,
      credentials: h.requester.bootstrap.credentials, sessionId: 'cli-global', mode: 'plain', ctx: null,
      serverId: 'session-home', serverHttpBaseUrl: 'https://session-home.test', isCredentialCurrent: h.f.isHomeCurrent,
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: async (method, request) => {
        if (method === RPC_METHODS.STOP_SESSION) {
          if (!request || typeof request !== 'object' || !('sessionId' in request) || typeof request.sessionId !== 'string') {
            throw new Error('Invalid Session Stop request');
          }
          const result = await stopReceiver.execute('session.stop', request, { surface: 'rpc', signal: h.signal });
          if (!result.ok) return result;
          raw.active = false;
          return result.result;
        }
        throw new Error(`Unexpected direct Machine transport: ${method}`);
      } } }));
    const managerStartContext = scenario.stop.startsWith('agent-') ? resolveCliAgentStartContextV1({
      sessionId: 'lead-session', machineId: 'machine', directory: h.cwd,
      backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' }, metadata: {},
      starterDepth: 0, turnDepth: 1, callerPermissionMode: 'default', settings: accountSettingsParse({}), roles: {},
    }) : null;
    if (managerStartContext && 'ok' in managerStartContext) throw new Error('Expected admitted manager context');
    const managerCaller = managerStartContext?.caller.kind === 'session' ? managerStartContext.caller : null;
    if (scenario.stop.startsWith('agent-') && !managerCaller) throw new Error('Expected the admitted managing Session caller');
    const actionContext: ActionExecutorContext = { surface: managerStartContext ? 'agent' : 'ui',
      authority: managerStartContext ? 'account_automation' : 'present_user',
      actionCaller: managerCaller ?? { kind: 'host' }, actionRequestId: stop.requestId,
      ...(managerStartContext ? { agentStartContext: managerStartContext, defaultSessionId: 'lead-session',
        sessionListAccess: 'led_subtree', callerPermissionMode: 'default' } : {}),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.processes.kill': ['ui'] } }) };
    const currentnessReadsBeforeStop = stopAdmissionCurrentnessReads;
    if (resourceStop || scenario.stop === 'kill') {
      const actionId = scenario.stop === 'kill' ? 'machines.processes.kill' : 'machines.processes.stop';
      expect(await executor.execute(actionId, { machineId: 'machine',
        ...(scenario.stop === 'kill' ? { tree: false } : {}), targets: [{
          ref: processRef(tracked.pid, { startTimeMs: tracked.processStartTimeMs }),
          expect: { level: 'proven', owner: { kind: 'session', sessionId: h.sessionId } } }] }, actionContext))
        .toMatchObject({ ok: true, result: { status: 'ended' } });
    } else if (sessionActionStop) {
      const warningAction = scenario.stop === 'guard-notification' ? readGuardStopWarningPushActionV1(
        buildGuardStopWarningPushDataV1({ topic: 'guard_stop_warning', machineId: 'machine', sessionId: h.sessionId,
          rule: 'idle_sessions', stopAt: 300_000 }), 'stopNow', { serverId: 'session-home' }) : null;
      if (scenario.stop === 'guard-notification' && warningAction?.actionId !== 'session.stop') {
        throw new Error('Expected the canonical Guard Stop notification Action');
      }
      const stopActionResult = await executor.execute('session.stop', warningAction?.input ?? { sessionId: h.sessionId,
        stopIntent: scenario.stop === 'agent-resource' ? 'lifecycle_control' : 'explicit_stop' }, actionContext);
      expect(stopActionResult, JSON.stringify(stopActionResult))
        .toMatchObject({ ok: true, result: { stopped: true } });
    } else if (scenario.stop === 'cli-stop') {
      const response = await app.inject({ method: 'POST', url: '/stop-session',
        headers: { 'x-happier-daemon-token': 'stop-journey-token' }, payload: { sessionId: h.sessionId } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'stopped' });
    } else {
      const root = { owner: { kind: 'session' as const, sessionId: h.sessionId }, pid: tracked.pid,
        start: { startTimeMs: tracked.processStartTimeMs }, live: true, ownerCreatedAtMs: 0 };
      const readEligibility = () => evaluateSessionEligibility({ tracked,
        inventory: { coverage: 'complete', items: [{ category: 'session', state: 'settled', ownerRef: tracked,
          attribution: { kind: 'unknown' }, settledAt: 1 }] },
        draft: { status: 'absent' }, resume: { sessionId: h.sessionId, rawSession: raw, metadata } });
      const eligibility = await readEligibility();
      expect(eligibility).toMatchObject({ eligible: true });
      expect(await stopGuardSession({ signal: h.signal, candidate: { kind: 'session', root, settledAt: 1,
        target: { kind: 'session', tracked, root, label: 'Session', eligibility } },
        readCurrentTracked: id => [...h.trackedSessionsByKey.values()].find(row => row.happySessionId === id),
        readCurrentEligibility: readEligibility,
        stopSession: async id => (await h.daemon.stopSession(id, { expectedTrackedRunner: { tracked,
          sessionRunnerPid: tracked.sessionRunnerPid, processStartTimeMs: tracked.processStartTimeMs,
          processCommandHash: tracked.processCommandHash }, beforeSignalExactTrackedRunner: () => true })).status === 'stopped' }))
        .toEqual({ status: 'stopped' });
    }
    if (resourceStop) expect(stopAdmissionCurrentnessReads - currentnessReadsBeforeStop,
      'Lifecycle Stop metadata admission reads Account currentness only for owner-envelope authorization').toBe(usesEnvelope ? 1 : 0);
    await exited;
    const afterStop = tryDecryptSessionOwnerMetadataView({ credentials: h.requester.bootstrap.credentials,
      accountEncryptionMode: 'plain', rawSession: raw });
    expect.soft(resolveSessionAutoResumeAdmissionV1({ metadata: afterStop, machineAvailable: true, authorityAvailable: true }))
      .toBe(personHold || stopped ? 'held_by_person' : 'eligible');
  }
  // A Session launch means sending Add to the host or starting its own runner.
  // The host process may start once for the computer before any Session joins it.
  const launches: unknown[] = [];
  const startSharedHost = observeSessionHostAdd(request => launches.push(request.argv));
  const actualSpawn = childProcesses.spawn;
  vi.spyOn(childProcesses, 'spawn').mockImplementation((...args: Parameters<typeof childProcesses.spawn>) => {
    if (JSON.stringify(args[1] ?? []).includes('--started-by')) {
      launches.push(args);
      throw new Error('Fixture native launch');
    }
    return actualSpawn(...args);
  });
  syncBuiltinESMExports();
  vi.mocked(cliProcess.spawnHappyCLI).mockImplementation((...args) => {
    if (args[0][0] === 'session-host') return startSharedHost();
    launches.push(args);
    throw new Error('Fixture native launch');
  });
  const resume = vi.spyOn(h.daemon, 'spawnSessionForInternalResume');
  if (scenario.stop === 'mismatched-context') {
    expect(await h.daemon.spawnSessionForInternalResume({ directory: h.cwd, existingSessionId: h.sessionId,
      executionAuthorization: { provenance: 'user_request', requestId, requestedAt: 30 } },
      { requestId: 'another-original', requestedAt: 30 })).toMatchObject({ type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE',
      errorDetail: { kind: 'launch_error', code: 'pending_resume_admission_mismatch' } });
    expect(launches).toHaveLength(0);
    expect(failureReports).toEqual([]);
    return;
  }
  if (scenario.stop === 'guard-background') {
    // A background snapshot can retain the original tuple. Only the actual
    // Pending activation owner supplies current input demand as private context.
    expect(await h.daemon.spawnSessionForInternalResume({ directory: h.cwd, existingSessionId: h.sessionId,
      resume: 'original-conversation', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      executionAuthorization: { provenance: 'user_request', requestId, requestedAt: 30 } }))
      .toMatchObject({ type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE',
        errorDetail: { kind: 'launch_error', code: 'intent_changed' } });
    expect(launches).toHaveLength(0);
    expect(failureReports).toEqual([]);
    expect(JSON.parse(raw.metadata!).sessionExplicitStopV1).toBeUndefined();
    return;
  }
  let result: Awaited<ReturnType<typeof activatePendingInactiveSession>> | undefined;
  let publicResult: SpawnSessionResult | undefined;
  let laterStops = 0;
  if (scenario.route.startsWith('public')) {
    // Ordinary UI wake uses the public spawn RPC without person Resume intent.
    // This is a new launch request, not a retained automatic recovery snapshot.
    publicResult = await h.daemon.spawnSession({ directory: h.cwd, existingSessionId: h.sessionId,
      resume: 'original-conversation', backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' },
      ...(heldDeliveryAt !== undefined ? {
        executionAuthorization: { provenance: 'user_request', requestId, requestedAt: heldDeliveryAt },
      } : {}),
      ...(scenario.route === 'public-later-stop' ? { beforeSessionRunnerLaunch: async () => {
        laterStops++;
        await h.daemon.stopSession(h.sessionId);
        return true;
      } } : {}) });
  } else if (scenario.route === 'follow') {
    // A followed source is new input for an inactive Session: it crosses the
    // earlier automatic Stop like any Send, and never the person's own hold.
    await h.daemon.dispatchSessionFollowOccurrence({ destinationSessionId: h.sessionId, observations: [] });
    expect(followInputs).toHaveLength(1);
  } else if (scenario.route === 'ordinary-owner') {
    const credentials = await readStoredCredentialsForServerId('session-home');
    if (!credentials) throw new Error('Missing the installed Account sign-in');
    result = await runWithServerHttpBaseUrl(h.requester.bootstrap.serverHttpBaseUrl, () =>
      activatePendingInactiveSession({ ...h.daemon, credentials,
        machineId: 'machine', sessionId: h.sessionId, requestId, pendingVersion: 1,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_requester_home', machineId: 'machine' }) }));
    expect(launches).toHaveLength(1);
    const launchRead = ordinaryPendingHomeQuestions.indexOf('session-detail:session-control');
    expect(launchRead).toBeGreaterThan(0);
    expect(ordinaryPendingHomeQuestions.slice(0, launchRead)).toEqual([
      'session-detail:manual-recovery', 'pending', 'pending', 'session-detail:manual-recovery', 'machine',
    ]);
  } else if (scenario.route === 'owner') {
    result = await activatePendingInactiveSession({ ...h.daemon, credentials: h.requester.bootstrap.credentials,
      machineId: 'machine', sessionId: h.sessionId, requestId, pendingVersion: 1 });
  } else {
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => String(input) === 'https://session-home.test/v1/features'
      ? Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {
        serverIdentity: { serverIdentityId: 'srv_requester_home' } } })) : originalFetch(input, init)));
    await activateRequesterPendingSession({ ...h.daemon, machineId: 'machine',
      binding: { sessionId: h.sessionId, attribution: h.requester.bootstrap.attribution },
      resolveRequesterSessionRuntimeContext: h.resolveRequesterRuntime,
      releaseRequesterSessionRuntimeContext: context => releaseUnretainedRequesterSessionRuntimeContext(context,
        [...h.trackedSessionsByKey.values()].map(tracked => tracked.requesterSessionRuntimeContext)),
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: 'https://session-home.test', resolveCurrentMachineId: () => 'machine' }) });
  }
  if (heldDeliveryAt !== undefined) {
    if (heldDeliveryAt < stop.requestedAtMs) {
      expect(publicResult).toMatchObject({ type: 'error',
        errorDetail: { kind: 'launch_error', code: 'held_by_person' } });
      expect(launches).toHaveLength(0);
    } else {
      expect(launches).toHaveLength(1);
      expect(sessionReadPurposes.filter(purpose => purpose === 'session-detail:session-control'
        || purpose === 'session-detail:manual-recovery')).toEqual(['session-detail:session-control']);
    }
    expect(failureReports).toEqual([]);
    expect(raw.pendingCount).toBe(1);
  } else if (transientRead) {
    expect(publicResult).toMatchObject({ type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE',
      errorDetail: { kind: 'launch_error', code: 'authority_unavailable' } });
    expect(launches).toHaveLength(0);
    expect(failureReports).toEqual([]);
    expect(raw.pendingCount).toBe(1);
  } else if (stopped && (personMessageAt === undefined || personMessageAt < stop.requestedAtMs)
    || personHold || scenario.stop === 'archived' || scenario.stop === 'authority-unavailable'
    || scenario.stop === 'missing-session'
    || scenario.route === 'public-later-stop') {
    expect(launches).toHaveLength(0);
    expect(failureReports).toEqual([]);
    if (scenario.route === 'public') {
      expect(publicResult).toMatchObject({ type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED',
        errorDetail: { kind: 'launch_error', code: scenario.stop === 'archived' ? 'archived'
          : scenario.stop === 'authority-unavailable' || scenario.stop === 'missing-session' ? 'authority_unavailable' : 'held_by_person' } });
      if (publicResult?.type !== 'error') throw new Error('Expected a refused launch');
      expect(normalizeSpawnSessionErrorDetail(publicResult.errorDetail)).toEqual(publicResult.errorDetail);
      expect(raw.pendingCount).toBe(1);
    }
    if (scenario.route === 'public-later-stop') {
      expect(laterStops).toBe(1);
      expect(publicResult).toMatchObject({ type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE',
        errorDetail: { kind: 'launch_error', code: 'intent_changed' } });
    }
    if (scenario.route === 'owner') expect(result).toEqual({ status: 'not-needed', reason: 'held' });
  } else {
    if (brokered) expect(diagnostic).toHaveBeenCalledWith('[DAEMON RUN] Team credential launch binding', expect.objectContaining({
      code: 'accepted_brokered_provider_model', sessionId: h.sessionId, resourceId: 'pool' }));
    expect(launches, JSON.stringify({ sessionReads, publicResult, resume: await resume.mock.results[0]?.value,
      failureReports, requesterStage: h.readRequesterRecoveryStage() })).toHaveLength(1);
    if (scenario.route === 'owner') expect(failureReports)
      .toMatchObject([{ requestId, requestedAt: 30, failureCode: 'runtime_start_failed' }]);
  }
  if (!scenario.route.startsWith('public') && scenario.route !== 'follow') expect(resume).toHaveBeenCalledOnce();
  expect(result?.status).not.toBe('activated');
  const finalMetadata = tryDecryptSessionOwnerMetadataView({ credentials: h.requester.bootstrap.credentials,
    accountEncryptionMode: 'plain', rawSession: raw });
  expect(finalMetadata?.sessionExplicitStopV1)
    .toEqual(personHold ? expect.objectContaining({ cause: 'explicit_stop' })
      : scenario.stop === 'authority-unavailable' ? {} : stopped ? stop : undefined);
  if (scenario.stop === 'then-person-resume') {
    // Fresh person intent still uses the public port; a failed physical launch
    // must not clear the hold it observed.
    await h.daemon.spawnSession({ directory: h.cwd, existingSessionId: h.sessionId, resume: 'original-conversation',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      executionAuthorization: { provenance: 'user_request', requestId: 'fresh-person-resume' } });
    expect(launches).toHaveLength(1);
    expect(JSON.parse(raw.metadata!).sessionExplicitStopV1).toEqual(stop);
  }
}), 120_000);

it.each([
  { name: 'ends an approved Session tree', actor: 'requester', caller: 'lead-session', readable: true, tree: 'stable',
    settled: { status: 'ended', outcomes: [{ outcome: 'ended' }] } },
  { name: 'ends an approved Session tree after a child joins', actor: 'requester', caller: 'lead-session', readable: true, tree: 'growing',
    settled: { status: 'ended', outcomes: [{ outcome: 'ended' }] } },
  { name: 'stops the runner another of their Sessions selected', actor: 'requester', caller: 'lead-session', readable: true,
    settled: { status: 'ended', outcomes: [{ outcome: 'ended' }] } },
  { name: 'refuses a person who does not own the Session', actor: 'stranger', caller: 'lead-session', readable: false,
    settled: { status: 'refused', outcomes: [{ outcome: 'refused', reasonCode: 'access_denied' }] } },
  { name: 'refuses a requester whose Home no longer opens the Session', actor: 'requester', caller: 'lead-session', readable: false,
    settled: { status: 'refused', outcomes: [{ outcome: 'refused', reasonCode: 'runner_signal_incomplete' }] } },
  { name: 'refuses a Session that stops itself', actor: 'requester', caller: 'project-session', readable: true,
    settled: { status: 'refused', outcomes: [{ outcome: 'refused', reasonCode: 'runner_signal_incomplete' }] } },
])('Session MCP process control on a shared Machine $name', async scenario => withTempHappyCliEntrypoint(async runner => {
  vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', runner);
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude', false, undefined, pluginReloadController,
    { processEnv: { HAPPIER_CLAUDE_PATH: process.execPath },
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_requester_home', machineId: 'machine' }),
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) } });
  const child = childProcesses.spawn(process.execPath, ['-e', `
    const { spawn } = require('node:child_process');
    process.on('message', () => {
      const member = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      member.once('spawn', () => process.send(member.pid));
    });
    process.send('ready');
  `], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const members: number[] = [];
  const addMember = async () => {
    const message = once(child, 'message');
    child.send('add');
    const [pid] = await message;
    if (typeof pid !== 'number') throw new Error('Missing fixture child PID');
    members.push(pid);
  };
  const exited = once(child, 'exit');
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    for (const pid of members) {
      try { process.kill(pid, 'SIGKILL'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
  });
  await once(child, 'message');
  if (scenario.tree) await addMember();
  const identity = await readProcessIdentityByPid(child.pid!);
  if (!identity) throw new Error('Missing owned runner identity');
  const tracked = { ...h.tracked, pid: child.pid!, sessionRunnerPid: child.pid!, childProcess: child,
    processStartTimeMs: identity.processStartTimeMs, processCommandHash: hashProcessCommand(identity.command) };
  h.trackedSessionsByKey.clear();
  h.trackedSessionsByKey.set(tracked.trackingKey, tracked);
  await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: h.sessionId, startedBy: 'daemon',
    processStartTimeMs: identity.processStartTimeMs, processCommandHash: tracked.processCommandHash });

  const credentials = scenario.actor === 'requester' ? h.requester.bootstrap.credentials : { token: 'stranger-token', encryption: null };
  const raw = createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain', machineId: 'machine', path: h.cwd,
    metadata: JSON.stringify({ machineId: 'machine', path: h.cwd, flavor: 'claude' }) });
  // Home admits this Machine Action for the Machine. It refuses the Action's proof on a separate Session,
  // and opens that Session only for an Account that may see it.
  const sessionReads: string[] = [];
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, config, ...rest) => {
    if (new URL(String(url)).pathname !== `/v2/sessions/${h.sessionId}`) return get(url, config, ...rest);
    // Only string names cross the wire; the signed carrier also holds a host-local Symbol.
    const headers = Object.fromEntries(Object.entries(config?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), String(value)]));
    if (EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER in headers) {
      sessionReads.push('action proof');
      return { status: 403, data: { error: 'action_forbidden' } };
    }
    const isRequester = headers.authorization === `Bearer ${h.requester.bootstrap.credentials.token}`;
    sessionReads.push(isRequester ? 'requester' : 'another Account');
    return isRequester && scenario.readable ? { status: 200, data: { session: raw } } : { status: 404, data: { error: 'Session not found' } };
  });
  const patch = vi.spyOn(axios, 'patch').mockRejectedValue(new Error('This Home stores no Session metadata'));

  const installationId = h.f.installation.installationId;
  const machineAdmission = { machineId: 'machine', installationId, custodianAccountId: 'custodian', actorAccountId: scenario.actor,
    role: 'manage', encryptionMode: 'plain' } as const;
  const sessionActionOrigin = { v: 1, caller: { kind: 'session', sessionId: scenario.caller, starterDepth: 0, turnDepth: 0 },
    sourceTurnId: 'turn', requestId: 'stop', callerPermissionMode: 'default' } as const;
  const actionId = scenario.tree ? 'machines.processes.kill' : 'machines.processes.stop';
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-stop', binding: {
    accountId: scenario.actor, custodianAccountId: 'custodian', serverIdentityId: 'srv_requester_home', machineId: 'machine', installationId,
    admittedMachineRole: 'manage', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
    actionId, requestId: 'stop', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId: 'machine' }, sessionActionOrigin,
    sessionActionSource: { machineId: 'machine', installationId } } });
  // Ingress retains the admitted person's own Account custody beside the signed Action.
  Object.defineProperty(authorization, 'requesterAccountProjection', { enumerable: true, value: { [requesterActionContext]: {
    authorization, credentials, serverHttpBaseUrl: 'https://session-home.test', savedSecretOperationContext: {}, isCurrent: async () => true,
  } as unknown as RequesterAccountActionContext } });

  const ownership = createProcessOwnershipRuntime({ daemonScopeKey: resolveProcessOwnerScopeKey(h.f.directory),
    listRoots: snapshot => listHappierProcessRoots({ snapshot, trackedSessions: h.trackedSessionsByKey.values() }) });
  const leftBehind = createLeftBehindPass({ processOwnershipRuntime: ownership });
  onTestFinished(() => leftBehind.dispose());
  const requesterForOwner = () => ({ accountId: 'requester' });
  const actions = createProcessActionExecutor({ ownership, leftBehind, allProcessesVisible: () => false, requesterForOwner,
    prepareKill: h.daemon.processActionLifecycle.prepareKill,
    ...createProcessActionOwnerAdapters({}),
    stopOwner: (root, execution) => root.owner.kind === 'session'
      ? h.daemon.processActionLifecycle.stopExactSession({ sessionId: root.owner.sessionId,
        pid: root.pid, start: root.start, ...execution }) : Promise.resolve(false) });
  const view = createMachineProcessesView({ processOwnershipRuntime: ownership, leftBehind,
    machineVitals: createMachineVitalsSampler({ readers: { read: async () => ({ state: 'unavailable', reason: 'helper_missing' }) },
      historyStore: await createMinuteHistoryStore({ directory: join(h.f.directory, 'stop-vitals') }) }),
    platform: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux',
    allProcessesVisible: () => false, requesterForOwner });
  onTestFinished(() => view.dispose());
  const handlers: RpcHandlerMap = new Map();
  registerDaemonProcessesRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, { view, actions,
    target: () => ({ serverId: 'session-home', machineId: 'machine', installationId, custodianAccountId: 'custodian' }) });
  const ref = processRef(tracked.pid, { startTimeMs: tracked.processStartTimeMs });
  const rpcContext = { signal: h.signal, machineAdmission, sessionActionOrigin, callerInputAuthorization: authorization,
    verifyMachineAdmissionCurrent: async () => true };
  const owner = { kind: 'session' as const, sessionId: h.sessionId };
  let result;
  if (scenario.tree) {
    let saved: ApprovalRequest | null = null;
    const executor = createActionExecutor({
      readActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {
        'machines.processes.kill': { approvalRequiredSurfaces: ['agent'] },
      } }),
      approvalsCreate: async ({ request }) => { saved = ApprovalRequestV2Schema.parse(request); return { artifactId: 'kill-approval' }; },
      approvalsGet: async () => saved,
      approvalsUpdate: async ({ request }) => {
        if (!saved) throw new Error('Missing approval');
        const transition = decideApprovalRequestTransition(saved, request);
        if (!transition.ok) return transition;
        saved = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
      sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
      machineProcessesAction: async ({ actionId, input }) => handlers.get(actionId === 'machines.processes.list'
        ? RPC_METHODS.MACHINES_PROCESSES_LIST : RPC_METHODS.MACHINES_PROCESSES_KILL)!(input, rpcContext),
    });
    const accountContext = { serverId: 'session-home', serverIdentityId: 'session-home',
      runtimeAccountId: scenario.actor, defaultSessionMachineId: 'machine' } as const;
    const agentContext = { ...accountContext, surface: 'agent', authority: 'account_automation',
      actionRequestId: 'stop', defaultSessionId: scenario.caller, actionCaller: sessionActionOrigin.caller } as const;
    const read = await executor.execute('machines.processes.list', { machineId: 'machine', sessionId: h.sessionId }, agentContext);
    if (!read.ok) throw new Error(read.error);
    const listed = MachineProcessesAnswerV1Schema.parse(read.result);
    const root = listed.owners.find(entry => entry.owner.kind === 'session' && entry.owner.sessionId === h.sessionId)
      ?.members.find(member => member.pid === tracked.pid);
    expect(root).toMatchObject({ level: 'proven' });
    if (!root) throw new Error('Session runner missing from list');
    const proposed = await executor.execute('machines.processes.kill', {
      machineId: 'machine', targets: [{ ref: root.ref, expect: { level: root.level, owner } }], tree: true,
    }, agentContext);
    expect(proposed).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'kill-approval' } });
    expect(child.exitCode).toBeNull();
    if (scenario.tree === 'growing') await addMember();
    const accepted = await executor.execute('approval.request.decide', { artifactId: 'kill-approval', decision: 'approve' },
      { ...accountContext, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    if (!accepted.ok) throw new Error('Approval replay failed');
    result = MachineProcessesActionResultV1Schema.parse(
      (accepted.result as { execution: { result: unknown } }).execution.result);
  } else {
    result = MachineProcessesActionResultV1Schema.parse(await handlers.get(RPC_METHODS.MACHINES_PROCESSES_STOP)!({
      machineId: 'machine', targets: [{ ref, expect: { level: 'proven', owner } }],
    }, rpcContext));
  }

  expect(result, `Home Session reads: ${sessionReads.join(', ') || 'none'}`).toMatchObject(scenario.settled);
  if (result.status === 'ended') {
    await exited;
    for (const pid of members) expect(await readProcessIdentityByPid(pid)).toBeNull();
    expect(new Set(sessionReads), 'Every Session read uses the requester\'s own Account').toEqual(new Set(['requester']));
    // The ended runner still publishes its ordinary exit; only an explicit Stop would add a hold.
    expect(JSON.stringify(patch.mock.calls)).not.toContain(SESSION_EXPLICIT_STOP_METADATA_KEY);
  } else {
    expect([child.exitCode, child.signalCode], 'A refused Stop signals nothing').toEqual([null, null]);
    expect(patch).not.toHaveBeenCalled();
  }
}), 120_000);

it('carries the Direct Agent sign-in refusal on queued Send and explicit Resume of a stopped borrower Session', async () => withTempHappyCliEntrypoint(async runner => {
  vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', runner);
  const resolveOrigin = async () => ({ serverIdentityId: 'srv_requester_home', machineId: 'machine' });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude', false, undefined, pluginReloadController, {
    processEnv: { HAPPIER_CLAUDE_PATH: process.execPath },
    resolveCurrentMachineExecutionOriginContext: resolveOrigin,
    resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
  });
  h.trackedSessionsByKey.clear();
  const spawn = vi.mocked(cliProcess.spawnHappyCLI).mockClear();
  const nativeSpawn = childProcesses.spawn;
  const runnerLaunches: unknown[] = [];
  vi.spyOn(childProcesses, 'spawn').mockImplementation((...args: Parameters<typeof nativeSpawn>) => {
    if (args[1]?.includes('--started-by')) {
      runnerLaunches.push(args[1]);
      throw new Error('Unexpected runner launch after Home refusal');
    }
    return nativeSpawn(...args);
  });
  syncBuiltinESMExports();

  const resourceId = 'lender-direct-resource';
  const reason = 'connected_service_credential_reconnect_required';
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const selection = { source: 'team_resource', resourceId, deliveryMode: 'direct', disclosedMember: { service, accountId: 'lender' } };
  const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: resourceId, teamId: null, displayName: { content: { t: 'plain', v: 'Shared Claude sign-in' }, recipientEnvelope: null },
    resourceRevision: 2, readiness: { kind: 'source_unavailable' }, recoveryAction: 'source_owner_action', mayBroker: false, mayReceiveDirect: false,
    directMaterialState: 'current', sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [],
    sourcePresentation: { kind: 'connected_service', service },
  });
  const stop = { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 20 };
  const requestId = 'pending-after-stop';
  const requestedAt = 30;
  const raw = createSessionRecordFixture({
    id: h.sessionId, ownerAccountId: 'requester', machineId: 'machine', path: h.cwd, encryptionMode: 'plain',
    metadata: JSON.stringify({
      machineId: 'machine', path: h.cwd, flavor: 'claude', claudeSessionId: 'original-conversation',
      connectedServices: { v: 2, bindingsByServiceId: { [service.pluginId + '/' + service.localId]: selection } },
      connectedServiceMaterializationIdentityV1: generateConnectedServiceMaterializationIdentityV1(),
      sessionExplicitStopV1: stop,
    }),
    pendingCount: 1, pendingVersion: 1,
    pendingActivationAuthorization: { requestId, requestedAt, status: 'waiting', admittedTarget: {
      homeId: 'srv_requester_home', accountId: 'requester', sessionId: h.sessionId, machineId: 'machine',
      installationId: h.f.installation.installationId,
    } },
  });
  const pending = [{
    localId: requestId, messageRole: 'user', authorAccountId: 'requester', personMessageAt: requestedAt,
    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Keep my queued message' } } },
    requestedAction: { v: 1, kind: 'enqueue' }, deliveryStatus: { status: 'queued' },
  }];
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, ...args) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${h.sessionId}`) return { status: 200, data: { session: raw } };
    if (path === `/v2/sessions/${h.sessionId}/pending`) return { status: 200, data: { pending } };
    if (path === `/v1/access-keys/${h.sessionId}/machine`) return { status: 200, data: { accessKey: { id: 'existing-session-machine-tuple' } } };
    return get(url, ...args);
  });
  const directPath = teamCredentialDirectMaterialPathV1({ teamId: null, resourceId });
  const opens: unknown[] = [];
  const pendingWrites: unknown[] = [];
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    const { pathname } = new URL(String(config.url));
    if (pathname !== TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
      throw new Error('Unexpected Home Action: ' + pathname);
    }
    const request = TeamCredentialResourceDiscoverInputV1Schema.parse(config.data);
    expect(request).toMatchObject({ includeAccountShares: true, resourceIds: [resourceId] });
    const page = { resources: [resource], nextCursor: null };
    return { status: 200, data: { ...page, failures: [],
      ...(request.applications ? { applicationPages: request.applications.map(() => page) } : {}) } };
  });
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, data, config) => {
    const { origin, pathname } = new URL(String(url));
    if (pathname === directPath) {
      expect(origin).toBe('https://session-home.test');
      expect(config?.headers?.Authorization).toBe(`Bearer ${h.requester.bootstrap.credentials.token}`);
      opens.push(TeamCredentialDirectMaterialOpenRequestV1Schema.parse(data));
      return { status: 400, data: { error: reason } };
    }
    if (pathname === `/v2/sessions/${h.sessionId}/pending/activation/fail`) {
      expect(origin).toBe('https://session-home.test');
      expect(config?.headers?.Authorization).toBe(`Bearer ${h.requester.bootstrap.credentials.token}`);
      pendingWrites.push({ body: PendingActivationFailureRequestV1Schema.parse(data),
        details: PendingActivationFailureDetailsV1Schema.parse(JSON.parse(String(config?.params?.failureDetails))) });
      if (raw.pendingActivationAuthorization) {
        raw.pendingActivationAuthorization = { ...raw.pendingActivationAuthorization,
          status: 'failed', failureCode: 'runtime_start_failed' };
      }
      return { status: 200, data: { ok: true, didFail: true } };
    }
    return post(url, data, config);
  });
  const openContract = { resourceId, consumer: { kind: 'session', sessionId: h.sessionId },
    slot: { kind: 'connected_service_purpose', purpose: { consumer: { pluginId: service.pluginId, localId: 'claude' },
      purpose: 'model_upstream' } } };
  const refused = { type: 'error', errorDetail: { kind: 'launch_error', code: reason,
    teamCredential: { v: 1, resourceId, reasonCode: reason } } };
  const pendingSpawn = vi.spyOn(h.daemon, 'spawnSessionForInternalResume');
  await activateRequesterPendingSession({ ...h.daemon, machineId: 'machine',
    binding: { sessionId: h.sessionId, attribution: h.requester.bootstrap.attribution },
    resolveRequesterSessionRuntimeContext: h.resolveRequesterRuntime,
    releaseRequesterSessionRuntimeContext: context => releaseUnretainedRequesterSessionRuntimeContext(context,
      [...h.trackedSessionsByKey.values()].map(tracked => tracked.requesterSessionRuntimeContext)),
    resolveCurrentMachineExecutionOriginContext: resolveOrigin,
  });
  expect.soft(opens.splice(0)).toMatchObject([openContract]);
  expect.soft(await pendingSpawn.mock.results[0]?.value).toMatchObject(refused);

  const explicitResume = await h.daemon.spawnSession({ directory: h.cwd, existingSessionId: h.sessionId, resume: 'original-conversation',
    backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
    executionAuthorization: { provenance: 'user_request', requestId: 'person-resume' },
  });
  expect.soft(opens).toMatchObject([openContract]);
  expect.soft(explicitResume).toMatchObject(refused);
  expect.soft(pendingWrites).toMatchObject([{
    body: { requestId, requestedAt, failureCode: 'runtime_start_failed' },
    details: { reason: 'spawn-rejected', runtimeReason: TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1 + reason },
  }]);
  expect.soft(runnerLaunches).toEqual([]);
  expect.soft(spawn).not.toHaveBeenCalled();
}), 120_000);

it.each((['definite', 'transient', 'replaced', 'wrong-target', 'continuation', 'continuation-stale',
  'continuation-unavailable', 'continuation-replaced', 'continuation-wrong-target', 'continuation-stopped'] as const)
  .flatMap(disposition => (disposition.startsWith('continuation') ? [true, false] : [true])
    .map(respawnEnabled => ({ disposition, respawnEnabled }))))(
  'settles only the exact current pending activation after a post-webhook $disposition startup exit (respawn=$respawnEnabled)', async ({ disposition, respawnEnabled }) => {
    const resolveOrigin = createCurrentMachineExecutionOriginContextResolver({ serverUrl: 'https://session-home.test',
      resolveCurrentMachineId: () => 'machine' });
    const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, false, undefined, undefined, {
      resolveCurrentMachineExecutionOriginContext: resolveOrigin,
      processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: String(respawnEnabled) },
    });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => String(input) === 'https://session-home.test/v1/features'
      ? Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {
        serverIdentity: { serverIdentityId: 'srv_requester_home' } } }))
      : originalFetch(input, init)));
    const warnings = vi.spyOn(logger, 'warn');
    const diagnostics = vi.spyOn(logger, 'debug');
    // A retry may prepare normally, but this test never launches a physical child.
    const spawn = vi.spyOn(cliProcess, 'spawnHappyCLI').mockImplementation(() => { throw new Error('Native launch unavailable in fixture'); });
    const requestId = 'original-pending';
    const requestedAt = 10;
    h.tracked.spawnOptions!.executionAuthorization = { provenance: 'user_request', requestId, requestedAt };
    // This is the same producer used by host construction failure publication.
    const error = new PromptStackPreparationError('unavailable', { kind: 'doc', artifactId: 'private-reference' });
    if (disposition !== 'transient') Object.assign(error, { cause: new HomeTargetResolutionError('profile_missing', 'private-reference') });
    const continuation = disposition.startsWith('continuation');
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error',
      error: continuation ? Object.assign(new Error('Agent session continuation is unreachable.'), {
        name: 'AgentSessionContinuationUnreachableError',
      }) : error, occurredAt: disposition === 'continuation-stale' ? 0 : 20 });
    const pendingActivationAuthorization = { requestId: disposition.endsWith('replaced') ? 'newer-pending' : requestId,
      requestedAt, status: 'waiting' as const, admittedTarget: { homeId: 'srv_requester_home',
        accountId: 'requester', sessionId: h.sessionId, machineId: 'machine',
        installationId: disposition.endsWith('wrong-target') ? 'replacement-installation' : h.f.installation.installationId } };
    const originalContent = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'original Pending input' } } } as const;
    const pending = [{ localId: requestId, messageRole: 'user', content: originalContent,
      requestedAction: { v: 1, kind: 'enqueue' }, deliveryStatus: { status: 'queued' } }];
    const get = vi.mocked(axios.get).getMockImplementation()!;
    let sessionReads = 0;
    const reports: unknown[] = [];
    vi.mocked(axios.get).mockImplementation(async (url, ...args) => {
      if (new URL(String(url)).pathname === `/v2/sessions/${h.sessionId}/pending`) {
        return { status: 200, data: { pending } };
      }
      if (new URL(String(url)).pathname === `/v2/sessions/${h.sessionId}`) {
        // The exit itself first retires the ended runner on Home. Home goes away after that,
        // before the daemon asks which waiting message the failed start belongs to.
        if (disposition === 'continuation-unavailable' && ++sessionReads > 1) throw Object.assign(new Error('private-response'), { code: 'ECONNREFUSED' });
        return { status: 200, data: {
        session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain', metadata: '{}',
          ownerAccountId: 'requester', origin: { kind: 'none' }, pendingCount: 1,
          // Home ends a start once; a later read says so.
          pendingActivationAuthorization: reports.length === 0 ? pendingActivationAuthorization
            : { ...pendingActivationAuthorization, status: 'failed', failureCode: 'runtime_start_failed' },
          latestTurnStatus: 'failed', lastRuntimeIssue: issue }) } };
      }
      return get(url, ...args);
    });
    const pendingWrites: string[] = [];
    const post = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, data, config) => {
      const path = new URL(String(url)).pathname;
      if (path.startsWith(`/v2/sessions/${h.sessionId}/pending`)) pendingWrites.push(path);
      if (path === `/v2/sessions/${h.sessionId}/pending/activation/fail`) {
        expect(new URL(String(url)).origin).toBe('https://session-home.test');
        expect(config?.headers?.Authorization).toBe(`Bearer ${h.requester.bootstrap.credentials.token}`);
        reports.push({ body: PendingActivationFailureRequestV1Schema.parse(data),
          details: PendingActivationFailureDetailsV1Schema.parse(JSON.parse(String(config?.params?.failureDetails))) });
        return { status: 200, data: { ok: true, didFail: true } };
      }
      return post(url, data, config);
    });
    // The Home Machine terminal transport is unavailable; that does not invent a publisher or block supervision.
    vi.spyOn(h.machine, 'captureMachineSessionTerminal').mockRejectedValue(new Error('Home terminal transport unavailable'));
    if (disposition === 'continuation-stopped') {
      // These are the explicit process Stop owner's stamps before the OS exit.
      h.tracked.stopRequestedAtMs = Date.now();
      h.tracked.stopRequestedReason = 'user_process_kill';
    }
    await h.daemon.onChildExited(h.tracked.pid, { reason: 'process-exit', code: continuation ? 78 : 1, signal: null });
    if (disposition === 'definite' || disposition === 'continuation') {
      await expect.poll(() => reports, { timeout: 10_000 }).toEqual([{ body: { requestId, requestedAt,
        failureCode: 'runtime_start_failed' }, details: { reason: 'spawn-rejected', spawnErrorCode: 'SPAWN_VALIDATION_FAILED' } }]);
    } else if (disposition === 'transient') {
      await expect.poll(() => diagnostics.mock.calls.some(([message]) => String(message)
        .startsWith(`[DAEMON RUN] Respawning runner for session ${h.sessionId}`)), { timeout: 10_000 }).toBe(true);
    }
    if (disposition !== 'transient' && disposition !== 'continuation-stopped') {
      await expect.poll(() => warnings.mock.calls.some(([message]) => String(message)
        .includes(`Respawn suppressed for session ${h.sessionId} (${continuation
          ? 'continuation unreachable' : 'startup dependency: profile_missing'})`)), { timeout: 10_000 }).toBe(true);
      // The terminal notification queues this same mutation without awaiting
      // it. Join the canonical PID queue before removing the fixture's Home.
      await clearSessionMarkerConnectedServiceRestartIntent(h.tracked.trackingKey);
    }
    if (continuation) {
      // Repeated exit notification cannot settle the original activation twice.
      await h.daemon.onChildExited(h.tracked.pid, { reason: 'process-exit', code: 78, signal: null });
      expect(spawn).not.toHaveBeenCalled();
    }
    // An older failure is not this runner's reason, but its message still ends with it instead of starting the next one.
    if (disposition === 'continuation-stale') await expect.poll(() => reports, { timeout: 10_000 }).toEqual([{ body: { requestId,
      requestedAt, failureCode: 'runtime_start_failed' }, details: { reason: 'ineligible' } }]);
    else if (disposition !== 'definite' && disposition !== 'continuation') expect(reports).toEqual([]);
    const failsActivation = ['definite', 'continuation', 'continuation-stale'].includes(disposition);
    expect(pendingWrites).toEqual(failsActivation ? [`/v2/sessions/${h.sessionId}/pending/activation/fail`] : []);
    // Home keeps the original queue row: supervision may report failure, never
    // consume, rewrite or replace the input that a person can retry later.
    expect((await axios.get(`https://session-home.test/v2/sessions/${h.sessionId}/pending`)).data.pending)
      .toEqual([{ localId: requestId, messageRole: 'user', content: originalContent,
        requestedAction: { v: 1, kind: 'enqueue' }, deliveryStatus: { status: 'queued' } }]);
    if (disposition === 'continuation-unavailable') {
      expect(diagnostics).toHaveBeenCalledWith('[DAEMON RUN] Continuation failure observation unavailable',
        expect.objectContaining({ phase: 'pending_activation_failure', exitCode: 78,
          // The requester owner retires authority after the failed Home read;
          // its final currentness error has no allowlisted platform code.
          errorClass: 'Error', errorCode: null }));
      const projection = diagnostics.mock.calls.filter(([message]) => message === '[DAEMON RUN] Continuation failure observation unavailable');
      expect(JSON.stringify(projection)).not.toContain('private-response');
    }
    expect(JSON.stringify(reports)).not.toContain('private-reference');
  },
);
