import { expect, it } from 'vitest';
import { WidgetInstanceV1Schema } from '@happier-dev/protocol/widgets';
import { readUsageWidgetMetricPaths } from './usageWidgetMetric';

it('includes only currently applicable metric inputs in the page lens', () => {
    const rhythm = WidgetInstanceV1Schema.parse({ v: 1, id: 'metric-rhythm',
        definition: { kind: 'builtin', id: 'usage_rhythm' },
        bindings: { metric: { kind: 'value', value: 'tokens' } } });
    // The retained activity composition has no Tokens/Cost encoding, even with a saved metric.
    expect(readUsageWidgetMetricPaths(rhythm)).toEqual([]);
    expect(readUsageWidgetMetricPaths({ ...rhythm, bindings: { ...rhythm.bindings,
        style: { kind: 'value', value: 'heatmap' } } })).toEqual([]);
    expect(readUsageWidgetMetricPaths({ ...rhythm, bindings: { ...rhythm.bindings,
        style: { kind: 'value', value: 'sky' } } })).toEqual(['metric']);
    expect(readUsageWidgetMetricPaths({ ...rhythm,
        definition: { kind: 'builtin', id: 'usage_daily' }, bindings: {} })).toEqual(['metric']);
});
