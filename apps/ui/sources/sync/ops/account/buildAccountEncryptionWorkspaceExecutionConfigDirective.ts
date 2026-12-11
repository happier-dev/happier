import { AccountEncryptionMigrateWorkspaceExecutionConfigDirectiveSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { WorkspaceExecutionSettingsV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import { sealWorkspaceExecutionConfigContentV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';

export type AccountEncryptionWorkspaceExecutionConfigMigrationCandidate = Readonly<{
  rowId: string; revision: number; value: WorkspaceExecutionSettingsV1;
}>;

export function buildAccountEncryptionWorkspaceExecutionConfigDirective(params: Readonly<{
  candidates: readonly AccountEncryptionWorkspaceExecutionConfigMigrationCandidate[];
  target: Readonly<{ mode: 'plain' }> | Readonly<{
    mode: 'e2ee'; material: AccountScopedContentCryptoMaterial; writePolicy: AdmittedAccountWritePolicy; randomBytes(length: number): Uint8Array;
  }>;
}>) {
  if (params.candidates.length === 0) return undefined;
  return AccountEncryptionMigrateWorkspaceExecutionConfigDirectiveSchema.parse({
    items: params.candidates.map((row) => ({
      rowId: row.rowId, expectedRevision: row.revision,
      content: sealWorkspaceExecutionConfigContentV1({
        ...(params.target.mode === 'plain' ? { mode: 'plain' as const, material: null } : params.target),
        rowId: row.rowId, value: row.value,
      }),
    })),
  });
}
