import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
    ACCOUNT_RECOVERY_HISTORY_PATH_V1,
    AccountRecoveryHistoryReadResponseV1Schema,
    computeAccountRecoveryHistoryDigestV1,
    verifyAccountRecoveryRotationBindingV1,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import {
    openAccountRecoveryHistoryLegacySecretV1, openAccountRecoveryHistoryV1, type RecoverySelectedResealHistory,
} from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { waitForAccountEncryptionObservation } from '@happier-dev/sync-client';
import { decodeBase64 } from '@/encryption/base64';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { AccountEncryptionMaterialUnavailableError } from './accountEncryptionMaterialUnavailable';
import { DataKeyOpeningCancelledError } from './dataKeyOpenings';

class RecoveryHistoryResponseUnavailableError extends AccountEncryptionMaterialUnavailableError {
    readonly kind = 'network' as const;
}

export function assertRecoveryHistoryResponseAvailable(status: number): void {
    if (status >= 500 || status === 429) {
        throw new RecoveryHistoryResponseUnavailableError('Account recovery history could not be read');
    }
}

export async function isTemporaryRecoveryHistoryReadFailure(error: unknown): Promise<boolean> {
    if (error instanceof RecoveryHistoryResponseUnavailableError) return true;
    const { readHomeTransportFailure } = await import('@/sync/http/client');
    const code = readHomeTransportFailure(error);
    // An unavailable carrier can also mean the captured scope or authorized route is gone.
    return code === 'server_unreachable' || code === 'read_timeout';
}

type RecoveryHistoryOpeners = Readonly<{
    readContent: (currentRoot: Uint8Array, signal?: AbortSignal) => Promise<ReturnType<typeof openAccountRecoveryHistoryV1>>;
    readSecretbox?: (signal: AbortSignal) => Promise<Uint8Array | null>;
    readSelected?: (currentRoot: Uint8Array, signal: AbortSignal) => Promise<RecoverySelectedResealHistory | null>;
}>;

const borrowHistory = Symbol('borrowRecoveryHistory');

export type SessionRecoveryHistoryRead = Readonly<{
    dispose: () => void;
    [borrowHistory]: (owner: ScopedRecoveryHistoryReader, sharedOpening: boolean) => RecoveryHistoryOpeners;
}>;

export type ScopedRecoveryHistoryReader = RecoveryHistoryOpeners & Readonly<{
    bindAccountLifetime?: (signal: AbortSignal) => void;
    beginSessionRead?: () => SessionRecoveryHistoryRead;
}>;

export function borrowRecoveryHistoryReader(
    owner: ScopedRecoveryHistoryReader,
    read: SessionRecoveryHistoryRead | undefined,
    sharedOpening = false,
): RecoveryHistoryOpeners {
    return read?.[borrowHistory](owner, sharedOpening) ?? owner;
}

