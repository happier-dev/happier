import { CODE_HIGHLIGHTING_LIMITS } from '@/components/ui/code/highlighting/evaluateCodeHighlightingBudget';
import * as React from 'react';
import { Pressable } from 'react-native';

import type { Message, ToolCall } from "@happier-dev/session-core/messages";
import type { Session } from '@/sync/domains/state/storageTypes';
import type { Metadata } from '@happier-dev/session-core/state';

import {
    getToolViewComponent,
} from '@/components/tools/renderers/core/_registry';
import { StructuredResultView } from '@/components/tools/renderers/system/StructuredResultView';
import { knownTools } from '@/components/tools/catalog';
import type { KnownToolDefinition } from '@/components/tools/catalog/_types';
import { ToolHeaderActionsContext } from '@/components/tools/shell/presentation/ToolHeaderActionsContext';
import { ToolError } from '@/components/tools/shell/presentation/ToolError';
import { ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { formatToolPermissionDecisionLabel } from '@/components/approvals/approvalStatusLabel';
import {
    ToolSectionSpacingProvider,
    ToolSectionView,
} from '@/components/tools/shell/presentation/ToolSectionView';
import { CodeView } from '@/components/ui/media/CodeView';
import { useSetting } from '@/sync/domains/state/storage';
import { Text, TextSelectabilityScope } from '@/components/ui/text/Text';
import { parseToolUseError } from '@/utils/errors/toolErrorParser';
import { t } from '@/text';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';
import { isSubAgentRunErrorResult, resolveToolInlineErrorDisplay, type ToolInlineErrorDisplay } from '@/components/tools/shell/presentation/resolveToolInlineErrorDisplay';
import { resolveToolStatusIndicatorKind } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { useTranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import { useHistoricalTranscriptAgentId } from '@/components/sessions/transcript/attribution/SessionTranscriptAgentAttributionContext';
import type { ExecutionRunPromptResponseTarget } from '@/components/tools/shell/permissions/executionRunPromptResponseTarget';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { useTranscriptFindRow } from '@/components/sessions/transcript/find/TranscriptFindContext';
import { sliceFindRanges } from '@/components/ui/text/FindHighlightedText';
import { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { applyLoadedToolOutput, detachedToolOutputStatusText, useDetachedToolOutput } from './useDetachedToolOutput';
import { SessionActionConfirmationPromptCard } from '@/components/tools/shell/userActions/SessionActionConfirmationPromptCard';

type ToolInlineBodyMode = 'card' | 'timeline';
type DisplayCode = Readonly<{
    code: string;
    truncated: boolean;
}>;

function serializeToolDisplayValue(value: unknown): string {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function clampToolDisplayCode(value: unknown, maxChars: number): DisplayCode {
    const code = serializeToolDisplayValue(value);
    if (code.length <= maxChars) return { code, truncated: false };
    return {
        code: `${code.slice(0, Math.max(0, maxChars))}\n...`,
        truncated: true,
    };
}

export function ToolCodeViewWithClamp(props: Readonly<{
    value: unknown;
    maxChars: number;
    sourceId: string;
    messageId?: string;
    blockId?: string;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    const find = useTranscriptFindRow(props.messageId);
    const ranges = props.blockId === undefined ? undefined : find?.ranges(props.blockId);
    const reveal = find?.reveal;
    const revealId = reveal && reveal.blockId === props.blockId ? reveal.requestId : undefined;
    const rowLayoutMutation = useTranscriptRowLayoutMutation();
    React.useEffect(() => {
        if (revealId === undefined) return;
        rowLayoutMutation({ reason: 'expand', sourceId: props.sourceId });
        setExpanded(true);
    }, [props.sourceId, revealId, rowLayoutMutation]);
    const display = React.useMemo(
        () => clampToolDisplayCode(props.value, props.maxChars),
        [props.maxChars, props.value],
    );
    const fullCode = React.useMemo(() => serializeToolDisplayValue(props.value), [props.value]);
    const code = expanded ? fullCode : display.code;
    return (
        <>
            <CodeView code={code} findRanges={sliceFindRanges(ranges, 0, expanded || !display.truncated ? fullCode.length : props.maxChars)} />
            {display.truncated ? (
                <Pressable
                    testID={`tool-code-clamp:${props.sourceId}`}
                    accessibilityRole="button"
                    onPress={() => {
                        rowLayoutMutation({
                            reason: expanded ? 'collapse' : 'expand',
                            sourceId: props.sourceId,
                        });
                        setExpanded(!expanded);
                    }}
                >
                    <Text>{expanded ? t('toolView.showLessContent') : t('toolView.showFullContent')}</Text>
                </Pressable>
            ) : null}
        </>
    );
}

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
    executionRun?: ExecutionRunPromptResponseTarget;
    /** The row shows a declined request's card for this call: that card says what was asked and that the person said no. */
    declinedApprovalShown?: boolean;
    sectionSpacing?: 'default' | 'compact';
    setHeaderActions: (node: React.ReactNode | null) => void;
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
    const displayMaxChars = CODE_HIGHLIGHTING_LIMITS.maxBytes;
    const headerActionsContextValue = React.useMemo(
        () => ({ setHeaderActions: props.setHeaderActions }),
        [props.setHeaderActions],
    );

    const isSubAgentRunLikeErrorResult = React.useMemo(() => isSubAgentRunErrorResult(tool.result), [tool.result]);

    const knownTool: KnownToolDefinition | undefined = knownTools[normalizedToolName as keyof typeof knownTools];
    const isSubAgentRunTool = normalizedToolName === 'SubAgentRun' || tool.name === 'SubAgentRun';
    const shouldUseSubAgentRunErrorFallback = isSubAgentRunTool || isSubAgentRunLikeErrorResult;

    const isError = resolveToolStatusIndicatorKind(tool) === 'error';
    const isToolUseError =
        isError &&
        tool.result &&
        parseToolUseError(tool.result).isToolUseError;

    let minimal = false;

    if (knownTool && knownTool.minimal !== undefined) {
        if (typeof knownTool.minimal === 'function') {
            minimal = knownTool.minimal({ tool, metadata: props.metadata, messages: props.messages });
        } else {
            minimal = knownTool.minimal;
        }
    }

    if (isToolUseError) {
        minimal = true;
    }

    const errorDisplay = props.errorDisplay ?? resolveToolInlineErrorDisplay({
        tool,
        normalizedToolName,
        metadata: props.metadata ?? null,
        permissionDisabledReason: props.interaction?.permissionDisabledReason,
        historicalAgentId,
    });
    if (errorDisplay.override) {
        // When a permission is denied/canceled, the tool body often has no result payload.
        // Render an explicit status so the user understands why the tool did not run.
        return (
            <TextSelectabilityScope selectable>
                {formatToolPermissionDecisionLabel(tool.permission)
                    ? <ToolOutcomeStatus testID="tool-permission-decision" label={errorDisplay.override} glyph="minus-circle" tone="quiet" />
                    : <ToolError message={errorDisplay.override} messageId={props.messageId} blockId="tool-error-override" />}
            </TextSelectabilityScope>
        );
    }

    // The call ended because the person declined it: the card above says so once, with this output in its Technical details.
    if (props.declinedApprovalShown && isActionApprovalDeclinedErrorCode(resolveToolActionFailure(tool)?.code)) return null;

    // A host confirmation is also materialized as a transcript tool row. Its
    // request is deduplicated there, so that row must retain the decision card.
    if (props.sessionId && !props.executionRun && tool.permission?.status === 'pending'
        && tool.permission.kind === 'user_action' && isSessionActionConfirmationRequest(tool.permission)) {
        return (
            <SessionActionConfirmationPromptCard
                request={{
                    id: tool.permission.id,
                    tool: tool.name,
                    kind: 'user_action',
                    source: tool.permission.source,
                    arguments: tool.input,
                    createdAt: tool.createdAt,
                    turnId: tool.permission.turnId,
                }}
                sessionId={props.sessionId}
                serverId={props.serverId}
                canApprovePermissions={props.interaction?.canApprovePermissions === true}
                disabledReason={props.interaction?.permissionDisabledReason}
                chrome={props.mode === 'timeline' ? 'inline' : 'card'}
            />
        );
    }

    // Try to use a specific tool view component first
    const SpecificToolView = getToolViewComponent(normalizedToolName);
    if (SpecificToolView) {
        return (
            <TextSelectabilityScope selectable>
                <ToolSectionSpacingProvider spacing={sectionSpacing}>
                    <ToolHeaderActionsContext.Provider value={headerActionsContextValue}>
                        <SpecificToolView
                            tool={tool}
                            metadata={props.metadata}
                            messages={props.messages}
                            sessionId={props.sessionId}
                            serverId={props.serverId}
                            session={props.session}
                            messageId={props.messageId}
                            findBodyBlockId={props.findBodyBlockId}
                            detailLevel={props.detailLevel}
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

    // Minimal tools don't show default INPUT/OUTPUT blocks.
    if (minimal) {
        if (tool.result) {
            return (
                <ToolSectionSpacingProvider spacing={sectionSpacing}>
                    <StructuredResultView
                        tool={tool}
                        metadata={props.metadata}
                        messages={props.messages}
                        sessionId={props.sessionId}
                        serverId={props.serverId}
                        session={props.session}
                    />
                </ToolSectionSpacingProvider>
            );
        }
        return null;
    }

    // Show error state if present (not a tool-use error)
    if (isError && tool.result && !isToolUseError) {
        if (shouldUseSubAgentRunErrorFallback) {
            return (
                <StructuredResultView
                    tool={{ ...tool, state: 'completed' }}
                    metadata={props.metadata}
                    messages={props.messages}
                    sessionId={props.sessionId}
                    serverId={props.serverId}
                    session={props.session}
                />
            );
        }
        return (
            <TextSelectabilityScope selectable>
                <ToolSectionSpacingProvider spacing={sectionSpacing}>
                    <ToolError
                        message={errorDisplay.generic ?? ''}
                        unclamped={errorDisplay.reasonOnly}
                        messageId={props.messageId}
                        blockId="tool-error-append"
                    />
                </ToolSectionSpacingProvider>
            </TextSelectabilityScope>
        );
    }

    // Fall back to default view
    if (props.mode === 'timeline' && props.detailLevel === 'summary') {
        if (tool.input) {
            return (
                <TextSelectabilityScope selectable>
                    <ToolSectionSpacingProvider spacing={sectionSpacing}>
                        <ToolSectionView title={t('toolView.input')}>
                            <ToolCodeViewWithClamp
                                value={tool.input}
                                maxChars={displayMaxChars}
                                sourceId={`tool-code:${props.messageId ?? tool.id}:input`}
                                messageId={props.messageId}
                                blockId="tool-input"
                            />
                        </ToolSectionView>
                    </ToolSectionSpacingProvider>
                </TextSelectabilityScope>
            );
        }
        return null;
    }

    return (
        <TextSelectabilityScope selectable>
            <ToolSectionSpacingProvider spacing={sectionSpacing}>
                {tool.input ? (
                    <ToolSectionView title={t('toolView.input')}>
                        <ToolCodeViewWithClamp
                            value={tool.input}
                            maxChars={displayMaxChars}
                            sourceId={`tool-code:${props.messageId ?? tool.id}:input`}
                            messageId={props.messageId}
                            blockId="tool-input"
                        />
                    </ToolSectionView>
                ) : null}
                {tool.state === 'running' && tool.result ? (
                    <StructuredResultView
                        tool={tool}
                        metadata={props.metadata}
                        messages={props.messages}
                        sessionId={props.sessionId}
                        serverId={props.serverId}
                        session={props.session}
                    />
                ) : null}
                {tool.state === 'completed' && tool.result ? (
                    <ToolSectionView title={t('toolView.output')}>
                        <ToolCodeViewWithClamp
                            value={tool.result}
                            maxChars={displayMaxChars}
                            sourceId={`tool-code:${props.messageId ?? tool.id}:output`}
                            messageId={props.messageId}
                            blockId="tool-output"
                        />
                    </ToolSectionView>
                ) : null}
            </ToolSectionSpacingProvider>
        </TextSelectabilityScope>
    );
}
