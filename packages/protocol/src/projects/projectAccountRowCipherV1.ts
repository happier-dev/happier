import { AccountScopedContentRootRequiredError, createAccountScopedBlobHistoryReader, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext,
    type AccountScopedOpenResult,
    type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy, type ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
import {
    PROJECT_ACCOUNT_ROW_BLOB_KIND_V1,
    ProjectAccountRowPayloadV1Schema,
    StoredProjectAccountRowPayloadV1Schema,
    assertAdmittedProjectAccountRowContentForModeV1,
    assertAdmittedProjectAccountRowPayloadBindingV1,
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

const rowOpenMessages = {
    project_account_row_content_invalid: 'Project Account row mode mismatch',
    project_account_row_ciphertext_unreadable: 'Project Account row ciphertext is unreadable',
    project_account_row_history_unavailable: 'Project Account row recovery history is unavailable',
    project_account_row_payload_invalid: 'Project Account row payload is invalid',
    project_account_row_binding_invalid: 'Project Account row identity mismatch',
} as const;

export class ProjectAccountRowOpenErrorV1 extends Error {
    constructor(readonly code: keyof typeof rowOpenMessages, readonly rowKind: ProjectAccountRowKeyV1['kind']) {
        super(rowOpenMessages[code]);
    }
}

function admitRowContent(key: ProjectAccountRowKeyV1, content: ProjectAccountRowContentV1, mode: ProjectAccountRowReadOptions['mode']): ProjectAccountRowContentV1 {
    try {
        return assertAdmittedProjectAccountRowContentForModeV1(content, mode);
    } catch {
        throw new ProjectAccountRowOpenErrorV1('project_account_row_content_invalid', key.kind);
    }
}

function bindRow(key: ProjectAccountRowKeyV1, payload: ProjectAccountRowPayloadV1): ProjectAccountRowPayloadV1 {
    try {
        return assertAdmittedProjectAccountRowPayloadBindingV1(key, payload);
    } catch {
        throw new ProjectAccountRowOpenErrorV1('project_account_row_binding_invalid', key.kind);
    }
}

function bindOpenedRow(key: ProjectAccountRowKeyV1, opened: AccountScopedOpenResult): ProjectAccountRowPayloadV1 {
    if (!opened) throw new ProjectAccountRowOpenErrorV1('project_account_row_ciphertext_unreadable', key.kind);
    const parsed = StoredProjectAccountRowPayloadV1Schema.safeParse(opened.value);
    if (!parsed.success) throw new ProjectAccountRowOpenErrorV1('project_account_row_payload_invalid', key.kind);
    return bindRow(key, parsed.data);
}

/** UI and CLI open the same bound payload under the persisted Account mode. */
export function createProjectAccountRowReaderV1(options: ProjectAccountRowReadOptions): ProjectAccountRowReaderV1 {
    const { mode, material, readPredecessorHistory } = options;
    if (mode === 'e2ee' && !material) {
        throw Object.assign(new Error('Project Account row encryption material is unavailable'),
            { code: 'project_account_encryption_material_unavailable' });
    }
    return {
        open(key, input) {
            const content = admitRowContent(key, input, mode);
            if (content.t === 'plain') return bindRow(key, content.v);
            if (!material) throw new ProjectAccountRowOpenErrorV1('project_account_row_ciphertext_unreadable', key.kind);
            let opened: AccountScopedOpenResult;
            try {
                opened = openAccountScopedBlobCiphertext({ kind: PROJECT_ACCOUNT_ROW_BLOB_KIND_V1, material, ciphertext: content.c });
            } catch {
                throw new ProjectAccountRowOpenErrorV1('project_account_row_ciphertext_unreadable', key.kind);
            }
            return bindOpenedRow(key, opened);
        },
        ...(readPredecessorHistory && material ? {
            async openStoredRows(rows: readonly Readonly<{ key: ProjectAccountRowKeyV1; content: ProjectAccountRowContentV1 }>[]) {
                const history = createAccountScopedBlobHistoryReader(readPredecessorHistory);
                try {
                    return await Promise.all(rows.map(async ({ key, content: input }) => {
                        const content = admitRowContent(key, input, mode);
                        if (content.t === 'plain') return bindRow(key, content.v);
                        let opened: AccountScopedOpenResult;
                        try {
                            opened = await history.open({ kind: PROJECT_ACCOUNT_ROW_BLOB_KIND_V1, material, ciphertext: content.c });
                        } catch (error) {
                            throw new ProjectAccountRowOpenErrorV1(error instanceof AccountScopedContentRootRequiredError
                                ? 'project_account_row_ciphertext_unreadable' : 'project_account_row_history_unavailable', key.kind);
                        }
                        return bindOpenedRow(key, opened);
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
