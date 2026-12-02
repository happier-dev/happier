import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { executeExternalSessionHistoricalImportCommand } from './externalSessionHistoricalImportCommand';

const statements = vi.hoisted(() => [] as string[]);

vi.mock('@/storage/prismaClientConstruction', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/prismaClientConstruction')>();
    return {
        ...actual,
        createDefaultPrismaClient: (...[url, provider, options]: Parameters<typeof actual.createDefaultPrismaClient>) =>
            actual.createDefaultPrismaClient(url, provider, {
                ...options,
                onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
            }),
    };
});

function readsFrom(table: string): string[] {
    return statements.filter(sql => new RegExp(`^\\s*SELECT\\b[\\s\\S]*\\bFROM\\s+"(?:public"\\.)?"?${table}"`, 'i').test(sql));
}

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('External session historical import command costs (PostgreSQL)', () => {
    let accountId: string;
    let sessionId: string;
    const machineId = randomUUID();

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres();
        await db.$connect();
        accountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        sessionId = (await db.session.create({
            data: {
                accountId,
                tag: `hist-cost-${randomUUID()}`,
                metadata: '{}',
                currentStorageState: 'machine_only',
            },
        })).id;
    });

    afterAll(async () => {
        if (sessionId) await db.session.deleteMany({ where: { id: sessionId } }).catch(() => {});
        if (accountId) await db.account.delete({ where: { id: accountId } }).catch(() => {});
        await shutdownDbClient();
    });

    it('runs read-only inspect in a read snapshot (no Serializable tx) and avoids duplicate SessionSystemRecord reads on finalize', async () => {
        const operationId = `op_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
        const claim = {
            sessionId,
            operationId,
            operationClaimId: `claim_${randomUUID().slice(0, 12)}`,
        };

        const limits = { maxBatchItems: 100, maxSerializedBytes: 1_000_000 };
        statements.length = 0;
        const inspected = await executeExternalSessionHistoricalImportCommand({
            actorUserId: accountId,
            transportMachineId: machineId,
            limits,
            command: { v: 1, kind: 'inspect', claim, expectedRevision: 0 },
        });
        expect(inspected.kind).toBe('authority');
        expect(
            statements.some(sql => /ISOLATION\s+LEVEL\s+SERIALIZABLE/i.test(sql)),
            `inspect statements: ${statements.join(' | ')}`,
        ).toBe(false);

        const begun = await executeExternalSessionHistoricalImportCommand({
            actorUserId: accountId,
            transportMachineId: machineId,
            limits,
            command: {
                v: 1,
                kind: 'begin',
                claim,
                expectedRevision: 0,
                expectedPriorStableStorage: { state: 'machine_only' },
            },
        });
        expect(begun.kind).toBe('ready');
        if (begun.kind !== 'ready') throw new Error(`expected ready, got ${JSON.stringify(begun)}`);

        statements.length = 0;
        const finalized = await executeExternalSessionHistoricalImportCommand({
            actorUserId: accountId,
            transportMachineId: machineId,
            limits,
            command: {
                v: 1,
                kind: 'finalize',
                claim,
                expectedRevision: begun.revision,
                expectedAcceptedThroughServerSeq: begun.acceptedThroughServerSeq ?? 0,
            },
        });
        expect(finalized.kind, JSON.stringify(finalized)).toBe('finalized');
        expect(
            readsFrom('SessionSystemRecord').length,
            `finalize SessionSystemRecord SELECTs: ${readsFrom('SessionSystemRecord').length}`,
        ).toBe(1);
    });
});
