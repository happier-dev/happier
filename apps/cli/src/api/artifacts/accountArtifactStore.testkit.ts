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
import { ArtifactCreateHttpResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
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
