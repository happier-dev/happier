import * as React from 'react';
import type { Metadata } from '@happier-dev/session-core/state';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useTranscriptRowContentDemand } from '@/components/sessions/transcript/viewport/visibility/TranscriptRowContentDemand';
import { ApprovalPromptCard } from '../approvals/ApprovalPromptCard';
import { PendingPromptPointer } from '../permissions/PendingPromptPointer';
import { PermissionPromptCard } from '../permissions/PermissionPromptCard';
import { buildApprovalToolCallLocation, selectScriptPendingPermission, selectScriptSidechainPermissionIds } from './toolApprovalPromptMatching';

type PromptProps = Readonly<{
    sessionId: string;
    serverId: string | undefined;
    metadata: Metadata | null;
    canApprovePermissions: boolean;
    disabledReason: TranscriptPermissionDisabledReason | undefined;
}>;

export const ScriptChildPrompt = React.memo(function ScriptChildPrompt(props: PromptProps & Readonly<{
    approval: OpenApprovalArtifactForSession | undefined;
    sidechainId: string | undefined;
    composerPointer?: React.ComponentProps<typeof PendingPromptPointer>['inset'];
}>) {
    const contentDemand = useTranscriptRowContentDemand();
    const { approval, sidechainId, composerPointer, ...promptProps } = props;
    const location = React.useMemo(() => buildApprovalToolCallLocation({
        messageId: approval?.approval.origin?.messageId,
    }), [approval?.approval.origin?.messageId]);
    if (approval?.approval.status === 'open' && composerPointer) {
        return <PendingPromptPointer testID="approval-pending-pointer" inset={composerPointer}
            sessionId={promptProps.sessionId} requestId={approval.artifact.id} />;
    }
    const approvalCard = approval ? <ApprovalPromptCard {...promptProps} key={approval.artifact.id} chrome="inline"
        artifact={approval.artifact} approval={approval.approval} location={location} contentDemand={contentDemand} /> : null;
    if (!sidechainId || approval?.approval.status === 'open') return approvalCard;
    return <IndexedScriptPermission {...promptProps} sidechainId={sidechainId} fallback={approvalCard} composerPointer={composerPointer} />;
});

function IndexedScriptPermission({ sidechainId, fallback, ...props }: PromptProps & Readonly<{
    sidechainId: string;
    fallback: React.ReactNode;
    composerPointer?: React.ComponentProps<typeof PendingPromptPointer>['inset'];
}>) {
    const source = useSessionTranscriptSource();
    const ids = source.useAgentStateSelection(state => selectScriptSidechainPermissionIds(state?.requests, sidechainId));
    return ids.length > 0 ? <PendingScriptPermission {...props} ids={ids} fallback={fallback} /> : fallback;
}

function PendingScriptPermission({ ids, fallback, composerPointer, ...props }: PromptProps & Readonly<{
    ids: readonly string[];
    fallback: React.ReactNode;
    composerPointer?: React.ComponentProps<typeof PendingPromptPointer>['inset'];
}>) {
    const source = useSessionTranscriptSource();
    const request = selectScriptPendingPermission(ids, source.usePendingRequests().permissionRequests);
    if (!request) return fallback;
    if (composerPointer) {
        return <>
            {fallback}
            <PendingPromptPointer testID="permission-pending-pointer" inset={composerPointer} sessionId={props.sessionId} requestId={request.id}
                canAnswer={props.canApprovePermissions} />
        </>;
    }
    return <PermissionPromptCard {...props} key={request.id} request={request} chrome="inline" location={null} />;
}
