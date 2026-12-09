import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import fastify from 'fastify';
import {
  ENCRYPTED_DATA_KEY_LEGACY_TAG,
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  readEncryptedDataKeyEnvelopeV1Base64Tag,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import tweetnacl from 'tweetnacl';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { expect, it, onTestFinished } from 'vitest';
import { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createResourceDataKey, openResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createCredentialedAccountArtifactStore } from './accountArtifactStore';

async function fixture(initialMode: 'plain' | 'e2ee' = 'plain') {
  const app = fastify();
  const channel = await createRequesterCurrentnessSocketHarness();
  const accountId = 'artifact-sealing-owner';
  const homeId = 'srv_artifact_sealing_home';
  const accountSecret = new Uint8Array(32).fill(17);
  let currentRecipient;
  if (pqcWriterActivationEnabled && initialMode === 'e2ee') {
    const signingSeed = new Uint8Array(32).fill(27);
    const identity = tweetnacl.sign.keyPair.fromSeed(accountSecret);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(accountSecret)));
    const encodeBytes = (value: Uint8Array) => Buffer.from(value).toString('base64url');
    const binding = { v: 1 as const, homeId, accountId, ed25519Pk: encodeBytes(identity.publicKey), predecessorInstallations: [],
      mlDsa65Pk: encodeBytes(await deriveAccountMlDsa65PublicKey(signingSeed)), xWingDraft11Pk: encodeBytes(recipient.publicKey) };
    currentRecipient = { recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient: { binding,
      incumbentSignature: encodeBytes(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), identity.secretKey)),
      possessionSignature: encodeBytes(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, tweetnacl.randomBytes)),
    } };
  }
  const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  let mode = initialMode;
  let revoked = false;
  let modeReads = 0;
  let identityReads = 0;
  let writes = 0;
  let storedWrites = 0;
  let created: { id: string; dataEncryptionKey: string; provenanceDataEncryptionKey?: string } | undefined;
  app.addHook('onRequest', async request => { if (request.method === 'POST') writes++; });
  // The genuine HTTP boundary mirrors the server's terminal transaction refusal;
  // server owner suites separately prove the Account-mode storage decision.
  app.addHook('preHandler', async (request, reply) => {
    if (request.method !== 'POST') return;
    if (revoked) return reply.code(401).send({ error: 'unauthorized' });
    if (mode !== initialMode) return reply.code(400).send({ error: 'artifact_account_mode_mismatch' });
  });
  app.addContentTypeParser(ARTIFACT_UPLOAD_CONTENT_TYPE_V1, { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
  let afterHistory = () => {};
  const credentials = { token, encryption: initialMode === 'plain' ? null
    : { type: 'legacy' as const, secret: accountSecret } };
  const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode: initialMode });
  const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
    : encodeBase64(encryptWithDataKey(value, resource.dataKey));
  const header = { kind: 'example.v1', title: 'Private document' };
  const stored = { id: 'document', ownerAccountId: accountId, access: 'owner', encryptionMode: initialMode, kindHint: header.kind,
    header: encode(header), body: encode({ body: 'original' }),
    dataEncryptionKey: resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey, headerVersion: 1, bodyVersion: 1,
    seq: 1, createdAt: 1, updatedAt: 1 };
  app.get('/v1/account/encryption/currentness', async () => {
    identityReads++;
    return { ...createAccountEncryptionCurrentnessFixture({ mode, ...(pqcWriterActivationEnabled
      ? { pqEnrollmentAvailable: true, accountScopedWriteV2At: mode === 'e2ee' ? 1 : null } : {}) }),
      ...(mode === 'e2ee' ? currentRecipient : undefined) };
  });
  app.get('/v1/account/encryption', async (_request, reply) => {
    modeReads++;
    return revoked ? reply.code(401).send({ error: 'unauthorized' }) : { mode, updatedAt: 1 };
  });
  app.get('/v1/artifacts', async () => []);
  app.get('/v1/artifacts/document', async () => stored);
  app.get('/v1/artifacts/document/revisions/1', async () => {
    afterHistory();
    return { bodyVersion: 1, body: stored.body, createdAt: 1, sizeBytes: stored.body.length };
  });
  app.post('/v1/artifacts', async request => {
    storedWrites++;
    created = request.body as NonNullable<typeof created>;
    return { id: created.id, headerVersion: 1, bodyVersion: 1 };
  });
  const acknowledge = async () => { storedWrites++; return { success: true, headerVersion: 2, bodyVersion: 2 }; };
  app.post('/v1/artifacts/document', acknowledge);
  app.post('/v1/artifacts/document/revisions/1/restore', acknowledge);
  app.post(ARTIFACT_UPLOAD_PATH_V1, acknowledge);
  const serverBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  const holder = acquireRequesterAccountEncryptionCurrentness({ accountId, token, serverBaseUrl });
  onTestFinished(async () => { await holder.dispose(); await channel.close(); await app.close(); });
  await holder.read();
  const store = createCredentialedAccountArtifactStore(credentials, { serverIdentityId: homeId });
  return {
    store, stored, header, serverBaseUrl, channel, credentials,
    run: <T>(action: () => T) => runWithServerHttpBaseUrl(serverBaseUrl, action),
    change(change: 'mode' | 'epoch') { if (change === 'mode') mode = initialMode === 'plain' ? 'e2ee' : 'plain'; else revoked = true; },
    afterHistory(action: () => void) { afterHistory = action; },
    counts: () => ({ modeReads, identityReads, writes }),
    storedWrites: () => storedWrites,
    created: () => created,
  };
}

