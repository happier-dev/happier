import * as React from 'react';
import type { ToolCall } from '@happier-dev/session-core/messages';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { BotTemplateDraftCard } from '@/components/sessions/bots/templates/BotTemplateDraftCard';
import { SavedSkillResult } from '@/components/tools/renderers/system/SavedSkillResult';
import { readSavedSkillResult } from '@/components/tools/renderers/system/savedSkillResultModel';
import { useTranscriptVisualContext } from '../source/SessionTranscriptSourceContext';
import { useTranscriptRowContentDemand } from '../viewport/visibility/TranscriptRowContentDemand';
import { ArtifactUpdateActionResultReference } from './ArtifactUpdateActionResultReference';
import { AutomationDraftActionResultReference } from './AutomationDraftActionResultReference';
import { BrowserActionResultReference } from './BrowserActionResultReference';
import { ChannelAnswerActionResultReference } from '@/components/sessions/channelAnswers/ChannelAnswerActionResultReference';
import { ComputerActionResultReference } from './ComputerActionResultReference';
import { MemoryMutationActionResultReference } from './MemoryMutationActionResultReference';
import { SessionBoardActionResultReference } from './SessionBoardActionResultReference';
import { DesignPanelActionResultReference } from './DesignPanelActionResultReference';
import { WorkflowDefinitionActionResultReference } from './WorkflowDefinitionActionResultReference';
import { WorkflowRunActionResultReference } from './WorkflowRunActionResultReference';
import { readTranscriptToolResultCardKind } from './transcriptToolResultCardModel';
import { readTranscriptDeploySuggestionCheck } from './transcriptDeploySuggestionReference';
import { DeploySuggestionCheckResult } from '@/components/tools/renderers/system/DeploySuggestionCheckToolBody';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { useArtifact } from '@/sync/domains/state/storage';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useApprovalSessionOwnerOnlyMessage } from '@/components/approvals/useApprovalSessionOwnerOnlyMessage';
import { resolveToolCallOutcome } from '@/components/tools/shell/presentation/resolveToolCallOutcome';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

const McpAppToolResult = React.lazy(() => import('./McpAppToolResult'));
const DesignProposalActionResultReference = React.lazy(() => import('./DesignProposalActionResultReference'));
const DesignBuildActionResultReference = React.lazy(() => import('./DesignBuildActionResultReference'));
const OfficeEditActionResultReference = React.lazy(() => import('./OfficeEditActionResultReference'));

/** A tool's result is a reply block, outside both its own disclosure and tool groups. */
export function TranscriptToolResultCard(props: Readonly<{
    tool: ToolCall; sessionId?: string; serverId?: string; messageId?: string; mediaPreviewEnabled: boolean;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
}>) {
    const { tool, sessionId, serverId } = props;
    const outcome = sessionId && serverId && tool.state === 'completed' && tool.result != null
        ? resolveToolCallOutcome(tool) : null;
    return (
        <>
            <TranscriptActionResultCard {...props} />
            {outcome?.kind === 'approval_requested' && sessionId && serverId ? (
                <UnreadableApprovalCard artifactId={outcome.artifactId} sessionId={sessionId} serverId={serverId} />
            ) : null}
        </>
    );
}

function UnreadableApprovalCard({ artifactId, sessionId, serverId }: Readonly<{
    artifactId: string; sessionId: string; serverId: string;
}>) {
    const artifact = useArtifact(artifactId);
    const artifactHome = artifact?.sourceServerId ?? artifact?.header?.serverIdentityId ?? artifact?.header?.serverId;
    const hasArtifactHere = typeof artifactHome === 'string' && areServerProfileIdentifiersEquivalent(artifactHome, serverId);
    const message = useApprovalSessionOwnerOnlyMessage(hasArtifactHere ? undefined : sessionId, serverId);
    return message ? <SurfaceStateCard kind="empty" size="line" title={message} /> : null;
}

function TranscriptActionResultCard(props: React.ComponentProps<typeof TranscriptToolResultCard>) {
    const contentDemand = useTranscriptRowContentDemand();
    const visualContext = useTranscriptVisualContext();
    switch (readTranscriptToolResultCardKind(props.tool)) {
        case 'mcp-app': {
            const address = normalizeSessionAddress(props.serverId, props.sessionId);
            if (!address || !props.mediaPreviewEnabled) return null;
            const app = props.tool.mcpApp;
            return app ? <React.Suspense fallback={null}>
                <McpAppToolResult {...app} {...address} contentDemand={contentDemand} />
            </React.Suspense> : null;
        }
        case 'saved-skill': {
            const fact = readSavedSkillResult(props.tool);
            return fact ? <SavedSkillResult fact={fact} sessionId={props.sessionId} serverId={props.serverId} /> : null;
        }
        case 'template-draft': return <BotTemplateDraftCard tool={props.tool} serverId={props.serverId} />;
        case 'memory-mutation': return <MemoryMutationActionResultReference tool={props.tool} serverId={props.serverId} />;
        case 'channel-answer': return <ChannelAnswerActionResultReference tool={props.tool} sessionId={props.sessionId} serverId={props.serverId} />;
        case 'artifact-update': return <ArtifactUpdateActionResultReference tool={props.tool} serverId={props.serverId} />;
        case 'office-edit': return <React.Suspense fallback={null}>
            <OfficeEditActionResultReference tool={props.tool} serverId={props.serverId}
                contentDemand={contentDemand && props.mediaPreviewEnabled} />
        </React.Suspense>;
        case 'design-proposal': return <React.Suspense fallback={null}>
            <DesignProposalActionResultReference tool={props.tool} contentDemand={contentDemand} />
        </React.Suspense>;
        case 'design-build': return <React.Suspense fallback={null}>
            <DesignBuildActionResultReference tool={props.tool} contentDemand={contentDemand} sessionId={props.sessionId} serverId={props.serverId} />
        </React.Suspense>;
        case 'design-panel': return <DesignPanelActionResultReference tool={props.tool} sessionId={props.sessionId} serverId={props.serverId} />;
        case 'automation-draft': return <AutomationDraftActionResultReference tool={props.tool} serverId={props.serverId} />;
        case 'workflow-run': return <WorkflowRunActionResultReference tool={props.tool} serverId={props.serverId} messageId={props.messageId} />;
        case 'workflow-definition': return <WorkflowDefinitionActionResultReference tool={props.tool} serverId={props.serverId} />;
        case 'browser': return <BrowserActionResultReference {...props} />;
        case 'computer': return <ComputerActionResultReference {...props} />;
        case 'deploy-suggestion': {
            // The checked setup cards (deploy auto-mode U10): a check that admitted none shows nothing beyond its row.
            const check = readTranscriptDeploySuggestionCheck(props.tool);
            return check ? <DeploySuggestionCheckResult check={check} serverId={props.serverId} /> : null;
        }
        case 'board': return <SessionBoardActionResultReference {...props} contentDemand={contentDemand} visualContext={visualContext} />;
        default: return null;
    }
}
