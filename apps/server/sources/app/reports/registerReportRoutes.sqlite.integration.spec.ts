import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectWidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets/widgetSnapshotV1';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { REPORT_SNAPSHOT_RENDER_PATH_V1 } from '@happier-dev/protocol/reports/reportRenderV1';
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

function reportSnapshot() {
    return {
        v: 1,
        board: { id: 'board-a', name: 'Sales board', revision: { headerVersion: 2, bodyVersion: 3 } },
        asOf: '2026-12-07T10:00:00.000Z',
        widgets: [{ kind: 'snapshot' as const, ref: { surface: { serverId: 'home-a', accountId: 'account-a', owner: { kind: 'workBoard' as const, boardId: 'board-a' } }, instanceId: 'widget-a' }, title: 'Sales', preview }],
    };
}

function reportSnapshotBody(): Uint8Array {
    return privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({
        ...reportSnapshot(),
    }) }));
}

describe('Report snapshot render route (real SQLite Artifact read)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-report-render-route-', initEncrypt: true, initAuth: false });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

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

            const withPdf = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': plainOwner.id }, payload: { artifactId: plainArtifactId, pdf: true } });
            expect(withPdf.json().attachments.map((file: { filename: string }) => file.filename)).toEqual(['board-report-chart.png', 'Sales board 2026-12-07.pdf']);

            const downloaded = await app.inject({ method: 'POST', url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': plainOwner.id }, payload: { shownSnapshot: reportSnapshot() } });
            expect(downloaded.statusCode).toBe(200);
            const pdf = downloaded.json().attachments.find((file: { mime: string }) => file.mime === 'application/pdf');
            expect(Buffer.from(pdf.bytesBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');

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
