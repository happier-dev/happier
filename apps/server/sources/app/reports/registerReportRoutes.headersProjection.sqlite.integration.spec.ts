import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { REPORT_SNAPSHOT_RENDER_PATH_V1 } from '@happier-dev/protocol/reports/reportRenderV1';
import { REPORT_SNAPSHOT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectWidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets/widgetSnapshotV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { registerReportRoutes } from './registerReportRoutes';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    args: unknown;
    transactionId?: string;
}>;

function readRecordField(value: unknown, key: string): unknown {
    if (typeof value !== 'object' || value === null || !(key in value)) return undefined;
    return (value as Record<string, unknown>)[key];
}

function selectsArtifactBody(query: ObservedQuery): boolean {
    const select = readRecordField(query.args, 'select');
    if (select === undefined) return true;
    return readRecordField(select, 'body') === true;
}

const preview = projectWidgetSnapshotPreviewV1({
    document: {
        version: 1,
        root: {
            kind: 'stack',
            children: [
                {
                    kind: 'metric',
                    label: 'Revenue',
                    data: { kind: 'value', value: 7 },
                    value: { path: [], type: 'number' },
                },
                {
                    kind: 'chart',
                    label: 'Daily revenue',
                    style: 'line',
                    data: { kind: 'value', value: [{ day: 'Mon', total: 7 }] },
                    rows: [],
                    x: { path: ['day'], type: 'string' },
                    y: { path: ['total'], type: 'number' },
                },
            ],
        },
    },
    frozenByPath: new Map(),
    asOf: '2026-12-07T10:00:00.000Z',
    provenance: [{ label: 'Machine' }],
});

if (!preview) throw new Error('Expected report fixture snapshot');

function reportSnapshot(title = 'Sales') {
    return {
        v: 1,
        board: { id: 'board-a', name: `${title} board`, revision: { headerVersion: 2, bodyVersion: 3 } },
        asOf: '2026-12-07T10:00:00.000Z',
        widgets: [{
            kind: 'snapshot' as const,
            ref: {
                surface: {
                    serverId: 'home-a',
                    accountId: 'account-a',
                    owner: { kind: 'workBoard' as const, boardId: 'board-a' },
                },
                instanceId: 'widget-a',
            },
            title,
            preview,
        }],
    };
}

function reportSnapshotBody(title: string): Uint8Array {
    return privacyKit.decodeBase64(encodePlainArtifactStoredContent({
        body: JSON.stringify(reportSnapshot(title)),
    }));
}

