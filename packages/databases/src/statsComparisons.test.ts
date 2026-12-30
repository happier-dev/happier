import { describe, expect, it } from 'vitest';
import { compareDatabaseEvidenceWindowsV1, compareDatabaseStatsCountersV1, compareDatabaseStatsSizeV1, projectDatabaseStatsCounterSampleV1 } from './statsComparisons.js';
import type { DatabaseMeasuredWindowV1 } from './statsComparisons.js';
import type { DatabaseStatsCounterSampleV1, DatabaseStatsObservationV1 } from '@happier-dev/plugin-sdk/database';

const sample = (rows: DatabaseStatsCounterSampleV1['rows'], observedAtMs: number): DatabaseStatsCounterSampleV1 => ({
    engineId: 'postgresql', observedAtMs, coverage: { status: 'complete' }, rows,
    intervalBasis: { bindingKey: 'deployment:one', databaseIdentity: '16384', selectionKey: 'statements:totalTime:page-one', statsResetAt: '2026-11-16T00:00:00Z' },
});
describe('database stats comparisons', () => {
    it('compares retained measured windows without inventing a result for incomplete or incompatible evidence', () => {
        const compare = compareDatabaseEvidenceWindowsV1;
        const before: DatabaseMeasuredWindowV1 = { measure: 'p95', unit: 'ms', basis: 'metric_points', value: 100,
            window: { since: 1000, until: 2000 }, completeness: 'complete', reasons: [], producers: [] };
        const after = { ...before, value: 180, window: { since: 2000, until: 3000 } };
        expect(compare(before, after)).toEqual({ status: 'comparable', before: 100, after: 180, change: 80, changePercent: 80 });
        expect(compare({ ...before, value: 0 }, after)).toMatchObject({ status: 'comparable', changePercent: null });
        expect(compare({ ...before, completeness: 'partial', reasons: ['sampled_traffic'] }, after))
            .toEqual({ status: 'inconclusive', reasons: ['sampled_traffic'] });
        expect(compare(before, { ...after, basis: 'sampled_spans' })).toEqual({ status: 'inconclusive', reasons: ['incompatible_measurements'] });
        expect(compare(before, { ...after, value: undefined, reasons: ['no_traffic'] }))
            .toEqual({ status: 'inconclusive', reasons: ['no_traffic'] });
        expect(compare(before, { ...after, window: { since: 1500, until: 2500 } }))
            .toEqual({ status: 'inconclusive', reasons: ['incompatible_windows'] });
        expect(compare(before, { ...after, producers: [{ serviceVersion: 'one' }, { serviceVersion: 'two' }] }))
            .toEqual({ status: 'inconclusive', reasons: ['mixed_versions'] });
        const partialBefore: DatabaseMeasuredWindowV1 = { ...before, completeness: 'partial', reasons: ['boundary_gap'] };
        const partialAfter: DatabaseMeasuredWindowV1 = { ...after, completeness: 'partial', reasons: ['boundary_gap'] };
        expect(compare(partialBefore, partialAfter)).toMatchObject({ status: 'comparable', changePercent: 80 });
        expect(compare(partialBefore, { ...partialAfter, completeness: 'unknown', reasons: ['boundary_gap', 'gap'] }))
            .toEqual({ status: 'inconclusive', reasons: ['boundary_gap', 'gap'] });
    });
    it('requires equal measured exposure for additive aggregates from requested windows of equal length', () => {
        const before: DatabaseMeasuredWindowV1 = { measure: 'process.cpu.time', unit: 's', basis: 'metric_points', value: 20,
            window: { since: 0, until: 60_000 }, observedWindow: { since: 40_000, until: 60_000 },
            completeness: 'partial', reasons: ['boundary_gap'], producers: [] };
        const after: DatabaseMeasuredWindowV1 = { ...before, window: { since: 60_000, until: 120_000 },
            observedWindow: { since: 100_000, until: 120_000 } };
        expect(compareDatabaseEvidenceWindowsV1(before, after, { previousMs: 20_000, currentMs: 20_000 }))
            .toMatchObject({ status: 'comparable', changePercent: 0 });
        expect(compareDatabaseEvidenceWindowsV1(before, { ...after, value: 40, observedWindow: { since: 80_000, until: 120_000 } },
            { previousMs: 20_000, currentMs: 40_000 })).toEqual({ status: 'inconclusive', reasons: ['incompatible_windows'] });
        expect(compareDatabaseEvidenceWindowsV1(before, after, { previousMs: undefined, currentMs: 20_000 }))
            .toEqual({ status: 'inconclusive', reasons: ['incompatible_windows'] });
    });
    it('retains only the selected statement counters and reset evidence from a native look', () => {
        const observation = {
            v: 1, status: 'available', group: 'statements', engineId: 'postgresql', observedAtMs: 2000,
            scope: { database: 'example' }, coverage: { status: 'complete' }, completeness: { complete: true },
            intervalBasis: { bindingKey: 'deployment:one', databaseIdentity: '16384', selectionKey: 'statements:selected',
                rowResetMarkers: { selected: 'start', another: 'old' } },
            data: [
                { key: 'another', database: 'example', shape: 'select user_id from example', calls: '30',
                    totalTimeMs: 590, rows: '30', nativeTimeUnit: 'milliseconds' },
                { key: 'selected', database: 'example', shape: 'select id from example', calls: '20',
                    totalTimeMs: 200, rows: '20', nativeTimeUnit: 'milliseconds' },
            ],
        } satisfies DatabaseStatsObservationV1;
        expect(projectDatabaseStatsCounterSampleV1(observation, ['selected'])).toEqual({
            engineId: 'postgresql', observedAtMs: 2000, coverage: { status: 'complete' },
            intervalBasis: { bindingKey: 'deployment:one', databaseIdentity: '16384', selectionKey: 'statements:selected',
                rowResetMarkers: { selected: 'start' } },
            rows: [{ key: 'selected', calls: '20', totalTimeMs: 200, rows: '20' }],
        });
    });
    it('compares common keys with lossless deltas and computes mean from total time rather than subtracting means', () => {
        const before = sample([{ key: 'db:user:query:top', calls: '9007199254740993', totalTimeMs: 100, rows: '9007199254740998' },
            { key: 'evicted', calls: '5', totalTimeMs: 20, rows: '5' }], 1000);
        const after = sample([{ key: 'db:user:query:top', calls: '9007199254740995', totalTimeMs: 190, rows: '9007199254741008' },
            { key: 'new', calls: '8', totalTimeMs: 4, rows: '9' }], 2000);
        expect(compareDatabaseStatsCountersV1(before, after)).toEqual({ status: 'available', fromMs: 1000, toMs: 2000,
            rows: [{ key: 'db:user:query:top', calls: '2', totalTimeMs: 90, rows: '10', meanTimeMs: 45 }], missingKeys: ['evicted'] });
    });
    it('reports the interval as unavailable when no displayed statement occurs in both samples', () => {
        const before = sample([{ key: 'evicted', calls: '10', totalTimeMs: 50, rows: '30' }], 1000);
        const after = sample([{ key: 'replacement', calls: '3', totalTimeMs: 20, rows: '15' }], 2000);
        expect(compareDatabaseStatsCountersV1(before, after))
            .toEqual({ status: 'unavailable', reason: 'comparison_unavailable' });
    });
    it('makes resets, changed bindings, and partial observations unavailable instead of claiming improvement', () => {
        const before = sample([{ key: 'a', calls: '10', totalTimeMs: 50, rows: '30' }], 1000);
        const after = sample([{ key: 'a', calls: '9', totalTimeMs: 60, rows: '40' }], 2000);
        expect(compareDatabaseStatsCountersV1(before, after)).toEqual({ status: 'unavailable', reason: 'counter_reset' });
        expect(compareDatabaseStatsCountersV1(before, { ...after, intervalBasis: { ...after.intervalBasis, bindingKey: 'deployment:two' } }))
            .toEqual({ status: 'unavailable', reason: 'comparison_unavailable' });
        const restricted = { ...after, coverage: { status: 'partial', reasons: ['visibility_restricted'] } } satisfies DatabaseStatsCounterSampleV1;
        expect(compareDatabaseStatsCountersV1(before, restricted))
            .toEqual({ status: 'unavailable', reason: 'visibility_restricted' });
        expect(compareDatabaseStatsCountersV1(undefined, restricted))
            .toEqual({ status: 'unavailable', reason: 'visibility_restricted' });
        expect(compareDatabaseStatsCountersV1({ ...restricted, observedAtMs: 1000 }, after))
            .toEqual({ status: 'unavailable', reason: 'visibility_restricted' });
        expect(compareDatabaseStatsCountersV1(before, { ...after, coverage: { status: 'partial', reasons: ['eviction_possible'] } }))
            .toEqual({ status: 'unavailable', reason: 'partial_observation' });
    });
    it('compares samples whose engine exposes no per-statement reset time, and still sees counters that went down', () => {
        const coverage = { status: 'partial', reasons: ['reset_marker_unavailable'] } satisfies DatabaseStatsCounterSampleV1['coverage'];
        const before = { ...sample([{ key: 'a', calls: '10', totalTimeMs: 50, rows: '30' }], 1000), coverage };
        const after = { ...sample([{ key: 'a', calls: '12', totalTimeMs: 70, rows: '36' }], 2000), coverage };
        expect(compareDatabaseStatsCountersV1(before, after)).toMatchObject({ status: 'available', rows: [{ calls: '2', totalTimeMs: 20 }] });
        expect(compareDatabaseStatsCountersV1(after, { ...before, observedAtMs: 3000 })).toEqual({ status: 'unavailable', reason: 'counter_reset' });
    });
    it('does not manufacture a mean without calls, or a first interval without a baseline', () => {
        const before = sample([{ key: 'a', calls: '10', totalTimeMs: 50, rows: '30' }], 1000);
        expect(compareDatabaseStatsCountersV1(undefined, before)).toEqual({ status: 'unavailable', reason: 'previous_sample_required' });
        expect(compareDatabaseStatsCountersV1(before, { ...before, observedAtMs: 2000 })).toMatchObject({ status: 'available', rows: [{ meanTimeMs: null }] });
    });
    it('rejects a per-statement reset even when newer cumulative counters have caught up', () => {
        const before = sample([{ key: 'a', calls: '10', totalTimeMs: 50, rows: '30' }], 1000);
        const after = sample([{ key: 'a', calls: '20', totalTimeMs: 100, rows: '60' }], 2000);
        expect(compareDatabaseStatsCountersV1({ ...before, intervalBasis: { ...before.intervalBasis, rowResetMarkers: { a: 'first' } } },
            { ...after, intervalBasis: { ...after.intervalBasis, rowResetMarkers: { a: 'reset-later' } } }))
            .toEqual({ status: 'unavailable', reason: 'comparison_unavailable' });
    });
    it('keeps signed size growth exact, rejects a changed deployment and requires increasing sample time', () => {
        const before = { bytes: '9007199254741008', observedAtMs: 1000, bindingKey: 'deployment:one' };
        expect(compareDatabaseStatsSizeV1(before, { ...before, bytes: '9007199254740993', observedAtMs: 2000 }))
            .toEqual({ status: 'available', bytes: '-15', fromMs: 1000, toMs: 2000 });
        expect(compareDatabaseStatsSizeV1(before, { ...before, bindingKey: 'deployment:two', observedAtMs: 2000 }))
            .toEqual({ status: 'unavailable', reason: 'comparison_unavailable' });
        expect(compareDatabaseStatsSizeV1(before, before)).toEqual({ status: 'unavailable', reason: 'comparison_unavailable' });
    });
});
