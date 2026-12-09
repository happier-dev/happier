import { describe, expect, it, vi } from 'vitest';
import type { BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { DiscussionOpenedMessageV1Schema, DiscussionOpenedSummaryV1Schema } from '@happier-dev/protocol/discussions/actions';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { DiscussionMessageV1Schema } from '@happier-dev/protocol/discussions/models';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string, params?: Record<string, unknown>) =>
            params && 'count' in params ? `${key}:${String(params.count)}` : key,
    });
});

import { reconcileBoardCards, type BoardCard } from './boardCards';
import {
    BOARD_CANVAS_METRICS,
    ceilToBoardCanvasGrid,
    resolveBoardCanvasPositions,
    resolveBoardCardDrop,
    type BoardCanvasFootprint,
    type BoardCanvasPoint,
} from './boardCanvasGeometry';
import { buildInboxItems, type InboxItemsInput } from '@/components/inbox/inboxItems';

/** Exact baseline reference of resolveBoardCardDrop for randomized parity proof. */
function referenceResolveBoardCardDrop(input: Readonly<{
    origin: BoardCanvasPoint;
    translation: BoardCanvasPoint;
    snap: boolean;
    snapOnce?: boolean;
    footprint?: BoardCanvasFootprint;
    occupied?: readonly (BoardCanvasFootprint & BoardCanvasPoint)[];
}>): BoardCanvasPoint {
    const { gapPx, gridStepPx: step } = BOARD_CANVAS_METRICS;
    const x0 = input.origin.x + input.translation.x;
    const y0 = input.origin.y + input.translation.y;
    const snapping = input.snap || input.snapOnce === true;
    const snapValue = (v: number) => Math.round(v / step) * step;
    const point = {
        x: Math.max(0, Math.round(snapping ? snapValue(x0) : x0)),
        y: Math.max(0, Math.round(snapping ? snapValue(y0) : y0)),
    };
    const member = input.footprint;
    if (!member) return point;
    const obstacles = (input.occupied ?? [])
        .filter((other) => other.key !== member.key)
        .map((other) => ({
            x: other.x,
            y: other.y,
            rightEdge: other.x + other.width + gapPx,
            bottomEdge: other.y + other.height + gapPx,
        }));
    const pointRight = point.x + member.width + gapPx;
    const pointBottom = point.y + member.height + gapPx;
    if (!obstacles.some((o) => point.x < o.rightEdge && o.x < pointRight && point.y < o.bottomEdge && o.y < pointBottom)) {
        return point;
    }
    const xs = new Set([point.x, 0]);
    const ys = new Set([point.y, 0]);
    for (const other of obstacles) {
        const left = other.x - member.width - gapPx;
        const top = other.y - member.height - gapPx;
        xs.add(Math.max(0, snapping ? Math.floor(left / step) * step : Math.floor(left)));
        xs.add(snapping ? ceilToBoardCanvasGrid(other.rightEdge) : Math.ceil(other.rightEdge));
        ys.add(Math.max(0, snapping ? Math.floor(top / step) * step : Math.floor(top)));
        ys.add(snapping ? ceilToBoardCanvasGrid(other.bottomEdge) : Math.ceil(other.bottomEdge));
    }
    const sortedXs = [...xs].sort((a, b) => Math.abs(a - point.x) - Math.abs(b - point.x));
    const sortedYs = [...ys].sort((a, b) => Math.abs(a - point.y) - Math.abs(b - point.y));
    let best = point;
    let distance = Infinity;
    for (const x of sortedXs) {
        const dx2 = (x - point.x) ** 2;
        if (dx2 >= distance) break;
        const memberRight = x + member.width + gapPx;
        const xOverlaps = obstacles.filter((o) => x < o.rightEdge && o.x < memberRight);
        for (const y of sortedYs) {
            const candidateDistance = dx2 + (y - point.y) ** 2;
            if (candidateDistance >= distance) break;
            const memberBottom = y + member.height + gapPx;
            let blocked = false;
            for (const other of xOverlaps) {
                if (y < other.bottomEdge && other.y < memberBottom) {
                    blocked = true;
                    break;
                }
            }
            if (blocked) continue;
            best = { x, y };
            distance = candidateDistance;
            break;
        }
    }
    return best;
}

