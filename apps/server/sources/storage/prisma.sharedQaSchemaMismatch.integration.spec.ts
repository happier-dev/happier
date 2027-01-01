import Fastify from 'fastify';
import { io as ioClient } from 'socket.io-client';
import { Server } from 'socket.io';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { renderPrismaCompatibleSqliteDatabaseUrl } from '@happier-dev/cli-common/firstPartyRuntime/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { auth } from '@/app/auth/auth';
import { startSocket } from '@/app/api/socket';
import { enrollMachineForSocket } from '@/app/api/testkit/machineSocketCredential.testkit';
import type { Fastify as AppFastify } from '@/app/api/types';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { logger } from '@/utils/logging/log';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { symbols, type DestinationStream } from 'pino';
import { db, withSqliteReadSnapshot, type TransactionClient } from './prisma';

describe('shared QA schema errors at the Prisma and socket boundaries', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-shared-schema-',
            initAuth: true,
            env: { HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'dev-test' },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['root', 'batch', 'interactive', 'snapshot'] as const)('keeps Prisma validation names through the real query and HTTP diagnostic without query values (%s)', async mode => {
        harness.resetEnv({ HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'dev-test' });
        const records: Record<string, unknown>[] = [];
        const stream = Reflect.get(logger, symbols.streamSym) as DestinationStream;
        const sink = vi.spyOn(stream, 'write').mockImplementation(chunk => { records.push(JSON.parse(String(chunk))); });
        const app = Fastify({ logger: false });
        enableErrorHandlers(app as unknown as AppFastify);
        const query = (client: Pick<TransactionClient, 'account'>) => client.account.findMany({
            where: {
                id: 'private-query-value',
                // Prisma's generic input permits extra properties; runtime validation rejects this one.
                reporterMachineId: 'private-query-value',
            },
        });
        app.get('/validation-query', async () => {
            if (mode === 'batch') return db.$transaction([query(db)]);
            if (mode === 'interactive') return db.$transaction(tx => query(tx));
            if (mode === 'snapshot') return withSqliteReadSnapshot(tx => query(tx));
            return query(db);
        });
        try {
            const response = await app.inject({ method: 'GET', url: '/validation-query' });
            expect(response.statusCode).toBe(500);
            expect(response.json()).toMatchObject({ code: 'database_query_validation_failed', statusCode: 500 });
            expect(records).toEqual(expect.arrayContaining([expect.objectContaining({
                module: 'fastify-error', errorClass: 'PrismaClientValidationError',
                errorCode: 'database_query_validation_failed', httpStatus: 500,
                prismaModel: 'Account', prismaOperation: 'findMany',
                validationSummary: ['Unknown argument: reporterMachineId'],
            })]));
            expect(JSON.stringify(records)).not.toContain('private-query-value');
            expect(response.body).not.toContain('reporterMachineId');
            expect(response.body).not.toContain('private-query-value');
        } finally { sink.mockRestore(); await app.close(); }
    });

    it('reproduces the captured old catalog selector while the current Machine-qualified selector reads successfully', async () => {
        harness.resetEnv({ HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'dev-test' });
        const identity = {
            accountId: 'validation-capture', eventPluginId: 'validation-capture',
            reporterMaterializationId: 'validation-capture', scopeKey: 'validation-capture',
        };
        // Exact old producer shape observed in runtime-47234f634be4…-2BFezb,
        // startServer-FJNPRU7R.js:2:9295460. Deliberately bypass current input types.
        const legacyArgs = { where: { accountId_eventPluginId_reporterMaterializationId_scopeKey: identity } } as unknown as
            Parameters<TransactionClient['automationEventSourceCatalogStatus']['findUnique']>[0];
        const failure: unknown = await db.automationEventSourceCatalogStatus.findUnique(legacyArgs).catch(error => error);
        expect(failure).toMatchObject({
            code: 'database_query_validation_failed',
            diagnostic: { prismaModel: 'AutomationEventSourceCatalogStatus', prismaOperation: 'findUnique',
                validationSummary: expect.arrayContaining(['Unknown argument: accountId_eventPluginId_reporterMaterializationId_scopeKey']) },
        });
        await expect(db.automationEventSourceCatalogStatus.findUnique({ where: {
            accountId_eventPluginId_reporterMachineId_reporterMaterializationId_scopeKey: {
                ...identity, reporterMachineId: 'validation-capture',
            },
        } })).resolves.toBeNull();
    });

    it('serves read snapshots beside diagnostic snapshot queries', async () => {
        harness.resetEnv({ HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'dev-test' });
        const account = await db.account.create({ data: { publicKey: 'diagnostic-snapshot-fixture' } });
        expect(await withSqliteReadSnapshot(tx => tx.account.findUnique({
            where: { id: account.id }, select: { id: true },
        }))).toEqual({ id: account.id });
    });

    it.each([
        { code: 'P2021', change: 'ALTER TABLE "Machine" RENAME TO "MissingMachine"', restore: 'ALTER TABLE "MissingMachine" RENAME TO "Machine"' },
        { code: 'P2022', change: 'ALTER TABLE "Machine" RENAME COLUMN "installationMlDsa65PublicKey" TO "missingInstallationPublicKey"', restore: 'ALTER TABLE "Machine" RENAME COLUMN "missingInstallationPublicKey" TO "installationMlDsa65PublicKey"' },
    ])('preserves $code while making query and transaction errors actionable, and refuses the handshake as unavailable', async ({ code, change, restore }) => {
        harness.resetEnv({ HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'dev-test', AUTH_REQUIRED_LOGIN_PROVIDERS: undefined });
        const account = await db.account.create({ data: { publicKey: `schema-${code}` } });
        const machine = await db.machine.create({ data: { id: `schema-machine-${code}`, accountId: account.id, metadata: '{}' } });
        const machineAuth = await enrollMachineForSocket(machine.id);
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        await app.listen({ port: 0, host: '127.0.0.1' });
        const address = app.server.address();
        if (typeof address !== 'object' || address === null) throw new Error('Missing test server address');
        await db.$executeRawUnsafe(change);
        const query = () => db.machine.findFirst({ select: { id: true, installationMlDsa65PublicKey: true } });
        const socket = ioClient(`http://127.0.0.1:${address.port}`, {
            autoConnect: false,
            path: '/v1/updates',
            transports: ['websocket'],
            reconnection: false,
            auth: machineAuth,
        });
        try {
            for (const execute of [
                query,
                () => db.$transaction([query()]),
                () => withSqliteReadSnapshot(tx => tx.machine.findFirst({ select: { id: true, installationMlDsa65PublicKey: true } })),
            ]) {
                const error = await execute().then(() => { throw new Error('Query unexpectedly succeeded'); }, error => error);
                expect(error).toMatchObject({ code });
                expect(String(error)).toMatch(/QA snapshot.*current shared dev schema.*reload a newer snapshot/i);
            }
            for (const read of [
                (query: (tx: TransactionClient) => Promise<unknown>) => db.$transaction(query),
                (query: (tx: TransactionClient) => Promise<unknown>) => withSqliteReadSnapshot(query),
            ]) {
                let caughtInside: unknown;
                const error = await read(async tx => {
                    try {
                        return await tx.machine.findFirst({ select: { id: true, installationMlDsa65PublicKey: true } });
                    } catch (error) {
                        caughtInside = error;
                        expect(error).toMatchObject({ code });
                        expect(String(error)).toMatch(/QA snapshot.*current shared dev schema.*reload a newer snapshot/i);
                        throw error;
                    }
                }).then(() => { throw new Error('Query unexpectedly succeeded'); }, error => error);
                expect(error).toBe(caughtInside);
            }
            await expect(withSqliteReadSnapshot(tx => tx.account.update({
                where: { id: account.id }, data: { seq: { increment: 1 } },
            }))).rejects.toThrow();
            expect(await withSqliteReadSnapshot(tx => tx.account.findUnique({
                where: { id: account.id }, select: { id: true, seq: true },
            }))).toEqual({ id: account.id, seq: account.seq });
            expect((await db.account.update({ where: { id: account.id }, data: { seq: { increment: 1 } } })).seq)
                .toBe(account.seq + 1);
            harness.resetEnv({ HAPPIER_STACK_SHARED_DB_SOURCE_STACK: undefined });
            const ordinaryError = await query().then(() => null, error => error);
            expect(ordinaryError).toMatchObject({ code });
            expect(String(ordinaryError)).not.toContain('reload a newer snapshot');
            harness.resetEnv({ HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'dev-test' });
            const rejected = new Promise<Error & { data?: unknown }>((resolve, reject) => {
                socket.once('connect_error', resolve);
                socket.once('connect', () => reject(new Error('Incompatible socket unexpectedly connected')));
            });
            socket.connect();
            const error = await rejected;
            if (code === 'P2021') {
                // A computer's own sign-in reads the Machine table first; without it the check itself is unavailable.
                expect(error.data).toMatchObject({ error: 'upstream_error', statusCode: 503 });
            } else {
                expect(error.data).toMatchObject({ error: 'shared_qa_schema_mismatch', statusCode: 503 });
                expect(error.message).toMatch(/QA snapshot.*current shared dev schema.*reload a newer snapshot/i);
            }
        } finally {
            socket.close();
            await db.$executeRawUnsafe(restore);
            await app.close();
        }
    });

    it('keeps unrelated Prisma failures unchanged on a shared QA server', async () => {
        harness.resetEnv();
        await db.account.create({ data: { publicKey: 'duplicate-schema-fixture' } });
        const error = await db.account.create({ data: { publicKey: 'duplicate-schema-fixture' } })
            .then(() => null, error => error);
        expect(error).toMatchObject({ code: 'P2002' });
        expect(String(error)).not.toContain('reload a newer snapshot');
    });

    it('reports a socket event query failure through its existing log while preserving its acknowledgement', async () => {
        harness.resetEnv({ AUTH_REQUIRED_LOGIN_PROVIDERS: undefined });
        const account = await db.account.create({ data: { publicKey: 'event-schema-fixture' } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        const io = app.machineDaemonPresence;
        if (!(io instanceof Server)) throw new Error('Missing socket test server');
        await app.listen({ port: 0, host: '127.0.0.1' });
        const address = app.server.address();
        if (typeof address !== 'object' || address === null) throw new Error('Missing test server address');
        const socket = ioClient(`http://127.0.0.1:${address.port}`, {
            path: '/v1/updates', transports: ['websocket'], reconnection: false, auth: { token },
        });
        let changedSchema = false;
        // Pino is the log-output boundary; preserve all real socket and domain logic.
        const output = vi.spyOn(logger, 'error');
        try {
            await new Promise<void>((resolve, reject) => {
                socket.once('connect', resolve);
                socket.once('connect_error', reject);
            });
            // Client connect precedes asynchronous server admission. Observe
            // the real transport's installed handler before sending the query.
            await vi.waitFor(() => expect(io.sockets.sockets.get(socket.id!)?.listeners('access-key-get').length).toBe(1));
            await db.$executeRawUnsafe('ALTER TABLE "AccessKey" RENAME TO "EventMissingAccessKey"');
            changedSchema = true;
            const response = await socket.timeout(5_000).emitWithAck('access-key-get', {
                sessionId: 'fixture-session', machineId: 'fixture-machine',
            });
            expect(response).toEqual({ ok: false, error: 'Internal error' });
            expect(output.mock.calls.some(call => String(call[1]).includes('reload a newer snapshot'))).toBe(true);
        } finally {
            output.mockRestore();
            socket.close();
            if (changedSchema) await db.$executeRawUnsafe('ALTER TABLE "EventMissingAccessKey" RENAME TO "AccessKey"');
            await app.close();
        }
    });

    it('exits startup with the same actionable diagnostic when its real database query fails', () => {
        const result = spawnSync(process.execPath, [
            './scripts/runTsx.mjs', '--tsconfig', './tsconfig.exec.json',
            './sources/main.light.ts', '--claim-home-owner=missing-fixture-account',
        ], {
            cwd: process.cwd(),
            env: {
                ...harness.envBase,
                DATABASE_URL: renderPrismaCompatibleSqliteDatabaseUrl({
                    dbPath: join(harness.baseDir, 'startup-missing-schema.sqlite'), platform: process.platform,
                }),
                HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'dev-test',
                HAPPIER_SQLITE_AUTO_MIGRATE: '0',
                HAPPIER_MANAGED_RELAY_PURPOSE: undefined,
            },
            encoding: 'utf8',
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('shared_qa_schema_mismatch');
        expect(result.stderr).toMatch(/QA snapshot.*current shared dev schema.*reload a newer snapshot/i);
    });
});
