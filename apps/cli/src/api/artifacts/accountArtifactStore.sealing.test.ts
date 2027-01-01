import { readOwnedNoticeListItemsV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import { PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1, resolveArtifactDataKeyPurposeV1, REVIEW_ARTIFACT_KIND_V1 as reviewKind, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import fastify from 'fastify';
import {
  ENCRYPTED_DATA_KEY_LEGACY_TAG,
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  ENCRYPTED_DATA_KEY_SELF_TAG,
  readEncryptedDataKeyEnvelopeV1Base64Tag,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { ApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createAccountSessionClientTransport } from '@/api/client/createAccountSessionClientTransport';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { writeCredentialsLegacy } from '@/persistence';
import { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createResourceDataKey, openResourceDataKey } from '@/api/encryption/resourceDataKey';
import { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { readDeploymentTargetLinkForHost } from '@/deployments/readTargetLinkForHost';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1, PROMPT_DOC_ARTIFACT_KIND_V2, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { MEMORY_DOC_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import { createArtifactOwnerRecipientFixture } from './accountArtifactStore.testkit';
import { createCredentialedAccountArtifactStore } from './accountArtifactStore';

function pairedToken(sub: string, exp: number) {
  return `e30.${Buffer.from(JSON.stringify({ sub, sid: 'artifact-sign-in', session: 'paired-terminal', exp })).toString('base64url')}.signature`;
}

async function fixture(initialMode: 'plain' | 'e2ee' = 'plain', paired = false) {
  const app = fastify();
  const channel = await createRequesterCurrentnessSocketHarness();
  const accountId = 'artifact-sealing-owner';
  const homeId = 'srv_artifact_sealing_home';
  const accountSecret = new Uint8Array(32).fill(17);
  const currentRecipient = initialMode === 'e2ee' ? await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret }) : undefined;
  const token = paired ? pairedToken(accountId, Math.floor(Date.now() / 1000) + 3600)
    : `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  app.get('/v1/features/authenticated', async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${token}`) return reply.code(401).send({ error: 'unauthorized' });
    return { features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } };
  });
  let mode = initialMode;
  let revoked = false;
  let modeReads = 0;
  let identityReads = 0;
  let writes = 0;
  let storedWrites = 0;
  let migrationRequired = false;
  let created: { id: string; header: string; body: string; dataEncryptionKey: string; provenanceDataEncryptionKey?: string } | undefined;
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
  app.get('/v1/account/encryption/currentness', async (_request, reply) => {
    identityReads++;
    if (migrationRequired) return reply.code(400).send({ error: 'migration-required',
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } });
    return { ...createAccountEncryptionCurrentnessFixture({ mode, ...({ pqEnrollmentAvailable: true, accountScopedWriteV2At: mode === 'e2ee' ? 1 : null }) }),
      ...(mode === 'e2ee' ? currentRecipient : undefined) };
  });
  app.get('/v1/account/encryption', async (_request, reply) => {
    modeReads++;
    return revoked ? reply.code(401).send({ error: 'unauthorized' }) : { mode, updatedAt: 1 };
  });
  app.get('/v1/artifacts', async () => []);
  app.get<{ Params: { id: string } }>('/v1/artifacts/:id', async (request, reply) =>
    request.params.id === stored.id ? stored : reply.code(404).send({ error: 'missing' }));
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
    store, stored, header, serverBaseUrl, channel, credentials, homeId,
    run: <T>(action: () => T) => runWithServerHttpBaseUrl(serverBaseUrl, action),
    change(change: 'mode' | 'epoch') { if (change === 'mode') mode = initialMode === 'plain' ? 'e2ee' : 'plain'; else revoked = true; },
    afterHistory(action: () => void) { afterHistory = action; },
    requireMigration() { migrationRequired = true; },
    counts: () => ({ modeReads, identityReads, writes }),
    storedWrites: () => storedWrites,
    created: () => created,
  };
}

