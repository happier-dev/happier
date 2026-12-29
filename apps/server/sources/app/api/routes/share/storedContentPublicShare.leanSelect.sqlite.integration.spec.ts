import { createHash, randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    createPlainSessionOwnerMetadataEnvelopeV1,
    encodePlainArtifactStoredContent,
    projectSessionDisplayV1,
    sealSessionSharedDisplayEnvelopeV1,
    StoredContentPublicShareCreateResponseV1Schema,
} from '@happier-dev/protocol';
import { tryDeriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER } from './publicShareMessageAccessGrant';
import { publicShareRoutes } from './publicShareRoutes';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    select?: Record<string, unknown>;
}>;

function readSelectObject(args: unknown): Record<string, unknown> | undefined {
    if (typeof args !== 'object' || args === null || !('select' in args)) return undefined;
    const select = (args as { select?: unknown }).select;
    return typeof select === 'object' && select !== null ? (select as Record<string, unknown>) : undefined;
}

async function observeQueries<T>(run: () => Promise<T>) {
    const queries: ObservedQuery[] = [];
    const stop = observeSqliteRequests({
        before: ({ model, action, args }) => {
            queries.push({ model, action, select: readSelectObject(args) });
        },
    });
    try {
        const result = await run();
        return { result, queries };
    } finally {
        stop();
    }
}

function assertLeanPublicShareSelect(
    queries: readonly ObservedQuery[],
    action: 'findMany' | 'findFirst',
) {
    const shareQueries = queries.filter(q => q.model === 'PublicSessionShare' && q.action === action);
    expect(shareQueries.length, `expected PublicSessionShare.${action} query`).toBeGreaterThanOrEqual(1);
    for (const query of shareQueries) {
        expect(query.select, `PublicSessionShare.${action} must use explicit lean select`).toBeDefined();
        // The owner list reads the lookup fingerprint to project the link address revision.
        expect(query.select!.tokenHash).toBe(action === "findMany" ? true : undefined);
        expect(query.select!.encryptedDataKey).toBeUndefined();
        expect(query.select!.sealedDiscussionKey).toBeUndefined();
    }
}

