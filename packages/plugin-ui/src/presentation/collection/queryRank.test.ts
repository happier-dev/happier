import { describe, expect, it } from 'vitest';

import { rankHappierQueryMatches, type HappierQueryText } from './queryRank';

describe('rankHappierQueryMatches correctness & keystroke cost contracts (W24-D)', () => {
    type Row = {
        id: string;
        label: string;
        subtitle?: string;
        searchText?: string;
        exactSearchText?: string;
    };

    const textOf = (row: Row): HappierQueryText => row;

    it('ranks matches into the exact 4 bands preserving caller order within each band', () => {
        const rows: Row[] = [
            { id: 'hidden', label: 'Zeta', subtitle: 'Other', searchText: 'contains review keyword' },
            { id: 'sub', label: 'Alpha', subtitle: 'Code review queue' },
            { id: 'mid', label: 'PR Review Panel' },
            { id: 'prefix', label: 'Review Inbox' },
            { id: 'exact', label: 'Other Item', exactSearchText: 'foo\n  REVIEW  \nbar' },
            { id: 'miss', label: 'Unrelated', subtitle: 'Nothing', searchText: 'nope' },
        ];

        const ranked = rankHappierQueryMatches(rows, '  review ', textOf);
        expect(ranked.map((r) => r.id)).toEqual(['prefix', 'exact', 'mid', 'sub', 'hidden']);
    });

    it('returns the caller array identity unchanged for blank queries and respects matchSubtitle: false', () => {
        const rows: Row[] = [
            { id: 'a', label: 'Alpha', subtitle: '/repo/review/file.ts' },
            { id: 'b', label: 'Review', subtitle: '/repo/other' },
        ];
        expect(rankHappierQueryMatches(rows, '   ', textOf)).toBe(rows);
        const noSubtitle = rankHappierQueryMatches(rows, 'review', textOf, { matchSubtitle: false });
        expect(noSubtitle.map((r) => r.id)).toEqual(['b']);
    });

    it('stays 100% accurate when an item field is mutated in place between queries', () => {
        const rows: Row[] = [
            { id: 'a', label: 'Alpha', exactSearchText: 'old-id' },
            { id: 'b', label: 'Beta' },
        ];
        expect(rankHappierQueryMatches(rows, 'alpha', textOf).map((r) => r.id)).toEqual(['a']);

        rows[0]!.label = 'Gamma';
        rows[0]!.exactSearchText = 'new-id';

        expect(rankHappierQueryMatches(rows, 'alpha', textOf)).toEqual([]);
        expect(rankHappierQueryMatches(rows, 'gamma', textOf).map((r) => r.id)).toEqual(['a']);
        expect(rankHappierQueryMatches(rows, 'new-id', textOf).map((r) => r.id)).toEqual(['a']);
    });

    it('prepares lowercased strings and exactSearchText lines once per item across progressive keystrokes instead of every keystroke', () => {
        const itemCount = 150;
        const rows: Row[] = Array.from({ length: itemCount }, (_, i) => ({
            id: `sess-${i}`,
            label: i % 15 === 0 ? `Review Session ${i}` : `Workspace Session ${i}`,
            subtitle: `Machine devbox-${i % 10} · /home/user/repo-${i}`,
            searchText: `branch feature/task-${i} author user-${i}`,
            exactSearchText: `sess-${i}\n/home/user/repo-${i}\nalias-${i}`,
        }));

        const origToLowerCase = String.prototype.toLowerCase;
        const origSplit = String.prototype.split;
        let toLowerCalls = 0;
        let splitCalls = 0;
        String.prototype.toLowerCase = function patchedToLowerCase() {
            toLowerCalls += 1;
            return origToLowerCase.call(this);
        };
        String.prototype.split = function patchedSplit(separator: unknown, limit?: number) {
            splitCalls += 1;
            return origSplit.call(this, separator as string, limit);
        };
        try {
            const keystrokes = ['r', 're', 'rev', 'revi', 'revie', 'review'];
            // First 3 keystrokes progressively visit label -> subtitle -> searchText -> exactSearchText once per item.
            for (const q of keystrokes.slice(0, 3)) {
                rankHappierQueryMatches(rows, q, textOf);
            }
            const warmLower = toLowerCalls;
            const warmSplit = splitCalls;

            // Subsequent 3 keystrokes on the same item objects must NOT re-lowercase or re-split ANY item fields!
            toLowerCalls = 0;
            splitCalls = 0;
            for (const q of keystrokes.slice(3)) {
                const res = rankHappierQueryMatches(rows, q, textOf);
                expect(res.length).toBeGreaterThan(0);
            }

            // Only the 3 query strings themselves should be lowercased; zero per-item toLowerCase or split calls!
            expect(warmLower).toBeGreaterThan(0);
            expect(warmSplit).toBe(0);
            expect(toLowerCalls).toBe(3);
            expect(splitCalls).toBe(0);
        } finally {
            String.prototype.toLowerCase = origToLowerCase;
            String.prototype.split = origSplit;
        }
    });
});
