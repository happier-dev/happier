import type { ReducerMessage, ReducerState } from "../reducer.js";
import { normalizeTranscriptBlockIndex, normalizeTranscriptSeq } from "../../messages/transcriptOrdering.js";

import { isOlderStreamSegmentSnapshot } from "./streamSegmentMeta.js";

function shouldApplyStreamSegmentSnapshotUpdate(args: Readonly<{
    prev: ReducerMessage;
    nextMeta: unknown;
    nextSeq: number | null;
}>): boolean {
    const prevSeq = normalizeTranscriptSeq(args.prev.seq);
    if (prevSeq !== null && args.nextSeq !== null && args.nextSeq < prevSeq) {
        return false;
    }

    return !isOlderStreamSegmentSnapshot(args.nextMeta, args.prev.meta);
}

export function upsertStreamSegmentSnapshotMessage(args: Readonly<{
    state: ReducerState;
    allocateId: () => string;
    localId: string;
    realID: string;
    createdAt: number;
    seq: unknown;
    transcriptBlockIndex?: number | null;
    isThinking: boolean;
    text: string;
    meta: unknown;
    markChanged: (messageId: string) => void;
    onCreate?: (message: ReducerMessage) => void;
    onPlaceChanged?: (message: ReducerMessage) => void;
}>): Readonly<{ messageId: string | null; didCreate: boolean; accepted: boolean }> {
    const existingId = args.state.localIds.get(args.localId) ?? null;
    const nextText = args.text;
    const nextSeq = normalizeTranscriptSeq(args.seq);
    const nextBlockIndex = normalizeTranscriptBlockIndex(args.transcriptBlockIndex);

    if (existingId) {
        const prev = args.state.messages.get(existingId) ?? null;
        if (!prev || prev.role !== 'agent' || Boolean(prev.isThinking) !== args.isThinking) {
            return { messageId: null, didCreate: false, accepted: false };
        }
        const accepted = shouldApplyStreamSegmentSnapshotUpdate({ prev, nextMeta: args.meta, nextSeq });
        // The first stored snapshot can supply identity even when live text has overtaken it.
        if (nextSeq !== null && (prev.seq === null || (accepted && nextSeq > prev.seq))) {
            prev.seq = nextSeq;
            prev.realID = args.realID;
            args.onPlaceChanged?.(prev);
            args.markChanged(existingId);
        }
        if (accepted && (prev.text !== nextText || prev.meta !== args.meta ||
            (prev.transcriptBlockIndex == null && nextBlockIndex !== null))) {
            prev.text = nextText;
            if (nextBlockIndex !== null) prev.transcriptBlockIndex ??= nextBlockIndex;
            prev.meta = args.meta as typeof prev.meta;
            args.markChanged(existingId);
        }
        return { messageId: existingId, didCreate: false, accepted };
    }

    const mid = args.allocateId();
    const message: ReducerMessage = {
        id: mid,
        realID: args.realID,
        seq: nextSeq,
        transcriptBlockIndex: nextBlockIndex,
        localId: args.localId,
        role: 'agent',
        createdAt: args.createdAt,
        text: nextText,
        isThinking: args.isThinking,
        tool: null,
        event: null,
        meta: args.meta as any,
    };
    args.state.messages.set(mid, message);
    args.state.localIds.set(args.localId, mid);
    args.markChanged(mid);
    args.onCreate?.(message);
    return { messageId: mid, didCreate: true, accepted: true };
}
