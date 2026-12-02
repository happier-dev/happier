import { expect, it, vi } from 'vitest';

import { decodePackedUsageAccountingRows } from './loadUsageAccountingRowsForQuery';
import { usageEventEvidenceSelect, usageEventSelect, usageReportSelect } from './loadUsageEventsForQuery';

it('reuses packed row layouts across body, evidence and report rows', () => {
    const body = Object.keys(usageEventSelect).filter(key => key !== 'observedAt' && key !== 'createdAt');
    const evidence = Object.keys(usageEventEvidenceSelect).filter(key => key !== 'observedAt' && key !== 'createdAt');
    const report = Object.keys(usageReportSelect).filter(key => key !== 'createdAt' && key !== 'updatedAt');
    const now = new Date(7);
    const packed = Array.from({ length: 60 }, (_, index) => {
        const kind = index % 3 === 0 ? 'body' : index % 3 === 1 ? 'evidence' : 'report';
        const fields = kind === 'body' ? body : kind === 'evidence' ? evidence : report;
        const values = fields.map(field => {
            if (field === 'id') return `row-${index}`;
            if (field === 'key') return 'report-key';
            if (field === 'data') return { tokens: { total: 14 } };
            if (field === 'inputTokens') return 14;
            return null;
        });
        return {
            payload: JSON.stringify([kind, ...values, ...(kind === 'evidence' ? [3] : [])]),
            observedAt: kind === 'report' ? null : now,
            createdAt: now,
            reportUpdatedAt: kind === 'report' ? now : null,
        };
    });
    const shapes = vi.spyOn(Object, 'fromEntries');
    let result: ReturnType<ReturnType<typeof decodePackedUsageAccountingRows>['next']>;
    let shapeBuilds: number;
    try {
        result = decodePackedUsageAccountingRows(packed, Infinity).next();
        shapeBuilds = shapes.mock.calls.length;
    } finally {
        shapes.mockRestore();
    }
    if (!result.done) throw new Error('Expected the unsliced accounting result');
    expect(shapeBuilds).toBeLessThanOrEqual(3);
    expect(result.value.map(row => row.id)).toEqual(packed.map((_, index) => `row-${index}`));
    expect(result.value.slice(0, 3)).toMatchObject([
        { captureKind: 'body', inputTokens: 14, observedAt: now },
        { captureKind: 'evidence', historicalEventCount: 3 },
        { captureKind: 'report', reportKey: 'report-key', reportUpdatedAt: now },
    ]);
});
