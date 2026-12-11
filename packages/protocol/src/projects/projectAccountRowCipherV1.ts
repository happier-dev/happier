import { createAccountScopedBlobHistoryReader, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext,
    type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy, type ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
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

export type ProjectAccountRowReaderV1 = Readonly<{
    open(key: ProjectAccountRowKeyV1, input: ProjectAccountRowContentV1): ProjectAccountRowPayloadV1;
    openStoredRows?(rows: readonly Readonly<{ key: ProjectAccountRowKeyV1; content: ProjectAccountRowContentV1 }>[]): Promise<readonly ProjectAccountRowPayloadV1[]>;
}>;

export type ProjectAccountRowCipherV1 = ProjectAccountRowReaderV1 & Readonly<{
    seal(input: ProjectAccountRowPayloadV1): ProjectAccountRowContentV1;
}>;

type ProjectAccountRowReadOptions = Readonly<{
    mode: 'plain' | 'e2ee';
    material?: AccountScopedContentCryptoMaterial | null;
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
}>;

/** UI and CLI open the same bound payload under the persisted Account mode. */
export function createProjectAccountRowReaderV1(options: ProjectAccountRowReadOptions): ProjectAccountRowReaderV1 {
    const { mode, material, readPredecessorHistory } = options;
    if (mode === 'e2ee' && !material) {
        throw Object.assign(new Error('Project Account row encryption material is unavailable'),
            { code: 'project_account_encryption_material_unavailable' });
    }
    return {
        open(key, input) {
            const content = assertAdmittedProjectAccountRowContentForModeV1(input, mode);
            if (content.t === 'plain') return assertAdmittedProjectAccountRowPayloadBindingV1(key, content.v);
            if (!material) throw new Error('Project Account row encryption material is unavailable');
            const opened = openAccountScopedBlobCiphertext({
                kind: PROJECT_ACCOUNT_ROW_BLOB_KIND_V1, material, ciphertext: content.c,
            });
            return assertProjectAccountRowPayloadBindingV1(key, opened?.value);
        },
        ...(readPredecessorHistory && material ? {
            async openStoredRows(rows: readonly Readonly<{ key: ProjectAccountRowKeyV1; content: ProjectAccountRowContentV1 }>[]) {
                const history = createAccountScopedBlobHistoryReader(readPredecessorHistory);
                try {
                    return await Promise.all(rows.map(async ({ key, content: input }) => {
                        const content = assertAdmittedProjectAccountRowContentForModeV1(input, mode);
                        if (content.t === 'plain') return assertAdmittedProjectAccountRowPayloadBindingV1(key, content.v);
                        const opened = await history.open({ kind: PROJECT_ACCOUNT_ROW_BLOB_KIND_V1, material, ciphertext: content.c });
                        return assertProjectAccountRowPayloadBindingV1(key, opened?.value);
                    }));
                } finally {
                    history.dispose();
                }
            },
        } : {}),
    };
}

export function createProjectAccountRowCipherV1(options: ProjectAccountRowReadOptions & (
    | Readonly<{ mode: 'plain'; writePolicy?: AdmittedAccountWritePolicy; randomBytes?: (length: number) => Uint8Array }>
    | Readonly<{ writePolicy: AdmittedAccountWritePolicy; randomBytes(length: number): Uint8Array }>
)): ProjectAccountRowCipherV1 {
    return {
        ...createProjectAccountRowReaderV1(options),
        seal(input: ProjectAccountRowPayloadV1): ProjectAccountRowContentV1 {
            const payload = ProjectAccountRowPayloadV1Schema.parse(input);
            if (options.mode === 'plain') {
                // An E2EE-to-plain Account transition must not publish the native checkout root.
                if ('nativeUsageRootPath' in payload.value) delete payload.value.nativeUsageRootPath;
                return { t: 'plain', v: payload };
            }
            if (!options.material || !options.writePolicy || !options.randomBytes) throw new Error('Project Account row encryption material is unavailable');
            return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: options.writePolicy,
                kind: PROJECT_ACCOUNT_ROW_BLOB_KIND_V1, material: options.material, payload, randomBytes: options.randomBytes,
            }) };
        },
    };
}
