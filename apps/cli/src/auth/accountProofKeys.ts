import type { AccountProofKeysV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import type { AccountE2eeCustody } from '@happier-dev/sync-client';

import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';

/**
 * The one Account key this sign-in uses for proofs. After a recovery-key replacement only the
 * current root counts. Keys an Account kept after moving to Plain are used only when named as `historical`.
 */
export function resolveAccountProofKeys(credentials: StoredCredentials, custody: AccountE2eeCustody = 'active'): AccountProofKeysV1 {
  const { encryption } = credentials;
  if (!encryption || readAccountE2eeCustody(credentials) !== custody) return {};
  switch (encryption.type) {
    case 'rotatedContent': return { contentRoot: encryption.contentRoot };
    case 'dataKey': return { contentKey: encryption.machineKey };
    case 'legacy': return encryption.recoveryLocator
      ? { contentRoot: deriveAccountContentRootV2(encryption.secret) }
      : { contentKey: resolveAccountContentSecretKey(encryption) };
  }
}
