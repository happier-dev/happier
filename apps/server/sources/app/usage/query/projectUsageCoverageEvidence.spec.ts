import { describe, expect, it } from 'vitest';
import * as coverage from './projectUsageCoverageEvidence';

describe('Usage coverage evidence', () => {
    it('does not invent unknown-source events from an empty evidence population', () => {
        expect(coverage.projectUsageCoverageEvidence([])).toEqual({ sources: [], reasons: [] });
    });

    it('keeps delimiter-bearing source and Machine identities distinct', () => {
        const metadata = { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } };
        const first = { source: 'a:runtime:available:b', machineId: 'c', metadata };
        const second = { source: 'a', machineId: 'b:runtime:available:c', metadata };
        const projected = coverage.projectUsageCoverageEvidence([first, second, first]);
        expect(projected.sources).toMatchObject([
            { source: first.source, machineId: first.machineId, eventCount: 2 },
            { source: second.source, machineId: second.machineId, eventCount: 1 },
        ]);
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
    });
});
