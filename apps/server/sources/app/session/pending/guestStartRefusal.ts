import type { PendingRequesterStartRefusalRequestV1, SessionPendingRequesterBootstrapResponseV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { inReadSnapshot } from '@/storage/inTx';
import { readWaitingGuestStartsInTx, type ProvenMachineInstallation } from './pendingActivationAuthorization';
import { markPendingActivationFailed } from './pendingMessageService';
import { emitPendingChanged } from './publishPendingMutation';

/** Which starts wait for this computer and belong to other people. */
export async function listWaitingGuestStarts(computer: ProvenMachineInstallation): Promise<SessionPendingRequesterBootstrapResponseV1> {
    return await inReadSnapshot(async tx => {
        const bound = await tx.accessKey.findMany({ where: { machineId: computer.machineId, accountId: { not: computer.custodianAccountId } },
            select: { sessionId: true } });
        return { v: 1, ok: true, waitingStarts: [...await readWaitingGuestStartsInTx(tx, computer, [...new Set(bound.map(row => row.sessionId))])] };
    });
}

/** The person reads the refusal beside their waiting message, which keeps its text. */
export async function refuseGuestStart(computer: ProvenMachineInstallation,
    { sessionId, requestId, requestedAt }: PendingRequesterStartRefusalRequestV1): Promise<SessionPendingRequesterBootstrapResponseV1> {
    const result = await markPendingActivationFailed({ actorUserId: computer.custodianAccountId, sessionId, requestId, requestedAt,
        failureCode: 'runtime_start_failed', failureDetails: { reason: 'identity-unavailable' }, guestStartComputer: computer,
        diagnosticContext: { route: 'machine-socket', callerMachineId: computer.machineId, callerInstallationId: computer.installationId } });
    if (!result.ok || !result.didFail) return { v: 1, ok: false };
    await emitPendingChanged({ sessionId, changedByAccountId: computer.custodianAccountId, pendingCount: result.pendingCount,
        pendingBlockedCount: result.pendingBlockedCount, pendingVersion: result.pendingVersion, recipientCursors: result.recipientCursors });
    return { v: 1, ok: true };
}
