import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { kvGet, kvMutate, type KvItem } from '@/sync/api/account/apiKv';
import { encodeAccountStoredJsonContent } from '@/sync/encryption/accountStoredJsonContent';
import { AccountKvCipherError, AccountKvReadUnavailableError, openAccountKvJsonRow } from '@happier-dev/protocol/crypto/accountKvCipher';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createUiAccountKvCipher } from '@/sync/encryption/accountKvCipher';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { isRawAccountStorageEncryption, resolveAccountStorageContext, type AccountStorageContext } from '@/sync/encryption/accountStorageContext';
import type { ServerFetch } from '@/sync/http/client';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { readServerUnreachableFetchCode, RetryableServerResponseError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';

export type AccountKvJsonSnapshot = Readonly<{ value: unknown | null; version: number; tombstone?: true }>;
export type AccountKvJsonCompareAndSetResult = Readonly<{ success: true; version: number }>
    | (AccountKvJsonSnapshot & Readonly<{ success: false }>);
export type AccountKvJsonTransport = Readonly<{
    read: () => Promise<AccountKvJsonSnapshot>;
    compareAndSet: (value: unknown, version: number) => Promise<AccountKvJsonCompareAndSetResult>;
}>;

export class AccountKvScopeRetiredError extends Error {
    readonly code = 'account_kv_scope_retired';
    constructor() {
        super('The captured Account KV scope retired');
        this.name = 'AccountKvScopeRetiredError';
    }
}

/** Opens a raw JSON row in its captured Account scope. */
export async function openUiAccountKvJsonRow(params: Readonly<{
    credentials: AuthCredentials;
    context: AccountStorageContext;
    row: Readonly<{ value: string | null; version: number }>;
    requireCurrent: () => void;
    cipher?: ReturnType<typeof createUiAccountKvCipherForStorageContext>;
}>): Promise<AccountKvJsonSnapshot> {
    const cipher = params.cipher ?? createUiAccountKvCipherForStorageContext(params.credentials, params.context);
    return await openAccountKvJsonRow({
        row: params.row,
        cipher,
        requireCurrent: params.requireCurrent,
    });
}

export function createUiAccountKvCipherForStorageContext(
    credentials: AuthCredentials,
    context: AccountStorageContext,
) {
    if (context.mode === 'plain') return createUiAccountKvCipher('plain', null);
    const material = context.rotatedAccountMaterial ?? resolveAccountScopedCryptoMaterialFromCredentials(credentials, true);
    const writePolicy = admitAccountWritePolicy({ mode: context.mode, accountScopedWriteV2At: context.accountScopedWriteV2At ?? null });
    return createUiAccountKvCipher('e2ee', material, { writePolicy, readPredecessorHistory: context.readPredecessorHistory });
}

export async function sealUiAccountKvJsonValue(credentials: AuthCredentials, context: AccountStorageContext, value: unknown) {
    const writePolicy = admitAccountWritePolicy({ mode: context.mode, accountScopedWriteV2At: context.accountScopedWriteV2At ?? null });
    if (writePolicy.writeRule === 'current') {
        const cipher = createUiAccountKvCipherForStorageContext(credentials, context);
        return await cipher.seal(value);
    }
    if (context.rotatedAccountMaterial) {
        throw new AccountKvCipherError('account_stored_json_encryption_material_unavailable');
    }
    return await encodeAccountStoredJsonContent({
        mode: context.mode, value,
        encryption: isRawAccountStorageEncryption(context.encryption) ? context.encryption : null,
    });
}

/** Domain owners supply record parsing and reconciliation; this owner handles only opaque JSON/CAS. */
export function createAccountKvJsonTransport(params: Readonly<{
    credentials: AuthCredentials;
    key: string;
    request: ServerFetch;
    readTransport?: CapturedServerReadTransport;
    shouldContinue: () => boolean;
    encryption?: AccountStorageContext['encryption'];
    /** Share the containing read's identity; CAS always acquires fresh authority. */
    readIdentity?: () => Promise<AccountEncryptionIdentity>;
}>): AccountKvJsonTransport {
    const checkCurrent = () => {
        if (!params.shouldContinue()) throw new AccountKvScopeRetiredError();
    };
    const whileCurrent = async <T,>(operation: () => Promise<T>): Promise<T> => {
        checkCurrent();
        try { return await operation(); }
        finally { checkCurrent(); }
    };
    const request: ServerFetch = (path, init, options) => whileCurrent(() => params.request(path, init, options));
    const requestOptions = { request, retry: 'none' as const };
    const decode = (row: Pick<KvItem, 'key' | 'version'> & Readonly<{ value: string | null }>, context: AccountStorageContext) =>
        openUiAccountKvJsonRow({ credentials: params.credentials, row, context, requireCurrent: checkCurrent });
    return {
        async read() {
            checkCurrent();
            const context = await whileCurrent(() => resolveAccountStorageContext(params.credentials, { request: params.request,
                readTransport: params.readTransport, usage: 'identity',
                acceptsRotatedContentRoot: true,
                ...(params.readIdentity ? { readIdentity: params.readIdentity } : {}),
                ...(params.encryption !== undefined ? { encryption: params.encryption } : {}) }));
            checkCurrent();
            const item = await whileCurrent(() => kvGet(params.credentials, params.key, {
                ...requestOptions, request: params.request,
            })).catch((error: unknown) => {
                if ((error instanceof RetryableServerResponseError && error.status >= 500 && error.status < 600)
                    || readServerUnreachableFetchCode(error)) {
                    throw new AccountKvReadUnavailableError();
                }
                throw error;
            });
            checkCurrent();
            if (!item) return { value: null, version: -1 };
            return await decode(item, context);
        },
        async compareAndSet(value, version) {
            checkCurrent();
            const context = await whileCurrent(() => resolveAccountStorageContext(params.credentials, { ...requestOptions, usage: 'fresh-authority',
                acceptsRotatedContentRoot: true,
                ...(params.encryption !== undefined ? { encryption: params.encryption } : {}) }));
            checkCurrent();
            const encoded = await whileCurrent(() => sealUiAccountKvJsonValue(params.credentials, context, value));
            checkCurrent();
            // Currentness was checked immediately before issuance. Preserve an
            // acknowledged write's receipt even if its captured scope then retires.
            const result = await kvMutate(params.credentials, [{ key: params.key, value: encoded, version }], {
                ...requestOptions, request: params.request,
            });
            if (result.success) {
                const stored = result.results.find(item => item.key === params.key);
                if (!stored) throw new Error('KV mutation omitted its result');
                return { success: true, version: stored.version };
            }
            checkCurrent();
            const conflict = result.errors.find(item => item.key === params.key);
            if (!conflict) throw new Error('KV mutation omitted its conflict');
            return { success: false, ...await decode(conflict, context) };
        },
    };
}
