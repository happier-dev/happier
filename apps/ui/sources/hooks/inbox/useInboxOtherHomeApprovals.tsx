import * as React from 'react';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';

import { useResolvedActiveServerSelection } from '@/hooks/server/useEffectiveServerSelection';
import { isInboxArtifactBodyAdmissionComplete, readInboxArtifactEntry } from '@/sync/domains/artifacts/inboxArtifacts';
import type { ListedOpenApproval } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { isAllHomesSelectionTargetId } from '@/sync/domains/server/selection/allHomesSelectionTarget';
import { useUsableHomeServerIds } from '@/sync/domains/scope/usableHomeServerIds';
import { subscribeHomeAccountChange, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

const APPROVAL_KINDS = Object.values(APPROVAL_ARTIFACT_KINDS_V1);
const NO_APPROVALS: readonly ListedOpenApproval[] = [];

export type InboxOtherHomeApprovalRead = Readonly<{
    serverId: string;
    approvals: readonly ListedOpenApproval[];
    failed: boolean;
    retry: () => void;
}>;

type Publish = (serverId: string, value: InboxOtherHomeApprovalRead | null) => void;

export function InboxOtherHomeApprovalReaders({ activeServerId, publish }: Readonly<{
    activeServerId: string;
    publish: Publish;
}>) {
    const { activeTarget } = useResolvedActiveServerSelection();
    const usable = useUsableHomeServerIds();
    if (!usable || activeTarget.kind !== 'group' || !isAllHomesSelectionTargetId(activeTarget.id)) return null;
    return <>{usable.filter(serverId => !areServerProfileIdentifiersEquivalent(serverId, activeServerId))
        .map(serverId => <InboxOtherHomeApprovalReader key={serverId} serverId={serverId} publish={publish} />)}</>;
}

async function readHomeApprovals(serverId: string, signal: AbortSignal): Promise<Pick<InboxOtherHomeApprovalRead, 'approvals' | 'failed'>> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(serverId, signal);
    try {
        const approvals: ListedOpenApproval[] = [];
        let failed = false;
        let cursor: string | undefined;
        do {
            const page = await account.readOpenedArtifactListPage({
                kinds: APPROVAL_KINDS, approvalStates: ['open'], ownerAccountId: account.accountId,
                includeBody: true, cursor, signal,
            });
            failed ||= page.partial || !isInboxArtifactBodyAdmissionComplete(page.items, account.accountId);
            for (const artifact of page.items) {
                const row = readInboxArtifactEntry({ ...artifact, sourceServerId: account.serverId })?.listedApproval;
                if (row) approvals.push(row);
            }
            cursor = page.nextCursor;
        } while (cursor);
        return { approvals, failed };
    } finally { account.dispose(); }
}

function InboxOtherHomeApprovalReader({ serverId, publish }: Readonly<{ serverId: string; publish: Publish }>): null {
    React.useLayoutEffect(() => {
        let reading: AbortController | null = null;
        let refreshPending = false;
        let approvals = NO_APPROVALS;

        async function refresh() {
            if (reading) {
                refreshPending = true;
                return;
            }
            const controller = new AbortController();
            reading = controller;
            try {
                do {
                    refreshPending = false;
                    try {
                        const next = await readHomeApprovals(serverId, controller.signal);
                        if (controller.signal.aborted) return;
                        approvals = next.approvals;
                        publish(serverId, { serverId, ...next, retry });
                    } catch {
                        if (controller.signal.aborted) return;
                        publish(serverId, { serverId, approvals, failed: true, retry });
                    }
                } while (refreshPending);
            } finally { if (reading === controller) reading = null; }
        }
        const retry = () => { void refresh(); };
        const stopChanges = subscribeHomeAccountChange(retry, { serverIds: [serverId], artifactKinds: APPROVAL_KINDS });
        const stopCredentials = subscribeHomeCredentialChange((event, { accountLeft }) => {
            if (!accountLeft || !areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return;
            reading?.abort();
            reading = null;
            approvals = NO_APPROVALS;
            publish(serverId, null);
            if (event.kind === 'credentials_set') retry();
        });
        retry();
        return () => {
            stopChanges();
            stopCredentials();
            reading?.abort();
            publish(serverId, null);
        };
    }, [publish, serverId]);
    return null;
}
