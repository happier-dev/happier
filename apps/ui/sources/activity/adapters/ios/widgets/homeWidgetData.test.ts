import { describe, expect, it, vi } from 'vitest';

import { homeWidgetKinds, parseHomeWidgetConfigurations, projectHomeWidgetSnapshot,
    type HomeWidgetSubject, type HomeWidgetTemplateData } from './homeWidgetData';
import { createHomeWidgetPublisher, type HomeWidgetStorage } from './homeWidgetPublisher';
import { projectHomeWidgetCumulativeCost, projectHomeWidgetFleetData, projectHomeWidgetQuota,
    projectHomeWidgetReviewQueueData, projectHomeWidgetStatus, projectHomeWidgetWorkflowTitle } from './homeWidgetAccountData';

const figure: HomeWidgetSubject = {
    kind: 'usage', id: 'a'.repeat(64), title: 'Spend today', subtitle: 'Today', source: 'Usage',
    glyph: 'chart.bar', recency: 140, state: 'ok', privacy: 'status_only',
    unit: { kind: 'currency', code: 'USD' }, window: { start: 100, end: 200, label: 'Today' },
    data: { template: 'figure', value: 25, compare: { value: 20, label: 'Yesterday' } },
    priorPeriods: [12, 19, 11, 20, 14, 17, 15, 18],
};

