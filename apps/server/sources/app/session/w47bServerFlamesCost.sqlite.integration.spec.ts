import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { DiscussionAttentionResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { V2SessionListResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { inTx } from '@/storage/inTx';
import {
    TransactionAcquisitionUnavailableError,
    TransactionConflictExhaustedError,
    TransactionDeadlineExceededError,
} from '@/storage/transactionErrors';
import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import * as schemaValidation from '@/app/api/utils/enableSchemaValidation';
import { enableSchemaValidation, orderAsDeclared } from '@/app/api/utils/enableSchemaValidation';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { registerSessionOrganizationRoutes } from '@/app/api/routes/session/registerSessionOrganizationRoutes';

describe('W47-B live PG17 AFTER #15 server flame killers (SQLite integration & cost contracts)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w47b-flames-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function createLinkedMachineAuthFixture(options: Readonly<{
        accountDriveReach?: unknown;
        machineDriveReach?: unknown;
    }> = {}) {
        const account = await db.account.create({
            data: {
                publicKey: randomUUID(),
                encryptionMode: 'plain',
                ...(options.accountDriveReach !== undefined ? { machineDriveReach: options.accountDriveReach as never } : {}),
            },
        });
        const signInId = await inTx(tx => createAccountSignInInTx(tx, {
            accountId: account.id,
            kind: 'account',
            method: 'key_challenge',
        }));
        const machine = await db.machine.create({
            data: {
                id: `m-${randomUUID()}`,
                accountId: account.id,
                signInId,
                metadata: '{}',
                ...(options.machineDriveReach !== undefined ? { driveReach: options.machineDriveReach as never } : {}),
            },
        });
        const token = await auth.createToken(account.id, undefined, {
            kind: 'account',
            authority: 'present_user',
            signIn: { existing: signInId },
        });
        return { account, signInId, machine, token };
    }

    it('Target 1: eliminates C#17 Machine query inside POST /v2/sessions/:id/messages write TX while preserving exact driveReach, instant revocation, and fail-closed refusal', async () => {
        const { account, machine, token } = await createLinkedMachineAuthFixture();
        const otherMachine = await db.machine.create({
            data: { id: `m-other-${randomUUID()}`, accountId: account.id, metadata: '{}' },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
                runtimeMachineTarget: { v: 1, machineId: machine.id } as never,
            },
        });
        const stranger = await createLinkedMachineAuthFixture();
        const headers = {
            authorization: `Bearer ${token}`,
            'x-happier-account-stored-content-protocol': '4',
        };

        await withAuthenticatedTestApp(registerSessionMessageRoutes, async (app) => {
            // 1. Unrestricted active linked Machine: 200 OK with ZERO Machine ORM reads inside the write TX.
            let machineOrmReads = 0;
            const stopUnrestricted = observeSqliteRequests({
                before: (req) => {
                    if (req.model === 'Machine') machineOrmReads += 1;
                },
            });
            try {
                const okRes = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${session.id}/messages`,
                    headers,
                    payload: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello unrestricted' } } } },
                });
                expect(okRes.statusCode, okRes.body).toBe(200);
                expect(machineOrmReads).toBe(0);
            } finally {
                stopUnrestricted();
            }

            // 2. Restricted Machine.driveReach (forbids target machine): 403 machine_reach_denied IMMEDIATELY on next request, still 0 Machine ORM reads.
            await db.machine.update({
                where: { id: machine.id },
                data: { driveReach: { kind: 'machines', machineIds: [otherMachine.id] } as never },
            });
            machineOrmReads = 0;
            const stopRestricted = observeSqliteRequests({
                before: (req) => {
                    if (req.model === 'Machine') machineOrmReads += 1;
                },
            });
            try {
                const deniedRes = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${session.id}/messages`,
                    headers,
                    payload: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked by machine rule' } } } },
                });
                expect(deniedRes.statusCode, deniedRes.body).toBe(403);
                expect(deniedRes.json()).toEqual({
                    error: 'machine_reach_denied',
                    details: { rule: { kind: 'machines', machineIds: [otherMachine.id] } },
                });
                expect(machineOrmReads).toBe(0);
            } finally {
                stopRestricted();
            }

            // 3. Account-level default machineDriveReach when Machine.driveReach is null: 403 machine_reach_denied, still 0 Machine ORM reads.
            await db.machine.update({ where: { id: machine.id }, data: { driveReach: null as never } });
            await db.account.update({
                where: { id: account.id },
                data: { machineDriveReach: { kind: 'machines', machineIds: [otherMachine.id] } as never },
            });
            machineOrmReads = 0;
            const stopAccountDefault = observeSqliteRequests({
                before: (req) => {
                    if (req.model === 'Machine') machineOrmReads += 1;
                },
            });
            try {
                const deniedByAccount = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${session.id}/messages`,
                    headers,
                    payload: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked by account default' } } } },
                });
                expect(deniedByAccount.statusCode, deniedByAccount.body).toBe(403);
                expect(deniedByAccount.json()).toEqual({
                    error: 'machine_reach_denied',
                    details: { rule: { kind: 'machines', machineIds: [otherMachine.id] } },
                });
                expect(machineOrmReads).toBe(0);
            } finally {
                stopAccountDefault();
            }

            // Clear account default, verify malformed stored JSON fails closed.
            await db.account.update({ where: { id: account.id }, data: { machineDriveReach: null as never } });
            await db.$executeRawUnsafe(`UPDATE "Machine" SET "driveReach" = '{"kind":"bogus"}' WHERE "id" = ?`, machine.id);
            const malformedRes = await app.inject({
                method: 'POST',
                url: `/v2/sessions/${session.id}/messages`,
                headers,
                payload: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked malformed' } } } },
            });
            expect(malformedRes.statusCode, malformedRes.body).toBe(403);
            expect(malformedRes.json()).toEqual({
                error: 'machine_reach_denied',
                details: { rule: { kind: 'machines', machineIds: [] } },
            });

            // 4. Revoked Machine fails closed immediately on the very next HTTP request.
            await db.machine.update({
                where: { id: machine.id },
                data: { driveReach: null as never, revokedAt: new Date() },
            });
            const revokedRes = await app.inject({
                method: 'POST',
                url: `/v2/sessions/${session.id}/messages`,
                headers,
                payload: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked revoked' } } } },
            });
            expect(revokedRes.statusCode, revokedRes.body).toBe(403);
            expect(revokedRes.json()).toEqual({
                error: 'machine_reach_denied',
                details: { rule: { kind: 'machines', machineIds: [] } },
            });

            // 5. Replaced Machine fails closed immediately on the very next HTTP request.
            await db.machine.update({
                where: { id: machine.id },
                data: { revokedAt: null, replacedByMachineId: otherMachine.id },
            });
            const replacedRes = await app.inject({
                method: 'POST',
                url: `/v2/sessions/${session.id}/messages`,
                headers,
                payload: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked replaced' } } } },
            });
            expect(replacedRes.statusCode, replacedRes.body).toBe(403);
            expect(replacedRes.json()).toEqual({
                error: 'machine_reach_denied',
                details: { rule: { kind: 'machines', machineIds: [] } },
            });

            // 6. Cross-person refusal: stranger's active Machine cannot write to owner's session.
            const crossPersonRes = await app.inject({
                method: 'POST',
                url: `/v2/sessions/${session.id}/messages`,
                headers: {
                    authorization: `Bearer ${stranger.token}`,
                    'x-happier-account-stored-content-protocol': '4',
                },
                payload: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'cross person' } } } },
            });
            expect([403, 404]).toContain(crossPersonRes.statusCode);
        }, { authentication: 'real' });

        // Only the 1 authorized unrestricted message was persisted.
        expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(1);
    });

    it('Target 3: POST /v2/sessions/:id/messages maps DB pool_timeout / transient transaction errors to HTTP 503 matching canonical enableErrorHandlers', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const signInId = await inTx(tx => createAccountSignInInTx(tx, {
            accountId: account.id,
            kind: 'account',
            method: 'key_challenge',
        }));
        const token = await auth.createToken(account.id, undefined, {
            kind: 'account',
            authority: 'present_user',
            signIn: { existing: signInId },
        });
        const headers = {
            authorization: `Bearer ${token}`,
            'x-happier-account-stored-content-protocol': '4',
        };

        const cases: ReadonlyArray<Readonly<{ label: string; error: Error; expectedCode: string }>> = [
            {
                label: 'TransactionAcquisitionUnavailableError(P2024)',
                error: new TransactionAcquisitionUnavailableError(Object.assign(new Error('pool exhausted; private'), { code: 'P2024' })),
                expectedCode: 'database_connection_unavailable',
            },
            {
                label: 'pg-pool connect timeout',
                error: new Error('timeout exceeded when trying to connect'),
                expectedCode: 'database_connection_unavailable',
            },
            {
                label: 'TransactionConflictExhaustedError',
                error: new TransactionConflictExhaustedError(new Error('serialization failure')),
                expectedCode: 'database_transaction_conflict_exhausted',
            },
            {
                label: 'TransactionDeadlineExceededError',
                error: new TransactionDeadlineExceededError(new Error('statement timeout'), 'write', 'rolled_back'),
                expectedCode: 'database_transaction_timeout',
            },
        ];

        await withAuthenticatedTestApp(registerSessionMessageRoutes, async (app) => {
            for (const testCase of cases) {
                const stop = observeSqliteRequests({
                    before: (req) => {
                        if (req.model === 'Session') {
                            throw testCase.error;
                        }
                    },
                });
                try {
                    const response = await app.inject({
                        method: 'POST',
                        url: `/v2/sessions/${session.id}/messages`,
                        headers,
                        payload: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: testCase.label } } } },
                    });
                    expect(response.statusCode, `${testCase.label}: ${response.body}`).toBe(503);
                    expect(response.json()).toMatchObject({
                        error: testCase.expectedCode,
                        statusCode: 503,
                    });
                    expect(response.body).not.toContain('private');
                } finally {
                    stop();
                }
            }

            // Non-database unexpected errors still map to 500.
            const stopUnexpected = observeSqliteRequests({
                before: (req) => {
                    if (req.model === 'Session') {
                        throw new Error('unexpected non-db boom');
                    }
                },
            });
            try {
                const res500 = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${session.id}/messages`,
                    headers,
                    payload: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'boom' } } } },
                });
                expect(res500.statusCode, res500.body).toBe(500);
                expect(res500.json()).toEqual({ error: 'Failed to create message' });
            } finally {
                stopUnexpected();
            }
        }, { authentication: 'real' });
    });

    it('Target 2: GET /v2/sessions, GET /v1/discussions/attention, and GET /v2/session-organization skip redundant response Zod parsing with byte-for-byte schema parity', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.session.create({
            data: {
                accountId: account.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
                active: true,
                lastActiveAt: new Date(),
                latestTurnStatus: 'waiting',
            },
        });
        const headersV4 = {
            'x-test-user-id': account.id,
            'x-happier-account-stored-content-protocol': '4',
        };
        const headersV3 = {
            'x-test-user-id': account.id,
            'x-happier-account-stored-content-protocol': '3',
        };

        await withAuthenticatedTestApp(async (app) => {
            registerSessionListingRoutes(app);
            registerDiscussionRoutes(app);
            registerSessionOrganizationRoutes(app);
        }, async (app) => {
            const assembledSpy = vi.spyOn(schemaValidation, 'recordAssembledResponse');
            const immutableSpy = vi.spyOn(schemaValidation, 'admitImmutableResponse');
            try {
                // 1. GET /v2/sessions (v4): hits recordAssembledResponse fast path with byte-for-byte schema parity.
                assembledSpy.mockClear();
                const listRes = await app.inject({ method: 'GET', url: '/v2/sessions', headers: headersV4 });
                expect(listRes.statusCode, listRes.body).toBe(200);
                expect(assembledSpy).toHaveBeenCalledTimes(1);
                expect(assembledSpy.mock.calls[0]?.[0]).toBe(V2SessionListResponseSchema);
                expect(JSON.stringify(V2SessionListResponseSchema.parse(listRes.json()))).toBe(listRes.body);

                // 1b. GET /v2/sessions/active (v4): also hits recordAssembledResponse fast path.
                assembledSpy.mockClear();
                const activeRes = await app.inject({ method: 'GET', url: '/v2/sessions/active', headers: headersV4 });
                expect(activeRes.statusCode, activeRes.body).toBe(200);
                expect(assembledSpy).toHaveBeenCalledTimes(1);
                expect(JSON.stringify(V2SessionListResponseSchema.parse(activeRes.json()))).toBe(activeRes.body);

                // 2. GET /v2/sessions (v3 legacy compatibility rewrite): preSerialization replaces object -> projects waiting -> null!
                const legacyListRes = await app.inject({ method: 'GET', url: '/v2/sessions', headers: headersV3 });
                expect(legacyListRes.statusCode, legacyListRes.body).toBe(200);
                expect(legacyListRes.json().sessions[0]?.latestTurnStatus).toBeNull();
                expect(JSON.stringify(V2SessionListResponseSchema.parse(legacyListRes.json()))).toBe(legacyListRes.body);

                // 3. GET /v1/discussions/attention (empty): caches pre-serialized immutable response once, reuses on 2nd call with 0 extra parses.
                immutableSpy.mockClear();
                const attRes1 = await app.inject({ method: 'GET', url: '/v1/discussions/attention', headers: headersV4 });
                expect(attRes1.statusCode, attRes1.body).toBe(200);
                expect(immutableSpy).toHaveBeenCalledTimes(1);
                expect(JSON.stringify(DiscussionAttentionResponseV1Schema.parse(attRes1.json()))).toBe(attRes1.body);
                const attRes2 = await app.inject({ method: 'GET', url: '/v1/discussions/attention', headers: headersV4 });
                expect(attRes2.statusCode, attRes2.body).toBe(200);
                expect(attRes2.body).toBe(attRes1.body);
                expect(immutableSpy).toHaveBeenCalledTimes(1);

                // 4. GET /v2/session-organization (empty): hits recordAssembledResponse fast path with exact schema parity.
                assembledSpy.mockClear();
                const orgRes = await app.inject({ method: 'GET', url: '/v2/session-organization', headers: headersV4 });
                expect(orgRes.statusCode, orgRes.body).toBe(200);
                expect(assembledSpy).toHaveBeenCalledTimes(1);
                expect(assembledSpy.mock.calls[0]?.[0]).toBe(SessionOrganizationSnapshotResponseSchema);
                expect(JSON.stringify(SessionOrganizationSnapshotResponseSchema.parse(orgRes.json()))).toBe(orgRes.body);
            } finally {
                assembledSpy.mockRestore();
                immutableSpy.mockRestore();
            }
        });
    });

    it('Target 2: enableSchemaValidation preserves strict ingress validation and optimizes orderAsDeclared', async () => {
        const ItemSchema = z.object({ a: z.string(), b: z.number(), c: z.optional(z.boolean()) });
        const PayloadSchema = lazyZodSchema(() => z.looseObject({
            id: z.string().check(z.minLength(1)),
            items: z.array(ItemSchema),
        }));

        const app = Fastify();
        enableSchemaValidation(app);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableErrorHandlers(typed);
        typed.post('/strict-ingress', {
            schema: { body: PayloadSchema },
        }, async (req) => ({ received: req.body.id, count: req.body.items.length }));

        try {
            // Valid ingress passes.
            const ok = await typed.inject({
                method: 'POST',
                url: '/strict-ingress',
                payload: { id: 'abc', items: [{ a: 'x', b: 1 }] },
            });
            expect(ok.statusCode).toBe(200);
            expect(ok.json()).toEqual({ received: 'abc', count: 1 });

            // Invalid ingress is strictly rejected with 400.
            const bad = await typed.inject({
                method: 'POST',
                url: '/strict-ingress',
                payload: { id: '', items: [{ a: 123, b: 'nope' }] },
            });
            expect(bad.statusCode).toBe(400);
            expect(bad.json()).toEqual({ error: 'invalid-params' });

            // orderAsDeclared preserves identity for already-ordered payloads and reorders out-of-order arrays/objects cleanly.
            const ordered = { id: '1', items: [{ a: 'one', b: 1 }, { a: 'two', b: 2, c: true }] };
            expect(orderAsDeclared(PayloadSchema, ordered)).toBe(ordered);

            const outOfOrder = { extra: 'tail', items: [{ b: 2, a: 'two' }], id: '2' };
            const normalized = orderAsDeclared(PayloadSchema, outOfOrder);
            expect(Object.keys(normalized)).toEqual(['id', 'items', 'extra']);
            expect(Object.keys(normalized.items[0]!)).toEqual(['a', 'b']);
        } finally {
            await app.close();
        }
    });
});
