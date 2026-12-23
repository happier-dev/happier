import { COMPUTER_RECORDING_ACTION_IDS_V1 as recordingIds } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { settleAfterVoiceApprovalTap, showVoiceApproval } from './voiceApprovalTap';

/**
 * Starts the recording Voice asked for and answers with what was recorded, after the person's tap when it asks first.
 * A start that was sent is always followed to its answer: a call that ended meanwhile still has a recording to stop.
 */
export async function startVoiceRecording(input: Readonly<{
    scope: ServerAccountScope;
    requestId: string;
    /** Ends with the share, the call, this tool call or the person's Stop. */
    signal: AbortSignal;
    start: () => Promise<ActionExecuteResult>;
    onApprovalPending: () => void;
    onStarted: (answer: unknown) => void;
}>): Promise<ActionExecuteResult> {
    const { scope, requestId, signal } = input;
    if (signal.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    const result = await settleAfterVoiceApprovalTap({
        result: await input.start(), actionId: recordingIds.start, requestId, scope, signal,
        onPending({ artifactId }) {
            const close = showVoiceApproval(artifactId, scope);
            input.onApprovalPending();
            return close;
        },
    });
    if (result.ok) input.onStarted(result.result);
    return result;
}
