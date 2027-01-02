import axios, { AxiosHeaders } from 'axios';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { sealMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { sealAdmittedMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { teamCredentialDirectMaterialPathV1, TeamCredentialDirectMaterialPayloadV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import type { SessionTeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { Agent, createServer, request as requestHttp } from 'node:http';
import { join, resolve } from 'node:path';
import { readFile, rm } from 'node:fs/promises';
import tweetnacl from 'tweetnacl';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { MACHINE_CONTROL_TIMEOUT_MS } from '@happier-dev/iroh-native';
import { IrohNativeOperationError } from '@happier-dev/iroh-native/node';
import { createProviderBrokerRouteGrantSigningInputV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { afterAll, afterEach, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { buildUsageLimitIssueFingerprint, ConnectedServiceCredentialRevisionV1Schema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderConnectionIdSchema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import type { TeamCredentialProviderModelCatalogEntryV1 } from '@happier-dev/protocol/teams';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { openSessionTeamCredentialProviderBinding } from '@/providers/broker/sessionTeamCredentialProviderBinding';
import { resolveTeamCredentialModelCompatibility } from '@/providers/broker/teamCredentialModelCompatibility';
import { projectAgentProviderBrokerApplications } from '@/providers/broker/applicationProjection';
import { isSameTeamCredentialBrokerApplication } from '@/providers/broker/teamCredentialModelCatalog';
import { PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER, PROVIDER_BROKER_ENDPOINT_PATH_HEADER, PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH } from '@/providers/broker/providerBrokerPrivateProtocol';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
// Parse the real broker producer with the exact plugin-open consumer, not a
// test copy of the Codex engine-config schema. No production private import.
import { parseCodexProviderBindingEngineConfigV1 } from '../../../../../packages/plugins/codex/src/agent/providerBinding/runtimeConfig';
import { configuration } from '@/configuration';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority,
  readCurrentRunnerAgentRuntimeDaemonServiceAuthority, removeAgentRuntimeDaemonServiceAuthorityIfOwned } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { openCurrentRunnerTeamCredentialProviderBinding, readCurrentRunnerTeamCredentialBrokerFailureEvidence } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import type { SessionTurnMutationV1 } from '@happier-dev/protocol';
import { presentSessionTeamCredentialDenial } from '../../../../ui/sources/components/sessions/presentation/sessionTeamCredentialDenialPresentation';
import { classifyPrimarySessionRuntimeIssue, readSessionPreparationFailureDiagnostic } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { AGENT_RUNTIME_DAEMON_SERVICES_PATH, AgentRuntimeDaemonServiceRequestV1Schema, AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { logger } from '@/ui/logger';
import { createDaemonMachineIrohRuntime, type DaemonMachineIrohRuntime } from '@/daemon/peer/iroh/daemonMachineIrohRuntime';
import { createProviderBrokerMachineCarrierTunnelOpen } from '@/daemon/peer/iroh/providerBrokerMachineCarrierTunnelOpen';
import { startPeerMediationLoopbackServer } from '@/daemon/peer/mediation/loopback/server';
import { openDaemonSessionTeamCredentialProviderBinding } from '@/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import {
  TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1,
  TeamCredentialResourceCatalogEntryV1Schema,
  TeamCredentialResourceDiscoverInputV1Schema,
  TeamCredentialResourceReadInputV1Schema,
} from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { ProviderBrokerOpenRequestV1Schema, type ProviderBrokerOpenRequestV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { TEAM_CREDENTIAL_ACTION_PATHS_V1 } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol';
import * as processIdentity from '@/daemon/processIdentity';
import { hashProcessCommand, listSessionMarkers, writeSessionMarker } from '@/daemon/sessionRegistry';
import { buildTrackedSessionFromMarker } from '@/daemon/sessions/trackedSessionFromMarker';
import { restoreMarkerSpawnOptions } from '@/daemon/reattach';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { createRunnerAgentSessionRuntimeSource } from '@/agent/runtime/session/process/runnerAgentSessionRuntimeSource';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry/registry';
import { resolveRunnerMcpServers } from '@/mcp/runtime/resolveRunnerMcpServers';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { ensureSkillSessionDirHttp } from '@/daemon/controlClient';
import { computePromptBundleDigestV1 } from '@happier-dev/protocol/prompts/library/promptLibraryDigests';
import { startProviderBrokerApplicationServer } from '@/providers/broker/providerBrokerApplicationServer';
import { SignedProviderBrokerModelRouteGrantV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { providerBrokerRouteGrantExpectedBindingV1 } from '@/daemon/peer/mediation/verifyProviderBrokerRouteGrantV1';
import { createSessionBrokerApplicationEvidence } from '@/providers/broker/sessionBrokerApplicationEvidence';
import { spawnPublicInstalledProjectAgentSession } from '@/daemon/testkit/publicInstalledProjectAgentSpawn.testkit';
import { requesterSessionCredentialPath, resolveRequesterSessionExecutionIdentityForHost } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture, createNativeSessionClientTestPort,
  createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { AgentRuntimeDaemonSessionOpenRequestV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentSessionProviderBindingV1 } from '@happier-dev/protocol/providers/sessions/agentSessionProviderBindingV1';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { authorizeResolvedAgentNativeExecLaunchForHost, issueAgentNativeLaunchQualifierForHost, spawnAuthorizedHostExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createSessionHolderSocketPath, requireSessionHolderExecutablePath, spawnSessionHolderChild } from '@/subprocess/supervision/sessionHolder';

await vi.hoisted(async () => {
  const path = new URL('../../../../ui/sources/dev/vitestRnShim.ts', import.meta.url).href;
  const { installVitestRnShim } = await import(path);
  installVitestRnShim();
});

// This composed CLI suite consumes the real UI denial presenter. Its native
// stylesheet boundary uses the same theme fixture as the owning UI testkit.
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('../../../../ui/sources/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('expo-updates', async () => {
  const { createExpoUpdatesMock } = await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates');
  return createExpoUpdatesMock();
});
vi.mock('@shopify/react-native-skia', async () => {
  const { createReactNativeSkiaMock } = await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia');
  return createReactNativeSkiaMock();
});
vi.mock('expo-file-system', async () => {
  const { createExpoFileSystemFileMock } = await import('../../../../ui/sources/dev/testkit/mocks/expoFileSystem');
  return createExpoFileSystemFileMock().module;
});

const nativeFetch = fetch;
const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null, port: 0,
  responseStatus: 0, responseBody: null as unknown, refusalReads: 0, serviceRequests: 0 }));
// Keep the real control app/dispatcher; only its OS listener uses an ephemeral port.
vi.mock('@/daemon/controlServer', async importOriginal => {
  const actual = await importOriginal<typeof import('@/daemon/controlServer')>();
  return { ...actual, startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    const app = actual.createDaemonControlApp(input);
    app.addHook('preHandler', async request => {
      if (request.url === AGENT_RUNTIME_DAEMON_SERVICES_PATH) boundary.serviceRequests++;
      if (request.url === AGENT_RUNTIME_DAEMON_SERVICES_PATH && request.body && typeof request.body === 'object'
        && 'operation' in request.body && request.body.operation && typeof request.body.operation === 'object'
        && 'kind' in request.body.operation && request.body.operation.kind === 'provider_broker.refusal.read') boundary.refusalReads++;
    });
    app.addHook('onSend', async (request, reply, payload) => {
      if (request.url === AGENT_RUNTIME_DAEMON_SERVICES_PATH && typeof payload === 'string') {
        boundary.responseStatus = reply.statusCode;
        boundary.responseBody = JSON.parse(payload);
      }
      return payload;
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('Missing private listener');
    boundary.port = address.port;
    return { port: address.port, stop: () => app.close() };
  } };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); boundary.control = null; });
afterAll(() => pluginReloadController.shutdown());

it.each(['direct', 'wrapped'] as const)('prepares grantee host input through readiness-issued authority and diagnoses a mis-bound Home (%s)', async mode => {
  const debug = vi.spyOn(logger, 'debug');
  const command = `${process.execPath} ${resolve(__dirname, '../../..', 'src/index.ts')} codex --started-by daemon`;
  // Install the OS boundary before production readiness captures its adapter.
  vi.spyOn(processIdentity, 'readProcessIdentityByPid').mockResolvedValue({ pid: process.pid,
    processStartTimeMs: 1, command });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', false, undefined, undefined,
    { machineAccess: { custodianAccountId: 'custodian', role: 'use' } });
  const requester = h.requester;
  expect(requester.bootstrap.savedSecretOperationContext.machineAdmission).toMatchObject({
    actorAccountId: 'requester', custodianAccountId: 'custodian',
  });
  expect(requester.bootstrap.allowNativeAccountCredentials).toBe(false);
  expect(vi.mocked(axios.post)).toHaveBeenCalledWith('https://session-home.test/v1/machines/machine/admission/verify',
    expect.objectContaining({ context: expect.objectContaining({ actorAccountId: 'requester', custodianAccountId: 'custodian', role: 'use' }) }),
    expect.anything());
  h.tracked.spawnOptions = { ...h.tracked.spawnOptions, existingSessionId: h.sessionId, teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' },
    teamId: 'team', resourceId: 'resource', expectedResourceRevision: 2, deliveryMode: 'brokered' }] };
  h.runner.processCommandHash = hashProcessCommand(command);
  h.tracked.processCommandHash = h.runner.processCommandHash;
  if (mode === 'wrapped') {
    // The launcher keeps exit custody; only the reported runner receives daemon authority.
    h.trackedSessionsByKey.clear();
    h.tracked.pid = 999_123_455;
    h.tracked.processStartTimeMs = 0;
    h.tracked.processCommandHash = hashProcessCommand('fixture-wrapper');
    h.tracked.runnerProcessIdentity = { ...h.runner, processCommand: command };
    h.trackedSessionsByKey.set(h.tracked.trackingKey, h.tracked);
  }
  const metadata = createTestMetadata({ hostPid: process.pid, hostProcessStartTimeMs: h.runner.processStartTimeMs,
    path: h.cwd, machineId: 'machine', startedBy: 'daemon', happyHomeDir: h.f.directory });
  const path = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: h.f.directory,
    publicReleaseRing: configuration.publicReleaseRing });
  h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = path;
  h.spawnAwaiterByKey.set(h.tracked.trackingKey, () => {});
  await writeSessionMarker({ trackingKey: h.tracked.trackingKey, pid: process.pid, happySessionId: h.sessionId, startedBy: 'daemon', cwd: h.cwd,
    processStartTimeMs: h.runner.processStartTimeMs, processCommandHash: h.runner.processCommandHash, processCommand: command,
    agentRuntimeDaemonServiceAuthorityFilePath: path });
  // The real readiness handler publishes authority before acknowledging the runner.
  const ready = await nativeFetch(`http://127.0.0.1:${boundary.port}/session-started`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-happier-daemon-token': boundary.control!.controlToken },
    body: JSON.stringify({ sessionId: h.sessionId, metadata }) });
  const readinessErrors = debug.mock.calls.filter(([label]) => String(label).startsWith('[DAEMON RUN] Canonical Session startup readiness failed'))
    .map(([label, error]) => `${label}: ${error instanceof Error ? error.message : ''}`);
  expect(ready.status, `${await ready.text()}: ${readinessErrors.join('; ')}`).toBe(200);
  expect(h.tracked.agentRuntimeDaemonServiceCapabilityHash).toBeTruthy();
  const issued = await readCurrentRunnerAgentRuntimeDaemonServiceAuthority({ happyHomeDir: h.f.directory,
    publicReleaseRing: configuration.publicReleaseRing, path, expectedSessionId: h.sessionId });
  if (!issued) throw new Error('Missing readiness authority');
  const expectedAuthority = { happyHomeDir: h.f.directory, publicReleaseRing: configuration.publicReleaseRing,
    path, sessionId: h.sessionId, runner: issued.runner, retainedAgent: issued.retainedAgent };
  expect(requester.bootstrap.attribution.accountId).toBe('requester');
  expect(requester.bootstrap.credentials.token).not.toBe('custodian-token');
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
    new URL(String(url)).hostname === '127.0.0.1' ? nativeFetch(url, init) : homeFetch(url, init));
  const source = await createRunnerAgentSessionRuntimeSource({ happyHomeDir: h.f.directory,
    publicReleaseRing: configuration.publicReleaseRing, authorityFilePath: path, expectedSessionId: h.sessionId,
    occurrenceId: 'qb174-runner' });
  if (!source) throw new Error('Readiness did not issue consumable runner authority');
  onTestFinished(() => source.retire?.());
  const readLog = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
  const refusalReadsBefore = boundary.refusalReads;
  try {
    await expect(source.daemonTurnContributionsBridge!.readTeamCredentialFailureEvidence!({
      sessionId: h.sessionId, turnId: 'refusal-read-turn',
    })).resolves.toBeNull();
    expect(boundary.refusalReads).toBe(refusalReadsBefore);
    h.tracked.activeTurnId = 'refusal-read-turn';
    await expect(readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority: expectedAuthority,
      turnId: 'refusal-read-turn' })).resolves.toEqual({ denial: null });
    await expect(readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority: expectedAuthority,
      turnId: 'previous-turn' })).resolves.toEqual({ denial: null });
    let evidenceCurrent = true;
    h.tracked.teamCredentialBrokerEvidence = createSessionBrokerApplicationEvidence({
      sessionId: h.sessionId, pid: issued.runner.pid, processStartTimeMs: issued.runner.processStartTimeMs,
      readActiveTurnId: () => h.tracked.activeTurnId ?? null, isCurrent: () => evidenceCurrent,
    });
    const denial = { v: 1, resourceId: 'PRIVATE_RESOURCE', reasonCode: 'resource_forbidden' } as const;
    h.tracked.teamCredentialBrokerEvidence.beginRequest()?.(denial);
    await expect(readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority: expectedAuthority,
      turnId: 'refusal-read-turn' })).resolves.toEqual({ denial });
    // A captured refusal belongs to its exact turn even after lifecycle tracking
    // clears or advances. The evidence owner still rejects a different turn.
    delete h.tracked.activeTurnId;
    await expect(readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority: expectedAuthority,
      turnId: 'refusal-read-turn' })).resolves.toEqual({ denial });
    h.tracked.activeTurnId = 'next-turn';
    await expect(readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority: expectedAuthority,
      turnId: 'refusal-read-turn' })).resolves.toEqual({ denial });
    await expect(readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority: expectedAuthority,
      turnId: 'next-turn' })).resolves.toEqual({ denial: null });
    evidenceCurrent = false;
    await expect(readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority: expectedAuthority,
      turnId: 'refusal-read-turn' })).resolves.toEqual({ denial: null });
    // One private RPC per demanded supported read; unsupported runners stay local.
    expect(boundary.refusalReads - refusalReadsBefore).toBe(7);
    const context = { sessionId: h.sessionId, pid: issued.runner.pid, processStartTimeMs: issued.runner.processStartTimeMs };
    expect(readLog.mock.calls.filter(([label, data]) => label === '[provider-broker-application]'
      && data && typeof data === 'object' && 'stage' in data && data.stage === 'evidence_read').map(([, data]) => data)).toEqual([
      { ...context, stage: 'evidence_read', turnId: 'refusal-read-turn', outcome: 'miss', reason: 'no_evidence' },
      { ...context, stage: 'evidence_read', turnId: 'previous-turn', outcome: 'miss', reason: 'no_evidence' },
      { ...context, stage: 'evidence_read', turnId: 'refusal-read-turn', outcome: 'hit' },
      { ...context, stage: 'evidence_read', turnId: 'refusal-read-turn', outcome: 'hit' },
      { ...context, stage: 'evidence_read', turnId: 'refusal-read-turn', outcome: 'hit' },
      { ...context, stage: 'evidence_read', turnId: 'next-turn', outcome: 'miss', reason: 'turn_mismatch' },
      { ...context, stage: 'evidence_read', turnId: 'refusal-read-turn', outcome: 'miss', reason: 'pid_mismatch' },
    ]);
    expect(readLog.mock.calls.filter(([label, data]) => label === '[provider-broker-application]'
      && data && typeof data === 'object' && 'stage' in data && data.stage === 'runner-refusal-read').map(([, data]) => data)).toContainEqual({
        ...context, stage: 'runner-refusal-read', turnId: 'refusal-read-turn', outcome: 'miss', reason: 'unsupported',
      });
  } finally {
    delete h.tracked.activeTurnId;
    delete h.tracked.teamCredentialBrokerEvidence;
    readLog.mockRestore();
  }
  const engines = await resolveCliEngineRegistry({ happyHomeDir: h.f.directory, backendId: 'codex',
    requireRunnerAgentSessionRuntimeSource: true, runnerAgentSessionRuntimeSource: source });
  const resolution = await engines.resolveForBackendId('codex');
  if (!resolution) throw new Error('Missing admitted Codex engine');
  const plan = await resolution.engineAdapter.runtimeCore.createSessionRuntime({ credentials: requester.bootstrap.credentials,
    directory: h.cwd, backendTarget: { kind: 'backend', backendId: 'codex' } });
  const bridge = plan.deps?.sessionLoopLifecycleDeps?.daemonTurnContributionsBridge;
  const snapshot = requester.readAccountSettingsSnapshot();
  if (!snapshot) throw new Error('Missing captured requester settings');
  const session = applyRunnerMcpSessionContext({ sessionId: h.sessionId,
    getServerBinding: () => ({ serverId: 'session-home', serverUrl: requester.bootstrap.serverHttpBaseUrl }),
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: h.sessionId, encryptionMode: 'plain' }), updateMetadata() {},
    enqueueSessionEventCommitted: async () => ({ persisted: true, delivered: true }),
  }, { getPluginMcpPort: () => bridge?.pluginMcp ?? null });
  boundary.responseBody = null;
  const prepared = await resolveRunnerMcpServers({ session, credentials: requester.bootstrap.credentials,
    // A grantee runner has Session authority, while its Account catalog credentials remain withheld.
    accountCredentials: null,
    operationContext: requester.bootstrap.savedSecretOperationContext,
    accountSettings: snapshot.settings, accountSettingsSnapshot: { ...snapshot, mcpServerCatalog: { status: 'ready',
      authority: 'active', catalog: { v: 1, servers: [], bindings: [] }, revision: 1, diagnostics: [] } },
    machineId: 'machine', directory: h.cwd, agentId: 'codex', agentAcceptsUserMcp: true,
    includeHappierMcpServer: false, sessionMetadata: metadata });
  onTestFinished(() => prepared.happierMcpServer.stop());
  expect(prepared.mcpServers).toEqual({});
  // Without Account catalog authority the runner does not request Account MCP projection.
  expect(boundary.responseBody).toBeNull();
  // The installed engine still exposes the same daemon port for an explicitly supplied catalog.
  const pluginPort = session.getPluginMcpPort?.();
  if (!pluginPort) throw new Error('Missing composed runner MCP port');
  const pluginPreparation = await pluginPort.prepare({ catalog: { v: 1, servers: [], bindings: [] }, directory: h.cwd });
  onTestFinished(() => pluginPreparation.dispose());
  await expect(pluginPreparation.materialize([])).resolves.toEqual([]);
  expect(boundary.responseBody).toMatchObject({ ok: true,
    result: { kind: 'mcp.plugin.materialized', servers: [] } });
  // Materialize through the same real authenticated control app used in host input setup.
  const files = [{ path: 'SKILL.md', contentKind: 'utf8' as const, contentBase64: Buffer.from('---\nname: sample\ndescription: Test\n---\nSkill body').toString('base64') }];
  const skill = await ensureSkillSessionDirHttp({ ownerKey: h.sessionId, items: [{ skillId: 'sample', name: 'sample',
    digest: computePromptBundleDigestV1({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: files }), files }], nativeDisables: [] },
    { target: { pid: process.pid, httpPort: boundary.port, controlToken: boundary.control!.controlToken } },
    { pid: process.pid, metadata });
  expect(await readFile(join(skill.skillsRoot, 'sample', 'SKILL.md'), 'utf8')).toContain('Skill body');
  // A wrong Home must remain refused, with one closed diagnostic and no transport effect.
  const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
  const requestsBeforeWrongHome = boundary.serviceRequests;
  const wrongHome = join(h.f.directory, 'different-home');
  await openCurrentRunnerTeamCredentialProviderBinding({ authority: { ...expectedAuthority, happyHomeDir: wrongHome },
    operation: { kind: 'provider_broker.binding.open',
      resourceId: 'resource', expectedResourceRevision: 2, agentTargetKey: 'agent:codex', modelId: 'model' } })
    .then(() => { throw new Error('Wrong Home was admitted'); }, error => expect(error).toMatchObject({
      code: 'native_agent_privileged_effect_authority_unavailable' }));
  expect(boundary.serviceRequests).toBe(requestsBeforeWrongHome);
  expect(log).toHaveBeenCalledWith('[AgentRuntime] Daemon service authority refused', {
    sessionId: h.sessionId, checkpoint: 'authority_read', code: 'native_agent_privileged_effect_authority_unavailable',
  });
  expect(log.mock.calls.filter(([label]) => label === '[AgentRuntime] Daemon service authority refused')).toHaveLength(1);
  h.tracked.agentRuntimeRunnerRestartDisposition = 'runner_authority_unavailable';
  await openCurrentRunnerTeamCredentialProviderBinding({ authority: expectedAuthority,
    operation: { kind: 'provider_broker.binding.open', resourceId: 'resource', expectedResourceRevision: 2,
      agentTargetKey: 'agent:codex', modelId: 'model' } }).then(() => { throw new Error('Retired authority was admitted'); },
      error => expect(error).toMatchObject({ code: 'native_agent_privileged_effect_authority_unavailable' }));
  delete h.tracked.agentRuntimeRunnerRestartDisposition;
  expect(log).toHaveBeenCalledWith('[AgentRuntime] Daemon service authority refused', {
    sessionId: h.sessionId, checkpoint: 'daemon_response', operation: 'provider_broker.binding.open',
    httpStatus: 403, code: 'agent_runtime_daemon_service_forbidden',
  });
  const diagnostics = log.mock.calls.filter(([label]) => label === '[AgentRuntime] Daemon service authority refused');
  expect(diagnostics).toHaveLength(2);
  for (const privateValue of [path, h.f.directory, requester.bootstrap.credentials.token, 'custodian-token']) {
    expect(JSON.stringify(diagnostics)).not.toContain(privateValue);
  }
}, 180_000);

