import { BROKER_WITHDRAW_ENTRY_PATH_V1, BrokerScopeEndSuccessV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { readPrivateDeploymentBrokerOrigin, submitPrivateBrokerRequest } from './submitPrivateBrokerOperation';

const prefix = 'broker-ended-team:';

async function settleEndedTeamBrokerScope(marker: Readonly<{ key: string; value: string }>): Promise<void> {
    try {
        const response = await submitPrivateBrokerRequest(BROKER_WITHDRAW_ENTRY_PATH_V1, {
            v: 1, homeId: marker.value, owner: { kind: 'team', teamId: marker.key.slice(prefix.length) },
        }, BrokerScopeEndSuccessV1Schema, new AbortController().signal);
        if (!response.ok) throw new Error('Broker scope end was unconfirmed');
        await inTx(tx => tx.simpleCache.deleteMany({ where: marker }));
    } catch {
        warn({ module: 'account-erasure', reason: 'broker_scope_end_unconfirmed' }, 'Team Broker scope cleanup remains pending');
    }
}

/** Persist the outside effect alongside physical Team deletion, then settle after commit. */
export async function recordEndedTeamBrokerScopeInTx(tx: Tx, teamId: string): Promise<void> {
    if (!readPrivateDeploymentBrokerOrigin()) return;
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    if (!homeId) return;
    const marker = { key: prefix + teamId, value: homeId };
    await tx.simpleCache.upsert({ where: { key: marker.key }, create: marker, update: { value: homeId } });
    afterTx(tx, () => { void settleEndedTeamBrokerScope(marker); });
}

export async function drainEndedTeamBrokerScopes(): Promise<void> {
    if (!readPrivateDeploymentBrokerOrigin()) return;
    const markers = await inReadSnapshot(tx => tx.simpleCache.findMany({
        where: { key: { startsWith: prefix } }, select: { key: true, value: true },
    }), { singleStatementRead: true });
    for (const marker of markers) await settleEndedTeamBrokerScope(marker);
}
