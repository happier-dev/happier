import type { ApprovalActionReference } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { USAGE_SOURCE_GET_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { resolveResetLimitLabels } from '@/components/settings/connectedServices/account/accountBlockModel';
import { usageAgentTitle, usageSourceLocation } from '@/sync/domains/usage/usageLabels';
import { readQualifiedConnectedAccountQuota } from '@/sync/api/account/qualifiedConnectedAccountQuotaTransport';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiUsageSourceActionPort } from '@/sync/ops/actions/usageSourceActionDeps';
import { t } from '@/text';

export type ApprovalUsageReference = Extract<ApprovalActionReference, { kind: 'usageSource' | 'usageResetLimits' }>;

export function isApprovalUsageReference(reference: ApprovalActionReference | undefined): reference is ApprovalUsageReference {
    return reference?.kind === 'usageSource' || reference?.kind === 'usageResetLimits';
}

/** Read at display time only: the request never carries a folder path or a copy of the account's usage. */
export async function readApprovalUsageText(reference: ApprovalUsageReference, account: LazyActionAccountContext,
    homeDir: string | undefined, signal?: AbortSignal): Promise<string | null> {
    return reference.kind === 'usageSource' ? await readSourceName(reference, account, homeDir, signal)
        : await readResetLimits(reference, account);
}

/** "Codex · ~/.codex": the same Agent and location the Sources page names this source by. */
async function readSourceName(reference: Extract<ApprovalUsageReference, { kind: 'usageSource' }>, account: LazyActionAccountContext,
    homeDir: string | undefined, signal?: AbortSignal): Promise<string | null> {
    const result = await createUiUsageSourceActionPort(account)({ actionId: USAGE_SOURCE_GET_ACTION_ID,
        input: { serverId: account.serverId, machineId: reference.machineId, sourceId: reference.id } }, { ...(signal ? { signal } : {}) });
    account.assertCurrent();
    const source = 'sources' in result ? result.sources.find(row => row.sourceId === reference.id) : undefined;
    if (!source) return null;
    const agent = usageAgentTitle(normalizeBundledAgentRoutingId(buildQualifiedPluginContributionKey(source.agent)));
    const location = usageSourceLocation(source, homeDir);
    return location ? `${agent} · ${location}` : agent;
}

/**
 * Every limit the named credit clears, in the account page's words. Null only when the account's usage could not be
 * read: a spent credit usually leaves the list, which is neither a failed read nor a silent provider.
 */
async function readResetLimits(reference: Extract<ApprovalUsageReference, { kind: 'usageResetLimits' }>,
    account: LazyActionAccountContext): Promise<string | null> {
    const service = parseQualifiedPluginContributionKey(reference.service);
    const serverBasis = getActiveServerSnapshot();
    if (!service || !account.credentials || !areServerProfileIdentifiersEquivalent(serverBasis.serverId, account.serverId)) return null;
    const read = await readQualifiedConnectedAccountQuota({ credentials: account.credentials, serverBasis,
        ref: { service, accountId: reference.accountId } });
    account.assertCurrent();
    const snapshot = read?.snapshot;
    const credit = snapshot?.recoveryCreditDetails?.[reference.id];
    const limitIds = reference.clearedProviderLimitIds ?? credit?.appliesToProviderLimitIds;
    if (!reference.clearedProviderLimitIds && (!snapshot || snapshot.state === 'not_loaded')) return null;
    if (!limitIds) return t(reference.used ? 'approvals.usageReview.limitsNoLongerListed' : 'approvals.usageReview.resetNotListed');
    return limitIds.length === 0 ? t('approvals.usageReview.unstated')
        : resolveResetLimitLabels(limitIds, snapshot?.meters ?? [], {
            fiveHour: t('connectedServices.account.resets.fiveHourLimit'), weekly: t('connectedServices.account.resets.weeklyLimit'),
        }).join(' · ');
}
