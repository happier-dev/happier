import { describe, expect, it } from 'vitest';
import * as coverage from './projectUsageCoverageEvidence';

describe('Usage coverage evidence partitions', () => {
    it('does not invent unknown-source events from an empty evidence population or empty partitions', () => {
        expect(coverage.projectUsageCoverageEvidence([])).toEqual({ sources: [], reasons: [] });
        expect(coverage.mergeUsageCoverageEvidence([])).toEqual({ sources: [], reasons: [] });
        expect(coverage.mergeUsageCoverageEvidence([coverage.projectUsageCoverageEvidence([])]))
            .toEqual({ sources: [], reasons: [] });
    });

    it('keeps delimiter-bearing source and Machine identities distinct across coverage partitions', () => {
        const metadata = { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } };
        const first = { source: 'a:runtime:available:b', machineId: 'c', metadata };
        const second = { source: 'a', machineId: 'b:runtime:available:c', metadata };
        const projected = coverage.projectUsageCoverageEvidence([first, second, first]);
        expect(projected.sources).toMatchObject([
            { source: first.source, machineId: first.machineId, eventCount: 2 },
            { source: second.source, machineId: second.machineId, eventCount: 1 },
        ]);
        expect(coverage.mergeUsageCoverageEvidence([
            coverage.projectUsageCoverageEvidence([first, second]), coverage.projectUsageCoverageEvidence([first]),
        ])).toEqual(projected);
    });

    it('reads source identity once per witness and publishes it once the group is complete', () => {
        let machineReads = 0;
        const witness = (asOfMs: number | undefined, historyComplete?: boolean) => ({
            source: 'runtime',
            get machineId() { machineReads++; return 'shared'; },
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete, asOfMs } },
        });
        const rows = [witness(undefined, true), witness(100), witness(300, true)];
        const projected = coverage.projectUsageCoverageEvidence(rows);
        expect(machineReads).toBe(rows.length);
        expect(projected).toEqual({ sources: [{ source: 'runtime', path: 'runtime', status: 'available', machineId: 'shared',
            captureKind: 'measured', eventCount: 3, asOfMs: 300, historyComplete: false }], reasons: ['incomplete_history'] });
        expect(JSON.stringify(projected)).toBe(JSON.stringify(coverage.mergeUsageCoverageEvidence([
            coverage.projectUsageCoverageEvidence(rows.slice(0, 1)), coverage.projectUsageCoverageEvidence(rows.slice(1)),
        ])));
    });

    it('merges ordered day and report evidence with the same sources and reasons as the complete population', () => {
        const complete = (machineId: string, asOfMs: number) => ({ source: 'runtime', machineId,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, asOfMs } } });
        const unspecified = { source: 'runtime', machineId: 'unspecified',
            metadata: { usageAccounting: { path: 'runtime', status: 'available' } } };
        const days = [
            [complete('shared', 100), unspecified, { source: 'unsupported', machineId: null,
                metadata: { usageAccounting: { path: 'unknown', status: 'unsupported' } } }],
            [],
            [complete('shared', 50), { source: 'runtime', machineId: 'shared',
                metadata: { usageAccounting: { path: 'runtime', status: 'available' } } },
                complete('unspecified', 200), { ...unspecified, machineId: 'both-unspecified' }],
            [{ ...unspecified, machineId: 'both-unspecified' }],
            [{ source: 'legacy_usage_report', machineId: null,
                metadata: { usageAccounting: { path: 'legacy', status: 'unknown', historyComplete: false, asOfMs: 300 } } }],
        ];
        expect(coverage.mergeUsageCoverageEvidence(days.map(coverage.projectUsageCoverageEvidence)))
            .toEqual(coverage.projectUsageCoverageEvidence(days.flat()));
        expect(coverage.mergeUsageCoverageEvidence([
            coverage.projectUsageCoverageEvidence([complete('complete', 100)]), coverage.projectUsageCoverageEvidence([]),
        ])).toEqual(coverage.projectUsageCoverageEvidence([complete('complete', 100)]));
        expect(coverage.mergeUsageCoverageEvidence([])).toEqual(coverage.projectUsageCoverageEvidence([]));
    });
});
