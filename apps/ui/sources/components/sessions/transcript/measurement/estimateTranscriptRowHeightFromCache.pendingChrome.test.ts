import { describe, expect, it } from 'vitest';

import type { DiscardedPendingMessage, PendingMessage } from '@/sync/domains/state/storageTypes';

import { estimateTranscriptRowHeightFromContent } from './estimateTranscriptRowHeightFromCache';
import type { TranscriptRowShellItem } from './transcriptRowShellSignature';

/**
 * The height ONE short queued message paints on native: top inset 16 + [ scroll paddingTop 6 +
 * bubble paddingVertical 16 + one 24px line ], NO inter-row gap (it is the last row in the scroll
 * content) and NO action row (native paints that branch only for a reorderable queue).
 *
 * The queue carries no header (its size is the composer line's); the inset that replaced the
 * measured 14.625px header makes the pending chrome equal the committed row's 22px, so the
 * crossover does not step. See `pendingQueueContentClipping`.
 */
const ONE_SHORT_PENDING_MESSAGE_NATIVE_PX = 62;
/** The action band painted for a reorderable native queue and on web. */
const PENDING_MESSAGE_ACTION_ROW_PX = 22;
/** `transcriptPendingQueueMaxHeightPx` account default: the compact BACKLOG strip. */
const PENDING_QUEUE_BACKLOG_STRIP_PX = 80;
/** `resolvePendingQueueHeadMaxHeightPx(24)` — six painted lines plus the bubble's own padding. */
const PENDING_QUEUE_HEAD_CAP_PX = 6 + 16 + 6 * 24;
/** A queue keeps the head fully visible and scrolls the collapsed backlog beneath it. */
const PENDING_QUEUE_CAP_PX = PENDING_QUEUE_HEAD_CAP_PX + PENDING_QUEUE_BACKLOG_STRIP_PX;
/** `PENDING_QUEUE_TOP_INSET_PX`: the queue's only chrome above its scroll box. */
const PENDING_QUEUE_HEADER_PX = 16;
const PENDING_QUEUE_ONE_MESSAGE_CHROME_PX = 6 + 16;
const TRANSCRIPT_MARKDOWN_LINE_PX = 24;
/** `ESTIMATE_CHARS_PER_LINE` — the estimator's flat, width-blind wrap. */
const ESTIMATE_CHARS_PER_LINE = 72;

function pendingMessage(overrides: Partial<PendingMessage> = {}): PendingMessage {
    return {
        id: 'p1',
        localId: 'l1',
        createdAt: 1,
        updatedAt: 1,
        source: 'local_outbound',
        text: 'ok',
        rawRecord: null,
        ...overrides,
    } as PendingMessage;
}

function discardedMessage(overrides: Partial<DiscardedPendingMessage> = {}): DiscardedPendingMessage {
    return {
        ...pendingMessage({ id: 'd1', localId: 'ld1' }),
        discardedAt: 2,
        ...overrides,
    } as DiscardedPendingMessage;
}

function estimatePendingQueue(
    pendingMessages: PendingMessage[],
    discardedMessages: DiscardedPendingMessage[] = [],
    platformIsWeb = false,
): number | undefined {
    return estimateTranscriptRowHeightFromContent({
        platformIsWeb, runPitchPx: 32, runRowTrailingGapPx: null, textLineHeightPx: 24,
        toolCallsGroupChromeVariant: 'feed_background',
        getMessageById: () => null,
        item: {
            kind: 'pending-queue',
            id: 'pending-queue',
            pendingMessages,
            discardedMessages,
        } satisfies TranscriptRowShellItem,
    });
}

/**
 * J/D2 (2026-07-30). Legend places rows by ACCUMULATION, so this estimate is a POSITION: an
 * undershoot is a literal overlap and an overshoot a literal gap. The previous model summed a text
 * heuristic over every queued message — the height of the block's SCROLL CONTENT, not of the row —
 * so it undershot the one shape that was measured live and overshot everything else without bound.
 */
