import { isAskUserQuestionToolName } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readTurnChangeToolMetadataFromToolCall } from '@happier-dev/protocol/sessions/messages/canonicalTurnDiffTool';
import { readTranscriptToolResultCardKind } from '../references/transcriptToolResultCardModel';
import { readReviewToolRunId } from '@/components/sessions/reviews/messages/projectReviewToolMessage';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { isSessionMessageInvocationAnchor } from '../references/readSessionMessageInvocation';
import { hasToolCarriedStructuredResultCard } from '../structured/structuredToolResultCards';

import type { Message, ToolCallMessage } from "@happier-dev/session-core/messages";

export function isToolCallMessageGroupableInTranscript(message: Message): message is ToolCallMessage {
    if (message.kind !== 'tool-call') return false;

    // A review owns its result card from admission onward, including while its
    // retained Run is still running, so findings never move it into or out of a group.
    if (readReviewToolRunId(message) !== null) return false;

    if (readTurnChangeToolMetadataFromToolCall(message.tool) != null) {
        return false;
    }

    // Every result card is a visible reply block, never content of a collapsed tool group.
    if (readTranscriptToolResultCardKind(message.tool) !== null || hasToolCarriedStructuredResultCard(message)) return false;

    // An agent's Ask or Send is a record of who was asked and how it ended (its row sits under the call), so it
    // stays in the reply column instead of inside a collapsed group.
    if (isSessionMessageInvocationAnchor(message)) return false;

    // Files the agent hands to the person are part of its reply.
    if (message.tool.name === 'SendUserFile') return false;

    // A question to the person and what they answered are part of the conversation, never one of the folded steps.
    if (isAskUserQuestionToolName(message.tool.name)) return false;

    // So are a plan the person was asked about, their answer, and the way to the work it became.
    if (normalizeToolNameForView(message.tool.name) === 'ExitPlanMode') return false;

    // An unanswered permission, question or credential request owns interactive
    // controls; ordinary tool disclosure must never conceal those controls.
    return message.tool.permission?.status !== 'pending';
}
