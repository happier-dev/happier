import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TeamErrorV1Schema } from '@happier-dev/protocol/teams';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { registerTeamMemberRoutes } from '@/app/teams/memberships/registerTeamMemberRoutes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { removeArtifactAccessGrantInTx } from './artifactAccessService';
import { createArtifact } from './artifactWriteService';

describe('last managing keyholder of encrypted Team items', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'team-custody-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
        app = createAuthenticatedTestApp();
        registerTeamMemberRoutes(app);
        await app.ready();
    }, 180_000);
    afterAll(async () => { if (app) await app.close(); if (harness) await harness.close(); });

    const post = (path: string, actorAccountId: string, payload: object) => app.inject({
        method: 'POST', url: `/v1/teams/members/${path}`, headers: { 'x-test-user-id': actorAccountId }, payload });

    /** An owner without a key, and an admin whose App has prepared nobody else's key yet. */
    async function soleKeyholderTeam() {
        const [owner, admin] = await Promise.all([createEnrolledE2eeFixtureAccount(), createEnrolledE2eeFixtureAccount()]);
        const team = await db.team.create({ data: { name: 'Custody' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: admin.id, role: 'admin' } });
        const recipient = await inTx(async tx => (await readCurrentAccountResourceRecipientsInTx(tx, [admin.id])).get(admin.id));
        if (!recipient) throw new Error('The admin has no content key');
        const seal = async () => await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: recipient.recipient },
            purpose: 'artifact', dataKey: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes });
        const [content, provenance] = [await seal(), await seal()];
        const artifactId = randomUUID();
        expect(await createArtifact({ actorUserId: admin.id, artifactId, owner: { kind: 'team', teamId: team.id },
            header: new Uint8Array([1, 2, 3, 4]), body: new Uint8Array([5, 6, 7, 8]),
            dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(content.encryptedDataKey)),
            provenanceDataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(provenance.encryptedDataKey)),
            expectedOwnerContentPublicKeyFingerprint: content.recipientContentPublicKeyFingerprint,
            authentication: createPresentUserSessionAccessAuthentication() })).toMatchObject({ ok: true });
        return { teamId: team.id, owner, admin, membershipId: membership.id, artifactId,
            readMembership: () => db.teamMembership.findUnique({ where: { id: membership.id }, select: { role: true, status: true } }) };
    }

    it('names the items a person’s own refused step would strand', async () => {
        const team = await soleKeyholderTeam();
        const target = { v: 1, teamId: team.teamId, membershipId: team.membershipId };
        for (const [path, actor, payload] of [
            ['leave', team.admin.id, { v: 1, teamId: team.teamId }],
            ['role/set', team.admin.id, { ...target, role: 'member' }],
            ['remove', team.admin.id, target],
        ] as const) {
            const response = await post(path, actor, payload);
            expect([path, response.statusCode]).toEqual([path, 409]);
            expect(TeamErrorV1Schema.parse(response.json())).toEqual({ error: 'artifact_key_handoff_required',
                details: { items: [{ artifactId: team.artifactId, teamId: team.teamId, kind: null }] } });
        }
        expect(await team.readMembership()).toEqual({ role: 'admin', status: 'active' });
    });

    it.each([
        ['remove', {}, null], ['suspend', {}, { role: 'admin', status: 'suspended' }], ['role/set', { role: 'member' }, { role: 'member', status: 'active' }],
    ] as const)('tells an owner what %s locks, then lets it proceed', async (path, extra, after) => {
        const team = await soleKeyholderTeam();
        const target = { v: 1, teamId: team.teamId, membershipId: team.membershipId };
        const items = [{ artifactId: team.artifactId, teamId: team.teamId, kind: null }];
        const read = (actor: string) => post('get', actor, { ...target, includeOffboardingImpact: true });
        expect((await read(team.owner.id)).json()).toMatchObject({ teamArtifactCustodyLoss: items });
        expect((await post(path, team.owner.id, { ...target, ...extra })).statusCode).toBe(200);
        expect(await team.readMembership()).toEqual(after);
        // Nothing is deleted, not even when a manager stops sharing it later: the item waits for its keyholder.
        const access = { actorAccountId: team.owner.id, artifactId: team.artifactId, authentication: createPresentUserSessionAccessAuthentication() };
        expect(await inTx(tx => removeArtifactAccessGrantInTx(tx, { ...access, principal: { kind: 'account', accountId: randomUUID() } }))).toMatchObject({ ok: true });
        expect(await db.artifactKeyEnvelope.count({ where: { artifactId: team.artifactId, recipientAccountId: team.admin.id } })).toBe(1);
    });
});
