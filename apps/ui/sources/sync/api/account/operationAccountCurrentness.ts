import { HappyError } from '@/utils/errors/errors';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { captureAccountEncryptionCurrentness, fetchOperationAccountEncryptionIdentity } from './apiAccountEncryptionMode';
import { sameAccountEncryptionIdentity, type AccountEncryptionIdentity } from '@happier-dev/sync-client';

/** Retains one admitted Account identity for a finite operation, including across transport handoffs. */
export function createOperationAccountIdentitySource(params: Readonly<{
    credentials: AuthCredentials;
    request: (path: string, init: RequestInit) => Promise<Response>;
    readTransport?: CapturedServerReadTransport;
    signal?: AbortSignal;
    initial?: AccountEncryptionIdentity;
    serverId?: string | null;
    revalidateOnAccountChanges?: boolean;
}>) {
    let currentness = params.initial;
    let expected = params.initial;
    let inFlight: Promise<AccountEncryptionIdentity> | null = null;
    let readWithdrawn = false;
    const withdraw = () => {
        currentness = undefined;
        // Finish a pending read before starting its replacement; concurrent
        // borrowers still share one HTTP read through this finite owner.
        if (inFlight) readWithdrawn = true;
    };
    // Feed hints withdraw the observation. This operation can settle a new
    // exact witness at its effect boundary before using the admitted identity.
    const observation = captureAccountEncryptionCurrentness(
        params.serverId, withdraw, params.revalidateOnAccountChanges ? withdraw : undefined,
    );
    const isCurrent = observation.isCurrent;
    const assertCurrent = () => {
        if (!isCurrent()) throw new HappyError('Account encryption currentness changed', true,
            { code: 'account_encryption_currentness_changed' });
    };
    const read = async (): Promise<AccountEncryptionIdentity> => {
        assertCurrent();
        if (currentness) return currentness;
        if (!inFlight) {
            readWithdrawn = false;
            inFlight = fetchOperationAccountEncryptionIdentity(params.credentials, {
                request: params.request,
                signal: params.signal,
                ...(params.readTransport ? { readTransport: params.readTransport } : {}),
            });
        }
        const pending = inFlight;
        const observed = await pending;
        assertCurrent();
        if (pending !== inFlight) return await read();
        inFlight = null;
        if (readWithdrawn) return await read();
        if (expected && !sameAccountEncryptionIdentity(expected, observed)) {
            observation.dispose();
            assertCurrent();
        }
        expected ??= observed;
        currentness = observed;
        return observed;
    };
    return {
        isCurrent,
        assertCurrent,
        dispose: observation.dispose,
        peek: () => { assertCurrent(); return currentness; },
        ensureCurrent: async () => {
            assertCurrent();
            if (expected && !currentness) await read();
            assertCurrent();
        },
        read,
    };
}
