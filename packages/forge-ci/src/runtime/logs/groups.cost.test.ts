import { describe, expect, it } from 'vitest';
import { buildForgeCiLogGroupsV1 } from './groups.js';

describe('buildForgeCiLogGroupsV1 cost contract', () => {
    it('shares active group-id snapshots across unchanged lines instead of allocating O(L) arrays', () => {
        const lines: Array<{ id: string; number: number; plainText: string }> = [];
        for (let i = 1; i <= 5_000; i += 1) {
            let plainText = `output line ${i}`;
            if (i === 500) plainText = '##[group]build';
            else if (i === 1_500) plainText = '##[group]compile';
            else if (i === 3_000) plainText = '##[endgroup]';
            else if (i === 4_000) plainText = '##[endgroup]';
            lines.push({ id: `line-${i}`, number: i, plainText });
        }

        const result = buildForgeCiLogGroupsV1(lines);

        // Behavioral verification across all transitions.
        expect(result.groups).toHaveLength(2);
        expect(result.groups[0]).toMatchObject({ title: 'build', startLine: 500, endLine: 4_000, closed: true });
        expect(result.groups[1]).toMatchObject({ title: 'compile', startLine: 1_500, endLine: 3_000, closed: true });
        expect(result.lineGroups.get('line-1')).toEqual([]);
        expect(result.lineGroups.get('line-600')).toEqual(['line-500:group']);
        expect(result.lineGroups.get('line-2000')).toEqual(['line-500:group', 'line-1500:group']);
        expect(result.lineGroups.get('line-3500')).toEqual(['line-500:group']);
        expect(result.lineGroups.get('line-4500')).toEqual([]);

        // Cost contract: <= 10 unique array references across 5,000 lines (down from 5,000).
        const uniqueArrays = new Set(result.lineGroups.values());
        expect(uniqueArrays.size).toBeLessThanOrEqual(10);
        // Same-depth lines share exact reference identity.
        expect(result.lineGroups.get('line-1')).toBe(result.lineGroups.get('line-499'));
        expect(result.lineGroups.get('line-600')).toBe(result.lineGroups.get('line-1499'));
        expect(result.lineGroups.get('line-2000')).toBe(result.lineGroups.get('line-2999'));
    });
});
