import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import type { StrictSessionStoredMessageContentEnvelope } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { inviteDiscussionParticipant } from './accessService';
import { createDiscussion, postDiscussionMessage } from './mutations';

const authentication = createPresentUserSessionAccessAuthentication();
const body = (text: string): StrictSessionStoredMessageContentEnvelope => ({
    t: 'plain',
    v: { v: 1, parts: [{ t: 'text', text }] },
});

function countTableSelects(statements: readonly string[], table: string): number {
    const pattern = new RegExp(`^SELECT\\b[\\s\\S]*\\bFROM\\s+(?:["\`]?main["\`]?\\.)?["\`]?${table}["\`]?\\b`, 'i');
    return statements.filter(query => pattern.test(query)).length;
}

describe('Discussion mutation SQL cost contracts (Blueprint A / R2-BE-4)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-discussion-mutation-costs-',
            initAuth: false,
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function withSqlCounter<T>(run: (measure: <R>(label: string, fn: () => Promise<R>) => Promise<{ result: R; statements: string[] }>) => Promise<T>): Promise<T> {
        const statements: string[] = [];
        const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        onDbClientQuery(client, event => statements.push(event.query));
        await client.$connect();
        const original = db.$transaction;
        db.$transaction = new Proxy(original, {
            apply(_target, _receiver, args) {
                return Reflect.apply(client.$transaction, client, args);
            },
        });
        try {
            return await run(async (label, fn) => {
                statements.length = 0;
                const result = await fn();
                const captured = [...statements];
                console.info('DISCUSSION_MUTATION_SQL_COST', JSON.stringify({
                    label,
                    total: captured.length,
                    discussionSelects: countTableSelects(captured, 'Discussion'),
                    messageSelects: countTableSelects(captured, 'DiscussionMessage'),
                    userKvSelects: countTableSelects(captured, 'UserKVStore'),
                    sessionSelects: countTableSelects(captured, 'Session'),
                    sessionGrantSelects: countTableSelects(captured, 'SessionGrant'),
                }));
                return { result, statements: captured };
            });
        } finally {
            db.$transaction = original;
            await client.$disconnect();
        }
    }

    it('keeps postDiscussionMessage SQL bounded and Discussion reads O(1) across 1 to 5 addressed sessions', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.userRelationship.createMany({
            data: [
                { fromUserId: owner.id, toUserId: member.id, status: 'friend' },
                { fromUserId: member.id, toUserId: owner.id, status: 'friend' },
            ],
        });
        const created = await createDiscussion({
            authentication,
            actorAccountId: owner.id,
            request: {
                creationLocalId: randomUUID(),
                titleContent: { t: 'plain', v: { v: 1, title: 'Blueprint A post costs' } },
                participants: [{ kind: 'account', accountId: member.id }],
                firstMessage: { localId: randomUUID(), content: body('First'), mentionedAccountIds: [] },
            },
        });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;

        const sessions = await Promise.all(Array.from({ length: 5 }, () =>
            db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } }),
        ));
        for (const session of sessions) {
            const invited = await inviteDiscussionParticipant({
                authentication,
                actorAccountId: owner.id,
                discussionId,
                request: { participant: { kind: 'session', sessionId: session.id } },
            });
            expect(invited).toMatchObject({ ok: true });
        }

        await withSqlCounter(async measure => {
            const plainNoMention = await measure('post_plain_no_mention', () => postDiscussionMessage({
                authentication,
                actorAccountId: owner.id,
                discussionId,
                request: {
                    localId: randomUUID(),
                    content: body('Plain message'),
                    mentionedAccountIds: [],
                },
            }));
            expect(plainNoMention.result).toMatchObject({ ok: true });
            // Zero post-insert DiscussionMessage re-read (only 1 localId idempotency lookup).
            expect(countTableSelects(plainNoMention.statements, 'DiscussionMessage')).toBe(1);
            // Includes the terminal audience check and its relation reads.
            expect(countTableSelects(plainNoMention.statements, 'Discussion')).toBeLessThanOrEqual(5);
            expect(plainNoMention.statements.length).toBeLessThanOrEqual(39);

            const ownerBefore = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } });
            const memberBefore = await db.account.findUniqueOrThrow({ where: { id: member.id }, select: { seq: true } });

            const plainPost = await measure('post_plain_with_mention', () => postDiscussionMessage({
                authentication,
                actorAccountId: owner.id,
                discussionId,
                request: {
                    localId: randomUUID(),
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            parts: [
                                { t: 'mention', participant: { kind: 'account', accountId: member.id } },
                                { t: 'text', text: 'Hello member' },
                            ],
                        },
                    },
                    mentionedAccountIds: [member.id],
                },
            }));
            expect(plainPost.result).toMatchObject({ ok: true });
            if (!plainPost.result.ok) throw new Error(plainPost.result.error);
            expect(plainPost.result.value.message.mentionedAccountIds).toEqual([member.id]);
            // Verify both owner and member received change notifications.
            const ownerAfter = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } });
            const memberAfter = await db.account.findUniqueOrThrow({ where: { id: member.id }, select: { seq: true } });
            expect(ownerAfter.seq - ownerBefore.seq).toBe(1);
            expect(memberAfter.seq - memberBefore.seq).toBe(1);
            // Mention admission adds one Discussion read alongside the same terminal audience check.
            expect(countTableSelects(plainPost.statements, 'Discussion')).toBeLessThanOrEqual(6);
            expect(plainPost.statements.length).toBeLessThanOrEqual(48);

            const oneAddressed = await measure('post_1_addressed', () => postDiscussionMessage({
                authentication,
                actorAccountId: owner.id,
                discussionId,
                request: {
                    localId: randomUUID(),
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            parts: [
                                { t: 'mention', participant: { kind: 'session', sessionId: sessions[0]!.id } },
                                { t: 'text', text: 'One session' },
                            ],
                        },
                    },
                    mentionedAccountIds: [],
                    mentionedSessionIds: [sessions[0]!.id],
                },
            }));
            expect(oneAddressed.result).toMatchObject({ ok: true });

            const fiveAddressed = await measure('post_5_addressed', () => postDiscussionMessage({
                authentication,
                actorAccountId: owner.id,
                discussionId,
                request: {
                    localId: randomUUID(),
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            parts: [
                                ...sessions.map(session => ({ t: 'mention' as const, participant: { kind: 'session' as const, sessionId: session.id } })),
                                { t: 'text', text: 'Five sessions' },
                            ],
                        },
                    },
                    mentionedAccountIds: [],
                    mentionedSessionIds: sessions.map(session => session.id),
                },
            }));
            expect(fiveAddressed.result).toMatchObject({ ok: true });
            if (!fiveAddressed.result.ok) throw new Error(fiveAddressed.result.error);
            expect(fiveAddressed.result.value.message.addressingV1?.participantSessionIds).toEqual(
                sessions.map(session => session.id).sort(),
            );

            // O(1) Discussion reads as addressed sessions scale from 1 -> 5.
            const discussionSelects1 = countTableSelects(oneAddressed.statements, 'Discussion');
            const discussionSelects5 = countTableSelects(fiveAddressed.statements, 'Discussion');
            expect(discussionSelects5 - discussionSelects1).toBe(0);
            expect(discussionSelects5).toBeLessThanOrEqual(5);
            // Destination recipient admission reads the Session set with constant SQL work.
            for (const table of ['Session', 'SessionGrant']) {
                expect(countTableSelects(fiveAddressed.statements, table), table)
                    .toBe(countTableSelects(oneAddressed.statements, table));
            }
        });

        // The last destination has gained a reader outside this Discussion since admission.
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: sessions[4]!.id,
            createdByAccountId: owner.id, accountId: outsider.id, accessLevel: 'view' } });
        const localId = randomUUID();
        expect(await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: {
            localId,
            content: { t: 'plain', v: { v: 1, parts: sessions.map(session => ({
                t: 'mention' as const, participant: { kind: 'session' as const, sessionId: session.id },
            })) } },
            mentionedAccountIds: [],
            mentionedSessionIds: sessions.map(session => session.id),
        } })).toEqual({ ok: false, error: 'discussion_access_forbidden' });
        expect(await db.discussionMessage.count({ where: { discussionId, localId } })).toBe(0);
    });

    it('deduplicates task-anchor reads and post-insert re-reads on first Internal Task comment', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.userRelationship.createMany({
            data: [
                { fromUserId: owner.id, toUserId: member.id, status: 'friend' },
                { fromUserId: member.id, toUserId: owner.id, status: 'friend' },
            ],
        });
        const taskId = randomUUID();
        const task = await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: `todo.${taskId}`,
                value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Shared task' } })),
            },
        });
        await db.taskGrant.create({
            data: {
                taskId: task.id,
                principalKind: 'account',
                accountId: member.id,
                accessLevel: 'edit',
                createdByAccountId: owner.id,
            },
        });
        const anchor = {
            kind: 'task' as const,
            entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) },
        };
        const content = {
            v: 1 as const,
            parts: [
                { t: 'text' as const, text: 'First task comment' },
                { t: 'mention' as const, participant: { kind: 'account' as const, accountId: member.id } },
            ],
        };
        const request = buildDiscussionMutationRequestBodyV1({
            kind: 'create',
            creationLocalId: randomUUID(),
            titleContent: { t: 'plain', v: { v: 1, title: 'Shared task' } },
            anchor,
            firstMessage: {
                localId: randomUUID(),
                content: { t: 'plain', v: content },
                authoredContent: content,
                mentionedAccountIds: [member.id],
            },
        });

        await withSqlCounter(async measure => {
            const ownerBefore = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } });
            const memberBefore = await db.account.findUniqueOrThrow({ where: { id: member.id }, select: { seq: true } });

            const created = await measure('create_internal_task_discussion', () => createDiscussion({
                actorAccountId: owner.id,
                authentication,
                request,
            }));
            expect(created.result).toMatchObject({
                ok: true,
                value: {
                    discussion: { ownerAccountId: owner.id, messageSeq: 1 },
                    firstMessage: { mentionedAccountIds: [member.id] },
                },
            });

            const ownerAfter = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } });
            const memberAfter = await db.account.findUniqueOrThrow({ where: { id: member.id }, select: { seq: true } });
            expect(ownerAfter.seq - ownerBefore.seq).toBe(1);
            expect(memberAfter.seq - memberBefore.seq).toBe(1);

            // Deduplicated UserKVStore reads (5 vs 10 before Blueprint A) and Discussion reads (4 vs 8).
            expect(countTableSelects(created.statements, 'UserKVStore')).toBeLessThanOrEqual(5);
            expect(countTableSelects(created.statements, 'Discussion')).toBeLessThanOrEqual(4);
            // Total SQL reduced by ~34% (61 vs 93 before Blueprint A).
            expect(created.statements.length).toBeLessThanOrEqual(64);
        });
    });
});
