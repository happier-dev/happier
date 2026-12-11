import { AccountEncryptionMigrateAuthoringMemoryDirectiveSchema, type AccountEncryptionMigrateAuthoringMemoryDirective } from '@happier-dev/protocol/account/encryptionMigrate';
import type { AccountScopedCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { assertAuthoringMemoryValueForKeyV1, type AuthoringMemoryValueV1 } from '@happier-dev/protocol/account/authoringMemory';
import { createAuthoringMemoryCipher } from '@/sync/encryption/authoringMemoryEncryption';

export type AccountEncryptionAuthoringMemoryMigrationCandidate = Readonly<{
  key: string;
  revision: number;
  value: AuthoringMemoryValueV1;
}>;

export function buildAccountEncryptionAuthoringMemoryDirective(params: Readonly<{
  candidates: readonly AccountEncryptionAuthoringMemoryMigrationCandidate[];
  target: Readonly<{ mode: 'plain' }> | Readonly<{
    mode: 'e2ee'; material: AccountScopedCryptoMaterial; writePolicy: AdmittedAccountWritePolicy; randomBytes(length: number): Uint8Array;
  }>;
}>): AccountEncryptionMigrateAuthoringMemoryDirective | undefined {
  if (params.candidates.length === 0) return undefined;
  const cipher = params.target.mode === 'plain' ? null : createAuthoringMemoryCipher(params.target);
  return AccountEncryptionMigrateAuthoringMemoryDirectiveSchema.parse({
    items: params.candidates.map((row) => ({
      key: row.key, expectedRevision: row.revision, content: cipher ? cipher.seal(row.key, row.value) : { t: 'plain', v: assertAuthoringMemoryValueForKeyV1(row.key, row.value) },
    })),
  });
}
