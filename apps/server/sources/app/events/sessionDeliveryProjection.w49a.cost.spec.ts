import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { z } from 'zod/mini';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import {
    projectSessionDeliveryForSocket,
    socketConsumesSessionDelivery,
} from './sessionDeliveryProjection';
import {
    buildAccountChangeWakeUpdate,
    buildMessageUpdatedUpdate,
    buildNewMessageUpdate,
    buildPendingChangedUpdate,
    buildSessionActivityEphemeral,
    buildUpdateSessionUpdate,
} from './eventPayloadBuilders';
import { RedisStreamsRoomEmitter } from './createRedisStreamsRoomEmitter';
import {
    readAccountStoredContentCompatibilityForSocket,
} from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { orderAsDeclared } from '@/app/api/utils/enableSchemaValidation';
import {
    projectSessionInputAdmissionReceipt,
    readStoredSessionInputAdmissionReceipt,
} from '@/app/session/messages/sessionInputAdmission';
import {
    readMessageReactionsForTargetsInTx,
    readPublicShareGuestReactionsForTargetsInTx,
} from '@/app/expressions/messageReactions';

function makeCurrentV4SocketData(overrides: Partial<Socket['data']> = {}): Socket['data'] {
    return {
        userId: 'acct-1',
        clientType: 'user-scoped',
        accountStoredContentCompatibility: {
            supportsCurrentProtocol: true,
            supportsPluginDataProtocol: true,
            supportsSessionAccessWitnessProtocol: true,
            supportsMachinePoolChangeProtocol: true,
            supportsSavedSecretResourceChangeProtocol: true,
            outcome: 'accepted',
            declaration: { v: 1, protocolVersion: 4, source: 'socket-auth' },
            upgradeRequired: null,
        },
        ...overrides,
    } as Socket['data'];
}

