import { describe, expect, it } from 'vitest';

import {
    resolveBoardCanvasPositions,
    resolveBoardCardDrop,
    type BoardCanvasFootprint,
    type BoardCanvasPoint,
} from './model/boardCanvasGeometry';

describe('W29-F Boards cost contracts', () => {
    it('places 120 auto-flow cards in linear intersection work instead of O(N^3)', () => {
        let heightReads = 0;
        const members: BoardCanvasFootprint[] = Array.from({ length: 120 }, (_, index) => {
            const rawHeight = 72 + (index % 3) * 24;
            return {
                key: `card-${index}`,
                width: 408,
                get height() {
                    heightReads += 1;
                    return rawHeight;
                },
            };
        });

        const positions = resolveBoardCanvasPositions({
            members,
            positionsByItemRef: {},
            columnCount: 3,
            snap: true,
            previous: new Map(),
        });

        expect(positions.size).toBe(120);
        const layoutHeightReads = heightReads;

        // Verify zero pairwise overlap on the resulting layout.
        const placed = members.map((member) => ({
            key: member.key,
            width: member.width,
            height: member.height,
            ...positions.get(member.key)!,
        }));
        for (let i = 0; i < placed.length; i += 1) {
            for (let j = i + 1; j < placed.length; j += 1) {
                const a = placed[i]!;
                const b = placed[j]!;
                const overlaps = a.x < b.x + b.width && b.x < a.x + a.width
                    && a.y < b.y + b.height && b.y < a.y + a.height;
                expect(overlaps, `${a.key} / ${b.key}`).toBe(false);
            }
        }
        // Old O(N^3 / C) implementation performs ~73,291 height reads for 120 cards.
        expect(layoutHeightReads).toBeLessThan(8_000);
    });

    it('resolves colliding card drops with branch-and-bound pruning instead of O(N^3) exhaustive scan', () => {
        let occupiedChecks = 0;
        // Staggered hand-placed obstacles on a freeform canvas produce distinct x and y edge lines.
        const occupied: (BoardCanvasFootprint & BoardCanvasPoint)[] = Array.from({ length: 40 }, (_, index) => {
            const col = index % 4;
            const row = Math.floor(index / 4);
            const rawY = row * 120 + (col * 24) + ((index % 3) * 24);
            return {
                key: `occ-${index}`,
                x: col * 456 + (row * 24),
                get y() {
                    occupiedChecks += 1;
                    return rawY;
                },
                width: 408,
                height: 72,
            };
        });

        const landed = resolveBoardCardDrop({
            origin: { x: 0, y: 0 },
            translation: { x: 0, y: 0 },
            snap: true,
            footprint: { key: 'moving', width: 408, height: 72 },
            occupied,
        });
        const dropChecks = occupiedChecks;

        // Must land outside every occupied card + gutter.
        for (const other of occupied) {
            const intersects = landed.x < other.x + other.width + 24 && other.x < landed.x + 408 + 24
                && landed.y < other.y + other.height + 24 && other.y < landed.y + 72 + 24;
            expect(intersects).toBe(false);
        }
        // Old O(N^3) exhaustive scan checks all |xs| * |ys| * N combinations (> 20,000 y reads for 40 staggered obstacles).
        expect(dropChecks).toBeLessThan(3_000);
    });
});
