import { describe, expect, it, vi } from 'vitest';
import { DATABASE_STATS_READ_ACTION_ID_V1, TELEMETRY_METRICS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { POSTHOG_METRIC_ACTION_IDS, POSTHOG_PLUGIN_ID } from '@happier-dev/triage-protocol/v1';

import { projectHomeWidgetDatabaseProjectReads, projectHomeWidgetMetricPin, readHomeWidgetMetricSnapshot } from './homeWidgetMetricData';
import type { HomeWidgetMetricAction } from './homeWidgetMetricData';
import { projectHomeWidgetSnapshot } from './homeWidgetData';

const scope = { serverId: 'home', accountId: 'viewer' };
const cases: readonly {
    identity: { pluginId: string; localId: string }; source: string; machineId?: string;
    metric: HomeWidgetMetricAction['widgetMetric']; value: unknown;
}[] = [
    { identity: parseQualifiedPluginActionId(TELEMETRY_METRICS_READ_ACTION_ID_V1)!, source: 'Telemetry', machineId: 'collector',
        metric: { template: 'line', unit: { kind: 'duration' }, dataPath: 'trend',
            dataWhen: { op: 'eq', path: 'result.measurements.basis', value: 'metric_points' },
            points: { timePath: 'until', valuePath: 'p95' } },
        value: { result: { measurements: { basis: 'metric_points' } }, trend: [{ until: 10, p95: 12 }, { until: 20, p95: 16 }] } },
    { identity: parseQualifiedPluginActionId(DATABASE_STATS_READ_ACTION_ID_V1)!, source: 'Database', machineId: 'controller',
        metric: { template: 'figure', dataPath: 'observation.data.bytes', unit: { kind: 'bytes' } },
        value: { ok: true, operation: 'stats.read', observation: { data: { bytes: '12' } } } },
    { identity: { pluginId: POSTHOG_PLUGIN_ID, localId: POSTHOG_METRIC_ACTION_IDS.readSavedInsight }, source: 'PostHog',
        metric: { template: 'line', dataPath: 'series', asOfPath: 'asOf', sensitivePath: 'sensitive' },
        value: { kind: 'ready', asOf: 42, sensitive: true, series: [{ label: 'Events', points: [{ x: 10, y: 12 }, { x: 20, y: 16 }] }] } },
];

describe('Home Screen Metric bindings', () => {
    it('lists one Workbench catalog on each current Project installation, bypassing missing and foreign Machines', () => {
        const ref = { id: 'worktree', serverId: 'home', machineId: 'machine', createdAtMs: 0, rootPath: '/work',
            projectKey: 'project' };
        const installations = new Map([['machine', 'current-installation']]);
        expect(projectHomeWidgetDatabaseProjectReads(scope, [
            ref, { ...ref, id: 'second-worktree' }, { ...ref, id: 'other-home', serverId: 'other' },
            { ...ref, id: 'missing', machineId: 'unknown' },
        ], installations)).toEqual([{
            machineId: 'machine', input: { scope: {
                kind: 'project', accountId: 'viewer', projectKey: 'project', installationId: 'current-installation',
            } },
        }]);
    });

    it.each(cases)('reads the admitted $source target and preserves its metric template', async ({ identity, source, machineId, metric, value }) => {
        const action = { pluginId: identity.pluginId, id: identity.localId, widgetMetric: metric };
        const input = { target: 'selected-target' };
        const pin = projectHomeWidgetMetricPin({ scope, action, key: ['selected-target'], title: 'Private title', source,
            privacy: 'status_only', machineId, readInput: () => input });
        const invoke = vi.fn(async () => value);
        const result = await readHomeWidgetMetricSnapshot(pin, 42, invoke);
        expect(invoke.mock.calls).toEqual([[identity, input, machineId]]);
        expect(projectHomeWidgetSnapshot(result, false)).toMatchObject({
            title: '', template: metric?.template, asOf: 42, state: 'ok',
        });
        expect(result.data).toMatchObject(metric?.template === 'line'
            ? { points: [{ t: 10, v: 12 }, { t: 20, v: 16 }] } : { value: 12 });
        expect(projectHomeWidgetMetricPin({ scope: { ...scope, accountId: 'other' }, action, key: ['selected-target'],
            title: '', source, privacy: 'status_only', readInput: () => input }).subject.id).not.toBe(pin.subject.id);
    });

    it('publishes third-party steps without private titles or names at status only', async () => {
        const action = { pluginId: 'test.plugin', id: 'read', widgetMetric: { template: 'steps', dataPath: 'timeline' } } as const;
        const pin = projectHomeWidgetMetricPin({ scope, action, key: ['one'], title: 'Customer migration', source: 'Source',
            privacy: 'status_only', readInput: () => ({}) });
        const subject = await readHomeWidgetMetricSnapshot(pin, 42, async () => ({
            timeline: [{ label: 'Private step', state: 'failed', start: 10, end: 20 }],
        }));
        const snapshot = JSON.parse(JSON.stringify(projectHomeWidgetSnapshot(subject, false)));
        expect(snapshot.data).toEqual({ template: 'steps', steps: [{ state: 'failed', startedAt: 10, endedAt: 20 }] });
        expect(JSON.stringify(snapshot)).not.toContain('Customer migration');
        expect(projectHomeWidgetSnapshot({ ...subject, privacy: 'title_only' }, false).data)
            .toMatchObject({ steps: [{ name: 'Private step' }] });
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
