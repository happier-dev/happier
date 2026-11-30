import { describe, expect, it, vi } from 'vitest';

import { projectHomeWidgetMetricPin, readHomeWidgetMetricSnapshot } from './homeWidgetMetricData';
import { projectHomeWidgetSnapshot } from './homeWidgetData';

const scope = { serverId: 'home', accountId: 'viewer' };

describe('Home Screen Metric bindings', () => {
    it.each([
        ['happier.telemetry', 'capture/metrics/read', 'Telemetry'],
        ['happier.database', 'stats/read', 'Database'],
        ['happier.posthog', 'posthog/saved-insight/read', 'PostHog'],
    ])('reads the exact admitted %s target and preserves its metric template', async (pluginId, id, source) => {
        const action = { pluginId, id, widgetMetric: { template: 'figure', dataPath: 'value' } } as const;
        const input = { target: 'selected-target' };
        const pin = projectHomeWidgetMetricPin({ scope, action, key: ['selected-target'], title: 'Private title', source,
            privacy: 'status_only', machineId: 'owner', readInput: () => input });
        const invoke = vi.fn(async () => ({ value: 12 }));
        const result = await readHomeWidgetMetricSnapshot(pin, 42, invoke);
        expect(invoke.mock.calls).toEqual([[{ pluginId, localId: id }, input, 'owner']]);
        expect(projectHomeWidgetSnapshot(result, false)).toMatchObject({
            title: source, template: 'figure', asOf: 42, state: 'ok', data: { value: 12 },
        });
        expect(projectHomeWidgetMetricPin({ scope: { ...scope, accountId: 'other' }, action, key: ['selected-target'],
            title: '', source, privacy: 'status_only', readInput: () => input }).subject.id).not.toBe(pin.subject.id);
    });

    it('keeps a denied provider result separate from an empty metric', async () => {
        const action = { pluginId: 'test.plugin', id: 'read', widgetMetric: { template: 'figure', dataPath: 'value' } } as const;
        const pin = projectHomeWidgetMetricPin({ scope, action, key: ['one'], title: 'One', source: 'Source',
            privacy: 'title_only', readInput: () => ({}) });
        const result = await readHomeWidgetMetricSnapshot(pin, 42, async () => ({
            kind: 'unavailable', failure: { class: 'permission', code: 'denied' },
        }));
        expect(result).toMatchObject({ state: 'noAccess', data: { template: 'figure', value: null } });
    });
});
