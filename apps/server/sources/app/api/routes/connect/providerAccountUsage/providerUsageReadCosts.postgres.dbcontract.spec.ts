import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { initEncrypt } from '@/modules/encrypt';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { createUsageSnapshot } from '../providerAccountUsageTestkit';
import { readProviderAccountUsageHistoryWitnessRow, upsertProviderAccountUsageRecord } from './recordStorage';
import { createQualifiedConnectedAccountGroup } from '../qualifiedConnectedAccounts/groupRepository';
import { mutateQualifiedConnectedServiceCredential } from '../qualifiedConnectedAccounts/credentialRepository';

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

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Provider account usage and connected-group read/write costs (PostgreSQL)', () => {
    let accountId: string;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HANDY_MASTER_SECRET', 'provider-usage-cost-test-key');
        await initEncrypt();
        initDbPostgres();
        await db.$connect();
        accountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    });

    afterAll(async () => {
        if (accountId) await db.account.delete({ where: { id: accountId } }).catch(() => {});
        await shutdownDbClient();
    });

    it('writes a usage record without re-reading it and reads a history witness in one query', async () => {
        const snapshot = createUsageSnapshot({ fetchedAt: Date.UTC(2026, 5, 1) });
        statements.length = 0;
        const stored = await upsertProviderAccountUsageRecord({
            accountId,
            recordId: snapshot.recordId,
            recordKey: snapshot.recordKey,
            payloadMode: 'plain_json_v1',
            status: 'ok',
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
            snapshot,
        });
        expect(stored.recordId).toBe(snapshot.recordId);
        expect(statements.length, `upsertProviderAccountUsageRecord statements: ${statements.join(' | ')}`).toBe(1);

        const witnessId = `witness-${randomUUID()}`;
        await db.providerAccountUsageHistory.create({
            data: {
                id: witnessId,
                accountId,
                recordId: snapshot.recordId,
                observedAt: new Date(snapshot.fetchedAtMs),
                payload: { v: 1, content: { t: 'plain', v: snapshot } },
            },
        });
        statements.length = 0;
        const witness = await readProviderAccountUsageHistoryWitnessRow({
            accountId,
            recordId: snapshot.recordId,
            witness: { id: witnessId, observedAtMs: snapshot.fetchedAtMs },
        }, db);
        expect(witness?.id).toBe(witnessId);
        expect(statements.length, `readProviderAccountUsageHistoryWitnessRow statements: ${statements.join(' | ')}`).toBe(1);
    });

    it('reads all initial group member credentials in one batch query in createQualifiedConnectedAccountGroup', async () => {
        const service = { pluginId: 'happier.provider.openai', localId: 'openai-codex' } as const;
        const memberIds = Array.from({ length: 5 }, (_, i) => `acct-${i}-${randomUUID().slice(0, 8)}`);
        for (const connectedAccountId of memberIds) {
            const mutated = await mutateQualifiedConnectedServiceCredential({
                accountId,
                ref: { service, accountId: connectedAccountId },
                expectedCredentialRevision: null,
                authenticationModeId: 'api-key',
                content: { t: 'plain', v: { token: 'secret' } },
                metadata: { displayName: connectedAccountId, scopes: ['account.read'], providerIdentity: { accountId: connectedAccountId } },
            });
            expect(mutated.status).toBe('written');
        }
        statements.length = 0;
        const singleCreated = await createQualifiedConnectedAccountGroup({
            accountId,
            service,
            group: { groupId: `grp-1-${randomUUID().slice(0, 8)}`, displayName: 'Single Group' },
            initialMembers: [{ connectedAccountId: memberIds[0]!, enabled: true }],
            activeConnectedAccountId: memberIds[0]!,
        });
        expect(singleCreated.status).toBe('written');
        const singleTokenSelects = readsFrom('ServiceAccountToken').length;

        statements.length = 0;
        const batchCreated = await createQualifiedConnectedAccountGroup({
            accountId,
            service,
            group: { groupId: `grp-5-${randomUUID().slice(0, 8)}`, displayName: 'Batch Group' },
            initialMembers: memberIds.map(connectedAccountId => ({ connectedAccountId, enabled: true })),
            activeConnectedAccountId: memberIds[0]!,
        });
        expect(batchCreated.status).toBe('written');
        const batchTokenSelects = readsFrom('ServiceAccountToken').length;
        // Credential lookup is O(1) in initialMembers count (1 batched findMany instead of N findUnique calls).
        expect(batchTokenSelects, `1-member=${singleTokenSelects}, 5-member=${batchTokenSelects}`).toBe(singleTokenSelects);
    });
});
