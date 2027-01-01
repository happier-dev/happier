import { ActionFailureCauseV1AnswerSchema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_OPEN_REQUEST_V1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { withSourceTranscript } from './sessionMessageInvocationApi';

/** Resume for a Session that runs on someone else's computer: the request waits at the Home, as a message to it would. */
export async function enqueueSessionOpenRequest({ accountLifetime, sessionId }: Readonly<{
    accountLifetime: Pick<ServerAccountScopeLifetime, 'scope' | 'isCurrent'>;
    sessionId: string;
}>): Promise<Readonly<{ ok: true; localId: string }> | ActionExecuteFailure> {
    const { scope, isCurrent } = accountLifetime;
    return withSourceTranscript({ scope, sessionId, isCurrent }, async ({ authority, guard, encryption, mode }) => {
        const content = mode === 'e2ee' && encryption
            ? { ciphertext: await encryption.encryptRaw(SESSION_OPEN_REQUEST_V1, 1) }
            : { content: { t: 'plain', v: SESSION_OPEN_REQUEST_V1 } };
        guard.check();
        const localId = randomUUID();
        const response = await authority.request(`/v2/sessions/${encodeURIComponent(sessionId)}/pending`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: guard.signal,
            body: JSON.stringify({ localId, ...content, messageRole: 'user',
                requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true }),
        }, { retry: 'none' });
        if (response.ok) return { ok: true, localId };
        const refusal: unknown = await response.json().catch(() => null);
        const read = (key: string): unknown => refusal && typeof refusal === 'object' ? Reflect.get(refusal, key) : undefined;
        const named = [read('code'), read('error')].find((value): value is string => typeof value === 'string');
        const errorCode = named ?? 'action_failed';
        const failureCause = ActionFailureCauseV1AnswerSchema.safeParse(read('failureCause'));
        return { ok: false, errorCode, error: errorCode, ...(failureCause.success ? { failureCause: failureCause.data } : {}) };
    });
}
