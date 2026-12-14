import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import tweetnacl from 'tweetnacl';
import Fastify from 'fastify';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { auth } from '@/app/auth/auth';
import { REVIEW_ARTIFACT_KIND_V1, ReviewArtifactHeaderV1Schema, ReviewArtifactBodyV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { REVIEW_CREATION_AUDIENCE_PATH_V1, ReviewCreationAudienceErrorV1Schema, ReviewCreationAudienceV1Schema } from '@happier-dev/protocol/reviews/reviewCreationAudienceV1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { setTeamPolicyInTx } from '@/app/teams/policy';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { removeArtifactAccessGrantInTx, setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { mayAdmitReviewExternalGrantInTx } from './reviewCreationPolicy';
import { registerReviewReadRoutes } from './readRoutes';
import { classifySubjectsExternalToTeamInTx, enforceTeamExternalSharingPolicyInTx, enforceTeamsExternalSharingPolicyInTx } from '@/app/session/access/sessionAccessExternalSharingPolicy';

function reviewContent(artifactId: string) {
    const header = ReviewArtifactHeaderV1Schema.parse({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: artifactId, title: 'Policy review' });
    const body = ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 10,
        finishedAt: null, reviewerIds: ['reviewer'], runs: [] }] });
    return { header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
        body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(body) })),
        dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) };
}

