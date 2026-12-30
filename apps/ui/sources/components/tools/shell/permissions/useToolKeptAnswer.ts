import type { ToolCall } from '@happier-dev/session-core/messages';

import { useTranscriptKeptAnswer } from '@/components/sessions/transcript/source/waitingAnswers';
import type { SessionTranscriptSource } from '@/components/sessions/transcript/source/types';
import { resolvePermissionRequestId } from '@/components/tools/renderers/core/resolvePermissionRequestId';

export type ToolKeptAnswer = Readonly<{
    /** The Home keeps the answer for the computer: the row shows it and asks nothing. */
    waits: boolean;
    /** Kept too long: the request ended first. The row shows the answer and that the agent never got it. */
    notSent: boolean;
    /** A question, plan or confirmation says that in its body, so the body stays open; a permission says it below the row. */
    notSentInBody: boolean;
    /** That line also says how the request ended, so nothing else on the row says "Canceled". */
    saysHowItEnded: boolean;
}>;

/** The answer to this call's request that went through the Home instead of straight to the agent. */
export function useToolKeptAnswer(source: Pick<SessionTranscriptSource, 'useRetainedAnswer' | 'useWaitingAnswer'>, tool: ToolCall): ToolKeptAnswer {
    const { permission } = tool;
    const open = permission?.status === 'pending' && tool.state === 'running';
    const id = permission && (open || permission.status !== 'pending') ? resolvePermissionRequestId(tool) : null;
    const { waitingAnswer, unsentAnswer } = useTranscriptKeptAnswer(source, id
        ? { id, turnId: permission?.turnId?.trim() || undefined, createdAt: permission?.requestCreatedAt } : null, open);
    const notSent = unsentAnswer !== null;
    return { waits: waitingAnswer !== null, notSent, notSentInBody: notSent && permission?.kind === 'user_action',
        saysHowItEnded: notSent && permission?.status === 'canceled' };
}
