import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import tweetnacl from 'tweetnacl';
import { decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';
import { z } from 'zod/mini';
import axios from 'axios';
import { vi } from 'vitest';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { ArtifactCreateHttpResponseV1Schema, ArtifactRecipientKeyEnvelopeCommitInputV1Schema,
  type ArtifactRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

/** Model the HTTP boundary's published byte carrier while retaining real document codecs. */
export function readCarrierMutation(input: unknown): Record<string, unknown> {
  if (!Buffer.isBuffer(input)) return z.record(z.string(), z.unknown()).parse(input);
  const separator = input.indexOf(10);
  const metadata = decodeArtifactUploadMetadataV1(input.subarray(0, separator));
  const bytes = input.subarray(separator + 1).toString('base64');
  return { ...metadata, ...(metadata.kind === 'create' ? { id: metadata.artifactId } : {}),
    blob: { blobId: metadata.blobId, content: metadata.t === 'plain'
      ? { t: 'plain', v: bytes } : { t: 'encrypted', c: bytes } } };
}

export function readArtifactMutationKind(wire: unknown, mutation: Readonly<Record<string, unknown>>) {
  return decodeArtifactKindV1(Buffer.isBuffer(wire) ? mutation.artifactKind : mutation.kind);
}

/** Account Artifact HTTP is the boundary; document encoding and notice ownership stay real. */
export function createPlainAccountArtifactHttpBoundary(accountId = 'owner') {
  const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const rows = new Map<string, Record<string, unknown>>();
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const requestUrl = new URL(url);
    const { pathname } = requestUrl;
    if (pathname === '/v2/changes') return { status: 200, data: {
      changes: [], nextCursor: Number(requestUrl.searchParams.get('after') ?? '0'),
    } };
    if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (pathname === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
    const row = rows.get(pathname.split('/')[3]!);
    if (pathname.includes('/blobs/')) return { status: row ? 200 : 404, data: row?.blob ?? {} };
    return { status: row ? 200 : 404, data: row ?? {} };
  });
  const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, value) => {
    if (new URL(url).pathname === '/v1/artifacts/read') return artifactReadResponse(value, id => {
      const row = rows.get(id); return row ? { ...row, id } : null;
    });
    const mutation = readCarrierMutation(value);
    const id = typeof mutation.id === 'string' ? mutation.id : typeof mutation.artifactId === 'string'
      ? mutation.artifactId : new URL(url).pathname.split('/')[3]!;
    const previous = rows.get(id);
    if (previous && (mutation.expectedHeaderVersion !== previous.headerVersion || mutation.expectedBodyVersion !== previous.bodyVersion)) {
      return { status: 409, data: { error: 'version_mismatch', headerVersion: previous.headerVersion, bodyVersion: previous.bodyVersion } };
    }
    const version = Number(previous?.bodyVersion ?? 0) + 1;
    const kind = readArtifactMutationKind(value, mutation);
    rows.set(id, { ...previous, ...mutation, id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
      kind: kind.kind ?? previous?.kind ?? null, kindHint: kind.kind === null ? previous?.kindHint ?? null : kind.kindHint,
      encryptionMode: 'plain', headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version });
    const artifact = z.object(ArtifactCreateHttpResponseV1Schema.shape).parse({ ...rows.get(id), created: true });
    return { status: 200, data: { ...artifact, success: true } };
  });
  return { credentials: { token, encryption: null }, rows, writes };
}

export async function createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret }: {
  homeId: string; accountId: string; accountSecret: Uint8Array;
}) {
  const signingSeed = new Uint8Array(32).fill(27);
  const identity = tweetnacl.sign.keyPair.fromSeed(accountSecret);
  const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(accountSecret)));
  const encodeBytes = (value: Uint8Array) => Buffer.from(value).toString('base64url');
  const binding = { v: 1 as const, homeId, accountId, ed25519Pk: encodeBytes(identity.publicKey), predecessorInstallations: [],
    mlDsa65Pk: encodeBytes(await deriveAccountMlDsa65PublicKey(signingSeed)), xWingDraft11Pk: encodeBytes(recipient.publicKey) };
  return { recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient: { binding,
    incumbentSignature: encodeBytes(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), identity.secretKey)),
    possessionSignature: encodeBytes(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, tweetnacl.randomBytes)),
  } };
}