it('uses the renewed paired sign-in for the first encrypted Artifact on a Home without a descriptor', async () => {
  const f = await fixture('e2ee', true);
  const launch = pairedToken(f.stored.ownerAccountId, 1);
  await withConfiguredDaemonTestHome({ prefix: 'artifact-renewal-',
    env: { HAPPIER_SERVER_URL: f.serverBaseUrl, HAPPIER_PUBLIC_SERVER_URL: f.serverBaseUrl },
  }, () => f.run(async () => {
    if (!f.credentials.encryption) throw new Error('Expected encrypted Account');
    await writeCredentialsLegacy({ secret: f.credentials.encryption.secret, token: f.credentials.token,
      refreshCredential: `hpr1.artifact-sign-in.${'a'.repeat(43)}` });
    const release = createAccountSessionClientTransport(launch).holdSignIn!();
    try {
      const store = createCredentialedAccountArtifactStore({ ...f.credentials, token: launch });
      await store.create({ header: f.header, body: 'private document' });
      expect(f.storedWrites()).toBe(1);
    } finally {
      release();
    }
  }));
});

it('cancels the authenticated Home lookup before sealing and retries on the same Artifact store', async () => {
  const f = await fixture('e2ee');
  const store = createCredentialedAccountArtifactStore(f.credentials);
  const controller = new AbortController();
  const cancelled = new Error('Artifact cancelled');
  const started = Promise.withResolvers<Pick<AbortSignal, 'aborted'> | null | undefined>();
  const response = Promise.withResolvers<Response>();
  const network = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
    started.resolve(init?.signal);
    init?.signal?.addEventListener('abort', () => response.reject(init.signal?.reason), { once: true });
    return await response.promise;
  });
  onTestFinished(() => { network.mockRestore(); });
  const write = (signal?: AbortSignal) => f.run(() => store.create({ header: f.header, body: 'private document', signal }));
  const pending = write(controller.signal);
  const requestSignal = await started.promise;
  controller.abort(cancelled);
  response.resolve(new Response(null, { status: 503 }));
  await expect(pending).rejects.toBe(cancelled);
  expect(String(network.mock.calls[0]?.[0])).toBe(`${f.serverBaseUrl}/v1/features/authenticated`);
  expect(requestSignal?.aborted).toBe(true);
  expect(f.counts()).toMatchObject({ identityReads: 1, writes: 0 });
  await write();
  expect(f.storedWrites()).toBe(1);
});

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
  expect(f.counts()).toMatchObject({ modeReads: 0, writes: 1 });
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
    savedBy: { kind: 'agent', accountId: f.stored.ownerAccountId, sessionId: 'making-session' },
  }));
  const created = f.created();
  expect(created).toBeDefined();
  const expectedTag = ENCRYPTED_DATA_KEY_OTHER_TAG;
  expect([
    readEncryptedDataKeyEnvelopeV1Base64Tag(created?.dataEncryptionKey ?? ''),
    readEncryptedDataKeyEnvelopeV1Base64Tag(created?.provenanceDataEncryptionKey ?? ''),
  ]).toEqual([expectedTag, expectedTag]);
});

it('preserves the Home recipient setup refusal when sealing an Artifact', async () => {
  const f = await fixture('e2ee');
  f.requireMigration();
  await expect(f.run(() => f.store.create({ header: f.header, body: 'private document' })))
    .rejects.toMatchObject({ code: 'recipient_key_unavailable', reason: 'encryption_setup_required' });
  expect(f.counts()).toMatchObject({ identityReads: 2, writes: 0 });
});

it('seals an Action approval with the admitted Home when no local Home profile is registered', async () => {
  const f = await fixture('e2ee');
  const deps = createCliActionDeps({ credentials: f.credentials, token: f.credentials.token,
    sessionId: 'cli-global', mode: 'e2ee', ctx: null,
    serverIdentityId: f.homeId, serverId: 'invocation-local-profile', serverHttpBaseUrl: f.serverBaseUrl,
    resolveServerFeaturesSnapshot: async () => ({ status: 'unsupported', reason: 'endpoint_missing' }),
    admittedAccountEncryptionMode: 'e2ee' });
  const request = ApprovalRequestV1Schema.parse({ v: 1, actionId: 'session.message.send', status: 'open',
    summary: 'Review message', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli', sessionId: 'session' },
    actionArgs: { sessionId: 'session', message: 'Hello' } });
  await expect(f.run(() => deps.approvalsCreate!({ request, serverId: f.homeId })))
    .resolves.toMatchObject({ artifactId: expect.any(String) });
  expect(readEncryptedDataKeyEnvelopeV1Base64Tag(f.created()?.dataEncryptionKey ?? '')).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
});

