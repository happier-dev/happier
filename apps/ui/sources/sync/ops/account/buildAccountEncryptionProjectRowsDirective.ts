import { AccountEncryptionMigrateProjectRowsDirectiveSchema, type AccountEncryptionMigrateProjectRowsDirective } from '@happier-dev/protocol/account/encryptionMigrate';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import type { ProjectAccountRowPayloadV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';

export type AccountEncryptionProjectRowMigrationCandidate = Readonly<{
    revision: number;
    payload: ProjectAccountRowPayloadV1;
}>;

export function buildAccountEncryptionProjectRowsDirective(params: Readonly<{
    candidates: readonly AccountEncryptionProjectRowMigrationCandidate[];
    target: Readonly<{ mode: 'plain' }> | Readonly<{ mode: 'e2ee'; material: AccountScopedContentCryptoMaterial; writePolicy: AdmittedAccountWritePolicy; randomBytes(length: number): Uint8Array }>;
}>): AccountEncryptionMigrateProjectRowsDirective | undefined {
    if (params.candidates.length === 0) return undefined;
    const cipher = createProjectAccountRowCipherV1(params.target);
    return AccountEncryptionMigrateProjectRowsDirectiveSchema.parse({ items: params.candidates.map(row => ({
        key: row.payload.key, expectedRevision: row.revision, content: cipher.seal(row.payload),
    })) });
}
