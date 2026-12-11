import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import { resolveAccountScopedStorageContext, type AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { AccountStorageCurrentnessUnavailableError } from '@/sync/encryption/accountStorageReadFailure';
import type { ServerFetch } from '@/sync/http/client';
import { shouldRetryError } from '@/sync/runtime/connectivity/transientConnectivityErrors';

export type AccountPetReadOptions = Readonly<{ request?: ServerFetch; serverId?: string; serverUrl?: string; signal?: AbortSignal }>;

export type AccountPetReadAdmission =
    | Readonly<{ status: 'ready'; account: AccountScopedStorageContext }>
    | Readonly<{
        status: 'unavailable';
        reason: 'custom_pet_sync_unavailable';
    }>;

const UNAVAILABLE: AccountPetReadAdmission = Object.freeze({
    status: 'unavailable',
    reason: 'custom_pet_sync_unavailable',
});

/**
 * The Account library's one mode/material decision for UI readers and writers.
 * Plain Accounts read plaintext entries; E2EE Accounts open sealed entries with
 * material proved against the current Account content key. Missing or mismatched
 * material is unavailable, never a Plain fallback.
 */
export async function resolveAccountPetReadAdmission(
    credentials: AuthCredentials | null | undefined,
    options: AccountPetReadOptions & Readonly<{ usage?: AccountEncryptionReadUsage }> = {},
): Promise<AccountPetReadAdmission> {
    if (!credentials) return UNAVAILABLE;

    try {
        // Reads borrow the admitted identity; the Home admits each request against persisted mode.
        // Writes pass `fresh-authority` because they seal under the observed mode.
        const account = await resolveAccountScopedStorageContext(credentials, {
            ...options,
            allowPredecessorHome: true,
            usage: options.usage ?? 'identity',
        });
        return { status: 'ready', account };
    } catch (error) {
        options.signal?.throwIfAborted();
        if (error instanceof AccountStorageCurrentnessUnavailableError) {
            if (error.reason === 'unreachable' && shouldRetryError(error.cause)) throw error.cause ?? error;
            return UNAVAILABLE;
        }
        if (shouldRetryError(error)) throw error;
        return UNAVAILABLE;
    }
}
