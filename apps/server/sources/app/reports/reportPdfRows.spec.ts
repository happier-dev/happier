import { decodeBase64 } from 'privacy-kit';
import { freezePluginDeclarativeDataNodeV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectShownReportWidgetV1, projectWidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets/widgetSnapshotV1';

import { REPORT_SNAPSHOT_RENDER_PATH_V1, ReportSnapshotRenderResponseV1Schema, type ShownReportRenderRequestV1 } from '@happier-dev/protocol/reports/reportRenderV1';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';

import { projectHostedDataViewReport } from '../dataViews/hostedDataViewReport';
import { renderReportSnapshotHtml } from './reportHtmlRenderer';
import { registerReportRoutes } from './registerReportRoutes';
import { renderReportSnapshotArtifact } from './reportSnapshotArtifactRenderer';

const asOf = '2026-12-07T10:00:00.000Z';
const wideText = 'Reviewed and approved for the quarterly operations report.';
const rowId = (index: number) => `R${String(index + 1).padStart(3, '0')}END`;
const columnName = (index: number) => index === 0 ? 'RowID' : `Field ${index}`;

function makeTable(rowCount: number, columnCount: number, description: (row: number) => string) {
    return {
        kind: 'table' as const,
        columns: Array.from({ length: columnCount }, (_, column) => ({
            label: columnName(column), field: { path: [String(column)], type: 'string' as const },
        })),
        rows: [],
        data: { kind: 'value' as const, value: Array.from({ length: rowCount }, (_, row) =>
            Object.fromEntries(Array.from({ length: columnCount }, (_, column) => [
                String(column), column === 0 ? rowId(row) : description(row),
            ]))) },
    };
}

function freeze(root: ReturnType<typeof makeTable>) {
    return projectWidgetSnapshotPreviewV1({
        document: { version: 1, root }, frozenByPath: new Map(), asOf, provenance: [],
    });
}

function board(preview: NonNullable<ReturnType<typeof freeze>>) {
    return {
        v: 1 as const, asOf,
        board: { id: 'board', name: 'Quarterly operations', revision: { headerVersion: 1, bodyVersion: 1 } },
        widgets: [{
            kind: 'snapshot' as const, title: 'Operations', preview,
            ref: { surface: { serverId: 'home', accountId: 'account', owner: { kind: 'workBoard' as const, boardId: 'board' } }, instanceId: 'table' },
        }],
    };
}

async function expectRows(result: Awaited<ReturnType<typeof renderReportSnapshotHtml>>, rowCount: number, label: string) {
    const file = result.attachments.find(item => item.mime === 'application/pdf');
    if (!file) throw new Error('Missing PDF attachment');
    const loading = getDocument({ data: Uint8Array.from(file.bytes) });
    try {
        const document = await loading.promise;
        expect(document.numPages).toBeGreaterThan(1);
        const pages: string[] = [];
        for (let index = 1; index <= document.numPages; index += 1) {
            const page = await document.getPage(index);
            const items = (await page.getTextContent()).items;
            const text = items.flatMap(item => 'str' in item ? [item.str] : []).join(' ').replace(/\s+/gu, ' ');
            expect(text.match(/RowID/gu), `page ${index} header`).toEqual(['RowID']);
            expect(text).toContain(`${index} / ${document.numPages}`);
            pages.push(text);
        }
        const all = pages.join(' ');
        const markers = all.match(/R\d{3}END/gu);
        expect(markers, label).toEqual(Array.from({ length: rowCount }, (_, index) => rowId(index)));
        console.log(`PDFROWS count ${label}: ${markers?.length}/${rowCount} rows, ${pages.length} pages`);
        return { file, all };
    } finally {
        await loading.destroy();
    }
}

it('exports 120 short Board rows once in order', async () => {
    const preview = freeze(makeTable(120, 3, () => 'Ready'));
    if (!preview) throw new Error('Short Board table could not be frozen');
    const result = await renderReportSnapshotHtml(board(preview), { pdfOnly: true });
    await expectRows(result, 120, 'Board download');
});

it('attaches 120 wide wrapped rows to the scheduled Board report', async () => {
    const preview = freeze(makeTable(120, 14, () => wideText));
    if (!preview) throw new Error('Wide report table could not be frozen');
    const body = decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(board(preview)) }));
    const result = await renderReportSnapshotArtifact({ encryptionMode: 'plain', body, pdf: true });
    if (result.kind !== 'rendered') throw new Error(result.errorCode);
    await expectRows(result, 120, 'scheduled Board attachment');
});

