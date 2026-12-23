import { areAccountScopedWritesAllowedForFencedRow } from '@/app/encryption/accountScopedWritePolicy';
import * as privacyKit from 'privacy-kit';
import type { RunnerEndpointFactsRecipientV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import { RunnerEndpointFactsRecipientV1Schema } from '@happier-dev/protocol/ephemeralRunner/activation';
import { deriveAccountEncryptionCurrentnessFromRow, readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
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
    | Readonly<{ status: 'creator_unavailable' | 'recipient_mismatch' }>;

/** Waiting classical activations can finish after V1 enrollment but not after key rotation. */
export function isRunnerActivationRecipientCurrent(
    stored: unknown, current: RunnerEndpointFactsRecipientV1,
): boolean {
    if (pluginJsonValuesEqual(current, stored)) return true;
    if (current.mode !== 'e2ee' || current.accountRecipient?.signedXWingRecipient.binding.v !== 1) return false;
    const previous = RunnerEndpointFactsRecipientV1Schema.safeParse(stored);
    if (!previous.success || previous.data.mode !== 'e2ee' || previous.data.accountRecipient) return false;
    const { accountRecipient: _accountRecipient, ...classical } = current;
    return pluginJsonValuesEqual(classical, previous.data);
}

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
        || !isRunnerActivationRecipientCurrent(row.endpointFactsRecipient, current.endpointFactsRecipient)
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
        select: { id: true, status: true, tokenEpoch: true, encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true, pqRecoveryRotationProofV1: true, accountScopedWriteV2At: true } });
    if (!account || account.status !== 'active') return { status: 'creator_unavailable' };
    const current = deriveAccountEncryptionCurrentnessFromRow(account);
    if (current.status !== 'ready') return { status: 'recipient_mismatch' };
    const facts = current.currentness;
    if (facts.encryptionMode === 'plain') {
        return { status: 'ready', creatorTokenEpoch: account.tokenEpoch, accountScopedWriteV2At: account.accountScopedWriteV2At, endpointFactsRecipient: { mode: 'plain', creatorAccountId } };
    }
    if (!account.publicKey || !facts.contentPublicKey || !facts.contentPublicKeySignature || !facts.contentPublicKeyFingerprint) {
        return { status: 'recipient_mismatch' };
    }
    const currentRecipient = (await readCurrentAccountResourceRecipientsInTx(tx, [creatorAccountId])).get(creatorAccountId);
    if (account.pqRecoveryRotationProofV1 && currentRecipient?.signedXWingRecipient.binding.v !== 2) {
        return { status: 'recipient_mismatch' };
    }
    const accountRecipient = currentRecipient && {
        signedXWingRecipient: currentRecipient.signedXWingRecipient,
        recipientEd25519Pk: currentRecipient.recipientEd25519Pk,
    };
    return { status: 'ready', creatorTokenEpoch: account.tokenEpoch, accountScopedWriteV2At: account.accountScopedWriteV2At, endpointFactsRecipient: {
        mode: 'e2ee', creatorAccountId,
        accountSigningPublicKey: privacyKit.encodeBase64(Buffer.from(account.publicKey, 'hex'), 'base64url').replace(/=+$/u, ''),
        contentPublicKey: privacyKit.encodeBase64(facts.contentPublicKey, 'base64url').replace(/=+$/u, ''),
        contentPublicKeySignature: privacyKit.encodeBase64(facts.contentPublicKeySignature, 'base64url').replace(/=+$/u, ''),
        contentPublicKeyFingerprint: facts.contentPublicKeyFingerprint,
        ...(accountRecipient ? { accountRecipient } : {}),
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
export async function readRunnerCreatorRecipient(creatorAccountId: string): Promise<RunnerEndpointFactsRecipientV1 | null> {
    return inTx(async (tx) => {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, creatorAccountId, "content");
        const current = await readRunnerCreatorCurrentnessInTx(tx, creatorAccountId);
        return current.status === 'ready' ? current.endpointFactsRecipient : null;
    }).catch((error: unknown) => {
        if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return null;
        throw error;
    });
}