describe('Review Team creation policy (real storage)', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'review-team-policy-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'server_sealed' } });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('serves the admitted creation audience and agrees with the Review writer', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Creation audience' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const project = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId: 'home', requestKey: crypto.randomUUID(), name: 'Audience preview project', owner: { kind: 'team', teamId: team.id }, audience: [],
        }));
        if (!project.ok) throw new Error(project.error);
        const sourceId = project.source.id;
        const app: AppFastify = Fastify();
        enableSchemaValidation(app);
        enableAuthentication(app);
        registerReviewReadRoutes(app);
        const tokenFor = (id: string) => auth.createToken(id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const ownerToken = await tokenFor(owner.id);
        const outsiderToken = await tokenFor(outsider.id);
        const preview = (token?: string, projectSourceId = sourceId) => app.inject({
            method: 'POST', url: REVIEW_CREATION_AUDIENCE_PATH_V1, payload: { projectSourceId },
            ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
        });
        try {
            const empty = await preview(ownerToken);
            expect(empty.statusCode, empty.body).toBe(200);
            expect(ReviewCreationAudienceV1Schema.parse(empty.json())).toEqual({ teams: [] });
            expect((await preview()).statusCode).toBe(401);
            const invalid = await preview(ownerToken, '');
            expect(invalid.statusCode, invalid.body).toBe(400);
            expect(invalid.json()).toEqual({ error: 'source_invalid' });
            const refused = await preview(outsiderToken);
            const unavailable = await preview(ownerToken, crypto.randomUUID());
            expect(refused.statusCode).toBe(404);
            expect(unavailable.statusCode).toBe(404);
            expect(ReviewCreationAudienceErrorV1Schema.parse(refused.json())).toEqual({ error: 'source_unavailable' });
            expect(unavailable.json()).toEqual(refused.json());

            await makeShareEligibleForTest(owner.id, outsider.id);
            expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, {
                serverId: 'home', sourceId, expectedRevision: project.source.revision,
                patch: { audience: [{ principal: { kind: 'account', accountId: outsider.id }, level: 'view' }] },
            }))).toMatchObject({ ok: true });
            const admitted = await preview(outsiderToken);
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.json()).toEqual({ teams: [] });

            expect(await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId: team.id, reviewCreationPolicy: 'team_required' }))).toMatchObject({ ok: true });
            const ineligible = await preview(outsiderToken);
            expect(ineligible.statusCode, ineligible.body).toBe(403);
            expect(ineligible.json()).toEqual({ error: 'subject_ineligible' });
            const required = await preview(ownerToken);
            expect(required.statusCode, required.body).toBe(200);
            expect(ReviewCreationAudienceV1Schema.parse(required.json())).toEqual({ teams: [{ teamId: team.id, name: team.name, accessLevel: 'edit', requiredByTeamPolicy: true }] });
            const artifactId = crypto.randomUUID();
            expect(await createArtifact({ actorUserId: owner.id, artifactId, ...reviewContent(artifactId),
                reviewMetadata: { projectSourceId: sourceId, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
                    state: 'running', currentRoundOrdinal: 1, startedAt: 10, finishedAt: null },
            })).toMatchObject({ ok: true, didWrite: true });
            expect(await db.artifactGrant.findMany({ where: { artifactId }, select: { teamId: true, accessLevel: true, requiredByTeamPolicy: true } }))
                .toEqual([{ teamId: team.id, accessLevel: 'edit', requiredByTeamPolicy: true }]);
        } finally {
            await app.close();
        }
    });

    it('classifies an external audience across source Teams in one set query and preserves a restrictive refusal', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teams = await Promise.all([0, 1, 2].map(index =>
            db.team.create({ data: { name: `Parallel source ${index}`, externalSharingPolicy: 'allowed' } })));
        await db.teamMembership.createMany({ data: teams.map(team => ({ teamId: team.id, accountId: actor.id, role: 'owner' })) });
        const source = await inTx(tx => createProjectSourceInTx(tx, actor.id, { serverId: 'home', requestKey: crypto.randomUUID(),
            name: 'Several Team policies', owner: { kind: 'team', teamId: teams[0]!.id },
            audience: teams.slice(1).map(team => ({ principal: { kind: 'team' as const, teamId: team.id }, level: 'view' as const })) }));
        if (!source.ok) throw new Error(source.error);
        await db.team.update({ where: { id: teams[1]!.id }, data: { externalSharingPolicy: 'disabled' } });
        const review = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: actor.id, header: new Uint8Array(), body: new Uint8Array(),
            dataEncryptionKey: new Uint8Array(), reviewMetadata: { create: { projectSourceId: source.source.id,
                subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(1) } } } });
        let subjectMembershipReads = 0;
        const stopObserving = observePrismaRequests(db, {
            before: request => {
                if (request.model !== 'TeamMembership' || !JSON.stringify(request.args).includes(outsider.id)) return;
                subjectMembershipReads++;
            },
        });
        try {
            expect(await inTx(tx => mayAdmitReviewExternalGrantInTx(tx, { actorAccountId: actor.id, artifactId: review.id,
                principal: { kind: 'account', accountId: outsider.id } }))).toBe(false);
        } finally { stopObserving(); }
        expect(subjectMembershipReads).toBe(1);
        expect(await inTx(tx => classifySubjectsExternalToTeamInTx(tx, { primaryTeamId: teams[0]!.id,
            subjects: [{ kind: 'account', accountId: actor.id }, { kind: 'account', accountId: outsider.id },
                { kind: 'team', teamId: teams[0]!.id }, { kind: 'team', teamId: teams[1]!.id }] })))
            .toEqual([false, true, false, true]);
        await db.team.update({ where: { id: teams[1]!.id }, data: { externalSharingPolicy: 'allowed' } });
        expect(await inTx(tx => mayAdmitReviewExternalGrantInTx(tx, { actorAccountId: actor.id, artifactId: review.id,
            principal: { kind: 'account', accountId: outsider.id } }))).toBe(true);
        await db.team.update({ where: { id: teams[1]!.id }, data: { externalSharingPolicy: 'team_admins_only',
            authenticationPolicy: { mode: 'invalid' } } });
        const authentication = { env: process.env, authority: 'account_automation' as const, authenticationEvidence: undefined };
        const decisions = await inTx(tx => enforceTeamsExternalSharingPolicyInTx(tx, { actorAccountId: actor.id,
            primaryTeamIds: teams.map(team => team.id), authentication }));
        expect(decisions.get(teams[1]!.id)).toBe('session_access_authentication_unavailable');
        for (const team of teams) expect(await inTx(tx => enforceTeamExternalSharingPolicyInTx(tx, {
            actorAccountId: actor.id, primaryTeamId: team.id, authentication }))).toBe(decisions.get(team.id));
    });

    // Live #177 accepted opaque Review writes but omitted the Project Source Team grant.
    // Exercise the real Artifact writer, policy admission and persistent sharing owner.
    it.each(['private_default', 'team_default', 'team_required'] as const)(
        'creates an E2EE Review under %s with its admitted Team audience', async reviewCreationPolicy => {
            const { accountId } = await createRotatedE2eeAccount();
            const current = await inTx(async tx => (await readCurrentAccountResourceRecipientsInTx(tx, [accountId])).get(accountId));
            if (!current) throw new Error('Expected the current E2EE Review owner recipient');
            const team = await db.team.create({ data: { name: 'Encrypted Review Team', reviewCreationPolicy,
                sessionCreationPolicy: 'private_default' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'owner' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
                serverId: 'home', requestKey: crypto.randomUUID(), name: 'Encrypted Review project',
                owner: { kind: 'team', teamId: team.id }, audience: [],
            }));
            expect(source).toMatchObject({ ok: true });
            if (!source.ok) throw new Error(source.error);
            const artifactId = crypto.randomUUID();
            const dataKey = tweetnacl.randomBytes(32);
            const envelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: current.recipient },
                purpose: 'artifact', dataKey, randomBytes: tweetnacl.randomBytes });
            const header = ReviewArtifactHeaderV1Schema.parse({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: artifactId, title: 'Policy review' });
            const body = ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 10,
                finishedAt: null, reviewerIds: [], runs: [] }] });
            expect(await createArtifact({ actorUserId: accountId, artifactId, kind: 'v1:other:review.v1',
                header: await sealSessionDataKeyBundleV0(header, dataKey),
                body: await sealSessionDataKeyBundleV0({ body: JSON.stringify(body) }, dataKey),
                dataEncryptionKey: Buffer.from(envelope.encryptedDataKey, 'base64'),
                expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
                reviewMetadata: { projectSourceId: source.source.id, workflowId: null, subjectKind: 'comparison',
                    sourceKind: 'direct', state: 'running', currentRoundOrdinal: 1, startedAt: 10, finishedAt: null },
            })).toMatchObject({ ok: true, didWrite: true });
            const grants = await db.artifactGrant.findMany({ where: { artifactId } });
            if (reviewCreationPolicy === 'private_default') {
                expect(grants).toEqual([]);
                return;
            }
            expect(grants).toMatchObject([{ principalKind: 'team', teamId: team.id, accessLevel: 'edit',
                requiredByTeamPolicy: reviewCreationPolicy === 'team_required' }]);
            expect(grants).toHaveLength(1);
            const removal = await inTx(tx => removeArtifactAccessGrantInTx(tx, {
                actorAccountId: accountId, artifactId, principal: { kind: 'team', teamId: team.id },
            }));
            if (reviewCreationPolicy === 'team_required') {
                expect(removal).toMatchObject({ ok: false, error: 'artifact_access_forbidden' });
                expect(await db.artifactGrant.findMany({ where: { artifactId } })).toEqual(grants);
            } else {
                expect(removal).toMatchObject({ ok: true });
                expect(await db.artifactGrant.findMany({ where: { artifactId } })).toEqual([]);
            }
        },
    );

    it('uses independent project Team policy once at create, leaving old audiences intact after policy changes', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Review Team', sessionCreationPolicy: 'team_required' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId: 'home', requestKey: crypto.randomUUID(), name: 'Review project', owner: { kind: 'team', teamId: team.id }, audience: [],
        }));
        expect(source).toMatchObject({ ok: true });
        if (!source.ok) throw new Error(source.error);
        const create = (artifactId: string, projectSourceId: string | null = source.source.id) => createArtifact({ actorUserId: owner.id, artifactId,
            ...reviewContent(artifactId),
            ...{ reviewMetadata: { projectSourceId, workflowId: null, subjectKind: 'comparison' as const,
                sourceKind: 'direct' as const, state: 'running' as const, currentRoundOrdinal: 1, startedAt: 10, finishedAt: null } },
        });
        const privateId = crypto.randomUUID();
        expect(await create(privateId)).toMatchObject({ ok: true, didWrite: true });
        expect(await db.artifactGrant.findMany({ where: { artifactId: privateId } })).toEqual([]);
        expect(await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId: team.id, reviewCreationPolicy: 'team_default' }))).toMatchObject({ ok: true });
        const defaultId = crypto.randomUUID();
        expect(await create(defaultId)).toMatchObject({ ok: true, didWrite: true });
        expect(await db.artifactGrant.findMany({ where: { artifactId: defaultId } })).toMatchObject([
            { principalKind: 'team', teamId: team.id, accessLevel: 'edit', requiredByTeamPolicy: false },
        ]);
        expect(await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId: team.id, reviewCreationPolicy: 'team_required' }))).toMatchObject({ ok: true });
        const requiredId = crypto.randomUUID();
        expect(await create(requiredId)).toMatchObject({ ok: true, didWrite: true });
        expect(await db.artifactGrant.findMany({ where: { artifactId: requiredId } })).toMatchObject([
            { principalKind: 'team', teamId: team.id, accessLevel: 'edit', requiredByTeamPolicy: true },
        ]);
        const requiredAudience = { actorAccountId: owner.id, artifactId: requiredId, principal: { kind: 'team' as const, teamId: team.id } };
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { ...requiredAudience, accessLevel: 'view' })))
            .toMatchObject({ ok: false, error: 'artifact_access_forbidden' });
        expect(await inTx(tx => removeArtifactAccessGrantInTx(tx, requiredAudience)))
            .toMatchObject({ ok: false, error: 'artifact_access_forbidden' });
        const nonprojectId = crypto.randomUUID();
        expect(await create(nonprojectId, null)).toMatchObject({ ok: true, didWrite: true });
        expect(await db.artifactGrant.findMany({ where: { artifactId: nonprojectId } })).toEqual([]);
        const inaccessibleId = crypto.randomUUID();
        expect(await create(inaccessibleId, crypto.randomUUID())).toMatchObject({ ok: false, error: 'artifact_access_forbidden' });
        expect(await db.artifact.findUnique({ where: { id: inaccessibleId } })).toBeNull();
        expect(await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId: team.id, reviewCreationPolicy: 'private_default' }))).toMatchObject({ ok: true });
        expect(await create(requiredId)).toMatchObject({ ok: true, didWrite: false });
        expect(await db.artifactGrant.findMany({ where: { artifactId: requiredId } })).toMatchObject([{ requiredByTeamPolicy: true }]);
        expect(await db.artifactGrant.findMany({ where: { artifactId: defaultId } })).toMatchObject([{ requiredByTeamPolicy: false }]);
        expect(await db.artifactGrant.findMany({ where: { artifactId: privateId } })).toEqual([]);
        expect((await db.team.findUniqueOrThrow({ where: { id: team.id } })).sessionCreationPolicy).toBe('team_required');
    });

    it.each(['private_default', 'team_default', 'team_required'] as const)('applies current source Team external policy at a new grant admission with %s', async reviewCreationPolicy => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [outsider.id]);
        const team = await db.team.create({ data: { name: 'Restricted Review Team', externalSharingPolicy: 'disabled', reviewCreationPolicy } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId: 'home', requestKey: crypto.randomUUID(), name: 'Private Review project', owner: { kind: 'team', teamId: team.id }, audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const artifactId = crypto.randomUUID();
        expect(await createArtifact({ actorUserId: owner.id, artifactId,
            ...reviewContent(artifactId),
            ...{ reviewMetadata: { projectSourceId: source.source.id, workflowId: null, subjectKind: 'comparison' as const,
                sourceKind: 'direct' as const, state: 'running' as const, currentRoundOrdinal: 1, startedAt: 10, finishedAt: null } },
        })).toMatchObject({ ok: true });
        const originalAudience = await db.artifactGrant.findMany({ where: { artifactId } });
        const input = { artifactId, actorAccountId: owner.id, principal: { kind: 'account' as const, accountId: outsider.id }, accessLevel: 'view' as const };
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, input))).toMatchObject({ ok: false, error: 'artifact_access_forbidden' });
        expect(await db.artifactGrant.findMany({ where: { artifactId } })).toEqual(originalAudience);
        expect(await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId: team.id, externalSharingPolicy: 'allowed' }))).toMatchObject({ ok: true });
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, input))).toMatchObject({ ok: true });
        expect(await db.artifactGrant.findMany({ where: { artifactId, accountId: outsider.id } })).toMatchObject([{ accountId: outsider.id, accessLevel: 'view' }]);
    });

});
