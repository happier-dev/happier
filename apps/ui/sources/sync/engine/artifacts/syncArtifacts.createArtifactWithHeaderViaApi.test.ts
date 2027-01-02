import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import {
  ENCRYPTED_DATA_KEY_LEGACY_TAG,
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  ENCRYPTED_DATA_KEY_SELF_TAG,
  readEncryptedDataKeyEnvelopeV1Base64Tag,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';

import { addSealingAccountHomeForTests, captureFixtureServerCredentialScope, makeSignedAccountResourceRecipient, saveAccountResourceRecipientTestHome } from '@/dev/testkit/harness/accountResourceRecipient';
import { createAccountTokenForTests, createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { Encryption } from '@/sync/encryption/encryption';
import type { ArtifactDataKeyCache } from './syncArtifacts';
import type { Artifact, ArtifactCreateRequest, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { ArtifactBodyV1Schema, type ArtifactBlobStoredContentV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1, PROMPT_DOC_ARTIFACT_KIND_V2, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { decodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { encodeBase64 } from '@/encryption/base64';
import { openArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { createDeferred } from '@/dev/testkit';
import { projectArtifactBoundaryReadRow, projectArtifactStoredKind } from '@/dev/testkit/harness/artifactStoreBoundary';

const homes = createHomeGovernanceHarness();
afterEach(() => homes.reset());

async function createArtifactOwnerFixture(name: string) {
  const accountId = 'owner';
  const secret = new Uint8Array(32).fill(9);
  const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
  const { serverId, currentness } = await addSealingAccountHomeForTests(homes, { name, serverIdentityId: `srv_artifact_${name}`,
    serverUrl: `https://${name}.test`, accountId, credentials, active: false });
  await captureFixtureServerCredentialScope(serverId);
  return { credentials, serverId, currentness, encryption: await Encryption.create(secret) };
}

describe('createArtifactWithHeaderViaApi', () => {
  it('creates Documents across unchanged and changed Account recipient currentness', async () => {
    const owner = await createArtifactOwnerFixture('document-recipient-currentness');
    const { createArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const statuses: number[] = [];
    const validators: (string | null)[] = [];
    const documents: DecryptedArtifact[] = [];
    let version = 1;
    const request = async (path: string, init?: RequestInit) => {
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) {
        const headers = new Headers(init?.headers);
        expect(headers.get('Authorization')).toBe(`Bearer ${owner.credentials.token}`);
        const validator = headers.get('If-None-Match');
        validators.push(validator);
        const etag = `"document-recipient-${version}"`;
        const response = validator === etag
          ? new Response(null, { status: 304, headers: { etag } })
          : Response.json({ ...owner.currentness, version, updatedAt: version }, { headers: { etag } });
        statuses.push(response.status);
        return response;
      }
      if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
      expect(path).toBe('/v1/artifacts');
      const input = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
      return Response.json({ ...input, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
    };
    const createDocument = (title: string) => createArtifactWithHeaderViaApi({ ...owner, accountMode: 'e2ee',
      header: { kind: PROMPT_DOC_ARTIFACT_KIND_V2, title }, body: title, artifactDataKeys: new Map(),
      request, addArtifact: document => documents.push(document) });
    await createDocument('First document');
    await createDocument('Second document');
    version++;
    await createDocument('Third document');

    expect(validators).toEqual([null, '"document-recipient-1"', '"document-recipient-1"']);
    expect(statuses).toEqual([200, 304, 200]);
    expect(documents.map(document => [document.title, document.body])).toEqual([
      ['First document', 'First document'], ['Second document', 'Second document'], ['Third document', 'Third document'],
    ]);
  });

  it('honors explicit provenance omission for a portable release on create and update', async () => {
    const writes: Record<string, unknown>[] = [];
    let current: DecryptedArtifact | undefined;
    let stored: Artifact | undefined;
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
      if (stored && path === `/v1/artifacts/${stored.id}` && (init?.method ?? 'GET') === 'GET') return Response.json(stored);
      if (stored && path === `/v1/artifacts/${stored.id}/access/grants`) return Response.json(
        ArtifactAccessGrantsListResponseV1Schema.parse({ artifactId: stored.id, ownerAccountId: 'owner', access: 'owner', grants: [] }));
      const wire = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
      writes.push({ ...wire });
      if (path === '/v1/artifacts') {
        stored = { ...wire, ...projectArtifactStoredKind(wire.kind), ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        return Response.json(stored);
      }
      return Response.json({ success: true, headerVersion: 2, bodyVersion: 2 });
    };
    const { createArtifactWithHeaderViaApi, updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'owner' })), 'base64url')}.signature`;
    const shared = { credentials: { token }, encryption: null, artifactDataKeys: new Map(), request };
    const artifactId = await createArtifactWithHeaderViaApi({ ...shared, header: { kind: 'bot_template.v1', title: 'Helper' },
      body: 'release', savedBy: null, addArtifact: artifact => { current = artifact; } });
    await updateArtifactWithHeaderViaApi({ ...shared, artifactId, header: { kind: 'bot_template.v1', title: 'Helper' },
      body: 'next release', savedBy: null, getArtifact: () => current, updateArtifact: artifact => { current = artifact; } });
    expect(current?.provenance).toBeUndefined();
    for (const write of writes) expect(write).not.toHaveProperty('provenance');
  });
  it('preserves valid long private kinds on create and update without an unrepresentable public hint', async () => {
    const writes: Record<string, unknown>[] = [];
    let current: DecryptedArtifact | undefined;
    const longKind = 'custom.'.repeat(40);
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
      const wire = JSON.parse(String(init?.body)) as Record<string, unknown>;
      writes.push(wire);
      return Response.json(path === '/v1/artifacts'
        ? { ...wire, kind: null, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }
        : { success: true, headerVersion: 2, bodyVersion: 2 });
    };
    const { createArtifactWithHeaderViaApi, updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const shared = { credentials: { token: 't' }, encryption: null, artifactDataKeys: new Map(), request };
    const artifactId = await createArtifactWithHeaderViaApi({ ...shared,
      header: { kind: longKind, title: 'Custom' }, body: 'created', addArtifact: artifact => { current = artifact; } });
    expect(current).toMatchObject({ rawHeader: { kind: longKind }, body: 'created' });
    await updateArtifactWithHeaderViaApi({ ...shared, artifactId, header: { kind: `${longKind}updated`, title: 'Changed' },
      body: 'updated', getArtifact: () => current, updateArtifact: artifact => { current = artifact; } });
    expect(current).toMatchObject({ rawHeader: { kind: `${longKind}updated` }, body: 'updated' });
    expect(writes).toHaveLength(2);
    for (const write of writes) expect(write).not.toHaveProperty('kind');
  });

  it.each([false, true])('derives the indexed kind from the actual header for create and update (omit actor: %s)', async omitActor => {
    const writes: Record<string, unknown>[] = [];
    let current: DecryptedArtifact | undefined;
    let stored: Artifact | undefined;
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
      if (stored && path === `/v1/artifacts/${stored.id}` && (init?.method ?? 'GET') === 'GET') return Response.json(stored);
      const wire = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
      writes.push({ ...wire });
      if (path === '/v1/artifacts') {
        stored = { ...wire, ...projectArtifactStoredKind(wire.kind), ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        return Response.json(stored);
      }
      return Response.json({ success: true, headerVersion: 2, bodyVersion: 2 });
    };
    const { createArtifactWithHeaderViaApi, updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const shared = { credentials: { token: 't' }, serverId: 'artifact-kind-home', encryption: null,
      artifactDataKeys: new Map(), request };
    const creator = { kind: 'agent' as const, accountId: 'owner', sessionId: 'creator-session' };
    const editor = { kind: 'person' as const, accountId: 'owner' };
    const artifactId = await createArtifactWithHeaderViaApi({ ...shared,
      header: { v: 1, kind: 'prompt_bundle.v2', bundleSchemaId: 'skills.skill_md_v1', title: 'Skill' },
      body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: [{ path: 'SKILL.md', contentKind: 'utf8',
        contentBase64: encodeBase64(new TextEncoder().encode('---\nname: skill\ndescription: Example skill\n---\nInstructions'), 'base64') }] }),
      savedBy: creator, addArtifact: artifact => { current = artifact; } });
    expect(current?.provenance).toEqual({ savedBy: creator, skillCreator: creator });
    // The warm header inventory has no private metadata. A write must acquire its
    // existing revision basis before replacing metadata, rather than erase creator.
    if (!current) throw new Error('Missing created skill');
    const { provenance: _privateMetadata, body: _body, ...headerOnly } = current;
    current = headerOnly;
    await updateArtifactWithHeaderViaApi({ ...shared, artifactId,
      header: { kind: 'prompt_doc.v2', title: 'Prompt' }, body: 'prompt', savedBy: omitActor ? null : editor,
      getArtifact: () => current, updateArtifact: artifact => { current = artifact; } });
    expect(current?.provenance).toEqual({ savedBy: omitActor ? creator : editor, skillCreator: creator });
    expect(writes.map(write => write.kind)).toEqual(['v1:skill:prompt_bundle.v2', 'v1:prompt:prompt_doc.v2']);
  });
  it('writes approval state and Session hints in the same header revision on creation and settlement', async () => {
    const writes: Record<string, unknown>[] = [];
    let current: DecryptedArtifact | undefined;
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
      const wire = JSON.parse(String(init?.body)) as Record<string, unknown>;
      writes.push(wire);
      return Response.json(path === '/v1/artifacts'
        ? { ...wire, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }
        : { success: true, headerVersion: 2, bodyVersion: 2 });
    };
    const { createArtifactWithHeaderViaApi, updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const shared = { credentials: { token: 't' }, encryption: null, artifactDataKeys: new Map(), request };
    const header = { kind: 'approval_request.v1', approvalStatus: 'open', sessionId: 'requesting-session' };
    const artifactId = await createArtifactWithHeaderViaApi({ ...shared, header, body: 'request',
      addArtifact: artifact => { current = artifact; } });
    await updateArtifactWithHeaderViaApi({ ...shared, artifactId, header: { ...header, approvalStatus: 'executed' }, body: 'receipt',
      getArtifact: () => current, updateArtifact: artifact => { current = artifact; } });
    expect(writes).toMatchObject([{ approvalState: 'open', approvalSessionId: 'requesting-session', header: expect.any(String) },
      { approvalState: 'executed', approvalSessionId: 'requesting-session', header: expect.any(String), expectedHeaderVersion: 1 }]);
  });
  it('carries the exact decision source to Home on lazy create and existing-document correction', async () => {
    const { CoordinationMessageRefV1Schema } = await import('@happier-dev/protocol/discussions/references');
    const memoryDecisionSource = CoordinationMessageRefV1Schema.parse({ kind: 'session',
      session: { serverId: 'home', sessionId: 'source-session' }, messageId: 'committed-message' });
    const writes: Record<string, unknown>[] = [];
    let current: DecryptedArtifact | undefined;
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
      const wire = JSON.parse(String(init?.body)) as Record<string, unknown>;
      writes.push(wire);
      return Response.json(path === '/v1/artifacts' || path === '/v1/artifacts/memory-decision/create'
        ? { ...wire, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }
        : { success: true, headerVersion: 2, bodyVersion: 2 });
    };
    const { createArtifactWithHeaderViaApi, updateArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const shared = { credentials: { token: 't' }, header: { kind: 'memory_doc.v1', title: 'Memory' },
      encryption: null, artifactDataKeys: new Map(), request, memoryDecisionSource };
    const artifactId = await createArtifactWithHeaderViaApi({ ...shared, body: 'decision', addArtifact: artifact => { current = artifact; } });
    await updateArtifactWithHeaderViaApi({ ...shared, artifactId, body: 'corrected decision',
      expectedRevision: { headerVersion: 1, bodyVersion: 1 }, getArtifact: () => current,
      updateArtifact: artifact => { current = artifact; } });
    expect(writes).toMatchObject([{ memoryDecisionSource }, { memoryDecisionSource,
      expectedHeaderVersion: 1, expectedBodyVersion: 1 }]);
    expect(current?.body).toBe('corrected decision');
  });
  it.each(['plain', 'e2ee'] as const)('reads a newly saved %s document on the creating and fresh clients with independent private provenance custody', async mode => {
    const seed = new Uint8Array(32).fill(9);
    const encryption = mode === 'e2ee' ? await Encryption.create(seed) : null;
    const artifactDataKeys: ArtifactDataKeyCache = new Map();
    const homeId = 'srv_artifact_owner_test';
    const accountId = 'owner';
    const recipient = mode === 'e2ee'
      ? await makeSignedAccountResourceRecipient({ homeId, accountId, recoverySecret: seed }) : null;
    const serverId = recipient ? await saveAccountResourceRecipientTestHome(homeId) : undefined;
    if (serverId) captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId } });
    let stored: Artifact | undefined;
    const writtenKeys: string[] = [];
    const calls: string[] = [];
    // Only HTTP is substituted. These are the ordinary create, full-read and
    // recipient-census route projections; real writer/openers and crypto run below it.
    const request = async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 && recipient) {
        return Response.json({ mode, version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, ...recipient.projection });
      }
      if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
      if (path === '/v1/artifacts' && init?.method === 'POST') {
        const input = JSON.parse(String(init.body)) as ArtifactCreateRequest;
        writtenKeys.push(input.dataEncryptionKey, input.provenanceDataEncryptionKey ?? '');
        const { expectedOwnerContentPublicKeyFingerprint: _expectedFingerprint, ...persisted } = input;
        stored = { ...persisted, ...projectArtifactStoredKind(input.kind), ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        return Response.json(stored);
      }
      if (!stored) throw new Error('Read before create');
      if (path === '/v1/artifacts/read') return Response.json({ items: [{ artifactId: stored.id, ok: true,
        artifact: { ...projectArtifactBoundaryReadRow(stored), publicAudience: 'none' }, recipientCensus: { artifactId: stored.id,
          ownerAccountId: 'owner', access: 'owner', encryptionMode: mode, dataEncryptionKey: stored.dataEncryptionKey,
          callerDataEncryptionKey: stored.dataEncryptionKey, provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey,
          callerProvenanceDataEncryptionKey: stored.provenanceDataEncryptionKey, recipients: [] } }] });
      if (path === `/v1/artifacts/${stored.id}/access/recipients`) return Response.json({ artifactId: stored.id,
        ownerAccountId: 'owner', access: 'owner', encryptionMode: mode, dataEncryptionKey: stored.dataEncryptionKey,
        callerDataEncryptionKey: stored.dataEncryptionKey, provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey,
        callerProvenanceDataEncryptionKey: stored.provenanceDataEncryptionKey, recipients: [] });
      if (path === `/v1/artifacts/${stored.id}`) return Response.json(stored);
      throw new Error(`Unexpected Artifact route: ${path}`);
    };
    const { createArtifactWithHeaderViaApi, fetchArtifactWithBodyFromApi, decryptArtifactListItem } = await import('./syncArtifacts');
    const added: DecryptedArtifact[] = [];
    const provenance = { savedBy: { kind: 'agent' as const, accountId: 'owner', sessionId: 'private-session' } };
    const id = await createArtifactWithHeaderViaApi({ credentials: { token: 't' }, serverId, header: { kind: 'text', title: 'Saved document' },
      body: 'Exact saved body: 😀\nsecond line', ...provenance, encryption, artifactDataKeys, request,
      addArtifact: artifact => added.push(artifact) });
    expect(added).toMatchObject([{ id, isDecrypted: true, body: 'Exact saved body: 😀\nsecond line', provenance }]);
    const freshEncryption = mode === 'e2ee' ? await Encryption.create(seed) : null;
    for (const client of [{ encryption, artifactDataKeys }, { encryption: freshEncryption, artifactDataKeys: new Map() }]) {
      const opened = await fetchArtifactWithBodyFromApi({ credentials: { token: 't' }, artifactId: id, request, ...client });
      expect(opened).toMatchObject({ id, isDecrypted: true, body: 'Exact saved body: 😀\nsecond line', bodyVersion: 1, provenance });
      if (!stored) throw new Error('Missing persisted document');
      const { body: _body, ...headerOnly } = stored;
      const listed = await decryptArtifactListItem({ artifact: headerOnly, ...client });
      expect(listed).toMatchObject({ id, isDecrypted: true, title: 'Saved document', provenance });
      expect(listed?.body).toBeUndefined();
    }
    if (mode === 'e2ee') {
      const expectedTag = ENCRYPTED_DATA_KEY_OTHER_TAG;
      expect(writtenKeys.map(readEncryptedDataKeyEnvelopeV1Base64Tag)).toEqual([expectedTag, expectedTag]);
    }
    expect(calls.filter(call => call === `GET /v1/artifacts/${id}`)).toHaveLength(mode === 'e2ee' ? 0 : 2);
    expect(calls.filter(call => call === 'POST /v1/artifacts/read')).toHaveLength(mode === 'e2ee' ? 2 : 0);
    expect(calls.filter(call => call.endsWith('/access/recipients'))).toHaveLength(0);
  });
  it.each(['plain', 'e2ee'] as const)('creates a %s item for the Team it names and never settles for a personal one', async mode => {
    const { currentness, ...keyholder } = await createArtifactOwnerFixture(`team-create-${mode}`);
    const creator = mode === 'e2ee' ? keyholder : { credentials: { token: 't' }, encryption: null };
    const owner = { kind: 'team', teamId: 'team-1' } as const;
    const writes: ArtifactCreateRequest[] = [], reads: string[] = [];
    let stored: object = { owner, access: 'admin', canManageGrants: true, canDelete: true };
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return Response.json(currentness);
      if (init?.method !== 'POST') { reads.push(path); return Response.json({ teamId: 'team-1', recipients: [] }); }
      const { expectedOwnerContentPublicKeyFingerprint: _fingerprint, recipientKeyEnvelopes, owner: _owner, ...row } = JSON.parse(String(init.body)) as ArtifactCreateRequest;
      writes.push({ ...row, recipientKeyEnvelopes, owner: _owner });
      return Response.json({ ...row, ...stored, encryptionMode: mode, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 });
    };
    const { createArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const added: DecryptedArtifact[] = [];
    const create = () => createArtifactWithHeaderViaApi({ ...creator, owner, header: { title: 'Team page' }, body: 'Team text', savedBy: null,
      artifactDataKeys: new Map(), request, addArtifact: artifact => added.push(artifact) });
    const id = await create();
    expect(writes[0]).toMatchObject({ id, owner });
    expect(added).toMatchObject([{ id, owner, body: 'Team text', canDelete: true }]);
    expect(reads).toEqual(mode === 'e2ee' ? ['/v1/artifacts/access/create-recipients?teamId=team-1'] : []);
    expect(writes[0]?.provenanceDataEncryptionKey).toBeUndefined();
    stored = { ownerAccountId: 'owner', access: 'owner' };
    await expect(create()).rejects.toMatchObject({ code: 'artifact_owner_mismatch' });
  });
  it('publishes content without actor disclosure to a recipient holding the public-share content key', async () => {
    const { currentness, ...owner } = await createArtifactOwnerFixture('public-artifact');
    const artifactDataKeys: ArtifactDataKeyCache = new Map();
    let saved: ArtifactCreateRequest | undefined;
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return Response.json(currentness);
      saved = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
      return Response.json({ ...saved, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 });
    };
    const { createArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const id = await createArtifactWithHeaderViaApi({ ...owner, header: { title: 'Published' }, body: 'Shared text',
      savedBy: { kind: 'agent', accountId: 'owner', sessionId: 'private-session' }, artifactDataKeys, request, addArtifact: () => {} });
    if (!saved) throw new Error('Missing write');
    // Public links wrap this exact content key; exercise the real codec a recipient can use.
    const contentDataKey = artifactDataKeys.get(id)!.dataKey;
    const publicCodec = new ArtifactEncryption(contentDataKey);
    expect(await publicCodec.decryptBody(saved.body)).toEqual({ body: 'Shared text' });
    const provenanceEnvelope = saved.provenanceDataEncryptionKey;
    if (!provenanceEnvelope) throw new Error('Missing private attribution envelope');
    expect(readEncryptedDataKeyEnvelopeV1Base64Tag(provenanceEnvelope)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
    const privateKey = await owner.encryption.decryptEncryptionKey(provenanceEnvelope, {
      serverId: owner.serverId, accountId: 'owner', dataKeyPurpose: 'artifact-provenance',
    });
    expect(privateKey).not.toEqual(contentDataKey);
    await expect(openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: id, bodyVersion: 1,
      provenance: saved.provenance, contentDataKey, dataKey: privateKey })).resolves.toEqual({ savedBy: {
        kind: 'agent', accountId: 'owner', sessionId: 'private-session' } });
    await expect(openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: id, bodyVersion: 1,
      provenance: saved.provenance, contentDataKey })).resolves.toEqual({ savedBy: { kind: 'agent', accountId: 'owner' } });
  });
  it.each(['plain', 'e2ee'] as const)('creates a personal %s Workflow with its authored preview and custody', async mode => {
    const keyholder = mode === 'e2ee' ? await createArtifactOwnerFixture('personal-workflow') : null;
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const body = JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'review', document: { text: 'Actual authored step', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    } });
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 && keyholder) return Response.json(keyholder.currentness);
      const input = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
      if (mode === 'plain') expect(decodePlainArtifactStoredContent(input.header)).toMatchObject({ previewSteps: ['Actual authored step'] });
      else expect(readEncryptedDataKeyEnvelopeV1Base64Tag(input.dataEncryptionKey)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
      return Response.json({ ...input, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 });
    };
    const { createArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    const added: DecryptedArtifact[] = [];
    await createArtifactWithHeaderViaApi({ ...(keyholder ?? { credentials: { token: 't' }, encryption: null }), artifactId, accountMode: mode,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
        metadata: { title: 'Flow' }, previewSteps: ['Stale label'] }, body,
      artifactDataKeys: new Map(), request, addArtifact: artifact => added.push(artifact) });
    expect(added[0]?.title).toBe('Flow');
    expect(added[0]?.rawHeader).toMatchObject({ metadata: { title: 'Flow' } });
  });
  it('writes and reopens Review, Document and Design keys from a cold Artifact page', async () => {
    const keyholder = await createArtifactOwnerFixture('personal-review');
    const { createArtifactWithHeaderViaApi, decryptArtifactListItems } = await import('./syncArtifacts');
    const rows: Artifact[] = [];
    const recipientReads: number[] = [];
    const headers = [{ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, title: 'Review' },
      { kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Doc' }, { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Design' }];
    const writeOpens = vi.spyOn(keyholder.encryption, 'decryptEncryptionKeys');
    for (const [index, titleHeader] of headers.entries()) {
      const artifactId = `11111111-1111-4111-8111-11111111111${index}`;
      const header = index === 0 ? { ...titleHeader, reviewId: artifactId } : titleHeader;
      let reads = 0;
      await createArtifactWithHeaderViaApi({ ...keyholder, artifactId, accountMode: 'e2ee', header, body: '{}', artifactDataKeys: new Map(), addArtifact: () => {},
        request: async (path: string, init?: RequestInit) => {
          if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
          if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) {
            reads++;
            return Response.json(keyholder.currentness);
          }
          const input = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
          const row: Artifact = { ...input, ...projectArtifactStoredKind(input.kind), ownerAccountId: 'owner', access: 'owner',
            encryptionMode: 'e2ee', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
          rows.push(row);
          return Response.json(row);
        } });
      recipientReads.push(reads);
    }
    expect(recipientReads).toEqual([1, 1, 1]);
    expect(writeOpens).not.toHaveBeenCalled();
    expect(rows.map(row => readEncryptedDataKeyEnvelopeV1Base64Tag(row.dataEncryptionKey)))
      .toEqual([ENCRYPTED_DATA_KEY_SELF_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG]);
    const reader = await Encryption.create(new Uint8Array(32).fill(9));
    const opens = vi.spyOn(reader, 'decryptEncryptionKeys');
    const opened = await decryptArtifactListItems({ artifacts: rows, encryption: reader,
      artifactDataKeys: new Map(), includeBody: true });
    expect(opened.map(({ title, body }) => [title, body])).toEqual([['Review', '{}'], ['Doc', '{}'], ['Design', '{}']]);
    const calls = opens.mock.calls;
    expect(rows.map(row => calls.flatMap(([envelopes]) => [...envelopes])
      .filter(envelope => envelope === row.dataEncryptionKey).length)).toEqual([1, 1, 1]);
    expect(calls.map(([, options]) => options?.dataKeyPurpose).sort()).toEqual(['artifact', 'library-item', 'review']);
  });

  it.each(['plain', 'e2ee'] as const)('refuses a reference-only create in %s before any request can persist missing file bytes', async (mode) => {
    const encryption = mode === 'e2ee' ? await Encryption.create(new Uint8Array(32).fill(9)) : null;
    const artifactDataKeys: ArtifactDataKeyCache = new Map();
    const added: DecryptedArtifact[] = [];
    // Captured HTTP represents a server that accepts opaque legacy text bodies.
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return new Response(JSON.stringify({ mode, updatedAt: 0 }));
      const input = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
      return new Response(JSON.stringify({ ...input, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 }));
    });
    const { createArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    await expect(createArtifactWithHeaderViaApi({ credentials: { token: 't' }, header: { title: 'File' },
      body: { blobId: 'b6a4bb92-8b93-4b18-b8b4-230041388a62', mime: 'application/zip', sizeBytes: 3, sha256: 'a'.repeat(64) },
      encryption, artifactDataKeys, request, addArtifact: artifact => added.push(artifact) })).rejects.toMatchObject({ code: 'artifact_invalid_body' });
    expect(request).not.toHaveBeenCalled();
    expect(artifactDataKeys.size).toBe(0);
    expect(added).toEqual([]);
  });
  it.each([
    ['plain', 'artifact.legacy', 'image/png'],
    ['e2ee', 'artifact.legacy', 'image/png'],
    ['plain', DESIGN_WORK_ARTIFACT_KIND_V1, 'application/vnd.happier.design-package.v1'],
    ['e2ee', DESIGN_WORK_ARTIFACT_KIND_V1, 'application/vnd.happier.design-package.v1'],
  ] as const)('opens %s %s binary previews without disclosing a mismatched or substituted payload', async (mode, kind, mime) => {
    const seed = new Uint8Array(32).fill(9);
    const encryption = mode === 'e2ee' ? await Encryption.create(seed) : null;
    const accountId = 'owner';
    const homeId = 'srv_binary_artifact_owner_test';
    const recipient = encryption ? await makeSignedAccountResourceRecipient({ accountId, homeId, recoverySecret: seed }) : null;
    const artifactDataKeys: ArtifactDataKeyCache = new Map();
    const added: DecryptedArtifact[] = [];
    let saved: ArtifactCreateRequest | null = null;
    let blob: ArtifactBlobStoredContentV1 | null = null;
    let beforeBlobRead: (() => Promise<void>) | undefined;
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 && recipient) {
        return Response.json({ mode, version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, ...recipient.projection });
      }
      if (path === '/v1/account/encryption') return new Response(JSON.stringify({ mode, updatedAt: 0 }));
      if (path === ARTIFACT_UPLOAD_PATH_V1) {
        const body = init?.body;
        const frame = body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
          ? await new (await import('expo-file-system')).File(body.uri).bytes()
          : new Uint8Array(await new Response(body).arrayBuffer());
        const separator = frame.indexOf(10);
        const metadata = decodeArtifactUploadMetadataV1(frame.subarray(0, separator));
        if (metadata.kind !== 'create') throw new Error('Expected create destination');
        const content = encodeBase64(frame.subarray(separator + 1));
        blob = metadata.t === 'plain' ? { t: 'plain', v: content } : { t: 'encrypted', c: content };
        saved = { id: metadata.artifactId, header: metadata.header, body: metadata.body, dataEncryptionKey: metadata.dataEncryptionKey,
          blob: { blobId: metadata.blobId, content: blob } };
      }
      if (!saved) throw new Error('Missing created Artifact');
      if (path === '/v1/artifacts/read') return Response.json({ items: [{ artifactId: saved.id, ok: true,
        artifact: { id: saved.id, header: saved.header, body: saved.body, dataEncryptionKey: saved.dataEncryptionKey,
          ownerAccountId: 'owner', access: 'owner', encryptionMode: mode, publicAudience: 'none',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 },
        recipientCensus: { artifactId: saved.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
          dataEncryptionKey: saved.dataEncryptionKey, callerDataEncryptionKey: saved.dataEncryptionKey, recipients: [] } }] });
      if (path.endsWith('/recipients')) return new Response(JSON.stringify({ artifactId: saved.id, ownerAccountId: 'owner', access: 'owner',
        encryptionMode: mode, dataEncryptionKey: saved.dataEncryptionKey, callerDataEncryptionKey: saved.dataEncryptionKey, recipients: [] }));
      if (path.includes('/blobs/')) {
        await beforeBlobRead?.();
        return new Response(JSON.stringify({ blobId: saved.blob?.blobId, content: blob }));
      }
      return new Response(JSON.stringify({ ...saved, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 }));
    });
    const { createArtifactWithHeaderViaApi, fetchArtifactForViewFromApi, fetchArtifactBinaryFromApi } = await import('./syncArtifacts');
    const bytes = new Uint8Array([0, 255, 128, 13, 10]);
    const artifactId = await createArtifactWithHeaderViaApi({ credentials: { token: 't' }, header: { kind, title: 'Preview' },
      accountId, homeId, isCurrent: () => true,
      body: { bytes, mime }, encryption, artifactDataKeys, request, addArtifact: artifact => added.push(artifact) });
    if (!saved || !blob) throw new Error('Missing uploaded bytes');
    const wire: ArtifactCreateRequest = saved;
    const storedBody = mode === 'plain' ? decodePlainArtifactStoredContent(wire.body)
      : await new ArtifactEncryption(artifactDataKeys.get(artifactId)!.dataKey).decryptBody(wire.body);
    const body = ArtifactBodyV1Schema.parse(Reflect.get(storedBody as object, 'body'));
    if (typeof body === 'string') throw new Error('Binary must remain a reference');
    expect(body).toMatchObject({ mime, sizeBytes: bytes.length, blobId: wire.blob?.blobId });
    expect(added[0]?.body).toEqual(body);
    request.mockClear();
    const headerOpens = vi.spyOn(ArtifactEncryption.prototype, 'decryptHeaderRaw');
    const bodyOpens = vi.spyOn(ArtifactEncryption.prototype, 'decryptBody');
    const view = await fetchArtifactForViewFromApi({ credentials: { token: 't' }, artifactId, encryption, artifactDataKeys, request });
    const opened = view?.artifact;
    if (!opened?.isDecrypted) throw new Error('Missing opened Artifact');
    const composedRead = { credentials: { token: 't' }, artifactId, reference: body, encryption, artifactDataKeys, request, artifact: opened };
    expect(view?.binaryBytes).toEqual(bytes);
    console.info('Binary Artifact composed read measurement', { mode,
      heads: request.mock.calls.filter(([path]) => path === `/v1/artifacts/${artifactId}`).length,
      preparations: request.mock.calls.filter(([path]) => path.endsWith('/recipients')).length,
      headerOpens: headerOpens.mock.calls.length, bodyOpens: bodyOpens.mock.calls.length });
    expect(request.mock.calls.filter(([path]) => path === `/v1/artifacts/${artifactId}`)).toHaveLength(mode === 'e2ee' ? 0 : 1);
    expect(request.mock.calls.filter(([path]) => path === '/v1/artifacts/read')).toHaveLength(mode === 'e2ee' ? 1 : 0);
    expect(request.mock.calls.filter(([path]) => path.endsWith('/recipients'))).toHaveLength(0);
    expect(headerOpens).toHaveBeenCalledTimes(mode === 'e2ee' ? 1 : 0);
    expect(bodyOpens).toHaveBeenCalledTimes(mode === 'e2ee' ? 1 : 0);
    headerOpens.mockRestore();
    bodyOpens.mockRestore();
    if (mode === 'e2ee') {
      const entry = artifactDataKeys.get(artifactId)!;
      const issued = createDeferred<void>();
      const release = createDeferred<void>();
      beforeBlobRead = async () => { issued.resolve(); await release.promise; };
      const reading = fetchArtifactBinaryFromApi(composedRead);
      await issued.promise;
      artifactDataKeys.set(artifactId, { ...entry, envelope: `${entry.envelope}-replaced` });
      release.resolve();
      await expect(reading).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
      artifactDataKeys.set(artifactId, entry);
      beforeBlobRead = undefined;
    }
    const substituted = new Uint8Array(bytes.length).fill(42);
    blob = mode === 'plain' ? { t: 'plain', v: encodeBase64(substituted, 'base64') }
      : { t: 'encrypted', c: await new ArtifactEncryption(artifactDataKeys.get(artifactId)!.dataKey).encryptBytes(substituted) };
    await expect(fetchArtifactBinaryFromApi({ credentials: { token: 't' }, artifactId, reference: body, encryption, artifactDataKeys, request })).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    blob = mode === 'plain' ? { t: 'encrypted', c: 'AA==' } : { t: 'plain', v: 'AA==' };
    await expect(fetchArtifactBinaryFromApi({ credentials: { token: 't' }, artifactId, reference: body, encryption, artifactDataKeys, request })).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
  });
  it.each(['plain', 'e2ee'] as const)('keeps legacy null-body creation usable in %s', async (mode) => {
    const fixture = mode === 'e2ee' ? await createArtifactOwnerFixture('empty-artifact') : null;
    const added: DecryptedArtifact[] = [];
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 && fixture) return Response.json(fixture.currentness);
      expect(path).toBe('/v1/artifacts');
      const input = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
      expect(input.blob).toBeUndefined();
      return Response.json({ ...input, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 });
    };
    const { createArtifactWithHeaderViaApi } = await import('./syncArtifacts');
    await createArtifactWithHeaderViaApi({ credentials: fixture?.credentials ?? { token: 't' }, serverId: fixture?.serverId,
      header: { title: 'Empty' }, body: null, encryption: fixture?.encryption ?? null,
      artifactDataKeys: new Map(), request, addArtifact: artifact => added.push(artifact) });
    expect(added).toHaveLength(1);
    expect(added[0]?.body).toBeNull();
  });
  it('preserves passthrough header metadata in local decrypted artifacts', async () => {
    const { currentness, ...owner } = await createArtifactOwnerFixture('header-artifact');
    const artifactDataKeys: ArtifactDataKeyCache = new Map();
    const added: DecryptedArtifact[] = [];
    // Captured HTTP is the external boundary; mode checks, API and crypto stay real.
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption') return new Response(JSON.stringify({ mode: 'e2ee', updatedAt: 0 }));
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return Response.json(currentness);
      expect(path).toBe('/v1/artifacts');
      const input = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
      return new Response(JSON.stringify({ ...input, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 }));
    });

    const { createArtifactWithHeaderViaApi } = await import('./syncArtifacts');

    const artifactId = await createArtifactWithHeaderViaApi({
      ...owner,
      header: { v: 1, kind: 'approval_request.v1', title: 'Approve export', approvalStatus: 'open' },
      body: '{"v":1}',
      artifactDataKeys,
      request,
      addArtifact: (artifact) => added.push(artifact),
    });

    expect(typeof artifactId).toBe('string');
    expect(added).toHaveLength(1);
    expect(added[0]?.header?.kind).toBe('approval_request.v1');
    expect(added[0]?.header?.approvalStatus).toBe('open');
    expect(added[0]?.title).toBe('Approve export');
    expect(added[0]).toMatchObject({ ownerAccountId: 'owner', access: 'owner' });
  });
});
