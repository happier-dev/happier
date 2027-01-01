import { WORKFLOW_ORIGIN_REPORT_GRANT_KIND } from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import { findOtherComputerSignInInTx, hasOtherComputerSignIn } from '@/app/auth/accountSignIns';
import { readStoredSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import { machineSecretGrantStorageKey } from '@/app/deployments/environmentSecretGrantRepository';
import { readRestrictedTargetForAccountCustody, resolveEffectiveMachineAccessClassInTx } from '@/app/machines/machineAccess';
import type { Tx } from '@/storage/inTx';
import { sessionProjectGrantNamePrefix } from './sessionProjectGrantRecord';

export async function hasFullGuestSignInAccessInTx(tx: Tx, input: Readonly<{ machineId: string; accountId: string }>): Promise<boolean> {
    const machine = await tx.machine.findUnique({ where: { id: input.machineId }, select: { accountId: true, accessClass: true } });
    return machine !== null && machine.accountId !== input.accountId && !readRestrictedTargetForAccountCustody(
        await resolveEffectiveMachineAccessClassInTx(tx, { machineId: input.machineId, actorAccountId: input.accountId }), machine.accessClass);
}

/** Only the exact Session requester grant carries a sign-in identifier in a Session grant row's name. */
export async function readSessionRequesterSignInGrantIdInTx(tx: Tx, target: Readonly<{
    sessionId: string; machineId: string; installationId: string;
}>): Promise<string | null> {
    const { sessionId, machineId, installationId } = target;
    const grant = await tx.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey({
        v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'requesterSignIn' },
    }) }, select: { name: true, contentEnvelope: true } });
    return grant?.contentEnvelope ? grant.name : null;
}

export async function readPlacementWaitingForRequesterSignInInTx(tx: Tx, session: Readonly<{
    id: string; accountId: string; archivedAt: Date | null; encryptionMode: string; createdAt: Date; runtimeMachineTarget: unknown;
}>) {
    const place = session.encryptionMode === 'e2ee' ? readStoredSessionMachineBinding(session) : undefined;
    if (!place || !await hasFullGuestSignInAccessInTx(tx, place)
        || await hasOtherComputerSignIn(tx, session.accountId, place.machineId, session.createdAt)) return null;
    const replacement = await readSessionRequesterSignInGrantIdInTx(tx, place);
    return replacement && await findOtherComputerSignInInTx(tx, session.accountId, place.machineId) === replacement ? null : place;
}

export async function deleteSessionRequesterSignInGrantsInTx(tx: Tx, machineIdsByAccount: ReadonlyMap<string, readonly string[]>): Promise<void> {
    await tx.machineSecretGrant.deleteMany({ where: {
        AND: [
            { OR: [{ kind: 'session', name: { not: { startsWith: sessionProjectGrantNamePrefix } } },
                { kind: WORKFLOW_ORIGIN_REPORT_GRANT_KIND }] },
            { OR: [...machineIdsByAccount].map(([accountId, machineIds]) => ({ machineId: { in: [...machineIds] }, session: { accountId } })) },
        ],
    } });
}