it.each(['before readiness', 'after readiness', 'replacement pid', 'replacement birth', 'wrapped runner', 'retired Account'] as const)(
  'retires only the departed runner metadata through daemon exit tracking (%s)', async scenario => {
    const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control);
    const warnings = vi.spyOn(logger, 'warn');
    const settlementFailures = () => warnings.mock.calls
      .filter(([label]) => label === '[DAEMON RUN] Session exit evidence settlement unavailable; retaining exit custody')
      .map(([, data]) => {
        const error = data && typeof data === 'object' && 'error' in data ? data.error : undefined;
        return error instanceof Error ? { name: error.name, code: Reflect.get(error, 'code'), message: error.message } : null;
      });
    const pid = 999_123_456;
    h.trackedSessionsByKey.clear();
    h.tracked.pid = pid;
    h.tracked.sessionRunnerPid = scenario === 'wrapped runner' ? pid + 1 : pid;
    h.tracked.runnerProcessIdentity = { pid: h.tracked.sessionRunnerPid,
      processStartTimeMs: scenario === 'wrapped runner' ? 2 : 1 };
    h.tracked.startedBy = 'terminal';
    h.trackedSessionsByKey.set(h.tracked.trackingKey, h.tracked);
    if (scenario === 'after readiness') h.tracked.happySessionMetadataFromLocalWebhook = createTestMetadata({ machineId: 'machine' });
    const metadata = { machineId: 'machine', hostPid: scenario === 'replacement pid' ? pid + 2 : h.tracked.sessionRunnerPid,
      hostProcessStartTimeMs: scenario === 'replacement birth' ? 3 : scenario === 'wrapped runner' ? 2 : 1,
      lifecycleState: 'running', lifecycleStateSince: 10, path: h.cwd };
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, options) => String(url).endsWith(`/v2/sessions/${h.sessionId}`)
      ? { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain',
          metadataLayoutVersion: 0, metadataVersion: 1, metadata: JSON.stringify(metadata) }) } }
      : get(url, options));
    const patch = vi.spyOn(axios, 'patch').mockResolvedValue({ status: 200, data: {
      success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 2 }, agentState: { version: 0 },
    } });
    if (scenario === 'retired Account') h.f.retire();
    await h.daemon.onChildExited(pid, { reason: 'process-exited', code: 1, signal: null });
    if (scenario === 'replacement pid' || scenario === 'replacement birth' || scenario === 'retired Account') {
      expect(patch).not.toHaveBeenCalled();
      // Nothing can be written for a person who signed out, so their ended Session just goes.
      if (scenario === 'retired Account') expect(h.trackedSessionsByKey.has(h.tracked.trackingKey)).toBe(false);
    } else {
      expect(settlementFailures()).toEqual([]);
      // Read the final owner envelope after the real layout migration and exit publication.
      const request = SessionMetadataTuplePatchV1Schema.parse(patch.mock.calls.at(-1)?.[1]);
      if (request.mode !== 'owner') throw new Error('Expected final owner metadata patch');
      const ownerMetadata = request.ownerMetadata;
      expect(ownerMetadata).toMatchObject({ t: 'plain' });
      if (ownerMetadata.t !== 'plain') throw new Error('Expected owner metadata');
      expect(ownerMetadata.v.workspace?.path).toBe(h.cwd);
      const runtime = ownerMetadata.v.runtime ?? {};
      expect(runtime).not.toHaveProperty('hostPid');
      expect(runtime).not.toHaveProperty('hostProcessStartTimeMs');
      expect(runtime).not.toHaveProperty('lifecycleState');
      expect(runtime).not.toHaveProperty('lifecycleStateSince');
      expect(runtime.terminal).toMatchObject({ mode: 'plain', controlServiceabilityV1: {
        v: 1, retired: true, state: 'unknown', reason: 'attachment_retired', observedAt: expect.any(Number),
      } });
      const writesAfterRetirement = patch.mock.calls.length;
      await h.daemon.onChildExited(pid, { reason: 'process-exited', code: 1, signal: null });
      expect(patch.mock.calls.length).toBe(writesAfterRetirement);
      // Feed the real exit producer's persisted envelope to the real Stop owner.
      // Restoring a PID-less fixture by hand would miss this producer/reader seam.
      const retiredRaw = createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain',
        metadataLayoutVersion: 1, metadataVersion: 2, metadata: JSON.stringify({ v: 1 }),
        ownerMetadata, share: null });
      vi.mocked(axios.get).mockImplementation(async (url, options) => String(url).endsWith(`/v2/sessions/${h.sessionId}`)
        ? { status: 200, data: { session: retiredRaw } } : get(url, options));
      await expect(h.daemon.stopSession(h.sessionId)).resolves.toEqual({ status: 'stopped' });
    }
  });

it('ends a start whose hosted Session died before its open, also while its exit can\'t be recorded at the Home', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control);
  const pid = 999_123_457;
  h.trackedSessionsByKey.clear();
  h.tracked.pid = pid;
  h.tracked.sessionRunnerPid = pid;
  h.tracked.runnerProcessIdentity = { pid, processStartTimeMs: 1 };
  h.tracked.startedBy = 'daemon';
  // A Session in a shared host has no child process of its own.
  delete h.tracked.childProcess;
  delete h.tracked.agentRuntimeDaemonServiceSessionOpenAttestation;
  h.trackedSessionsByKey.set(h.tracked.trackingKey, h.tracked);
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    if (String(url).endsWith(`/v2/sessions/${h.sessionId}`)) throw new Error('Home unavailable');
    return await get(url, options);
  });
  const caller = new AbortController();
  const opened = h.daemon.awaitAgentSessionOpen({ sessionId: h.sessionId, timeoutMs: null, signal: caller.signal });
  opened.catch(() => {});
  try {
    await h.daemon.onChildExited(pid, { reason: 'process-exited', code: 1, signal: null });
    expect(h.trackedSessionsByKey.has(h.tracked.trackingKey)).toBe(true);
    await expect(Promise.race([opened, new Promise(resolve => setTimeout(resolve, 5_000, 'still waiting'))]))
      .resolves.toMatchObject({ status: 'runner_exited' });
  } finally {
    caller.abort();
  }
}, 60_000);

it('reopens a guest Session with the restored broker revision when the runner retains the old revision', async () => {
  const timing = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  let revision = 0;
  let entitled = true;
  let nextSettingsReadFails = false;
  let failedSettingsReads = 0;
  let settingsVersion = 0;
  const openedRevisions: number[] = [];
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', false, undefined, undefined, {
    freshRequesterCustody: true,
    machineAccess: { custodianAccountId: 'custodian', role: 'use' },
    readAdditionalHttpResponse: async url => {
      if (!url.endsWith('/v2/account/settings')) return undefined;
      if (nextSettingsReadFails) {
        nextSettingsReadFails = false;
        failedSettingsReads++;
        throw new axios.AxiosError('Requester Home connection interrupted', 'ERR_NETWORK');
      }
      return { status: 200, data: { content: { t: 'plain', v: {} }, version: settingsVersion } };
    },
    openTeamCredentialProviderBinding: async input => {
      expect(input.providerSettingsOperationContext?.credentials.token).toBe(h.requester.bootstrap.credentials.token);
      expect(input.providerSettingsOperationContext?.credentials.token).not.toBe('custodian-token');
      openedRevisions.push(input.expectedResourceRevision);
      return { providerBinding: {
        source: { kind: 'team_resource', resourceId: input.resourceId, resourceRevision: input.expectedResourceRevision },
        upstream: { protocol: 'openai-responses', normalizedUrl: 'https://provider.test/v1', credential: 'apiKey' },
        model: { id: input.modelId, name: 'Current model' }, materialization: { v: 1, kind: 'spawnEnv' },
      }, environmentOverlay: [], additionalRedactionValues: [], cleanup: () => undefined };
    },
  });
  const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource',
    teamId: 'team', deliveryMode: 'brokered' as const, expectedResourceRevision: 0,
    providerModelSelection: { agentTargetKey, modelId: 'current-model' } };
  h.tracked.spawnOptions = { ...h.tracked.spawnOptions, teamCredentialBindings: [binding],
    modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: null, modelId: 'current-model' } } };
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    if (!String(url).endsWith(`/v2/sessions/${h.sessionId}`)) return get(url, options);
    expect(options?.headers?.Authorization).toBe(`Bearer ${h.requester.bootstrap.credentials.token}`);
    return { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain',
      acceptedTeamCredentialBinding: entitled ? { ...binding, expectedResourceRevision: revision } : null }) } };
  });
  const open = (resourceId = binding.resourceId, expectedResourceRevision = binding.expectedResourceRevision) =>
    h.dispatch({ kind: 'provider_broker.binding.open', requestId: `current-${revision}`,
      resourceId, expectedResourceRevision, agentTargetKey, modelId: 'current-model' });
  const bindingTimings = () => timing.mock.calls.flatMap(([label, fields]) => {
    if (label !== '[Session launch] Phase timing' || !fields || typeof fields !== 'object'
      || !('sessionId' in fields) || fields.sessionId !== h.sessionId
      || !('phase' in fields) || typeof fields.phase !== 'string'
      || !fields.phase.startsWith('team_binding_')) return [];
    return [fields];
  });
  settingsVersion = 1;
  nextSettingsReadFails = true;
  await h.f.channel.hintSettings(settingsVersion);
  await expect(open()).resolves.toMatchObject({ ok: true, result: { kind: 'provider_broker.binding' } });
  expect(failedSettingsReads).toBe(1);
  expect(bindingTimings()).toEqual(['requester_custody', 'accepted_selection', 'publish_currentness'].map(phase => ({
    sessionId: h.sessionId, phase: `team_binding_${phase}`, status: 'completed', startedAtMs: expect.any(Number), durationMs: expect.any(Number),
  })));
  timing.mockClear();
  revision = 1;
  entitled = false;
  await expect(open()).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
  expect(bindingTimings().map(row => row.phase)).toEqual(['team_binding_requester_custody', 'team_binding_accepted_selection']);
  revision = 2;
  entitled = true;
  await expect(open('another-account-resource')).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
  await expect(open(binding.resourceId, 3)).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
  await expect(open()).resolves.toMatchObject({ ok: true, result: { kind: 'provider_broker.binding',
    providerBinding: { source: { resourceId: binding.resourceId, resourceRevision: 2 } } } });
  expect(openedRevisions).toEqual([0, 2]);
  expect(h.tracked.spawnOptions.teamCredentialBindings?.[0]?.expectedResourceRevision).toBe(0);
});

it.each(['direct', 'brokered'] as const)('opens A, B and A again for the same requester of a %s Team model', async deliveryMode => {
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const opened: string[] = [];
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', false, undefined, undefined, {
    openTeamCredentialProviderBinding: async input => {
      expect(input.providerSettingsOperationContext?.credentials.token).toBe(h.requester.bootstrap.credentials.token);
      expect(input.providerSettingsOperationContext?.credentials.token).not.toBe('custodian-token');
      opened.push(input.modelId);
      return { providerBinding: {
        source: { kind: 'team_resource', resourceId: input.resourceId, resourceRevision: input.expectedResourceRevision },
        upstream: { protocol: 'openai-responses', normalizedUrl: 'https://provider.test/v1', credential: 'apiKey' },
        model: { id: input.modelId, name: input.modelId }, materialization: { v: 1, kind: 'spawnEnv' },
      }, environmentOverlay: [], additionalRedactionValues: [], cleanup: () => undefined };
    },
  });
  const launched = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'original-resource',
    teamId: 'team', deliveryMode, expectedResourceRevision: 3 };
  h.tracked.spawnOptions = { ...h.tracked.spawnOptions, teamCredentialBindings: [launched],
    modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', resourceId: launched.resourceId,
      teamId: launched.teamId, deliveryMode: launched.deliveryMode, expectedResourceRevision: launched.expectedResourceRevision,
      agentTargetKey, modelId: 'original-model' } } };
  let accepted: typeof launched & { providerModelSelection?: { agentTargetKey: string; modelId: string } } = launched;
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    if (!String(url).endsWith(`/v2/sessions/${h.sessionId}`)) return get(url, options);
    expect(options?.headers?.Authorization).toBe(`Bearer ${h.requester.bootstrap.credentials.token}`);
    return { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain',
      acceptedTeamCredentialBinding: accepted }) } };
  });
  const open = (resourceId: string, modelId: string, expectedResourceRevision: number) =>
    h.dispatch({ kind: 'provider_broker.binding.open', requestId: `open-${resourceId}-${modelId}`,
      resourceId, expectedResourceRevision, agentTargetKey, modelId });

  expect(await open(launched.resourceId, 'original-model', launched.expectedResourceRevision)).toMatchObject({
    ok: true, result: { kind: 'provider_broker.binding', providerBinding: { model: { id: 'original-model' } } },
  });
  accepted = { ...launched, resourceId: 'replacement-resource', expectedResourceRevision: 5 };
  await expect(open(launched.resourceId, 'original-model', launched.expectedResourceRevision))
    .rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
  if (deliveryMode === 'direct') {
    await expect(open(accepted.resourceId, 'original-model', accepted.expectedResourceRevision))
      .rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
  }
  accepted = { ...accepted, providerModelSelection: { agentTargetKey, modelId: 'replacement-model' } };
  if (deliveryMode === 'direct') {
    await expect(open(accepted.resourceId, 'original-model', accepted.expectedResourceRevision))
      .rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
  }
  await expect(open(accepted.resourceId, 'replacement-model', accepted.expectedResourceRevision)).resolves.toMatchObject({
    ok: true, result: { kind: 'provider_broker.binding', providerBinding: { model: { id: 'replacement-model' } } },
  });
  accepted = { ...launched, providerModelSelection: { agentTargetKey, modelId: 'original-model' } };
  await expect(open(accepted.resourceId, 'original-model', accepted.expectedResourceRevision)).resolves.toMatchObject({
    ok: true, result: { kind: 'provider_broker.binding', providerBinding: { model: { id: 'original-model' } } },
  });
  expect(opened).toEqual(['original-model', 'replacement-model', 'original-model']);
});

