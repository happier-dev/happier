import { SessionCreationTagV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import {
    SessionPendingPreparedFirstResendRequiredV1Schema,
    type SessionPendingPreparedFirstResendRequiredV1,
    type SessionPendingPreparedFirstWaitingV1,
} from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';

import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import type { SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/storedSessionInputAdmissionReceipt';
import type { Tx } from '@/storage/inTx';

export function readPreparedFirstInputLocalId(sessionTag: string): string | undefined {
    const tag = SessionCreationTagV1Schema.safeParse(sessionTag);
    return tag.success ? buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: tag.data }) : undefined;
}

export function readPreparedFirstInputReceipt(value: unknown) {
    const receipt = readStoredSessionInputAdmissionReceipt(value);
    return receipt?.issuer === 'authenticatedAccount' && receipt.sessionRelationship === 'owner'
        && receipt.preparedFirstMessageState !== undefined && receipt.admittedTarget !== undefined
        ? receipt
        : undefined;
}

export function readPreparedFirstResendRequired(row: Readonly<{
    status: string;
    discardedReason: string | null;
    inputAdmissionReceipt: unknown;
}> | null | undefined): SessionPendingPreparedFirstResendRequiredV1 | undefined {
    if (row?.status !== 'discarded') return undefined;
    const parsed = SessionPendingPreparedFirstResendRequiredV1Schema.safeParse(row.discardedReason);
    if (parsed.success && readPreparedFirstInputReceipt(row.inputAdmissionReceipt)?.preparedFirstMessageState === 'retained') {
        return parsed.data;
    }
}

export async function readPreparedFirstResendReason(
    reader: Pick<Tx, 'machine' | 'account'>,
    target: SessionInputMachineTargetV1,
    admittedAt: Date,
): Promise<SessionPendingPreparedFirstResendRequiredV1 | undefined> {
    const [machine, account] = await Promise.all([
        reader.machine.findUnique({
            where: { id: target.machineId, accountId: target.accountId },
            select: { installationId: true, revokedAt: true, replacedByMachineId: true },
        }),
        reader.account.findUnique({
            where: { id: target.accountId },
            select: { encryptionModeUpdatedAt: true },
        }),
    ]);
    // Signing out or going offline leaves the admitted installation intact.
    if (classifyMachineAvailabilityState(machine) !== 'available' || machine?.installationId !== target.installationId) {
        return 'computer_unavailable';
    }
    // Existing Sessions keep their own envelope mode when the Account changes mode.
    if (account && account.encryptionModeUpdatedAt > admittedAt) return 'account_encryption_changed';
}

export function isCancelledPreparedFirstInput(row: Readonly<{
    status: string;
    discardedReason: string | null;
    inputAdmissionReceipt: unknown;
}> | null | undefined): boolean {
    return row?.status === 'discarded' && row.discardedReason === 'session_input_cancelled'
        && readPreparedFirstInputReceipt(row.inputAdmissionReceipt)?.preparedFirstMessageState === 'withdrawn';
}

export function readOwnPreparedFirstInputReceipt(row: Readonly<{
    inputAdmissionReceipt: unknown;
    authorAccountId: string | null;
}>, accountId: string) {
    if (row.authorAccountId !== accountId) return undefined;
    const receipt = readPreparedFirstInputReceipt(row.inputAdmissionReceipt);
    return receipt?.actorAccountId === accountId ? receipt : undefined;
}

type PreparedFirstPendingRow = Readonly<{
    status: string;
    deliveryState: string | null;
    providerAction: string | null;
    inputAdmissionReceipt: unknown;
    authorAccountId: string | null;
}>;

export function readWaitingPreparedFirstInputTarget(row: PreparedFirstPendingRow, accountId: string): SessionInputMachineTargetV1 | undefined {
    if (row.status !== 'queued' || row.deliveryState !== null || row.providerAction !== null) return undefined;
    const receipt = readOwnPreparedFirstInputReceipt(row, accountId);
    return receipt?.preparedFirstMessageState === 'retained' ? receipt.admittedTarget : undefined;
}

export function projectWaitingPreparedFirstInput(row: PreparedFirstPendingRow, accountId: string): SessionPendingPreparedFirstWaitingV1 | undefined {
    const target = readWaitingPreparedFirstInputTarget(row, accountId);
    return target ? { machineId: target.machineId } : undefined;
}

export async function hasCancelledPreparedFirstInputInTx(tx: Tx, session: Readonly<{ id: string; tag: string }>): Promise<boolean> {
    const localId = readPreparedFirstInputLocalId(session.tag);
    if (!localId) return false;
    const pending = await tx.sessionPendingMessage.findUnique({
        where: { sessionId_localId: { sessionId: session.id, localId } },
        select: { status: true, discardedReason: true, inputAdmissionReceipt: true },
    });
    return isCancelledPreparedFirstInput(pending);
}

export function isPristinePreparedBirth(session: Readonly<{
    active: boolean;
    publisherGeneration: bigint | undefined;
    seq: number | undefined;
}>): boolean {
    return !session.active && session.publisherGeneration === 0n && session.seq === 0;
}
