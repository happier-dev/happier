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
import { decodeBase64 } from '@/encryption/base64';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';

export type ScopedRecoveryHistoryReader = Readonly<{
    readContent: (currentRoot: Uint8Array, signal?: AbortSignal) => Promise<ReturnType<typeof openAccountRecoveryHistoryV1>>;
    readSecretbox?: (signal: AbortSignal) => Promise<Uint8Array | null>;
    readSelected?: (currentRoot: Uint8Array, signal: AbortSignal) => Promise<RecoverySelectedResealHistory | null>;
}>;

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
            if (!response.ok || !input.isCurrent() || signal?.aborted) return null;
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
    return {
        readContent: async (contentRoot, signal) => {
            const admitted = await readVerifiedCapsule(signal);
            return admitted ? openAccountRecoveryHistoryV1({ ...admitted, contentRoot }) : null;
        },
        ...(recovery ? {
            readSecretbox: async (signal: AbortSignal) => {
                const admitted = await readVerifiedCapsule(signal);
                if (!admitted || signal.aborted || !input.isCurrent()) return null;
                return openLegacySecretbox(admitted, recovery.secret);
            },
            readSelected: async (contentRoot, signal) => {
                const admitted = await readVerifiedCapsule(signal);
                if (!admitted || signal.aborted || !input.isCurrent()) return null;
                const history = openAccountRecoveryHistoryV1({ ...admitted, contentRoot });
                if (!history) return null;
                const legacySecretboxKey = openLegacySecretbox(admitted, recovery.secret);
                return legacySecretboxKey ? { ...history, legacySecretboxKey } : history;
            },
        } : {}),
    };
}
