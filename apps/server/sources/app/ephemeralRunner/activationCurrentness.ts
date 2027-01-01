import { areAccountScopedWritesAllowedForFencedRow } from '@/app/encryption/accountScopedWritePolicy';
import type { RunnerEndpointFactsRecipientV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import { deriveAccountEncryptionCurrentnessFromRow, readAccountResourceRecipientAdmissionsInTx } from '@/app/encryption/accountContentKeyAdmission';
import type { Tx } from '@/storage/inTx';
import { inTx } from '@/storage/inTx';
import {
    acquireAccountSessionOwnerMetadataFenceInTx,
    AccountSessionOwnerMetadataFenceAccountNotFoundError,
} from '@/app/encryption/accountSessionOwnerMetadataFence';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { ActivationRow } from './activationService';
import { closeEphemeralRunnerActivationInTx, PREMATERIALIZED_RUNNER_ACTIVATION_STATES } from './activationLifecycle';

export type RunnerCreatorCurrentness =
    | Readonly<{ status: 'ready'; creatorTokenEpoch: number; endpointFactsRecipient: RunnerEndpointFactsRecipientV1; accountScopedWriteV2At: Date | null }>
    | Readonly<{ status: 'creator_unavailable' }>
    /** `encryption_setup_required` says that the Account has no signed current key yet, so nothing can be sealed to it. */
    | Readonly<{ status: 'recipient_mismatch'; reason?: 'encryption_setup_required' }>;

export const RUNNER_ACTIVATION_CURRENTNESS_SELECT = {
    id: true,
    creatorAccountId: true,
    state: true,
    creatorTokenEpoch: true,
    endpointFactsRecipient: true,
    activationExpiresAt: true,
    closeReason: true,
} as const;

export type RunnerActivationCurrentnessRow = Pick<
    ActivationRow,
    keyof typeof RUNNER_ACTIVATION_CURRENTNESS_SELECT
>;

export function readRunnerActivationInvalidationReason(
    row: RunnerActivationCurrentnessRow,
    current: RunnerCreatorCurrentness,
): 'revoked' | 'expired' | null {
    if (!PREMATERIALIZED_RUNNER_ACTIVATION_STATES.includes(row.state)) return null;
    return current.status !== 'ready' || current.creatorTokenEpoch !== row.creatorTokenEpoch
        || !pluginJsonValuesEqual(row.endpointFactsRecipient, current.endpointFactsRecipient)
        ? 'revoked'
        : row.activationExpiresAt !== null && row.activationExpiresAt.getTime() <= Date.now() ? 'expired' : null;
}

/** Observing a locked waiting attempt acknowledges revocation/expiry under Account admission. */
export async function reconcileRunnerActivationCurrentnessInTx<T extends RunnerActivationCurrentnessRow>(tx: Tx, row: T, current: RunnerCreatorCurrentness): Promise<T> {
    const reason = readRunnerActivationInvalidationReason(row, current);
    if (reason === null) return row;
    await closeEphemeralRunnerActivationInTx(tx, { activationId: row.id, creatorAccountId: row.creatorAccountId, reason });
    return { ...row, state: 'closed', closeReason: reason };
}

/** Reads the Account authority inside the caller’s transaction view. */
export async function readRunnerCreatorCurrentnessInTx(tx: Tx, creatorAccountId: string): Promise<RunnerCreatorCurrentness> {
    const account = await tx.account.findUnique({ where: { id: creatorAccountId },
        select: { id: true, status: true, tokenEpoch: true, encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true, accountScopedWriteV2At: true } });
    if (!account || account.status !== 'active') return { status: 'creator_unavailable' };
    const current = deriveAccountEncryptionCurrentnessFromRow(account);
    if (current.status !== 'ready') return { status: 'recipient_mismatch' };
    if (current.currentness.encryptionMode === 'plain') {
        return { status: 'ready', creatorTokenEpoch: account.tokenEpoch, accountScopedWriteV2At: account.accountScopedWriteV2At, endpointFactsRecipient: { mode: 'plain', creatorAccountId } };
    }
    const admission = (await readAccountResourceRecipientAdmissionsInTx(tx, [creatorAccountId])).get(creatorAccountId);
    if (admission?.status !== 'available') {
        return { status: 'recipient_mismatch',
            ...(admission?.reason === 'encryption_setup_required' ? { reason: admission.reason } : {}) };
    }
    const { signedXWingRecipient, recipientEd25519Pk } = admission.value;
    return { status: 'ready', creatorTokenEpoch: account.tokenEpoch, accountScopedWriteV2At: account.accountScopedWriteV2At, endpointFactsRecipient: {
        mode: 'e2ee', creatorAccountId,
        accountSigningPublicKey: recipientEd25519Pk,
        accountRecipient: { signedXWingRecipient, recipientEd25519Pk },
    } };
}

/** The verifier travels with the runner's signed Machine binding but uses Account content custody. */
export function isRunnerCreatorVerifierCiphertextAllowed(
    current: Extract<RunnerCreatorCurrentness, { status: 'ready' }>,
    ciphertext: string | undefined,
): boolean {
    return ciphertext === undefined || areAccountScopedWritesAllowedForFencedRow({
        encryptionMode: current.endpointFactsRecipient.mode, accountScopedWriteV2At: current.accountScopedWriteV2At,
    }, [{ kind: 'runner_machine_content_key_verifier', ciphertext }]);
}

/** Authenticated creator projection of the existing Account encryption authority. */
export async function readRunnerCreatorRecipient(creatorAccountId: string): Promise<RunnerCreatorCurrentness> {
    return inTx(async (tx) => {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, creatorAccountId, "content");
        return readRunnerCreatorCurrentnessInTx(tx, creatorAccountId);
    }).catch((error: unknown): RunnerCreatorCurrentness => {
        if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return { status: 'creator_unavailable' };
        throw error;
    });
}
