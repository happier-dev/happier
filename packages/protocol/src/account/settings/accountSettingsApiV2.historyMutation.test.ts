import { describe, expect, it } from 'vitest';
import { AccountScopedWritePolicyChangedResponseSchema } from '../encryptionMode.js';
import { AccountSettingsV2HistoryMutationRequestSchema } from './accountSettingsApiV2.js';

describe('Account Settings exact history mutation admission', () => {
  it('requires a captured content, settings version and mode/key currentness for normalization and exact purge', () => {
    const captured = { expectedSettingsVersion: 7,
      expectedProfileTransferRevision: 'absent',
      expectedEncryptionCurrentness: { mode: 'plain', signingKeyFingerprint: null, contentKeyFingerprint: null },
      expectedContent: { t: 'plain', v: { secrets: [] } },
      operation: { kind: 'normalize', removedRoots: ['secrets'], content: { t: 'plain', v: {} } },
    };
    expect(AccountSettingsV2HistoryMutationRequestSchema.safeParse(captured).success).toBe(true);

    const knownCurrentness = { ...captured.expectedEncryptionCurrentness, version: 1, updatedAt: 1 };
    const evolvedCurrentness = { ...knownCurrentness, laterHomeField: true };
    const refusal = AccountScopedWritePolicyChangedResponseSchema.parse({
      error: 'account_scoped_write_policy_changed',
      currentness: { ...evolvedCurrentness, recipientEnvelopeReadiness: {
        status: 'unavailable', reason: 'plain_account', laterHomeField: true,
      } },
    });
    expect(refusal.currentness).toEqual({ ...knownCurrentness,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } });
    for (const recipientEnvelopeReadiness of [
      { status: 'waiting' }, { status: 'unavailable', reason: 'waiting' },
    ]) {
      expect(AccountScopedWritePolicyChangedResponseSchema.safeParse({
        ...refusal, currentness: { ...knownCurrentness, recipientEnvelopeReadiness },
      }).success).toBe(false);
    }
    const { version: _rawVersion, updatedAt: _rawUpdatedAt, ...writeCurrentness } = evolvedCurrentness;
    expect(AccountSettingsV2HistoryMutationRequestSchema.safeParse({
      ...captured, expectedEncryptionCurrentness: writeCurrentness,
    }).success).toBe(false);
    const {
      version: _version, updatedAt: _updatedAt, recipientEnvelopeReadiness: _readiness, ...projectedCurrentness
    } = refusal.currentness;
    expect(AccountSettingsV2HistoryMutationRequestSchema.parse({
      ...captured, expectedEncryptionCurrentness: projectedCurrentness,
    }).expectedEncryptionCurrentness).toEqual(captured.expectedEncryptionCurrentness);
    expect(AccountSettingsV2HistoryMutationRequestSchema.safeParse({ ...captured, operation: { ...captured.operation,
      savedSecretTransfers: [{ savedSecretId: 'old-secret', resourceId: 'resource', expectedRevision: 1 }],
      transferredProfileIds: [],
    } }).success).toBe(true);
    expect(AccountSettingsV2HistoryMutationRequestSchema.safeParse({ ...captured, operation: { kind: 'purge' } }).success).toBe(true);
    expect(AccountSettingsV2HistoryMutationRequestSchema.safeParse({ ...captured, expectedContent: undefined,
      operation: { kind: 'purge' } }).success).toBe(true);
    for (const bad of [
      { ...captured, expectedContent: undefined },
      { ...captured, expectedSettingsVersion: undefined },
      { ...captured, expectedProfileTransferRevision: undefined },
      { ...captured, expectedEncryptionCurrentness: { mode: 'plain' } },
      { ...captured, operation: { kind: 'purge', all: true } },
    ]) expect(AccountSettingsV2HistoryMutationRequestSchema.safeParse(bad).success).toBe(false);
  });
});
