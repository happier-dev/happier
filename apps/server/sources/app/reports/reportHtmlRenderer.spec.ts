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
    const renderDocument = async (root: unknown) => {
        const documentPreview = projectWidgetSnapshotPreviewV1({ document: { version: 1, root }, frozenByPath: new Map(), asOf: snapshot.asOf, provenance: [] });
        if (!documentPreview) throw new Error('expected frozen document');
        const frozen = ReportSnapshotV1Schema.parse({ ...snapshot, widgets: [{ ...snapshot.widgets[0], preview: documentPreview }] });
        const { renderReportSnapshotBody } = await import('../account/profile/render/publicProfileRenderer.generated.mjs');
        const rendered = renderReportSnapshotBody({ snapshot: frozen, chartCid: 'test.png' });
        return { markup: rendered.markup, svg: rendered.chartSvg ?? '' };
    };
    const teams = (style: 'bar' | 'area') => ({
        kind: 'chart', label: 'Weekly sales', style,
        data: { kind: 'value', value: [
            { day: 'Mon', team: 'Alpha', count: 10 },
            { day: 'Tue', team: 'Alpha', count: 20 },
            { day: 'Tue', team: 'Beta', count: 0 },
            { day: 'Mon', team: 'Beta', count: 30 },
            { day: 'Mon', team: 'Gamma', count: 40 },
        ] },
        rows: [], x: { path: ['day'], type: 'string' },
        series: { path: ['team'], type: 'string' }, value: { path: ['count'], type: 'number' },
    });

    it('stacks the bars of one period on each other inside the picture, as the Board does', async () => {
        const { svg } = await renderDocument(teams('bar'));
        const bars = [...svg.matchAll(/<rect\b[^>]*\bx="([^"]+)"[^>]*\by="([^"]+)"[^>]*\bwidth="([^"]+)"[^>]*\bheight="([^"]+)"/gu)]
            .map(match => match.slice(1).map(Number)).map(([x, y, width, height]) => ({ x: x!, top: y!, right: x! + width!, bottom: y! + height! }));
        expect(bars).toHaveLength(5);
        const [alphaMonday, alphaTuesday, betaMonday, betaTuesday, gammaMonday] = bars as [typeof bars[0] & {}, typeof bars[0] & {}, typeof bars[0] & {}, typeof bars[0] & {}, typeof bars[0] & {}];
        expect([betaMonday.x, gammaMonday.x, betaTuesday.x]).toEqual([alphaMonday.x, alphaMonday.x, alphaTuesday.x]);
        expect(alphaTuesday.x).toBeGreaterThan(alphaMonday.right);
        expect(betaMonday.bottom).toBeCloseTo(alphaMonday.top);
        expect(gammaMonday.bottom).toBeCloseTo(betaMonday.top);
        // A real zero keeps the small stub the Board draws, on top of the bar beneath it.
        expect(betaTuesday.bottom).toBeCloseTo(alphaTuesday.top);
        expect(betaTuesday.bottom - betaTuesday.top).toBeLessThan((alphaTuesday.bottom - alphaTuesday.top) / 4);
        expect(Math.min(...bars.map(bar => bar.x))).toBeGreaterThanOrEqual(0);
        expect(Math.max(...bars.map(bar => bar.right))).toBeLessThanOrEqual(640);
    });

    it('fills each area between its own edges', async () => {
        const { svg } = await renderDocument(teams('area'));
        const areas = [...svg.matchAll(/<path\b[^>]*\bd="([^"]+Z)"[^>]*\bfill="([^"]+)"/gu)];
        expect(areas.map(([, , fill]) => fill)).not.toContain('none');
        // Gamma has one period only, so it has no width to fill.
        expect(areas).toHaveLength(2);
    });

    it('marks a bar still being collected and keeps the words a snapshot froze', async () => {
        const { svg, markup } = await renderDocument({ kind: 'stack', children: [
            { kind: 'status', label: 'Query trust', value: 'Draft', tone: 'warning' },
            { kind: 'section', title: 'Largest customers', footer: 'Paid plans only', children: [{ kind: 'item', title: 'Acme', subtitle: 'Annual', detail: '1,200' }] },
            { kind: 'metadata', entries: [{ label: 'Region', value: 'Europe' }] },
            { ...document.root.children[1], style: 'bar' },
        ] });
        for (const words of ['Query trust: Draft', 'Largest customers', 'Paid plans only', 'Acme', 'Annual', '1,200', 'Region: Europe']) expect(markup).toContain(words);
        const [monday, tuesday, ...others] = [...svg.replace(/<defs>.*<\/defs>/gu, '').matchAll(/<rect\b[^>]*\bfill="([^"]+)"/gu)].map(([, fill]) => fill);
        expect(others).toEqual([]);
        expect(monday).toMatch(/^#/u);
        expect(tuesday).toMatch(/^url\(/u);
    });

    it('reads its days as dates and says once when it was captured', async () => {
        const { svg, markup } = await renderDocument({ kind: 'chart', label: 'Daily revenue', style: 'bar',
            data: { kind: 'value', value: [{ day: '2026-12-22T00:00:00.000Z', total: 1200, open: false }, { day: '2026-12-23T00:00:00.000Z', total: 4200, open: true }] },
            rows: [], x: { path: ['day'], type: 'string', period: true }, y: { path: ['total'], type: 'number' },
            partial: { field: { path: ['open'], type: 'boolean' }, label: '(to date)' } });
        expect(markup).toContain('Dec 22: 1,200');
        expect(markup).toContain('Dec 23: 4,200 (to date)<');
        expect(markup).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
        expect(markup.match(/Dec 7, 2026, 10:00 AM UTC/gu)).toHaveLength(1);
        expect(svg).toContain('sans-serif');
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
