import { admitAccountWritePolicy } from '../../crypto/accountScopedCipher.js';
import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createPluginCollectionSharingClientV1, type PluginCollectionSharingClientOptionsV1 } from './collectionSharingClientV1.js';
import { createActionExecutor } from '../../actions/actionExecutor.js';
import { CHANNEL_DELIVERIES_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '../../actions/channelManagementActionIdsV1.js';
import { createPluginCollectionSharingActionExecuteV1 } from './collectionSharingActionsV1.js';
import { PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1 } from './collectionSharingActionIdsV1.js';
import { normalizePluginAccountCollectionContractV1, type PluginCollectionMutationErrorV1 } from './collectionsV1.js';
import { encodePluginCollectionLogicalValueV1 } from './collectionLogicalCodecV1.js';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from './collectionQueryWireV1.js';
import { PluginCollectionSharingCommitKeysRequestV1Schema, PluginCollectionSharingListRequestV1Schema, PluginCollectionSharingPutRequestV1Schema, PluginCollectionSharingSetGrantRequestV1Schema, type PluginCollectionSharingResourceV1 } from './collectionSharingV1.js';
import { signAccountContentKeyBindingV1 } from '../../crypto/accountContentKeyBindingV1.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { openEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { computeContentPublicKeyFingerprint } from '../../machines/identity/contentPublicKeyFingerprint.js';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '../../crypto/accountPqEnrollment.js';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1, deriveDataKeySelfWrappingKeyV1 } from '../../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../../crypto/xWingDraft11.js';
import { createItemShareStoreV1 } from '../../teams/itemShareRecordV1.js';
import type { ItemShareRecordHost } from '../../teams/itemSharePressV1.js';
import { sealCollectionResourceKeyCiphertext } from '../../crypto/accountScopedCipher.js';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1, projectVerifiedOtherResourceRecipientV1 } from '../../teams/resourceRecipientKeyPreparationV1.js';

const contract = normalizePluginAccountCollectionContractV1({ pluginId: 'example.documents', contribution: {
  id: 'documents', schemaVersion: 1, rowIdField: 'id', identityFields: [],
  schema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, note: { type: 'string' } },
    required: ['id', 'title', 'note'], additionalProperties: false },
  serverReadable: ['title'], indexes: [{ id: 'title', fields: [{ field: 'title', direction: 'asc' }] }],
  uiQueries: [], relations: [], migrations: [],
} });
type Document = Readonly<{ id: string; title: string; note: string }>;
const historicalWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
const valid = (value: unknown): value is Document => value !== null && typeof value === 'object'
  && 'id' in value && typeof value.id === 'string' && 'title' in value && typeof value.title === 'string'
  && 'note' in value && typeof value.note === 'string';
function recipient(accountId: string) {
  const signingSecret = randomBytes(32), signingPublic = ed25519.getPublicKey(signingSecret);
  const secret = randomBytes(32), publicKey = x25519.getPublicKey(secret);
  return { secret, row: { recipientAccountId: accountId, contentKey: { status: 'available' as const,
    accountSigningPublicKey: bytesToHex(signingPublic), contentPublicKey: encodeBase64(publicKey),
    contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
      accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey: publicKey })) },
    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey), encryptedDataKey: null,
    recipientContentPublicKeyFingerprint: null } };
}

function openSelfCollectionKey(envelope: string, root: Uint8Array): Uint8Array | null {
  const selfWrappingKey = deriveDataKeySelfWrappingKeyV1(root, 'collection');
  try { return openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope), selfWrappingKey }); }
  finally { selfWrappingKey.fill(0); }
}

async function enrolledRecipient(homeId: string, accountId: string, recoverySecret: Uint8Array) {
  const ed25519Pk = encodeBase64(ed25519.getPublicKey(recoverySecret), 'base64url');
  const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
  const captured: { enrollment?: AccountPqEnrollmentV1 } = {};
  await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret, randomBytes, credentialIsCurrent: async () => true,
    mutate: async request => {
      if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
      const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
      captured.enrollment = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
      return { status: 'enrolled', enrollment: captured.enrollment };
    } });
  if (!captured.enrollment) throw new Error('Missing enrolled Account recipient');
  const current = projectVerifiedOtherResourceRecipientV1(captured.enrollment.binding);
  return {
    key: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret))),
    row: { ...recipient(accountId).row, signedXWingRecipient: captured.enrollment, recipientEd25519Pk: ed25519Pk,
      contentPublicKeyFingerprint: current.bindingFingerprint },
  };
}

/** One Account's own record of shared Collection items, in memory at the Account KV boundary. */
function shareRecord() {
  let row = { value: null as unknown, version: 0 };
  const store = createItemShareStoreV1('collection', { read: async () => row, compareAndSet: async (value, version) => {
    if (version !== row.version) return { success: false, ...row };
    row = { value, version: version + 1 };
    return { success: true, version: row.version };
  } });
  return { host: { mode: 'e2ee', accountId: null, store } as const, audience: async () => (await store.read()).items.map(item => item.audience) };
}

