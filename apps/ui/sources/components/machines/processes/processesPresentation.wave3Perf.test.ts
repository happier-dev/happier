import { describe, expect, it } from 'vitest';
import type { OwnerRowV1, ProcessRowV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { createProcessesAnswer, processRow } from '@/dev/testkit/fixtures/processesAnswerFixture';
import { buildMachineProcessesView } from './processesPresentation';

describe('W3-15 processesPresentation linear-time owner/tree building', () => {
    it('preserves exact absorbed-root, sibling ordering, orphan promotion, and search semantics across many owners and deep trees', () => {
        const owners: OwnerRowV1[] = [];
        for (let o = 0; o < 40; o += 1) {
            const ownerRowId = `session:s-${o}`;
            const members: ProcessRowV1[] = [
                processRow(`root-${o}`, ownerRowId, { startedAtMs: 100, memoryBytes: 10, cpuPercent: 1 }),
            ];
            for (let m = 0; m < 25; m += 1) {
                const parentId = m === 0 ? `root-${o}` : m % 5 === 0 ? `orphan-parent-${o}` : `child-${o}-${m - 1}`;
                members.push(
                    processRow(`child-${o}-${m}`, parentId, {
                        startedAtMs: 200 + m,
                        memoryBytes: 1000 + (25 - m) * 10 + o,
                        cpuPercent: 2 + (m % 3),
                        name: m === 12 && o === 7 ? 'needle-worker' : `worker-${o}-${m}`,
                    }),
                );
            }
            owners.push({
                rowId: ownerRowId,
                owner: { kind: 'session', sessionId: `s-${o}` },
                state: 'running',
                members,
                totals: { processCount: members.length, memoryBytes: 50_000 + o * 100, cpuPercent: 10 },
            });
        }

        const answer = createProcessesAnswer({ owners, leftBehind: [], notHappier: [] });
        const view = buildMachineProcessesView({
            answer,
            scope: 'happier',
            sort: { key: 'memory', direction: 'descending' },
        });

        // Owner s-39 has the largest total memory and comes first.
        const ownerItems = view.items.filter((item) => item.kind === 'owner');
        expect(ownerItems).toHaveLength(40);
        expect(ownerItems[0]?.key).toBe('o:session:s-39');
        expect(ownerItems[39]?.key).toBe('o:session:s-0');

        // Single top-level root is NOT absorbed when orphan rows promote to top-level (multiple top-level processes).
        expect(view.items.some((item) => item.key === 'p:root-0')).toBe(true);
        // Orphaned processes with unknown parentRowId promote directly under their owner.
        const orphan = view.items.find((item) => item.key === 'p:child-0-5');
        expect(orphan?.parentKey).toBe('o:session:s-0');
        // Non-orphan child stays under its parent.
        const nested = view.items.find((item) => item.key === 'p:child-0-6');
        expect(nested?.parentKey).toBe('p:child-0-5');

        // Search finds exact deep branch and reveals ancestor chain.
        const searched = buildMachineProcessesView({
            answer,
            scope: 'happier',
            sort: { key: 'memory', direction: 'descending' },
            query: 'needle-worker',
        });
        expect(searched.items.some((item) => item.key === 'o:session:s-7')).toBe(true);
        expect(searched.items.some((item) => item.key === 'p:child-7-12')).toBe(true);
        expect(searched.revealKeys).toContain('o:session:s-7');
        expect(searched.revealKeys).toContain('p:child-7-11');
    });
});
