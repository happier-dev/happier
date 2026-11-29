import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bindReviewCommentEventSensitiveEnvelopeV1, buildReviewCommentEventRequestBindingV1, sealReviewCommentEventSensitiveEnvelopeV1 } from '@happier-dev/protocol';
import { db, initDbMysql, initDbPostgres } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { prismaRuntime as Prisma } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { migrateReviewCommentAccountEncryptionInTx, type ReviewCommentAccountEncryptionMigrationItem } from './accountEncryptionMigration';
import { createReviewCommentAccountEncryptionMigrationPersistenceInTx } from './accountEncryptionMigrationPersistence';

let harness: LightSqliteHarness | undefined;
beforeAll(async () => {
    if (process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) {
        if (process.env.HAPPIER_DB_PROVIDER === 'mysql') await initDbMysql();
        else initDbPostgres();
        await db.$connect();
    } else {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'review-comment-migration-cost-', initAuth: false });
    }
}, 120_000);
afterAll(async () => {
    if (harness) await harness.close();
    else await db.$disconnect();
});

it.each([
    { comments: 3, events: 6, updates: 2, conflict: null },
    { comments: 203, events: 2_101, updates: 15, conflict: null },
    { comments: 3, events: 6, updates: 2, conflict: 'comment' },
    { comments: 3, events: 6, updates: 2, conflict: 'event' },
])(
    'migrates $comments comments and $events events with portable set updates or rolls back a $conflict CAS conflict',
    async ({ comments, events, updates, conflict }) => {
        const accountId = randomUUID();
        await db.account.create({ data: { id: accountId, publicKey: accountId, encryptionMode: 'plain' } });
        const actor = { kind: 'user', userId: accountId } as const;
        const commentIds = Array.from({ length: comments }, () => randomUUID());
        await db.reviewComment.createMany({ data: commentIds.map(id => ({
            id, accountId, projectId: 'project-1', threadId: id, state: 'open', flagsJson: '{}',
            authorJson: JSON.stringify(actor), anchorJson: '{"kind":"file"}',
            snapshotEnvelopeJson: '{"v":1,"layout":"review_comment_sensitive_in_body_v1"}',
            bodyEnvelopeJson: '{"t":"plain","v":{}}', bodyVersion: 1, serverRevision: 1,
            editsJson: '[]', dispositionsJson: '{}', transitionsJson: '[]', createdAt: 1n, updatedAt: 1n,
        })) });
        await db.reviewCommentEvent.createMany({ data: Array.from({ length: events }, (_, index) => {
            const eventId = randomUUID();
            const commentId = commentIds[index % comments]!;
            const clientMutationId = randomUUID();
            const requestBinding = buildReviewCommentEventRequestBindingV1({ accountId, projectId: 'project-1', actor,
                actionId: 'reviews.comments.edit', input: { projectId: 'project-1', commentId,
                    expectedServerRevision: 1, expectedBodyVersion: 1, clientMutationId } });
            const event = { eventId, commentId, accountId, projectId: 'project-1', eventKind: 'edited' as const,
                actor, createdAt: 1, serverRevision: 1, event: { clientMutationId } };
            const envelope = bindReviewCommentEventSensitiveEnvelopeV1({ event, requestBinding,
                sensitive: sealReviewCommentEventSensitiveEnvelopeV1({ mode: 'plain',
                    payload: { v: 1, requestBinding, details: event.event } }) });
            return { eventId, commentId, accountId, projectId: 'project-1', eventKind: event.eventKind,
                eventEnvelopeJson: JSON.stringify(envelope), clientMutationId, actorJson: JSON.stringify(actor),
                serverRevision: 1, createdAt: 1n };
        }) });
        const statements: string[] = [];
        const migration = inTx(async tx => {
            let changed = false;
            // Observe only the database boundary; every query still reaches the real provider.
            const observedTx = new Proxy(tx, { get(target, key, receiver) {
                const value = Reflect.get(target, key, receiver);
                if ((key === '$queryRaw' || key === '$executeRaw') && typeof value === 'function') {
                    return async (...args: unknown[]) => {
                        const sql = (args[0] as { sql: string }).sql;
                        statements.push(sql);
                        if (!changed && key === '$executeRaw' && conflict
                            && sql.includes(`UPDATE ${conflict === 'comment' ? 'review_comments' : 'review_comment_events'}`)) {
                            changed = true;
                            // Change the exact source bytes after admission at the database boundary.
                            if (conflict === 'comment') await target.$executeRaw(Prisma.sql`
                                UPDATE review_comments SET body_envelope_json = '{"t":"plain","v":{"changed":true}}'
                                WHERE id = ${commentIds[0]}`);
                            else await target.$executeRaw(Prisma.sql`
                                UPDATE review_comment_events SET event_envelope_json = '{}'
                                WHERE comment_id = ${commentIds[0]}`);
                        }
                        return Reflect.apply(value, target, args);
                    };
                }
                return value;
            } }) satisfies Tx;
            const inventory = await createReviewCommentAccountEncryptionMigrationPersistenceInTx(tx).readInventory(accountId);
            const items: ReviewCommentAccountEncryptionMigrationItem[] = inventory.map(row => ({
                commentId: row.commentId, expectedServerRevision: row.serverRevision, expectedBodyVersion: row.bodyVersion,
                expectedSensitiveSource: row.sensitiveSource, targetSensitiveEnvelope: { t: 'encrypted', c: `target-${row.commentId}` },
                events: row.events.map(entry => ({ eventId: entry.event.eventId,
                    expectedSensitiveEnvelope: entry.sensitiveEnvelope,
                    targetSensitiveEnvelope: { ...entry.sensitiveEnvelope, sensitive: { t: 'encrypted', c: `target-${entry.event.eventId}` } } })),
            }));
            return migrateReviewCommentAccountEncryptionInTx({ accountId, targetMode: 'e2ee',
                directive: { action: 'migrate', items },
                persistence: createReviewCommentAccountEncryptionMigrationPersistenceInTx(observedTx) });
        });
        if (conflict) {
            await expect(migration).rejects.toThrow('review_comment_migration_inventory_mismatch');
            expect(await db.reviewComment.count({ where: { accountId, bodyEnvelopeJson: '{"t":"plain","v":{}}' } })).toBe(comments);
            expect(await db.reviewCommentEvent.count({ where: { accountId, eventEnvelopeJson: { contains: '"t":"plain"' } } })).toBe(events);
            return;
        }
        expect((await migration).comments).toHaveLength(comments);
        expect(await db.reviewComment.count({ where: { accountId, bodyEnvelopeJson: { contains: '"t":"encrypted"' } } })).toBe(comments);
        expect(await db.reviewCommentEvent.count({ where: { accountId, eventEnvelopeJson: { contains: '"t":"encrypted"' } } })).toBe(events);
        expect(statements.filter(sql => /^\s*SELECT/i.test(sql))).toHaveLength(3);
        expect(statements.filter(sql => /^\s*UPDATE/i.test(sql))).toHaveLength(updates);
    },
);
