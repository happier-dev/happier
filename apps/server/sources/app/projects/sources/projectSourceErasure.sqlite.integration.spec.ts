import { randomUUID } from 'node:crypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, PROJECT_SETUP_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { setTeamPolicyInTx } from '@/app/teams/policy';
import { readStoredTeamRequiredReviewerAccountIds } from '@/app/teams/storedPolicyDocument';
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

    it.each([false, true])('keeps created and moved Team Sources and removes personal Sources (already replaced setup: %s)', async (alreadyReplaced) => {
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
        const native = await create('Team native', true);
        const nativeAddress = { serverId, sourceId: native.id };
        const audience = await inTx(tx => updateProjectSourceInTx(tx, administrator.id, {
            ...nativeAddress, expectedRevision: native.revision, patch: {
                audience: [{ principal: { kind: 'account', accountId: creator.id }, level: 'view' }],
            },
        }));
        if (!audience.ok) throw new Error(audience.error);
        const app = createAuthenticatedTestApp();
        const createSetup = async (accountId: string) => {
            const artifactId = randomUUID();
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': accountId }, payload: {
                id: artifactId, kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1,
                header: encodePlainArtifactStoredContent({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, title: 'Source setup' }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, manifest: { version: 1 } }) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } });
            expect(created.statusCode).toBe(200);
            const { headerVersion, bodyVersion } = created.json();
            return { purpose: 'setup' as const, ref: { kind: 'doc' as const, artifactId }, contentRevision: { headerVersion, bodyVersion } };
        };
        const { attachment, replacement, movedAttachment } = await (async () => {
            await artifactsRoutes(app);
            await app.ready();
            return { attachment: await createSetup(creator.id), replacement: alreadyReplaced ? await createSetup(administrator.id) : null,
                movedAttachment: await createSetup(creator.id) };
        })().finally(() => app.close());
        const publication = await inTx(tx => updateProjectSourceInTx(tx, creator.id, {
            ...nativeAddress, expectedRevision: audience.source.revision, patch: { attachment: { kind: 'attach', attachment } },
        }));
        expect(publication).toMatchObject({ ok: true, source: { attachments: [
            { ...attachment, publishedBy: { accountId: creator.id, displayName: 'Former maintainer' }, publishedAt: expect.any(Number) },
        ] } });
        const movable = await create('Move this Source');
        const attachedBeforeMove = await inTx(tx => updateProjectSourceInTx(tx, creator.id, {
            serverId, sourceId: movable.id, expectedRevision: movable.revision, patch: { attachment: { kind: 'attach', attachment: movedAttachment } },
        }));
        if (!attachedBeforeMove.ok) throw new Error(attachedBeforeMove.error);
        const personal = await create('Retire this Source');
        const retained = await db.projectSource.create({ data: {
            createdByAccountId: creator.id, name: 'Retained personal Source', audience: [], attachments: [],
            owner: { accountId: creator.id, kind: 'account' },
        } });
        const moved = await inTx(tx => updateProjectSourceInTx(tx, creator.id, {
            serverId, sourceId: movable.id, expectedRevision: attachedBeforeMove.source.revision, patch: { owner },
        }));
        if (!moved.ok) throw new Error(moved.error);
        expect(moved.source.attachments).toMatchObject([movedAttachment]);
        expect(await db.artifact.findUnique({ where: { id: movedAttachment.ref.artifactId } }))
            .toMatchObject({ accountId: creator.id, ownerTeamId: null });
        if (!publication.ok) throw new Error(publication.error);
        if (replacement) {
            const replaced = await inTx(tx => updateProjectSourceInTx(tx, administrator.id, {
                ...nativeAddress, expectedRevision: publication.source.revision, patch: { attachment: { kind: 'attach', attachment: replacement } },
            }));
            if (!replaced.ok) throw new Error(replaced.error);
        }
        expect(await deleteAccountForErasure({ accountId: creator.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.artifact.findUnique({ where: { id: movedAttachment.ref.artifactId } }))
            .toMatchObject({ accountId: null, ownerTeamId: team.id });
        const originalArtifact = await db.artifact.findUnique({ where: { id: attachment.ref.artifactId } });
        if (replacement) {
            expect(originalArtifact).toBeNull();
            expect(await db.artifact.findUnique({ where: { id: replacement.ref.artifactId } })).toMatchObject({ accountId: administrator.id });
        } else {
            expect(originalArtifact).toMatchObject({ accountId: null, ownerTeamId: team.id });
        }
        expect(await db.account.findUnique({ where: { id: creator.id } })).toBeNull();
        expect(await db.projectSource.count({ where: { id: { in: [personal.id, retained.id] } } })).toBe(0);
        for (const source of [native, moved.source]) {
            const address = { serverId, sourceId: source.id };
            const open = () => inTx(tx => readProjectSourceInTx(tx, administrator.id, address));
            const original = await open();
            if (!original.ok) throw new Error(original.error);
            expect(original).toMatchObject({ ok: true, canManage: true,
                source: { id: source.id, name: source.name, owner, createdByAccountId: null } });
            expect(original.source.audience).toEqual([]);
            if (source.id === native.id && replacement) {
                expect(original.source.attachments).toEqual([{ ...replacement, publishedAt: expect.any(Number),
                    publishedBy: expect.objectContaining({ accountId: administrator.id }) }]);
            } else {
                expect(original.source.attachments).toEqual([{
                    ...(source.id === native.id ? attachment : movedAttachment), publishedAt: expect.any(Number),
                }]);
            }
            const name = source.name + ' after erasure';
            const update = await inTx(tx => updateProjectSourceInTx(tx, administrator.id, {
                ...address, expectedRevision: original.source.revision, patch: { name },
            }));
            expect(update).toMatchObject({ ok: true, source: { name, revision: original.source.revision + 1 } });
            expect(await open()).toEqual(update);
        }
    });

    it('removes an erased Account only from live Team and Project reviewer policies', async () => {
        const [owner, erasing] = await Promise.all(['Owner', 'Erasing reviewer'].map(name =>
            db.account.create({ data: { encryptionMode: 'plain', name } })));
        const team = await db.team.create({ data: { name: 'Live reviewer policies' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner!.id, role: 'owner' } });
        const requiredReviewerAccountIds = [owner!.id, erasing!.id];
        const source = await inTx(tx => createProjectSourceInTx(tx, owner!.id, {
            serverId, name: 'Required people', requestKey: randomUUID(), owner: { kind: 'team', teamId: team.id }, audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const address = { serverId, sourceId: source.source.id };
        expect(await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner!.id, teamId: team.id, requiredReviewerAccountIds, externalSharingPolicy: 'allowed',
        }))).toMatchObject({ ok: true });
        expect(await inTx(tx => updateProjectSourceInTx(tx, owner!.id, {
            ...address, expectedRevision: source.source.revision, patch: { requiredReviewerAccountIds },
        }))).toMatchObject({ ok: true, requiredReviewerAccountIds: [...requiredReviewerAccountIds].sort() });
        expect(await deleteAccountForErasure({ accountId: erasing!.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });

        const savedTeam = await db.team.findUniqueOrThrow({ where: { id: team.id } });
        expect(savedTeam.externalSharingPolicy).toBe('allowed');
        expect(readStoredTeamRequiredReviewerAccountIds(savedTeam.managedDefaults)).toMatchObject({ success: true, data: [owner!.id] });
        expect(await inTx(tx => readProjectSourceInTx(tx, owner!.id, address))).toMatchObject({
            ok: true, requiredReviewerAccountIds: [owner!.id],
        });
    });

    it('keeps a Team Project’s own design system readable for its members after the maker’s Account is erased', async () => {
        const [maker, administrator, member] = await Promise.all(['Maker', 'Administrator', 'Member'].map(name =>
            db.account.create({ data: { encryptionMode: 'plain', name } })));
        const team = await db.team.create({ data: { name: 'Design continuity' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: maker!.id, role: 'admin' },
            { teamId: team.id, accountId: administrator!.id, role: 'owner' },
            { teamId: team.id, accountId: member!.id, role: 'member' },
        ] });
        const owner = { kind: 'team' as const, teamId: team.id };
        const app = createAuthenticatedTestApp();
        try {
            await artifactsRoutes(app);
            await app.ready();
            const save = (accountId: string, id: string) => app.inject({ method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': accountId }, payload: {
                id, owner, kind: 'other',
                header: encodePlainArtifactStoredContent({ kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Landing design system' }),
                body: encodePlainArtifactStoredContent({ body: '{}' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } });
            const refused = await save(member!.id, randomUUID());
            expect([refused.statusCode, refused.json()]).toMatchObject([403, { error: 'artifact_access_forbidden' }]);
            const artifactId = randomUUID();
            const created = await save(maker!.id, artifactId);
            expect(created.statusCode).toBe(200);
            const project = await inTx(tx => createProjectSourceInTx(tx, maker!.id, {
                serverId, name: 'Landing', requestKey: randomUUID(), owner, audience: [] }));
            if (!project.ok) throw new Error(project.error);
            const address = { serverId, sourceId: project.source.id };
            const attachment = { purpose: 'design_system', ref: { kind: 'design_system', artifactId },
                revision: { kind: 'published', bodyVersion: created.json().bodyVersion } };
            const attach = (accountId: string) => inTx(tx => updateProjectSourceInTx(tx, accountId, { ...address,
                expectedRevision: project.source.revision, patch: { attachment: { kind: 'attach', attachment } } }));
            // Whoever may not create it for the Team may not attach it to the Team's Project either.
            expect(await attach(member!.id)).toMatchObject({ ok: false, error: 'source_access_denied' });
            expect(await attach(maker!.id)).toMatchObject({ ok: true, source: { attachments: [attachment] } });
            const read = () => app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`, headers: { 'x-test-user-id': member!.id } });
            expect((await read()).statusCode).toBe(200);

            expect(await deleteAccountForErasure({ accountId: maker!.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });

            expect(await inTx(tx => readProjectSourceInTx(tx, member!.id, address)))
                .toMatchObject({ ok: true, source: { attachments: [attachment] } });
            const kept = await read();
            expect([kept.statusCode, kept.json()]).toMatchObject([200, { owner, access: 'view' }]);
        } finally { await app.close(); }
    });
});
