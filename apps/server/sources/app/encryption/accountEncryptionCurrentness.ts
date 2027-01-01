import { AccountEncryptionCurrentnessResponseSchema, type AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';

import { deriveAccountEncryptionCurrentnessFromRow } from './accountContentKeyAdmission';
import { deriveAccountEncryptionMigrationKeyFingerprints } from './accountEncryptionTransition';
import { accountPqUnenrolledFields, isAccountPqUnenrolledRow } from './accountPqUnenrolled';
import { deriveAccountRecipientEnvelopeReadinessFromRow } from './accountRecipientEnvelopeReadiness';
import { buildUpdateAccountUpdate, eventRouter } from '@/app/events/eventRouter';
import { afterTx, type Tx } from '@/storage/inTx';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { afterAccountChangePublication } from '@/app/changes/markAccountChanged';
import { log } from '@/utils/logging/log';
import { admitResponse } from '@/app/api/utils/enableSchemaValidation';
import { db } from '@/storage/db';

/** Called only after the unrestricted Account Sync socket has joined its live feed. */
export async function publishAccountEncryptionCurrentnessToSocket(accountId: string, socket: Readonly<{
    connected: boolean;
    emit: (event: 'update', payload: ReturnType<typeof buildUpdateAccountUpdate>) => unknown;
}>): Promise<void> {
    try {
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: accountEncryptionCurrentnessSelect });
        if (socket.connected) socket.emit('update', buildUpdateAccountUpdate(accountId, {}, account.seq,
            randomKeyNaked(12), projectAccountEncryptionCurrentnessFromRow(account)));
    } catch {
        // Retire the pending observation. A subsequent demand uses the HTTP owner's
        // typed readiness/recovery path, rather than hanging on a failed snapshot.
        if (socket.connected) socket.emit('update', buildUpdateAccountUpdate(accountId, {}, 0, randomKeyNaked(12), null));
    }
}

type AccountEncryptionCurrentnessRow = Readonly<{
    publicKey: string | null;
    encryptionMode: string | null;
    contentPublicKey: Uint8Array | null;
    contentPublicKeySig: Uint8Array | null;
    encryptionModeUpdatedAt: Date;
    seq: number;
    settingsVersion: number;
    accountScopedWriteV2At?: Date | null;
    accountScopedResealComplete?: boolean;
    pqSigningPublicKey?: Uint8Array | null;
    xWingContentPublicKey?: Uint8Array | null;
    pqRecoveryRotationProofV1?: unknown;
    pqEnrollmentIncumbentSignature?: Uint8Array | null;
    pqEnrollmentPossessionSignature?: Uint8Array | null;
    pqEnrollmentPredecessorInstallations?: unknown;
}>;

export const accountEncryptionCurrentnessSelect = {
    publicKey: true, encryptionMode: true,
    contentPublicKey: true, contentPublicKeySig: true,
    encryptionModeUpdatedAt: true, seq: true, settingsVersion: true,
    accountScopedWriteV2At: true, accountScopedResealComplete: true, ...accountPqUnenrolledFields,
} as const;

/** The same admitted, key-free Account fact is exposed over HTTP and pushed after a write. */
export function projectAccountEncryptionCurrentnessFromRow(
    account: AccountEncryptionCurrentnessRow,
): AccountEncryptionCurrentnessResponse | null {
    const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status !== 'ready') return null;
    const classicalReadiness = deriveAccountRecipientEnvelopeReadinessFromRow(account, currentness);
    // Other Accounts seal Session and resource keys only to an enrolled current recipient.
    const readiness = classicalReadiness.status === 'available' && currentness.currentness.encryptionMode === 'e2ee'
        && isAccountPqUnenrolledRow(account)
        ? { status: 'unavailable' as const, reason: 'encryption_setup_required' as const }
        : classicalReadiness;
    return admitResponse(AccountEncryptionCurrentnessResponseSchema, {
        mode: currentness.currentness.encryptionMode,
        version: account.seq,
        settingsVersion: account.settingsVersion,
        ...(account.pqSigningPublicKey && currentness.currentness.encryptionMode === 'e2ee'
            ? { pqEnrollmentAvailable: true as const } : {}),
        // Only a recovery-key sign-in has a locator to prove. A password, passkey or provider alone never enrolls.
        ...(currentness.currentness.encryptionMode === 'plain' && account.publicKey !== null && isAccountPqUnenrolledRow(account)
            ? { signingKeyEnrollmentRequired: true as const } : {}),
        ...(account.accountScopedWriteV2At || (currentness.currentness.encryptionMode === 'e2ee' && account.accountScopedWriteV2At !== undefined)
            ? { accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null } : {}),
        ...(account.accountScopedWriteV2At && account.accountScopedResealComplete && currentness.currentness.encryptionMode === 'e2ee'
            ? { accountScopedResealComplete: true as const } : {}),
        ...(account.pqRecoveryRotationProofV1 != null
            && currentness.currentness.encryptionMode === 'e2ee'
            && account.xWingContentPublicKey?.byteLength === XWING_DRAFT11_PUBLIC_KEY_BYTES
            ? { rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(account.xWingContentPublicKey) }
            : {}),
        recipientEnvelopeReadiness: readiness.status === 'available'
            ? { status: 'available' }
            : readiness,
        ...deriveAccountEncryptionMigrationKeyFingerprints(account),
        updatedAt: account.encryptionModeUpdatedAt.getTime(),
    });
}

/** Read the completed publication's Account fact; emit only after its transaction commits. */
export async function publishAccountEncryptionCurrentnessAfterTx(tx: Tx, accountId: string): Promise<void> {
    afterAccountChangePublication(tx, async (publicationTx) => {
        const account = await publicationTx.account.findUniqueOrThrow({
            where: { id: accountId },
            select: accountEncryptionCurrentnessSelect,
        });
        const currentness = projectAccountEncryptionCurrentnessFromRow(account);
        const payload = buildUpdateAccountUpdate(
            accountId, {}, account.seq, randomKeyNaked(12),
            currentness,
        );
        afterTx(publicationTx, () => {
            eventRouter.emitUpdate({ userId: accountId, payload, recipientFilter: { type: 'user-scoped-only' } });
            eventRouter.emitUpdate({ userId: accountId, payload, recipientFilter: { type: 'user-machine-scoped-only' } });
            if (currentness?.pqEnrollmentAvailable === true) {
                void import('@/app/machines/machineAccessEffects')
                    .then(({ publishMachineRecipientReadinessWake }) => publishMachineRecipientReadinessWake(accountId))
                    .catch(() => log({ module: 'machine-recipient-envelopes', level: 'warn' }, 'Could not publish Machine recipient readiness wake'));
            }
        });
    });
}

/** Publish Session work only when a recipient binding becomes usable or changes. */
export function publishSessionRecipientReadinessAfterTx(tx: Tx, accountId: string): void {
    afterTx(tx, () => {
        void import('@/app/session/encryption/sessionDataKeyEnvelopeService')
            .then(({ publishSessionRecipientReadinessWake }) => publishSessionRecipientReadinessWake(accountId))
            .catch(() => log({ module: 'session-recipient-envelopes', level: 'warn' }, 'Could not publish Session recipient readiness wake'));
    });
}