describe('W49-A Server Flame Killer Cost & Parity Contracts', () => {
    it('projectSessionDeliveryForSocket does zero body cloning on normal full-delivery new-message broadcasts', () => {
        const messageBody = {
            t: 'new-message',
            delivery: 'full',
            sid: 'sess-1',
            id: 'sess-1',
            message: {
                id: 'msg-1',
                seq: 1,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hi' } } },
                localId: 'loc-1',
                createdAt: 100,
                updatedAt: 100,
            },
        };
        let bodyOwnKeysCalls = 0;
        const trackedBody = new Proxy(messageBody, {
            ownKeys(target) {
                bodyOwnKeysCalls += 1;
                return Reflect.ownKeys(target);
            },
        });
        const payload = { id: 'upd-1', seq: 1, body: trackedBody, createdAt: 100 };
        const socketData = makeCurrentV4SocketData();

        const projected1 = projectSessionDeliveryForSocket(socketData, 'sess-1', 'update', payload, true, 1);
        const projected2 = projectSessionDeliveryForSocket(socketData, 'sess-1', 'update', payload, true, 1);
        expect(projected1).toBe(payload);
        expect(projected2).toBe(payload);
        // Zero rest-destructuring (`const { append, ...fullBody } = body`) when append is absent and delivery is full!
        expect(bodyOwnKeysCalls).toBe(0);
    });

    it('projectSessionDeliveryForSocket clones metadata body at most once per delivery across N hint sockets', () => {
        const rawBody = {
            t: 'update-session',
            id: 'sess-1',
            sid: 'sess-1',
            metadata: { value: '{}', version: 3 },
            ownerMetadata: { value: { t: 'plain', v: { v: 1 } } },
            metadataLayoutVersion: 1,
        };
        let bodyOwnKeysCalls = 0;
        const trackedBody = new Proxy(rawBody, {
            ownKeys(target) {
                bodyOwnKeysCalls += 1;
                return Reflect.ownKeys(target);
            },
        });
        const payload = { id: 'upd-meta', seq: 2, body: trackedBody, createdAt: 100 };
        const hintSocket = makeCurrentV4SocketData({
            clientPurpose: 'sync',
            sessionConsumption: {
                liveSessionIds: new Set<string>(),
                durableSessionIds: new Set<string>(),
            },
        } as unknown as Partial<Socket['data']>);

        const results = Array.from({ length: 10 }, () =>
            projectSessionDeliveryForSocket(hintSocket, 'sess-1', 'update', payload, true, 1),
        );
        for (const r of results) expect(r).toBe(results[0]);
        // Body destructuring happens ONCE for the delivery, not 10 times across 10 sockets!
        expect(bodyOwnKeysCalls).toBe(1);
    });

    it('socketConsumesSessionDelivery avoids Object.entries allocations and caches viewer-only payload check', () => {
        const rawBody = { t: 'update-session', id: 'sess-1', sid: 'sess-1', lastViewedSessionSeq: 5 };
        let ownKeysCount = 0;
        const trackedBody = new Proxy(rawBody, {
            ownKeys(target) {
                ownKeysCount += 1;
                return Reflect.ownKeys(target);
            },
        });
        const payload = { id: 'upd-viewer', seq: 3, body: trackedBody, createdAt: 100 };
        const nonSyncSessionSocket = makeCurrentV4SocketData({ clientType: 'session-scoped', clientPurpose: 'daemon' });
        for (let i = 0; i < 8; i++) {
            expect(socketConsumesSessionDelivery(nonSyncSessionSocket, 'update', payload)).toBe(false);
        }
        expect(ownKeysCount).toBe(1);
    });

    it('readAccountStoredContentCompatibilityForSocket shares a frozen legacy-missing singleton', () => {
        const a = readAccountStoredContentCompatibilityForSocket({});
        const b = readAccountStoredContentCompatibilityForSocket({ data: {} as Socket['data'] });
        expect(a).toBe(b);
        expect(Object.isFrozen(a)).toBe(true);
        expect(a.outcome).toBe('legacy-missing');
        expect(a.supportsCurrentProtocol).toBe(false);
    });

    it('eventPayloadBuilders preserve exact key order and wire shapes without spread regressions', () => {
        const now = new Date(1_700_000_000_000);
        const msg = buildNewMessageUpdate({
            id: 'm1',
            seq: 5,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'ok' } } },
            localId: 'loc-1',
            messageRole: 'user',
            createdAt: now,
            updatedAt: now,
            accountActor: null,
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct-1', sessionRelationship: 'owner' },
        }, 's1', 10, 'u1');
        expect(Object.keys(msg.body.message)).toEqual([
            'id', 'seq', 'content', 'localId', 'messageRole', 'createdAt', 'updatedAt', 'accountActor', 'inputAdmissionReceipt',
        ]);
        expect(msg.body.message.inputAdmissionReceipt).toEqual({
            v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct-1', sessionRelationship: 'owner',
        });

        const updated = buildMessageUpdatedUpdate({
            id: 'm1', seq: 5, content: { t: 'plain', v: {} }, localId: null, createdAt: now, updatedAt: now,
        }, 's1', 11, 'u2', { append: { content: { t: 'plain', v: {} }, base: { updatedAt: 1, length: 2 } } });
        expect(updated.body.append).toEqual({ content: { t: 'plain', v: {} }, base: { updatedAt: 1, length: 2 } });

        const updSession = buildUpdateSessionUpdate('s1', 12, 'u3', { value: '{}', version: 2 }, undefined, {
            active: true, activeAt: 123, lastViewedSessionSeq: 4, latestTurnId: null, archivedAt: null,
        });
        expect(updSession.body).toMatchObject({
            t: 'update-session', id: 's1', sid: 's1', active: true, activeAt: 123, lastViewedSessionSeq: 4, latestTurnId: null, archivedAt: null,
        });

        const wake = buildAccountChangeWakeUpdate(99, 'u4', {
            changeKinds: ['session'], entityIds: ['s1'], teamSharedResourcesAffect: false,
        });
        expect(wake.teamSharedResourcesAffect).toBe(false);
        expect(wake.body).toEqual({ t: 'account-change', changeKinds: ['session'], entityIds: ['s1'] });

        const pending = buildPendingChangedUpdate({
            sessionId: 's1', pendingVersion: 2, pendingCount: 1, pendingExecutionRunIds: ['r1'], meaningfulActivityAt: now,
        }, 100, 'u5');
        expect(pending.body).toMatchObject({
            t: 'pending-changed', sid: 's1', sessionId: 's1', pendingVersion: 2, pendingCount: 1,
            pendingExecutionRunIds: ['r1'], meaningfulActivityAt: now.getTime(),
        });

        expect(buildSessionActivityEphemeral('s1', true, 123)).toEqual({ type: 'activity', id: 's1', active: true, activeAt: 123 });
        expect(buildSessionActivityEphemeral('s1', true, 123, false)).toEqual({ type: 'activity', id: 's1', active: true, activeAt: 123, thinking: false });
    });

    it('RedisStreamsRoomEmitter deduplicates identical 2-room pairs and emits distinct 2-room pairs cleanly', async () => {
        const calls: unknown[][] = [];
        const emitter = new RedisStreamsRoomEmitter(
            { xadd: vi.fn(async (...args: unknown[]) => { calls.push(args); return '1-0'; }) } as never,
            { maxLen: 100, streamName: 'socket.io' },
        );
        emitter.to(['session:s1:u1', 'user-scoped:u1']).emit('update', { id: 1 });
        emitter.to(['user-scoped:u1', 'user-scoped:u1']).emit('update', { id: 2 });
        await Promise.resolve();
        expect(JSON.parse(calls[0]![12] as string).opts.rooms).toEqual(['session:s1:u1', 'user-scoped:u1']);
        expect(JSON.parse(calls[1]![12] as string).opts.rooms).toEqual(['user-scoped:u1']);
    });

    it('readStoredSessionInputAdmissionReceipt and projectSessionInputAdmissionReceipt maintain 100% Zod parity', () => {
        const validCases: unknown[] = [
            { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct_123-abc', sessionRelationship: 'owner' },
            { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct_123', sessionRelationship: 'sharedEditor' },
            { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct_123', sessionRelationship: 'sharedAdmin' },
            { v: 1, issuer: 'authenticatedMachine' },
            { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'caf\u00e9', sessionRelationship: 'owner' },
            { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct-1', sessionRelationship: 'owner', eventKind: 'reaction' },
        ];
        for (const candidate of validCases) {
            const zodResult = SessionInputAdmissionReceiptV1Schema.parse(candidate);
            expect(readStoredSessionInputAdmissionReceipt(candidate)).toStrictEqual(zodResult);
            expect(projectSessionInputAdmissionReceipt(candidate)).toStrictEqual({ inputAdmissionReceipt: zodResult });
        }

        // Private follow witnesses stripped before projection.
        const withPrivate = {
            v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct-1', sessionRelationship: 'owner',
            followSources: [], followRelations: [],
        };
        expect(projectSessionInputAdmissionReceipt(withPrivate)).toStrictEqual({
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct-1', sessionRelationship: 'owner' },
        });

        const invalidCases: unknown[] = [
            { v: 2, issuer: 'authenticatedAccount', actorAccountId: 'acct-1', sessionRelationship: 'owner' },
            { v: 1, issuer: 'authenticatedAccount', actorAccountId: '   ', sessionRelationship: 'owner' },
            { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'a'.repeat(192), sessionRelationship: 'owner' },
            { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'cafe\u0301', sessionRelationship: 'owner' },
            { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct-1', sessionRelationship: 'viewer' },
        ];
        for (const bad of invalidCases) {
            expect(readStoredSessionInputAdmissionReceipt(bad)).toBeUndefined();
            expect(() => projectSessionInputAdmissionReceipt(bad)).toThrow();
        }
        // Stored-read schemas drop unknown additive fields rather than rejecting them (exact createStoredReadSchema parity).
        expect(readStoredSessionInputAdmissionReceipt({
            v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct-1', sessionRelationship: 'owner', extra: true,
        })).toStrictEqual({
            v: 1, issuer: 'authenticatedAccount', actorAccountId: 'acct-1', sessionRelationship: 'owner',
        });
        expect(readStoredSessionInputAdmissionReceipt({
            v: 1, issuer: 'authenticatedMachine', extra: true,
        })).toStrictEqual({ v: 1, issuer: 'authenticatedMachine' });
    });

    it('orderAsDeclared preserves exact declared + passthrough key order including own undefined keys', () => {
        const schema = z.looseObject({ a: z.number(), b: z.optional(z.string()), c: z.number() });
        const ordered = orderAsDeclared(schema, { c: 3, extra: 'x', b: undefined, a: 1 });
        expect(Object.keys(ordered)).toEqual(['a', 'b', 'c', 'extra']);
        expect(Object.hasOwn(ordered, 'b')).toBe(true);
        const alreadyOrdered = { a: 1, c: 3, extra: 'x' };
        expect(orderAsDeclared(schema, alreadyOrdered)).toBe(alreadyOrdered);
    });

    it('messageReactions pads variable-length IN lists into <=4 fixed buckets (1,4,16,64) and skips empty reads', async () => {
        const seenArities = new Set<number>();
        const seenLengths: number[] = [];
        const tx = {
            messageReaction: {
                findMany: vi.fn(async (args: { where: { targetId: { in: string[] } } }) => {
                    seenArities.add(args.where.targetId.in.length);
                    seenLengths.push(args.where.targetId.in.length);
                    return [];
                }),
            },
            publicShareGuestReaction: {
                findMany: vi.fn(async (args: { where: { targetId: { in: string[] } } }) => {
                    seenArities.add(args.where.targetId.in.length);
                    return [];
                }),
            },
        };

        expect((await readMessageReactionsForTargetsInTx(tx as never, 'session_message', [])).size).toBe(0);
        expect((await readPublicShareGuestReactionsForTargetsInTx(tx as never, [])).size).toBe(0);
        expect(tx.messageReaction.findMany).not.toHaveBeenCalled();
        expect(tx.publicShareGuestReaction.findMany).not.toHaveBeenCalled();

        for (const n of [1, 2, 3, 5, 7, 10, 16, 17, 20, 35, 50, 64]) {
            const ids = Array.from({ length: n }, (_, i) => `msg-${i}`);
            await readMessageReactionsForTargetsInTx(tx as never, 'session_message', ids);
            await readPublicShareGuestReactionsForTargetsInTx(tx as never, ids);
        }
        // Every page size in [1..64] collapses into fixed buckets {1, 4, 16, 64} -> max 4 SQL query shapes!
        expect([...seenArities].sort((a, b) => a - b)).toEqual([1, 4, 16, 64]);
        expect(seenLengths).toEqual([1, 4, 4, 16, 16, 16, 16, 64, 64, 64, 64, 64]);
    });
});
