import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    encodeSessionOwnerMetadataEnvelopeV1,
    SessionSharedMetadataV1Schema,
    SessionManagerOptionsV1Schema,
} from '@happier-dev/protocol';

import { db } from '@/storage/db';
import * as storage from '@/storage/prisma';
import { readDatabaseTransactionConfigFromEnv } from '@/config/databaseTransactions';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { sessionRoutes } from './sessionRoutes';
import { registerPublicShareOwnerRoutes } from '../share/registerPublicShareOwnerRoutes';
import { setSessionManager } from '@/app/session/follow/sessionManagerService';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';

describe('authenticated manager resource', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-reports-route-', env: {
        HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.other.test',
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
    } }); }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('admits 1,000 candidates once within the transaction budget and applies a new public destination on the next request', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const create = () => db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const child = await create();
        // Cross the access owner's existing conservative 999-bind SQLite
        // boundary as well as its Session batch, without limiting the request.
        const leads = Array.from({ length: 1_000 }, () => ({ id: randomUUID() }));
        await db.session.createMany({ data: leads.map(lead => ({
            id: lead.id, accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
        })) });
        expect((await setSessionManager({ accountId: owner.id, sessionId: leads[1].id, managerSessionId: child.id,
            expectedManagerSessionId: null, authentication: createPresentUserSessionAccessAuthentication({ env: {} }) })).ok).toBe(true);
        const app = createAuthenticatedTestApp();
        sessionRoutes(app);
        await app.ready();
        const readSnapshot = storage.withSqliteReadSnapshot;
        const timeoutMs = readDatabaseTransactionConfigFromEnv({}, 'postgres').timeoutMs;
        let phases = 0;
        // Database latency is the system boundary. Every query still executes on
        // real SQLite, while each round trip consumes 100ms of the production
        // transaction budget without introducing wall-clock test flakiness.
        const snapshot = vi.spyOn(storage, 'withSqliteReadSnapshot').mockImplementation(async (read, options) => {
            let elapsedMs = 0;
            const result = await readSnapshot(tx => read(new Proxy(tx, {
                get(target, property, receiver) {
                    const delegate: unknown = Reflect.get(target, property, receiver);
                    if (!delegate || typeof delegate !== 'object') return delegate;
                    return new Proxy(delegate, {
                        get(model, operation) {
                            const query: unknown = Reflect.get(model, operation);
                            if (typeof query !== 'function') return query;
                            return (...args: unknown[]) => {
                                elapsedMs += 100;
                                if (elapsedMs > timeoutMs) throw Object.assign(new Error('Transaction expired during candidate scan'), { code: 'P2028' });
                                return Reflect.apply(query, model, args);
                            };
                        },
                    });
                },
            })), options);
            if (++phases === 1) await db.publicSessionShare.create({ data: {
                sessionId: leads[0].id, tokenHash: Buffer.from(randomUUID()), createdByUserId: owner.id,
            } });
            return result;
        });
        try {
            const response = await app.inject({ method: 'POST', url: `/v1/sessions/${child.id}/manager/options`,
                headers: { 'x-test-user-id': owner.id }, payload: { candidateSessionIds: leads.map(lead => lead.id) } });
            expect(response.statusCode).toBe(200);
            expect(SessionManagerOptionsV1Schema.parse(response.json())).toEqual({
                sessionId: child.id, currentManagerSessionId: null,
                candidates: leads.map((lead, index) => index === 1 ? { sessionId: lead.id, allowed: false, reason: 'cycle' }
                    : { sessionId: lead.id, allowed: true }),
            });
            expect(phases).toBe(1);
            const next = await app.inject({ method: 'POST', url: `/v1/sessions/${child.id}/manager/options`,
                headers: { 'x-test-user-id': owner.id }, payload: { candidateSessionIds: leads.map(lead => lead.id) } });
            expect(next.statusCode).toBe(200);
            expect(SessionManagerOptionsV1Schema.parse(next.json()).candidates[0]).toEqual({
                sessionId: leads[0].id, allowed: false, reason: 'pairwise',
            });
            expect(phases).toBe(2);
            expect(await db.sessionFollowEdge.count({ where: { managerSourceSessionId: child.id } })).toBe(0);
            expect(await db.sessionFollowEdge.findUnique({ where: { managerSourceSessionId: leads[1].id } })).toMatchObject({ destinationSessionId: child.id, relation: 'manager' });
        } finally { snapshot.mockRestore(); await app.close(); }
    });

    it('backfills an owner’s unknown recovery projections without overwriting a current relation', async () => {
        const [owner, reader] = await Promise.all(Array.from({ length: 2 }, () => db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        })));
        const create = (accountId: string) => db.session.create({
            data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const [child, manager, unrelated] = await Promise.all([create(owner.id), create(owner.id), create(reader.id)]);
        const app = createAuthenticatedTestApp();
        sessionRoutes(app);
        await app.ready();
        const headers = { 'x-test-user-id': owner.id };
        const path = '/v1/session-legacy-state';
        const markerUrl = '/v1/sessions/usage-limit-waits';
        const noticeUrl = '/v1/sessions/manager-notices';
        const write = (target: string, version: number) => app.inject({
            method: 'POST', url: `${path}/${target}`, headers,
            payload: { observedMetadataVersion: version, managerChanged: true,
                usageLimitWait: { status: 'armed', dueAtMs: 42_000 } },
        });
        try {
            const ids = [child.id, manager.id].sort();
            const first = await app.inject({ url: `${path}?limit=1`, headers });
            expect(first.statusCode).toBe(200);
            expect(first.json()).toEqual({ sessionIds: [ids[0]], nextCursor: ids[0] });
            const second = await app.inject({ url: `${path}?cursor=${ids[0]}`, headers });
            expect(second.json()).toEqual({ sessionIds: [ids[1]], nextCursor: null });
            expect((await write(unrelated.id, unrelated.metadataVersion)).statusCode).toBe(404);
            expect((await write(child.id, child.metadataVersion + 1)).statusCode).toBe(409);
            expect((await write(child.id, child.metadataVersion)).statusCode).toBe(204);
            expect((await app.inject({ url: markerUrl, headers })).json()).toMatchObject({
                waits: [{ sessionId: child.id, intentRevision: child.metadataVersion, status: 'armed', dueAtMs: 42_000 }],
            });
            expect((await app.inject({ url: noticeUrl, headers })).json()).toMatchObject({
                notices: [{ sessionId: child.id, revision: 1, state: 'pending' }],
            });
            expect((await setSessionManager({ accountId: owner.id, sessionId: child.id,
                managerSessionId: manager.id, expectedManagerSessionId: null,
                authentication: createPresentUserSessionAccessAuthentication({ env: {} }) })).ok).toBe(true);
            expect((await write(child.id, child.metadataVersion)).statusCode).toBe(204);
            expect((await app.inject({ url: noticeUrl, headers })).json()).toMatchObject({
                notices: [{ sessionId: child.id, revision: 2, state: 'pending' }],
            });
        } finally { await app.close(); }
    });

    it('projects current endpoint and pairwise eligibility without writing a relation or grants', async () => {
        const [owner, actor] = await Promise.all(Array.from({ length: 2 }, () => db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        })));
        const create = () => db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: true } });
        const [child, lead, viewerLead] = await Promise.all([create(), create(), create()]);
        await db.sessionGrant.createMany({ data: ([child, lead, viewerLead].map((target) => ({
            sessionId: target.id, createdByAccountId: owner.id, accountId: actor.id,
            accessLevel: target.id === viewerLead.id ? 'view' as const : 'edit' as const,
        }))).map(data => ({ ...data, principalKind: 'account' })) });
        const app = createAuthenticatedTestApp();
        sessionRoutes(app);
        await app.ready();
        const headers = { 'x-test-user-id': actor.id };
        const url = `/v1/sessions/${child.id}/manager/options`;
        try {
            const before = await db.sessionGrant.findMany({ where: { principalKind: 'account' } });
            const response = await app.inject({ method: 'POST', url, headers, payload: { candidateSessionIds: [lead.id, viewerLead.id, child.id] } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({ sessionId: child.id, currentManagerSessionId: null, candidates: [
                { sessionId: lead.id, allowed: true },
                { sessionId: viewerLead.id, allowed: false, reason: 'input' },
                { sessionId: child.id, allowed: false, reason: 'cycle' },
            ] });
            await db.publicSessionShare.create({ data: { sessionId: lead.id, tokenHash: Buffer.from(randomUUID()), createdByUserId: owner.id } });
            const denied = await app.inject({ method: 'POST', url, headers, payload: { candidateSessionIds: [lead.id] } });
            expect(denied.json()).toMatchObject({ candidates: [{ sessionId: lead.id, allowed: false, reason: 'pairwise' }] });
            expect(await db.sessionFollowEdge.count({ where: { managerSourceSessionId: child.id } })).toBe(0);
            expect(await db.sessionGrant.findMany({ where: { principalKind: 'account' } })).toEqual(before);
            expect(await db.session.findMany({ where: { id: { in: [child.id, lead.id] } }, select: { active: true } })).toEqual([{ active: true }, { active: true }]);
        } finally { await app.close(); }
    });

    it('removes an unsafe child relation when its lead becomes publicly shared', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const create = () => db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify(SessionSharedMetadataV1Schema.parse({ v: 1 })),
            ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1({ t: 'plain', v: { v: 1 } }),
        } });
        const [child, lead] = await Promise.all([create(), create()]);
        const app = createAuthenticatedTestApp();
        sessionRoutes(app);
        registerPublicShareOwnerRoutes(app);
        await app.ready();
        const headers = {
            'x-test-user-id': owner.id,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        };
        try {
            const attach = await app.inject({ method: 'POST', url: `/v1/sessions/${child.id}/manager`, headers,
                payload: { managerSessionId: lead.id, expectedManagerSessionId: null } });
            expect(attach.statusCode).toBe(200);
            const share = await app.inject({ method: 'POST', url: `/v1/sessions/${lead.id}/public-share`, headers,
                payload: { lookupId: randomUUID(), keyDerivation: 'fragment_v1' } });
            expect(share.statusCode).toBe(200);
            expect(await db.sessionFollowEdge.findUnique({ where: { managerSourceSessionId: child.id } })).toBeNull();
            expect(await db.publicSessionShare.findUnique({ where: { sessionId: child.id } })).toBeNull();
        } finally { await app.close(); }
    });

    it('exposes and acknowledges only the current owner-scoped manager notice', async () => {
        const [owner, reader] = await Promise.all(Array.from({ length: 2 }, () => db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        })));
        const create = () => db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
        } });
        const [child, manager] = await Promise.all([create(), create()]);
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: child.id,
            createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        const app = createAuthenticatedTestApp();
        sessionRoutes(app);
        await app.ready();
        const ownerHeaders = { 'x-test-user-id': owner.id };
        const readerHeaders = { 'x-test-user-id': reader.id };
        const notices = '/v1/sessions/manager-notices';
        const acknowledge = `/v1/sessions/${child.id}/manager-notices/ack`;
        const setManager = (managerSessionId: string | null, expectedManagerSessionId: string | null) => app.inject({
            method: 'POST', url: `/v1/sessions/${child.id}/manager`, headers: ownerHeaders,
            payload: { managerSessionId, expectedManagerSessionId },
        });
        try {
            expect((await setManager(manager.id, null)).statusCode).toBe(200);
            const first = await app.inject({ method: 'GET', url: notices, headers: ownerHeaders });
            expect(first.statusCode).toBe(200);
            expect(first.json()).toEqual({ notices: [{ sessionId: child.id, revision: 1, state: 'pending' }], nextCursor: null });
            const shared = await app.inject({ method: 'GET', url: notices, headers: readerHeaders });
            expect(shared.statusCode).toBe(200);
            expect(shared.json()).toEqual({ notices: [], nextCursor: null });
            expect((await app.inject({ method: 'POST', url: acknowledge, headers: readerHeaders, payload: { revision: 1 } })).statusCode).toBe(404);
            expect((await setManager(null, manager.id)).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: acknowledge, headers: ownerHeaders, payload: { revision: 1 } })).statusCode).toBe(409);
            const detach = await app.inject({ method: 'GET', url: notices, headers: ownerHeaders });
            expect(detach.json()).toEqual({ notices: [{ sessionId: child.id, revision: 2, state: 'pending' }], nextCursor: null });
            for (const _attempt of [1, 2]) {
                expect((await app.inject({ method: 'POST', url: acknowledge, headers: ownerHeaders, payload: { revision: 2 } })).statusCode).toBe(204);
            }
            expect((await app.inject({ method: 'GET', url: notices, headers: ownerHeaders })).json()).toEqual({ notices: [], nextCursor: null });
        } finally { await app.close(); }
    });

    it('attaches across owners with existing grants and returns typed cycle/CAS/authority refusals', async () => {
        const [workerOwner, leadOwner, outsider] = await Promise.all(Array.from({ length: 3 }, () => db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        })));
        const create = (accountId: string) => db.session.create({ data: {
            accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
        } });
        const child = await create(workerOwner.id);
        const lead = await create(leadOwner.id);
        await db.sessionGrant.createMany({ data: [
            { principalKind: 'account', sessionId: child.id, createdByAccountId: workerOwner.id, accountId: leadOwner.id, accessLevel: 'edit' },
            { principalKind: 'account', sessionId: lead.id, createdByAccountId: leadOwner.id, accountId: workerOwner.id, accessLevel: 'edit' },
        ] });
        let actorId = workerOwner.id;
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async (request: FastifyRequest) => { request.headers['x-test-user-id'] = actorId; });
        sessionRoutes(app);
        await app.ready();
        try {
            const url = `/v1/sessions/${child.id}/manager`;
            const attach = await app.inject({ method: 'POST', url, payload: { managerSessionId: lead.id, expectedManagerSessionId: null } });
            expect(attach.statusCode).toBe(200);
            expect(attach.json()).toMatchObject({ ok: true, sessionId: child.id, managerSessionId: lead.id });
            const conflict = await app.inject({ method: 'POST', url, payload: { managerSessionId: null, expectedManagerSessionId: null } });
            expect([conflict.statusCode, conflict.json()]).toEqual([409, { ok: false, error: 'manager_cas_conflict' }]);
            const cycle = await app.inject({ method: 'POST', url: `/v1/sessions/${lead.id}/manager`,
                payload: { managerSessionId: child.id, expectedManagerSessionId: null } });
            expect([cycle.statusCode, cycle.json()]).toEqual([400, { ok: false, error: 'manager_cycle' }]);
            actorId = outsider.id;
            const denied = await app.inject({ method: 'POST', url, payload: { managerSessionId: null, expectedManagerSessionId: lead.id } });
            expect([denied.statusCode, denied.json()]).toEqual([403, { ok: false, error: 'manager_forbidden', reason: 'read' }]);
            expect((await db.sessionFollowEdge.findUniqueOrThrow({ where: { managerSourceSessionId: child.id } })).destinationSessionId).toBe(lead.id);

            actorId = workerOwner.id;
            await db.sessionGrant.updateMany({
                where: { sessionId: lead.id, accountId: workerOwner.id },
                data: { accessLevel: 'view' },
            });
            const options = await app.inject({ method: 'POST', url: `${url}/options`,
                payload: { candidateSessionIds: [lead.id] } });
            expect([options.statusCode, options.json()]).toEqual([200, {
                sessionId: child.id, currentManagerSessionId: lead.id,
                candidates: [{ sessionId: lead.id, allowed: false, reason: 'input' }],
            }]);
            const stale = await app.inject({ method: 'POST', url,
                payload: { managerSessionId: null, expectedManagerSessionId: null } });
            const detached = await app.inject({ method: 'POST', url,
                payload: { managerSessionId: null, expectedManagerSessionId: lead.id } });
            expect([detached.statusCode, detached.json()]).toEqual([200, {
                ok: true, sessionId: child.id, managerSessionId: null, attachedAt: null,
            }]);
            expect([stale.statusCode, stale.json()]).toEqual([409, { ok: false, error: 'manager_cas_conflict' }]);
            await expect(db.sessionFollowEdge.findUnique({ where: { managerSourceSessionId: child.id } })).resolves.toBeNull();
        } finally {
            await app.close();
        }
    });
});