function makeBoardCards(count: number): BoardCard[] {
    const cards: BoardCard[] = [];
    for (let i = 0; i < count; i += 1) {
        const kind = i % 5;
        if (kind === 0) {
            const ref: BoardItemRefV1 = { kind: 'session', qualifiedId: { serverId: 'home-a', id: `s-${i}` } };
            cards.push({
                key: buildWorkBoardItemKeyV1(ref),
                ref,
                picked: true,
                availability: 'ready',
                title: `Session ${i}`,
                status: { bucket: 'working', tone: 'attention', word: 'Working', state: 'working', attentionType: null, glyph: 'pulse' },
                body: { kind: 'session', serverId: 'home-a', sessionId: `s-${i}`, statusDetail: 'Running build' },
            });
        } else if (kind === 1) {
            const ref: BoardItemRefV1 = { kind: 'machine', qualifiedId: { serverId: 'home-a', id: `m-${i}` } };
            cards.push({
                key: buildWorkBoardItemKeyV1(ref),
                ref,
                picked: false,
                availability: 'ready',
                title: `Machine ${i}`,
                status: { bucket: 'idle', tone: 'neutral', word: 'Online', state: 'online', attentionType: null, glyph: undefined },
                body: { kind: 'machine', online: true, counts: { running: 2, needsYou: 1 } },
            });
        } else if (kind === 2) {
            const ref: BoardItemRefV1 = { kind: 'workflow_run', qualifiedId: { serverId: 'home-a', id: `r-${i}` } };
            cards.push({
                key: buildWorkBoardItemKeyV1(ref),
                ref,
                picked: true,
                availability: 'ready',
                title: `Run ${i}`,
                status: { bucket: 'working', tone: 'attention', word: 'Running', state: 'running', attentionType: null, glyph: 'pulse' },
                body: {
                    kind: 'workflow_run',
                    runId: `r-${i}`,
                    state: 'running',
                    attentionLabel: null,
                    startedAt: '2026-12-09T12:00:00.000Z',
                    progress: { completed: 3, total: 5 },
                },
            });
        } else if (kind === 3) {
            const ref: BoardItemRefV1 = { kind: 'workflow', qualifiedId: { serverId: 'home-a', id: `w-${i}` } };
            cards.push({
                key: buildWorkBoardItemKeyV1(ref),
                ref,
                picked: true,
                availability: 'ready',
                title: `Workflow ${i}`,
                status: { bucket: 'idle', tone: 'neutral', word: 'Ready', state: 'idle', attentionType: null, glyph: undefined },
                body: {
                    kind: 'workflow',
                    needsYouCount: 0,
                    lastRunWord: 'Done',
                    lastRunAt: '2026-12-09T11:00:00.000Z',
                    runSummaryAvailable: true,
                    triggerSummary: 'Every hour',
                    nextRun: { kind: 'scheduled', at: 1_700_000_000_000 },
                },
            });
        } else {
            const ref: BoardItemRefV1 = { kind: 'session', qualifiedId: { serverId: 'home-a', id: `none-${i}` } };
            cards.push({
                key: buildWorkBoardItemKeyV1(ref),
                ref,
                picked: false,
                availability: 'not_loaded',
                title: 'Loading',
                status: { bucket: 'idle', tone: 'neutral', word: 'Offline', state: 'not_loaded', attentionType: null, glyph: undefined },
                body: { kind: 'none' },
            });
        }
    }
    return cards;
}

