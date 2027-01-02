import * as React from 'react';

import type { Message, ToolCall } from "@happier-dev/session-core/messages";
import type { Session } from '@/sync/domains/state/storageTypes';
import type { Metadata } from '@happier-dev/session-core/state';

import { getToolViewComponent } from '@/components/tools/renderers/core/_registry';
import { ToolHeaderActionsContext } from '@/components/tools/shell/presentation/ToolHeaderActionsContext';
import { ToolError } from '@/components/tools/shell/presentation/ToolError';
import { ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { formatToolPermissionDecisionLabel } from '@/components/approvals/approvalStatusLabel';
import {
    ToolSectionSpacingProvider,
    ToolSectionView,
} from '@/components/tools/shell/presentation/ToolSectionView';
import { Text, TextSelectabilityScope } from '@/components/ui/text/Text';
import { t } from '@/text';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';
import { resolveToolInlineErrorDisplay, type ToolInlineErrorDisplay } from '@/components/tools/shell/presentation/resolveToolInlineErrorDisplay';
import { useHistoricalTranscriptAgentId } from '@/components/sessions/transcript/attribution/SessionTranscriptAgentAttributionContext';
import type { ExecutionRunPromptResponseTarget } from '@/components/tools/shell/permissions/executionRunPromptResponseTarget';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { applyLoadedToolOutput, detachedToolOutputStatusText, useDetachedToolOutput } from './useDetachedToolOutput';
import { SessionActionConfirmationPromptCard } from '@/components/tools/shell/userActions/SessionActionConfirmationPromptCard';
import type { ToolViewDetailLevel } from '@/components/tools/normalization/policy/resolveToolViewDetailLevel';

export function useToolInlineBodyPresentation(
    detailLevel: ToolViewDetailLevel,
    expanded: boolean,
    hasResultMedia?: boolean,
    bodyAllowed = true,
) {
    const isBodyVisible = bodyAllowed && detailLevel !== 'title' && detailLevel !== 'compact';
    const lastVisibleBodyDetailLevel = React.useRef<ToolInlineBodyProps['detailLevel']>('summary');
    if (isBodyVisible) lastVisibleBodyDetailLevel.current = detailLevel;
    return {
        isBodyVisible,
        renderBodyDetailLevel: lastVisibleBodyDetailLevel.current,
        // Keep the notice hidden while a title-only body animates out.
        hasVisibleResultMedia: hasResultMedia === true && (expanded || !isBodyVisible),
    };
}

type ToolInlineBodyMode = 'card' | 'timeline';

type ToolInlineBodyProps = {
    mode: ToolInlineBodyMode;
    tool: ToolCall;
    normalizedToolName: string;
    metadata: Metadata | null;
    messages: Message[];
    sessionId?: string;
    serverId?: string;
    session?: Session;
    messageId?: string;
    interaction?: {
        canSendMessages: boolean;
        canApprovePermissions: boolean;
        permissionDisabledReason?: TranscriptPermissionDisabledReason;
    };
    findBodyBlockId?: string;
    readDetachedOutput?: boolean;
    errorDisplay?: ToolInlineErrorDisplay;
    detailLevel: 'summary' | 'full';
    hasResultMedia?: boolean;
    executionRun?: ExecutionRunPromptResponseTarget;
    /** The row shows a declined request's card for this call: that card says what was asked and that the person said no. */
    declinedApprovalShown?: boolean;
    /** The person's unsent answer on this row says how the request ended. */
    answerSaysHowItEnded?: boolean;
    /** The person's own answer to this question, plan or confirmation never reached the agent. */
    answerNotSent?: boolean;
    sectionSpacing?: 'default' | 'compact';
    /** Missing where the card has no head: the tool then places its actions itself. */
    setHeaderActions?: (node: React.ReactNode | null) => void;
};

export const ToolInlineBody = React.memo(function ToolInlineBody(props: ToolInlineBodyProps) {
    if (props.tool.toolOutputAvailability && (props.readDetachedOutput || props.findBodyBlockId)) {
        return <DetachedInlineToolBody {...props} />;
    }
    return <ToolInlineBodyContent {...props} />;
});

function DetachedInlineToolBody(props: ToolInlineBodyProps) {
    const source = useSessionTranscriptSource();
    const output = useDetachedToolOutput(source, props.tool, props.readDetachedOutput === true);
    const tool = React.useMemo(() => applyLoadedToolOutput(props.tool, output), [props.tool, output]);
    const status = props.readDetachedOutput ? detachedToolOutputStatusText(output) : null;
    return (
        <>
            <ToolInlineBodyContent {...props} tool={tool} />
            {status ? <ToolSectionView title={t('tools.fullView.output')}><Text>{status}</Text></ToolSectionView> : null}
        </>
    );
}

function ToolInlineBodyContent(props: ToolInlineBodyProps) {
    const { tool, normalizedToolName } = props;
    // A Session can change Agent without changing identity, so the row's own
    // Agent — not the Session's current one — owns how this body renders.
    const historicalAgentId = useHistoricalTranscriptAgentId();
    const sectionSpacing = props.sectionSpacing ?? 'default';
    const headerActionsContextValue = React.useMemo(
        () => props.setHeaderActions ? { setHeaderActions: props.setHeaderActions } : null,
        [props.setHeaderActions],
    );

    const errorDisplay = props.errorDisplay ?? resolveToolInlineErrorDisplay({
        tool,
        normalizedToolName,
        metadata: props.metadata ?? null,
        permissionDisabledReason: props.interaction?.permissionDisabledReason,
        historicalAgentId,
        answerSaysHowItEnded: props.answerSaysHowItEnded,
    });
    if (errorDisplay.override) {
        const actionRefusal = resolveToolActionFailure(tool, 'permission_blocked');
        // When a permission is denied/canceled, the tool body often has no result payload.
        // Render an explicit status so the user understands why the tool did not run.
        return (
            <TextSelectabilityScope selectable>
                {(actionRefusal || formatToolPermissionDecisionLabel(tool.permission))
                    ? <ToolOutcomeStatus testID="tool-permission-decision" label={errorDisplay.override} glyph="minus-circle" tone="quiet" />
                    : <ToolError message={errorDisplay.override} messageId={props.messageId} blockId="tool-error-override" />}
            </TextSelectabilityScope>
        );
    }

    // The call ended because the person declined it: the card above says so once, with this output in its Technical details.
    if (props.declinedApprovalShown && isActionApprovalDeclinedErrorCode(resolveToolActionFailure(tool)?.code)) return null;

    // A host confirmation is also materialized as a transcript tool row. Its
    // request is deduplicated there, so that row must retain the decision card.
    if (props.sessionId && !props.executionRun && tool.permission
        && (tool.permission.status === 'pending' || props.answerNotSent)
        && tool.permission.kind === 'user_action' && isSessionActionConfirmationRequest(tool.permission)) {
        return (
            <SessionActionConfirmationPromptCard
                request={{
                    id: tool.permission.id,
                    tool: tool.name,
                    kind: 'user_action',
                    source: tool.permission.source,
                    arguments: tool.input,
                    createdAt: tool.permission.requestCreatedAt ?? null,
                    turnId: tool.permission.turnId,
                }}
                sessionId={props.sessionId}
                serverId={props.serverId}
                canApprovePermissions={props.interaction?.canApprovePermissions === true}
                disabledReason={props.interaction?.permissionDisabledReason}
                answered={tool.permission.status === 'approved' || tool.permission.status === 'denied'}
                chrome={props.mode === 'timeline' ? 'inline' : 'card'}
            />
        );
    }

    const ToolRenderer = getToolViewComponent(normalizedToolName);
    return (
        <TextSelectabilityScope selectable>
            <ToolSectionSpacingProvider spacing={sectionSpacing}>
                <ToolHeaderActionsContext.Provider value={headerActionsContextValue}>
                    <ToolRenderer
                        tool={tool}
                        metadata={props.metadata}
                        messages={props.messages}
                        sessionId={props.sessionId}
                        serverId={props.serverId}
                        session={props.session}
                        messageId={props.messageId}
                        findBodyBlockId={props.findBodyBlockId}
                        detailLevel={props.detailLevel}
                        hasResultMedia={props.hasResultMedia}
                        interaction={props.interaction}
                        executionRun={props.executionRun}
                    />
                </ToolHeaderActionsContext.Provider>
                {errorDisplay.append && (
                    <ToolError
                        message={errorDisplay.append}
                        unclamped={errorDisplay.reasonOnly}
                        messageId={props.messageId}
                        blockId="tool-error-append"
                    />
                )}
            </ToolSectionSpacingProvider>
        </TextSelectabilityScope>
    );
}
