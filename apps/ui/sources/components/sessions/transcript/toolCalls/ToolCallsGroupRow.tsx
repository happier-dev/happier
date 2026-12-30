import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { Message, ToolCallMessage } from "@happier-dev/session-core/messages";
import type { PersistedSessionMessagePinV1 } from "@happier-dev/session-core/pins";
import type { Metadata } from '@happier-dev/session-core/state';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';

import { TranscriptEnterWrapper } from '@/components/sessions/transcript/motion/TranscriptEnterWrapper';
import { ToolCallsGroupViewWithSessionCommon } from '@/components/sessions/transcript/turns/toolCalls/ToolCallsGroupView';
import { TRANSCRIPT_WEB_TOOL_GROUP_PREPEND_ANCHOR_TEST_ID_PREFIX } from '@/components/sessions/transcript/webTranscriptPrependAnchor';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { resolveInactiveSessionToolCallFailure } from '@/components/tools/shell/permissions/resolveInactiveSessionToolCallFailure';
import { useToolMessagesInFlight } from '@/components/tools/shell/presentation/useToolCallsInFlight';
import { resolveToolCallsGroupSummary } from '@/components/sessions/transcript/toolCalls/units/toolCallsGroupChrome';
import {
    type TranscriptSessionCommonProps,
    useTranscriptSessionCommon,
} from '@/components/sessions/transcript/transcriptSessionCommon';

type ToolCallsGroupRowProps = Readonly<{
    sessionId: string;
    toolCallsGroupId: string;
    toolMessageIds: readonly string[];
    metadata: Metadata | null;
    forcePermissionPromptsInTranscript?: boolean;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    getMessageById?: (messageId: string) => Message | null;
    expanded: boolean;
    onSetExpanded: (params: { toolCallsGroupId: string; toolMessageIds: readonly string[]; expanded: boolean }) => void;
    messagePins?: readonly PersistedSessionMessagePinV1[];
    onToggleToolPin?: (pin: PersistedSessionMessagePinV1) => void;
    interaction: TranscriptInteraction;
}>;

export const ToolCallsGroupRow = React.memo(function ToolCallsGroupRow(props: ToolCallsGroupRowProps) {
    const transcriptSessionCommon = useTranscriptSessionCommon();

    return (
        <ToolCallsGroupRowWithSessionCommon
            {...props}
            forkCommon={transcriptSessionCommon.fork}
            messageDisplayCommon={transcriptSessionCommon.messageDisplay}
            toolChromeCommon={transcriptSessionCommon.toolChrome}
            toolRouteCommon={transcriptSessionCommon.toolRoute}
        />
    );
});

export const ToolCallsGroupRowWithSessionCommon = React.memo(function ToolCallsGroupRowWithSessionCommon(
    props: ToolCallsGroupRowProps & TranscriptSessionCommonProps,
) {
    const transcriptSource = useSessionTranscriptSource();
    const toolMessagesRaw = transcriptSource.useMessagesByIds(props.toolMessageIds);
    const toolMessages = React.useMemo(() => {
        const byId = new Map<string, ToolCallMessage>();
        for (const message of toolMessagesRaw) {
            if (message?.kind !== 'tool-call') continue;
            byId.set(message.id, message);
        }
        if (typeof props.getMessageById === 'function') {
            for (const messageId of props.toolMessageIds) {
                if (byId.has(messageId)) continue;
                const localMessage = props.getMessageById(messageId);
                if (localMessage?.kind === 'tool-call') {
                    byId.set(messageId, localMessage);
                }
            }
        }
        return props.toolMessageIds
            .map((messageId) => byId.get(messageId) ?? null)
            .filter((message): message is ToolCallMessage => message?.kind === 'tool-call');
    }, [props.getMessageById, props.toolMessageIds, toolMessagesRaw]);

    const toolMessagesForSession = React.useMemo(() => {
        if (toolMessages.length === 0) return toolMessages;
        const disabledReason = props.interaction.permissionDisabledReason;
        return toolMessages.map((message) => {
            const nextTool = resolveInactiveSessionToolCallFailure({
                tool: message.tool,
                permissionDisabledReason: disabledReason,
                machineOffline: props.interaction.machineOffline,
                processLost: props.interaction.processLost,
            });
            if (nextTool === message.tool) return message;
            return { ...message, tool: nextTool };
        });
    }, [props.interaction.machineOffline, props.interaction.permissionDisabledReason, props.interaction.processLost, toolMessages]);

    const toolMessagesInFlight = useToolMessagesInFlight(toolMessagesForSession);
    const summary = resolveToolCallsGroupSummary({
        showToolCalls: props.toolChromeCommon.showToolCalls,
        toolMessages: toolMessagesInFlight,
        permissionDisabledReason: props.interaction.permissionDisabledReason,
        machineOffline: props.interaction.machineOffline,
        processLost: props.interaction.processLost,
        machinePowerWord: props.interaction.machinePowerWord,
        approvalRequests: props.approvalRequests,
        sessionId: props.sessionId,
    });

    const createdAt = toolMessagesForSession[0]?.createdAt ?? Date.now();

    const setExpanded = React.useCallback((expanded: boolean) => {
        props.onSetExpanded({ toolCallsGroupId: props.toolCallsGroupId, toolMessageIds: props.toolMessageIds, expanded });
    }, [props.onSetExpanded, props.toolCallsGroupId, props.toolMessageIds]);
    const webPrependAnchorId = toolMessagesForSession[toolMessagesForSession.length - 1]?.id ?? props.toolCallsGroupId;
    // Composed at render time so the user's content-width preference keeps applying;
    // the module-scope stylesheet below evaluates once.
    const centeredContentMaxWidthStyle = useLayoutMaxWidthStyle();
    const centeredContentStyle = React.useMemo(
        () => [styles.centeredContent, centeredContentMaxWidthStyle],
        [centeredContentMaxWidthStyle],
    );

    if (toolMessagesForSession.length === 0) return null;

    return (
        <View testID={`${TRANSCRIPT_WEB_TOOL_GROUP_PREPEND_ANCHOR_TEST_ID_PREFIX}${webPrependAnchorId}`}>
            <TranscriptEnterWrapper id={props.toolCallsGroupId} createdAt={createdAt}>
                <View style={styles.centered}>
                    <View style={centeredContentStyle}>
                        <ToolCallsGroupViewWithSessionCommon
                            id={props.toolCallsGroupId}
                            status={summary.status}
                            outcomes={summary}
                            toolMessages={toolMessagesForSession}
                            metadata={props.metadata}
                            sessionId={props.sessionId}
                            forcePermissionPromptsInTranscript={props.forcePermissionPromptsInTranscript}
                            approvalRequests={props.approvalRequests}
                            expanded={props.expanded}
                            setExpanded={setExpanded}
                            messagePins={props.messagePins}
                            onToggleToolPin={props.onToggleToolPin}
                            interaction={props.interaction}
                            forkCommon={props.forkCommon}
                            messageDisplayCommon={props.messageDisplayCommon}
                            toolChromeCommon={props.toolChromeCommon}
                            toolRouteCommon={props.toolRouteCommon}
                        />
                    </View>
                </View>
            </TranscriptEnterWrapper>
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    centered: {
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'center',
    },
    centeredContent: {
        flexGrow: 1,
        flexBasis: 0,
    },
}));
