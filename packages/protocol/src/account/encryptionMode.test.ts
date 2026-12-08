import { describe, expect, it } from 'vitest';

import {
  AccountEncryptionCurrentnessResponseSchema,
  AccountEncryptionCurrentnessErrorResponseSchema,
  AccountRecipientEnvelopeReadinessSchema,
  AccountEncryptionModeResponseSchema,
  AccountEncryptionModeUpdateRequestSchema,
} from './encryptionMode.js';

describe('account/encryptionMode', () => {
  it('parses GET /v1/account/encryption response payloads', () => {
    const parsed = AccountEncryptionModeResponseSchema.safeParse({
      mode: 'plain',
      updatedAt: 123,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.mode).toBe('plain');
    expect(AccountEncryptionModeResponseSchema.safeParse({
      mode: 'plain',
      version: 7,
      updatedAt: 123,
    }).success).toBe(false);
    expect(AccountEncryptionCurrentnessResponseSchema.parse({
      mode: 'plain',
      version: 7,
      settingsVersion: 11,
      signingKeyFingerprint: 'aemk1_signing',
      contentKeyFingerprint: null,
      updatedAt: 123,
      recipientEnvelopeReadiness: {
        status: 'unavailable',
        reason: 'plain_account',
      },
    }).settingsVersion).toBe(11);
  });

  it('carries the nullable Account-scoped write switch through ordinary currentness', () => {
    const currentness = {
      mode: 'e2ee', version: 7, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 123,
    };
    expect(AccountEncryptionCurrentnessResponseSchema.parse(currentness).accountScopedWriteV2At).toBeUndefined();
    expect(AccountEncryptionCurrentnessResponseSchema.parse({ ...currentness, accountScopedWriteV2At: null }).accountScopedWriteV2At)
      .toBeNull();
    expect(AccountEncryptionCurrentnessResponseSchema.parse({ ...currentness, accountScopedWriteV2At: 100 }).accountScopedWriteV2At)
      .toBe(100);
    expect(AccountEncryptionCurrentnessResponseSchema.safeParse({ ...currentness, accountScopedWriteV2At: -1 }).success)
      .toBe(false);
  });

  it('rejects invalid account encryption mode updates', () => {
    const parsed = AccountEncryptionModeUpdateRequestSchema.safeParse({
      mode: 'nope',
    });
    expect(parsed.success).toBe(false);
  });

  it('keeps recipient readiness separate from migration admission and binding material', () => {
    expect(AccountRecipientEnvelopeReadinessSchema.parse({ status: 'available' }))
      .toEqual({ status: 'available' });
    expect(AccountRecipientEnvelopeReadinessSchema.safeParse({ status: 'available', binding: {} }).success)
      .toBe(false);
    for (const reason of ['encryption_setup_required', 'encryption_inconsistent'] as const) {
      expect(AccountEncryptionCurrentnessErrorResponseSchema.parse({
        error: 'migration-required',
        recipientEnvelopeReadiness: { status: 'unavailable', reason },
      }).recipientEnvelopeReadiness.reason).toBe(reason);
    }
    for (const readiness of [
      { status: 'available' },
      { status: 'unavailable', reason: 'plain_account' },
      { status: 'unavailable', reason: 'unknown' },
    ]) {
      expect(AccountEncryptionCurrentnessErrorResponseSchema.safeParse({
        error: 'migration-required', recipientEnvelopeReadiness: readiness,
      }).success).toBe(false);
    }
  });
});
