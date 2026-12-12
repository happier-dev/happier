import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DatabaseStatementResultV1Schema } from '@happier-dev/plugin-sdk/database';

import { renderReportSnapshotHtml } from '@/app/reports/reportHtmlRenderer';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { freezeHostedDataViewReport, readHostedDataViewReport } from './hostedDataViewReport';
import { sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-view-report-', initEncrypt: true });
});

afterAll(async () => {
    await harness?.close();
});

it('renders a SQL chart digest using only the two displayed columns', async () => {
    const view = { id: randomUUID(), accountId: randomUUID(), revision: 1, outputBytesLimit: 65536 };
    const scheduledFor = Date.UTC(2026, 11, 12);
    const undisplayedValue = 'undisplayed-customer-canary';
    const projection = DatabaseStatementResultV1Schema.parse({
        columns: [
            { name: 'period', nativeType: 'timestamp', semanticType: 'temporal' },
            { name: 'amount', nativeType: 'INT', semanticType: 'integer' },
            { name: 'customer_identifier', nativeType: 'TEXT', semanticType: 'text' },
        ],
        rows: [{ cells: [
            { type: 'temporal', nativeType: 'timestamp', value: '2026-12-11T00:00:00.000Z' },
            { type: 'integer', value: '42' },
            { type: 'text', value: undisplayedValue },
        ] }],
        completeness: { complete: true },
    });
    const sealed = sealHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, { sourceKind: 'database_query', projection });

    expect(freezeHostedDataViewReport(view, scheduledFor, sealed)).toBeNull();
    const table = freezeHostedDataViewReport(view, scheduledFor, sealed, { kind: 'table' });
    expect(await renderReportSnapshotHtml(table!.snapshot)).toMatchObject({ html: expect.stringContaining(undisplayedValue) });

    const chart = freezeHostedDataViewReport(view, scheduledFor, sealed,
        { kind: 'chart', series: { periodColumn: 'period', measureColumn: 'amount', granularity: 'day' } });
    const storedOwner = { accountId: view.accountId, viewId: view.id };
    const staleRetry = sealHostedDataViewRunProjection(storedOwner,
        { sourceKind: 'database_query', projection, reportSnapshot: table!.snapshot });
    expect(readHostedDataViewReport(view, staleRetry)).toBeNull();
    expect(readHostedDataViewReport(view, new Uint8Array(chart!.ciphertext))).toEqual(chart!.snapshot);
    const rendered = await renderReportSnapshotHtml(chart!.snapshot);
    expect(rendered.html).not.toContain(undisplayedValue);
    expect(rendered.html).not.toContain('customer_identifier');
    expect(rendered.html).toContain('cid:board-report-chart.png');
    expect(rendered.attachments).toEqual([expect.objectContaining({ mime: 'image/png' })]);
});

it('renders a native breakdown digest with only its saved measure', async () => {
    const view = { id: randomUUID(), accountId: randomUUID(), revision: 1, outputBytesLimit: 65536 };
    const scheduledFor = Date.UTC(2026, 11, 12);
    const projection = { rows: [{ key: 'Paid', events: 42, uniqueActors: 998_877 }], hasMore: false };
    const sealed = sealHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, { sourceKind: 'analytics_view', projection });
    expect(freezeHostedDataViewReport(view, scheduledFor, sealed)).toBeNull();
    const report = freezeHostedDataViewReport(view, scheduledFor, sealed,
        { kind: 'analytics', definition: { operation: 'breakdown', measure: 'events', input: {} } });
    const rendered = await renderReportSnapshotHtml(report!.snapshot);
    expect(rendered.html).toContain('cid:board-report-chart.png');
    expect(rendered.html).not.toContain('Unique actors');
    expect(rendered.html).not.toContain('998877');
    expect(rendered.attachments).toEqual([expect.objectContaining({ mime: 'image/png' })]);
});