describe('pending-queue estimate is chrome-aware', () => {
    it('matches the measured painted height of a single short queued message', () => {
        expect(estimatePendingQueue([pendingMessage({ text: 'ok' })]))
            .toBeCloseTo(ONE_SHORT_PENDING_MESSAGE_NATIVE_PX, 1);
    });

    it('estimates long text in an unopened backlog at its clipped height', () => {
        const head = pendingMessage({ id: 'head', text: 'next up' });
        const backlog = pendingMessage({ id: 'backlog', text: 'b'.repeat(160) });
        expect(estimatePendingQueue([head, { ...backlog, text: 'b'.repeat(900) }]))
            .toBe(estimatePendingQueue([head, backlog]));
    });

    it('never exceeds the block header plus its own scroll cap, however long the queue is', () => {
        const bounded = PENDING_QUEUE_HEADER_PX + PENDING_QUEUE_CAP_PX + PENDING_MESSAGE_ACTION_ROW_PX;

        expect(estimatePendingQueue([
            pendingMessage({ id: 'p1', source: 'server_pending', text: 'a'.repeat(500) }),
            pendingMessage({ id: 'p2', source: 'server_pending', text: 'b'.repeat(300) }),
        ])).toBeCloseTo(bounded, 1);
        expect(estimatePendingQueue([
            pendingMessage({ id: 'p1', source: 'server_pending', text: 'a'.repeat(500) }),
            pendingMessage({ id: 'p2', source: 'server_pending', text: 'b'.repeat(300) }),
            pendingMessage({ id: 'p3', source: 'server_pending', text: 'c'.repeat(300) }),
        ])).toBeCloseTo(bounded, 1);
    });

    it('sizes a single queued utterance from its own content, not the compact backlog strip', () => {
        // 300 chars ⇒ ceil(300/72) = 5 rendered lines: over the compact strip, under the head cap.
        const natural = PENDING_QUEUE_HEADER_PX
            + PENDING_QUEUE_ONE_MESSAGE_CHROME_PX
            + Math.ceil(300 / ESTIMATE_CHARS_PER_LINE) * TRANSCRIPT_MARKDOWN_LINE_PX;

        expect(natural).toBeGreaterThan(PENDING_QUEUE_HEADER_PX + PENDING_QUEUE_BACKLOG_STRIP_PX);
        expect(estimatePendingQueue([pendingMessage({ text: 'x'.repeat(300) })])).toBeCloseTo(natural, 1);
    });

    /**
     * ...but it is still BOUNDED. An unbounded lone message painted ~1.1k px for a 2000-char send,
     * with the "View more" affordance and the header chevron both unreachable for it.
     */
    it('bounds a very long lone utterance at the head cap', () => {
        expect(estimatePendingQueue([pendingMessage({ text: 'x'.repeat(4000) })]))
            .toBeCloseTo(PENDING_QUEUE_HEADER_PX + PENDING_QUEUE_HEAD_CAP_PX, 1);
    });

    it('grows monotonically with the queue up to that bound', () => {
        const one = estimatePendingQueue([pendingMessage()]) as number;
        const two = estimatePendingQueue([
            pendingMessage({ id: 'p1' }),
            pendingMessage({ id: 'p2' }),
        ]) as number;

        expect(two).toBeGreaterThan(one);
        expect(two).toBeLessThanOrEqual(PENDING_QUEUE_HEADER_PX + PENDING_QUEUE_CAP_PX);
    });

    it('sizes a message from the string the row renders (displayText)', () => {
        const displayed = estimatePendingQueue([pendingMessage({ text: 'hi', displayText: 'z'.repeat(600) })]) as number;
        const stored = estimatePendingQueue([pendingMessage({ text: 'hi' })]) as number;

        expect(displayed).toBeGreaterThan(stored);
    });

    it('keeps one top inset whether or not queued and discarded rows coexist', () => {
        const both = estimatePendingQueue([pendingMessage()], [discardedMessage()]) as number;
        const discardedOnly = estimatePendingQueue([], [discardedMessage()]) as number;

        expect(both).toBeLessThanOrEqual(PENDING_QUEUE_HEADER_PX + PENDING_QUEUE_CAP_PX);
        expect(discardedOnly).toBeLessThanOrEqual(PENDING_QUEUE_HEADER_PX + PENDING_QUEUE_CAP_PX);
        expect(both).toBeGreaterThan(discardedOnly);
    });

    /**
     * F-P2 (2026-08-10): this repository's block paints NO send-failed notice — the failed state
     * selects only the absolutely-positioned status chip, and its retry affordance lives in the
     * constant-height web action row. The estimate modelled a 36px notice that is never painted, so
     * every failed row was placed 36px too low.
     */
    it('models no extra chrome for a send-failed row, which paints none', () => {
        const saving = estimatePendingQueue([pendingMessage({ text: 'ok' })]) as number;
        const failed = estimatePendingQueue([pendingMessage({ text: 'ok', sendState: 'failed' })]) as number;

        expect(failed).toBeCloseTo(saving, 1);
    });

    it('models no extra chrome for a blocked delivery, whose reason reads on the one status line', () => {
        const queued = estimatePendingQueue([pendingMessage({ source: 'server_pending' })]) as number;
        const blocked = estimatePendingQueue([pendingMessage({
            source: 'server_pending',
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'terminal_composer_draft',
        })]) as number;

        // CALM-1110: the reason is truncating meta on the status line, not a separate notice.
        expect(blocked).toBe(queued);
    });
});
