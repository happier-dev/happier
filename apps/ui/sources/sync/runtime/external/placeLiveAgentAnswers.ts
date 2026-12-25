import { EXTERNAL_SESSION_HISTORICAL_IMPORT_LOCAL_ID_PREFIX } from '@happier-dev/protocol/sessions/external/historicalImportIdentity';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { readStreamSegmentMetaV1 } from '@happier-dev/session-core/reducer';

import type { SessionMessages } from '@/sync/store/domains/messages';

type ShownTranscript = Pick<SessionMessages, 'messageIdsOldestFirst' | 'messagesById' | 'reducerState'>;

function readAnswerText(message: NormalizedMessage): string | null {
    return message.role === 'agent' && !message.isSidechain && message.content.length === 1 && message.content[0]?.type === 'text'
        ? message.content[0].text.trim() : null;
}

/** The Agent's own message that has taken the place of a live row. */
function readClaim(meta: NormalizedMessage['meta']): string | null {
    const source = meta?.happierStreamSegmentV1?.sourceMessageId;
    return source?.startsWith(EXTERNAL_SESSION_HISTORICAL_IMPORT_LOCAL_ID_PREFIX) ? source : null;
}

/** A piece of an answer still being written: never stored, so it has no place in the Home's order. */
export function isLiveAgentAnswer(message: Readonly<{ seq?: number | null; sidechainId?: string | null; meta?: unknown }>): boolean {
    return message.seq == null && !message.sidechainId && readStreamSegmentMetaV1(message.meta)?.segmentKind === 'assistant';
}

/**
 * Live pieces and the Agent's own conversation name the same answer differently, and not every
 * Agent gives its live pieces a native id. The text decides: one is the beginning of the other.
 */
export function placeLiveAgentAnswers(messages: readonly NormalizedMessage[], shown: ShownTranscript | undefined): NormalizedMessage[] {
    if (!shown) return messages.slice();
    let rows: { ids: Set<string>; claimed: Map<string, string>; open: { localId: string; text: string }[] } | null = null;
    const readRows = () => {
        rows = { ids: new Set(), claimed: new Map(), open: [] };
        for (const id of shown.messageIdsOldestFirst) {
            const row = shown.messagesById[id];
            if (row?.kind !== 'agent-text' || row.isThinking) continue;
            if (row.realID) rows.ids.add(row.realID);
            if (!row.localId || !isLiveAgentAnswer(row)) continue;
            const claim = readClaim(row.meta);
            if (claim) rows.claimed.set(claim, row.localId);
            else rows.open.push({ localId: row.localId, text: row.text.trim() });
        }
        return rows;
    };
    return messages.flatMap((message): NormalizedMessage[] => {
        const text = readAnswerText(message);
        if (!text) return isLiveAgentAnswer(message) ? [] : [message];

        if (!isLiveAgentAnswer(message)) {
            const { ids, claimed, open } = rows ?? readRows();
            if (ids.has(message.id)) return [message];
            const index = claimed.has(message.id) ? -1 : open.findIndex((row) => text.startsWith(row.text) || row.text.startsWith(text));
            const localId = claimed.get(message.id) ?? open.splice(index, index < 0 ? 0 : 1)[0]?.localId;
            return [localId ? { ...message, localId, meta: { ...message.meta, happierStreamSegmentV1: {
                v: 1, segmentKind: 'assistant', segmentLocalId: localId, segmentState: 'complete', sourceMessageId: message.id,
            } } } : message];
        }

        const knownId = message.localId ? shown.reducerState.localIds.get(message.localId) : undefined;
        const known = knownId ? shown.messagesById[knownId] : undefined;
        if (known) {
            if (known.kind !== 'agent-text' || !readClaim(known.meta)) return [message];
            return known.text.trim().startsWith(text) ? [] : [{ ...message, meta: known.meta }];
        }
        // First piece of an answer the page may already show from the Agent's conversation: only after the last question.
        for (let index = shown.messageIdsOldestFirst.length - 1; index >= 0; index -= 1) {
            const row = shown.messagesById[shown.messageIdsOldestFirst[index]!];
            if (row?.kind === 'user-text') break;
            if (row?.kind !== 'agent-text' || row.isThinking || !row.realID || isLiveAgentAnswer(row)) continue;
            const rowText = row.text.trim();
            if (rowText.startsWith(text)) return [];
            if (text.startsWith(rowText)) return [{ ...message, id: row.realID, localId: row.localId, meta: row.meta, isAuthoritativeUpdate: true }];
        }
        return [message];
    });
}
