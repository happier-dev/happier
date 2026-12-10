import type { NormalizedMessage } from "@happier-dev/session-core/raw";
import {
    getSessionSurfaceVisibilitySnapshot,
    isSessionSurfaceVisible,
} from '@/sync/domains/session/sessionSurfaceVisibility';
import { markStreamingMessagesAppliedForSessionUiTelemetry } from '@/sync/runtime/performance/sessionUiTelemetry';
import { recordRealtimeFanoutCoalescerActivity } from '@/sync/runtime/performance/realtimeFanoutTelemetry';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { socketApplyFrame, type SocketApplyFrameScheduler } from './socketApplyFrame';

export type SessionMessageApplyCoalescerConfig = Readonly<{
    enabled: boolean;
    windowMs: number;
    maxBatchSize: number;
}>;

export type SessionMessageApplyCallbacks = Readonly<{
    applyBatch: (sessionId: string, messages: NormalizedMessage[]) => void;
    onBatchApplied?: (sessionId: string, messages: NormalizedMessage[]) => void;
    /** Only committed rows carry this hook; stream checkpoints must not advance durable currentness. */
    onDurableBatchApplied?: (sessionId: string, messages: NormalizedMessage[]) => void;
}>;

export type SessionMessageApplyOptions = Readonly<{
    shouldContinue?: () => boolean;
    callbacks?: SessionMessageApplyCallbacks;
}>;

type QueuedMessage = Readonly<{
    message: NormalizedMessage;
    shouldContinue: () => boolean;
    callbacks: SessionMessageApplyCallbacks;
}>;

type SessionQueueState = {
    queued: QueuedMessage[];
    cancelScheduledFlush: (() => void) | null;
};

type RealtimeFanoutCoalescerActivityKind = 'enqueue' | 'immediate' | 'flush' | 'drop';

const ALWAYS_CONTINUE = () => true;

function defaultIsSessionActive(sessionId: string): boolean {
    if (getSessionSurfaceVisibilitySnapshot().visibleSessionIds.length === 0) {
        return true;
    }
    return isSessionSurfaceVisible(sessionId);
}

function recordCoalescerFanoutActivity(
    kind: RealtimeFanoutCoalescerActivityKind,
    sessionId: string,
    messages: number,
    queued: number,
): void {
    if (!syncPerformanceTelemetry.isEnabled()) return;
    recordRealtimeFanoutCoalescerActivity({
        kind,
        sessionId,
        messages,
        queued,
    });
}

