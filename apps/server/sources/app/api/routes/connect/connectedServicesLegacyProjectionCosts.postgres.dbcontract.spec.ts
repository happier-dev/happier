import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { eventRouter } from '@/app/events/eventRouter';
import { recordConnectedServiceAccountProfileChange } from './connectedServicesAccountProfileChange';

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

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Connected services legacy-account-profile projection cost (PostgreSQL)', () => {
    let accountId: string;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres();
        await db.$connect();
        accountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    });

    afterAll(async () => {
        if (accountId) await db.account.delete({ where: { id: accountId } }).catch(() => {});
        await shutdownDbClient();
    });

    it('skips legacy connected-services projection reads when no legacy sockets are connected', async () => {
        statements.length = 0;
        await inTx(tx => recordConnectedServiceAccountProfileChange({
            tx,
            accountId,
            reason: 'credential-health',
        }));
        expect(readsFrom('ServiceAccountToken').length, `ServiceAccountToken SELECTs: ${readsFrom('ServiceAccountToken').length}`).toBe(0);
        expect(readsFrom('ConnectedServiceAuthGroup').length, `ConnectedServiceAuthGroup SELECTs: ${readsFrom('ConnectedServiceAuthGroup').length}`).toBe(0);
    });

    it('still emits update-account outside the write tx when a legacy 0.2 socket is connected', async () => {
        const emitted: unknown[] = [];
        const legacySocket = {
            id: 'legacy-socket-1',
            data: { userId: accountId, clientType: 'user-scoped' },
            handshake: { auth: {}, headers: {} },
            emit: (event: string, payload: unknown) => {
                if (event === 'update') emitted.push(payload);
            },
        };
        const connection = {
            connectionType: 'user-scoped' as const,
            socket: legacySocket as any,
            userId: accountId,
        };
        eventRouter.addConnection(accountId, connection);
        try {
            let inTxTokenReads = 0;
            statements.length = 0;
            await inTx(async tx => {
                await recordConnectedServiceAccountProfileChange({
                    tx,
                    accountId,
                    reason: 'credential-health',
                });
                inTxTokenReads = readsFrom('ServiceAccountToken').length;
            });
            expect(inTxTokenReads).toBe(0);
            // Allow post-commit legacy projection delivery to settle.
            await new Promise(resolve => setTimeout(resolve, 150));
            expect(emitted.some((msg: any) => msg?.body?.t === 'update-account')).toBe(true);
        } finally {
            eventRouter.removeConnection(accountId, connection);
        }
    });
});