it('uses the Account Notice purpose on CLI create and ordinary read', async () => {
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

it('seals an executable archive as authored by the publishing Account', async () => {
  const f = await fixture('e2ee');
  const content = { header: { ...f.header, kind: PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1 }, body: 'private hosted archive' };
  const envelope = await f.run(() => f.store.prepareStoredEnvelope(content));
  expect(readEncryptedDataKeyEnvelopeV1Base64Tag(envelope.dataEncryptionKey))
    .toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
  await expect(f.run(() => f.store.openStoredEnvelope(envelope, { requireAccountAuthorship: true })))
    .resolves.toEqual({ ...content, authoredBy: 'account' });
});

/** The Account's own copy of a new key, as its devices make it for an item of this kind, and content sealed with that key. */
async function ownKey(f: Awaited<ReturnType<typeof fixture>>, purpose: ReturnType<typeof resolveArtifactDataKeyPurposeV1>) {
  const key = await createResourceDataKey({ suite: 'self', purpose, credentials: f.credentials, mode: 'e2ee' });
  if (key.mode !== 'e2ee') throw new Error('Expected an encrypted key');
  return { dataEncryptionKey: key.dataEncryptionKey, seal: (header: object, body: string) => ({ dataEncryptionKey: key.dataEncryptionKey,
    header: encodeBase64(encryptWithDataKey(header, key.dataKey)), body: encodeBase64(encryptWithDataKey({ body }, key.dataKey)) }) };
}

it.each([WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, reviewKind])('reads the author from the key purpose of the opened kind (listed as %s)', async kindHint => {
  const f = await fixture('e2ee');
  const review = await ownKey(f, resolveArtifactDataKeyPurposeV1(reviewKind));
  Object.assign(f.stored, review.seal({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, title: 'Workflow' }, '{}'), { kindHint });
  const read = (ownerAuthorshipRecovery?: 'workflow') => f.run(() => f.store.read('document', { prepareRecipients: false, ownerAuthorshipRecovery }));
  expect(await read().catch(() => null) ?? {}).not.toHaveProperty('authoredBy');
  await expect(read('workflow')).rejects.toBeDefined();
  await expect(f.run(() => f.store.openStoredEnvelope(review.seal({ kind: PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1, title: null }, 'archive'),
    { requireAccountAuthorship: true }))).rejects.toBeDefined();

  const workflow = await ownKey(f, resolveArtifactDataKeyPurposeV1(WORKFLOW_DEFINITION_ARTIFACT_KIND_V1));
  Object.assign(f.stored, workflow.seal({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, title: 'Workflow' }, '{}'), { kindHint: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 });
  await expect(read('workflow')).resolves.toMatchObject({ authoredBy: 'account', body: '{}' });
});

it.each(['new', 'older'] as const)('opens the Account’s %s Review', async age => {
  const f = await fixture('e2ee');
  const own = await ownKey(f, age === 'new' ? resolveArtifactDataKeyPurposeV1(reviewKind) : 'artifact');
  Object.assign(f.stored, own.seal({ kind: reviewKind, v: 1, reviewId: 'document', title: 'Review' }, '{}'), { kindHint: reviewKind });
  const read = await f.run(() => f.store.read('document', { prepareRecipients: false }));
  expect(read).toMatchObject({ body: '{}', header: { title: 'Review' } });
  // An older one opens like every other item, and says nothing about who made it.
  expect(read?.authoredBy).toBe(age === 'new' ? 'account' : undefined);
});

it('keeps an archive saved before archives had a key purpose readable, and asks to publish it again', async () => {
  const f = await fixture('e2ee');
  const envelope = (await ownKey(f, 'artifact')).seal({ kind: PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1, title: null }, 'archive');
  const opened = await f.run(() => f.store.openStoredEnvelope(envelope));
  expect(opened).toMatchObject({ body: 'archive' });
  expect(opened).not.toHaveProperty('authoredBy');
  await expect(f.run(() => f.store.openStoredEnvelope(envelope, { requireAccountAuthorship: true })))
    .rejects.toMatchObject({ errorCode: 'saved_content_authorship_required' });
});

it('opens a saved personal deployment target link automatically after sealing with the authoring Account root', async () => {
  const f = await fixture('e2ee');
  const header = { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Target link', environmentId: 'staging' };
  const ref = { contentArtifactId: f.stored.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
  const open = async (sealAsOwner?: false) => {
    await f.run(() => f.store.create({ artifactId: ref.contentArtifactId, header, body: '{}', sealAsOwner }));
    const created = f.created();
    if (!created) throw new Error('Expected stored target link');
    Object.assign(f.stored, created, { kindHint: header.kind });
    return await f.run(() => f.store.read(ref.contentArtifactId, { prepareRecipients: false }));
  };
  const older = await open(false);
  expect(readDeploymentTargetLinkForHost(ref, older, { authority: 'present_user' }, { id: 'staging' })).toMatchObject({ ok: true });
  expect(() => readDeploymentTargetLinkForHost(ref, older, { authority: 'account_automation' }, { id: 'staging' }))
    .toThrow(expect.objectContaining({ code: 'saved_content_authorship_required' }));
  const saved = await open();
  expect(readEncryptedDataKeyEnvelopeV1Base64Tag(f.created()?.dataEncryptionKey ?? '')).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
  if (!saved) throw new Error('Expected saved target link');
  expect(readDeploymentTargetLinkForHost(ref, saved, { authority: 'account_automation' }, { id: 'staging' })).toMatchObject({ ok: true });
  for (const authority of ['account_automation', 'present_user'] as const)
    for (const owner of [undefined, { kind: 'team' as const, teamId: 'team' }])
      expect(() => readDeploymentTargetLinkForHost(ref, saved, { authority }, { id: 'production', owner }))
        .toThrow(expect.objectContaining({ code: 'target_mismatch' }));
  // A link saved before links named their Environment keeps working for a person.
  const unnamed = { ...saved, header: { kind: header.kind, title: header.title } };
  expect(readDeploymentTargetLinkForHost(ref, unnamed, { authority: 'present_user' }, { id: 'staging' })).toMatchObject({ ok: true });
  expect(() => readDeploymentTargetLinkForHost(ref, unnamed, { authority: 'account_automation' }, { id: 'staging' }))
    .toThrow(expect.objectContaining({ code: 'saved_content_authorship_required' }));
  await expect(f.run(() => f.store.read(ref.contentArtifactId, { prepareRecipients: false,
    expectedOwner: { kind: 'account', accountId: 'another-account' } }))).resolves.toBeNull();
});

it('seals new Reviews and prompts as their Account, and uses a recipient copy for Designs', async () => {
  const f = await fixture('e2ee');
  const reviewId = 'review-1';
  const sealed: Record<string, unknown> = {};
  for (const header of [{ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Review' },
    { kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Doc' }, { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Design' }]) {
    await f.run(() => f.store.create({ artifactId: reviewId, header, body: '{}' }));
    sealed[header.kind] = readEncryptedDataKeyEnvelopeV1Base64Tag(f.created()?.dataEncryptionKey ?? '');
  }
  expect(sealed).toEqual({ [REVIEW_ARTIFACT_KIND_V1]: ENCRYPTED_DATA_KEY_SELF_TAG,
    [PROMPT_DOC_ARTIFACT_KIND_V2]: ENCRYPTED_DATA_KEY_SELF_TAG, [DESIGN_WORK_ARTIFACT_KIND_V1]: ENCRYPTED_DATA_KEY_OTHER_TAG });
});

it('reopens a saved memory document using its own key copy and keeps recipient copies readable', async () => {
  const f = await fixture('e2ee');
  const { id } = f.stored;
  const header = { v: 1, kind: MEMORY_DOC_ARTIFACT_KIND_V1, title: 'Working memory' };
  const body = JSON.stringify({ v: 1, index: [], topics: [] });
  const readOptions = { prepareRecipients: false };
  await f.run(async () => {
    for (const sealAsOwner of [false, undefined] as const) {
      const { artifactId } = await f.store.create({ artifactId: id, header, body, sealAsOwner });
      Object.assign(f.stored, f.created(), { kindHint: header.kind });
      const opened = await f.store.read(artifactId, readOptions);
      expect(opened).toMatchObject({ body, header });
      expect(opened?.authoredBy).toBe(sealAsOwner === false ? undefined : 'account');
    }
  });
});

it('keeps an older encrypted archive readable but requires authorship for execution', async () => {
  const f = await fixture('e2ee');
  await expect(f.run(() => f.store.openStoredEnvelope(f.stored))).resolves.toMatchObject({ body: 'original' });
  await expect(f.run(() => f.store.openStoredEnvelope(f.stored, { requireAccountAuthorship: true })))
    .rejects.toMatchObject({ errorCode: 'saved_content_authorship_required', effectAttempted: false });
});

it('opens an executable archive on a plain Account', async () => {
  const f = await fixture();
  const content = { header: f.header, body: 'plain hosted archive' };
  const envelope = await f.run(() => f.store.prepareStoredEnvelope(content));
  await expect(f.run(() => f.store.openStoredEnvelope(envelope, { requireAccountAuthorship: true })))
    .resolves.toEqual(content);
});

it('keeps the selected row in the opened notice body and omits its picture on an encrypted Home', async () => {
  const f = await fixture('e2ee');
  const listItem = {
    id: 'delivery-6',
    fields: { subject: 'Private support request' },
    answered: false,
    picture: 'https://example.test/attachment.png',
    open: { kind: 'discussion' as const, discussion: { serverId: 'original-home', discussionId: 'original-discussion' }, messageId: 'delivery-6' },
  };
  const { createCliNotificationActionDeps } = await import('@/session/actions/cliActionDeps/notifications');
  const { withWorkflowPrivateNotice } = await import('@/daemon/workflows/workflowActionAdmission');
  const notifier = createCliNotificationActionDeps({ credentials: f.credentials, serverHttpBaseUrl: f.serverBaseUrl }, null);
  const context = withWorkflowPrivateNotice({ surface: 'agent', actionRequestId: 'list-reading', serverIdentityId: f.homeId },
    'list-reading', { kind: 'list', items: [listItem] });
  const delivery = await f.run(() => notifier.notificationsNotifyMe!({ title: 'New message', message: 'Inbox update',
    open: { kind: 'workflow_run', runId: 'originating-workflow' } }, context));
  expect(delivery).toMatchObject({ attemptedChannels: 0, deliveredChannels: 0 });
  const sealed = f.created();
  if (!sealed) throw new Error('Missing private notice');
  const key = await openResourceDataKey({
    credentials: f.credentials, mode: 'e2ee', dataEncryptionKey: sealed.dataEncryptionKey, purpose: 'account-notice',
  });
  if (key.mode !== 'e2ee') throw new Error('Expected Notice encryption');
  const header = decryptWithDataKey(decodeBase64(sealed.header), key.dataKey);
  const wrappedBody = decryptWithDataKey(decodeBase64(sealed.body), key.dataKey);
  expect(JSON.stringify(header)).not.toContain('Private support request');
  expect(header).not.toHaveProperty('listItems');
  expect(header).toMatchObject({ source: { topic: 'notify_me' }, excerpt: expect.stringContaining('Inbox update') });
  expect(header).not.toHaveProperty('source.open');
  expect(wrappedBody).not.toBeNull();
  const body = (wrappedBody as { body: unknown }).body;
  expect(readOwnedNoticeListItemsV1({
    ownerAccountId: f.stored.ownerAccountId, access: 'owner', publicAudience: 'none', header, body,
  }, f.stored.ownerAccountId)).toEqual([{ id: listItem.id, fields: listItem.fields, answered: false, open: listItem.open }]);
  expect(body).not.toContain(listItem.picture);
  expect(readOwnedNoticeListItemsV1({
    ownerAccountId: f.stored.ownerAccountId, access: 'owner', publicAudience: 'none', header, body,
  }, 'another-account')).toBeUndefined();
});
