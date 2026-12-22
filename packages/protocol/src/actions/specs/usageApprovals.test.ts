import { describe, expect, it } from 'vitest';
import { describeApprovalActionFields, type ApprovalActionFieldRow } from '../actionApprovalPresentation.js';
import { settleApprovalRequestActionArgs } from '../../approvals/approvalRequestTransition.js';

const DELETE = 'usage.sources.history.delete';
const source = { serverId: 'home', machineId: 'machine-1', sourceId: 'source-1' };
const startMs = 1_797_000_000_000;
const endMs = 1_797_600_000_000;

/** What a person reads before opening Technical details. */
function readable(rows: readonly ApprovalActionFieldRow[]) {
    return rows.flatMap(row => row.kind !== 'value' ? [row] : row.technical ? [] : [{ title: row.title, value: row.value,
        ...(row.valueFormat ? { valueFormat: row.valueFormat } : {}), ...(row.reference ? { reference: row.reference } : {}) }]);
}
function describeRequest(actionId: string, actionArgs: unknown, status: 'open' | 'executed') {
    const stored = status === 'open' ? actionArgs : settleApprovalRequestActionArgs({ v: 1, status: 'open', actionId, actionArgs } as never);
    return describeApprovalActionFields({ actionId, actionArgs: stored, status });
}
const machine = { title: 'Machine', value: 'machine-1', reference: { kind: 'machine', id: 'machine-1' } };
const collection = { title: 'Collection', value: 'Stops until you allow it again' };

describe.each(['open', 'executed'] as const)('an %s usage approval', status => {
    it('names the source, says everything goes and that collection stops', () => {
        const described = describeRequest(DELETE, source, status);
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows)).toEqual([
            { title: 'Source', value: 'source-1', reference: { kind: 'usageSource', id: 'source-1', machineId: 'machine-1' } },
            machine, { title: 'Deletes', value: 'Everything collected from this source' }, collection,
        ]);
    });

    it.each([
        ['both dates', { startMs, endMs }, [['From', startMs], ['Until', endMs]]],
        ['a start only', { startMs }, [['From', startMs]]],
        ['an end only', { endMs }, [['Until', endMs]]],
    ] as const)('limits the deletion to %s', (_name, dateRange, dates) => {
        const described = describeRequest(DELETE, { ...source, dateRange }, status);
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows).slice(2)).toEqual([
            { title: 'Deletes', value: 'Only usage from these dates' },
            ...dates.map(([title, at]) => ({ title, value: String(at), valueFormat: 'timestamp' })), collection,
        ]);
    });

    it('reads an empty date range as everything, as the deletion does', () => {
        expect(readable(describeRequest(DELETE, { ...source, dateRange: {} }, status).rows))
            .toContainEqual({ title: 'Deletes', value: 'Everything collected from this source' });
    });
});
