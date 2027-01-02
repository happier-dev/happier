import type { AutonomousExchangeStateV1 } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';
import { getActivePrismaRuntime } from '@/storage/db';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';

import { claimedRunInputWhere, ordinaryPendingMessageWhere } from './pendingQueueVisibility';

export const AUTONOMOUS_EXCHANGE_ROOT_STATE_SELECT = {
    id: true, inputAdmissionReceipt: true, autonomousExchangeState: true,
    session: { select: { accountId: true } },
} as const;

export async function readAutonomousExchangeRootAfterMessageMissInTx(
    tx: Tx,
    sessionId_localId: { sessionId: string; localId: string },
) {
    const pending = await tx.sessionPendingMessage.findUnique({
        where: { sessionId_localId, ...claimedRunInputWhere, AND: ordinaryPendingMessageWhere() },
        select: { ...AUTONOMOUS_EXCHANGE_ROOT_STATE_SELECT, updatedAt: true },
    });
    if (pending) return { storage: 'pending' as const, ...pending };
    // Provider acceptance moves the root from Pending to Message atomically.
    const committed = await tx.sessionMessage.findUnique({
        where: { sessionId_localId },
        select: { ...AUTONOMOUS_EXCHANGE_ROOT_STATE_SELECT, rowRevision: true },
    });
    return committed ? { storage: 'message' as const, ...committed } : null;
}

type PendingRoot = Extract<NonNullable<Awaited<ReturnType<typeof readAutonomousExchangeRootAfterMessageMissInTx>>>,
    { storage: 'pending' }>;

export async function updatePendingAutonomousExchangeRootInTx(
    tx: Tx, root: PendingRoot, state: AutonomousExchangeStateV1,
): Promise<void> {
    const updated = await tx.sessionPendingMessage.updateMany({
        where: { id: root.id, ...claimedRunInputWhere, updatedAt: root.updatedAt,
            autonomousExchangeState: { equals: root.autonomousExchangeState ?? getActivePrismaRuntime().DbNull } },
        // Check-in progress changes neither the claim nor its delivery revision.
        data: { autonomousExchangeState: state, updatedAt: root.updatedAt },
    });
    if (updated.count !== 1) throw new TransactionReplayRequiredError('autonomous-exchange-root-changed');
}
