import { resolveExecutionRunInitialInputLocalId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { readParticipantRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { SessionStoredTranscriptRowV1Schema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';

import { readSessionMessageByLocalId } from '@/sync/api/session/readSessionMessageByLocalId';
import { withSourceTranscript } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { openNamedSessionMessages, readStoredSessionRawRecordSync } from '@/sync/runtime/readStoredSessionContent';

const sessionMessageAnswer = answerReader(SessionStoredTranscriptRowV1Schema);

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
            const localId = resolveExecutionRunInitialInputLocalId(input.runId);
            const response = await readSessionMessageByLocalId(authority.request, input.sessionId, localId, guard.signal);
            guard.check();
            if (!response.ok) return null;
            const payload: unknown = await response.json();
            guard.check();
            const row = sessionMessageAnswer.safeParse(
                payload && typeof payload === 'object' && 'message' in payload ? payload.message : undefined);
            if (!row.success || row.data.localId !== localId || !row.data.sidechainId) return null;
            const [opened] = await openNamedSessionMessages(
                mode === 'plain' ? { mode } : { mode, encryption }, [row.data], guard.signal);
            guard.check();
            const raw = opened?.status === 'ready' ? readStoredSessionRawRecordSync(opened.value) : null;
            if (raw?.role !== 'user') return null;
            // A caller can supply an input local ID. The stored recipient, not the
            // shape of that ID, associates this committed message with the Run.
            const recipient = readParticipantRecipientRoutingIdentityV1(raw.meta, 'stored');
            return recipient?.kind === 'execution_run' && recipient.runId === input.runId
                ? row.data.sidechainId : null;
        });
    } catch {
        return null;
    }
}