it('goes on with the person’s own model after the shared model it used was withdrawn', { timeout: 60_000 }, async () => {
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', false, undefined, undefined, {
    openTeamCredentialProviderBinding: async input => ({ providerBinding: {
      source: { kind: 'team_resource', resourceId: input.resourceId, resourceRevision: input.expectedResourceRevision },
      upstream: { protocol: 'openai-responses', normalizedUrl: 'https://provider.test/v1', credential: 'apiKey' },
      model: { id: input.modelId, name: input.modelId }, materialization: { v: 1, kind: 'spawnEnv' },
    }, environmentOverlay: [], additionalRedactionValues: [], cleanup: () => undefined }),
  });
  let dispatch: typeof h.dispatch = h.dispatch;
  const shared = (resourceId: string) => ({ v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId, teamId: 'team',
    deliveryMode: 'direct' as const, expectedResourceRevision: 3, providerModelSelection: { agentTargetKey, modelId: 'shared-model' } });
  const sharedSelection = (resourceId: string) => ({ v: 2 as const, updatedAt: 1, ref: { source: 'team_resource' as const, resourceId,
    teamId: 'team', deliveryMode: 'direct' as const, expectedResourceRevision: 3, agentTargetKey, modelId: 'shared-model' } });
  const ownSelection = { v: 1 as const, updatedAt: 2, ref: { agentTargetKey, providerConnectionId: null, modelId: 'own-model' } };
  h.tracked.spawnOptions = { ...h.tracked.spawnOptions, teamCredentialBindings: [shared('first')], modelSelection: sharedSelection('first') };
  const path = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing });
  h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = path;
  await writeSessionMarker({ trackingKey: h.tracked.trackingKey, pid: h.tracked.pid, happySessionId: h.sessionId, startedBy: 'daemon', cwd: h.cwd,
    agentRuntimeDaemonServiceAuthorityFilePath: path });

  // The Home: which binding the Session has now, and which shared models it still names for the person.
  let accepted: ReturnType<typeof shared> | null = shared('first');
  const withdrawn = new Set<string>();
  const asked: string[] = [];
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => String(url).endsWith(`/v2/sessions/${h.sessionId}`)
    ? { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain', acceptedTeamCredentialBinding: accepted }) } }
    : get(url, options));
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, data, options) => {
    if (new URL(String(url)).pathname !== TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) return post(url, data, options);
    const ids = TeamCredentialResourceDiscoverInputV1Schema.parse(data).resourceIds ?? [];
    asked.push(...ids);
    return { status: 200, data: { failures: [], nextCursor: null, resources: ids.filter(id => !withdrawn.has(id)).map(id =>
      TeamCredentialResourceCatalogEntryV1Schema.parse({ id, teamId: 'team', displayName: null, resourceRevision: 3, readiness: { kind: 'available' },
        recoveryAction: null, mayBroker: true, mayReceiveDirect: true, allowedRoutes: ['direct', 'brokered'], directMaterialState: 'current',
        sessionUsePolicy: 'personal_allowed', sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.voice.openai', localId: 'openai' } },
        connectedServiceSelections: [], providerModels: [] })) } };
  });

  // The runner: its real Session plan, with each daemon call going to the real daemon above. The Agent program is outside.
  const contributions = createExternalContributionFixtures('codex');
  const pluginId = 'happier.agent.codex';
  const answeredBy: string[] = [];
  let agentFailsToOpen = false;
  let calls = 0;
  const planOn = (resourceId: string | null) => createNativeAgentRuntimeSessionPlanFixture({
    backend: { ...contributions.backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId },
    agent: { ...contributions.agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId },
    lease: { ...createLease('codex'), pluginId }, createSessionHostServiceOwners,
    sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
    prepareTeamCredentialProviderBinding: async ({ signal: _signal, ...request }) => {
      const response = await dispatch({ kind: 'provider_broker.binding.open', requestId: `open-${++calls}`,
        resourceId: request.resourceId, expectedResourceRevision: request.expectedResourceRevision, agentTargetKey, modelId: request.modelId });
      if (!response.ok || response.result.kind !== 'provider_broker.binding') throw new Error(JSON.stringify(response));
      const { providerBinding, environmentOverlay, additionalRedactionValues } = response.result;
      return { providerBinding, environmentOverlay, additionalRedactionValues, cleanup: () => undefined };
    },
    authorizeNewTurn: async witness => {
      const response = await dispatch({ kind: 'turn.admission.authorize', requestId: `turn-${++calls}`, keepsGitName: true,
        witness: { turnId: witness.turnId, inputId: witness.inputId, userMessageSeq: null, userMessageSeqs: [] } });
      if (!response.ok || response.result.kind !== 'turn.admission') throw new Error(JSON.stringify(response));
      if (response.result.status === 'denied') throw Object.assign(new Error(response.result.reason), { code: response.result.reason });
      return { status: 'admitted' };
    },
    attestSessionOpen: async ({ signal: _signal, request, ...attestation }) => {
      const response = await dispatch({ ...attestation, kind: 'session.open.attest', requestId: `attest-${++calls}`,
        request: AgentRuntimeDaemonSessionOpenRequestV1Schema.parse(request) });
      if (!response.ok) throw new Error(JSON.stringify(response));
    },
    runtime: { sessions: { open: async request => {
      if (agentFailsToOpen) throw new Error('The Agent did not start');
      const source = request.providerBinding?.source;
      const model = source?.kind === 'team_resource' ? source.resourceId : 'own';
      let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let sequence = 0;
      const emit = (event: Record<string, unknown>) => listener?.({ sessionId: h.sessionId, sequence: ++sequence, emittedAtMs: sequence, ...event } as AgentSessionRuntimeEvent);
      return {
        async send(input) {
          answeredBy.push(model);
          emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          emit({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
          emit({ kind: 'turn-complete', turnId: input.delivery.turnId });
          return { status: 'admitted' as const };
        },
        watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
        dispose() {},
      };
    } } },
    sessionInput: buildPluginSessionBindingInput({
      credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) } },
      directory: h.cwd, startedBy: 'daemon', backendTarget: { kind: 'backend', backendId: 'codex' },
      modelSelection: resourceId ? sharedSelection(resourceId) : ownSelection, ...(resourceId ? { teamCredentialBindings: [shared(resourceId)] } : {}),
    }),
  });
  type Runtime = Awaited<ReturnType<NonNullable<Awaited<ReturnType<typeof planOn>>['config']['createSessionRuntime']>>>;
  let running: Runtime | undefined;
  // Choosing a model reopens the Agent on it, as closing and reopening the Session does.
  const openOn = async (resourceId: string | null) => {
    await running?.operations.resetOrDisposeRuntime();
    running = undefined;
    accepted = resourceId ? shared(resourceId) : null;
    const { createSessionRuntime } = (await planOn(resourceId)).config;
    if (!createSessionRuntime) throw new Error('Missing Session factory');
    const session = createNativeSessionClientTestPort(h.sessionId, { getAcceptedTeamCredentialBinding: () => accepted });
    running = await createSessionRuntime({ directory: h.cwd, metadata: {}, machineId: 'machine',
      session, transcriptSession: session, messageBuffer: {}, mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default',
      setThinking: () => undefined, memoryRecallGuidanceEnabled: false } as never);
  };
  const send = async (text: string) => {
    if (!running) throw new Error('The Session is closed');
    await running.operations.sendTurnPrompt(text, { localId: text, turnId: `turn-${text}` });
  };
  const askDaemon = (id: string) => dispatch({ kind: 'turn.admission.authorize', requestId: id, keepsGitName: true,
    witness: { turnId: id, inputId: id, userMessageSeq: null, userMessageSeqs: [] } });
  const askForRun = (resourceId: string) => dispatch({ kind: 'execution_run.model_withdrawal.read_v1', model: { resourceId, teamId: 'team' } });
  const refused = { ok: true, result: { status: 'denied', reason: 'access_removed', credentialScope: 'team' } };
  onTestFinished(async () => { await running?.operations.resetOrDisposeRuntime(); });

  await openOn('first');
  await send('on-the-share');
  withdrawn.add('first');
  await expect(send('after-withdrawal')).rejects.toThrow();
  expect(answeredBy).toEqual(['first']);

  // A change that didn't take effect leaves the withdrawn model in place.
  agentFailsToOpen = true;
  await expect(openOn(null)).rejects.toThrow();
  await expect(askDaemon('after-failed-change')).resolves.toMatchObject(refused);
  agentFailsToOpen = false;

  await openOn(null);
  asked.length = 0;
  await send('on-the-own-model');
  await openOn(null);
  await send('after-reopening');
  expect(answeredBy).toEqual(['first', 'own', 'own']);
  expect(asked).toEqual([]);
  // A Run that still uses the withdrawn model stays refused.
  await expect(askForRun('first')).resolves.toMatchObject({ ok: true, result: { credentialScope: 'team' } });

  // The next shared model decides again, also after another one before it.
  await openOn('second');
  await send('on-the-second-share');
  await openOn('third');
  withdrawn.add('second');
  await send('on-the-third-share');
  withdrawn.add('third');
  await expect(send('after-third-withdrawal')).rejects.toThrow();
  await openOn(null);
  await send('own-again');
  expect(answeredBy).toEqual(['first', 'own', 'own', 'second', 'third', 'own']);

  // After a daemon restart the surviving runner is known only from what was kept for it on disk.
  const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(h.tracked.spawnOptions!);
  if (!respawn) throw new Error('Missing restart record');
  const now = Date.now();
  const restored = await restoreMarkerSpawnOptions({ marker: { trackingKey: h.tracked.trackingKey, happySessionId: h.sessionId, pid: h.tracked.pid,
    happyHomeDir: configuration.happyHomeDir, createdAt: now, updatedAt: now, respawn } });
  if (!restored?.spawnOptions) throw new Error('Missing restored runner options');
  const reattached: typeof h.tracked = { ...h.tracked, reattachedFromDiskMarker: true, spawnOptions: restored.spawnOptions };
  h.trackedSessionsByKey.set(h.tracked.trackingKey, reattached);
  const services = boundary.control!.agentRuntimeDaemonServices!;
  dispatch = async operation => AgentRuntimeDaemonServiceResponseV1Schema.parse(await services.dispatch(
    AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1, context: { token: 'a'.repeat(43), sessionId: h.sessionId }, operation }),
    { sessionId: h.sessionId, runner: h.runner, retainedAgent: h.retainedAgent, trackedSession: reattached,
      invocationContext: reattached.runnerAgentInvocationContext!, isCurrent: async () => true, signal: h.signal }));
  asked.length = 0;
  await send('after-a-daemon-restart');
  expect(answeredBy.at(-1)).toBe('own');
  expect(asked).toEqual([]);
});


