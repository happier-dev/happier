import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, PROJECT_SETUP_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createProjectSourceInTx, readProjectSourceInTx, updateProjectSourceInTx } from './projectSourceService';

const serverId = 'home';

describe('Project Source ownership during physical Account erasure', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-source-erasure-', initEncrypt: true }); }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('keeps created and moved Team Sources open for an independent administrator and removes personal Sources', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain', name: 'Former maintainer' } });
        const administrator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Source continuity' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: creator.id, role: 'admin' },
            { teamId: team.id, accountId: administrator.id, role: 'owner' },
        ] });
        const owner = { kind: 'team' as const, teamId: team.id };
        const create = async (name: string, teamOwned = false) => {
            const result = await inTx(tx => createProjectSourceInTx(tx, creator.id, {
                serverId, name, requestKey: randomUUID(), ...(teamOwned ? { owner } : {}), audience: [],
            }));
            if (!result.ok) throw new Error(result.error);
            return result.source;
        };
        const migratedSourceId = randomUUID();
        // This fixture owns its disposable database. Apply the original owner backfill to an actual pre-owner row.
        await db.$executeRaw`ALTER TABLE "ProjectSource" DROP COLUMN "owner"`;
        await db.$executeRaw`INSERT INTO "ProjectSource" ("id", "createdByAccountId", "name", "audience", "attachments", "updatedAt")
            VALUES (${migratedSourceId}, ${creator.id}, 'Backfilled personal Source', '[]', '[]', CURRENT_TIMESTAMP)`;
        const ownerMigration = await readFile(new URL('../../../../prisma/sqlite/migrations/20261027103000_add_project_source_owner/migration.sql', import.meta.url), 'utf8');
        for (const statement of ownerMigration.split(';').map(value => value.trim()).filter(Boolean)) {
            await db.$executeRawUnsafe(statement);
        }
        expect(await db.projectSource.findUnique({ where: { id: migratedSourceId }, select: { owner: true } }))
            .toEqual({ owner: { kind: 'account', accountId: creator.id } });
        const native = await create('Team native', true);
        const nativeAddress = { serverId, sourceId: native.id };
        const audience = await inTx(tx => updateProjectSourceInTx(tx, administrator.id, {
            ...nativeAddress, expectedRevision: native.revision, patch: {
                audience: [{ principal: { kind: 'account', accountId: creator.id }, level: 'view' }],
            },
        }));
        if (!audience.ok) throw new Error(audience.error);
        const app = createAuthenticatedTestApp();
        const attachment = await (async () => {
            await artifactsRoutes(app);
            await app.ready();
            const artifactId = randomUUID();
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': creator.id }, payload: {
                id: artifactId, kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1,
                header: encodePlainArtifactStoredContent({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, title: 'Source setup' }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, manifest: { version: 1 } }) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } });
            expect(created.statusCode).toBe(200);
            const { headerVersion, bodyVersion } = created.json();
            return { purpose: 'setup', ref: { kind: 'doc', artifactId }, contentRevision: { headerVersion, bodyVersion } };
        })().finally(() => app.close());
        const publication = await inTx(tx => updateProjectSourceInTx(tx, creator.id, {
            ...nativeAddress, expectedRevision: audience.source.revision, patch: { attachment: { kind: 'attach', attachment } },
        }));
        expect(publication).toMatchObject({ ok: true, source: { attachments: [
            { ...attachment, publishedBy: { accountId: creator.id, displayName: 'Former maintainer' }, publishedAt: expect.any(Number) },
        ] } });
        const movable = await create('Move this Source');
        const personal = await create('Retire this Source');
        const retained = await db.projectSource.create({ data: {
            createdByAccountId: creator.id, name: 'Retained personal Source', audience: [], attachments: [],
            owner: { accountId: creator.id, kind: 'account' },
        } });
        const moved = await inTx(tx => updateProjectSourceInTx(tx, creator.id, {
            serverId, sourceId: movable.id, expectedRevision: movable.revision, patch: { owner },
        }));
        if (!moved.ok) throw new Error(moved.error);
        expect(await deleteAccountForErasure({ accountId: creator.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: creator.id } })).toBeNull();
        expect(await db.projectSource.count({ where: { id: { in: [personal.id, retained.id, migratedSourceId] } } })).toBe(0);
        for (const source of [native, moved.source]) {
            const address = { serverId, sourceId: source.id };
            const open = () => inTx(tx => readProjectSourceInTx(tx, administrator.id, address));
            const original = await open();
            if (!original.ok) throw new Error(original.error);
            expect(original).toMatchObject({ ok: true, canManage: true,
                source: { id: source.id, name: source.name, owner, createdByAccountId: null } });
            if (source.id === native.id) {
                expect(original.source.audience).toEqual([]);
                expect(original.source.attachments).toEqual([{ ...attachment, publishedAt: expect.any(Number) }]);
            }
            const name = source.name + ' after erasure';
            const update = await inTx(tx => updateProjectSourceInTx(tx, administrator.id, {
                ...address, expectedRevision: original.source.revision, patch: { name },
            }));
            expect(update).toMatchObject({ ok: true, source: { name, revision: original.source.revision + 1 } });
            expect(await open()).toEqual(update);
        }
    });
});