describe('W6-4 — Report render route headers-first projection on oneTimeSnapshot (SQLite Fastify integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        const serverProjectDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
        const generatedProfileRendererPath = resolve(
            serverProjectDir,
            'sources/app/account/profile/render/publicProfileRenderer.generated.mjs',
        );
        if (!existsSync(generatedProfileRendererPath)) {
            const { buildPublicProfileRenderer } = await import('../../../scripts/buildPublicProfileRenderer.mjs');
            await buildPublicProfileRenderer({ projectDir: serverProjectDir });
        }
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w6-report-headers-',
            initEncrypt: true,
            initAuth: false,
        });
    }, 600_000);

    afterEach(async () => {
        await harness?.resetDbTables([
            () => db.artifact.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function observeRequest<T>(run: () => Promise<T>) {
        const queries: ObservedQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action, args, transactionId }) => {
                queries.push({ model, action, args, transactionId });
            },
        });
        try {
            const result = await run();
            return { result, queries };
        } finally {
            stop();
        }
    }

    it('omits Artifact.body on E2EE oneTimeSnapshot renders, wrong-kind refusals, and cross-account denials while preserving plain-mode authoritative body rendering', async () => {
        const plainOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const encryptedOwner = await db.account.create({
            data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() },
        });
        const outsider = await db.account.create({
            data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() },
        });

        const plainArtifactId = randomUUID();
        const encryptedArtifactId = randomUUID();
        const wrongKindArtifactId = randomUUID();

        const reportKind = deriveArtifactStoredKindV1({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1 });
        const plainHeader = Uint8Array.from(privacyKit.decodeBase64(
            encodePlainArtifactStoredContent({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1, title: 'Board digest' }),
        ));
        const plainBody = Uint8Array.from(reportSnapshotBody('Authoritative Plain Sales'));
        const largeOpaqueBody = new Uint8Array(randomBytes(64 * 1024));

        await db.artifact.create({
            data: {
                id: plainArtifactId,
                accountId: plainOwner.id,
                kind: reportKind,
                header: plainHeader,
                body: plainBody,
                dataEncryptionKey: Uint8Array.from(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                headerVersion: 1,
                bodyVersion: 1,
                seq: 1,
            },
        });
        await db.artifact.create({
            data: {
                id: encryptedArtifactId,
                accountId: encryptedOwner.id,
                kind: reportKind,
                header: Buffer.from('opaque-header'),
                body: largeOpaqueBody,
                dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'artifact',
                    suite: 'legacy',
                    dataKey: tweetnacl.randomBytes(32),
                    recipientPublicKey: encryptedOwner.contentPublicKey!,
                    randomBytes: tweetnacl.randomBytes,
                })),
                headerVersion: 1,
                bodyVersion: 1,
                seq: 1,
            },
        });
        await db.artifact.create({
            data: {
                id: wrongKindArtifactId,
                accountId: encryptedOwner.id,
                header: Buffer.from('opaque-header'),
                body: largeOpaqueBody,
                dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'artifact',
                    suite: 'legacy',
                    dataKey: tweetnacl.randomBytes(32),
                    recipientPublicKey: encryptedOwner.contentPublicKey!,
                    randomBytes: tweetnacl.randomBytes,
                })),
                headerVersion: 1,
                bodyVersion: 1,
                seq: 1,
            },
        });

        const oneTimeSnapshotPayload = (title = 'Disclosed E2EE Sales') => ({
            consent: 'machine_discloses_snapshot_for_one_time_home_render',
            snapshot: reportSnapshot(title),
        });

        await withAuthenticatedTestApp(registerReportRoutes, async (app) => {
            // 1. E2EE render with oneTimeSnapshot: 200 OK with 0 Artifact.body reads (fails RED on origin/v0.3 where body: true).
            const e2eeDisclosed = await observeRequest(() => app.inject({
                method: 'POST',
                url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': encryptedOwner.id },
                payload: {
                    artifactId: encryptedArtifactId,
                    oneTimeSnapshot: oneTimeSnapshotPayload('Disclosed E2EE Sales'),
                },
            }));
            expect(e2eeDisclosed.result.statusCode).toBe(200);
            expect(e2eeDisclosed.result.json()).toMatchObject({
                html: expect.stringContaining('Disclosed E2EE Sales'),
                attachments: [expect.objectContaining({ cid: 'board-report-chart.png', mime: 'image/png' })],
            });
            const e2eeArtifactQueries = e2eeDisclosed.queries.filter((q) => q.model === 'Artifact');
            expect(e2eeArtifactQueries).toHaveLength(1);
            expect(readRecordField(readRecordField(e2eeArtifactQueries[0]!.args, 'select'), 'body')).toBe(false);
            expect(e2eeArtifactQueries.filter(selectsArtifactBody)).toHaveLength(0);

            // 2. Wrong-kind Artifact with oneTimeSnapshot: 409 report_snapshot_unavailable with 0 Artifact.body reads.
            const wrongKind = await observeRequest(() => app.inject({
                method: 'POST',
                url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': encryptedOwner.id },
                payload: {
                    artifactId: wrongKindArtifactId,
                    oneTimeSnapshot: oneTimeSnapshotPayload('Should Be Refused'),
                },
            }));
            expect(wrongKind.result.statusCode).toBe(409);
            expect(wrongKind.result.json()).toEqual({ error: 'report_snapshot_unavailable' });
            const wrongKindArtifactQueries = wrongKind.queries.filter((q) => q.model === 'Artifact');
            expect(wrongKindArtifactQueries).toHaveLength(1);
            expect(wrongKindArtifactQueries.filter(selectsArtifactBody)).toHaveLength(0);

            // 3. Cross-account outsider with oneTimeSnapshot: 409 report_snapshot_unavailable with 0 Artifact.body reads.
            const deniedOutsider = await observeRequest(() => app.inject({
                method: 'POST',
                url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': outsider.id },
                payload: {
                    artifactId: encryptedArtifactId,
                    oneTimeSnapshot: oneTimeSnapshotPayload('Unauthorized Disclosure'),
                },
            }));
            expect(deniedOutsider.result.statusCode).toBe(409);
            expect(deniedOutsider.result.json()).toEqual({ error: 'report_snapshot_unavailable' });
            const deniedArtifactQueries = deniedOutsider.queries.filter((q) => q.model === 'Artifact');
            expect(deniedArtifactQueries).toHaveLength(1);
            expect(deniedArtifactQueries.filter(selectsArtifactBody)).toHaveLength(0);

            // 4. Plain Artifact carrying oneTimeSnapshot: reads headers first, then fetches authoritative server-stored Plain body in the same snapshot.
            const plainWithDisclosure = await observeRequest(() => app.inject({
                method: 'POST',
                url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': plainOwner.id },
                payload: {
                    artifactId: plainArtifactId,
                    oneTimeSnapshot: oneTimeSnapshotPayload('Caller Supplied Ignored'),
                },
            }));
            expect(plainWithDisclosure.result.statusCode).toBe(200);
            const plainDisclosedJson = plainWithDisclosure.result.json() as { html: string; attachments: unknown[] };
            expect(plainDisclosedJson.html).toContain('Authoritative Plain Sales');
            expect(plainDisclosedJson.html).not.toContain('Caller Supplied Ignored');
            expect(plainDisclosedJson.attachments).toEqual([
                expect.objectContaining({ cid: 'board-report-chart.png', mime: 'image/png' }),
            ]);
            const plainDisclosedArtifactQueries = plainWithDisclosure.queries.filter((q) => q.model === 'Artifact');
            expect(plainDisclosedArtifactQueries).toHaveLength(2);
            expect(selectsArtifactBody(plainDisclosedArtifactQueries[0]!)).toBe(false);
            expect(selectsArtifactBody(plainDisclosedArtifactQueries[1]!)).toBe(true);
            expect(plainDisclosedArtifactQueries[0]!.transactionId).toBeDefined();
            expect(plainDisclosedArtifactQueries[1]!.transactionId).toBe(plainDisclosedArtifactQueries[0]!.transactionId);

            // 5. Normal Plain render without oneTimeSnapshot stays single-query; E2EE without oneTimeSnapshot refuses 409.
            const plainNormal = await observeRequest(() => app.inject({
                method: 'POST',
                url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': plainOwner.id },
                payload: { artifactId: plainArtifactId },
            }));
            expect(plainNormal.result.statusCode).toBe(200);
            expect(plainNormal.result.json()).toMatchObject({
                html: expect.stringContaining('Authoritative Plain Sales'),
                attachments: [expect.objectContaining({ cid: 'board-report-chart.png', mime: 'image/png' })],
            });
            const plainNormalArtifactQueries = plainNormal.queries.filter((q) => q.model === 'Artifact');
            expect(plainNormalArtifactQueries).toHaveLength(1);
            expect(selectsArtifactBody(plainNormalArtifactQueries[0]!)).toBe(true);

            const e2eeMissingDisclosure = await app.inject({
                method: 'POST',
                url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                headers: { 'x-test-user-id': encryptedOwner.id },
                payload: { artifactId: encryptedArtifactId },
            });
            expect(e2eeMissingDisclosure.statusCode).toBe(409);
            expect(e2eeMissingDisclosure.json()).toEqual({ error: 'report_render_disclosure_required' });
        });
    });
});
