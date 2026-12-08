import { resolveAccountScopedWriteRule, type AccountScopedContentCryptoMaterial, type AccountScopedCryptoMaterial, type AccountScopedWritePolicy, type AccountScopedWriteRule } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';

import { withResourceContentRoot } from '@/api/encryption/resourceDataKey';
import type { StoredCredentials } from '@/persistence';

type SessionOwnerContentMode = 'plain' | 'e2ee';
type SessionOwnerContentScope = 'plain' | AccountScopedWriteRule;

export function resolveSessionOwnerContentWriteScope(
  mode: SessionOwnerContentMode,
  policy: AccountScopedWritePolicy,
): SessionOwnerContentScope {
  return mode === 'plain' ? 'plain' : resolveAccountScopedWriteRule(policy);
}

export function resolveSessionOwnerContentReadScope(
  mode: SessionOwnerContentMode,
  envelope: { t: 'encrypted'; c: string } | { t: 'plain' } | null | undefined,
): SessionOwnerContentScope {
  if (mode === 'plain' || envelope?.t !== 'encrypted') return 'plain';
  return envelope.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX) ? 'current' : 'predecessor';
}

export function readPredecessorSessionOwnerContentMaterial(credentials: StoredCredentials): AccountScopedCryptoMaterial | null {
  const { encryption } = credentials;
  if (!encryption || encryption.type === 'rotatedContent' || encryption.type === 'legacy' && encryption.recoveryLocator) return null;
  return encryption.type === 'legacy'
    ? { type: 'legacy', secret: encryption.secret }
    : { type: 'dataKey', machineKey: encryption.machineKey };
}

/** Resolve material for one Session-owner operation. Historical custody is resolved by the exact history reader. */
export function withSessionOwnerContentMaterial<T>(
  credentials: StoredCredentials,
  scope: SessionOwnerContentScope,
  use: (material: AccountScopedContentCryptoMaterial | null) => T,
): T {
  const { encryption } = credentials;
  if (scope === 'plain' || !encryption) return use(null);
  if (scope === 'current') {
    if (encryption.type === 'dataKey' && !encryption.contentRoot) return use(null);
    return withResourceContentRoot(encryption, contentRoot => use({ type: 'contentRoot', contentRoot }));
  }
  return use(readPredecessorSessionOwnerContentMaterial(credentials));
}