describe('Home Screen widget data', () => {
    it('reports all fleet presence classes without treating unknown machines as offline', () => {
        const data = projectHomeWidgetFleetData({ online: 3, offline: 1, unknown: 2 }, {
            online: 'Online', offline: 'Offline', unknown: 'Unknown',
        });
        expect(data).toMatchObject({ rows: [
            { state: 'ok', title: '3 Online', since: 0 },
            { state: 'unknown', title: '1 Offline', since: 0 },
            { state: 'unknown', title: '2 Unknown', since: 0 },
        ] });
        expect(projectHomeWidgetSnapshot({ ...figure, kind: 'status', data }, false).data).toEqual({
            template: 'list', count: { exact: 6 }, reachable: 3, rows: [
                { state: 'ok', title: '', since: 0 },
                { state: 'unknown', title: '', since: 0 },
                { state: 'unknown', title: '', since: 0 },
            ],
        });
    });

    it('keeps a paged Review queue count at least the loaded count and carries owner attention', () => {
        const rows = [{ state: 'completed' as const, updatedAt: 10, needsYou: { needsYou: true } }];
        expect(projectHomeWidgetReviewQueueData(rows, true, 'Loaded', () => 'Completed')).toEqual({
            template: 'list', count: { atLeast: 1, coverage: 'Loaded' },
            rows: [{ state: 'waiting', title: 'Completed', since: 10, needsYou: true }],
        });
        expect(projectHomeWidgetReviewQueueData(rows, false, 'Loaded', () => 'Completed').count).toEqual({ exact: 1 });
    });

    it('keeps private Workflow names out of the status-only picker and snapshots', () => {
        expect(projectHomeWidgetWorkflowTitle('status_only', 'Private release', 'Workflow')).toBe('Workflow');
        expect(projectHomeWidgetWorkflowTitle('title_only', 'Private release', 'Workflow')).toBe('Private release');
    });

    it('projects quota reset and uses the owner forecast only when supplied', () => {
        const window = { remainingFraction: 0.75, resetAtMs: 200, windowDurationMs: 100, pace: null };
        expect(projectHomeWidgetQuota(window)).toEqual({
            data: { template: 'meter', meter: { used: 25, limit: 100, start: 100, resetAt: 200 } },
            pace: null,
        });
        expect(projectHomeWidgetQuota({ ...window, pace: { projectedUsedFraction: 0.4 } }).pace).toBe(40);
        expect(projectHomeWidgetQuota({ ...window, resetAtMs: null }).data.meter.resetAt).toBe(0);
        const subject = { ...figure, ...projectHomeWidgetQuota(window), unit: { kind: 'percent' } as const };
        expect(projectHomeWidgetSnapshot(subject, false).pace).toBeUndefined();
    });

    it('draws cumulative spend through witnessed buckets without inventing totals across a missing bucket', () => {
        expect(projectHomeWidgetCumulativeCost([
            { timestamp: 1, cost: 5 }, { timestamp: 2, cost: 0 }, { timestamp: 3, cost: null },
            { timestamp: 4, cost: 10 },
        ])).toEqual([{ t: 1000, v: 5 }, { t: 2000, v: 5 }, { t: 3000, v: null }, { t: 4000, v: null }]);
        expect(projectHomeWidgetCumulativeCost([{ timestamp: 1, cost: 5, partialCost: true }])).toEqual([{ t: 1000, v: null }]);
    });

    it('shows failed status and preserves unobserved history cells without publishing addresses', () => {
        expect(projectHomeWidgetStatus('down', 200, [
            { dayStartAt: 100, tone: 'unobserved' }, { dayStartAt: 200, tone: 'down' },
        ])).toEqual({ template: 'status', status: 'failed', detail: '', since: 200,
            history: [{ t: 100, state: 'none' }, { t: 200, state: 'failed' }] });
    });

    it('rejects unsupported versions and conflicting configuration IDs', () => {
        const placement = { id: 'one', kind: 'usage', entityId: figure.id, showSensitive: true };
        expect(parseHomeWidgetConfigurations(JSON.stringify({ v: 2, placements: [placement] }))).toBeNull();
        expect(parseHomeWidgetConfigurations(JSON.stringify({ v: 1, placements: [placement, { ...placement, kind: 'metric' }] }))).toBeNull();
        expect(parseHomeWidgetConfigurations(JSON.stringify({ v: 1, placements: [placement] }))).toEqual([placement]);
    });

    it('projects money sensitivity independently for each pin and derives comparison, pace and range', () => {
        expect(projectHomeWidgetSnapshot(figure, false)).toMatchObject({
            sensitive: true, delta: { absolute: 5, percent: 25 }, pace: 62.5, usual: { low: 11, high: 20 },
        });
        expect(projectHomeWidgetSnapshot(figure, true).sensitive).toBe(false);
        expect(JSON.parse(JSON.stringify(projectHomeWidgetSnapshot({ ...figure, priorPeriods: [1, 2] }, false)))).not.toHaveProperty('usual');
    });

    it('preserves missing observations and bounds the latest draw window without serializing owner fields', () => {
        const points = Array.from({ length: 80 }, (_, t) => ({ t, v: t === 79 ? null : t, private: 'secret' }));
        const result = projectHomeWidgetSnapshot({
            ...figure, data: { template: 'line', shape: 'level', points }, title: '👩'.repeat(25),
            privacy: 'title_only',
        }, false);
        expect(Array.from(result.title)).toHaveLength(24);
        expect(result.data).toMatchObject({
            template: 'line', points: [{ t: 20, v: 20 }, ...points.slice(21, 79).map(({ t, v }) => ({ t, v })), { t: 79, v: null }],
        });
        expect(JSON.stringify(result)).not.toContain('secret');
    });

    it('publishes picker lists and only the pinned data, reloads on material changes, and retires old snapshots', async () => {
        const files = new Map<string, string>([
            ['placements.json', JSON.stringify({ v: 1, placements: [{ id: 'one', kind: 'usage', entityId: figure.id, showSensitive: false }] })],
        ]);
        const reload = vi.fn();
        const store: HomeWidgetStorage = {
            read: async name => files.get(name) ?? null,
            list: () => [...files.keys()],
            replace: async (name, value) => { files.set(name, value); },
            remove: name => { files.delete(name); },
            reload,
        };
        const publisher = createHomeWidgetPublisher(store);
        await publisher.publish([figure, { ...figure, id: 'b'.repeat(64) }]);
        expect(homeWidgetKinds.every(kind => files.has(`entities-${kind}.json`))).toBe(true);
        expect(JSON.parse(files.get('entities-usage.json')!)).toEqual({
            v: 1, entities: ['a', 'b'].map(prefix => ({
                id: prefix.repeat(64), title: 'Spend today', subtitle: 'Today', kind: 'usage', needsYou: false, recency: 140,
            })),
        });
        expect(JSON.parse(files.get('snapshot-usage-one.json')!).data.value).toBe(25);
        expect(files.size).toBe(9);
        reload.mockClear();
        await publisher.publish([figure]);
        expect(reload).not.toHaveBeenCalled();
        await publisher.publish([figure], true);
        expect(reload).toHaveBeenCalledWith(new Set(['usage']));
        await publisher.publish([]);
        expect(files.has('snapshot-usage-one.json')).toBe(false);
        expect(JSON.parse(files.get('entities-usage.json')!).entities).toEqual([]);
    });

    it('measures filled templates at the largest supported draw window', () => {
        // JSON escapes a control character as six bytes. Oversupply each owner list
        // to exercise the cap while measuring very wide finite doubles.
        const text = '\u0001'.repeat(61);
        const wide = -0.0000012345678901234567;
        const points = Array.from({ length: 180 }, (_, index) => ({ t: wide - index * 1e-21, v: wide }));
        const meter = { used: wide, limit: wide, start: wide, resetAt: wide };
        const row = { state: 'waiting', title: text, whisper: text, since: wide, needsYou: true, share: wide } as const;
        const list = { template: 'list', count: { atLeast: wide, coverage: text }, rows: Array(8).fill(row) } as const;
        const steps = { template: 'steps', total: wide, fraction: wide, startedAt: wide,
            steps: Array(14).fill({ name: text, state: 'waiting', startedAt: wide, endedAt: wide }) } as const;
        const status = { template: 'status', status: 'running', detail: text, since: wide,
            history: points.map(({ t }) => ({ t, state: 'running' as const })) } as const;
        const bars = { template: 'bars', value: Math.abs(wide), compare: { value: wide * 0.9, label: text },
            buckets: points.map(point => ({ ...point, v: Math.abs(point.v) })), partial: true } as const;
        const line = { template: 'line', shape: 'cumulative',
            rows: Array(8).fill({ label: text, value: wide, points }) } as const;
        const templates: Record<(typeof homeWidgetKinds)[number], readonly HomeWidgetTemplateData[]> = {
            workflow: [steps, status], sessions: [list], triage: [list], reviews: [list],
            usage: [bars, { template: 'line', shape: 'cumulative', points, compare: points, hourlyWeek: true },
                { template: 'meter', meter, rows: Array(4).fill({ ...meter, label: text }) }],
            status: [status, list], metric: [line],
        };
        const bytesByKind = Object.fromEntries(homeWidgetKinds.map(kind => [kind, Math.max(...templates[kind].map(data => {
            const snapshot = projectHomeWidgetSnapshot({
                ...figure, kind, title: text, source: text, recency: wide,
                state: 'unreachable', privacy: 'include_preview', window: { start: wide * 2, end: wide / 2, label: text },
                needsYou: { question: text, since: wide }, data,
            }, false);
            return new TextEncoder().encode(JSON.stringify({ ...snapshot, showSensitive: false })).length;
        }))]));
        console.info('Widget snapshot bytes', JSON.stringify(bytesByKind));
        expect(bytesByKind).toMatchObject({
            workflow: expect.any(Number), sessions: expect.any(Number), triage: expect.any(Number),
            reviews: expect.any(Number), usage: expect.any(Number), status: expect.any(Number), metric: expect.any(Number),
        });
        expect(Object.values(bytesByKind).every(bytes => bytes <= 28 * 1024)).toBe(true);
    });
});

