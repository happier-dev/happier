import * as React from 'react';
import { compareConnectedServicePoolMemberOrderV1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import type { TeamCredentialResourceRefV1 } from '@happier-dev/protocol/teams/credentials/resourceRefV1';
import type { TeamCredentialSourceLocatorV1 } from '@happier-dev/protocol/teams';

import {
    useProjectedQualifiedConnectedAccountTargetPresentations,
    type ProjectedQualifiedConnectedAccountTarget,
} from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';
import { presentQualifiedConnectedAccountTargets } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';

export type TeamCredentialPoolAccount = Readonly<{
    /** The row's key; an own account's id is `accountId`. */
    key: string;
    /** `null` for an account somebody shared with this person: it stays in the Pool but isn't theirs to share. */
    accountId: string | null;
    /** The share such an account comes from, which names it. */
    borrowedFrom: TeamCredentialResourceRefV1 | null;
    name: string | null;
    detail: string | null;
    enabled: boolean;
}>;

export type TeamCredentialPoolAccounts = Readonly<{
    status: 'loading' | 'ready' | 'unavailable';
    /** The Pool's own name. */
    name: string | null;
    accounts: readonly TeamCredentialPoolAccount[];
    /** Every own account in the Pool, switched off ones too: exactly what a person confirms. */
    accountIds: readonly string[];
}>;

export type TeamCredentialPoolAccountsRead = TeamCredentialPoolAccounts & Readonly<{
    /** Reads the Pool again after the Home said its accounts changed. */
    reload: () => void;
}>;

type PoolSource = Extract<TeamCredentialSourceLocatorV1, { kind: 'connected_pool' }>['target'];

const POOL = 'pool';
const NO_ACCOUNTS: TeamCredentialPoolAccounts = Object.freeze({ status: 'loading', name: null, accounts: Object.freeze([]), accountIds: Object.freeze([]) });
const UNAVAILABLE: TeamCredentialPoolAccounts = Object.freeze({ ...NO_ACCOUNTS, status: 'unavailable' });

/** Every account in the person's own Pool, by the name their Connected accounts page gives it; `null` when the source isn't a Pool. */
export function useTeamCredentialPoolAccounts(
    serverId: string,
    source: Readonly<{ kind: string; target?: unknown }> | null,
): TeamCredentialPoolAccountsRead | null {
    const pool = source?.kind === 'connected_pool' ? source.target as PoolSource : null;
    const pluginId = pool?.service.pluginId;
    const localId = pool?.service.localId;
    const groupId = pool?.groupId;
    const targets = React.useMemo((): readonly ProjectedQualifiedConnectedAccountTarget[] =>
        pluginId && localId && groupId ? [{ key: POOL, target: { kind: 'group', service: { pluginId, localId }, groupId } }] : [],
    [groupId, localId, pluginId]);
    const read = useProjectedQualifiedConnectedAccountTargetPresentations(serverId, targets);
    const { accounts, groups, labelsByKey, presentIdentity, resolved, error } = read;
    const serviceTitle = read.serviceTitleByKey[POOL];
    const poolName = read.presentationsByKey[POOL]?.primaryLabel ?? null;
    const reload = read.refresh;
    const pooled = React.useMemo((): TeamCredentialPoolAccounts | null => {
        if (!pluginId || !localId || !groupId) return null;
        if (!resolved) return error ? UNAVAILABLE : NO_ACCOUNTS;
        const service = { pluginId, localId };
        const group = groups.find(candidate => candidate.ref.groupId === groupId
            && candidate.ref.service.pluginId === pluginId && candidate.ref.service.localId === localId);
        if (!group) return UNAVAILABLE;
        const members = group.members.map(member => ({
            key: 'memberKey' in member ? member.memberKey : member.connectedAccountId,
            accountId: 'memberKey' in member ? null : member.connectedAccountId,
            enabled: member.enabled,
            priority: member.priority,
            borrowedFrom: 'memberKey' in member ? member.teamCredential : null,
        })).sort((left, right) => compareConnectedServicePoolMemberOrderV1(
            { accountId: left.key, priority: left.priority },
            { accountId: right.key, priority: right.priority },
        ));
        const names = presentQualifiedConnectedAccountTargets({
            targets: members.flatMap(({ key, accountId }) => accountId === null ? []
                : [{ key, serviceTitle, target: { kind: 'account' as const, account: { service, accountId } } }]),
            accounts, groups, labelsByKey, presentIdentity, sourceNegotiation: 'advertised-v4', serviceNamedBySurface: true,
        });
        return {
            status: 'ready',
            name: poolName,
            accounts: members.map(({ key, accountId, borrowedFrom, enabled }) => {
                const name = names[key];
                return { key, accountId, borrowedFrom, enabled,
                    name: name && !name.targetMissing ? name.primaryLabel : null,
                    detail: name && !name.targetMissing ? name.secondaryLabel ?? null : null };
            }),
            accountIds: members.flatMap(({ accountId }) => accountId ?? []),
        };
    }, [accounts, error, groupId, groups, labelsByKey, localId, pluginId, poolName, presentIdentity, resolved, serviceTitle]);
    return React.useMemo(() => pooled === null ? null : { ...pooled, reload }, [pooled, reload]);
}
