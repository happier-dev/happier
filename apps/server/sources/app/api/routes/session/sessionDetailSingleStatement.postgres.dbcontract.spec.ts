import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from 'privacy-kit';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { encodeSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { parseAccountStoredContentCompatibilityHttpHeadersV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { decodeBase64 } from 'privacy-kit';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';

import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { evaluateAccountStoredContentCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { readDiscussionAttention } from '@/app/discussions/attentionFacts';
import { registerSessionListingRoutes, tryReadSessionBatchPostgresSingleStatement } from './registerSessionListingRoutes';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';
import { registerDiscussionRoutes } from '../discussions/registerDiscussionRoutes';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'Session detail & discussion attention single-statement PG17 MVCC reads',
    () => {
        beforeAll(async () => {
            if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            vi.stubEnv('HAPPIER_FEATURE_SESSIONS__CONVERSATIONS_ENABLED', '1');
            initDbPostgres();
            await db.$connect();
        });

        afterAll(async () => {
            await shutdownDbClient();
            vi.unstubAllEnvs();
        });

        it('serves GET /v2/sessions/:sessionId in tx=0, sql=1, orm=1 for owner, direct-shared, E2EE, pending run targets, turns, and stranger/missing 404', async () => {
            const ownerKeys = tweetnacl.box.keyPair();
            const viewerKeys = tweetnacl.box.keyPair();
            const owner = await db.account.create({
                data: {
                    encryptionMode: 'e2ee',
                    name: 'Owner User',
                    username: `owner-${randomUUID().slice(0, 8)}`,
                    ...createSignedAccountContentBinding(ownerKeys.publicKey),
                },
            });
            const viewer = await db.account.create({
                data: {
                    publicKey: randomUUID(),
                    encryptionMode: 'plain',
                    name: 'Viewer User',
                    username: `viewer-${randomUUID().slice(0, 8)}`,
                },
            });
            const stranger = await db.account.create({
                data: {
                    publicKey: randomUUID(),
                    encryptionMode: 'plain',
                    name: 'Stranger User',
                    username: `stranger-${randomUUID().slice(0, 8)}`,
                },
            });
            const ownerMetadataV1 = encodeSessionOwnerMetadataEnvelopeV1(
                sealSessionOwnerMetadataEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: { type: 'dataKey', machineKey: ownerKeys.secretKey },
                    randomBytes,
                    ownerMetadata: { v: 1 },
                }),
            );
            const e2eeSession = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: randomUUID(),
                    encryptionMode: 'e2ee',
                    metadata: 'opaque-e2ee-metadata',
                    metadataVersion: 2,
                    metadataLayoutVersion: 1,
                    ownerMetadata: ownerMetadataV1,
                    agentState: 'opaque-agent-state',
                    agentStateVersion: 1,
                    seq: 5,
                    pendingVersion: 1,
                    pendingCount: 0,
                    responsibleAccountId: viewer.id,
                    latestTurnId: 'turn-failed-1',
                    latestTurnStatus: 'failed',
                    latestTurnStatusObservedAt: 1_700_000_000_000n,
                },
            });
            const ownerDek = Buffer.from([1, ...randomBytes(32)]);
            const viewerDek = Buffer.from([1, ...randomBytes(32)]);
            await db.sessionDataKeyEnvelope.createMany({
                data: [
                    { sessionId: e2eeSession.id, recipientAccountId: owner.id, encryptedDataKey: ownerDek },
                    { sessionId: e2eeSession.id, recipientAccountId: viewer.id, encryptedDataKey: viewerDek },
                ],
            });
            const directGrant = await db.sessionGrant.create({
                data: {
                    principalKind: 'account',
                    sessionId: e2eeSession.id,
                    createdByAccountId: owner.id,
                    accountId: viewer.id,
                    accessLevel: 'edit',
                    canApprovePermissions: true,
                },
            });
            await db.accountSessionReadState.create({
                data: {
                    accountId: owner.id,
                    sessionId: e2eeSession.id,
                    lastViewedSessionSeq: 3,
                    unreadSince: new Date('2026-12-01T00:00:00.000Z'),
                },
            });
            await db.sessionPin.create({
                data: { accountId: owner.id, sessionId: e2eeSession.id },
            });
            await db.sessionTurn.createMany({
                data: [
                    {
                        sessionId: e2eeSession.id,
                        turnId: 'turn-ok-1',
                        status: 'completed',
                        startedAt: 1_700_000_000_000n,
                        updatedAt: 1_700_000_000_100n,
                        terminalAt: 1_700_000_000_100n,
                        rollbackState: 'eligible',
                        transcriptAnchorsJson: JSON.stringify({
                            v: 1,
                            startUserMessageSeq: 1,
                            startSeqInclusive: 1,
                            endSeqInclusive: 2,
                        }),
                    },
                    {
                        sessionId: e2eeSession.id,
                        turnId: 'turn-failed-1',
                        status: 'failed',
                        startedAt: 1_700_000_000_200n,
                        updatedAt: 1_700_000_000_300n,
                        terminalAt: 1_700_000_000_300n,
                        transcriptAnchorsJson: JSON.stringify({
                            v: 1,
                            startUserMessageSeq: 3,
                            startSeqInclusive: 3,
                            endSeqInclusive: 4,
                        }),
                    },
                ],
            });
            await db.sessionPendingMessage.create({
                data: {
                    sessionId: e2eeSession.id,
                    localId: 'run-pending-1',
                    targetExecutionRunId: 'run_single_stmt_1',
                    position: 0,
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'encrypted', c: 'ciphertext' },
                    requestedAction: { v: 1, kind: 'enqueue' },
                    status: 'queued',
                },
            });
            await db.sessionPendingMessage.createMany({ data: [viewer.id, owner.id, null].map((authorAccountId, index) => ({
                sessionId: e2eeSession.id, localId: `main-pending-${index}`, position: index + 1, messageRole: 'user', authorAccountId,
                content: { t: 'encrypted', c: 'ciphertext' }, requestedAction: { v: 1, kind: 'enqueue' }, status: 'queued' })) });
            // An answer that waits for the computer is nobody's waiting message.
            await db.sessionPendingMessage.create({ data: { sessionId: e2eeSession.id, localId: 'waiting-answer', position: 4, authorAccountId: viewer.id,
                content: { t: 'encrypted', c: 'ciphertext' }, requestedAction: { v: 3, kind: 'respond_to_agent' }, status: 'queued' } });
            await db.session.update({ where: { id: e2eeSession.id }, data: { pendingCount: 4 } });
            const reviewAutomation = await db.automation.create({
                data: { accountId: owner.id, name: 'Review', templateCiphertext: '{}' },
            });
            const reviewTime = new Date();
            await db.automationRun.createMany({ data: (['interrupted', 'cancelled'] as const).map(state => ({
                accountId: owner.id,
                linkedAccountId: owner.id,
                automationId: reviewAutomation.id,
                state,
                ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                    kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId: randomUUID(), triggerRevision: 1,
                    occurredAt: reviewTime.getTime(), occurrenceKey: randomBytes(32).toString('base64url'),
                    evidence: { event: 'parentTurnCompleted', sourceSessionId: e2eeSession.id, sourceTurnId: randomUUID(),
                        policy: { kind: 'everyMatch' } },
                })),
                scheduledAt: reviewTime,
                dueAt: reviewTime,
            })) });

            const plainSession = await db.session.create({
                data: {
                    accountId: viewer.id,
                    tag: randomUUID(),
                    encryptionMode: 'plain',
                    metadata: '{}',
                    metadataLayoutVersion: 0,
                },
            });

            try {
                await withAuthenticatedTestApp(app => {
                    registerSessionListingRoutes(app);
                    registerSessionReadBatchRoute(app);
                }, async app => {
                    const ownerHeaders = {
                        'x-test-user-id': owner.id,
                        'x-happier-account-stored-content-protocol': '4',
                    };
                    const viewerHeaders = {
                        'x-test-user-id': viewer.id,
                        'x-happier-account-stored-content-protocol': '4',
                    };
                    const strangerHeaders = {
                        'x-test-user-id': stranger.id,
                        'x-happier-account-stored-content-protocol': '4',
                    };

                    // Warmup
                    const warmup = await app.inject({
                        method: 'GET',
                        url: `/v2/sessions/${e2eeSession.id}?accessProjectionVersion=1`,
                        headers: ownerHeaders,
                    });
                    expect(warmup.statusCode, warmup.body).toBe(200);

                    // 1. Owner E2EE session (accessProjectionVersion=1)
                    const { result: ownerRes, summary: ownerSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'GET',
                            url: `/v2/sessions/${e2eeSession.id}?accessProjectionVersion=1`,
                            headers: ownerHeaders,
                        }),
                    );
                    expect(ownerRes.statusCode, ownerRes.body).toBe(200);
                    expect(ownerRes.json()).toMatchObject({
                        session: {
                            id: e2eeSession.id,
                            encryptionMode: 'e2ee',
                            dataEncryptionKey: encodeBase64(ownerDek),
                            metadataLayoutVersion: 1,
                            agentState: 'opaque-agent-state',
                            pendingExecutionRunIds: ['run_single_stmt_1'],
                            pendingFromOthersCount: 1,
                            rollbackEligibleTurnStarts: [1],
                            hasOtherNamedCollaborator: true,
                            responsibleAccountId: viewer.id,
                            responsibleAccount: { accountId: viewer.id, name: 'Viewer User' },
                            receivedRuleCount: 0,
                            pendingReviewRuns: 1,
                            viewer: {
                                relevance: {
                                    relevant: true,
                                    reasons: ['owned_by_me', 'pinned_by_me'],
                                },
                            },
                        },
                    });
                    expect(ownerSql?.txCount).toBe(0);
                    expect(ownerSql?.sqlCount).toBe(1);
                    expect(ownerSql?.ormCount).toBe(1);

                    // 2. Direct-shared viewer (E2EE, metadataLayoutVersion=1, agentState redacted)
                    const { result: viewerRes, summary: viewerSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'GET',
                            url: `/v2/sessions/${e2eeSession.id}?accessProjectionVersion=1`,
                            headers: viewerHeaders,
                        }),
                    );
                    expect(viewerRes.statusCode, viewerRes.body).toBe(200);
                    expect(viewerRes.json()).toMatchObject({
                        session: {
                            id: e2eeSession.id,
                            encryptionMode: 'e2ee',
                            dataEncryptionKey: encodeBase64(viewerDek),
                            agentState: null,
                            share: { accessLevel: 'edit', canApprovePermissions: true },
                            effectiveAccess: { level: 'edit' },
                            hasOtherNamedCollaborator: true,
                        },
                    });
                    expect(viewerRes.json().session).not.toHaveProperty('ownerMetadata');
                    expect(viewerRes.json().session).not.toHaveProperty('pendingFromOthersCount');
                    expect(viewerSql?.txCount).toBe(0);
                    expect(viewerSql?.sqlCount).toBe(1);
                    expect(viewerSql?.ormCount).toBe(1);

                    // 3. Stranger gets 404 in tx=0, sql=1, orm=1
                    const { result: strangerRes, summary: strangerSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'GET',
                            url: `/v2/sessions/${e2eeSession.id}?accessProjectionVersion=1`,
                            headers: strangerHeaders,
                        }),
                    );
                    expect(strangerRes.statusCode).toBe(404);
                    expect(strangerRes.json()).toEqual({ error: 'Session not found' });
                    expect(strangerSql?.txCount).toBe(0);
                    expect(strangerSql?.sqlCount).toBe(1);
                    expect(strangerSql?.ormCount).toBe(1);

                    // 4. Missing session gets 404 in tx=0, sql=1, orm=1
                    const { result: missingRes, summary: missingSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'GET',
                            url: `/v2/sessions/missing-${randomUUID()}?accessProjectionVersion=1`,
                            headers: ownerHeaders,
                        }),
                    );
                    expect(missingRes.statusCode).toBe(404);
                    expect(missingSql?.txCount).toBe(0);
                    expect(missingSql?.sqlCount).toBe(1);
                    expect(missingSql?.ormCount).toBe(1);

                    // 5. POST /v2/sessions/read-batch multi-session batch (owned + shared + stranger + missing + turns)
                    // Warm up one read-batch call so PostgreSQL's one-time SHOW statement_timeout cache is primed.
                    await app.inject({
                        method: 'POST',
                        url: '/v2/sessions/read-batch',
                        headers: viewerHeaders,
                        payload: {
                            sessionIds: [plainSession.id],
                            accessProjectionVersion: 1,
                            includeTurns: false,
                        },
                    });
                    const { result: batchRes, summary: batchSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'POST',
                            url: '/v2/sessions/read-batch',
                            headers: viewerHeaders,
                            payload: {
                                sessionIds: [plainSession.id, e2eeSession.id, 'missing-batch-id', plainSession.id],
                                accessProjectionVersion: 1,
                                includeTurns: true,
                            },
                        }),
                    );
                    expect(batchRes.statusCode, batchRes.body).toBe(200);
                    const batchBody = SessionReadBatchResponseV1Schema.parse(batchRes.json());
                    expect(batchBody.results.map(r => r.detail?.status)).toEqual([200, 200, 404, 200]);
                    expect(batchBody.results[1]?.turns).toMatchObject({
                        status: 200,
                        body: {
                            sessionId: e2eeSession.id,
                            latestTurnId: 'turn-failed-1',
                            turns: [
                                { turnId: 'turn-ok-1', status: 'completed' },
                                { turnId: 'turn-failed-1', status: 'failed' },
                            ],
                        },
                    });
                    // readSessionDetails + turns now take 1 SQL inside read-batch's existing snapshot
                    // (plus 1 SQL for ruleProjection in registerSessionReadBatchRoute -> 2 ORM total!).
                    expect(batchSql?.ormCount).toBeLessThanOrEqual(2);

                    // 5b. Exported tryReadSessionBatchPostgresSingleStatement runs in tx=0, sql=1, orm=1
                    // and matches the full POST /v2/sessions/read-batch projection byte-for-byte.
                    const { result: singleBatch, summary: singleBatchSql } = await captureSqlTelemetry(() =>
                        tryReadSessionBatchPostgresSingleStatement({
                            userId: viewer.id,
                            sessionIds: [plainSession.id, e2eeSession.id, 'missing-batch-id', plainSession.id],
                            authentication: createPresentUserSessionAccessAuthentication(),
                            accessProjectionVersion: 1,
                            storedContentCompatibility: evaluateAccountStoredContentCompatibility(
                                parseAccountStoredContentCompatibilityHttpHeadersV1({
                                    'x-happier-account-stored-content-protocol': '4',
                                }),
                            ),
                            includeTurns: true,
                        }),
                    );
                    expect(singleBatch).not.toBeNull();
                    expect(singleBatchSql?.txCount).toBe(0);
                    expect(singleBatchSql?.sqlCount).toBe(1);
                    expect(singleBatchSql?.ormCount).toBe(1);
                    expect(singleBatch?.details.get(plainSession.id)).toMatchObject({
                        status: 'fulfilled',
                        value: { status: 200, body: { session: { id: plainSession.id } } },
                    });
                    expect(singleBatch?.details.get(e2eeSession.id)).toMatchObject({
                        status: 'fulfilled',
                        value: {
                            status: 200,
                            body: {
                                session: {
                                    id: e2eeSession.id,
                                    dataEncryptionKey: encodeBase64(viewerDek),
                                    agentState: null,
                                },
                            },
                        },
                    });
                    expect(singleBatch?.details.get('missing-batch-id')).toEqual({
                        status: 'fulfilled',
                        value: { status: 404, body: { error: 'Session not found' } },
                    });
                    expect(singleBatch?.turnResults?.get(e2eeSession.id)).toMatchObject({
                        status: 'fulfilled',
                        value: batchBody.results[1]?.turns,
                    });
                    expect(singleBatch?.ruleProjection?.receiverCounts).toBeInstanceOf(Map);
                    expect(singleBatch?.ruleProjection?.boundaries.size).toBe(0);

                    // 6. Revoking direct grant takes effect immediately on next request
                    await db.sessionGrant.delete({ where: { id: directGrant.id } });
                    const { result: revokedRes, summary: revokedSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'GET',
                            url: `/v2/sessions/${e2eeSession.id}?accessProjectionVersion=1`,
                            headers: viewerHeaders,
                        }),
                    );
                    expect(revokedRes.statusCode).toBe(404);
                    expect(revokedSql?.txCount).toBe(0);
                    expect(revokedSql?.sqlCount).toBe(1);
                });
            } finally {
                void viewerKeys;
                await db.session.deleteMany({ where: { id: { in: [e2eeSession.id, plainSession.id] } } });
                await db.account.deleteMany({ where: { id: { in: [owner.id, viewer.id, stranger.id] } } });
            }
        });

        it('serves GET /v1/discussions/attention in tx=0, sql=1, orm=1 when caught up, while preserving unread, open proposal, and keyless incomplete fallback parity', async () => {
            const ownerKeys = tweetnacl.box.keyPair();
            const plainUser = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', tokenEpoch: 3 },
            });
            const otherUser = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            });
            const e2eeUser = await db.account.create({
                data: {
                    encryptionMode: 'e2ee',
                    ...createSignedAccountContentBinding(ownerKeys.publicKey),
                },
            });
            const [suiteTag, suiteSpec] = Object.entries(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES)[0]!;
            const e2eeKeyBytes = Buffer.from([Number(suiteTag), ...randomBytes(suiteSpec.bytes - 1)]);
            const e2eeDiscussion = await db.discussion.create({
                data: {
                    ownerAccountId: e2eeUser.id,
                    encryptionMode: 'e2ee',
                    dataEncryptionKey: e2eeKeyBytes,
                    creationLocalId: randomUUID(),
                    creationEqualityEvidenceV1: { v: 1 },
                    titleContent: { t: 'encrypted', c: 'title' },
                    lastMessageAt: new Date(),
                },
            });
            const plainDiscussion = await db.discussion.create({
                data: {
                    ownerAccountId: plainUser.id,
                    encryptionMode: 'plain',
                    dataEncryptionKey: Buffer.from(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                    creationLocalId: randomUUID(),
                    creationEqualityEvidenceV1: { v: 1 },
                    titleContent: { t: 'plain', v: { v: 1, title: 'Plain discussion' } },
                    messageSeq: 1,
                    lastMessageAt: new Date(),
                },
            });
            await db.discussionReadState.create({
                data: { discussionId: plainDiscussion.id, accountId: plainUser.id, lastReadSeq: 1 },
            });
            await db.discussionMessage.create({
                data: {
                    discussionId: plainDiscussion.id,
                    localId: 'msg-read-1',
                    requestEqualityEvidenceV1: { v: 1 },
                    seq: 1,
                    authorAccountId: otherUser.id,
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'already read' }] } },
                },
            });

            try {
                await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
                    // Warmup
                    const warmup = await app.inject({
                        method: 'GET',
                        url: '/v1/discussions/attention',
                        headers: { 'x-test-user-id': plainUser.id },
                    });
                    expect(warmup.statusCode, warmup.body).toBe(200);

                    // 1. Plain user caught up: service hits tx=0, sql=1, orm=1; HTTP route hits tx=0 (+ optional feature-gate read)
                    const { result: plainSvcRes, summary: plainSvcSql } = await captureSqlTelemetry(() =>
                        readDiscussionAttention({
                            actorAccountId: plainUser.id,
                            authentication: createPresentUserSessionAccessAuthentication(),
                        }),
                    );
                    expect(plainSvcRes).toEqual({ ok: true, value: { discussions: [], nextCursor: null, incomplete: false } });
                    expect(plainSvcSql?.txCount).toBe(0);
                    expect(plainSvcSql?.sqlCount).toBe(1);
                    expect(plainSvcSql?.ormCount).toBe(1);

                    const { result: plainRes, summary: plainSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'GET',
                            url: '/v1/discussions/attention',
                            headers: { 'x-test-user-id': plainUser.id },
                        }),
                    );
                    expect(plainRes.statusCode, plainRes.body).toBe(200);
                    expect(plainRes.json()).toEqual({ discussions: [], nextCursor: null, incomplete: false });
                    expect(plainSql?.txCount).toBe(0);
                    expect(plainSql?.sqlCount).toBeLessThanOrEqual(2);
                    expect(plainSql?.ormCount).toBeLessThanOrEqual(2);

                    // 2. E2EE user with caught-up valid E2EE discussion -> tx=0, sql=1, orm=1
                    const { result: e2eeSvcRes, summary: e2eeSvcSql } = await captureSqlTelemetry(() =>
                        readDiscussionAttention({
                            actorAccountId: e2eeUser.id,
                            authentication: createPresentUserSessionAccessAuthentication(),
                        }),
                    );
                    expect(e2eeSvcRes).toEqual({ ok: true, value: { discussions: [], nextCursor: null, incomplete: false } });
                    expect(e2eeSvcSql?.txCount).toBe(0);
                    expect(e2eeSvcSql?.sqlCount).toBe(1);
                    expect(e2eeSvcSql?.ormCount).toBe(1);

                    const { result: e2eeRes, summary: e2eeSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'GET',
                            url: '/v1/discussions/attention',
                            headers: { 'x-test-user-id': e2eeUser.id },
                        }),
                    );
                    expect(e2eeRes.statusCode, e2eeRes.body).toBe(200);
                    expect(e2eeRes.json()).toEqual({ discussions: [], nextCursor: null, incomplete: false });
                    expect(e2eeSql?.txCount).toBe(0);
                    expect(e2eeSql?.sqlCount).toBeLessThanOrEqual(2);
                    expect(e2eeSql?.ormCount).toBeLessThanOrEqual(2);

                    // 3. Stale tokenEpoch -> tx=0, sql=1, orm=1, empty
                    const { result: staleRes, summary: staleSql } = await captureSqlTelemetry(() =>
                        readDiscussionAttention({
                            actorAccountId: plainUser.id,
                            authentication: { ...createPresentUserSessionAccessAuthentication(), tokenEpoch: 999 },
                        }),
                    );
                    expect(staleRes).toEqual({ ok: true, value: { discussions: [], nextCursor: null, incomplete: false } });
                    expect(staleSql?.txCount).toBe(0);
                    expect(staleSql?.sqlCount).toBe(1);
                    expect(staleSql?.ormCount).toBe(1);

                    // 4. New unread message -> seamlessly falls back and surfaces unread occurrence
                    await db.discussionMessage.create({
                        data: {
                            discussionId: plainDiscussion.id,
                            localId: 'msg-unread-2',
                            requestEqualityEvidenceV1: { v: 1 },
                            seq: 2,
                            authorAccountId: otherUser.id,
                            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'unread update' }] } },
                        },
                    });
                    await db.discussion.update({
                        where: { id: plainDiscussion.id },
                        data: { messageSeq: 2, lastMessageAt: new Date() },
                    });
                    const unreadRes = await app.inject({
                        method: 'GET',
                        url: '/v1/discussions/attention',
                        headers: { 'x-test-user-id': plainUser.id },
                    });
                    expect(unreadRes.statusCode, unreadRes.body).toBe(200);
                    expect(unreadRes.json()).toMatchObject({
                        discussions: [{ discussion: { id: plainDiscussion.id }, occurrences: [{ type: 'update' }] }],
                        incomplete: false,
                    });

                    // 5. Shared E2EE discussion without recipient envelope -> seamlessly falls back with incomplete: true
                    await db.discussionReadState.update({
                        where: { discussionId_accountId: { discussionId: plainDiscussion.id, accountId: plainUser.id } },
                        data: { lastReadSeq: 2 },
                    });
                    await db.discussionGrant.create({
                        data: {
                            principalKind: 'account',
                            discussionId: e2eeDiscussion.id,
                            accountId: plainUser.id,
                            createdByAccountId: e2eeUser.id,
                            accessLevel: 'view',
                        },
                    });
                    const keylessRes = await app.inject({
                        method: 'GET',
                        url: '/v1/discussions/attention',
                        headers: { 'x-test-user-id': plainUser.id },
                    });
                    expect(keylessRes.statusCode, keylessRes.body).toBe(200);
                    expect(keylessRes.json()).toEqual({ discussions: [], nextCursor: null, incomplete: true });
                });
            } finally {
                await db.discussion.deleteMany({ where: { id: { in: [e2eeDiscussion.id, plainDiscussion.id] } } });
                await db.account.deleteMany({ where: { id: { in: [plainUser.id, otherUser.id, e2eeUser.id] } } });
            }
        });
    },
);