it.each([['guest', 'direct', 'restricted'], ['guest', 'brokered', 'restricted'], ['owner', 'direct', 'restricted'],
  ['guest', 'direct', 'lowered'], ['guest', 'brokered', 'lowered'], ['guest', 'direct', 'lowered, then a daemon restart'],
] as const)("reopens the %s's %s Team model with Restricted access from the retained start (%s)", async (person, deliveryMode, access) => {
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const tokenFor = (claims: object) => 'e30.' + Buffer.from(JSON.stringify({ sub: 'custodian', ...claims })).toString('base64url') + '.signature';
  const credentials = { token: tokenFor({}), encryption: null };
  const opened: Record<string, unknown>[] = [];
  const offer = (resourceId: string, modelId: string) => ({
    resources: [TeamCredentialResourceCatalogEntryV1Schema.parse({ id: resourceId, teamId: 'team',
      displayName: { content: { t: 'plain', v: `Shared ${modelId}` }, recipientEnvelope: null }, resourceRevision: 3,
      readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: true, directMaterialState: 'current',
      sessionUsePolicy: 'personal_allowed', sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
      connectedServiceSelections: [], providerModels: [] })], nextCursor: null,
  });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', false, undefined, undefined, {
    reattachedFromDiskMarker: true,
    credentials,
    additionalPluginIds: ['happier.provider.cliproxyapi'],
    openTeamCredentialProviderBinding: async input => {
      opened.push({ lent: input.lentDirectMaterial, signIn: input.providerSettingsOperationContext,
        accountId: input.brokerAuthority?.accountId, acceptedDirectSelection: input.acceptedDirectSelection });
      if (deliveryMode === 'brokered') {
        const application = projectAgentProviderBrokerApplications({ registry: h.plugin.registry.contributes, agentTargetKey,
          acceptedProtocols: ['openai-responses'] }).find(candidate =>
          candidate.implementationIdentity.pluginId === 'happier.provider.cliproxyapi');
        if (!application) throw new Error('Missing test broker application');
        expect(await input.brokerAuthority?.open({ v: 1, resourceId: input.resourceId, expectedResourceRevision: input.expectedResourceRevision,
          modelId: input.modelId, sourceRevision: 'current-source', initiatorMachineId: 'machine',
          consumer: { kind: 'session', sessionId: h.sessionId }, application: { ...application, agentTargetKey },
        })).toEqual({ ok: false, reasonCode: 'broker_unavailable' });
      }
      const ask = (question: unknown) => input.homeDomainAction?.({ actionId: 'teams.credentials.entitled.list', input: question, context: { surface: 'cli' } });
      expect(await ask({ teamId: 'team', resourceId: input.resourceId, executionMachineId: 'machine' })).toEqual(offer(input.resourceId, input.modelId));
      expect(await ask({ teamIds: ['team'], resourceIds: [input.resourceId], executionMachineId: 'machine' }))
        .toEqual({ ...offer(input.resourceId, input.modelId), failures: [] });
      return { providerBinding: {
        source: { kind: 'team_resource', resourceId: input.resourceId, resourceRevision: input.expectedResourceRevision },
        upstream: { protocol: 'openai-responses', normalizedUrl: 'https://provider.test/v1', credential: 'apiKey' },
        model: { id: input.modelId, name: 'Team model' }, materialization: { v: 1, kind: 'spawnEnv' },
      }, environmentOverlay: [], additionalRedactionValues: [], cleanup: async () => {} };
    },
  });
  const { homeServerIdentityId } = h.requester.bootstrap;
  // On their own Restricted computer the owner starts without their sign-in too.
  const attribution = person === 'owner' ? { ...h.requester.bootstrap.attribution, accountId: 'custodian' } : h.requester.bootstrap.attribution;
  if (!homeServerIdentityId) throw new Error('Missing the Home of the guest');
  const installation = await readOrCreateInstallationIdentity();
  const { installationId } = installation;
  await updateMachineRegistration(current => ({ ...current, accountId: 'custodian', machineId: 'machine',
    machineIdByAccountId: { ...current.machineIdByAccountId, custodian: 'machine' }, confirmedByServer: true }), attribution.serverId);
  const sessionKey = tweetnacl.randomBytes(32);
  const installationXWingPk = await readInstallationXWingPublicKey(installation);
  const machineEnvelope = await sealAdmittedMachineInstallationDataKeyEnvelopeV1({
    dataKey: sessionKey, scope: { purpose: 'session', sessionId: h.sessionId }, randomBytes: tweetnacl.randomBytes,
    installation: { homeId: homeServerIdentityId, accountId: 'custodian', machineId: 'machine', installationId, installationXWingPk },
  });
  const directMaterial = (value: string, resourceId = 'resource', resourceRevision = 3) => TeamCredentialDirectMaterialPayloadV1Schema.parse({
    v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId,
    teamId: 'team', resourceId, resourceRevision, recipientAccountId: attribution.accountId,
    sourceMember: { kind: 'provider_credential_slot', connectionId: 'pc_gateway', credentialSlotId: 'apiKey' },
    sourceVersion: value,
    material: { kind: 'provider_api_key', value, runtimeBinding: {
      provider: { identity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, definitionRevision: 1 },
      endpoints: [{ endpointTemplateId: 'responses', normalizedUrl: 'https://provider.test/v1',
        protocol: 'openai-responses', publicHeaders: {}, credentialTransport: {
          id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
        } }],
    } },
  });
  const lent = deliveryMode === 'direct' ? directMaterial('previous-fixture-key') : undefined;
  // The participant's prepared material predates the accepted Session grant.
  const rotated = deliveryMode === 'direct' ? directMaterial('rotated-fixture-key', 'resource', 2) : undefined;
  const sealGrant = (payload: ReturnType<typeof directMaterial>) => sealMachineSessionSecretGrantV1({
    sessionCipher: createSessionDataKeyCipher(sessionKey), issuer: { homeId: homeServerIdentityId, accountId: attribution.accountId },
    subject: { v: 1, kind: 'session', sessionId: h.sessionId, machineId: 'machine', installationId,
      credential: { kind: 'teamCredential', teamId: 'team', resourceId: payload.resourceId, resourceRevision: 3 } },
    installationXWingPublicKey: Buffer.from(installationXWingPk, 'base64url'),
    content: { kind: 'teamCredential', payload }, randomBytes: tweetnacl.randomBytes,
  });
  const replacement = deliveryMode === 'direct' ? directMaterial('replacement-fixture-key', 'replacement-resource') : undefined;
  const grant = rotated && await sealGrant(rotated);
  const replacementGrant = replacement && await sealGrant(replacement);
  const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource', teamId: 'team', deliveryMode,
    expectedResourceRevision: 3, providerModelSelection: { agentTargetKey, modelId: 'team-model' } };
  const start = { v: 1 as const, token: 'signed-start', binding: { actionId: 'session.spawn_new' as const, authentication: { kind: 'account' as const, tokenEpoch: 1 },
    accountEncryptionMode: 'e2ee' as const, accountId: attribution.accountId, custodianAccountId: 'custodian', serverIdentityId: homeServerIdentityId, machineId: 'machine',
    installationId, requestId: 'guest-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine' as const, machineId: 'machine' },
    restrictedTarget: true as const, restrictedSessionSpawnCodec: true as const, restrictedSpawnBeforeActionSelection: [],
    // Their access was Full when the Session began, so its start brought their sign-in.
    ...(access === 'restricted' ? {} : { sealsRequesterSignIn: true as const }) } };
  const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({ ...h.tracked.spawnOptions!,
    teamCredentialBindings: [binding],
    modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', resourceId: 'resource', teamId: 'team', expectedResourceRevision: 3,
      deliveryMode, agentTargetKey, modelId: 'team-model' } } });
  if (!respawn) throw new Error('Missing Team runner descriptor');
  await writeSessionMarker({ trackingKey: h.tracked.trackingKey, happySessionId: h.sessionId, pid: h.tracked.pid, respawn,
    scopedSessionRequester: { attribution, homeServerIdentityId, start, sessionKeyDigest: digestScopedSessionKey(h.sessionId, sessionKey) } });
  const marker = (await listSessionMarkers()).find(candidate => candidate.happySessionId === h.sessionId);
  if (!marker) throw new Error('Missing the Session marker');
  const restored = await restoreMarkerSpawnOptions({ marker });
  if (!restored?.spawnOptions) throw new Error('Missing restored Team runner options');
  const reattached = buildTrackedSessionFromMarker({ marker, startedByFallback: 'reattached', spawnOptions: restored.spawnOptions });
  Object.assign(h.tracked, { requesterWorkAttributionV1: undefined, requesterSessionRuntimeContext: undefined,
    lentTeamModelMaterial: lent ? { grantRevision: 3, payload: lent } : undefined, scopedSessionRequester: reattached.scopedSessionRequester, spawnOptions: reattached.spawnOptions });
  if (access !== 'restricted') {
    // Lowering the access deletes the sign-in kept here.
    await rm(requesterSessionCredentialPath({ happyHomeDir: configuration.happyHomeDir, sessionId: h.sessionId, attribution: h.requester.bootstrap.attribution }), { force: true });
    if (access === 'lowered') delete h.tracked.reattachedFromDiskMarker;
  }
  const signedAs = (headers: unknown) => {
    const sent = AxiosHeaders.from(headers as never);
    return { bearer: sent.get('Authorization'), start: sent.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER), signed: Boolean(sent.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) };
  };
  const signedByThisComputer = { get bearer() { return 'Bearer ' + credentials.token; }, start: 'signed-start', signed: true };
  let offeredToSignIn: string[] | undefined;
  let directTurnRead: 'granted' | 'withdrawn' | undefined;
  const signedTurnReads: string[] = [];
  const catalogReadsDuringSend: string[] = [];
  const get = vi.mocked(axios.get).getMockImplementation()!;
  const acceptedDirectSelection: SessionTeamCredentialProviderModelSelectionV1 | undefined = deliveryMode === 'direct' ? {
    ...binding.providerModelSelection,
    reasoning: { thinkingControl: 'reasoning-enabled',
      option: { id: 'reasoning_effort', type: 'select', name: 'Reasoning', currentValue: 'on', options: [{ value: 'on', name: 'On' }] } },
    directAdmission: { allowedProtocols: ['openai-responses'], reasoningEffort: { allowedValues: ['on'], value: 'on' } },
  } : undefined;
  let recorded: (Omit<typeof binding, 'providerModelSelection'> & {
    providerModelSelection: SessionTeamCredentialProviderModelSelectionV1;
  }) | null = acceptedDirectSelection ? { ...binding, providerModelSelection: acceptedDirectSelection } : binding;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    if (!String(url).endsWith(`/v2/sessions/${h.sessionId}`)) return get(url, options);
    expect(signedAs(options?.headers)).toEqual(signedByThisComputer);
    return { status: 200, data: { session: { ...createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'e2ee', dataEncryptionKey: null }),
      ...(recorded ? { acceptedTeamCredentialBinding: recorded } : {}) }, accessKey: { machineEnvelope: machineEnvelope && encodeBase64(machineEnvelope) }, restrictedRuntimeAdmission: { v: 1 } } };
  });
  let storedGrants: NonNullable<typeof grant>[] = [];
  let withheld: { subject: Omit<NonNullable<typeof grant>, 'sealedContent'>; reason: 'access_removed' | 'disabled' | 'resource_changed' | 'binding_missing' }[] = [];
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
    if (String(url).endsWith('/v1/sessions/' + h.sessionId + '/machine-secret-grants')) {
      expect(deliveryMode).toBe('direct');
      expect(signedAs(options?.headers)).toEqual(signedByThisComputer);
      expect(body).toMatchObject({ operation: 'read', sessionId: h.sessionId, machineId: 'machine', installationId });
      if (directTurnRead && grant) {
        signedTurnReads.push(directTurnRead);
        const { sealedContent: _sealed, ...subject } = grant;
        return { status: 200, data: directTurnRead === 'granted'
          ? { ok: true, grants: [grant] }
          : { ok: true, grants: [], withheld: [{ subject, reason: 'access_removed' }] } };
      }
      return { status: 200, data: { ok: true, grants: storedGrants, withheld } };
    }
    if (String(url).endsWith(PROVIDER_BROKER_OPEN_HTTP_PATH_V1)) {
      expect(deliveryMode).toBe('brokered');
      expect(signedAs(options?.headers)).toEqual(signedByThisComputer);
      expect(body).toMatchObject({ resourceId: recorded?.resourceId, initiatorMachineId: 'machine', consumer: { kind: 'session', sessionId: h.sessionId } });
      return { status: 200, data: { ok: false, reasonCode: 'broker_unavailable' } };
    }
    const path = new URL(String(url)).pathname;
    const list = path === TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.entitled.list'];
    const discover = path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1;
    if (!list && !discover) return post(url, body, options);
    if (offeredToSignIn) {
      expect(signedAs(options?.headers)).toMatchObject({ bearer: 'Bearer ' + credentials.token, signed: false });
      return { status: 200, data: { resources: offeredToSignIn.flatMap(id => offer(id, 'team-model').resources), nextCursor: null, failures: [] } };
    }
    expect(signedAs(options?.headers)).toEqual(signedByThisComputer);
    if (directTurnRead) catalogReadsDuringSend.push(path);
    expect(body).toMatchObject({ sessionId: h.sessionId, executionMachineId: 'machine',
      ...(list ? { teamId: 'team', resourceId: recorded?.resourceId } : { teamIds: ['team'], resourceIds: [recorded?.resourceId] }) });
    if (!recorded) throw new Error('Unaccepted resource was sent to the catalog');
    const page = offer(recorded.resourceId, recorded.resourceId === binding.resourceId ? 'team-model' : 'replacement-model');
    return { status: 200, data: discover ? { ...page, failures: [] } : page };
  });
  const open = (resourceId = 'resource', modelId = 'team-model') => h.dispatch({ kind: 'provider_broker.binding.open', requestId: `open-${resourceId}`,
    resourceId, expectedResourceRevision: 3, agentTargetKey, modelId });
  expect(await open()).toMatchObject({ ok: true, result: { kind: 'provider_broker.binding' } });
  expect(opened).toEqual([{ lent, signIn: undefined, accountId: attribution.accountId, acceptedDirectSelection }]);
  if (deliveryMode === 'direct') {
    const ask = (id: string) => h.dispatch({ kind: 'turn.admission.authorize', requestId: id, keepsGitName: true,
      witness: { turnId: id, inputId: id, userMessageSeq: null, userMessageSeqs: [] } });
    directTurnRead = 'granted';
    await expect(ask('first-signed-input')).resolves.toMatchObject({ ok: true, result: { status: 'admitted' } });
    directTurnRead = 'withdrawn';
    await expect(ask('second-signed-input')).resolves.toMatchObject({
      ok: true, result: { status: 'denied', reason: 'access_removed', credentialScope: 'team' },
    });
    expect(signedTurnReads).toEqual(['granted', 'withdrawn']);
    // A Run's next message is answered for its own model with the same signed read.
    const askForRun = () => h.dispatch({ kind: 'execution_run.model_withdrawal.read_v1', model: { resourceId: 'resource', teamId: 'team' } });
    await expect(askForRun()).resolves.toMatchObject({ ok: true, result: { credentialScope: 'team' } });
    directTurnRead = 'granted';
    await expect(askForRun()).resolves.toMatchObject({ ok: true, result: { credentialScope: null } });
    expect(catalogReadsDuringSend).toEqual([]);
    directTurnRead = undefined;
  }
  await expect(open('another-resource')).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
  if (deliveryMode === 'brokered') {
    recorded = { ...binding, resourceId: 'replacement-resource' };
    await expect(open('resource')).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
    await expect(open('replacement-resource', 'replacement-model')).resolves.toMatchObject({
      ok: true, result: { providerBinding: { model: { id: 'replacement-model' } } },
    });
    recorded = binding;
    await expect(open()).resolves.toMatchObject({ ok: true, result: { providerBinding: { model: { id: 'team-model' } } } });
  }
  if (person === 'guest' && deliveryMode === 'brokered') {
    // A real scoped report waits on the guest's account. By the time the
    // scheduler wakes, a different turn completed and another turn started.
    const requester = h.tracked.scopedSessionRequester!;
    const startValues = { ...requester.startValues, automaticUsageLimitWait: true };
    h.tracked.scopedSessionRequester = { ...requester, startValues };
    const serviceId = 'happier.agent.codex/openai-codex';
    const credentialRevision = ConnectedServiceCredentialRevisionV1Schema.parse('csr_abcdefghijklmnopqrstuv');
    h.tracked.sessionGrantConnectedAccountAccess = new Map([[serviceId, {
      profileId: 'guest-account', credentialRevision, expiresAtMs: Date.now() + 60_000,
    }]]);
    let nowMs = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const occurredAt = nowMs - 10_000;
    const resetAtMs = nowMs + 1000;
    const runtimeIssueFingerprint = buildUsageLimitIssueFingerprint({
      v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', agentId: 'codex', occurredAt,
    });
    const read = vi.mocked(axios.get).getMockImplementation()!;
    const readCompletedTurns = vi.fn(() => ({ status: 200, data: {
      v: 1, sessionId: h.sessionId, latestTurnId: 'ongoing', updatedAt: occurredAt + 4,
      turns: [
        { turnId: 'completed', status: 'completed', startedAt: occurredAt + 1, updatedAt: occurredAt + 2, terminalAt: occurredAt + 2 },
        { turnId: 'ongoing', status: 'in_progress', startedAt: occurredAt + 3, updatedAt: occurredAt + 4 },
      ],
    } }));
    vi.mocked(axios.get).mockImplementation(async (url, options) => {
      if (!String(url).endsWith('/v1/sessions/' + h.sessionId + '/turns')) return read(url, options);
      expect(signedAs(options?.headers)).toEqual(signedByThisComputer);
      return readCompletedTurns();
    });
    const control = boundary.control!;
    const result = await nativeFetch('http://127.0.0.1:' + boundary.port + '/connected-service-runtime-auth/failure', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-happier-daemon-token': control.controlToken },
      body: JSON.stringify({ sessionId: h.sessionId, inputLocalId: 'interrupted-input', reportId: 'runtime-auth-report:retained-guest', classification: {
        kind: 'usage_limit', quotaScope: 'account', serviceId, profileId: 'guest-account', groupId: null,
        expectedCredentialRevision: credentialRevision, runtimeIssueFingerprint, resetsAtMs: resetAtMs, planType: null,
        rateLimits: null, source: 'structured_provider_error',
      } }),
    });
    const report = await result.json();
    expect(report).toMatchObject({ ok: true, result: { status: 'recovery_retry_scheduled' } });
    const scheduler = control.runtimeAuthRecoveryScheduler!;
    nowMs = resetAtMs;
    const wake = await scheduler.wake!({ sessionId: h.sessionId, reason: 'manual' });
    expect(readCompletedTurns).toHaveBeenCalledOnce();
    expect(wake).toEqual({ status: 'superseded' });
    clock.mockRestore();
    vi.mocked(axios.get).mockImplementation(read);
  }
  if (rotated && grant && replacement && replacementGrant) {
    storedGrants = [grant];
    await expect(open()).resolves.toMatchObject({ ok: true });
    expect(opened.at(-1)?.lent).toEqual(rotated);
    storedGrants = [];
    await expect(open()).resolves.toMatchObject({ ok: true });
    expect(opened.at(-1)?.lent).toEqual(rotated);

    recorded = { ...binding, resourceId: replacement.resourceId, providerModelSelection: { agentTargetKey, modelId: 'replacement-model' } };
    storedGrants = [grant];
    await expect(open(replacement.resourceId, 'replacement-model')).resolves.toMatchObject({ ok: true });
    expect(opened.at(-1)?.lent).toBeNull();
    const { sealedContent: _replacementSecret, ...subject } = replacementGrant;
    withheld = [{ subject, reason: 'access_removed' }];
    const opensBeforeWithdrawal = opened.length;
    await expect(open(replacement.resourceId, 'replacement-model')).resolves.toMatchObject({
      ok: false,
      error: { code: 'access_removed', failureCause: { phase: 'providers.team_credential.direct', nativeErrorReason: 'team' } },
    });
    expect(opened).toHaveLength(opensBeforeWithdrawal);
    await expect(open()).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
    expect(opened).toHaveLength(opensBeforeWithdrawal);

    // A share that is off or was changed says so, instead of a computer that cannot answer.
    for (const reason of ['disabled', 'resource_changed'] as const) {
      withheld = [{ subject, reason }];
      await expect(open(replacement.resourceId, 'replacement-model')).rejects.toMatchObject({
        code: reason, details: { source: 'team_credential' },
      });
    }
    expect(opened).toHaveLength(opensBeforeWithdrawal);

    withheld = [];
    storedGrants = [replacementGrant];
    await expect(open(replacement.resourceId, 'replacement-model')).resolves.toMatchObject({ ok: true });
    expect(opened.at(-1)?.lent).toEqual(replacement);
    // A Run stays open on the model the Session left. The Home holds only the new key, and names the old sharing with its state.
    const askForRun = (resourceId: string) => h.dispatch({ kind: 'execution_run.model_withdrawal.read_v1', model: { resourceId, teamId: 'team' } });
    const { sealedContent: _leftSecret, ...left } = grant;
    withheld = [{ subject: left, reason: 'binding_missing' }];
    await expect(askForRun('resource')).resolves.toMatchObject({ ok: true, result: { credentialScope: null } });
    withheld = [{ subject: left, reason: 'access_removed' }];
    await expect(askForRun('resource')).resolves.toMatchObject({ ok: true, result: { credentialScope: 'team' } });
    await expect(askForRun(replacement.resourceId)).resolves.toMatchObject({ ok: true, result: { credentialScope: null } });
    withheld = [];
    if (person === 'owner') {
      // The owner's sign-in can have opened a sharing that was never lent to the Session, so it says whether that one is still there.
      offeredToSignIn = ['resource'];
      await expect(askForRun('resource')).resolves.toMatchObject({ ok: true, result: { credentialScope: null } });
      offeredToSignIn = [];
      await expect(askForRun('resource')).resolves.toMatchObject({ ok: true, result: { credentialScope: 'team' } });
      offeredToSignIn = undefined;
      credentials.token = tokenFor({ sid: 'installed-sign-in', provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
        restrictedMachine: { v: 1, homeId: homeServerIdentityId, machineId: 'machine', installationId } });
    }
    // Deleted by whoever shared them, neither is named any more: the Run's model, and the Session's own.
    await expect(askForRun('resource')).resolves.toMatchObject({ ok: true, result: { credentialScope: 'team' } });
    storedGrants = [];
    await expect(askForRun(replacement.resourceId)).resolves.toMatchObject({ ok: true, result: { credentialScope: 'team' } });
    credentials.token = tokenFor({});

    recorded = binding;
    storedGrants = [grant];
    await expect(open()).resolves.toMatchObject({ ok: true, result: { providerBinding: { model: { id: 'team-model' } } } });
    expect(opened.at(-1)?.lent).toEqual(rotated);
  }
  // What a stopped Session starts from follows the model its Agent really opened on.
  const kept = async () => {
    const { respawn, scopedSessionRequester } = (await listSessionMarkers()).find(candidate => candidate.happySessionId === h.sessionId)!;
    return { ref: respawn?.modelSelection?.ref, picks: scopedSessionRequester?.picks?.teamCredentialBindings, bindings: respawn?.teamCredentialBindings };
  };
  const path = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing });
  h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = path;
  await writeSessionMarker({ trackingKey: h.tracked.trackingKey, happySessionId: h.sessionId, pid: h.tracked.pid, respawn,
    scopedSessionRequester: { ...h.tracked.scopedSessionRequester!, picks: { teamCredentialBindings: [binding] } }, agentRuntimeDaemonServiceAuthorityFilePath: path });
  const agentOpened = (phase: 'commit' | 'refused', providerBinding?: AgentSessionProviderBindingV1) => h.dispatch({ kind: 'session.open.attest', phase,
    requestId: 'opened-' + phase, providerSessionId: null, request: { kind: 'create', sessionId: h.sessionId, cwd: h.cwd,
      ...(providerBinding ? { providerBinding } : {}), configuration: { mode: { value: null, updatedAtMs: 1 },
        model: { value: 'own-model', updatedAtMs: 1 }, permissionIntent: { value: null, updatedAtMs: 1 }, options: {} } } });
  const sharedStart = { ref: { source: 'team_resource', resourceId: 'resource', deliveryMode, modelId: 'team-model' } };
  expect(await kept()).toMatchObject(sharedStart);
  await agentOpened('refused');
  expect(await kept()).toMatchObject(sharedStart);
  expect(await agentOpened('commit')).toMatchObject({ ok: true });
  const own = await kept();
  expect(own.ref).toEqual({ agentTargetKey, providerConnectionId: null, modelId: 'own-model' });
  expect([...own.picks ?? [], ...own.bindings ?? []].filter(candidate => candidate.resourceId)).toEqual([]);
  // The shared model is kept again only once the Agent opened on it.
  const again = await open();
  if (!again.ok || again.result.kind !== 'provider_broker.binding') throw new Error(JSON.stringify(again));
  expect((await kept()).ref).toEqual(own.ref);
  expect(await agentOpened('commit', again.result.providerBinding)).toMatchObject({ ok: true });
  expect(await kept()).toMatchObject(sharedStart);

  const lastOpenCount = opened.length;
  recorded = null;
  await expect(open()).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
  expect(opened).toHaveLength(lastOpenCount);
});

