import type { Tx } from '@/storage/inTx';
import { publishTeamCredentialBrokerConsumersChangedInTx } from '@/app/teams/teamChanges';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/** Home can identify custody only from an accepted brokered Team binding, never
 * Session ownership, readers or Team membership. Personal sources stay opaque
 * and retain their stream-close currentness check. This census also feeds admission. */
export async function readSessionProviderBrokerCustodianAccountIdsInTx(tx: Tx, sessionIds: readonly string[]): Promise<readonly string[]> {
    const accountsBySession = await readSessionProviderBrokerCustodianAccountsBySessionInTx(tx, sessionIds);
    return [...new Set([...accountsBySession.values()].flat())].sort();
}

export async function readSessionProviderBrokerCustodianAccountsBySessionInTx(
    tx: Tx, sessionIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
    const accountsBySession = new Map<string, readonly string[]>();
    // The nested binding read also binds the slot kind and Prisma OFFSET.
    for (const ids of portableQueryChunks({ values: [...new Set(sessionIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        const sessions = await tx.session.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, teamCredentialBindings: {
                where: { slotKind: 'provider_model:brokered' },
                select: { resource: { select: { custodianAccountId: true } } },
            } },
        });
        for (const session of sessions) {
            accountsBySession.set(session.id, [...new Set(session.teamCredentialBindings.map(binding =>
                binding.resource.custodianAccountId))].sort());
        }
    }
    return accountsBySession;
}

/** Called only after a real terminal write, before deletion can cascade bindings. */
export async function publishSessionProviderBrokerConsumersChangedInTx(
    tx: Tx, sessionId: string, knownCustodianAccountIds?: readonly string[],
): Promise<void> {
    await publishTeamCredentialBrokerConsumersChangedInTx(tx, {
        custodianAccountIds: knownCustodianAccountIds ?? await readSessionProviderBrokerCustodianAccountIdsInTx(tx, [sessionId]),
    });
}


/** Deduplicated batch companion for multi-session terminal/timeout transitions. */
export async function publishSessionsProviderBrokerConsumersChangedInTx(
    tx: Tx,
    sessionIds: readonly string[],
    knownCustodiansBySession?: ReadonlyMap<string, readonly string[]>,
): Promise<void> {
    if (sessionIds.length === 0) return;
    const custodianAccountIds = knownCustodiansBySession
        ? [...new Set(sessionIds.flatMap(sessionId => knownCustodiansBySession.get(sessionId) ?? []))].sort()
        : await readSessionProviderBrokerCustodianAccountIdsInTx(tx, sessionIds);
    if (custodianAccountIds.length === 0) return;
    await publishTeamCredentialBrokerConsumersChangedInTx(tx, { custodianAccountIds });
}
