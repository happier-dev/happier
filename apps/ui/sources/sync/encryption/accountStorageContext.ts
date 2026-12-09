import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { fetchAccountEncryptionIdentity, type AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import { resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import type { ServerFetch } from '@/sync/http/client';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import type { AccountScopedContentCryptoMaterial, AccountScopedCryptoMaterial, AccountScopedWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { createAccountKvCipher } from '@happier-dev/protocol/crypto/accountKvCipher';

import type { Encryption } from './encryption';
import {
    AccountStorageCurrentnessUnavailableError,
    classifyAccountStorageReadFailure,
} from './accountStorageReadFailure';

export {
    AccountStorageCurrentnessUnavailableError,
    classifyAccountStorageReadFailure,
    type AccountStorageCurrentnessUnavailableReason,
    type AccountStorageReadFailureReason,
} from './accountStorageReadFailure';

export type RawAccountStorageDecryption = Readonly<{
    decryptRaw: (value: string) => Promise<unknown>;
    borrowAdmittedRotatedContentRoot?: (fingerprint: string) => Promise<Uint8Array | undefined>;
}> & Partial<Pick<Encryption, 'readAdmittedAccountResealHistory'>>;
export type RawAccountStorageEncryption = RawAccountStorageDecryption & Readonly<{
    encryptRaw: (value: unknown) => Promise<string>;
}>;
export type AccountStorageContext = Readonly<{
    mode: 'plain' | 'e2ee';
    encryption: RawAccountStorageDecryption | null;
    rotatedAccountMaterial?: AccountScopedContentCryptoMaterial;
}> & AccountScopedWritePolicy & Pick<Parameters<typeof createAccountKvCipher>[0], 'readPredecessorHistory'>;

type AccountStorageReadOptions = Readonly<{
    encryption?: AccountStorageContext['encryption'];
    request?: ServerFetch;
    readTransport?: CapturedServerReadTransport;
    serverId?: string | null;
    signal?: AbortSignal;
}>;

export function isRawAccountStorageEncryption(
    value: RawAccountStorageDecryption | null,
): value is RawAccountStorageEncryption {
    return value !== null && 'encryptRaw' in value;
}

/**
 * The one cheap still-active check a read-only catalog or row read makes before disclosing what it
 * read to the same Account. It borrows the connection's already-admitted observation (identity
 * usage): socket delivery withdraws or changes that observation, and an unsettled or withdrawn
 * observation, another credential or a retired Account re-admits over the operation's own HTTP
 * read. A mode change committed but not yet delivered takes effect at the next read (the next
 * natural boundary). Sealing, mutation, cleanup-before-write and cursor witnesses keep
 * `usage: 'fresh-authority'`.
 */
export function resolveAccountStorageContextForDisclosure(
    credentials: AuthCredentials,
    options: AccountStorageReadOptions,
): Promise<AccountStorageContext> {
    return resolveAccountStorageContext(credentials, { ...options, usage: 'identity' });
}

/** Capture the cipher before reading identity; effect callers request fresh authority explicitly. */
export async function resolveAccountStorageContext(
    credentials: AuthCredentials,
    options: AccountStorageReadOptions & Readonly<{
        /** Required: identity borrows the admitted observation; fresh-authority is an HTTP authority point. */
        usage: AccountEncryptionReadUsage;
        /** A containing finite read may supply its canonical Account identity. Writes still admit fresh authority. */
        readIdentity?: () => Promise<AccountEncryptionIdentity>;
        /** The caller's codec supports current Account content roots without predecessor custody. */
        acceptsRotatedContentRoot?: true;
    }>,
): Promise<AccountStorageContext> {
    const sync = options.encryption === undefined ? getSyncSingleton() : null;
    const encryption = sync ? sync.encryption : options.encryption;
    const mountedCredentials = sync && encryption ? sync.getCredentials() : null;
    try {
        const currentness = await fetchAccountEncryptionIdentity(credentials, {
            request: options.request,
            readTransport: options.readTransport,
            signal: options.signal,
            readIdentity: options.readIdentity,
            usage: options.usage,
        });
        if (currentness.mode === 'plain') return { mode: 'plain', encryption: null };
        if (!encryption) {
            throw new AccountStorageCurrentnessUnavailableError(
                new Error('Account content-key material is unavailable'), 'encryption-material-unavailable',
            );
        }
        if (sync && (!mountedCredentials
            || resolveAuthCredentialsScopeKey(mountedCredentials) !== resolveAuthCredentialsScopeKey(credentials))) {
            throw new AccountStorageCurrentnessUnavailableError(
                new Error('The mounted Account cipher belongs to another credential scope'), 'scope-retired',
            );
        }
        const cacheServerId = options.serverId ?? options.readTransport?.serverId ?? (sync ? getActiveServerSnapshot().serverId : undefined);
        const writePolicy = currentness.accountScopedWriteV2At === undefined
            ? {} : { accountScopedWriteV2At: currentness.accountScopedWriteV2At };
        const rotatedFingerprint = currentness.rotatedContentKeyFingerprint;
        if (options.acceptsRotatedContentRoot && rotatedFingerprint) {
            const contentRoot = await encryption.borrowAdmittedRotatedContentRoot?.(rotatedFingerprint);
            if (!contentRoot) {
                throw new AccountStorageCurrentnessUnavailableError(
                    new Error('Current Account content root is unavailable'), 'encryption-material-unavailable',
                );
            }
            const predecessor = resolveCurrentAccountScopedCryptoMaterialSnapshot({ credentials, accountCurrentness: currentness,
                serverId: cacheServerId })?.material;
            return { mode: 'e2ee', encryption, ...writePolicy,
                rotatedAccountMaterial: predecessor ? { ...predecessor, contentRoot } : { type: 'contentRoot', contentRoot },
                readPredecessorHistory: async () => await encryption.readAdmittedAccountResealHistory?.(rotatedFingerprint, options.signal) ?? null,
            };
        }
        requireAccountStorageMaterial(credentials, currentness, cacheServerId ?? undefined);
        return { mode: 'e2ee', encryption, ...writePolicy };
    } catch (error) {
        throw toAccountStorageCurrentnessError(error);
    }
}

/** Read-only Account object codecs consume the verified credential material directly. */
export async function resolveAccountStorageOpeningMaterial(
    credentials: AuthCredentials,
    options: Readonly<{ serverId: string; readIdentity: () => Promise<AccountEncryptionIdentity> }>,
): Promise<Readonly<{ mode: 'plain' | 'e2ee'; material: AccountScopedCryptoMaterial | null }>> {
    try {
        const currentness = await options.readIdentity();
        if (currentness.mode === 'plain') return { mode: 'plain', material: null };
        const material = requireAccountStorageMaterial(credentials, currentness, options.serverId);
        return { mode: 'e2ee', material };
    } catch (error) {
        throw toAccountStorageCurrentnessError(error);
    }
}

function requireAccountStorageMaterial(credentials: AuthCredentials, accountCurrentness: AccountEncryptionIdentity, serverId?: string) {
    const snapshot = resolveCurrentAccountScopedCryptoMaterialSnapshot({ credentials, accountCurrentness, serverId });
    if (!snapshot) {
        throw new AccountStorageCurrentnessUnavailableError(
            new Error('Account encryption material does not match current Account state'), 'encryption-material-unavailable',
        );
    }
    return snapshot.material;
}

/** The shared classifier decides; a stored-content reason cannot arise from a currentness read and stays retryable. */
function toAccountStorageCurrentnessError(error: unknown): AccountStorageCurrentnessUnavailableError {
    if (error instanceof AccountStorageCurrentnessUnavailableError) return error;
    const classified = classifyAccountStorageReadFailure(error);
    const reason = classified === 'cancelled' || classified === 'account-mode-mismatch' || classified === 'invalid-stored-content'
        ? 'unreachable' : classified;
    return new AccountStorageCurrentnessUnavailableError(error, reason);
}