it.each(['gateway', 'pool'] as const)('lets a surviving runner reopen the shared account behind its %s after a daemon restart', async choice => {
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const opened = vi.fn();
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', false, undefined, undefined, {
    reattachedFromDiskMarker: true,
    openTeamCredentialProviderBinding: async input => {
      opened(input.teamId, input.resourceId, input.modelId);
      return { providerBinding: {
        source: { kind: 'team_resource', resourceId: input.resourceId, resourceRevision: input.expectedResourceRevision },
        upstream: { protocol: 'openai-responses', normalizedUrl: 'https://provider.test/v1', credential: 'apiKey' },
        model: { id: input.modelId, name: 'Shared model' }, materialization: { v: 1, kind: 'spawnEnv' },
      }, environmentOverlay: [], additionalRedactionValues: [], cleanup: () => undefined };
    },
  });
  const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource',
    teamId: 'team', deliveryMode: 'brokered' as const, expectedResourceRevision: 2 };
  const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({ ...h.tracked.spawnOptions!, teamCredentialBindings: [binding],
    modelSelection: choice === 'gateway'
      ? { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'), modelId: 'shared' } }
      : { v: 2, updatedAt: 1, ref: { source: 'connected_account', agentTargetKey, modelId: 'shared', endpointTemplateId: 'api',
        purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' } } } });
  if (!respawn) throw new Error('Missing restart record');
  const timestamp = Date.now();
  const restored = await restoreMarkerSpawnOptions({ marker: { trackingKey: h.tracked.trackingKey, happySessionId: h.sessionId,
    pid: h.tracked.pid, happyHomeDir: configuration.happyHomeDir, createdAt: timestamp, updatedAt: timestamp, respawn } });
  h.tracked.spawnOptions = restored!.spawnOptions;
  const get = vi.mocked(axios.get).getMockImplementation()!;
  // The Home names the accepted account, not the model: it does so only for native delivery.
  vi.mocked(axios.get).mockImplementation(async (url, options) => String(url).endsWith(`/v2/sessions/${h.sessionId}`)
    ? { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain', acceptedTeamCredentialBinding: binding }) } }
    : get(url, options));
  const turn = () => h.dispatch({ kind: 'turn.admission.authorize', requestId: 'turn-request',
    witness: { turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1] } });
  // The runner still dials the previous daemon's address.
  expect(JSON.stringify(await turn())).toContain('team_credential_binding_not_current');
  await expect(h.dispatch({ kind: 'provider_broker.binding.open', requestId: 'reopen', resourceId: 'resource', expectedResourceRevision: 2,
    agentTargetKey, modelId: 'shared' })).resolves.toMatchObject({ ok: true, result: { kind: 'provider_broker.binding' } });
  expect(opened).toHaveBeenCalledWith('team', 'resource', 'shared');
  expect(JSON.stringify(await turn())).not.toContain('team_credential_binding_not_current');
});

it.skipIf(process.platform === 'win32').each(['brokered', 'direct'] as const)(
  'ends the Agent with its crashed runner only when the Team model address ends there too (%s)', async deliveryMode => {
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const listener = createServer((_request, response) => response.end('model'));
  await new Promise<void>(done => listener.listen(0, '127.0.0.1', done));
  onTestFinished(() => { listener.close(); });
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Missing model listener');
  const modelAddress = `http://127.0.0.1:${address.port}`;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', false, undefined, undefined, {
    processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_BASE_DELAY_MS: '300000' },
    openTeamCredentialProviderBinding: async input => ({ providerBinding: {
      source: { kind: 'team_resource', resourceId: input.resourceId, resourceRevision: input.expectedResourceRevision },
      upstream: { protocol: 'openai-responses', normalizedUrl: modelAddress, credential: 'apiKey' },
      model: { id: input.modelId, name: 'Shared model' }, materialization: { v: 1, kind: 'spawnEnv' },
    }, environmentOverlay: [], additionalRedactionValues: [],
      // A brokered address is this launch's listener; a direct one is the service's own.
      cleanup: async () => { if (deliveryMode === 'brokered') await new Promise<void>(done => { listener.close(() => done()); listener.closeAllConnections(); }); } }),
  });
  const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource', teamId: 'team', deliveryMode,
    expectedResourceRevision: 2, providerModelSelection: { agentTargetKey, modelId: 'shared' } };
  h.tracked.spawnOptions = { ...h.tracked.spawnOptions!, teamCredentialBindings: [binding] };
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => String(url).endsWith(`/v2/sessions/${h.sessionId}`)
    ? { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain', metadata: '{}', acceptedTeamCredentialBinding: binding }) } }
    : get(url, options));
  await expect(h.dispatch({ kind: 'provider_broker.binding.open', requestId: 'open', resourceId: 'resource', expectedResourceRevision: 2,
    agentTargetKey, modelId: 'shared' })).resolves.toMatchObject({ ok: true });
  expect(await (await nativeFetch(modelAddress)).text()).toBe('model');
  const socketPath = createSessionHolderSocketPath();
  const agent = spawnSessionHolderChild({ executablePath: requireSessionHolderExecutablePath(), socketPath,
    command: process.execPath, args: ['-e', 'process.stdin.resume()'], role: 'primary' });
  await new Promise<void>((done, reject) => { agent.once('spawn', done); agent.once('error', reject); });
  expect(await agent.request({ op: 'meta', value: { role: 'primary' } })).toMatchObject({ ok: true });
  const agentPid = agent.pid!;
  h.tracked.heldAgentsV1 = [{ role: 'primary', socketPath, holderPid: agent.holderPid!, agentPid }];
  agent.detach();
  const alive = () => { try { process.kill(agentPid, 0); return true; } catch { return false; } };
  onTestFinished(() => { if (alive()) process.kill(agentPid, 'SIGKILL'); });
  await h.daemon.onChildExited(h.tracked.pid, { reason: 'process-exited', code: 1, signal: null });
  // An Agent kept on a closed address could never answer again.
  const answers = await nativeFetch(modelAddress).then(() => true, () => false);
  expect({ answers, agentKept: alive() }).toEqual({ answers: deliveryMode === 'direct', agentKept: deliveryMode === 'direct' });
}, 60_000);

it('projects a late Team Provider config into the admitted guest Session native home', async () => {
  const agentTargetKey = 'agent:happier.agent.kimi/kimi';
  const selectedConfig = { relativePath: 'config.toml', contentBase64: Buffer.from('selected-team-config').toString('base64') };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'kimi', true, undefined, undefined, {
    openTeamCredentialProviderBinding: async input => {
      expect(input.providerSettingsOperationContext?.credentials.token).toBe(h.requester.bootstrap.credentials.token);
      expect(input.providerSettingsOperationContext?.credentials.token).not.toBe('custodian-token');
      return { providerBinding: {
        source: { kind: 'team_resource', resourceId: input.resourceId, resourceRevision: input.expectedResourceRevision },
        upstream: { protocol: 'openai-chat', normalizedUrl: 'https://provider.test/v1', credential: 'apiKey' },
        model: { id: input.modelId, name: 'Team model' },
        materialization: { v: 1, kind: 'configFile', rootPath: join(h.f.directory, 'custodian-config'), relativePaths: ['config.toml'] },
      }, environmentOverlay: [], additionalRedactionValues: [], memberNativeConfig: [selectedConfig], cleanup() {} };
    },
  });
  const attribution = h.requester.bootstrap.attribution;
  const memberHome = join(h.f.directory, 'member-home');
  const runtimeHome = join(memberHome, 'session-launch');
  h.connectedServiceRuntimeRegistry.registerTarget({ pid: h.tracked.pid, sessionId: h.sessionId,
    agentId: h.retainedAgent.agentId, requesterWorkAttributionV1: attribution,
    agentLaunchMaterials: { runtimeHome, environment: {}, selectedMaterials: [], memberIdentity: {
      requester: attribution, homeServerIdentityId: h.requester.bootstrap.homeServerIdentityId!, digest: 'c'.repeat(64),
      username: 'test-member', primaryGroup: 'test-member', home: memberHome, workspaceRoot: h.cwd,
      ownershipMarker: 'test-member', agentUid: 63001, agentGid: 63001,
    } },
  });
  const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource', teamId: 'team',
    deliveryMode: 'direct' as const, expectedResourceRevision: 1,
    providerModelSelection: { agentTargetKey, modelId: 'team-model' } };
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    if (!String(url).endsWith(`/v2/sessions/${h.sessionId}`)) return get(url, options);
    expect(options?.headers?.Authorization).toBe(`Bearer ${h.requester.bootstrap.credentials.token}`);
    return { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain',
      acceptedTeamCredentialBinding: binding }) } };
  });
  const open = (resourceId: string) => h.dispatch({ kind: 'provider_broker.binding.open', requestId: `open-${resourceId}`,
    resourceId, expectedResourceRevision: 1, agentTargetKey, modelId: 'team-model' });
  await expect(open('other-account-resource')).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
  expect(h.connectedServiceRuntimeRegistry.getBySessionId(h.sessionId)?.agentLaunchMaterials?.selectedMaterials).toEqual([]);
  await expect(open(binding.resourceId)).resolves.toMatchObject({ ok: true, result: { kind: 'provider_broker.binding' } });
  expect(h.connectedServiceRuntimeRegistry.getBySessionId(h.sessionId)?.agentLaunchMaterials).toMatchObject({ runtimeHome,
    environment: { KIMI_CODE_HOME: join(runtimeHome, 'native-home') },
    selectedMaterials: [{ ...selectedConfig, relativePath: 'native-home/config.toml' }],
  });
});

