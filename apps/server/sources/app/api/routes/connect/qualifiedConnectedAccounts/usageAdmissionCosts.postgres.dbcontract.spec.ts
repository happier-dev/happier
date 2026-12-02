import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { initEncrypt } from '@/modules/encrypt';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { createUsageSnapshot } from '../providerAccountUsageTestkit';
import { mutateQualifiedConnectedServiceCredential } from './credentialRepository';
import {
    readQualifiedProviderAccountUsageRecord,
    writeQualifiedProviderAccountUsageRecord,
} from './usageRepository';
import { upsertProviderAccountUsageRecord } from '../providerAccountUsage/recordStorage';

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

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('H5-S8 qualified Connected Services admission costs and ordered refusals (PostgreSQL)', () => {
    let accountId: string;
    let inconsistentAccountId: string;
    const service = { pluginId: 'happier.provider.openai', localId: 'openai-codex' } as const;
    const connectedAccountId = `acct-h5s8-${randomUUID().slice(0, 8)}`;
    let recordId: string;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HANDY_MASTER_SECRET', 'h5s8-admission-cost-test-key');
        await initEncrypt();
        initDbPostgres();
        await db.$connect();

        accountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        // E2EE Account without publicKey/contentPublicKey -> Account encryption state is inconsistent.
        inconsistentAccountId = (await db.account.create({ data: { encryptionMode: 'e2ee', publicKey: null } })).id;

        const cred = await mutateQualifiedConnectedServiceCredential({
            accountId,
            ref: { service, accountId: connectedAccountId },
            expectedCredentialRevision: null,
            authenticationModeId: 'api-key',
            content: { t: 'plain', v: { token: 'secret' } },
            metadata: { displayName: 'H5-S8', scopes: ['account.read'], providerIdentity: { accountId: connectedAccountId } },
        });
        expect(cred.status).toBe('written');
        if (cred.status !== 'written') throw new Error(`expected written, got ${JSON.stringify(cred)}`);

        const snapshot = createUsageSnapshot({
            fetchedAt: Date.UTC(2026, 6, 1),
            recordKey: {
                providerId: 'openai-codex',
                accountSubjectId: connectedAccountId,
                subjectKind: 'account',
                quotaScope: 'account',
            },
        });
        recordId = snapshot.recordId;
        const written = await writeQualifiedProviderAccountUsageRecord({
            accountId,
            recordId: snapshot.recordId,
            recordKey: snapshot.recordKey,
            source: { bindingKind: 'account', ref: { service, accountId: connectedAccountId } },
            expectedCredentialRevision: cred.credentialRevision,
            expectedConfigurationRevision: cred.configurationRevision ?? null,
            payloadMode: 'plain_json_v1',
            status: 'ok',
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
            snapshot,
        });
        expect(written.sourceOutcome.status).toBe('linked');
    });

    afterAll(async () => {
        try {
            await db.account.deleteMany({
                where: { id: { in: [accountId, inconsistentAccountId].filter(Boolean) } },
            }).catch(() => {});
        } finally {
            vi.unstubAllEnvs();
            await shutdownDbClient();
        }
    });

    it('admits Account mode, source and record in one SQL statement and preserves ordered typed refusals', async () => {
        // Happy path: Account mode + source + record folded into 1 SQL statement.
        statements.length = 0;
        const resolved = await readQualifiedProviderAccountUsageRecord({ accountId, recordId });
        expect(resolved.status).toBe('resolved');
        if (resolved.status !== 'resolved') throw new Error('expected resolved');
        expect(resolved.record.recordId).toBe(recordId);
        expect(resolved.sources).toHaveLength(1);
        expect(statements.length, `readQualifiedProviderAccountUsageRecord statements: ${statements.join(' | ')}`).toBe(1);

        // Ordered refusal 1: Account mode inconsistent beats missing source and missing record.
        const modeFirst = await readQualifiedProviderAccountUsageRecord({
            accountId: inconsistentAccountId,
            recordId: 'missing-record-id',
        });
        expect(modeFirst).toEqual({ status: 'storage_mode_mismatch' });

        // Ordered refusal 1b: Missing Account returns storage_mode_mismatch.
        const missingAccount = await readQualifiedProviderAccountUsageRecord({
            accountId: 'nonexistent-account-h5s8',
            recordId,
        });
        expect(missingAccount).toEqual({ status: 'storage_mode_mismatch' });

        // Ordered refusal 2: Missing source beats record payloadMode mismatch.
        const unlinkedSnapshot = createUsageSnapshot({
            fetchedAt: Date.UTC(2026, 6, 2),
            recordKey: {
                providerId: 'openai-codex',
                accountSubjectId: 'unlinked-subject',
                subjectKind: 'account',
                quotaScope: 'account',
            },
        });
        await upsertProviderAccountUsageRecord({
            accountId,
            recordId: unlinkedSnapshot.recordId,
            recordKey: unlinkedSnapshot.recordKey,
            payloadMode: 'sealed_account_scoped_v1',
            status: 'ok',
            fetchedAt: unlinkedSnapshot.fetchedAtMs,
            staleAfterMs: unlinkedSnapshot.staleAfterMs,
            sealedPayload: { format: 'account_scoped_v1', ciphertext: 'YWJj' },
        });
        const sourceBeforeRecord = await readQualifiedProviderAccountUsageRecord({
            accountId,
            recordId: unlinkedSnapshot.recordId,
        });
        expect(sourceBeforeRecord).toEqual({ status: 'not_found' });

        // Ordered refusal 3: Linked source + record payloadMode mismatch returns storage_mode_mismatch.
        await db.providerAccountUsageRecord.update({
            where: { accountId_recordId: { accountId, recordId } },
            data: {
                payloadMode: 'sealed_account_scoped_v1',
                snapshot: null,
                sealedPayload: { format: 'account_scoped_v1', ciphertext: 'YWJj' },
            },
        });
        try {
            const payloadMismatch = await readQualifiedProviderAccountUsageRecord({ accountId, recordId });
            expect(payloadMismatch).toEqual({ status: 'storage_mode_mismatch' });
        } finally {
            const restored = createUsageSnapshot({
                fetchedAt: Date.UTC(2026, 6, 1),
                recordKey: {
                    providerId: 'openai-codex',
                    accountSubjectId: connectedAccountId,
                    subjectKind: 'account',
                    quotaScope: 'account',
                },
            });
            await db.providerAccountUsageRecord.update({
                where: { accountId_recordId: { accountId, recordId } },
                data: {
                    payloadMode: 'plain_json_v1',
                    snapshot: restored as any,
                    sealedPayload: null,
                },
            });
        }
    });
});
