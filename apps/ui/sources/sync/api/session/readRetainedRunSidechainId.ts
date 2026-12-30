import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { readParticipantRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { withSourceTranscript } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { openNamedSessionMessages, readStoredSessionRawRecordSync } from '@/sync/runtime/readStoredSessionContent';

const sessionMessagesPageAnswer = answerReader(SessionMessagesPageV1Schema);

/** Find the stored transcript address from the Run's own initial input. */
export async function readRetainedRunSidechainId(input: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    runId: string;
    signal: AbortSignal;
    isCurrent: () => boolean;
}>): Promise<string | null> {
    try {
        return await withSourceTranscript(input, async ({ authority, guard, mode, encryption }) => {
            const response = await authority.request(buildSessionMessagesPath({
                sessionId: input.sessionId,
                scope: 'all',
                targetExecutionRunId: input.runId,
                role: 'user',
                afterSeq: 0,
                limit: 1,
            }), { method: 'GET', signal: guard.signal }, { retry: 'none' });
            guard.check();
            if (!response.ok) return null;
            const payload: unknown = await response.json();
            guard.check();
            const page = sessionMessagesPageAnswer.safeParse(payload);
            const row = page.success ? page.data.messages[0] : undefined;
            if (!row?.sidechainId) return null;
            const [opened] = await openNamedSessionMessages(
                mode === 'plain' ? { mode } : { mode, encryption }, [row], guard.signal);
            guard.check();
            const raw = opened?.status === 'ready' ? readStoredSessionRawRecordSync(opened.value) : null;
            if (raw?.role !== 'user') return null;
            // The opened message must confirm which Run it belongs to.
            const recipient = readParticipantRecipientRoutingIdentityV1(raw.meta, 'stored');
            return recipient?.kind === 'execution_run' && recipient.runId === input.runId
                ? row.sidechainId : null;
        });
    } catch {
        return null;
    }
}
