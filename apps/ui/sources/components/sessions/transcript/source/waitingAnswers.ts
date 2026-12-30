import * as React from 'react';

import { listWaitingSessionAnswerIds } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { useStorage } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionViewerSourceAccountScope } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import type { SessionTranscriptSource } from './types';

type WaitingRequest = Readonly<{ id: string; turnId?: string }>;
const NO_IDS: readonly string[] = Object.freeze([]);

/** One Session's waiting requests whose answer the Home already keeps, for a surface that has no transcript source. */
export function useSessionWaitingAnswerIds(sessionId: string, requests: readonly WaitingRequest[],
    home?: ServerAccountScope | null): readonly string[] {
    const normalizedSessionId = normalizeSessionId(sessionId);
    const viewer = useSessionViewerSourceAccountScope();
    const scope = home === undefined ? viewer : home;
    const key = useStorage(
        state => JSON.stringify(listWaitingSessionAnswerIds(state.sessionPending[normalizedSessionId]?.messages, requests, scope)),
        { sessionPending: requests.length > 0 ? [normalizedSessionId] : NO_IDS },
    );
    return React.useMemo(() => key === '[]' ? NO_IDS : JSON.parse(key) as readonly string[], [key]);
}

/** The requests that still wait for the person; the list itself while the Home keeps none of their answers. */
export function withoutAnswered<Request extends WaitingRequest>(requests: readonly Request[], answeredIds: readonly string[]): readonly Request[] {
    return answeredIds.length === 0 ? requests : requests.filter(request => !answeredIds.includes(request.id));
}

/** A source's requests that still wait for the person. */
export function useUnansweredRequests(
    source: Pick<SessionTranscriptSource, 'useWaitingAnswerIds'>, requests: readonly PendingPermissionRequest[],
): readonly PendingPermissionRequest[] {
    const answeredIds = source.useWaitingAnswerIds?.(requests) ?? NO_IDS;
    return React.useMemo(() => withoutAnswered(requests, answeredIds), [answeredIds, requests]);
}