/** The captured Home supplies the existing fetch authority. Current local custody opens the capsule. */
export function createScopedRecoveryHistoryReader(input: Readonly<{
    transport: CapturedServerReadTransport;
    homeId: string;
    accountId: string;
    recovery?: Readonly<{ locator?: string; secret: string }>;
    signingKeyFingerprint: string;
    rotatedContentKeyFingerprint: string;
    isCurrent: () => boolean;
}>): ScopedRecoveryHistoryReader {
    const readVerifiedCapsule = async (signal?: AbortSignal) => {
        if (!input.isCurrent() || signal?.aborted) return null;
        return await input.transport.read(ACCOUNT_RECOVERY_HISTORY_PATH_V1, {
            method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ homeId: input.homeId, accountId: input.accountId, locator: input.recovery?.locator }),
        }, { retry: 'none' }, async response => {
            if (!input.isCurrent() || signal?.aborted) return null;
            assertRecoveryHistoryResponseAvailable(response.status);
            if (!response.ok) return null;
            const parsed = AccountRecoveryHistoryReadResponseV1Schema.safeParse(await response.json());
            if (!parsed.success) return null;
            const { historyCapsule, ...proof } = parsed.data;
            const locator = decodeBase64(proof.binding.ed25519Pk, 'base64url');
            if (computeAccountEncryptionMigrateKeyFingerprintV1(locator) !== input.signingKeyFingerprint
                || computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(proof.binding.xWingDraft11Pk, 'base64url'))
                    !== input.rotatedContentKeyFingerprint) return null;
            if (!await verifyAccountRecoveryRotationBindingV1(proof, {
                homeId: input.homeId, accountId: input.accountId, ed25519Pk: input.recovery?.locator ?? proof.binding.ed25519Pk,
            }) || !input.isCurrent() || signal?.aborted) return null;
            const capsule = decodeBase64(historyCapsule, 'base64url');
            if (computeAccountRecoveryHistoryDigestV1(capsule) !== proof.binding.historyDigest) return null;
            return { scope: { homeId: input.homeId, accountId: input.accountId, locator }, capsule };
        });
    };
    const recovery = input.recovery;
    const openLegacySecretbox = (admitted: NonNullable<Awaited<ReturnType<typeof readVerifiedCapsule>>>, encoded: string) => {
        const recoverySecret = decodeBase64(encoded, 'base64url');
        try {
            return openAccountRecoveryHistoryLegacySecretV1({ ...admitted, recoverySecret });
        } finally {
            recoverySecret.fill(0);
        }
    };
    const makeOpeners = (readCapsule: typeof readVerifiedCapsule): RecoveryHistoryOpeners => ({
        readContent: async (contentRoot, signal) => {
            const admitted = await readCapsule(signal);
            return admitted ? openAccountRecoveryHistoryV1({ ...admitted, contentRoot }) : null;
        },
        ...(recovery ? {
            readSecretbox: async (signal: AbortSignal) => {
                const admitted = await readCapsule(signal);
                if (!admitted || signal.aborted || !input.isCurrent()) return null;
                return openLegacySecretbox(admitted, recovery.secret);
            },
            readSelected: async (contentRoot, signal) => {
                const admitted = await readCapsule(signal);
                if (!admitted || signal.aborted || !input.isCurrent()) return null;
                const history = openAccountRecoveryHistoryV1({ ...admitted, contentRoot });
                if (!history) return null;
                const legacySecretboxKey = openLegacySecretbox(admitted, recovery.secret);
                return legacySecretboxKey ? { ...history, legacySecretboxKey } : history;
            },
        } : {}),
    });
    let accountSignal: AbortSignal | undefined;
    let pending: ReturnType<typeof readVerifiedCapsule> | undefined;
    // Share only the verified ciphertext. Each opener owns and clears the keys it opens.
    const acquireCapsule = () => pending ??= readVerifiedCapsule(accountSignal).then(capsule => {
        if (!capsule) pending = undefined;
        return capsule;
    }, error => {
        pending = undefined;
        throw error;
    });
    const readCapsule = async (signal?: AbortSignal, acquire = acquireCapsule) => {
        if (!input.isCurrent() || accountSignal?.aborted || signal?.aborted) return null;
        const request = acquire();
        const admitted = await (signal ? waitForAccountEncryptionObservation(request, signal) : request);
        return input.isCurrent() && !accountSignal?.aborted && !signal?.aborted ? admitted : null;
    };
    const owner: ScopedRecoveryHistoryReader = {
        ...makeOpeners(readCapsule),
        bindAccountLifetime(signal) { accountSignal = signal; },
        beginSessionRead() {
            let disposed = false;
            let request: ReturnType<typeof acquireCapsule> | undefined;
            let openers: RecoveryHistoryOpeners | undefined;
            // A finite read shares the outcome across its passes. The next read can acquire again.
            const acquireForRead = () => request ??= acquireCapsule();
            return {
                dispose() { disposed = true; },
                [borrowHistory](reader, sharedOpening) {
                    if (reader !== owner) return reader;
                    // A shared pure DEK opening can outlive the view that first queued it.
                    if (disposed && !sharedOpening) throw new DataKeyOpeningCancelledError();
                    return openers ??= makeOpeners(signal => readCapsule(signal, acquireForRead));
                },
            };
        },
    };
    return owner;
}
