import * as React from 'react';

import { listWaitingSessionAnswerIds, readRetainedSessionAnswerMessage, type RetainedSessionAnswer, type SessionAnswerRequest, type WaitingSessionAnswer } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { useStorage } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionViewerSourceAccountScope } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import type { SessionTranscriptSource } from './types';
import type { PendingNativeAnswerContent } from '@/sync/domains/state/storageTypes';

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
    source: Pick<SessionTranscriptSource, 'useWaitingAnswerIds'>,
    requests: readonly PendingPermissionRequest[],
): readonly PendingPermissionRequest[] {
    const answeredIds = source.useWaitingAnswerIds?.(requests) ?? NO_IDS;
    return React.useMemo(() => withoutAnswered(requests, answeredIds), [answeredIds, requests]);
}

export function useSessionRetainedAnswer(sessionId: string, request: SessionAnswerRequest | null): RetainedSessionAnswer | null {
    const id = normalizeSessionId(sessionId);
    const scope = useSessionViewerSourceAccountScope();
    const row = useStorage(state => readRetainedSessionAnswerMessage(state.sessionPending[id], request, scope),
        { sessionPending: request ? [id] : NO_IDS });
    return React.useMemo(() => row?.pendingNativeAnswer ? {
        state: 'discardedAt' in row ? 'notSent' : 'waiting',
        answer: row.pendingNativeAnswer,
    } : null, [row]);
}

/** Transcript providers keep their hooks for the lifetime of a mounted card. */
export function useTranscriptRetainedAnswer(
    source: Pick<SessionTranscriptSource, 'useRetainedAnswer' | 'useWaitingAnswer'>,
    request: SessionAnswerRequest | null,
): RetainedSessionAnswer | null {
    if (source.useRetainedAnswer) return source.useRetainedAnswer(request);
    const answer = source.useWaitingAnswer?.(request);
    return answer && answer !== 'loading' ? { state: 'waiting', answer } : null;
}

/** What the Home did with the answer to a card's request: it waits while the request is open, and stays unsent once that ended first. */
export function useTranscriptKeptAnswer(
    source: Pick<SessionTranscriptSource, 'useRetainedAnswer' | 'useWaitingAnswer'>,
    request: SessionAnswerRequest | null,
    open: boolean,
): Readonly<{ waitingAnswer: WaitingSessionAnswer | null; unsentAnswer: PendingNativeAnswerContent | null }> {
    const waitingAnswer = source.useWaitingAnswer?.(open ? request : null) ?? null;
    const retained = useTranscriptRetainedAnswer(source, open ? null : request);
    return { waitingAnswer, unsentAnswer: retained?.state === 'notSent' ? retained.answer : null };
}