it.each(['fresh owner native', 'fresh member native', 'fresh member native manage', 'ready', 'requester Home', 'reattached requester Home', 'reattached with a cold registry', 'reattached after model removal', 'reattached after access withdrawal', 'model removed between turns', 'admission refused', 'tunnel start failed', 'binding not current', 'missing declaration', 'non-204', 'typed non-204', 'unknown non-204', 'socket closed', 'slow catalog'] as const)(
  'opens the real Codex Team binder with the tracked recipient catalog, never custodian consent (%s)', async scenario => {
  const freshNative = scenario === 'fresh owner native' || scenario === 'fresh member native' || scenario === 'fresh member native manage';
  const freshActor = scenario === 'fresh member native' || scenario === 'fresh member native manage' ? 'member' : 'owner';
  const freshRole = scenario === 'fresh member native' ? 'use' as const : 'manage' as const;
  const freshHome = 'srv_fresh_team_codex';
  const coldRegistry = scenario === 'reattached with a cold registry';
  const coldRefusal = scenario === 'reattached after model removal' ? 'model_not_allowed'
    : scenario === 'reattached after access withdrawal' ? 'access_removed' : null;
  const reattached = scenario === 'reattached requester Home' || coldRegistry || coldRefusal !== null;
  const modelRemoval = scenario === 'model removed between turns';
  const metadata = reattached || modelRemoval ? 'requester Home' : scenario;
  const httpRefusal = metadata === 'non-204' || metadata === 'typed non-204' || metadata === 'unknown non-204';
  let h: Awaited<ReturnType<typeof createInstalledProjectAgentDaemonFixture>>;
  let restoredRuntime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  let model: TeamCredentialProviderModelCatalogEntryV1;
  let brokerOpens = 0;
  const missingInitiatorEndpoint = {
    phase: 'providers.team_credential.broker_admission',
    errorClass: 'Error',
    errorCode: 'initiator_endpoint_missing',
    httpStatus: null,
  } as const;
  let catalogReads = 0;
  let consentCatalogReads = 0;
  const consentCatalogReadStacks: string[] = [];
  let bindingSetupStage = 'installed fixture';
  const catalogApplications: unknown[] = [];
  let refreshStream: (() => Promise<unknown>) | undefined;
  let nativeTunnelOpen: ReturnType<typeof createProviderBrokerMachineCarrierTunnelOpen> | undefined;
  let workerEndpoint: import('@happier-dev/protocol').IrohEndpointDescriptorV1 | undefined;
  let brokerEndpoint: import('@happier-dev/protocol').IrohEndpointDescriptorV1 | undefined;
  let workerRuntime: DaemonMachineIrohRuntime | undefined;
  let dropRequesterContext = false;
  let laterRefusal = false;
  let modelRemoved = false;
  let refreshRefusalCode: 'resource_changed' | null = null;
  let disconnectUpstream = false;
  let holdNextRefresh: (() => Promise<void>) | undefined;
  let daemonAccount: 'custodian' | 'requester' = 'custodian';
  const signingKey = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(91)), secretKey: new Uint8Array(32).fill(91) };
  const signedBrokerResponse = (request: ProviderBrokerOpenRequestV1) => {
    if (!workerEndpoint || !brokerEndpoint) throw new Error('Missing native endpoints');
    const issuedAt = Date.now();
    const payload = { v: 1 as const, aud: 'happier-provider-broker-route-v1' as const,
      grantId: 'grant', issuedAt, expiresAt: issuedAt + DIRECT_ROUTE_GRANT_TTL_MS.directTcpTunnel,
      teamId: 'team', resourceId: request.resourceId, sourceRevision: request.sourceRevision,
      brokerPlacementFingerprint: 'c'.repeat(64), initiatorTokenEpoch: 0,
      initiator: { accountId: 'requester', machineId: 'machine', endpointId: workerEndpoint.endpointId },
      target: { custodianAccountId: 'source-owner', machineId: 'broker', endpointId: brokerEndpoint.endpointId },
      consumer: request.consumer, application: request.application };
    return { ok: true as const, target: { custodianAccountId: 'source-owner', brokerMachineId: 'broker',
      endpointId: brokerEndpoint.endpointId, endpointRevision: 1, endpoint: brokerEndpoint },
      authority: { payload, signature: { alg: 'ml-dsa-65' as const, keyId: 'home', valueBase64Url: Buffer.from(
        signMlDsa65(Buffer.from(createProviderBrokerRouteGrantSigningInputV1(payload)), signingKey.secretKey),
      ).toString('base64url') } } };
  };
  const cleanup: Array<() => Promise<void>> = [];
  onTestFinished(async () => { for (const close of cleanup.reverse()) await close(); });
  const warnings = vi.spyOn(logger, 'warnLocalFile');
  const bindingPhaseLog = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
  if (metadata === 'requester Home') onTestFailed(() => console.error('Later Team broker admission', {
    brokerOpens, catalogReads, consentCatalogReads, catalogApplications, laterRefusal, bindingSetupStage,
  }));
  if (metadata === 'slow catalog') onTestFailed(() => console.error('Team native discovery', {
    catalogReads, brokerOpens, warnings: warnings.mock.calls.filter(([label]) =>
      label === '[ProviderBroker] Endpoint discovery refused' || label === '[ProviderBroker] Machine stream admission refused'),
  }));
  h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', freshNative, undefined,
    freshNative ? pluginReloadController : undefined, {
    additionalPluginIds: ['happier.provider.cliproxyapi', ...(coldRegistry || coldRefusal === 'model_not_allowed' ? ['happier.provider.openai'] : [])],
    ...(freshNative ? { ordinaryAccountSession: true, externalActionAccountId: freshActor === 'owner' ? 'requester' : 'company',
      homeServerIdentityId: freshHome,
      machineAccess: { custodianAccountId: freshActor === 'owner' ? 'requester' : 'company', role: freshRole },
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: freshHome, machineId: 'machine' }),
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] }) },
    } : {}),
    ...(reattached ? { reattachedFromDiskMarker: true as const } : {}),
    openTeamCredentialProviderBinding: async input => {
      if (metadata === 'requester Home' || metadata === 'admission refused') {
        return await openDaemonSessionTeamCredentialProviderBinding({ ...input,
          ...(dropRequesterContext ? { providerSettingsOperationContext: undefined } : {}),
        }, { machineId: 'machine', accountId: daemonAccount, serverId: 'session-home', happyHomeDir: h.f.directory,
          credentials: daemonAccount === 'requester' ? h.requester.bootstrap.credentials : { token: 'custodian-token', encryption: null },
          serverHttpBaseUrl: h.requester.bootstrap.serverHttpBaseUrl,
          controller: restoredRuntime?.controller ?? h.plugin.controller, runtime: workerRuntime, resolveTrustRoots: () => [
            { keyId: 'home', publicKey: Buffer.from(signingKey.publicKey).toString('base64url') }] });
      }
      const opened = await openSessionTeamCredentialProviderBinding({ ...input, machineId: 'machine',
        binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: input.resourceId, expectedResourceRevision: input.expectedResourceRevision,
          deliveryMode: input.deliveryMode, teamId: input.teamId }, lease: h.plugin.lease,
        materializationBaseDir: join(h.f.directory, 'materialized'), readCatalog: async () => {
          // This is the Home catalog transport boundary. A valid read can
          // outlive native's pre-application custody window; it must not leave
          // an unused connection waiting for its first stream throughout it.
          if (++catalogReads === 2 && metadata === 'slow catalog') {
            await new Promise(resolve => setTimeout(resolve, MACHINE_CONTROL_TIMEOUT_MS + 1));
          }
          return [model];
        },
        openBroker: async request => {
          brokerOpens++;
          if (workerEndpoint && brokerEndpoint) {
            return signedBrokerResponse(request);
          }
          return { ok: true, target: { custodianAccountId: 'source-owner', brokerMachineId: 'broker', endpointId: 'b'.repeat(64),
            endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } }, authority: { payload: { v: 1,
              aud: 'happier-provider-broker-route-v1', grantId: 'grant', issuedAt: 1, expiresAt: 2,
              teamId: 'team', resourceId: request.resourceId, sourceRevision: request.sourceRevision,
              brokerPlacementFingerprint: 'c'.repeat(64), initiatorTokenEpoch: 0,
              initiator: { accountId: 'requester', machineId: 'machine', endpointId: 'a'.repeat(64) },
              target: { custodianAccountId: 'source-owner', machineId: 'broker', endpointId: 'b'.repeat(64) },
              consumer: request.consumer, application: request.application },
              signature: { alg: 'ml-dsa-65', keyId: 'home', valueBase64Url: 'A'.repeat(4412) } } };
        },
        openTunnel: async request => {
          if (metadata === 'tunnel start failed' && brokerOpens === 1) {
            throw new IrohNativeOperationError('transport-timeout', 'Native tunnel start failed',
              { nativeReason: 'relay_disabled' });
          }
          if (nativeTunnelOpen) return await nativeTunnelOpen(request);
          const { refreshBrokerOpen } = request;
          refreshStream = refreshBrokerOpen;
          return { localPort: 43123, localCapability: 'synthetic-consumer-token', observedPath: 'direct',
            retire: async () => undefined, close: async () => undefined };
        },
      });
      if (!opened) throw new Error('Expected Team binding');
      return opened;
    },
  });
  const identity = h.plugin.registry.contributes.agentDefinitionsById.get('codex')?.identity;
  if (reattached) {
    expect(h.tracked.spawnOptions?.connectedServiceMaterializationIdentityV1).toBeUndefined();
    expect(h.tracked.spawnOptions?.connectedServices).toBeUndefined();
  }
  if (coldRegistry) {
    // The surviving runner already has a retained binding, but its replacement
    // daemon starts with a declaration-only registry and activates on demand.
    restoredRuntime = await createAdmittedPluginRuntimeFixture({ happyHomeDir: h.f.directory,
      runtimeOptions: { contributes: h.plugin.registry.contributes } });
    onTestFinished(restoredRuntime.dispose);
    expect(restoredRuntime.registry.contributes.agentDefinitionsById.has('codex')).toBe(true);
    expect(restoredRuntime.registry.agentRuntimesByAgentId.has('codex')).toBe(false);
  }
  bindingSetupStage = 'recipient settings';
  if (!identity) throw new Error('Missing admitted Codex identity');
  const agentTargetKey = `agent:${identity.pluginId}/${identity.localId}`;
  const applications = projectAgentProviderBrokerApplications({ registry: h.plugin.registry.contributes,
    agentTargetKey, acceptedProtocols: ['openai-responses'] });
  const application = applications.find(candidate =>
    candidate.implementationIdentity.pluginId === 'happier.provider.cliproxyapi');
  if (!application) throw new Error('Missing admitted Codex broker application');
  const recordedApplication = coldRegistry
    ? applications.find(candidate => !isSameTeamCredentialBrokerApplication(candidate, application))
    : application;
  if (!recordedApplication) throw new Error('Expected another compatible broker application');
  model = {
    selection: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team', expectedResourceRevision: 2,
      deliveryMode: 'brokered', agentTargetKey, modelId: 'gpt-5.6-luna' },
    descriptor: { id: 'gpt-5.6-luna', name: 'Luna' }, sourceRevision: 'source-2', availability: 'available',
    application,
    sourceFacts: ProviderModelBindingSourceV1Schema.parse({ endpoint: { id: application.endpointTemplateId, protocol: application.protocol,
      capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported' } },
      compatibilityOverrides: [{ agentTargetKey, protocol: 'openai-responses', status: 'experimental', reason: 'Recipient-only consent' }] }),
  };
  h.tracked.spawnOptions = { ...h.tracked.spawnOptions, teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' },
    resourceId: 'resource', expectedResourceRevision: 2, teamId: 'team', deliveryMode: 'brokered' }],
    modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: null, modelId: model.descriptor.id } } };
  if (reattached) {
    const timestamp = Date.now();
    const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      ...h.tracked.spawnOptions,
      directory: h.cwd,
      agentTarget: { kind: 'agent', identity },
      modelSelection: { v: 2, updatedAt: 1, ref: {
        source: 'team_resource', resourceId: 'resource', teamId: 'team', expectedResourceRevision: 2,
        deliveryMode: 'brokered', agentTargetKey, modelId: model.descriptor.id,
      } },
    });
    if (!respawn) throw new Error('Missing Team runner descriptor');
    const restored = await restoreMarkerSpawnOptions({
      marker: {
        trackingKey: h.tracked.trackingKey, happySessionId: h.sessionId, pid: h.tracked.pid,
        happyHomeDir: configuration.happyHomeDir, createdAt: timestamp, updatedAt: timestamp, respawn,
      },
    });
    if (!restored?.spawnOptions) throw new Error('Missing restored Team runner options');
    h.tracked.spawnOptions = restored.spawnOptions;
  }
  if (freshNative && !await spawnPublicInstalledProjectAgentSession({ fixture: h, actor: freshActor, memberRole: freshRole, homeServerIdentityId: freshHome,
    teamCredentialBindings: h.tracked.spawnOptions.teamCredentialBindings, modelSelection: h.tracked.spawnOptions.modelSelection })) {
    expect(brokerOpens).toBe(0);
    expect(catalogReads).toBe(0);
    expect(consentCatalogReads).toBe(0);
    expect(h.nativeEffects()).toBe(0);
    return;
  }
  const { compatibility } = await resolveTeamCredentialModelCompatibility({ lease: h.plugin.lease, agentId: 'codex',
    model: { ...model, deliveryMode: 'brokered' } });
  expect(compatibility).toMatchObject({ result: { status: 'experimental' }, confirmed: true });
  const snapshot = h.requester.readAccountSettingsSnapshot();
  if (!snapshot) throw new Error('Missing recipient snapshot');
  const ambient = { ...snapshot, scopeKey: 'custodian-account', providerConnectionsCatalog: {
    status: 'ready' as const, revision: 1, catalog: splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog } };
  setActiveAccountSettingsSnapshot(ambient);
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${h.sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
      id: h.sessionId, encryptionMode: 'plain', acceptedTeamCredentialBinding: {
        v: 1, slot: { kind: 'provider_model' }, teamId: 'team', expectedResourceRevision: 2, deliveryMode: 'brokered',
        resourceId: metadata === 'binding not current' ? 'other-resource' : 'resource',
        providerModelSelection: { agentTargetKey, modelId: model.descriptor.id, application: recordedApplication, executionMachineId: 'machine' },
      },
    }) } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      consentCatalogReads++;
      consentCatalogReadStacks.push(new Error('Unexpected personal Provider catalog read for Team binding').stack ?? 'stack unavailable');
      expect(options?.headers?.Authorization === `Bearer ${freshNative ? h.installedCredentials?.token : h.requester.bootstrap.credentials.token}`).toBe(true);
      return { status: 200, data: { status: 'present', revision: 2, content: { t: 'plain',
        v: splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog } } };
    }
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    const history = emptyAccountSettingsHistoryCaptureResponse(path);
    if (history) return history;
    return get(url, options);
  });
  const fetchBoundary = fetch;
  if (metadata === 'requester Home' || metadata === 'admission refused') {
    const post = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, data, options) => {
      const path = new URL(String(url)).pathname;
      const discover = path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1;
      if (discover || path === TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.entitled.list']) {
        catalogReads++;
        const batch = discover ? TeamCredentialResourceDiscoverInputV1Schema.parse(data) : null;
        const single = discover ? null : TeamCredentialResourceReadInputV1Schema.parse(data);
        const requestedApplications = batch?.applications ?? [batch?.application ?? single?.application];
        catalogApplications.push(...requestedApplications);
        // Model the Home HTTP boundary for the recipient and the current source.
        const recipient = options?.headers?.Authorization === `Bearer ${h.requester.bootstrap.credentials.token}`;
        if (recipient && coldRefusal === 'model_not_allowed'
          && (batch?.brokerModel?.modelId ?? single?.brokerModelId) === model.descriptor.id) {
          return { status: 403, data: { error: coldRefusal } };
        }
        const readApplication = (requested: TeamCredentialProviderApplicationQueryV1 | undefined) => ({
          resources: recipient && coldRefusal !== 'access_removed' ? [TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'resource', teamId: 'team', displayName: { content: { t: 'plain', v: 'Shared Pool' }, recipientEnvelope: null }, resourceRevision: 2,
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
            connectedServiceSelections: [], providerModels: requested
              && isSameTeamCredentialBrokerApplication(requested, model.application) ? [model] : [],
          })] : [], nextCursor: null,
        });
        if (batch?.applications) {
          return { status: 200, data: { resources: [], nextCursor: null, failures: [],
            applicationPages: batch.applications.map(readApplication) } };
        }
        return { status: 200, data: { ...readApplication(requestedApplications[0]), ...(discover ? { failures: [] } : {}) } };
      }
      if (path === PROVIDER_BROKER_OPEN_HTTP_PATH_V1) {
        expect(options?.headers?.Authorization).toBe(`Bearer ${h.requester.bootstrap.credentials.token}`);
        brokerOpens++;
        if (metadata === 'admission refused') return { status: 200, data: {
          ok: false, reasonCode: 'broker_unavailable', failureCause: missingInitiatorEndpoint,
        } };
        const request = ProviderBrokerOpenRequestV1Schema.parse(data);
        if (request.refreshAuthority) {
          const heldRefresh = holdNextRefresh;
          holdNextRefresh = undefined;
          await heldRefresh?.();
          if (modelRemoved) return { status: 200, data: { ok: false, reasonCode: 'model_not_allowed' } };
          if (laterRefusal) return { status: 200, data: { ok: false, reasonCode: 'resource_forbidden' } };
          if (refreshRefusalCode) return { status: 200, data: { ok: false, reasonCode: refreshRefusalCode } };
        }
        return { status: 200, data: signedBrokerResponse(request) };
      }
      return post(url, data, options);
    });
  }
  if (metadata === 'slow catalog' || metadata === 'requester Home' || metadata === 'admission refused') {
    // The target HTTP service is the external boundary. Keep real signed
    // cross-Account admission, native Iroh and capability gating in the path.
    const application = modelRemoval ? await startProviderBrokerApplicationServer({
      handler: async ({ request }) => {
        if (request.pathAndQuery === PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH) {
          return { ok: true, response: { ok: true, status: 204, statusText: 'No Content',
            headers: { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1' }, body: null } };
        }
        if (modelRemoved) return { ok: false, reasonCode: 'operation_not_current' };
        return { ok: true, response: { ok: true, status: 204, statusText: 'No Content', headers: {}, body: null } };
      },
    }) : undefined;
    if (application) cleanup.push(application.close);
    const http = createServer((request, response) => {
      if (disconnectUpstream && request.url !== PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH) {
        request.socket.destroy();
        return;
      }
      if (request.url === PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH) {
        response.writeHead(204, { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1' }).end();
      } else response.writeHead(204).end();
    });
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise<void>((resolve, reject) => {
      http.close(error => error ? reject(error) : resolve()); http.closeAllConnections();
    }));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing broker HTTP target');
    bindingSetupStage = 'native worker endpoint';
    const worker = await createDaemonMachineIrohRuntime({ happyHomeDir: h.f.directory, identity: 'ephemeral',
      relayConfig: { relayPolicy: 'disabled', relayUrls: [] } });
    cleanup.push(worker.shutdown);
    bindingSetupStage = 'native broker endpoint';
    const broker = await createDaemonMachineIrohRuntime({ happyHomeDir: h.f.directory, identity: 'ephemeral',
      relayConfig: { relayPolicy: 'disabled', relayUrls: [] } });
    cleanup.push(broker.shutdown);
    if (!worker.available || !broker.available) throw new Error('Expected native Team endpoints');
    workerRuntime = worker;
    workerEndpoint = worker.endpoint;
    brokerEndpoint = broker.endpoint;
    const trustRoots = [{ keyId: 'home', publicKey: Buffer.from(signingKey.publicKey).toString('base64url') }];
    bindingSetupStage = 'native admission';
    const admission = await startPeerMediationLoopbackServer({ nowMs: Date.now,
      expected: { accountId: 'source-owner', machineId: 'broker', flowKind: 'machine_rpc',
        routeKind: 'loopback_direct', endpointFingerprint: broker.endpoint.endpointId },
      trustRoots, endpointExpiresAt: Date.now() + DIRECT_ROUTE_GRANT_TTL_MS.directTcpTunnel,
      irohMachineAdmission: { localEndpointId: broker.endpoint.endpointId, role: 'acceptor', allowedFlows: [],
        resolveApplicationTarget: async () => null,
        resolveProviderBrokerApplicationTarget: async ({ handshake, authenticatedRemoteEndpointId }) => {
          if (!application) return { port: address.port };
          const authority = SignedProviderBrokerModelRouteGrantV1Schema.parse(handshake.value.authority);
          return await application.createStreamTarget({ authority, authenticatedRemoteEndpointId,
            expected: providerBrokerRouteGrantExpectedBindingV1(authority) });
        } },
    });
    cleanup.push(admission.stop);
    await broker.startAttemptAcceptor({ admissionPort: Number(new URL(admission.url).port) });
    nativeTunnelOpen = createProviderBrokerMachineCarrierTunnelOpen({ accountId: 'requester', localMachineId: 'machine',
      runtime: worker, resolveTrustRoots: () => trustRoots, fetchImpl: nativeFetch });
  }
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, options) => {
    const target = new URL(String(url));
    if (target.pathname === AGENT_RUNTIME_DAEMON_SERVICES_PATH && target.hostname === '127.0.0.1'
      && target.port === String(boundary.port)) return nativeFetch(url, options);
    if (target.pathname === PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH) {
      if (metadata === 'slow catalog' || metadata === 'requester Home') return nativeFetch(url, options);
      // Native transport is the boundary: a failed fresh handshake closes its
      // local HTTP socket without returning an HTTP response to the real binder.
      if (metadata === 'socket closed') {
        await refreshStream?.();
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });
      }
      return new Response(null, { status: httpRefusal ? 403 : 204,
        headers: metadata === 'missing declaration' ? {} : {
          [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1',
          ...(metadata === 'typed non-204' ? { [PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER]: 'session_not_active' } : {}),
          ...(metadata === 'unknown non-204' ? { [PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER]: 'private-unknown-reason' } : {}),
        } });
    }
    return fetchBoundary(url, options);
  }));
  const open = () => h.dispatch({ kind: 'provider_broker.binding.open', requestId: 'recipient-team-open',
    resourceId: 'resource', expectedResourceRevision: 2, agentTargetKey, modelId: model.descriptor.id });
  const path = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: configuration.happyHomeDir,
    publicReleaseRing: configuration.publicReleaseRing });
  // The bundled development Agent belongs to this real source runner root.
  h.runner.snapshotIdentity = `path:${resolve(__dirname, '../../..')}`;
  // The runner source admits only the exact live process; the OS identity read is the boundary.
  const runnerCommand = `${process.execPath} ${resolve(__dirname, '../../..', 'src/index.ts')} codex --started-by daemon`;
  h.runner.processCommandHash = hashProcessCommand(runnerCommand);
  h.tracked.processCommandHash = h.runner.processCommandHash;
  vi.spyOn(processIdentity, 'readProcessIdentityByPid').mockResolvedValue({ pid: process.pid,
    processStartTimeMs: h.runner.processStartTimeMs, command: runnerCommand });
  const authority = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
    path, sessionId: h.sessionId, runner: h.runner, retainedAgent: h.retainedAgent };
  const published = await publishAgentRuntimeDaemonServiceAuthority({ ...authority,
    httpPort: boundary.port, capability: 'A'.repeat(43), readPluginHardRevocationRevision: async () => 0 });
  h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = path;
  h.tracked.agentRuntimeDaemonServiceCapabilityHash = published.capabilityDigest;
  const openThroughRunner = () => openCurrentRunnerTeamCredentialProviderBinding({ authority, operation: {
    kind: 'provider_broker.binding.open', resourceId: 'resource', expectedResourceRevision: 2,
    agentTargetKey, modelId: model.descriptor.id } });
  try {
  if (freshNative) {
    const opened = await openThroughRunner();
    expect(opened.kind).toBe('provider_broker.binding');
    expect(parseCodexProviderBindingEngineConfigV1(opened.providerBinding) !== null).toBe(true);
    expect(brokerOpens).toBe(1);
    expect(consentCatalogReads).toBe(0);
    expect(h.tracked.requesterSessionRuntimeContext).toBeUndefined();
    if (freshActor === 'owner') {
      const identity = await resolveRequesterSessionExecutionIdentityForHost({ happyHomeDir: h.f.directory,
        serverId: h.f.bootstrap.attribution.serverId, serverHttpBaseUrl: 'https://session-home.test', sessionId: h.sessionId,
        machineId: 'machine', credentials: h.installedCredentials!, attribution: h.tracked.requesterWorkAttributionV1,
        runtimeContext: h.tracked.requesterSessionRuntimeContext, hostHomeServerIdentityId: freshHome,
        sessionCustodianAccountId: 'requester', isCurrent: h.f.isHomeCurrent, signal: h.signal });
      expect(identity).toMatchObject({ kind: 'isolated', separationRequired: false });
    }
    const invocationId = `fresh-team-native-${freshActor}`;
    const services = await prepareRunnerDaemonPluginServices({ invocationId, signal: h.signal,
      local: createUnavailablePluginServices(), dispatch: async operation => {
        const response = await h.dispatch(operation);
        if (!response.ok) throw Object.assign(new Error(response.error.code), { code: response.error.code });
        if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing real Team/native service result');
        return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
      } });
    const before = h.nativeEffects();
    const admission = authorizeResolvedAgentNativeExecLaunchForHost(services.exec,
      { command: process.execPath, args: ['-e', 'process.stdout.write("public-team-native-ready")'], cwd: h.cwd, env: {} }, h.signal,
      issueAgentNativeLaunchQualifierForHost(services.exec));
    if (freshActor === 'owner') {
      const launch = await admission;
      const child = spawnAuthorizedHostExecLaunchForHost(launch, { signal: h.signal });
      try {
        const result = await child.handle.wait();
        expect(result.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
        expect(new TextDecoder().decode(result.stdout)).toBe('public-team-native-ready');
      } finally {
        await child.dispose();
        await child.waitForSettlement();
      }
    } else await expect(admission).rejects.toMatchObject({ data: { code: 'agent_isolation_unavailable' } });
    expect(h.nativeEffects()).toBe(before);
    expect(h.tracked.requesterSessionRuntimeContext).toBeUndefined();
    await h.dispatch({ kind: 'plugin_services.close_v1', ...h.operationBase(invocationId) });
    return;
  }
  if (metadata === 'tunnel start failed') {
    const refusal = await openThroughRunner().then(() => null, (error: unknown) => error);
    expect(boundary.responseStatus).toBe(200);
    const tunnelFailure = { phase: 'providers.team_credential.tunnel_start',
      errorClass: 'Error', errorCode: 'machines_unreachable_no_relay', nativeErrorCode: 'transport-timeout',
      nativeErrorReason: 'relay_disabled', httpStatus: null };
    expect(boundary.responseBody).toMatchObject({ ok: false, error: {
      code: 'broker_unavailable', failureCause: tunnelFailure,
    } });
    expect(refusal).toMatchObject({ code: 'broker_unavailable' });
    expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: refusal }))
      .toMatchObject({ source: 'team_credential', code: 'broker_unavailable',
        failureCause: { actionCause: tunnelFailure } });
    expect(brokerOpens).toBe(1);
    await expect(openThroughRunner()).resolves.toMatchObject({ kind: 'provider_broker.binding', status: 'opened' });
    expect(brokerOpens).toBe(2);
    return;
  }
  if (metadata === 'admission refused') {
    const refusal = await openThroughRunner().then(() => null, (error: unknown) => error);
    expect(refusal).toMatchObject({ code: 'broker_unavailable' });
    expect(boundary.responseBody).toMatchObject({ ok: false, error: {
      code: 'broker_unavailable', failureCause: missingInitiatorEndpoint,
    } });
    expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: refusal }))
      .toMatchObject({ source: 'team_credential', code: 'broker_unavailable',
        failureCause: { actionCause: missingInitiatorEndpoint } });
    expect(brokerOpens).toBe(1);
    const phases = bindingPhaseLog.mock.calls.flatMap(([label, value]) => label === '[CONNECTED ACCOUNT] Materialization phase'
      && value && typeof value === 'object' ? [value as Record<string, unknown>] : []);
    expect(phases.filter(row => row.phase === 'credential_binding_resolution')).toEqual([
      expect.objectContaining({ materializationKey: h.sessionId, status: 'started' }),
      expect.objectContaining({ materializationKey: h.sessionId, status: 'failed' }),
    ]);
    return;
  }
  if (metadata === 'requester Home') {
    bindingSetupStage = 'runner source';
    const source = await createRunnerAgentSessionRuntimeSource({ happyHomeDir: configuration.happyHomeDir,
      publicReleaseRing: configuration.publicReleaseRing, authorityFilePath: path, expectedSessionId: h.sessionId,
      occurrenceId: 'c165-refusal-runner' });
    if (!source?.prepareTeamCredentialProviderBinding || !source.daemonTurnContributionsBridge?.readTeamCredentialFailureEvidence) {
      throw new Error('Missing runner Team credential composition');
    }
    const readTeamCredentialFailureEvidence = source.daemonTurnContributionsBridge.readTeamCredentialFailureEvidence;
    onTestFinished(() => source.retire?.());
    bindingSetupStage = 'Team binding';
    // The daemon's new-turn admission is the one place that decides whether a
    // retained runtime's brokered endpoint is current in this daemon.
    const admitTurn = async (turnId: string) => await h.dispatch({ kind: 'turn.admission.authorize', requestId: `admit-${turnId}`,
      witness: { turnId, inputId: `input-${turnId}`, userMessageSeq: null, userMessageSeqs: [] } });
    const turnAdmitted = { ok: true, result: { kind: 'turn.admission', status: 'admitted' } };
    const bindingNotCurrent = { ok: true, result: { kind: 'turn.admission', status: 'denied',
      reason: 'team_credential_binding_not_current' } };
    // A runner retained across a daemon restart holds an endpoint of the
    // predecessor's tunnel; this daemon never opened it (COR6-171).
    await expect(admitTurn('before-open')).resolves.toMatchObject(reattached ? bindingNotCurrent : turnAdmitted);
    const openBinding = async () => await source.prepareTeamCredentialProviderBinding!({ sessionId: h.sessionId,
      resourceId: 'resource', expectedResourceRevision: 2, agentTargetKey, modelId: model.descriptor.id,
      signal: h.signal });
    if (coldRefusal) {
      await expect(openBinding()).rejects.toMatchObject({ code: coldRefusal, failureCause: { code: coldRefusal } });
      await expect(admitTurn('after-refused-open')).resolves.toMatchObject(bindingNotCurrent);
      expect(brokerOpens).toBe(0);
      return;
    }
    const opened = await openBinding();
    await expect(admitTurn('after-open')).resolves.toMatchObject(turnAdmitted);
    expect(opened.providerBinding).toMatchObject({ source: { kind: 'team_resource', resourceId: 'resource' },
      upstream: { normalizedUrl: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/v1$/u) } });
    expect(parseCodexProviderBindingEngineConfigV1(opened.providerBinding)).not.toBeNull();
    const phases = bindingPhaseLog.mock.calls.flatMap(([label, value]) => label === '[CONNECTED ACCOUNT] Materialization phase'
      && value && typeof value === 'object' ? [value as Record<string, unknown>] : []);
    const roots = phases.filter(row => row.phase === 'credential_binding_resolution' && row.materializationKey === h.sessionId);
    expect(roots).toHaveLength(2);
    expect(roots.map(row => row.status)).toEqual(['started', 'completed']);
    for (const [phase, count] of [['runtime_registry', 1], ['binding_read', 1], ['launch_credentials', 1]] as const) {
      const starts = phases.filter(row => row.phase === phase && row.status === 'started');
      expect(starts, phase).toHaveLength(count);
      for (const start of starts) {
        expect(start).toMatchObject({ materializationKey: h.sessionId, parentPhaseId: expect.any(String) });
        expect(phases.filter(row => row.phaseId === start.phaseId)).toEqual([
          start, expect.objectContaining({ status: 'completed', durationMs: expect.any(Number) }),
        ]);
      }
    }
    expect(JSON.stringify(phases)).not.toMatch(/custodian-token|signature|Bearer|endpointId/);
    for (const row of phases) {
      expect(Object.keys(row).sort()).toEqual(['agentId', 'materializationKey', 'phase', 'phaseId', 'status', 'durationMs',
        ...(row.parentPhaseId ? ['parentPhaseId'] : [])].sort());
    }
    console.info('Team binding Home read counts', { catalogReads, consentCatalogReads });
    expect(catalogReads).toBe(1);
    expect(consentCatalogReads, consentCatalogReadStacks.join('\n')).toBe(0);
    expect(catalogApplications).toEqual(applications);
    expect(brokerOpens).toBe(1);
    // Fresh admission belongs to each native TCP stream. Never reuse the
    // already-admitted endpoint-discovery connection for this request.
    const requestApplicationThrough = (binding: typeof opened, agent: Agent | false = false) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const credential = binding.environmentOverlay.find(entry => entry.name === 'HAPPIER_CODEX_PROVIDER_API_KEY')?.value;
      if (!credential) throw new Error('Missing scoped native carrier credential');
      const url = binding.providerBinding.upstream.normalizedUrl;
      const request = requestHttp(modelRemoval ? `${url}/responses` : url, {
        agent,
        // Match Codex: one bearer capability. Native rejects duplicate capability transports.
        headers: { authorization: `Bearer ${credential}` },
      }, response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => { chunks.push(Buffer.from(chunk)); });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', reject);
      });
      request.on('error', reject);
      request.end();
    });
    const requestApplication = () => requestApplicationThrough(opened);
    h.tracked.activeTurnId = 'later-refusal-turn';
    if (modelRemoval) {
      const agent = new Agent({ keepAlive: true, maxSockets: 1 });
      onTestFinished(() => agent.destroy());
      await expect(requestApplicationThrough(opened, agent)).resolves.toMatchObject({ status: 204 });
      h.tracked.activeTurnId = 'model-removed-turn';
      modelRemoved = true;
      const beforeRemoval = brokerOpens;
      const response = await requestApplicationThrough(opened, agent);
      expect(response.status).toBe(403);
      expect(JSON.parse(response.body)).toMatchObject({ error: { code: 'model_not_allowed' } });
      const mutations: SessionTurnMutationV1[] = [];
      const lifecycle = createSessionTurnLifecycle({
        session: { sessionId: h.sessionId, enqueueSessionTurnMutation: async mutation => { mutations.push(mutation); } },
        readTeamCredentialFailureEvidence: turnId => readTeamCredentialFailureEvidence({ sessionId: h.sessionId, turnId }),
      });
      lifecycle.observeRuntimeEvent({ sequence: 0, sessionId: h.sessionId, emittedAtMs: 100,
        kind: 'turn-start', turnId: 'model-removed-turn', startedBy: 'host' });
      lifecycle.observeRuntimeEvent({ sequence: 1, sessionId: h.sessionId, emittedAtMs: 101,
        kind: 'turn-failed', turnId: 'model-removed-turn',
        diagnostic: { code: 'codex_app_server_turn_failed', severity: 'error' } });
      await lifecycle.drainAcceptedLifecycle();
      const failure = mutations.find(mutation => mutation.action === 'fail');
      expect(brokerOpens).toBe(beforeRemoval + 1);
      expect(failure).toMatchObject({ issue: { source: 'team_credential',
        teamCredential: { resourceId: 'resource', reasonCode: 'model_not_allowed' } } });
      if (failure?.action !== 'fail') throw new Error('Missing failed Session turn');
      expect(presentSessionTeamCredentialDenial({ issue: failure.issue,
        resolveResourceDisplayName: () => 'Shared Pool' })).toMatchObject({ action: 'choose-model' });
      return;
    }
    if (reattached) {
      const accepted = await requestApplication();
      expect(accepted.status).toBe(204);
      // 5ebc959fb7d permits carrier diagnostics beside the exact absent denial.
      // A successful broker request remains a refusal-evidence miss.
      await expect(h.dispatch({ kind: 'provider_broker.refusal.read', requestId: 'reattach-evidence-read',
        turnId: 'later-refusal-turn' })).resolves.toMatchObject({ ok: true,
        result: { kind: 'provider_broker.refusal', denial: null } });
      expect(bindingPhaseLog).toHaveBeenCalledWith('[provider-broker-application]',
        expect.objectContaining({ stage: 'evidence_read', outcome: 'miss', reason: 'no_evidence' }));
      if (coldRegistry) return;
      disconnectUpstream = true;
      try {
        const failure = await requestApplication().then(() => null, (error: unknown) => error);
        expect(failure).toMatchObject({ code: 'ECONNRESET' });
        expect(classifyPrimarySessionRuntimeIssue({ cause: 'stream_error', error: failure }))
          .toMatchObject({ code: 'stream_error', source: 'stream_error' });
        // 5ebc959fb7d adds native carrier diagnostics alongside an absent refusal.
        await expect(h.dispatch({ kind: 'provider_broker.refusal.read', requestId: 'transport-evidence-read',
          turnId: 'later-refusal-turn' })).resolves.toMatchObject({ ok: true,
          result: { kind: 'provider_broker.refusal', denial: null } });
        console.info('Reattach broker counterexample', { brokerAccepted: true, transportReset: true, refusalEvidence: 'absent' });
      } finally { disconnectUpstream = false; }
    }
    laterRefusal = true;
    const beforeRefusal = brokerOpens;
    const denied = await requestApplication().catch(() => null);
    // Older loaded native addons can collapse this refusal into a socket
    // close. Host evidence must survive either Agent-visible boundary outcome.
    console.info('Native fresh Team refusal observation', { httpStatus: denied?.status ?? null });
    expect(brokerOpens).toBe(beforeRefusal + 1);
    expect(await readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority, turnId: 'another-turn' })).toMatchObject({ denial: null });
    const mutations: SessionTurnMutationV1[] = [];
    const lifecycle = createSessionTurnLifecycle({
      session: { sessionId: h.sessionId, enqueueSessionTurnMutation: async mutation => { mutations.push(mutation); } },
      readTeamCredentialFailureEvidence: turnId => readTeamCredentialFailureEvidence({ sessionId: h.sessionId, turnId }),
    });
    lifecycle.observeRuntimeEvent({ sequence: 0, sessionId: h.sessionId, emittedAtMs: 100,
      kind: 'turn-start', turnId: 'later-refusal-turn', startedBy: 'host' });
    lifecycle.observeRuntimeEvent({ sequence: 1, sessionId: h.sessionId, emittedAtMs: 101,
      kind: 'turn-failed', turnId: 'later-refusal-turn',
      diagnostic: { code: 'codex_app_server_turn_failed', severity: 'error', message: 'Codex app-server turn failed.',
        details: { v: 1, source: 'agent_session_error' } } });
    await lifecycle.drainAcceptedLifecycle();
    const failure = mutations.find(mutation => mutation.action === 'fail');
    expect(failure).toMatchObject({ issue: { source: 'team_credential',
      teamCredential: { resourceId: 'resource', reasonCode: 'resource_forbidden' } } });
    if (failure?.action !== 'fail') throw new Error('Missing failed Session turn');
    expect(presentSessionTeamCredentialDenial({ issue: failure.issue,
      resolveResourceDisplayName: () => 'Shared Pool' })).toMatchObject({ resourceId: 'resource',
        action: 'choose-model', body: expect.stringContaining('Shared Pool') });
    lifecycle.observeRuntimeEvent({ sequence: 2, sessionId: h.sessionId, emittedAtMs: 102,
      kind: 'turn-start', turnId: 'later-refusal-turn', startedBy: 'host' });
    lifecycle.observeRuntimeEvent({ sequence: 3, sessionId: h.sessionId, emittedAtMs: 103,
      kind: 'turn-cancelled', turnId: 'later-refusal-turn', cause: 'user' });
    await lifecycle.drainAcceptedLifecycle();
    expect(mutations.at(-1)?.action).toBe('cancel');
    laterRefusal = false;
    const accepted = await requestApplication();
    expect(accepted.status).toBe(204);
    expect(await readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority, turnId: 'later-refusal-turn' })).toMatchObject({ denial: null });
    // A withdrawn share stays forbidden at its pinned binding; that refusal
    // does not by itself make the binding stale.
    laterRefusal = true;
    await requestApplication().catch(() => null);
    await expect(admitTurn('after-withdrawal')).resolves.toMatchObject(turnAdmitted);
    laterRefusal = false;
    // Restored past the pinned revision: Home refuses the pinned refresh
    // `resource_changed`. The next turn reopens a NEW binding (the catalog's
    // current revision) instead of retrying the pinned one.
    refreshRefusalCode = 'resource_changed';
    await requestApplication().catch(() => null);
    await expect(admitTurn('after-revision-moved')).resolves.toMatchObject(bindingNotCurrent);
    refreshRefusalCode = null;
    const reopenOpens = brokerOpens;
    const reopened = await openBinding();
    expect(brokerOpens).toBeGreaterThan(reopenOpens);
    await expect(admitTurn('after-reopen')).resolves.toMatchObject(turnAdmitted);
    await expect(requestApplicationThrough(reopened)).resolves.toMatchObject({ status: 204 });
    // A Home read that outlives this turn cannot attribute its denial to the successor.
    let notifyRefreshStarted = () => {};
    let releaseRefresh = () => {};
    const refreshStarted = new Promise<void>(resolve => { notifyRefreshStarted = resolve; });
    const refreshReleased = new Promise<void>(resolve => { releaseRefresh = resolve; });
    holdNextRefresh = async () => { notifyRefreshStarted(); await refreshReleased; };
    laterRefusal = true;
    const evidence = h.tracked.teamCredentialBrokerEvidence;
    if (!evidence) throw new Error('Missing Session broker evidence');
    const begun = vi.spyOn(evidence, 'beginRequest');
    const lateRequest = requestApplication();
    try {
      await refreshStarted;
      // Both the native request and its Home refresh began in the old turn.
      await vi.waitFor(() => expect(begun).toHaveBeenCalledTimes(2));
      h.tracked.activeTurnId = 'successor-turn';
    } finally { releaseRefresh(); }
    await lateRequest.catch(() => null);
    // The successor's own question to Home is accepted, so a denial here could only be the old turn's.
    laterRefusal = false;
    expect(await readCurrentRunnerTeamCredentialBrokerFailureEvidence({ authority, turnId: 'successor-turn' })).toMatchObject({ denial: null });
    const priorBrokerOpens = brokerOpens;
    // Deliberately remove the requester binding once. This is the original
    // mis-wiring: a valid Team selection disappears in the custodian catalog.
    dropRequesterContext = true;
    await expect(openThroughRunner()).rejects.toMatchObject({ code: 'access_removed' });
    expect(brokerOpens).toBe(priorBrokerOpens);
    // A daemon's own Account still uses the same composition without a
    // separate requester context or an alternate catalog/broker path.
    daemonAccount = 'requester';
    const ownAccountSnapshot = h.requester.readAccountSettingsSnapshot();
    if (!ownAccountSnapshot) throw new Error('Missing own Account confirmation');
    setActiveAccountSettingsSnapshot(ownAccountSnapshot);
    await expect(openThroughRunner()).resolves.toMatchObject({ kind: 'provider_broker.binding', status: 'opened' });
    return;
  }
  if (metadata === 'binding not current') {
    const refused = await openThroughRunner().then(() => null, (error: unknown) => error);
    expect(brokerOpens).toBe(0);
    expect(boundary.responseStatus).toBe(200);
    expect(boundary.responseBody).toEqual({ ok: false, error: {
      code: 'team_credential_provider_selection_not_current', message: expect.any(String),
      failureCause: { phase: 'providers.team_credential.binding', errorClass: 'Error', errorCode: 'team_credential_provider_selection_not_current', httpStatus: null } } });
    expect(refused).toMatchObject({ code: 'team_credential_provider_selection_not_current' });
    expect(readSessionPreparationFailureDiagnostic(refused).originalCode).toBe('team_credential_provider_selection_not_current');
    return;
  }
  if (metadata !== 'ready' && metadata !== 'slow catalog') {
    const refused = await openThroughRunner().then(() => null, (error: unknown) => error);
    expect(brokerOpens).toBe(metadata === 'socket closed' ? 2 : 1);
    expect(warnings.mock.calls).toContainEqual(['[ProviderBroker] Endpoint discovery refused', expect.objectContaining({
      reason: 'endpoint_discovery_failed',
      discoveryCause: metadata === 'socket closed'
        ? 'socket_closed' : metadata === 'missing declaration' ? 'invalid_metadata' : 'http_response',
      discoveryElapsedMs: expect.any(Number),
      refreshOutcome: metadata === 'socket closed' ? 'accepted' : 'not_requested',
      ...(metadata === 'socket closed' ? { refreshElapsedMs: expect.any(Number) } : {}),
      ...(metadata === 'socket closed' ? {} : { httpStatus: httpRefusal ? 403 : 204 }),
    })]);
    const discoveryRecord = warnings.mock.calls.find(([label]) => label === '[ProviderBroker] Endpoint discovery refused')?.[1];
    if (metadata === 'socket closed') expect(discoveryRecord).not.toHaveProperty('httpStatus');
    for (const privateValue of ['synthetic-consumer-token', 'source-owner', 'requester', 'other side closed', 'private-unknown-reason']) {
      expect(JSON.stringify(discoveryRecord)).not.toContain(privateValue);
    }
    expect(boundary.responseStatus).toBe(200);
    // A close after an accepted refresh has no admission refusal to preserve.
    const expectedCode = metadata === 'typed non-204' ? 'session_not_active'
      : httpRefusal ? 'broker_unavailable' : 'provider_endpoint_unavailable';
    expect(boundary.responseBody).toEqual({ ok: false,
      error: { code: expectedCode, message: expect.any(String),
        failureCause: { phase: 'providers.team_credential.binding', errorClass: metadata === 'socket closed' ? 'TypeError' : 'Error',
          errorCode: metadata === 'socket closed' ? null : expectedCode, httpStatus: null } } });
    expect(refused).toMatchObject({ code: expectedCode });
    if (httpRefusal) {
      expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: refused }))
        .toMatchObject({ source: 'team_credential', code: expectedCode });
    }
    // e8b2b962d72/fd466f5ab91: runtime causes wrap retained Action causes;
    // an endpoint transport failure alone is not a typed runtime cause.
    expect(readSessionPreparationFailureDiagnostic(refused)).toEqual({
      originalCode: expectedCode, reason: expectedCode === 'provider_endpoint_unavailable' ? expectedCode : 'unknown', contextSource: 'unknown',
      ...(httpRefusal ? { failureCause: {
        phase: 'authentication', code: expectedCode, failureReason: 'unknown', providerErrorCode: expectedCode,
        actionCause: { phase: 'providers.team_credential.binding', errorClass: 'Error', errorCode: expectedCode, httpStatus: null },
      } } : {}),
    });
    return;
  }
  const opened = await openThroughRunner();
  expect(opened).toMatchObject({ kind: 'provider_broker.binding', status: 'opened',
    providerBinding: { source: { kind: 'team_resource', resourceId: 'resource', resourceRevision: 2 }, model: model.descriptor,
      upstream: { protocol: 'openai-responses', normalizedUrl: metadata === 'slow catalog'
        ? expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/v1$/u) : 'http://127.0.0.1:43123/v1', credential: 'apiKey' } } });
  const config = parseCodexProviderBindingEngineConfigV1(opened.providerBinding);
  if (!config) throw new Error('Expected Codex engine config');
  expect(config.config[`model_providers.${config.modelProvider}`]).toMatchObject({
    env_key: 'HAPPIER_CODEX_PROVIDER_API_KEY',
  });
  expect(h.requester.readAccountSettingsSnapshot()?.providerConnectionsCatalog).toBeUndefined();
  expect(consentCatalogReads, consentCatalogReadStacks.join('\n')).toBe(0);
  expect(getActiveAccountSettingsSnapshot()).toEqual(ambient);
  // The dial spends the grant it just opened, so discovery needs no second Home admission.
  expect(brokerOpens).toBe(1);
  h.f.retire();
  await expect(open()).rejects.toThrow('requester_session_not_current');
  // The dial spends the grant it just opened, so discovery needs no second Home admission.
  expect(brokerOpens).toBe(1);
  } finally {
    await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ happyHomeDir: configuration.happyHomeDir,
      publicReleaseRing: configuration.publicReleaseRing, path, capabilityDigest: published.capabilityDigest });
  }
});