/** The Home's own storage rules: the owner's copies live on the item, others get their own, and a replaced copy is compared first. */
export function createKeepingArtifactHome(accountId: string, readers: Record<string, Awaited<ReturnType<typeof createEnrolledArtifactReader>>>) {
  const rows = new Map<string, Record<string, unknown>>();
  const grants = new Set<string>();
  const envelopes = new Map<string, ArtifactRecipientKeyEnvelopeInputV1>();
  const keyCommits: ArtifactRecipientKeyEnvelopeInputV1[][] = [];
  const writes: string[] = [];
  const kv = new Map<string, Readonly<{ key: string; value: string; version: number }>>();
  const recordReads: string[] = [];
  const revisions = new Map<string, { bodyVersion: number; body: unknown; provenance?: unknown; createdAt: number; sizeBytes: number }>();
  const json = (status: number, data: unknown) => ({ status, data });
  return { rows, envelopes, keyCommits, writes, kv, recordReads,
    grant: (recipientAccountId: string) => { grants.add(recipientAccountId); },
    /** The Account's own encrypted records, with the Home's version check. */
    handleKv(method: string, pathname: string, body: unknown) {
      if (method === 'GET') {
        const key = decodeURIComponent(pathname.slice('/v1/kv/'.length));
        recordReads.push(key);
        return json(kv.has(key) ? 200 : 404, kv.get(key) ?? { error: 'not_found' });
      }
      const { mutations } = z.object({ mutations: z.array(z.object({ key: z.string(), value: z.string(), version: z.number() })) }).parse(body);
      for (const { key, value, version } of mutations) {
        if (version !== (kv.get(key)?.version ?? -1)) throw new Error('Unexpected record version');
        kv.set(key, { key, value, version: version + 1 });
      }
      return json(200, { success: true, results: mutations.map(({ key, version }) => ({ key, version: version + 1 })) });
    },
    handle(method: string, pathname: string, body: unknown, config?: { headers?: unknown }) {
      const bearer = String((config?.headers as Record<string, unknown> | undefined)?.Authorization ?? '').slice('Bearer '.length);
      const caller = (JSON.parse(Buffer.from(bearer.split('.')[1]!, 'base64url').toString()) as { sub: string }).sub;
      const mutation = body === undefined ? {} : readCarrierMutation(body);
      const serve = (id: string): Record<string, unknown> => {
        const row = rows.get(id)!;
        const own = envelopes.get(`${id}:${caller}`);
        return caller === accountId ? row : { ...row, access: 'view', dataEncryptionKey: own?.encryptedDataKey,
          provenanceDataEncryptionKey: own?.encryptedProvenanceDataKey ?? null };
      };
      if (pathname.startsWith('/v1/kv')) return this.handleKv(method, pathname, body);
      if (method === 'POST' && pathname === '/v1/artifacts/read') return artifactReadResponse(body, id => rows.has(id) ? serve(id) as { id: string } : null);
      if (method !== 'GET') writes.push(`${method} ${pathname}`);
      if (method === 'POST' && pathname === '/v1/artifacts') {
        const id = String(mutation.id);
        const { recipientKeyEnvelopes, owner, expectedOwnerContentPublicKeyFingerprint: _expected, idScope: _idScope, ...stored } = mutation as {
          recipientKeyEnvelopes?: ArtifactRecipientKeyEnvelopeInputV1[]; owner?: unknown; expectedOwnerContentPublicKeyFingerprint?: unknown; idScope?: unknown };
        for (const envelope of recipientKeyEnvelopes ?? []) envelopes.set(`${id}:${envelope.recipientAccountId}`, envelope);
        rows.set(id, { ...stored, id, kindHint: null, ...(owner ? { owner, canManageGrants: true, canDelete: true } : { ownerAccountId: accountId }), access: owner ? 'admin' : 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return json(200, rows.get(id));
      }
      if (method === 'PUT' && pathname === '/v1/artifact-folders/retained/access/grants') {
        const { principal } = mutation as { principal: { accountId: string } };
        grants.add(principal.accountId);
        return json(200, { folder: null, grants: [], prepare: [...rows.keys()].map(artifactId => ({
          artifactId, recipientAccountIds: [principal.accountId],
        })) });
      }
      if (pathname === '/v1/artifacts/access/create-recipients') return json(200, { teamId: 'team-1', recipients: [...grants].map(recipient => ({
        ...readers[recipient]!.row, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null })) });
      const [, , , id, , leaf] = pathname.split('/') as string[];
      const row = rows.get(id!);
      if (!row) return json(404, { error: 'artifact_not_found' });
      if (method === 'GET' && pathname.includes('/revisions/')) {
        const bodyVersion = Number(leaf);
        const version = bodyVersion === row.bodyVersion
          ? { bodyVersion, body: row.body, provenance: row.provenance, createdAt: row.createdAt, sizeBytes: 8 }
          : revisions.get(`${id}:${leaf}`);
        return version ? json(200, version) : json(404, { error: 'artifact_not_found' });
      }
      if (method === 'GET' && pathname.endsWith('/revisions')) {
        return json(200, { retentionCount: 10, revisions: [...revisions]
          .filter(([key]) => key.startsWith(`${id}:`)).map(([, revision]) => revision) });
      }
      if (method === 'GET' && leaf === undefined) return caller !== accountId && !envelopes.has(`${id}:${caller}`)
        ? json(409, { error: 'artifact_content_unavailable' }) : json(200, serve(id!));
      if (method === 'PUT' && leaf === 'grants') {
        // A Team's members are whoever the test granted.
        const { principal } = mutation as { principal: { accountId?: string } };
        if (principal.accountId) grants.add(principal.accountId);
        return json(200, { artifactId: id, ownerAccountId: accountId, access: 'owner', grants: [], changed: true });
      }
      if (leaf === 'grants') return json(200, { artifactId: id, ownerAccountId: accountId, access: 'owner', grants: [] });
      if (leaf === 'recipients') return json(200, { artifactId: id, ownerAccountId: row.ownerAccountId ?? null, access: serve(id!).access, encryptionMode: 'e2ee',
        dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: serve(id!).dataEncryptionKey,
        provenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null, callerProvenanceDataEncryptionKey: serve(id!).provenanceDataEncryptionKey ?? null,
        recipients: [...grants].map(recipient => {
          const held = envelopes.get(`${id}:${recipient}`);
          return { ...readers[recipient]!.row, encryptedDataKey: held?.encryptedDataKey ?? null,
            encryptedProvenanceDataKey: held?.encryptedProvenanceDataKey ?? null,
            recipientContentPublicKeyFingerprint: held?.recipientContentPublicKeyFingerprint ?? null };
        }) });
      if (leaf === 'key-envelopes') {
        const input = ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse(body);
        if (input.expectedDataEncryptionKey !== row.dataEncryptionKey
          || (input.expectedProvenanceDataEncryptionKey ?? null) !== (row.provenanceDataEncryptionKey ?? null)) return json(409, { error: 'artifact_data_key_changed' });
        keyCommits.push([...input.recipientKeyEnvelopes]);
        for (const envelope of input.recipientKeyEnvelopes) {
          if (envelope.recipientAccountId !== accountId) envelopes.set(`${id}:${envelope.recipientAccountId}`, envelope);
          else rows.set(id!, { ...row, dataEncryptionKey: envelope.encryptedDataKey, provenanceDataEncryptionKey: envelope.encryptedProvenanceDataKey ?? null });
        }
        return json(200, { appliedRecipientAccountIds: input.recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId), skippedRecipientAccountIds: [] });
      }
      const people = [...grants].map(accountId => ({ accountId, displayName: null }));
      if (pathname.endsWith('/folder/preview')) return json(200, { currentFolderId: null, accessLost: [], accessGained: people });
      if (method === 'PUT' && pathname.endsWith('/folder')) {
        return json(200, { folder: null, prepare: people.length ? [{ artifactId: id, recipientAccountIds: [...grants] }] : [], accessGained: people });
      }
      // What a save expects and its receipt id belong to the request, not to the stored row.
      const saved = Object.fromEntries(Object.entries(mutation).filter(([field]) => !/^(expected|updateOperationId$)/.test(field)));
      // Each part keeps its own version, so a save of the header alone leaves the body where it was.
      const headerVersion = Number(row.headerVersion) + (mutation.header === undefined ? 0 : 1);
      const bodyVersion = Number(row.bodyVersion) + (mutation.body === undefined ? 0 : 1);
      if (mutation.body !== undefined) {
        const prior = Number(row.bodyVersion);
        revisions.set(`${id}:${prior}`, { bodyVersion: prior, body: row.body, provenance: row.provenance, createdAt: 1, sizeBytes: 8 });
      }
      rows.set(id!, { ...row, ...saved, id, headerVersion, bodyVersion, seq: Number(row.seq) + 1, updatedAt: Number(row.updatedAt) + 1 });
      return json(200, { success: true, headerVersion, bodyVersion });
    } };
}

/** Another person with their own current key. */
export async function createEnrolledArtifactReader(homeId: string, readerId: string, secret: Uint8Array) {
  const projection = await createArtifactOwnerRecipientFixture({ homeId, accountId: readerId, accountSecret: secret });
  const verified = await resolveVerifiedResourceRecipientV1({ ...projection, homeId, accountId: readerId });
  if (!verified) throw new Error('Expected the signed reader');
  return { row: { ...projection, recipientAccountId: readerId, contentPublicKeyFingerprint: verified.bindingFingerprint,
    contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const } },
    credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: readerId })).toString('base64url')}.sig`, encryption: { type: 'legacy' as const, secret } } };
}
