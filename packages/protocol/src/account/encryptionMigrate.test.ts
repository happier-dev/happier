import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '../server/http/requestBodyBoundsV1.js';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "../auth/accountPasswordCredential.js";
import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';
import { zodSchemaToJsonSchemaObject } from '../actions/actionInputJsonSchema.js';
import { KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH } from '../auth/keyChallenge.js';

import { encodeBase64 } from '../crypto/base64.js';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '../crypto/accountScopedCipher.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/installationIdentity.js';
import {
  sealSessionOwnerMetadataEnvelopeV1,
} from '../sessions/metadata/sessionMetadataEnvelopesV1.js';
import { sealSessionOwnerDisplayEnvelopeV1 } from '../sessions/metadata/sessionDisplayEnvelopesV1.js';
import {
  bindReviewCommentEventSensitiveEnvelopeV1,
  buildReviewCommentEventRequestBindingV1,
} from '../reviews/comments/content.js';
import * as migrationContract from './encryptionMigrate.js';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '../providers/connections/connectionRowsV1.js';
import { sealSavedSecretResourceStoredContentV1 } from './settings/savedSecretResourceContentV1.js';
import { ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import {
  AccountEncryptionMigrateBadRequestResponseSchema,
  AccountEncryptionMigrateAutomationDirectiveSchema,
  AccountEncryptionMigrateAutomationInventoryPageRequestSchema,
  AccountEncryptionMigrateAutomationInventoryPageSchema,
  AccountEncryptionMigrateAutomationStageBatchRequestSchema,
  AccountEncryptionMigrateCollectionDirectiveSchema,
  AccountEncryptionMigrateCollectionInventoryPageRequestSchema,
  AccountEncryptionMigrateCollectionInventoryPageSchema,
  AccountEncryptionMigrateCollectionStageBatchRequestSchema,
  AccountEncryptionMigrateTransitionActivateRequestSchema,
  AccountEncryptionMigrateTransitionAuthorizeRequestSchema,
  AccountEncryptionMigrateTransitionCancelRequestSchema,
  AccountEncryptionMigrateTransitionPrepareRequestSchema,
  AccountEncryptionMigrateTransitionPrepareResponseSchema,
  ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_PAGE_MAX_ITEMS,
  ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_STAGE_BATCH_MAX_UTF8_BYTES,
  AccountEncryptionMigrateKeyProofSchema,
  AccountEncryptionMigrateRequestSchema,
  AccountEncryptionMigrateSessionDraftsDirectiveSchema,
  AccountEncryptionMigrateRequestBindingDigestV1Schema,
  AccountEncryptionMigrateExternalAuthBindingDigestV1Schema,
  AccountEncryptionMigrateSuccessResponseSchema,
  AccountEncryptionMigrateUnsignedRequestSchema,
  attachAccountEncryptionMigrateProofSignatureV1,
  computeAccountEncryptionMigrateKeyFingerprintV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountEncryptionMigrateProofSigningInputV1,
  createAccountEncryptionMigrateRequestBindingDigestV1,
  createAccountEncryptionMigrateTransitionAuthorizationProofSigningInputV1,
} from './encryptionMigrate.js';

describe('account/encryptionMigrate', () => {
  it('binds Coach suppression replacements and confines them to their Account KV namespace', () => {
    const request = createPlainRequest();
    const workspace = { action: 'migrate', items: [{ key: 'workspace:usage-coach:suppressions', expectedVersion: 7, value: 'c3RhdGU=' }] };
    const parsed = AccountEncryptionMigrateRequestSchema.parse({ ...request, workspace });
    expect(parsed).toHaveProperty('workspace', workspace);
    const binding = { accountId: 'account', sourceMode: 'e2ee' as const };
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ ...binding, request: parsed }))
      .not.toBe(createAccountEncryptionMigrateRequestBindingDigestV1({ ...binding, request }));
    for (const key of ['todo.index', 'usage-coach:suppressions', 'workspace:']) {
      expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, workspace: { action: 'migrate', items: [{ ...workspace.items[0], key }] } }).success).toBe(false);
    }
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, todos: workspace }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, usageCoach: { action: 'assert_empty' } }).success).toBe(false);
  });
  it('carries task resource recipient envelopes through the signed Todo conversion directive', () => {
    const item = { key: 'todo.shared', expectedVersion: 4, value: 'converted-content', recipientKeyEnvelopes: [] };
    const result = migrationContract.AccountEncryptionMigrateTodosDirectiveSchema.safeParse({ action: 'migrate', items: [item] });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual({ action: 'migrate', items: [item] });
    expect(migrationContract.AccountEncryptionMigrateTodosDirectiveSchema.safeParse({ action: 'migrate', items: [
      { ...item, recipientKeyEnvelopes: [{ recipientAccountId: 'other', encryptedDataKey: 'invalid' }] },
    ] }).success).toBe(false);
    expect(migrationContract.AccountEncryptionMigrateWorkspaceDirectiveSchema.safeParse({ action: 'migrate', items: [
      { ...item, key: 'workspace:tabs:v1' },
    ] }).success).toBe(false);
  });
  it('includes private Follow rules in the complete signed Account conversion', () => {
    const item = { ruleId: 'rule-a', expectedVersion: 3, receiver: { kind: 'account' }, content: { t: 'plain', v: {
      v: 1, enabled: true, policy: { preset: 'important' }, filter: { show: ['sessions', 'runs'], startedBy: ['you'], scope: 'all_accessible',
        attention: 'any', homeServerIds: ['home'], audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, source: 'all' },
    } } };
    const candidate = { ...createPlainRequest(), sessionFollowRules: { items: [item] } };
    expect(AccountEncryptionMigrateRequestSchema.safeParse(candidate).success).toBe(true);
    const request = AccountEncryptionMigrateRequestSchema.parse(candidate);
    const binding = { accountId: 'account', sourceMode: 'e2ee' as const };
    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({ request, ...binding });
    const changed = AccountEncryptionMigrateRequestSchema.parse({ ...candidate,
      sessionFollowRules: { items: [{ ...item, expectedVersion: 4 }] } });
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: changed, ...binding })).not.toBe(digest);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...candidate,
      sessionFollowRules: { items: [{ ...item, content: { t: 'encrypted', c: 'cipher' } }] } }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...candidate, sessionFollowRules: { items: [item, item] } }).success).toBe(false);
  });
  it('binds owned Saved Secret resource reseals and refuses a mode/content mismatch', () => {
    const resourceId = 'resource-a';
    const content = { v: 1 as const, name: 'Anthropic API key', kind: 'apiKey' as const, value: 'sk-private' };
    const encrypted = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey: new Uint8Array(32).fill(3),
      content, randomBytes: length => new Uint8Array(length).fill(4) });
    const ownerKeyEnvelope = { recipientAccountId: 'account', recipientContentPublicKeyFingerprint: 'owner-fingerprint',
      encryptedDataKey: encodeBase64(new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).fill(5)) };
    const item = { resourceId, expectedRevision: 2, storedContent: encrypted, ownerKeyEnvelope };
    const request = AccountEncryptionMigrateUnsignedRequestSchema.parse({ ...createUnsignedE2eeRequest(), savedSecretResources: { items: [item] } });
    const binding = { accountId: 'account', sourceMode: 'plain' as const };
    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({ request, ...binding });
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: { ...request,
      savedSecretResources: { items: [{ ...item, expectedRevision: 3 }] } }, ...binding })).not.toBe(digest);
    const e2ee = (items: unknown[]) => AccountEncryptionMigrateUnsignedRequestSchema.safeParse({ ...request, savedSecretResources: { items } }).success;
    expect(e2ee([{ ...item, storedContent: { t: 'plain', v: content }, ownerKeyEnvelope: undefined }])).toBe(false);
    expect(e2ee([{ ...item, ownerKeyEnvelope: undefined }])).toBe(false);
    expect(e2ee([item, item])).toBe(false);
    const plain = (items: unknown[]) => AccountEncryptionMigrateRequestSchema.safeParse({ ...createPlainRequest(), savedSecretResources: { items } }).success;
    expect(plain([{ resourceId, expectedRevision: 2, storedContent: { t: 'plain', v: content } }])).toBe(true);
    expect(plain([{ resourceId, expectedRevision: 2, storedContent: { t: 'plain', v: content }, ownerKeyEnvelope }])).toBe(false);
    expect(plain([{ resourceId, expectedRevision: 2, storedContent: encrypted }])).toBe(false);
  });
  it('binds Account private-label replacements to both the source and target modes', () => {
    const encryptedLabel = {
      content: {
        t: 'encrypted' as const,
        c: encodeBase64(new Uint8Array(40).fill(7)),
      },
      recipients: [{
        accountId: 'account',
        envelope: {
          encryptedDataKey: encodeBase64(
            new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).fill(5),
          ),
          recipientContentPublicKeyFingerprint: 'owner-fingerprint',
        },
      }],
    };
    const directive = {
      items: [{
        entity: 'account_api_token',
        field: 'label',
        id: 'token-a',
        expectedLabel: {
          content: { t: 'plain' as const, v: 'Token label' },
          recipientEnvelope: null,
        },
        label: encryptedLabel,
      }],
    };
    const candidate = {
      ...createUnsignedE2eeRequest(),
      privateLabels: directive,
    };
    expect(AccountEncryptionMigrateUnsignedRequestSchema.safeParse(candidate).success).toBe(true);
    const request = AccountEncryptionMigrateUnsignedRequestSchema.parse(candidate);
    const binding = { accountId: 'account', sourceMode: 'plain' as const };
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request, ...binding }))
      .not.toBe(createAccountEncryptionMigrateRequestBindingDigestV1({ request: createUnsignedE2eeRequest(), ...binding }));
    expect(AccountEncryptionMigrateUnsignedRequestSchema.safeParse({
      ...candidate,
      privateLabels: { items: [directive.items[0], directive.items[0]] },
    }).success).toBe(false);
    expect(AccountEncryptionMigrateUnsignedRequestSchema.safeParse({
      ...candidate,
      privateLabels: {
        items: [{
          ...directive.items[0],
          expectedLabel: {
            content: { t: 'encrypted', c: encryptedLabel.content.c },
            recipientEnvelope: encryptedLabel.recipients[0]!.envelope,
          },
        }],
      },
    }).success).toBe(false);
    expect(AccountEncryptionMigrateUnsignedRequestSchema.safeParse({
      ...candidate,
      privateLabels: {
        items: [{
          ...directive.items[0],
          label: { content: { t: 'plain', v: 'Token label' }, recipients: [] },
        }],
      },
    }).success).toBe(false);

    // A personal Pool carries two independently bound labels on one row. The
    // migration inventory must distinguish their fields rather than treating
    // the Pool id as the whole label identity.
    const poolName = {
      entity: 'machine_pool',
      field: 'name',
      id: 'pool-a',
      expectedLabel: directive.items[0]!.expectedLabel,
      label: directive.items[0]!.label,
    };
    const poolDescription = {
      ...poolName,
      field: 'description',
    };
    expect(AccountEncryptionMigrateUnsignedRequestSchema.safeParse({
      ...candidate,
      privateLabels: { items: [poolName, poolDescription] },
    }).success).toBe(true);
  });
  it('binds all five D9 catalog revisions and content into the signed Account conversion', () => {
    const domains = [
      ['providerConnections', 'account_provider_connections'],
      ['connectedConfigurations', 'account_connected_configuration'],
      ['connectedPurposes', 'account_connected_purposes'],
      ['mcpServerCatalog', 'account_mcp_catalog'],
      ['acpCatalog', 'account_acp_catalog'],
    ] as const;
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(15) };
    const seal = (kind: typeof domains[number][1], marker: string) => ({
      t: 'encrypted' as const,
      c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind, material, payload: { privateMarker: marker },
        randomBytes: length => new Uint8Array(length).fill(23) }),
    });
    const directives = Object.fromEntries(domains.map(([field, kind]) => [field, {
      expectedRevision: 7, content: seal(kind, field),
    }]));
    const request = AccountEncryptionMigrateUnsignedRequestSchema.parse({ ...createUnsignedE2eeRequest(), ...directives });
    const binding = { accountId: 'account', sourceMode: 'plain' as const };
    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({ request, ...binding });
    for (const [field, kind] of domains) {
      for (const replacement of [
        { expectedRevision: 8, content: seal(kind, field) },
        { expectedRevision: 7, content: seal(kind, `${field}-changed`) },
      ]) {
        const changed = AccountEncryptionMigrateUnsignedRequestSchema.parse({ ...request, [field]: replacement });
        expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: changed, ...binding }), field).not.toBe(digest);
      }
      const omitted = { ...request };
      Reflect.deleteProperty(omitted, field);
      expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: omitted, ...binding }), field).not.toBe(digest);
    }
    expect(AccountEncryptionMigrateUnsignedRequestSchema.safeParse({ ...request,
      ...Object.fromEntries(domains.map(([field]) => [field, { expectedRevision: 7, content: null }])),
    }).success).toBe(true);
  });
  it.each([
    ['remoteHosts', { v: 1, hosts: [] }],
    ['notificationChannels', { v: 1, channels: [] }],
    ['connectedPresentation', { v: 1, entries: [] }],
    ['connectedAcknowledgements', { v: 1, entries: [] }],
  ] as const)('binds exact %s singleton content and revision into Account conversion', (field, record) => {
    const directive = { expectedRevision: 3, content: { t: 'plain' as const, v: record } };
    const request = AccountEncryptionMigrateRequestSchema.parse({ ...createPlainRequest(), [field]: directive });
    const binding = { accountId: 'account', sourceMode: 'e2ee' as const };
    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({ request, ...binding });
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: { ...request,
      [field]: { ...directive, expectedRevision: 4 } }, ...binding })).not.toBe(digest);
    const cleared = AccountEncryptionMigrateRequestSchema.parse({ ...request,
      [field]: { ...directive, content: null } });
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: cleared, ...binding })).not.toBe(digest);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request,
      [field]: { ...directive, content: { t: 'encrypted', c: 'cipher' } } }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request,
      [field]: { expectedRevision: 4, content: null } }).success).toBe(true);
    expect(AccountEncryptionMigrateSuccessResponseSchema.parse({ success: true, mode: 'plain', accountVersion: 1, settingsVersion: 1,
      [field]: { revision: 4, content: directive.content },
    })).toHaveProperty(field, { revision: 4, content: directive.content });
    expect(AccountEncryptionMigrateSuccessResponseSchema.parse({ success: true, mode: 'plain', accountVersion: 1, settingsVersion: 1,
      [field]: { revision: 3, content: null },
    })).toHaveProperty(field, { revision: 3, content: null });
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request,
      [field]: { ...directive, root: 'arbitrary' } }).success).toBe(false);
  });
  it.each(['remoteHosts', 'notificationChannels', 'connectedPresentation', 'connectedAcknowledgements'] as const)(
    'projects the canonical optional %s conversion arms without losing nullable content', (field) => {
      for (const [schema, revisionKey] of [
        [AccountEncryptionMigrateRequestSchema.shape[field], 'expectedRevision'],
        [AccountEncryptionMigrateSuccessResponseSchema.shape[field], 'revision'],
      ] as const) {
        expect(schema.parse(undefined)).toBeUndefined();
        expect(z.nullable(schema).parse(null)).toBeNull();
        for (const target of ['draft-7', 'draft-2020-12'] as const) {
          const projected = zodSchemaToJsonSchemaObject(z.strictObject({ catalog: schema }), { target });
          expect(projected).toMatchObject({ type: 'object', additionalProperties: false, properties: {
            catalog: { type: 'object', additionalProperties: false, required: [revisionKey, 'content'],
              properties: { [revisionKey]: { type: 'integer', minimum: 0 }, content: {
                anyOf: expect.arrayContaining([{ type: 'null' }]),
              } },
            },
          } });
          expect(projected.required).toBeUndefined();
        }
      }
    },
  );
  it('binds Provider catalog content and revision into strict Account conversion and accepts unchanged tombstones', () => {
    const providerConnections = { expectedRevision: 3, content: { t: 'plain' as const, v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } };
    const request = AccountEncryptionMigrateRequestSchema.parse({ ...createPlainRequest(), providerConnections });
    const binding = { accountId: 'account', sourceMode: 'e2ee' as const };
    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({ request, ...binding });
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: { ...request,
      providerConnections: { ...providerConnections, expectedRevision: 4 } }, ...binding })).not.toBe(digest);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request,
      providerConnections: { ...providerConnections, content: { t: 'encrypted', c: 'cipher' } } }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, providerConnections: { expectedRevision: 4, content: null } }).success).toBe(true);
    expect(AccountEncryptionMigrateSuccessResponseSchema.parse({ success: true, mode: 'plain', accountVersion: 1, settingsVersion: 1,
      providerConnections: { row: { revision: 4, content: providerConnections.content } },
    })).toHaveProperty('providerConnections');
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request,
      providerConnections: { ...providerConnections, root: 'arbitrary' } }).success).toBe(false);
  });
  it('binds prompt catalog resealing into the existing all-domain conversion', () => {
    const promptLibrary = { items: [{ key: 'role-overrides' as const, expectedRevision: 3,
      content: { t: 'plain' as const, v: { key: 'role-overrides' as const, value: { v: 1 as const,
        overrides: { reviewer: { roleId: 'reviewer', workspaceWrites: 'deny' as const } } } } },
    }] };
    const request = AccountEncryptionMigrateRequestSchema.parse({ ...createPlainRequest(), promptLibrary });
    const binding = { accountId: 'account', sourceMode: 'e2ee' as const };
    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({ request, ...binding });
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: { ...request,
      promptLibrary: { items: [{ ...promptLibrary.items[0], expectedRevision: 4 }] } }, ...binding })).not.toBe(digest);
    expect(AccountEncryptionMigrateSuccessResponseSchema.parse({ success: true, mode: 'plain', accountVersion: 1, settingsVersion: 1,
      promptLibrary: { rows: [{ key: 'role-overrides', revision: 4, content: promptLibrary.items[0].content }] },
    })).toHaveProperty('promptLibrary');
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, promptLibrary: { items: [promptLibrary.items[0], promptLibrary.items[0]] } }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, promptLibrary: { items: [{ ...promptLibrary.items[0], content: { t: 'encrypted', c: 'cipher' } }] } }).success).toBe(false);
  });
  it('projects both key proof formats and enforces the content key binding in each', () => {
    const signatureLength = KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH;
    const contentPublicKey = { type: 'string', minLength: 1, maxLength: 4096 };
    for (const target of ['draft-7', 'draft-2020-12'] as const) {
      expect(zodSchemaToJsonSchemaObject(AccountEncryptionMigrateKeyProofSchema, { target })).toMatchObject({
        anyOf: expect.arrayContaining([
          expect.objectContaining({
            type: 'object', additionalProperties: false, required: ['v', 'publicKey', 'signature'],
            properties: expect.objectContaining({ contentPublicKey }),
          }),
          expect.objectContaining({
            type: 'object', additionalProperties: false,
            required: ['v', 'publicKey', 'proofSuite', 'challengeId', 'signature'],
            properties: expect.objectContaining({
              contentPublicKey,
              proofSuite: { type: 'string', const: 'ml-dsa-65' },
              signature: { type: 'string', minLength: signatureLength, maxLength: signatureLength },
            }),
          }),
        ]),
      });
    }

    const classicProof = { v: 1, publicKey: 'public', signature: 'sig' };
    const pqProof = { ...classicProof, proofSuite: 'ml-dsa-65', challengeId: 'challenge', signature: 'a'.repeat(signatureLength) };
    for (const proof of [classicProof, pqProof]) {
      const withContentKey = { ...proof, contentPublicKey: 'content' };
      expect(AccountEncryptionMigrateKeyProofSchema.safeParse({ ...withContentKey, contentPublicKeySig: 'key-sig' }).success).toBe(true);
      const invalid = AccountEncryptionMigrateKeyProofSchema.safeParse(withContentKey);
      expect(invalid.success).toBe(false);
      if (!invalid.success) {
        expect(invalid.error).toBeInstanceOf(z.core.$ZodError);
      }
    }
  });
  it('binds the exact binary inventory and refuses target-mode mismatches or duplicate blob identities', () => {
    const blob = { blobId: '11111111-1111-4111-8111-111111111111', expectedContentSha256: 'a'.repeat(64),
      content: { t: 'plain' as const, uploadId: '11111111-1111-4111-8111-111111111112', contentSha256: 'b'.repeat(64) } };
    const item = { artifactId: '22222222-2222-4222-8222-222222222222', expectedHeaderVersion: 1, expectedBodyVersion: 1,
      expectedDataEncryptionKey: 'source', dataEncryptionKey: 'plain', header: 'header', body: 'body',
      recipientKeyEnvelopes: [], revisions: [], blobs: [blob] };
    const request = { ...createPlainRequest(), artifacts: { action: 'migrate' as const, items: [item] } };
    expect(AccountEncryptionMigrateRequestSchema.safeParse(request).success).toBe(true);
    const binding = { accountId: 'account', sourceMode: 'e2ee' as const };
    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({ request, ...binding });
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: { ...request,
      artifacts: { ...request.artifacts, items: [{ ...item, blobs: [{ ...blob, expectedContentSha256: 'b'.repeat(64) }] }] } }, ...binding }))
      .not.toBe(digest);
    for (const content of [{ ...blob.content, contentSha256: 'c'.repeat(64) },
      { ...blob.content, uploadId: '11111111-1111-4111-8111-111111111113' }]) {
      expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: { ...request,
        artifacts: { ...request.artifacts, items: [{ ...item, blobs: [{ ...blob, content }] }] } }, ...binding })).not.toBe(digest);
    }
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request,
      artifacts: { ...request.artifacts, items: [{ ...item, blobs: [blob, blob] }] } }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request,
      artifacts: { ...request.artifacts, items: [{ ...item, blobs: [{ ...blob, content: { ...blob.content, t: 'encrypted' } }] }] } }).success).toBe(false);
  });
  it('binds the complete 257-Profile inventory and exact guard and transfer-control revisions', () => {
    const request = createPlainRequest();
    const items = Array.from({ length: 257 }, (_, index) => ({ id: `profile-${index}`, expectedRevision: 3,
      content: { t: 'plain' as const, v: { v: 1 as const, id: `profile-${index}`, definition: { kind: 'artifact' as const, artifactId: `artifact-${index}` },
        enabled: true, promptStack: [], secretBindings: {} } },
    }));
    const profileRows = { items, expectedReferenceGuardRevision: 7, transferControl: { expectedRevision: 'absent' as const, content: null } };
    const parsed = AccountEncryptionMigrateRequestSchema.parse({ ...request, profileRows });
    const binding = { accountId: 'account', sourceMode: 'e2ee' as const };
    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({ request: parsed, ...binding });
    for (const candidate of [
      { ...profileRows, expectedReferenceGuardRevision: 8 },
      { ...profileRows, transferControl: { ...profileRows.transferControl, expectedRevision: 1 } },
      { ...profileRows, items: items.slice(1) },
      { ...profileRows, items: items.map((item, index) => index === 256 ? { ...item, expectedRevision: 4 } : item) },
    ]) expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: { ...parsed, profileRows: candidate }, ...binding })).not.toBe(digest);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, profileRows: { ...profileRows, transferControl: undefined } }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, profileRows: { ...profileRows, items: [...items, items[0]] } }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, profileRows: { ...profileRows, items: [{ ...items[0], id: 'different' }] } }).success).toBe(false);
  });

  it('converts the canonical content-key digest to the Account-currentness fingerprint without rehashing', () => {
    const publicKey = new Uint8Array(32).fill(0x5a);

    expect(
      convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        computeContentPublicKeyFingerprint(publicKey),
      ),
    ).toBe(computeAccountEncryptionMigrateKeyFingerprintV1(publicKey));
    expect(() =>
      convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        'content-public-key-sha256:not-a-canonical-digest',
      )).toThrow();
  });

  const emptyRemainingAccountDomainDirectives = {
    reviewComments: { action: 'assert_empty' as const },
    sessionOrganization: { action: 'assert_empty' as const },
    pets: { action: 'assert_empty' as const },
  };

  const encryptedSessionOwnerMetadata = sealSessionOwnerMetadataEnvelopeV1({
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    material: {
      type: 'legacy',
      secret: new Uint8Array(32).fill(7),
    },
    ownerMetadata: { v: 1 },
    randomBytes: (length) => new Uint8Array(length).fill(9),
  });

  const createUnsignedE2eeRequest = () =>
    AccountEncryptionMigrateUnsignedRequestSchema.parse({
      toMode: 'e2ee',
      expectedAccountVersion: 11,
      expectedSigningKeyFingerprint: 'aemk1_current-signing',
      expectedContentKeyFingerprint: 'aemk1_current-content',
      expectedSettingsVersion: 7,
      settingsContent: { t: 'encrypted', c: 'settings-ciphertext' },
      connectedServices: { action: 'assert_empty' },
      automations: { action: 'assert_empty' },
      machines: { action: 'assert_empty' },
      todos: { action: 'assert_empty' },
      artifacts: { action: 'assert_empty' },
      sessions: { action: 'assert_empty' },
      ...emptyRemainingAccountDomainDirectives,
      keyProof: {
        v: 1,
        publicKey: encodeBase64(new Uint8Array(32).fill(1)),
        contentPublicKey: encodeBase64(new Uint8Array(32).fill(3)),
        contentPublicKeySig: encodeBase64(new Uint8Array(64).fill(4)),
      },
    });

  const createPlainRequest = () =>
    AccountEncryptionMigrateRequestSchema.parse({
      toMode: 'plain',
      expectedAccountVersion: 13,
      expectedSigningKeyFingerprint: 'aemk1_preserved-signing',
      expectedContentKeyFingerprint: 'aemk1_preserved-content',
      expectedSettingsVersion: 9,
      settingsContent: { t: 'plain', v: { schemaVersion: 2 } },
      connectedServices: { action: 'assert_empty' },
      automations: { action: 'assert_empty' },
      machines: { action: 'assert_empty' },
      todos: { action: 'assert_empty' },
      artifacts: { action: 'assert_empty' },
      sessions: { action: 'assert_empty' },
      ...emptyRemainingAccountDomainDirectives,
    });

  it('binds workspace KV replacements without widening the Todo namespace', () => {
    const request = createPlainRequest();
    const workspace = { action: 'migrate', items: [
      { key: 'workspace:tabs:v1', expectedVersion: 7, value: 'dGFicw==' },
      { key: 'workspace:handoff-tabs:v1:device:window', expectedVersion: 2, value: 'aGFuZG9mZg==' },
    ] };
    const parsed = AccountEncryptionMigrateRequestSchema.parse({ ...request, workspace });
    expect(parsed).toHaveProperty('workspace', workspace);
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: parsed, accountId: 'a', sourceMode: 'e2ee' }))
      .not.toBe(createAccountEncryptionMigrateRequestBindingDigestV1({ request, accountId: 'a', sourceMode: 'e2ee' }));
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, todos: workspace }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, workspace: { action: 'migrate', items: [{ key: 'todo.index', expectedVersion: 7, value: 'dGFicw==' }] } }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, workspace: { ...workspace, unknown: true } }).success).toBe(false);
  });

  it('admits and binds explicit Project row replacements without accepting arbitrary reserved keys', () => {
    const request = createPlainRequest();
    const key = { kind: 'project-organization' as const, serverId: 'home', projectKey: 'project' };
    const projectRows = { items: [{ key, expectedRevision: 4, content: { t: 'plain' as const, v: { key, value: { hidden: true } } } }] };
    const parsed = AccountEncryptionMigrateRequestSchema.parse({ ...request, projectRows });
    expect(parsed).toHaveProperty('projectRows', projectRows);
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ request: parsed, accountId: 'account', sourceMode: 'e2ee' }))
      .not.toBe(createAccountEncryptionMigrateRequestBindingDigestV1({ request, accountId: 'account', sourceMode: 'e2ee' }));
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, projectRows: { items: [...projectRows.items, ...projectRows.items] } }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...request, projectRows: { items: [{ ...projectRows.items[0], key: { kind: 'arbitrary-reserved-row' } }] } }).success).toBe(false);
  });

  it('carries bounded new-session draft replacements on the incumbent Account migration wire', () => {
    const address = {
      kind: 'newSession' as const,
      draftId: '00000000-0000-4000-8000-000000000001',
    };
    const directive = AccountEncryptionMigrateSessionDraftsDirectiveSchema.parse({
      items: [{
        address,
        expectedRevision: 4,
        content: { t: 'encrypted', c: 'draft-ciphertext' },
      }],
    });
    expect(AccountEncryptionMigrateRequestSchema.parse({
      ...createPlainRequest(),
      toMode: 'e2ee',
      settingsContent: { t: 'encrypted', c: 'settings-ciphertext' },
      sessionDrafts: directive,
      keyProof: {
        v: 1,
        publicKey: encodeBase64(new Uint8Array(32).fill(1)),
        contentPublicKey: encodeBase64(new Uint8Array(32).fill(3)),
        contentPublicKeySig: encodeBase64(new Uint8Array(64).fill(4)),
        signature: encodeBase64(new Uint8Array(64).fill(5)),
      },
    }).sessionDrafts).toEqual(directive);
    expect(AccountEncryptionMigrateSuccessResponseSchema.parse({
      success: true,
      mode: 'e2ee',
      accountVersion: 14,
      settingsVersion: 10,
      sessionDrafts: {
        records: [{
          address,
          revision: 5,
          content: { t: 'encrypted', c: 'draft-ciphertext' },
          createdAt: 1,
          updatedAt: 2,
        }],
      },
    }).sessionDrafts?.records[0]?.revision).toBe(5);
  });

  describe.each(['plain', 'e2ee'] as const)('complete migration input to %s', (toMode) => {
    const parse = (overrides: Record<string, unknown>) => {
      const request = toMode === 'plain' ? createPlainRequest() : createUnsignedE2eeRequest();
      return AccountEncryptionMigrateUnsignedRequestSchema.parse({ ...request, ...overrides });
    };

    it('accepts 501 Machines', () => {
      const items = Array.from({ length: 501 }, (_, index) => ({
        machineId: `machine-${index}`,
        expectedMetadataVersion: 2,
        expectedDaemonStateVersion: 0,
        expectedDataEncryptionKey: toMode === 'plain' ? 'source-key' : 'plain-marker',
        metadata: toMode === 'plain' ? 'plain-metadata' : 'encrypted-metadata',
        daemonState: null,
        dataEncryptionKey: toMode === 'plain' ? 'plain-marker' : 'target-key',
        contentPublicKeyFingerprint: null,
      }));
      expect(parse({ machines: { action: 'migrate', items } }).machines)
        .toEqual({ action: 'migrate', items });
    });

    it('accepts 1001 Todos', () => {
      const items = Array.from({ length: 1_001 }, (_, index) => ({
        key: `todo.${index}`,
        expectedVersion: 4,
        value: toMode === 'plain' ? 'plain-todo' : 'encrypted-todo',
      }));
      expect(parse({ todos: { action: 'migrate', items } }).todos)
        .toEqual({ action: 'migrate', items });
    });

    it.each([1, 2] as const)('accepts 501 draft replacements in epoch %s', (epoch) => {
      const items = Array.from({ length: 501 }, (_, index) => {
        const draftId = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
        const address = { kind: 'newSession', draftId };
        const content = toMode === 'plain' ? {
          t: 'plain',
          v: {
            v: 1,
            address,
            document: {
              v: 1,
              composer: {
                text: { mutationId: draftId, value: 'draft' },
                mentions: { mutationId: draftId, value: [] },
                attachments: { mutationId: draftId, value: [] },
              },
              target: { kind: 'newSession', authoring: {} },
              extensions: {},
            },
          },
        } : {
          t: 'encrypted', ...(epoch === 2 ? { v: 2 } : {}), c: 'draft-ciphertext',
        };
        return { address, expectedRevision: 4, content };
      });
      const sessionDrafts = epoch === 2 ? { v: 2, items } : { items };
      expect(parse({ sessionDrafts }).sessionDrafts).toEqual(sessionDrafts);
      // The Home answers after it has saved the change, with one record per draft.
      const records = items.map(({ address, content }) => ({ address, revision: 5, content, createdAt: 1, updatedAt: 2 }));
      const response = { success: true, mode: toMode, accountVersion: 1, settingsVersion: 1,
        sessionDrafts: epoch === 2 ? { v: 2, records } : { records } };
      expect(AccountEncryptionMigrateSuccessResponseSchema.parse(response)).toEqual(response);
    });
  });

  it('carries successor draft content only through an explicit migration directive and response epoch', () => {
    const address = { kind: 'newSession' as const, draftId: '00000000-0000-4000-8000-000000000001' };
    const content = { t: 'encrypted' as const, v: 2 as const, c: 'successor-ciphertext' };
    const directive = { v: 2 as const, items: [{ address, expectedRevision: 4, content }] };
    expect(AccountEncryptionMigrateSessionDraftsDirectiveSchema.parse(directive)).toEqual(directive);
    expect(AccountEncryptionMigrateSessionDraftsDirectiveSchema.safeParse({ items: directive.items }).success).toBe(false);
    expect(AccountEncryptionMigrateUnsignedRequestSchema.parse({ ...createUnsignedE2eeRequest(), sessionDrafts: directive }).sessionDrafts).toEqual(directive);
    const response = {
      success: true, mode: 'e2ee', accountVersion: 14, settingsVersion: 10,
      sessionDrafts: { v: 2, records: [{ address, revision: 5, content, createdAt: 1, updatedAt: 2 }] },
    };
    expect(AccountEncryptionMigrateSuccessResponseSchema.parse(response)).toEqual(response);
    expect(AccountEncryptionMigrateSuccessResponseSchema.safeParse({
      ...response, sessionDrafts: { records: response.sessionDrafts.records },
    }).success).toBe(false);
  });

  it('converts both Account-owned draft kinds under V2 without confusing equal draft ids', () => {
    const draftId = '00000000-0000-4000-8000-000000000001';
    const content = { t: 'encrypted' as const, v: 2 as const, c: 'project-open-ciphertext' };
    const items = ['newSession', 'projectOpen'].map(kind => ({ address: { kind, draftId }, expectedRevision: 0, content }));
    expect(AccountEncryptionMigrateSessionDraftsDirectiveSchema.safeParse({ v: 2, items }).success).toBe(true);
    expect(AccountEncryptionMigrateSessionDraftsDirectiveSchema.safeParse({ items }).success).toBe(false);
    expect(AccountEncryptionMigrateSessionDraftsDirectiveSchema.safeParse({ v: 2, items: [items[1], items[1]] }).success).toBe(false);
    expect(AccountEncryptionMigrateSessionDraftsDirectiveSchema.safeParse({
      v: 2, items: [{ address: { kind: 'session', sessionId: 's1' }, expectedRevision: 0, content }],
    }).success).toBe(false);
  });

  it('requires the remaining Account-domain transition directives on the strict current wire', () => {
    const complete = {
      toMode: 'plain',
      expectedAccountVersion: 13,
      expectedSigningKeyFingerprint: 'aemk1_preserved-signing',
      expectedContentKeyFingerprint: 'aemk1_preserved-content',
      expectedSettingsVersion: 9,
      settingsContent: { t: 'plain', v: { schemaVersion: 2 } },
      connectedServices: { action: 'assert_empty' },
      automations: { action: 'assert_empty' },
      machines: { action: 'assert_empty' },
      todos: { action: 'assert_empty' },
      artifacts: { action: 'assert_empty' },
      sessions: { action: 'assert_empty' },
      reviewComments: { action: 'assert_empty' },
      sessionOrganization: { action: 'assert_empty' },
      pets: { action: 'assert_empty' },
    } as const;

    expect(AccountEncryptionMigrateRequestSchema.safeParse(complete).success)
      .toBe(true);
    const {
      reviewComments: _reviewComments,
      ...missingReviewComments
    } = complete;
    expect(
      AccountEncryptionMigrateRequestSchema.safeParse(missingReviewComments)
        .success,
    ).toBe(false);
    const {
      sessionOrganization: _sessionOrganization,
      ...missingSessionOrganization
    } = complete;
    expect(
      AccountEncryptionMigrateRequestSchema.safeParse(
        missingSessionOrganization,
      ).success,
    ).toBe(false);
    const { pets: _pets, ...missingPets } = complete;
    expect(AccountEncryptionMigrateRequestSchema.safeParse(missingPets).success)
      .toBe(false);
  });

  it('strictly parses the existing external-auth pending proof artifact', () => {
    const request = {
      ...createUnsignedE2eeRequest(),
      externalAuthProof: {
        provider: 'github',
        pending: 'oauth_pending_stepup123',
        proof: 'fresh-browser-proof',
      },
    };

    expect(
      AccountEncryptionMigrateUnsignedRequestSchema.parse(request)
        .externalAuthProof,
    ).toEqual(request.externalAuthProof);
    expect(
      AccountEncryptionMigrateUnsignedRequestSchema.safeParse({
        ...request,
        externalAuthProof: {
          ...request.externalAuthProof,
          extra: true,
        },
      }).success,
    ).toBe(false);
    expect(
      AccountEncryptionMigrateUnsignedRequestSchema.safeParse({
        ...request,
        externalAuthProof: {
          provider: '',
          pending: '',
          proof: '',
        },
      }).success,
    ).toBe(false);
  });

  it('requires Machine, Todo, and Artifact directives without an artificial Session count ceiling', () => {
    const complete = {
      toMode: 'plain',
      expectedAccountVersion: 0,
      expectedSigningKeyFingerprint: null,
      expectedContentKeyFingerprint: null,
      expectedSettingsVersion: 0,
      settingsContent: { t: 'plain', v: { schemaVersion: 2 } },
      connectedServices: { action: 'assert_empty' },
      automations: { action: 'assert_empty' },
      machines: {
        action: 'migrate',
        items: [{
          machineId: 'machine-1',
          expectedMetadataVersion: 2,
          expectedDaemonStateVersion: 3,
          expectedDataEncryptionKey: null,
          metadata: 'plain-metadata',
          daemonState: null,
          dataEncryptionKey: 'plain-marker',
          contentPublicKeyFingerprint: null,
        }],
      },
      todos: {
        action: 'migrate',
        items: [{
          key: 'todo.index',
          expectedVersion: 4,
          value: 'plain-index',
        }],
      },
      artifacts: {
        action: 'migrate',
        items: [{
          artifactId: '00000000-0000-4000-8000-000000000001',
          expectedHeaderVersion: 5,
          expectedBodyVersion: 6,
          header: 'plain-header',
          body: 'plain-body',
          expectedDataEncryptionKey: 'source-key',
          dataEncryptionKey: 'plain-marker',
          recipientKeyEnvelopes: [],
          blobs: [],
          revisions: [],
        }],
      },
      sessions: {
        action: 'migrate',
        items: [{
          sessionId: 'session-1',
          expectedMetadataLayoutVersion: 1,
          expectedMetadataVersion: 7,
          expectedAgentStateVersion: 8,
          expectedOwnerMetadata: encryptedSessionOwnerMetadata,
          ownerMetadata: {
            t: 'plain',
            v: { v: 1 },
          },
        }],
      },
      ...emptyRemainingAccountDomainDirectives,
    } as const;

    expect(AccountEncryptionMigrateRequestSchema.parse(complete))
      .toMatchObject(complete);
    const { machines: _machines, ...missingMachines } = complete;
    expect(AccountEncryptionMigrateRequestSchema.safeParse(missingMachines).success)
      .toBe(false);
    const { sessions: _sessions, ...missingSessions } = complete;
    expect(AccountEncryptionMigrateRequestSchema.safeParse(missingSessions).success)
      .toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...complete,
      sessions: {
        action: 'migrate',
        items: Array.from(
          { length: 501 },
          (_, index) => ({
            ...complete.sessions.items[0],
            sessionId: `session-${index}`,
          }),
        ),
      },
    }).success).toBe(true);
  });

  it('requires exact source and target Account-mode Session owner envelopes', () => {
    const base = {
      toMode: 'plain',
      expectedAccountVersion: 0,
      expectedSigningKeyFingerprint: null,
      expectedContentKeyFingerprint: null,
      expectedSettingsVersion: 0,
      settingsContent: { t: 'plain', v: { schemaVersion: 2 } },
      connectedServices: { action: 'assert_empty' },
      automations: { action: 'assert_empty' },
      machines: { action: 'assert_empty' },
      todos: { action: 'assert_empty' },
      artifacts: { action: 'assert_empty' },
      sessions: {
        action: 'migrate',
        items: [{
          sessionId: 'session-1',
          expectedMetadataLayoutVersion: 1,
          expectedMetadataVersion: 0,
          expectedAgentStateVersion: 0,
          expectedOwnerMetadata: encryptedSessionOwnerMetadata,
          ownerMetadata: { t: 'plain', v: { v: 1 } },
        }],
      },
      ...emptyRemainingAccountDomainDirectives,
    } as const;
    expect(AccountEncryptionMigrateRequestSchema.safeParse(base).success)
      .toBe(true);
    const ownerDisplay = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), accountMode: 'plain', display: { v: 1, name: 'Retained title' } });
    if (!ownerDisplay.ok) throw new Error('Expected canonical owner display fixture');
    const withOwnerDisplay = { ...base, sessions: { action: 'migrate', items: [{ ...base.sessions.items[0], ownerDisplay: ownerDisplay.envelope }] } };
    expect(AccountEncryptionMigrateRequestSchema.safeParse(withOwnerDisplay).success).toBe(true);
    const boundDisplay = AccountEncryptionMigrateRequestSchema.parse(withOwnerDisplay);
    if (boundDisplay.sessions.action !== 'migrate') throw new Error('Expected Session migration fixture');
    const changedDisplay = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), accountMode: 'plain', display: { v: 1, name: 'Substituted title' } });
    if (!changedDisplay.ok) throw new Error('Expected canonical changed display fixture');
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({ accountId: 'account-1', sourceMode: 'e2ee', request: {
      ...boundDisplay, sessions: { action: 'migrate', items: [{ ...boundDisplay.sessions.items[0]!, ownerDisplay: changedDisplay.envelope }] },
    } })).not.toEqual(createAccountEncryptionMigrateRequestBindingDigestV1({ accountId: 'account-1', sourceMode: 'e2ee', request: boundDisplay }));
    const encryptedOwnerDisplay = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountMode: 'e2ee', display: { v: 1, name: 'Retained title' },
      material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(7) }, randomBytes: length => new Uint8Array(length).fill(13) });
    if (!encryptedOwnerDisplay.ok) throw new Error('Expected canonical encrypted display fixture');
    expect(AccountEncryptionMigrateRequestSchema.safeParse({ ...withOwnerDisplay,
      sessions: { action: 'migrate', items: [{ ...base.sessions.items[0], ownerDisplay: encryptedOwnerDisplay.envelope }] },
    }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...base,
      sessions: {
        action: 'migrate',
        items: [{
          ...base.sessions.items[0],
          expectedOwnerMetadata: { t: 'plain', v: { v: 1 } },
        }],
      },
    }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...base,
      sessions: {
        action: 'migrate',
        items: [{
          ...base.sessions.items[0],
          ownerMetadata: encryptedSessionOwnerMetadata,
        }],
      },
    }).success).toBe(true);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...base,
      sessions: {
        action: 'migrate',
        items: [{
          ...base.sessions.items[0],
          ownerMetadata: encryptedSessionOwnerMetadata,
          ownerDisplay: ownerDisplay.envelope,
        }],
      },
    }).success).toBe(false);
  });

  it.each([
    { comments: 201, eventsPerComment: 10 },
    { comments: 1, eventsPerComment: 2_001 },
  ])('accepts complete compact Review Comment inventories of $comments comments with $eventsPerComment events each', ({ comments, eventsPerComment }) => {
    const request = {
      ...createPlainRequest(),
      reviewComments: {
        action: 'migrate' as const,
        items: Array.from({ length: comments }, (_, commentIndex) => {
          const commentId = `comment-${commentIndex}`;
          return {
            commentId,
            expectedServerRevision: 1,
            expectedBodyVersion: 1,
            expectedSensitiveSource: {
              v: 1 as const, layout: 'canonical_v1' as const,
              envelope: { t: 'encrypted' as const, c: 'source' },
            },
            targetSensitiveEnvelope: { t: 'plain' as const, v: {} },
            events: Array.from({ length: eventsPerComment }, (_, eventIndex) => {
              const eventId = `event-${commentIndex}-${eventIndex}`;
              const actor = { kind: 'user' as const, userId: 'user-1' };
              const input = { projectId: 'project-1', commentId, expectedServerRevision: 1,
                expectedBodyVersion: 1, clientMutationId: `mutation-${eventId}` };
              const requestBinding = buildReviewCommentEventRequestBindingV1({
                accountId: 'account-1', projectId: 'project-1', actor,
                actionId: 'reviews.comments.edit', input,
              });
              const event = { eventId, commentId, accountId: 'account-1', projectId: 'project-1',
                eventKind: 'edited' as const, actor, createdAt: 1, serverRevision: 1, event: {} };
              return {
                eventId,
                expectedSensitiveEnvelope: bindReviewCommentEventSensitiveEnvelopeV1({
                  event, requestBinding, sensitive: { t: 'encrypted', c: 'source' },
                }),
                targetSensitiveEnvelope: bindReviewCommentEventSensitiveEnvelopeV1({
                  event, requestBinding, sensitive: { t: 'plain', v: {} },
                }),
              };
            }),
          };
        }),
      },
    };
    expect(new TextEncoder().encode(JSON.stringify(request)).byteLength)
      .toBeLessThan(SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1);
    const parsed = AccountEncryptionMigrateRequestSchema.parse(request);
    expect(parsed.reviewComments.action).toBe('migrate');
    if (parsed.reviewComments.action !== 'migrate') throw new Error('unexpected directive');
    expect(parsed.reviewComments.items).toHaveLength(comments);
    expect(parsed.reviewComments.items.reduce((count, item) => count + item.events.length, 0))
      .toBe(comments * eventsPerComment);
  });

  it('admits only the provenance-exact legacy Review Comment source variant across modes', () => {
    const request = createPlainRequest();
    const legacySplitSource = {
      v: 1,
      layout: 'legacy_split_v1',
      sourceMode: 'e2ee',
      anchor: { kind: 'file', filePath: 'src/example.ts' },
      snapshotEnvelope: { t: 'encrypted', c: 'snapshot' },
      bodyEnvelope: { t: 'encrypted', c: 'body' },
      edits: [],
      transitions: [],
    } as const;

    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...request,
      reviewComments: {
        action: 'migrate',
        items: [{
          commentId: 'comment-legacy',
          expectedServerRevision: 1,
          expectedBodyVersion: 1,
          expectedSensitiveSource: legacySplitSource,
          targetSensitiveEnvelope: {
            t: 'plain',
            v: { canonical: true },
          },
          events: [],
        }],
      },
    }).success).toBe(true);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...request,
      reviewComments: {
        action: 'migrate',
        items: [{
          commentId: 'comment-unscoped',
          expectedServerRevision: 1,
          expectedBodyVersion: 1,
          expectedSensitiveSource: { layout: 'unrelated' },
          targetSensitiveEnvelope: {
            t: 'plain',
            v: { canonical: true },
          },
          events: [],
        }],
      },
    }).success).toBe(false);
  });

  it('carries complete qualified credential and configuration replacements', () => {
    const qualified = {
      ref: {
        service: {
          pluginId: 'example.connected-accounts',
          localId: 'service/path',
        },
        accountId: 'provider/account',
      },
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
      expectedConfigurationRevision: 'cscr_current',
      authenticationModeId: 'api-key',
      replacementCredentialContentEnvelope: {
        t: 'encrypted',
        c: 'opaque-credential',
      },
      replacementConfigurationContentEnvelope: {
        t: 'encrypted',
        c: 'opaque-configuration',
      },
      metadata: {},
    } as const;
    const baseRequest = {
      toMode: 'e2ee' as const,
      expectedAccountVersion: 0,
      expectedSigningKeyFingerprint: null,
      expectedContentKeyFingerprint: null,
      expectedSettingsVersion: 0,
      settingsContent: null,
      connectedServices: {
        action: 'migrate' as const,
        qualifiedCredentials: [qualified],
      },
      automations: { action: 'assert_empty' as const },
      machines: { action: 'assert_empty' as const },
      todos: { action: 'assert_empty' as const },
      artifacts: { action: 'assert_empty' as const },
      sessions: { action: 'assert_empty' as const },
      ...emptyRemainingAccountDomainDirectives,
      keyProof: {
        v: 1 as const,
        publicKey: 'public',
        signature: 'signature',
        contentPublicKey: 'content-public',
        contentPublicKeySig: 'content-signature',
      },
    };
    expect(AccountEncryptionMigrateRequestSchema.parse(baseRequest)
      .connectedServices).toMatchObject({
      action: 'migrate',
      qualifiedCredentials: [qualified],
    });
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...baseRequest,
      connectedServices: {
        action: 'migrate',
        qualifiedCredentials: [{
          ...qualified,
          replacementConfigurationContentEnvelope: undefined,
        }],
      },
    }).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...baseRequest,
      connectedServices: {
        action: 'migrate',
        qualifiedCredentials: [{
          ...qualified,
          replacementCredentialContentEnvelope: {
            t: 'plain',
            v: {},
          },
        }],
      },
    }).success).toBe(false);
  });

  it('admits 501-item legacy and qualified Connected Account migration inventories', () => {
    const inventorySize = 501;
    const credentials = Array.from({ length: inventorySize }, (_, index) => ({
      serviceId: 'openai-codex',
      profileId: `retained-${index}`,
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
      kind: 'plain' as const,
      record: {
        v: 1 as const,
        serviceId: 'openai-codex',
        profileId: `retained-${index}`,
        kind: 'token' as const,
        createdAt: 1,
        updatedAt: 2,
        expiresAt: null,
        oauth: null,
        token: {
          token: `token-${index}`,
          providerAccountId: null,
          providerEmail: null,
          raw: null,
        },
      },
    }));
    const qualifiedCredentials = Array.from(
      { length: inventorySize },
      (_, index) => ({
        ref: {
          service: {
            pluginId: 'example.connected-accounts',
            localId: 'retained',
          },
          accountId: `provider-account-${index}`,
        },
        expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
        expectedConfigurationRevision: null,
        authenticationModeId: 'api-key',
        replacementCredentialContentEnvelope: {
          t: 'plain' as const,
          v: { token: `token-${index}` },
        },
        metadata: {},
      }),
    );
    const current = {
      ...createPlainRequest(),
      connectedServices: {
        action: 'migrate' as const,
        credentials,
        qualifiedCredentials,
      },
    };

    expect(AccountEncryptionMigrateRequestSchema.safeParse(current).success)
      .toBe(true);
  });

  it('requires exact legacy credential and Automation revisions in current migration requests', () => {
    const credential = {
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      kind: 'plain',
      record: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        kind: 'token',
        createdAt: 1,
        updatedAt: 2,
        expiresAt: null,
        oauth: null,
        token: {
          token: 'token',
          providerAccountId: null,
          providerEmail: null,
          raw: null,
        },
      },
    } as const;
    const template = {
      automationId: 'automation-1',
      expectedTemplateVersion: 7,
      triggerDefinitionEnvelopes: [],
      templateCiphertext: JSON.stringify({
        kind: 'happier_automation_template_plain_v1',
        payload: {},
      }),
    } as const;
    const request = {
      toMode: 'plain',
      expectedAccountVersion: 0,
      expectedSigningKeyFingerprint: null,
      expectedContentKeyFingerprint: null,
      expectedSettingsVersion: 0,
      settingsContent: { t: 'plain', v: {} },
      connectedServices: {
        action: 'migrate',
        credentials: [credential],
      },
      automations: {
        runs: [],
        action: 'migrate',
        templates: [template],
      },
      machines: { action: 'assert_empty' },
      todos: { action: 'assert_empty' },
      artifacts: { action: 'assert_empty' },
      sessions: { action: 'assert_empty' },
      ...emptyRemainingAccountDomainDirectives,
    } as const;

    expect(AccountEncryptionMigrateRequestSchema.safeParse(request).success)
      .toBe(true);
    const {
      expectedCredentialRevision: _credentialRevision,
      ...credentialWithoutRevision
    } = credential;
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...request,
      connectedServices: {
        action: 'migrate',
        credentials: [credentialWithoutRevision],
      },
    }).success).toBe(false);
    const {
      expectedTemplateVersion: _templateVersion,
      ...templateWithoutVersion
    } = template;
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...request,
      automations: {
        runs: [],
        action: 'migrate',
        templates: [templateWithoutVersion],
      },
    }).success).toBe(false);
  });

  it('carries every retained private Automation Run envelope through the current migration wire', () => {
    const eventRun = {
      runId: 'run-automation-migration-1',
      expectedRunRevision: 3,
      triggerEvidenceEnvelope: JSON.stringify({
        t: 'encrypted',
        c: 'trigger-evidence-ciphertext',
      }),
      occurrenceEvidenceEqualityTag:
        'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      executionInputEnvelope: JSON.stringify({
        kind: 'happier_automation_run_execution_input_v1',
        targetType: 'new_session',
        templateVersion: 1,
        templateCiphertext: JSON.stringify({
          kind: 'happier_automation_template_encrypted_v1',
          payloadCiphertext: 'execution-input-ciphertext',
        }),
        origin: { kind: 'manual', invokedAt: 1_723_247_201_000 },
      }),
      resultEnvelope: JSON.stringify({
        t: 'encrypted',
        c: 'result-ciphertext',
      }),
      replyContextEnvelope: JSON.stringify({
        t: 'encrypted',
        c: 'reply-context-ciphertext',
      }),
      failureDetailEnvelope: JSON.stringify({
        t: 'encrypted',
        c: 'failure-detail-ciphertext',
      }),
    } as const;
    const scheduledRun = {
      ...eventRun,
      runId: 'run-automation-migration-scheduled-1',
      triggerEvidenceEnvelope: null,
      occurrenceEvidenceEqualityTag: null,
    } as const;
    const directive = {
      action: 'migrate' as const,
      templates: [],
      runs: [eventRun, scheduledRun],
    };

    expect(
      migrationContract.AccountEncryptionMigrateAutomationsDirectiveSchema
        .parse(directive),
    ).toEqual(directive);
    expect(
      migrationContract.AccountEncryptionMigrateAutomationsDirectiveSchema
        .safeParse({
          ...directive,
          runs: [{ ...scheduledRun, legacySummaryCiphertext: 'predecessor-only' }],
        }).success,
    ).toBe(false);
    // The retired reply-handoff receipt is no longer a retained private field,
    // so it cannot re-enter the Account transition as an extra wire member.
    expect(
      migrationContract.AccountEncryptionMigrateAutomationsDirectiveSchema
        .safeParse({
          ...directive,
          runs: [{
            ...scheduledRun,
            replyHandoffReceiptEnvelope: JSON.stringify({
              t: 'encrypted',
              c: 'reply-receipt-ciphertext',
            }),
          }],
        }).success,
    ).toBe(false);
  });

  it('accepts a bound trigger-definition target only on the current Automation transition item', () => {
    const base = {
      runs: [],
      action: 'migrate' as const,
      templates: [{
        automationId: 'automation-definition-1',
        expectedTemplateVersion: 3,
        triggerDefinitionEnvelopes: [],
        templateCiphertext: JSON.stringify({
          kind: 'happier_automation_template_encrypted_v1',
          payloadCiphertext: 'replacement-template-ciphertext',
        }),
      }],
    };
    const triggerDefinitionEnvelope = JSON.stringify({
      t: 'encrypted',
      c: 'replacement-trigger-definition-ciphertext',
    });

    expect(
      migrationContract.AccountEncryptionMigrateAutomationsDirectiveSchema.parse(base),
    ).toEqual(base);
    expect(
      migrationContract.AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
        ...base,
        templates: [{
          ...base.templates[0],
          triggerDefinitionEnvelopes: [{
            triggerId: 'trigger-definition-1',
            triggerRevision: 4,
            envelope: triggerDefinitionEnvelope,
          }],
        }],
      }),
    ).toEqual({
      ...base,
      templates: [{
        ...base.templates[0],
        triggerDefinitionEnvelopes: [{
          triggerId: 'trigger-definition-1',
          triggerRevision: 4,
          envelope: triggerDefinitionEnvelope,
        }],
      }],
    });
    expect(
      migrationContract.AccountEncryptionMigrateAutomationsDirectiveSchema.safeParse({
        ...base,
        templates: [{
          ...base.templates[0],
          triggerDefinitionEnvelopes: [],
          triggerDefinitionEnvelope,
        }],
      }).success,
    ).toBe(false);
    expect(
      migrationContract.AccountEncryptionMigrateAutomationsDirectiveSchema.safeParse({
        ...base,
        templates: [{
          ...base.templates[0],
          triggerDefinitionEnvelopes: [
            { triggerId: 'duplicate-trigger', triggerRevision: 1, envelope: triggerDefinitionEnvelope },
            { triggerId: 'duplicate-trigger', triggerRevision: 2, envelope: triggerDefinitionEnvelope },
          ],
        }],
      }).success,
    ).toBe(false);
  });

  it('parses stable invalid-params reasons and rejects oversized key proofs', () => {
    expect(AccountEncryptionMigrateBadRequestResponseSchema.parse({
      error: 'invalid-params',
      reason: 'restore_required',
    })).toEqual({
      error: 'invalid-params',
      reason: 'restore_required',
    });
    expect(AccountEncryptionMigrateBadRequestResponseSchema.parse({
      error: 'invalid-params',
      reason: 'key_proof_required',
    })).toEqual({
      error: 'invalid-params',
      reason: 'key_proof_required',
    });
    expect(AccountEncryptionMigrateKeyProofSchema.safeParse({
      v: 1,
      publicKey: 'p'.repeat(4097),
      signature: 'signature',
    }).success).toBe(false);
  });

  it('admits missing proof for a typed route refusal but rejects an incomplete present proof', () => {
    const request = {
      toMode: 'e2ee',
      expectedAccountVersion: 0,
      expectedSigningKeyFingerprint: null,
      expectedContentKeyFingerprint: null,
      expectedSettingsVersion: 0,
      settingsContent: { t: 'encrypted', c: 'ciphertext' },
      connectedServices: { action: 'assert_empty' },
      automations: { action: 'assert_empty' },
      machines: { action: 'assert_empty' },
      todos: { action: 'assert_empty' },
      artifacts: { action: 'assert_empty' },
      sessions: { action: 'assert_empty' },
      ...emptyRemainingAccountDomainDirectives,
      keyProof: {
        v: 1,
        publicKey: 'public',
        signature: 'signature',
      },
    };

    const { keyProof: _omittedKeyProof, ...requestWithoutKeyProof } = request;
    expect(
      AccountEncryptionMigrateRequestSchema.safeParse(requestWithoutKeyProof)
        .success,
    ).toBe(true);
    expect(
      AccountEncryptionMigrateUnsignedRequestSchema.safeParse(
        requestWithoutKeyProof,
      ).success,
    ).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse(request).success).toBe(false);
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...request,
      keyProof: {
        ...request.keyProof,
        contentPublicKey: 'content-public',
        contentPublicKeySig: 'content-signature',
      },
    }).success).toBe(true);
  });

  it('builds a request-bound proof from the unsigned strict request and attaches only its signature', () => {
    const unsignedRequest = AccountEncryptionMigrateUnsignedRequestSchema.parse({
      toMode: 'e2ee',
      expectedAccountVersion: 11,
      expectedSigningKeyFingerprint: 'aemk1_current-signing',
      expectedContentKeyFingerprint: 'aemk1_current-content',
      expectedSettingsVersion: 7,
      settingsContent: { t: 'encrypted', c: 'settings-ciphertext' },
      connectedServices: { action: 'assert_empty' },
      automations: { action: 'assert_empty' },
      machines: { action: 'assert_empty' },
      todos: { action: 'assert_empty' },
      artifacts: { action: 'assert_empty' },
      sessions: { action: 'assert_empty' },
      ...emptyRemainingAccountDomainDirectives,
      keyProof: {
        v: 1,
        publicKey: encodeBase64(new Uint8Array(32).fill(1)),
        contentPublicKey: encodeBase64(new Uint8Array(32).fill(3)),
        contentPublicKeySig: encodeBase64(new Uint8Array(64).fill(4)),
      },
    });
    const binding = {
      accountId: 'account-1',
      sourceMode: 'plain' as const,
    };
    const baseline = createAccountEncryptionMigrateProofSigningInputV1({
      request: unsignedRequest,
      ...binding,
    });
    const signature = encodeBase64(new Uint8Array(64).fill(2));
    const signedRequest = attachAccountEncryptionMigrateProofSignatureV1({
      request: unsignedRequest,
      signature,
    });

    expect(signedRequest.keyProof?.signature).toBe(signature);
    expect(signedRequest.keyProof).not.toHaveProperty('challenge');
    expect(createAccountEncryptionMigrateProofSigningInputV1({
      request: signedRequest,
      ...binding,
    })).toEqual(baseline);
    expect(createAccountEncryptionMigrateProofSigningInputV1({
      request: {
        ...unsignedRequest,
        settingsContent: {
          t: 'encrypted',
          c: 'substituted-settings',
        },
      },
      ...binding,
    })).not.toEqual(baseline);
    expect(createAccountEncryptionMigrateProofSigningInputV1({
      request: {
        ...unsignedRequest,
        sessions: {
          action: 'migrate',
          items: [{
            sessionId: 'session-1',
            expectedMetadataLayoutVersion: 1,
            expectedMetadataVersion: 2,
            expectedAgentStateVersion: 3,
            expectedOwnerMetadata: { t: 'plain', v: { v: 1 } },
            ownerMetadata: encryptedSessionOwnerMetadata,
          }],
        },
      },
      ...binding,
    })).not.toEqual(baseline);
    expect(createAccountEncryptionMigrateProofSigningInputV1({
      request: unsignedRequest,
      ...binding,
      accountId: 'account-2',
    })).not.toEqual(baseline);
    expect(createAccountEncryptionMigrateProofSigningInputV1({
      request: {
        ...unsignedRequest,
        expectedAccountVersion: 12,
      },
      ...binding,
    })).not.toEqual(baseline);
    expect(createAccountEncryptionMigrateProofSigningInputV1({
      request: {
        ...unsignedRequest,
        expectedSigningKeyFingerprint: 'aemk1_stale',
      },
      ...binding,
    })).not.toEqual(baseline);
    expect(createAccountEncryptionMigrateProofSigningInputV1({
      request: {
        ...unsignedRequest,
        machines: {
          action: 'migrate',
          items: [{
            machineId: 'machine-1',
            expectedMetadataVersion: 2,
            expectedDaemonStateVersion: 3,
            expectedDataEncryptionKey: null,
            metadata: 'encrypted-machine',
            daemonState: null,
            dataEncryptionKey: 'encrypted-key',
            contentPublicKeyFingerprint: 'aemk1_machine-content',
          }],
        },
      },
      ...binding,
    })).not.toEqual(baseline);
    expect(() => createAccountEncryptionMigrateProofSigningInputV1({
      request: unsignedRequest,
      accountId: '',
      sourceMode: 'plain',
    })).toThrow();
    expect(() => createAccountEncryptionMigrateProofSigningInputV1({
      request: unsignedRequest,
      accountId: 'account-1',
      sourceMode: 'e2ee',
    })).toThrow();
    expect(AccountEncryptionMigrateKeyProofSchema.safeParse({
      ...signedRequest.keyProof,
      challenge: 'client-chosen',
    }).success).toBe(false);
  });

  it('creates one strict request-binding digest for signed and unsigned e2ee requests', () => {
    const unsignedRequest = createUnsignedE2eeRequest();
    const signedRequest = attachAccountEncryptionMigrateProofSignatureV1({
      request: unsignedRequest,
      signature: encodeBase64(new Uint8Array(64).fill(2)),
    });
    const replacementSignatureRequest = {
      ...signedRequest,
      keyProof: {
        ...signedRequest.keyProof!,
        signature: encodeBase64(new Uint8Array(64).fill(8)),
      },
    };
    const externalAuthRequest = {
      ...signedRequest,
      externalAuthProof: {
        provider: 'github',
        pending: 'pending-1',
        proof: 'proof-1',
      },
    };
    const replacementExternalAuthRequest = {
      ...externalAuthRequest,
      externalAuthProof: {
        provider: 'oidc-work',
        pending: 'pending-2',
        proof: 'proof-2',
      },
    };
    const binding = {
      accountId: 'account-1',
      sourceMode: 'plain' as const,
    };

    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({
      request: unsignedRequest,
      ...binding,
    });
    expect(digest).toMatch(/^aemrb1_[A-Za-z0-9_-]{43}$/);
    expect(
      AccountEncryptionMigrateRequestBindingDigestV1Schema.safeParse(
        digest,
      ).success,
    ).toBe(true);
    const nonCanonicalFinalPaddingBits = `${digest.slice(0, -1)}B`;
    expect(nonCanonicalFinalPaddingBits)
      .toMatch(/^aemrb1_[A-Za-z0-9_-]{43}$/);
    expect(
      AccountEncryptionMigrateRequestBindingDigestV1Schema.safeParse(
        nonCanonicalFinalPaddingBits,
      ).success,
    ).toBe(false);
    expect(
      AccountEncryptionMigrateRequestBindingDigestV1Schema.safeParse(
        `${digest}\n`,
      ).success,
    ).toBe(false);
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({
      request: signedRequest,
      ...binding,
    })).toBe(digest);
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({
      request: replacementSignatureRequest,
      ...binding,
    })).toBe(digest);
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({
      request: externalAuthRequest,
      ...binding,
    })).toBe(digest);
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({
      request: replacementExternalAuthRequest,
      ...binding,
    })).toBe(digest);
  });

  it('supports plain targets with preserved current fingerprints and canonical ordering', () => {
    const request = createPlainRequest();
    const reorderedRequest = AccountEncryptionMigrateRequestSchema.parse({
      pets: request.pets,
      sessionOrganization: request.sessionOrganization,
      reviewComments: request.reviewComments,
      sessions: request.sessions,
      artifacts: request.artifacts,
      todos: request.todos,
      machines: request.machines,
      automations: request.automations,
      connectedServices: request.connectedServices,
      settingsContent: request.settingsContent,
      expectedSettingsVersion: request.expectedSettingsVersion,
      expectedContentKeyFingerprint:
        request.expectedContentKeyFingerprint,
      expectedSigningKeyFingerprint:
        request.expectedSigningKeyFingerprint,
      expectedAccountVersion: request.expectedAccountVersion,
      toMode: request.toMode,
    });
    const binding = {
      accountId: 'account-1',
      sourceMode: 'e2ee' as const,
    };

    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({
      request,
      ...binding,
    });
    expect(digest).toMatch(/^aemrb1_[A-Za-z0-9_-]{43}$/);
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({
      request: reorderedRequest,
      ...binding,
    })).toBe(digest);
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({
      request: {
        ...request,
        expectedSigningKeyFingerprint: 'aemk1_replaced-signing',
      },
      ...binding,
    })).not.toBe(digest);
    expect(createAccountEncryptionMigrateRequestBindingDigestV1({
      request: {
        ...request,
        expectedContentKeyFingerprint: 'aemk1_replaced-content',
      },
      ...binding,
    })).not.toBe(digest);
  });

  it('accepts one strict prepared password credential on the incumbent aggregate transition request', () => {
    const request = createPlainRequest();
    const passwordCredential = {
      expectedRevision: 3,
      credential: {
        v: 1 as const,
        kind: 'password_verifier' as const,
        kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: {
          v: 1 as const,
          algorithm: 'scrypt' as const,
          parameters: { n: 2 ** 14, r: 8, p: 5, keyLength: 32 },
          salt: encodeBase64(new Uint8Array(16).fill(1), 'base64url'),
          digest: encodeBase64(new Uint8Array(32).fill(2), 'base64url'),
        } },
      },
    };

    expect(AccountEncryptionMigrateRequestSchema.parse({ ...request, passwordCredential }).passwordCredential)
      .toEqual(passwordCredential);
  });

  it('binds Account identity, modes, currentness, keys, domain replacements, and Sessions', () => {
    const request = createUnsignedE2eeRequest();
    const reviewCommentEventRequestBinding =
      buildReviewCommentEventRequestBindingV1({
        accountId: 'account-1',
        projectId: 'project-1',
        actor: { kind: 'user', userId: 'user-1' },
        actionId: 'reviews.comments.create',
        input: {
          projectId: 'project-1',
          clientMutationId: 'mutation-1',
        },
      });
    const binding = {
      accountId: 'account-1',
      sourceMode: 'plain' as const,
    };
    const baseline =
      createAccountEncryptionMigrateRequestBindingDigestV1({
        request,
        ...binding,
      });
    const assertChanged = (
      candidate: Parameters<
        typeof createAccountEncryptionMigrateRequestBindingDigestV1
      >[0],
    ) => {
      expect(
        createAccountEncryptionMigrateRequestBindingDigestV1(candidate),
      ).not.toBe(baseline);
    };

    assertChanged({ request, ...binding, accountId: 'account-2' });
    assertChanged({
      request: createPlainRequest(),
      accountId: binding.accountId,
      sourceMode: 'e2ee',
    });
    assertChanged({
      request: { ...request, expectedAccountVersion: 12 },
      ...binding,
    });
    assertChanged({
      request: { ...request, expectedSettingsVersion: 8 },
      ...binding,
    });
    assertChanged({
      request: {
        ...request,
        keyProof: {
          ...request.keyProof!,
          publicKey: encodeBase64(new Uint8Array(32).fill(5)),
        },
      },
      ...binding,
    });
    assertChanged({
      request: {
        ...request,
        keyProof: {
          ...request.keyProof!,
          contentPublicKeySig:
            encodeBase64(new Uint8Array(64).fill(6)),
        },
      },
      ...binding,
    });
    assertChanged({
      request: {
        ...request,
        todos: {
          action: 'migrate',
          items: [{
            key: 'todo.index',
            expectedVersion: 4,
            value: 'encrypted-index',
          }],
        },
      },
      ...binding,
    });
    assertChanged({
      request: {
        ...request,
        sessions: {
          action: 'migrate',
          items: [{
            sessionId: 'session-1',
            expectedMetadataLayoutVersion: 1,
            expectedMetadataVersion: 2,
            expectedAgentStateVersion: 3,
            expectedOwnerMetadata: { t: 'plain', v: { v: 1 } },
            ownerMetadata: encryptedSessionOwnerMetadata,
          }],
        },
      },
      ...binding,
    });
    assertChanged({
      request: {
        ...request,
        reviewComments: {
          action: 'migrate',
          items: [{
            commentId: 'comment-1',
            expectedServerRevision: 1,
            expectedBodyVersion: 1,
            expectedSensitiveSource: {
              v: 1,
              layout: 'canonical_v1',
              envelope: {
                t: 'plain',
                v: { body: 'source' },
              },
            },
            targetSensitiveEnvelope: {
              t: 'encrypted',
              c: 'sealed-comment',
            },
            events: [{
              eventId: 'event-1',
              expectedSensitiveEnvelope: {
                v: 1,
                binding: {
                  v: 1,
                  eventId: 'event-1',
                  commentId: 'comment-1',
                  accountId: 'account-1',
                  projectId: 'project-1',
                  eventKind: 'created',
                  actor: { kind: 'user', userId: 'user-1' },
                  createdAt: 1,
                  serverRevision: 1,
                  requestBinding: reviewCommentEventRequestBinding,
                },
                sensitive: {
                  t: 'plain',
                  v: { body: 'source-event' },
                },
              },
              targetSensitiveEnvelope: {
                v: 1,
                binding: {
                  v: 1,
                  eventId: 'event-1',
                  commentId: 'comment-1',
                  accountId: 'account-1',
                  projectId: 'project-1',
                  eventKind: 'created',
                  actor: { kind: 'user', userId: 'user-1' },
                  createdAt: 1,
                  serverRevision: 1,
                  requestBinding: reviewCommentEventRequestBinding,
                },
                sensitive: {
                  t: 'encrypted',
                  c: 'sealed-event',
                },
              },
            }],
          }],
        },
      },
      ...binding,
    });
    assertChanged({
      request: {
        ...request,
        sessionOrganization: {
          action: 'migrate',
          expectedVersion: 3,
          folders: [{
            folderId: 'folder-1',
            expectedDisplay: { t: 'plain', v: { name: 'Work' } },
            display: { t: 'encrypted', c: 'sealed-folder' },
          }],
          tags: [],
          labels: [],
        },
      },
      ...binding,
    });
  });

  it('rejects malformed bindings and same-mode request bindings', () => {
    const e2eeRequest = createUnsignedE2eeRequest();
    expect(() =>
      createAccountEncryptionMigrateRequestBindingDigestV1({
        request: e2eeRequest,
        accountId: '',
        sourceMode: 'plain',
      })
    ).toThrow();
    expect(() =>
      createAccountEncryptionMigrateRequestBindingDigestV1({
        request: {
          ...e2eeRequest,
          sessions: undefined,
        } as never,
        accountId: 'account-1',
        sourceMode: 'plain',
      })
    ).toThrow();
    expect(() =>
      createAccountEncryptionMigrateRequestBindingDigestV1({
        request: {
          ...e2eeRequest,
          unrelatedOuterField: 'must-remain-strict',
        } as never,
        accountId: 'account-1',
        sourceMode: 'plain',
      })
    ).toThrow();
    expect(() =>
      createAccountEncryptionMigrateRequestBindingDigestV1({
        request: e2eeRequest,
        accountId: 'account-1',
        sourceMode: 'e2ee',
      })
    ).toThrow();
    expect(() =>
      createAccountEncryptionMigrateRequestBindingDigestV1({
        request: createPlainRequest(),
        accountId: 'account-1',
        sourceMode: 'plain',
      })
    ).toThrow();
  });

  it('keeps proof signing on the established wrapper over the shared digest bytes', () => {
    const request = createUnsignedE2eeRequest();
    const binding = {
      accountId: 'account-1',
      sourceMode: 'plain' as const,
    };
    const digest = createAccountEncryptionMigrateRequestBindingDigestV1({
      request,
      ...binding,
    });
    const signingInput = new TextDecoder().decode(
      createAccountEncryptionMigrateProofSigningInputV1({
        request,
        ...binding,
      }),
    );

    expect(signingInput).toBe(
      `happier.account-encryption-migrate-proof.v1\u0000${
        digest.slice('aemrb1_'.length)
      }`,
    );
    expect(signingInput).toBe(
      'happier.account-encryption-migrate-proof.v1\u0000'
        + 'eQ2wl9TtgH_Z2JhRm1yXZ6_t_xo7uoOfzzViR8UGquo',
    );
  });

  it('owns a closed authorized Collection staging transition with exact row evidence', () => {
    const transitionId = '00000000-0000-4000-8000-000000000001';
    const prepare = {
      toMode: 'e2ee' as const,
      expectedAccountVersion: 12,
      expectedSigningKeyFingerprint: null,
      expectedContentKeyFingerprint: null,
    };
    expect(AccountEncryptionMigrateTransitionPrepareRequestSchema.parse(prepare))
      .toEqual(prepare);
    const prepared = {
      transitionId,
      fromMode: 'plain' as const,
      ...prepare,
    };
    expect(AccountEncryptionMigrateTransitionPrepareResponseSchema.parse(prepared))
      .toEqual(prepared);

    const authorization = {
      transitionId,
      authorization: {
        kind: 'first_key' as const,
        keyProof: {
          v: 1 as const,
          publicKey: encodeBase64(new Uint8Array(32).fill(1)),
          contentPublicKey: encodeBase64(new Uint8Array(32).fill(3)),
          contentPublicKeySig: encodeBase64(new Uint8Array(64).fill(4)),
          signature: encodeBase64(new Uint8Array(64).fill(2)),
        },
        externalAuthProof: {
          provider: 'github',
          pending: 'oauth_pending_stepup123',
          proof: 'fresh-browser-proof',
        },
      },
    };
    expect(AccountEncryptionMigrateTransitionAuthorizeRequestSchema.parse(
      authorization,
    )).toEqual(authorization);
    expect(
      new TextDecoder().decode(
        createAccountEncryptionMigrateTransitionAuthorizationProofSigningInputV1({
          accountId: 'account-1',
          prepared,
          request: authorization,
        }),
      ),
    ).toMatch(
      /^happier\.account-encryption-migrate-transition-authorization-proof\.v1\u0000/,
    );
    expect(AccountEncryptionMigrateTransitionAuthorizeRequestSchema.parse({
      transitionId,
      authorization: { kind: 'present_user_confirmation' },
    })).toEqual({
      transitionId,
      authorization: { kind: 'present_user_confirmation' },
    });

    const item = {
      pluginId: 'example.collection',
      collectionId: 'documents',
      rowId: 'row-1',
      expectedRevision: 7,
      sourceEnvelope: { t: 'plain' as const, v: { title: 'source' } },
      targetEnvelope: { t: 'encrypted' as const, c: 'target-ciphertext' },
      schemaVersion: 1,
      contractDigest: 'A'.repeat(43),
    };
    expect(AccountEncryptionMigrateCollectionInventoryPageRequestSchema.parse({
      transitionId,
    })).toEqual({ transitionId });
    expect(AccountEncryptionMigrateCollectionInventoryPageSchema.parse({
      items: [{
        pluginId: item.pluginId,
        collectionId: item.collectionId,
        rowId: item.rowId,
        revision: item.expectedRevision,
        sourceEnvelope: item.sourceEnvelope,
        schemaVersion: item.schemaVersion,
        contractDigest: item.contractDigest,
      }],
    })).toBeTruthy();
    expect(AccountEncryptionMigrateCollectionStageBatchRequestSchema.parse({
      transitionId,
      items: [item],
    })).toMatchObject({ items: [item] });
    expect(AccountEncryptionMigrateCollectionStageBatchRequestSchema.safeParse({
      transitionId,
      items: [item, { ...item }],
    }).success).toBe(false);
    expect(AccountEncryptionMigrateCollectionStageBatchRequestSchema.safeParse({
      transitionId,
      items: Array.from(
        { length: ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_PAGE_MAX_ITEMS + 1 },
        (_, index) => ({ ...item, rowId: `row-${index}` }),
      ),
    }).success).toBe(false);
    expect(AccountEncryptionMigrateCollectionInventoryPageSchema.safeParse({
      items: Array.from(
        { length: ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_PAGE_MAX_ITEMS + 1 },
        (_, index) => ({
          pluginId: item.pluginId,
          collectionId: item.collectionId,
          rowId: `row-${index}`,
          revision: item.expectedRevision,
          sourceEnvelope: item.sourceEnvelope,
          schemaVersion: item.schemaVersion,
          contractDigest: item.contractDigest,
        }),
      ),
    }).success).toBe(false);
    expect(
      ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_STAGE_BATCH_MAX_UTF8_BYTES,
    ).toBe(8 * 1024 * 1024);
    expect(AccountEncryptionMigrateCollectionStageBatchRequestSchema.safeParse({
      transitionId,
      items: Array.from({ length: 33 }, (_, index) => ({
        ...item,
        rowId: `large-row-${index}`,
        targetEnvelope: { t: 'encrypted' as const, c: 'x'.repeat(255 * 1024) },
      })),
    }).success).toBe(false);
    expect(AccountEncryptionMigrateTransitionCancelRequestSchema.parse({
      transitionId,
    })).toEqual({ transitionId });
    const automationItem = {
      kind: 'definition' as const,
      automationId: 'automation-transition-1',
      expectedRevision: 0,
      source: {
        templateCiphertext: JSON.stringify({
          kind: 'happier_automation_template_plain_v1',
          payload: {},
        }),
        triggerDefinitionEnvelopes: [],
      },
      target: {
        templateCiphertext: JSON.stringify({
          kind: 'happier_automation_template_encrypted_v1',
          payloadCiphertext: 'replacement-template-ciphertext',
        }),
        triggerDefinitionEnvelopes: [{
          triggerId: 'trigger-transition-1',
          triggerRevision: 0,
          envelope: JSON.stringify({
            t: 'encrypted',
            c: 'replacement-trigger-definition-ciphertext',
          }),
        }],
      },
    };
    expect(AccountEncryptionMigrateAutomationInventoryPageRequestSchema.parse({
      transitionId,
    })).toEqual({ transitionId });
    expect(AccountEncryptionMigrateAutomationInventoryPageSchema.parse({
      items: [{
        kind: automationItem.kind,
        automationId: automationItem.automationId,
        revision: automationItem.expectedRevision,
        source: automationItem.source,
      }],
    })).toBeTruthy();
    expect(AccountEncryptionMigrateAutomationStageBatchRequestSchema.parse({
      transitionId,
      items: [automationItem],
    })).toMatchObject({ items: [automationItem] });
    expect(AccountEncryptionMigrateAutomationStageBatchRequestSchema.safeParse({
      transitionId,
      items: [automationItem, { ...automationItem }],
    }).success).toBe(false);
    const collections = { action: 'staged' as const, transitionId };
    expect(AccountEncryptionMigrateCollectionDirectiveSchema.parse(collections))
      .toEqual(collections);
    const automations = { action: 'staged' as const, transitionId };
    expect(AccountEncryptionMigrateAutomationDirectiveSchema.parse(automations))
      .toEqual(automations);
    expect(AccountEncryptionMigrateTransitionActivateRequestSchema.parse({
      transitionId,
      collections,
      automations,
    })).toEqual({ transitionId, collections, automations });
    expect(AccountEncryptionMigrateTransitionActivateRequestSchema.safeParse({
      transitionId,
      collections,
    }).success).toBe(false);
    expect(AccountEncryptionMigrateTransitionActivateRequestSchema.safeParse({
      transitionId,
      collections: { action: 'staged', transitionId: '00000000-0000-4000-8000-000000000002' },
      automations,
    }).success).toBe(false);
    expect(AccountEncryptionMigrateTransitionActivateRequestSchema.safeParse({
      transitionId,
      collections,
      automations: { action: 'staged', transitionId: '00000000-0000-4000-8000-000000000002' },
    }).success).toBe(false);
    expect(
      migrationContract.AccountEncryptionMigrateTransitionAuthorizeResponseSchema
        .parse({ success: true }),
    ).toEqual({ success: true });
    expect(
      migrationContract.AccountEncryptionMigrateCollectionStageBatchResponseSchema
        .parse({
          success: true,
          stagedParticipantCount: 1,
          stagedSourceBytes: 42,
          stagedTargetBytes: 43,
        }),
    ).toEqual({
      success: true,
      stagedParticipantCount: 1,
      stagedSourceBytes: 42,
      stagedTargetBytes: 43,
    });
    expect(
      migrationContract.AccountEncryptionMigrateTransitionActivateResponseSchema
        .parse({
          success: true,
          mode: 'plain',
          accountVersion: 13,
          updatedAt: 1_700_000_000_000,
        }),
    ).toEqual({
      success: true,
      mode: 'plain',
      accountVersion: 13,
      updatedAt: 1_700_000_000_000,
    });
    expect(AccountEncryptionMigrateRequestSchema.safeParse({
      ...createPlainRequest(),
      collections,
    }).success).toBe(false);
  });

  it('accepts only the legacy or transition-bound first-key external-auth digest', () => {
    expect(AccountEncryptionMigrateExternalAuthBindingDigestV1Schema.parse(
      `aemrb1_${'A'.repeat(43)}`,
    )).toBe(`aemrb1_${'A'.repeat(43)}`);
    expect(AccountEncryptionMigrateExternalAuthBindingDigestV1Schema.parse(
      `aemtb1_${'A'.repeat(43)}`,
    )).toBe(`aemtb1_${'A'.repeat(43)}`);
    expect(
      AccountEncryptionMigrateExternalAuthBindingDigestV1Schema.safeParse(
        `aemrb1_${'A'.repeat(42)}B`,
      ).success,
    ).toBe(false);
    expect(
      AccountEncryptionMigrateExternalAuthBindingDigestV1Schema.safeParse(
        `unknown_${'A'.repeat(43)}`,
      ).success,
    ).toBe(false);
  });

  it('does not expose the rejected multi-phase rotation topology', () => {
    for (const retired of [
      'AccountEncryptionMigratePrepareBatchRequestSchema',
      'AccountEncryptionMigrateFinalizeRequestSchema',
      'AccountEncryptionMigrateRotationStateV1Schema',
      'AccountEncryptionMigrateServerIngressRequestSchema',
      'createAccountEncryptionMigrateRotationProofChallengeV1',
    ]) {
      expect(migrationContract).not.toHaveProperty(retired);
    }
  });

  it('migrates direct Workflow Run and invocation envelopes without fabricating an Automation id', () => {
    const sourceContent = {
      triggerEvidenceEnvelope: null,
      occurrenceEvidenceEqualityTag: null,
      executionInputEnvelope: null,
      workflowAcceptedSnapshotEnvelope: '{"t":"plain","v":{}}',
      workflowCheckpointEnvelope: '{"t":"plain","v":{}}',
      resultEnvelope: null,
      replyContextEnvelope: null,
      failureDetailEnvelope: null,
      summaryCiphertext: null,
    };
    expect(AccountEncryptionMigrateAutomationInventoryPageSchema.safeParse({
      items: [{
        kind: 'run', runId: 'run-1', revision: 2,
        origin: { kind: 'direct', originSessionId: 'session-1' },
        source: sourceContent,
      }],
    }).success).toBe(true);
    expect(AccountEncryptionMigrateAutomationInventoryPageSchema.safeParse({
      items: [{
        kind: 'workflow_invocation',
        runId: 'run-1',
        invocationRecordId: 'invocation-1',
        source: { contentEnvelope: '{"t":"plain","v":{}}' },
      }],
    }).success).toBe(true);
  });
});
