import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { TeamErrorV1Schema, TeamMembershipV1Schema } from '@happier-dev/protocol/teams';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { deleteAccountForErasure, readAccountErasureBlockingPreconditionInTx } from '@/app/plugins/data/accountDataErase';
import { setAccountStatusInTx } from '@/app/home/governance/accountLifecycle';
import { replaceAccountForProviderResetInTx } from '@/app/home/governance/accountReplacement';
import { teamOperationAuthenticationFromSessionAccess } from '@/app/session/access/sessionAccessAuthentication';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { registerTeamMemberRoutes } from '@/app/teams/memberships/registerTeamMemberRoutes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { listArtifactHeaderPageForCaller, removeArtifactAccessGrantInTx } from './artifactAccessService';
import { readTeamArtifactCustodyLossInTx, withdrawAccountTeamArtifactRecipientsInTx } from './artifactTeamCustody';
import { createArtifact } from './artifactWriteService';

describe('last managing keyholder of encrypted Team items', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'team-custody-', initEncrypt: true, initAuth: true,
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
        const recipients = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [admin.id, owner.id]));
        const seal = async (accountId: string, dataKey: Uint8Array) => {
            const recipient = recipients.get(accountId);
            if (!recipient) throw new Error('The fixture Account has no content key');
            return await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: recipient.recipient },
                purpose: 'artifact', dataKey, randomBytes: tweetnacl.randomBytes });
        };
        async function createItem(shareWithOwner = false) {
            const contentKey = tweetnacl.randomBytes(32);
            const provenanceKey = tweetnacl.randomBytes(32);
            const content = await seal(admin.id, contentKey);
            const provenance = await seal(admin.id, provenanceKey);
            const recipientKeyEnvelopes = shareWithOwner ? [{
                ...await seal(owner.id, contentKey),
                encryptedProvenanceDataKey: (await seal(owner.id, provenanceKey)).encryptedDataKey,
            }] : [];
            const artifactId = randomUUID();
            expect(await createArtifact({ actorUserId: admin.id, artifactId, owner: { kind: 'team', teamId: team.id },
                header: new Uint8Array([1, 2, 3, 4]), body: new Uint8Array([5, 6, 7, 8]),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(content.encryptedDataKey)),
                provenance: privacyKit.decodeBase64(encodeArtifactRevisionDetailsFrameV1('e2ee', { managers: { t: 'encrypted',
                    c: privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0({ savedBySessionId: 'making-session' }, provenanceKey))) } })),
                provenanceDataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(provenance.encryptedDataKey)),
                expectedOwnerContentPublicKeyFingerprint: content.recipientContentPublicKeyFingerprint,
                recipientKeyEnvelopes,
                authentication: createPresentUserSessionAccessAuthentication() })).toMatchObject({ ok: true });
            return artifactId;
        }
        const artifactId = await createItem();
        return { teamId: team.id, owner, admin, membershipId: membership.id, artifactId, createItem,
            readMembership: () => db.teamMembership.findUnique({ where: { id: membership.id }, select: { role: true, status: true } }) };
    }

    async function readTeamList(actorAccountId: string, teamId: string) {
        const credential = createPresentUserSessionAccessAuthentication();
        return (await listArtifactHeaderPageForCaller({
            actorAccountId, sharedWithTeamId: teamId, limit: 3, cursor: null,
            authentication: teamOperationAuthenticationFromSessionAccess(credential), credential,
        })).items;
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
        const secondLockedItem = await team.createItem();
        await team.createItem(true);
        const response = await post('get', team.owner.id, { ...target, includeOffboardingImpact: true });
        expect(response.statusCode).toBe(200);
        const { teamArtifactCustodyLoss } = TeamMembershipV1Schema.parse(response.json());
        expect(teamArtifactCustodyLoss).toHaveLength(2);
        expect(teamArtifactCustodyLoss).toEqual(expect.arrayContaining(
            [team.artifactId, secondLockedItem].map(artifactId => ({ artifactId, teamId: team.teamId, kind: null })),
        ));
        expect((await post(path, team.owner.id, { ...target, ...extra })).statusCode).toBe(200);
        expect(await team.readMembership()).toEqual(after);
        // Nothing is deleted, not even when a manager stops sharing it later: the item waits for its keyholder.
        const access = { actorAccountId: team.owner.id, artifactId: team.artifactId, authentication: createPresentUserSessionAccessAuthentication() };
        expect(await inTx(tx => removeArtifactAccessGrantInTx(tx, { ...access, principal: { kind: 'account', accountId: randomUUID() } }))).toMatchObject({ ok: true });
        expect(await db.artifactKeyEnvelope.count({ where: { artifactId: team.artifactId, recipientAccountId: team.admin.id } })).toBe(1);
    });

    /** The keyholder owns the Team; the other person is gone, or suspended. */
    async function keyholderAloneInTeam(input: Readonly<{ archived?: true; suspendedOther?: true }> = {}) {
        const team = await soleKeyholderTeam();
        const other = { teamId: team.teamId, accountId: team.owner.id };
        await db.teamMembership.update({ where: { id: team.membershipId }, data: { role: 'owner' } });
        if (input.suspendedOther) await db.teamMembership.updateMany({ where: other, data: { status: 'suspended' } });
        else await db.teamMembership.deleteMany({ where: other });
        if (input.archived) await db.team.update({ where: { id: team.teamId }, data: { archivedAt: new Date() } });
        return team;
    }

    it.each([
        ['alone in the Team', {}], ['alone in an archived Team', { archived: true }], ['with only a suspended member', { suspendedOther: true }],
    ] as const)('deletes the Account of a keyholder %s: nobody is left to hand the items to', async (_case, others) => {
        const team = await keyholderAloneInTeam(others);
        expect(await inTx(tx => readAccountErasureBlockingPreconditionInTx(tx, team.admin.id))).toMatchObject({ status: 'ok' });
        expect(await deleteAccountForErasure({ accountId: team.admin.id })).toMatchObject({ status: 'deleted' });
        expect(await db.account.findUnique({ where: { id: team.admin.id } })).toBeNull();
    });

    it.each([['active', null], ['archived', new Date()]] as const)(
        'deletes the last keyholder\'s own Account and keeps the %s Team\'s items, locked for everybody else', async (_case, archivedAt) => {
        const team = await soleKeyholderTeam();
        await db.team.update({ where: { id: team.teamId }, data: { archivedAt } });
        // A guest counts: they would lose the Team's items as well.
        const guest = { teamId: team.teamId, accountId: team.owner.id };
        await db.teamMembership.updateMany({ where: guest, data: { role: 'guest' } });
        await db.teamMembership.create({ data: { teamId: team.teamId, accountId: (await createEnrolledE2eeFixtureAccount()).id, role: 'owner', status: 'suspended' } });
        expect(await deleteAccountForErasure({ accountId: team.admin.id })).toMatchObject({ status: 'failed',
            code: 'artifact_key_handoff_required', items: [{ artifactId: team.artifactId }] });
        expect(await deleteAccountForErasure({ accountId: team.admin.id, reviewedTeamArtifactIds: [team.artifactId] }))
            .toMatchObject({ status: 'deleted' });
        expect(await team.readMembership()).toBeNull();
        expect(await db.artifact.findUnique({ where: { id: team.artifactId }, select: { ownerTeamId: true, accountId: true, deletedAt: true } }))
            .toEqual({ ownerTeamId: team.teamId, accountId: null, deletedAt: null });
        expect(await db.artifactKeyEnvelope.count({ where: { artifactId: team.artifactId } })).toBe(0);
        // Somebody who manages the Team still finds the item in its list, locked.
        await db.teamMembership.updateMany({ where: guest, data: { role: 'admin' } });
        await db.team.update({ where: { id: team.teamId }, data: { archivedAt: null } });
        expect(await readTeamList(team.owner.id, team.teamId)).toContainEqual(expect.objectContaining({
            id: team.artifactId, availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
        }));
    });

    it('keeps Team items visible and locked after a confirmed recovery reset', async () => {
        const team = await keyholderAloneInTeam();
        const replacement = { accountId: randomUUID(), publicKey: randomUUID() };
        const reset = (resetConfirmation: "preview" | number) => inTx(tx => replaceAccountForProviderResetInTx(tx, {
            oldAccountId: team.admin.id, desiredUsername: null, replacement, resetConfirmation,
            retireReplacedAccountInTx: async retireTx => {
                const retired = await setAccountStatusInTx(retireTx, {
                    actorAccountId: replacement.accountId, targetAccountId: team.admin.id,
                    status: "disabled", authority: "provider_account_replacement",
                });
                expect(retired.status).not.toBe("rejected");
            },
        }));
        const confirmation = { status: "rejected", code: "provider_reset_confirmation_required", teamArtifactCustodyLossCount: 1 };
        expect(await reset("preview")).toEqual(confirmation);
        expect(await reset(0)).toEqual(confirmation);
        expect(await db.account.findUnique({ where: { id: replacement.accountId } })).toBeNull();
        expect(await reset(1)).toMatchObject({ status: "replaced", replacementAccountId: replacement.accountId });
        expect(await readTeamList(replacement.accountId, team.teamId)).toContainEqual(expect.objectContaining({
            id: team.artifactId, availability: { kind: "locked", reason: "encryption_material_unavailable" },
        }));
    });

    it('still refuses a step that takes the keys from a person who stays, also when they are alone', async () => {
        const team = await keyholderAloneInTeam();
        // Turning encryption off withdraws the person's own keys.
        await expect(inTx(tx => withdrawAccountTeamArtifactRecipientsInTx(tx, team.admin.id))).rejects.toMatchObject({
            code: 'artifact_key_handoff_required', items: [{ artifactId: team.artifactId, teamId: team.teamId }] });
        // A sign-in reset goes on under a new Account that has no key.
        expect(await inTx(tx => replaceAccountForProviderResetInTx(tx, { oldAccountId: team.admin.id, desiredUsername: null, retireReplacedAccountInTx: async () => {},
            replacement: { accountId: randomUUID(), publicKey: randomUUID() } }))).toEqual({ status: 'rejected', code: 'artifact_key_handoff_required' });
        // Disabling can be undone, so its warning names the items too.
        expect(await inTx(tx => readTeamArtifactCustodyLossInTx(tx, { accountId: team.admin.id, fence: 'read' }))).toMatchObject([{ artifactId: team.artifactId }]);
        expect(await db.artifactKeyEnvelope.count({ where: { artifactId: team.artifactId, recipientAccountId: team.admin.id } })).toBe(1);
    });
});
