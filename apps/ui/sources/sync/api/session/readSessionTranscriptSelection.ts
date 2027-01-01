import { log } from '@/log';
import type { Message } from '@/sync/domains/messages/messageTypes';
import { runSessionMessagesPagePipeline, type SessionMessagesEncryption } from '@/sync/engine/sessions/sessionMessagesPagePipeline';
import { createReducer, readReducerSidechainMessages, reducer } from '@/sync/reducer/reducer';

import { buildSessionMessagesPath } from './sessionMessagesApi';

/**
 * Reads only the requested rows through the regular transcript decoder. The reducer and
 * dedupe map are private to the read, so this cannot move a live transcript cursor.
 */
export async function readSessionTranscriptSelection(params: Readonly<{
    sessionId: string;
    seqs: readonly number[];
    encryptionMode: 'plain' | 'e2ee';
    request: (path: string) => Promise<Response>;
    getSessionEncryption: (sessionId: string) => SessionMessagesEncryption | null;
    shouldContinue: () => boolean;
}>): Promise<readonly Message[]> {
    const messages: Message[] = [];
    for (const seq of new Set(params.seqs)) {
        if (!params.shouldContinue()) return [];
        if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(seq + 1)) continue;
        const beforeSeq = seq + 1;
        const scope = 'all';
        const requestPath = buildSessionMessagesPath({ sessionId: params.sessionId, scope, limit: 1, beforeSeq });
        try {
            const page = await runSessionMessagesPagePipeline({
                ...params,
                sessionEncryptionMode: params.encryptionMode,
                page: { direction: 'older', scope, limit: 1, beforeSeq, requestPath },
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
            messages.push(...reducer(state, observations, null, { mainHistoryStartLoaded: false }).messages);
            for (const sidechainId of state.sidechains.keys()) {
                messages.push(...readReducerSidechainMessages(state, sidechainId));
            }
        } catch {
            // A failed target stays unresolved in the caller, which can retry it independently.
            if (!params.shouldContinue()) return [];
        }
    }
    return messages;
}
