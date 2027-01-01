import { describe, expect, it } from 'vitest';

import { encodeBase64 } from '../crypto/base64.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import { ArtifactAccessActionOutputSchemasV1, ArtifactAccessGrantMutationResponseV1Schema, ArtifactAccessGrantRowV1Schema, ArtifactAccessGrantSetInputV1Schema, ArtifactAccessGrantsListResponseV1Schema,
  ArtifactRecipientKeyEnvelopeInputV1Schema, ArtifactReadBatchInputV1Schema, ArtifactReadBatchResponseV1Schema,
  ArtifactHttpReadV1Schema, ArtifactHttpHeaderReadV1Schema, ArtifactReadBatchHttpInputV1Schema, ArtifactReadHeadersBatchResponseV1Schema } from './artifactAccessV1.js';
import { completeArtifactAccessMutationPreparationV1 } from './artifactRecipientKeyPreparationV1.js';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '../storage/artifactStoredContent.js';

describe('Artifact grant mutation contract', () => {
  it('reads extra grant answer and row fields with closed access and principal values', () => {
    const row = { principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view',
      createdByAccountId: 'owner', createdAt: 1, display: { name: null } };
    const list = { artifactId: 'artifact', access: 'owner', grants: [row] };
    const extra = { annotation: 'display' };
    const extendedRow = { ...row, ...extra, principal: { ...row.principal, ...extra } };
    for (const [schema, answer] of [
      [ArtifactAccessGrantsListResponseV1Schema, list],
      [ArtifactAccessGrantMutationResponseV1Schema, { ...list, changed: true }],
    ] as const) {
      expect(schema.parse({ ...answer, ...extra, grants: [extendedRow] })).toEqual(answer);
      expect(schema.safeParse({ ...answer, ...extra, access: 'unknown' }).success).toBe(false);
      expect(schema.safeParse({ ...answer, grants: [{ ...extendedRow, accessLevel: 'unknown' }] }).success).toBe(false);
      expect(schema.safeParse({ ...answer, grants: [{ ...extendedRow, principal: { kind: 'unknown' } }] }).success).toBe(false);
    }
  });

  it('accepts private-copy-free accepted version summaries on Artifact grant rows', () => {
    const row = { principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view', createdByAccountId: 'owner',
      createdAt: 1, display: { name: null }, acceptedVersions: [{ version: '1.0.0', copies: 2, reportedAt: 1 }] };
    expect(ArtifactAccessGrantRowV1Schema.safeParse(row).success).toBe(true);
    expect(ArtifactAccessGrantRowV1Schema.safeParse({ ...row,
      acceptedVersions: [{ version: 'not a version', copies: 2, reportedAt: 1 }] }).success).toBe(false);
    expect(ArtifactAccessGrantRowV1Schema.safeParse({ ...row,
      acceptedVersions: [{ version: '1.0.0', copies: 2, reportedAt: 1, copyId: 'private' }] }).success).toBe(false);
  });
  it('projects added owner fields while refusing competing owner identifiers', () => {
    const owner = { kind: 'team', teamId: 'team' };
    const roster = { artifactId: 'artifact', owner, access: 'owner', grants: [] };
    const mutation = { ...roster, changed: true };
    const annotation = { ...owner, displayHint: 'current' };
    expect(ArtifactAccessGrantsListResponseV1Schema.parse({ ...roster, owner: annotation })).toEqual(roster);
    expect(ArtifactAccessGrantMutationResponseV1Schema.parse({ ...mutation, owner: annotation })).toEqual(mutation);
    const ambiguous = { ...annotation, accountId: 'account' };
    expect(ArtifactAccessGrantsListResponseV1Schema.safeParse({ ...roster, owner: ambiguous }).success).toBe(false);
    expect(ArtifactAccessGrantMutationResponseV1Schema.safeParse({ ...mutation, owner: ambiguous }).success).toBe(false);
  });

  it('returns a pending receipt without exposing the preparation failure', async () => {
    const list = { artifactId: 'artifact', ownerAccountId: 'owner', access: 'owner', grants: [] } as const;
    const mutation = { ...list, grants: [], changed: true };
    const receipt = { ...mutation, preparation: { status: 'pending' } };
    const result = await completeArtifactAccessMutationPreparationV1({
      result: mutation,
      onKeyRefusal: 'keep_receipt',
      prepare: async () => { throw Object.assign(new Error('Preparation failed'), { content: 'private detail' }); },
    });
    expect(result).toEqual(receipt);
    for (const action of ['artifact.access.grants.set', 'artifact.access.grants.remove'] as const) {
      expect(ArtifactAccessActionOutputSchemasV1[action].parse(receipt)).toEqual(receipt);
      expect(ArtifactAccessActionOutputSchemasV1[action].parse({ ...receipt,
        preparation: { status: 'pending', annotation: 'in progress' } })).toEqual(receipt);
    }
    expect(ArtifactAccessGrantsListResponseV1Schema.parse(receipt)).toEqual(list);
  });
  it('preserves the canonical nullable display label of an unnamed Account', () => {
    const grant = {
      principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view', createdByAccountId: 'owner',
      createdAt: 0, display: { name: null, username: null },
    };
    expect(ArtifactAccessGrantRowV1Schema.parse(grant)).toEqual(grant);
    expect(ArtifactAccessGrantRowV1Schema.safeParse({ ...grant, display: { name: 42 } }).success).toBe(false);
    expect(ArtifactAccessGrantRowV1Schema.safeParse({ ...grant, display: { name: null, unrelated: true } }).success).toBe(false);
  });

  it('accepts a committed revocation without access and rejects a disclosed roster in that response', () => {
    const revoked = { artifactId: 'artifact', ownerAccountId: 'owner', access: null, grants: [], changed: true };
    expect(ArtifactAccessGrantMutationResponseV1Schema.parse(revoked)).toEqual(revoked);
    const { changed: _changed, ...unavailableList } = revoked;
    expect(ArtifactAccessGrantsListResponseV1Schema.safeParse(unavailableList).success).toBe(false);
    expect(ArtifactAccessGrantMutationResponseV1Schema.safeParse({ ...revoked, grants: [{
      principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view', createdByAccountId: 'owner',
      createdAt: 0, display: { name: 'Recipient' },
    }] }).success).toBe(false);
  });
});

