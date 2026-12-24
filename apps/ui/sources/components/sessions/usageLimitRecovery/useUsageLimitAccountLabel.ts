import * as React from 'react';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import {
    useProjectedQualifiedConnectedAccountTargetPresentations,
    type ProjectedQualifiedConnectedAccountTarget,
} from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';
import type { QualifiedConnectedAccountTargetPresentation } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';

const NO_TARGETS: readonly ProjectedQualifiedConnectedAccountTarget[] = [];

/** The account the limit was recorded against and the pool it was used from; empty when the limit names none. */
function readUsageLimitAccountTargets(
    issue: Pick<SessionRuntimeIssueV1, 'usageLimit'> | null | undefined,
): readonly ProjectedQualifiedConnectedAccountTarget[] {
    const connected = issue?.usageLimit?.connectedService;
    const service = connected ? parseQualifiedPluginContributionKey(connected.serviceId) : null;
    if (!connected || !service) return NO_TARGETS;
    // When every account of the pool is used up, the pool itself reached its limit.
    const accountId = connected.groupId && connected.groupExhausted ? null : connected.profileId;
    return [
        ...(accountId ? [{ key: 'account', target: { kind: 'account' as const, account: { service, accountId } } }] : []),
        ...(connected.groupId ? [{ key: 'pool', target: { kind: 'group' as const, service, groupId: connected.groupId } }] : []),
    ];
}

/** The shared target presenter's name plus the identity that tells same-named accounts apart. */
export function formatUsageLimitAccountLabel(
    presentation: QualifiedConnectedAccountTargetPresentation | undefined,
): string | null {
    if (!presentation || presentation.targetMissing) return null;
    return [presentation.primaryLabel, presentation.identityLabel].filter(Boolean).join(' · ') || null;
}

/**
 * Mounted only with the usage-limit card: names the limited account and its pool through the one target presenter.
 * The names come from the viewer's own Account. The limit is the Session owner's, so another person gets no name:
 * an account or pool of theirs with the same id is a different one.
 */
export function useUsageLimitAccountLabel(
    issue: SessionRuntimeIssueV1 | null | undefined,
    serverId: string | null | undefined,
    viewerOwnsSession: boolean,
): string | null {
    const targets = React.useMemo(() => viewerOwnsSession ? readUsageLimitAccountTargets(issue) : NO_TARGETS, [issue, viewerOwnsSession]);
    const { presentationsByKey } = useProjectedQualifiedConnectedAccountTargetPresentations(serverId, targets);
    return [presentationsByKey.account, presentationsByKey.pool].map(formatUsageLimitAccountLabel).filter(Boolean).join(' · ') || null;
}
