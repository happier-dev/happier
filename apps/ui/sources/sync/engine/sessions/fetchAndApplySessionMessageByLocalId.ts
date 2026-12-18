import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { buildSessionMessageByLocalIdPath, readSessionMessageByLocalId } from '@/sync/api/session/readSessionMessageByLocalId';
import { runSessionMessagesPagePipeline, SessionMessagePageResponseError } from './sessionMessagesPagePipeline';

type PageParams = Parameters<typeof runSessionMessagesPagePipeline>[0];

/** Recover one known input without moving the transcript window or paging through a long turn. */
export async function fetchAndApplySessionMessageByLocalId(params: Omit<PageParams,
    'purpose' | 'page' | 'prefetchedPage' | 'lifecyclePolicy' | 'onMessagesPage' | 'onTaskLifecycleEvent'
> & Readonly<{ localId: string }>): Promise<void> {
    const response = await readSessionMessageByLocalId(params.request, params.sessionId, params.localId, params.signal);
    if (response.status === 404) return;
    if (!response.ok) throw new SessionMessagePageResponseError({
        code: 'http_error', stage: 'response', status: response.status,
        message: `Session input read failed (${response.status})`,
    });
    const body: unknown = await response.json();
    const message = SessionMessageV1Schema.parse(body && typeof body === 'object' && 'message' in body ? body.message : null);
    if (message.localId !== params.localId) throw new SessionMessagePageResponseError({
        code: 'invalid_response', stage: 'parse',
        message: 'Session input read returned a different input',
    });
    await runSessionMessagesPagePipeline({
        ...params,
        purpose: 'target-window',
        page: { direction: 'initial', scope: 'main',
            requestPath: buildSessionMessageByLocalIdPath(params.sessionId, params.localId) },
        prefetchedPage: { messages: [message], hasMore: false },
        lifecyclePolicy: 'suppress',
    });
}
