import type { Message } from "@happier-dev/session-core/messages";
import { isSessionFollowWakeEventLocalId } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { readHostFollowInputMeta } from '@/sync/domains/session/input/hostAuthoredInput';

export {
    resolveTranscriptEventEmphasisByMessageId,
    type TranscriptEventEmphasis,
    type TranscriptEventEmphasisByMessageId,
} from '@/sync/domains/session/input/transcriptEventEmphasis';

export type TranscriptHostWakeCountByMessageId = Readonly<Record<string, number>>;

const EMPTY_TRANSCRIPT_HOST_WAKE_COUNT_BY_MESSAGE_ID: TranscriptHostWakeCountByMessageId = Object.freeze({});

type CachedHostWakeScan = {
    messages: (Message | undefined)[];
    relevant: Uint8Array;
    result: TranscriptHostWakeCountByMessageId;
};

const hostWakeCacheByIds = new WeakMap<readonly string[], CachedHostWakeScan>();

function isHostWakeRelevantMessage(message: Message | undefined): boolean {
    if (!message) return false;
    if (message.kind === 'agent-event') return true;
    return message.kind === 'user-text'
        && message.followDeliveryProjection?.status === 'woke'
        && Boolean(readHostFollowInputMeta(message.meta));
}

/**
 * Adjacency never proves acceptance. Count only original inputs or legacy
 * batches whose canonical server projection proves a wake, with one presenter
 * for a consecutive update run and exact input/batch correlation to its cards.
 */
export function resolveTranscriptHostWakeCountByMessageId(input: Readonly<{
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
}>): TranscriptHostWakeCountByMessageId {
    const len = input.messageIdsOldestFirst.length;
    if (len === 0) return EMPTY_TRANSCRIPT_HOST_WAKE_COUNT_BY_MESSAGE_ID;

    const cached = hostWakeCacheByIds.get(input.messageIdsOldestFirst);
    if (cached && cached.messages.length === len) {
        let relevantChanged = false;
        for (let i = 0; i < len; i += 1) {
            const message = input.messagesById[input.messageIdsOldestFirst[i]!];
            if (message === cached.messages[i]) continue;
            const prevRelevant = cached.relevant[i] === 1;
            const nextRelevant = isHostWakeRelevantMessage(message);
            cached.messages[i] = message;
            cached.relevant[i] = nextRelevant ? 1 : 0;
            if (prevRelevant || nextRelevant) {
                relevantChanged = true;
            }
        }
        if (!relevantChanged) {
            return cached.result;
        }
    }
    let acceptedBatches: Set<string> | null = null;
    let cardByInputId: Map<string, string> | null = null;
    let workerUpdatesWithBatch: Array<Readonly<{ messageId: string; batchId: string }>> | null = null;
    let originalRuns: Array<Extract<Message, { kind: 'user-text' }>[]> | null = null;
    let currentRun: Extract<Message, { kind: 'user-text' }>[] | null = null;

    for (let index = 0; index < input.messageIdsOldestFirst.length; index += 1) {
        const messageId = input.messageIdsOldestFirst[index]!;
        const message = input.messagesById[messageId];
        if (!message) {
            if (currentRun) {
                (originalRuns ??= []).push(currentRun);
                currentRun = null;
            }
            continue;
        }

        if (message.kind === 'agent-event') {
            if (
                isSessionFollowWakeEventLocalId(message.localId)
                && 'followDeliveryProjection' in message
                && message.followDeliveryProjection?.status === 'woke'
            ) {
                (acceptedBatches ??= new Set()).add(message.localId);
            }
            if (message.event.type === 'worker-update') {
                if (message.event.followInputLocalId) {
                    cardByInputId ??= new Map();
                    if (!cardByInputId.has(message.event.followInputLocalId)) {
                        cardByInputId.set(message.event.followInputLocalId, message.id);
                    }
                }
                if (message.event.followWakeEventLocalId) {
                    (workerUpdatesWithBatch ??= []).push({
                        messageId,
                        batchId: message.event.followWakeEventLocalId,
                    });
                }
            } else if (currentRun) {
                (originalRuns ??= []).push(currentRun);
                currentRun = null;
            }
            continue;
        }

        if (
            message.kind === 'user-text'
            && message.followDeliveryProjection?.status === 'woke'
            && readHostFollowInputMeta(message.meta)
        ) {
            (currentRun ??= []).push(message);
            continue;
        }

        if (currentRun) {
            (originalRuns ??= []).push(currentRun);
            currentRun = null;
        }
    }

    if (currentRun) {
        (originalRuns ??= []).push(currentRun);
    }

    if (!acceptedBatches && !originalRuns) {
        const messages = new Array<Message | undefined>(len);
        const relevant = new Uint8Array(len);
        for (let i = 0; i < len; i += 1) {
            const msg = input.messagesById[input.messageIdsOldestFirst[i]!];
            messages[i] = msg;
            if (msg?.kind === 'agent-event') relevant[i] = 1;
        }
        hostWakeCacheByIds.set(input.messageIdsOldestFirst, {
            messages,
            relevant,
            result: EMPTY_TRANSCRIPT_HOST_WAKE_COUNT_BY_MESSAGE_ID,
        });
        return EMPTY_TRANSCRIPT_HOST_WAKE_COUNT_BY_MESSAGE_ID;
    }

    let counts: Record<string, number> | null = null;
    if (acceptedBatches && workerUpdatesWithBatch) {
        const openerByBatch = new Map<string, string>();
        for (const item of workerUpdatesWithBatch) {
            if (!acceptedBatches.has(item.batchId)) continue;
            counts ??= {};
            const openerId = openerByBatch.get(item.batchId);
            if (!openerId) {
                openerByBatch.set(item.batchId, item.messageId);
                counts[item.messageId] = 1;
            } else {
                counts[openerId] = (counts[openerId] ?? 0) + 1;
            }
        }
    }

    if (originalRuns) {
        for (const originals of originalRuns) {
            let cardId: string | undefined;
            if (cardByInputId) {
                for (const message of originals) {
                    if (message.localId) {
                        const found = cardByInputId.get(message.localId);
                        if (found) {
                            cardId = found;
                            break;
                        }
                    }
                }
            }
            counts ??= {};
            const noticeId = cardId ?? originals[0]!.id;
            counts[noticeId] = (counts[noticeId] ?? 0) + originals.length;
        }
    }

    const finalResult = counts ?? EMPTY_TRANSCRIPT_HOST_WAKE_COUNT_BY_MESSAGE_ID;
    const messages = new Array<Message | undefined>(len);
    const relevant = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
        const msg = input.messagesById[input.messageIdsOldestFirst[i]!];
        messages[i] = msg;
        if (isHostWakeRelevantMessage(msg)) relevant[i] = 1;
    }
    hostWakeCacheByIds.set(input.messageIdsOldestFirst, {
        messages,
        relevant,
        result: finalResult,
    });
    return finalResult;
}
