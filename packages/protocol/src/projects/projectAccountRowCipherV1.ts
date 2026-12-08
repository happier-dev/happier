import { openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial } from '../crypto/accountScopedCipher.js';
import {
    PROJECT_ACCOUNT_ROW_BLOB_KIND_V1,
    ProjectAccountRowPayloadV1Schema,
    assertAdmittedProjectAccountRowContentForModeV1,
    assertAdmittedProjectAccountRowPayloadBindingV1,
    assertProjectAccountRowPayloadBindingV1,
    type ProjectAccountRowContentV1,
    type ProjectAccountRowKeyV1,
    type ProjectAccountRowPayloadV1,
} from './projectAccountRowsV1.js';

export type ProjectAccountRowCipherV1 = Readonly<{
    seal(input: ProjectAccountRowPayloadV1): ProjectAccountRowContentV1;
    open(key: ProjectAccountRowKeyV1, input: ProjectAccountRowContentV1): ProjectAccountRowPayloadV1;
}>;

/** UI and CLI open the same bound payload under the persisted Account mode. */
export function createProjectAccountRowCipherV1(options: Readonly<{
    mode: 'plain' | 'e2ee';
    material: AccountScopedContentCryptoMaterial | null;
    randomBytes(length: number): Uint8Array;
}>): ProjectAccountRowCipherV1 {
    if (options.mode === 'e2ee' && !options.material) {
        throw Object.assign(new Error('Project Account row encryption material is unavailable'),
            { code: 'project_account_encryption_material_unavailable' });
    }
    function material(): AccountScopedContentCryptoMaterial {
        if (!options.material) throw new Error('Project Account row encryption material is unavailable');
        return options.material;
    }
    return {
        seal(input: ProjectAccountRowPayloadV1): ProjectAccountRowContentV1 {
            const payload = ProjectAccountRowPayloadV1Schema.parse(input);
            if (options.mode === 'plain') {
                // An E2EE-to-plain Account transition must not publish the native checkout root.
                if ('nativeUsageRootPath' in payload.value) delete payload.value.nativeUsageRootPath;
                return { t: 'plain', v: payload };
            }
            return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writeRule: 'predecessor',
                kind: PROJECT_ACCOUNT_ROW_BLOB_KIND_V1, material: material(), payload, randomBytes: options.randomBytes,
            }) };
        },
        open(key: ProjectAccountRowKeyV1, input: ProjectAccountRowContentV1): ProjectAccountRowPayloadV1 {
            const content = assertAdmittedProjectAccountRowContentForModeV1(input, options.mode);
            if (content.t === 'plain') return assertAdmittedProjectAccountRowPayloadBindingV1(key, content.v);
            const opened = openAccountScopedBlobCiphertext({
                kind: PROJECT_ACCOUNT_ROW_BLOB_KIND_V1, material: material(), ciphertext: content.c,
            });
            return assertProjectAccountRowPayloadBindingV1(key, opened?.value);
        },
    };
}