describe('Artifact required Team grant projection', () => {
  it('carries the admission-time required flag without accepting it as a client grant operand', () => {
    const row = { principal: { kind: 'team', teamId: 'team' }, accessLevel: 'edit', createdByAccountId: 'owner',
      createdAt: 0, display: { name: 'Team' }, requiredByTeamPolicy: true };
    expect(ArtifactAccessGrantRowV1Schema.parse(row)).toEqual(row);
    expect(ArtifactAccessGrantSetInputV1Schema.safeParse({ artifactId: 'artifact', principal: row.principal,
      accessLevel: row.accessLevel, requiredByTeamPolicy: false }).success).toBe(false);
  });
});

describe('Artifact recipient envelope contract', () => {
  it('accepts the canonical content-key fingerprint and rejects an unqualified digest', () => {
    const fingerprint = computeContentPublicKeyFingerprint(new Uint8Array(32).fill(1));
    const envelope = { recipientAccountId: 'recipient', encryptedDataKey: encodeBase64(new Uint8Array(105)), recipientContentPublicKeyFingerprint: fingerprint };
    expect(ArtifactRecipientKeyEnvelopeInputV1Schema.safeParse(envelope).success).toBe(true);
    expect(ArtifactRecipientKeyEnvelopeInputV1Schema.safeParse({ ...envelope, recipientContentPublicKeyFingerprint: '0'.repeat(64) }).success).toBe(false);
  });
});

