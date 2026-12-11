import { describe, expect, it } from 'vitest';

import { admitAccountWritePolicy, getAccountScopedBlobCiphertextLengthV2, sealAccountScopedBlobCiphertext } from '../../crypto/accountScopedCipher.js';
import { ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES } from './catalog/accountSettingBounds.js';
import {
  ACCOUNT_SETTINGS_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES,
  AccountSettingsStoredContentEnvelopeSchema,
} from './accountSettingsStoredContentEnvelope.js';
import {
  AccountSettingsV2UpdateRequestAdmissionSchema,
  AccountSettingsV2UpdateRequestSchema,
  AccountSettingsV2UpdateResponseSchema,
} from './accountSettingsApiV2.js';

function plainEnvelopeWithDocumentUtf8Bytes(documentUtf8Bytes: number) {
  const emptyDocument = JSON.stringify({ payload: '' });
  const emptyDocumentUtf8Bytes = new TextEncoder().encode(emptyDocument).byteLength;
  return {
    t: 'plain' as const,
    v: { payload: 'x'.repeat(documentUtf8Bytes - emptyDocumentUtf8Bytes) },
  };
}

describe('AccountSettingsStoredContentEnvelopeSchema', () => {
  it('accepts plain envelope without adding effective defaults', () => {
    const parsed = AccountSettingsStoredContentEnvelopeSchema.safeParse({ t: 'plain', v: {} });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.v).toEqual({});
  });

  it('accepts encrypted envelope', () => {
    const parsed = AccountSettingsStoredContentEnvelopeSchema.safeParse({ t: 'encrypted', c: 'ciphertext' });
    expect(parsed.success).toBe(true);
  });

  it('keeps oversized encrypted snapshots readable while bounding V2 writes from the canonical cipher length', () => {
    expect(ACCOUNT_SETTINGS_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES).toBe(
      getAccountScopedBlobCiphertextLengthV2(ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES),
    );
    expect(AccountSettingsV2UpdateRequestSchema.safeParse({
      expectedVersion: 0,
      content: {
        t: 'encrypted',
        c: 'x'.repeat(ACCOUNT_SETTINGS_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES),
      },
    }).success).toBe(true);
    const oversizedCiphertext = 'x'.repeat(ACCOUNT_SETTINGS_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES + 1);
    expect(AccountSettingsStoredContentEnvelopeSchema.safeParse({
      t: 'encrypted',
      c: oversizedCiphertext,
    }).success).toBe(true);
    expect(AccountSettingsV2UpdateRequestAdmissionSchema.safeParse({
      expectedVersion: 0,
      content: { t: 'encrypted', c: oversizedCiphertext },
    }).success).toBe(true);
    expect(AccountSettingsV2UpdateRequestSchema.safeParse({
      expectedVersion: 0,
      content: { t: 'encrypted', c: oversizedCiphertext },
    }).success).toBe(false);
  });

  it('admits a v2 ciphertext for a full-size Settings document', () => {
    const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7),
      contentRoot: new Uint8Array(32).fill(9) };
    const seal = (bytes: number) => sealAccountScopedBlobCiphertext({
      kind: 'account_settings', material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      payload: plainEnvelopeWithDocumentUtf8Bytes(bytes).v,
      randomBytes: length => new Uint8Array(length).fill(3),
    });
    const parsesWrite = (c: string) => AccountSettingsV2UpdateRequestSchema.safeParse({
      expectedVersion: 0, content: { t: 'encrypted', c },
    }).success;
    expect(parsesWrite(seal(ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES))).toBe(true);
    expect(parsesWrite(seal(ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES + 3))).toBe(false);
  });

  it('bounds canonical plain document writes while retaining oversized plain snapshots for migration reads', () => {
    const maximumPlainEnvelope = plainEnvelopeWithDocumentUtf8Bytes(
      ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES,
    );
    const oversizedPlainEnvelope = plainEnvelopeWithDocumentUtf8Bytes(
      ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES + 1,
    );

    expect(new TextEncoder().encode(JSON.stringify(maximumPlainEnvelope.v)).byteLength).toBe(
      ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES,
    );
    expect(AccountSettingsV2UpdateRequestSchema.safeParse({
      expectedVersion: 0,
      content: maximumPlainEnvelope,
    }).success).toBe(true);
    expect(AccountSettingsStoredContentEnvelopeSchema.safeParse(oversizedPlainEnvelope).success).toBe(true);
    expect(AccountSettingsV2UpdateRequestAdmissionSchema.safeParse({
      expectedVersion: 0,
      content: oversizedPlainEnvelope,
    }).success).toBe(true);
    expect(AccountSettingsV2UpdateRequestSchema.safeParse({
      expectedVersion: 0,
      content: oversizedPlainEnvelope,
    }).success).toBe(false);
  });

  it('publishes the typed too-large V2 mutation refusal', () => {
    expect(AccountSettingsV2UpdateResponseSchema.safeParse({
      success: false,
      error: 'invalid',
      reason: 'tooLarge',
    }).success).toBe(true);
  });

  it('rejects unknown envelope', () => {
    const parsed = AccountSettingsStoredContentEnvelopeSchema.safeParse({ t: 'nope', v: {} });
    expect(parsed.success).toBe(false);
  });
});