it('preserves the cut notice on the bounded Hosted Data View report', async () => {
    const table = makeTable(120, 3, () => 'Ready');
    const projection = {
        columns: table.columns.map(({ label }) => ({ name: label, nativeType: 'TEXT', semanticType: 'text' })),
        rows: table.data.value.map(row => ({ cells: Object.values(row).map(value => ({ type: 'text', value })) })),
        completeness: { complete: false, reason: 'response_envelope' },
    };
    const report = projectHostedDataViewReport({ id: 'view', revision: 1, outputBytesLimit: 65536 },
        Date.parse(asOf), { sourceKind: 'database_query', projection }, { kind: 'table' });
    if (!report) throw new Error('Expected Hosted Data View report');
    const { all } = await expectRows(await renderReportSnapshotHtml(report.snapshot, { pdfOnly: true }), 120, 'cut Data View report');
    expect(all.match(/Only the first 120 rows/gu)).toEqual(['Only the first 120 rows']);
});

it('reports what happens to a row taller than one page', async () => {
    const preview = freeze(makeTable(120, 3, row => row === 40 ? `${'long words '.repeat(900)}TAILMARKER` : 'Ready'));
    if (!preview) throw new Error('Oversized row could not be frozen');
    const { all } = await expectRows(await renderReportSnapshotHtml(board(preview), { pdfOnly: true }), 120, 'tall row');
    expect(all.match(/\blong\b/gu)).toHaveLength(1800);
    expect(all.match(/TAILMARKER/gu)).toHaveLength(2);
});

it('downloads two displayed wide pages as one table through the report route', async () => {
    const table = makeTable(120, 14, () => wideText.repeat(8));
    const first = { ...table, data: { ...table.data, value: table.data.value.slice(0, 60) } };
    expect(freeze(first)).not.toBeNull();
    expect(freeze({ ...table, data: { ...table.data, value: table.data.value.slice(60) } })).not.toBeNull();
    const projected = projectShownReportWidgetV1({
        document: { version: 1, root: first }, frozenByPath: new Map([['root', freezePluginDeclarativeDataNodeV1(table, undefined)]]), asOf, provenance: [],
    });
    if (!projected) throw new Error('Continued table could not be frozen for the report');
    const shownSnapshot = board(projected.preview);
    const healthy = projectWidgetSnapshotPreviewV1({
        document: { version: 1, root: { kind: 'text', text: 'Independently captured widget' } },
        frozenByPath: new Map(), asOf, provenance: [],
    });
    if (!healthy) throw new Error('Healthy widget could not be frozen');
    const request: ShownReportRenderRequestV1 = {
        shownSnapshot: {
            ...shownSnapshot,
            widgets: [...shownSnapshot.widgets, { ...shownSnapshot.widgets[0]!, title: 'Separate widget',
                ref: { ...shownSnapshot.widgets[0]!.ref, instanceId: 'separate' },
                preview: healthy }],
        },
        tableParts: projected.tables.map(({ tableIndex, documents }) => ({ widgetIndex: 0, tableIndex, documents: [...documents] })),
    };
    const app = createAuthenticatedTestApp({ bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    registerReportRoutes(app);
    try {
        const response = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1, headers: { 'x-test-user-id': 'account' }, payload: request });
        expect(response.statusCode, response.statusCode === 200 ? undefined : response.body).toBe(200);
        const result = ReportSnapshotRenderResponseV1Schema.parse(response.json());
        const { all } = await expectRows({
            ...result, attachments: result.attachments.map(({ bytesBase64, ...attachment }) => ({
                ...attachment, bytes: Uint8Array.from(Buffer.from(bytesBase64, 'base64')),
            })),
        }, 120, 'continued Board download');
        expect(all.match(/Independently captured widget/gu)).toEqual(['Independently captured widget']);
    } finally {
        await app.close();
    }
}, 60_000); // Lays out and reads back a very wide PDF: about 15 s on a busy computer.
