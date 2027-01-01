import { afterEach, describe, expect, it, vi } from 'vitest';
import { shareArtifactWithV1 } from '@happier-dev/protocol/actions/executor/artifactShares';
import { EMPTY_ITEM_SHARE_AUDIENCE_V1, editSharedFolderV1, emptyItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 } from '@happier-dev/protocol/prompts/library/artifactFolderActionIdsV1';
import { artifactDataKeyOpeningBindingV1, ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1, resolveArtifactDataKeyPurposeV1,
  REVIEW_ARTIFACT_KIND_V1, type ArtifactDataKeyOpeningPurposeV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { AccountSettingsSchema, ApprovalRequestV2Schema, formatSavedSecretCatalogReferenceV1, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { makeOwnedSavedSecretIdV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { deriveAccountContentRootV2, deriveSavedSecretOwnerKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { decryptWithDataKey, decodeBase64, encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { randomBytes } from 'node:crypto';
import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { xWingDraft11Kem } from '@happier-dev/protocol/crypto/xWingDraft11Kem';
import {
  openArtifactPrivateRevisionMetadata,
  sealArtifactPrivateRevisionMetadata,
} from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { sealArtifactHeaderForV1 } from '@happier-dev/protocol/artifacts/artifactSealedForV1';
import { CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1, CanvasEditAcceptTransportInputV1Schema,
  DOC_EDIT_PROPOSAL_HTTP_PATHS_V1, DocEditAcceptTransportInputV1Schema } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { createTwiceReplacedRecoveryAccount } from '@/testkit/auth/rotatedRecoveryAccount';
import { createEnrolledArtifactReader, createKeepingArtifactHome, readCarrierMutation } from './accountArtifactStore.testkit';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_API_TOKEN']);
afterEach(() => { env.restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

const origin = 'https://rotated-home.test';
const homeId = 'srv_12345678901234567890123456789012';
const accountId = 'rotated-owner';
const token = (sid: string) => `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;
const request = Object.assign(new Error('artifact request reached'), { code: 'test_artifact_request' });
const created = Object.assign(new Error('artifact create posted'), { code: 'test_artifact_created' });
const subjects = [{ kind: 'platformTarget', environmentId: 'env-api', targetLinkId: 'link-api' },
  { kind: 'platformTarget', environmentId: 'env-worker', targetLinkId: 'link-worker' }] as const;
const resolvedNotice = { accountId, source: { kind: 'plugin', pluginId: 'happier.triage', itemId: 'item-1' },
  title: 'Service recovered', type: 'decision', resolved: true } as const;
const openNotice = { ...resolvedNotice, source: { ...resolvedNotice.source, itemId: 'item-2' }, title: 'Service down', resolved: false } as const;

/** A terminal re-paired after the replacements, with real enrollment persistence, against one Home boundary. */
async function pairedHome(home: string) {
  env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: origin, HAPPIER_API_TOKEN: undefined });
  vi.resetModules();
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const { default: axios } = await import('axios');
  const { persistTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
  const { readStoredCredentialsForServerId } = await import('@/persistence');
  const { configuration } = await import('@/configuration');
  const { createAccountArtifactStore } = await import('./accountArtifactStore');

  const boundary = {
    servedHome: homeId,
    historyStatus: 200,
    historyReads: 0,
    artifactIds: [] as string[][],
    /** Artifact row reads answer from here; unset ids throw the request sentinel. */
    rowReads: null as null | ((artifactId: string) => { status: number; data: unknown }),
    createdIds: [] as string[],
    /** What the Home serves for the Account's encryption state; the original one is from before the replacements. */
    currentness: account.currentness as unknown,
    /** A Home that keeps Artifacts; without one, writes end at the sentinels. */
    artifacts: null as null | ReturnType<typeof createKeepingArtifactHome>,
  };
  vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    expect(new URL(String(input)).pathname).toBe('/v1/features/authenticated');
    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: boundary.servedHome } } });
  }));
  vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: boundary.currentness };
    if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
    if (pathname === '/v1/artifacts' && boundary.rowReads) return { status: 200, data: artifactListResponse(url, []) };
    if (boundary.artifacts) return boundary.artifacts.handle('GET', pathname, undefined, config);
    const artifactId = pathname.split('/').at(-1)!;
    boundary.artifactIds.push([artifactId]);
    if (boundary.rowReads) return boundary.rowReads(artifactId);
    throw request;
  });
  vi.spyOn(axios, 'put').mockImplementation(async (url: string, body: unknown, config) => {
    if (!boundary.artifacts) throw request;
    return boundary.artifacts.handle('PUT', new URL(url).pathname, body, config);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown, config) => {
    const { pathname } = new URL(url);
    if (pathname === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
      boundary.historyReads += 1;
      if ((body as { homeId?: string }).homeId !== homeId) return { status: 404, data: {} };
      if (boundary.historyStatus !== 200) return { status: boundary.historyStatus, data: {} };
      return { status: 200, data: account.history };
    }
    if (boundary.artifacts) return boundary.artifacts.handle('POST', pathname, body, config);
    if (boundary.rowReads && pathname.startsWith('/v1/artifacts')) {
      boundary.createdIds.push(String(readCarrierMutation(body).id));
      throw created;
    }
    const ids = (body as { artifactIds?: string[] }).artifactIds;
    if (ids) boundary.artifactIds.push(ids);
    throw request;
  });

  await persistTerminalEnrollmentCredential({ token: token('paired'), runtimeOrigin: origin,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  const restored = await readStoredCredentialsForServerId(configuration.activeServerId);
  expect(restored?.encryption?.type).toBe('rotatedContent');
  // Pairing read the history once, to keep the original key; every case counts its own reads.
  expect(boundary.historyReads).toBe(1);
  boundary.historyReads = 0;
  const store = (credentials: NonNullable<typeof restored>) => createAccountArtifactStore({
    credentials, serverIdentityId: homeId, getAccountEncryptionMode: async () => 'e2ee' });
  if (restored?.encryption?.type !== 'rotatedContent') throw new Error('Expected the current root');
  // Pairing went on without the history, so this sign-in holds only the current root.
  const { legacyContentKey: _original, ...currentRoot } = restored.encryption;
  const withoutOriginal = { ...restored, encryption: currentRoot };
  return { account, boundary, restored, withoutOriginal, store,
    originalStore: store({ token: token('original'), encryption: { type: 'legacy', secret: account.original } }),
    pairedStore: store(restored!) };
}

describe('accountArtifactStore writes to an Artifact encrypted before a recovery-key replacement', () => {
  const header = { kind: 'prompt_doc.v2', title: 'Before' };
  const savedBy = { kind: 'person' as const, accountId };
  const agentAuthor = { kind: 'agent' as const, accountId, sessionId: 'original-agent' };

  /** Created by the original key's own store, then opened by a terminal that only has the current key. */
  async function retained(home: string, ownHeader: Readonly<Record<string, unknown>> & { kind: string } = header) {
    const carol = await createEnrolledArtifactReader(homeId, 'carol', new Uint8Array(32).fill(91));
    const f = await pairedHome(home);
    const artifacts = createKeepingArtifactHome(accountId, { carol });
    f.boundary.artifacts = artifacts;
    f.boundary.currentness = f.account.originalCurrentness;
    const create = async (title: string) =>
      (await f.originalStore.create({ header: { ...ownHeader, title }, body: title, savedBy: agentAuthor })).artifactId;
    const artifactId = await create('Before');
    const otherId = await create('Other');
    f.boundary.currentness = f.account.currentness;
    artifacts.writes.length = 0;
    const openAs = async (credentials: Parameters<typeof import('@/api/encryption/resourceDataKey').openResourceDataKeyEnvelope>[0]['credentials'], envelope: unknown,
      purpose: ArtifactDataKeyOpeningPurposeV1 | 'artifact-provenance' = 'artifact', id = artifactId) => {
      const { openResourceDataKeyEnvelope } = await import('@/api/encryption/resourceDataKey');
      return openResourceDataKeyEnvelope({ credentials, dataEncryptionKey: String(envelope),
        ...(purpose === 'artifact-provenance' ? { purpose } : artifactDataKeyOpeningBindingV1(purpose, id)) });
    };
    return { ...f, artifacts, artifactId, otherId, carol, openAs, original: { encryption: { type: 'legacy' as const, secret: f.account.original } } };
  }

  it('opens freshly saved Roles and Approval Profiles through their own ID-bound copies', async () => {
    await withTempDir('artifact-owned-library-types-', async home => {
      const fixture = await pairedHome(home);
      fixture.boundary.artifacts = createKeepingArtifactHome(accountId, {});
      const { ROLE_ARTIFACT_KIND_V1, APPROVAL_PROFILE_ARTIFACT_KIND_V1 } =
        await import('@happier-dev/protocol/artifacts/artifactKindV1');
      const reader = fixture.store(fixture.withoutOriginal);
      for (const kind of [ROLE_ARTIFACT_KIND_V1, APPROVAL_PROFILE_ARTIFACT_KIND_V1]) {
        const saved = await reader.create({ header: { kind, title: 'Saved' }, body: 'Saved content' });
        await expect.soft(reader.read(saved.artifactId, { prepareRecipients: false }))
          .resolves.toMatchObject({ authoredBy: 'account', body: 'Saved content' });
      }
      expect(fixture.boundary.historyReads).toBe(0);
    });
  });

  it.each(['rotatedContent', 'legacy'] as const)('uses the same version-four ID for a source-addressed memory retry with %s credentials', async (type) => {
    await withTempDir('artifact-owned-memory-retry-', async home => {
      const fixture = await pairedHome(home);
      const artifacts = createKeepingArtifactHome(accountId, {});
      fixture.boundary.artifacts = artifacts;
      const { withResourceContentRoot } = await import('@/api/encryption/resourceDataKey');
      const { recognizesOwnedLibraryArtifactIdV1 } = await import('@happier-dev/protocol/artifacts/idScope');
      const original = { type: 'legacy' as const, secret: fixture.account.original };
      const input = { creationSource: 'memory-save-1', header: { kind: 'memory_doc.v1', title: 'Memory' },
        body: JSON.stringify({ v: 1, index: [], topics: [] }) };
      fixture.boundary.currentness = fixture.account.originalCurrentness;
      const first = await fixture.originalStore.create(input);
      expect.soft(withResourceContentRoot(original, root => recognizesOwnedLibraryArtifactIdV1(root, first.artifactId))).toBe(true);
      fixture.boundary.currentness = fixture.account.currentness;
      const credentials = type === 'rotatedContent' ? fixture.withoutOriginal : {
        ...fixture.withoutOriginal,
        encryption: { type, secret: fixture.account.current, recoveryLocator: fixture.account.locator },
      };
      const retry = await fixture.store(credentials).create(input);
      expect.soft(withResourceContentRoot(original, root => recognizesOwnedLibraryArtifactIdV1(root, retry.artifactId))).toBe(true);
      expect(first.artifactId).toBe(retry.artifactId);
      expect(artifacts.rows.size).toBe(1);
      expect(first.artifactId.split('-')[2]?.[0]).toBe('4');
    });
  });

  it('requires the named prompt’s own key copy with current and retained Account roots', async () => {
    await withTempDir('artifact-own-copy-identity-', async home => {
      const f = await retained(home);
      const options = { prepareRecipients: false };
      const readers = [f.originalStore, f.store(f.withoutOriginal)];
      for (const reader of readers) {
        await expect(reader.read(f.artifactId, options)).resolves.toMatchObject({ body: 'Before', authoredBy: 'account' });
      }

      const first = f.artifacts.rows.get(f.artifactId)!;
      const second = f.artifacts.rows.get(f.otherId)!;
      const firstKey = (await f.openAs(f.original, first.dataEncryptionKey, ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1))!;
      const secondKey = (await f.openAs(f.original, second.dataEncryptionKey, ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1, f.otherId))!;
      const underSecondKey = (value: string) => encodeBase64(encryptWithDataKey(decryptWithDataKey(decodeBase64(value), firstKey), secondKey));
      f.artifacts.rows.set(f.artifactId, { ...first, dataEncryptionKey: second.dataEncryptionKey,
        header: underSecondKey(String(first.header)), body: underSecondKey(String(first.body)) });

      await expect(f.originalStore.read(f.artifactId, options)).rejects.toMatchObject({ code: 'saved_content_authorship_required' });
      await expect(f.store(f.withoutOriginal).read(f.artifactId, options))
        .rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    });
  });

  it('seals nothing under a replaced key of a prompt named by an earlier Account root', async () => {
    await withTempDir('artifact-replaced-key-write-', async home => {
      const f = await retained(home);
      const row = f.artifacts.rows.get(f.artifactId)!;
      const ownKey = (await f.openAs(f.original, row.dataEncryptionKey, ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1))!;
      const otherKey = new Uint8Array(32).fill(77);
      const underOtherKey = (value: unknown) => encodeBase64(encryptWithDataKey(decryptWithDataKey(decodeBase64(String(value)), ownKey), otherKey));
      f.artifacts.rows.set(f.artifactId, { ...row, header: underOtherKey(row.header), body: underOtherKey(row.body),
        provenance: null, provenanceDataEncryptionKey: null,
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'other', dataKey: otherKey,
          kem: xWingDraft11Kem, recipientPublicKey: await deriveAccountXWingDraft11PublicKey(f.account.contentRoot), randomBytes })) });

      const refused = { code: 'saved_content_authorship_required' };
      const reader = f.store(f.withoutOriginal);
      const current = await reader.create({ header, body: 'Current', savedBy });
      f.artifacts.writes.length = 0;
      f.boundary.historyReads = 0;
      f.boundary.historyStatus = 503;
      await expect(reader.readMany([f.artifactId, current.artifactId, f.otherId])).resolves.toMatchObject([
        { status: 'rejected', reason: { code: 'account_kv_unavailable', status: 503 } },
        { status: 'fulfilled', value: { body: 'Current' } },
        { status: 'rejected', reason: { code: 'account_kv_unavailable', status: 503 } },
      ]);
      expect(f.boundary.historyReads).toBe(1);

      const { default: axios } = await import('axios');
      const getHome = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation((url, config) => new URL(url).pathname === '/v1/artifacts'
        ? Promise.resolve({ status: 200, data: artifactListResponse(url,
          [f.artifactId, current.artifactId, f.otherId].map(id => f.artifacts.rows.get(id)!)) })
        : getHome(url, config));
      f.boundary.historyReads = 0;
      await expect(reader.list()).resolves.toMatchObject({ coverage: 'partial',
        items: [{ artifactId: current.artifactId, header: { title: 'Before' } }] });
      expect(f.boundary.historyReads).toBe(1);

      f.boundary.historyStatus = 200;
      await expect(reader.update({ artifactId: f.artifactId, expectedRevision: { headerVersion: Number(row.headerVersion), bodyVersion: Number(row.bodyVersion) },
        header, body: 'After', savedBy })).rejects.toMatchObject(refused);
      await expect(reader.readKeyholdingContent(f.artifactId)).rejects.toMatchObject(refused);
      f.artifacts.rows.set(f.artifactId, row);
      await expect(reader.readKeyholdingContent(f.artifactId)).resolves.toMatchObject({ body: 'Before' });
      f.boundary.historyReads = 0;
      await expect(reader.openAdmittedContent(f.artifacts.rows.get(f.otherId))).resolves.toMatchObject({
        body: 'Other', provenance: { savedBy: { kind: 'agent', accountId: savedBy.accountId } },
      });
      expect(f.boundary.historyReads).toBe(1);
      expect(f.artifacts.writes).toEqual([]);
    });
  });

  it('does not request Account currentness or history to open an unrecognized item with ordinary credentials', async () => {
    await withTempDir('artifact-ordinary-account-', async home => {
      const fixture = await retained(home);
      const { default: axios } = await import('axios');
      const current = await fixture.pairedStore.create({ header, body: 'Current', savedBy });
      fixture.boundary.currentness = fixture.account.originalCurrentness;
      const ordinary = fixture.store({ token: token('ordinary'), encryption: { type: 'legacy', secret: fixture.account.original } });
      const requestsBeforeRead = vi.mocked(axios.get).mock.calls.filter(([url]) => new URL(url).pathname === '/v1/account/encryption/currentness').length;
      fixture.boundary.historyReads = 0;
      const result = await ordinary.readMany([fixture.artifactId, current.artifactId]);
      expect(result[0]).toMatchObject({ status: 'fulfilled', value: { body: 'Before' } });
      const requestsAfterRead = vi.mocked(axios.get).mock.calls.filter(([url]) => new URL(url).pathname === '/v1/account/encryption/currentness').length;
      expect(requestsAfterRead - requestsBeforeRead).toBe(0);
      expect(fixture.boundary.historyReads).toBe(0);
    });
  });

  it('settles only Saved Secrets that need unavailable history and refreshes them on the next read', async () => {
    await withTempDir('saved-secret-recovery-history-', async home => {
      const fixture = await pairedHome(home);
      const credentials = fixture.restored;
      const { default: axios } = await import('axios');
      const getHome = vi.mocked(axios.get).getMockImplementation()!;
      const { hydrateSavedSecretCatalog } = await import('@/settings/secrets/savedSecretCatalogRead');
      const { createSavedSecretMaterializerFromSnapshotV1 } = await import('@/settings/secrets/savedSecretCatalog');
      const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
      const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
      const context = createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl: origin, isCurrent: async () => true,
        snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
          loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
      });
      const current = deriveSavedSecretOwnerKeyV1(fixture.account.contentRoot);
      const original = deriveSavedSecretOwnerKeyV1(deriveAccountContentRootV2(fixture.account.original));
      const row = (ownerKey: Uint8Array, value: string) => {
        const resourceId = makeOwnedSavedSecretIdV1(ownerKey, randomBytes);
        const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
        const content = { v: 1 as const, name: 'Owner key', kind: 'token' as const, value };
        return {
          resourceId, encryptionMode: 'plain', recipientEnvelope: null,
          entry: { ref, name: content.name, kind: content.kind, relationship: 'owner', source: 'shared_resource',
            ownerAccountId: accountId, revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
          storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content, ownerKeys: [ownerKey] }),
        };
      };
      const resources = [row(original, 'First'), row(current, 'Current'), row(original, 'Second')];
      vi.mocked(axios.get).mockImplementation(async (url, options) => new URL(url).pathname === SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1
        ? { status: 200, data: { resources } }
        : getHome(url, options));
      const read = async () => {
        await hydrateSavedSecretCatalog({ token: credentials.token, operationContext: context });
        const materializer = createSavedSecretMaterializerFromSnapshotV1(context.readSnapshot()!, { operationContext: context });
        return resources.map(resource => materializer.resolve(resource.entry.ref));
      };
      fixture.boundary.historyStatus = 503;
      const unavailable = { status: 'temporarily_unavailable',
        failureCause: { errorCode: 'account_kv_unavailable', httpStatus: 503 } };
      expect(await read()).toMatchObject([unavailable, { status: 'ready', value: 'Current' }, unavailable]);
      expect(fixture.boundary.historyReads).toBe(1);

      fixture.boundary.historyStatus = 200;
      expect(await read()).toMatchObject(['First', 'Current', 'Second'].map(value => ({ status: 'ready', value })));
      expect(fixture.boundary.historyReads).toBe(2);
    });
  });

  it('admits a saved approval result with its historical Account key and reads history only when needed', async () => {
    await withTempDir('rotated-approval-result-', async home => {
      const fixture = await pairedHome(home);
      const artifacts = createKeepingArtifactHome(accountId, {});
      fixture.boundary.artifacts = artifacts;
      const request = ApprovalRequestV2Schema.parse({
        v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'agent', sessionId: 'session' }, requestedSurface: 'agent',
        approval: { flow: 'deferred', result: 'required' },
        actionId: 'session.title.set', actionArgs: { sessionId: 'session', title: 'Reviewed' }, summary: 'Set title',
        decision: { kind: 'approve', decidedAtMs: 1, authority: 'present_user' },
        execution: { executedAtMs: 2, ok: true, result: { ok: true } },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', accountId,
          serverId: homeId, serverIdentityId: homeId, sessionId: 'session', machineId: 'machine',
          caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
          actionId: 'session.title.set', requestId: 'request' },
      });
      const body = JSON.stringify(request);
      const header = buildApprovalRequestArtifactHeaderV1(request);
      fixture.boundary.currentness = fixture.account.originalCurrentness;
      await fixture.originalStore.create({ artifactId: 'before', header, body });
      fixture.boundary.currentness = fixture.account.currentness;
      const reader = fixture.store(fixture.withoutOriginal);
      await reader.create({ artifactId: 'after', header, body });
      const readForPublication = (id: string) => reader.readForUpdate(id, {
        prepareRecipients: false, requireAccountApprovalKey: true,
      });
      expect(await readForPublication('after')).toMatchObject({ artifact: { body } });
      expect(fixture.boundary.historyReads).toBe(0);

      expect(await readForPublication('before')).toMatchObject({ artifact: { body } });
      expect(fixture.boundary.historyReads).toBe(1);
    });
  });

  it('restores, accepts proposals, and opens a first comment on shared Documents with retained keys', async () => {
    await withTempDir('rotated-shared-document-', async home => {
      const fixture = await pairedHome(home);
      const store = fixture.store(fixture.withoutOriginal);
      const { default: axios } = await import('axios');
      const getHome = vi.mocked(axios.get).getMockImplementation()!;
      const postHome = vi.mocked(axios.post).getMockImplementation()!;
      const recipient = await resolveVerifiedResourceRecipientV1({ ...fixture.account.originalCurrentness, homeId, accountId });
      if (!recipient) throw new Error('Expected the signed Document recipient');
      const key = new Uint8Array(32).fill(61);
      const provenanceKey = new Uint8Array(32).fill(62);
      const seal = (value: unknown, dataKey = key) => encodeBase64(encryptWithDataKey(value, dataKey));
      const open = (value: string, dataKey = key) => decryptWithDataKey(decodeBase64(value), dataKey);
      const wrap = async (dataKey: Uint8Array, purpose: 'artifact' | 'artifact-provenance') =>
        (await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient }, purpose, dataKey, randomBytes })).encryptedDataKey;
      const ownerAccountId = 'document-owner';
      const revision = { headerVersion: 2, bodyVersion: 3 };
      const stored = { ownerAccountId, access: 'admin', canManageGrants: true, encryptionMode: 'e2ee', ...revision,
        seq: 1, createdAt: 1, updatedAt: 1, body: seal({ body: 'Current' }), publicAudience: 'none',
        dataEncryptionKey: await wrap(key, 'artifact'), provenanceDataEncryptionKey: await wrap(provenanceKey, 'artifact-provenance') };
      const row = (id: string, kind: string) => ({ ...stored, id,
        header: seal(sealArtifactHeaderForV1({ kind, title: 'Shared note' }, { artifactId: id, ownerAccountId })) });
      const doc = row('doc', 'doc.v1');
      const canvas = row('canvas', 'design_work.v1');
      const proposalRef = { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'thread' }, messageId: 'proposal' } as const;
      const acceptedRevision = { ...revision, bodyVersion: 4 };
      const settled = { proposalRef, docEditProposalDispositionV1: { state: 'accepted', acceptedRevision,
        decidedBy: { accountId, atMs: 1 } } };
      const source = { sessionId: 'source', runId: 'run', machineId: 'machine', path: '/note', sha: 'a'.repeat(64) };
      const restoredFromBodyVersion = 1;
      const selected = { bodyVersion: restoredFromBodyVersion, body: seal({ body: 'Prior' }), createdAt: 1, sizeBytes: 16,
        provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: doc.id, bodyVersion: restoredFromBodyVersion,
          provenance: { savedBy, source }, sealReaders: seal, sealManagers: value => seal(value, provenanceKey) }) };
      const restoredRevision = { headerVersion: 3, bodyVersion: 4 };
      vi.mocked(axios.get).mockImplementation(async (url, config) => {
        switch (new URL(url).pathname) {
          case '/v1/artifacts/doc': return { status: 200, data: doc };
          case '/v1/artifacts/canvas': return { status: 200, data: canvas };
          case '/v1/artifacts/doc/revisions/1': return { status: 200, data: selected };
          default: return getHome(url, config);
        }
      });
      vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
        switch (new URL(url).pathname) {
          case '/v1/artifacts/read': return artifactReadResponse(body, id => id === doc.id ? doc : null);
          case '/v1/artifacts/doc/revisions/1/restore':
            if (!body || typeof body !== 'object' || !('provenance' in body) || typeof body.provenance !== 'string') {
              throw new Error('Expected the sealed provenance in the restore request');
            }
            expect(await openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: doc.id, bodyVersion: restoredRevision.bodyVersion,
              provenance: body.provenance, openReaders: open, openManagers: value => open(value, provenanceKey) }))
              .toEqual({ savedBy, source, restoredFromBodyVersion });
            return { status: 200, data: { success: true, ...restoredRevision } };
          case DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.accept:
            expect(open(DocEditAcceptTransportInputV1Schema.parse(body).preparation!.body)).toEqual({ body: 'Approved document' });
            return { status: 200, data: settled };
          case CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.accept:
            expect(open(CanvasEditAcceptTransportInputV1Schema.parse(body).preparation!.body)).toEqual({ body: 'Approved canvas' });
            return { status: 200, data: settled };
          default: return postHome(url, body, config);
        }
      });
      const context = { surface: 'cli', authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' } } as const;
      const proposal = { v: 1, target: { v: 1, ref: { serverId: 'home', artifactId: canvas.id },
        baseRevision: revision, frameId: 'desktop', frameRevision: 3, nodeId: 'copy' },
        operations: [{ op: 'set_text', nodeId: 'copy', text: 'Approved canvas' }] } as const;
      const readDiscussion = async () => ({ v: 1, serverId: 'home', discussionId: 'thread', hasMoreOlder: false,
        messageSeq: 1, incomplete: false, messages: [{
          id: proposalRef.messageId, discussionId: 'thread', messageRef: proposalRef, localId: 'draft', seq: 1, authorAccountId: ownerAccountId,
          content: { kind: 'canvas_edit_proposal', proposal }, accountActor: { v: 1, accountId: ownerAccountId, profile: null },
          producerV1: null, mentionedAccountIds: [], createdAt: 1, docEditProposalDispositionV1: { state: 'open' },
        }] });

      await expect.soft(store.revisions.restore({ artifactId: doc.id, bodyVersion: restoredFromBodyVersion, expectedRevision: revision, savedBy }))
        .resolves.toEqual({ ok: true, revision: restoredRevision });
      await expect.soft(store.decideDocEditProposal({ actionId: 'doc.edit.accept', input: { proposalRef, expectedRevision: revision,
        preparation: { doc: { ref: { kind: 'doc', serverId: 'home', artifactId: doc.id }, revision }, body: 'Approved document' } } }))
        .resolves.toEqual(settled);
      await expect.soft(store.decideCanvasEditProposal({ decision: 'accept', proposalRef, expectedRevision: revision }, context, readDiscussion,
        (_proposal, artifact) => { expect(artifact.body).toBe('Current'); return 'Approved canvas'; }))
        .resolves.toEqual(settled);
      await expect.soft(store.openCommentedItem(doc.id)).resolves.toEqual({ mode: 'e2ee', dataKey: key, ownerAccountId });
    });
  });

  it.each([header, { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: 'review-1', title: 'Before' }])('refreshes the owner\'s copies on the first edit, keeps the same keys, and lets a new person read after a share ($kind)', async header => {
    const contentPurpose = resolveArtifactDataKeyPurposeV1(header.kind);
    const libraryPurpose = header.kind === 'prompt_doc.v2' ? ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1 : contentPurpose;
    await withTempDir('rotated-artifact-write-', async home => {
      const f = await retained(home, header);
      const before = f.artifacts.rows.get(f.artifactId)!;
      expect(before.provenanceDataEncryptionKey).toEqual(expect.any(String));
      const read = await f.pairedStore.read(f.artifactId);
      expect(read).toMatchObject({ body: 'Before', provenance: { savedBy: agentAuthor } });
      expect(f.artifacts.writes).toEqual([]);

      expect(await f.pairedStore.update({ artifactId: f.artifactId, expectedRevision: read!.revision, header, body: 'After', savedBy: agentAuthor }))
        .toMatchObject({ ok: true });
      const after = f.artifacts.rows.get(f.artifactId)!;
      for (const [field, purpose] of [['dataEncryptionKey', libraryPurpose],
        ['provenanceDataEncryptionKey', 'artifact-provenance']] as const) {
        const key = await f.openAs(f.restored, after[field], purpose);
        expect(key).not.toBeNull();
        expect(key).toEqual(await f.openAs(f.original, before[field], purpose));
      }
      const reopened = await f.pairedStore.read(f.artifactId);
      expect(reopened).toMatchObject({ body: 'After', provenance: { savedBy: agentAuthor } });
      if (header.kind === 'prompt_doc.v2') expect(reopened?.authoredBy).toBe('account');
      expect(f.artifacts.keyCommits.map(commit => commit.map(envelope => envelope.recipientAccountId))).toEqual([[accountId]]);

      await expect(f.pairedStore.accessGrants.set({ artifactId: f.artifactId, principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' }))
        .resolves.not.toHaveProperty('preparation');
      expect(await f.store(f.carol.credentials).read(f.artifactId, { includeSharedAudience: false })).toMatchObject({ body: 'After', access: 'view' });
      expect(f.artifacts.keyCommits.slice(1).map(commit => commit.map(envelope => envelope.recipientAccountId))).toEqual([['carol']]);
    });
  });

  it('keeps an ordinary prompt copy ordinary after a recovery-key replacement', async () => {
    await withTempDir('rotated-ordinary-prompt-', async home => {
      const f = await retained(home);
      f.boundary.currentness = f.account.originalCurrentness;
      const { artifactId } = await f.originalStore.create({ header, body: 'Before', sealAsOwner: false });
      const key = await f.openAs(f.original, f.artifacts.rows.get(artifactId)!.dataEncryptionKey);
      expect(key).not.toBeNull();
      const second = await f.originalStore.create({ header, body: 'Another retained copy', sealAsOwner: false });
      f.boundary.currentness = f.account.currentness;
      const own = await f.pairedStore.create({ header, body: 'Current own prompt' });
      f.boundary.historyReads = 0;
      const [first, current, other] = await f.pairedStore.readMany([artifactId, own.artifactId, second.artifactId]);
      expect(f.boundary.historyReads).toBe(1);
      expect(current).toMatchObject({ status: 'fulfilled', value: { body: 'Current own prompt' } });
      expect(other).toMatchObject({ status: 'fulfilled', value: { body: 'Another retained copy' } });
      expect(first.status).toBe('fulfilled');
      const before = first.status === 'fulfilled' && first.value;
      if (!before) throw new Error('Expected the retained prompt');
      expect(before).not.toHaveProperty('authoredBy');
      expect(await f.pairedStore.update({ artifactId, expectedRevision: before.revision, header, body: 'After', savedBy }))
        .toMatchObject({ ok: true });
      const after = await f.pairedStore.read(artifactId);
      expect(after).toMatchObject({ body: 'After' });
      expect(after).not.toHaveProperty('authoredBy');
      expect(await f.openAs(f.restored, f.artifacts.rows.get(artifactId)!.dataEncryptionKey)).toEqual(key);
    });
  });

  it('reopens an own prompt across kind changes and opens its comment key before and after the edit', async () => {
    await withTempDir('artifact-kind-change-', async home => {
      const f = await retained(home);
      f.boundary.currentness = f.account.originalCurrentness;
      const { sealDiscussionArtifactWrappedKeyV1 } = await import('@happier-dev/protocol/discussions/taskKeys');
      const { openCliDiscussionKey } = await import('@/discussions/taskDiscussionKeys');
      const artifact = f.artifacts.rows.get(f.artifactId)!;
      const artifactKey = (await f.openAs(f.original, artifact.dataEncryptionKey, ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1))!;
      const discussionKey = new Uint8Array(32).fill(27);
      const id = 'prompt-comment';
      const wrappedDiscussionKey = await sealDiscussionArtifactWrappedKeyV1(id, discussionKey, artifactKey,
        async (value, key) => encodeBase64(encryptWithDataKey(value, key)));
      const anchorFor = (artifactId: string) => ({
        kind: 'doc', doc: { ref: { kind: 'doc', serverId: homeId, artifactId }, revision: { headerVersion: 1, bodyVersion: 1 } },
      }) as const;
      const comment = { id, encryptionMode: 'e2ee' as const, dataEncryptionKey: null,
        anchor: anchorFor(f.artifactId), artifactKey: { wrappedDiscussionKey, encryptedArtifactKey: String(artifact.dataEncryptionKey) } };
      const readComment = () => openCliDiscussionKey(f.original, comment);
      await expect(readComment()).resolves.toMatchObject({ dataKey: discussionKey });
      await expect(openCliDiscussionKey(f.original, { ...comment, anchor: anchorFor(f.otherId) }))
        .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });

      for (const kind of ['markdown', 'prompt_doc.v2']) {
        const previous = (await f.originalStore.read(f.artifactId))!;
        expect(await f.originalStore.update({ artifactId: f.artifactId, expectedRevision: previous.revision, header: { ...header, kind } }))
          .toMatchObject({ ok: true });
        // The Home projects the exact kind hint from the indexed kind on each read.
        const row = f.artifacts.rows.get(f.artifactId)!;
        f.artifacts.rows.set(f.artifactId, { ...row, kindHint: kind });
        const reopened = await f.originalStore.read(f.artifactId);
        expect(reopened).toMatchObject({ header: { kind }, body: 'Before' });
        if (kind === 'markdown') expect(reopened).not.toHaveProperty('authoredBy');
        else expect(reopened).toMatchObject({ authoredBy: 'account' });
        await expect(readComment()).resolves.toMatchObject({ dataKey: discussionKey });
      }
    });
  });

  it('renews a changed own prompt as an ID-bound copy after recovery-key replacement', async () => {
    await withTempDir('artifact-kind-change-renewal-', async home => {
      const f = await retained(home);
      f.boundary.currentness = f.account.originalCurrentness;
      const previous = await f.originalStore.read(f.artifactId);
      if (!previous) throw new Error('Expected the retained prompt');
      const changedHeader = { ...header, kind: 'markdown' };
      await expect(f.originalStore.update({ artifactId: f.artifactId, expectedRevision: previous.revision,
        header: changedHeader, body: 'Changed', savedBy })).resolves.toMatchObject({ ok: true });

      f.boundary.currentness = f.account.currentness;
      const current = await f.pairedStore.read(f.artifactId);
      if (!current) throw new Error('Expected the changed prompt');
      await expect(f.pairedStore.update({ artifactId: f.artifactId, expectedRevision: current.revision,
        header: changedHeader, body: 'Edited after recovery', savedBy })).resolves.toMatchObject({ ok: true });

      const row = f.artifacts.rows.get(f.artifactId)!;
      await expect(f.openAs(f.restored, row.dataEncryptionKey, ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1, f.artifactId))
        .resolves.not.toBeNull();
      await expect(f.openAs(f.restored, row.dataEncryptionKey, 'artifact', f.artifactId)).resolves.toBeNull();
      const secondDevice = f.store(f.withoutOriginal);
      await expect(secondDevice.read(f.artifactId, { prepareRecipients: false }))
        .resolves.toMatchObject({ body: 'Edited after recovery' });
    });
  });

  it('reads a Review\'s verdict texts without saving the owner\'s key copy again, which a new verdict text still does', async () => {
    await withTempDir('rotated-review-verdict-', async home => {
      const reviewHeader = { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: 'review-1', title: 'Before' };
      const f = await retained(home, reviewHeader);
      const { encodeBase64, encryptWithDataKey } = await import('@/api/encryption');
      const { executeCliReviewHumanAction } = await import('@/api/reviewHumanAction');
      const { REVIEW_HUMAN_ACTION_IDS_V1 } = await import('@happier-dev/protocol/actions/actionIds');
      const reviewId = f.artifactId;
      const key = (await f.openAs(f.original, f.artifacts.rows.get(reviewId)!.dataEncryptionKey, resolveArtifactDataKeyPurposeV1(reviewHeader.kind)))!;
      const verdict = { accountId, roundOrdinal: 1, verdict: 'approve', submittedAt: 1, revision: 1,
        content: { t: 'encrypted', c: encodeBase64(encryptWithDataKey({ reviewId, roundOrdinal: 1, accountId, revision: 1, body: 'Reads well' }, key)) } };
      const state = { reviewId, roundOrdinal: 1, requests: [], verdicts: [verdict], needsYou: { reviewId, roundOrdinal: 1,
        reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: true } };
      const run = (actionId: Parameters<typeof executeCliReviewHumanAction>[0]['actionId'], input: unknown) => executeCliReviewHumanAction({
        actionId, input, accountId, credentials: f.restored!, serverHttpBaseUrl: origin,
        request: async () => state, authorizationHeaders: async () => ({ Authorization: `Bearer ${f.restored!.token}` }) });
      for (const [actionId, input] of [[REVIEW_HUMAN_ACTION_IDS_V1.get, { reviewId }],
        [REVIEW_HUMAN_ACTION_IDS_V1.setReviewers, { reviewId, roundOrdinal: 1, reviewers: [] }]] as const) {
        expect((await run(actionId, input)).verdicts).toEqual([expect.objectContaining({ body: 'Reads well' })]);
      }
      expect(f.artifacts.keyCommits).toEqual([]);
      await run(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict, { reviewId, roundOrdinal: 1, verdict: 'approve', body: 'Still fine' });
      expect(f.artifacts.keyCommits.map(commit => commit.map(envelope => envelope.recipientAccountId))).toEqual([[accountId]]);
    });
  });

  it('shares an older Artifact before any edit', async () => {
    await withTempDir('rotated-artifact-share-', async home => {
      const f = await retained(home);
      await f.pairedStore.accessGrants.set({ artifactId: f.otherId, principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' });
      expect(await f.store(f.carol.credentials).read(f.otherId, { includeSharedAudience: false })).toMatchObject({ body: 'Other' });
    });
  });
  it('keeps what an older header says about its item, and still delivers to the people recorded before the replacement', async () => {
    await withTempDir('rotated-artifact-record-', async home => {
      const f = await retained(home);
      const { editItemShares } = await import('@/api/client/readShareRecord');
      f.boundary.currentness = f.account.originalCurrentness;
      await editItemShares({ credentials: { token: token('original'), encryption: { type: 'legacy', secret: f.account.original } }, serverBaseUrl: origin }, 'artifact',
        document => shareArtifactWithV1(document, f.artifactId, { kind: 'account', accountId: 'carol' }));
      f.boundary.currentness = f.account.currentness;
      const read = (await f.pairedStore.read(f.artifactId))!;
      expect(read.header).not.toHaveProperty('sealedFor');
      expect(await f.pairedStore.update({ artifactId: f.artifactId, expectedRevision: read.revision, header, body: 'After', savedBy })).toMatchObject({ ok: true });
      const { decodeBase64, decryptWithDataKey } = await import('@/api/encryption');
      const row = f.artifacts.rows.get(f.artifactId)!;
      const dataKey = await f.openAs(f.restored, row.dataEncryptionKey, ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1);
      expect(dataKey).not.toBeNull();
      expect(decryptWithDataKey(decodeBase64(String(row.header)), dataKey!)).toMatchObject({ sealedFor: { artifactId: f.artifactId } });
      f.artifacts.grant('carol');
      await f.pairedStore.prepareRecipients([f.artifactId, f.otherId]);
      expect([...f.artifacts.envelopes.keys()]).toEqual([`${f.artifactId}:carol`]);
    });
  });

  it('shares an older Artifact through its folder before any edit', async () => {
    await withTempDir('rotated-folder-share-', async home => {
      const f = await retained(home);
      const result = await f.pairedStore.executeSharedFolderAction(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setGrant,
        { folderId: 'retained', principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' },
        { keyholder: true, shares: editSharedFolderV1({ ...emptyItemSharesV1('artifact'), items: [f.artifactId, f.otherId].map(id => ({ id, folderId: 'retained', audience: EMPTY_ITEM_SHARE_AUDIENCE_V1 })) },
          'retained', entry => ({ ...entry, audience: { ...entry.audience, accountIds: ['carol'] } })) });
      expect(result).toHaveProperty('keyPreparation', { preparedPairs: 2, skippedPlain: 0, failedArtifactIds: [] });
      expect(await f.store(f.carol.credentials).read(f.otherId, { includeSharedAudience: false })).toMatchObject({ body: 'Other' });
    });
  });
});

describe('accountArtifactStore private source ids through the Home recovery history', () => {
  it('reaches the original Artifacts from a re-paired terminal after two replacements, with one history read per operation', async () => {
    await withTempDir('rotated-source-ids-', async home => {
      const { boundary, withoutOriginal, store, originalStore, pairedStore } = await pairedHome(home);

      // Each operation derives its ids once; a sign-in that holds the original key needs no history.
      const ids = async (target: ReturnType<typeof store>) => {
        boundary.artifactIds.length = 0;
        const sourceId = await target.resolvePrivateSourceId('approval-occurrence');
        const returnedId = await target.resolveCreateSourceId('returned-file');
        await expect(target.writeNotice(resolvedNotice)).rejects.toBe(request);
        await target.readOpenServiceHealthNotices({ accountId, subjects: [...subjects] });
        return { sourceId, returnedId, requests: boundary.artifactIds.map(batch => [...batch]) };
      };
      const before = await ids(originalStore);
      expect(boundary.historyReads).toBe(0);
      expect(before.requests.at(-1)).toHaveLength(2);
      await expect(ids(pairedStore)).resolves.toEqual(before);
      expect(boundary.historyReads).toBe(0);
      await expect(ids(store(withoutOriginal))).resolves.toEqual(before);
      expect(boundary.historyReads).toBe(4);

      // No authorized original history: the typed cause, and no Artifact request.
      boundary.artifactIds.length = 0;
      boundary.historyStatus = 403;
      await expect(store(withoutOriginal).writeNotice(resolvedNotice))
        .rejects.toMatchObject({ code: 'not_authenticated', response: { status: 403 } });
      boundary.historyStatus = 404;
      await expect(store(withoutOriginal).writeNotice(resolvedNotice)).rejects.toMatchObject({ code: 'account_kv_unavailable', status: 404 });
      boundary.historyStatus = 200;
      boundary.servedHome = 'srv_00000000000000000000000000000000';
      await expect(store(withoutOriginal).writeNotice(resolvedNotice)).rejects.toMatchObject({ code: 'account_kv_unavailable', status: 404 });
      boundary.servedHome = homeId;
      const apiToken = Object.defineProperty({ ...withoutOriginal }, 'credentialProvenance', { value: 'api_token' });
      await expect(store(apiToken).writeNotice(resolvedNotice)).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
      expect(boundary.artifactIds).toEqual([]);
      expect(boundary.historyReads).toBe(7);
    });
  });

  it('creates an absent notice under the original id after a creation conflict, on one history read', async () => {
    await withTempDir('rotated-notice-create-', async home => {
      const { boundary, store, withoutOriginal, originalStore } = await pairedHome(home);
      await expect(originalStore.writeNotice(openNotice)).rejects.toBe(request);
      const [[originalId]] = boundary.artifactIds;

      // Absent when the operation reads it, present when creation checks it once, then absent again.
      const reads = new Map<string, number>();
      boundary.rowReads = artifactId => {
        const read = (reads.get(artifactId) ?? 0) + 1;
        reads.set(artifactId, read);
        return read === 2
          ? { status: 200, data: { id: artifactId, header: 'sealed', body: 'sealed', dataEncryptionKey: 'sealed',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, publicAudience: 'none',
            ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee' } }
          : { status: 404, data: {} };
      };
      boundary.artifactIds.length = 0;
      await expect(store(withoutOriginal).writeNotice(openNotice)).rejects.toBe(created);
      expect(reads.get(originalId!)).toBe(4);
      expect(new Set(boundary.artifactIds.flat())).toEqual(new Set([originalId]));
      expect(boundary.createdIds).toEqual([originalId]);
      expect(boundary.historyReads).toBe(1);
    });
  });
});
