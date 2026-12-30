import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArtifactSharedFolderPlacementV1Schema, ArtifactSharedFolderPlaceArtifactResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { AuthTokenAuthenticationEvidenceV1 } from '@happier-dev/protocol/auth/authToken';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerArtifactSharedFolderRoutes } from './registerArtifactSharedFolderRoutes';

describe('shared folders of a Team with its own sign-in (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'shared-folder-sign-in-', initAuth: true, initEncrypt: true }); }, 180_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture() {
        const [owner, member, colleague] = await Promise.all([1, 2, 3].map(() =>
            db.account.create({ data: { encryptionMode: 'plain', publicKey: randomUUID() } })));
        await db.account.update({ where: { id: owner!.id }, data: { name: 'Handbooks owner' } });
        const team = await db.team.create({ data: { name: 'Signed in', authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] } } });
        await db.teamMembership.createMany({ data: [member!, colleague!].map(({ id }) => ({ teamId: team.id, accountId: id, role: 'member' as const })) });
        const folder = await db.artifactSharedFolder.create({ data: { accountId: owner!.id, name: 'Handbooks' } });
        await db.artifactSharedFolderGrant.create({ data: { folderId: folder.id, principalKind: 'team', teamId: team.id,
            accessLevel: 'admin', createdByAccountId: owner!.id } });
        const tokenFor = async (accountId: string, authenticationEvidence?: AuthTokenAuthenticationEvidenceV1[]) => auth.createToken(accountId, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user', ...(authenticationEvidence ? { authenticationEvidence } : {}) });
        return { owner: owner!, member: member!, colleague: colleague!, folder, plain: await tokenFor(member!.id), ownerToken: await tokenFor(owner!.id),
            signedIn: await tokenFor(member!.id, [{ kind: 'home_method', methodId: 'key_challenge' }]) };
    }

    it("lists, opens and changes a Team's folder only with the Team's sign-in", async () => {
        const { member, colleague, folder, plain, signedIn, ownerToken } = await fixture();
        const own = await db.artifactSharedFolder.create({ data: { accountId: member.id, name: 'Mine' } });
        await withAuthenticatedTestApp(registerArtifactSharedFolderRoutes, async app => {
            const call = (token: string) => async (method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) => {
                const response = await app.inject({ method, url: `/v1/artifact-folders${path}`, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
                return { status: response.statusCode, body: response.json() };
            };
            const share = { principal: { kind: 'account', accountId: colleague.id }, accessLevel: 'view' };
            const ids = (result: { body: { folders: { id: string }[] } }) => result.body.folders.map(row => row.id).sort();

            const without = call(plain);
            const listed = await without('GET', '?includeSummary=1');
            expect(listed.status, JSON.stringify(listed.body)).toBe(200);
            expect(ids(listed)).toEqual([own.id]);
            const missing = { status: 404, body: { error: 'artifact_folder_not_found' } };
            expect(await without('GET', `/${folder.id}/access/grants`)).toEqual(missing);
            expect(await without('PUT', `/${folder.id}/access/grants`, share)).toEqual(missing);
            expect(await without('POST', '', { name: 'Inside', parentId: folder.id })).toEqual(missing);
            expect(await without('PUT', `/${folder.id}/parent`, { parentId: null })).toEqual(missing);
            expect(await without('PUT', `/${own.id}/parent`, { parentId: folder.id })).toEqual(missing);
            expect(await db.artifactSharedFolderGrant.count({ where: { folderId: folder.id } })).toBe(1);

            const withSignIn = call(signedIn);
            expect(ids(await withSignIn('GET', '?includeSummary=1'))).toEqual([own.id, folder.id].sort());
            expect((await withSignIn('GET', `/${folder.id}/access/grants`)).status).toBe(200);
            expect((await withSignIn('POST', '', { name: 'Inside', parentId: folder.id })).status).toBe(200);
            expect((await withSignIn('PUT', `/${folder.id}/access/grants`, share)).status).toBe(200);

            // Its owner never needs the Team's sign-in, nor does somebody it is shared with directly.
            expect((await call(ownerToken)('GET', `/${folder.id}/access/grants`)).status).toBe(200);
            await db.artifactSharedFolderGrant.create({ data: { folderId: folder.id, principalKind: 'account', accountId: member.id,
                accessLevel: 'view', createdByAccountId: member.id } });
            expect((await without('GET', `/${folder.id}/access/grants`)).body.folder).toMatchObject({ id: folder.id, access: 'view' });
        }, { authentication: 'real' });
    });

    it("moves an own item into a Team's folder only with the Team's sign-in", async () => {
        const { owner, member, folder, plain, signedIn } = await fixture();
        const ancestorOwner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Library owner' } });
        const ancestor = await db.artifactSharedFolder.create({ data: { accountId: ancestorOwner.id, name: 'Library' } });
        await db.artifactSharedFolder.update({ where: { id: folder.id }, data: { parentId: ancestor.id } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: member.id, header: Uint8Array.from([1]), body: Uint8Array.from([1]),
            kind: deriveArtifactStoredKindV1({ kind: 'markdown' }), headerVersion: 1, bodyVersion: 1, dataEncryptionKey: Uint8Array.from([1]) } });
        await withAuthenticatedTestApp(registerArtifactSharedFolderRoutes, async app => {
            const url = `/v1/artifacts/${artifact.id}/folder`;
            const place = (token: string) => app.inject({ method: 'PUT', url,
                headers: { authorization: `Bearer ${token}` }, payload: { folderId: folder.id } });
            const placed = (token: string) => app.inject({ url, headers: { authorization: `Bearer ${token}` } });
            expect((await place(plain)).statusCode).toBe(404);
            const moved = await place(signedIn);
            expect(moved.statusCode, moved.body).toBe(200);
            expect((await placed(plain)).json()).toEqual({ folder: null });
            const accepted = await placed(signedIn);
            expect(accepted.statusCode, accepted.body).toBe(200);
            const audience = ArtifactSharedFolderPlaceArtifactResponseV1Schema.parse(moved.json()).inheritedAudience;
            expect(audience).toEqual(ArtifactSharedFolderPlacementV1Schema.parse(accepted.json()).inheritedAudience);
            expect(audience).toEqual([{ folderId: folder.id, folderName: 'Handbooks', grants: expect.arrayContaining([
                expect.objectContaining({ principal: { kind: 'account', accountId: owner.id },
                    display: expect.objectContaining({ name: 'Handbooks owner' }), accessLevel: 'edit' }),
                expect.objectContaining({ principal: expect.objectContaining({ kind: 'team' }), accessLevel: 'edit' }),
            ]) }]);

            const asAncestorOwner = async () => {
                const token = await auth.createToken(ancestorOwner.id, undefined,
                    { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                return ArtifactSharedFolderPlacementV1Schema.parse((await placed(token)).json());
            };
            expect((await asAncestorOwner()).inheritedAudience).toEqual(expect.arrayContaining([
                { folderId: ancestor.id, folderName: 'Library', grants: [
                    expect.objectContaining({ principal: { kind: 'account', accountId: ancestorOwner.id },
                        display: expect.objectContaining({ name: 'Library owner' }), accessLevel: 'edit' }),
                ] },
            ]));
            await db.account.update({ where: { id: owner.id }, data: { status: 'suspended' } });
            expect(ArtifactSharedFolderPlacementV1Schema.parse((await placed(signedIn)).json()).inheritedAudience
                ?.flatMap(source => source.grants.map(grant => grant.principal))).not.toContainEqual({ kind: 'account', accountId: owner.id });
        }, { authentication: 'real' });
    });
});
