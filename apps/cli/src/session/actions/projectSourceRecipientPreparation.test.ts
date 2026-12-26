import { randomBytes } from 'node:crypto';
import axios from 'axios';
import { x25519 } from '@noble/curves/ed25519';
import { afterEach, expect, it, vi } from 'vitest';
import { encodeBase64, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ProjectSharedSetupV1Schema } from '@happier-dev/protocol/projects/projectSetupV1';
import { ProjectSourceV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ArtifactRecipientKeyEnvelopeCommitInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { openResourceDataKeyEnvelope } from '@/api/encryption/resourceDataKey';
import { encryptWithDataKey } from '@/api/encryption';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliProjectSourceActionDeps } from './projectSourceActionDeps';

afterEach(() => vi.restoreAllMocks());

it.each(['attach', 'audience', 'recipient_refused'] as const)('prepares the proposed Source audience once before %s through the existing Artifact key owner', async scenario => {
  const ownerSecret = randomBytes(32);
  const ownerPublic = x25519.getPublicKey(ownerSecret);
  const recipientSecret = randomBytes(32);
  const recipient = await createArtifactOwnerRecipientFixture({ homeId: 'srv_source_home', accountId: 'recipient', accountSecret: recipientSecret });
  const key = randomBytes(32);
  const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: key, recipientPublicKey: ownerPublic, randomBytes }));
  const projectSourcePatch = { owner: { kind: 'team' as const, teamId: 'team' }, audience: [] };
  const attachment = { purpose: 'setup' as const, ref: { kind: 'doc' as const, artifactId: 'setup' }, contentRevision: { headerVersion: 1, bodyVersion: 1 } };
  const source = ProjectSourceV1Schema.parse({ id: 'source', revision: 1, name: 'App', audience: [], owner: { kind: 'account', accountId: 'owner' }, createdByAccountId: 'owner', attachments: [attachment] });
  const setup = ProjectSharedSetupV1Schema.parse({ kind: 'project_setup.v1', manifest: { version: 1 } });
  const ownerToken = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
  const effects: string[] = [];
  const signedRequests: { method: string; path: string; body?: unknown }[] = [];
  const store = createAccountArtifactStore({ serverIdentityId: 'srv_source_home', credentials: { token: ownerToken, encryption: { type: 'dataKey',
    publicKey: ownerPublic, machineKey: ownerSecret } }, getAccountEncryptionMode: async () => 'e2ee' });
  // HTTP is the boundary: decoding, recipient binding verification, sealing and Source preparation stay real.
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const target = new URL(String(url));
    effects.push(`GET ${target.pathname}`);
    expect(target.searchParams.get('projectSourceId')).toBe('source');
    if (target.pathname.endsWith('/recipients')) {
      expect(JSON.parse(target.searchParams.get('projectSourcePatch')!)).toEqual(projectSourcePatch);
      return { status: 200, data: { artifactId: 'setup', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey: envelope, callerDataEncryptionKey: envelope, recipients: [{ recipientAccountId: 'recipient', ...recipient,
          contentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(recipient.signedXWingRecipient.binding).bindingFingerprint,
          encryptedDataKey: null, recipientContentPublicKeyFingerprint: null,
          contentKey: { status: 'unavailable', reason: 'encryption_setup_required' } }] } };
    }
    return { status: 200, data: { id: 'setup', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
      header: encodeBase64(encryptWithDataKey({ kind: setup.kind, sealedFor: { artifactId: 'setup', teamId: 'team' } }, key)), body: encodeBase64(encryptWithDataKey({ body: JSON.stringify(setup) }, key)),
      dataEncryptionKey: envelope, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
    effects.push(`POST ${new URL(String(url)).pathname}`);
    const input = ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse(raw);
    expect(input).toMatchObject({ projectSourceId: 'source', projectSourcePatch });
    expect(input.recipientKeyEnvelopes).toHaveLength(1);
    expect(await openResourceDataKeyEnvelope({ purpose: 'artifact', dataEncryptionKey: input.recipientKeyEnvelopes[0]!.encryptedDataKey,
      credentials: { encryption: { type: 'dataKey', machineKey: recipientSecret, publicKey: x25519.getPublicKey(recipientSecret),
        contentRoot: deriveAccountContentRootV2(recipientSecret) } } })).toEqual(new Uint8Array(key));
    return scenario === 'recipient_refused' ? { status: 403, data: { error: 'artifact_access_unavailable' } }
      : { status: 200, data: { appliedRecipientAccountIds: ['recipient'], skippedRecipientAccountIds: [] } };
  });
  vi.spyOn(axios, 'request').mockImplementation(async request => {
    effects.push(`${request.method} ${new URL(String(request.url)).pathname}`);
    return { status: 200, data: { ok: true, canManage: true, source } };
  });
  const deps = createCliProjectSourceActionDeps({ serverHttpBaseUrl: 'https://source.test', admitAccount: () => null,
    resolveRequestHeaders: async (_context, _action, request) => { signedRequests.push(request); return { Authorization: `Bearer ${ownerToken}` }; },
    readArtifact: (ref, options) => runWithServerHttpBaseUrl('https://source.test', () => store.read(ref.artifactId, {
      ...options,
      authorizationHeaders: async request => { signedRequests.push(request); return { Authorization: `Bearer ${ownerToken}` }; },
    })),
  });
  const result = await deps.projectSourcesUpdate!({ serverId: 'home', sourceId: 'source', expectedRevision: 1,
    patch: { ...projectSourcePatch, ...(scenario === 'attach' ? { attachment: { kind: 'attach' as const, attachment } } : {}) } },
  { surface: 'cli', bypassApprovals: true });
  expect(result).toMatchObject(scenario === 'recipient_refused' ? { ok: false, error: 'artifact_unavailable' } : { ok: true });
  expect(effects).toEqual([...(scenario === 'attach' ? [] : ['GET /v1/projects/sources/source']), 'GET /v1/artifacts/setup',
    'GET /v1/artifacts/setup/access/recipients', 'POST /v1/artifacts/setup/access/key-envelopes',
    ...(scenario === 'recipient_refused' ? [] : ['PATCH /v1/projects/sources/source'])]);
  const signedCensus = signedRequests.find(request => request.path.includes('/access/recipients'));
  expect(new URL(signedCensus!.path, 'https://source.test').searchParams.get('projectSourceId')).toBe('source');
  expect(new URL(signedCensus!.path, 'https://source.test').searchParams.get('projectSourcePatch')).toBe(JSON.stringify(projectSourcePatch));
});
