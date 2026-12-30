import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { SessionOpenDestination } from '@happier-dev/protocol/actions/sessionOpenDestination';
import { SESSION_MESSAGE_NOT_FOUND_ERROR } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { readSessionTranscriptForAction } from '@/sync/api/session/sessionTranscriptActions';
import { sessionExecutionRunGet } from '../sessionExecutionRuns';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from './actionAccountContext';

type Refusal = Readonly<{ ok: false; errorCode: string; error: string }>;
const refuse = (errorCode: string, error = errorCode): Refusal => ({ ok: false, errorCode, error });

/**
 * Null when the named Run or message is there for this person to see. Asked once, before the screen changes,
 * so a caller never says that something is open when its page would say that it is gone.
 */
export async function refuseMissingSessionOpenDestination(request: Readonly<{
    destination?: SessionOpenDestination; sessionId: string; serverId: string;
    account: LazyActionAccountContext | undefined; context: ActionExecutorContext; signal?: AbortSignal;
}>): Promise<Refusal | null> {
    const { destination, sessionId, serverId, context, signal } = request;
    if (!destination || destination.kind === 'scmReview' || destination.kind === 'work') return null;
    const captured = request.account ? undefined : await captureLazyActionAccountContext(serverId, signal);
    try {
        const account = request.account ?? captured!;
        if (destination.kind === 'run') {
            const read = await sessionExecutionRunGet(sessionId, { runId: destination.runId }, { serverId, account, context, signal });
            return 'run' in read ? null : refuse(read.errorCode ?? 'execution_run_failed', read.error);
        }
        // The text stays in this app: the caller only learns whether the message is there.
        const read = await readSessionTranscriptForAction({ context, sessionId, cursor: String(destination.seq - 1), direction: 'after', limit: 1,
            includeTools: true, includeReasoning: true, includeEvents: true, signal }, { serverId: account.serverId, accountId: account.accountId });
        if (!read.ok) return refuse(read.errorCode, read.errorMessage);
        return read.items[0]?.seq === destination.seq ? null : refuse(SESSION_MESSAGE_NOT_FOUND_ERROR);
    } finally {
        captured?.dispose();
    }
}
