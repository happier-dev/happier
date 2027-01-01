import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectWidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets/widgetSnapshotV1';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { loadSharp } from '@/storage/blob/sharpRuntime';
import { REPORT_SNAPSHOT_RENDER_PATH_V1, ReportSnapshotRenderResponseV1Schema } from '@happier-dev/protocol/reports/reportRenderV1';
import { REPORT_SNAPSHOT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { registerReportRoutes } from './registerReportRoutes';

const preview = projectWidgetSnapshotPreviewV1({
    document: { version: 1, root: { kind: 'stack', children: [{
        kind: 'metric', label: 'Revenue', data: { kind: 'value', value: 7 }, value: { path: [], type: 'number' },
    }, {
        kind: 'chart', label: 'Daily revenue', style: 'line', data: { kind: 'value', value: [{ day: 'Mon', total: 7 }] },
        rows: [], x: { path: ['day'], type: 'string' }, y: { path: ['total'], type: 'number' },
    }] } },
    frozenByPath: new Map(),
    asOf: '2026-12-07T10:00:00.000Z',
    provenance: [{ label: 'Machine' }],
});

if (!preview) throw new Error('Expected report fixture snapshot');

function reportSnapshot(reportPreview = preview) {
    return {
        v: 1,
        board: { id: 'board-a', name: 'Sales board', revision: { headerVersion: 2, bodyVersion: 3 } },
        asOf: '2026-12-07T10:00:00.000Z',
        widgets: [{ kind: 'snapshot' as const, ref: { surface: { serverId: 'home-a', accountId: 'account-a', owner: { kind: 'workBoard' as const, boardId: 'board-a' } }, instanceId: 'widget-a' }, title: 'Sales', preview: reportPreview }],
    };
}

function reportSnapshotBody(snapshot = reportSnapshot()): Uint8Array {
    return privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(snapshot) }));
}

async function pdfPageText(bytesBase64: string): Promise<string[]> {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loading = getDocument({ data: privacyKit.decodeBase64(bytesBase64) });
    try {
        const pdf = await loading.promise;
        return await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
            const page = await pdf.getPage(index + 1);
            const { items } = await page.getTextContent();
            return items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
        }));
    } finally {
        await loading.destroy();
    }
}

