import { describe, expect, it, vi } from 'vitest';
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
    const renderPdf = async (roots: readonly unknown[], name = 'Revenue board') => {
        const widgets = roots.map((root, index) => {
            const documentPreview = projectWidgetSnapshotPreviewV1({ document: { version: 1, root }, frozenByPath: new Map(), asOf: snapshot.asOf, provenance: [] });
            if (!documentPreview) throw new Error('expected frozen document');
            return { ...snapshot.widgets[0], ref: { ...snapshot.widgets[0].ref, instanceId: `widget-${index}` }, preview: documentPreview };
        });
        const { attachments } = await renderReportSnapshotHtml(ReportSnapshotV1Schema.parse({ ...snapshot, board: { ...snapshot.board, name }, widgets }), { pdf: true });
        const file = attachments.find(attachment => attachment.mime === 'application/pdf');
        if (!file) throw new Error('expected a PDF');
        const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const pdf = await getDocument({ data: Uint8Array.from(file.bytes) }).promise;
        const pages = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
            const page = await pdf.getPage(index + 1);
            const items = (await page.getTextContent()).items.flatMap(item => 'str' in item ? [item] : []);
            const text = items.map(item => item.str + (item.hasEOL ? ' ' : '')).join('');
            return { text, items, operations: (await page.getOperatorList()).fnArray };
        }));
        return { file, pages, OPS };
    };

    it('adds the same report as a PDF with real text and drawn charts', async () => {
        const { file, pages, OPS } = await renderPdf([document.root], 'Revenue: Q4/2026');
        expect(file.filename).toBe('Revenue Q4 2026 2026-12-07.pdf');
        expect(file.cid).toBeUndefined();
        expect(pages).toHaveLength(1);
        for (const words of ['Revenue: Q4/2026', 'Captured Dec 7, 2026, 10:00 AM UTC', 'Revenue: 4,200 USD', 'Since last week: 3,000',
            'Daily revenue', 'Tue: 4,200 (Still collecting)', 'Incomplete results', 'Widget', '1 / 1']) expect(pages[0]!.text).toContain(words);
        expect(pages[0]!.operations).toContain(OPS.constructPath);
        expect(pages[0]!.operations).not.toContain(OPS.paintImageXObject);
    });

    it('repeats the head of a long table on every page and says that it was shortened', async () => {
        const rows = Array.from({ length: 200 }, (_, index) => ({ item: `Order ${index + 1}`, note: index === 40 ? 'long words '.repeat(900) : 'paid', total: index }));
        const { pages } = await renderPdf([{ kind: 'table', label: 'Only the first 200 rows', data: { kind: 'value', value: rows }, rows: [],
            columns: [{ label: 'Order name', field: { path: ['item'], type: 'string' } }, { label: 'Note', field: { path: ['note'], type: 'string' } },
                { label: 'Total', field: { path: ['total'], type: 'number' } }] }]);
        expect(pages.length).toBeGreaterThan(4);
        for (const [index, page] of pages.entries()) {
            expect(page.text).toContain('Order name');
            expect(page.text).toContain(`${index + 1} / ${pages.length}`);
        }
        const all = pages.map(page => page.text).join(' ');
        expect(all).toContain('Only the first 200 rows');
        for (let index = 1; index <= 200; index += 1) expect(all).toMatch(new RegExp(`Order ${index}(?!\d)`, 'u'));
        expect(all.match(/long/gu)).toHaveLength(900);
    });

    it('keeps the decimal point after a 7 readable, so 567.5 is not taken for 5675', async () => {
        const { pages } = await renderPdf([{ kind: 'table', label: 'Orders', data: { kind: 'value', value: [{ total: 567.5 }, { total: 568.5 }, { total: 111.5 }] }, rows: [],
            columns: [{ label: 'Total', field: { path: ['total'], type: 'number' } }] }]);
        const width = (value: string) => pages[0]!.items.find(item => item.str === value)?.width ?? 0;
        expect(width('567.5')).toBeCloseTo(width('568.5'), 2);
        expect(width('111.5')).toBeCloseTo(width('568.5'), 2);
    });

    it('writes the letters of every App language as text', async () => {
        const languages = ['Größe übermäßig', 'Übersicht señal año', 'Chiffre d’affaires – été', 'Città più', 'Zażółć gęślą jaźń', 'Situação não',
            'Vendes l·l ç', 'Выручка за неделю', '売上レポート、日次の売上', '收入报告：每日收入', '營收報告：每日營收'];
        const { pages } = await renderPdf([{ kind: 'stack', children: languages.map(text => ({ kind: 'text', text })) }], '売上 Выручка');
        // Extracted text shows the letters are there; the sample beside the plan shows they are drawn.
        for (const text of ['売上 Выручка', ...languages]) expect(pages[0]!.text).toContain(text);
    });

    it('lets the Home answer others while it lays out a long table', async () => {
        const rows = Array.from({ length: 200 }, (_, index) => Object.fromEntries(Array.from({ length: 6 }, (_, column) => [`c${column}`, `Order ${index} ${column}`])));
        await renderPdf([document.root]);
        let turns = 0;
        let running = true;
        const count = () => { turns += 1; if (running) setImmediate(count); };
        const { renderReportPdf } = await import('./reportPdfRenderer');
        const { default: PDFDocument } = await import('pdfkit');
        const finished = vi.spyOn(PDFDocument.prototype, 'end');
        const markup = `<main><h1>Orders</h1><table>${rows.map(row => `<tr>${Object.values(row).map(value => `<td>${value}</td>`).join('')}</tr>`).join('')}</table></main>`;
        setImmediate(count);
        await renderReportPdf({ markup, asOf: snapshot.asOf });
        running = false;
        // Its rows are measured once and drawn once; both passes give way.
        expect(turns).toBeGreaterThan(20);
        // pdfkit counts the font files it opened: one each for regular and bold, however long the table is.
        expect(finished.mock.contexts[0]).toMatchObject({ _fontCount: 2 });
        finished.mockRestore();
    });

    it('says in words that a widget is missing', async () => {
        const failed = ReportSnapshotV1Schema.parse({ ...snapshot, widgets: [{ kind: 'failure', ref: snapshot.widgets[0].ref, title: 'Sales', errorCode: 'widget_definition_unavailable' }] });
        const { html } = await renderReportSnapshotHtml(failed);
        expect(html).toContain('This widget couldn’t be included.');
        expect(html).not.toContain('widget_definition_unavailable');
    });

    const renderDocument = async (root: unknown) => {
        const documentPreview = projectWidgetSnapshotPreviewV1({ document: { version: 1, root }, frozenByPath: new Map(), asOf: snapshot.asOf, provenance: [] });
        if (!documentPreview) throw new Error('expected frozen document');
        const frozen = ReportSnapshotV1Schema.parse({ ...snapshot, widgets: [{ ...snapshot.widgets[0], preview: documentPreview }] });
        const { renderReportSnapshotBody } = await import('../account/profile/render/publicProfileRenderer.generated.mjs');
        const rendered = renderReportSnapshotBody({ snapshot: frozen, chartCid: 'test.png' });
        return { markup: rendered.markup, svg: rendered.chartSvg ?? '' };
    };

    it('keeps counted group names, counts, examples and states in the static report', async () => {
        const { markup } = await renderDocument({
            kind: 'countedGroups', label: 'Questions', rows: [],
            data: { kind: 'value', value: [
                { topic: 'Billing', n: 32, sample: 'Refund?', status: 'known' },
                { topic: 'Shipping', n: 8, sample: 'Friday delivery?', status: 'needsYou' },
            ] },
            name: { path: ['topic'], type: 'string' }, count: { path: ['n'], type: 'number' },
            example: { path: ['sample'], type: 'string' }, state: { path: ['status'], type: 'string' },
        });
        expect(markup).toContain('Questions (40)');
        expect(markup).toContain('Billing: 32 · I know this · Refund?');
        expect(markup).toContain('Shipping: 8 · I need you here · Friday delivery?');
    });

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

    const series = (style: 'bar' | 'line', values: readonly number[]) => ({ kind: 'chart', label: 'Signups', style,
        data: { kind: 'value', value: values.map((total, index) => ({ day: `Day ${index}`, total })) },
        rows: [], x: { path: ['day'], type: 'string' }, y: { path: ['total'], type: 'number' } });

    it.each([
        ['a line far from zero', series('line', [1_234_567, 2_500_000]), ['1.23M', '2.5M'], false],
        ['a line through zero', series('line', [-20, 40]), ['-20', '40'], true],
        ['bars', series('bar', [1200, 4200]), ['0', '4,200'], true],
        ['bars that are all zero', series('bar', [0, 0]), ['0'], true],
    ])('writes the lowest and highest value of %s, with a zero line only where zero is', async (_case, root, values, zeroLine) => {
        const { svg } = await renderDocument(root);
        expect([...svg.matchAll(/<text\b[^>]*text-anchor="end"[^>]*>([^<]+)</gu)].map(match => match[1])).toEqual(values);
        expect(svg.includes('<line')).toBe(zeroLine);
    });

    it('writes the same values beside the chart in the PDF', async () => {
        const { pages } = await renderPdf([series('line', [1_234_567, 2_500_000])]);
        for (const value of ['1.23M', '2.5M']) expect(pages[0]!.text).toContain(value);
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

    it('uses the saved category label in the digest and PDF', async () => {
        const root = { kind: 'chart', label: 'Referrers', style: 'bar', rows: [],
            data: { kind: 'value', value: [
                { source: '__direct__', count: 10, categoryLabel: { key: 'plugins.analyticsViews.category.direct', fallback: 'Direct' } },
                { source: 'example.com', count: 7 },
            ] },
            x: { path: ['source'], type: 'string' }, y: { path: ['count'], type: 'number' } };
        const { markup } = await renderDocument(root);
        const { pages } = await renderPdf([root]);
        for (const rendered of [markup, pages.map(page => page.text).join(' ')]) {
            expect(rendered).toContain('Direct: 10');
            expect(rendered).toContain('example.com: 7');
            expect(rendered).not.toContain('__direct__');
        }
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