it('keeps ordinary Artifact opening on the connected observed identity', async () => {
  const f = await fixture();
  for (let i = 0; i < 2; i++) await expect(f.run(() => f.store.read('document'))).resolves.toMatchObject({ body: 'original' });
  expect(f.counts()).toEqual({ identityReads: 1, modeReads: 0, writes: 0 });
});

it.each(['plain', 'e2ee'] as const)('selects owner-only %s reads before opening foreign private bytes', async mode => {
  const f = await fixture(mode);
  const ownerRead = () => f.run(() => f.store.read('document', { ownerOnly: true, prepareRecipients: false }));
  await expect(ownerRead()).resolves.toMatchObject({ body: 'original', access: 'owner' });
  f.stored.ownerAccountId = 'foreign-account';
  f.stored.access = 'view';
  // Ordinary readers retain their granted access; creation lookup selects owners.
  await expect(f.run(() => f.store.read('document', { prepareRecipients: false })))
    .resolves.toMatchObject({ body: 'original', access: 'view' });
  f.stored.header = 'unreadable';
  f.stored.body = 'unreadable';
  await expect(ownerRead()).resolves.toBeNull();
  await expect(f.run(() => f.store.read('document', { prepareRecipients: false })))
    .rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
  expect(f.counts().writes).toBe(0);
});

it('settles an encrypted binary Artifact refusal without resealing after a late plain-mode commit', async () => {
  const f = await fixture('e2ee');
  const result: unknown = await f.run(() => f.store.create({ artifactId: '00000000-0000-4000-8000-000000000012', header: f.header,
    binary: { bytes: new Uint8Array([1, 2, 3]), mime: 'application/octet-stream' },
    beforeWrite: async () => f.change('mode'),
  })).catch((error: unknown) => error);
  expect(f.counts()).toEqual({ identityReads: 1, modeReads: 0, writes: 1 });
  expect(f.storedWrites()).toBe(0);
  expect(result).toMatchObject({ code: 'artifact_account_mode_mismatch' });
});

it.each(['create', 'update', 'restore'] as const)('settles the server Artifact %s mode refusal without another mode read or write', async operation => {
  const f = await fixture();
  const beforeWrite = async () => f.change('mode');
  if (operation === 'restore') f.afterHistory(() => f.change('mode'));
  const action = () => operation === 'create'
    ? f.store.create({ artifactId: 'document', header: f.header, body: 'private replacement', beforeWrite })
    : operation === 'update'
      ? f.store.update({ artifactId: 'document', expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: f.header, body: 'private replacement', beforeWrite })
      : f.store.revisions.restore({ artifactId: 'document', bodyVersion: 1, expectedRevision: { headerVersion: 1, bodyVersion: 1 } });
  if (operation === 'create') await expect(f.run(action)).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
  else await expect(f.run(action)).resolves.toMatchObject({ ok: false, errorCode: 'artifact_account_mode_mismatch' });
  expect(f.channel.clients.every(client => client.connected)).toBe(true);
  expect(f.counts()).toEqual({ identityReads: 1, modeReads: 0, writes: 1 });
  expect(f.storedWrites()).toBe(0);
});