describe('W58-C Boards & Inbox Cost Contracts', () => {
    it('1. reconcileBoardCards performs zero JSON.stringify calls on 200 unchanged cards', () => {
        const previous = makeBoardCards(200);
        const next = makeBoardCards(200);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const samples: number[] = [];
        try {
            for (let run = 0; run < 5; run += 1) {
                const t0 = performance.now();
                for (let iter = 0; iter < 50; iter += 1) {
                    const out = reconcileBoardCards(previous, next);
                    expect(out).toBe(previous);
                }
                samples.push(performance.now() - t0);
            }
            const calls = stringifySpy.mock.calls.length;
            const sorted = [...samples].sort((a, b) => a - b);
            // eslint-disable-next-line no-console
            console.log(
                `[W58-C BENCH] reconcileBoardCards (200 cards x 50 iters): JSON.stringify calls=${calls}, median=${sorted[2]!.toFixed(2)}ms [${samples.map((s) => s.toFixed(2)).join(', ')}]`,
            );
            // Before: 200 cards * 2 calls/card * 250 total runs = 100,000 JSON.stringify calls.
            expect(calls).toBe(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('2. resolveBoardCardDrop & resolveBoardCanvasPositions scale sub-cubically on dense 300-card boards with exact parity', () => {
        const { cardWidthPx, gapPx } = BOARD_CANVAS_METRICS;
        const stride = cardWidthPx + gapPx;

        // Exact randomized parity against reference across 60 dense drop scenarios (both snap true & false).
        let seed = 0x58c0cafe;
        const rand = () => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return seed / 0x100000000;
        };
        for (let trial = 0; trial < 60; trial += 1) {
            const count = 25 + (trial % 20);
            const occupied = Array.from({ length: count }, (_, i) => ({
                key: `card-${i}`,
                x: Math.floor(rand() * 4) * stride + (trial % 3 === 0 ? Math.floor(rand() * 40) : 0),
                y: Math.floor(rand() * 12) * 96,
                width: i % 7 === 0 ? cardWidthPx * 2 + gapPx : cardWidthPx,
                height: 72 + (i % 3) * 24,
            }));
            const footprint = { key: 'moving', width: trial % 5 === 0 ? cardWidthPx * 2 + gapPx : cardWidthPx, height: 96 };
            const origin = { x: Math.floor(rand() * 3) * stride + 10, y: Math.floor(rand() * 6) * 96 + 8 };
            const snap = trial % 2 === 0;
            const expected = referenceResolveBoardCardDrop({
                origin,
                translation: { x: 0, y: 0 },
                snap,
                footprint,
                occupied,
            });
            const actual = resolveBoardCardDrop({
                origin,
                translation: { x: 0, y: 0 },
                snap,
                footprint,
                occupied,
            });
            expect(actual).toEqual(expected);
        }

        // Dense staggered 300-card board benchmark: free-placed cards with varied x/y coordinates
        // (realistic hand-placed canvas where sortedXs and sortedYs both have ~600 distinct edges).
        const denseOccupied = Array.from({ length: 300 }, (_, i) => {
            const col = i % 10;
            const row = Math.floor(i / 10);
            return {
                key: `dense-${i}`,
                x: col * (cardWidthPx + 48) + ((row * 37) % 96),
                y: row * 120 + ((col * 29) % 72),
                width: cardWidthPx,
                height: 96 + (i % 3) * 16,
            };
        });
        const footprint = { key: 'dropped', width: cardWidthPx, height: 96 };
        // Drop right into the congested center so the search must inspect surrounding columns & y edges.
        const centerOrigin = { x: 4 * (cardWidthPx + 48) + 40, y: 15 * 120 + 20 };
        const filterSpy = vi.spyOn(Array.prototype, 'filter');
        const samples: number[] = [];
        let filterCalls = 0;
        try {
            for (let run = 0; run < 5; run += 1) {
                const t0 = performance.now();
                for (let i = 0; i < 10; i += 1) {
                    const landed = resolveBoardCardDrop({
                        origin: { x: centerOrigin.x + (i % 3) * 8, y: centerOrigin.y + (i % 4) * 6 },
                        translation: { x: 0, y: 0 },
                        snap: false,
                        footprint,
                        occupied: denseOccupied,
                    });
                    expect(landed.x).toBeGreaterThanOrEqual(0);
                    expect(landed.y).toBeGreaterThanOrEqual(0);
                }
                samples.push(performance.now() - t0);
            }
            filterCalls = filterSpy.mock.calls.length;
        } finally {
            filterSpy.mockRestore();
        }
        const sorted = [...samples].sort((a, b) => a - b);
        // eslint-disable-next-line no-console
        console.log(
            `[W58-C BENCH] resolveBoardCardDrop (300 staggered cards x 10 drops): filterCalls=${filterCalls}, median=${sorted[2]!.toFixed(2)}ms [${samples.map((s) => s.toFixed(2)).join(', ')}]`,
        );

        // Also benchmark 400 hand-placed cards in resolveBoardCanvasPositions (no collisions).
        const handMembers: BoardCanvasFootprint[] = Array.from({ length: 400 }, (_, i) => ({
            key: `hp-${i}`,
            width: cardWidthPx,
            height: 96,
        }));
        const positionsByItemRef: Record<string, BoardCanvasPoint> = {};
        for (let i = 0; i < 400; i += 1) {
            positionsByItemRef[`hp-${i}`] = { x: (i % 8) * stride, y: Math.floor(i / 8) * 120 };
        }
        const layoutSamples: number[] = [];
        for (let run = 0; run < 5; run += 1) {
            const t0 = performance.now();
            const map = resolveBoardCanvasPositions({
                members: handMembers,
                positionsByItemRef,
                columnCount: 8,
                snap: true,
                previous: new Map(),
            });
            layoutSamples.push(performance.now() - t0);
            expect(map.size).toBe(400);
        }
        const layoutSorted = [...layoutSamples].sort((a, b) => a - b);
        // eslint-disable-next-line no-console
        console.log(
            `[W58-C BENCH] resolveBoardCanvasPositions (400 hand-placed cards): median=${layoutSorted[2]!.toFixed(2)}ms [${layoutSamples.map((s) => s.toFixed(2)).join(', ')}]`,
        );
        // On HEAD, resolveBoardCardDrop calls obstacles.filter(...) for every candidate x (~200+/drop = 10,000+ calls across 50 drops)
        // and runs O(H^3) (~312ms median). After fix, zero Array.prototype.filter calls via x-bucketed two-direction O(k) sweeps.
        expect(filterCalls).toBe(0);
    });

    it('3. buildInboxItems steady-state reconciliation executes zero JSON.stringify calls on 100 unchanged discussion items', () => {
        const scope = { serverId: 'home-a', accountId: 'acct-self' };
        const entries = Array.from({ length: 100 }, (_, i) => {
            const discussionId = `disc-${i}`;
            const messageId = `msg-${i}`;
            const committed = DiscussionMessageV1Schema.parse({
                id: messageId,
                discussionId,
                localId: null,
                seq: 3,
                authorAccountId: 'acct-other',
                accountActor: {
                    v: 1,
                    accountId: 'acct-other',
                    profile: { name: 'Alice', firstName: 'Alice', lastName: null, username: 'alice', avatarUrl: null },
                },
                producerV1: null,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: `Review update ${i}` }] } },
                mentionedAccountIds: ['acct-self'],
                createdAt: 1_700_000_000_000 + i * 1_000,
            });
            const message = DiscussionOpenedMessageV1Schema.parse({
                ...committed,
                content: committed.content.t === 'plain' ? committed.content.v : null,
                messageRef: createDiscussionMessageRefV1({ serverId: 'home-a', discussionId }, committed),
            });
            const summary = DiscussionOpenedSummaryV1Schema.parse({
                id: discussionId,
                ownerAccountId: 'acct-other',
                encryptionMode: 'plain',
                anchor: null,
                access: 'edit',
                keyReadiness: true,
                dataEncryptionKey: null,
                creationLocalId: null,
                title: `Discussion ${i}`,
                latestMessage: {
                    id: messageId,
                    localId: null,
                    seq: 3,
                    authorAccountId: 'acct-other',
                    accountActor: null,
                    producerV1: null,
                    createdAt: 1_700_000_000_000 + i * 1_000,
                },
                messageSeq: 3,
                lastReadSeq: 2,
                unreadCount: 1,
                unreadMentionCount: 1,
                recentAuthorAccountIds: [],
                archivedAt: null,
                capabilities: {
                    postMessages: true,
                    rename: false,
                    archive: false,
                    restore: false,
                    askAgent: false,
                    sendToSession: false,
                    manageAccess: false,
                    leave: false,
                },
            });
            return {
                discussion: summary,
                occurrences: [{ type: 'mention' as const, message }],
            };
        });

        const input: InboxItemsInput = {
            sessionPresentation: {
                sessionsNeedingAttention: [],
                readySessions: [],
                markAllReadTargets: [],
                pendingRequestHydrationTargets: [],
            },
            workGroups: [],
            workflowServerId: 'home-a',
            accountServerId: 'home-a',
            notices: [],
            discussions: { scope, entries },
        };

        const initial = buildInboxItems(input);
        expect(initial).toHaveLength(100);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const samples: number[] = [];
        try {
            for (let run = 0; run < 5; run += 1) {
                const t0 = performance.now();
                for (let iter = 0; iter < 20; iter += 1) {
                    const next = buildInboxItems(input, initial);
                    expect(next).toBe(initial);
                }
                samples.push(performance.now() - t0);
            }
            const calls = stringifySpy.mock.calls.length;
            const sorted = [...samples].sort((a, b) => a - b);
            // eslint-disable-next-line no-console
            console.log(
                `[W58-C BENCH] buildInboxItems reconciliation (100 discussions x 20 iters): JSON.stringify calls=${calls}, median=${sorted[2]!.toFixed(2)}ms [${samples.map((s) => s.toFixed(2)).join(', ')}]`,
            );
            // Before: 100 items * 2 JSON.stringify(item.discussion) * 100 total runs = 20,000 JSON.stringify calls.
            expect(calls).toBe(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });
});
