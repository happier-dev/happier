import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  parseAccountStoredContentCompatibilityHttpHeadersV1,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { upsertEncryptedAccountSettingsV2, upsertPlainAccountSettingsV2 } from './accountSettings';

afterEach(() => vi.unstubAllGlobals());

describe('Account Settings V2 test writers', () => {
  for (const mode of ['plain', 'encrypted'] as const) {
    it(`declares a preserving writer and preserves the complete ${mode} settings document`, async () => {
      const settings = { profiles: [{ id: 'profile', futureField: { enabled: true } }], futureSetting: 42 };
      const secret = new Uint8Array(32).fill(7);
      const material = { type: 'legacy' as const, secret, contentRoot: deriveAccountContentRootV2(secret) };
      let posted: RequestInit | undefined;
      // Fetch is the HTTP boundary; serialization and account encryption stay real.
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (new URL(url).pathname === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
          return Response.json({
            mode: 'e2ee',
            version: 1,
            accountScopedWriteV2At: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 1,
          });
        }
        if (init?.method === 'POST') {
          posted = init;
          return Response.json({ success: true, version: 4 });
        }
        return Response.json({ content: null, version: 3 });
      }));

      const params = { baseUrl: 'http://settings.test', token: 'test-token', settings };
      const version = mode === 'encrypted'
        ? await upsertEncryptedAccountSettingsV2({ ...params, secret })
        : await upsertPlainAccountSettingsV2(params);

      expect(version).toBe(4);
      expect(posted).toBeDefined();
      expect(parseAccountStoredContentCompatibilityHttpHeadersV1(
        Object.fromEntries(new Headers(posted?.headers)),
      )).toEqual({ status: 'valid', declaration: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION });
      // This is the captured JSON HTTP boundary, whose shape is asserted below.
      const body = JSON.parse(String(posted?.body)) as { expectedVersion: number; content: { t: string; c: string; v: unknown } };
      expect(body.expectedVersion).toBe(3);
      expect(body.content.t).toBe(mode);
      if (mode === 'encrypted') {
        expect(openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: body.content.c }))
          .toMatchObject({ format: 'account_scoped_v2', value: settings });
      } else {
        expect(body.content.v).toEqual(settings);
      }
    });
  }
});
