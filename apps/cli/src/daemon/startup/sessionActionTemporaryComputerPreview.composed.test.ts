import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';

import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1 as actionId } from '@happier-dev/protocol/actions/sessionCapabilitiesActionIdsV1';
import { EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1 } from '@happier-dev/protocol/ephemeralRunner/runnerMcpMaterial';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, sealMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { createPromptBundleInLibrary } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { createDeploymentSocketHome } from '../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { accessKeysRoutes } from '../../../../server/sources/app/api/routes/accessKeys/accessKeysRoutes';
import { sessionRoutes } from '../../../../server/sources/app/api/routes/session/sessionRoutes';
import { registerAutomationActionIndexRoutes } from '../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { auth } from '../../../../server/sources/app/auth/auth';
import { db } from '../../../../server/sources/storage/db';
import { resolveMachineAccess } from '../../../../server/sources/app/machines/machineAccess';
import { inTx } from '../../../../server/sources/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '../../../../server/sources/testkit/machineAccessGrant.testkit';

import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { publishServerHttpRuntimeOrigin, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration, reloadConfiguration } from '@/configuration';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readStoredCredentialsForServerId, updateSettings, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionStoredContentCodec';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createDaemonSessionAccountActionExecutor } from '../agentRuntime/createDaemonSessionAccountActionExecutor';
import { bindRequesterSessionRuntimeMachineAdmissionCurrentness, prepareRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { readInstallationIdentityIfExistsSync } from '../identity/store';
import { createDaemonSessionAccountActionAuthorizationPreparer, readDaemonSessionAccountCatalogOperation } from './createDaemonSessionAccountActionAuthorizationPreparer';

async function seedCatalogs(home: Awaited<ReturnType<typeof createDeploymentSocketHome>>, credentials: StoredCredentials, label: string) {
  const headers = { Authorization: `Bearer ${credentials.token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
  const mcp = `mcp-${label}`;
  const accountStorage = await resolveCliAccountContentStorageContext({ credentials, serverBaseUrl: home.baseUrl });
  const writePolicy = accountStorage.admittedWritePolicy;
  const settings = prepareAccountSettingsV2Content({ credentials, writePolicy, raw: {},
    envelopeKind: accountStorage.mode === 'plain' ? 'plain' : 'encrypted' });
  await axios.post(`${home.baseUrl}/v2/account/settings`, { expectedVersion: 0, content: settings }, { headers });
  const result = await axios.post(`${home.baseUrl}${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, {
    expectedRevision: 'absent', sourceSettingsVersion: 1, referencedSavedSecretIds: [], savedSecretRevisions: [],
    content: sealMcpServerCatalogContentV1({ ...accountStorage, writePolicy, catalog: {
      v: 1, servers: [{ id: mcp, name: mcp, transport: 'http',
        remote: { url: 'https://example.test/mcp', headers: {} }, env: {}, createdAt: 1, updatedAt: 1 }], bindings: [],
    } }),
  }, { headers });
  expect(result.data.status).toBe('updated');
  const { artifactId } = await createPromptBundleInLibrary({
    store: createCliApprovalsArtifactStore({ credentials, serverId: configuration.activeServerId,
      serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl }).promptLibraryStore,
    request: { title: label, bundleSchemaId: 'skills.skill_md_v1', entries: [{ path: 'SKILL.md', contentKind: 'utf8',
      contentBase64: Buffer.from(`---\nname: ${label}\n---\nAccount-scoped instructions.`).toString('base64') }] },
  });
  return { mcp, skill: artifactId };
}

it.each([
  { kind: 'ordinary', encryptionMode: 'plain' },
  { kind: 'ordinary', encryptionMode: 'e2ee' },
  { kind: 'requester', encryptionMode: 'plain' },
] as const)('previews Temporary Computer catalogs using the admitted $kind $encryptionMode Session Account', async ({ kind, encryptionMode }) => {
  const reads: string[] = [];
  const mintStatuses: number[] = [];
  const home = await createDeploymentSocketHome({ encryptionMode, enrollPqAccount: encryptionMode === 'e2ee',
    prepareMachineContent: (key, metadata) => createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: key,
      encryptionVariant: 'dataKey' }).encodeStored(metadata),
    configureApp: async app => {
      accessKeysRoutes(app);
      sessionRoutes(app);
      registerAutomationActionIndexRoutes(app);
      app.addHook('onResponse', async (request, response) => {
        if (request.method === 'POST' && request.url === bindExternalActionExecutionAuthorizationHttpPathV1(actionId)) {
          mintStatuses.push(response.statusCode);
        }
      });
      app.addHook('onRequest', async request => {
        const { pathname, searchParams } = new URL(request.url, 'http://home.test');
        // Session Action admission can read its own consent Artifact on this same transport.
        const consentRead = pathname === '/v1/artifacts' && searchParams.has('approvalSessionIds')
          && searchParams.get('kinds') === JSON.stringify([SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1]);
        if (request.method === 'GET' && !consentRead && (pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1
          || pathname.startsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1) || pathname.startsWith('/v1/artifacts'))) reads.push(pathname);
      });
    },
  });
  const cleanups: (() => unknown | Promise<unknown>)[] = [() => home.close()];
  onTestFinished(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });
  vi.stubEnv('HAPPIER_SERVER_URL', home.baseUrl);
  vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', 'portable-capability-preview');
  vi.stubEnv('HAPPIER_HOME_DIR', join(home.baseDir, 'cli'));
  reloadConfiguration();
  cleanups.push(() => { vi.unstubAllEnvs(); reloadConfiguration(); });
  cleanups.push(publishServerHttpRuntimeOrigin(home.baseUrl, 'https'));
  const serverId = configuration.activeServerId;
  await updateSettings(settings => ({ ...settings, machineId: home.machineId, servers: { ...settings.servers, [serverId]: {
    id: serverId, name: 'Temporary Computer preview', serverUrl: home.baseUrl, webappUrl: home.baseUrl,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
    homeConnectionDescriptor: { v: 1, homeServerIdentityId: home.serverId,
      canonicalServerUrl: home.baseUrl, revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] },
  } } }));
  await mkdir(dirname(configuration.installationIdentityFile), { recursive: true });
  await writeFile(configuration.installationIdentityFile, JSON.stringify({ version: 1, installationId: home.installationId,
    createdAt: 1, publicKey: Buffer.from(home.keys.ed25519PublicKey).toString('base64url'),
    privateKey: Buffer.from(home.keys.secretKey).toString('base64url') }), { mode: 0o600 });
  const installed: StoredCredentials = home.encryption
    ? { token: home.daemonToken, encryption: home.encryption, credentialProvenance: 'stored_session' }
    : { token: home.daemonToken, encryption: null, credentialProvenance: 'stored_session' };
  await writeStoredCredentialsForServerId(serverId, installed);
  const localSignIn = await readStoredCredentialsForServerId(serverId);
  if (!localSignIn) throw new Error('Missing fixture terminal sign-in');

  // Storage seeds the already registered Machine. The Session preparer still mints at the real Home.
  await db.machine.update({ where: { id: home.machineId }, data: { operationProtocolCapabilities: {
    externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
  }, operationProtocolCapabilitiesRevision: 1 } });
  const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
  const guestToken = await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
  const guestCredentials = { token: guestToken, encryption: null, credentialProvenance: 'stored_session' } as const;
  if (kind === 'requester') {
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
      actorAccountId: home.accountId, machineId: home.machineId, principal: { kind: 'account', accountId: guest.id }, level: 'view',
    }))).toMatchObject({ kind: 'saved' });
  }
  const hostItems = await seedCatalogs(home, { ...localSignIn, token: home.token }, 'host-skill');
  const guestItems = await seedCatalogs(home, guestCredentials, 'guest-skill');
  const accountId = kind === 'requester' ? guest.id : home.accountId;
  let credentials = kind === 'requester' ? guestCredentials : localSignIn;
  const metadata = { machineId: home.machineId, path: home.baseDir, permissionMode: 'default' };
  const sessionContent = (() => {
    if (encryptionMode === 'plain') return { metadata: JSON.stringify(metadata), dataEncryptionKey: null };
    if (credentials.encryption?.type !== 'dataKey') throw new Error('Missing fixture Account encryption material');
    const encryptionKey = randomBytes(32);
    return {
      metadata: encryptSessionPayload({ ctx: { encryptionKey, encryptionVariant: 'dataKey' }, payload: metadata }),
      dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
        dataKey: encryptionKey, recipientPublicKey: credentials.encryption.publicKey, randomBytes }),
    };
  })();
  const { id: sessionId } = await db.session.create({ data: {
    tag: randomUUID(), active: true, accountId, encryptionMode, metadata: sessionContent.metadata,
  } });
  if (sessionContent.dataEncryptionKey) {
    await db.sessionDataKeyEnvelope.create({ data: { sessionId, recipientAccountId: accountId,
      encryptedDataKey: sessionContent.dataEncryptionKey } });
  }
  const features = await fetchServerFeaturesSnapshot({ serverUrl: home.baseUrl, token: home.daemonToken });

  let requesterRuntime: Parameters<typeof createDaemonSessionAccountActionAuthorizationPreparer>[0]['requesterRuntime'] = null;
  if (kind === 'requester') {
    const prepared = await prepareRequesterSessionBootstrap({
      ownRequestEvidence: { kind: 'admitted' },
      credentials, attribution: { serverId, accountId, machineId: home.machineId, installationId: home.installationId },
      homeServerIdentityId: home.serverId, preparedSessionId: sessionId, boundSessionId: sessionId,
      boundary: { serverId, serverHttpBaseUrl: home.baseUrl, happyHomeDir: configuration.happyHomeDir },
      verifyMachineAdmissionCurrent: async () => (await resolveMachineAccess({
        actorAccountId: accountId, machineId: home.machineId,
      }))?.accessState === 'ready',
      machineAdmission: { actorAccountId: accountId, custodianAccountId: home.accountId, machineId: home.machineId,
        installationId: home.installationId, role: 'use', encryptionMode: 'plain' },
    });
    if (!prepared) throw new Error('Missing real requester bootstrap');
    cleanups.push(() => prepared.cleanupOnFailure());
    const bootstrap = prepared.admitted;
    bindRequesterSessionRuntimeMachineAdmissionCurrentness({ bootstrap, boundary: {
      machineId: home.machineId, daemonToken: home.daemonToken, readInstallation: readInstallationIdentityIfExistsSync,
      isHomeCurrent: () => configuration.activeServerId === serverId, getObservedServerIdentityId: () => home.serverId,
    } });
    if (!await bootstrap.bindExistingSession(sessionId)) throw new Error('Missing retained requester Session custody');
    credentials = bootstrap.credentials;
    requesterRuntime = {
      bootstrap, isCurrent: bootstrap.isCurrent,
      // No managed-machine Action is executed by this fixture.
      readAccountSettingsSnapshot: () => { throw new Error('Unexpected managed-machine Settings read'); },
    };
  } else {
    await db.accessKey.create({ data: { accountId, sessionId, machineId: home.machineId, data: encryptionMode === 'plain' ? 'plain-fixture' : Buffer.from(sessionContent.dataEncryptionKey!).toString('base64') } });
  }
  const publisher = createSessionSocketTransport({ token: credentials.token, serverUrl: home.baseUrl, machineId: home.machineId, sessionId });
  cleanups.push(() => publisher.transport.disconnect({ intentional: true }));
  await publisher.transport.connect();
  const claimed = await publisher.socket.timeout(10_000).emitWithAck(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, {
    sessionId, mutationId: randomUUID(), snapshot: { state: 'idle', activeCount: 0 },
  });
  expect(claimed).toMatchObject({ status: expect.stringMatching(/^(applied|unchanged)$/) });
  const authorizationParams: Parameters<typeof createDaemonSessionAccountActionAuthorizationPreparer>[0] = {
    credentials, requesterRuntime, serverId, serverHttpBaseUrl: home.baseUrl,
    machineId: home.machineId, externalActionAccountId: home.accountId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }),
    resolveServerFeaturesSnapshot: () => features, isSessionCallerCurrent: async () => true,
    isRuntimeCurrent: () => true, readTrackedSessionAttribution: () => undefined,
  };
  const prepare = createDaemonSessionAccountActionAuthorizationPreparer(authorizationParams);
  const hostExecutor = createCliActionExecutorFromCredentials({ credentials: localSignIn, machineId: home.machineId,
    serverId, serverApiUrl: home.baseUrl, serverIdentityId: home.serverId });
  let admitted: RpcActionExecutorContext | undefined;
  const execute = createDaemonSessionAccountActionExecutor({
    token: credentials.token, credentials, serverId, serverHttpBaseUrl: home.baseUrl, machineId: home.machineId,
    readAccountEncryptionMode: async () => encryptionMode,
    prepareSessionAccountCatalog: admission => readDaemonSessionAccountCatalogOperation(authorizationParams, admission),
    anotherAccountSession: kind === 'requester', resolveServerFeaturesSnapshot: () => features, prepareExternalActionAuthorization: prepare,
    createExecutor: () => ({ ...hostExecutor, execute: (id, input, context) => {
      admitted = context;
      return hostExecutor.execute(id, input, context);
    } }),
  });
  const mine = kind === 'requester' ? guestItems : hostItems;
  const other = kind === 'requester' ? hostItems : guestItems;
  const input = {
    machineId: EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1, agentId: 'codex',
    capabilitySelection: { mcp: { forceIncludeServerIds: [mine.mcp, other.mcp] },
      skills: { forceIncludeSkillIds: [mine.skill, other.skill] } },
  };
  const witness = projectAgentRuntimeDaemonServiceTurnWitnessV1({
    turnId: randomUUID(), inputId: randomUUID(), userMessageSeq: 1, userMessageSeqs: [1],
    callerPermissionMode: 'default', agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
  });
  reads.length = 0;
  const preview = (machineId: string = input.machineId) => runWithServerHttpBaseUrl(home.baseUrl, () => execute({
    kind: 'action.execute', actionId, input: { ...input, machineId }, requestId: randomUUID(), surface: 'agent', witness,
  }, { sessionId, isCurrent: async () => true }));
  const result = await preview();
  expect(result, JSON.stringify({ result, mintStatuses })).toMatchObject({ ok: true, result: { ok: true, machinePlatform: null, mcp: { detected: [],
    items: [{ id: mine.mcp, selected: true }] }, skills: {
      items: expect.arrayContaining([expect.objectContaining({ id: mine.skill, selected: true })]),
    } } });
  if (!result.ok || !admitted) throw new Error('Missing admitted Session preview');
  expect(mintStatuses).toEqual([]);
  expect(result.result).toMatchObject({ skills: { items: expect.not.arrayContaining([expect.objectContaining({ id: other.skill })]) } });
  expect(reads).toEqual(expect.arrayContaining([MCP_SERVER_CATALOG_ROWS_ROUTE_V1, PROMPT_LIBRARY_ROWS_ROUTE_V1, '/v1/artifacts']));
  if (encryptionMode === 'e2ee') {
    // The following Action borrows the same retained Account custody after the
    // first invocation releases its copy.
    expect(await preview()).toEqual(result);
  }
  const contextWithoutCustody = { ...admitted };
  delete contextWithoutCustody.readSessionAccountCatalog;
  reads.length = 0;
  const withoutCustody = await runWithServerHttpBaseUrl(home.baseUrl, () => hostExecutor.execute(actionId, input, contextWithoutCustody));
  expect(withoutCustody).toMatchObject({ ok: false, errorCode: 'requester_account_context_unavailable' });
  expect(reads).toEqual([]);
  if (kind === 'requester') {
    const selected = await preview(home.machineId);
    expect(selected).toMatchObject({ ok: false, errorCode: 'target_unavailable', failureCause: { errorCode: 'custodian_only' } });
    expect(mintStatuses).toEqual([409]);
    expect(reads).toEqual([]);
  }
}, 120_000);
