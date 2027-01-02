import type { ConnectedServiceQuotaLimitSelectionV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { MultiProviderPoolLegV1, MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { sameQualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { formatProviderReasoningEffortLevelLabel, ProviderReasoningEffortLevelV1Schema } from '@happier-dev/protocol/providers/catalog/reasoningEffort';

import { findBundledModelName, resolveSessionModelLabel } from '@/sync/domains/models/modelOptions';
import { isConnectedAccountSignedOut, type SignedOutAccount } from './account/connectedAccountCredentialStatusLabel';
import { projectIndexMeters } from './index/projectIndexMeters';
import { projectPoolUsage, type PoolQuotaSnapshot, type PoolUsageFreshness } from './pools/derivePoolUsage';
import type { PoolMemberUsage } from './pools/PoolMemberRow';
import type { PoolMemberQuota } from './pools/QualifiedPoolDetailView';

/** Update visible leg order and the matching columns as one draft edit. */
export function replaceMultiProviderPoolLegs(pool: MultiProviderPoolV1, legs: MultiProviderPoolLegV1[]): MultiProviderPoolV1 {
    const previousColumns = legs.map(({ group }) => pool.legs.findIndex(leg => sameQualifiedConnectedAccountGroupRef(leg.group, group)));
    return { ...pool, legs, models: pool.models.map(row => previousColumns.map(column => row[column] ?? null)) };
}

/**
 * A pool's model as a person reads it, wherever a pool names one (the editor's cells, the Session's failover row):
 * the Agent catalog's title for the id (the id itself only when the catalog has none) and the effort's label.
 */
export function formatMultiProviderPoolModelLabel(agentId: string, modelId: string, effortValueId?: string | null): string {
    const effort = effortValueId ? ProviderReasoningEffortLevelV1Schema.safeParse(effortValueId) : null;
    return [
        resolveSessionModelLabel(agentId, null, modelId) ?? findBundledModelName(modelId) ?? modelId,
        effort ? (effort.success ? formatProviderReasoningEffortLevelLabel(effort.data) : effortValueId) : null,
    ].filter(Boolean).join(' · ');
}

/** One account of a provider leg, as the pool editor reads it from the held quota snapshots (never a fetch). */
export type MultiProviderPoolLegMemberInput = Readonly<{
    accountId: string;
    title: string;
    identityLabel: string | null;
    enabled: boolean;
    credentialStatus: unknown;
    /** What a signed-out account's words need; absent for an account of an older Home. */
    signedOutAccount?: SignedOutAccount;
    quota: (Pick<PoolMemberQuota, 'loading' | 'failed'> & Readonly<{ snapshot: PoolQuotaSnapshot | null }>) | undefined;
}>;

export type MultiProviderPoolLegUsage = Readonly<{
    /** Every member that reports its limits has none left (the pool owner's "waiting"), so the next provider takes over. */
    quotaReached: boolean;
    freshness: PoolUsageFreshness;
    members: readonly Readonly<{ accountId: string; title: string; identityLabel: string | null; active: boolean; enabled: boolean; usage: PoolMemberUsage }>[];
}>;

/** A provider leg's accounts and state through the account pool's own usage owner, so both pages agree. */
export function projectMultiProviderPoolLegUsage(input: Readonly<{
    members: readonly MultiProviderPoolLegMemberInput[];
    activeAccountId: string | null;
    quotaLimitSelection?: ConnectedServiceQuotaLimitSelectionV1;
    now: number;
}>): MultiProviderPoolLegUsage {
    const { usage, freshness } = projectPoolUsage({
        members: input.members.map(member => ({ accountId: member.accountId, enabled: member.enabled, credentialStatus: member.credentialStatus,
            snapshot: member.quota?.snapshot ?? null, failed: member.quota?.failed })),
        now: input.now,
        quotaLimitSelection: input.quotaLimitSelection,
    });
    const { room } = usage;
    return {
        quotaReached: room.reporting > 0 && room.unreported === 0 && room.withRoom === 0,
        freshness,
        members: input.members.map(member => {
            const state = usage.memberByAccountId[member.accountId];
            const memberUsage: PoolMemberUsage = !member.enabled ? { kind: 'off' }
                : isConnectedAccountSignedOut(state?.credentialStatus) ? { kind: 'signedOut', account: member.signedOutAccount }
                : member.quota?.snapshot ? { kind: 'meters', meters: projectIndexMeters(state?.reportedMeters ?? [], input.now).slice(0, 1) }
                : member.quota?.loading ? { kind: 'loading' } : { kind: 'none' };
            return { accountId: member.accountId, title: member.title, identityLabel: member.identityLabel,
                active: member.accountId === input.activeAccountId, enabled: member.enabled, usage: memberUsage };
        }),
    };
}