describe('Collection sharing client through authenticated transport', () => {
  it('narrows the encrypted owner record once before asking Home to withdraw the page', async () => {
    const rowIds = ['first', 'second'];
    const recordId = (rowId: string) => JSON.stringify([contract.pluginId, contract.collectionId, rowId]);
    let row = { version: 1, value: {
      v: 1, kind: 'item_shares', itemKind: 'collection',
      items: [...rowIds, 'outside'].map(id => ({ id: recordId(id),
        audience: { accountIds: ['direct'], teamIds: ['team'], groupIds: ['group'] } })),
    } as unknown };
    const store = createItemShareStoreV1('collection', {
      read: async () => row,
      compareAndSet: async (value, version) => {
        expect(version).toBe(row.version);
        row = { value, version: version + 1 };
        return { success: true, version: row.version };
      },
    });
    let requests = 0;
    const client = createPluginCollectionSharingClientV1<Document>({
      accountId: 'owner', accountMode: 'e2ee', contract, isValidLogicalValue: valid,
      parseStoredLogicalValue: value => valid(value) ? value : null, requireCurrent: () => {},
      openShareRecord: async () => ({ mode: 'e2ee', accountId: 'owner', store }),
      crypto: { accountMaterial: null, randomBytes, readWritePolicy: async () => historicalWritePolicy,
        sealOwnDataKey: () => { throw new Error('withdrawal must not seal a key'); }, openKey: async () => null },
      request: async (path, body) => {
        requests += 1;
        expect(path).toBe('/v1/plugins/data/sharing/revoke-team-grants');
        expect(body).toEqual({ ownerAccountId: 'owner', pluginId: contract.pluginId, collectionId: contract.collectionId, rowIds });
        expect(row.version).toBe(2);
        expect((await store.read()).items).toEqual([
          ...rowIds.map(id => ({ id: recordId(id), audience: { accountIds: ['direct'], teamIds: [], groupIds: [] } })),
          { id: recordId('outside'), audience: { accountIds: ['direct'], teamIds: ['team'], groupIds: ['group'] } },
        ]);
        return { status: 200, body: { changed: requests === 1 } };
      },
    });
    await expect(client.revokeTeamGrants(rowIds)).resolves.toEqual({ changed: true });
    await expect(client.revokeTeamGrants(rowIds)).resolves.toEqual({ changed: false });
    expect(requests).toBe(2);
    expect(row.version).toBe(2);
  });

  it.each(['no current key', 'a key this device does not hold'] as const)('refuses to promote an encrypted Collection row when the Home names %s for the owner', async named => {
    const homeId = 'srv_12345678901234567890123456789012';
    const ownerSecret = randomBytes(32);
    const owner = named === 'no current key' ? recipient('owner') : await enrolledRecipient(homeId, 'owner', randomBytes(32));
    const peer = named === 'no current key' ? recipient('peer') : await enrolledRecipient(homeId, 'peer', randomBytes(32));
    const own = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(ownerSecret)));
    const material = { type: 'legacy' as const, secret: randomBytes(32) };
    const value = { id: 'document', title: 'Visible title', note: 'Private note' };
    const encoded = encodePluginCollectionLogicalValueV1({
      contract, isValidLogicalValue: valid, value, encryptionMode: 'e2ee', material, writePolicy: historicalWritePolicy, randomBytes,
    });
    if (encoded.status !== 'encoded') throw new Error(encoded.reason);
    const address = { ownerAccountId: 'owner', pluginId: contract.pluginId, collectionId: contract.collectionId,
      rowId: 'document', access: 'owner', encryptionMode: 'e2ee' };
    const mutations: unknown[] = [];
    const client = createPluginCollectionSharingClientV1<Document>({
      accountId: 'owner', accountMode: 'e2ee', contract, isValidLogicalValue: valid,
      parseStoredLogicalValue: input => valid(input) ? input : null,
      openShareRecord: async () => shareRecord().host, readHomeId: () => homeId, requireCurrent: () => {}, crypto: { accountMaterial: material, readWritePolicy: async () => historicalWritePolicy, randomBytes,
        sealOwnDataKey: () => { throw new Error('Unverified owner copy'); },
        openKey: async () => null, readOwnXWingPublicKey: async () => own.publicKey },
      request: async (path, body) => {
        if (path.endsWith('/census')) return { status: 200, body: {
          ...address, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [owner.row, peer.row],
        } };
        if (path.endsWith('/set-grant')) {
          mutations.push(PluginCollectionSharingSetGrantRequestV1Schema.parse(body));
          return { status: 200, body: { changed: true } };
        }
        return { status: 200, body: { ...address, encryptedDataKey: null,
          row: { rowId: encoded.rowId, content: encoded.content, projection: encoded.projection, revision: 1 } } };
      },
    });
    const grant = client.setGrant('document', {
      principal: { kind: 'account', accountId: 'peer' }, accessLevel: 'edit', expectedRevision: 1,
    });
    {
      await expect(grant).rejects.toMatchObject({ code: 'recipient_key_unavailable', outcome: 'refused' });
      expect(mutations).toEqual([]);
    }
  });

  it.each([
    { error: 'collection_quota_exceeded' },
    { error: 'collection_quota_incompatible', dimension: 'maxRowEncodedBytes', effectiveMaximum: 4096 },
  ] satisfies PluginCollectionMutationErrorV1[])('preserves the canonical Collection quota refusal and recovery details on a shared edit: $error', async refusal => {
    const value = { id: 'document', title: 'Visible title', note: 'Private note' };
    const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: valid, value,
      encryptionMode: 'plain', material: null, writePolicy: null, randomBytes });
    if (encoded.status !== 'encoded') throw new Error(encoded.reason);
    const client = createPluginCollectionSharingClientV1<Document>({ accountId: 'peer', accountMode: 'plain', contract,
      isValidLogicalValue: valid, parseStoredLogicalValue: input => valid(input) ? input : null,
      openShareRecord: async () => ({ mode: 'plain' }), requireCurrent: () => {}, crypto: { accountMaterial: null, readWritePolicy: async () => admitAccountWritePolicy({ mode: 'plain' }), randomBytes, openKey: async () => null, sealOwnDataKey: () => { throw new Error('Plain Account'); } },
      request: async path => path.endsWith('/put')
        ? { status: 409, body: refusal }
        : { status: 200, body: { ownerAccountId: 'owner', pluginId: contract.pluginId,
          collectionId: contract.collectionId, rowId: 'document', access: 'edit', encryptionMode: 'plain',
          encryptedDataKey: null, row: { rowId: 'document', revision: 1, content: encoded.content, projection: encoded.projection } } },
    });
    await expect(client.put({ ownerAccountId: 'owner', value, expectedRevision: 1 }))
      .rejects.toMatchObject({ code: refusal.error, outcome: 'refused', details: refusal });
  });

  it('refuses a response addressed to a different owner before exposing its value', async () => {
    const value = { id: 'document', title: 'Visible title', note: 'Private note' };
    const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: valid, value,
      encryptionMode: 'plain', material: null, writePolicy: null, randomBytes });
    if (encoded.status !== 'encoded') throw new Error(encoded.reason);
    const client = createPluginCollectionSharingClientV1<Document>({ accountId: 'peer', accountMode: 'plain', contract,
      isValidLogicalValue: valid, parseStoredLogicalValue: input => valid(input) ? input : null,
      openShareRecord: async () => ({ mode: 'plain' }), requireCurrent: () => {}, crypto: { accountMaterial: null, readWritePolicy: async () => admitAccountWritePolicy({ mode: 'plain' }), randomBytes, openKey: async () => null, sealOwnDataKey: () => { throw new Error('Plain Account'); } },
      request: async () => ({ status: 200, body: { ownerAccountId: 'other-owner', pluginId: contract.pluginId,
        collectionId: contract.collectionId, rowId: 'document', access: 'view', encryptionMode: 'plain',
        encryptedDataKey: null, row: { rowId: 'document', revision: 1, content: encoded.content, projection: encoded.projection } } }),
    });
    await expect(client.get({ ownerAccountId: 'owner', rowId: 'document' }))
      .rejects.toMatchObject({ code: 'collection_content_unavailable' });
  });

  it.each(['plain', 'e2ee', 'retained-e2ee'] as const)('preserves Team scope while sharing, listing, editing, and revoking %s content', async source => {
    const homeId = 'srv_12345678901234567890123456789012';
    const mode = source === 'plain' ? 'plain' as const : 'e2ee' as const;
    const predecessor = source === 'retained-e2ee' ? randomBytes(32) : null;
    const ownerSecret = randomBytes(32);
    const peerSecret = randomBytes(32);
    const material = { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(ownerSecret) };
    const recipients = mode === 'e2ee' ? await Promise.all([
      enrolledRecipient(homeId, 'owner', ownerSecret), enrolledRecipient(homeId, 'peer', peerSecret),
    ]) : [];
    const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: 12 });
    const value = { id: 'document', title: 'Visible title', note: 'Private note' };
    const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: valid, value,
      encryptionMode: mode, material: predecessor ? { type: 'contentRoot', contentRoot: predecessor } : mode === 'e2ee' ? material : null,
      writePolicy, randomBytes });
    if (encoded.status !== 'encoded') throw new Error(encoded.reason);
    let resource: PluginCollectionSharingResourceV1 = { ownerAccountId: 'owner', pluginId: contract.pluginId,
      collectionId: contract.collectionId, rowId: 'document', access: 'owner', encryptionMode: mode,
      encryptedDataKey: null, row: { rowId: 'document', revision: 1, content: encoded.content, projection: encoded.projection } };
    let revoked = false;
    let peerAccess: 'view' | 'edit' = 'edit';
    let retiredPeer: (typeof recipients)[number] | undefined;
    const peerOpenedKeys: Uint8Array[] = [];
    const wraps = new Map<string, string>();
    const bodies: unknown[] = [];
    const historyReads: string[] = [];
    const ownerOpenings: string[] = [];
    let retiredOwner: Uint8Array | undefined;
    const historyRefusal = Object.assign(new Error('Account sign-in expired'), { code: 'not_authenticated' });
    let refuseHistory = false;
    const ownerRecord = shareRecord();
    const options = (accountId: 'owner' | 'peer'): PluginCollectionSharingClientOptionsV1<Document> => ({ accountId, accountMode: mode,
      openShareRecord: async () => mode === 'plain' ? { mode } as const : accountId === 'owner' ? ownerRecord.host : shareRecord().host, readHomeId: () => homeId, contract, isValidLogicalValue: valid,
      parseStoredLogicalValue: (input: unknown) => valid(input) ? input : null,
      requireCurrent: () => {},
      crypto: { accountMaterial: accountId === 'owner' && mode === 'e2ee' ? material : null, readWritePolicy: async () => writePolicy, randomBytes,
        sealOwnDataKey: dataKey => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
          purpose: 'collection', dataKey, randomBytes,
          contentRoot: accountId === 'owner' ? material.contentRoot : deriveAccountContentRootV2(peerSecret),
        })),
        readPredecessorHistory: async () => {
          historyReads.push(accountId);
          if (refuseHistory) throw historyRefusal;
          return accountId === 'owner' && predecessor
            ? { predecessorContentRoots: [Uint8Array.from(retiredOwner ?? predecessor)], legacyContentKey: randomBytes(32) }
            : accountId === 'peer' && retiredPeer
              ? { predecessorContentRoots: [deriveAccountContentRootV2(peerSecret)], legacyContentKey: Uint8Array.from(peerSecret) }
              : null;
        },
        readOwnXWingPublicKey: async () => recipients.find(({ row }) => row.recipientAccountId === accountId)?.key.publicKey,
        openKey: async (envelope, history) => {
          if (accountId === 'owner') ownerOpenings.push(envelope);
          if (accountId === 'peer' && retiredPeer && await history?.read()) {
            const key = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope),
              purpose: 'collection', recipient: retiredPeer.key, kem: await loadXWingDraft11() });
            if (key) { peerOpenedKeys.push(key); return { dataKey: key, historical: true as const }; }
          }
          if (accountId === 'owner') {
            const current = openSelfCollectionKey(envelope, material.contentRoot);
            if (current) return { dataKey: current, authoredBy: 'account' as const };
            if (history && retiredOwner && await history.read()) {
              const historical = openSelfCollectionKey(envelope, retiredOwner);
              if (historical) return { dataKey: historical, authoredBy: 'account' as const, historical: true as const };
            }
            return null;
          }
          const recipient = recipients.find(({ row }) => row.recipientAccountId === accountId);
          const key = recipient ? openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope),
            purpose: 'collection', recipient: recipient.key, kem: await loadXWingDraft11() }) : null;
          return key ? { dataKey: key } : null;
        } },
      request: async (path: string, body: unknown) => {
        if (accountId === 'peer' && revoked) return { status: 404, body: { error: 'collection_unavailable' } };
        if (path.endsWith('/census')) return { status: 200, body: {
          ownerAccountId: 'owner', pluginId: contract.pluginId, collectionId: contract.collectionId,
          rowId: 'document', access: 'owner', encryptionMode: mode,
          dataEncryptionKey: wraps.get('owner') ?? null, callerDataEncryptionKey: wraps.get(accountId) ?? null,
          recipients: recipients.map(({ row }) => ({ ...row, encryptedDataKey: wraps.get(row.recipientAccountId) ?? null,
            recipientContentPublicKeyFingerprint: wraps.has(row.recipientAccountId) ? row.contentPublicKeyFingerprint : null })),
        } };
        if (path.endsWith('/set-grant')) {
          const parsed = PluginCollectionSharingSetGrantRequestV1Schema.parse(body);
          bodies.push(parsed);
          if (parsed.expectedRevision !== resource.row.revision) return { status: 409, body: { error: 'collection_revision_conflict' } };
          if (parsed.promotion) {
            resource = { ...resource, row: { ...resource.row, revision: resource.row.revision + 1, content: parsed.promotion.content } };
            for (const wrap of [parsed.promotion.ownerKeyEnvelope, ...parsed.promotion.recipientKeyEnvelopes]) wraps.set(wrap.recipientAccountId, wrap.encryptedDataKey);
          }
          return { status: 200, body: { changed: true } };
        }
        if (path.endsWith('/commit-keys')) {
          const { recipientKeyEnvelopes } = PluginCollectionSharingCommitKeysRequestV1Schema.parse(body);
          for (const wrap of recipientKeyEnvelopes) wraps.set(wrap.recipientAccountId, wrap.encryptedDataKey);
          return { status: 200, body: {
            appliedRecipientAccountIds: recipientKeyEnvelopes.map(wrap => wrap.recipientAccountId),
            skippedRecipientAccountIds: [],
          } };
        }
        if (path.endsWith('/revoke-grant')) { revoked = true; return { status: 200, body: { changed: true } }; }
        if (path.endsWith('/put')) {
          if (accountId === 'peer' && peerAccess === 'view') throw new Error('Viewer attempted a write');
          const parsed = PluginCollectionSharingPutRequestV1Schema.parse(body);
          if (parsed.expectedRevision !== resource.row.revision)
            return { status: 409, body: { error: 'collection_revision_conflict' } };
          resource = { ...resource, row: { ...resource.row, revision: resource.row.revision + 1,
            content: parsed.content, projection: parsed.projection } };
        }
        const projected = { ...resource, access: accountId === 'owner' ? 'owner' : peerAccess, encryptedDataKey: wraps.get(accountId) ?? null };
        if (path.endsWith('/shared-with-me')) {
          const selected = PluginCollectionSharingListRequestV1Schema.parse(body);
          return { status: 200, body: {
            resources: selected.sharedWithTeamId === 'selected-team' ? [{ ...projected, sharedWithTeamScope: 'group' }] : [],
            nextCursor: selected.query?.prefix[0] === value.title ? 'another-index-page' : null,
            ...(selected.query?.index === PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 ? { changeCursor: 7 } : {}),
          } };
        }
        return { status: 200, body: projected };
      },
    });
    const ownerClient = createPluginCollectionSharingClientV1<Document>(options('owner'));
    const peerClient = createPluginCollectionSharingClientV1<Document>(options('peer'));
    const grant = { principal: { kind: 'account', accountId: 'peer' }, accessLevel: 'edit', expectedRevision: 1 } as const;
    if (predecessor) {
      await expect(ownerClient.get({ ownerAccountId: 'owner', rowId: 'document' })).resolves.toMatchObject({ value });
      refuseHistory = true;
      await expect(ownerClient.setGrant('document', grant)).rejects.toBe(historyRefusal);
      expect(bodies).toEqual([]);
      expect(wraps.size).toBe(0);
      refuseHistory = false;
    }
    await expect(ownerClient.setGrant('document', grant)).resolves.toEqual({ changed: true });
    const originalEnvelope = wraps.get('owner');
    if (originalEnvelope) {
      if (predecessor) {
        retiredOwner = material.contentRoot.slice();
        const newSecret = randomBytes(32);
        material.contentRoot.set(deriveAccountContentRootV2(newSecret));
        recipients[0] = await enrolledRecipient(homeId, 'owner', newSecret);
      }
      const before = ownerOpenings.length;
      await expect(ownerClient.setGrant('document', { ...grant, expectedRevision: resource.row.revision }))
        .resolves.toEqual({ changed: true });
      const currentEnvelope = wraps.get('owner');
      expect(readEncryptedDataKeyEnvelopeV1Base64Tag(currentEnvelope!)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
      expect(readEncryptedDataKeyEnvelopeV1Base64Tag(wraps.get('peer')!)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
      if (predecessor) expect(currentEnvelope).not.toBe(originalEnvelope);
      const openings = ownerOpenings.slice(before);
      expect(openings).toHaveLength(predecessor ? 2 : 1);
      expect(openings[0] === originalEnvelope).toBe(true);
      if (predecessor) expect(openings[1] === currentEnvelope).toBe(true);
    }
    const shared = await peerClient.get({ ownerAccountId: 'owner', rowId: 'document' });
    expect(shared).toMatchObject({ ownerAccountId: 'owner', access: 'edit', value });
    const executor = createActionExecutor({ pluginCollectionSharingAction: createPluginCollectionSharingActionExecuteV1({
      resolveClient: async () => peerClient,
    }) });
    const { pluginId, collectionId, schemaVersion, contractDigest } = contract;
    const collectionRef = { pluginId, collectionId, schemaVersion, contractDigest };
    const listId = PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1.list;
    await expect(executor.execute(listId, { collectionRef, sharedWithTeamId: 'selected-team' },
      { surface: 'ui', authority: 'present_user' })).resolves.toEqual({
      ok: true, result: { rows: [{ ...shared, sharedWithTeamScope: 'group' }] },
    });
    await expect(executor.execute(listId, { collectionRef, sharedWithTeamId: 'selected-team',
      query: { index: 'title', prefix: [value.title], order: 'asc' } },
      { surface: 'ui', authority: 'present_user' })).resolves.toEqual({
      ok: true, result: { rows: [{ ...shared, sharedWithTeamScope: 'group' }], nextCursor: 'another-index-page' },
    });
    const recency = { sharedWithTeamId: 'selected-team',
      query: { index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' as const } };
    await expect(peerClient.sharedWithMe(recency)).resolves.toEqual({
      rows: [{ ...shared, sharedWithTeamScope: 'group' }], changeCursor: 7,
    });
    await expect(executor.execute(listId, { collectionRef, ...recency },
      { surface: 'ui', authority: 'present_user' })).resolves.toEqual({
      ok: true, result: { rows: [{ ...shared, sharedWithTeamScope: 'group' }] },
    });
    await expect(executor.execute(listId, { collectionRef, sharedWithTeamId: 'another-team' },
      { surface: 'ui', authority: 'present_user' })).resolves.toEqual({ ok: true, result: { rows: [] } });
    if (predecessor) {
      retiredPeer = recipients[1];
      recipients[1] = await enrolledRecipient(homeId, 'peer', randomBytes(32));
      peerAccess = 'view';
      await expect(peerClient.put({ ownerAccountId: 'owner', value, expectedRevision: shared.revision }))
        .rejects.toMatchObject({ code: 'collection_content_unavailable' });
      expect(resource.row.revision).toBe(shared.revision);
      peerAccess = 'edit';
    }
    const updated = { ...value, note: 'Edited privately' };
    const edited = await peerClient.put({ ownerAccountId: 'owner', value: updated, expectedRevision: shared.revision });
    expect(edited).toMatchObject({ revision: shared.revision + 1, value: updated });
    await expect(ownerClient.get({ ownerAccountId: 'owner', rowId: 'document' })).resolves.toMatchObject({ value: updated });
    await expect(peerClient.put({ ownerAccountId: 'owner', value, expectedRevision: shared.revision })).rejects.toMatchObject({ code: 'collection_revision_conflict' });
    await ownerClient.revokeGrant('document', { principal: { kind: 'account', accountId: 'peer' } });
    await expect(peerClient.get({ ownerAccountId: 'owner', rowId: 'document' })).rejects.toMatchObject({ code: 'collection_unavailable' });
    await expect(ownerClient.get({ ownerAccountId: 'owner', rowId: 'document' })).resolves.toMatchObject({ value: updated });
    expect(historyReads).toEqual(predecessor ? ['owner', 'owner', 'owner', 'owner', 'peer', 'peer'] : []);
    if (retiredPeer) {
      expect(peerOpenedKeys).toHaveLength(2);
      expect(peerOpenedKeys.every(key => key.every(byte => byte === 0))).toBe(true);
    }
    if (mode === 'plain') expect(wraps.size).toBe(0);
    else {
      expect(wraps.size).toBe(2);
      expect(JSON.stringify(bodies)).not.toContain('Private note');
      expect(resource.row.content).toMatchObject({ t: 'encrypted', k: 'collection' });
    }
  });
});

