import { describe, expect, it } from 'vitest';
import { projectWidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets/widgetSnapshotV1';
import { renderReportSnapshotHtml } from './reportHtmlRenderer';
import { ReportSnapshotV1Schema } from '@happier-dev/protocol/reports/reportSnapshotV1';

const document = { version: 1 as const, root: {
    kind: 'stack', children: [
        { kind: 'metric', label: 'Revenue', data: { kind: 'value', value: 4200 }, value: { path: [], type: 'number' } },
        { kind: 'chart', label: 'Daily revenue', style: 'line', data: { kind: 'value', value: [{ day: 'Mon', total: 1200 }, { day: 'Tue', total: 4200 }] },
            rows: [], x: { path: ['day'], type: 'string' }, y: { path: ['total'], type: 'number' } },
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
    it('renders one frozen board snapshot as portable HTML with a CID chart PNG', async () => {
        const rendered = await renderReportSnapshotHtml(ReportSnapshotV1Schema.parse(snapshot));

        expect(rendered.html).toContain('Revenue board');
        expect(rendered.html).toContain('4,200');
        expect(rendered.html).toContain('cid:board-report-chart.png');
        expect(rendered.attachments).toHaveLength(1);
        expect(rendered.attachments[0]).toMatchObject({ cid: 'board-report-chart.png', filename: 'board-report-chart.png', mime: 'image/png' });
        expect(rendered.attachments[0]!.bytes.byteLength).toBeGreaterThan(0);
    });
});