it.each([
  ...(['plain', 'e2ee'] as const).flatMap(mode => [
    { mode, grant: 'Team', agent: 'codex', teamId: 'lending-team', serviceId: 'openai-codex', placement: 'requester' },
    { mode, grant: 'personal', agent: 'claude', teamId: null, serviceId: 'claude-subscription', placement: 'requester' },
  ]),
  { mode: 'e2ee', grant: 'Team', agent: 'codex', teamId: 'lending-team', serviceId: 'openai-codex', placement: 'guest' },
] as const)('refuses the next Send when a $placement $agent Session loses its $grant Direct sign-in ($mode)', async ({ mode, agent, teamId, serviceId, placement }) => {
  const { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } = await import(
    '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn');
  const { createAccountEncryptionCurrentnessRequestFixture } = await import('@/testkit/backends/sessionFixtures');
  const requesterCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.fixture`,
    encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(91) } : null };
  const h = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control, agent, true, undefined, undefined, {
      freshRequesterCustody: true, requesterCredentials,
      readAdditionalHttpResponse: async (url, config) => {
        if (config?.headers?.Authorization !== `Bearer ${requesterCredentials.token}`) return undefined;
        if (url.endsWith('/v1/account/encryption/currentness')) return createAccountEncryptionCurrentnessRequestFixture(requesterCredentials)();
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
        if (mode === 'e2ee' && url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
        return undefined;
      },
    });
  expect(h.requester.bootstrap.accountEncryptionMode).toBe(mode);
  if (placement === 'guest') {
    const { attribution, homeServerIdentityId } = h.requester.bootstrap;
    if (!homeServerIdentityId) throw new Error('The guest retained no Home identity');
    expect(attribution.accountId).not.toBe('custodian');
    h.tracked.scopedSessionRequester = { attribution, homeServerIdentityId, start: {
      v: 1, token: 'signed-full-start', binding: {
        actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
        accountId: attribution.accountId, custodianAccountId: 'custodian', serverIdentityId: homeServerIdentityId,
        machineId: 'machine', installationId: 'installation', requestId: 'guest-start', requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: 'machine' }, sealsRequesterSignIn: true,
      },
    } };
  }
  const resourceId = 'shared-sign-in';
  const service = { pluginId: `happier.agent.${agent}`, localId: serviceId };
  const registry = h.plugin.registry;
  const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
    agentId: agent, contributions: registry.contributes,
    catalogEntry: await registry.acquireAgentCatalogEntry?.(agent) ?? null,
    bindings: { v: 2, bindingsByServiceId: {
      [`${service.pluginId}/${service.localId}`]: {
        source: 'team_resource', resourceId, deliveryMode: 'direct',
        disclosedMember: { service, accountId: 'lent-sign-in' },
      },
    } },
  });
  expect(snapshot?.directMaterialOrigins).toEqual([expect.objectContaining({ resourceId })]);
  if (!snapshot) throw new Error('The launch did not select the Direct sign-in');
  const lease = h.requester.activateSessionPurposeBindings({ sessionId: h.sessionId, ...snapshot,
    directMaterialOrigins: snapshot.directMaterialOrigins?.map(origin => teamId ? { ...origin, teamId } : origin) });
  onTestFinished(() => lease.dispose());

  const available = TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: resourceId, teamId, displayName: null, resourceRevision: 1,
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: true,
    allowedRoutes: ['direct', 'brokered'], directMaterialState: 'current', sessionUsePolicy: 'personal_allowed',
    sourcePresentation: { kind: 'connected_service', service }, connectedServiceSelections: [], providerModels: [],
  });
  const brokerUnavailable = { kind: 'broker_unavailable' as const, reason: 'application_unavailable' as const };
  const limitReached = { kind: 'limit_reached' as const, resetsAtUtc: '2027-01-01T00:00:00Z' };
  let state: 'available' | 'offline' | 'stalled' | 'broker_unavailable' | 'broker_only_offline' | 'broker_only_limit' | 'withdrawn' = 'available';
  const reads: string[] = [];
  let stalledUrl: string | undefined;
  let homeAcceptedSend = false;
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, data, options) => {
    if (new URL(String(url)).pathname !== TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) return post(url, data, options);
    const query = TeamCredentialResourceDiscoverInputV1Schema.parse(data);
    expect(query).toMatchObject({ resourceIds: [resourceId], teamIds: teamId ? [teamId] : [] });
    expect(new URL(String(url)).origin).toBe(new URL(h.requester.bootstrap.serverHttpBaseUrl).origin);
    expect(options?.headers?.Authorization).toBe(`Bearer ${h.requester.bootstrap.credentials.token}`);
    reads.push(state);
    if (state === 'offline') throw new Error('Test Home connection lost');
    if (state === 'stalled' && stalledUrl) {
      return axios.create().post(stalledUrl, data, { ...options, proxy: false });
    }
    const resource = state === 'broker_unavailable' ? { ...available, readiness: brokerUnavailable }
      : state === 'broker_only_offline' || state === 'broker_only_limit'
        ? { ...available, mayReceiveDirect: false, allowedRoutes: ['brokered'],
          readiness: state === 'broker_only_offline' ? brokerUnavailable : limitReached }
        : available;
    return { status: 200, data: { resources: state === 'withdrawn' ? [] : [resource], failures: [], nextCursor: null } };
  });

  const replies: string[] = [];
  async function send(inputId: string) {
    const response = await h.dispatch({ kind: 'turn.admission.authorize', requestId: inputId,
      keepsGitName: true, witness: { turnId: inputId, inputId, userMessageSeq: null, userMessageSeqs: [] } });
    if (response.ok && response.result.kind === 'turn.admission' && response.result.status === 'admitted') replies.push(inputId);
    return response;
  }

  await expect(send('first')).resolves.toMatchObject({ ok: true, result: { status: 'admitted' } });
  state = 'offline';
  await expect(send('offline')).resolves.toMatchObject({ ok: true, result: { status: 'admitted' } });
  state = 'broker_unavailable';
  await expect(send(state)).resolves.toMatchObject({ ok: true, result: { status: 'admitted' } });
  for (const refusal of ['broker_only_offline', 'broker_only_limit', 'withdrawn'] as const) {
    state = refusal;
    await expect(send(refusal)).resolves.toMatchObject({ ok: true, result: { status: 'denied', reason: 'access_removed',
      credentialScope: teamId ? 'team' : 'personal' } });
  }
  expect(replies).toEqual(['first', 'offline', 'broker_unavailable']);
  state = 'available';
  await expect(send('shared-again')).resolves.toMatchObject({ ok: true, result: { status: 'admitted' } });
  expect(reads).toEqual(['available', 'offline', 'broker_unavailable', 'broker_only_offline', 'broker_only_limit', 'withdrawn', 'available']);

  if (mode === 'plain' && teamId) {
    const home = createServer(request => {
      request.resume();
      homeAcceptedSend = true;
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    onTestFinished(async () => {
      home.closeAllConnections();
      await new Promise<void>(resolve => home.close(() => resolve()));
    });
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Home fixture did not listen');
    stalledUrl = `http://127.0.0.1:${address.port}${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`;
    vi.stubEnv('HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS', '1000');
    try {
      state = 'stalled';
      await expect(send(state)).resolves.toMatchObject({ ok: true, result: { status: 'admitted' } });
      expect(homeAcceptedSend).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  }
});

