import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { REVIEW_GET_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ScmComparisonCaptureInputSchema, ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { REVIEW_HUMAN_ACTION_IDS_V1, isReviewHumanActionIdV1 } from '@happier-dev/protocol/actions/actionIdsReviewHumanV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createReviewHumanActionExecutorV1 } from '@happier-dev/protocol/reviews/reviewHumanTransportV1';
import { createActionToolExecutorBridge } from '../../../../cli/src/agent/tools/happierTools/createActionToolExecutorBridge';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, buildAccountStoredContentCompatibilitySocketAuthV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createFakeSocket } from '@/app/api/testkit/socketHarness';
import { evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { eventRouter } from '@/app/events/eventRouter';
import type { ClientConnection } from '@/app/events/eventPayloadTypes';
import { registerApiRoutes } from '@/app/api/api';
import { resolveApiRateLimitPluginOptions } from '@/app/api/utils/apiRateLimitPolicy';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { executeAdmittedHomeDomainAction } from '@/app/api/routes/actions/executeAdmittedHomeDomainAction';
import type { Fastify } from '@/app/api/types';
import { ReviewHumanStateV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { registerReviewHumanRoutes } from './reviewHumanRoutes';
import { registerReviewReadRoutes } from './readRoutes';
import { ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';

function registerHttpRoutes(app: Fastify) {
    app.register(import('@fastify/rate-limit'), resolveApiRateLimitPluginOptions(process.env));
    registerApiRoutes(app);
}
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { writeReviewRoundState } from './reviewRecordService';

describe('Review requested-person HTTP flow', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'review-human-', initAuth: true, initEncrypt: true }); }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('does not request a suspended policy reviewer when starting round one', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reviewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reviewId = randomUUID();
        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id,
            kind: encodeArtifactKindV1({ kind: 'other', kindHint: 'review.v1' }),
            header: bytes({ kind: 'review.v1', v: 1, reviewId, title: 'Suspended policy reviewer' }), body: bytes('{}'),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        } });
        await db.account.update({ where: { id: reviewer.id }, data: { status: 'suspended' } });

        await inTx(tx => writeReviewRoundState(tx, { isCreate: true, reviewId, actorAccountId: owner.id,
            metadata: { projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
                state: 'running', currentRoundOrdinal: 1, startedAt: 1, finishedAt: null },
            requiredReviewerAccountIds: new Set([reviewer.id]),
        }));

        expect(await db.reviewRequestedReviewer.findMany({ where: { reviewId, roundOrdinal: 1 } })).toEqual([]);
    });

    it('returns the opened verdict and retains privacy through the admitted Home Action binding', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reviewId = randomUUID();
        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id,
            kind: encodeArtifactKindV1({ kind: 'other', kindHint: 'review.v1' }),
            header: bytes({ kind: 'review.v1', v: 1, reviewId, title: 'Review' }), body: bytes('{}'),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            reviewMetadata: { create: { subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 1, startedAt: new Date(1), finishedAt: new Date(2) } },
        } });
        await withAuthenticatedTestApp(app => {
            registerReviewHumanRoutes(app);
            app.post('/test/admitted-review', { preHandler: app.authenticate }, async request => {
                const { actionId, input } = request.body as { actionId: typeof REVIEW_HUMAN_ACTION_IDS_V1[keyof typeof REVIEW_HUMAN_ACTION_IDS_V1]; input: unknown };
                return executeAdmittedHomeDomainAction(app, request, actionId, input, {
                    encryptionMode: 'plain', signal: new AbortController().signal,
                });
            });
        }, async app => {
            const headers = async (id: string) => ({ authorization: `Bearer ${await createAccountTokenForTests(id,
                { kind: 'account', authority: 'present_user' })}` });
            const ownerHeaders = await headers(owner.id);
            const reviewers = await app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/reviewers`, headers: ownerHeaders,
                payload: { roundOrdinal: 1, reviewers: [{ principal: { kind: 'account', accountId: owner.id }, required: true }] } });
            expect(reviewers.statusCode, reviewers.body).toBe(200);
            const body = 'Ready to share';
            const submitted = await app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/verdicts`, headers: ownerHeaders,
                payload: { roundOrdinal: 1, verdict: 'approve', content: { t: 'plain', v: { reviewId, roundOrdinal: 1,
                    accountId: owner.id, revision: 1, body } } } });
            expect(submitted.statusCode, submitted.body).toBe(200);
            const payload = { actionId: REVIEW_HUMAN_ACTION_IDS_V1.get, input: { reviewId } };
            const result = await app.inject({ method: 'POST', url: '/test/admitted-review', headers: ownerHeaders, payload });
            expect(result.json()).toMatchObject({ ok: true, result: { verdicts: [{ body, revision: 1 }] } });
            expect(result.json().result.verdicts[0]).not.toHaveProperty('content');
            const refused = await app.inject({ method: 'POST', url: '/test/admitted-review', headers: await headers(outsider.id), payload });
            expect(refused.json()).toMatchObject({ ok: false, errorCode: 'review_not_found' });
        }, { authentication: 'real' });
    });

    it('retains the Review continuation refusal reason through the declared HTTP response schema', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerReviewReadRoutes, async app => {
            const list = (cursor?: string) => app.inject({ method: 'POST',
                url: homeDomainActionPathForMethod('reviews.list', 'POST'),
                headers: { 'x-test-user-id': owner.id }, payload: { limit: 1, ...(cursor ? { cursor } : {}) } });
            const control = await list();
            expect(control.statusCode, control.body).toBe(200);
            expect(ReviewListResponseV1Schema.parse(control.json()).items).toEqual([]);
            const refused = await list(Buffer.from('{').toString('base64url'));
            expect(refused.statusCode, refused.body).toBe(400);
            expect(refused.json()).toEqual({ error: 'review_comment_invalid_filter', message: 'Invalid Review continuation' });
        });
    });

    it('keeps database unavailability distinct from invalid human Review input and recovers', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reviewId = randomUUID();
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
            reviewMetadata: { create: { subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 1, startedAt: new Date(1), finishedAt: new Date(2) } } } });
        await withAuthenticatedTestApp(registerReviewHumanRoutes, async app => {
            const request = () => app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/reviewers`,
                headers: { 'x-test-user-id': owner.id }, payload: { roundOrdinal: 1, reviewers: [] } });
            const control = await request();
            expect(control.statusCode, control.body).toBe(200);
            expect(ReviewHumanStateV1Schema.parse(control.json())).toMatchObject({ reviewId, roundOrdinal: 1 });
            // Fail only database IO; transaction, admission, projection and HTTP error owners remain real.
            for (const failure of [
                new Error('timeout exceeded when trying to connect'),
                Object.assign(new Error('private database connection detail'), { code: 'P1017' }),
            ]) {
                const transaction = db.$transaction;
                db.$transaction = async () => { throw failure; };
                try {
                    const unavailable = await request();
                    expect(unavailable.statusCode, unavailable.body).toBe(503);
                    expect(unavailable.json()).toEqual({ error: 'database_connection_unavailable', statusCode: 503 });
                    expect(unavailable.body).not.toContain(failure.message);
                } finally {
                    db.$transaction = transaction;
                }
                const recovered = await request();
                expect(recovered.statusCode, recovered.body).toBe(200);
                expect(ReviewHumanStateV1Schema.parse(recovered.json())).toEqual(control.json());
            }
        });
    });

    it('keeps sealed Review title and prose out of serialized needs-you facts', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [recipient.id]);
        const reviewId = randomUUID();
        const title = 'private-title-attention-sentinel';
        const prose = 'private-prose-attention-sentinel';
        // Client crypto is outside the server boundary; all SQL, admission and HTTP projection remain real.
        const resourceKey = randomBytes(32);
        const seal = (value: unknown) => {
            const nonce = randomBytes(12);
            const cipher = createCipheriv('aes-256-gcm', resourceKey, nonce);
            const bytes = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
            return Buffer.concat([nonce, cipher.getAuthTag(), bytes]);
        };
        const header = seal({ kind: 'review.v1', reviewId, title });
        const body = seal({ body: prose });
        const sealedProse = seal({ reviewId, roundOrdinal: 1, accountId: owner.id, revision: 1, body: prose }).toString('base64');
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id,
            kind: encodeArtifactKindV1({ kind: 'other', kindHint: 'review.v1' }), header, body, dataEncryptionKey: randomBytes(80),
            reviewMetadata: { create: { subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 1, startedAt: new Date(1), finishedAt: new Date(2) } } } });
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, artifactId: reviewId,
            principal: { kind: 'account', accountId: recipient.id }, accessLevel: 'view' }))).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(registerHttpRoutes, async app => {
            const headers = (accountId: string) => ({ 'x-test-user-id': accountId });
            const requested = await app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/reviewers`, headers: headers(owner.id),
                payload: { roundOrdinal: 1, reviewers: [owner.id, recipient.id].map(accountId => ({
                    principal: { kind: 'account', accountId }, required: true })) } });
            expect(requested.statusCode, requested.body).toBe(200);
            const submitted = await app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/verdicts`, headers: headers(owner.id),
                payload: { roundOrdinal: 1, verdict: 'comment', content: { t: 'encrypted', c: sealedProse } } });
            expect(submitted.statusCode, submitted.body).toBe(200);
            const { resolveReviewAccessInTx } = await import('./reviewAccess');
            const { readAdmittedReviewNeedsYouInTx } = await import('./reviewHumanService');
            const facts = await inTx(async tx => {
                const access = await resolveReviewAccessInTx(tx, { actorAccountId: recipient.id, reviewId });
                if (!access) throw new Error('Expected the recipient View grant');
                return readAdmittedReviewNeedsYouInTx(tx, { actorAccountId: recipient.id, reviews: [access] });
            });
            const expected = { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: true,
                requestedVerdict: true, pendingDecisions: false, canSubmitVerdict: true };
            expect([...facts.values()]).toEqual([expected]);
            const response = await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(recipient.id) });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().needsYou).toEqual(expected);
            expect(JSON.stringify(response.json().needsYou)).toBe(JSON.stringify(facts.get(reviewId)));
            // Everybody else reads that a required person still owes an answer, alike on the page and in lists.
            const ownerFacts = () => inTx(async tx => {
                const access = await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId });
                return (await readAdmittedReviewNeedsYouInTx(tx, { actorAccountId: owner.id, reviews: [access!] })).get(reviewId);
            });
            const ownerPage = async () => {
                const page = await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(owner.id) });
                expect(page.statusCode, page.body).toBe(200);
                return ReviewHumanStateV1Schema.parse(page.json());
            };
            const waiting = { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
                pendingDecisions: false, canSubmitVerdict: true, waitingForRequiredPerson: true };
            expect(await ownerFacts()).toEqual(waiting);
            const open = await ownerPage();
            expect(open.needsYou).toEqual(waiting);
            expect(open.requests.filter(request => request.awaitingRequiredResponse)
                .map(request => request.principal)).toEqual([{ kind: 'account', accountId: recipient.id }]);
            const answered = await app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/verdicts`, headers: headers(recipient.id),
                payload: { roundOrdinal: 1, verdict: 'request_changes' } });
            expect(answered.statusCode, answered.body).toBe(200);
            const reopened = await ownerPage();
            expect(reopened.needsYou).not.toHaveProperty('waitingForRequiredPerson');
            expect(reopened.requests.filter(request => request.awaitingRequiredResponse)).toEqual([]);
            expect(reopened.verdicts).toContainEqual(expect.objectContaining({ accountId: recipient.id, verdict: 'request_changes' }));
            for (const content of [title, prose, header.toString('base64'), body.toString('base64')]) {
                expect(response.body).not.toContain(content);
            }
            // Authorized Review detail carries its sealed verdict; attention facts never do.
            expect(response.json().verdicts).toEqual([expect.objectContaining({ content: { t: 'encrypted', c: sealedProse } })]);
            expect(JSON.stringify([...facts.values()])).not.toContain(sealedProse);
        });
    });

    it('publishes changed verdicts to the person, skips exact replays, and refuses agent-origin verdicts', async () => {
        const person = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherPerson = await db.account.create({ data: { encryptionMode: 'plain' } });
        const review = await db.artifact.create({ data: { id: randomUUID(), accountId: person.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
            reviewMetadata: { create: { subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 2, startedAt: new Date(1), finishedAt: new Date(2) } } } });
        const personToken = await createAccountTokenForTests(person.id, { kind: 'account', authority: 'present_user' });
        const terminalToken = await createAccountTokenForTests(person.id, { kind: 'terminal', authority: 'account_automation' });
        await withAuthenticatedTestApp(registerHttpRoutes, async app => {
            // Only the network boundary is fake: HTTP auth, transactions and the event router stay real.
            const socket = Object.assign(createFakeSocket({ id: randomUUID() }), { data: {} });
            writeAccountStoredContentCompatibilityForSocket(socket,
                evaluateAccountStoredContentSocketCompatibility(buildAccountStoredContentCompatibilitySocketAuthV1(
                    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)));
            const connection: ClientConnection = { connectionType: 'user-scoped', userId: person.id,
                socket: socket as unknown as ClientConnection['socket'] };
            const publications = () => socket.emit.mock.calls.filter(([event]) => event === 'update')
                .map(([, payload]) => UpdateContainerSchema.parse(payload).body);
            const reviewChange = { t: 'account-change', changeKinds: ['artifact'], entityIds: [review.id],
                artifactKinds: [encodeArtifactKindV1({ kind: 'other', kindHint: 'review.v1' })] };
            const post = (token: string, tail: string, payload: Record<string, unknown>, extra: Record<string, string> = {}) => app.inject({ method: 'POST',
                url: `/v1/reviews/${review.id}/${tail}`, headers: { authorization: `Bearer ${token}`, ...extra }, payload });
            eventRouter.addConnection(person.id, connection);
            try {
                expect((await post(personToken, 'reviewers', { roundOrdinal: 2,
                    reviewers: [{ principal: { kind: 'account', accountId: person.id }, required: true }] })).statusCode).toBe(200);
                expect(publications()).toEqual([reviewChange]);
                const spoofed = await post(personToken, 'verdicts', {
                    roundOrdinal: 2, verdict: 'approve', accountId: otherPerson.id,
                });
                expect(spoofed.statusCode).toBe(400);
                expect(spoofed.json()).toEqual({ error: 'review_invalid_request' });
                expect(await db.reviewVerdict.count({ where: { reviewId: review.id } })).toBe(0);
                expect(publications()).toEqual([reviewChange]);
                expect((await post(personToken, 'verdicts', { roundOrdinal: 2, verdict: 'approve' })).statusCode).toBe(200);
                expect(publications()).toEqual([reviewChange, reviewChange]);
                const approved = await db.reviewVerdict.findFirstOrThrow({ where: { reviewId: review.id } });
                expect(approved).toMatchObject({ accountId: person.id, verdict: 'approve', revision: 1 });
                expect(await db.reviewVerdict.count({ where: { reviewId: review.id, accountId: otherPerson.id } })).toBe(0);
                expect((await post(terminalToken, 'verdicts', { roundOrdinal: 2, verdict: 'approve' })).statusCode).toBe(200);
                expect(publications()).toEqual([reviewChange, reviewChange]);
                expect(await db.reviewVerdict.findFirstOrThrow({ where: { reviewId: review.id } })).toEqual(approved);
                expect((await post(personToken, 'verdicts', { roundOrdinal: 2, verdict: 'request_changes' })).statusCode).toBe(200);
                expect(publications()).toEqual([reviewChange, reviewChange, reviewChange]);
                const changed = await db.reviewVerdict.findFirstOrThrow({ where: { reviewId: review.id } });
                expect(changed).toMatchObject({ accountId: person.id, verdict: 'request_changes', revision: 2 });
                expect((await post(personToken, 'verdicts', { roundOrdinal: 2, verdict: 'request_changes' })).statusCode).toBe(200);
                expect(publications()).toEqual([reviewChange, reviewChange, reviewChange]);
                expect(await db.reviewVerdict.findFirstOrThrow({ where: { reviewId: review.id } })).toEqual(changed);
                const denied = await post(terminalToken, 'verdicts', { roundOrdinal: 2, verdict: 'approve', expectedRevision: 2 },
                    { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
                expect(denied.statusCode).toBe(403);
                expect(denied.json()).toMatchObject({ error: 'present_user_required' });
                expect(publications()).toEqual([reviewChange, reviewChange, reviewChange]);
                expect(await db.reviewVerdict.findFirstOrThrow({ where: { reviewId: review.id } })).toEqual(changed);
                // Exercise the real Agent/MCP ingress and core admission. Approval
                // policy and the host's approved-continuation flag cannot turn
                // this person-only Action into an Agent verdict.
                for (const surface of ['agent', 'mcp'] as const) {
                    for (const policy of ['ask', 'waived', 'approved'] as const) {
                        const settings = ActionsSettingsV1Schema.parse({ v: 1,
                            ...(policy === 'waived' ? { approvalWaivedSurfaces: {
                                [REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict]: [surface],
                            } } : {}),
                        });
                        const executor = createActionExecutor({ homeDomainAction: async ({ actionId, input, context }) => {
                            if (!isReviewHumanActionIdV1(actionId)) throw new Error('Unexpected Home family');
                            return createReviewHumanActionExecutorV1({ accountId: person.id,
                                request: async (method, path, body) => {
                                    const response = await app.inject({ method: method as 'GET' | 'POST', url: path,
                                        headers: { authorization: `Bearer ${personToken}`,
                                            ...(context.authority === 'account_automation'
                                                ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) }, payload: body });
                                    if (response.statusCode !== 200) throw Object.assign(new Error('Home refused verdict'),
                                        { code: response.json().error });
                                    return response.json();
                                },
                                resolveResource: async () => { throw new Error('A prose-free verdict needs no Artifact codec'); },
                            })(actionId, input);
                        } });
                        const context = { surface, authority: 'account_automation' as const,
                            actionsSettings: settings, ...(policy === 'approved' ? { bypassApprovals: true } : {}) };
                        const bridge = createActionToolExecutorBridge({ surface, actionsSettings: settings,
                            executor: { execute: (actionId, input, origin) => executor.execute(actionId, input,
                                { ...origin, ...context }) } });
                        const input = { reviewId: review.id, roundOrdinal: 2, verdict: 'approve' };
                        if (surface === 'agent' && policy === 'ask') {
                            const personResult = await executor.execute(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
                                { ...input, verdict: 'request_changes' }, { surface: 'cli', authority: 'present_user', bypassApprovals: true });
                            expect(personResult, JSON.stringify(personResult)).toMatchObject({ ok: true, result: { verdicts: [expect.objectContaining({ verdict: 'request_changes', revision: 2 })] } });
                        }
                        expect(await bridge.executeActionByToolName('action_execute', {
                            actionId: REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict, input,
                        }, undefined)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
                        expect(await executor.execute(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict, input, context))
                            .toMatchObject({ ok: false, errorCode: 'action_disabled' });
                        expect(await db.reviewVerdict.findFirstOrThrow({ where: { reviewId: review.id } })).toEqual(changed);
                        expect(publications()).toEqual([reviewChange, reviewChange, reviewChange]);
                    }
                }
                await db.reviewRequestedReviewer.deleteMany({ where: { reviewId: review.id, roundOrdinal: 2 } });
                const replay = () => post(personToken, 'verdicts', { roundOrdinal: 2, verdict: 'request_changes' });
                expect((await replay()).statusCode).toBe(200);
                expect(await db.reviewRequestedReviewer.count({ where: { reviewId: review.id, roundOrdinal: 2 } })).toBe(1);
                expect(publications()).toEqual([reviewChange, reviewChange, reviewChange, reviewChange]);
                expect(await db.reviewVerdict.findFirstOrThrow({ where: { reviewId: review.id } })).toEqual(changed);
                expect((await replay()).statusCode).toBe(200);
                expect(publications()).toEqual([reviewChange, reviewChange, reviewChange, reviewChange]);
            } finally { eventRouter.removeConnection(person.id, connection); }
        }, { authentication: 'real' });
    });

    it('captures a fresh comparison and renews requested people through New round without changing history or access', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const optional = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [optional.id]);
        const team = await db.team.create({ data: { name: 'Round reviewers', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: optional.id, role: 'member' },
        ] } } });
        const membership = await db.teamMembership.findUniqueOrThrow({ where: { teamId_accountId: { teamId: team.id, accountId: optional.id } } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Round reviewers') } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
            teamMembershipId: membership.id, nativeContribution: true } });
        const groupPrincipal = { kind: 'group', teamId: team.id, groupId: group.id } as const;
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const optionalToken = await createAccountTokenForTests(optional.id, { kind: 'account', authority: 'present_user' });
        const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
        const reviewId = randomUUID();
        const header = encodePlainArtifactStoredContent({ kind: 'review.v1', v: 1, reviewId, title: 'Round history' });
        const source = { kind: 'workingTree', area: 'pending' } as const;
        const firstRound = { ordinal: 1, state: 'completed', startedAt: 10, finishedAt: 20, reviewerIds: [], runs: [],
            comparisonId: 'a'.repeat(64), comparisonCapture: { target: { kind: 'machine', machineId: 'review-machine' },
                input: { cwd: '/review-repo', source, comparisonId: 'a'.repeat(64) } } };
        const metadata = { projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct' };
        await withAuthenticatedTestApp(registerHttpRoutes, async app => {
            const headers = (token: string) => ({ authorization: `Bearer ${token}`,
                'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) });
            const post = (token: string, url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: headers(token), payload });
            const create = await post(ownerToken, '/v1/artifacts', { id: reviewId,
                kind: encodeArtifactKindV1({ kind: 'other', kindHint: 'review.v1' }), header,
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1,
                    rounds: [{ ...firstRound, state: 'running', finishedAt: null }] }) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                reviewMetadata: { ...metadata, currentRoundOrdinal: 1, state: 'running', startedAt: 10, finishedAt: null } });
            expect(create.statusCode, create.body).toBe(200);
            expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, artifactId: reviewId,
                principal: { kind: 'account', accountId: optional.id }, accessLevel: 'view' }))).toMatchObject({ ok: true });
            expect((await post(ownerToken, `/v1/reviews/${reviewId}/reviewers`, { roundOrdinal: 1, reviewers: [
                { principal: { kind: 'account', accountId: owner.id }, required: true },
                { principal: groupPrincipal, required: true },
            ] })).statusCode).toBe(200);
            expect((await post(ownerToken, `/v1/reviews/${reviewId}/verdicts`, { roundOrdinal: 1, verdict: 'approve' })).statusCode).toBe(200);
            const archived = await post(ownerToken, homeDomainActionPathForMethod('teams.groups.archive', 'POST'),
                { v: 1, teamId: team.id, groupId: group.id });
            expect(archived.statusCode, archived.body).toBe(200);
            expect(archived.json()).toMatchObject({ archivedAt: expect.any(Number) });
            expect((await post(optionalToken, `/v1/reviews/${reviewId}/verdicts`, { roundOrdinal: 1, verdict: 'comment' })).statusCode).toBe(200);
            const settled = await post(ownerToken, `/v1/artifacts/${reviewId}`, { header, expectedHeaderVersion: 1,
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [firstRound] }) }), expectedBodyVersion: 1,
                reviewMetadata: { currentRoundOrdinal: 1, state: 'completed', finishedAt: 20 } });
            expect(settled.json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 2 });
            const oldRequests = await db.reviewRequestedReviewer.findMany({ where: { reviewId, roundOrdinal: 1 }, orderBy: { id: 'asc' } });
            const oldVerdicts = await db.reviewVerdict.findMany({ where: { reviewId, roundOrdinal: 1 }, orderBy: { accountId: 'asc' } });
            const grants = await db.artifactGrant.findMany({ where: { artifactId: reviewId }, orderBy: { id: 'asc' } });
            // Use the real client storage owner against this authenticated HTTP
            // server. Only the remote Machine's SCM transport is substituted.
            const cliStorePath = '../../../../cli/src/api/artifacts/accountArtifactStore';
            const cliServerUrlPath = '../../../../cli/src/api/client/serverHttpBaseUrl';
            const { createAccountArtifactStore, createAcknowledgedAccountArtifactTransport } = await import(cliStorePath);
            const { runWithServerHttpBaseUrl } = await import(cliServerUrlPath);
            const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
            await runWithServerHttpBaseUrl(baseUrl, async () => {
                const store = createAccountArtifactStore({ credentials: { token: ownerToken, encryption: null },
                    getAccountEncryptionMode: async () => 'plain' });
                const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(store));
                const captured: unknown[] = [];
                const executor = createActionExecutor({ reviewRecords: () => records,
                    scmActionExecute: async ({ actionId, input, context }) => {
                        expect(actionId).toBe('scm.diffSummary.capture');
                        const request = ScmComparisonCaptureInputSchema.parse(input);
                        expect(request).toMatchObject({ cwd: '/review-repo', source });
                        expect(request.comparisonId).toBeUndefined();
                        expect(context.externalActionTarget).toMatchObject({ kind: 'machine', machineId: 'review-machine' });
                        captured.push(request);
                        return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison: { id: 'b'.repeat(64), source,
                            repository: { rootPath: '/review-repo' }, endpoints: {},
                            inventory: { state: 'complete', reasons: [], files: [{ path: 'a.ts', changeKind: 'modified', binary: false,
                                generated: false, lockfile: false, evidence: { state: 'available', unifiedDiff: 'patch' }, occurrences: [] }] } }, metadata: { source, sourceKey: 'fresh-working-tree' } });
                    },
                });
                const result = await executor.execute(REVIEW_NEW_ROUND_ACTION_ID_V1, { reviewId }, { surface: 'ui' });
                expect(result, JSON.stringify(result))
                    .toMatchObject({ ok: true, result: { reviewRound: { reviewId, roundOrdinal: 2 }, comparisonId: 'b'.repeat(64) } });
                expect(captured).toHaveLength(1);
                expect((await records.read(reviewId))?.rounds.map(round => round.comparisonId))
                    .toEqual(['a'.repeat(64), 'b'.repeat(64)]);
            });
            {
                const human = await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(ownerToken) });
                expect(human.json()).toMatchObject({ roundOrdinal: 2, needsYou: { requestedVerdict: true, canSubmitVerdict: true } });
                const { requests } = ReviewHumanStateV1Schema.parse(human.json());
                expect(requests).toEqual(expect.arrayContaining([
                    expect.objectContaining({ roundOrdinal: 2, principal: { kind: 'account', accountId: owner.id }, required: true }),
                    expect.objectContaining({ roundOrdinal: 2, principal: groupPrincipal, required: true,
                        blockedReason: 'required_group_archived' }),
                ]));
                expect(requests.map(request => request.awaitingRequiredResponse)).toEqual([true, true]);
                expect(human.json().requests).toHaveLength(2);
                expect(human.json().verdicts).toHaveLength(2);
                const historical = await post(ownerToken, homeDomainActionPathForMethod(REVIEW_GET_ACTION_ID_V1, 'POST'),
                    { reviewId, roundOrdinal: 1 });
                expect(historical.statusCode, historical.body).toBe(200);
                const oldHuman = ReviewHumanStateV1Schema.parse(historical.json().human);
                expect(oldHuman).toMatchObject({ roundOrdinal: 1, needsYou: { requestedVerdict: false, canSubmitVerdict: false } });
                expect(oldHuman.requests.map(request => request.roundOrdinal)).toEqual([1, 1]);
                expect(oldHuman.requests.filter(request => request.awaitingRequiredResponse)).toEqual([]);
            }
            expect(await db.reviewRequestedReviewer.findMany({ where: { reviewId, roundOrdinal: 1 }, orderBy: { id: 'asc' } })).toEqual(oldRequests);
            expect(await db.reviewVerdict.findMany({ where: { reviewId, roundOrdinal: 1 }, orderBy: { accountId: 'asc' } })).toEqual(oldVerdicts);
            expect(await db.artifactGrant.findMany({ where: { artifactId: reviewId }, orderBy: { id: 'asc' } })).toEqual(grants);
            expect((await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(outsiderToken) })).statusCode).toBe(404);
            const member = await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(optionalToken) });
            expect(member.statusCode, member.body).toBe(200);
            expect(ReviewHumanStateV1Schema.parse(member.json())).toMatchObject({
                roundOrdinal: 2, needsYou: { requestedVerdict: false, canSubmitVerdict: false },
            });
            expect((await post(optionalToken, `/v1/reviews/${reviewId}/verdicts`, { roundOrdinal: 2, verdict: 'approve' })).json())
                .toMatchObject({ error: 'review_reviewer_not_requested' });
            const changed = await post(ownerToken, `/v1/reviews/${reviewId}/reviewers`, { roundOrdinal: 2, reviewers: [
                { principal: { kind: 'account', accountId: owner.id }, required: true },
            ] });
            expect(changed.statusCode, changed.body).toBe(200);
            expect(ReviewHumanStateV1Schema.parse(changed.json()).requests).toEqual([
                expect.objectContaining({ roundOrdinal: 2, principal: { kind: 'account', accountId: owner.id }, required: true }),
            ]);
        }, { authentication: 'real' });
    });

    it('requires Edit to request, takes a verdict from an asked person or one with Edit, and grants no access', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const person = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [person.id, outsider.id, editor.id, reader.id]);
        const reviewId = randomUUID();
        const header = { kind: 'review.v1', v: 1, reviewId, title: 'Private review title' };
        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        // Persisted boundary fixture: lifecycle production is covered by the record owner's contract test.
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id,
            kind: encodeArtifactKindV1({kind:'other',kindHint:'review.v1'}), header: bytes(header), body: bytes('{}'),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), reviewMetadata: {create:{
                subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1,
                startedAt: new Date(1), finishedAt: new Date(2),
            }} } });
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, artifactId: reviewId,
            principal: { kind: 'account', accountId: person.id }, accessLevel: 'view' }))).toMatchObject({ ok: true });
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, artifactId: reviewId,
            principal: { kind: 'account', accountId: editor.id }, accessLevel: 'edit' }))).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(registerHttpRoutes, async app => {
            const reviewers = { roundOrdinal: 1, reviewers: [{ principal: { kind: 'account', accountId: person.id }, required: true },
                { principal: { kind: 'account', accountId: outsider.id }, required: false }] };
            const headers = (accountId: string) => ({ 'x-test-user-id': accountId });
            // Known-good same-resource read proves the fixture's admission before the new mutation.
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${reviewId}`, headers: headers(person.id) })).statusCode).toBe(200);
            const post = (accountId: string, tail: string, payload: unknown, extra: Record<string, string> = {}) => app.inject({
                method: 'POST', url: `/v1/reviews/${reviewId}/${tail}`, headers: { ...headers(accountId), ...extra }, payload });
            const changes = () => db.accountChange.findMany({ where: { kind: 'artifact', entityId: reviewId }, orderBy: { accountId: 'asc' } });
            const measureAudience = async <T>(effect: () => Promise<T>) => {
                let audienceReads = 0;
                let artifactRows = 0;
                const stop = observePrismaRequests(db, { after: ({ model, action, args }, result) => {
                    if (model !== 'Artifact' || (action !== 'findMany' && action !== 'findUnique') || !args || typeof args !== 'object') return;
                    const select: unknown = Reflect.get(args, 'select');
                    if (!select || typeof select !== 'object') return;
                    const grants: unknown = Reflect.get(select, 'grants');
                    if (!grants || typeof grants !== 'object' || Reflect.has(grants, 'where')) return;
                    audienceReads++;
                    artifactRows += Array.isArray(result) ? result.length : result ? 1 : 0;
                } });
                const measured = await captureSqlTelemetry(effect).finally(stop);
                return { response: measured.result, cost: { audienceReads, artifactRows, statements: measured.summary?.sqlCount } };
            };
            const beforeRequest = await changes();
            // These Accounts have no friendship with the editor. A request does not create a new share.
            const { response: requested, cost: reviewerWrite } = await measureAudience(() => post(editor.id, 'reviewers', reviewers));
            expect(requested.statusCode).toBe(200);
            const requestedChanges = await changes();
            expect(requestedChanges).not.toEqual(beforeRequest);
            expect(requestedChanges.map(row => row.accountId).sort()).toEqual([owner.id, person.id, editor.id].sort());
            const { response: identicalRequest, cost: reviewerReplay } = await measureAudience(() =>
                post(editor.id, 'reviewers', { ...reviewers, reviewers: [...reviewers.reviewers].reverse() }));
            expect(identicalRequest.json().requests).toEqual(requested.json().requests);
            expect(await changes()).toEqual(requestedChanges);
            expect(requested.json().requests).toEqual([
                expect.objectContaining({ principal: { kind: 'account', accountId: person.id }, needsAccess: false }),
                expect.objectContaining({ principal: { kind: 'account', accountId: outsider.id }, needsAccess: true }),
            ]);
            const reopened = await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(person.id) });
            expect(reopened.statusCode).toBe(200);
            expect(reopened.json().requests).toEqual(requested.json().requests);
            expect(requested.json().requests.every((request: Record<string, unknown>) => !('eligibleAccountIds' in request))).toBe(true);
            expect(requested.json().needsYou).toMatchObject({ requestedVerdict: false, reason: 'review_needs_you' });
            const listFor = async (accountId: string) => app.inject({ method: 'POST',
                url: homeDomainActionPathForMethod('reviews.list', 'POST'), headers: headers(accountId), payload: { limit: 10 } });
            expect((await listFor(person.id)).json().items).toEqual([expect.objectContaining({ reviewId,
                needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: true,
                    requestedVerdict: true, pendingDecisions: false, canSubmitVerdict: true } })]);
            expect((await listFor(outsider.id)).json().items).toEqual([]);
            const denied = await post(person.id, 'reviewers', reviewers);
            expect(denied.statusCode).toBe(403);
            expect(denied.json()).toMatchObject({ error: 'review_access_forbidden' });
            expect((await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(outsider.id) })).statusCode).toBe(404);
            // Edit already lets the owner ask themselves, so their verdict counts and names them among the reviewers.
            // View without a request gives none, also from someone who was let in.
            expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, artifactId: reviewId,
                principal: { kind: 'account', accountId: reader.id }, accessLevel: 'view' }))).toMatchObject({ ok: true });
            expect((await post(reader.id, 'verdicts', { roundOrdinal: 1, verdict: 'approve' })).json())
                .toMatchObject({ error: 'review_reviewer_not_requested' });
            expect((await post(outsider.id, 'verdicts', { roundOrdinal: 1, verdict: 'approve' })).statusCode).toBe(404);
            expect(await db.reviewVerdict.count({ where: { reviewId } })).toBe(0);
            const ownVerdict = await post(owner.id, 'verdicts', { roundOrdinal: 1, verdict: 'comment' });
            expect(ownVerdict.statusCode, ownVerdict.body).toBe(200);
            const named = ReviewHumanStateV1Schema.parse(ownVerdict.json());
            expect(named.requests).toHaveLength(3);
            expect(named.requests).toEqual(expect.arrayContaining([
                expect.objectContaining({ principal: { kind: 'account', accountId: owner.id }, required: false, needsAccess: false }),
                expect.objectContaining({ principal: { kind: 'account', accountId: person.id }, required: true }),
            ]));
            expect(named.verdicts).toMatchObject([{ accountId: owner.id, verdict: 'comment', revision: 1 }]);
            expect(named.needsYou).toMatchObject({ requestedVerdict: false, canSubmitVerdict: true });
            // Changing the answer names them no second time, and the asked person still owes theirs.
            expect((await post(owner.id, 'verdicts', { roundOrdinal: 1, verdict: 'request_changes' })).json().requests).toHaveLength(3);
            expect((await listFor(person.id)).json().items[0].needsYou).toMatchObject({ requestedVerdict: true });
            await db.reviewVerdict.deleteMany({ where: { reviewId } });
            await db.reviewRequestedReviewer.deleteMany({ where: { reviewId, principalKey: `account:${owner.id}` } });
            expect((await post(person.id, 'verdicts', { roundOrdinal: 1, verdict: 'approve', accountId: outsider.id })).statusCode).toBe(400);
            const { response: submitted, cost: verdictWrite } = await measureAudience(() => post(person.id, 'verdicts', {
                roundOrdinal: 1, verdict: 'approve',
            }));
            expect(submitted.statusCode).toBe(200);
            const requestedRows = ReviewHumanStateV1Schema.parse(requested.json()).requests;
            const submittedRows = ReviewHumanStateV1Schema.parse(submitted.json()).requests;
            const [requiredRequest, ...otherRequests] = requestedRows;
            expect(requiredRequest).toMatchObject({ principal: { kind: 'account', accountId: person.id },
                awaitingRequiredResponse: true });
            const { awaitingRequiredResponse: _answered, ...settledRequest } = requiredRequest;
            expect(submittedRows).toEqual([settledRequest, ...otherRequests]);
            expect(submitted.json()).toMatchObject({ verdicts: [{ accountId: person.id, roundOrdinal: 1, verdict: 'approve', revision: 1 }],
                needsYou: { needsYou: false, canSubmitVerdict: true } });
            expect((await listFor(person.id)).json().items[0].needsYou).toMatchObject({ needsYou: false, requestedVerdict: false });
            const submittedChanges = await changes();
            expect(submittedChanges).not.toEqual(requestedChanges);
            const { response: replay, cost: verdictReplay } = await measureAudience(() => post(person.id, 'verdicts', {
                roundOrdinal: 1, verdict: 'approve',
            }));
            expect(replay.json().verdicts[0].revision).toBe(1);
            expect(await changes()).toEqual(submittedChanges);
            expect(submittedChanges.map(row => row.accountId).sort()).toEqual([owner.id, person.id, editor.id, reader.id].sort());
            console.info('[review-human-audience-cost]', JSON.stringify({ reviewerWrite, reviewerReplay, verdictWrite, verdictReplay }));
            expect(reviewerReplay.audienceReads).toBeGreaterThan(0);
            expect(verdictReplay.audienceReads).toBeGreaterThan(0);
            expect(reviewerWrite.audienceReads, 'publishing a reviewer change shares the response audience read').toBe(reviewerReplay.audienceReads);
            expect(verdictWrite.audienceReads, 'publishing a verdict shares the response audience read').toBe(verdictReplay.audienceReads);
            expect((await post(person.id, 'verdicts', { roundOrdinal: 1, verdict: 'approve', expectedRevision: 1,
                content: { t: 'encrypted', c: 'ciphertext-for-a-plain-review' } })).json())
                .toMatchObject({ error: 'review_verdict_encryption_mode_mismatch' });
            const prose = { reviewId, roundOrdinal: 1, accountId: person.id, revision: 2, body: 'Looks ready' };
            expect((await post(person.id, 'verdicts', { roundOrdinal: 1, verdict: 'approve', expectedRevision: 1,
                content: { t: 'plain', v: { ...prose, accountId: outsider.id } } })).json())
                .toMatchObject({ error: 'review_verdict_content_mismatch' });
            const { createReviewHumanActionExecutorV1 } = await import('@happier-dev/protocol/reviews/reviewHumanTransportV1');
            const { REVIEW_HUMAN_ACTION_IDS_V1 } = await import('@happier-dev/protocol/actions/actionIds');
            const executeHuman = createReviewHumanActionExecutorV1({ accountId: person.id,
                request: async (method, path, body) => {
                    const response = await app.inject({ method: method as 'GET' | 'POST', url: path,
                        headers: headers(person.id), ...(body === undefined ? {} : { payload: body }) });
                    expect(response.statusCode).toBe(200);
                    return response.json();
                },
                resolveResource: async () => ({ mode: 'plain', seal: async value => ({ t: 'plain', v: value }),
                    open: async content => content.t === 'plain' ? content.v : null }),
            });
            const withProse = await executeHuman(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
                { reviewId, roundOrdinal: 1, verdict: 'approve', body: prose.body });
            expect(withProse.verdicts[0]).toMatchObject({ revision: 2, body: prose.body });
            const proseChanges = await changes();
            expect((await executeHuman(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
                { reviewId, roundOrdinal: 1, verdict: 'approve' })).verdicts).toEqual(withProse.verdicts);
            expect(await changes()).toEqual(proseChanges);
            const changedWithoutProse = await executeHuman(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
                { reviewId, roundOrdinal: 1, verdict: 'request_changes' });
            expect(changedWithoutProse.verdicts).toEqual([expect.objectContaining({ verdict: 'request_changes', revision: 3 })]);
            expect(changedWithoutProse.verdicts[0]).not.toHaveProperty('body');
            expect(await db.reviewVerdict.findFirstOrThrow({ where: { reviewId } })).toMatchObject({ verdict: 'request_changes', revision: 3, content: null });
            const changedVerdictChanges = await changes();
            expect((await executeHuman(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
                { reviewId, roundOrdinal: 1, verdict: 'request_changes' })).verdicts).toEqual(changedWithoutProse.verdicts);
            expect(await changes()).toEqual(changedVerdictChanges);
            expect((await post(person.id, 'verdicts', { roundOrdinal: 1, verdict: 'request_changes', expectedRevision: 1,
                content: { t: 'plain', v: prose } })).json()).toMatchObject({ error: 'review_verdict_revision_mismatch' });
            await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: owner.id, metadata: { projectSourceId: null, workflowId: null,
                subjectKind: 'comparison', sourceKind: 'direct', state: 'running', currentRoundOrdinal: 2, startedAt: 3, finishedAt: null } }));
            const renewed = await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(person.id) });
            expect(renewed.json()).toMatchObject({ roundOrdinal: 2, needsYou: { requestedVerdict: true, reason: 'review_needs_you' } });
            expect(renewed.json().requests).toEqual([
                expect.objectContaining({ roundOrdinal: 2, principal: { kind: 'account', accountId: person.id }, required: true }),
                expect.objectContaining({ roundOrdinal: 2, principal: { kind: 'account', accountId: outsider.id }, required: false, needsAccess: true }),
            ]);
            const renewedRows = await db.reviewRequestedReviewer.findMany({ where: { reviewId, roundOrdinal: 2 },
                select: { principal: true, required: true, eligibleAccounts: { select: { accountId: true } } } });
            expect(renewedRows).toHaveLength(2);
            expect(renewedRows).toEqual(expect.arrayContaining([
                    { principal: { kind: 'account', accountId: person.id }, required: true, eligibleAccounts: [{ accountId: person.id }] },
                    { principal: { kind: 'account', accountId: outsider.id }, required: false, eligibleAccounts: [{ accountId: outsider.id }] },
                ]));
            expect((await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(outsider.id) })).statusCode).toBe(404);
            expect(renewed.json().verdicts).toEqual([expect.objectContaining({ roundOrdinal: 1, revision: 3 })]);
            expect((await post(person.id, 'verdicts', { roundOrdinal: 1, verdict: 'approve' })).json())
                .toMatchObject({ error: 'review_round_not_admitted' });
            expect((await post(person.id, 'verdicts', { roundOrdinal: 2, verdict: 'approve' })).statusCode).toBe(200);
            expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, artifactId: reviewId,
                principal: { kind: 'account', accountId: person.id }, accessLevel: 'edit' }))).toMatchObject({ ok: true });
            expect((await post(person.id, 'reviewers', { roundOrdinal: 2, reviewers: [] })).statusCode).toBe(200);
        });
    });

    it('admits Team eligibility once per round and keeps separately named people outstanding', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const alice = await db.account.create({ data: { encryptionMode: 'plain' } });
        const bob = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const unsharedMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [alice.id, bob.id, guest.id]);
        const team = await db.team.create({ data: { name: 'Reviewers', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: alice.id, role: 'member' },
            { accountId: bob.id, role: 'member' }, { accountId: guest.id, role: 'guest' },
            { accountId: unsharedMember.id, role: 'member' },
        ] } } });
        const reviewId = randomUUID();
        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id, kind: encodeArtifactKindV1({ kind: 'other', kindHint: 'review.v1' }),
            header: bytes({ v: 1, kind: 'review.v1', reviewId, title: 'Team review' }), body: bytes('{}'),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), reviewMetadata: { create: {
                subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1,
                startedAt: new Date(1), finishedAt: new Date(2),
            } } } });
        for (const accountId of [alice.id, bob.id, guest.id]) expect(await inTx(tx => setArtifactAccessGrantInTx(tx, {
            actorAccountId: owner.id, artifactId: reviewId, principal: { kind: 'account', accountId }, accessLevel: 'view',
        }))).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(registerHttpRoutes, async app => {
            const byAccount = new Map(await Promise.all([owner, alice, bob, guest, unsharedMember].map(async account => [account.id,
                await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' })] as const)));
            const headers = (accountId: string) => ({ authorization: `Bearer ${byAccount.get(accountId)}` });
            const post = (accountId: string, tail: string, payload: unknown) => app.inject({ method: 'POST',
                url: `/v1/reviews/${reviewId}/${tail}`, headers: headers(accountId), payload });
            const myWork = async (accountId: string) => {
                const response = await app.inject({ method: 'POST', url: homeDomainActionPathForMethod('reviews.list', 'POST'),
                    headers: headers(accountId), payload: { scope: 'myWork', limit: 1, reviewIds: [reviewId] } });
                expect(response.statusCode, response.body).toBe(200);
                return ReviewListResponseV1Schema.parse(response.json()).items.map(item => item.reviewId);
            };
            const requested = await post(owner.id, 'reviewers', { roundOrdinal: 1, reviewers: [
                { principal: { kind: 'team', teamId: team.id }, required: true },
                { principal: { kind: 'account', accountId: alice.id }, required: true },
                { principal: { kind: 'account', accountId: unsharedMember.id }, required: false },
            ] });
            expect(requested.statusCode).toBe(200);
            expect(requested.json().requests).toEqual(expect.arrayContaining([expect.objectContaining({
                principal: { kind: 'team', teamId: team.id }, needsAccess: true,
            })]));
            expect(await myWork(alice.id)).toEqual([reviewId]);
            expect(await myWork(unsharedMember.id)).toEqual([]);
            expect((await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`,
                headers: headers(unsharedMember.id) })).statusCode).toBe(404);
            const { resolveReviewAccessInTx } = await import('./reviewAccess');
            const { readAdmittedReviewNeedsYouInTx } = await import('./reviewHumanService');
            const admitted = await inTx(async tx => {
                expect(await resolveReviewAccessInTx(tx, { actorAccountId: unsharedMember.id, reviewId })).toBeNull();
                expect((await readAdmittedReviewNeedsYouInTx(tx, { actorAccountId: unsharedMember.id, reviews: [] })).size).toBe(0);
                const access = await resolveReviewAccessInTx(tx, { actorAccountId: alice.id, reviewId });
                if (!access) throw new Error('Expected the existing View grant to admit Alice');
                return readAdmittedReviewNeedsYouInTx(tx, { actorAccountId: alice.id, reviews: [access] });
            });
            expect(admitted.get(reviewId)).toMatchObject({ reviewId, roundOrdinal: 1, reason: 'review_needs_you',
                needsYou: true, requestedVerdict: true, canSubmitVerdict: true, pendingDecisions: false });
            expect((await post(guest.id, 'verdicts', { roundOrdinal: 1, verdict: 'approve' })).json())
                .toMatchObject({ error: 'review_reviewer_not_requested' });
            await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: bob.id } }, data: { status: 'suspended' } });
            await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: guest.id } }, data: { role: 'member' } });
            expect((await post(bob.id, 'verdicts', { roundOrdinal: 1, verdict: 'approve' })).statusCode).toBe(200);
            expect(await myWork(alice.id)).toEqual([reviewId]);
            expect(await myWork(bob.id)).toEqual([]);
            const outstanding = await app.inject({ method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headers(alice.id) });
            expect(outstanding.json().needsYou).toMatchObject({ requestedVerdict: true, needsYou: true });
            expect((await post(alice.id, 'verdicts', { roundOrdinal: 1, verdict: 'comment' })).json().needsYou)
                .toMatchObject({ requestedVerdict: false, needsYou: false });
            expect(await myWork(alice.id)).toEqual([]);
            await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: owner.id, metadata: { projectSourceId: null, workflowId: null,
                subjectKind: 'comparison', sourceKind: 'direct', state: 'running', currentRoundOrdinal: 2, startedAt: 3, finishedAt: null } }));
            const renewedRequests = await db.reviewRequestedReviewer.findMany({ where: { reviewId, roundOrdinal: 2 },
                select: { principal: true, required: true } });
            expect(renewedRequests).toHaveLength(3);
            expect(renewedRequests).toEqual(expect.arrayContaining([
                { principal: { kind: 'team', teamId: team.id }, required: true },
                { principal: { kind: 'account', accountId: alice.id }, required: true },
                { principal: { kind: 'account', accountId: unsharedMember.id }, required: false },
            ]));
            expect(await myWork(alice.id)).toEqual([reviewId]);
            expect((await post(bob.id, 'verdicts', { roundOrdinal: 2, verdict: 'approve' })).json())
                .toMatchObject({ error: 'review_reviewer_not_requested' });
            expect((await post(guest.id, 'verdicts', { roundOrdinal: 2, verdict: 'approve' })).statusCode).toBe(200);
        }, { authentication: 'real' });
    });
});
