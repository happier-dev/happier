import { describe, expect, it } from 'vitest';
import { projectHomeWidgetSnapshot } from '../../../../activity/adapters/ios/widgets/homeWidgetData';
import type { PluginUiActionProjection } from './projection';
import { listPluginWidgetMetricActions, projectPluginWidgetMetric } from './widgetMetrics';

type Binding = NonNullable<PluginUiActionProjection['widgetMetric']>;
const project = (widgetMetric: Binding, result: unknown) => {
    const facts = projectPluginWidgetMetric({ now: 160, action: { widgetMetric }, result })!;
    return projectHomeWidgetSnapshot({
        ...facts, id: 'pin', kind: 'metric', title: 'Revenue', subtitle: 'Example', source: 'Example',
        glyph: 'chart.xyaxis.line', privacy: 'include_preview',
    }, false);
};

describe('phone widget metric projection', () => {
    it('keeps the chart gaps, omits chart presentation, and protects a typed currency', () => {
        const snapshot = project({
            template: 'line', dataPath: 'series', unit: { kind: 'currency', code: 'EUR' },
        }, { series: [{ label: 'Signups', color: 'private-provider-style', points: [
            { x: 100, y: 0 }, { x: 130, y: null }, { x: 160, y: 8 },
        ] }] });
        expect(snapshot).toMatchObject({
            v: 1, template: 'line', state: 'ok', sensitive: true,
            data: { points: [{ t: 100, v: 0 }, { t: 130, v: null }, { t: 160, v: 8 }] },
        });
        expect(JSON.stringify(snapshot)).not.toContain('private-provider-style');
    });

    it('shows the latest numeric reading when a Line has too few points to draw', () => {
        expect(project({ template: 'line', dataPath: 'series' }, {
            series: [{ label: 'Requests', points: [{ x: 130, y: 8 }] }],
        })).toMatchObject({ template: 'figure', state: 'ok', data: { value: 8 } });
    });

    it('projects the same telemetry rows, recent bars and a database decimal byte count', () => {
        const trend = Array.from({ length: 40 }, (_, until) => ({ until, p95: until === 39 ? 7 : null, value: until }));
        const bars = project({
            template: 'bars', dataPath: 'trend', points: { timePath: 'until', valuePath: 'p95', fallbackValuePath: 'value' },
        }, { trend });
        expect(bars).toMatchObject({ template: 'bars', data: { buckets: expect.arrayContaining([{ t: 39, v: 7 }]) } });
        expect(bars.data.template === 'bars' && bars.data.buckets).toHaveLength(31);
        expect(project({ template: 'figure', dataPath: 'stats.bytes', unit: { kind: 'bytes' } }, {
            stats: { bytes: '2048' },
        })).toMatchObject({ template: 'figure', state: 'ok', data: { value: 2048 }, sensitive: false });
    });

    it('computes a Figure comparison and usual band without exposing the sample history', () => {
        expect(project({
            template: 'figure', dataPath: 'metric', comparePath: 'previous', priorPeriodsPath: 'prior',
        }, { metric: { value: 9 }, previous: { value: 6, label: 'previous week' }, prior: [1, 2, 3, 4, 5, 6, 7, 8] }))
            .toMatchObject({ data: { value: 9, compare: { value: 6, label: 'previous week' } }, delta: { absolute: 3, percent: 50 }, usual: { low: 1, high: 8 } });
    });

    it('keeps the current catalog facts and excludes a dormant declaration', () => {
        const metric = { id: 'metric', widgetMetric: { template: 'figure', dataPath: 'value' } } as PluginUiActionProjection;
        expect(listPluginWidgetMetricActions({ 'plugin/actions/metric': metric, dormant: { ...metric, available: false } }))
            .toEqual([metric]);
    });

    it('does not turn a sampled request into a population latency line', () => {
        expect(project({
            template: 'line', dataPath: 'trend',
            dataWhen: { op: 'eq', path: 'result.measurements.basis', value: 'metric_points' },
            points: { timePath: 'until', valuePath: 'value' },
        }, { result: { measurements: { basis: 'sampled_spans' } }, trend: [{ until: 100, value: 5 }, { until: 130, value: 8 }] }))
            .toMatchObject({ template: 'figure', state: 'empty', data: { value: null } });
    });

    it('uses the existing meter, interval, ribbon and ranked row fields', () => {
        expect(project({
            template: 'meter', dataPath: 'meter', window: { startPath: 'window.start', endPath: 'window.end' },
        }, { meter: { value: 10, capacity: 100 }, window: { start: 100, end: 200 } }))
            .toMatchObject({ data: { meter: { used: 10, limit: 100, resetAt: 200 } }, pace: 10 * (100 / 60) });
        expect(project({ template: 'steps', dataPath: 'intervals' }, {
            intervals: [{ label: 'Compile', start: 100, end: 120, state: 'failed' }],
        })).toMatchObject({ data: { steps: [{ name: 'Compile', startedAt: 100, endedAt: 120, state: 'failed' }] } });
        expect(project({ template: 'status', dataPath: 'ribbon' }, { ribbon: { state: 'waiting', ticks: [{ at: 100, state: 'failed' }] } }))
            .toMatchObject({ data: { status: 'waiting', history: [{ t: 100, state: 'failed' }] } });
        expect(project({ template: 'list', dataPath: 'rows' }, { rows: [{ label: 'Apple' }, { label: 'Pear' }] }))
            .toMatchObject({ data: { count: { exact: 2 }, rows: [{ title: 'Apple' }, { title: 'Pear' }] } });
    });
});
