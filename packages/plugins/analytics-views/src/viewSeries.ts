import type { SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import type { DatabaseCellV1, DatabaseStatementResultV1 } from '@happier-dev/plugin-sdk/database';

import type { ProtocolSchemaOutput, WorkflowMetricSeriesResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';

import type { AnalyticsViewSeriesMappingV1 } from './viewContract.js';

export type AnalyticsViewSeriesResult = ProtocolSchemaOutput<typeof WorkflowMetricSeriesResultV1ProtocolSchema>;

type Period = Readonly<{ from: number; to: number }>;
type ProjectSeriesInput = Readonly<{
    queryRef: SavedDatabaseQueryRefV1;
    mapping: AnalyticsViewSeriesMappingV1;
    range: Period;
    observedAtMs?: number;
    result: DatabaseStatementResultV1;
}>;

const hour = 60 * 60 * 1_000;
const day = 24 * hour;
const durationByGranularity: Record<AnalyticsViewSeriesMappingV1['granularity'], number> = { hour, day, week: 7 * day };
const mondayAtEpoch = 4 * day;

function readAlignedTimestamp(cell: DatabaseCellV1 | undefined): number {
    if (cell?.type !== 'temporal') return NaN;
    // PostgreSQL returns a space separator and can report an hour-only offset.
    // Offset-less TIMESTAMP and DATE values represent UTC period starts here.
    const parts = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2})(?:\.(0+))?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i.exec(cell.value);
    if (!parts) return NaN;
    const [, date, time = '00:00:00', , offset = 'Z'] = parts;
    const zone = offset.length === 3 ? offset + ':00' : offset;
    return Date.parse(date + 'T' + time + zone);
}

function readMeasure(cell: DatabaseCellV1 | undefined): number {
    if (cell?.type === 'integer' || cell?.type === 'decimal' || cell?.type === 'float') {
        return Number(cell.value);
    }
    return NaN;
}

function uniqueColumn(columns: DatabaseStatementResultV1['columns'], name: string): number {
    const index = columns.findIndex(column => column.name === name);
    return index >= 0 && columns.findIndex((column, i) => i > index && column.name === name) < 0 ? index : -1;
}

export function projectAnalyticsViewSeries({ queryRef, mapping, range, observedAtMs = range.to, result }: ProjectSeriesInput): AnalyticsViewSeriesResult {
    const provenance = { queryRef, completeness: result.completeness };
    const periodIndex = uniqueColumn(result.columns, mapping.periodColumn);
    const measureIndex = uniqueColumn(result.columns, mapping.measureColumn);
    if (periodIndex < 0 || measureIndex < 0 || periodIndex === measureIndex) {
        return { unavailable: 'mapped_columns_missing', provenance } as const;
    }

    const duration = durationByGranularity[mapping.granularity];
    const epoch = mapping.granularity === 'week' ? mondayAtEpoch : 0;
    const floor = (instant: number) => epoch + Math.floor((instant - epoch) / duration) * duration;
    const start = range.from === floor(range.from) ? range.from : floor(range.from) + duration;
    const end = Math.min(range.to, observedAtMs);
    const completeEnd = floor(end);
    const measured = new Map<number, number>();
    for (const { cells } of result.rows) {
        const from = readAlignedTimestamp(cells[periodIndex]);
        if (!Number.isFinite(from) || from !== floor(from) || measured.has(from)) {
            return { unavailable: 'period_start_unaligned', provenance } as const;
        }
        if (from < start || from >= completeEnd) continue;
        const value = readMeasure(cells[measureIndex]);
        if (!Number.isFinite(value)) return { unavailable: 'measure_not_numeric', provenance } as const;
        measured.set(from, value);
    }

    const periods = Array.from(measured.entries()).sort(([left], [right]) => left - right)
        .map(([from, value]) => ({ period: { from, to: from + duration }, value }));
    const missingPeriods: Period[] = [];
    let next = start;
    for (const { period } of periods) {
        if (period.from > next) missingPeriods.push({ from: next, to: period.from });
        next = period.to;
    }
    const tail = next < completeEnd ? { from: next, to: completeEnd } : undefined;
    if (tail && result.completeness.complete) missingPeriods.push(tail);
    return {
        periods, provenance,
        ...(missingPeriods.length ? { missingPeriods } : {}),
        ...(completeEnd < end && end > range.from && completeEnd >= 0
            ? { incompleteCurrentPeriod: { from: completeEnd, to: completeEnd + duration } } : {}),
        ...(tail && !result.completeness.complete ? { truncatedTail: tail } : {}),
    };
}
