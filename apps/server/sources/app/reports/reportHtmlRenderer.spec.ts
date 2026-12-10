import { describe, expect, it } from 'vitest';
import { projectWidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets/widgetSnapshotV1';
import { renderReportSnapshotHtml } from './reportHtmlRenderer';
import { ReportSnapshotV1Schema } from '@happier-dev/protocol/reports/reportSnapshotV1';

const document = { version: 1 as const, root: {
    kind: 'stack', children: [
        { kind: 'metric', label: 'Revenue', data: { kind: 'value', value: { total: 4200, delta: 3000 } },
            value: { path: ['total'], type: 'number' }, unit: 'USD',
            comparison: { label: 'Since last week', value: { path: ['delta'], type: 'number' }, meaning: 'good' } },
        { kind: 'chart', label: 'Daily revenue', style: 'line',
            data: { kind: 'value', value: [{ day: 'Mon', total: 1200, open: false }, { day: 'Tue', total: 4200, open: true }] },
            rows: [], x: { path: ['day'], type: 'string' }, y: { path: ['total'], type: 'number' },
            partial: { field: { path: ['open'], type: 'boolean' }, label: 'Still collecting' } },
        { kind: 'table', label: 'Orders', data: { kind: 'value', value: [{ item: 'Widget' }] },
            rows: [], columns: [{ label: 'Item', field: { path: ['item'], type: 'string' } }], incomplete: true },
    ],
} };
const preview = (() => {
    const result = projectWidgetSnapshotPreviewV1({ document, frozenByPath: new Map(),
        asOf: '2026-12-07T10:00:00.000Z', provenance: [{ label: 'Sales API' }] });
    if (!result) throw new Error('expected frozen fixture');
    return result;
})();

const snapshot = {
    v: 1,
    board: { id: 'revenue', name: 'Revenue board', revision: { headerVersion: 4, bodyVersion: 7 } },
    asOf: '2026-12-07T10:00:00.000Z',
    widgets: [{
        kind: 'snapshot',
        ref: { surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'revenue' } }, instanceId: 'sales' },
        title: 'Sales',
        preview,
    }],
} as const;

describe('renderReportSnapshotHtml', () => {
    it('aligns report series by category and renders only observed bars, including a real zero', async () => {
        const chartPreview = projectWidgetSnapshotPreviewV1({
            document: { version: 1, root: {
                kind: 'chart', label: 'Weekly sales', style: 'bar',
                data: { kind: 'value', value: [
                    { day: 'Mon', team: 'Alpha', count: 10 },
                    { day: 'Tue', team: 'Alpha', count: 20 },
                    { day: 'Tue', team: 'Beta', count: 0 },
                    { day: 'Mon', team: 'Beta', count: 30 },
                    { day: 'Mon', team: 'Gamma', count: 40 },
                ] },
                rows: [], x: { path: ['day'], type: 'string' },
                series: { path: ['team'], type: 'string' }, value: { path: ['count'], type: 'number' },
            } },
            frozenByPath: new Map(), asOf: snapshot.asOf, provenance: [],
        });
        if (!chartPreview) throw new Error('expected frozen chart');
        const frozen = ReportSnapshotV1Schema.parse({
            ...snapshot, widgets: [{ ...snapshot.widgets[0], preview: chartPreview }],
        });
        const { renderReportSnapshotBody } = await import('../account/profile/render/publicProfileRenderer.generated.mjs');
        const rendered = renderReportSnapshotBody({ snapshot: frozen, chartCid: 'test.png' });
        const bars = [...(rendered.chartSvg ?? '').matchAll(/<rect\b[^>]*\bx="([^"]+)"[^>]*\bwidth="([^"]+)"[^>]*\bheight="([^"]+)"/gu)];
        expect(bars).toHaveLength(5);
        const buckets = bars.map(([, x, width], index) => Number(x) + Number(width) / 2 - [0, 0, 1, 1, 2][index]! * Number(width));
        expect(buckets[0]).toBeCloseTo(buckets[2]!);
        expect(buckets[0]).toBeCloseTo(buckets[4]!);
        expect(buckets[1]).toBeCloseTo(buckets[3]!);
        expect(buckets[0]).not.toBeCloseTo(buckets[1]!);
        expect(bars.map(([, , , height]) => Number(height) === 0)).toEqual([false, false, false, true, false]);
    });

    it('renders one frozen board snapshot as portable HTML with a CID chart PNG', async () => {
        const rendered = await renderReportSnapshotHtml(ReportSnapshotV1Schema.parse(snapshot));

        expect(rendered.html).toContain('Revenue board');
        expect(rendered.html).toContain('4,200 USD');
        expect(rendered.html).toContain('Since last week');
        expect(rendered.html).toContain('3,000');
        expect(rendered.html).toContain('Sales API');
        expect(rendered.html).toContain('Incomplete results');
        expect(rendered.html).toContain('Daily revenue');
        expect(rendered.html).toContain('Still collecting');
        expect(rendered.html).toContain('Tue');
        expect(rendered.html).toContain('cid:board-report-chart.png');
        expect(rendered.attachments).toHaveLength(1);
        expect(rendered.attachments[0]).toMatchObject({ cid: 'board-report-chart.png', filename: 'board-report-chart.png', mime: 'image/png' });
        expect(rendered.attachments[0]!.bytes.byteLength).toBeGreaterThan(0);
    });
});