it('honours a matching App Group quiet write until the exact local midnight expiry', async () => {
    const subject: HomeWidgetSubject = { ...figure, needsYou: { since: 42 } };
    const quietUntil = new Date(2026, 10, 30).getTime();
    const files = new Map([
        ['placements.json', JSON.stringify({ v: 1, placements: [{ id: 'one', kind: 'usage', entityId: subject.id, showSensitive: false }] })],
        [`quiet-${subject.id}.json`, JSON.stringify({ subject: subject.id, quietUntil })],
    ]);
    const publisher = createHomeWidgetPublisher({
        read: async name => files.get(name) ?? null, list: () => [...files.keys()],
        replace: async (name, value) => { files.set(name, value); },
        remove: name => { files.delete(name); }, reload: () => {},
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(quietUntil - 1);
    try {
        await publisher.publish([subject]);
        expect(JSON.parse(files.get('entities-usage.json')!).entities[0].needsYou).toBe(false);
        expect(JSON.parse(files.get('snapshot-usage-one.json')!)).toMatchObject({ quietUntil, needsYou: { since: 42 } });
        clock.mockReturnValue(quietUntil);
        await publisher.publish([subject]);
        expect(JSON.parse(files.get('entities-usage.json')!).entities[0].needsYou).toBe(true);
        expect(JSON.parse(files.get('snapshot-usage-one.json')!)).not.toHaveProperty('quietUntil');
    } finally { clock.mockRestore(); }
});
