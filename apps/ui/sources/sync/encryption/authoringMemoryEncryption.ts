import { assertAuthoringMemoryValueForKeyV1, assertStoredAuthoringMemoryValueForKeyV1, AuthoringMemoryPrivatePayloadV1Schema, StoredAuthoringMemoryPrivatePayloadV1Schema, assertAuthoringMemoryContentForModeV1, AUTHORING_MEMORY_ACCOUNT_SCOPED_BLOB_KIND_V1, type AuthoringMemoryContentV1, type AuthoringMemoryValueV1 } from '@happier-dev/protocol/account/authoringMemory';
import { openAccountScopedBlobCiphertextWithHistory, sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial,
    type AdmittedAccountWritePolicy, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { z } from 'zod/mini';

const AuthoringMemoryRowKeySchema = z.object({ key: z.string() });

export type AuthoringMemoryCipher = Readonly<{
    seal(key: string, value: AuthoringMemoryValueV1): AuthoringMemoryContentV1;
    open(key: string, content: AuthoringMemoryContentV1): Promise<AuthoringMemoryValueV1>;
}>;

export class AuthoringMemoryUnavailableError extends Error {
    readonly code = 'authoring_memory_unavailable';
    constructor(message: string) { super(message); this.name = 'AuthoringMemoryUnavailableError'; }
}

/** The row opened for this Account, but its value is none this App knows. Only that row is unusable. */
export class AuthoringMemoryValueUnknownError extends Error {
    readonly code = 'authoring_memory_value_unknown';
    constructor(options?: ErrorOptions) { super('Account authoring memory value is not known here', options); this.name = 'AuthoringMemoryValueUnknownError'; }
}

type AuthoringMemoryOpeningMaterial = Readonly<{
    mode: 'plain' | 'e2ee';
    material: AccountScopedContentCryptoMaterial | null;
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
}>;

export async function openAuthoringMemoryContent(
    options: AuthoringMemoryOpeningMaterial, key: string, envelope: AuthoringMemoryContentV1,
): Promise<AuthoringMemoryValueV1> {
    const content = assertAuthoringMemoryContentForModeV1(envelope, options.mode);
    if (content.t === 'plain') {
        try { return assertStoredAuthoringMemoryValueForKeyV1(key, content.v); }
        catch (cause) { throw new AuthoringMemoryValueUnknownError({ cause }); }
    }
    if (!options.material) throw new AuthoringMemoryUnavailableError('Account authoring memory encryption material is unavailable');
    const opened = await openAccountScopedBlobCiphertextWithHistory({
        kind: AUTHORING_MEMORY_ACCOUNT_SCOPED_BLOB_KIND_V1,
        material: options.material, ciphertext: content.c, readPredecessorHistory: options.readPredecessorHistory,
    });
    const parsed = StoredAuthoringMemoryPrivatePayloadV1Schema.safeParse(opened?.value);
    if (!parsed.success && AuthoringMemoryRowKeySchema.safeParse(opened?.value).data?.key === key) throw new AuthoringMemoryValueUnknownError();
    if (!parsed.success || parsed.data.key !== key) {
        throw new AuthoringMemoryUnavailableError('Account authoring memory row cannot be opened');
    }
    return parsed.data.value;
}

/** The Account's persisted mode and write policy come from its admitted storage context. */
export function createAuthoringMemoryCipher(options: AuthoringMemoryOpeningMaterial & Readonly<{
    writePolicy: AdmittedAccountWritePolicy;
    randomBytes(length: number): Uint8Array;
}>): AuthoringMemoryCipher {
    return {
        seal: (key, value) => {
            if (options.mode === 'plain') return { t: 'plain', v: assertAuthoringMemoryValueForKeyV1(key, value) };
            if (!options.material) throw new AuthoringMemoryUnavailableError('Account authoring memory encryption material is unavailable');
            return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: options.writePolicy,
                kind: AUTHORING_MEMORY_ACCOUNT_SCOPED_BLOB_KIND_V1,
                material: options.material,
                payload: AuthoringMemoryPrivatePayloadV1Schema.parse({ key, value }),
                randomBytes: options.randomBytes,
            }) };
        },
        open: (key, content) => openAuthoringMemoryContent(options, key, content),
    };
}
