import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    mutateQualifiedConnectedServiceCredential,
    readQualifiedConnectedAccountCredentialCustodiesInTx,
    readQualifiedConnectedAccountCredentialCustodyInTx,
    readQualifiedConnectedServiceCredentialsAccountEncryptionPostStateBatchInTx,
} from './credentialRepository';
import {
    createQualifiedConnectedAccountIdentityDigest,
    createQualifiedConnectedAccountServiceDigest,
} from './identity';

const SERVICE = Object.freeze({
    pluginId: 'example.connected-accounts.post-state-cost',
    localId: 'provider/main',
});

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Qualified connected account post-state batch cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-qca-post-state-cost-',
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 600_000);

    afterEach(async () => {
        await db.serviceAccountToken.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedCredentials(accountId: string, count: number) {
        const refs: Array<{ service: typeof SERVICE; accountId: string }> = [];
        for (let i = 0; i < count; i += 1) {
            const ref = { service: SERVICE, accountId: `present-${String(i).padStart(2, '0')}` };
            const res = await mutateQualifiedConnectedServiceCredential({
                accountId,
                ref,
                expectedCredentialRevision: null,
                authenticationModeId: 'api-key',
                content: { t: 'plain', v: { token: `secret-token-${i}` } },
                metadata: {
                    displayName: `Account ${i}`,
                    scopes: ['account.read'],
                    providerIdentity: { accountId: `provider-${i}` },
                },
            });
            expect(res.status).toBe('written');
            refs.push(ref);
        }
        return refs;
    }

    it('batches missing-ref fallback lookups instead of executing N+1 ServiceAccountToken SELECTs', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const presentRefs = await seedCredentials(account.id, 4);
        const absentRefs = Array.from({ length: 12 }, (_, i) => ({
            service: SERVICE,
            accountId: `absent-${String(i).padStart(2, '0')}`,
        }));

        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                readQualifiedConnectedServiceCredentialsAccountEncryptionPostStateBatchInTx(tx, {
                    accountId: account.id,
                    refs: [...presentRefs, ...absentRefs],
                }),
            ),
        );

        expect(result.size).toBe(presentRefs.length + absentRefs.length);
        for (const ref of presentRefs) {
            const entry = result.get(createQualifiedConnectedAccountIdentityDigest(ref));
            expect(entry?.status).toBe('resolved');
        }
        for (const ref of absentRefs) {
            const entry = result.get(createQualifiedConnectedAccountIdentityDigest(ref));
            expect(entry).toEqual({ status: 'not_found' });
        }

        const tokenSelects = countTableVerb(summary!, 'SELECT', 'ServiceAccountToken');
        const diag = `tokenSelects=${tokenSelects} totalSql=${summary!.sqlCount}`;
        expect(tokenSelects, diag).toBe(2);
    });

    it('executes zero fallback ServiceAccountToken SELECTs when all requested refs exist', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const presentRefs = await seedCredentials(account.id, 6);

        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                readQualifiedConnectedServiceCredentialsAccountEncryptionPostStateBatchInTx(tx, {
                    accountId: account.id,
                    refs: presentRefs,
                }),
            ),
        );

        expect(result.size).toBe(presentRefs.length);
        for (const ref of presentRefs) {
            expect(result.get(createQualifiedConnectedAccountIdentityDigest(ref))?.status).toBe('resolved');
        }

        const tokenSelects = countTableVerb(summary!, 'SELECT', 'ServiceAccountToken');
        expect(tokenSelects, `tokenSelects=${tokenSelects}`).toBe(1);
    });

    it('preserves digest-mismatch and ambiguity failures across batched fallback lookups', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const serviceDigest = createQualifiedConnectedAccountServiceDigest(SERVICE);
        const mismatchRef = { service: SERVICE, accountId: 'corrupt-single' };
        await db.serviceAccountToken.create({
            data: {
                accountId: account.id,
                servicePluginId: SERVICE.pluginId,
                serviceLocalId: SERVICE.localId,
                qualifiedServiceDigest: serviceDigest,
                connectedAccountId: mismatchRef.accountId,
                qualifiedIdentityDigest: `wrong-digest-${randomUUID()}`,
                token: Buffer.from([1, 2, 3]),
                authenticationModeId: 'api-key',
            },
        });

        await expect(
            inReadSnapshot((tx) =>
                readQualifiedConnectedServiceCredentialsAccountEncryptionPostStateBatchInTx(tx, {
                    accountId: account.id,
                    refs: [mismatchRef],
                }),
            ),
        ).rejects.toThrow('Qualified Connected Account digest mismatch');
        await expect(inReadSnapshot(tx => readQualifiedConnectedAccountCredentialCustodiesInTx(tx, [
            { accountId: account.id, ref: { service: SERVICE, accountId: 'absent' } },
            { accountId: account.id, ref: mismatchRef },
        ]))).rejects.toThrow('Qualified Connected Account digest mismatch');

        const ambiguousRef = { service: SERVICE, accountId: 'corrupt-ambiguous' };
        for (let i = 0; i < 2; i += 1) {
            await db.serviceAccountToken.create({
                data: {
                    accountId: account.id,
                    servicePluginId: SERVICE.pluginId,
                    serviceLocalId: SERVICE.localId,
                    qualifiedServiceDigest: serviceDigest,
                    connectedAccountId: ambiguousRef.accountId,
                    qualifiedIdentityDigest: `wrong-ambiguous-${i}-${randomUUID()}`,
                    token: Buffer.from([1, 2, 3]),
                    authenticationModeId: 'api-key',
                },
            });
        }

        await expect(
            inReadSnapshot((tx) =>
                readQualifiedConnectedServiceCredentialsAccountEncryptionPostStateBatchInTx(tx, {
                    accountId: account.id,
                    refs: [ambiguousRef],
                }),
            ),
        ).rejects.toThrow('Ambiguous qualified Connected Account identity');
        await expect(inReadSnapshot(tx => readQualifiedConnectedAccountCredentialCustodyInTx(tx, {
            accountId: account.id, ref: ambiguousRef,
        }))).rejects.toThrow('Ambiguous qualified Connected Account identity');
    });
});