describe('Stored-content public shares lean DB select & dead projection elimination (SQLite integration)', () => {
    let harness: LightSqliteHarness;
    let observedWriterSql: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-public-shares-lean-select-',
            initAuth: false,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedWriterSql.push(sql);
            },
            env: {
                HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
                HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
            },
        });
    }, 600_000);

    afterEach(async () => {
        observedWriterSql = [];
        await harness.resetDbTables([
            () => db.publicShareAccessLog.deleteMany(),
            () => db.publicShareGuestGrant.deleteMany(),
            () => db.publicSessionShare.deleteMany(),
            () => db.discussionMessage.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.artifactGrant.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('omits discarded displayProjectionV1 on GET /v1/public-shares/:lookupId/content and omits binary key columns on GET /v1/public-shares while preserving payload and access denials', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

        const sharedMetadata = { v: 1 as const, summary: { text: 'Lean public transcript', updatedAt: 0 } };
        const display = await sealSessionSharedDisplayEnvelopeV1({
            sessionMode: 'plain',
            display: projectSessionDisplayV1({ sharedMetadata }).shared,
            encryptPayload: async value => JSON.stringify(value),
        });
        if (!display.ok) throw new Error('Canonical shared display producer failed');

        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadata: JSON.stringify(sharedMetadata),
                metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })),
                displayProjectionV1: JSON.stringify({
                    v: 1,
                    metadataLayoutVersion: 1,
                    sourceMetadataVersion: 0,
                    shared: display.envelope,
                }),
            },
        });
        await db.sessionMessage.create({
            data: {
                sessionId: session.id,
                seq: 1,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'First message' } } },
            },
        });
        await db.sessionMessage.create({
            data: {
                sessionId: session.id,
                seq: 2,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Second message' } } },
            },
        });

        const lookupId = randomUUID();
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const created = await app.inject({
                method: 'POST',
                url: '/v1/public-shares',
                headers: { 'x-test-user-id': owner.id },
                payload: {
                    subject: { kind: 'session', id: session.id },
                    lookupId,
                    keyDerivation: 'fragment_v1',
                },
            });
            expect(created.statusCode, created.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            const viewerHost = new URL(viewerOrigin).host;

            // 1) GET /v1/public-shares omits the encrypted data and discussion key columns.
            const listCaptured = await observeQueries(() =>
                app.inject({
                    method: 'GET',
                    url: `/v1/public-shares?subjectKind=session&subjectId=${session.id}`,
                    headers: { 'x-test-user-id': owner.id },
                }),
            );
            expect(listCaptured.result.statusCode, listCaptured.result.body).toBe(200);
            assertLeanPublicShareSelect(listCaptured.queries, 'findMany');
            expect(listCaptured.result.json()).toEqual({
                publicShares: [
                    expect.objectContaining({
                        id: publicShare.id,
                        subject: { kind: 'session', id: session.id },
                        keyDerivation: 'fragment_v1',
                        useCount: 0,
                        isConsentRequired: false,
                        networkOff: false,
                    }),
                ],
            });
            expect(listCaptured.result.body).not.toContain('tokenHash');
            expect(listCaptured.result.body).not.toContain('encryptedDataKey');
            expect(listCaptured.result.body).not.toContain('sealedDiscussionKey');

            // Foreign owner denied with 403 on GET /v1/public-shares.
            const foreignList = await app.inject({
                method: 'GET',
                url: `/v1/public-shares?subjectKind=session&subjectId=${session.id}`,
                headers: { 'x-test-user-id': outsider.id },
            });
            expect(foreignList.statusCode).toBe(403);
            expect(foreignList.json()).toEqual({ error: 'public_share_forbidden' });

            // 2) GET /v1/public-shares/:lookupId/content omits displayProjectionV1 on initial visit (inTx) and paged read (inReadSnapshot).
            observedWriterSql = [];
            const initialRead = await observeQueries(() =>
                app.inject({
                    method: 'GET',
                    url: `/v1/public-shares/${lookupId}/content?limit=1`,
                    headers: { host: viewerHost },
                }),
            );
            expect(initialRead.result.statusCode, initialRead.result.body).toBe(200);
            const initialSessionQueries = initialRead.queries.filter(q => q.model === 'Session' && q.action === 'findUnique');
            expect(initialSessionQueries.length).toBeGreaterThanOrEqual(1);
            for (const query of initialSessionQueries) {
                expect(query.select).toBeDefined();
                expect(query.select!.displayProjectionV1).toBeUndefined();
            }
            const sessionSqls = observedWriterSql.filter(sql => /\bSELECT\b/i.test(sql) && /["`]Session["`]/i.test(sql));
            expect(sessionSqls.length).toBeGreaterThanOrEqual(1);
            for (const sql of sessionSqls) {
                expect(sql).not.toMatch(/["`]displayProjectionV1["`]/);
            }

            const initialBody = initialRead.result.json();
            expect(initialBody).toMatchObject({
                subject: { kind: 'session', id: session.id },
                encryptionMode: 'plain',
                encryptedDataKey: null,
                keyDerivation: 'fragment_v1',
                content: {
                    kind: 'session',
                    metadata: JSON.stringify(sharedMetadata),
                    metadataLayoutVersion: 1,
                    agentState: null,
                    hasMore: true,
                    nextBeforeSeq: 2,
                },
            });
            expect(initialBody).not.toHaveProperty('tokenHash');
            expect(initialBody).not.toHaveProperty('addressRevision');
            expect('displayProjectionV1' in initialBody.content).toBe(false);
            expect(typeof initialBody.messagesAccessToken).toBe('string');

            // Paged read (inReadSnapshot) also omits displayProjectionV1 and preserves paging parity.
            const pagedRead = await observeQueries(() =>
                app.inject({
                    method: 'GET',
                    url: `/v1/public-shares/${lookupId}/content?limit=1&beforeSeq=${initialBody.content.nextBeforeSeq}`,
                    headers: {
                        host: viewerHost,
                        [PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER]: initialBody.messagesAccessToken,
                    },
                }),
            );
            expect(pagedRead.result.statusCode, pagedRead.result.body).toBe(200);
            const pagedSessionQueries = pagedRead.queries.filter(q => q.model === 'Session' && q.action === 'findUnique');
            expect(pagedSessionQueries.length).toBeGreaterThanOrEqual(1);
            for (const query of pagedSessionQueries) {
                expect(query.select).toBeDefined();
                expect(query.select!.displayProjectionV1).toBeUndefined();
            }
            expect(pagedRead.result.json()).not.toHaveProperty('tokenHash');
            expect(pagedRead.result.json()).not.toHaveProperty('addressRevision');
            expect(pagedRead.result.json().content).toMatchObject({
                kind: 'session',
                hasMore: false,
                nextBeforeSeq: null,
                messages: [expect.objectContaining({ seq: 1 })],
            });

            // 3) Credentials, expiry, and revocation denial parity.
            const withCreds = await app.inject({
                method: 'GET',
                url: `/v1/public-shares/${lookupId}/content`,
                headers: { host: viewerHost, authorization: 'Bearer forbidden' },
            });
            expect(withCreds.statusCode).toBe(403);
            expect(withCreds.json()).toEqual({ error: 'public_share_credentials_forbidden' });

            await db.publicSessionShare.update({
                where: { id: publicShare.id },
                data: { expiresAt: new Date(Date.now() - 60_000) },
            });
            const expiredRead = await app.inject({
                method: 'GET',
                url: `/v1/public-shares/${lookupId}/content`,
                headers: { host: viewerHost },
            });
            expect(expiredRead.statusCode).toBe(404);
            expect(expiredRead.json()).toEqual({ error: 'public_share_unavailable' });

            await db.publicSessionShare.update({
                where: { id: publicShare.id },
                data: { expiresAt: null },
            });
            const revoked = await app.inject({
                method: 'DELETE',
                url: `/v1/public-shares/${publicShare.id}`,
                headers: { 'x-test-user-id': owner.id },
            });
            expect(revoked.statusCode).toBe(200);
            const afterRevoke = await app.inject({
                method: 'GET',
                url: `/v1/public-shares/${lookupId}/content`,
                headers: { host: viewerHost },
            });
            expect(afterRevoke.statusCode).toBe(404);
        });
    });

    it('omits binary key columns across owner review-comment routes while preserving moderation, updates, and foreign/revoked denial parity', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifactId = randomUUID();
        const lookupId = randomUUID();
        const header = { kind: 'design_preview.v1', title: 'Lean review' };

        expect(await createArtifact({
            artifactId,
            actorUserId: owner.id,
            kind: tryDeriveArtifactStoredKindV1(header),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Lean review body' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });

        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const ownerHeaders = { 'x-test-user-id': owner.id };
            const outsiderHeaders = { 'x-test-user-id': outsider.id };

            const created = await app.inject({
                method: 'POST',
                url: '/v1/public-shares',
                headers: ownerHeaders,
                payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1' },
            });
            expect(created.statusCode, created.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            const guestHeaders = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': 'G'.repeat(43) };

            // GET /v1/public-shares for artifact also uses lean select and preserves review settings.
            const artifactList = await observeQueries(() =>
                app.inject({
                    method: 'GET',
                    url: `/v1/public-shares?subjectKind=artifact&subjectId=${artifactId}`,
                    headers: ownerHeaders,
                }),
            );
            expect(artifactList.result.statusCode, artifactList.result.body).toBe(200);
            assertLeanPublicShareSelect(artifactList.queries, 'findMany');
            expect(artifactList.result.json()).toEqual({
                publicShares: [
                    expect.objectContaining({
                        id: publicShare.id,
                        subject: { kind: 'artifact', id: artifactId },
                        commentMode: 'open',
                        commentVisibility: 'own_and_replies',
                        addressRevision: expect.any(String),
                    }),
                ],
            });

            expect(artifactList.result.json().publicShares[0]).not.toHaveProperty('tokenHash');

            // Guest opens share and posts a review comment so discussion exists.
            const guestView = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`, headers: guestHeaders });
            expect(guestView.statusCode, guestView.body).toBe(200);
            expect(guestView.json()).not.toHaveProperty('tokenHash');
            expect(guestView.json()).not.toHaveProperty('addressRevision');
            const guestCommentRes = await app.inject({
                method: 'POST',
                url: `/v1/public-shares/${lookupId}/comments`,
                headers: guestHeaders,
                payload: {
                    localId: randomUUID(),
                    email: { t: 'plain', v: 'guest@example.test' },
                    content: {
                        t: 'plain',
                        v: { v: 1, parts: [{ t: 'text', text: 'Needs tighter spacing' }], publicReview: { name: 'Guest' } },
                    },
                },
            });
            expect(guestCommentRes.statusCode, guestCommentRes.body).toBe(200);
            const guestCommentId = guestCommentRes.json().comment.id as string;

            const reviewUrl = `/v1/public-shares/${publicShare.id}/review-comments`;

            // 1) GET /review-comments uses lean PublicSessionShare.findFirst select.
            const ownerGet = await observeQueries(() =>
                app.inject({ method: 'GET', url: `${reviewUrl}?artifactId=${artifactId}`, headers: ownerHeaders }),
            );
            expect(ownerGet.result.statusCode, ownerGet.result.body).toBe(200);
            assertLeanPublicShareSelect(ownerGet.queries, 'findFirst');
            expect(ownerGet.result.json().comments).toEqual([
                expect.objectContaining({ id: guestCommentId, author: 'guest', hidden: false }),
            ]);

            // 2) POST /review-comments (owner reply) uses lean PublicSessionShare.findFirst select.
            const ownerReply = await observeQueries(() =>
                app.inject({
                    method: 'POST',
                    url: reviewUrl,
                    headers: ownerHeaders,
                    payload: {
                        artifactId,
                        comment: {
                            localId: randomUUID(),
                            replyTo: guestCommentId,
                            content: {
                                t: 'plain',
                                v: { v: 1, parts: [{ t: 'text', text: 'Updated!' }], publicReview: { name: 'Owner' } },
                            },
                        },
                    },
                }),
            );
            expect(ownerReply.result.statusCode, ownerReply.result.body).toBe(200);
            assertLeanPublicShareSelect(ownerReply.queries, 'findFirst');

            // 3) PATCH /review-comments/:commentId (moderation) uses lean PublicSessionShare.findFirst select.
            const ownerPatch = await observeQueries(() =>
                app.inject({
                    method: 'PATCH',
                    url: `${reviewUrl}/${guestCommentId}`,
                    headers: ownerHeaders,
                    payload: { artifactId, hidden: true },
                }),
            );
            expect(ownerPatch.result.statusCode, ownerPatch.result.body).toBe(200);
            assertLeanPublicShareSelect(ownerPatch.queries, 'findFirst');

            // 4) DELETE /review-comments/:commentId uses lean PublicSessionShare.findFirst select.
            const ownerDelete = await observeQueries(() =>
                app.inject({
                    method: 'DELETE',
                    url: `${reviewUrl}/${guestCommentId}`,
                    headers: ownerHeaders,
                    payload: { artifactId },
                }),
            );
            expect(ownerDelete.result.statusCode, ownerDelete.result.body).toBe(200);
            assertLeanPublicShareSelect(ownerDelete.queries, 'findFirst');

            // 5) PATCH /v1/public-shares/:shareId (settings update) still works and preserves tokenHash.
            const updatedShare = await app.inject({
                method: 'PATCH',
                url: `/v1/public-shares/${publicShare.id}`,
                headers: ownerHeaders,
                payload: { artifactId, commentMode: 'view_only', commentVisibility: 'everyone' },
            });
            expect(updatedShare.statusCode, updatedShare.body).toBe(200);
            expect(updatedShare.json()).toMatchObject({
                publicShare: { id: publicShare.id, commentMode: 'view_only', commentVisibility: 'everyone' },
            });
            const storedShare = await db.publicSessionShare.findUniqueOrThrow({ where: { id: publicShare.id } });
            expect(Buffer.from(storedShare.tokenHash)).toEqual(createHash('sha256').update(lookupId).digest());

            // 6) Foreign owner and revoked share denial parity.
            expect((await app.inject({ method: 'GET', url: `${reviewUrl}?artifactId=${artifactId}`, headers: outsiderHeaders })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'PATCH',
                url: `${reviewUrl}/${guestCommentId}`,
                headers: outsiderHeaders,
                payload: { artifactId, hidden: false },
            })).statusCode).toBe(404);
            expect((await app.inject({ method: 'DELETE', url: `/v1/public-shares/${publicShare.id}`, headers: ownerHeaders })).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `${reviewUrl}?artifactId=${artifactId}`, headers: ownerHeaders })).statusCode).toBe(403);
        });
    });
});
