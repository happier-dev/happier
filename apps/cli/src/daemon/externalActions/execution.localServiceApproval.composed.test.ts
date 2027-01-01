import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { createDaemonRuntimeActionExecutor } from '@/daemon/runtimeActionExecutor';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomBytes } from 'node:crypto';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createProjectServiceDeclarationTargetIdV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { deriveWorkspaceSyncRelationshipId, projectWorkspaceSyncAdmissionInputV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { buildWorkspaceExecutionConfigRowIdV1, WORKSPACE_EXECUTION_CONFIG_ROUTE_V1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListRequestV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PROJECT_TRUST_ROUTE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { addProjectExecutionSettingsV1, prepareStartProjectV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { createDefaultWorkspaceExecutionSettingsV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import { sealMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { sealAdmittedMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { sealWorkspaceExecutionConfigContentV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { writeSessionMarker } from '@/daemon/sessionRegistry';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeSchema, projectExternalActionApprovalDecisionAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { ApiClient } from '@/api/api';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { updateSettings } from '@/persistence';
import { configuration, reloadConfiguration } from '@/configuration';
import { releaseUnretainedRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createArtifactOwnerRecipientFixture, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { executeExternalAction } from './executeExternalAction';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { resolveExternalActionRootInvocationAuthority, verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { logger } from '@/ui/logger';
import { readRequesterActionChoices, rememberRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The listener and authenticated Home HTTP/socket transports are boundaries.
// Agent dispatch, requester recovery, executor and Service receiver stay real.
vi.mock('@/daemon/controlServer', async importOriginal => ({ ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));

it.each(['declared Service', 'owner with portable Home Start approval', 'guest declared Service', 'encrypted guest declared Service', 'encrypted guest selects a Project after start', 'encrypted guest requests an unshared checkout after Project selection', 'encrypted guest with portable Home Start approval', 'encrypted guest without placement', 'encrypted guest asks for another Project', 'incomplete native declaration'] as const)('handles Session Agent Start for %s', async scenario => {
  expect(getActionSpec('localServices.launcher.start').surfaces.agent).toBe(true);
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null;
    resetServerFeaturesClientForTests(); withdrawActiveProjectAccountRowsSnapshot(); });
  const homeId = 'srv_service_agent';
  const portableGuestStart = scenario === 'encrypted guest with portable Home Start approval';
  const portableHomeStart = portableGuestStart || scenario === 'owner with portable Home Start approval';
  const guestSecret = new Uint8Array(32).fill(11);
  const guestRecipient = portableGuestStart ? await createArtifactOwnerRecipientFixture({
    homeId, accountId: 'requester', accountSecret: guestSecret,
  }) : undefined;
  const credentials = { ...(guestRecipient ? {
    // The guest's App gives the Session its public recipient for Ask, without the guest Account key.
    accountXWingPublicKey: decodeBase64(guestRecipient.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url'),
  } : {}), token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null,
    credentialProvenance: 'stored_session' as const };
  const encryptedGuest = scenario.startsWith('encrypted guest');
  const missingPlacement = scenario === 'encrypted guest without placement';
  const lateWrongProject = scenario === 'encrypted guest requests an unshared checkout after Project selection';
  const otherProject = scenario === 'encrypted guest asks for another Project' || lateWrongProject;
  const guest = scenario === 'guest declared Service' || encryptedGuest;
  const accountMode = encryptedGuest ? 'e2ee' as const : 'plain' as const;
  const custodianAccountId = guest ? 'custodian' : 'requester';
  const role = 'manage' as const;
  const guestAccountMaterial = { type: 'legacy' as const, secret: guestSecret };
  const personCredentials = { ...credentials, encryption: portableGuestStart ? guestAccountMaterial : null, token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature` };
  const readPersonCurrentness = createAccountEncryptionCurrentnessRequestFixture(personCredentials);
  const custodianCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: custodianAccountId, tokenEpoch: 0,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null,
    credentialProvenance: 'stored_session' as const };
  const ownerSecret = new Uint8Array(32).fill(12);
  const installedCredentials = encryptedGuest ? { ...custodianCredentials,
    encryption: { type: 'legacy' as const, secret: ownerSecret },
  } : custodianCredentials;
  const lateProject = scenario === 'encrypted guest selects a Project after start' || lateWrongProject;
  const directStart = scenario === 'encrypted guest declared Service' || lateProject;
  // The guest App shared the person's Action choices when it started the Session.
  if (encryptedGuest) {
    const defaults = { v: 1 as const, actions: {} };
    rememberRequesterActionChoices('requester', { settingsVersion: (readRequesterActionChoices('requester')?.settingsVersion ?? 0) + 1, settings:
      setActionApprovalOverride({ settings: defaults, actionId: 'localServices.launcher.start', surface: 'agent', approvalRequired: portableGuestStart }) });
  }
  const installedServerId = 'session-home';
  let runtimeActionExecute: ReturnType<ApiClient['createBrowserRuntimeActionExecutor']>;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    serverId: installedServerId, ordinaryAccountSession: !guest, freshRequesterCustody: guest,
    credentials: installedCredentials, externalActionAccountId: custodianAccountId,
    accountActionCredentials: encryptedGuest ? installedCredentials : credentials, requesterCredentials: credentials,
    homeServerIdentityId: homeId, machineAccess: { custodianAccountId, role, ...(encryptedGuest ? { admitted: true } : {}) },
    ...(encryptedGuest ? { readAdditionalHttpResponse: async (url, request) => {
      const bearer = request?.headers?.Authorization;
      const isRequester = bearer === `Bearer ${credentials.token}`;
      const isGuestPerson = portableGuestStart && bearer === `Bearer ${personCredentials.token}`;
      const isCustodian = bearer === `Bearer ${installedCredentials.token}`;
      const path = new URL(url).pathname;
      if (isRequester && path === '/v2/account/settings') throw new Error('Guest Account Settings are withheld');
      if (!isRequester && !isGuestPerson && !isCustodian) return undefined;
      if (isGuestPerson && path === '/v2/account/settings') return { status: 200, data: { version: 1,
        content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
          material: guestAccountMaterial, payload: {}, randomBytes,
        }) },
      } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: accountMode, updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') {
        if (isGuestPerson) {
          const { data } = await readPersonCurrentness();
          return { status: 200, data: { ...data, version: 1, updatedAt: 1, settingsVersion: 1 } };
        }
        return { status: 200, data: { mode: accountMode, version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
    } } : {}),
    runtimeActionExecute: request => runtimeActionExecute(request),
    machineRpcMethods: [RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START],
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {
      browser: { enabled: true, viewTargets: { enabled: true } },
      localServices: { enabled: true, inventory: { enabled: true }, managed: { enabled: true },
        actions: { enabled: true }, launcher: { enabled: true } },
    }, capabilities: {} }) }),
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
  });
  runtimeActionExecute = (await ApiClient.create(installedCredentials)).createBrowserRuntimeActionExecutor(createDaemonRuntimeActionExecutor);
  if (encryptedGuest) expect(h.f.bootstrap).toMatchObject({
    attribution: { accountId: 'requester' }, credentials: { encryption: null }, settingsWithheld: true,
  });
  const serverId = h.f.bootstrap.attribution.serverId;
  const rootPath = join(h.f.directory, 'accepted-project');
  await writeFile(join(rootPath, '.happier', 'project.json'), JSON.stringify({ version: 1, services: { checked: {
    source: { kind: 'command', command: `${JSON.stringify(process.execPath)} -e \"setInterval(() => {}, 1000)\"` },
  } } }));
  const projectServices = h.plugin.registry.projectManagedServices;
  const existingInstances = new Set(projectServices.listProjectServices().map(service => service.instanceId));
  const instances = () => projectServices.listProjectServices().filter(service =>
    service.kind === 'workspace' && !existingInstances.has(service.instanceId));
  onTestFinished(async () => { await Promise.all(instances().map(service => service.stop())); });
  const authority = { happyHomeDir: h.f.directory, publicReleaseRing: configuration.publicReleaseRing };
  const bridge = await publishAgentRuntimeDaemonServiceAuthority({ ...authority,
    path: await createAgentRuntimeDaemonServiceAuthorityPath(authority), sessionId: h.sessionId,
    runner: h.runner, retainedAgent: h.retainedAgent, httpPort: 43129, capability: 'a'.repeat(43) });
  h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = bridge.path;
  h.tracked.agentRuntimeDaemonServiceCapabilityHash = bridge.capabilityDigest;
  await seedTestServerProfile({ id: serverId, homeId, serverUrl: 'https://session-home.test' });
  await updateSettings(settings => ({ ...settings, activeServerId: serverId }));
  await updateMachineRegistration(registration => ({
    ...registration,
    machineId: 'machine',
    accountId: custodianAccountId,
    ...(encryptedGuest ? { confirmedByServer: true } : {}),
  }), installedServerId);
  reloadConfiguration();
  const placement = { ...createDefaultWorkspaceExecutionSettingsV1(), services: {
    checked: { runsOn: { kind: 'primary' as const }, unavailable: 'fail' as const },
  } };
  const otherRoot = join(h.f.directory, 'another-project');
  const guestFolder = { serverId, id: 'workspace', machineId: 'machine', rootPath, projectKey: 'project', createdAtMs: 1 };
  const otherFolder = { ...guestFolder, id: 'another-workspace', projectKey: 'another-project', rootPath: otherRoot };
  const installationMlDsa65PublicKey = readInstallationMlDsa65PublicKey(h.f.installation);
  const keptStart = encryptedGuest ? await (async () => {
    const { installationId } = h.f.installation;
    const installationXWingPk = await readInstallationXWingPublicKey(h.f.installation);
    const dataKey = randomBytes(32);
    const machineEnvelope = await sealAdmittedMachineInstallationDataKeyEnvelopeV1({ dataKey, randomBytes,
      installation: { homeId, accountId: custodianAccountId, machineId: 'machine', installationId,
        installationMlDsa65Pk: installationMlDsa65PublicKey, installationXWingPk },
      scope: { purpose: 'session', sessionId: h.sessionId } });
    if (!machineEnvelope) throw new Error('The guest device could not seal the Session key');
    const start = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-spawn', binding: {
      actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'e2ee',
      accountId: 'requester', custodianAccountId, serverIdentityId: homeId, machineId: 'machine', installationId,
      requestId: 'guest-spawn', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      restrictedSessionSpawnCodec: true,
    } });
    const scopedSessionRequester = {
      start, ...(lateProject ? {} : { startValues: { project: true as const } }),
      attribution: { ...h.f.bootstrap.attribution, serverId: homeId },
      homeServerIdentityId: homeId, sessionKeyDigest: digestScopedSessionKey(h.sessionId, dataKey),
    };
    await writeSessionMarker({ trackingKey: h.tracked.trackingKey, pid: h.runner.pid, processStartTimeMs: h.runner.processStartTimeMs,
      happySessionId: h.sessionId, respawn: { version: 1, directory: lateProject ? otherRoot : rootPath }, scopedSessionRequester });
    const device = await prepareStartProjectV1({ rows: { workspaceRefs: [guestFolder, otherFolder] }, directory: rootPath,
      machineId: 'machine', readArtifact: async () => null, readSavedSecrets: async () => new Map() });
    const rows = await addProjectExecutionSettingsV1({ actionId: 'localServices.launcher.start', input: {} },
      device.project.rows, async () => missingPlacement ? { status: 'unavailable' } : { status: 'ready', settings: placement });
    const sessionCipher = createSessionDataKeyCipher(dataKey);
    const grant = await sealMachineSessionSecretGrantV1({ issuer: { homeId, accountId: 'requester' }, sessionCipher,
      subject: { v: 1, kind: 'session', sessionId: h.sessionId, machineId: 'machine', installationId, credential: {
        kind: 'startProject', ...(lateProject ? { workspaceRef: { kind: 'workspace-ref', serverId, id: guestFolder.id } } : {}),
      } },
      installationXWingPublicKey: decodeBase64(installationXWingPk, 'base64url'), randomBytes,
      content: { kind: 'startProject', project: { rows } } });
    return { grant, machineEnvelope: encodeBase64(machineEnvelope) };
  })() : undefined;
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('Missing installed external Action owner');
  Reflect.set(h.machine, 'socket', createApiSessionSocketStub({ connected: true }));
  h.machine.setRPCHandlers({ spawnSession: async () => { throw new Error('Service Start must not launch a Session'); },
    stopSession: async () => true, requestShutdown() {} }, { externalActionIngressOwner: owner,
    actionsSettingsProvider: h.actionsSettingsProvider,
    requesterSessionRuntime: { serverId, resolve: h.resolveRequesterRuntime, release: releaseUnretainedRequesterSessionRuntimeContext },
    requesterBootstrapBoundary: { serverId, serverHttpBaseUrl: 'https://session-home.test', happyHomeDir: h.f.directory,
      getObservedServerIdentityId: async () => homeId,
      readInstallation: async () => ({ machineId: 'machine', identity: h.f.installation }),
      spawnLifecycleHandler: async () => { throw new Error('Service Start must not launch a Session'); } },
  });
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Service receiver');
  const homeWrite = vi.mocked(axios.post).getMockImplementation();
  const homeRead = vi.mocked(axios.get).getMockImplementation();
  if (!homeWrite || !homeRead) throw new Error('Missing Home transport boundary');
  let roots = 0;
  const mintFailures: string[] = [];
  const transportFailures: string[] = [];
  const grantReads: string[] = [];
  const rowResponses: unknown[] = [];
  let guestWorkspaceConfigRead = false;
  const privateProjectReads: string[] = [];
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const input = args[0];
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === '/v1/features/authenticated' || url.pathname === '/v1/features') return Response.json(
      FeaturesResponseSchema.parse({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } }));
    try { return await homeFetch(...args); }
    catch (error) { transportFailures.push(String(error)); throw error; }
  });
  const receiverResults: unknown[] = [];
  const phases: unknown[] = [];
  vi.spyOn(logger, 'debug').mockImplementation((...args) => {
    if ((args[0] === '[ActionApproval] origin phase' || args[0] === '[ProjectService] launch phase')
      && args[1] && typeof args[1] === 'object') phases.push(args[1]);
  });
  let artifact: { id: string } & Record<string, unknown> | undefined;
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const url = new URL(String(args[0]));
    const path = url.pathname;
    if (guestRecipient && path + url.search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1
      && (args[1]?.headers?.Authorization === `Bearer ${credentials.token}` || args[1]?.headers?.Authorization === `Bearer ${personCredentials.token}`)) {
      return { status: 200, data: { ...createAccountEncryptionCurrentnessFixture({ mode: accountMode }), ...guestRecipient } };
    }
    if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url.href, artifact ? [artifact] : []) };
    if (path.startsWith('/v1/artifacts/')) return artifact && path === '/v1/artifacts/' + artifact.id
      ? { status: 200, data: artifact } : { status: 404, data: { error: 'not_found' } };
    if (path === '/v1/machines') {
      const response = await homeRead('https://session-home.test/v1/machines/machine', args[1]);
      return { status: 200, data: [{ ...response.data.machine, active: true,
        installationMlDsa65PublicKey }] };
    }
    if (keptStart && path === `/v2/sessions/${h.sessionId}`
      && args[1]?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'home-signed-spawn') {
      grantReads.push('session detail');
      return { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'e2ee', dataEncryptionKey: null, share: null }),
        accessKey: { machineEnvelope: keptStart.machineEnvelope }, restrictedRuntimeAdmission: { v: 1 } } };
    }
    let response;
    try { response = await homeRead(...args); }
    catch (error) { transportFailures.push(String(error)); throw error; }
    if (path === `/v2/sessions/${h.sessionId}`) return { ...response, data: { ...response.data,
      session: { ...response.data.session, metadata: JSON.stringify({ ...JSON.parse(response.data.session.metadata), permissionMode: 'default' }) } } };
    if (new URL(String(args[0])).pathname === '/v1/machines/machine') return { ...response, data: {
      ...response.data, machine: { ...response.data.machine, kind: 'persistent', active: true, revokedAt: null,
        replacedByMachineId: null, installationMlDsa65PublicKey } } };
    return response;
  });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === '/v1/artifacts/read') return artifactReadResponse(args[1], id => artifact?.id === id ? artifact : null);
    if (keptStart && path === `/v1/sessions/${h.sessionId}/machine-secret-grants`) {
      grantReads.push('sealed grant');
      expect(args[2]?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('home-signed-spawn');
      expect(args[1]).toMatchObject({ operation: 'read', sessionId: h.sessionId, machineId: 'machine', installationId: h.f.installation.installationId });
      return { status: 200, data: { ok: true, grants: [keptStart.grant] } };
    }
    const fromGuestPerson = portableGuestStart && args[2]?.headers?.Authorization === `Bearer ${personCredentials.token}`;
    if (fromGuestPerson && path === `${PROJECT_TRUST_ROUTE_V1}/list`) return { status: 200, data: { rows: [] } };
    if (fromGuestPerson && path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
      expect(ProjectAccountRowListRequestV1Schema.parse(args[1]).kinds).toContain('workspace-ref');
      const key = { kind: 'workspace-ref', serverId, id: guestFolder.id } as const;
      const cipher = createProjectAccountRowCipherV1({ mode: 'e2ee', material: guestAccountMaterial,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), randomBytes });
      return { status: 200, data: { status: 'listed', coverage: 'complete',
        rows: [{ key, revision: 1, content: cipher.seal({ key, value: guestFolder }) }] } };
    }
    if (keptStart && path.includes('/project-rows/')) privateProjectReads.push(path);
    if (path === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`) {
      if (fromGuestPerson) return { status: 200, data: { status: 'present', revision: 1,
        content: sealWorkspaceExecutionConfigContentV1({
          mode: 'e2ee', material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(guestSecret) },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes,
          rowId: buildWorkspaceExecutionConfigRowIdV1({ serverId, refId: guestFolder.id }), value: placement,
        }) } };
      if (keptStart) {
        privateProjectReads.push(path);
        expect(args[2]?.headers?.Authorization).toBe(`Bearer ${installedCredentials.token}`);
        return { status: 200, data: { status: 'present', revision: 1, content: sealWorkspaceExecutionConfigContentV1({
          mode: 'e2ee', material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(ownerSecret) },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes,
          rowId: buildWorkspaceExecutionConfigRowIdV1({ serverId, refId: guestFolder.id }),
          value: { ...placement, services: { checked: { runsOn: { kind: 'machine', machineId: 'owner-saved-computer' }, unavailable: 'fail' } } },
        }) } };
      }
      if (guest) guestWorkspaceConfigRead = args[2]?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'project-agent-root';
      return { status: 200, data: { status: 'absent' } };
    }
    if (path === `/v2/sessions/${h.sessionId}/pending`) return { status: 200, data: { didWrite: true,
      message: { localId: args[1] && typeof args[1] === 'object' ? Reflect.get(args[1], 'localId') : undefined } } };
    if (path.startsWith(`/v2/sessions/${h.sessionId}/pending/`) && path.endsWith('/delivery/block'))
      return { status: 200, data: { ok: true } };
    if (path === '/v1/artifacts' || artifact && path === '/v1/artifacts/' + artifact.id) {
      const mutation = readCarrierMutation(args[1]);
      const id = mutation.id ?? artifact?.id;
      if (typeof id !== 'string') throw new Error('Artifact write has no id');
      const version = Number(artifact?.bodyVersion ?? 0) + 1;
      artifact = { ...artifact, ...mutation, id, ownerAccountId: 'requester', access: 'owner', publicAudience: 'none',
        encryptionMode: accountMode, headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      return { status: 200, data: { id: artifact.id, success: true, headerVersion: version, bodyVersion: version } };
    }
    if (path.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
    if (path === '/v1/actions/approval.request.decide') {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
      const authorization = request.executionAuthorization;
      const result = await executeExternalAction({ ...owner, actionId: 'approval.request.decide',
        envelope: request.envelope, executionAuthorization: authorization,
        principal: { accountId: 'requester', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 0 } },
        currentMachineId: 'machine', currentAccountId: custodianAccountId, currentInstallationId: h.f.installation.installationId,
        verifyExecutionAuthorization: async () => true, signal: h.signal });
      receiverResults.push(result);
      if (result.kind !== 'response') throw new Error('Installed approval ingress refused');
      return { status: 200, data: result.response };
    }
    if (path !== '/v1/actions/localServices.launcher.start/execution-authorization'
      && path !== '/v1/actions/approval.request.decide/execution-authorization') {
      try { const response = await homeWrite(...args);
        if (path.includes('/project-rows/')) rowResponses.push({ path, body: args[1], status: response.status, data: response.data,
          originalAccount: args[2]?.headers?.Authorization === `Bearer ${credentials.token}` });
        return response; }
      catch (error) { transportFailures.push(String(error)); throw error; }
    }
    try {
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
    const actionId = path.includes('/approval.request.decide/') ? 'approval.request.decide' : 'localServices.launcher.start';
    if (actionId === 'localServices.launcher.start') {
    if (!request.sessionActionOrigin || !request.sessionActionSource || !request.installationProof) throw new Error('Missing Agent Session root proof');
    expect(request.sessionActionOrigin.caller).toMatchObject({ kind: 'session', sessionId: h.sessionId });
    expect(verifyMachineInstallationProof({ publicKey: readInstallationMlDsa65PublicKey(h.f.installation), proof: request.installationProof,
      payload: { version: 1, accountId: 'requester', ...request.sessionActionSource,
        externalActionOrigin: { homeId, actionId: 'localServices.launcher.start', requestId: request.envelope.requestId!,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope), origin: request.sessionActionOrigin } } })).toBe(true);
    roots++;
    }
    const sync = request.envelope.v === 1 ? projectWorkspaceSyncAdmissionInputV1(actionId, request.envelope.input)
      : request.envelope.workspaceSyncAdmission;
    const installationRecipient = portableGuestStart && actionId === 'approval.request.decide' ? await (async () => {
      const { installationId } = h.f.installation;
      const installationXWingPublicKey = await readInstallationXWingPublicKey(h.f.installation);
      return { installationId, installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(h.f.installation), installationXWingPublicKey };
    })() : undefined;
    return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'project-agent-root',
      ...(installationRecipient ? { installationRecipient } : {}), binding: {
      accountId: 'requester', custodianAccountId, serverIdentityId: homeId,
      authentication: { kind: actionId === 'localServices.launcher.start' ? 'terminal' : 'account', tokenEpoch: 0 }, accountEncryptionMode: accountMode,
      machineId: 'machine', installationId: h.f.installation.installationId, admittedMachineRole: role,
      actionId, requestId: request.envelope.requestId, target: request.envelope.target,
      ...(request.envelope.idempotencyKey ? { idempotencyKey: request.envelope.idempotencyKey } : {}),
      ...(sync ? { workspaceSyncAdmission: { relationshipId: sync.relationshipId ?? deriveWorkspaceSyncRelationshipId(request.envelope.requestId!),
        sourceWorkspaceRefId: sync.sourceWorkspaceRefId, source: { actorAccountId: 'requester', custodianAccountId,
          machineId: sync.sourceMachineId, installationId: h.f.installation.installationId, role, encryptionMode: accountMode } } } : {}),
      ...(actionId === 'approval.request.decide' ? { approvalDecisionAdmission: request.envelope.v === 1 ? projectExternalActionApprovalDecisionAdmissionV1(request.envelope.input) : request.envelope.approvalDecisionAdmission } : {}),
      ...(request.envelope.v === 2 && request.envelope.machineRuntimeDemand ? { machineRuntimeDemand: request.envelope.machineRuntimeDemand } : {}),
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
      ...(request.sessionActionOrigin ? { sessionActionOrigin: request.sessionActionOrigin } : {}),
      ...(request.sessionActionSource ? { sessionActionSource: request.sessionActionSource } : {}),
    } }) };
    } catch (error) { mintFailures.push(error instanceof Error ? error.message : String(error)); throw error; }
  });
  const observeSocket = (socket: Socket) => socket.on(SOCKET_RPC_EVENTS.CALL,
    async (packet: SocketRpcRequestPayload, acknowledge: (result: unknown) => void) => {
      try {
        const execution = packet.externalActionExecution;
        const result = await manager.handleRequest({ method: packet.method, params: packet.params,
          requestId: packet.requestId, callerAuthority: execution
            ? resolveExternalActionRootInvocationAuthority(execution.authorization) : 'present_user',
          ...(execution ? { callerInputAuthorization: execution.authorization } : {}),
          ...(execution?.authorization.binding.sessionActionOrigin
            ? { sessionActionOrigin: execution.authorization.binding.sessionActionOrigin } : {}),
          ...(packet.originalActionEnvelope ? { originalActionEnvelope: ExternalActionRequestEnvelopeSchema.parse(packet.originalActionEnvelope) } : {}),
          machineAdmission: { actorAccountId: 'requester', custodianAccountId, machineId: 'machine',
            installationId: h.f.installation.installationId, role, encryptionMode: accountMode } });
        receiverResults.push({ method: packet.method, result });
        acknowledge({ ok: true, result });
      } catch (error) { acknowledge({ ok: false, error: error instanceof Error ? error.message : String(error) }); }
    });
  for (const socket of h.f.channel.server.sockets.sockets.values()) observeSocket(socket);
  h.f.channel.server.on('connection', observeSocket);
  expect(await resolveSessionTransportContext({ credentials, idOrPrefix: h.sessionId, reason: 'session-action' })).toMatchObject({ ok: true });
  const result = await h.dispatch({ kind: 'action.execute', surface: 'agent', actionId: 'localServices.launcher.start',
    requestId: h.operationBase().requestId,
    input: scenario === 'incomplete native declaration' ? {
      machineId: 'machine', targetId: 'QA-AGENT-TURNS-1107-svc', sessionId: h.sessionId,
      declaration: { workspaceRefId: '/tmp/QA-AGENT-TURNS-1107-svc', selection: { kind: 'native',
        source: { kind: 'native', tool: 'package_script', file: 'index.html', target: 'python3 -m http.server 42512 --bind 127.0.0.1' } } },
    } : { machineId: 'machine', sessionId: h.sessionId,
      targetId: createProjectServiceDeclarationTargetIdV1(otherProject ? otherFolder : guestFolder, { kind: 'manifest', name: 'checked' }),
      workspace: { serverId: portableHomeStart ? homeId : serverId, workspaceId: otherProject ? otherFolder.id : guestFolder.id, machineId: 'machine', rootPath: otherProject ? otherRoot : rootPath },
      declaration: { workspaceRefId: otherProject ? otherFolder.id : guestFolder.id, selection: { kind: 'manifest', name: 'checked' } } },
    witness: { turnId: 'project-turn', inputId: 'project-input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
      agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default' } });
  if (scenario === 'incomplete native declaration') {
    expect(result, JSON.stringify({ result, roots, mintFailures })).toMatchObject({ ok: true,
      result: { kind: 'action.execution', outcome: { ok: false, errorCode: 'launcher_start_declaration_unavailable' } } });
    expect(artifact).toBeUndefined();
    expect(instances()).toHaveLength(0);
    expect(roots).toBe(1);
    return;
  }
  if (missingPlacement || otherProject) {
    expect(result, JSON.stringify({ result, roots, mintFailures, phases, grantReads })).toMatchObject({ ok: true,
      result: { kind: 'action.execution', outcome: missingPlacement
        ? { ok: false, errorCode: 'project_service_placement_unavailable', error: 'Happier couldn’t read where this Project’s services run.' }
        : { ok: true, result: { status: 'denied', reasonCode: lateWrongProject ? 'project_workspace_unavailable' : 'wrong_workspace' } } } });
    expect(grantReads).toEqual(['sealed grant', 'session detail']);
    expect(privateProjectReads).toEqual([]);
    expect(artifact).toBeUndefined();
    expect(instances()).toHaveLength(0);
    return;
  }
  if (directStart) {
    expect(result, JSON.stringify({ result, roots, mintFailures, phases, grantReads, receiverResults })).toMatchObject({ ok: true,
      result: { kind: 'action.execution', outcome: { ok: true, result: { status: 'succeeded' } } } });
    expect(grantReads).toEqual(['sealed grant', 'session detail']);
    expect(privateProjectReads).toEqual([]);
    expect(artifact).toBeUndefined();
  } else {
    expect(result, JSON.stringify({ result, roots, mintFailures, phases, grantReads })).toMatchObject({ ok: true,
      result: { kind: 'action.execution', outcome: { ok: true, result: { kind: 'approval_request_created' } } } });
    expect(instances()).toHaveLength(0);
    if (!artifact || typeof artifact.id !== 'string') throw new Error('Agent request did not create a review card');
    const store = createCliApprovalsArtifactStore({ credentials: portableGuestStart ? personCredentials : credentials,
      serverIdentityId: homeId, serverHttpBaseUrl: 'https://session-home.test' });
    const approval = ApprovalRequestV2Schema.parse(await store.approvalsGet({ artifactId: artifact.id }));
    expect(approval).toMatchObject({ status: 'open' });
    if (!approval.executionOriginV1?.externalActionExecutionAuthorization || !approval.executionOriginV1.target) throw new Error('Missing retained root');
    if (guest) {
      expect(approval.executionOriginV1.externalActionExecutionAuthorization.binding).toMatchObject({
        accountId: 'requester', custodianAccountId, sessionActionOrigin: { caller: { kind: 'session', sessionId: h.sessionId } },
      });
      if (!portableGuestStart) {
        expect(guestWorkspaceConfigRead).toBe(true);
        return;
      }
      expect(grantReads).toEqual(['sealed grant', 'session detail']);
      expect(privateProjectReads).toEqual([]);
    }
    if (portableHomeStart) {
      expect(approval).toMatchObject({
        actionArgs: { workspace: { serverId: homeId, workspaceId: guestFolder.id } },
        preview: { serviceStartReview: { target: { serverId: homeId, workspaceId: guestFolder.id, machineId: 'machine', rootPath } } },
      });
    }
    expect(await verifyExternalActionExecutionAuthorizationCurrent({ authorization: approval.executionOriginV1.externalActionExecutionAuthorization,
      effectActionId: 'localServices.launcher.start', target: approval.executionOriginV1.target, privateKey: h.f.installation.privateKey,
      installationId: h.f.installation.installationId, serverHttpBaseUrl: 'https://session-home.test' })).toBe(true);
    const decided = await createCliActionExecutorFromCredentials({ credentials: personCredentials, serverId,
      serverApiUrl: 'https://session-home.test', machineId: 'machine', externalActionClient: true,
      readCredentials: async () => personCredentials,
    }).execute('approval.request.decide', { artifactId: artifact.id, decision: 'approve', serverIdentityId: homeId },
      { surface: 'cli', authority: 'present_user' });
    expect(decided, JSON.stringify({ decided, receiverResults, roots, mintFailures, transportFailures, phases })).toMatchObject({ ok: true });
    expect(ApprovalRequestV2Schema.parse(await store.approvalsGet({ artifactId: artifact.id })),
      JSON.stringify({ decided, receiverResults, roots, mintFailures, transportFailures, phases, rowResponses })).toMatchObject({ execution: { ok: true } });
  }
  expect(instances()).toHaveLength(1);
  const service = instances()[0];
  expect(service.isServing()).toBe(true);
  const ownedRoot = h.plugin.registry.projectManagedServices.readProcessRoots().find(root =>
    root.owner.kind === 'service' && root.owner.serviceId === service.instanceId);
  if (!ownedRoot) throw new Error('Native Service did not publish its owned process');
  expect(process.kill(ownedRoot.pid, 0)).toBe(true);
  expect(roots).toBe(1);
  const stopped = await service.stop();
  expect(stopped).toMatchObject({ status: 'stopped' });
  expect(() => process.kill(ownedRoot.pid, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }));
  console.info('Session Agent Service native lifecycle', { pid: ownedRoot.pid, cleanup: stopped.status });
});
