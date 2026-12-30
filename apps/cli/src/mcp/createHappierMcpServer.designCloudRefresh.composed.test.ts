import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { accountSettingsParse, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent, FeaturesResponseSchema, normalizeActionsSettingsV1 } from '@happier-dev/protocol';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, buildAccountDirectoryLinkHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, AccountRefreshCredentialRequestV1Schema } from '@happier-dev/protocol/auth/refreshCredential';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { encodeBase64, decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { normalizePluginAccountCollectionContractsV1, PluginCollectionContractReadResultV1Schema, PluginCollectionGetResultV1Schema } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1, CloudDesignPreviewPublicationUpdateV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { createCliAccountServiceSessionOwner } from '@/auth/accountService/cliAccountServiceSession';
import { decryptWithDataKey, encryptWithDataKey } from '@/api/encryption';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { reloadConfiguration } from '@/configuration';
import { updateSettings, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import '@/daemon/connectedServices/purposeBindings/createRequesterConnectedAccountPurposeBindingRuntime';
import { createRetainedAccountExecutionRuntime } from '@/plugins/runtime/accountExecutionRuntime';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { DESIGN_ACTION_IDS } from '../../../../packages/plugins/design/src/actions/designActionIds';
import { designPreviewSources } from '../../../../packages/plugins/design/src/actions/designPreviewActions';
import { DesignWorkV1Schema, DesignPreviewV1Schema } from '../../../../packages/plugins/design/src/artifacts/designWorkV1';
import { PLUGIN_MANIFEST } from '../../../../packages/plugins/design/src/manifest';
import { createHappierMcpServer } from './createHappierMcpServer';

const tokenFor = (subject: string, expiration?: number) => `e30.${Buffer.from(JSON.stringify({ sub: subject, exp: expiration })).toString('base64url')}.signature`;

it.each([
  { sameService: true, matching: true, transportFailure: null, renewal: 'fresh' },
  { sameService: true, matching: false, transportFailure: null, renewal: 'fresh' },
  { sameService: false, matching: true, transportFailure: null, renewal: 'fresh' },
  { sameService: false, matching: false, transportFailure: null, renewal: 'fresh' },
  { sameService: true, matching: true, transportFailure: 'ECONNREFUSED', renewal: 'fresh' },
  { sameService: true, matching: true, transportFailure: 'ECONNRESET', renewal: 'fresh' },
  { sameService: true, matching: true, transportFailure: 'AbortError', renewal: 'fresh' },
  { sameService: false, matching: true, transportFailure: null, renewal: 'rotated' },
  { sameService: false, matching: true, transportFailure: null, renewal: 'refused' },
] as const)('refreshes the saved Design from an agent Session only with its Directory custody ($sameService, $matching, $transportFailure, $renewal)',
  async ({ sameService, matching, transportFailure, renewal }) => {
  let phase = 'fixture setup';
  onTestFailed(() => { console.info('Design preview Session witness phase:', phase); });
  const projectRoot = join(import.meta.dirname, '../../../../packages/plugins/design');
  // The portable Account artifact resolves the installed package's genuine React peers.
  const happyHomeDir = await mkdtemp(join(projectRoot, '.design-preview-session-'));
  const home = fastify();
  const directory = sameService ? home : fastify();
  const homeId = 'srv_design_session_home';
  const directoryId = sameService ? homeId : 'srv_design_session_directory';
  const requester = 'preview-requester';
  const installed = 'machine-owner';
  const issuerSubject = sameService ? requester : 'directory-requester';
  const custodyAccount = matching ? issuerSubject : installed;
  const sessionId = 'design-session';
  const workId = 'c54af5cc-c4a9-4b1f-ad8f-190a49d1f6c4';
  const artifactId = 'c4b673f2-de6d-4c8b-82b3-f6c64a01b23e';
  const shareId = 'captured-share';
  const requesterCredentials: StoredCredentials = { token: tokenFor(requester), credentialProvenance: 'stored_session', encryption: null };
  const installedCredentials: StoredCredentials = { token: tokenFor(installed), credentialProvenance: 'stored_session', encryption: null };
  const freshExpiration = Math.floor(Date.now() / 1000) + 3600;
  const directoryToken = tokenFor(custodyAccount, renewal === 'fresh' ? freshExpiration : 1);
  const refreshCredential = 'fixture-directory-refresh';
  const rotated = { token: tokenFor(custodyAccount, freshExpiration), refreshCredential: 'fixture-directory-rotated' };
  const contentRoot = nacl.randomBytes(32);
  const contentPrivateKey = nacl.box.keyPair().secretKey;
  const dataKey = nacl.randomBytes(32);
  const actionId = formatQualifiedPluginActionId({ pluginId: PLUGIN_MANIFEST.id, localId: DESIGN_ACTION_IDS.previewPublish });
  const settings = { actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
    [actionId]: ['agent'], 'artifact.update': ['plugin'], 'artifact.public_link.update': ['plugin'],
  } }) };
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID']);
  env.patch({ HAPPIER_HOME_DIR: happyHomeDir, HAPPIER_ACTIVE_SERVER_ID: homeId });
  reloadConfiguration();
  onTestFinished(async () => {
    env.restore();
    reloadConfiguration();
    resetActiveAccountSettingsSnapshotForTests();
    if (directory !== home) await directory.close();
    await home.close();
    await rm(happyHomeDir, { recursive: true, force: true });
  });

  // Home and Directory are HTTP boundaries. The Session tool, Account plugin
  // compiler, fixed host, Artifact crypto and credential custody run as shipped.
  const features = registerAccountHomeHttp(home, { accountId: requester, serverId: homeId, settings });
  home.get('/v1/features', async () => features);
  home.get('/v1/features/authenticated', async () => features);
  home.get('/v1/kv/:key', async (request, reply) => {
    expect(request.headers.authorization).toBe(`Bearer ${requesterCredentials.token}`);
    return reply.code(404).send({ error: 'not_found' });
  });
  const release = await registerAuthoredAccountActionRelease(home, requester, { primary: {
    manifest: PLUGIN_MANIFEST, projectRoot, entryPath: join(projectRoot, 'src/manifest.ts'),
    artifactId: 'account-runtime', activateExport: 'activateAccount', manifestExport: null,
  } });
  const contract = normalizePluginAccountCollectionContractsV1({ pluginId: release.pluginId,
    contributions: release.manifest.contributes.accountCollections }).find(row => row.collectionId === designPreviewSources.id);
  if (!contract) throw new Error('Missing bundled Design preview-sources contract');
  home.get(`/v1/account/plugin-storage/${encodeURIComponent(release.pluginId)}`, async request => {
    expect(request.headers.authorization).toBe(`Bearer ${requesterCredentials.token}`);
    return { status: 'absent' };
  });
  let homeUrl: string;
  let directoryUrl: string;
  const destination = () => ({ endpoint: directoryUrl, serverIdentityId: directoryId, accountId: issuerSubject });
  const linkReads: string[] = [];
  home.get(buildAccountDirectoryLinkHttpPathV1(directoryId), async request => {
    expect(request.headers.authorization).toBe(`Bearer ${requesterCredentials.token}`);
    linkReads.push(request.url);
    return { v: 1, issuerSubjectId: issuerSubject };
  });
  home.post('/v1/plugins/data/contract', async () => PluginCollectionContractReadResultV1Schema.parse({ access: 'writable', contract }));
  home.post('/v1/plugins/data/get', async request => {
    expect(request.headers.authorization).toBe(`Bearer ${requesterCredentials.token}`);
    const source = encodePluginCollectionLogicalValueV1({ writePolicy: null, contract,
      isValidLogicalValue: compilePluginJsonSchema(contract.schema), value: { id: artifactId, workArtifactId: workId, cloudDestination: destination() },
      encryptionMode: 'plain', material: null, randomBytes: nacl.randomBytes });
    if (source.status !== 'encoded') throw new Error('Unable to encode saved preview association');
    expect(request.body).toMatchObject({ collectionId: contract.collectionId, rowId: source.rowId });
    return PluginCollectionGetResultV1Schema.parse({ row: { rowId: source.rowId, revision: 1,
      content: source.content, projection: source.projection }, absenceEpoch: 0 });
  });
  const oldHeader = { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: 'Previous preview', unsplashPhotoDelivery: 'embedded' };
  const work = DesignWorkV1Schema.parse({ v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
    nodes: { frame: { kind: 'frame', title: 'Latest saved frame', children: [] } },
    frames: { frame: { frameId: 'frame', frameRevision: 4, layerTree: { roots: [], nodes: {} }, stylesheet: '', styles: {} } },
    viewports: [], themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: {} }], assets: [],
  });
  const oldBody = JSON.stringify(DesignPreviewV1Schema.parse({ ...work, nodes: { frame: { ...work.nodes.frame, title: 'Previous frame' } } }));
  release.artifacts.seed(artifactId, encodePlainArtifactStoredContent(oldHeader), encodePlainArtifactStoredContent({ body: oldBody }));
  release.artifacts.seed(workId, encodePlainArtifactStoredContent({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Latest preview' }),
    encodePlainArtifactStoredContent({ body: JSON.stringify(work) }));
  const publication = {
    publicShare: { id: shareId, subject: { kind: 'artifact', id: artifactId }, keyDerivation: 'fragment_v1',
      expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 2 },
    viewerOrigin: 'https://viewer.test', headerVersion: 6, bodyVersion: 8,
    header: encodeBase64(encryptWithDataKey(oldHeader, dataKey)), body: encodeBase64(encryptWithDataKey({ body: oldBody }, dataKey)),
    dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'artifact', dataKey,
      recipientPublicKey: await deriveAccountXWingDraft11PublicKey(contentRoot), randomBytes: nacl.randomBytes, kem: await loadXWingDraft11() })),
    sealedDiscussionKey: null, discussionDataEncryptionKey: null,
  };
  const directoryReads: string[] = [];
  const writes: Array<ReturnType<typeof CloudDesignPreviewPublicationUpdateV1Schema.parse>> = [];
  let renewalRequests = 0;
  directory.post(ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, async (request, reply) => {
    renewalRequests += 1;
    const parsed = AccountRefreshCredentialRequestV1Schema.safeParse(request.body);
    expect(parsed.data?.refreshCredential === refreshCredential).toBe(true);
    expect(release.artifacts.read(artifactId)).toMatchObject({ headerVersion: 2, bodyVersion: 2 });
    return renewal === 'refused' ? reply.code(401).send({ error: 'invalid_refresh_credential' }) : rotated;
  });
  let otherServiceRenewals = 0;
  if (!sameService) {
    home.post(ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, async (_request, reply) => {
      otherServiceRenewals += 1;
      return reply.code(401).send({ error: 'invalid_refresh_credential' });
    });
  }
  const publicationToken = renewal === 'rotated' ? rotated.token : directoryToken;
  directory.get(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, async (request, reply) => {
    directoryReads.push(request.url);
    if (renewal === 'refused' || request.headers.authorization !== `Bearer ${publicationToken}`) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    return { v: 1, accountId: custodyAccount, encryptionMode: 'e2ee', displayName: null, avatar: null,
      linkedAuthenticationMethods: [], recoveryKey: 'key_only' };
  });
  const publicationPath = `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${artifactId}`;
  directory.get(publicationPath, async request => {
    expect(request.headers.authorization === `Bearer ${publicationToken}`).toBe(true);
    expect(request.url).toBe(`${publicationPath}?includeBody=true`);
    directoryReads.push(request.url);
    return publication;
  });
  directory.patch(`${publicationPath}/${shareId}`, async request => {
    expect(request.headers.authorization === `Bearer ${publicationToken}`).toBe(true);
    writes.push(CloudDesignPreviewPublicationUpdateV1Schema.parse(request.body));
    return { ...publication, headerVersion: 7, bodyVersion: 9 };
  });
  homeUrl = await home.listen({ host: '127.0.0.1', port: 0 });
  directoryUrl = sameService ? homeUrl : await directory.listen({ host: '127.0.0.1', port: 0 });
  await updateSettings(value => ({ ...value, activeServerId: homeId, servers: { [homeId]: { id: homeId,
    name: 'Session fixture Home', serverUrl: homeUrl, webappUrl: homeUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
    homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId,
      canonicalServerUrl: homeUrl, revision: 1, endpoints: [{ kind: 'https', url: homeUrl }] },
  } } }));
  await writeStoredCredentialsForServerId(homeId, installedCredentials);
  const serviceSession = createCliAccountServiceSessionOwner({ happyHomeDir });
  const advertisedMethods = { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null };
  const selection = await serviceSession.selectService({ endpoint: directoryUrl, canonicalServerUrl: directoryUrl, serverIdentityId: directoryId,
    advertisedMethods });
  await serviceSession.replaceCredential({ service: selection, credential: { token: directoryToken, refreshCredential,
    accountContentPrivateKey: contentPrivateKey, accountContentRoot: contentRoot } });
  // Each CLI home saves one service, so keep the second service in a separate fixture home.
  const otherHomeDir = !sameService ? await mkdtemp(join(happyHomeDir, 'other-service-')) : null;
  const otherCredential = { token: tokenFor(installed, 1), refreshCredential: 'fixture-other-service-refresh' };
  const otherSession = otherHomeDir ? createCliAccountServiceSessionOwner({ happyHomeDir: otherHomeDir }) : null;
  const otherSelection = await otherSession?.selectService({ endpoint: homeUrl, canonicalServerUrl: homeUrl, serverIdentityId: homeId,
    advertisedMethods });
  if (otherSelection) await otherSession?.replaceCredential({ service: otherSelection, credential: otherCredential });

  const abort = new AbortController();
  // The Session process publishes the requester's settings before activating
  // its Account Actions. The installed credential above belongs to the Machine.
  await runWithServerHttpBaseUrl(homeUrl, () => bootstrapAccountSettingsContext({
    credentials: requesterCredentials, refresh: 'force', allowCacheFallback: false,
    honorAccountSettingsModeEnv: false, signal: abort.signal,
  }));
  const retained = createRetainedAccountExecutionRuntime(() => ({ happyHomeDir, accountExecution: {
    credentials: requesterCredentials, serverUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, isCurrent: () => !abort.signal.aborted,
  } }));
  onTestFinished(async () => { abort.abort(); await retained.dispose(); });
  phase = 'Account runtime initialization';
  const accountRuntime = await runWithServerHttpBaseUrl(homeUrl, () => retained.read());
  const attribution = ActionRequestAttributionV1Schema.parse({ requestRef: 'design-input',
    requester: { serverId: homeId, accountId: requester }, persona: { serverId: homeId, sessionId }, origin: null });
  const client = Object.assign(createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata(), overrides: {
    getServerBinding: () => ({ serverId: homeId, serverUrl: homeUrl }),
    getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
      features: FeaturesResponseSchema.parse(features) }),
  } }), { getActiveTurnAdmissionWitness: () => ({ turnId: 'design-turn', inputId: 'design-input', userMessageSeq: 1,
    userMessageSeqs: [1], signal: abort.signal, actionRequestAttributionV1: attribution, agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
  }) });
  const runtime = createHappierMcpServer(client, { credentials: requesterCredentials, accountSettings: accountSettingsParse(settings),
    toolExecutionSignal: abort.signal, pluginRuntimeRegistryLease: { registry: accountRuntime.registry, source: 'ephemeral',
      durableRevision: -1, release: async () => {}, accountRuntime: retained },
  });
  onTestFinished(() => runtime.mcp.close());
  phase = 'Session Action execution';
  if (transportFailure) {
    // All reads cross real HTTP. Only the Cloud PATCH's network outcome comes from this transport boundary.
    const realFetch = globalThis.fetch.bind(globalThis);
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (resource, init) => {
      if (init?.method !== 'PATCH' || String(resource) !== `${directoryUrl}${publicationPath}/${shareId}`) {
        return await realFetch(resource, init);
      }
      if (transportFailure === 'AbortError') throw new DOMException('Cloud request aborted in flight', 'AbortError');
      throw new TypeError('fetch failed', { cause: Object.assign(new Error(transportFailure), { code: transportFailure }) });
    });
    onTestFinished(() => fetchBoundary.mockRestore());
  }
  const result = await runWithServerHttpBaseUrl(homeUrl, () => runtime.executeTool({ toolName: 'action_execute', args: {
    actionId, input: { existingPreviewRef: { serverId: homeId, artifactId }, cloudDestination: destination(), cloudShareId: shareId },
  } }));
  const saved = release.artifacts.read(artifactId);
  expect(saved, JSON.stringify(result)).toMatchObject({ ownerAccountId: requester, headerVersion: 2, bodyVersion: 2 });
  const body = decodePlainArtifactStoredContent(saved!.body) as { body: string };
  expect(DesignPreviewV1Schema.parse(JSON.parse(body.body)).nodes.frame?.title).toBe('Latest saved frame');
  expect(linkReads).toHaveLength(sameService ? 0 : 1);
  expect(otherServiceRenewals).toBe(0);
  if (otherHomeDir && otherSelection) {
    const untouched = await createCliAccountServiceSessionOwner({ happyHomeDir: otherHomeDir }).readCredential(otherSelection);
    expect(untouched?.token === otherCredential.token && untouched.refreshCredential === otherCredential.refreshCredential).toBe(true);
  }
  const persisted = await createCliAccountServiceSessionOwner({ happyHomeDir }).readCredential(selection);
  if (renewal === 'refused') {
    expect(result).toMatchObject({ ok: false, errorCode: 'cloud_link_sign_in_required', effectAttempted: true,
      details: { details: { home: { ref: { serverId: homeId, artifactId }, revision: { headerVersion: 2, bodyVersion: 2 } } } } });
    expect(renewalRequests).toBe(1);
    expect(directoryReads).toEqual([]);
    expect(writes).toEqual([]);
    expect(persisted === null).toBe(true);
    return;
  }
  if (renewal === 'fresh') {
    expect(renewalRequests).toBe(0);
    expect(persisted?.token === directoryToken && persisted.refreshCredential === refreshCredential).toBe(true);
  }
  if (!matching) {
    expect(result).toMatchObject({ ok: false, errorCode: 'directory_identity_not_linked' });
    expect(directoryReads).toEqual([]);
    expect(writes).toEqual([]);
    return;
  }
  if (transportFailure) {
    expect(result).toMatchObject({ ok: false, effectAttempted: true,
      errorCode: transportFailure === 'ECONNREFUSED' ? 'cloud_link_destination_unreachable' : 'cloud_link_destination_outcome_unknown' });
    expect(writes).toEqual([]);
    return;
  }
  expect(result, JSON.stringify({
    code: 'errorCode' in result ? result.errorCode : undefined,
    directoryReads,
    writes: writes.length,
    renewalRequests,
  })).toMatchObject({ ok: true, result: { publishedVersion: { kind: 'cloud', bodyVersion: 9 } } });
  if (renewal === 'rotated') {
    expect(renewalRequests).toBe(1);
    expect(persisted?.token === rotated.token && persisted.refreshCredential === rotated.refreshCredential).toBe(true);
  }
  expect(writes).toHaveLength(1);
  const update = writes[0]!;
  expect(update).toMatchObject({ header: { expectedVersion: 6 }, body: { expectedVersion: 8 } });
  expect(decryptWithDataKey(decodeBase64(update.header!.content), dataKey)).toMatchObject({ title: 'Latest preview' });
  expect(decryptWithDataKey(decodeBase64(update.body!.content), dataKey)).toEqual(body);
}, 120_000);