it('settles server credential revocation on the next Artifact write without retrying', async () => {
  const f = await fixture();
  await expect(f.run(() => f.store.update({ artifactId: 'document',
    expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: f.header, body: 'private replacement',
    beforeWrite: async () => f.change('epoch'),
  }))).resolves.toMatchObject({ ok: false, errorCode: 'update_failed' });
  expect(f.counts()).toEqual({ identityReads: 1, modeReads: 0, writes: 1 });
  expect(f.storedWrites()).toBe(0);
});

it('seals Artifact content and private provenance to the admitted Account profile on CLI create', async () => {
  const f = await fixture('e2ee');
  await f.run(() => f.store.create({
    artifactId: '00000000-0000-4000-8000-000000000012', header: f.header, body: 'private document',
    savedBy: { kind: 'person', accountId: f.stored.ownerAccountId },
  }));
  const created = f.created();
  expect(created).toBeDefined();
  const expectedTag = pqcWriterActivationEnabled ? ENCRYPTED_DATA_KEY_OTHER_TAG : ENCRYPTED_DATA_KEY_LEGACY_TAG;
  expect([
    readEncryptedDataKeyEnvelopeV1Base64Tag(created?.dataEncryptionKey ?? ''),
    readEncryptedDataKeyEnvelopeV1Base64Tag(created?.provenanceDataEncryptionKey ?? ''),
  ]).toEqual([expectedTag, expectedTag]);
});

it.skipIf(!pqcWriterActivationEnabled)('uses the Account Notice purpose on CLI create and ordinary read', async () => {
  const f = await fixture('e2ee');
  const notice = { v: 1, source: { kind: 'host', topic: 'account_sign_in' }, type: 'update',
    resolved: false, signInId: 'known-sign-in' };
  const header = { ...notice, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, title: 'Recent sign-in', status: 'open' };
  const body = JSON.stringify(notice);
  await f.run(() => f.store.create({ header, body, noticeAccountId: f.stored.ownerAccountId }));
  const wrapped = f.created()?.dataEncryptionKey;
  if (!wrapped) throw new Error('Missing Notice key');
  const opened = await openResourceDataKey({ credentials: f.credentials, mode: 'e2ee', dataEncryptionKey: wrapped, purpose: 'account-notice' });
  if (opened.mode !== 'e2ee') throw new Error('Expected Notice encryption');
  await expect(openResourceDataKey({ credentials: f.credentials, mode: 'e2ee', dataEncryptionKey: wrapped, purpose: 'artifact' }))
    .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
  Object.assign(f.stored, { kindHint: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, dataEncryptionKey: wrapped,
    header: encodeBase64(encryptWithDataKey(header, opened.dataKey)), body: encodeBase64(encryptWithDataKey({ body }, opened.dataKey)) });
  await expect(f.run(() => f.store.read('document', { prepareRecipients: false }))).resolves.toMatchObject({ body });
});

it('seals a hosted archive through the same admitted Account Artifact codec', async () => {
  const f = await fixture('e2ee');
  const content = { header: f.header, body: 'private hosted archive' };
  const envelope = await f.run(() => f.store.prepareStoredEnvelope(content));
  expect(readEncryptedDataKeyEnvelopeV1Base64Tag(envelope.dataEncryptionKey))
    .toBe(pqcWriterActivationEnabled ? ENCRYPTED_DATA_KEY_OTHER_TAG : ENCRYPTED_DATA_KEY_LEGACY_TAG);
  await expect(f.run(() => f.store.openStoredEnvelope(envelope))).resolves.toEqual(content);
});
