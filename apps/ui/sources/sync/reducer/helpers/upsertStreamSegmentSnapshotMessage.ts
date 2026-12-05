import type { ReducerMessage, ReducerState } from '../reducer';
import { normalizeTranscriptBlockIndex, normalizeTranscriptSeq } from '../../domains/messages/transcriptOrdering';

import { readStreamSegmentMetaV1 } from './streamSegmentMeta';

function shouldApplyStreamSegmentSnapshotContent(
    prev: ReducerMessage,
    nextMeta: ReducerMessage['meta'],
    nextIsDurable: boolean,
): boolean {
    const previous = readStreamSegmentMetaV1(prev.meta);
    const incoming = readStreamSegmentMetaV1(nextMeta);
    const prevTerminal = previous?.segmentState === 'complete' || previous?.segmentState === 'interrupted';
    const nextTerminal = incoming?.segmentState === 'complete' || incoming?.segmentState === 'interrupted';

    if (prevTerminal && (!nextTerminal || (prev.seq !== null && !nextIsDurable))) {
        return false;
    }
    // Completion from storage supersedes a streaming preview, even if a live frame has a later timestamp.
    if (nextIsDurable && nextTerminal && (!prevTerminal || prev.seq === null)) {
        return true;
    }

    const prevUpdatedAtMs = previous?.updatedAtMs ?? null;
    const nextUpdatedAtMs = incoming?.updatedAtMs ?? null;
    return prevUpdatedAtMs === null || nextUpdatedAtMs === null || nextUpdatedAtMs >= prevUpdatedAtMs;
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
    meta: ReducerMessage['meta'];
    markChanged: (messageId: string) => void;
    onCreate?: (message: ReducerMessage) => void;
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
        const prevSeq = normalizeTranscriptSeq(prev.seq);
        if (prevSeq !== null && nextSeq !== null && nextSeq < prevSeq) {
            return { messageId: existingId, didCreate: false, accepted: false };
        }

        const applyContent = shouldApplyStreamSegmentSnapshotContent(prev, args.meta, nextSeq !== null);
        // A checkpoint can establish the server identity while newer live text is still displayed.
        const applySequence = nextSeq !== null && (prevSeq === null || (applyContent && nextSeq > prevSeq));
        const applyBlockIndex = (applyContent || applySequence) && prev.transcriptBlockIndex == null && nextBlockIndex !== null;
        const contentChanged = applyContent && (prev.text !== nextText || prev.meta !== args.meta);
        if (contentChanged) {
            prev.text = nextText;
            prev.meta = args.meta;
        }
        if (applySequence) {
            prev.seq = nextSeq;
            prev.realID = args.realID;
        }
        if (applyBlockIndex) {
            prev.transcriptBlockIndex = nextBlockIndex;
        }
        if (contentChanged || applySequence || applyBlockIndex) {
            args.markChanged(existingId);
        }
        return { messageId: existingId, didCreate: false, accepted: applyContent };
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
        meta: args.meta,
    };
    args.state.messages.set(mid, message);
    args.state.localIds.set(args.localId, mid);
    args.markChanged(mid);
    args.onCreate?.(message);
    return { messageId: mid, didCreate: true, accepted: true };
}
