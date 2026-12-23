import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import type { Tx } from '@/storage/inTx';

import { createPresentUserSessionAccessAuthentication } from './access/sessionAccessAuthentication.testkit';
import { applySessionTurnMutation, createSessionMessage, updateSessionMetadata } from './sessionWriteService';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Legacy metadata deletion race on PostgreSQL', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run against the lane-owned disposable PostgreSQL database');
        }
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await db.$disconnect(); });

    it('keeps the not-found refusal if the admitted Session disappears before the publisher fence', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            active: true, encryptionMode: 'plain', metadata: '{}' } });
        const transaction = db.$transaction;
        let deleted = false;
        // Schedule the peer delete after the real admission SELECT, before the writer locks the Session.
        db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
            const callback = args[0];
            if (typeof callback !== 'function') return Reflect.apply(target, receiver, args);
            return Reflect.apply(target, receiver, [async (tx: Tx) => callback(new Proxy(tx, {
                get(inner, property, innerReceiver) {
                    if (property !== 'session') return Reflect.get(inner, property, innerReceiver);
                    return new Proxy(inner.session, { get(model, method, modelReceiver) {
                        if (method !== 'findUnique') return Reflect.get(model, method, modelReceiver);
                        return async (...queryArgs: Parameters<typeof model.findUnique>) => {
                            const row = await model.findUnique(...queryArgs);
                            if (!deleted && row && queryArgs[0].where.id === session.id) {
                                deleted = true;
                                await db.session.delete({ where: { id: session.id } });
                            }
                            return row;
                        };
                    } });
                },
            })), ...args.slice(1)]);
        } });
        try {
            expect(await updateSessionMetadata({ actorUserId: account.id, sessionId: session.id,
                authentication: createPresentUserSessionAccessAuthentication(), expectedVersion: session.metadataVersion,
                metadataCiphertext: '{"path":"/repo"}', publisherAuthority: { accountId: account.id,
                    sessionId: session.id, machineId: randomUUID(), committedFence: session.lastActiveAt },
            })).toEqual({ ok: false, error: 'session-not-found' });
            expect(deleted).toBe(true);
        } finally {
            db.$transaction = transaction;
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('never dates a turn end before activity the Session already stores', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const endedAt = Date.now() - 4_000;
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), active: true,
            encryptionMode: 'plain', metadata: '{}' } });
        const turn = { v: 1 as const, sessionId: session.id, turnId: randomUUID() };
        const mutate = (mutation: Parameters<typeof applySessionTurnMutation>[0]['mutation']) => applySessionTurnMutation({
            actorUserId: account.id, authentication: createPresentUserSessionAccessAuthentication(), mutation });
        expect(await mutate({ ...turn, action: 'begin', mutationId: randomUUID(), observedAt: endedAt - 10_000 }))
            .toMatchObject({ ok: true, latestTurnStatusObservedAt: endedAt - 10_000 });
        const written = await createSessionMessage({
            inputAdmission: 'transcriptOnly', actorUserId: account.id, sessionId: session.id, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Late answer' } } },
        });
        expect(written).toMatchObject({ ok: true, didWrite: true });
        if (!written.ok) throw new Error('Expected to commit the final output');
        expect(await mutate({ ...turn, action: 'complete', mutationId: randomUUID(), observedAt: endedAt }))
            .toMatchObject({ ok: true, latestTurnStatus: 'completed', latestTurnStatusObservedAt: written.message.createdAt.getTime() });
    });
});
