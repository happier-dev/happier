import { afterTx, type Tx } from '@/storage/inTx';
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from '@/app/session/access/sessionRecipients';
import { markSessionAccountsChanged, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import { eventRouter } from '@/app/events/eventRouter';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { markSessionFollowReceiversChangedInTx } from '@/app/session/follow/changes';
import { readStoredSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { log } from '@/utils/logging/log';

/** Content-free relation changes use the same AccountChange and committed socket hint. */
export function scheduleSessionRelationBroadcastAfterTx(tx: Tx, sessionId: string, accountIds: readonly string[]): void {
    const recipients = [...new Set(accountIds)].sort();
    if (recipients.length === 0) return;
    const payload = { id: randomKeyNaked(12), createdAt: Date.now(), body: { t: 'session-changed' as const, sessionId } };
    afterTx(tx, () => {
        for (const userId of recipients) void eventRouter.emitSessionBroadcast({ userId, sessionId, payload });
    });
}

/**
 * A computer reads only its owner's Account changes, so it learns about a waiting Session of someone else
 * from this wake alone. The daemon then asks as that Session's own person; the wake grants nothing.
 */
async function wakeComputersOfOtherPeoplesSessions(recipientsBySession: ReadonlyMap<string, readonly string[]>): Promise<void> {
    for (const ids of portableQueryChunks({ values: [...recipientsBySession.keys()], bindingsPerValue: 1, fixedBindings: 0 })) {
        const sessions = await db.session.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true } });
        const machineBySession = new Map(sessions.flatMap(session => {
            const target = readStoredSessionMachineBinding(session);
            return target ? [[session.id, target.machineId] as const] : [];
        }));
        if (machineBySession.size === 0) continue;
        const owners = new Map((await db.machine.findMany({ where: { id: { in: [...new Set(machineBySession.values())] } },
            select: { id: true, accountId: true } })).map(machine => [machine.id, machine.accountId]));
        for (const [sessionId, machineId] of machineBySession) {
            const userId = owners.get(machineId);
            // An owner who has the Session too already hears about it in their own Account changes.
            if (!userId || recipientsBySession.get(sessionId)?.includes(userId)) continue;
            await eventRouter.emitEphemeral({ userId, payload: { type: 'session-follow-receiver-changed', machineId, sessionId },
                recipientFilter: { type: 'machine-only', machineId } });
        }
    }
}

export async function invalidateSessionRelationProjectionsInTx(
    tx: Tx,
    sessionIds: Iterable<string>,
    resolvedRecipients?: ReadonlyMap<string, readonly string[]>,
): Promise<AccountChangePublication[]> {
    const uniqueSessionIds = [...new Set(sessionIds)].sort();
    const recipientsBySession = resolvedRecipients
        ?? await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: uniqueSessionIds });
    const publications = await markSessionAccountsChanged(tx, recipientsBySession);
    await markSessionFollowReceiversChangedInTx(tx, recipientsBySession);
    for (const [sessionId, accountIds] of recipientsBySession) {
        scheduleSessionRelationBroadcastAfterTx(tx, sessionId, accountIds);
    }
    if (recipientsBySession.size > 0) afterTx(tx, () => {
        void wakeComputersOfOtherPeoplesSessions(recipientsBySession).catch((error: unknown) =>
            log({ module: 'session-relations', level: 'warn' }, 'failed to wake a computer for a waiting Session', error));
    });
    return publications;
}
