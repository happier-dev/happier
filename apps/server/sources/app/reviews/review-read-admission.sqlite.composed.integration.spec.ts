import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsReviewHumanV1';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { bindHomeDomainActionHttpRequestV1, type HomeDomainActionIdV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { computeReviewContentArtifactTagV1, REVIEW_GET_FINDINGS_HTTP_PROJECTION_V1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import * as privacyKit from 'privacy-kit';

import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { MCP_OAUTH_DEFAULT_SCOPE } from '@/app/api/routes/mcp/registerRemoteMcpOAuthRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { auth } from '@/app/auth/auth';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

import { createReviewCommentOperations } from './comments/operations';
import { registerReviewCommentRoutes } from './comments/routes';
import { createSqlReviewCommentStore } from './comments/store';
import { resolveReviewAccessInTx } from './reviewAccess';
import { registerReviewReadRoutes } from './readRoutes';
import { registerReviewHumanRoutes } from './reviewHumanRoutes';

describe('Review Home route admission', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let accountId: string;
    let foreignAccountId: string;
    const ownReviewId = randomUUID();
    const foreignReviewId = randomUUID();
    const viewReviewId = randomUUID();
    const publicBaseUrl = 'https://review-admission.example';

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'review-home-admission-', initAuth: true, initEncrypt: true });
        ({ accountId } = await createRotatedE2eeAccount({ seed: 56 }));
        ({ id: foreignAccountId } = await db.account.create({ data: { encryptionMode: 'plain' } }));
        for (const [artifactId, ownerAccountId] of [
            [ownReviewId, accountId], [foreignReviewId, foreignAccountId], [viewReviewId, foreignAccountId],
        ]) {
            // The producer's retained Artifact and Review metadata. This journey reads metadata, without opening content.
            await db.artifact.create({ data: { id: artifactId, accountId: ownerAccountId,
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
                reviewMetadata: { create: { subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                    currentRoundOrdinal: 1, startedAt: new Date(1), finishedAt: new Date(2) } },
            } });
        }
        app = createAuthenticatedTestApp({ authentication: 'real' });
        registerReviewReadRoutes(app);
        registerReviewCommentRoutes(app);
        registerReviewHumanRoutes(app);
        registerRemoteMcpRoutes(app, { oauth: { resolvePublicBaseUrl: () => publicBaseUrl } });
        await app.ready();
    }, 180_000);

    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    async function issueToken(scopedActions?: ActionId[]) {
        const tokenId = randomUUID();
        const { token } = await auth.createApiToken({
            accountId, tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Reviews metadata'),
            grant: scopedActions ? { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: scopedActions } } : API_TOKEN_FULL_GRANT_V1,
        });
        return { tokenId, headers: { authorization: `Bearer ${token}` } };
    }

    function direct(actionId: HomeDomainActionIdV1, input: unknown, headers: { authorization: string; accept?: string }) {
        const { method, path, body } = bindHomeDomainActionHttpRequestV1(actionId, input);
        return app.inject({ method: method as 'GET' | 'POST', url: path, headers, payload: body });
    }

    function remote(actionId: ActionId, input: unknown, headers: { authorization: string }) {
        return app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp', headers, payload: {
            jsonrpc: '2.0', id: 1, method: 'tools/call',
            params: { name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input } },
        } }));
    }

    async function remoteResult(actionId: ActionId, input: unknown, headers: { authorization: string }) {
        const response = await remote(actionId, input, headers);
        expect(response.statusCode, response.body).toBe(200);
        const frame = readRemoteMcpTestResponse(response) as { result: { content: { text: string }[] } };
        return JSON.parse(frame.result.content[0].text);
    }

    it('serves Review metadata to a PAT, hides a foreign Review, and refuses the revoked token', async () => {
        const { tokenId, headers } = await issueToken();
        const listed = await direct('reviews.list', {}, headers);
        expect(listed.statusCode, listed.body).toBe(200);
        expect(listed.json().items.map((item: { reviewId: string }) => item.reviewId)).toEqual([ownReviewId]);
        const opened = await direct('review.get', { reviewId: ownReviewId }, headers);
        expect(opened.statusCode, opened.body).toBe(200);
        expect(opened.json()).toMatchObject({ review: { reviewId: ownReviewId } });
        expect(opened.json()).not.toHaveProperty('contentArtifact');
        expect(opened.json()).not.toHaveProperty('reviewFindings');
        const history = await direct('review.history.list', { reviewId: ownReviewId, findingIdentity: 'finding' }, headers);
        expect(history.statusCode, history.body).toBe(200);
        expect(history.json()).toEqual({ matches: [] });
        const foreign = await direct('review.get', { reviewId: foreignReviewId }, headers);
        expect(foreign.statusCode, foreign.body).toBe(404);
        expect(foreign.json()).toEqual({ error: 'review_not_found' });
        const revoked = await auth.revokeApiToken({ accountId, tokenId });
        expect(revoked.revoked).toBe(true);
        expect((await direct('review.get', { reviewId: ownReviewId }, headers)).statusCode).toBe(401);
    });

    it('admits requests to Review people routes and keeps verdict submission person-only', async () => {
        const { get, setReviewers, submitVerdict } = REVIEW_HUMAN_ACTION_IDS_V1;
        const { tokenId, headers } = await issueToken();
        const { headers: scoped } = await issueToken([get, setReviewers]);
        const review = { reviewId: ownReviewId };
        const target = { ...review, roundOrdinal: 1 };
        const person = { kind: 'account', accountId } as const;
        const requested = await direct(setReviewers, { ...target, reviewers: [{ principal: person, required: true }] }, headers);
        expect(requested.statusCode, requested.body).toBe(200);
        const facts = await direct(get, review, headers);
        expect(facts.statusCode, facts.body).toBe(200);
        expect(facts.json()).toMatchObject({ reviewId: ownReviewId, requests: [{ principal: person }] });
        await expect(remoteResult(get, review, scoped)).resolves.toMatchObject({ reviewId: ownReviewId, requests: [{ principal: person }] });
        await expect(remoteResult(setReviewers, { ...target, reviewers: [] }, scoped)).resolves.toMatchObject({ reviewId: ownReviewId, requests: [] });
        const cleared = await direct(get, review, headers);
        expect(cleared.statusCode, cleared.body).toBe(200);
        expect(cleared.json()).toMatchObject({ reviewId: ownReviewId, requests: [] });
        await expect(remoteResult(get, { reviewId: foreignReviewId }, scoped)).resolves.toMatchObject({ errorCode: 'review_not_found' });

        const verdict = await direct(submitVerdict, { ...target, verdict: 'approve' }, headers);
        expect(verdict.statusCode, verdict.body).toBe(403);
        expect(verdict.json()).toEqual({ error: 'present_user_required' });

        const peopleRoutes = [[get, review], [setReviewers, { ...target, reviewers: [] }]] as const;
        for (const [actionId, input] of peopleRoutes) {
            const refused = await direct(actionId, input, scoped);
            expect(refused.statusCode, actionId).toBe(403);
            expect(refused.json()).toEqual({ error: 'present_user_required' });
        }
        expect(await auth.revokeApiToken({ accountId, tokenId })).toMatchObject({ revoked: true });
        for (const [actionId, input] of peopleRoutes) {
            const refused = await direct(actionId, input, headers);
            expect(refused.statusCode, actionId).toBe(401);
            expect(refused.json()).toEqual({ error: 'invalid_token' });
        }
    });

    it('serves the same Review metadata to an admitted remote MCP requester and preserves typed refusals', async () => {
        const { tokenId, headers } = await issueToken(['reviews.list', 'review.get', 'review.history.list']);
        await expect(remoteResult('reviews.list', {}, headers)).resolves.toMatchObject({ items: [{ reviewId: ownReviewId }] });
        const opened = await remoteResult('review.get', { reviewId: ownReviewId }, headers);
        expect(opened).toMatchObject({ review: { reviewId: ownReviewId } });
        expect(opened).not.toHaveProperty('reviewFindings');
        await expect(remoteResult('review.history.list', { reviewId: ownReviewId, findingIdentity: 'finding' }, headers))
            .resolves.toEqual({ matches: [] });
        await expect(remoteResult('review.get', { reviewId: foreignReviewId }, headers))
            .resolves.toMatchObject({ errorCode: 'review_not_found' });
        const { headers: listOnly } = await issueToken(['reviews.list']);
        await expect(remoteResult('review.get', { reviewId: ownReviewId }, listOnly))
            .resolves.toMatchObject({ errorCode: 'credential_scope_denied' });
        const rawScoped = await direct('review.get', { reviewId: ownReviewId }, headers);
        expect(rawScoped.statusCode, rawScoped.body).toBe(403);
        const revoked = await auth.revokeApiToken({ accountId, tokenId });
        expect(revoked.revoked).toBe(true);
        expect((await remote('review.get', { reviewId: ownReviewId }, headers)).statusCode).toBe(401);
    });

    it('gives a list-only token the rows and keeps what review.get would refuse it', async () => {
        const owner = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        const reviewId = randomUUID();
        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        await db.artifact.create({ data: { id: reviewId, accountId: owner, header: bytes({ title: 'Review' }), body: bytes({ body: 'content' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            reviewMetadata: { create: { subjectKind: 'repository', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 1, startedAt: new Date(1), finishedAt: new Date(2) } } } });
        const scoped = async (ids: ActionId[]) => {
            const { token } = await auth.createApiToken({ accountId: owner, tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(owner, 'Reviews list'),
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } } });
            return { authorization: `Bearer ${token}` };
        };
        const input = { reviewIds: [reviewId], includeRoundEvidence: [{ reviewId, roundOrdinal: 1 }] };
        const listOnly = await remoteResult('reviews.list', input, await scoped(['reviews.list']));
        expect(listOnly.items).toEqual([expect.objectContaining({ reviewId })]);
        expect(listOnly.items[0].roundEvidence?.contentArtifact ?? null).toBeNull();
        const both = await remoteResult('reviews.list', input, await scoped(['reviews.list', 'review.get']));
        expect(both.items[0].roundEvidence.contentArtifact).toMatchObject({ id: reviewId });
    });

    it('serves only findings to an admitted plain Review reader and distinguishes an empty Review', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const [reviewId, emptyReviewId] = [randomUUID(), randomUUID()];
        const createReview = (id: string) => db.artifact.create({ data: { id, accountId: owner.id,
            kind: deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 }),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Review' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1, rounds: [] })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            reviewMetadata: { create: { subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 1, startedAt: new Date(1), finishedAt: new Date(2) } },
        } });
        await createReview(reviewId);
        await createReview(emptyReviewId);
        const reviewAccess = await resolveReviewAccessInTx(db, { actorAccountId: owner.id, reviewId });
        if (!reviewAccess) throw new Error('Review is unavailable to its owner');
        const operations = createReviewCommentOperations(createSqlReviewCommentStore(), {
            now: Date.now, createId: prefix => `${prefix}-${randomUUID()}`,
        });
        const principal = { accountId: owner.id, reviewAccess, actor: { kind: 'user', userId: owner.id } } as const;
        const finding = { id: 'finding-1', title: 'Review finding', severity: 'medium', category: 'correctness',
            summary: 'The result uses the wrong value.' } as const;
        const scope = { reviewId, anchor: { kind: 'file', filePath: 'result.ts' },
            snapshot: { kind: 'none', capturedAt: 1 }, authorIntent: 'open' } as const;
        const { comment } = await operations.create({ ...principal, input: { ...scope, finding,
            findingId: finding.id, findingIdentity: 'a'.repeat(64), findingSeverity: finding.severity,
            body: 'Private finding discussion', clientMutationId: randomUUID() } });
        await operations.create({ ...principal, input: { ...scope,
            body: 'Private standalone comment', clientMutationId: randomUUID() } });
        await operations.reply({ ...principal, input: { reviewId, parentCommentId: comment.id,
            expectedParentServerRevision: comment.serverRevision, body: 'Private reply', clientMutationId: randomUUID() } });
        const tokenId = randomUUID();
        const { token } = await auth.createApiToken({
            accountId: owner.id, tokenId,
            label: await preparePlainAccountApiTokenLabel(owner.id, 'Review getter'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['review.get'] } },
        });
        const headers = { authorization: `Bearer ${token}` };
        const opened = await remoteResult('review.get', { reviewId }, headers);
        expect(opened).toMatchObject({ review: { reviewId }, reviewFindings: [finding] });
        expect(JSON.stringify(opened)).not.toContain('Private ');
        const comments = await app.inject({ method: 'GET', url: `/v1/reviews/comments/${comment.id}`, headers });
        expect(comments.statusCode, comments.body).toBe(403);
        await expect(remoteResult('review.get', { reviewId: foreignReviewId }, headers))
            .resolves.toMatchObject({ errorCode: 'review_not_found' });
        await expect(remoteResult('review.get', { reviewId: emptyReviewId }, headers))
            .resolves.toMatchObject({ review: { reviewId: emptyReviewId }, reviewFindings: [] });

        const signIn = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const directHeaders = { authorization: `Bearer ${signIn}` };
        const contentRequest = { reviewId, includeContentArtifact: true };
        const legacy = await direct('review.get', contentRequest, directHeaders);
        expect(legacy.statusCode, legacy.body).toBe(200);
        expect(legacy.json()).not.toHaveProperty('reviewFindings');
        const tag = computeReviewContentArtifactTagV1(legacy.json().contentArtifact);
        const nextFinding = { ...finding, id: 'finding-2' };
        await operations.create({ ...principal, input: { ...scope, finding: nextFinding, body: 'Private second finding discussion',
            clientMutationId: randomUUID() } });
        const projected = await direct('review.get', { ...contentRequest, knownContentArtifactTag: tag },
            { ...directHeaders, accept: REVIEW_GET_FINDINGS_HTTP_PROJECTION_V1 });
        expect(projected.statusCode, projected.body).toBe(200);
        expect(projected.json()).toMatchObject({
            contentArtifactUnchanged: true,
            reviewFindings: expect.arrayContaining([finding, nextFinding]),
        });
        expect(projected.json().reviewFindings).toHaveLength(2);
    });

    it('requires edit access for a PAT reviewer write and hides a foreign Review', async () => {
        await makeShareEligibleForTest(foreignAccountId, accountId);
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, {
            actorAccountId: foreignAccountId, artifactId: viewReviewId,
            principal: { kind: 'account', accountId }, accessLevel: 'view',
        }))).toMatchObject({ ok: true });
        const { headers } = await issueToken();
        const { get, setReviewers } = REVIEW_HUMAN_ACTION_IDS_V1;
        const visible = await direct(get, { reviewId: viewReviewId }, headers);
        expect(visible.statusCode, visible.body).toBe(200);
        expect(visible.json()).toMatchObject({ reviewId: viewReviewId, requests: [] });
        const input = { roundOrdinal: 1, reviewers: [{ principal: { kind: 'account', accountId }, required: true }] };

        const viewOnly = await direct(setReviewers, { ...input, reviewId: viewReviewId }, headers);
        expect(viewOnly.statusCode, viewOnly.body).toBe(403);
        expect(viewOnly.json()).toEqual({ error: 'review_access_forbidden' });
        const foreign = await direct(setReviewers, { ...input, reviewId: foreignReviewId }, headers);
        expect(foreign.statusCode, foreign.body).toBe(404);
        expect(foreign.json()).toEqual({ error: 'review_not_found' });

        const reopened = await direct(get, { reviewId: viewReviewId }, headers);
        expect(reopened.statusCode, reopened.body).toBe(200);
        expect(reopened.json()).toMatchObject({ reviewId: viewReviewId, requests: [] });
    });

    it('previews the Team audience over MCP only with both the Action grant and Source access', async () => {
        const team = await db.team.create({ data: { name: 'Review audience', reviewCreationPolicy: 'team_required' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'owner' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
            serverId: 'home', requestKey: randomUUID(), name: 'Review source',
            owner: { kind: 'team', teamId: team.id }, audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const action = REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1;
        const { headers } = await issueToken([action]);
        const { headers: listOnly } = await issueToken(['reviews.list']);
        const { headers: fullToken } = await issueToken();
        const namedGrant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [action] } };
        const assistantTokenId = randomUUID();
        const assistant = await auth.createApiToken({
            accountId, tokenId: assistantTokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, assistantTokenId, 'Review assistant'),
            grant: { ...namedGrant, oauth: { resource: `${publicBaseUrl}/mcp`, scope: MCP_OAUTH_DEFAULT_SCOPE } },
        });
        const outsider = await auth.createApiToken({
            accountId: foreignAccountId, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(foreignAccountId, 'Review outsider'),
            grant: namedGrant,
        });
        const input = { projectSourceId: source.source.id };
        const preview = { teams: [{ teamId: team.id, name: team.name, accessLevel: 'edit', requiredByTeamPolicy: true }] };
        await expect(remoteResult(action, input, headers)).resolves.toEqual(preview);
        await expect(remoteResult(action, input, fullToken)).resolves.toEqual(preview);
        await expect(remoteResult(action, input, { authorization: `Bearer ${assistant.token}` })).resolves.toEqual(preview);
        await expect(remoteResult(action, input, { authorization: `Bearer ${outsider.token}` }))
            .resolves.toMatchObject({ errorCode: 'source_unavailable' });
        const http = await direct(action, input, fullToken);
        expect(http.statusCode, http.body).toBe(200);
        expect(http.json()).toEqual(preview);
        await expect(remoteResult(action, input, listOnly)).resolves.toMatchObject({ errorCode: 'credential_scope_denied' });
        await expect(remoteResult(action, { projectSourceId: randomUUID() }, headers))
            .resolves.toMatchObject({ errorCode: 'source_unavailable' });
    });
});
