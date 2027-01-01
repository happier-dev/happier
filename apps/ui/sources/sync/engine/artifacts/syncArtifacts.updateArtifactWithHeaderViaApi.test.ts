import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';

import { deriveLegacyAccountContentKey, Encryption } from '@/sync/encryption/encryption';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import type { ArtifactDataKeyCache } from './syncArtifacts';
import type { ArtifactUpdateRequest, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import { type ArtifactBlobReferenceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { signAccountContentKeyBindingV1, verifyAccountContentKeyBindingV1} from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import {
  type ArtifactRecipientKeyEnvelopeCommitInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { encodeHex } from '@/encryption/hex';
import { createAccountTokenForTests, createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { addSealingAccountHomeForTests, captureFixtureServerCredentialScope, makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { serveItemShareRecord } from '@/dev/testkit/harness/itemShareRecordHome';
import { recordItemShare } from '@/sync/ops/teams/shareRecordTransport';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { openArtifactPrivateRevisionMetadata, sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { openArtifactManagerRevisionPartV1, readArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { createWorkBoardV1} from '@happier-dev/protocol/boards/workBoardV1';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';


const fileReference: ArtifactBlobReferenceV1 = { blobId: 'b6a4bb92-8b93-4b18-b8b4-230041388a62',
  mime: 'application/zip', sizeBytes: 3, sha256: 'a'.repeat(64) };
const homes = createHomeGovernanceHarness();
afterEach(() => homes.reset());

describe('updateArtifactWithHeaderViaApi', () => {
  it('seals a body-only edit with the recovered Artifact key and the matching header and body versions', async () => {
    const artifactId = 'a786219c-cffc-4d35-9bc5-cd52dd4ef5e1';
    const encryption = await Encryption.create(new Uint8Array(32).fill(81));
    const previousKey = new Uint8Array(32).fill(82);
    const currentKey = new Uint8Array(32).fill(83);
    const wrap = async (key: Uint8Array) => encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'artifact' }));
    const previousEnvelope = await wrap(previousKey);
    const codec = new ArtifactEncryption(currentKey);
    const currentEnvelope = await wrap(currentKey);
    const excerpt = 'a'.repeat(600);
    const header = { title: 'Document', excerpt };
    const previousBody = `${excerpt}Before`;
    const body = `${excerpt}After`;
    const current: DecryptedArtifact = {
      id: artifactId, title: header.title, header, rawHeader: header, body: previousBody,
      ownerAccountId: 'owner', access: 'owner', storageMode: 'e2ee', isDecrypted: true,
      headerVersion: 5, seq: 1, createdAt: 1, updatedAt: 1,
      storageIdentity: { contentKeyEnvelope: previousEnvelope, provenanceKeyEnvelope: null },
    };
    const retainedHeader = { ...header, title: 'Renamed' };
    const storedHeader = await codec.encryptHeader(retainedHeader);
    const storedBody = await codec.encryptBody({ body: previousBody });
    const artifactDataKeys: ArtifactDataKeyCache = new Map([[artifactId, { envelope: previousEnvelope, dataKey: previousKey }]]);
    const request = async (path: string) => {
      expect(path).toBe(`/v1/artifacts/${artifactId}`);
      return Response.json({ id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey: currentEnvelope, header: storedHeader, body: storedBody,
        headerVersion: 7, bodyVersion: 3, seq: 1, createdAt: 1, updatedAt: 1 });
    };
    const submitUpdate = vi.fn(async (_write: ArtifactUpdateRequest) => ({ success: true as const, bodyVersion: 4 }));
    const publish = vi.fn();
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    await updateArtifactWithHeaderViaApi({
      credentials: { token: createAccountTokenForTests('owner') }, artifactId, header, body, savedBy: null,
      encryption, artifactDataKeys, request, submitUpdate, getArtifact: () => current, updateArtifact: publish,
    });
    expect(submitUpdate).toHaveBeenCalledOnce();
    const [write] = submitUpdate.mock.calls[0]!;
    expect(write.header).toBeUndefined();
    expect(write).toMatchObject({ expectedHeaderVersion: 7, expectedBodyVersion: 3 });
    await expect(codec.decryptBody(write.body!)).resolves.toMatchObject({ body });
    expect(publish.mock.calls[0]?.[0]).toMatchObject({
      headerVersion: 7, bodyVersion: 4, title: retainedHeader.title, rawHeader: retainedHeader,
      storageIdentity: { contentKeyEnvelope: currentEnvelope, header: storedHeader },
    });
  });
  it('refuses private pins with only an active public link and preserves safe writes when its audience cannot be observed', async () => {
    const surface = { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'board' } } as const;
    const instance = { v: 1, id: 'copy', definition: { kind: 'artifact', artifactId: 'private-definition' }, bindings: {} } as const;
    const board = { ...createWorkBoardV1({ id: 'board', name: 'Board' }), widgets: [{ kind: 'widget' as const,
      ref: { surface, instanceId: instance.id }, instance, size: 'medium' as const }] };
    const header = buildWorkBoardArtifactHeaderV1(board);
    let current: DecryptedArtifact = { id: board.id, title: board.name, header: { ...header, title: board.name }, rawHeader: header,
      body: JSON.stringify(board), ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', headerVersion: 2, bodyVersion: 2,
      seq: 1, createdAt: 1, updatedAt: 1, storageMode: 'plain', isDecrypted: true };
    const before = structuredClone(current);
    // Cached private exposure must not authorize a pin after a publication is retained.
    let publicAudience: unknown = 'retained';
    const writes: ArtifactUpdateRequest[] = [];
    const request = async (path: string, init?: RequestInit) => {
      if (path.endsWith('/access/grants')) return Response.json({ artifactId: board.id, ownerAccountId: 'owner', access: 'owner', grants: [] });
      if (path.startsWith('/v1/public-shares?')) throw new Error('Audience admission must not read feature-gated public links');
      if (path === `/v1/artifacts/${board.id}` && init?.method !== 'POST') return Response.json({ ...current, publicAudience,
        encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(current.rawHeader), body: encodePlainArtifactStoredContent({ body: current.body }) });
      if (path.endsWith('/revisions/1')) return Response.json({ bodyVersion: 1, body: encodePlainArtifactStoredContent({ body: JSON.stringify(pinned) }),
        createdAt: 1, sizeBytes: 1 });
      if (init?.method !== 'POST') throw new Error('Unexpected HTTP request');
      const wire = JSON.parse(String(init.body)) as ArtifactUpdateRequest;
      expect(wire.expectedHeaderVersion).toBe(current.headerVersion);
      expect(wire.expectedBodyVersion).toBe(current.bodyVersion);
      writes.push(wire);
      return Response.json({ success: true, headerVersion: current.headerVersion + 1, bodyVersion: current.bodyVersion! + 1 });
    };
    const { updateArtifactWithHeaderViaApi, restoreArtifactBodyRevisionViaApi } = await import('./syncArtifacts');
    const save = (body: string) => updateArtifactWithHeaderViaApi({ credentials: { token: 'token' }, artifactId: board.id,
      expectedRevision: { headerVersion: current.headerVersion, bodyVersion: current.bodyVersion! }, header, body, encryption: null, artifactDataKeys: new Map(),
      request, getArtifact: () => current, updateArtifact: row => { current = row; } });
    const pinned = { ...board, widgets: [{ ...board.widgets[0], instance: { ...instance, bindings: { cloud: { kind: 'value', value: {
      nested: [{ service: { pluginId: 'com.acme.test', localId: 'cloud' }, accountId: 'private' }],
    } } } } }] };
    await expect(save(JSON.stringify(pinned))).rejects.toMatchObject({ code: 'artifact_shared_content_forbidden' });
    expect(current).toEqual(before);
    await expect(restoreArtifactBodyRevisionViaApi({ credentials: { token: 'token' }, artifactId: board.id, bodyVersion: 1,
      expectedRevision: { headerVersion: 2, bodyVersion: 2 }, encryption: null, artifactDataKeys: new Map(), request,
      updateArtifact: row => { current = row; } })).rejects.toMatchObject({ code: 'artifact_shared_content_forbidden' });
    expect(current).toEqual(before);
    publicAudience = undefined;
    await expect(save(JSON.stringify(pinned))).rejects.toMatchObject({ code: 'content_unavailable' });
    await expect(restoreArtifactBodyRevisionViaApi({ credentials: { token: 'token' }, artifactId: board.id, bodyVersion: 1,
      expectedRevision: { headerVersion: 2, bodyVersion: 2 }, encryption: null, artifactDataKeys: new Map(), request,
      updateArtifact: row => { current = row; } })).rejects.toMatchObject({ code: 'content_unavailable' });
    expect(writes).toHaveLength(0);
    await save(JSON.stringify({ ...board, name: 'Safe rename' }));
    expect(current.body).toBe(JSON.stringify({ ...board, name: 'Safe rename' }));
    expect(decodePlainArtifactStoredContent(writes[0]!.body!)).toEqual({ body: JSON.stringify({ ...board, name: 'Safe rename' }) });
    publicAudience = 'none';
    await save(JSON.stringify(pinned));
    expect(current.body).toBe(JSON.stringify(pinned));
    await restoreArtifactBodyRevisionViaApi({ credentials: { token: 'token' }, artifactId: board.id, bodyVersion: 1,
      expectedRevision: { headerVersion: current.headerVersion, bodyVersion: current.bodyVersion! }, encryption: null, artifactDataKeys: new Map(), request,
      updateArtifact: row => { current = row; } });
    expect(writes).toHaveLength(3);
  });
  it.each(['owner', 'edit'] as const)('admits actual %s audience before generic WorkBoard content writes', async access => {
    const surface = { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'board' } } as const;
    const instance = { v: 1, id: 'copy', definition: { kind: 'artifact', artifactId: 'private-definition' }, bindings: {} } as const;
    const board = { ...createWorkBoardV1({ id: 'board', name: 'Board' }), widgets: [{ kind: 'widget' as const,
      ref: { surface, instanceId: instance.id }, instance, size: 'medium' as const }] };
    const header = buildWorkBoardArtifactHeaderV1(board);
    let current: DecryptedArtifact = { id: board.id, title: board.name, header: { ...header, title: board.name }, rawHeader: header,
      body: JSON.stringify(board), ownerAccountId: 'owner', access, headerVersion: 1, bodyVersion: 1,
      seq: 1, createdAt: 1, updatedAt: 1, storageMode: 'plain', isDecrypted: true };
    const before = structuredClone(current);
    const request = async (path: string, init?: RequestInit) => {
      if (path.endsWith('/access/grants')) return Response.json({ artifactId: board.id, ownerAccountId: 'owner', access,
        grants: [{ principal: { kind: 'account', accountId: 'viewer' }, accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Viewer' } }] });
      if (path === `/v1/artifacts/${board.id}` && init?.method !== 'POST') return Response.json({ ...current,
        publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body: current.body }) });
      if (init?.method !== 'POST') throw new Error('Unexpected HTTP request');
      const wire = JSON.parse(String(init.body)) as ArtifactUpdateRequest;
      const opened = decodePlainArtifactStoredContent(wire.body!);
      expect(opened).toEqual({ body: JSON.stringify({ ...board, name: 'Safe rename' }) });
      return Response.json({ success: true, headerVersion: 2, bodyVersion: 2 });
    };
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const save = (candidateHeader: Readonly<Record<string, unknown>>, body: string) => updateArtifactWithHeaderViaApi({
      credentials: { token: 'token' }, artifactId: board.id, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: candidateHeader,
      body, encryption: null, artifactDataKeys: new Map(), request, getArtifact: () => current, updateArtifact: row => { current = row; } });
    const pinned = { ...board, widgets: [{ ...board.widgets[0], instance: { ...instance, bindings: { cloud: { kind: 'value', value: {
      nested: [{ service: { pluginId: 'com.acme.test', localId: 'cloud' }, accountId: 'private' }],
    } } } } }] };
    for (const candidateHeader of [header, { kind: 'ordinary' }]) {
      await expect(save(candidateHeader, JSON.stringify(pinned))).rejects.toMatchObject({ code: 'artifact_shared_content_forbidden' });
      expect(current).toEqual(before);
    }
    const safe = { ...board, name: 'Safe rename' };
    await save(buildWorkBoardArtifactHeaderV1(safe), JSON.stringify(safe));
    expect(current.body).toBe(JSON.stringify(safe));
  });
  it.each([['editor', false, false], ['editor', true, false], ['owner', false, false], ['editor', false, true]] as const)(
    'keeps personal edit saves readable when %s saves (first CAS refused: %s, paired without the content root: %s)', async (callerId, refuseFirst, withoutRoot) => {
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const ownerSecret = new Uint8Array(32).fill(15);
    const editorSecret = new Uint8Array(32).fill(16);
    const editorEncryption = await Encryption.create(editorSecret);
    const ownerEncryption = await Encryption.create(ownerSecret);
    const encryption = callerId === 'owner' ? ownerEncryption : withoutRoot
      ? await Encryption.createFromContentKeyPair({ publicKey: editorEncryption.contentDataKey, machineKey: await deriveLegacyAccountContentKey(editorSecret) }) : editorEncryption;
    const homeId = 'srv_legacy_artifact_provenance';
    const callerSecret = callerId === 'owner' ? ownerSecret : editorSecret;
    const credentials = { token: createAccountTokenForTests(callerId, { currentAccount: true }),
      secret: encodeBase64(callerSecret, 'base64url') };
    const { serverId } = await addSealingAccountHomeForTests(homes, { name: 'Artifact provenance', serverUrl: 'https://legacy-artifact-provenance.test',
      serverIdentityId: homeId, accountId: callerId, credentials, active: false });
    const { scope } = await captureFixtureServerCredentialScope(serverId);
    serveItemShareRecord(homes, serverId, 'artifact');
    if (callerId === 'owner') await recordItemShare(scope, 'artifact', { id: artifactId, audience: { accountIds: ['editor'], teamIds: [], groupIds: [] } });
    const dataKey = new Uint8Array(32).fill(17);
    const codec = new ArtifactEncryption(dataKey);
    const ownerContentEnvelope = encodeBase64(await ownerEncryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }));
    const editorContentEnvelope = encodeBase64(await editorEncryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }));
    const makeRecipient = async (recipientAccountId: 'owner' | 'editor', recoverySecret: Uint8Array, recipientEncryption: Encryption, seed: number) => {
      const signingSecret = new Uint8Array(32).fill(seed);
      const signingPublic = ed25519.getPublicKey(signingSecret);
      const contentPublic = recipientEncryption.contentDataKey;
      const signature = signAccountContentKeyBindingV1({ accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey: contentPublic });
      const predecessorFingerprint = verifyAccountContentKeyBindingV1({ accountSigningPublicKey: signingPublic, contentPublicKey: contentPublic, signature })!.contentPublicKeyFingerprint;
      const { projection, verified } = await makeSignedAccountResourceRecipient({ homeId, accountId: recipientAccountId, recoverySecret,
        incumbentSigningSeed: signingSecret, pqSigningSeed: new Uint8Array(32).fill(seed + 30) });
      return { predecessorFingerprint, projection, row: { recipientAccountId, ...projection,
        contentKey: { status: 'available' as const, accountSigningPublicKey: encodeHex(signingPublic),
          contentPublicKey: encodeBase64(contentPublic), contentPublicKeySignature: encodeBase64(signature) }, contentPublicKeyFingerprint: verified.bindingFingerprint } };
    };
    const [ownerRecipient, editorRecipient] = await Promise.all([
      makeRecipient('owner', ownerSecret, ownerEncryption, 30), makeRecipient('editor', editorSecret, editorEncryption, 31),
    ]);
    const callerRecipient = callerId === 'owner' ? ownerRecipient : editorRecipient;
    const currentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret: callerSecret }), ...callerRecipient.projection };
    let stored = { id: artifactId, ownerAccountId: 'owner', access: callerId === 'owner' ? 'owner' as const : 'edit' as const, encryptionMode: 'e2ee' as const,
      publicAudience: 'none' as const, header: await codec.encryptHeader({ title: 'Legacy' }), body: await codec.encryptBody({ body: 'Before' }),
      provenance: null as string | null, provenanceDataEncryptionKey: null as string | null,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const editor: { current: ArtifactRecipientKeyEnvelopeCommitInputV1['recipientKeyEnvelopes'][number] | null } = { current: null };
    let refused = false;
    const request = async (path: string, init?: RequestInit) => {
      const callerContentEnvelope = callerId === 'owner' ? ownerContentEnvelope : editor.current?.encryptedDataKey ?? editorContentEnvelope;
      const callerProvenanceEnvelope = callerId === 'owner' ? stored.provenanceDataEncryptionKey : editor.current?.encryptedProvenanceDataKey ?? null;
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return Response.json(currentness);
      if (path.endsWith('/recipients')) return Response.json({ artifactId, ownerAccountId: 'owner', access: stored.access, encryptionMode: 'e2ee',
        dataEncryptionKey: ownerContentEnvelope, callerDataEncryptionKey: callerContentEnvelope,
        provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey, callerProvenanceDataEncryptionKey: callerProvenanceEnvelope,
        recipients: [{ ...ownerRecipient.row, encryptedDataKey: ownerContentEnvelope,
          recipientContentPublicKeyFingerprint: null, encryptedProvenanceDataKey: stored.provenanceDataEncryptionKey },
        { ...editorRecipient.row, encryptedDataKey: editor.current?.encryptedDataKey ?? null,
          recipientContentPublicKeyFingerprint: editor.current?.recipientContentPublicKeyFingerprint ?? editorRecipient.predecessorFingerprint,
          encryptedProvenanceDataKey: editor.current?.encryptedProvenanceDataKey ?? null }] });
      if (path.endsWith('/key-envelopes')) {
        const commit = JSON.parse(String(init?.body)) as ArtifactRecipientKeyEnvelopeCommitInputV1;
        expect(commit.expectedDataEncryptionKey).toBe(ownerContentEnvelope);
        expect(commit.expectedProvenanceDataEncryptionKey).toBe(stored.provenanceDataEncryptionKey);
        expect(commit.recipientKeyEnvelopes).toEqual([expect.objectContaining({ recipientAccountId: 'editor',
          recipientContentPublicKeyFingerprint: editorRecipient.row.contentPublicKeyFingerprint })]);
        editor.current = commit.recipientKeyEnvelopes[0]!;
        return Response.json({ appliedRecipientAccountIds: ['editor'], skippedRecipientAccountIds: [] });
      }
      if (init?.method !== 'POST') return Response.json({ ...stored, dataEncryptionKey: callerContentEnvelope,
        provenanceDataEncryptionKey: callerProvenanceEnvelope });
      const write = JSON.parse(String(init?.body)) as ArtifactUpdateRequest;
      if (refuseFirst && !refused) { refused = true; return Response.json({ success: false, error: 'version-mismatch' }); }
      expect(write.expectedOwnerContentPublicKeyFingerprint).toBe(callerId === 'owner' ? ownerRecipient.row.contentPublicKeyFingerprint : undefined);
      stored = { ...stored, body: write.body!, provenance: write.provenance ?? null,
        provenanceDataEncryptionKey: write.provenanceDataEncryptionKey ?? stored.provenanceDataEncryptionKey, bodyVersion: stored.bodyVersion + 1 };
      return Response.json({ success: true, headerVersion: 1, bodyVersion: stored.bodyVersion });
    };
    const { fetchArtifactWithBodyFromApi, updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const cache: ArtifactDataKeyCache = new Map();
    let current = await fetchArtifactWithBodyFromApi({ credentials, serverId, artifactId, encryption, artifactDataKeys: cache,
      request, prepareRecipientKeys: false, fresh: true }) ?? undefined;
    expect(current).toMatchObject({ body: 'Before', isDecrypted: true });
    const author = { kind: 'agent', accountId: callerId, sessionId: 'saving-session' } as const;
    const save = (body = 'After') => updateArtifactWithHeaderViaApi({ credentials, serverId, artifactId,
      header: { title: 'Legacy' }, body, savedBy: author, encryption,
      artifactDataKeys: cache, request, getArtifact: () => current, updateArtifact: row => { current = row; } });
    const read = current!;
    if (callerId === 'editor' && !withoutRoot) {
      // The item names another owner than the Home does, so nothing is sent.
      current = { ...read, storageIdentity: { ...read.storageIdentity!, header: await codec.encryptHeader({ title: 'Legacy',
        sealedFor: { artifactId, ownerAccountId: 'editor' } }) } };
      await expect(save()).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
      expect(stored.bodyVersion).toBe(1);
      current = read;
    }
    if (refuseFirst) {
      await expect(save()).rejects.toMatchObject({ code: 'version_mismatch' });
      expect(cache.get(artifactId)?.provenanceDataKey).toBeUndefined();
      expect(stored).toMatchObject({ bodyVersion: 1, provenanceDataEncryptionKey: null });
      expect(editor.current).toBeNull();
    }
    await save();
    if (callerId === 'editor') {
      await save('Again');
      await expect(codec.decryptBody(stored.body)).resolves.toMatchObject({ body: 'Again' });
      expect(stored).toMatchObject({ bodyVersion: 3, provenance: expect.any(String), provenanceDataEncryptionKey: null });
      expect(editor.current).toBeNull();
      expect(current?.provenance).toEqual({ savedBy: { kind: 'agent', accountId: callerId } });
      await expect(openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId, bodyVersion: 3, provenance: stored.provenance,
        contentDataKey: dataKey })).resolves.toEqual({ savedBy: { kind: 'agent', accountId: callerId } });
      return;
    }
    expect(stored.provenanceDataEncryptionKey).toBeTruthy();
    const privateKey = await ownerEncryption.decryptEncryptionKey(stored.provenanceDataEncryptionKey!, {
      serverId, accountId: 'owner', dataKeyPurpose: 'artifact-provenance',
    });
    expect(privateKey).not.toBeNull();
    await expect(openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId, bodyVersion: 2, provenance: stored.provenance,
      dataKey: privateKey, contentDataKey: dataKey })).resolves.toEqual({ savedBy: author });
    await expect(editorEncryption.decryptEncryptionKey(editor.current!.encryptedDataKey, {
      serverId, accountId: 'editor', dataKeyPurpose: 'artifact',
    })).resolves.toEqual(dataKey);
    const editorPrivateKey = await editorEncryption.decryptEncryptionKey(editor.current!.encryptedProvenanceDataKey!, {
      serverId, accountId: 'editor', dataKeyPurpose: 'artifact-provenance',
    });
    expect(editorPrivateKey).toEqual(privateKey);
  });
  it.each(['plain', 'e2ee'] as const)('names what an Agent checked on the %s version it saves, and later on the current one', async mode => {
    const artifactId = '22222222-2222-4222-8222-222222222223';
    const encryption = await Encryption.create(new Uint8Array(32).fill(25));
    const dataKey = new Uint8Array(32).fill(26);
    const provenanceDataKey = new Uint8Array(32).fill(27);
    const cache: ArtifactDataKeyCache = new Map(mode === 'plain' ? [] : [[artifactId, { envelope: 'own-copy', dataKey, provenanceEnvelope: 'own-details-copy', provenanceDataKey }]]);
    const maker = { kind: 'agent', accountId: 'owner', sessionId: 'maker' } as const;
    const source = { machineId: 'laptop', sha: 'a'.repeat(64), sessionId: 'maker', path: 'sale/index.html' };
    let current: DecryptedArtifact = { id: artifactId, ownerAccountId: 'owner', access: 'owner', title: 'Sale page', rawHeader: { title: 'Sale page' },
      header: { title: 'Sale page' }, body: 'Before', provenance: { savedBy: maker, source }, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      storageMode: mode, isDecrypted: true,
      ...(mode === 'e2ee' && { storageIdentity: { contentKeyEnvelope: 'own-copy', provenanceKeyEnvelope: 'own-details-copy' } }),
    };
    const writes: ArtifactUpdateRequest[] = [];
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const save = (input: Pick<Parameters<typeof updateArtifactWithHeaderViaApi>[0], 'body' | 'checks' | 'savedBy'>) => updateArtifactWithHeaderViaApi({
      credentials: { token: createAccountTokenForTests('owner') }, artifactId, header: { title: 'Sale page' }, ...input, encryption, artifactDataKeys: cache,
      expectedRevision: { headerVersion: current.headerVersion, bodyVersion: current.bodyVersion! },
      request: async (path, init) => {
        if (init?.method !== 'POST') throw new Error(`Unexpected read ${path}`);
        const write = JSON.parse(String(init.body)) as ArtifactUpdateRequest;
        writes.push(write);
        return Response.json({ success: true, headerVersion: current.headerVersion + 1, bodyVersion: current.bodyVersion! + (write.body === undefined ? 0 : 1) });
      },
      getArtifact: () => current, updateArtifact: row => { current = row; } });
    const stored = async () => await openArtifactPrivateRevisionMetadata({ mode, artifactId, bodyVersion: current.bodyVersion!,
      provenance: writes.at(-1)?.provenance, dataKey: provenanceDataKey, contentDataKey: dataKey });
    const links = { name: 'Every link opens', outcome: 'failed' } as const;
    const phone = { name: 'Opened on a phone', outcome: 'passed' } as const;

    await save({ body: 'After', savedBy: maker, checks: [links] });
    expect(await stored()).toEqual({ savedBy: maker, source, checks: { by: maker, at: expect.any(Number), items: [links] } });
    // Saved for the same version again: all of them are replaced, and everything else about the version stays.
    const fixer = { ...maker, sessionId: 'fixer' };
    await save({ savedBy: fixer, checks: [phone] });
    expect(writes.at(-1)).not.toHaveProperty('body');
    expect(await stored()).toEqual({ savedBy: maker, source, checks: { by: fixer, at: expect.any(Number), items: [phone] } });
    expect(current).toMatchObject({ bodyVersion: 2, provenance: await stored() });
    // A header save that names none leaves them, and the next version starts without.
    await save({ savedBy: maker });
    expect(writes.at(-1)).not.toHaveProperty('provenance');
    expect(current.provenance?.checks?.items).toEqual([phone]);
    await save({ body: 'Next', savedBy: maker });
    expect(await stored()).toEqual({ savedBy: maker, source });

    // Nobody named: a Skill keeps who wrote it, but that person didn't check this, and a new version has no checks.
    await save({ savedBy: fixer, checks: [phone] });
    current = { ...current, provenance: { ...current.provenance!, skillCreator: maker } };
    const skill = current.provenance;
    await save({ savedBy: null, checks: [links] });
    expect(writes.at(-1)).not.toHaveProperty('provenance');
    expect(current.provenance).toEqual(skill);
    await save({ body: 'Without an author', savedBy: null });
    expect(await stored()).toEqual({ savedBy: maker, source, skillCreator: maker });
  });
  it.each([
    { mode: 'plain', write: 'header', key: 'available', clear: true },
    { mode: 'plain', write: 'body', key: 'available', clear: true },
    { mode: 'e2ee', write: 'header', key: 'available', clear: true },
    { mode: 'e2ee', write: 'body', key: 'available', clear: true },
    { mode: 'e2ee', write: 'header', key: 'arrives before save', clear: true },
    { mode: 'e2ee', write: 'header', key: 'absent', clear: true },
    { mode: 'e2ee', write: 'header', key: 'unopenable', clear: true },
    { mode: 'e2ee', write: 'body', key: 'unopenable', clear: true },
    { mode: 'e2ee', write: 'header', key: 'absent', clear: false },
    { mode: 'e2ee', write: 'body', key: 'absent', clear: false },
  ] as const)('updates $mode $write with managers key $key (remove filing: $clear)', async ({ mode, write, key, clear }) => {
    const artifactId = 'c3424bd2-1c56-4f3e-b30a-52a849c2ad8f';
    const encryption = await Encryption.create(new Uint8Array(32).fill(25));
    const otherDevice = await Encryption.create(new Uint8Array(32).fill(28));
    const dataKey = new Uint8Array(32).fill(26);
    const managersKey = new Uint8Array(32).fill(27);
    const contentCodec = new ArtifactEncryption(dataKey);
    const managerCodec = new ArtifactEncryption(managersKey);
    const wrap = async (device: Encryption, data: Uint8Array, purpose: 'artifact' | 'artifact-provenance') =>
      encodeBase64(await device.encryptEncryptionKey(data, { suite: 'legacy', purpose }));
    const dataEncryptionKey = mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : await wrap(encryption, dataKey, 'artifact');
    const ownedWrap = await wrap(encryption, managersKey, 'artifact-provenance');
    const unreadableWrap = await wrap(otherDevice, managersKey, 'artifact-provenance');
    const prior = clear ? await sealArtifactPrivateRevisionMetadata({
      mode, artifactId, bodyVersion: 1, dataKey: managersKey, contentDataKey: dataKey, writeManagers: true,
      provenance: { projectKey: '/private/approval', projectSourceId: 'private-source' },
    }) : null;
    const header = { title: 'Approval' };
    const body = { body: 'Before' };
    const row = {
      id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
      header: mode === 'plain' ? encodePlainArtifactStoredContent(header) : await contentCodec.encryptHeader(header),
      body: mode === 'plain' ? encodePlainArtifactStoredContent(body) : await contentCodec.encryptBody(body),
      dataEncryptionKey, provenance: prior, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    };
    const cache: ArtifactDataKeyCache = new Map();
    const writes: ArtifactUpdateRequest[] = [];
    let reads = 0;
    const bodyVersion = write === 'body' ? 2 : 1;
    const request = async (path: string, init?: RequestInit) => {
      expect(path).toBe(`/v1/artifacts/${artifactId}`);
      if (init?.method !== 'POST') {
        reads++;
        const provenanceDataEncryptionKey = mode === 'plain' || key === 'absent' || (key === 'arrives before save' && reads === 1) ? null
          : key === 'unopenable' ? unreadableWrap : ownedWrap;
        return Response.json({ ...row, provenanceDataEncryptionKey });
      }
      writes.push(JSON.parse(String(init.body)) as ArtifactUpdateRequest);
      return Response.json({ success: true, headerVersion: 2, bodyVersion });
    };
    const { fetchArtifactWithBodyFromApi, updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const common = { credentials: { token: createAccountTokenForTests('owner') }, artifactId,
      encryption: mode === 'e2ee' ? encryption : null, artifactDataKeys: cache, request };
    const current = await fetchArtifactWithBodyFromApi({ ...common, prepareRecipientKeys: false, fresh: true });
    expect(current).toMatchObject({ body: 'Before' });
    expect(current?.provenance?.projectKey).toBe(clear && key === 'available' ? '/private/approval' : undefined);
    await updateArtifactWithHeaderViaApi({ ...common, header: { title: 'Renamed' }, savedBy: null,
      ...(clear ? { filing: null } : {}), ...(write === 'body' ? { body: 'After' } : {}),
      getArtifact: () => current ?? undefined, updateArtifact: () => {},
      expectedRevision: { headerVersion: 1, bodyVersion: 1 } });
    expect(writes).toHaveLength(1);
    const saved = writes[0]!;
    expect(saved.body !== undefined).toBe(write === 'body');
    expect(saved).not.toHaveProperty('provenanceDataEncryptionKey');
    if (key === 'arrives before save') expect(reads).toBe(2);
    const frame = readArtifactRevisionDetailsFrameV1({ mode, provenance: saved.provenance });
    if (clear && key !== 'unopenable' && key !== 'absent') {
      const part = frame?.managers?.t === 'plain' ? frame.managers.v : await openArtifactManagerRevisionPartV1({ mode, artifactId, bodyVersion, provenance: saved.provenance,
        openManagers: value => managerCodec.decryptHeaderRaw(value) });
      expect(part).toMatchObject({ artifactId, bodyVersion });
      expect(part?.facts).toEqual({});
    } else {
      expect(frame?.managers).toBeUndefined();
    }
  });

  it('skips E2EE provenance initialization when savedBy is explicitly null while preserving it for ordinary document writes', async () => {
    const artifactId = '22222222-2222-4222-8222-222222222222';
    const ownerSecret = new Uint8Array(32).fill(25);
    const encryption = await Encryption.createFromContentKeyPair({
      publicKey: x25519.getPublicKey(ownerSecret),
      machineKey: ownerSecret,
    });
    const dataKey = new Uint8Array(32).fill(26);
    const codec = new ArtifactEncryption(dataKey);
    const ownerEnvelope = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }));
    const cache: ArtifactDataKeyCache = new Map([[artifactId, { envelope: ownerEnvelope, dataKey }]]);
    let current: DecryptedArtifact = {
      id: artifactId,
      ownerAccountId: 'owner',
      access: 'owner',
      title: 'Approval',
      rawHeader: { title: 'Approval' },
      header: { title: 'Approval' },
      body: 'Before',
      provenance: undefined,
      headerVersion: 1,
      bodyVersion: 1,
      seq: 1,
      createdAt: 1,
      updatedAt: 1,
      storageMode: 'e2ee',
      isDecrypted: true,
      storageIdentity: { contentKeyEnvelope: ownerEnvelope, provenanceKeyEnvelope: null },
    };
    const calls: string[] = [];
    let lastWrite: ArtifactUpdateRequest | undefined;
    const request = async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (init?.method !== 'POST') throw new Error(`Unexpected non-POST request when savedBy is null: ${path}`);
      lastWrite = JSON.parse(String(init.body)) as ArtifactUpdateRequest;
      return Response.json({ success: true, headerVersion: 2, bodyVersion: 2 });
    };
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    await updateArtifactWithHeaderViaApi({
      credentials: { token: createAccountTokenForTests('owner') },
      artifactId,
      header: { title: 'Approval' },
      body: 'After',
      savedBy: null,
      expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      encryption,
      artifactDataKeys: cache,
      request,
      getArtifact: () => current,
      updateArtifact: row => { current = row; },
    });
    expect(calls).toEqual([`POST /v1/artifacts/${artifactId}`]);
    expect(lastWrite?.provenance).toBeUndefined();
    expect(lastWrite?.provenanceDataEncryptionKey).toBeUndefined();
    expect(current.headerVersion).toBe(2);
    expect(current.bodyVersion).toBe(2);
  });
  it.each(['plain', 'e2ee'] as const)('deliberately clears a %s file through the binary-aware route and keeps later text edits on the ordinary route', async (mode) => {
    const encryption = mode === 'e2ee' ? await Encryption.create(new Uint8Array(32).fill(9)) : null;
    const dataKey = ArtifactEncryption.generateDataEncryptionKey();
    const artifactDataKeys: ArtifactDataKeyCache = new Map(mode === 'e2ee'
      ? [['document', { envelope: 'cached-key', dataKey }]] : []);
    let current: DecryptedArtifact = { id: 'document', title: 'File', header: { title: 'File' }, rawHeader: { title: 'File' },
      body: fileReference, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, storageMode: mode, isDecrypted: true,
      ...(mode === 'e2ee' && { storageIdentity: { contentKeyEnvelope: 'cached-key', provenanceKeyEnvelope: null } }),
    };
    const writes: Readonly<{ path: string; request: ArtifactUpdateRequest }>[] = [];
    let storedFile = true;
    // Captured HTTP models the required binary-head admission contract, not verified current server behavior.
    // All codecs and Sync logic stay real.
    const request = async (path: string, init?: RequestInit) => {
      const wire = JSON.parse(String(init?.body)) as ArtifactUpdateRequest;
      writes.push({ path, request: wire });
      if (storedFile) {
        if (path !== '/v1/artifacts/document/content/binary' || !Object.hasOwn(wire, 'blob') || wire.blob !== null) {
          return Response.json({ error: 'artifact_binary_write_required' }, { status: 409 });
        }
        expect(wire.expectedBodyVersion).toBe(1);
        expect(wire.body).toBeTypeOf('string');
        storedFile = false;
      }
      return Response.json({ success: true, headerVersion: current.headerVersion + (wire.header === undefined ? 0 : 1),
        bodyVersion: current.bodyVersion! + 1 });
    };
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const replacement = mode === 'plain' ? null : 'replacement text';
    const update = (body: string | null) => updateArtifactWithHeaderViaApi({ credentials: { token: 'token' }, artifactId: current.id,
      header: { title: 'File' }, body, encryption, artifactDataKeys, request, getArtifact: () => current,
      updateArtifact: row => { current = row; } });
    await update(replacement);
    expect(storedFile).toBe(false);
    expect(current.body).toBe(replacement);
    const opened = mode === 'plain' ? decodePlainArtifactStoredContent(writes[0]!.request.body!)
      : await new ArtifactEncryption(dataKey).decryptBody(writes[0]!.request.body!);
    expect(opened).toEqual({ body: replacement });
    await update('later text');
    expect(writes[1]?.path).toBe('/v1/artifacts/document');
    expect(Object.hasOwn(writes[1]!.request, 'blob')).toBe(false);
    expect(current.body).toBe('later text');
  });

  it('keeps an unchanged file out of a header-only write and preserves its body version', async () => {
    const current: DecryptedArtifact = { id: 'document', title: 'File', header: { title: 'File' }, rawHeader: { title: 'File' },
      body: fileReference, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, storageMode: 'plain', isDecrypted: true };
    const updated: DecryptedArtifact[] = [];
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    await updateArtifactWithHeaderViaApi({ credentials: { token: 'token' }, artifactId: current.id,
      header: { title: 'Renamed file' }, body: { ...fileReference }, encryption: null, artifactDataKeys: new Map(), getArtifact: () => current,
      request: async (path, init) => {
        const wire = JSON.parse(String(init?.body)) as ArtifactUpdateRequest;
        expect(path).toBe('/v1/artifacts/document');
        expect(wire.body).toBeUndefined();
        expect(Object.hasOwn(wire, 'blob')).toBe(false);
        return Response.json({ success: true, headerVersion: 2, bodyVersion: 1 });
      }, updateArtifact: row => updated.push(row) });
    expect(updated[0]?.body).toEqual(fileReference);
    expect(updated[0]?.bodyVersion).toBe(1);
  });

  it.each(['plain', 'e2ee'] as const)('keeps the previous-picture fact on the exact %s edition', async mode => {
    const encryption = mode === 'e2ee' ? await Encryption.create(new Uint8Array(32).fill(9)) : null;
    const dataKey = ArtifactEncryption.generateDataEncryptionKey();
    const artifactDataKeys: ArtifactDataKeyCache = new Map(encryption
      ? [['document', { envelope: 'cached-key', dataKey }]] : []);
    let current: DecryptedArtifact = { id: 'document', title: 'Deck', header: { title: 'Deck' }, rawHeader: { title: 'Deck' },
      body: fileReference, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, storageMode: mode, isDecrypted: true,
      ...(encryption && { storageIdentity: { contentKeyEnvelope: 'cached-key', provenanceKeyEnvelope: null } }) };
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const write = (previousPictureMayRemain?: true) => updateArtifactWithHeaderViaApi({
      credentials: { token: 'token' }, artifactId: current.id, header: { title: 'Deck' },
      body: { bytes: Uint8Array.of(current.bodyVersion!, 2, 3), mime: fileReference.mime, previousPictureMayRemain },
      encryption, artifactDataKeys, getArtifact: () => current, updateArtifact: artifact => { current = artifact; },
      request: async (path, init) => {
        expect(path).toBe(ARTIFACT_UPLOAD_PATH_V1);
        const upload = init?.body;
        const frame = upload && typeof upload === 'object' && 'uri' in upload && typeof upload.uri === 'string'
          ? await new (await import('expo-file-system')).File(upload.uri).bytes()
          : new Uint8Array(await new Response(upload).arrayBuffer());
        const wire = decodeArtifactUploadMetadataV1(frame.subarray(0, frame.indexOf(10)));
        if (wire.kind !== 'update') throw new Error('Expected a binary update');
        const envelope = encryption ? await new ArtifactEncryption(dataKey).decryptBody(wire.body)
          : decodePlainArtifactStoredContent(wire.body);
        expect(envelope).toHaveProperty('body.sha256', hashArtifactBinaryContent(Uint8Array.of(current.bodyVersion!, 2, 3)));
        expect(envelope).not.toHaveProperty('previousPictureMayRemain');
        const details = await openArtifactPrivateRevisionMetadata({ mode, artifactId: current.id, bodyVersion: current.bodyVersion! + 1,
          provenance: wire.provenance, contentDataKey: dataKey });
        expect(details?.previousPictureMayRemain).toBe(previousPictureMayRemain);
        return Response.json({ success: true, headerVersion: current.headerVersion + Number(wire.header !== undefined),
          bodyVersion: current.bodyVersion! + 1 });
      },
    });
    await write(true);
    expect(current.provenance?.previousPictureMayRemain).toBe(true);
    await write();
    expect(current.provenance?.previousPictureMayRemain).toBeUndefined();
  });

  it.each(['plain', 'e2ee'] as const)('preserves reference-only updates to a retained blob in %s', async (mode) => {
    const encryption = mode === 'e2ee' ? await Encryption.create(new Uint8Array(32).fill(9)) : null;
    const dataKey = mode === 'e2ee' ? ArtifactEncryption.generateDataEncryptionKey() : null;
    const artifactDataKeys: ArtifactDataKeyCache = new Map();
    const artifactId = 'document';
    const keyEnvelope = dataKey && encryption ? encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })) : undefined;
    if (dataKey && keyEnvelope) artifactDataKeys.set(artifactId, { envelope: keyEnvelope, dataKey });
    const reference: ArtifactBlobReferenceV1 = { blobId: 'b6a4bb92-8b93-4b18-b8b4-230041388a62',
      mime: 'application/zip', sizeBytes: 3, sha256: hashArtifactBinaryContent(new Uint8Array([1, 2, 3])) };
    const current: DecryptedArtifact = { id: artifactId, header: { title: 'File' }, rawHeader: { title: 'File' },
      title: 'File', body: reference, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      storageMode: mode, isDecrypted: true,
      ...(keyEnvelope && { storageIdentity: { contentKeyEnvelope: keyEnvelope, provenanceKeyEnvelope: null } }),
    };
    const updated: DecryptedArtifact[] = [];
    const request = async (path: string, init?: RequestInit) => {
      expect(path).toBe(`/v1/artifacts/${artifactId}/content/binary`);
      const wire = JSON.parse(String(init?.body)) as ArtifactUpdateRequest;
      expect(wire.blob).toEqual({ blobId: reference.blobId });
      expect(wire.expectedBodyVersion).toBe(1);
      const opened = mode === 'plain' ? decodePlainArtifactStoredContent(wire.body!)
        : await new ArtifactEncryption(dataKey!).decryptBody(wire.body!);
      expect(opened).toEqual({ body: reference });
      return Response.json({ success: true, headerVersion: 2, bodyVersion: 2 });
    };
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    await updateArtifactWithHeaderViaApi({ credentials: { token: 't' }, artifactId, header: { title: 'Renamed' }, body: reference,
      expectedRevision: { headerVersion: 1, bodyVersion: 1 }, encryption, artifactDataKeys,
      getArtifact: () => current, request, updateArtifact: artifact => updated.push(artifact) });
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ body: reference, bodyVersion: 2, title: 'Renamed' });
  });
  it('refuses to rewrite a retained encrypted artifact while its content is locked', async () => {
    const updateArtifact = vi.fn();
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');

    await expect(updateArtifactWithHeaderViaApi({
      credentials: { token: 't', secret: 's' },
      artifactId: 'locked-artifact',
      header: { title: 'Replacement title' },
      body: 'replacement body',
      encryption: null,
      artifactDataKeys: new Map(),
      getArtifact: () => ({
        id: 'locked-artifact',
        title: null,
        header: null,
        body: undefined,
        headerVersion: 3,
        bodyVersion: 4,
        seq: 5,
        createdAt: 1,
        updatedAt: 2,
        isDecrypted: false,
        storageMode: 'e2ee',
        availability: {
          kind: 'locked',
          reason: 'encryption_material_unavailable',
        },
      }),
      updateArtifact,
    })).rejects.toThrow('Artifact locked-artifact is locked');

    expect(updateArtifact).not.toHaveBeenCalled();
  });

  it('updates passthrough header metadata in local decrypted artifacts', async () => {
    const encryption = await Encryption.create(new Uint8Array(32).fill(9));
    const artifactDataKeys: ArtifactDataKeyCache = new Map();
    const artifactId = 'a1';
    const dataEncryptionKey = ArtifactEncryption.generateDataEncryptionKey();
    artifactDataKeys.set(artifactId, { envelope: 'envelope-a1', dataKey: dataEncryptionKey });

    const current: DecryptedArtifact = {
      id: artifactId,
      header: { v: 1, kind: 'approval_request.v1', title: 'Approve export', approvalStatus: 'open' },
      title: 'Approve export',
      body: '{"v":1}',
      headerVersion: 1,
      bodyVersion: 1,
      seq: 1,
      createdAt: 0,
      updatedAt: 0,
      isDecrypted: true,
      storageMode: 'e2ee',
      storageIdentity: { contentKeyEnvelope: 'envelope-a1', provenanceKeyEnvelope: null },
    };

    const updated: DecryptedArtifact[] = [];

    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');

    await updateArtifactWithHeaderViaApi({
      credentials: { token: 't', secret: 's' },
      artifactId,
      request: async () => Response.json({ success: true, headerVersion: 2, bodyVersion: 2 }),
      header: { v: 1, kind: 'approval_request.v1', title: 'Approve export', approvalStatus: 'approved' },
      body: '{"v":1,"status":"approved"}',
      encryption,
      artifactDataKeys,
      getArtifact: () => current,
      updateArtifact: (artifact) => updated.push(artifact),
    });

    expect(updated).toHaveLength(1);
    expect(updated[0]?.header?.kind).toBe('approval_request.v1');
    expect(updated[0]?.header?.approvalStatus).toBe('approved');
    expect(updated[0]?.headerVersion).toBe(2);
    expect(updated[0]?.bodyVersion).toBe(2);
  });

  it('persists an explicit raw replacement even when a legacy display-only cache normalizes it to the same version', async () => {
    const displayHeader = { title: 'Future metadata', v: 2, excerpt: 'same body' };
    const rawReplacement = { ...displayHeader, v: 2.1 };
    const current: DecryptedArtifact = { id: 'document', header: displayHeader, title: displayHeader.title,
      body: 'same body', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      storageMode: 'plain', isDecrypted: true };
    const updated: DecryptedArtifact[] = [];
    const writes: ArtifactUpdateRequest[] = [];
    const { updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    await updateArtifactWithHeaderViaApi({ credentials: { token: 'token' }, artifactId: current.id,
      header: rawReplacement, body: current.body!, encryption: null, artifactDataKeys: new Map(), getArtifact: () => current,
      request: async (_path, init) => { writes.push(JSON.parse(String(init?.body)) as ArtifactUpdateRequest);
        return Response.json({ success: true, headerVersion: 2, bodyVersion: 1 }); },
      updateArtifact: (row) => updated.push(row) });
    expect(updated).toHaveLength(1);
    expect(updated[0]?.rawHeader).toEqual(rawReplacement);
    expect(decodePlainArtifactStoredContent(writes[0]!.header!)).toEqual(rawReplacement);
    expect(writes[0]?.body).toBeUndefined();
  });
});
