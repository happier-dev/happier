import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { TeamMemberMutationResultV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';

const run = createRunDirs({ runLabel: 'team-owned-artifacts-crud' });
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;

describe('Team-owned Artifact CRUD through the signed Account Actions', () => {
    let fixture: TeamSetupFFixture;
    let owner: Account;
    let secondAdmin: Account;
    let member: Account;
    let outsider: Account;
    let teamId: string;
    let secondAdminMembershipId: string;

    async function invoke(account: Account, actionId: ActionId, input: unknown) {
        const response = await account.executeReviewed(actionId, input);
        if (!response.ok) throw new Error(`${actionId} refused: ${response.errorCode}`);
        return response.result;
    }

    beforeAll(async () => {
        fixture = await startTeamSetupFFixture({
            testDir: run.testDir('team-owned-artifacts-crud'),
            dbProvider: process.env.HAPPIER_E2E_DB_PROVIDER === 'sqlite' ? 'sqlite' : 'postgres',
            observeActionRequests: true,
        });
        [owner, secondAdmin, member, outsider] = await Promise.all([
            fixture.createAccount('creator'), fixture.createAccount('second-admin'),
            fixture.createAccount('member'), fixture.createAccount('outsider'),
        ]);
        expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
        teamId = TeamSummaryV1Schema.parse(await invoke(owner, 'teams.create', {
            v: 1, name: 'Release notes', requestKey: randomUUID(),
            initialOwnerAccountId: readAccountIdFromToken(owner.credentials.token),
        })).id;
        for (const [account, role] of [[secondAdmin, 'admin'], [member, 'member']] as const) {
            const membership = TeamMemberMutationResultV1Schema.parse(await invoke(owner, 'teams.members.add', {
                v: 1, teamId, role, accountId: readAccountIdFromToken(account.credentials.token), historyAccess: 'all_existing',
            }));
            if (!('id' in membership)) throw new Error('Artifact authority fixture requires an active membership');
            if (role === 'admin') secondAdminMembershipId = membership.id;
        }
    });

    afterAll(async () => fixture?.stop());

    const header = { v: 1, kind: 'prompt_doc.v2', title: 'Release checklist' };
    const body = (markdown: string) => JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 2 });

    async function create(teamOwned: boolean, creator = owner) {
        return ArtifactActionOutputSchemasV1['artifact.create'].parse(await invoke(creator, 'artifact.create', {
            header, body: body('Original checklist'),
            ...(teamOwned ? { owner: { kind: 'team', teamId } } : {}),
        }));
    }

    async function read(account: Account, artifactId: string) {
        const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(
            await invoke(account, 'artifact.get', { artifactId }),
        );
        if (!artifact) throw new Error('Artifact is no longer readable by this Account');
        return artifact;
    }

    async function edit(account: Account, artifactId: string, markdown: string) {
        const artifact = await read(account, artifactId);
        return ArtifactActionOutputSchemasV1['artifact.update'].parse(await invoke(account, 'artifact.update', {
            artifactId, expectedRevision: artifact.revision, header: artifact.header, body: body(markdown),
        }));
    }

    it('opens a personal shared Artifact and keeps an explicit admin grant effective', async () => {
        const { artifactId } = await create(false);
        await invoke(owner, 'artifact.access.grants.set', {
            artifactId, principal: { kind: 'team', teamId }, accessLevel: 'view',
        });
        await invoke(owner, 'artifact.access.grants.set', {
            artifactId, principal: { kind: 'account', accountId: readAccountIdFromToken(member.credentials.token) }, accessLevel: 'admin',
        });
        expect((await read(member, artifactId)).body).toBe(body('Original checklist'));
        const { revision } = await edit(member, artifactId, 'Edited under personal admin grant');
        expect((await read(owner, artifactId)).body).toBe(body('Edited under personal admin grant'));
        await invoke(member, 'artifact.access.grants.set', {
            artifactId, principal: { kind: 'account', accountId: readAccountIdFromToken(secondAdmin.credentials.token) }, accessLevel: 'edit',
        });

        fixture.takeRequestObservations();
        expect((await read(owner, artifactId)).revision).toEqual(revision);
        expect(fixture.takeRequestObservations().filter(({ method, path }) =>
            ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && path.startsWith('/v1/artifacts'))).toEqual([]);

        expect(await member.executeReviewed('artifact.delete', { artifactId, expectedRevision: revision }))
            .toMatchObject({ ok: false, errorCode: 'not_found' });
        await expect(invoke(owner, 'artifact.delete', { artifactId, expectedRevision: revision }))
            .resolves.toMatchObject({ artifactId, deleted: true });
    });

    it.fails('lets another Team admin manage the record after creator removal and limits member grants to content (Team U1)', async () => {
        const { artifactId } = await create(true, secondAdmin);
        await invoke(owner, 'artifact.access.grants.set', {
            artifactId, principal: { kind: 'team', teamId }, accessLevel: 'view',
        });
        const before = await read(member, artifactId);
        expect(before.body).toBe(body('Original checklist'));
        await expect(invoke(outsider, 'artifact.get', { artifactId })).resolves.toEqual({ artifact: null });
        const readOnlyUpdate = await member.executeReviewed('artifact.update', {
            artifactId, expectedRevision: before.revision, header: before.header, body: body('Unadmitted edit'),
        });
        expect(readOnlyUpdate.ok).toBe(false);

        await edit(owner, artifactId, 'Edited by a different admin');
        expect((await read(secondAdmin, artifactId)).body).toBe(body('Edited by a different admin'));
        for (const accessLevel of ['edit', 'admin'] as const) {
            await invoke(owner, 'artifact.access.grants.set', {
                artifactId, principal: { kind: 'account', accountId: readAccountIdFromToken(member.credentials.token) }, accessLevel,
            });
            const { revision } = await edit(member, artifactId, `Member content edit with ${accessLevel}`);
            expect((await read(owner, artifactId)).body).toBe(body(`Member content edit with ${accessLevel}`));
            expect((await member.executeReviewed('artifact.access.grants.set', {
                artifactId, principal: { kind: 'account', accountId: readAccountIdFromToken(outsider.credentials.token) }, accessLevel: 'view',
            })).ok).toBe(false);
            expect((await member.executeReviewed('artifact.delete', { artifactId, expectedRevision: revision })).ok).toBe(false);
        }
        expect(await invoke(owner, 'teams.members.remove', { v: 1, teamId, membershipId: secondAdminMembershipId }))
            .toMatchObject({ status: 'removed' });
        const { revision, header } = await read(owner, artifactId);
        expect(await invoke(secondAdmin, 'artifact.get', { artifactId })).toEqual({ artifact: null });
        expect(await secondAdmin.executeReviewed('artifact.update', {
            artifactId, expectedRevision: revision, header, body: body('Removed creator edit'),
        })).toMatchObject({ ok: false });
        expect(await secondAdmin.executeReviewed('artifact.delete', { artifactId, expectedRevision: revision }))
            .toMatchObject({ ok: false });
        await expect(invoke(owner, 'artifact.delete', { artifactId, expectedRevision: revision }))
            .resolves.toMatchObject({ artifactId, deleted: true });
    });
});
