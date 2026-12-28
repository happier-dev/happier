import * as React from 'react';

import type { AgentId } from '@/agents/registry/registryCore';
import type { Message } from "@happier-dev/session-core/messages";

import {
    buildSessionTranscriptAgentAttributionIndex,
    EMPTY_SESSION_TRANSCRIPT_AGENT_ATTRIBUTION_INDEX,
    resolveHistoricalAgentIdAtSeq,
    type SessionTranscriptAgentAttributionIndex,
} from "@happier-dev/session-core/messages";

import type { TranscriptForkMessageMetadataById } from '../chatListTypes';
import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';

type TranscriptAttribution =
    | SessionTranscriptAgentAttributionIndex
    | Readonly<{ byOrigin: ReadonlyMap<string, SessionTranscriptAgentAttributionIndex> }>;

/**
 * Transcript-scoped: the divider boundary index, built once at the transcript
 * root. Rows never rebuild it.
 */
const SessionTranscriptAgentAttributionIndexContext =
    React.createContext<TranscriptAttribution>(
        EMPTY_SESSION_TRANSCRIPT_AGENT_ATTRIBUTION_INDEX,
    );

/**
 * Row-scoped: the sequence of the transcript row currently rendering. Tool rows
 * publish it once; every consumer beneath them reads it instead of receiving a
 * seq prop through six intermediate components. `null` means "no row identity
 * here", which resolves neutral.
 */
const TranscriptRowSeqContext = React.createContext<number | null>(null);

export const SessionTranscriptAgentAttributionProvider =
    SessionTranscriptAgentAttributionIndexContext.Provider;

export const TranscriptRowSeqProvider = TranscriptRowSeqContext.Provider;

/** The existing row owner supplies transcript ordering to its presentation consumers. */
export function useTranscriptRowSeq(): number | null {
    return React.useContext(TranscriptRowSeqContext);
}

/**
 * Builds the transcript-root context only when the ordered divider boundaries
 * change. A streamed row still replaces the message map, but cannot make every
 * historical-attribution consumer re-render unless it changes those boundaries.
 */
export function useSessionTranscriptAgentAttributionIndexForMessages(
    messagesById: Readonly<Record<string, Message>>,
    messageIdsOldestFirst: readonly string[],
    forkMessageMetadataById?: TranscriptForkMessageMetadataById | null,
): TranscriptAttribution {
    const [index, boundarySignature] = React.useMemo((): [TranscriptAttribution, string] => {
        if (!forkMessageMetadataById) {
            const index = buildSessionTranscriptAgentAttributionIndex(messageIdsOldestFirst.map(id => messagesById[id]));
            return [index, JSON.stringify(index)];
        }

        // A replay combines independent Session sequences. Only the dividers
        // from the row's own Session can interpret its sequence.
        const messagesByOrigin = new Map<string, Message[]>();
        for (const id of messageIdsOldestFirst) {
            const message = messagesById[id];
            if (message?.kind !== 'agent-event') continue;
            const origin = forkMessageMetadataById[id]?.originSessionId;
            if (origin === undefined) continue;
            const messages = messagesByOrigin.get(origin);
            if (messages) messages.push(message);
            else messagesByOrigin.set(origin, [message]);
        }
        const byOrigin = new Map<string, SessionTranscriptAgentAttributionIndex>();
        for (const origin of [...messagesByOrigin.keys()].sort()) {
            const index = buildSessionTranscriptAgentAttributionIndex(messagesByOrigin.get(origin));
            if (index.boundaries.length > 0) byOrigin.set(origin, index);
        }
        return [{ byOrigin }, JSON.stringify([...byOrigin])];
    }, [forkMessageMetadataById, messageIdsOldestFirst, messagesById]);

    // The signature includes every boundary and its origin, so a streamed row
    // with no attribution change can keep the previously published index.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return React.useMemo(() => index, [boundarySignature]);
}

export function useSessionTranscriptAgentAttributionIndex(): TranscriptAttribution {
    return React.useContext(SessionTranscriptAgentAttributionIndexContext);
}

export function resolveHistoricalTranscriptAgentId(
    index: TranscriptAttribution,
    seq: number | null | undefined,
    originSessionId: string | undefined,
): AgentId | null {
    if ('byOrigin' in index) {
        return resolveHistoricalAgentIdAtSeq(originSessionId === undefined ? undefined : index.byOrigin.get(originSessionId), seq);
    }
    return resolveHistoricalAgentIdAtSeq(index, seq);
}

/**
 * The single reader every historical consumer uses.
 *
 * Returns the Agent that produced the current row, or `null` when there is no
 * divider evidence — a Session that never switched, a row with no sequence, or
 * a surface outside the transcript. `null` keeps the caller's existing
 * live-metadata behavior, so nothing regresses for the unswitched majority.
 *
 * Pass `seq` explicitly at a surface that owns the row sequence but does not
 * sit under a {@link TranscriptRowSeqProvider}.
 */
export function useHistoricalTranscriptAgentId(seq?: number | null): AgentId | null {
    const index = useSessionTranscriptAgentAttributionIndex();
    const originSessionId = useOptionalSessionTranscriptSource()?.sessionId;
    const rowSeq = React.useContext(TranscriptRowSeqContext);
    const effectiveSeq = seq === undefined ? rowSeq : seq;
    return React.useMemo(
        () => resolveHistoricalTranscriptAgentId(index, effectiveSeq, originSessionId),
        [index, effectiveSeq, originSessionId],
    );
}
