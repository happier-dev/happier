import { REQUESTER_SIGN_IN_RENEWAL_CHANGE_PREFIX_V1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';

import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import { readStoredSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import type { Tx } from '@/storage/inTx';

const entityId = (machineId: string) => REQUESTER_SIGN_IN_RENEWAL_CHANGE_PREFIX_V1 + machineId;

type Renewal = Readonly<{ machineId: string; installationId: string; restoredAt: number }>;

function readRenewal(machineId: string, hint: unknown): Renewal | null {
    if (!hint || typeof hint !== 'object' || !('installationId' in hint) || typeof hint.installationId !== 'string'
        || !('restoredAt' in hint) || typeof hint.restoredAt !== 'number') return null;
    return { machineId, installationId: hint.installationId, restoredAt: hint.restoredAt };
}

/** Keep the access transition on its own change row so unrelated Machine changes cannot replace it. */
export async function publishRequesterSignInRenewalInTx(tx: Tx, input: Readonly<{
    accountIds: readonly string[]; machineId: string; installationId: string;
}>): Promise<void> {
    const { accountIds, machineId, installationId } = input;
    await markAccountsChanged(tx, { accountIds, kind: 'account', entityId: entityId(machineId),
        hint: { installationId, restoredAt: Date.now() } });
}

export async function clearRequesterSignInRenewalInTx(tx: Tx, machineIdsByAccount: ReadonlyMap<string, readonly string[]>): Promise<void> {
    await tx.accountChange.deleteMany({ where: { kind: 'account',
        OR: [...machineIdsByAccount].map(([accountId, machineIds]) => ({ accountId, entityId: { in: machineIds.map(entityId) } })) } });
}

/** The renewal row also dates the access change for a proved waiting start. */
export async function wasFullAccessRestoredForWaitingStartInTx(tx: Tx, input: Readonly<{
    accountId: string; machineId: string; installationId: string; requestedAt: number;
}>): Promise<boolean> {
    const change = await tx.accountChange.findUnique({
        where: { accountId_kind_entityId: { accountId: input.accountId, kind: 'account', entityId: entityId(input.machineId) } },
        select: { hint: true },
    });
    const renewal = readRenewal(input.machineId, change?.hint);
    return renewal !== null && renewal.installationId === input.installationId && input.requestedAt <= renewal.restoredAt;
}

const waiting = { archivedAt: null, active: false, encryptionMode: 'e2ee', pendingActivationStatus: 'waiting' } as const;

export async function readWaitingRequesterSignInRenewalsInTx(tx: Tx, accountId: string, machineIds?: readonly string[]) {
    const changes = await tx.accountChange.findMany({ where: { accountId, kind: 'account',
        entityId: machineIds ? { in: machineIds.map(entityId) } : { startsWith: REQUESTER_SIGN_IN_RENEWAL_CHANGE_PREFIX_V1 } },
        select: { entityId: true, hint: true } });
    const renewals = new Map<string, Renewal>();
    for (const change of changes) {
        const machineId = change.entityId.slice(REQUESTER_SIGN_IN_RENEWAL_CHANGE_PREFIX_V1.length);
        const renewal = readRenewal(machineId, change.hint);
        if (renewal) renewals.set(machineId, renewal);
    }
    if (renewals.size === 0) return [];
    const sessions = await tx.session.findMany({ where: { accountId, ...waiting },
        select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true, pendingActivationRequestedAt: true } });
    return sessions.flatMap(session => {
        const place = readStoredSessionMachineBinding(session);
        if (!place) return [];
        const renewal = renewals.get(place.machineId);
        return renewal && place.installationId === renewal.installationId && session.pendingActivationRequestedAt
            && session.pendingActivationRequestedAt.getTime() <= renewal.restoredAt
            ? [{ sessionId: session.id, restoredAt: renewal.restoredAt }] : [];
    });
}
