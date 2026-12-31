import {
    SEND_CHANNEL_ANSWER_ACTION_REF,
    SendChannelAnswerInputV1Schema,
    SendChannelAnswerPreviewV1Schema,
    SendChannelAnswerResultV1Schema,
} from '@happier-dev/channels-protocol/v1';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { SessionApprovalConsentRowV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { readSessionInstructionsV1 } from '@happier-dev/protocol/sessions/context/sessionInstructionsV1';
import type { Message, ToolCall } from '@happier-dev/session-core/messages';

import {
    isRecord,
    readHappierActionExecuteActionId,
    readHappierActionToolPayload,
    readHappierActionToolResultCandidates,
} from '@/components/sessions/transcript/references/happierActionToolResult';

/** An answer an agent wants to send to somebody outside: who gets it, from which account, and its words. */
export type ChannelAnswer = Readonly<{
    to: string | null;
    /** The sending account at the channel, then the person it belongs to. */
    from: readonly string[];
    /** What the person outside asked, and the channel it came through; null where nobody recorded it. */
    question: string | null;
    channel: string | null;
    /** The sentence that permitted an answer without another question, when the Action recorded it. */
    consentSentence?: string;
    text: string;
}>;

function readText(input: unknown): string | null {
    return isRecord(input) && typeof input.text === 'string' && input.text.trim() ? input.text : null;
}

/** Null for every request that isn't such an answer. Its words are the ones the person sent, once they did. */
export function readChannelAnswerApproval(request: ApprovalRequest | TargetActionApprovalRequestV1 | null): ChannelAnswer | null {
    if (!request || !('kind' in request) || request.kind !== 'plugin_target_action'
        || request.qualifiedActionId !== SEND_CHANNEL_ANSWER_ACTION_REF) return null;
    const preparation = request.approvalPreparation;
    const preview = SendChannelAnswerPreviewV1Schema.safeParse(isRecord(preparation) ? preparation.preview : undefined);
    if (!preview.success) return null;
    const { from, to, question, channel, text } = preview.data;
    return {
        to: to.conversationName,
        from: [from.accountName, from.ownerName].filter((name): name is string => name !== null),
        question,
        channel,
        text: readText(request.decision?.narrowedInput) ?? text,
    };
}

export function isChannelAnswerCall(tool: Pick<ToolCall, 'name' | 'input'>): boolean {
    return readHappierActionExecuteActionId(tool.name, tool.input,
        (id): id is typeof SEND_CHANNEL_ANSWER_ACTION_REF => id === SEND_CHANNEL_ANSWER_ACTION_REF) !== null;
}

/** A row of the conversation that is such an answer, whatever became of it: it keeps its place when it is sent. */
export function isChannelAnswerMessage(message: Message): boolean {
    return message.kind === 'tool-call' && isChannelAnswerCall(message.tool);
}

/** The request the person decides for this answer; null when it needed none. */
export function readAnswerApprovalArtifactId(tool: ToolCall): string | null {
    if (tool.state !== 'completed' || !isChannelAnswerCall(tool)) return null;
    for (const said of readHappierActionToolResultCandidates(tool.result, tool.input).filter(isRecord)) {
        const asked = ActionApprovalRequestCreatedResultSchema.safeParse('result' in said ? said.result : said);
        if (asked.success && asked.data.actionId === SEND_CHANNEL_ANSWER_ACTION_REF) return asked.data.artifactId;
    }
    return null;
}

/** The typed facts of an answer that went out because the person allowed it for this Session. */
export function readAnswerSentByItselfFacts(tool: ToolCall): ChannelAnswer | null {
    if (tool.state !== 'completed' || !isChannelAnswerCall(tool)) return null;
    const said = readHappierActionToolResultCandidates(tool.result, tool.input).filter(isRecord);
    if (!said.some(record => record.allowedInSession === true)) return null;
    for (const record of said) {
        const parsed = SendChannelAnswerResultV1Schema.safeParse('result' in record ? record.result : record);
        if (parsed.success) {
            const { answer } = parsed.data;
            return {
                to: answer.to.conversationName,
                from: [answer.from.accountName, answer.from.ownerName].filter((name): name is string => name !== null),
                question: answer.question,
                channel: answer.channel,
                ...(answer.consentSentence === undefined ? {} : { consentSentence: answer.consentSentence }),
                text: answer.text,
            };
        }
    }
    return null;
}

/** The words of a typed answer that went out by Session consent; null for any other call. */
export function readAnswerSentByItself(tool: ToolCall): string | null {
    return readAnswerSentByItselfFacts(tool)?.text ?? null;
}

/** The person's Allow for this Session still stands. */
export function allowsAnswersWithoutAsking(rows: readonly SessionApprovalConsentRowV1[]): boolean {
    return rows.some(row => row.actionId === SEND_CHANNEL_ANSWER_ACTION_REF && row.audience === 'agent' && row.mode === 'allowed');
}

/** The sentence the person allowed, and whether this Session answers somebody outside at all. */
export function readAnswerInstructions(metadata: unknown): Readonly<{ sentence: string | null; answersOutside: boolean }> {
    const entries = readSessionInstructionsV1(metadata);
    return {
        sentence: entries.find(entry => entry.id === 'session.answer_consent_instructions')?.text ?? null,
        answersOutside: entries.length > 0,
    };
}
