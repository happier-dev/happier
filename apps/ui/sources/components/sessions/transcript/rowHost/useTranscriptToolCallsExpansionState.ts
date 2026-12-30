import * as React from 'react';
import type { TranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import type { ChatTranscriptListItem } from '@/components/sessions/transcript/chatListTypes';

export type ToolCallsGroupExpansionRequest = Readonly<{
    toolCallsGroupId: string;
    toolMessageIds: readonly string[];
    expanded: boolean;
}>;

/** Reveal a message through its turn's tool and plan-step disclosures. */
export function expandTranscriptToolCallGroupsForMessage(messageId: string, items: readonly ChatTranscriptListItem[],
    setExpanded: (request: ToolCallsGroupExpansionRequest) => void,
    setPlanStepExpanded?: (stepId: string, expanded: boolean) => void,
    showToolSteps?: (turnId: string) => void): void {
    for (const item of items) {
        if (item.kind === 'turn') {
            for (const content of item.turn.content) {
                const holdsMessage = content.kind === 'tool_calls'
                    ? content.toolMessageIds.includes(messageId) : content.messageId === messageId;
                if (!holdsMessage) continue;
                if (content.stepId !== undefined) setPlanStepExpanded?.(content.stepId, true);
                if (content.kind === 'tool_calls') {
                    showToolSteps?.(item.id);
                    setExpanded({ toolCallsGroupId: content.id, toolMessageIds: content.toolMessageIds, expanded: true });
                }
                return;
            }
        } else if (item.kind !== 'transcript-plan-step' && 'toolMessageIds' in item && item.toolMessageIds.includes(messageId)) {
            setExpanded({ toolCallsGroupId: 'groupId' in item ? item.groupId : item.id,
                toolMessageIds: item.toolMessageIds, expanded: true });
            return;
        }
    }
}

/** One disclosure owner for the main and Chain transcript hosts. */
export function useTranscriptToolCallsExpansionState(params: Readonly<{
    showToolCalls?: boolean;
    prepareExpansionStateChange: (mutation: TranscriptRowLayoutMutation) => void;
}>) {
    const [expandedToolCallsAnchorMessageIds, setExpandedToolCallsAnchorMessageIds] = React.useState<ReadonlySet<string>>(
        () => new Set<string>(),
    );
    const [shownToolStepsTurnIds, setShownToolStepsTurnIds] = React.useState<ReadonlySet<string>>(() => new Set());
    const showToolSteps = React.useCallback((turnId: string) => {
        params.prepareExpansionStateChange({ reason: 'expand', sourceId: turnId });
        setShownToolStepsTurnIds((previous) => previous.has(turnId) ? previous : new Set([...previous, turnId]));
    }, [params.prepareExpansionStateChange]);
    const showToolCalls = params.showToolCalls !== false;
    const previouslyShowedToolCalls = React.useRef(showToolCalls);
    React.useLayoutEffect(() => {
        const shouldCollapse = previouslyShowedToolCalls.current && !showToolCalls;
        previouslyShowedToolCalls.current = showToolCalls;
        if (!shouldCollapse || expandedToolCallsAnchorMessageIds.size === 0) return;
        params.prepareExpansionStateChange({ reason: 'collapse', sourceId: 'tool-calls-visibility' });
        setExpandedToolCallsAnchorMessageIds(new Set<string>());
    }, [expandedToolCallsAnchorMessageIds, params.prepareExpansionStateChange, showToolCalls]);
    const applyToolCallsGroupExpanded = React.useCallback((request: ToolCallsGroupExpansionRequest) => {
        setExpandedToolCallsAnchorMessageIds((prev) => {
            const next = new Set(prev);
            if (request.expanded) {
                const anchor = request.toolMessageIds.length > 0
                    ? request.toolMessageIds[request.toolMessageIds.length - 1] : null;
                if (typeof anchor === 'string' && anchor) next.add(anchor);
            } else {
                for (const id of request.toolMessageIds) next.delete(id);
            }
            return next;
        });
    }, []);
    const setToolCallsGroupExpanded = React.useCallback((request: ToolCallsGroupExpansionRequest) => {
        params.prepareExpansionStateChange({
            reason: request.expanded ? 'expand' : 'collapse',
            sourceId: request.toolCallsGroupId,
        });
        applyToolCallsGroupExpanded(request);
    }, [applyToolCallsGroupExpanded, params.prepareExpansionStateChange]);
    return { applyToolCallsGroupExpanded, expandedToolCallsAnchorMessageIds, shownToolStepsTurnIds, showToolSteps,
        setExpandedToolCallsAnchorMessageIds, setToolCallsGroupExpanded };
}
