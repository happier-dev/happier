import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { DatabaseStatementResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { freezePluginDeclarativeDataNodeV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';

import { renderReportSnapshotHtml } from '@/app/reports/reportHtmlRenderer';
import { initEncrypt } from '@/modules/encrypt';
import { freezeHostedDataViewReport, hostedDataViewDigestText, readHostedDataViewReport } from './hostedDataViewReport';
import { sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';

beforeAll(async () => {
    await initEncrypt('test-only hosted report secret', {
        active: { id: 'report-test', secret: 'test-only hosted report storage key' },
        previous: [],
    }, {});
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
    expect(hostedDataViewDigestText(report!.snapshot)).toBe('Scheduled Data View digest\nEvents');

    const limited = freezeHostedDataViewReport(view, scheduledFor, { sourceKind: 'analytics_view', projection: { ...projection, hasMore: true } },
        { kind: 'analytics', definition: { operation: 'breakdown', measure: 'events', input: {} } });
    expect((await renderReportSnapshotHtml(limited!.snapshot)).html).toContain('Events (only the first 1)');
    expect(hostedDataViewDigestText(limited!.snapshot)).toContain('Events (only the first 1)');
    expect(rendered.attachments).toEqual([expect.objectContaining({ mime: 'image/png' })]);
});

it('draws the quiet hours of the scheduled day, not of the day the View was saved', () => {
    const view = { id: randomUUID(), accountId: randomUUID(), revision: 1, outputBytesLimit: 65536 };
    const hour = 60 * 60 * 1000;
    const savedDay = Date.UTC(2027, 0, 1);
    const reportedDay = savedDay + 24 * hour;
    const report = freezeHostedDataViewReport(view, reportedDay + 24 * hour, { sourceKind: 'analytics_view', projection: {
        totalEvents: 7, uniqueActors: null, buckets: [{ at: reportedDay + 5 * hour, events: 7, uniqueActors: null }],
    } }, {
        kind: 'analytics', definition: { operation: 'trend', measure: 'events', input: {
            serverId: 'fixture-home', environmentId: randomUUID(), since: savedDay, until: reportedDay, bucketMs: hour,
        } },
    });
    expect(report?.snapshot.preview.document.root).toMatchObject({ kind: 'chart', data: { kind: 'value',
        value: Array.from({ length: 24 }, (_, index) => ({
            x: new Date(reportedDay + index * hour).toISOString(), y: index === 5 ? 7 : 0, partial: false,
        })),
    } });
});

it('preserves the incomplete bucket from a due native trend through freeze and rendering', async () => {
    const view = { id: randomUUID(), accountId: randomUUID(), revision: 1, outputBytesLimit: 65536 };
    const firstBucket = Date.UTC(2026, 11, 12);
    const bucketMs = 60 * 60 * 1000;
    const scheduledFor = firstBucket + bucketMs + bucketMs / 2;
    const projection = { totalEvents: 19, uniqueActors: null, buckets: [
        { at: firstBucket, events: 12, uniqueActors: null },
        { at: firstBucket + bucketMs, events: 7, uniqueActors: null },
    ] };
    const sealed = sealHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, { sourceKind: 'analytics_view', projection });
    const report = freezeHostedDataViewReport(view, scheduledFor, sealed, {
        kind: 'analytics', definition: { operation: 'trend', measure: 'events', input: {
            serverId: 'fixture-home', environmentId: randomUUID(), since: firstBucket, until: scheduledFor, bucketMs,
        } },
    });
    if (!report) throw new Error('expected a frozen trend report');
    const stored = readHostedDataViewReport(view, new Uint8Array(report.ciphertext));
    expect.soft(stored?.preview.document.root).toMatchObject({
        kind: 'chart', data: { kind: 'value', value: [
            { y: 12, partial: false }, { y: 7, partial: true },
        ] },
    });
    const root = stored?.preview.document.root;
    if (!stored || root?.kind !== 'chart' || !('y' in root)) throw new Error('expected a stored single-series chart');
    const rendered = await renderReportSnapshotHtml(stored);
    expect(rendered.html).toContain('cid:board-report-chart.png');
    expect(rendered.attachments).toEqual([expect.objectContaining({ mime: 'image/png' })]);
    expect.soft(rendered.html.match(/\(to date\)/g)).toHaveLength(1);

    const oldRoot = { ...root };
    delete oldRoot.partial;
    const oldReport = await renderReportSnapshotHtml({
        ...stored, preview: {
            ...stored.preview,
            document: { ...stored.preview.document, root: freezePluginDeclarativeDataNodeV1(oldRoot, null) },
        },
    });
    expect(Buffer.from(rendered.attachments[0]!.bytes).equals(oldReport.attachments[0]!.bytes)).toBe(false);
});