describe('Report snapshot render route (real SQLite Artifact read)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-report-render-route-', initEncrypt: true, initAuth: false });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['download', 'digest attachment'] as const)('draws each chart under its title in the %s PDF', async entry => {
        const chart = (label: string, values: readonly number[]) => ({
            kind: 'chart', label, style: 'line', rows: [],
            data: { kind: 'value', value: values.map((value, index) => ({ day: `Day ${index + 1}`, value })) },
            x: { path: ['day'], type: 'string' }, y: { path: ['value'], type: 'number' },
        });
        const groupedPreview = projectWidgetSnapshotPreviewV1({
            document: { version: 1, root: { kind: 'stack', children: [
                { kind: 'countedGroups', label: 'Questions', rows: [],
                    data: { kind: 'value', value: [{ topic: 'Billing', count: 32, status: 'known' }] },
                    name: { path: ['topic'], type: 'string' }, count: { path: ['count'], type: 'number' },
                    state: { path: ['status'], type: 'string' } },
                chart('Orders', [1_234_567, 2_500_000]),
                { kind: 'stack', children: [chart('Signups', [3_210_000, 4_500_000])] },
            ] } },
            frozenByPath: new Map(), asOf: '2026-12-07T10:00:00.000Z', provenance: [],
        });
        if (!groupedPreview) throw new Error('Expected the grouped report fixture');
        const snapshot = reportSnapshot(groupedPreview);
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        if (entry === 'digest attachment') {
            await db.artifact.create({ data: {
                id: artifactId, accountId: account.id, kind: deriveArtifactStoredKindV1({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1 }),
                header: Uint8Array.from(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1, title: 'Board digest' }))),
                body: Uint8Array.from(reportSnapshotBody(snapshot)),
                dataEncryptionKey: Uint8Array.from(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)), headerVersion: 1, bodyVersion: 1, seq: 1,
            } });
        }
        await withAuthenticatedTestApp(registerReportRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': account.id },
                payload: entry === 'download' ? { shownSnapshot: snapshot } : { artifactId, pdf: true } });
            expect(response.statusCode).toBe(200);
            const rendered = ReportSnapshotRenderResponseV1Schema.parse(response.json());
            const pdf = rendered.attachments.find(attachment => attachment.mime === 'application/pdf');
            if (!pdf) throw new Error('Expected a PDF attachment');
            const text = (await pdfPageText(pdf.bytesBase64)).join(' ');
            // The compact numbers belong to the drawn axes. The point lists use the exact values.
            expect(text.match(/Questions|Orders|Signups|1\.23M|3\.21M|Day 1:/gu)).toEqual([
                'Questions', 'Orders', '1.23M', 'Day 1:', 'Signups', '3.21M', 'Day 1:',
            ]);
        });
    });

    it('renders the caller-owned plain snapshot and only renders an E2EE snapshot after the Machine explicitly discloses it for this request', async () => {
        const plainOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const encryptedOwner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const plainArtifactId = crypto.randomUUID();
        const encryptedArtifactId = crypto.randomUUID();
        const header = Uint8Array.from(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1, title: 'Board digest' })));
        const body = Uint8Array.from(reportSnapshotBody());
        await db.artifact.create({ data: { id: plainArtifactId, accountId: plainOwner.id, kind: deriveArtifactStoredKindV1({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1 }), header, body,
            dataEncryptionKey: Uint8Array.from(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)), headerVersion: 1, bodyVersion: 1, seq: 1 } });
        await db.artifact.create({ data: { id: encryptedArtifactId, accountId: encryptedOwner.id, kind: deriveArtifactStoredKindV1({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1 }),
            header: Buffer.from('opaque-header'), body: Buffer.from('opaque-body'),
            dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: encryptedOwner.contentPublicKey!, randomBytes: tweetnacl.randomBytes })),
            headerVersion: 1, bodyVersion: 1, seq: 1 } });

        await withAuthenticatedTestApp(registerReportRoutes, async app => {
            const rendered = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': plainOwner.id }, payload: { artifactId: plainArtifactId } });
            expect(rendered.statusCode).toBe(200);
            expect(rendered.json()).toMatchObject({ html: expect.stringContaining('Sales'),
                attachments: [expect.objectContaining({ cid: 'board-report-chart.png', mime: 'image/png' })] });

            const sharp = await loadSharp();
            const renderPicture = vi.spyOn(sharp.prototype as Pick<ReturnType<typeof sharp>, 'toBuffer'>, 'toBuffer');
            try {
                const withPdf = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                    headers: { 'x-test-user-id': plainOwner.id }, payload: { artifactId: plainArtifactId, pdf: true } });
                expect(withPdf.statusCode).toBe(200);
                const digest = ReportSnapshotRenderResponseV1Schema.parse(withPdf.json());
                expect(digest.html).toContain('cid:board-report-chart.png');
                expect(digest.attachments.map(({ filename }) => filename)).toEqual(['board-report-chart.png', 'Sales board 2026-12-07.pdf']);
                expect(digest.attachments[0]).toMatchObject({ cid: 'board-report-chart.png', mime: 'image/png' });
                expect(Array.from(privacyKit.decodeBase64(digest.attachments[0]!.bytesBase64).slice(0, 8)))
                    .toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
                expect(renderPicture).toHaveBeenCalledTimes(1);
                renderPicture.mockClear();

                const downloaded = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                    headers: { 'x-test-user-id': encryptedOwner.id }, payload: { shownSnapshot: reportSnapshot() } });
                expect(downloaded.statusCode).toBe(200);
                const download = ReportSnapshotRenderResponseV1Schema.parse(downloaded.json());
                const pdf = download.attachments.find(file => file.mime === 'application/pdf');
                const digestPdf = digest.attachments[1]!;
                expect(pdf).toMatchObject({ filename: digestPdf.filename });
                const before = await pdfPageText(digestPdf.bytesBase64);
                expect(before).toHaveLength(1);
                expect(before[0]).toContain('Daily revenue');
                expect(await pdfPageText(pdf!.bytesBase64)).toEqual(before);
                expect(renderPicture).toHaveBeenCalledTimes(0);
                expect(download).toEqual({ html: '', attachments: [pdf] });
            } finally {
                renderPicture.mockRestore();
            }

            const refused = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': encryptedOwner.id }, payload: { artifactId: encryptedArtifactId } });
            expect(refused.statusCode).toBe(409);
            expect(refused.json()).toEqual({ error: 'report_render_disclosure_required' });

            const disclosed = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': encryptedOwner.id }, payload: { artifactId: encryptedArtifactId,
                    oneTimeSnapshot: { consent: 'machine_discloses_snapshot_for_one_time_home_render', snapshot: reportSnapshot() } } });
            expect(disclosed.statusCode).toBe(200);
            expect(disclosed.json()).toMatchObject({ html: expect.stringContaining('Sales'),
                attachments: [expect.objectContaining({ cid: 'board-report-chart.png', mime: 'image/png' })] });

            const unrelatedId = crypto.randomUUID();
            await db.artifact.create({ data: { id: unrelatedId, accountId: encryptedOwner.id,
                header: Buffer.from('opaque-header'), body: Buffer.from('opaque-body'),
                dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                    recipientPublicKey: encryptedOwner.contentPublicKey!, randomBytes: tweetnacl.randomBytes })),
                headerVersion: 1, bodyVersion: 1, seq: 1 } });
            const unrelated = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': encryptedOwner.id }, payload: { artifactId: unrelatedId,
                    oneTimeSnapshot: { consent: 'machine_discloses_snapshot_for_one_time_home_render', snapshot: reportSnapshot() } } });
            expect(unrelated.statusCode).toBe(409);
            expect(unrelated.json()).toEqual({ error: 'report_snapshot_unavailable' });
        });
    });
});