it.each([
  { name: 'a shared editor in a Session using a Direct model', directModel: true, sender: 'shared-editor' },
  { name: 'the owner using their own login alongside a Direct request-auth purpose', directModel: false, sender: 'requester' },
] as const)('Direct sign-in refusal restart authority preserves ordinary delivery for $name', async ({ directModel, sender }) => {
  const { createRequesterHopAccount } = await import('@/testkit/auth/requesterHop');
  const requesterCredentials = createRequesterHopAccount({ accountId: 'requester' }).credentials;
  const h = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control, 'codex', true, undefined, undefined, { freshRequesterCustody: true, requesterCredentials },
  );
  const { attribution: signInAccount, credentials } = h.requester.bootstrap;
  expect(signInAccount.accountId).toBe('requester');
  const teamId = 'lending-team';
  const resourceId = 'shared-sign-in';
  const service = { pluginId: 'happier.voice.openai', localId: 'openai' };
  if (directModel) {
    h.tracked.spawnOptions = { ...h.tracked.spawnOptions!, teamCredentialBindings: [{
      v: 1, slot: { kind: 'provider_model' }, teamId, resourceId, expectedResourceRevision: 1, deliveryMode: 'direct',
    }] };
  } else {
    const { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } = await import(
      '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn');
    const purpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'request-time' };
    const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
      agentId: 'codex',
      bindings: { v: 2, bindingsByServiceId: {
        [service.pluginId + '/' + service.localId]: { source: 'team_resource', resourceId, deliveryMode: 'direct',
          disclosedMember: { service, accountId: 'lent-sign-in' } },
      } },
      contributions: { agentDefinitionsById: new Map([['codex', {
        identity: purpose.consumer,
        richDefinition: { definition: { connectedAccounts: [{
          purpose: purpose.purpose, service, materializationKinds: ['httpHeaders'],
        }] } },
        catalogEntry: { connectedAccountRequestAuthUses: [{
          purpose: purpose.purpose,
          materialization: { kind: 'httpHeaders', origin: 'https://api.openai.com', headerNames: ['authorization'] },
        }] },
      }]]) },
      teamCredentialBindings: [{
        v: 1, slot: { kind: 'connected_service_purpose', purpose }, teamId, resourceId,
        expectedResourceRevision: 1, deliveryMode: 'direct',
      }],
    });
    if (!snapshot) throw new Error('The request-auth declaration was not selected');
    expect(snapshot.fileMaterializationPurposes).toEqual([]);
    expect(snapshot.requestAuthUses).toEqual([expect.objectContaining({ purpose })]);
    expect(snapshot.directMaterialOrigins).toEqual([expect.objectContaining({ resourceId, teamId, purpose })]);
    const lease = h.requester.activateSessionPurposeBindings({ sessionId: h.sessionId, ...snapshot });
    onTestFinished(() => lease.dispose());
  }

  const available = TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: resourceId, teamId, displayName: null, resourceRevision: 1, readiness: { kind: 'available' },
    recoveryAction: null, mayBroker: true, mayReceiveDirect: true, allowedRoutes: ['direct', 'brokered'],
    directMaterialState: 'current', sessionUsePolicy: 'personal_allowed',
    sourcePresentation: { kind: 'connected_service', service }, connectedServiceSelections: [], providerModels: [],
  });
  let resources: readonly typeof available[] = [available];
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, data, options) => {
    if (new URL(String(url)).pathname !== TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) return post(url, data, options);
    expect(TeamCredentialResourceDiscoverInputV1Schema.parse(data)).toMatchObject({ resourceIds: [resourceId], teamIds: [teamId] });
    expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    return { status: 200, data: { resources, failures: [], nextCursor: null } };
  });

  // This fixture represents the runner with the test process's PID.
  const realKill = process.kill.bind(process);
  const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (Math.abs(pid) === process.pid && signal !== 0) throw new Error('A runner restart tried to signal the test process');
    return realKill(pid, signal);
  });
  await writeSessionMarker({
    trackingKey: h.tracked.trackingKey, pid: h.tracked.pid, happySessionId: h.sessionId, startedBy: 'daemon', cwd: h.cwd,
    processStartTimeMs: h.runner.processStartTimeMs, processCommandHash: h.runner.processCommandHash,
  });

  function send(inputId: string, userMessageSeq: number, accountId: string,
    fromPendingInput: true | 'editor' | undefined = accountId === signInAccount.accountId ? true : undefined) {
    const actionRequestAttributionV1 = deriveSessionInputActionRequestAttributionV1({
      requestRef: inputId, persona: { serverId: signInAccount.serverId, sessionId: h.sessionId }, messageRole: 'user', origin: null,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId,
        sessionRelationship: accountId === signInAccount.accountId ? 'owner' : 'sharedEditor' },
    });
    expect(actionRequestAttributionV1?.requester).toMatchObject({ accountId });
    return h.dispatch({ kind: 'turn.admission.authorize', requestId: inputId, keepsGitName: true,
      ...(fromPendingInput ? { fromPendingInput } : {}),
      witness: { turnId: inputId, inputId, userMessageSeq, userMessageSeqs: [userMessageSeq], actionRequestAttributionV1 } });
  }
  const admitted = { ok: true, result: { kind: 'turn.admission', status: 'admitted' } };
  const failedTurnId = 'refused-turn';
  await expect(send(failedTurnId, 1, signInAccount.accountId)).resolves.toMatchObject(admitted);

  async function lifecycle(event: 'task_started' | 'assistant_message_end') {
    const response = await nativeFetch(`http://127.0.0.1:${boundary.port}/connected-service-turn-lifecycle`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-happier-daemon-token': boundary.control!.controlToken },
      body: JSON.stringify({ sessionId: h.sessionId, turnId: failedTurnId, event,
        ...(event === 'assistant_message_end' ? { terminalStatus: 'failed', nativeSignInRefused: true } : {}) }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, result: { status: 'continue',
      turnCustody: { status: 'recorded', activeTurnId: event === 'task_started' ? failedTurnId : null } } });
  }
  await lifecycle('task_started');
  await lifecycle('assistant_message_end');
  const directMaterialPath = teamCredentialDirectMaterialPathV1({ teamId, resourceId });

  await expect(send('next-send', 2, sender)).resolves.toMatchObject(admitted);
  if (directModel) {
    await expect(send('mismatched-owner-proof', 3, sender, true)).resolves.toMatchObject(admitted);
    const withdrawn = { ok: true, result: { kind: 'turn.admission', status: 'denied', reason: 'access_removed', credentialScope: 'team' } };
    resources = [{ ...available, mayReceiveDirect: false, allowedRoutes: ['brokered'] }];
    await expect(send('recipient-grant-withdrawn', 4, sender, 'editor')).resolves.toMatchObject(withdrawn);
    resources = [];
    await expect(send('lender-deleted-share', 5, sender, 'editor')).resolves.toMatchObject(withdrawn);
  }
  expect(kill.mock.calls.filter(([pid, signal]) => Math.abs(pid) === process.pid && signal !== 0)).toEqual([]);
  expect([...vi.mocked(axios.get).mock.calls, ...vi.mocked(axios.post).mock.calls]
    .filter(([url]) => new URL(String(url)).pathname === directMaterialPath)).toEqual([]);
});