export function createSessionMessageApplyCoalescer(params: Readonly<{
    getConfig: () => SessionMessageApplyCoalescerConfig;
    applyBatch: (sessionId: string, messages: NormalizedMessage[]) => void;
    onBatchApplied?: (sessionId: string, messages: NormalizedMessage[]) => void;
    frame?: SocketApplyFrameScheduler;
    isSessionActive?: (sessionId: string) => boolean;
}>): Readonly<{
    enqueue: (sessionId: string, messages: NormalizedMessage[], options?: SessionMessageApplyOptions) => void;
    dropQueuedMessageIds: (sessionId: string, messageIds: readonly string[]) => void;
    dropSessionIds: (sessionIds: readonly string[]) => void;
    flush: (sessionId: string) => void;
    flushAll: () => void;
    getQueuedMaxSeq: (sessionId: string) => number;
}> {
    const queues = new Map<string, SessionQueueState>();
    const lastAppliedAtBySessionId = new Map<string, number>();
    const frame = params.frame ?? socketApplyFrame;
    const isSessionActive = params.isSessionActive ?? defaultIsSessionActive;

    function getOrCreateQueue(sessionId: string): SessionQueueState {
        const existing = queues.get(sessionId);
        if (existing) return existing;
        const created: SessionQueueState = { queued: [], cancelScheduledFlush: null };
        queues.set(sessionId, created);
        return created;
    }

    function createQueuedMessages(messages: readonly NormalizedMessage[], options?: SessionMessageApplyOptions): QueuedMessage[] {
        const shouldContinue = options?.shouldContinue ?? ALWAYS_CONTINUE;
        const callbacks = options?.callbacks ?? params;
        const queued = new Array<QueuedMessage>(messages.length);
        for (let i = 0; i < messages.length; i += 1) {
            queued[i] = { message: messages[i]!, shouldContinue, callbacks };
        }
        return queued;
    }

    function applyDirectBatch(
        sessionId: string,
        messages: NormalizedMessage[],
        callbacks: SessionMessageApplyCallbacks,
        shouldContinue?: () => boolean,
    ): void {
        if (messages.length === 0) return;
        callbacks.applyBatch(sessionId, messages);
        callbacks.onBatchApplied?.(sessionId, messages);
        if (callbacks.onDurableBatchApplied && (!shouldContinue || shouldContinue())) {
            callbacks.onDurableBatchApplied(sessionId, messages);
        }
        markStreamingMessagesAppliedForSessionUiTelemetry({ sessionId, messages, source: 'socketMessage' });
    }

    function applyOriginatingEntries(sessionId: string, entries: readonly QueuedMessage[]): number {
        const messages: NormalizedMessage[] = [];
        let firstCallbacks: SessionMessageApplyCallbacks | null = null;
        let firstDurableCallbacks: SessionMessageApplyCallbacks | null = null;
        let durableMessages: NormalizedMessage[] | null = null;
        let allDurable = true;

        for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i]!;
            if (!entry.shouldContinue()) continue;
            const msg = entry.message;
            if (firstCallbacks === null) firstCallbacks = entry.callbacks;
            if (entry.callbacks.onDurableBatchApplied) {
                if (firstDurableCallbacks === null) firstDurableCallbacks = entry.callbacks;
                if (!allDurable) {
                    durableMessages!.push(msg);
                }
            } else if (allDurable) {
                allDurable = false;
                durableMessages = firstDurableCallbacks ? messages.slice() : [];
            }
            messages.push(msg);
        }
        if (firstCallbacks === null) return 0;

        // Surviving entries share this session's one current Home carrier. Preserve one store
        // publication while retaining the originating Home authority, not the latest socket event.
        firstCallbacks.applyBatch(sessionId, messages);
        firstCallbacks.onBatchApplied?.(sessionId, messages);
        if (firstDurableCallbacks?.onDurableBatchApplied) {
            const finalDurable = allDurable ? messages : durableMessages!;
            if (finalDurable.length > 0) {
                firstDurableCallbacks.onDurableBatchApplied(sessionId, finalDurable);
            }
        }
        markStreamingMessagesAppliedForSessionUiTelemetry({ sessionId, messages, source: 'socketMessage' });
        return messages.length;
    }

    function clearFlushTimer(state: SessionQueueState): void {
        if (state.cancelScheduledFlush) {
            state.cancelScheduledFlush();
            state.cancelScheduledFlush = null;
        }
    }

    function applyImmediate(
        sessionId: string,
        messages: NormalizedMessage[],
        maxBatchSize: number,
        options?: SessionMessageApplyOptions,
    ): boolean {
        if (messages.length === 0) return false;
        const shouldContinue = options?.shouldContinue;
        if (shouldContinue && !shouldContinue()) return false;
        const callbacks = options?.callbacks ?? params;
        const telemetryEnabled = syncPerformanceTelemetry.isEnabled();
        if (maxBatchSize <= 0 || messages.length <= maxBatchSize) {
            recordCoalescerFanoutActivity('immediate', sessionId, messages.length, 0);
            if (!telemetryEnabled) {
                applyDirectBatch(sessionId, messages, callbacks, shouldContinue);
                return true;
            }
            syncPerformanceTelemetry.measure(
                'sync.socket.messages.coalesce.immediate',
                { messages: messages.length },
                () => {
                    applyDirectBatch(sessionId, messages, callbacks, shouldContinue);
                },
            );
            return true;
        }

        for (let i = 0; i < messages.length; i += maxBatchSize) {
            const batch = messages.slice(i, i + maxBatchSize);
            recordCoalescerFanoutActivity('immediate', sessionId, batch.length, 0);
            if (!telemetryEnabled) {
                applyDirectBatch(sessionId, batch, callbacks, shouldContinue);
            } else {
                syncPerformanceTelemetry.measure(
                    'sync.socket.messages.coalesce.immediate',
                    { messages: batch.length },
                    () => {
                        applyDirectBatch(sessionId, batch, callbacks, shouldContinue);
                    },
                );
            }
        }
        return true;
    }

    function scheduleFlush(sessionId: string, state: SessionQueueState, windowMs: number): void {
        if (state.cancelScheduledFlush) return;
        state.cancelScheduledFlush = frame.schedule(
            () => {
                state.cancelScheduledFlush = null;
                flush(sessionId);
            },
            windowMs,
            {
                priority: () => (isSessionActive(sessionId) ? 'active' : 'background'),
            },
        );
    }

    function flush(sessionId: string): void {
        const config = params.getConfig();
        const state = queues.get(sessionId);
        if (!state) return;
        if (state.queued.length === 0) {
            clearFlushTimer(state);
            queues.delete(sessionId);
            return;
        }

        clearFlushTimer(state);

        const maxBatchSize = Math.max(1, Math.trunc(config.maxBatchSize));
        const batch = state.queued.length <= maxBatchSize
            ? state.queued.splice(0, state.queued.length)
            : state.queued.splice(0, maxBatchSize);
        let appliedCount = 0;
        if (!syncPerformanceTelemetry.isEnabled()) {
            appliedCount = applyOriginatingEntries(sessionId, batch);
        } else {
            syncPerformanceTelemetry.measure(
                'sync.socket.messages.coalesce.flush',
                { messages: batch.length, remaining: state.queued.length },
                () => {
                    appliedCount = applyOriginatingEntries(sessionId, batch);
                },
            );
            recordCoalescerFanoutActivity('flush', sessionId, appliedCount, state.queued.length);
        }
        if (appliedCount > 0) {
            lastAppliedAtBySessionId.set(sessionId, Date.now());
        }

        if (state.queued.length === 0) {
            queues.delete(sessionId);
            return;
        }

        const windowMs = Math.max(0, Math.trunc(config.windowMs));
        if (config.enabled && windowMs > 0) {
            scheduleFlush(sessionId, state, windowMs);
            return;
        }

        // Coalescing is disabled (or window is zero): drain synchronously in bounded batches.
        const remaining = state.queued.splice(0, state.queued.length);
        for (let index = 0; index < remaining.length; index += maxBatchSize) {
            if (applyOriginatingEntries(sessionId, remaining.slice(index, index + maxBatchSize)) > 0) {
                lastAppliedAtBySessionId.set(sessionId, Date.now());
            }
        }
        queues.delete(sessionId);
    }

    function enqueue(sessionId: string, messages: NormalizedMessage[], options?: SessionMessageApplyOptions): void {
        if (messages.length === 0) return;

        const config = params.getConfig();
        const maxBatchSize = Math.max(1, Math.trunc(config.maxBatchSize));
        const windowMs = Math.max(0, Math.trunc(config.windowMs));
        const telemetryEnabled = syncPerformanceTelemetry.isEnabled();
        if (telemetryEnabled) {
            syncPerformanceTelemetry.count('sync.socket.messages.coalesce.enqueue', {
                messages: messages.length,
                windowMs,
                maxBatchSize,
            });
        }

        if (!config.enabled || windowMs <= 0) {
            applyImmediate(sessionId, messages, maxBatchSize, options);
            return;
        }

        const existingState = queues.get(sessionId);
        const now = Date.now();
        const lastAppliedAt = lastAppliedAtBySessionId.get(sessionId);
        const elapsedSinceLastApply = lastAppliedAt === undefined ? Number.POSITIVE_INFINITY : now - lastAppliedAt;
        const isOutsideBurstWindow = elapsedSinceLastApply < 0 || elapsedSinceLastApply >= windowMs;
        const canFlushLeadingEdge =
            (!existingState || (existingState.queued.length === 0 && existingState.cancelScheduledFlush === null))
            && isOutsideBurstWindow
            && isSessionActive(sessionId);

        if (canFlushLeadingEdge) {
            const leadingBatch = messages.length <= maxBatchSize ? messages : messages.slice(0, maxBatchSize);
            if (!applyImmediate(sessionId, leadingBatch, maxBatchSize, options)) {
                return;
            }
            lastAppliedAtBySessionId.set(sessionId, now);
            if (messages.length <= maxBatchSize) {
                return;
            }
            const trailingMessages = messages.slice(maxBatchSize);
            const state = existingState ?? getOrCreateQueue(sessionId);
            state.queued.push(...createQueuedMessages(trailingMessages, options));
            if (telemetryEnabled) {
                recordCoalescerFanoutActivity('enqueue', sessionId, trailingMessages.length, state.queued.length);
                syncPerformanceTelemetry.count('sync.socket.messages.coalesce.queued', {
                    messages: trailingMessages.length,
                    queued: state.queued.length,
                    windowMs,
                    maxBatchSize,
                });
            }
            scheduleFlush(sessionId, state, windowMs);
            return;
        }

        const state = existingState ?? getOrCreateQueue(sessionId);
        state.queued.push(...createQueuedMessages(messages, options));
        if (telemetryEnabled) {
            recordCoalescerFanoutActivity('enqueue', sessionId, messages.length, state.queued.length);
            syncPerformanceTelemetry.count('sync.socket.messages.coalesce.queued', {
                messages: messages.length,
                queued: state.queued.length,
                windowMs,
                maxBatchSize,
            });
        }

        if (state.queued.length >= maxBatchSize) {
            flush(sessionId);
            return;
        }

        const trailingWindowMs = elapsedSinceLastApply >= 0 && elapsedSinceLastApply < windowMs
            ? Math.max(1, windowMs - elapsedSinceLastApply)
            : windowMs;
        scheduleFlush(sessionId, state, trailingWindowMs);
    }

    function dropQueuedMessageIds(sessionId: string, messageIds: readonly string[]): void {
        if (messageIds.length === 0) return;

        const state = queues.get(sessionId);
        if (!state || state.queued.length === 0) return;

        const queuedCountBefore = state.queued.length;
        const messageIdSet = new Set(messageIds.filter((messageId) => messageId.length > 0));
        if (messageIdSet.size === 0) return;

        state.queued = state.queued.filter((entry) => !messageIdSet.has(entry.message.id));
        if (state.queued.length === queuedCountBefore) return;
        recordCoalescerFanoutActivity('drop', sessionId, queuedCountBefore - state.queued.length, state.queued.length);
        syncPerformanceTelemetry.count('sync.socket.messages.coalesce.dropped', {
            messages: queuedCountBefore - state.queued.length,
            queued: state.queued.length,
        });

        if (state.queued.length === 0) {
            clearFlushTimer(state);
            queues.delete(sessionId);
        }
    }

    function dropSessionIds(sessionIds: readonly string[]): void {
        if (sessionIds.length === 0) return;

        for (const sessionId of sessionIds) {
            lastAppliedAtBySessionId.delete(sessionId);
        }
        if (queues.size === 0) return;

        let dropped = 0;
        for (const sessionId of sessionIds) {
            const state = queues.get(sessionId);
            if (!state) continue;
            const sessionDropped = state.queued.length;
            dropped += sessionDropped;
            if (sessionDropped > 0) {
                recordCoalescerFanoutActivity('drop', sessionId, sessionDropped, 0);
            }
            clearFlushTimer(state);
            queues.delete(sessionId);
        }
        if (dropped === 0) return;

        syncPerformanceTelemetry.count('sync.socket.messages.coalesce.dropped', {
            messages: dropped,
            queued: 0,
        });
    }

    function flushAll(): void {
        for (const sessionId of queues.keys()) {
            flush(sessionId);
        }
    }

    function getQueuedMaxSeq(sessionId: string): number {
        const state = queues.get(sessionId);
        if (!state || state.queued.length === 0) return 0;
        let maxSeq = 0;
        for (const entry of state.queued) {
            if (!entry.shouldContinue()) continue;
            const seq = entry.message.seq;
            if (typeof seq !== 'number' || !Number.isFinite(seq)) continue;
            maxSeq = Math.max(maxSeq, Math.trunc(seq));
        }
        return maxSeq;
    }

    return { enqueue, dropQueuedMessageIds, dropSessionIds, flush, flushAll, getQueuedMaxSeq };
}
