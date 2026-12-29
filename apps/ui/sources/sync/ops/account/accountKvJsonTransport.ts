import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { kvGet, kvMutate, type KvItem } from '@/sync/api/account/apiKv';
import { encodeAccountStoredJsonContent } from '@/sync/encryption/accountStoredJsonContent';
import { AccountKvCipherError, AccountKvReadUnavailableError, openAccountKvJsonRow } from '@happier-dev/protocol/crypto/accountKvCipher';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createUiAccountKvCipher } from '@/sync/encryption/accountKvCipher';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { isRawAccountStorageEncryption, resolveAccountStorageContext, type AccountStorageContext } from '@/sync/encryption/accountStorageContext';
import { readAccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import type { ServerFetch } from '@/sync/http/client';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { readServerUnreachableFetchCode, RetryableServerResponseError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { HappyError } from '@/utils/errors/errors';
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

type AccountKvJsonReadOptions = Readonly<{
    request: ServerFetch;
    readTransport?: CapturedServerReadTransport;
    encryption?: AccountStorageContext['encryption'];
    readIdentity?: () => Promise<AccountEncryptionIdentity>;
}>;

/** Key and prefix reads use the same Account KV codec and content root. */
export function resolveUiAccountKvJsonReadContext(credentials: AuthCredentials, options: AccountKvJsonReadOptions) {
    return resolveAccountStorageContext(credentials, {
        ...options,
        usage: 'identity',
        acceptsRotatedContentRoot: true,
    });
}

/** Domain owners supply record parsing and reconciliation; this owner handles only opaque JSON/CAS. */
export function createAccountKvJsonTransport(params: AccountKvJsonReadOptions & Readonly<{
    credentials: AuthCredentials;
    key: string;
    shouldContinue: () => boolean;
}>): AccountKvJsonTransport {
    const checkCurrent = () => {
        if (!params.shouldContinue()) throw new AccountKvScopeRetiredError();
    };
    const whileCurrent = async <T,>(operation: () => Promise<T>): Promise<T> => {
        checkCurrent();
        try { return await operation(); }
        finally { checkCurrent(); }
    };
    const requestOptions = { request: params.request, retry: 'none' as const };
    const decode = (row: Pick<KvItem, 'key' | 'version'> & Readonly<{ value: string | null }>, context: AccountStorageContext) =>
        openUiAccountKvJsonRow({ credentials: params.credentials, row, context, requireCurrent: checkCurrent });
    return {
        async read() {
            checkCurrent();
            const context = await whileCurrent(() => resolveUiAccountKvJsonReadContext(params.credentials, params));
            checkCurrent();
            const item = await whileCurrent(() => kvGet(params.credentials, params.key, requestOptions)).catch((error: unknown) => {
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
            const resolveContext = (usage: 'identity' | 'fresh-authority') => whileCurrent(() => resolveAccountStorageContext(params.credentials, {
                request: params.request, readTransport: params.readTransport, usage, acceptsRotatedContentRoot: true,
                ...(params.encryption !== undefined ? { encryption: params.encryption } : {}) }));
            // A held encrypted identity seals without asking again: once the mode or key changed, the Home refuses the row.
            // Readable content cannot be taken back, so without that held identity the Home is asked before it leaves.
            const held = readAccountEncryptionObservationBinding(params.request, params.credentials)?.peek();
            const borrowed = held?.mode === 'e2ee' ? await resolveContext('identity') : null;
            // The held identity can go away before it is used; an older answer must not turn this write readable.
            const sealsHeld = borrowed?.mode === 'e2ee';
            const context = sealsHeld ? borrowed : await resolveContext('fresh-authority');
            const send = async (admitted: AccountStorageContext) => {
                checkCurrent();
                const encoded = await whileCurrent(() => sealUiAccountKvJsonValue(params.credentials, admitted, value));
                checkCurrent();
                // Currentness was checked immediately before issuance. Preserve an
                // acknowledged write's receipt even if its captured scope then retires.
                return await kvMutate(params.credentials, [{ key: params.key, value: encoded, version }], requestOptions);
            };
            const result = await send(context).catch(async (error: unknown) => {
                // The held identity can miss the Account's change of write form. The Home stored nothing: ask it once and seal again.
                if (!sealsHeld || !(error instanceof HappyError) || error.code !== 'account_scoped_write_policy_changed') throw error;
                return await send(await resolveContext('fresh-authority'));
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
