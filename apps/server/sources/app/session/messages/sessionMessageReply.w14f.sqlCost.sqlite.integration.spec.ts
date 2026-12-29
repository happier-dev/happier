import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { eventRouter } from '@/app/events/eventRouter';
import {
    projectSessionInputRepliesFromTurnInTx,
    readSessionMessageRepliesInTx,
    withdrawDiscussionInputRepliesInTx,
} from './sessionMessageReply';

const authentication = createPresentUserSessionAccessAuthentication();

describe('sessionMessageReply cross-session SQL cost contract (W14-F)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w14f-reply-cost-',
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.discussionParticipant.deleteMany(),
            () => db.discussionMessage.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.sessionPendingMessage.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('batches sourceSession currentness and returnExecutionRunId across N distinct cross-session replies in O(1) SQL', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const N = 20;
        const requests: Array<{ sessionId: string; localId: string }> = [];

        for (let i = 0; i < N; i += 1) {
            const sourceSession = await db.session.create({
                data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 2 },
            });
            const targetSession = await db.session.create({
                data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 1 },
            });
            const sourceTurnId = `turn-src-${i}`;
            const sourceInputId = `src-input-${i}`;
            const targetLocalId = `tgt-reply-${i}`;

            await db.sessionTurn.create({
                data: {
                    sessionId: sourceSession.id,
                    turnId: sourceTurnId,
                    status: 'in_progress',
                    initiator: 'user',
                    workDepth: 0,
                    startedAt: BigInt(Date.now()),
                    updatedAt: BigInt(Date.now()),
                },
            });
            await db.sessionMessage.create({
                data: {
                    sessionId: sourceSession.id,
                    seq: 1,
                    localId: sourceInputId,
                    messageRole: 'user',
                    acceptedTurnId: sourceTurnId,
                    targetExecutionRunId: i % 2 === 0 ? `exec-run-${i}` : null,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'source prompt' } } },
                },
            });
            await db.sessionPendingMessage.create({
                data: {
                    sessionId: targetSession.id,
                    localId: targetLocalId,
                    position: 0,
                    status: 'queued',
                    messageRole: 'user',
                    authorAccountId: account.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'delegated work' } } },
                    replyDisposition: 'return_pending',
                    replySourceSessionId: sourceSession.id,
                    replySourceTurnId: sourceTurnId,
                    requestedAction: { v: 1, kind: 'enqueue' },
                    replyProgress: {
                        v: 1,
                        mode: 'return',
                        disposition: 'return_pending',
                        sourceSession: {
                            sourceSessionId: sourceSession.id,
                            sourceTurnId,
                            sourceInputId,
                            via: 'action',
                        },
                        outcome: { kind: 'terminal_no_result' },
                    },
                },
            });
            requests.push({ sessionId: targetSession.id, localId: targetLocalId });
        }

        // Warm up SQLite read client before measuring steady-state cost.
        await inReadSnapshot((tx) => readSessionMessageRepliesInTx(tx, { accountId: account.id, requests: requests.slice(0, 1), authentication }));

        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => readSessionMessageRepliesInTx(tx, { accountId: account.id, requests, authentication })),
        );

        expect(result).toHaveLength(N);
        for (let i = 0; i < N; i += 1) {
            const entry = result[i]!;
            expect(entry.reply.status).toBe('available');
            if (entry.reply.status === 'available') {
                if (i % 2 === 0) {
                    expect(entry.reply.returnRecipient).toEqual({ kind: 'execution_run', runId: `exec-run-${i}` });
                } else {
                    expect(entry.reply.returnRecipient).toBeUndefined();
                }
            }
        }

        // Before optimization: 3N+ per-source queries (~65+ ORM calls for N=20).
        // After batching: O(1) set queries across sessions/turns/messages (<= 16 ORM calls).
        expect(summary?.ormCount ?? Infinity).toBeLessThanOrEqual(16);
    });

    it('batches observer and discussion reply original reads in O(1) SELECTs during turn settlement and discussion withdrawal', async () => {
        vi.spyOn(eventRouter, 'emitEphemeral').mockImplementation(() => undefined);
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sourceSession = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 2 },
        });
        const sourceTurnId = 'source-turn-main';
        await db.sessionTurn.create({
            data: {
                sessionId: sourceSession.id,
                turnId: sourceTurnId,
                status: 'completed',
                initiator: 'user',
                workDepth: 0,
                startedAt: BigInt(Date.now()),
                terminalAt: BigInt(Date.now()),
                updatedAt: BigInt(Date.now()),
            },
        });

        const M = 20;
        const observerTargetIds: Array<{ sessionId: string; localId: string }> = [];
        for (let i = 0; i < M; i += 1) {
            const targetSession = await db.session.create({
                data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 1 },
            });
            const localId = `obs-${i}`;
            const progress = {
                v: 1,
                mode: i % 2 === 0 ? 'return' : 'wait',
                disposition: 'observing',
                sourceSession: { sourceSessionId: sourceSession.id, sourceTurnId, via: 'action' },
            };
            if (i % 2 === 0) {
                await db.sessionPendingMessage.create({
                    data: {
                        sessionId: targetSession.id,
                        localId,
                        position: 0,
                        status: 'queued',
                        messageRole: 'user',
                        authorAccountId: account.id,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'obs' } } },
                        replyDisposition: 'observing',
                        requestedAction: { v: 1, kind: 'enqueue' },
                        replySourceSessionId: sourceSession.id,
                        replySourceTurnId: sourceTurnId,
                        replyProgress: progress,
                    },
                });
            } else {
                await db.sessionMessage.create({
                    data: {
                        sessionId: targetSession.id,
                        seq: 1,
                        localId,
                        messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'obs' } } },
                        replyDisposition: 'observing',
                        replySourceSessionId: sourceSession.id,
                        replySourceTurnId: sourceTurnId,
                        replyProgress: progress,
                    },
                });
            }
            observerTargetIds.push({ sessionId: targetSession.id, localId });
        }

        const { summary: turnSummary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                projectSessionInputRepliesFromTurnInTx(tx, {
                    sessionId: sourceSession.id,
                    turnId: sourceTurnId,
                    status: 'completed',
                    transcriptAnchorsJson: null,
                    lastRuntimeIssueJson: null,
                }),
            ),
        );

        // Verify all M observers transitioned cleanly.
        const releasedPending = await db.sessionPendingMessage.count({ where: { replyDisposition: 'return_pending' } });
        const releasedMessages = await db.sessionMessage.count({ where: { replyDisposition: 'released' } });
        expect(releasedPending).toBe(M / 2);
        expect(releasedMessages).toBe(M / 2);

        // Before optimization: 2*M per-observer readOriginal SELECTs + M CAS updates (~65+ ORM calls).
        // After optimization: 1 batched readOriginals (2 SELECTs) + M CAS updates (<= 30 ORM calls total).
        expect(turnSummary?.ormCount ?? Infinity).toBeLessThanOrEqual(30);

        // Now verify withdrawDiscussionInputRepliesInTx batches original reads across K participant replies.
        const discussion = await db.discussion.create({
            data: {
                ownerAccountId: account.id,
                createdByAccountId: account.id,
                encryptionMode: 'plain',
                dataEncryptionKey: new Uint8Array(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                titleContent: { t: 'plain', v: { v: 1, title: 'Batch withdrawal discussion' } },
                lastMessageAt: new Date(),
            },
        });
        const participantSession = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 1 },
        });
        await db.discussionParticipant.create({
            data: {
                discussionId: discussion.id,
                participantSlotId: randomUUID(),
                sessionId: participantSession.id,
                answerPolicy: 'always_answer',
            },
        });
        const K = 15;
        for (let i = 0; i < K; i += 1) {
            await db.sessionPendingMessage.create({
                data: {
                    sessionId: participantSession.id,
                    localId: `disc-reply-${i}`,
                    position: i,
                    status: 'queued',
                    messageRole: 'user',
                    authorAccountId: account.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'question' } } },
                    replyDisposition: 'return_pending',
                    requestedAction: { v: 1, kind: 'enqueue' },
                    replyProgress: {
                        v: 1,
                        mode: 'return',
                        disposition: 'return_pending',
                        discussion: {
                            discussionId: discussion.id,
                            messageId: `msg-${i}`,
                            participantSessionId: participantSession.id,
                            throughSeq: i + 1,
                        },
                    },
                },
            });
        }

        const { summary: withdrawSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => withdrawDiscussionInputRepliesInTx(tx, { discussionId: discussion.id })),
        );

        const releasedDiscussion = await db.sessionPendingMessage.count({
            where: { sessionId: participantSession.id, replyDisposition: 'released' },
        });
        expect(releasedDiscussion).toBe(K);

        // Before optimization: 2*K per-row readOriginal SELECTs + K updates (~48+ ORM calls).
        // After optimization: 1 batched readOriginals (2 SELECTs) + K updates (<= 24 ORM calls total).
        expect(withdrawSummary?.ormCount ?? Infinity).toBeLessThanOrEqual(24);
    });
});
