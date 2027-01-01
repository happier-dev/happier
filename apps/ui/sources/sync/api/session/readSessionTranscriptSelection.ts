import { log } from '@/log';
import type { Message } from '@happier-dev/session-core/messages';
import { runSessionMessagesPagePipeline, type SessionMessagesEncryption } from '@/sync/engine/sessions/sessionMessagesPagePipeline';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';

import { buildSessionMessagesPath, type SessionMessagesPageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { requestExactSessionTranscriptSequence } from './requestExactSessionTranscriptSequence';

/**
 * Reads only the requested rows through the regular transcript decoder. The reducer and
 * dedupe map are private to the read, so this cannot move a live transcript cursor.
 */
export async function readSessionTranscriptSelection(params: Readonly<{
    sessionId: string;
    seqs: readonly number[];
    agentId?: string | null;
    signal?: AbortSignal;
    encryptionMode: 'plain' | 'e2ee';
    request: (path: string) => Promise<Response>;
    getSessionEncryption: (sessionId: string) => SessionMessagesEncryption | null;
    shouldContinue: () => boolean;
}>): Promise<readonly Message[]> {
    const messages: Message[] = [];
    let supportsExactSelection = true;
    for (const seq of new Set(params.seqs)) {
        if (!params.shouldContinue()) return [];
        if (!Number.isSafeInteger(seq) || seq < 0) continue;
        const scope = 'all';
        try {
            let prefetchedPage: SessionMessagesPageV1 | undefined;
            let path: string | undefined;
            if (supportsExactSelection) {
                const exact = await requestExactSessionTranscriptSequence({
                    sessionId: params.sessionId, messageSeq: seq, request: params.request,
                });
                if (exact.status === 'missing') continue;
                if (exact.status === 'found') {
                    path = exact.path;
                    prefetchedPage = exact.page;
                } else {
                    supportsExactSelection = false;
                }
            }
            if (!params.shouldContinue()) return [];
            const beforeSeq = seq + 1;
            if (!path && !Number.isSafeInteger(beforeSeq)) continue;
            const requestPath = path ?? buildSessionMessagesPath({ sessionId: params.sessionId, scope, limit: 1, beforeSeq });
            const page = await runSessionMessagesPagePipeline({
                ...params,
                sessionEncryptionMode: params.encryptionMode,
                page: { direction: 'older', scope, limit: 1, beforeSeq: prefetchedPage ? undefined : beforeSeq, requestPath },
                prefetchedPage,
                isHistoricalSessionDemandCurrent: params.shouldContinue,
                purpose: 'older',
                lifecyclePolicy: 'suppress',
                request: async path => {
                    const response = await params.request(path);
                    if (!response.ok) throw new Error(`Could not read transcript selection (HTTP ${response.status})`);
                    return response;
                },
                sessionReceivedMessages: new Map(),
                applyMessages: () => {},
                log,
            });
            if (!params.shouldContinue()) return [];
            const observations = page.normalizedMessages.filter(message => message.seq === seq);
            if (observations.length === 0) continue;
            const state = createReducer();
            messages.push(...reducer(state, observations, null, [], { mainHistoryStartLoaded: false }).messages);
            for (const sidechainId of state.sidechains.keys()) {
                messages.push(...projectSidechainMessages(state, sidechainId));
            }
        } catch {
            // A failed target stays unresolved in the caller, which can retry it independently.
            if (!params.shouldContinue()) return [];
        }
    }
    return messages;
}
