import axios, { type AxiosResponse } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { shareArtifactWithV1 } from '@happier-dev/protocol/actions/executor/artifactShares';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { encodeArtifactRevisionDetailsFrameV1, readArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { ArtifactAccessRecipientCensusResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 } from '@happier-dev/protocol/prompts/library/artifactFolderActionIdsV1';
import { buildItemSharesKvKeyV1, emptyItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';

import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { admitAgentStartV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { resolveWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey, getRandomBytes } from '@/api/encryption';
import * as resourceKeys from '@/api/encryption/resourceDataKey';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { INBOX_NOTICE_DISMISS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createCliInboxReadAction } from '@/session/actions/inboxActions';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { openResourceDataKeyEnvelope } from '@/api/encryption/resourceDataKey';
import { editItemShares } from '@/api/client/readShareRecord';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createWorkflowDefinitionActions } from '@/session/actions/workflowDefinitions';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createProductionWorkflowRunCoordinator } from '@/daemon/workflows/production';
import { createDeploymentArtifactForHost } from '@/deployments/createArtifactForHost';
import { createEnvironmentDatabaseReaderAdmission, openEnvironmentArtifactWithCustodianFallback } from '@/deployments/openEnvironmentArtifactForHost';
import { createAccountArtifactStore } from './accountArtifactStore';
import { createArtifactOwnerRecipientFixture, createEnrolledArtifactReader, createKeepingArtifactHome } from './accountArtifactStore.testkit';

const carol = { kind: 'account' as const, accountId: 'carol' };
const homeId = 'srv_artifact_item_shares';
const savedBy = { kind: 'person' as const, accountId: 'owner' };
const agentAuthor = { kind: 'agent' as const, accountId: 'owner', sessionId: 'owner-session' };
const header = { kind: 'prompt_doc.v2', title: 'Plan' };
const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`,
  encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(41) } };

/** HTTP is the boundary: the store, its codecs and the owner's encrypted record stay real. */
async function fixture() {
  const [carol, dave] = await Promise.all([createEnrolledArtifactReader(homeId, 'carol', new Uint8Array(32).fill(91)),
    createEnrolledArtifactReader(homeId, 'dave', new Uint8Array(32).fill(92))]);
  const home = createKeepingArtifactHome('owner', { carol, dave });
  const currentness = await createAccountSealCurrentnessFixture(credentials, homeId);
  vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
    if (pathname === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...home.rows.values()]) };
    return home.handle('GET', pathname, undefined, config);
  });
  vi.spyOn(axios, 'put').mockImplementation(async (url: string, body: unknown, config) => home.handle('PUT', new URL(url).pathname, body, config));
  vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown, config) => home.handle('POST', new URL(url).pathname, body, config));
  const storeOf = (signedIn: typeof credentials) => createAccountArtifactStore({ credentials: signedIn, serverIdentityId: homeId, getAccountEncryptionMode: async () => 'e2ee' });
  const store = storeOf(credentials);
  const dataKey = async (artifactId: string) => {
    const dataEncryptionKey = String(home.rows.get(artifactId)!.dataEncryptionKey);
    const key = await openResourceDataKeyEnvelope({ credentials, dataEncryptionKey, purpose: ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1, artifactId })
      ?? await openResourceDataKeyEnvelope({ credentials, dataEncryptionKey, purpose: 'artifact' });
    if (!key) throw new Error('Expected the stored Artifact key');
    return key;
  };
  /** Shares the folder with carol, whose record holds these items. */
  const folderShare = (items: readonly string[]) => store.executeSharedFolderAction(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setGrant,
    { folderId: 'retained', principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' }, { keyholder: true,
      shares: { ...emptyItemSharesV1('artifact'), items: items.map(id => ({ id, folderId: 'retained', audience: { accountIds: [], teamIds: [], groupIds: [] } })) } });
  /** Every way a key goes out on this device. */
  const deliver = {
    background: async (id: string): Promise<unknown> => store.prepareRecipients([id]),
    open: async (id: string): Promise<unknown> => store.read(id),
    share: async (id: string): Promise<unknown> => store.accessGrants.set({ artifactId: id, principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' }),
    folder: async (id: string): Promise<unknown> => folderShare([id]),
  };
  return { home, store, carol, dave, storeOf, dataKey, folderShare, deliver,
    create: async (title: string, team = false, author: typeof savedBy | typeof agentAuthor = savedBy) =>
      (await store.create({ header: { ...header, title }, body: title, savedBy: author,
      ...(team ? { owner: { kind: 'team' as const, teamId: 'team-1' } } : {}) })).artifactId,
    /** What the stored header holds for somebody with the item's key. */
    sealed: async (id: string) => decryptWithDataKey(decodeBase64(String(home.rows.get(id)!.header)), await dataKey(id)) as Record<string, unknown>,
    record: (change: Parameters<typeof editItemShares>[2]) => editItemShares({ credentials, serverBaseUrl: resolveServerHttpBaseUrl() }, 'artifact', change),
    holders: (id: string) => [...home.envelopes.keys()].filter(key => key.startsWith(`${id}:`)).map(key => key.slice(id.length + 1)) };
}

describe('Artifacts and the owner\'s own record of whom they shared with', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }))); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('reopens a Document and a public-recipient notice on the same page before and after dismissal', async () => {
    const f = await fixture();
    const opens = vi.spyOn(resourceKeys, 'openResourceDataKey');
    const recipientReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) =>
      new URL(String(url)).pathname === '/v1/account/encryption/currentness').length;
    const beforeNotice = recipientReads();
    const notice = await f.store.writeNotice({ accountId: 'owner', source: { kind: 'plugin',
      pluginId: 'happier.triage', itemId: 'review-to-dismiss' }, type: 'update',
      title: 'Review', body: 'Notice body', resolved: false });
    expect(recipientReads() - beforeNotice).toBe(1);
    expect(opens.mock.calls.length).toBe(0);
    // The Home projects the indexed Notice kind from the writer's encoded kind.
    const noticeRow = f.home.rows.get(notice.artifactId);
    if (!noticeRow) throw new Error('Missing stored Notice');
    noticeRow.kindHint = decodeArtifactKindV1(noticeRow.kind).kindHint;
    const beforeDocument = recipientReads();
    const document = await f.store.create({ header, body: 'Document body' });
    expect(recipientReads() - beforeDocument).toBe(1);
    expect(opens.mock.calls.length).toBe(0);
    const envelope = (id: string) => String(f.home.rows.get(id)?.dataEncryptionKey);
    const documentKey = envelope(document.artifactId);
    const noticeKey = envelope(notice.artifactId);
    expect(readEncryptedDataKeyEnvelopeV1Base64Tag(documentKey)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    expect(readEncryptedDataKeyEnvelopeV1Base64Tag(noticeKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
    const assertPage = async (status: 'open' | 'dismissed') => {
      opens.mockClear();
      const before = recipientReads();
      const page = await f.storeOf(credentials).list({ ownerAccountId: 'owner', includeBody: true });
      expect(page.items).toHaveLength(2);
      expect(page.items.find(row => row.artifactId === document.artifactId)).toMatchObject({ header, body: 'Document body' });
      expect(page.items.find(row => row.artifactId === notice.artifactId)?.header).toMatchObject({ status });
      expect(recipientReads() - before).toBe(0);
      expect([documentKey, noticeKey].map(key => opens.mock.calls.filter(([call]) => call.dataEncryptionKey === key).length))
        .toEqual([1, 1]);
      expect(opens).toHaveBeenCalledTimes(2);
    };
    await assertPage('open');
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      appShellAction: createCliInboxReadAction({ store: f.store, accountId: 'owner', serverId: homeId }) });
    expect(await executor.execute(INBOX_NOTICE_DISMISS_ACTION_ID_V1, {
      artifactId: notice.artifactId, operation: 'dismiss', expectedRevision: notice.revision,
    }, { surface: 'cli', authority: 'account_automation', serverId: homeId,
      runtimeAccountId: 'owner', expectedAccountId: 'owner' }))
      .toMatchObject({ ok: true, result: { status: 'dismissed' } });
    expect(envelope(notice.artifactId) === noticeKey).toBe(true);
    await assertPage('dismissed');
    expect((await f.store.read(document.artifactId))?.authoredBy).toBe('account');
    expect((await f.store.read(notice.artifactId))?.authoredBy).toBeUndefined();
  });

  it('says inside every header it writes which item it belongs to, and never shows that to a reader', async () => {
    const f = await fixture();
    const id = await f.create('Plan');
    expect(await f.sealed(id)).toMatchObject({ title: 'Plan', sealedFor: { artifactId: id, ownerAccountId: 'owner' } });
    const read = (await f.store.read(id))!;
    expect(read.header).not.toHaveProperty('sealedFor');
    expect(await f.store.update({ artifactId: id, expectedRevision: read.revision, header: { ...read.header, title: 'Next' }, body: 'Next', savedBy })).toMatchObject({ ok: true });
    expect(await f.sealed(id)).toMatchObject({ title: 'Next', sealedFor: { artifactId: id } });
    expect(await f.store.revisions.restore({ artifactId: id, bodyVersion: 1, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, savedBy })).toMatchObject({ ok: true });
    expect(await f.sealed(id)).toMatchObject({ sealedFor: { artifactId: id } });
  });

  it('opens and saves a header an earlier version wrote without the field', async () => {
    const f = await fixture();
    const id = await f.create('Plan');
    f.home.rows.set(id, { ...f.home.rows.get(id)!, header: encodeBase64(encryptWithDataKey(header, await f.dataKey(id))) });
    const read = (await f.store.read(id))!;
    expect(read).toMatchObject({ header, body: 'Plan' });
    expect(await f.store.update({ artifactId: id, expectedRevision: read.revision, header, body: 'Next', savedBy })).toMatchObject({ ok: true });
    expect(await f.sealed(id)).toMatchObject({ sealedFor: { artifactId: id } });
  });

  it('refuses an own item served with the key and header of another item', async () => {
    const f = await fixture();
    const id = await f.create('Plan'), other = await f.create('Other');
    f.home.rows.set(id, { ...f.home.rows.get(other)!, id });
    await expect(f.store.read(id)).rejects.toMatchObject({ code: 'saved_content_authorship_required' });
    expect(await f.store.read(other)).toMatchObject({ body: 'Other' });
  });

  it('delivers later only to people in the record, with one record read for the whole pass', async () => {
    const f = await fixture();
    const ids = [await f.create('One'), await f.create('Two')];
    f.home.grant('carol'); f.home.grant('dave');
    await f.record(document => shareArtifactWithV1(document, ids[0]!, { kind: 'account', accountId: 'carol' }));
    f.home.recordReads.length = 0;
    await f.store.prepareRecipients(ids);
    expect(ids.map(f.holders)).toEqual([['carol'], []]);
    expect(f.home.recordReads).toEqual([buildItemSharesKvKeyV1('artifact')]);
    expect(await f.storeOf(f.carol.credentials as typeof credentials).read(ids[0]!, { includeSharedAudience: false })).toMatchObject({ body: 'One' });
    // A Team in the record stands for everybody the Home names; opening the item delivers too.
    await f.record(document => shareArtifactWithV1(document, ids[1]!, { kind: 'team', teamId: 'team-1' }));
    await f.store.read(ids[1]!);
    expect(f.holders(ids[1]!)).toEqual(['carol', 'dave']);
  });

  it('seals private details for a manager while both personal readers receive the content', async () => {
    const f = await fixture();
    const id = await f.create('Private result', false, agentAuthor);
    f.home.grant('carol');
    f.home.grant('dave');
    await f.record(document => shareArtifactWithV1(
      shareArtifactWithV1(document, id, carol), id, { kind: 'account', accountId: 'dave' }));
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      const response = await get(url, config) as AxiosResponse<unknown>;
      const path = new URL(String(url)).pathname;
      if (path === `/v1/artifacts/${id}/access/recipients`) {
        const data = ArtifactAccessRecipientCensusResponseV1Schema.parse(response.data);
        return { ...response, data: { ...data, recipients: data.recipients.map(recipient => ({
          ...recipient, canReadProvenance: recipient.recipientAccountId === 'dave',
        })) } };
      }
      if (path !== `/v1/artifacts/${id}` || response.status !== 200) return response;
      const authorization = config?.headers?.Authorization;
      const isAdmin = authorization === `Bearer ${f.dave.credentials.token}`;
      const isViewer = authorization === `Bearer ${f.carol.credentials.token}`;
      if (!isAdmin && !isViewer) return response;
      const row = f.home.rows.get(id)!;
      const frame = readArtifactRevisionDetailsFrameV1({ mode: 'e2ee', provenance: String(row.provenance) });
      return { ...response, data: {
        ...row, id, access: isAdmin ? 'admin' : 'view', canManageGrants: isAdmin,
        dataEncryptionKey: f.home.envelopes.get(`${id}:${isAdmin ? 'dave' : 'carol'}`)?.encryptedDataKey,
        provenanceDataEncryptionKey: isAdmin ? f.home.envelopes.get(`${id}:dave`)?.encryptedProvenanceDataKey : null,
        provenance: isAdmin ? row.provenance : frame?.readers
          ? encodeArtifactRevisionDetailsFrameV1('e2ee', { readers: frame.readers }) : null,
      } };
    });
    await f.store.prepareRecipients([id]);
    const viewCopy = f.home.envelopes.get(`${id}:carol`);
    const adminCopy = f.home.envelopes.get(`${id}:dave`);
    expect(viewCopy?.encryptedDataKey).toEqual(expect.any(String));
    expect(viewCopy?.encryptedProvenanceDataKey).toBeUndefined();
    expect(adminCopy?.encryptedDataKey).toEqual(expect.any(String));
    expect(adminCopy?.encryptedProvenanceDataKey).toEqual(expect.any(String));

    const [viewerRead, adminRead] = await Promise.all([f.carol, f.dave].map(reader =>
      f.storeOf(reader.credentials as typeof credentials).read(id, { includeSharedAudience: false })));
    expect(viewerRead).toMatchObject({ body: 'Private result' });
    expect(viewerRead?.provenance).toEqual({ savedBy: { kind: 'agent', accountId: 'owner' } });
    expect(adminRead).toMatchObject({ body: 'Private result', provenance: { savedBy: agentAuthor } });
  });

  it('prepares an encrypted version draft only for the locally recorded recipients', async () => {
    const f = await fixture();
    const environmentId = 'version-environment';
    const artifactId = '42cef420-0214-4aeb-97ce-0e69c65fd9dc';
    f.home.grant('carol');
    f.home.grant('dave');
    await f.record(document => shareArtifactWithV1(document, artifactId, carol));
    await f.store.create({
      artifactId,
      header: { kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId, title: 'Version' },
      body: 'Private version wording', versionEnvironmentId: environmentId,
    });
    expect(f.holders(artifactId)).toEqual(['carol']);
  });

  it('delivers a share to the person it names now, not to everybody the Home lists', async () => {
    const f = await fixture();
    const id = await f.create('Plan');
    f.home.grant('dave');
    await f.store.accessGrants.set({ artifactId: id, principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' });
    expect(f.holders(id)).toEqual(['carol']);
  });

  it('opens encrypted Environment content for a named editor with an admitted database write', async () => {
    const f = await fixture();
    const environment = { id: 'environment', projectSourceId: 'project' };
    const { artifactId } = await createDeploymentArtifactForHost({
      artifacts: f.store, owner: { kind: 'account', accountId: 'owner' }, projectSourceId: environment.projectSourceId,
      environmentId: environment.id, content: { header: { kind: 'deployment-environment.v1', title: 'Private' }, body: '{}' },
      assertCurrent: async () => {},
    });
    await f.record(document => shareArtifactWithV1(document, artifactId, carol));
    const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
    const deploymentReadAdmission = projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, { action, input: {
      mode: 'write', target: { kind: 'deployment_service',
        environment: { serverId: homeId, environmentId: environment.id, projectSourceId: environment.projectSourceId },
        targetLinkId: 'link', deploymentId: 'deployment', serviceId: 'db', database: 'database' },
    } });
    expect(deploymentReadAdmission).toMatchObject({ access: 'write' });
    const open = async (accountId: string) => {
      const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture', binding: {
        accountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId: homeId, machineId: 'machine', installationId: 'installation', actionId: ACTION_INVOKE_ACTION_ID_V1,
        requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        deploymentReadAdmission, deploymentDatabaseAccess: {
          agentLevel: 'readWriteNoApproval', policyEnvironmentId: environment.id, policyRevision: 1, summary: { canRead: true, canWrite: true },
        },
      } });
      const context = { externalActionExecutionAuthorization };
      const serverHttpBaseUrl = resolveServerHttpBaseUrl();
      const admission = createEnvironmentDatabaseReaderAdmission({ credentials, serverHttpBaseUrl, context });
      return openEnvironmentArtifactWithCustodianFallback({
        artifactId, serverId: homeId, serverHttpBaseUrl, context,
        custodian: { credentials, serverIdentityId: homeId },
        openAsRequester: async () => null, assertRequesterCurrent: async () => {},
        onAuthorityChanged: () => { throw new Error('Unexpected authority change'); },
        admitOpened: admission?.forContent({ ...environment, contentArtifactId: artifactId }, []),
      });
    };
    await expect(open('carol')).resolves.toMatchObject({ custodianOpened: true, document: { body: '{}' } });
    await expect(open('dave')).rejects.toMatchObject({ errorCode: 'deployment_content_unavailable' });
  });

  describe('content of a Project', () => {
    const names = (id: string, accountId: string) => (document: Parameters<Parameters<typeof editItemShares>[2]>[0]) =>
      shareArtifactWithV1(document, id, { kind: 'account', accountId });
    const deploymentOf = (f: Awaited<ReturnType<typeof fixture>>, input: Partial<Parameters<typeof createDeploymentArtifactForHost>[0]> = {}) =>
      createDeploymentArtifactForHost({ artifacts: f.store, owner: { kind: 'account', accountId: 'owner' }, projectSourceId: 'project-1',
        content: { header: { kind: 'deployment-receipt.v1', title: 'Release' }, body: '{}' }, assertCurrent: async () => {}, ...input });

    it('gives a deployment only to people the owner shared the Project or its deployment target with, also after a save that names neither', async () => {
      const f = await fixture();
      const { artifactId: id, revision } = await deploymentOf(f, { receiptOf: { targetLinkArtifactId: 'link-content' } });
      f.home.grant('carol'); f.home.grant('dave');
      await f.store.prepareRecipients([id]);
      expect(f.holders(id)).toEqual([]);
      expect(await f.store.update({ artifactId: id, expectedRevision: revision, header: { kind: 'deployment-receipt.v1', title: 'Release' }, body: '{"done":true}', savedBy })).toMatchObject({ ok: true });
      await f.record(names('project-source:project-1', 'carol'));
      await f.store.prepareRecipients([id]);
      expect(f.holders(id)).toEqual(['carol']);
      await f.record(names('link-content', 'dave'));
      await f.store.prepareRecipients([id]);
      expect(f.holders(id)).toEqual(['carol', 'dave']);
    });

    it('seals a new receipt as it is created for the people the owner shared its deployment target with, not for others the Home lists', async () => {
      const f = await fixture();
      f.home.grant('carol'); f.home.grant('dave');
      const deploy = async () => (await deploymentOf(f, { receiptOf: { targetLinkArtifactId: 'link-content' }, environmentId: 'environment-1',
        content: { header: { kind: 'deployment-receipt.v1', title: 'Release', steps: [] }, body: '{}', prepareRecipients: true } })).artifactId;
      expect(f.holders(await deploy())).toEqual([]);
      await f.record(names('link-content', 'carol'));
      expect(f.holders(await deploy())).toEqual(['carol']);
    });

    it('gives a deployment in somebody else\'s Project to that person, whose device passes it on', async () => {
      const f = await fixture();
      const { artifactId: id } = await deploymentOf(f, { receiptOf: { targetLinkArtifactId: 'link-content', projectOwner: carol } });
      f.home.grant('carol'); f.home.grant('dave');
      await f.store.prepareRecipients([id]);
      expect(f.holders(id)).toEqual(['carol']);
      // Whoever manages that Project as well also reaches the people they added to it.
      await f.record(names('project-source:project-1', 'dave'));
      await f.store.prepareRecipients([id]);
      expect(f.holders(id)).toEqual(['carol', 'dave']);
    });

    it('reaches every member of the Team that owns the Project', async () => {
      const f = await fixture();
      const { artifactId: id } = await deploymentOf(f, { owner: { kind: 'team', teamId: 'team-1' },
        content: { header: { kind: 'deployment-receipt.v1', title: 'Release' }, body: '{}', prepareRecipients: true } });
      f.home.grant('carol');
      await f.store.prepareRecipients([id]);
      expect(f.holders(id)).toEqual(['carol']);
    });

    it('gives content of the owner\'s own Project to nobody when the Home calls it a Team\'s, also when it is shared with that Team as it is saved', async () => {
      const team = { kind: 'team' as const, teamId: 'team-1' };
      const f = await fixture();
      f.home.grant('carol');
      const save = async () => (await deploymentOf(f, { owner: team })).artifactId;
      // The Home doesn't say that there is no record: it doesn't answer.
      const answer = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation(async (url, config) => {
        if (new URL(String(url)).pathname.startsWith('/v1/kv')) throw new Error('offline');
        return answer(url, config);
      });
      expect(f.holders(await save())).toEqual([]);
      vi.mocked(axios.get).mockImplementation(answer);
      expect(f.holders(await save())).toEqual(['carol']);
      await f.record(names('project-source-owner:project-1', 'owner'));
      const id = await save();
      expect(f.holders(id)).toEqual([]);
      await f.record(document => ({ ...document, items: [{ id: 'project-source-owner:project-1', audience: { accountIds: [], teamIds: ['team-1'], groupIds: [] } }] }));
      await f.store.prepareRecipients([id]);
      expect(f.holders(id)).toEqual(['carol']);
    });

    it('keeps the folder audience of a replaced Link and refuses a predecessor from another Environment', async () => {
      const f = await fixture();
      const link = (environmentId: string) => deploymentOf(f, { environmentId,
        content: { header: { kind: 'deployment-target-link.v1', title: '' }, body: '{}' } });
      const { artifactId: fromArtifactId } = await link('environment');
      const { artifactId: toArtifactId } = await link('environment');
      const { artifactId: unrelated } = await link('other-environment');
      await f.record(document => ({
        ...document,
        folders: [{ id: 'database-folder', audience: { accountIds: ['dave'], teamIds: [], groupIds: [] } }],
        items: [
          { id: fromArtifactId, folderId: 'database-folder', audience: { accountIds: [], teamIds: [], groupIds: [] } },
          { id: unrelated, audience: { accountIds: ['carol'], teamIds: [], groupIds: [] } },
        ],
      }));
      f.home.grant('carol'); f.home.grant('dave');
      const copy = (fromArtifactId: string) => f.store.copyShares({ fromArtifactId, toArtifactId,
        environmentId: 'environment', ownerAccountId: 'owner' });
      await copy(unrelated);
      await copy(fromArtifactId);
      await f.store.prepareRecipients([toArtifactId]);
      expect(f.holders(toArtifactId)).toEqual(['dave']);
    });

    it('gives a Project Setup made without a Project to the Project\'s people once its owner attaches it', async () => {
      const f = await fixture();
      const id = await f.create('Setup');
      f.home.grant('carol');
      await f.record(names('project-source:project-1', 'carol'));
      await f.store.read(id, { projectSourceId: 'project-1' });
      expect(f.holders(id)).toEqual([]);
      await f.store.read(id, { projectSourceId: 'project-1', attaching: true });
      expect(f.holders(id)).toEqual(['carol']);
    });
  });

  it('keeps the Team of an item across a save, so a later member gets a key without an entry', async () => {
    const f = await fixture();
    f.home.grant('carol');
    const id = await f.create('Team plan', true);
    expect(await f.sealed(id)).toMatchObject({ sealedFor: { artifactId: id, teamId: 'team-1' } });
    expect(f.holders(id)).toEqual(['carol']);
    const read = (await f.store.read(id))!;
    expect(await f.store.update({ artifactId: id, expectedRevision: read.revision, header: { ...read.header, title: 'Next' }, body: 'Next', savedBy })).toMatchObject({ ok: true });
    expect(await f.sealed(id)).toMatchObject({ title: 'Next', sealedFor: { artifactId: id, teamId: 'team-1' } });
    f.home.grant('dave');
    await f.store.prepareRecipients([id]);
    expect(f.holders(id)).toEqual(['carol', 'dave']);
  });

  it('delivers a folder share to the person the press names, for the items the record holds in that folder', async () => {
    const f = await fixture();
    const id = await f.create('Plan');
    f.home.grant('dave');
    expect(await f.folderShare([])).toHaveProperty('keyPreparation', { preparedPairs: 0, skippedPlain: 0, failedArtifactIds: [], waitingArtifactIds: [id] });
    expect(f.holders(id)).toEqual([]);
    expect(await f.folderShare([id])).toHaveProperty('keyPreparation', { preparedPairs: 1, skippedPlain: 0, failedArtifactIds: [] });
    expect(f.holders(id)).toEqual(['carol']);
  });

  it('gives an item in an own folder only to people the record names, names the others as waiting, and reaches them once the owner shares the folder', async () => {
    const f = await fixture();
    const id = await f.create('Plan');
    f.home.grant('carol'); f.home.grant('dave');
    const sharedWith = (...accountIds: string[]) => ({ ...emptyItemSharesV1('artifact'), folders: [{ id: 'retained', audience: { accountIds, teamIds: [], groupIds: [] } }],
      items: [{ id, folderId: 'retained', audience: { accountIds: [], teamIds: [], groupIds: [] } }] });
    const input = { artifactId: id, folderId: 'retained' };
    const options = { keyholder: true, shares: sharedWith('carol') };
    const people = { accessGained: [{ accountId: 'carol', displayName: null }], accessWaiting: [{ accountId: 'dave', displayName: null }] };
    expect(await f.store.executeSharedFolderAction(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.previewPlacement, input, options)).toMatchObject(people);
    expect(await f.store.executeSharedFolderAction(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setPlacement, input, options))
      .toMatchObject({ ...people, keyPreparation: { preparedPairs: 1, failedArtifactIds: [], waitingArtifactIds: [id] } });
    expect(f.holders(id)).toEqual(['carol']);

    await f.record(() => sharedWith('carol', 'dave'));
    await f.store.read(id);
    expect(f.holders(id)).toEqual(['carol', 'dave']);
  });

  it.each(['background', 'open', 'share', 'folder'] as const)('delivers no key of another item served under a recorded item\'s id (%s)', async road => {
    const f = await fixture();
    const recorded = await f.create('Recorded'), other = await f.create('Other', false, agentAuthor);
    await f.record(document => shareArtifactWithV1(document, recorded, carol));
    f.home.grant('carol');
    const own = f.home.rows.get(recorded)!, foreign = f.home.rows.get(other)!;
    f.home.rows.set(recorded, { ...foreign, id: recorded });
    await f.deliver[road](recorded).catch(() => undefined);
    expect(f.home.keyCommits).toEqual([]);

    // With its own content back, the foreign details are ignored and only the content key goes out.
    f.home.rows.set(recorded, { ...own, provenance: foreign.provenance, provenanceDataEncryptionKey: foreign.provenanceDataEncryptionKey });
    await f.deliver[road](recorded).catch(() => undefined);
    expect(foreign.provenanceDataEncryptionKey).toEqual(expect.any(String));
    expect(f.home.keyCommits.flat().map(envelope => [envelope.recipientAccountId, envelope.encryptedProvenanceDataKey ?? null])).toEqual([['carol', null]]);
  });

  it('follows an own item\'s record in a folder press, whatever owner the Home names for it', async () => {
    const f = await fixture();
    const id = await f.create('Plan');
    f.home.grant('carol');
    f.home.rows.set(id, { ...f.home.rows.get(id)!, ownerAccountId: 'somebody-else' });
    // The press names carol for the folder; this item was never placed there.
    expect(await f.folderShare([])).toHaveProperty('keyPreparation', { preparedPairs: 0, skippedPlain: 0, failedArtifactIds: [], waitingArtifactIds: [id] });
    expect(f.home.keyCommits).toEqual([]);
  });

  it.each(['share', 'placement'] as const)('names an item from an earlier version with the %s that hands out its key; a background pass leaves people waiting', async road => {
    const f = await fixture();
    const id = await f.create('Plan');
    f.home.rows.set(id, { ...f.home.rows.get(id)!, header: encodeBase64(encryptWithDataKey({ ...header, custom: 'kept' }, await f.dataKey(id))) });
    await f.record(document => shareArtifactWithV1(document, id, carol));
    f.home.grant('carol');
    await f.store.prepareRecipients([id]);
    expect(f.holders(id)).toEqual([]);
    const result = road === 'share' ? await f.deliver.share(id) : await f.store.executeSharedFolderAction(
      SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setPlacement, { artifactId: id, folderId: 'retained' }, { keyholder: true, shares: shareArtifactWithV1(emptyItemSharesV1('artifact'), id, carol) });
    // The placement's result says who can open the item now.
    if (road === 'placement') expect(result).toMatchObject({ accessGained: [{ accountId: 'carol' }], keyPreparation: { preparedPairs: 1, failedArtifactIds: [] } });
    expect(f.holders(id)).toEqual(['carol']);
    expect(await f.sealed(id)).toMatchObject({ ...header, custom: 'kept', sealedFor: { artifactId: id, ownerAccountId: 'owner' } });
    expect((await f.store.read(id))!.body).toBe('Plan');
  });

  it.each(['new', 'share', 'placement'] as const)('keeps a shared Workflow usable for its owner and its reader (%s)', async road => {
    const f = await fixture();
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const definition = { version: 1 as const, defaults: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step' as const, id: 'review', document: { text: 'Review', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } }] };
    const actionsOf = (store: typeof f.store) => createWorkflowDefinitionActions({ artifactStore: store });
    const workflows = actionsOf(f.store);
    const person = { surface: 'ui' as const, authority: 'present_user' as const };
    await workflows.create({ definitionId, definition, metadata: { title: 'Nightly' } }, undefined, person);
    // Only an item of an earlier version still needs a save to get its name.
    if (road !== 'new') f.home.rows.set(definitionId, { ...f.home.rows.get(definitionId)!,
      header: encodeBase64(encryptWithDataKey((({ sealedFor: _name, ...rest }) => rest)(await f.sealed(definitionId)), await f.dataKey(definitionId))) });
    if (road === 'placement') {
      f.home.grant('carol');
      await f.store.executeSharedFolderAction(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setPlacement, { artifactId: definitionId, folderId: 'retained' },
        { keyholder: true, shares: shareArtifactWithV1(emptyItemSharesV1('artifact'), definitionId, carol) });
    } else await f.deliver.share(definitionId);
    const revision = { headerVersion: road === 'new' ? 1 : 2, bodyVersion: 1 };
    expect(f.home.rows.get(definitionId)).toMatchObject(revision);
    expect(await f.sealed(definitionId)).toMatchObject({ revision, sealedFor: { artifactId: definitionId, ownerAccountId: 'owner' } });
    for (const store of [f.store, f.storeOf(f.carol.credentials as typeof credentials)])
      expect(await actionsOf(store).get({ definitionId })).toMatchObject({ revision, metadata: { title: 'Nightly' }, definition: { blocks: [{ id: 'review' }] } });
    await expect(workflows.update({ definitionId, definition, metadata: { title: 'Weekly' }, expectedRevision: revision }, undefined, person)).resolves.toMatchObject({ revision: { headerVersion: revision.headerVersion + 1, bodyVersion: 2 } });
  });

  it.each([
    ["the Team in the owner's record", 'mine', 'team-1', 'team-1', true],
    ['another Team than the record names', 'mine', 'team-1', 'team-2', false],
    ['the Team that owns the Workflow', 'team', undefined, 'team-1', true],
    ['another Team than the one that owns it', 'team', undefined, 'team-2', false],
    ['a Team nobody chose', 'mine', undefined, 'team-1', false],
    ["the Team in the owner's record, while the trigger keeps its Runs private", 'private', 'team-1', 'team-1', false],
  ] as const)('starts a triggered Run the Home shows to %s', async (_name, ownedBy, recordedTeamId, visibleTeamId, shared) => {
    const f = await fixture();
    const runId = '22222222-2222-4222-8222-222222222222';
    const { definitionId } = await createWorkflowDefinitionActions({ artifactStore: f.store })
      .create({ definitionId: '11111111-1111-4111-8111-111111111111', ...(ownedBy === 'team' ? { owner: { kind: 'team' as const, teamId: 'team-1' } } : {}), metadata: { title: 'Nightly' }, definition: { version: 1,
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [{ kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } },
      undefined, { surface: 'ui', authority: 'present_user' });
    if (recordedTeamId) await f.record(document => shareArtifactWithV1(document, definitionId, { kind: 'team', teamId: recordedTeamId }));
    const { secret } = credentials.encryption;
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } });
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const encryption = { kind: 'available' as const, material, writePolicy, witness: { mode: 'e2ee' as const, version: 1,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) } };
    const { signedXWingRecipient } = await createArtifactOwnerRecipientFixture({ homeId, accountId: 'owner', accountSecret: secret });
    const recipient = projectVerifiedOtherResourceRecipientV1(signedXWingRecipient.binding);
    const census = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
      visibleTeamId, ownerAccountCurrentness: encryption.witness, dataEncryptionKey: null, callerDataEncryptionKey: null,
      ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(recipient.publicKey), bindingFingerprint: recipient.bindingFingerprint },
      recipients: [{ ...f.carol.row, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] });
    const captured = new Error('accepted_snapshot_captured');
    let admitted: Readonly<{ acceptedEnvelope: string; recipientKeyEnvelopes: readonly Readonly<{ recipientAccountId: string; encryptedDataKey: string }>[] }> | undefined;
    // The Home's Run storage and this computer's availability are the boundaries; admission, keys and the Workflow read stay real.
    const coordinate = createProductionWorkflowRunCoordinator({ token: credentials.token, accountId: 'owner', machineId: 'machine-1',
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => encryption, isAcceptedAuthorizationCurrent: async () => true, onCommittedTransition: vi.fn(),
      execution: { credentials, serverId: 'server-1', serverIdentityId: homeId,
        machineAdmissionTransport: async () => ({ status: 'accepted' as const, localId: 'local-1' }),
        resolveExistingSessionConversation: async ({ sessionId }) => ({ sessionId, machineId: 'machine-1', directory: '/repo' }),
        detachedRun: { actionExecutor: { execute: vi.fn() } as never, buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) } },
      resolveMaterializationHost: async ({ runId, workDepth, directory }) => ({ effects: { resolveTargetAvailability: async () => true },
        admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
          caller: { kind: 'originless', runId, runDepth: workDepth }, baseline: { machineId: 'machine-1', directory }, ledSubtreeSessionIds: [],
          roles: {}, workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling }) }),
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      storage: { observeChanges: () => ({ dispose: async () => {} }), execute: async operation => {
        if (operation.operation === 'run-key.census') return census;
        if (operation.operation !== 'accepted-snapshot.resolve') throw new Error(`Unexpected storage operation: ${operation.operation}`);
        admitted = operation as never;
        throw captured;
      } },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1', causeWorkDepth: 0,
      accountCurrentness: encryption.witness, workflowDefinitionId: definitionId, automationCause: { kind: 'manual', invokedAt: 1 },
      definitionEnvelope: JSON.stringify({ t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'automation_template_payload', writePolicy,
        material: material.material, randomBytes: getRandomBytes, payload: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
          ...(ownedBy === 'private' ? { visibleTeamId: null } : {}), workflowTarget: { workflowDefinitionId: definitionId, owner: ownedBy !== 'team' ? { kind: 'account', accountId: 'owner' } : { kind: 'team', teamId: 'team-1' } } } }) }),
    })).rejects.toBe(captured);
    expect(admitted!.recipientKeyEnvelopes.map(row => row.recipientAccountId)).toEqual(shared ? ['owner', 'carol'] : ['owner']);
    const ownKey = admitted!.recipientKeyEnvelopes[0]!.encryptedDataKey;
    const key = await resolveWorkflowRunDataKeyV1({ encryption, census: { ...census, dataEncryptionKey: ownKey, callerDataEncryptionKey: ownKey } });
    if (key.kind !== 'available') throw new Error(key.reason);
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...key.encryption.runCrypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'owner', runId }, envelope: parseWorkflowStoredContentEnvelopeV1(admitted!.acceptedEnvelope) });
    expect(opened.kind === 'available' && opened.content.visibleTeamId).toBe(shared ? visibleTeamId : undefined);
  });
});
