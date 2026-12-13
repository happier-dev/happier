import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import {
    createReviewCommentPrincipalSigningInputV1,
    REVIEW_COMMENT_PRINCIPAL_HEADER_V1,
    type ReviewCommentPrincipalHeaderV1,
} from '@happier-dev/protocol/reviews/comments/actions';
import {
    NOTIFICATION_CHANNELS_ROUTE_V1,
    NotificationChannelCatalogRecordV1Schema,
} from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { setArtifactAccessGrantInTx, removeArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { registerNotificationChannelRoutes } from '@/app/account/notifications/registerNotificationChannelRoutes';
import { registerReviewCommentRoutes } from './routes';

function buildSignedAgentPrincipalHeader(params: Readonly<{
    sessionId: string;
    agentId: string;
    machineId: string;
    installationId: string;
    secretKey: Uint8Array;
    method: 'GET' | 'POST';
    path: string;
}>): string {
    const actor = { kind: 'agent' as const, sessionId: params.sessionId, agentId: params.agentId };
    const proofBase = {
        v: 1 as const,
        alg: 'ed25519-machine-installation-v1' as const,
        machineId: params.machineId,
        installationId: params.installationId,
        issuedAt: Date.now(),
        nonce: `nonce-${randomUUID()}`,
        method: params.method,
        path: params.path,
        bodySha256Base64Url: createHash('sha256').update('null').digest('base64url'),
    };
    const signatureBase64Url = Buffer.from(
        tweetnacl.sign.detached(
            createReviewCommentPrincipalSigningInputV1({ actor, proof: proofBase }),
            params.secretKey,
        ),
    ).toString('base64url');
    const header: ReviewCommentPrincipalHeaderV1 = {
        actor,
        proof: { ...proofBase, signatureBase64Url },
    };
    return Buffer.from(JSON.stringify(header)).toString('base64url');
}

function parseVaryTokens(vary: string | string[] | undefined): string[] {
    if (!vary) return [];
    const list = Array.isArray(vary) ? vary : [vary];
    return list
        .flatMap((value) => value.split(','))
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
}

describe('W94-W1: review comments & notification channels ETag/304 with strict per-principal isolation (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w94w1-etag-',
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('emits ETag/304 with 0 body bytes on unchanged GETs, isolates every review-comment principal (no cross-principal 304), rejects revoked/outsider principals, and invalidates on mutation', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 1 } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 1 } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 1 } });
        await makeShareEligibleForTest(owner.id, [reader.id]);

        const reviewId = randomUUID();
        await db.artifact.create({
            data: {
                id: reviewId,
                accountId: owner.id,
                kind: 'v1:other:review.v1',
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'review.v1' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            },
        });
        await db.reviewMetadata.create({
            data: {
                artifactId: reviewId,
                subjectKind: 'comparison',
                sourceKind: 'direct',
                state: 'completed',
                currentRoundOrdinal: 1,
                startedAt: new Date(1),
                finishedAt: new Date(2),
            },
        });
        expect(await inTx((tx) => setArtifactAccessGrantInTx(tx, {
            actorAccountId: owner.id,
            artifactId: reviewId,
            principal: { kind: 'account', accountId: reader.id },
            accessLevel: 'view',
        }))).toMatchObject({ ok: true });

        // Session + signed machine installation for same-Account User vs Agent 1 vs Agent 2 principal isolation.
        const sessionId = `sess-${randomUUID()}`;
        await db.session.create({
            data: {
                id: sessionId,
                tag: `tag-${randomUUID()}`,
                accountId: owner.id,
                metadata: JSON.stringify({ path: '/repo', host: 'devbox' }),
                encryptionMode: 'plain',
            },
        });
        const machineKeyPair = tweetnacl.sign.keyPair();
        const machineId = `mach-${randomUUID()}`;
        const installationId = `inst-${randomUUID()}`;
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.id,
                metadata: '{}',
                installationId,
                installationPublicKey: Buffer.from(machineKeyPair.publicKey),
            },
        });

        const makeBearer = async (accountId: string, kind: 'account' | 'terminal' = 'account') => ({
            authorization: `Bearer ${await createAccountTokenForTests(accountId, {
                kind,
                authority: kind === 'account' ? 'present_user' : 'account_automation',
            })}`,
        });
        const ownerHeaders = await makeBearer(owner.id, 'account');
        const ownerTerminalHeaders = await makeBearer(owner.id, 'terminal');
        const readerHeaders = await makeBearer(reader.id, 'account');
        const outsiderHeaders = await makeBearer(outsider.id, 'account');

        await withAuthenticatedTestApp(
            (app) => {
                registerReviewCommentRoutes(app);
                registerNotificationChannelRoutes(app);
            },
            async (app) => {
                // Seed 12 review comments (~20 KB list payload) on the shared Review.
                let firstReviewCommentId = '';
                for (let index = 0; index < 12; index += 1) {
                    const created = await app.inject({
                        method: 'POST',
                        url: '/v1/reviews/comments',
                        headers: ownerHeaders,
                        payload: {
                            reviewId,
                            anchor: { kind: 'file', filePath: `src/module-${index}.ts` },
                            snapshot: { kind: 'none', capturedAt: 100 + index },
                            body: `Review finding #${index}: ${'detailed analysis '.repeat(80)}`,
                            authorIntent: 'open',
                            clientMutationId: randomUUID(),
                        },
                    });
                    expect(created.statusCode).toBe(200);
                    if (index === 0) firstReviewCommentId = created.json().comment.id;
                }

                // Seed a session-scoped comment for same-account user vs agent principal checks.
                const sessionCommentCreate = await app.inject({
                    method: 'POST',
                    url: '/v1/reviews/comments',
                    headers: ownerHeaders,
                    payload: {
                        projectId: 'proj-w94w1',
                        sessionId,
                        anchor: { kind: 'file', filePath: 'src/session.ts' },
                        snapshot: { kind: 'none', capturedAt: 500 },
                        body: `Session finding: ${'context '.repeat(120)}`,
                        authorIntent: 'open',
                        clientMutationId: randomUUID(),
                    },
                });
                expect(sessionCommentCreate.statusCode).toBe(200);
                const sessionCommentId = sessionCommentCreate.json().comment.id as string;

                // ------------------------------------------------------------------
                // 1. GET /v1/reviews/comments (list) — ETag + 304 + Vary + wire bytes
                // ------------------------------------------------------------------
                const listUrl = `/v1/reviews/comments?reviewId=${encodeURIComponent(reviewId)}&stored=true`;
                const ownerList200 = await app.inject({ method: 'GET', url: listUrl, headers: ownerHeaders });
                expect(ownerList200.statusCode).toBe(200);
                expect(typeof ownerList200.headers.etag).toBe('string');
                expect(ownerList200.headers['cache-control']).toBe('private, no-cache');
                const listVary = parseVaryTokens(ownerList200.headers.vary);
                expect(listVary).toContain('authorization');
                expect(listVary).toContain(REVIEW_COMMENT_PRINCIPAL_HEADER_V1);
                const ownerListEtag = String(ownerList200.headers.etag);
                const listBytes200 = ownerList200.rawPayload.byteLength;
                expect(listBytes200).toBeGreaterThan(10_000);

                const ownerList304 = await app.inject({
                    method: 'GET',
                    url: listUrl,
                    headers: { ...ownerHeaders, 'if-none-match': ownerListEtag },
                });
                expect(ownerList304.statusCode).toBe(304);
                expect(ownerList304.rawPayload.byteLength).toBe(0);
                expect(ownerList304.headers.etag).toBe(ownerListEtag);
                expect(ownerList304.headers['cache-control']).toBe('private, no-cache');
                const list304Vary = parseVaryTokens(ownerList304.headers.vary);
                expect(list304Vary).toContain('authorization');
                expect(list304Vary).toContain(REVIEW_COMMENT_PRINCIPAL_HEADER_V1);

                // ------------------------------------------------------------------
                // 2. GET /v1/reviews/comments/:commentId — ETag + 304 + Vary + wire bytes
                // ------------------------------------------------------------------
                const detailUrl = `/v1/reviews/comments/${encodeURIComponent(firstReviewCommentId)}?stored=true`;
                const ownerDetail200 = await app.inject({ method: 'GET', url: detailUrl, headers: ownerHeaders });
                expect(ownerDetail200.statusCode).toBe(200);
                expect(typeof ownerDetail200.headers.etag).toBe('string');
                expect(ownerDetail200.headers['cache-control']).toBe('private, no-cache');
                const detailVary = parseVaryTokens(ownerDetail200.headers.vary);
                expect(detailVary).toContain('authorization');
                expect(detailVary).toContain(REVIEW_COMMENT_PRINCIPAL_HEADER_V1);
                const ownerDetailEtag = String(ownerDetail200.headers.etag);
                const detailBytes200 = ownerDetail200.rawPayload.byteLength;
                expect(detailBytes200).toBeGreaterThan(1_500);

                const ownerDetail304 = await app.inject({
                    method: 'GET',
                    url: detailUrl,
                    headers: { ...ownerHeaders, 'if-none-match': ownerDetailEtag },
                });
                expect(ownerDetail304.statusCode).toBe(304);
                expect(ownerDetail304.rawPayload.byteLength).toBe(0);
                expect(ownerDetail304.headers.etag).toBe(ownerDetailEtag);

                // ------------------------------------------------------------------
                // 3. Cross-account isolation on IDENTICAL response bytes (NO cross-principal 304!)
                // ------------------------------------------------------------------
                const readerListWithOwnerEtag = await app.inject({
                    method: 'GET',
                    url: listUrl,
                    headers: { ...readerHeaders, 'if-none-match': ownerListEtag },
                });
                expect(readerListWithOwnerEtag.statusCode).toBe(200);
                expect(readerListWithOwnerEtag.body).toBe(ownerList200.body);
                const readerListEtag = String(readerListWithOwnerEtag.headers.etag);
                expect(readerListEtag).not.toBe(ownerListEtag);

                const readerList304 = await app.inject({
                    method: 'GET',
                    url: listUrl,
                    headers: { ...readerHeaders, 'if-none-match': readerListEtag },
                });
                expect(readerList304.statusCode).toBe(304);
                expect(readerList304.rawPayload.byteLength).toBe(0);

                const readerDetailWithOwnerEtag = await app.inject({
                    method: 'GET',
                    url: detailUrl,
                    headers: { ...readerHeaders, 'if-none-match': ownerDetailEtag },
                });
                expect(readerDetailWithOwnerEtag.statusCode).toBe(200);
                expect(readerDetailWithOwnerEtag.body).toBe(ownerDetail200.body);
                const readerDetailEtag = String(readerDetailWithOwnerEtag.headers.etag);
                expect(readerDetailEtag).not.toBe(ownerDetailEtag);

                // ------------------------------------------------------------------
                // 4. Same-Account principal isolation:
                //    User vs Terminal token vs Agent 1 vs Agent 2 on IDENTICAL URL & body!
                // ------------------------------------------------------------------
                const sessionListUrl = `/v1/reviews/comments?sessionId=${encodeURIComponent(sessionId)}&stored=true`;
                const sessionDetailPath = `/v1/reviews/comments/${encodeURIComponent(sessionCommentId)}`;
                const sessionDetailUrl = `${sessionDetailPath}?stored=true`;

                const userSessionList200 = await app.inject({ method: 'GET', url: sessionListUrl, headers: ownerHeaders });
                expect(userSessionList200.statusCode).toBe(200);
                const userSessionListEtag = String(userSessionList200.headers.etag);

                // Different authTokenKind/authority on the SAME account must NOT get a cross-principal 304.
                const terminalSessionList = await app.inject({
                    method: 'GET',
                    url: sessionListUrl,
                    headers: { ...ownerTerminalHeaders, 'if-none-match': userSessionListEtag },
                });
                expect(terminalSessionList.statusCode).toBe(200);
                expect(terminalSessionList.headers.etag).not.toBe(userSessionListEtag);

                // Agent 1 (signed x-happier-review-comment-principal) must NOT get a 304 with User's ETag.
                const agent1ListHeader = buildSignedAgentPrincipalHeader({
                    sessionId,
                    agentId: 'agent-alpha',
                    machineId,
                    installationId,
                    secretKey: machineKeyPair.secretKey,
                    method: 'GET',
                    path: '/v1/reviews/comments',
                });
                const agent1List200 = await app.inject({
                    method: 'GET',
                    url: sessionListUrl,
                    headers: {
                        ...ownerHeaders,
                        [REVIEW_COMMENT_PRINCIPAL_HEADER_V1]: agent1ListHeader,
                        'if-none-match': userSessionListEtag,
                    },
                });
                expect(agent1List200.statusCode).toBe(200);
                expect(agent1List200.body).toBe(userSessionList200.body);
                const agent1ListEtag = String(agent1List200.headers.etag);
                expect(agent1ListEtag).not.toBe(userSessionListEtag);

                // Agent 1 repeating with its OWN ETag gets 304 (0 B).
                const agent1List304 = await app.inject({
                    method: 'GET',
                    url: sessionListUrl,
                    headers: {
                        ...ownerHeaders,
                        [REVIEW_COMMENT_PRINCIPAL_HEADER_V1]: agent1ListHeader,
                        'if-none-match': agent1ListEtag,
                    },
                });
                expect(agent1List304.statusCode).toBe(304);
                expect(agent1List304.rawPayload.byteLength).toBe(0);

                // Agent 2 on the SAME Account & Session must NOT get a 304 with Agent 1's ETag!
                const agent2ListHeader = buildSignedAgentPrincipalHeader({
                    sessionId,
                    agentId: 'agent-beta',
                    machineId,
                    installationId,
                    secretKey: machineKeyPair.secretKey,
                    method: 'GET',
                    path: '/v1/reviews/comments',
                });
                const agent2List200 = await app.inject({
                    method: 'GET',
                    url: sessionListUrl,
                    headers: {
                        ...ownerHeaders,
                        [REVIEW_COMMENT_PRINCIPAL_HEADER_V1]: agent2ListHeader,
                        'if-none-match': agent1ListEtag,
                    },
                });
                expect(agent2List200.statusCode).toBe(200);
                expect(agent2List200.headers.etag).not.toBe(agent1ListEtag);
                expect(agent2List200.headers.etag).not.toBe(userSessionListEtag);

                // Same User vs Agent 1 isolation on GET /v1/reviews/comments/:commentId
                const userSessionDetail200 = await app.inject({ method: 'GET', url: sessionDetailUrl, headers: ownerHeaders });
                expect(userSessionDetail200.statusCode).toBe(200);
                const userSessionDetailEtag = String(userSessionDetail200.headers.etag);

                const agent1DetailHeader = buildSignedAgentPrincipalHeader({
                    sessionId,
                    agentId: 'agent-alpha',
                    machineId,
                    installationId,
                    secretKey: machineKeyPair.secretKey,
                    method: 'GET',
                    path: sessionDetailPath,
                });
                const agent1Detail200 = await app.inject({
                    method: 'GET',
                    url: sessionDetailUrl,
                    headers: {
                        ...ownerHeaders,
                        [REVIEW_COMMENT_PRINCIPAL_HEADER_V1]: agent1DetailHeader,
                        'if-none-match': userSessionDetailEtag,
                    },
                });
                expect(agent1Detail200.statusCode).toBe(200);
                expect(agent1Detail200.headers.etag).not.toBe(userSessionDetailEtag);
                const agent1Detail304 = await app.inject({
                    method: 'GET',
                    url: sessionDetailUrl,
                    headers: {
                        ...ownerHeaders,
                        [REVIEW_COMMENT_PRINCIPAL_HEADER_V1]: agent1DetailHeader,
                        'if-none-match': String(agent1Detail200.headers.etag),
                    },
                });
                expect(agent1Detail304.statusCode).toBe(304);
                expect(agent1Detail304.rawPayload.byteLength).toBe(0);

                // ------------------------------------------------------------------
                // 5. Unauthorized / Outsider / Revoked principal NEVER gets 304
                // ------------------------------------------------------------------
                const unauthList = await app.inject({
                    method: 'GET',
                    url: listUrl,
                    headers: { 'if-none-match': ownerListEtag },
                });
                expect(unauthList.statusCode).toBe(401);
                expect(unauthList.headers.etag).toBeUndefined();

                const outsiderList = await app.inject({
                    method: 'GET',
                    url: listUrl,
                    headers: { ...outsiderHeaders, 'if-none-match': ownerListEtag },
                });
                expect(outsiderList.statusCode).toBe(404);
                expect(outsiderList.headers.etag).toBeUndefined();

                const outsiderDetail = await app.inject({
                    method: 'GET',
                    url: detailUrl,
                    headers: { ...outsiderHeaders, 'if-none-match': ownerDetailEtag },
                });
                expect(outsiderDetail.statusCode).toBe(404);
                expect(outsiderDetail.headers.etag).toBeUndefined();

                // Revoke reader's grant and send reader's previously-valid ETag -> MUST fail 404, NEVER 304!
                expect(await inTx((tx) => removeArtifactAccessGrantInTx(tx, {
                    actorAccountId: owner.id,
                    artifactId: reviewId,
                    principal: { kind: 'account', accountId: reader.id },
                }))).toMatchObject({ ok: true });
                const revokedReaderList = await app.inject({
                    method: 'GET',
                    url: listUrl,
                    headers: { ...readerHeaders, 'if-none-match': readerListEtag },
                });
                expect(revokedReaderList.statusCode).toBe(404);
                expect(revokedReaderList.headers.etag).toBeUndefined();

                const revokedReaderDetail = await app.inject({
                    method: 'GET',
                    url: detailUrl,
                    headers: { ...readerHeaders, 'if-none-match': readerDetailEtag },
                });
                expect(revokedReaderDetail.statusCode).toBe(404);
                expect(revokedReaderDetail.headers.etag).toBeUndefined();

                // ------------------------------------------------------------------
                // 6. Mutation invalidation on review comments
                // ------------------------------------------------------------------
                const edited = await app.inject({
                    method: 'PATCH',
                    url: `/v1/reviews/comments/${encodeURIComponent(firstReviewCommentId)}`,
                    headers: ownerHeaders,
                    payload: {
                        reviewId,
                        nextBody: 'Updated finding after review triage',
                        expectedBodyVersion: 1,
                        expectedServerRevision: 1,
                        clientMutationId: randomUUID(),
                    },
                });
                expect(edited.statusCode).toBe(200);

                const listAfterEdit = await app.inject({
                    method: 'GET',
                    url: listUrl,
                    headers: { ...ownerHeaders, 'if-none-match': ownerListEtag },
                });
                expect(listAfterEdit.statusCode).toBe(200);
                expect(listAfterEdit.headers.etag).not.toBe(ownerListEtag);

                const detailAfterEdit = await app.inject({
                    method: 'GET',
                    url: detailUrl,
                    headers: { ...ownerHeaders, 'if-none-match': ownerDetailEtag },
                });
                expect(detailAfterEdit.statusCode).toBe(200);
                expect(detailAfterEdit.headers.etag).not.toBe(ownerDetailEtag);

                // ------------------------------------------------------------------
                // 7. GET /v1/account/entity-rows/notification-channels — ETag + 304 + Isolation + Mutation
                // ------------------------------------------------------------------
                const ownerNotifAbsent = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: ownerHeaders,
                });
                expect(ownerNotifAbsent.statusCode).toBe(200);
                expect(typeof ownerNotifAbsent.headers.etag).toBe('string');
                expect(ownerNotifAbsent.headers['cache-control']).toBe('private, no-cache');
                expect(parseVaryTokens(ownerNotifAbsent.headers.vary)).toContain('authorization');
                const ownerAbsentEtag = String(ownerNotifAbsent.headers.etag);

                // Account B (also absent -> identical body {"status":"absent"}) MUST NOT get a cross-account 304!
                const readerNotifAbsent = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { ...readerHeaders, 'if-none-match': ownerAbsentEtag },
                });
                expect(readerNotifAbsent.statusCode).toBe(200);
                expect(readerNotifAbsent.body).toBe(ownerNotifAbsent.body);
                expect(readerNotifAbsent.headers.etag).not.toBe(ownerAbsentEtag);

                // Unauthenticated request with owner's ETag -> 401, NO ETag!
                const unauthNotif = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { 'if-none-match': ownerAbsentEtag },
                });
                expect(unauthNotif.statusCode).toBe(401);
                expect(unauthNotif.headers.etag).toBeUndefined();

                // Populate a realistic multi-channel catalog (~3.5 KB) via POST.
                const catalogV1 = NotificationChannelCatalogRecordV1Schema.parse({
                    v: 1,
                    channels: [
                        {
                            v: 1,
                            id: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID,
                            kind: 'expo_push',
                            enabled: true,
                            topics: { ready: true, permissionRequest: true, userActionRequest: true },
                            readyIncludeMessageText: true,
                        },
                        ...Array.from({ length: 12 }, (_, idx) => ({
                            v: 1 as const,
                            id: `expo-push-channel-${idx}-${'segment-'.repeat(16)}`,
                            kind: 'expo_push' as const,
                            enabled: true,
                            topics: { ready: true, permissionRequest: idx % 2 === 0, userActionRequest: true },
                            readyIncludeMessageText: false,
                        })),
                    ],
                });
                const postedNotif = await app.inject({
                    method: 'POST',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: ownerHeaders,
                    payload: {
                        expectedRevision: 'absent',
                        sourceSettingsVersion: 1,
                        content: { t: 'plain', v: catalogV1 },
                        savedSecretRevisions: [],
                    },
                });
                expect(postedNotif.statusCode).toBe(200);
                expect(postedNotif.json()).toMatchObject({ status: 'updated', revision: 0 });

                // Repeat GET with old absent ETag -> 200 fresh catalog + new ETag.
                const ownerNotif200 = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { ...ownerHeaders, 'if-none-match': ownerAbsentEtag },
                });
                expect(ownerNotif200.statusCode).toBe(200);
                const notifBytes200 = ownerNotif200.rawPayload.byteLength;
                expect(notifBytes200).toBeGreaterThan(2_000);
                const ownerNotifEtag = String(ownerNotif200.headers.etag);
                expect(ownerNotifEtag).not.toBe(ownerAbsentEtag);

                // Unchanged repeat GET -> 304 (0 B)!
                const ownerNotif304 = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { ...ownerHeaders, 'if-none-match': ownerNotifEtag },
                });
                expect(ownerNotif304.statusCode).toBe(304);
                expect(ownerNotif304.rawPayload.byteLength).toBe(0);
                expect(ownerNotif304.headers.etag).toBe(ownerNotifEtag);

                // Mutate catalog -> repeat GET with previous ETag returns 200 with updated revision + new ETag!
                const updatedCatalog = NotificationChannelCatalogRecordV1Schema.parse({
                    ...catalogV1,
                    channels: catalogV1.channels.slice(0, 2),
                });
                const updatedNotif = await app.inject({
                    method: 'POST',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: ownerHeaders,
                    payload: {
                        expectedRevision: 0,
                        content: { t: 'plain', v: updatedCatalog },
                        savedSecretRevisions: [],
                    },
                });
                expect(updatedNotif.statusCode).toBe(200);
                expect(updatedNotif.json()).toMatchObject({ status: 'updated', revision: 1 });

                const ownerNotifAfterMutation = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { ...ownerHeaders, 'if-none-match': ownerNotifEtag },
                });
                expect(ownerNotifAfterMutation.statusCode).toBe(200);
                expect(ownerNotifAfterMutation.headers.etag).not.toBe(ownerNotifEtag);
                expect(ownerNotifAfterMutation.json()).toMatchObject({ status: 'present', revision: 1 });

                // Emit measured wire byte summary for packet logs.
                console.info(
                    `W94_W1_WIRE_BYTES list_200=${listBytes200} list_304=${ownerList304.rawPayload.byteLength}`
                    + ` detail_200=${detailBytes200} detail_304=${ownerDetail304.rawPayload.byteLength}`
                    + ` notif_200=${notifBytes200} notif_304=${ownerNotif304.rawPayload.byteLength}`,
                );
            },
            { authentication: 'real' },
        );
    }, 60_000);
});
