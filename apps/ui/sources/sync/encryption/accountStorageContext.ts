import { readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { fetchAccountEncryptionIdentity, fetchAccountEncryptionMode, type AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import { readHttpConditionalTransportScope } from '@/sync/api/httpConditionalCache';
import { resolveAccountScopedCryptoMaterialFromCredentials, resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerFetch } from '@/sync/http/client';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { getAppliedActiveServerId } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import { admitAccountWritePolicy, type AccountScopedContentCryptoMaterial, type AccountScopedCryptoMaterial,
    type AccountScopedWritePolicy, type AdmittedAccountWritePolicy, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';

import type { Encryption } from './encryption';
import { resolveScopedAccountEncryption } from './scopedAccountEncryption';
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
    accountScopedMaterial?: AccountScopedContentCryptoMaterial;
}> & AccountScopedWritePolicy & Readonly<{ readPredecessorHistory?: ReadAccountScopedPredecessorHistory }>;

type AccountStorageReadOptions = Readonly<{
    encryption?: AccountStorageContext['encryption'];
    request?: ServerFetch;
    readTransport?: CapturedServerReadTransport;
    serverId?: string | null;
    serverUrl?: string;
    signal?: AbortSignal;
}>;

type AccountStorageResolutionOptions = AccountStorageReadOptions & Readonly<{
    /** Required: identity borrows the admitted observation; fresh-authority is an HTTP authority point. */
    usage: AccountEncryptionReadUsage;
    /** A containing finite read may supply its canonical Account identity. Writes still admit fresh authority. */
    readIdentity?: () => Promise<AccountEncryptionIdentity>;
}>;

export type AccountScopedStorageContext = Readonly<{ writePolicy: AdmittedAccountWritePolicy }> & (
    | Readonly<{ mode: 'plain'; material: null; readPredecessorHistory?: undefined }>
    | (Readonly<{ mode: 'e2ee'; material: AccountScopedContentCryptoMaterial }>
        & Pick<AccountStorageContext, 'readPredecessorHistory'>)
);

/** Ordinary Account blob codecs borrow the authenticated current material and Home's exact write rule. */
export async function resolveAccountScopedStorageContext(
    credentials: AuthCredentials,
    options: AccountStorageResolutionOptions & Readonly<{ allowPredecessorHome?: true }>,
): Promise<AccountScopedStorageContext> {
    let context: AccountStorageContext;
    try {
        context = await resolveAccountStorageContext(credentials, {
            ...options, acceptsRotatedContentRoot: true, includeAccountScopedMaterial: true,
        });
    } catch (error) {
        if (!options.allowPredecessorHome || classifyAccountStorageReadFailure(error, options.signal) !== 'unsupported') throw error;
        // Predecessor Homes can serve the released modes but did not expose a write-format stamp.
        const { mode } = await fetchAccountEncryptionMode(credentials, { ...options, usage: 'fresh-authority' });
        const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
        if (mode === 'plain') return { mode, material: null, writePolicy };
        try {
            const material = resolveAccountScopedCryptoMaterialFromCredentials(credentials);
            if ((material.type === 'dataKey' && material.predecessorReadOnly) || readAccountE2eeCustody(credentials) !== 'active') {
                throw new Error('Predecessor Account encryption material is unavailable');
            }
            return { mode, material, writePolicy };
        } catch (error) {
            throw new AccountStorageCurrentnessUnavailableError(error, 'encryption-material-unavailable');
        }
    }
    const writePolicy = admitAccountWritePolicy({ mode: context.mode, accountScopedWriteV2At: context.accountScopedWriteV2At ?? null });
    if (context.mode === 'plain') return { mode: 'plain', material: null, writePolicy };
    const material = context.rotatedAccountMaterial ?? context.accountScopedMaterial;
    if (!material) throw new AccountStorageCurrentnessUnavailableError(undefined, 'encryption-material-unavailable');
    return { mode: 'e2ee', material, writePolicy, readPredecessorHistory: context.readPredecessorHistory };
}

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
 * `usage: 'fresh-authority'`; an Account KV write (`accountKvJsonTransport.ts`) seals with a held
 * E2EE identity, because the Home refuses a retired one.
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
    options: AccountStorageResolutionOptions & Readonly<{
        /** The caller's codec supports current Account content roots without predecessor custody. */
        acceptsRotatedContentRoot?: true;
        includeAccountScopedMaterial?: true;
    }>,
): Promise<AccountStorageContext> {
    const sync = options.encryption === undefined ? getSyncSingleton() : null;
    const mountedEncryption = sync ? sync.encryption : options.encryption;
    const mountedCredentials = sync && mountedEncryption ? sync.getCredentials() : null;
    const mountedServerId = sync ? getAppliedActiveServerId() : undefined;
    try {
        const currentness = await fetchAccountEncryptionIdentity(credentials, {
            request: options.request,
            readTransport: options.readTransport,
            signal: options.signal,
            readIdentity: options.readIdentity,
            usage: options.usage,
        });
        if (currentness.mode === 'plain') return { mode: 'plain', encryption: null };
        const transportScope = readHttpConditionalTransportScope(options.readTransport);
        const serverId = options.serverId ?? transportScope?.serverId ?? options.readTransport?.serverId;
        const serverUrl = options.serverUrl ?? transportScope?.endpointUrl;
        const cacheServerId = serverId ?? mountedServerId;
        const writePolicy = currentness.accountScopedWriteV2At === undefined
            ? {} : { accountScopedWriteV2At: currentness.accountScopedWriteV2At };
        const rotatedFingerprint = currentness.rotatedContentKeyFingerprint;
        const matchesMountedScope = !sync || Boolean((!serverId || (mountedServerId
            && areServerProfileIdentifiersEquivalent(serverId, mountedServerId))) && mountedCredentials
            && resolveAuthCredentialsScopeKey(mountedCredentials) === resolveAuthCredentialsScopeKey(credentials));
        let encryption = matchesMountedScope ? mountedEncryption : null;
        if (options.includeAccountScopedMaterial && !rotatedFingerprint) {
            // Typed Account blobs verify their own credential material against this exact Home's currentness.
            const material = requireAccountStorageMaterial(credentials, currentness, cacheServerId ?? undefined, true);
            return { mode: 'e2ee', encryption: encryption ?? null, ...writePolicy, accountScopedMaterial: material };
        }
        if (options.encryption === undefined && serverId && serverUrl
            && (!encryption || (options.includeAccountScopedMaterial && rotatedFingerprint))) {
            encryption = await resolveScopedAccountEncryption({ serverId, serverUrl,
                credentials, observedIdentity: currentness });
        }
        if (!encryption) {
            throw !matchesMountedScope && mountedEncryption
                ? new AccountStorageCurrentnessUnavailableError(new Error('The mounted Account cipher belongs to another credential scope'), 'scope-retired')
                : new AccountStorageCurrentnessUnavailableError(new Error('Account content-key material is unavailable'), 'encryption-material-unavailable');
        }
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
        const material = requireAccountStorageMaterial(credentials, currentness, cacheServerId ?? undefined, options.includeAccountScopedMaterial);
        return { mode: 'e2ee', encryption, ...writePolicy,
            ...(options.includeAccountScopedMaterial ? { accountScopedMaterial: material } : {}) };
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

function requireAccountStorageMaterial(credentials: AuthCredentials, accountCurrentness: AccountEncryptionIdentity, serverId?: string, includeContentRoot?: true) {
    const snapshot = resolveCurrentAccountScopedCryptoMaterialSnapshot({ credentials, accountCurrentness, serverId, includeContentRoot });
    if (!snapshot) {
        throw new AccountStorageCurrentnessUnavailableError(
            new Error('Account encryption material does not match current Account state'), 'encryption-material-unavailable',
        );
    }
    return snapshot.material;
}

/** The shared classifier decides; a stored-content or unnamed failure is no currentness refusal and stays retryable. */
function toAccountStorageCurrentnessError(error: unknown): AccountStorageCurrentnessUnavailableError {
    if (error instanceof AccountStorageCurrentnessUnavailableError) return error;
    const classified = classifyAccountStorageReadFailure(error);
    const reason = classified === 'cancelled' || classified === 'account-mode-mismatch' || classified === 'invalid-stored-content' || classified === 'failed'
        ? 'unreachable' : classified;
    return new AccountStorageCurrentnessUnavailableError(error, reason);
}
