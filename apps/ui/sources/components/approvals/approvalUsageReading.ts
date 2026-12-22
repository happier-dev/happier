import type { ApprovalActionReference } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { USAGE_SOURCE_GET_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { usageAgentTitle } from '@/sync/domains/usage/usageLabels';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiUsageSourceActionPort } from '@/sync/ops/actions/usageSourceActionDeps';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

export type ApprovalUsageReference = Extract<ApprovalActionReference, { kind: 'usageSource' }>;

export function isApprovalUsageReference(reference: ApprovalActionReference | undefined): reference is ApprovalUsageReference {
    return reference?.kind === 'usageSource';
}

/**
 * "Codex · ~/.codex": the same Agent and folder the Sources page names this source by. Read at display time only,
 * so the request never carries a folder path.
 */
export async function readApprovalUsageText(reference: ApprovalUsageReference, account: LazyActionAccountContext,
    homeDir: string | undefined, signal?: AbortSignal): Promise<string | null> {
    const result = await createUiUsageSourceActionPort(account)({ actionId: USAGE_SOURCE_GET_ACTION_ID,
        input: { serverId: account.serverId, machineId: reference.machineId, sourceId: reference.id } }, { ...(signal ? { signal } : {}) });
    account.assertCurrent();
    const source = 'sources' in result ? result.sources.find(row => row.sourceId === reference.id) : undefined;
    if (!source) return null;
    const agent = usageAgentTitle(normalizeBundledAgentRoutingId(buildQualifiedPluginContributionKey(source.agent)));
    return source.root.path ? `${agent} · ${formatPathRelativeToHome(source.root.path, homeDir)}` : agent;
}
