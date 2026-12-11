import { AccountEncryptionMigrateProjectTrustDirectiveSchema, type AccountEncryptionMigrateProjectTrustDirective } from '@happier-dev/protocol/account/encryptionMigrate';
import { sealAccountScopedBlobCiphertext, type AccountScopedCryptoMaterial, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, ProjectTrustValueV1Schema, ProjectWorkflowTrustValueV1Schema,
  assertProjectTrustValueBindingV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import type { OpenedProjectTrustInventoryRow } from '@/sync/api/account/apiProjectTrust';

export type AccountEncryptionProjectTrustMigrationCandidate = OpenedProjectTrustInventoryRow;

export function buildAccountEncryptionProjectTrustDirective(params: Readonly<{
  candidates: readonly AccountEncryptionProjectTrustMigrationCandidate[];
  target: Readonly<{ mode: 'plain' }> | Readonly<{ mode: 'e2ee'; material: AccountScopedCryptoMaterial; writePolicy: AdmittedAccountWritePolicy; randomBytes(length: number): Uint8Array }>;
}>): AccountEncryptionMigrateProjectTrustDirective | undefined {
  if (params.candidates.length === 0) return undefined;
  const target = params.target;
  return AccountEncryptionMigrateProjectTrustDirectiveSchema.parse({ items: params.candidates.map(row => {
    const schema = 'purpose' in row ? ProjectWorkflowTrustValueV1Schema : ProjectTrustValueV1Schema;
    const value = assertProjectTrustValueBindingV1(schema.parse(row.value), row.project);
    return { project: row.project, expectedRevision: row.revision, ...('purpose' in row ? { purpose: row.purpose } : {}),
      content: target.mode === 'plain' ? { t: 'plain', v: value } : {
      t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: target.writePolicy, kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, material: target.material, payload: value, randomBytes: target.randomBytes }),
    } };
  }) });
}