describe('Artifact selected HTTP read contract', () => {
  it('keeps header-only disclosure distinct from full detail and census custody', () => {
    const artifact = { id: 'artifact', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
      header: 'opaque', headerVersion: 1, bodyVersion: 1, publicAudience: 'none',
      dataEncryptionKey: 'opaque-envelope', seq: 1, createdAt: 1, updatedAt: 1 };
    const item = { artifactId: artifact.id, ok: true, artifact };
    const narrow = { projection: 'headers', items: [item] };
    expect(ArtifactReadBatchHttpInputV1Schema.parse({ artifactIds: [artifact.id], projection: 'headers' }))
      .toEqual({ artifactIds: [artifact.id], projection: 'headers' });
    const acceptedVersions = [{ bodyVersion: 1, acceptedAt: 2 }];
    expect(ArtifactReadBatchHttpInputV1Schema.safeParse({ artifactIds: [artifact.id], projection: 'headers', includeAcceptedVersions: true }).success).toBe(false);
    expect(ArtifactHttpReadV1Schema.safeParse({ ...artifact, body: 'opaque-body', acceptedVersions }).success).toBe(false);
    expect(ArtifactHttpHeaderReadV1Schema.safeParse({ ...artifact, acceptedVersions }).success).toBe(true);
    expect(ArtifactReadBatchInputV1Schema.safeParse({ artifactIds: [artifact.id], projection: 'headers' }).success).toBe(false);
    expect(ArtifactReadHeadersBatchResponseV1Schema.parse(narrow)).toEqual(narrow);
    expect(ArtifactReadBatchResponseV1Schema.safeParse(narrow).success).toBe(false);
    expect(ArtifactReadHeadersBatchResponseV1Schema.parse({ ...narrow, items: [{ ...item, recipientCensus: null }] })).toEqual(narrow);
    expect(ArtifactReadHeadersBatchResponseV1Schema.parse({ ...narrow, items: [{ ...item, artifact: { ...artifact, body: 'not demanded' } }] })).toEqual(narrow);
    expect(ArtifactReadHeadersBatchResponseV1Schema.safeParse({ ...narrow, items: [{ ...item, artifactId: 'foreign' }] }).success).toBe(false);
  });

  it('requires the read owner classification instead of guessing retryability from a refusal code', () => {
    const refusal = { artifactId: 'artifact', ok: false, error: 'artifact_content_unavailable' };
    expect(ArtifactReadBatchResponseV1Schema.safeParse({ items: [refusal] }).success).toBe(false);
    expect(ArtifactReadBatchResponseV1Schema.safeParse({ items: [{ ...refusal, status: 409, retryable: false }] }).success).toBe(true);
    expect(ArtifactReadBatchResponseV1Schema.safeParse({ items: [{ ...refusal, status: 500, retryable: true }] }).success).toBe(true);
  });

  it('binds each detail to its addressed identity and requires encrypted recipient custody', () => {
    const artifact = { id: 'artifact', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      header: 'opaque', headerVersion: 1, body: 'opaque', bodyVersion: 1, publicAudience: 'none',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 1 };
    const item = { artifactId: artifact.id, ok: true, artifact, recipientCensus: null };
    const classified = { ...item, artifact: { ...artifact, kind: 'skill' } };
    expect(ArtifactReadBatchResponseV1Schema.parse({ items: [classified] })).toEqual({ items: [classified] });
    expect(ArtifactReadBatchResponseV1Schema.safeParse({ items: [{ ...item, artifact: { ...artifact, kind: null } }] }).success).toBe(true);
    expect(ArtifactReadBatchResponseV1Schema.safeParse({ items: [{ ...item, artifact: { ...artifact, kind: 'private-name' } }] }).success).toBe(false);
    expect(ArtifactReadBatchResponseV1Schema.safeParse({ items: [item] }).success).toBe(true);
    expect(ArtifactReadBatchResponseV1Schema.safeParse({ items: [{ ...item, artifactId: 'other' }] }).success).toBe(false);
    expect(ArtifactReadBatchResponseV1Schema.safeParse({ items: [{ ...item,
      artifact: { ...artifact, encryptionMode: 'e2ee' } }] }).success).toBe(false);
    expect(ArtifactReadBatchResponseV1Schema.parse({ items: [{ ...item,
      artifact: { ...artifact, authority: 'owner' } }] })).toEqual({ items: [item] });
    expect(ArtifactReadBatchInputV1Schema.safeParse({ artifactIds: ['artifact', 'artifact'] }).success).toBe(false);
  });
});
