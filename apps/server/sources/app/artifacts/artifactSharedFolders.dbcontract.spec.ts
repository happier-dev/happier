import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1, LAUNCH_PROFILE_ARTIFACT_KIND_V1, ROLE_ARTIFACT_KIND_V1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ArtifactAccessRecipientCensusResponseV1, ArtifactRecipientKeyEnvelopeCommitResponseV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { readArtifactAudienceFactsV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { runArtifactRecipientKeyPreparationV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import { ArtifactSharedFolderPlacementPreviewV1Schema, ArtifactSharedFolderReparentPreviewV1Schema, type ArtifactSharedFolderKeyPreparationV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1, encodeArtifactUploadFrameV1 } from '@happier-dev/transfers';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import type { TeamSharedResourcesSummaryV1 } from '@happier-dev/protocol/teams/teamShareableResourceKindV1';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { registerTeamRoutes } from '@/app/teams/registerTeamRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { resolveDiscussionAudienceInTx } from '@/app/discussions/access';
import { createDiscussion } from '@/app/discussions/mutations';
import { listDiscussions } from '@/app/discussions/queries';
import { sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { listReviewsInTx } from '@/app/reviews/reviewListService';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { countTeamSharedArtifactsInTx } from './artifactTeamResourceQuery';
import { updateArtifact } from './artifactWriteService';
import { readArtifactAudienceForPublicationInTx } from './artifactGrantStorageAdapter';
import { admitArtifactEditProposalDecisionInTx } from './artifactEditProposalService';
import { updateArtifactTx } from './artifactWriteService';

describe('shared folder access across Artifact HTTP and storage projections', () => {
    let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        database = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-shared-folders-',
            initEncrypt: true, env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_SQL_TELEMETRY: '1' } });
    }, 180_000);

    afterAll(async () => { if (database) await database.close(); });

    it('counts exact Team kinds with a case-distinct custom kind and a late Preset', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Shared kinds', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' },
        ] } } });
        const roles = Array.from({ length: 118 }, () => ROLE_ARTIFACT_KIND_V1);
        const kinds = [...roles, ROLE_ARTIFACT_KIND_V1.toUpperCase(), LAUNCH_PROFILE_ARTIFACT_KIND_V1];
        const rows = kinds.map((kind, index) => ({
            id: randomUUID(), accountId: owner.id,
            kind: deriveArtifactStoredKindV1({ kind }),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Shared item' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            headerVersion: 1, bodyVersion: 1, updatedAt: new Date(120_000 - index * 1000),
        }));
        await db.artifact.createMany({ data: rows });
        await db.artifactGrant.createMany({ data: rows.map(({ id }) => ({
            artifactId: id, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id,
        })) });
        expect(await inReadSnapshot(tx => countTeamSharedArtifactsInTx(tx, {
            actorAccountId: member.id, sharedWithTeamId: team.id,
        }))).toMatchObject({ ok: true, counts: { otherArtifacts: 120 }, exactCounts: { roles: 118, presets: 1 } });
    });

    it('keeps case-distinct shared Artifact kinds in their own Team lists and summary counts', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Case-distinct kinds', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' },
        ] } } });
        const reviewId = randomUUID();
        const customId = randomUUID();
        const customKind = 'REVIEW.v1';
        const reviewRound = { ordinal: 1, state: 'completed', startedAt: 10, finishedAt: 20, reviewerIds: [], runs: [] };
        const headers = (id: string) => ({ 'x-test-user-id': id,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerTeamRoutes(app);
        }, async app => {
            const review = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                id: reviewId, kind: 'v1:other:review.v1',
                header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Review' }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [reviewRound] }) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                reviewMetadata: { projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
                    state: 'completed', currentRoundOrdinal: 1, startedAt: 10, finishedAt: 20 },
            } });
            expect(review.statusCode, review.body).toBe(200);
            const custom = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                id: customId, kind: 'v1:other:REVIEW.v1',
                header: encodePlainArtifactStoredContent({ kind: customKind, title: 'Custom Artifact' }),
                body: encodePlainArtifactStoredContent({ body: 'Custom content' }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } });
            expect(custom.statusCode, custom.body).toBe(200);
            for (const artifactId of [reviewId, customId]) {
                const shared = await app.inject({ method: 'PUT', url: `/v1/artifacts/${artifactId}/access/grants`,
                    headers: headers(owner.id), payload: { artifactId, principal: { kind: 'team', teamId: team.id }, accessLevel: 'view' } });
                expect(shared.statusCode, shared.body).toBe(200);
                expect(shared.json()).toMatchObject({ changed: true });
            }
            for (const [bucket, artifactId] of [['reviews', reviewId], ['otherArtifacts', customId]] as const) {
                const page = await app.inject({ method: 'GET', headers: headers(member.id),
                    url: `/v1/artifacts?sharedWithTeamId=${team.id}&teamResourceKind=${bucket}&limit=2` });
                expect(page.statusCode, page.body).toBe(200);
                expect.soft(page.json<{ items: { id: string }[] }>().items.map(item => item.id), bucket).toEqual([artifactId]);
            }
            const summary = await app.inject({ method: 'POST', headers: headers(member.id),
                url: homeDomainActionPathForMethod(TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, 'POST'), payload: { v: 1, teamId: team.id } });
            expect(summary.statusCode, summary.body).toBe(200);
            expect(summary.json<TeamSharedResourcesSummaryV1>().kinds.filter(row => row.kind === 'reviews' || row.kind === 'otherArtifacts'))
                .toEqual([{ kind: 'reviews', status: 'available', count: 1 }, { kind: 'otherArtifacts', status: 'available', count: 1 }]);
        });
    });

    it('applies ancestor grants across projections and withdraws them after a move or revocation', async () => {
        const account = () => db.account.create({ data: { encryptionMode: 'plain' } });
        const [owner, reader, editor, direct, stranger] = await Promise.all(Array.from({ length: 5 }, account));
        const team = await db.team.create({ data: { name: 'Folder readers' } });
        const editorTeam = await db.team.create({ data: { name: 'Eligible direct grants' } });
        await db.teamMembership.createMany({ data: [...[owner, reader, direct].map(actor => ({ actor, team })), ...[owner, editor].map(actor => ({ actor, team: editorTeam }))]
            .map(({ actor, team }) => ({ accountId: actor.id, teamId: team.id, role: actor === owner ? 'owner' : 'member' })) });
        const plain = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const writeArtifact = (kind: string | null) => db.artifact.create({ data: {
            id: randomUUID(), accountId: owner.id, kind, header: plain({ title: 'Folder document', kind: 'markdown' }), body: plain({ body: 'Document' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1,
        } });
        const item = await writeArtifact(deriveArtifactStoredKindV1({ kind: 'markdown' }));
        const folderOnly = await writeArtifact(deriveArtifactStoredKindV1({ kind: 'markdown' }));
        const approval = await writeArtifact(`v1:other:${APPROVAL_ARTIFACT_KINDS_V1.builtIn}`);
        const review = await writeArtifact(`v1:other:${REVIEW_ARTIFACT_KIND_V1}`);
        await db.reviewMetadata.create({ data: { artifactId: review.id, subjectKind: 'repository', sourceKind: 'direct',
            state: 'running', currentRoundOrdinal: 1, startedAt: new Date() } });
        await db.artifactGrant.create({ data: { artifactId: item.id, principalKind: 'account', accountId: direct.id,
            accessLevel: 'view', createdByAccountId: owner.id } });

        const doc = { ref: { kind: 'doc' as const, artifactId: item.id, serverId: 'home' }, revision: { headerVersion: 1, bodyVersion: 1 } };
        const passage = { ...doc, range: { start: 0, end: 8 }, quote: 'Document' };
        const createThread = (actorAccountId: string, proposal = false) => {
            const content = proposal ? { kind: 'doc_edit_proposal' as const, proposal: {
                target: passage, baseRevision: doc.revision, before: passage.quote, after: 'Replacement', reason: 'Edit',
            } } : { kind: 'doc_passage_comment' as const, passage,
                content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Discuss the document.' }] } };
            return createDiscussion({ actorAccountId, authentication: createPresentUserSessionAccessAuthentication(),
                request: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: randomUUID(),
                    anchor: { kind: 'doc', doc }, titleContent: { t: 'plain', v: { v: 1, title: 'Folder discussion' } },
                    firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content }, authoredContent: content,
                        mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc } } }),
            });
        };
        const discussionAudience = async () => {
            const created = await createThread(owner.id);
            if (!created.ok) throw new Error(created.error);
            return inReadSnapshot(tx => resolveDiscussionAudienceInTx(tx, created.value.discussion.id));
        };

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const request = (actor: { id: string }, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
                app.inject({ method, url, headers: { 'x-test-user-id': actor.id,
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
                    ...(payload === undefined ? {} : { payload }) });
            const createFolder = async (name: string, parentId?: string, actor = owner) => {
                const response = await request(actor, 'POST', '/v1/artifact-folders', { name, ...(parentId ? { parentId } : {}) });
                expect(response.statusCode, response.body).toBe(200);
                return response.json<{ id: string }>().id;
            };
            const move = (artifactId: string, folderId: string | null) => request(owner, 'PUT', `/v1/artifacts/${artifactId}/folder`, { folderId });
            const exact = (actor: { id: string }, artifactId = item.id) => request(actor, 'GET', `/v1/artifacts/${artifactId}`);
            const audience = async () => (await inReadSnapshot(tx => readArtifactAudienceForPublicationInTx(tx, item.id))).accountIds;
            const teamList = (actor: { id: string }) => request(actor, 'GET', `/v1/artifacts?sharedWithTeamId=${team.id}&teamResourceKind=otherArtifacts`);
            const reviewList = (actor: { id: string }) => inReadSnapshot(tx => listReviewsInTx(tx, { actorAccountId: actor.id, limit: 10 }));
            const teamCount = (actor: { id: string }) => inReadSnapshot(tx => countTeamSharedArtifactsInTx(tx, { actorAccountId: actor.id, sharedWithTeamId: team.id }));
            const received = (actor: { id: string }) => request(actor, 'GET', `/v1/artifacts?audience=received&kinds=${encodeURIComponent(JSON.stringify(['markdown']))}`);
            const teamPrincipal = { kind: 'team', teamId: team.id };

            // Fixture control through the existing exact HTTP read, including the separately surviving grant.
            expect((await exact(owner)).statusCode).toBe(200);
            expect((await exact(direct)).statusCode).toBe(200);
            expect((await exact(reader)).statusCode).toBe(404);

            const root = await createFolder('Shared');
            const child = await createFolder('Child', root);
            const wider = await createFolder('Wider');
            expect((await request(owner, 'PUT', `/v1/artifact-folders/${root}/access/grants`, { principal: teamPrincipal, accessLevel: 'comment' })).statusCode).toBe(200);
            expect((await request(owner, 'PUT', `/v1/artifact-folders/${child}/access/grants`, {
                principal: { kind: 'account', accountId: editor.id }, accessLevel: 'edit',
            })).statusCode).toBe(200);
            expect((await request(owner, 'PUT', `/v1/artifact-folders/${wider}/access/grants`, { principal: teamPrincipal, accessLevel: 'admin' })).statusCode).toBe(200);
            expect((await request(owner, 'PUT', `/v1/artifact-folders/${wider}/access/grants`, {
                principal: { kind: 'account', accountId: editor.id }, accessLevel: 'edit',
            })).statusCode).toBe(200);
            const reparent = (actor: { id: string }, id: string, parentId: string) => request(actor, 'PUT', `/v1/artifact-folders/${id}/parent`, { parentId });
            expect((await reparent(editor, child, wider)).statusCode).toBe(403);
            const readerFolder = await createFolder('Reader folder', undefined, reader);
            expect((await reparent(reader, readerFolder, root)).statusCode).toBe(403);
            expect((await reparent(owner, root, child)).statusCode).toBe(409);

            expect((await move(item.id, child)).statusCode).toBe(200);
            expect((await move(folderOnly.id, child)).statusCode).toBe(200);
            expect((await move(approval.id, child)).statusCode).toBe(200);
            const reviewMoved = await move(review.id, child);
            expect(reviewMoved.statusCode, reviewMoved.body).toBe(200);
            const batchHintPayload = { items: [{ artifactId: folderOnly.id, kind: deriveArtifactStoredKindV1({ kind: 'markdown' }), expectedHeaderVersion: 1 }] };
            const editorBatchHint = await request(editor, 'POST', '/v1/artifacts/query-hints/batch', batchHintPayload);
            expect(editorBatchHint.statusCode, editorBatchHint.body).toBe(200);
            expect(editorBatchHint.json()).toEqual({ items: [{ artifactId: folderOnly.id, success: true }] });
            const readerBatchHint = await request(reader, 'POST', '/v1/artifacts/query-hints/batch', batchHintPayload);
            expect(readerBatchHint.statusCode, readerBatchHint.body).toBe(200);
            expect(readerBatchHint.json()).toEqual({ items: [{ artifactId: folderOnly.id, success: false, error: 'artifact_view_only' }] });
            expect((await move(folderOnly.id, null)).statusCode).toBe(200);
            const listFolder = (actor: { id: string }, folderId: string) =>
                request(actor, 'GET', `/v1/artifacts?sharedFolderId=${encodeURIComponent(folderId)}&kinds=${encodeURIComponent(JSON.stringify(['markdown']))}`);
            const observeFolderRead = async (read: () => ReturnType<typeof listFolder>) => {
                const folderWalks: string[] = [];
                const stopObserving = observePrismaRequests(db, { before({ rawSql }) {
                    if (rawSql?.includes('WITH RECURSIVE ancestors')) folderWalks.push('ancestor path');
                    if (rawSql && /SELECT ["`]id["`] FROM ["`]ArtifactSharedFolder["`] WHERE ["`]accountId["`] =/.test(rawSql)) {
                        folderWalks.push('actor-wide readable folders');
                    }
                } });
                return { response: await read().finally(stopObserving), folderWalks };
            };
            const { response: folderRead, folderWalks } = await observeFolderRead(() => listFolder(reader, child));
            expect(folderRead.statusCode, folderRead.body).toBe(200);
            expect(folderRead.json()).toMatchObject({
                sharedFolderId: child, items: [{ id: item.id, access: 'view' }], coverage: { unclassifiedCount: 0 },
            });
            expect.soft(folderWalks).toEqual(['ancestor path']);
            const teamFolder = await observeFolderRead(() => request(direct, 'GET',
                `/v1/artifacts?sharedWithTeamId=${team.id}&teamResourceKind=otherArtifacts&sharedFolderId=${child}`));
            expect(teamFolder.response.statusCode, teamFolder.response.body).toBe(200);
            expect(teamFolder.response.json()).toMatchObject({
                sharedFolderId: child, items: [{ id: item.id, access: 'view', sharedWithTeamScope: 'team' }],
                coverage: { unclassifiedCount: 0 },
            });
            expect(teamFolder.folderWalks).toEqual(['ancestor path']);
            expect((await listFolder(reader, root)).json()).toMatchObject({ sharedFolderId: root, items: [] });
            const forbiddenFolder = await listFolder(stranger, child);
            expect(forbiddenFolder.statusCode).toBe(404);
            expect(forbiddenFolder.json()).toEqual({ error: 'artifact_folder_not_found' });
            const itemOnly = await account();
            await db.teamMembership.create({ data: { accountId: itemOnly.id, teamId: editorTeam.id, role: 'member' } });
            const itemOnlyGrant = await db.artifactGrant.create({ data: { artifactId: item.id, principalKind: 'account',
                accountId: itemOnly.id, accessLevel: 'view', createdByAccountId: owner.id } });
            expect((await exact(itemOnly)).statusCode).toBe(200);
            const itemOnlyFolder = await listFolder(itemOnly, child);
            expect(itemOnlyFolder.statusCode).toBe(404);
            expect(itemOnlyFolder.json()).toEqual({ error: 'artifact_folder_not_found' });
            await db.artifactGrant.delete({ where: { id: itemOnlyGrant.id } });

            expect((await exact(reader)).json()).toMatchObject({ access: 'view' });
            expect((await exact(reader, approval.id)).statusCode).toBe(404);
            expect((await teamList(reader)).json()).toMatchObject({ items: [{ id: item.id }] });
            expect(await teamCount(reader)).toMatchObject({ ok: true, counts: { otherArtifacts: 1 } });
            expect((await received(reader)).json()).toMatchObject({ items: [{ id: item.id }], coverage: { unclassifiedCount: 0 } });
            expect(await reviewList(reader)).toMatchObject({ items: [{ reviewId: review.id }] });
            const reviewRoster = await request(owner, 'GET', `/v1/artifacts/${review.id}/access/grants`);
            expect(reviewRoster.statusCode, reviewRoster.body).toBe(200);
            expect(reviewRoster.json()).toMatchObject({ grants: [], inheritedAudienceAccess: 'edit' });
            // Moving between folders preserves direct and ancestor grants. The server owns
            // the effective-rank comparison so the UI can name a surviving role downgrade.
            expect((await move(item.id, wider)).statusCode).toBe(200);
            const legacyPreview = await request(owner, 'POST', `/v1/artifacts/${item.id}/folder/preview`, { folderId: child });
            expect(legacyPreview.statusCode, legacyPreview.body).toBe(200);
            expect(legacyPreview.json()).not.toHaveProperty('accessDowngraded');
            const downgradePreview = await request(owner, 'POST', `/v1/artifacts/${item.id}/folder/preview?includeAccessDowngrade=1`, { folderId: child });
            expect(downgradePreview.statusCode, downgradePreview.body).toBe(200);
            const downgrade = downgradePreview.json<{ currentFolderId: string | null; accessLost: unknown[]; accessDowngraded: unknown[] }>();
            expect(downgrade).toMatchObject({
                currentFolderId: wider,
                accessLost: [],
            });
            expect(downgrade.accessDowngraded).toEqual(expect.arrayContaining([
                { accountId: reader.id, displayName: null, fromAccess: 'edit', toAccess: 'view' },
                { accountId: direct.id, displayName: null, fromAccess: 'edit', toAccess: 'view' },
            ]));
            expect((await move(item.id, child)).statusCode).toBe(200);
            expect((await exact(reader)).json()).toMatchObject({ access: 'view' });
            expect((await exact(direct)).json()).toMatchObject({ access: 'view' });
            expect(await audience()).toEqual([owner.id, reader.id, direct.id, editor.id].sort());
            expect(await discussionAudience()).toEqual([owner.id, reader.id, direct.id, editor.id].sort());
            expect(await createThread(reader.id)).toMatchObject({ ok: true });
            expect(await createThread(reader.id, true)).toEqual({ ok: false, error: 'discussion_publication_read_only' });
            const opened = await createThread(owner.id, true);
            expect(opened.ok).toBe(true);
            if (!opened.ok) throw new Error(opened.error);
            expect(await inReadSnapshot(tx => admitArtifactEditProposalDecisionInTx(tx, { actorAccountId: reader.id,
                authentication: createPresentUserSessionAccessAuthentication(), discussionId: opened.value.discussion.id },
            doc))).toEqual({ ok: false, error: 'doc_edit_proposal_edit_access_required' });
            expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: reader.id, artifactId: item.id,
                body: { bytes: plain({ body: 'Changed' }), expectedVersion: 1 } }))).toEqual({ ok: false, error: 'artifact_view_only' });
            const upload = await app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
                headers: { 'x-test-user-id': reader.id, 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                payload: Buffer.from(encodeArtifactUploadFrameV1({ kind: 'update', artifactId: item.id, blobId: randomUUID(),
                    body: encodePlainArtifactStoredContent({ body: 'Changed' }), expectedBodyVersion: 1 }, { t: 'plain', v: 'YmxvYg==' })),
            });
            expect(upload.statusCode, upload.body).toBe(403);

            const expectRefusedEverywhere = async (actor: { id: string }) => {
                expect((await exact(actor)).statusCode).toBe(404);
                expect((await teamList(actor)).json()).toMatchObject({ items: [] });
                expect(await teamCount(actor)).toMatchObject({ ok: true, counts: { otherArtifacts: 0 } });
                expect((await received(actor)).json()).toMatchObject({ items: [], coverage: { unclassifiedCount: 0 } });
                expect(await audience()).not.toContain(actor.id);
                const currentDiscussionAudience = await discussionAudience();
                expect(currentDiscussionAudience).not.toContain(actor.id);
                expect(currentDiscussionAudience).toContain(direct.id);
                expect((await exact(direct)).statusCode).toBe(200);
            };
            await expectRefusedEverywhere(stranger);
            expect(await reviewList(stranger)).toMatchObject({ items: [] });
            expect((await reparent(owner, child, wider)).statusCode).toBe(200);
            expect((await exact(reader)).json()).toMatchObject({ access: 'edit' });
            expect((await reparent(owner, child, root)).statusCode).toBe(200);
            expect((await exact(reader)).json()).toMatchObject({ access: 'view' });
            const readOnlyFolder = await createFolder('Readers');
            for (const accountId of [reader.id, direct.id]) {
                const grant = await request(owner, 'PUT', `/v1/artifact-folders/${readOnlyFolder}/access/grants`, {
                    principal: { kind: 'account', accountId }, accessLevel: 'view',
                });
                expect(grant.statusCode, grant.body).toBe(200);
            }
            const editorGrant = await request(owner, 'PUT', `/v1/artifact-folders/${readOnlyFolder}/access/grants`, {
                principal: { kind: 'account', accountId: editor.id }, accessLevel: 'edit',
            });
            expect(editorGrant.statusCode, editorGrant.body).toBe(200);
            const equivalentParent = await request(owner, 'POST', `/v1/artifact-folders/${child}/parent`, { parentId: readOnlyFolder });
            expect(equivalentParent.statusCode, equivalentParent.body).toBe(200);
            expect(equivalentParent.json()).toMatchObject({ losesAccess: false, accessLost: [], accessDowngraded: [] });
            const equivalentMove = await request(owner, 'POST', `/v1/artifacts/${item.id}/folder/preview?includeAccessDowngrade=1`, {
                folderId: readOnlyFolder,
            });
            expect(equivalentMove.statusCode, equivalentMove.body).toBe(200);
            const equivalentAudience = ArtifactSharedFolderPlacementPreviewV1Schema.parse(equivalentMove.json());
            expect(equivalentAudience.accessDowngraded).toEqual([]);
            expect(equivalentAudience).toMatchObject({ losesAccess: false, accessLost: [] });
            expect((await move(item.id, readOnlyFolder)).statusCode).toBe(200);
            expect(await createThread(reader.id)).toMatchObject({ ok: true });
            expect((await move(item.id, child)).statusCode).toBe(200);
            // Moving out removes the Team-derived reader and preserves the independent direct reader.
            const moveOutPreview = await request(owner, 'POST', `/v1/artifacts/${item.id}/folder/preview?includeAccessDowngrade=1`, { folderId: null });
            expect(moveOutPreview.statusCode, moveOutPreview.body).toBe(200);
            const moveOutAudience = ArtifactSharedFolderPlacementPreviewV1Schema.parse(moveOutPreview.json());
            expect(moveOutAudience.accessLost).toEqual(expect.arrayContaining([
                { accountId: reader.id, displayName: null },
            ]));
            expect(moveOutAudience.accessLost).not.toEqual(expect.arrayContaining([
                expect.objectContaining({ accountId: direct.id }),
            ]));
            expect(moveOutAudience.accessDowngraded).toEqual([]);
            expect(moveOutAudience).toHaveProperty('accessRetained', expect.arrayContaining([
                expect.objectContaining({ accountId: direct.id, displayName: null }),
            ]));
            expect(moveOutAudience).not.toHaveProperty('accessRetained', expect.arrayContaining([
                expect.objectContaining({ accountId: reader.id }),
            ]));
            // Preview is read-only: the losing reader still opens the document until admission.
            expect((await exact(reader)).json()).toMatchObject({ access: 'view' });
            expect((await move(item.id, null)).statusCode).toBe(200);
            await expectRefusedEverywhere(reader);
            // The preview names whoever the move gives access, and the move's own result names the same people.
            const moveInPreview = await request(owner, 'POST', `/v1/artifacts/${item.id}/folder/preview?includeAccessDowngrade=1`, { folderId: child });
            const { accessGained } = ArtifactSharedFolderPlacementPreviewV1Schema.parse(moveInPreview.json());
            expect(accessGained).toContainEqual({ accountId: reader.id, displayName: null });
            expect(accessGained).not.toContainEqual(expect.objectContaining({ accountId: direct.id }));
            const movedIn = await move(item.id, child);
            expect(movedIn.statusCode).toBe(200);
            expect(movedIn.json()).toMatchObject({ accessGained });
            expect((await request(owner, 'DELETE', `/v1/artifact-folders/${root}/access/grants`, { principal: teamPrincipal })).statusCode).toBe(200);
            await expectRefusedEverywhere(reader);
            expect(await reviewList(reader)).toMatchObject({ items: [] });
        });
    });

    it('names nobody from a folder the mover cannot open, and still says that somebody loses access', async () => {
        const [owner, admin, reader] = await Promise.all(Array.from({ length: 3 }, () => db.account.create({ data: { encryptionMode: 'plain' } })));
        const folder = await db.artifactSharedFolder.create({ data: { accountId: owner!.id, name: 'Drafts' } });
        await db.artifactSharedFolderGrant.create({ data: { folderId: folder.id, principalKind: 'account', accountId: reader!.id,
            accessLevel: 'view', createdByAccountId: owner!.id } });
        const kind = BOT_TEMPLATE_ARTIFACT_KIND_V1;
        const plain = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const template = await db.artifact.create({ data: { id: randomUUID(), accountId: owner!.id, sharedFolderId: folder.id,
            kind: deriveArtifactStoredKindV1({ kind }), header: plain({ kind, title: 'Template' }), body: plain({ body: 'Template' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1 } });
        await db.artifactGrant.create({ data: { artifactId: template.id, principalKind: 'account', accountId: admin!.id,
            accessLevel: 'admin', createdByAccountId: owner!.id } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const preview = async (actor: { id: string }, artifactId = template.id) => {
                const response = await app.inject({ method: 'POST', url: `/v1/artifacts/${artifactId}/folder/preview?includeAccessDowngrade=1`,
                    headers: { 'x-test-user-id': actor.id, 'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
                    payload: { folderId: null } });
                expect(response.statusCode, response.body).toBe(200);
                return ArtifactSharedFolderPlacementPreviewV1Schema.parse(response.json());
            };
            const hidden = await preview(admin!);
            expect(hidden).toMatchObject({ losesAccess: true, accessLost: [] });
            expect(hidden).not.toHaveProperty('currentFolderId');
            expect(JSON.stringify(hidden)).not.toContain(reader!.id);
            const named = { losesAccess: true, accessLost: [{ accountId: reader!.id, displayName: null }] };
            expect(await preview(owner!)).toMatchObject(named);
            // The owner of an item learns who reads it, also through a folder they can't open, but not which folder that is.
            const { id: _id, transcriptVisualPublication: _visual, ...content } = template;
            const own = await db.artifact.create({ data: { ...content, id: randomUUID(), accountId: admin!.id } });
            const ofOwnItem = await preview(admin!, own.id);
            expect(ofOwnItem.accessLost.map(person => person.accountId)).toEqual([owner!.id, reader!.id].sort());
            expect(ofOwnItem).not.toHaveProperty('currentFolderId');
            expect(JSON.stringify(ofOwnItem)).not.toContain(folder.id);
            // Somebody who can open the folder already sees who is in it.
            await db.artifactSharedFolderGrant.create({ data: { folderId: folder.id, principalKind: 'account', accountId: admin!.id,
                accessLevel: 'view', createdByAccountId: owner!.id } });
            expect(await preview(admin!)).toMatchObject({ currentFolderId: folder.id, ...named });
        });
    });

    it('previews the same protected descendant refusal as reparenting, with batched reads', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain', firstName: 'Private reader' } });
        const team = await db.team.create({ data: { name: 'Source Team', externalSharingPolicy: 'disabled',
            memberships: { create: { accountId: owner.id, role: 'owner' } },
        } });
        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId: 'home', requestKey: randomUUID(), name: 'Protected source',
            owner: { kind: 'team', teamId: team.id }, audience: [],
        }));
        if (!created.ok) throw new Error(created.error);
        const destination = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Shared drafts' } });
        await db.artifactSharedFolderGrant.create({ data: { folderId: destination.id, principalKind: 'account',
            accountId: outsider.id, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        await getOrCreateServerIdentityId();
        type Counts = { orm: number; sql: number | undefined; descendantReads: number };
        const results: { preview: Counts; move: Counts }[] = [];
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            for (const size of [2, 40]) {
                const folder = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Move me' } });
                const nested = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Nested', parentId: folder.id } });
                const plain = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
                const kind = REVIEW_ARTIFACT_KIND_V1;
                const items = Array.from({ length: size }, () => ({
                    id: randomUUID(), accountId: owner.id, sharedFolderId: nested.id,
                    kind: deriveArtifactStoredKindV1({ kind }), header: plain({ kind, title: 'Private review' }),
                    body: plain({}), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    headerVersion: 1, bodyVersion: 1,
                }));
                await db.artifact.createMany({ data: items });
                await db.reviewMetadata.createMany({ data: items.map(item => ({
                    artifactId: item.id, projectSourceId: created.source.id, subjectKind: 'comparison', sourceKind: 'direct',
                    state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(1000),
                })) });
                const request = async (method: 'POST' | 'PUT') => {
                    let orm = 0;
                    let descendantReads = 0;
                    const stop = observePrismaRequests(db, { before({ model }) {
                        orm++;
                        if (model === 'Artifact' || model === 'ReviewMetadata') descendantReads++;
                    } });
                    try {
                        const { result: response, summary } = await captureSqlTelemetry(() =>
                            app.inject({ method, url: `/v1/artifact-folders/${folder.id}/parent`,
                                headers: { 'x-test-user-id': owner.id,
                                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
                                payload: { parentId: destination.id },
                            }));
                        expect.soft(response.statusCode).toBe(403);
                        expect.soft(response.json()).toEqual({ error: 'artifact_folder_item_sharing_restricted' });
                        return { orm, sql: summary?.sqlCount, descendantReads };
                    } finally { stop(); }
                };
                results.push({ preview: await request('POST'), move: await request('PUT') });
                expect((await db.artifactSharedFolder.findUniqueOrThrow({ where: { id: folder.id } })).parentId).toBeNull();
            }
        });
        console.info('Folder reparent database counts', results);
        expect(results.map(({ preview, move }) => ({
            preview: preview.descendantReads, move: move.descendantReads,
        }))).toEqual([{ preview: 2, move: 2 }, { preview: 2, move: 2 }]);
    });

    it.each([
        { move: 'folder', from: 'view', to: 'edit', outcome: 'refused' },
        { move: 'folder', from: 'view', to: 'view', outcome: 'retained' },
        { move: 'folder', from: 'edit', to: 'admin', outcome: 'retained' },
        { move: 'folder', from: 'edit', to: 'view', outcome: 'lowered' },
        { move: 'folder', from: 'view', to: 'edit', group: 'edit', outcome: 'refused' },
        { move: 'folder', from: null, to: 'edit', group: 'edit', outcome: 'refused' },
        { move: 'item', from: null, to: 'edit', group: 'edit', outcome: 'refused' },
        { move: 'item', from: 'view', to: 'edit', outcome: 'refused' },
        { move: 'item', from: 'view', to: 'view', outcome: 'retained' },
        { move: 'item', from: 'edit', to: 'view', outcome: 'lowered' },
    ] as const)('checks $move move from $from to $to ($outcome, group: $group)', async (test) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain', firstName: 'Reader' } });
        const team = await db.team.create({ data: { name: 'Source Team',
            memberships: { create: { accountId: owner.id, role: 'owner' } },
        } });
        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId: 'home', requestKey: randomUUID(), name: 'Source',
            owner: { kind: 'team', teamId: team.id }, audience: [],
        }));
        if (!created.ok) throw new Error(created.error);
        const folder = (name: string, parentId?: string) =>
            db.artifactSharedFolder.create({ data: { accountId: owner.id, name, parentId } });
        const start = await folder('Current');
        const destination = await folder('Destination');
        const moved = await folder('Folder', start.id);
        const nested = await folder('Child', moved.id);
        const accountGrants = [{ folderId: destination.id, accessLevel: test.to }];
        if (test.from !== null) accountGrants.push({ folderId: start.id, accessLevel: test.from });
        await db.artifactSharedFolderGrant.createMany({ data: accountGrants.map(grant => ({ ...grant, principalKind: 'account', accountId: reader.id, createdByAccountId: owner.id })) });
        const groupAccess = test.group;
        if (groupAccess !== undefined) {
            const recipientTeam = await db.team.create({ data: { name: 'Readers' } });
            const membership = await db.teamMembership.create({ data: { teamId: recipientTeam.id, accountId: reader.id, role: 'member' } });
            const group = await db.teamGroup.create({ data: { teamId: recipientTeam.id, name: storedPlainPrivateLabel('Readers') } });
            await db.teamGroupMembership.create({ data: { teamId: recipientTeam.id, teamGroupId: group.id,
                teamMembershipId: membership.id, nativeContribution: true },
            });
            const groupFolders = test.from === null ? [start] : [start, destination];
            await db.artifactSharedFolderGrant.createMany({ data: groupFolders.map(parent => ({
                folderId: parent.id, principalKind: 'group', teamGroupId: group.id, accessLevel: groupAccess, createdByAccountId: owner.id,
            })) });
        }

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const request = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, accountId = owner.id) =>
                app.inject({ method, url, headers: { 'x-test-user-id': accountId,
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) }, payload });

            const id = randomUUID();
            const kind = REVIEW_ARTIFACT_KIND_V1;
            const round = { ordinal: 1, state: 'completed', startedAt: 10, finishedAt: 20, reviewerIds: [], runs: [] };
            const createdReview = await request('POST', '/v1/artifacts', {
                id, kind: deriveArtifactStoredKindV1({ kind }),
                header: encodePlainArtifactStoredContent({ kind, v: 1, reviewId: id, title: 'Review' }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [round] }) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                reviewMetadata: { projectSourceId: created.source.id, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
                    state: 'completed', currentRoundOrdinal: 1, startedAt: 10, finishedAt: 20 },
            });
            expect(createdReview.statusCode, createdReview.body).toBe(200);
            const placement = `/v1/artifacts/${id}/folder`;
            const initialFolderId = test.move === 'folder' ? nested.id : start.id;
            const placed = await request('PUT', placement, { folderId: initialFolderId });
            expect(placed.statusCode, placed.body).toBe(200);
            const readLevel = async () => {
                const exact = await request('GET', `/v1/artifacts/${id}`, undefined, reader.id);
                expect(exact.statusCode, exact.body).toBe(200);
                return exact.json<{ access: string }>().access;
            };
            const from = 'group' in test ? test.group : test.from;
            expect(await readLevel()).toBe(from);
            await db.team.update({ where: { id: team.id }, data: { externalSharingPolicy: 'disabled' } });

            const url = test.move === 'folder' ? `/v1/artifact-folders/${moved.id}/parent` : placement;
            const payload = test.move === 'folder' ? { parentId: destination.id } : { folderId: destination.id };
            const previewPath = test.move === 'folder' ? url : url + '/preview?includeAccessDowngrade=1';
            const preview = await request('POST', previewPath, payload);
            const applied = await request('PUT', url, payload);
            if (test.outcome === 'refused') {
                for (const response of [preview, applied]) {
                    expect.soft(response.statusCode).toBe(403);
                    expect.soft(response.json()).toEqual({ error: 'artifact_folder_item_sharing_restricted' });
                }
                if (test.move === 'folder' && test.from === 'view' && test.group === undefined) {
                    for (const response of [await request('POST', previewPath, payload, reader.id), await request('PUT', url, payload, reader.id)]) {
                        expect.soft(response.statusCode).toBe(403);
                        expect.soft(response.json()).toEqual({ error: 'artifact_folder_access_forbidden' });
                    }
                }
                expect(await readLevel()).toBe(from);
                const storedFolder = test.move === 'folder'
                    ? (await db.artifactSharedFolder.findUniqueOrThrow({ where: { id: moved.id } })).parentId
                    : (await db.artifact.findUniqueOrThrow({ where: { id } })).sharedFolderId;
                expect(storedFolder).toBe(start.id);
                if (test.move === 'folder') {
                    await db.team.update({ where: { id: team.id }, data: { externalSharingPolicy: 'allowed' } });
                    const allowedPreview = await request('POST', url, payload);
                    expect(allowedPreview.statusCode, allowedPreview.body).toBe(200);
                    expect(ArtifactSharedFolderReparentPreviewV1Schema.parse(allowedPreview.json())).toMatchObject({
                        losesAccess: false, accessGained: [], accessRetained: [expect.objectContaining({ accountId: reader.id })],
                    });
                    expect((await request('PUT', url, payload)).statusCode).toBe(200);
                    expect(await readLevel()).toBe(test.to);
                }
                return;
            }

            expect(preview.statusCode, preview.body).toBe(200);
            const previewSchema = test.move === 'folder' ? ArtifactSharedFolderReparentPreviewV1Schema : ArtifactSharedFolderPlacementPreviewV1Schema;
            const change = previewSchema.parse(preview.json());
            expect(change).toMatchObject({ losesAccess: test.outcome === 'lowered', accessLost: [], accessGained: [] });
            expect(change.accessRetained).toEqual([expect.objectContaining({ accountId: reader.id })]);
            expect(change.accessDowngraded).toEqual(test.outcome === 'lowered'
                ? [expect.objectContaining({ accountId: reader.id, fromAccess: test.from, toAccess: test.to })] : []);
            expect(applied.statusCode, applied.body).toBe(200);
            expect(await readLevel()).toBe(test.outcome === 'lowered' ? test.to : from);
        });
    });

    it('reports the same visible people in the preview and success of each move', async () => {
        const [owner, mover, visible, hidden] = await Promise.all(Array.from({ length: 4 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const team = await db.team.create({ data: { name: 'Private readers', memberships: { create: [
            { accountId: owner!.id, role: 'owner' }, { accountId: hidden!.id, role: 'member' },
        ] } } });
        const parent = await db.artifactSharedFolder.create({ data: { accountId: owner!.id, name: 'Shared drafts' } });
        const folder = await db.artifactSharedFolder.create({ data: { accountId: mover!.id, name: 'Drafts' } });
        await db.artifactSharedFolderGrant.createMany({ data: [
            { folderId: parent.id, principalKind: 'account', accountId: mover!.id, accessLevel: 'edit', createdByAccountId: owner!.id },
            { folderId: parent.id, principalKind: 'account', accountId: visible!.id, accessLevel: 'view', createdByAccountId: owner!.id },
            { folderId: parent.id, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner!.id },
        ] });
        const kind = BOT_TEMPLATE_ARTIFACT_KIND_V1;
        const plain = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const item = await db.artifact.create({ data: { id: randomUUID(), accountId: owner!.id,
            kind: deriveArtifactStoredKindV1({ kind }), header: plain({ kind, title: 'Draft' }), body: plain({ body: 'Draft' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1 } });
        await db.artifactGrant.create({ data: { artifactId: item.id, principalKind: 'account', accountId: mover!.id,
            accessLevel: 'admin', createdByAccountId: owner!.id } });

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = (id: string) => ({ 'x-test-user-id': id,
                'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) });
            const move = async (method: 'POST' | 'PUT', url: string, payload: object) => {
                const response = await app.inject({ method, url, headers: headers(mover!.id), payload });
                expect(response.statusCode, response.body).toBe(200);
                return response.json<{ accessGained?: { accountId: string; displayName: string | null }[] }>().accessGained;
            };
            const parentUrl = `/v1/artifact-folders/${folder.id}/parent`;
            const placementUrl = `/v1/artifacts/${item.id}/folder`;
            const folderPreview = await move('POST', parentUrl, { parentId: parent.id });
            const itemPreview = await move('POST', placementUrl + '/preview?includeAccessDowngrade=1', { folderId: parent.id });
            const folderResult = await move('PUT', parentUrl, { parentId: parent.id });
            const itemResult = await move('PUT', placementUrl, { folderId: parent.id });
            expect(folderPreview?.map(person => person.accountId)).toEqual(expect.arrayContaining([owner!.id, visible!.id]));
            expect(itemPreview).toEqual([{ accountId: visible!.id, displayName: null }]);
            expect(folderPreview?.map(person => person.accountId)).not.toContain(hidden!.id);
            expect({ folder: folderResult, item: itemResult }).toEqual({ folder: folderPreview, item: itemPreview });

            const delivered = await app.inject({ method: 'GET', url: `/v1/artifacts/${item.id}`, headers: headers(hidden!.id) });
            expect(delivered.statusCode, delivered.body).toBe(200);
        });
    });

    it('queries bound API keys only when a folder first permits foreign profile writes', async () => {
        const [owner, editor, reader] = await Promise.all(Array.from({ length: 3 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const team = await db.team.create({ data: { name: 'Profile collaborators' } });
        await db.teamMembership.createMany({ data: [owner, editor, reader].map(account => ({
            accountId: account.id, teamId: team.id, role: account.id === owner.id ? 'owner' : 'member',
        })) });
        const kind = APPROVAL_PROFILE_ARTIFACT_KIND_V1;
        const plain = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const profile = await db.artifact.create({ data: {
            id: randomUUID(), accountId: owner.id, kind: deriveArtifactStoredKindV1({ kind }),
            header: plain({ kind, title: 'Release approval' }), body: plain({ body: 'Profile contents' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1,
        } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const request = (method: 'POST' | 'PUT', url: string, payload: object) =>
                app.inject({ method, url, headers: { 'x-test-user-id': owner.id,
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) }, payload });
            const folder = await request('POST', '/v1/artifact-folders', { name: 'Profiles' });
            expect(folder.statusCode, folder.body).toBe(200);
            const { id: folderId } = folder.json<{ id: string }>();
            expect((await request('PUT', `/v1/artifacts/${profile.id}/folder`, { folderId })).statusCode).toBe(200);
            const changeGrant = async (accountId: string, accessLevel: 'view' | 'edit') => {
                let withdrawals = 0;
                const stop = observePrismaRequests(db, { before({ model, action }) {
                    if (model === 'AccountApiToken' && action === 'findMany') withdrawals++;
                } });
                const result = await request('PUT', `/v1/artifact-folders/${folderId}/access/grants`, {
                    principal: { kind: 'account', accountId }, accessLevel,
                }).finally(stop);
                expect(result.statusCode, result.body).toBe(200);
                return withdrawals;
            };
            expect(await changeGrant(editor.id, 'edit')).toBe(1);
            expect(await changeGrant(reader.id, 'view')).toBe(0);
        });
    });

    it('addresses the widget owner only when the inherited roster level changes', async () => {
        const [owner, editor, otherEditor, admin] = await Promise.all(Array.from({ length: 4 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const team = await db.team.create({ data: { name: 'Widget collaborators' } });
        await db.teamMembership.createMany({ data: [
            { accountId: owner.id, teamId: team.id, role: 'owner' },
            { accountId: editor.id, teamId: team.id, role: 'member' },
            { accountId: otherEditor.id, teamId: team.id, role: 'member' },
            { accountId: admin.id, teamId: team.id, role: 'member' },
        ] });
        const plain = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const widgetHeader = { kind: WIDGET_DEFINITION_ARTIFACT_KIND_V1, v: 1, title: 'Folder widget' };
        const widget = await db.artifact.create({ data: {
            id: randomUUID(), accountId: owner.id, kind: deriveArtifactStoredKindV1(widgetHeader),
            header: plain(widgetHeader),
            body: plain({ body: 'Widget contents' }), writtenByOthers: false,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1,
        } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const request = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, actor = owner) =>
                app.inject({ method, url, headers: { 'x-test-user-id': actor.id,
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
                    ...(payload === undefined ? {} : { payload }) });
            const folderResponse = await request('POST', '/v1/artifact-folders', { name: 'Widgets' });
            expect(folderResponse.statusCode, folderResponse.body).toBe(200);
            const folderId = folderResponse.json<{ id: string }>().id;
            expect((await request('PUT', `/v1/artifacts/${widget.id}/folder`, { folderId })).statusCode).toBe(200);
            const changeGrant = (accessLevel: 'edit' | 'view', accountId = editor.id) => request('PUT', `/v1/artifact-folders/${folderId}/access/grants`, {
                principal: { kind: 'account', accountId }, accessLevel,
            });
            const roster = async () => {
                const response = await request('GET', `/v1/artifacts/${widget.id}/access/grants`);
                expect(response.statusCode, response.body).toBe(200);
                return ArtifactAccessGrantsListResponseV1Schema.parse(response.json());
            };
            const widgetAudience = () => readArtifactAudienceFactsV1({
                current: { artifactId: widget.id, header: widgetHeader, ownerAccountId: owner.id, access: 'owner', publicAudience: 'none' },
                readGrants: roster,
            });
            const readWidget = async (actor = owner) => {
                const response = await request('POST', '/v1/artifacts/read', { artifactIds: [widget.id] }, actor);
                expect(response.statusCode, response.body).toBe(200);
                return response.json().items[0];
            };
            const cursor = async (accountId: string) => (await db.accountChange.findUnique({
                where: { accountId_kind_entityId: { accountId, kind: 'artifact', entityId: widget.id } },
                select: { cursor: true },
            }))?.cursor ?? 0n;

            const granted = await changeGrant('edit');
            expect(granted.statusCode, granted.body).toBe(200);
            await expect(widgetAudience()).resolves.toEqual({ shared: true, othersCanWrite: true });
            await expect.soft(readWidget()).resolves.toMatchObject({ ok: true, audience: { shared: true, othersCanWrite: true } });
            const ownerBefore = await cursor(owner.id);
            const editorBefore = await cursor(editor.id);

            const downgraded = await changeGrant('view');
            expect(downgraded.statusCode, downgraded.body).toBe(200);
            await expect(widgetAudience()).resolves.toEqual({ shared: true, othersCanWrite: false });
            await expect.soft(readWidget()).resolves.toMatchObject({ ok: true, audience: { shared: true, othersCanWrite: false } });
            await expect.soft(readWidget(editor)).resolves.toMatchObject({ ok: true, artifact: { access: 'view' },
                audience: { shared: true, othersCanWrite: true } });
            expect(await cursor(editor.id)).toBeGreaterThan(editorBefore);
            const ownerAfter = await cursor(owner.id);
            expect.soft(ownerAfter, 'the owner needs an addressed wake for the changed inherited roster').toBeGreaterThan(ownerBefore);

            expect((await changeGrant('view')).statusCode).toBe(200);
            expect(await cursor(owner.id)).toBe(ownerAfter);

            expect((await changeGrant('edit')).statusCode).toBe(200);
            expect((await changeGrant('edit', otherEditor.id)).statusCode).toBe(200);
            const ownerWithTwoEditors = await cursor(owner.id);
            const editorWithTwoEditors = await cursor(editor.id);
            expect((await changeGrant('view')).statusCode).toBe(200);
            expect((await roster()).inheritedAudienceAccess).toBe('edit');
            expect(await cursor(editor.id)).toBeGreaterThan(editorWithTwoEditors);
            expect(await cursor(owner.id)).toBe(ownerWithTwoEditors);

            const peerWrite = await updateArtifact({ actorUserId: otherEditor.id, artifactId: widget.id,
                body: { bytes: plain({ body: 'Collaborator contents' }), expectedVersion: 1 } });
            expect(peerWrite).toMatchObject({ ok: true, didWrite: true });
            expect((await changeGrant('view', otherEditor.id)).statusCode).toBe(200);
            await expect(widgetAudience()).resolves.toEqual({ shared: true, othersCanWrite: true });
            await expect.soft(readWidget()).resolves.toMatchObject({ ok: true, audience: { shared: true, othersCanWrite: true } });

            expect((await request('PUT', `/v1/artifacts/${widget.id}/folder`, { folderId: null })).statusCode).toBe(200);
            const directAdmin = await request('PUT', `/v1/artifacts/${widget.id}/access/grants`, {
                artifactId: widget.id, principal: { kind: 'account', accountId: admin.id }, accessLevel: 'admin',
            });
            expect(directAdmin.statusCode, directAdmin.body).toBe(200);
            const adminFolder = await request('POST', '/v1/artifact-folders', { name: 'Admin widgets' }, admin);
            expect(adminFolder.statusCode, adminFolder.body).toBe(200);
            expect((await roster()).inheritedAudienceAccess ?? null).toBeNull();
            const ownerBeforeAdminMove = await cursor(owner.id);
            const adminBeforeMove = await cursor(admin.id);
            const moved = await request('PUT', `/v1/artifacts/${widget.id}/folder`, {
                folderId: adminFolder.json<{ id: string }>().id,
            }, admin);
            expect(moved.statusCode, moved.body).toBe(200);
            expect((await roster()).inheritedAudienceAccess).toBe('edit');
            expect(await cursor(admin.id)).toBe(adminBeforeMove);
            expect.soft(await cursor(owner.id), 'the Artifact owner receives the wake for another Account’s move')
                .toBeGreaterThan(ownerBeforeAdminMove);
        });
    });

    it('lists Project shared folder summaries from the admitted item and audience projections', async () => {
        const [owner, outsider] = await Promise.all(['plain', 'plain'].map(() => db.account.create({ data: { encryptionMode: 'plain' } })));
        const team = await db.team.create({ data: { name: 'Design readers' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const projectKey = randomUUID();
        const root = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Design', projectKey } });
        const child = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Campaign', parentId: root.id } });
        const other = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Outside Project' } });
        await db.artifactSharedFolderGrant.create({ data: {
            folderId: root.id, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        const plain = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const place = (folderId: string, deletedAt?: Date) => db.artifact.create({ data: {
            id: randomUUID(), accountId: owner.id, sharedFolderId: folderId, kind: deriveArtifactStoredKindV1({ kind: 'markdown' }),
            header: plain({ title: 'Folder document', kind: 'markdown' }), body: plain({ body: 'Document' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1, deletedAt,
        } });
        await Promise.all([place(child.id), place(child.id, new Date()), place(other.id)]);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const list = (accountId: string, includeSummary: boolean) => app.inject({
                method: 'GET', url: `/v1/artifact-folders?projectKey=${projectKey}${includeSummary ? '&includeSummary=1' : ''}`,
                headers: { 'x-test-user-id': accountId },
            });
            const result = await list(owner.id, true);
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ folders: [
                { id: child.id, summary: { itemCount: 1, audience: [{ principal: { kind: 'team', teamId: team.id }, display: { name: team.name } }] } },
                { id: root.id, summary: { itemCount: 0, audience: [{ principal: { kind: 'team', teamId: team.id }, display: { name: team.name } }] } },
            ] });
            const legacy = await list(owner.id, false);
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect(legacy.json().folders[0]).not.toHaveProperty('summary');
            const refused = await list(outsider.id, true);
            expect(refused.statusCode, refused.body).toBe(200);
            expect(refused.json()).toEqual({ folders: [] });
        });
    });

    it('seals only changed item and recipient pairs and reuses the ordinary later-member repair census', async () => {
        const ownerContent = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(ownerContent.publicKey) } });
        const currentAccount = async () => {
            const { accountId, currentRecipient, retiredContent } = await createRotatedE2eeAccount();
            return { id: accountId, currentRecipient, retiredContent };
        };
        const homeId = await getOrCreateServerIdentityId();
        const existing = await currentAccount();
        const reader = await currentAccount();
        const later = await currentAccount();
        const team = await db.team.create({ data: { name: 'Encrypted folder audience' } });
        await db.teamMembership.createMany({ data: [owner, existing, reader].map(actor => ({
            teamId: team.id, accountId: actor.id, role: actor === owner ? 'owner' : 'member',
        })) });
        const dataKey = tweetnacl.randomBytes(32);
        const kind = deriveArtifactStoredKindV1({ kind: 'markdown' });
        const create = () => db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            kind, header: new TextEncoder().encode('opaque header'), body: new TextEncoder().encode('opaque body'),
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: ownerContent.publicKey, randomBytes: tweetnacl.randomBytes }),
            headerVersion: 1, bodyVersion: 1,
        } });
        const [item, outside] = await Promise.all([create(), create()]);
        await db.artifactGrant.createMany({ data: [item, outside].map(artifact => ({ artifactId: artifact.id,
            principalKind: 'account', accountId: existing.id, accessLevel: 'view', createdByAccountId: owner.id,
        })) });

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const request = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, actorAccountId = owner.id) =>
                app.inject({ method, url, headers: { 'x-test-user-id': actorAccountId,
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
                    ...(payload === undefined ? {} : { payload }) });
            const folder = await request('POST', '/v1/artifact-folders', { name: 'Encrypted documents' });
            expect(folder.statusCode, folder.body).toBe(200);
            const { id } = folder.json<{ id: string }>();
            const placement = await request('PUT', `/v1/artifacts/${item.id}/folder`, { folderId: id });
            expect(placement.statusCode, placement.body).toBe(200);
            const grant = await request('PUT', `/v1/artifact-folders/${id}/access/grants`, {
                accessLevel: 'view', principal: { kind: 'team', teamId: team.id },
            });
            expect(grant.statusCode, grant.body).toBe(200);
            const { prepare } = grant.json<{ prepare: ArtifactSharedFolderKeyPreparationV1[] }>();
            expect(prepare).toEqual([{ artifactId: item.id, recipientAccountIds: [reader.id] }]);
            const unopened = await request('GET', `/v1/artifacts/${item.id}`, undefined, reader.id);
            expect(unopened.statusCode, unopened.body).toBe(409);
            const response = await request('GET', `/v1/artifacts/${item.id}/access/recipients`);
            expect(response.statusCode, response.body).toBe(200);
            const census = response.json<ArtifactAccessRecipientCensusResponseV1>();
            const completed = await runArtifactRecipientKeyPreparationV1({ ...prepare[0]!, dataKey, homeId,
                openedDataEncryptionKey: census.callerDataEncryptionKey, randomBytes: tweetnacl.randomBytes, actor: { accountId: owner.id },
                readAdmission: () => ({ admits: () => true, contentPurpose: 'artifact', privateDetails: true }), readCensus: async () => census,
                commit: async input => {
                    const commit = await request('POST', `/v1/artifacts/${item.id}/access/key-envelopes`, input);
                    expect(commit.statusCode, commit.body).toBe(200);
                    return commit.json<ArtifactRecipientKeyEnvelopeCommitResponseV1>();
                },
            });
            expect(completed.appliedRecipientAccountIds).toEqual([reader.id]);
            const read = await request('GET', `/v1/artifacts/${item.id}`, undefined, reader.id);
            expect(read.statusCode, read.body).toBe(200);
            const envelope = privacyKit.decodeBase64(read.json<{ dataEncryptionKey: string }>().dataEncryptionKey);
            expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipient: reader.currentRecipient, purpose: 'artifact',
                kem: await loadXWingDraft11() })).toEqual(dataKey);
            expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: reader.retiredContent.secretKey })).toBeNull();

            // A comment's key travels with the item's key: to the item's owner and to whoever has a copy of the item's key.
            const authentication = createPresentUserSessionAccessAuthentication();
            const authorKey = await sealEnrolledRecipientKey(reader.id, tweetnacl.randomBytes(32), 'discussion');
            const artifactWrappedKey = privacyKit.encodeBase64(tweetnacl.randomBytes(120));
            const doc = { ref: { kind: 'doc' as const, serverId: homeId, artifactId: item.id }, revision: { headerVersion: 1, bodyVersion: 1 } };
            const evidence = (letter: string) => ({ kind: 'e2eeTag' as const, tag: letter.repeat(43) });
            const comment = await createDiscussion({ actorAccountId: reader.id, authentication, request: {
                creationLocalId: randomUUID(), anchor: { kind: 'doc', doc }, titleContent: { t: 'encrypted', c: 'opaque-title' }, creationEqualityEvidenceV1: evidence('A'),
                dataEncryptionKey: authorKey.encryptedDataKey, expectedOwnerContentPublicKeyFingerprint: authorKey.recipientContentPublicKeyFingerprint, artifactWrappedKey,
                firstMessage: { localId: randomUUID(), content: { t: 'encrypted', c: 'opaque-comment' }, requestEqualityEvidenceV1: evidence('B'),
                    mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc } },
            } });
            if (!comment.ok) throw new Error(comment.error);
            const listedKeys = async (actorAccountId: string) => {
                const page = await listDiscussions({ actorAccountId, authentication, anchorDocArtifactId: item.id });
                if (!page.ok) throw new Error(page.error);
                return page.value.discussions.map(({ keyReadiness, dataEncryptionKey, artifactKey }) => ({ keyReadiness, dataEncryptionKey, artifactKey }));
            };
            expect(await listedKeys(reader.id)).toEqual([{ keyReadiness: true, dataEncryptionKey: authorKey.encryptedDataKey, artifactKey: undefined }]);
            expect(await listedKeys(owner.id)).toEqual([{ keyReadiness: true, dataEncryptionKey: null,
                artifactKey: { wrappedDiscussionKey: artifactWrappedKey, encryptedArtifactKey: privacyKit.encodeBase64(new Uint8Array(item.dataEncryptionKey)) } }]);
            expect(await listedKeys(existing.id)).toEqual([{ keyReadiness: false, dataEncryptionKey: null, artifactKey: undefined }]);

            await db.teamMembership.create({ data: { teamId: team.id, accountId: later.id, role: 'member' } });
            const owed = await request('GET', '/v1/artifacts/access/recipients/owed');
            expect(owed.statusCode, owed.body).toBe(200);
            expect(owed.json<{ items: ArtifactAccessRecipientCensusResponseV1[] }>().items
                .find(entry => entry.artifactId === item.id)?.recipients.map(entry => entry.recipientAccountId).sort())
                .toEqual([existing.id, later.id].sort());

            // A legacy opaque writer invalidates the previously classified header kind.
            const readerCursor = async () => (await db.accountChange.findUnique({
                where: { accountId_kind_entityId: { accountId: reader.id, kind: 'artifact', entityId: item.id } },
                select: { cursor: true },
            }))?.cursor ?? 0;
            const beforeLegacy = await readerCursor();
            expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: owner.id, artifactId: item.id,
                header: { bytes: new TextEncoder().encode('opaque legacy edit'), expectedVersion: 1 },
            }))).toMatchObject({ ok: true });
            expect(await db.artifact.findUnique({ where: { id: item.id }, select: { kind: true, sharedFolderId: true } }))
                .toEqual({ kind: null, sharedFolderId: id });
            expect((await request('GET', `/v1/artifacts/${item.id}`, undefined, reader.id)).statusCode).toBe(404);
            expect((await request('GET', `/v1/artifacts/${item.id}`)).statusCode).toBe(200);
            expect((await request('GET', `/v1/artifacts/${item.id}`, undefined, existing.id)).statusCode).toBe(409);
            expect((await request('GET', '/v1/artifacts?audience=received&unclassified=coarse', undefined, reader.id)).json())
                .toMatchObject({ items: [], coverage: { unclassifiedCount: 0 } });
            const unclassifiedFolder = `/v1/artifacts?sharedFolderId=${id}&unclassified=coarse`;
            expect((await request('GET', unclassifiedFolder, undefined, reader.id)).json())
                .toMatchObject({ sharedFolderId: id, items: [], coverage: { unclassifiedCount: 0 } });
            expect((await request('GET', unclassifiedFolder, undefined, existing.id)).json())
                .toMatchObject({ sharedFolderId: id, items: [{ id: item.id, access: 'view',
                    availability: { kind: 'locked', reason: 'encryption_material_unavailable' } }], coverage: { unclassifiedCount: 1 } });
            const afterLegacy = await readerCursor();
            expect(afterLegacy).toBeGreaterThan(beforeLegacy);
            expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: owner.id, artifactId: item.id,
                kind, expectedHeaderVersion: 2,
            }))).toMatchObject({ ok: true });
            expect((await request('GET', `/v1/artifacts/${item.id}`, undefined, reader.id)).statusCode).toBe(200);
            expect(await readerCursor()).toBeGreaterThan(afterLegacy);

            const unplaced = await request('PUT', `/v1/artifacts/${item.id}/folder`, { folderId: null });
            expect(unplaced.statusCode, unplaced.body).toBe(200);
            expect((await request('GET', `/v1/artifacts/${item.id}`, undefined, reader.id)).statusCode).toBe(404);
            expect(await db.artifactKeyEnvelope.count({ where: { artifactId: outside.id } })).toBe(0);
        });
    });
});