describe('whom a Collection item\'s key reaches', () => {
  const homeId = 'srv_12345678901234567890123456789012';
  const people = ['ada', 'bob', 'cem', 'eve'] as const;
  type Person = typeof people[number];
  type StoredRow = { row: PluginCollectionSharingResourceV1['row']; wraps: Map<string, string>; editors: Person[] };
  const document = (id: string): Document => ({ id, title: `Title of ${id}`, note: `Note of ${id}` });

  /** Ada's Home with two encrypted rows. `audience` is what the Home says about who may read them. */
  async function createHome({ linked = false, collection = contract } = {}) {
    const secrets = new Map(people.map(person => [person, randomBytes(32)] as const));
    const recipients = new Map(await Promise.all(people.map(async person => [person, await enrolledRecipient(homeId, person, secrets.get(person)!)] as const)));
    const writePolicy = linked ? historicalWritePolicy : admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 12 });
    const linkedMaterial = { type: 'dataKey' as const, machineKey: randomBytes(32) };
    const storageMaterial = (person: Person) => linked && person === 'ada' ? linkedMaterial : material(person);
    const sealOwnDataKey = (person: Person, dataKey: Uint8Array) => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
      purpose: 'collection', dataKey, contentRoot: material(person).contentRoot, randomBytes,
    }));
    const material = (person: Person) => ({ type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secrets.get(person)!) });
    const rows = new Map<string, StoredRow>(['plan', 'diary'].map(id => {
      const encoded = encodePluginCollectionLogicalValueV1({ contract: collection, isValidLogicalValue: valid, value: document(id),
        encryptionMode: 'e2ee', material: storageMaterial('ada'), writePolicy, randomBytes });
      if (encoded.status !== 'encoded') throw new Error(encoded.reason);
      return [id, { row: { rowId: id, revision: 1, content: encoded.content, projection: encoded.projection }, wraps: new Map(), editors: [] }];
    }));
    const home = { audience: ['ada'] as Person[], sent: [] as string[], servesPlain: false, row: (id: string) => rows.get(id)! };
    let ownerCopyOwed = false;
    const writeHostedRow = async (id: string) => {
      const dataKey = randomBytes(32);
      try {
        const owner = recipients.get('ada')!.row.signedXWingRecipient.binding;
        const encoded = encodePluginCollectionLogicalValueV1({ contract: collection, isValidLogicalValue: valid, value: document(id),
          encryptionMode: 'e2ee', material: null, writePolicy: null, randomBytes, resourceDataKey: dataKey, ownerAccountId: 'ada' });
        if (encoded.status !== 'encoded') throw new Error(encoded.reason);
        const envelope = await prepareVerifiedOtherResourceRecipientEnvelopeV1({ purpose: 'collection', dataKey,
          recipient: projectVerifiedOtherResourceRecipientV1(owner), kem: await loadXWingDraft11(), randomBytes });
        const stored = home.row(id);
        stored.row = { ...stored.row, content: encoded.content, projection: encoded.projection };
        stored.wraps.set('ada', envelope.encryptedDataKey);
        ownerCopyOwed = true;
        return envelope.encryptedDataKey;
      } finally { dataKey.fill(0); }
    };
    const open = async (person: Person, envelope: string) => {
      if (readEncryptedDataKeyEnvelopeV1Base64Tag(envelope) === ENCRYPTED_DATA_KEY_SELF_TAG) {
        const dataKey = openSelfCollectionKey(envelope, material(person).contentRoot);
        return dataKey ? { dataKey, authoredBy: 'account' as const } : null;
      }
      const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope), purpose: 'collection',
        recipient: recipients.get(person)!.key, kem: await loadXWingDraft11() });
      return dataKey ? { dataKey } : null;
    };
    const client = (person: Person, host: ItemShareRecordHost | Error, accountMode: 'plain' | 'e2ee' = 'e2ee') => {
      const crypto = { accountMaterial: storageMaterial(person), readWritePolicy: async () => writePolicy, randomBytes,
        sealOwnDataKey: (dataKey: Uint8Array) => sealOwnDataKey(person, dataKey),
        readOwnXWingPublicKey: async () => recipients.get(person)!.key.publicKey, openKey: (envelope: string) => open(person, envelope) };
      return createPluginCollectionSharingClientV1<Document>({
      accountId: person, accountMode, contract: collection, readHomeId: () => homeId, isValidLogicalValue: valid, requireCurrent: () => {},
      parseStoredLogicalValue: input => valid(input) ? input : null,
      openShareRecord: async () => { if (host instanceof Error) throw host; return host; },
      crypto,
      request: async (path, body) => {
        const input = body as { rowId?: string } & Readonly<Record<string, unknown>>;
        const operation = path.slice(path.lastIndexOf('/') + 1);
        home.sent.push(operation);
        const resource = (id: string): PluginCollectionSharingResourceV1 => ({ ownerAccountId: 'ada', pluginId: collection.pluginId,
          collectionId: collection.collectionId, rowId: id, access: person === 'ada' ? 'owner' : rows.get(id)!.editors.includes(person) ? 'edit' : 'view',
          ...(home.servesPlain
            ? { encryptionMode: 'plain', encryptedDataKey: null, row: { ...rows.get(id)!.row, content: { t: 'plain', v: { note: '' } } } }
            : { encryptionMode: 'e2ee', encryptedDataKey: rows.get(id)!.wraps.get(person) ?? null, row: rows.get(id)!.row }) });
        const census = (id: string, also: readonly string[] = []) => ({ ownerAccountId: 'ada', pluginId: collection.pluginId,
          collectionId: collection.collectionId, rowId: id, access: resource(id).access, encryptionMode: 'e2ee',
          dataEncryptionKey: rows.get(id)!.wraps.get('ada') ?? null, callerDataEncryptionKey: rows.get(id)!.wraps.get(person) ?? null,
          recipients: people.filter(account => home.audience.includes(account) || also.includes(account)).map(account => {
            const encryptedDataKey = rows.get(id)!.wraps.get(account) ?? null, { row } = recipients.get(account)!;
            return { ...row, encryptedDataKey, recipientContentPublicKeyFingerprint:
              encryptedDataKey && !(account === 'ada' && ownerCopyOwed) ? row.contentPublicKeyFingerprint : null };
          }) });
        if (operation === 'shared-with-me') {
          const shared = [...rows].filter(([, stored]) => stored.wraps.has(person)).map(([id]) => id);
          return { status: 200, body: { resources: shared.map(resource), nextCursor: null, recipientKeyCensuses: shared.map(id => census(id)) } };
        }
        const stored = rows.get(input.rowId!)!;
        if (operation === 'census') {
          const principal = input.principal as { kind: string; accountId?: string } | undefined;
          return { status: 200, body: census(input.rowId!, principal?.accountId ? [principal.accountId] : []) };
        }
        if (operation === 'set-grant') {
          const { promotion, recipientKeyEnvelopes = [] } = PluginCollectionSharingSetGrantRequestV1Schema.parse(body);
          if (promotion) stored.row = { ...stored.row, revision: stored.row.revision + 1, content: promotion.content };
          for (const wrap of promotion ? [promotion.ownerKeyEnvelope, ...promotion.recipientKeyEnvelopes] : recipientKeyEnvelopes) {
            stored.wraps.set(wrap.recipientAccountId, wrap.encryptedDataKey);
          }
          return { status: 200, body: { changed: true } };
        }
        if (operation === 'commit-keys') {
          const { recipientKeyEnvelopes } = input as unknown as { recipientKeyEnvelopes: { recipientAccountId: string; encryptedDataKey: string }[] };
          for (const wrap of recipientKeyEnvelopes) stored.wraps.set(wrap.recipientAccountId, wrap.encryptedDataKey);
          return { status: 200, body: { appliedRecipientAccountIds: recipientKeyEnvelopes.map(wrap => wrap.recipientAccountId), skippedRecipientAccountIds: [] } };
        }
        if (operation === 'revoke-grant') return { status: 200, body: { changed: true } };
        if (operation === 'put') {
          const put = PluginCollectionSharingPutRequestV1Schema.parse(body);
          stored.row = { ...stored.row, revision: stored.row.revision + 1, content: put.content, projection: put.projection };
        }
        return { status: 200, body: resource(input.rowId!) };
      },
      });
    };
    const holders = (id: string) => [...rows.get(id)!.wraps.keys()].sort();
    return Object.assign(home, { client, holders, openKey: open, writeHostedRow });
  }
  const person = (accountId: Person) => ({ principal: { kind: 'account', accountId } as const, accessLevel: 'view' as const, expectedRevision: 1 });
  const team = { principal: { kind: 'team', teamId: 'design' } as const, accessLevel: 'edit' as const, expectedRevision: 1 };
  const plan = { ownerAccountId: 'ada', rowId: 'plan' };

  it('shares an older row when linked storage material has no content root and the host seals the own copy', async () => {
    const home = await createHome({ linked: true });
    const owner = home.client('ada', shareRecord().host);
    await expect(owner.setGrant(plan.rowId, person('bob'))).resolves.toEqual({ changed: true });
    const ownWrap = home.row(plan.rowId).wraps.get('ada')!;
    expect(readEncryptedDataKeyEnvelopeV1Base64Tag(ownWrap)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    await expect(home.client('bob', shareRecord().host).get(plan)).resolves.toMatchObject({ value: document(plan.rowId) });
  });

  it('shares a hosted delivery without resealing the owner recipient copy reported as owed', async () => {
    const home = await createHome({ collection: { ...contract,
      pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, collectionId: CHANNEL_DELIVERIES_COLLECTION_ID } });
    const original = await home.writeHostedRow(plan.rowId);
    await expect(home.client('ada', shareRecord().host).setGrant(plan.rowId, person('bob'))).resolves.toEqual({ changed: true });
    expect(home.row(plan.rowId).wraps.get('ada')).toBe(original);
    await expect(home.client('bob', shareRecord().host).get(plan)).resolves.toMatchObject({ value: document(plan.rowId) });
  });

  it('gives the key only to the person the owner chose, whoever else the Home lists', async () => {
    const home = await createHome(), record = shareRecord(), ada = home.client('ada', record.host);
    home.audience = ['ada', 'eve'];
    await ada.setGrant('plan', person('bob'));
    await ada.get(plan);
    await ada.sharedWithMe();
    expect(home.holders('plan')).toEqual(['ada', 'bob']);
    expect(await record.audience()).toEqual([{ accountIds: ['bob'], teamIds: [], groupIds: [] }]);
    await expect(home.client('bob', shareRecord().host).get(plan)).resolves.toMatchObject({ value: document('plan') });
  });

  it('gives a later Team member the key from the owner\'s Team list, and never from an editor', async () => {
    const home = await createHome(), record = shareRecord();
    home.audience = ['ada', 'bob'];
    home.row('plan').editors.push('bob');
    await home.client('ada', record.host).setGrant('plan', team);
    home.audience.push('cem');
    const bob = home.client('bob', record.host);
    await bob.get(plan);
    await bob.sharedWithMe();
    expect(home.holders('plan')).toEqual(['ada', 'bob']);
    await home.client('ada', record.host).sharedWithMe({ sharedWithTeamId: 'design' });
    expect(home.holders('plan')).toEqual(['ada', 'bob', 'cem']);
  });

  it('refuses another row that the Home shows in place of the shared one', async () => {
    const home = await createHome(), record = shareRecord(), ada = home.client('ada', record.host);
    await ada.setGrant('plan', team);
    await ada.setGrant('diary', person('bob'));
    home.audience.push('cem');
    const shown = home.row('plan'), diary = home.row('diary');
    shown.row = { ...diary.row, rowId: 'plan' };
    shown.wraps = new Map([['ada', diary.wraps.get('ada')!]]);
    await expect(ada.get(plan)).rejects.toMatchObject({ code: 'collection_content_unavailable' });
    await expect(ada.setGrant('plan', { ...person('cem'), expectedRevision: 2 })).rejects.toMatchObject({ code: 'collection_content_unavailable' });
    expect(home.holders('plan')).toEqual(['ada']);
  });

  it('waits with the key of a row whose content names no row until its next save', async () => {
    const home = await createHome(), record = shareRecord(), ada = home.client('ada', record.host), plannedRow = home.row('plan');
    await ada.setGrant('plan', team);
    const { dataKey } = (await home.openKey('ada', plannedRow.wraps.get('ada')!))!;
    plannedRow.row = { ...plannedRow.row, content: { t: 'encrypted', k: 'collection',
      c: sealCollectionResourceKeyCiphertext({ dataKey, payload: { note: 'Earlier' }, randomBytes }) } };
    home.audience.push('cem');
    await expect(ada.get(plan)).resolves.toMatchObject({ value: { note: 'Earlier' } });
    await ada.setGrant('plan', { ...person('bob'), expectedRevision: 2 });
    expect(home.holders('plan')).toEqual(['ada']);
    await ada.put({ ownerAccountId: 'ada', value: document('plan'), expectedRevision: 2 });
    home.audience.push('bob');
    await ada.get(plan);
    expect(home.holders('plan')).toEqual(['ada', 'bob', 'cem']);
  });

  it('sends nothing unencrypted when the Home shows an encrypted Account\'s own row as plain', async () => {
    const home = await createHome(), record = shareRecord(), ada = home.client('ada', record.host);
    home.servesPlain = true;
    const refusal = { code: 'collection_content_mode_mismatch', outcome: 'refused' };
    await expect(ada.put({ ownerAccountId: 'ada', value: document('plan'), expectedRevision: 1 })).rejects.toMatchObject(refusal);
    await expect(ada.setGrant('plan', person('bob'))).rejects.toMatchObject(refusal);
    await expect(ada.get(plan)).rejects.toMatchObject(refusal);
    expect(home.sent).toEqual(['get', 'get', 'get']);
    expect(await record.audience()).toEqual([]);
  });

  it('still opens an own row that stayed encrypted on a Plain Account', async () => {
    const home = await createHome(), record = shareRecord();
    await home.client('ada', record.host).setGrant('plan', person('bob'));
    await expect(home.client('ada', { mode: 'plain' }, 'plain').get(plan)).resolves.toMatchObject({ value: document('plan') });
  });

  it('takes a person out of the record before the Home ends the share', async () => {
    const home = await createHome(), record = shareRecord(), ada = home.client('ada', record.host);
    await ada.setGrant('plan', person('bob'));
    await expect(ada.revokeGrant('plan', { principal: person('bob').principal })).resolves.toEqual({ changed: true });
    expect(await record.audience()).toEqual([]);
    home.audience.push('bob');
    home.row('plan').wraps.delete('bob');
    await ada.get(plan);
    expect(home.holders('plan')).toEqual(['ada']);
  });

  it('starts with an empty audience when a deleted row\'s id is used again', async () => {
    const home = await createHome(), record = shareRecord(), ada = home.client('ada', record.host);
    const unshared = home.row('plan').row;
    await ada.setGrant('plan', team);
    home.row('plan').row = unshared;
    home.row('plan').wraps.clear();
    home.audience.push('cem');
    await ada.setGrant('plan', person('bob'));
    await ada.get(plan);
    expect(home.holders('plan')).toEqual(['ada', 'bob']);
    expect(await record.audience()).toEqual([{ accountIds: ['bob'], teamIds: [], groupIds: [] }]);
  });

  it('shares nothing while the record can\'t be read', async () => {
    const home = await createHome(), ada = home.client('ada', new Error('offline'));
    await expect(ada.setGrant('plan', person('bob'))).rejects.toMatchObject({ code: 'share_record_unavailable', outcome: 'refused' });
    expect(home.sent).toEqual(['get']);
  });
});
