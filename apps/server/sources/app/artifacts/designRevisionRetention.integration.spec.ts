import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { initEncrypt } from '@/modules/encrypt';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { listArtifactBodyRevisions, trimArtifactRevisions } from './artifactRevisionService';
import { createArtifact, updateArtifact } from './artifactWriteService';

const serverId = 'home';

describe('Project Design history retention', () => {
    let close: (() => Promise<void>) | undefined;

    beforeAll(async () => {
        const postgresUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (postgresUrl) {
            if (postgresUrl !== process.env.DATABASE_URL || process.env.HAPPIER_DB_PROVIDER !== 'postgres') {
                throw new Error('Use an isolated PostgreSQL test database');
            }
            initDbPostgres();
            close = shutdownDbClient;
            await db.$connect();
            await initEncrypt();
        } else {
            const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-design-history-', initEncrypt: true });
            close = () => harness.close();
        }
    }, 120_000);
    afterAll(async () => { await close?.(); });

    it.each([0, 1, 2, 3])('preserves a pinned Design body beyond the %s-version history window', async retentionCount => {
        vi.stubEnv('HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT', retentionCount === 0 ? '0' : '10');
        try {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const openedSource = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, name: 'Design project', requestKey: crypto.randomUUID(),
            }));
            if (!openedSource.ok) throw new Error(openedSource.error);
            const project = openedSource.source;
            const artifactId = crypto.randomUUID();
            const encode = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
            const header = encode({ v: 1, title: 'Pinned design', kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 });
            const saved = (version: number) => encode({ body: 'Design ' + version });
            expect(await createArtifact({ artifactId, actorUserId: owner.id, header, body: saved(1),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) })).toMatchObject({ ok: true });
            expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: project.id,
                expectedRevision: project.revision, patch: { ...(retentionCount === 1 ? { designBreakpoints: [1200, 390] } : {}),
                    attachment: { kind: 'attach', attachment: {
                        purpose: 'design_system', ref: { kind: 'design_system', artifactId, serverId },
                        revision: { kind: 'pinned', bodyVersion: 1 },
                    } } } }))).toMatchObject({ ok: true });
            for (const bodyVersion of [1, 2, 3, 4, 5, 6]) {
                await db.artifact.update({ where: { id: artifactId },
                    data: { updatedAt: new Date(Date.UTC(2026, 0, 10) + bodyVersion * 5000) } });
                if (bodyVersion === 6) vi.stubEnv('HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT', String(retentionCount));
                expect(await updateArtifact({ artifactId, actorUserId: owner.id,
                    body: { expectedVersion: bodyVersion, bytes: saved(bodyVersion + 1) } })).toMatchObject({ ok: true });
            }
            const history = await db.artifactRevision.findMany({ where: { artifactId }, orderBy: { bodyVersion: 'asc' } });
            expect(history.map(revision => revision.bodyVersion)).toEqual([1, ...Array.from({ length: retentionCount }, (_, index) => 7 - retentionCount + index)]);
            expect(await trimArtifactRevisions({ actorAccountId: owner.id, artifactId })).not.toBeNull();
            expect(await listArtifactBodyRevisions({ actorAccountId: owner.id, artifactId })).toMatchObject({
                ok: true, revisions: [{ bodyVersion: 1, body: saved(1) }],
            });
            expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: project.id,
                expectedRevision: project.revision + 1, patch: { attachment: { kind: 'detach', purpose: 'design_system',
                    ref: { kind: 'design_system', artifactId, serverId } } } }))).toMatchObject({ ok: true });
            expect(await trimArtifactRevisions({ actorAccountId: owner.id, artifactId })).not.toBeNull();
            expect(await listArtifactBodyRevisions({ actorAccountId: owner.id, artifactId })).toMatchObject({ ok: true, revisions: [] });
        } finally {
            vi.unstubAllEnvs();
        }
    });
});
