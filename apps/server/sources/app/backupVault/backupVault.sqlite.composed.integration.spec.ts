import { createHmac } from 'node:crypto';
import { createDeferred } from '@/testkit/createDeferred';
import { renderAuthEmailV1 } from '@/app/auth/email/renderAuthEmail';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Expo } from 'expo-server-sdk';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readBackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { writeVerifiedAccountBackupVaultInTx } from '@/app/plans/accountPlanAddOns';
import { db } from '@/storage/db';
import { materializeDailyAccountCosts } from '@/app/economics/operatorCosts';
import { registerAccountPlanRoute } from '@/app/plans/registerAccountPlanRoute';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { registerBackupVaultRoutes } from './routes';
import { registerTermsAcceptanceRoutes } from '@/app/legal/termsAcceptanceRoutes';
import { deleteAccountForErasure, finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { eraseExpiredBackupVaultForAccount, eraseExpiredBackupVaults, markBackupVaultAttached, markBackupVaultLapsedInTx, readAttachedBackupVaultPrefixInTx } from './lifecycle';
import { backupVaultLapseKey } from './lapseWindow';
import { deliverDueBackupVaultLapseNotices } from './lapseNotices';
import type { AuthEmailDelivery, AuthEmailMessage } from '@/app/auth/email/authEmailDelivery';
import { startBillingReconciliationWorker } from '@/app/billing/billingReconciliationWorker';
import { billingRoutes } from '@/app/billing/registerBillingRoutes';
import { reconcileBillingForRef } from '@/app/billing/reconcileBilling';
import type { PolarClient } from '@/app/billing/polarClient';
import { startRetentionWorker } from '@/app/retention/runtime/startRetentionWorker';

// Replace only the external SMTP transport. The sweep still resolves and renders the notices.
const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn(async (_mail: { to: string }) => {}) }));
vi.mock('nodemailer', () => ({ createTransport: () => ({ sendMail }) }));

const GB = 1_000_000_000;
const accountId = '91af2c4a-0fda-4a80-b770-1d42289634c0';
const otherId = 'c12345678901234567891';
const productId = '11111111-1111-4111-8111-111111111101';
const product500Id = '11111111-1111-4111-8111-111111111102';
const env = {
    HAPPIER_BACKUP_VAULT__CONFIG: JSON.stringify({ v: 1, tiers: [
        { id: 'vault_100gb', storageBytes: 100 * GB, polarProductId: productId, amountMinor: 500, currency: 'usd' },
        { id: 'vault_500gb', storageBytes: 500 * GB, polarProductId: product500Id, amountMinor: 1500, currency: 'usd' },
    ] }),
    HAPPIER_BACKUP_VAULT__B2: JSON.stringify({ v: 1, endpoint: 'https://s3.us-east-005.backblazeb2.com',
        region: 'us-east-005', bucket: 'vault-fixture', bucketId: 'bucket-1',
        applicationKeyId: 'operator-id', applicationKey: 'operator-secret' }),
};

describe('Backup Vault B2 admission', () => {
    let harness: LightSqliteHarness;
    async function sendLapseNotices(lapsedAt: string, now: Date, mailDelivery: AuthEmailDelivery = {
        isReady: async () => true,
        deliver: async () => ({ status: 'sent' }),
    }): Promise<void> {
        vi.useFakeTimers({ toFake: ['Date'], now });
        try {
            await deliverDueBackupVaultLapseNotices({ lapses: [{ accountId, lapsedAt }], now, env: process.env, mailDelivery });
        } finally { vi.useRealTimers(); }
    }

    async function deliverRecordedLapseNotices(): Promise<void> {
        const { value: lapsedAt } = await db.simpleCache.findUniqueOrThrow({
            where: { key: `backup-vault.lapsed-at.v1:${accountId}` },
        });
        await sendLapseNotices(lapsedAt, new Date(Date.parse(lapsedAt) + 23 * 86_400_000));
    }

    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-vault-b2-', initEncrypt: true }); }, 120_000);
    afterAll(async () => { await harness.close(); });
    beforeEach(async () => {
        vi.unstubAllGlobals();
        harness.resetEnv();
        Object.assign(process.env, env);
        await db.simpleCache.deleteMany({ where: { key: { in: [
            `billing.polar-backup-vault.v1:${accountId}`,
            `billing.polar-backup-vault.v1:${otherId}`,
            `backup-vault.b2-attached.v1:${accountId}`,
            backupVaultLapseKey(accountId),
            backupVaultLapseKey(otherId),
            `backup-vault.lapse-purchase.v1:${accountId}`,
            `backup-vault.deleting.v1:${accountId}`,
        ] } } });
        await db.simpleCache.deleteMany({ where: { key: `backup-vault.generation.v1:${accountId}` } });
        await db.simpleCache.deleteMany({ where: { key: { startsWith: `backup-vault.retired.v1:${accountId}:` } } });
        await db.simpleCache.deleteMany({ where: { key: { startsWith: `backup-vault.notice.v1:${accountId}:` } } });
        await db.accountPushToken.deleteMany({ where: { accountId } });
        await db.simpleCache.deleteMany({ where: { key: { startsWith: `backup-vault.notice.v1:${otherId}:` } } });
        await db.accountChange.deleteMany({ where: { accountId: { in: [accountId, otherId] } } });
        await db.artifact.deleteMany({ where: { accountId: { in: [accountId, otherId] } } });
        await db.account.deleteMany({ where: { id: { in: [accountId, otherId] } } });
        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: 'plain' } });
        await db.account.create({ data: { id: otherId, publicKey: null, encryptionMode: 'plain' } });
        await db.accountEmail.create({ data: { accountId, address: 'vault-owner@example.test', normalizedEmail: 'vault-owner@example.test' } });
    });

    it('admits a self-hosted Account to its scoped B2 prefix without Polar and reports operator-managed storage', async () => {
        delete process.env.HAPPIER_PLANS__CONFIG;
        delete process.env.HAPPIER_BACKUP_VAULT__CONFIG;
        const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
            calls.push({ path, body });
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [
                { fileName: `accounts/${accountId}/vault/data`, fileId: 'file-1', action: 'upload', contentLength: 600 * GB },
            ], nextFileName: null, nextFileId: null });
            if (path.endsWith('/b2_create_key')) return Response.json({ applicationKeyId: 'scoped-id',
                applicationKey: 'scoped-secret', namePrefix: body.namePrefix, bucketIds: ['bucket-1'],
                capabilities: body.capabilities, expirationTimestamp: Date.now() + 3_600_000 });
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 1 } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ prefix: `accounts/${accountId}/vault`,
                storageBytes: null, usageBytes: 600 * GB, accessKeyId: 'scoped-id' });
            expect(calls.find(call => call.path.endsWith('/b2_create_key'))?.body).toMatchObject({
                namePrefix: `accounts/${accountId}/vault/`, bucketIds: ['bucket-1'],
                capabilities: ['listAllBucketNames', 'listFiles', 'readFiles', 'writeFiles', 'deleteFiles'],
            });
        } finally { await app.close(); }
    });

    it('does not grant operator-managed storage when Cloud plans are configured without Vault tiers', async () => {
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        delete process.env.HAPPIER_BACKUP_VAULT__CONFIG;
        const fetchImpl = vi.fn<typeof fetch>();
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 1 } });
            expect(response.statusCode).toBe(503);
            expect(response.json()).toMatchObject({ error: 'vault_unavailable' });
            expect(fetchImpl).not.toHaveBeenCalled();
        } finally { await app.close(); }
    });

    it('keeps the verified 500 GB tier available above the 100 GB limit', async () => {
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId: product500Id, tierId: 'vault_500gb', storageBytes: 500 * GB,
        }));
        let usageBytes = 150 * GB;
        const scopes: Record<string, unknown>[] = [];
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [
                { fileName: `accounts/${accountId}/vault/data`, fileId: 'file-1', action: 'upload', contentLength: usageBytes },
            ], nextFileName: null, nextFileId: null });
            if (path.endsWith('/b2_create_key')) {
                scopes.push(body);
                return Response.json({ applicationKeyId: 'scoped-id', applicationKey: 'scoped-secret',
                    namePrefix: body.namePrefix, bucketIds: ['bucket-1'], capabilities: body.capabilities,
                    expirationTimestamp: Date.now() + 3_600_000 });
            }
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 1 } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ storageBytes: 500 * GB, usageBytes: 150 * GB });
            const exhausted = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 400 * GB } });
            expect(exhausted.statusCode).toBe(409);
            expect(exhausted.json()).toMatchObject({ error: 'vault_quota_exceeded', storageBytes: 500 * GB });
            usageBytes = 500 * GB + 1;
            const restore = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 0 } });
            const prune = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 0, operation: 'prune' } });
            expect.soft(restore.statusCode, restore.body).toBe(200);
            expect.soft(restore.json()).toMatchObject({ usageBytes, storageBytes: 500 * GB });
            expect.soft(scopes[1]).toMatchObject({ namePrefix: `accounts/${accountId}/vault/`,
                capabilities: ['listAllBucketNames', 'listFiles', 'readFiles'] });
            expect.soft(prune.statusCode, prune.body).toBe(200);
            expect.soft(scopes[2]).toMatchObject({ namePrefix: `accounts/${accountId}/vault/`,
                capabilities: ['listAllBucketNames', 'listFiles', 'readFiles', 'writeFiles', 'deleteFiles'] });
            const backup = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 1 } });
            expect(backup.statusCode).toBe(409);
            expect(scopes).toHaveLength(3);
        } finally { await app.close(); }
    });

    it('returns an existing repository prefix for recovery with read-only credentials', async () => {
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
        }));
        const ownPrefix = `accounts/${accountId}/vault/`;
        const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [
                { fileName: ownPrefix + 'abandoned/config', fileId: 'hidden', action: 'hide', contentLength: 0 },
                { fileName: ownPrefix + 'abandoned/config', fileId: 'old', action: 'upload', contentLength: 300 },
                { fileName: ownPrefix + 'env-recovered/config', fileId: 'current', action: 'upload', contentLength: 300 },
            ] });
            if (path.endsWith('/b2_create_key')) {
                const key = JSON.parse(String(init?.body));
                expect(key.namePrefix).toBe(ownPrefix);
                expect(key.capabilities).toEqual(['listAllBucketNames', 'listFiles', 'readFiles']);
                return Response.json({ applicationKeyId: 'recovery-id', applicationKey: 'secret',
                    bucketIds: ['bucket-1'], namePrefix: key.namePrefix, capabilities: key.capabilities,
                    expirationTimestamp: Date.now() + 3_600_000 });
            }
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 0, operation: 'recover' } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ repositoryPrefix: 'env-recovered', accessKeyId: 'recovery-id' });
        } finally { await app.close(); }
    });

    it('records a preview draft’s consent only at unattended Vault admission for the consenting Account', async () => {
        process.env.HAPPIER_CANONICAL_SERVER_URL = 'https://api.happier.dev';
        const terms = { version: '2026-12-06' };
        await inTx(async tx => {
            for (const id of [accountId, otherId]) await writeVerifiedAccountBackupVaultInTx(tx, id, {
                productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
            });
        });
        const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [] });
            if (path.endsWith('/b2_create_key')) {
                const key = JSON.parse(String(init?.body));
                return Response.json({ applicationKeyId: 'key', applicationKey: 'secret', bucketIds: ['bucket-1'],
                    namePrefix: key.namePrefix, capabilities: key.capabilities, expirationTimestamp: Date.now() + 3_600_000 });
            }
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        const author = (kind: 'account' | 'terminal' | 'api_token') => app.inject({
            method: 'POST', url: '/v1/account/backup-vault/preview-consent',
            headers: { 'x-test-user-id': accountId, 'x-test-auth-token-kind': kind }, payload: terms,
        });
        try {
            expect((await author('api_token')).json()).toEqual({ error: 'present_user_required' });
            expect((await author('terminal')).json()).toEqual({ error: 'present_user_required' });
            const authored = await author('account');
            expect(authored.statusCode, authored.body).toBe(200);
            expect(await db.accountLegalAcceptance.count()).toBe(0);
            expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.b2-attached.v1:${accountId}` } })).toBeNull();
            expect(fetchImpl).not.toHaveBeenCalled();
            const acceptance = authored.json<{ version: string; previewProof: string }>();
            const execute = (requester: string, termsAcceptance = acceptance) => app.inject({
                method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': requester, 'x-test-auth-token-kind': 'terminal' },
                payload: { requestedBytes: 1, termsAcceptance },
            });
            expect((await execute(otherId)).json()).toEqual({ error: 'terms_acceptance_required' });
            expect((await execute(accountId, { ...acceptance, version: '2025-01-01' })).json())
                .toEqual({ error: 'terms_acceptance_required' });
            expect((await execute(accountId, { ...acceptance, previewProof: 'A'.repeat(43) })).json())
                .toEqual({ error: 'terms_acceptance_required' });
            expect(await db.accountLegalAcceptance.count()).toBe(0);
            expect(fetchImpl).not.toHaveBeenCalled();
            const executed = await execute(accountId);
            expect(executed.statusCode, executed.body).toBe(200);
            expect((await execute(accountId)).statusCode).toBe(200);
            expect(await db.accountLegalAcceptance.findMany({ select: { accountId: true, context: true, termsVersion: true } }))
                .toEqual([{ accountId, context: 'backup_vault', termsVersion: terms.version }]);
        } finally { await app.close(); }
    });

    it('issues an entitled Account without a verified mailbox a short-lived key scoped to its prefix', async () => {
        await db.accountEmail.deleteMany({ where: { accountId } });
        process.env.HAPPIER_CANONICAL_SERVER_URL = 'https://api.happier.dev';
        const config = readBackupVaultConfig(process.env);
        if (!config.ok || !config.config) throw new Error('missing fixture tier');
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
        }));
        const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
            calls.push({ path: url.pathname, body });
            if (url.pathname.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com',
                    downloadUrl: 'https://f001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (url.pathname.endsWith('/b2_list_file_versions')) return Response.json({ files: [
                { fileName: `accounts/${accountId}/vault/data`, fileId: 'file-1', action: 'upload', contentLength: 10 * GB },
            ] });
            if (url.pathname.endsWith('/b2_create_key')) return Response.json({ applicationKeyId: 'scoped-id',
                applicationKey: 'scoped-secret', namePrefix: `accounts/${accountId}/vault/`,
                bucketIds: ['bucket-1'], capabilities: ['listAllBucketNames', 'listFiles', 'readFiles', 'writeFiles', 'deleteFiles'],
                options: ['s3'],
                expirationTimestamp: Date.now() + 3_600_000 });
            return new Response('{}', { status: 404 });
        });
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        registerTermsAcceptanceRoutes(app, process.env);
        try {
            const missingTerms = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 5 * GB } });
            expect(missingTerms.statusCode).toBe(403);
            expect(missingTerms.json()).toEqual({ error: 'terms_acceptance_required' });
            expect(fetchImpl).not.toHaveBeenCalled();
            const scopedHeaders = { 'x-test-user-id': accountId, 'x-test-auth-token-kind': 'api_token' };
            const forged = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: scopedHeaders, payload: { requestedBytes: 5 * GB,
                    termsAcceptance: { version: '2026-12-06' } } });
            expect(forged.statusCode).toBe(403);
            expect(forged.json()).toEqual({ error: 'present_user_required' });
            expect(await db.accountLegalAcceptance.count({ where: { accountId } })).toBe(0);
            expect(fetchImpl).not.toHaveBeenCalled();
            const response = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 5 * GB,
                    termsAcceptance: { version: '2026-12-06' } } });
            expect(response.statusCode).toBe(200);
            expect(await db.accountLegalAcceptance.findMany({ where: { accountId } })).toEqual([
                expect.objectContaining({ termsVersion: '2026-12-06', context: 'backup_vault', acceptedAt: expect.any(Date) }),
            ]);
            expect(response.json()).toMatchObject({ endpoint: 'https://s3.us-east-005.backblazeb2.com',
                bucket: 'vault-fixture', prefix: `accounts/${accountId}/vault`,
                accessKeyId: 'scoped-id', secretAccessKey: 'scoped-secret' });
            expect(calls.find(call => call.path.endsWith('/b2_create_key'))?.body).toMatchObject({
                bucketIds: ['bucket-1'], namePrefix: `accounts/${accountId}/vault/`,
                capabilities: ['listAllBucketNames', 'listFiles', 'readFiles', 'writeFiles', 'deleteFiles'],
            });
            expect(calls.some(call => call.path.endsWith('/b2_create_key') && JSON.stringify(call.body).includes(otherId))).toBe(false);
            const unattended = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId, 'x-test-auth-token-kind': 'terminal' },
                payload: { requestedBytes: 5 * GB } });
            expect(unattended.statusCode).toBe(200);
            expect(await db.accountLegalAcceptance.count({ where: { accountId } })).toBe(1);
        } finally { await app.close(); }
    });

    it('refuses missing entitlement and refuses quota exhaustion without minting a B2 key', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async (input) => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [
                { fileName: `accounts/${accountId}/vault/data`, fileId: 'file-1', action: 'upload', contentLength: 99 * GB },
            ], nextFileName: null, nextFileId: null });
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        const request = () => app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
            headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 2 * GB } });
        try {
            expect((await request()).statusCode).toBe(403);
            expect(fetchImpl).not.toHaveBeenCalled();
            await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
                productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
            }));
            const exhausted = await request();
            expect(exhausted.statusCode).toBe(409);
            expect(exhausted.json()).toMatchObject({ error: 'vault_quota_exceeded', usageBytes: 99 * GB,
                storageBytes: 100 * GB });
            expect(fetchImpl.mock.calls.some(([input]) => String(input).endsWith('/b2_create_key'))).toBe(false);
        } finally { await app.close(); }
    });

    it('fails closed without an operator B2 configuration', async () => {
        const config = readBackupVaultConfig(process.env);
        if (!config.ok || !config.config) throw new Error('missing fixture tier');
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
        }));
        delete process.env.HAPPIER_BACKUP_VAULT__B2;
        const fetchImpl = vi.fn<typeof fetch>();
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 1 } });
            expect(response.statusCode).toBe(503);
            expect(fetchImpl).not.toHaveBeenCalled();
        } finally { await app.close(); }
    });

    it('keeps restore access available at the storage limit with a read-only key', async () => {
        const config = readBackupVaultConfig(process.env);
        if (!config.ok || !config.config) throw new Error('missing fixture tier');
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
        }));
        let requestedCapabilities: unknown;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [
                { fileName: `accounts/${accountId}/vault/data`, fileId: 'file-1', action: 'upload', contentLength: 100 * GB },
            ], nextFileName: null, nextFileId: null });
            if (path.endsWith('/b2_create_key')) {
                const body = JSON.parse(String(init?.body)) as { capabilities: string[]; namePrefix: string };
                requestedCapabilities = body.capabilities;
                return Response.json({ applicationKeyId: 'read-id', applicationKey: 'read-secret',
                    namePrefix: body.namePrefix, bucketIds: ['bucket-1'], capabilities: body.capabilities,
                    expirationTimestamp: Date.now() + 3_600_000 });
            }
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 0 } });
            expect(response.statusCode).toBe(200);
            expect(requestedCapabilities).toEqual(['listAllBucketNames', 'listFiles', 'readFiles']);
        } finally { await app.close(); }
    });

    it('does not warn about an unattached Vault when the Home lacks B2 configuration', async () => {
        delete process.env.HAPPIER_BACKUP_VAULT__B2;
        const fetchImpl = vi.fn<typeof fetch>();
        vi.stubGlobal('fetch', fetchImpl);

        await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('retries Account erasure until all scoped keys and object versions are removed', async () => {
        await markBackupVaultAttached(accountId);
        const objects = new Map([['file-1', { fileName: `accounts/${accountId}/vault/data`, fileId: 'file-1',
            action: 'upload', contentLength: 100 }]]);
        const keys = new Map([['key-1', { applicationKeyId: 'key-1',
            keyName: `happier-vault-${accountId}-fixture`, namePrefix: `accounts/${accountId}/vault/`,
            bucketIds: ['bucket-1'], capabilities: ['writeFiles'] }]]);
        let failDelete = true;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            const body = init?.body ? JSON.parse(String(init.body)) as Record<string, string> : {};
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [...keys.values()], nextApplicationKeyId: null });
            if (path.endsWith('/b2_delete_key')) { keys.delete(body.applicationKeyId); return Response.json({}); }
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [...objects.values()],
                nextFileName: null, nextFileId: null });
            if (path.endsWith('/b2_delete_file_version')) {
                if (failDelete) return new Response('{}', { status: 503 });
                objects.delete(body.fileId); return Response.json({});
            }
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        vi.stubGlobal('fetch', fetchImpl);
        expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'deleted', unconfirmedExternalSteps: ['backup_vault'] });
        await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
        await expect(db.account.findUnique({ where: { id: otherId } })).resolves.not.toBeNull();
        expect(objects.size).toBe(1);
        failDelete = false;
        await finishPendingAccountErasures();
        expect(keys.size).toBe(0);
        expect(objects.size).toBe(0);
    });

    it('reports pending Backup Vault cleanup when a B2 response body stalls and completes it on retry', async () => {
        await markBackupVaultAttached(accountId);
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        let deadline: AbortController;
        timeout.mockImplementation(() => {
            deadline = new AbortController();
            return deadline.signal;
        });
        let stall = true;
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [] });
            if (path.endsWith('/b2_list_file_versions')) {
                if (!stall || !init?.signal) return Response.json({ files: [] });
                const signal = init.signal;
                return new Response(new ReadableStream({
                    start(controller) {
                        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
                    },
                    pull() { deadline.abort(new DOMException('Timed out', 'TimeoutError')); },
                }));
            }
            throw new Error(`unexpected B2 operation: ${path}`);
        }));
        try {
            expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'deleted', unconfirmedExternalSteps: ['backup_vault'] });
            await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
            stall = false;
            await finishPendingAccountErasures();
            await expect(inTx(tx => readAttachedBackupVaultPrefixInTx(tx, accountId))).resolves.toBeNull();
        } finally {
            timeout.mockRestore();
        }
    });

    it('finishes pending Backup Vault cleanup before measuring another Account’s Vault storage', async () => {
        await markBackupVaultAttached(accountId);
        await markBackupVaultAttached(otherId);
        const costRead = createDeferred<void>();
        const finishCostRead = createDeferred<void>();
        let erasureReady = false;
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [] });
            if (path.endsWith('/b2_list_file_versions')) {
                const { prefix } = JSON.parse(String(init?.body));
                if (prefix === `accounts/${otherId}/vault/`) {
                    costRead.resolve();
                    await finishCostRead.promise;
                    return Response.json({ files: [{ fileName: `${prefix}config`, fileId: 'cost-config',
                        action: 'upload', contentLength: 1 }] });
                }
                return erasureReady ? Response.json({ files: [] }) : new Response('{}', { status: 503 });
            }
            throw new Error(`unexpected B2 operation: ${path}`);
        }));
        expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'deleted', unconfirmedExternalSteps: ['backup_vault'] });
        erasureReady = true;
        const worker = startRetentionWorker({ readEnv: async () => ({
            ...process.env,
            HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
            HAPPIER_COST_RATES__CONFIG: JSON.stringify({ v: 1, voice: { inputPerMillionTokens: 2,
                cachedInputPerMillionTokens: 0.5, outputPerMillionTokens: 8, sttPerMinute: 0.2,
                ttsPerMillionCharacters: 10 }, storageUsdPerGiBMonth: 1 }),
        }) });
        const dayKey = new Date().toISOString().slice(0, 10);
        try {
            await costRead.promise;
            await expect(inTx(tx => readAttachedBackupVaultPrefixInTx(tx, accountId))).resolves.toBeNull();
        } finally {
            worker.stop();
            finishCostRead.resolve();
            await expect.poll(() => db.accountDailyCostRollup.findUnique({
                where: { accountId_dayKey: { accountId: otherId, dayKey } },
            })).toMatchObject({ vaultBytes: 1n });
            await expect.poll(() => db.globalLock.findUnique({
                where: { key: 'server.retention.sweep' }, select: { key: true },
            })).toBeNull();
            await db.simpleCache.deleteMany({ where: { key: `backup-vault.b2-attached.v1:${otherId}` } });
        }
    });

    it('keeps a lapsed Vault read-only for 30 days before deleting its B2 prefix', async () => {
        await markBackupVaultAttached(accountId);
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
        }));
        const objects = new Map([['file-1', { fileName: `accounts/${accountId}/vault/data`, fileId: 'file-1',
            action: 'upload', contentLength: 100 }]]);
        const keys = new Map([['key-1', { applicationKeyId: 'key-1',
            keyName: `happier-vault-${accountId}-fixture`, namePrefix: `accounts/${accountId}/vault/`,
            bucketIds: ['bucket-1'], capabilities: ['writeFiles'] }]]);
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            const body = init?.body ? JSON.parse(String(init.body)) as Record<string, string> : {};
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [...keys.values()], nextApplicationKeyId: null });
            if (path.endsWith('/b2_delete_key')) { keys.delete(body.applicationKeyId); return Response.json({}); }
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [...objects.values()],
                nextFileName: null, nextFileId: null });
            if (path.endsWith('/b2_create_key')) {
                keys.set('grace-read', { applicationKeyId: 'grace-read', keyName: `happier-vault-${accountId}-grace`,
                    namePrefix: body.namePrefix, bucketIds: ['bucket-1'], capabilities: ['listAllBucketNames', 'listFiles', 'readFiles'] });
                return Response.json({ applicationKeyId: 'grace-read', applicationKey: 'grace-secret',
                    namePrefix: body.namePrefix, bucketIds: ['bucket-1'], capabilities: ['listAllBucketNames', 'listFiles', 'readFiles'],
                    expirationTimestamp: Date.now() + 3_600_000 });
            }
            if (path.endsWith('/b2_delete_file_version')) {
                objects.delete(body.fileId); return Response.json({});
            }
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        vi.stubGlobal('fetch', fetchImpl);
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        await reconcileBillingForRef(accountId, { env: process.env, polar });
        expect(keys.size).toBe(0);
        expect(objects.size).toBe(1);
        expect(await db.simpleCache.findUnique({ where: { key: `billing.polar-backup-vault.v1:${accountId}` } })).toBeNull();
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        try {
            const read = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 0 } });
            expect(read.statusCode, read.body).toBe(200);
            const write = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 1 } });
            expect(write.statusCode).toBe(403);
        } finally { await app.close(); }
        const verifiedKey = `billing.polar-backup-vault.v1:${accountId}`;
        const attachedKey = `backup-vault.b2-attached.v1:${accountId}`;
        const lapseKey = `backup-vault.lapsed-at.v1:${accountId}`;
        const before = await db.simpleCache.findUniqueOrThrow({ where: { key: lapseKey } });
        let lifecycleReads = 0;
        let absentDeletes = 0;
        const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
            if (model !== 'SimpleCache') return;
            const query = JSON.stringify(args);
            if (action.startsWith('find') && [verifiedKey, attachedKey, lapseKey].some(key => query.includes(`"${key}"`))) {
                lifecycleReads++;
            }
            if (action === 'deleteMany' && query.includes(`"${verifiedKey}"`)) absentDeletes++;
        } });
        try {
            await reconcileBillingForRef(accountId, { env: process.env, polar });
        } finally {
            stop();
        }
        expect(keys.size).toBe(1);
        await expect(db.simpleCache.findUnique({ where: { key: lapseKey } })).resolves.toEqual(before);
        expect({ lifecycleReads, absentDeletes }).toEqual({ lifecycleReads: 1, absentDeletes: 0 });
        const now = new Date();
        await db.simpleCache.update({ where: { key: `backup-vault.lapsed-at.v1:${accountId}` },
            data: { value: new Date(now.getTime() - 30 * 86_400_000).toISOString() } });
        await deliverRecordedLapseNotices();
        expect(await eraseExpiredBackupVaults(process.env, new Date(now.getTime() - 86_400_000), polar)).toBe(0);
        expect(objects.size).toBe(1);
        expect(await eraseExpiredBackupVaults(process.env, now, polar)).toBe(1);
        expect(keys.size).toBe(0);
        expect(objects.size).toBe(0);
    });

    it('cancels pending deletion when the Vault entitlement returns during grace', async () => {
        await markBackupVaultAttached(accountId);
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
        }));
        const fetchImpl = vi.fn<typeof fetch>(async input => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [], nextApplicationKeyId: null });
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        vi.stubGlobal('fetch', fetchImpl);
        let active = false;
        const polar: PolarClient = { listSubscriptionsForRef: async () => active ? [{ id: 'renewed-vault', product_id: productId,
            status: 'active', recurring_interval: 'month', units: 1 }] : [], listOrdersForRef: async () => [] };
        await reconcileBillingForRef(accountId, { env: process.env, polar });
        active = true;
        await reconcileBillingForRef(accountId, { env: process.env, polar });
        expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.lapsed-at.v1:${accountId}` } })).toBeNull();
        expect(await eraseExpiredBackupVaults(process.env, new Date(Date.now() + 31 * 86_400_000))).toBe(0);
    });

    it('publishes the seven-day deletion warning from the retained lapse before cleanup', async () => {
        await markBackupVaultAttached(accountId);
        const token = 'ExponentPushToken[vault-lapse-notice]';
        await db.accountPushToken.create({ data: { accountId, token, clientServerUrl: 'https://home.example.test' } });
        const push = vi.spyOn(Expo.prototype, 'sendPushNotificationsAsync')
            .mockImplementation(async messages => messages.map(() => ({ status: 'ok', id: 'ticket' })));
        const lapsedAt = new Date(Date.now() - 23 * 86_400_000);
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`, value: lapsedAt.toISOString() } });
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        const worker = startRetentionWorker({ readEnv: async () => ({
            ...process.env,
            HAPPIER_SERVER_RETENTION__ENABLED: 'false',
            HAPPIER_SERVER_RETENTION__DRY_RUN: 'true',
        }) });
        try {
            await expect.poll(() => db.artifact.count({ where: { accountId } })).toBe(2);
            await expect.poll(() => push.mock.calls.flatMap(([messages]) => messages).length).toBe(2);
        } finally {
            worker.stop();
        }
        expect(push.mock.calls.flatMap(([messages]) => messages)).toEqual([
            expect.objectContaining({ to: token, data: expect.objectContaining({ topic: 'account_notice',
                source: { kind: 'host', topic: 'backup_vault' } }) }),
            expect.objectContaining({ to: token, data: expect.objectContaining({ topic: 'account_notice',
                source: { kind: 'host', topic: 'backup_vault' } }) }),
        ]);
        expect(await eraseExpiredBackupVaults(process.env, new Date(), polar)).toBe(0);
        expect(await db.artifact.count({ where: { accountId } })).toBe(2);
        expect(push.mock.calls.flatMap(([messages]) => messages)).toHaveLength(2);
        push.mockRestore();
    });

    it.each([true, false])('mails the Vault lapse to verified Account mailbox (%s), then Polar receipt fallback', async verified => {
        if (!verified) await db.accountEmail.deleteMany({ where: { accountId } });
        const lapsedAt = new Date().toISOString();
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`, value: lapsedAt } });
        await markBackupVaultAttached(accountId);
        await inTx(tx => markBackupVaultLapsedInTx(tx, accountId, new Date(lapsedAt), { productId }));
        const delivered: AuthEmailMessage[] = [];
        const mailDelivery: AuthEmailDelivery = { isReady: async () => true,
            deliver: async message => { delivered.push(message); return { status: 'sent' }; } };
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [{
            id: 'vault-receipt', status: 'paid', paid: true, product_id: productId,
            email: 'receipt@example.test', created_at: new Date().toISOString(), subscription_id: null,
            billing_reason: null, metadata: null, product: null,
        }, { id: 'unrelated-receipt', status: 'paid', paid: true,
            product_id: '55555555-5555-4555-8555-555555555501', email: 'other-payer@example.test',
            created_at: new Date(Date.now() + 1000).toISOString(), subscription_id: null,
            billing_reason: null, metadata: null, product: null }] };
        await deliverDueBackupVaultLapseNotices({ lapses: [{ accountId, lapsedAt }], now: new Date(), env: process.env, polar, mailDelivery });
        expect(delivered).toMatchObject([{ kind: 'backup_vault_lapse_notice', phase: 'read_only',
            to: { address: verified ? 'vault-owner@example.test' : 'receipt@example.test' } }]);
    });

    it('resolves a legacy Vault receipt once for both due phases and skips delivered notices', async () => {
        await db.accountEmail.deleteMany({ where: { accountId } });
        const now = new Date();
        const lapsedAt = new Date(now.getTime() - 23 * 86_400_000).toISOString();
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`, value: lapsedAt } });
        const delivered: AuthEmailMessage[] = [];
        const mailDelivery: AuthEmailDelivery = { isReady: async () => true,
            deliver: async message => { delivered.push(message); return { status: 'sent' }; } };
        const listOrdersForRef = vi.fn<PolarClient['listOrdersForRef']>(async () => [{
            id: 'legacy-vault-receipt', status: 'paid', paid: true, product_id: productId,
            email: 'legacy-receipt@example.test', created_at: new Date().toISOString(), subscription_id: null,
            billing_reason: null, metadata: null, product: null,
        }, { id: 'unrelated-receipt', status: 'paid', paid: true,
            product_id: '55555555-5555-4555-8555-555555555501', email: 'other-payer@example.test',
            created_at: new Date(Date.now() + 1000).toISOString(), subscription_id: null,
            billing_reason: null, metadata: null, product: null }]);
        const input = { lapses: [{ accountId, lapsedAt }], now, env: process.env, polar: { listOrdersForRef }, mailDelivery };
        await deliverDueBackupVaultLapseNotices(input);
        await deliverDueBackupVaultLapseNotices(input);
        expect(delivered).toMatchObject(['read_only', 'deletion_warning'].map(phase => ({
            kind: 'backup_vault_lapse_notice', phase, to: { address: 'legacy-receipt@example.test' },
        })));
        expect(listOrdersForRef).toHaveBeenCalledTimes(1);
    });

    it.each([{ warningDay: 23, eraseDay: 30 }, { warningDay: 30, eraseDay: 37 }])(
        'erases on day $eraseDay after the mail provider accepts the day $warningDay warning', async ({ warningDay, eraseDay }) => {
        const lapse = new Date('2026-03-01T00:00:00.000Z');
        const day = (offset: number) => new Date(lapse.getTime() + offset * 86_400_000);
        const lapsedAt = lapse.toISOString();
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`, value: lapsedAt } });
        const delivered: AuthEmailMessage[] = [];
        const mailDelivery: AuthEmailDelivery = { isReady: async () => true,
            deliver: async message => { delivered.push(message); return { status: 'sent' }; } };
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        if (warningDay === 23) await sendLapseNotices(lapsedAt, day(0), mailDelivery);
        await sendLapseNotices(lapsedAt, day(warningDay), mailDelivery);
        expect(delivered).toMatchObject([
            { phase: 'read_only', readAccessEndsAt: day(30) },
            { phase: 'deletion_warning', readAccessEndsAt: day(30), deletionAt: day(eraseDay) },
        ]);
        for (const message of delivered) {
            const email = await renderAuthEmailV1(message);
            expect(email.text).toContain('31 March 2026');
            expect(email.text).not.toContain('remain available to read');
        }
        expect(await db.artifact.count({ where: { accountId } })).toBe(2);
        if (warningDay === 30) expect(await eraseExpiredBackupVaults(process.env, day(30), polar)).toBe(0);
        expect(await eraseExpiredBackupVaults(process.env, new Date(day(eraseDay).getTime() - 1), polar)).toBe(0);
        // Mail delivery can bounce after acceptance. Cleanup requires no delivery confirmation.
        expect(await eraseExpiredBackupVaults(process.env, day(eraseDay), polar)).toBe(1);
        expect(delivered).toHaveLength(2);
    });

    it('delivers both missed notices in-app at day 30 for a Vault owner without an email address', async () => {
        await db.accountEmail.deleteMany({ where: { accountId } });
        const now = new Date('2026-05-01T00:00:00.000Z');
        const lapsedAt = new Date(now.getTime() - 30 * 86_400_000).toISOString();
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`, value: lapsedAt } });
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        vi.useFakeTimers({ toFake: ['Date'], now });
        try {
            expect(await eraseExpiredBackupVaults(process.env, now, polar)).toBe(0);
            expect(await db.artifact.count({ where: { accountId } })).toBe(2);
            expect(await eraseExpiredBackupVaults(process.env, new Date(now.getTime() + 7 * 86_400_000), polar)).toBe(1);
        } finally { vi.useRealTimers(); }
    });

    it.each([1, 2])('protects the newly verified Vault when mailbox reads fail (%i) and still sweeps the next Account', async (failures) => {
        await db.accountEmail.deleteMany({ where: { accountId } });
        const lapse = Date.parse('2026-03-01T00:00:00.000Z');
        const day = (offset: number) => new Date(lapse + offset * 86_400_000);
        const lapsedAt = day(0).toISOString();
        await db.simpleCache.createMany({ data: [accountId, otherId].map(id => ({
            key: backupVaultLapseKey(id), value: lapsedAt,
        })) });
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        const sweep = async (now: Date) => {
            vi.useFakeTimers({ toFake: ['Date'], now });
            try { return await eraseExpiredBackupVaults(process.env, now, polar); }
            finally { vi.useRealTimers(); }
        };
        sendMail.mockClear();
        process.env.HAPPIER_AUTH_EMAIL_SMTP_HOST = 'smtp.example.test';
        process.env.HAPPIER_AUTH_EMAIL_FROM_ADDRESS = 'vault@example.test';
        expect(await sweep(day(23))).toBe(0);
        expect(sendMail).not.toHaveBeenCalled();
        const address = 'verified-after-warning@example.test';
        await db.accountEmail.create({ data: { accountId, address, normalizedEmail: address } });

        let failed = 0;
        const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
            const where = (args as { where?: { accountId?: string } } | undefined)?.where;
            if (model === 'AccountEmail' && action === 'findFirst' && where?.accountId === accountId && failed < failures) {
                failed++;
                throw new Error('test mailbox database read failed');
            }
        } });
        try {
            expect(await sweep(day(30))).toBe(1);
        } finally { stop(); }
        expect(failed).toBe(failures);
        expect(sendMail).not.toHaveBeenCalled();
        expect(await db.simpleCache.findUnique({ where: { key: backupVaultLapseKey(accountId) } })).not.toBeNull();
        expect(await db.simpleCache.findUnique({ where: { key: backupVaultLapseKey(otherId) } })).toBeNull();

        expect(await sweep(day(31))).toBe(0);
        expect(sendMail.mock.calls.map(([mail]) => mail.to)).toEqual([address, address]);
        expect(await sweep(new Date(day(38).getTime() - 1))).toBe(0);
        expect(await sweep(day(38))).toBe(1);
        expect(await db.simpleCache.findUnique({ where: { key: backupVaultLapseKey(accountId) } })).toBeNull();
    });

    it('retries both emails when an address appears after the in-app warning', async () => {
        await db.accountEmail.deleteMany({ where: { accountId } });
        const lapse = Date.parse('2026-03-01T00:00:00.000Z');
        const day = (offset: number) => new Date(lapse + offset * 86_400_000);
        const lapsedAt = day(0).toISOString();
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`, value: lapsedAt } });
        const delivered: AuthEmailMessage[] = [];
        const mailDelivery: AuthEmailDelivery = { isReady: async () => true,
            deliver: async message => { delivered.push(message); return { status: 'sent' }; } };
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        await sendLapseNotices(lapsedAt, day(23), mailDelivery);
        expect(delivered).toHaveLength(0);
        await db.accountEmail.create({ data: { accountId, address: 'vault-owner@example.test', normalizedEmail: 'vault-owner@example.test' } });
        await reconcileBillingForRef(accountId, { env: process.env, polar, now: () => day(30) });
        expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.lapsed-at.v1:${accountId}` } })).not.toBeNull();
        await sendLapseNotices(lapsedAt, day(30), {
            isReady: async () => true,
            deliver: async () => ({ status: 'failed', reason: 'transport_failed', detail: 'Rejected before acceptance' }),
        });
        expect.soft(await eraseExpiredBackupVaultForAccount(accountId, process.env, day(30), polar)).toBeNull();
        await sendLapseNotices(lapsedAt, day(30), mailDelivery);
        await sendLapseNotices(lapsedAt, day(31), mailDelivery);
        expect(delivered).toMatchObject([
            { phase: 'read_only', to: { address: 'vault-owner@example.test' } },
            { phase: 'deletion_warning', to: { address: 'vault-owner@example.test' }, deletionAt: day(37) },
        ]);
        expect(await db.artifact.count({ where: { accountId } })).toBe(2);
        expect(await eraseExpiredBackupVaultForAccount(accountId, process.env, day(36), polar)).toBeNull();
        expect(await eraseExpiredBackupVaultForAccount(accountId, process.env, day(37), polar)).toBe(true);
    });

    it('holds cleanup when the warning was accepted but the start email failed to send', async () => {
        const now = new Date('2026-06-01T00:00:00.000Z');
        const lapsedAt = new Date(now.getTime() - 30 * 86_400_000).toISOString();
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`, value: lapsedAt } });
        const mailDelivery: AuthEmailDelivery = {
            isReady: async () => true,
            deliver: async message => message.kind === 'backup_vault_lapse_notice' && message.phase === 'read_only'
                ? { status: 'failed', reason: 'transport_failed', detail: 'Start email rejected before acceptance' }
                : { status: 'sent' },
        };
        await sendLapseNotices(lapsedAt, new Date(now.getTime() - 7 * 86_400_000), mailDelivery);
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        expect(await eraseExpiredBackupVaultForAccount(accountId, process.env, now, polar)).toBeNull();
        const retried: AuthEmailMessage[] = [];
        await sendLapseNotices(lapsedAt, now, {
            isReady: async () => true,
            deliver: async message => { retried.push(message); return { status: 'sent' }; },
        });
        expect(retried).toMatchObject([{ phase: 'read_only', deletionAt: now }]);
        expect(await eraseExpiredBackupVaultForAccount(accountId, process.env, now, polar)).toBe(true);
    });

    it('does not erase an expired Vault while Polar reports an explicit live Vault product', async () => {
        await markBackupVaultAttached(accountId);
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`,
            value: new Date(Date.now() - 31 * 86_400_000).toISOString() } });
        await deliverRecordedLapseNotices();
        process.env.POLAR_ACCESS_TOKEN = 'polar_oat_vault_cleanup_test';
        const b2Calls: string[] = [];
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/subscriptions/') return Response.json({ items: [{ id: 'paid-vault-new-product',
                product_id: '33333333-3333-4333-8333-333333333301', status: 'active', recurring_interval: 'month',
                metadata: { reference_id: accountId }, product: { metadata: { happier_kind: 'backup_vault' } } }],
                pagination: { total_count: 1, max_page: 1 } });
            b2Calls.push(path);
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [], nextFileName: null, nextFileId: null });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [], nextApplicationKeyId: null });
            throw new Error(`unexpected B2 operation: ${path}`);
        }));
        expect(await eraseExpiredBackupVaultForAccount(accountId, process.env)).not.toBe(true);
        expect(b2Calls).toEqual([]);
        expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.b2-attached.v1:${accountId}` } })).not.toBeNull();
    });

    it('erases an expired Vault despite an unrelated untyped monthly Polar subscription', async () => {
        await markBackupVaultAttached(accountId);
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`,
            value: new Date(Date.now() - 31 * 86_400_000).toISOString() } });
        await deliverRecordedLapseNotices();
        process.env.POLAR_ACCESS_TOKEN = 'polar_oat_vault_cleanup_test';
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/subscriptions/') return Response.json({ items: [{ id: 'unrelated-monthly',
                product_id: '55555555-5555-4555-8555-555555555501', status: 'active', recurring_interval: 'month',
                metadata: { reference_id: accountId } }], pagination: { total_count: 1, max_page: 1 } });
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [], nextFileName: null, nextFileId: null });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [], nextApplicationKeyId: null });
            throw new Error(`unexpected B2 operation: ${path}`);
        }));
        expect(await eraseExpiredBackupVaultForAccount(accountId, process.env)).toBe(true);
        expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.b2-attached.v1:${accountId}` } })).toBeNull();
    });

    it.each([undefined, 'known-vault'])('retains an expired Vault when its previously paid subscription has an unmapped replacement (stored ID: %s)', async subscriptionId => {
        await markBackupVaultAttached(accountId);
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`,
            value: new Date(Date.now() - 31 * 86_400_000).toISOString() } });
        await deliverRecordedLapseNotices();
        await db.simpleCache.create({ data: { key: `backup-vault.lapse-purchase.v1:${accountId}`,
            value: JSON.stringify({ productId, subscriptionId }) } });
        const polar: PolarClient = { listSubscriptionsForRef: async () => [{ id: 'known-vault',
            product_id: '55555555-5555-4555-8555-555555555501', status: 'active', recurring_interval: 'month' }],
            listOrdersForRef: async () => [] };
        const b2Calls: string[] = [];
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
            b2Calls.push(new URL(String(input)).pathname);
            return new Response('{}', { status: 503 });
        }));
        expect(await eraseExpiredBackupVaultForAccount(accountId, process.env, new Date(), polar)).toBeNull();
        expect(b2Calls).toEqual([]);
        expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.b2-attached.v1:${accountId}` } })).not.toBeNull();
    });

    it('keeps the existing repository if renewal wins before the first object deletion', async () => {
        await markBackupVaultAttached(accountId);
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
        }));
        let active = false;
        const prefix = `accounts/${accountId}/vault/`;
        let deleted = false;
        const polar: PolarClient = { listSubscriptionsForRef: async () => active ? [{ id: 'renewed-vault', product_id: productId,
            status: 'active', recurring_interval: 'month', units: 1 }] : [], listOrdersForRef: async () => [] };
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const body = init?.body ? JSON.parse(String(init.body)) : {};
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [], nextApplicationKeyId: null });
            if (path.endsWith('/b2_list_file_versions')) {
                if (!active) {
                    active = true;
                    await reconcileBillingForRef(accountId, { env: process.env, polar });
                }
                return Response.json({ files: deleted ? [] : [
                    { fileName: `${prefix}config`, fileId: 'original', action: 'upload', contentLength: 1 },
                ] });
            }
            if (path.endsWith('/b2_delete_file_version')) { deleted = true; return Response.json({}); }
            if (path.endsWith('/b2_create_key')) return Response.json({ applicationKeyId: 'scoped-id',
                applicationKey: 'scoped-secret', namePrefix: body.namePrefix, bucketIds: ['bucket-1'],
                capabilities: body.capabilities, expirationTimestamp: Date.now() + 3_600_000 });
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        vi.stubGlobal('fetch', fetchImpl);
        await reconcileBillingForRef(accountId, { env: process.env, polar });
        await db.simpleCache.update({ where: { key: `backup-vault.lapsed-at.v1:${accountId}` },
            data: { value: new Date(Date.now() - 31 * 86_400_000).toISOString() } });
        await deliverRecordedLapseNotices();
        expect(await eraseExpiredBackupVaults(process.env, new Date(), polar)).toBe(0);
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 0, operation: 'recover' } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ prefix: prefix.slice(0, -1), usageBytes: 1, repositoryPrefix: '' });
            expect(deleted).toBe(false);
        } finally { await app.close(); }
    });

    it.each([
        { entry: 'expired Vault checkout', expired: true, webhook: false },
        { entry: 'first Vault lapse checkout', expired: false, webhook: false },
        { entry: 'first Vault lapse webhook', expired: false, webhook: true },
    ])('settles $entry and retries pending storage work', async ({ entry, expired, webhook }) => {
        await markBackupVaultAttached(accountId);
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
        }));
        const now = new Date();
        const webhookKey = Buffer.from('vault-storage-outage-fixture');
        const checkoutId = '11111111-1111-4111-8111-111111111103';
        const supporterProduct = '11111111-1111-4111-8111-111111111104';
        const customerId = 'cus_supporter';
        const order = {
            id: `ord_${entry.replaceAll(' ', '_')}`, status: 'paid', paid: true, product_id: supporterProduct, customer_id: customerId,
            customer: { external_id: accountId }, checkout_id: checkoutId, created_at: now.toISOString(),
            billing_reason: 'purchase', metadata: { reference_id: accountId }, product: { metadata: { happier_kind: 'supporter_once' } },
            net_amount: 1000, currency: 'usd',
        };
        const checkoutEnv = { ...process.env, POLAR_ACCESS_TOKEN: 'polar_oat_test', POLAR_SERVER: 'sandbox',
            POLAR_WEBHOOK_SECRET: `whsec_${webhookKey.toString('base64')}`,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
                supporter: { ...HAPPIER_CLOUD_PLANS_CONFIG_V1.supporter, polarProductIds: { once: supporterProduct } },
            }),
        };
        const polarRequests: string[] = [];
        let available = true;
        let failedStorageRequests = 0;
        let fileExists = true;
        const key = {
            applicationKeyId: 'original-write-key',
            keyName: `happier-vault-${accountId}-original`,
            namePrefix: `accounts/${accountId}/vault/`,
            bucketIds: ['bucket-1'],
            capabilities: ['writeFiles'],
        };
        const deletedKeys: string[] = [];
        const productDiscoveryReached = createDeferred<void>();
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const { hostname, pathname: path, searchParams } = new URL(String(input));
            if (hostname === 'sandbox-api.polar.sh') {
                polarRequests.push(path);
                if (path === `/v1/checkouts/${checkoutId}`) return Response.json({
                    status: 'succeeded', product_id: supporterProduct, external_customer_id: accountId, customer_id: customerId,
                });
                if (path === '/v1/subscriptions/' && searchParams.has('product_id')) productDiscoveryReached.resolve();
                if (path === '/v1/subscriptions/' || path === '/v1/orders/' || path === '/v1/disputes/') {
                    const items = path === '/v1/orders/' && searchParams.get('metadata[reference_id]') === accountId ? [order] : [];
                    return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
                }
                throw new Error(`unexpected Polar operation: ${path}`);
            }
            if (!available) {
                failedStorageRequests++;
                return new Response('{}', { status: 503 });
            }
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) {
                return Response.json({ keys: !expired && deletedKeys.length === 0 ? [key] : [], nextApplicationKeyId: null });
            }
            if (path.endsWith('/b2_delete_key')) {
                deletedKeys.push(JSON.parse(String(init?.body)).applicationKeyId);
                return Response.json({});
            }
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: fileExists ? [{
                fileName: `accounts/${accountId}/vault/config`, fileId: 'original', action: 'upload', contentLength: 1,
            }] : [], nextFileName: null, nextFileId: null });
            if (path.endsWith('/b2_delete_file_version')) {
                fileExists = false;
                return Response.json({});
            }
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        vi.stubGlobal('fetch', fetchImpl);
        if (expired) {
            const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
            await reconcileBillingForRef(accountId, { env: process.env, polar });
            await db.simpleCache.update({ where: { key: backupVaultLapseKey(accountId) },
                data: { value: new Date(now.getTime() - 31 * 86_400_000).toISOString() } });
            await deliverRecordedLapseNotices();
        } else {
            expect(await db.simpleCache.findUnique({ where: { key: backupVaultLapseKey(accountId) } })).toBeNull();
        }
        available = false;

        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env: checkoutEnv, fetchImpl });
        const refresh = () => app.inject({ method: 'POST', url: '/v1/billing/refresh',
            headers: { 'x-test-user-id': accountId }, payload: { checkoutId } });
        const sendWebhook = () => {
            const webhookId = 'msg_first_vault_lapse';
            const timestamp = String(Math.floor(now.getTime() / 1000));
            const payload = JSON.stringify({ type: 'order.paid', timestamp: now.toISOString(),
                data: { id: order.id, checkout_id: checkoutId, metadata: order.metadata } });
            const signature = createHmac('sha256', webhookKey).update(`${webhookId}.${timestamp}.${payload}`).digest('base64');
            return app.inject({ method: 'POST', url: '/v1/billing/polar', payload, headers: {
                'content-type': 'application/json', 'webhook-id': webhookId, 'webhook-timestamp': timestamp,
                'webhook-signature': `v1,${signature}`,
            } });
        };
        const attached = () => db.simpleCache.findUnique({ where: { key: `backup-vault.b2-attached.v1:${accountId}` } });
        try {
            const response = await (webhook ? sendWebhook() : refresh());
            await expect(db.billingRevenueEntry.findUnique({ where: { id: `polar:order:${order.id}` }, select: { accountId: true } }))
                .resolves.toEqual({ accountId });
            expect(failedStorageRequests).toBeGreaterThan(0);
            expect(deletedKeys).toEqual([]);
            expect(fileExists).toBe(true);
            expect(await attached()).not.toBeNull();
            expect(polarRequests.filter(path => path === `/v1/checkouts/${checkoutId}`)).toHaveLength(1);
            if (!expired) {
                const lapse = await db.simpleCache.findUniqueOrThrow({ where: { key: backupVaultLapseKey(accountId) } });
                expect(Date.parse(lapse.value)).toBeGreaterThanOrEqual(now.getTime());
                expect(await db.simpleCache.findUnique({ where: { key: `billing.polar-backup-vault.v1:${accountId}` } })).toBeNull();
                expect(await db.account.findUnique({ where: { id: accountId }, select: { plan: true } })).toEqual({ plan: null });
            }
            if (webhook) {
                expect(response.statusCode, response.body).toBe(500);
                expect(response.json()).toMatchObject({ code: 'internal_error' });
                available = true;
                const replay = await sendWebhook();
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toEqual({ ok: true });
            } else {
                expect.soft(response.statusCode, response.body).toBe(200);
                expect.soft(response.json()).toEqual({ ok: true, checkoutReceipt: { status: 'settled' } });
                available = true;
                if (expired) {
                    expect(await eraseExpiredBackupVaults(checkoutEnv)).toBe(1);
                    expect(fileExists).toBe(false);
                    expect(await attached()).toBeNull();
                    return;
                }
                const worker = startBillingReconciliationWorker({ env: checkoutEnv, fetchImpl });
                try {
                    // This scan runs after locally known Vault accounts, even when discovery returns no subscriptions.
                    await productDiscoveryReached.promise;
                } finally {
                    await worker.stop();
                }
            }
            expect(deletedKeys).toEqual([key.applicationKeyId]);
            expect(fileExists).toBe(true);
            expect(await attached()).not.toBeNull();
        } finally { await app.close(); }
    });

    it.each(['provider failure', 'process exit'] as const)('allows a paid renewal after Vault cleanup stops on %s', async (failure) => {
        await markBackupVaultAttached(accountId);
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`,
            value: new Date(Date.now() - 31 * 86_400_000).toISOString() } });
        await deliverRecordedLapseNotices();
        if (failure === 'process exit') {
            await db.simpleCache.create({ data: { key: `backup-vault.deleting.v1:${accountId}`,
                value: 'interrupted-worker', createdAt: new Date(Date.now() - 3_600_000) } });
        } else {
            const unavailableEnv = { ...process.env, HAPPIER_BACKUP_VAULT__B2: '' };
            expect(await eraseExpiredBackupVaultForAccount(accountId, unavailableEnv)).toBe(false);
        }
        expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.b2-attached.v1:${accountId}` } })).not.toBeNull();
        const polar: PolarClient = { listSubscriptionsForRef: async () => [{ id: 'renewed-vault', product_id: productId,
            status: 'active', recurring_interval: 'month', units: 1 }], listOrdersForRef: async () => [] };
        await reconcileBillingForRef(accountId, { env: process.env, polar });
        expect(await db.simpleCache.findUnique({ where: { key: `billing.polar-backup-vault.v1:${accountId}` } })).not.toBeNull();
        expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.lapsed-at.v1:${accountId}` } })).toBeNull();
        if (failure === 'process exit') {
            // Obsolete cache data is neither a deletion lease nor part of lapse settlement.
            expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.deleting.v1:${accountId}` } }))
                .toMatchObject({ value: 'interrupted-worker' });
        }
    });

    it('rechecks Polar before resuming destructive cleanup after a process exit', async () => {
        await markBackupVaultAttached(accountId);
        await db.simpleCache.createMany({ data: [
            { key: `backup-vault.lapsed-at.v1:${accountId}`, value: new Date(Date.now() - 31 * 86_400_000).toISOString() },
            { key: `backup-vault.deleting.v1:${accountId}`, value: 'interrupted-worker', createdAt: new Date(Date.now() - 3_600_000) },
        ] });
        await db.globalLock.create({ data: { key: `backup-vault.deleting.v1:${accountId}`,
            value: 'expired-lease', expiresAt: new Date(Date.now() - 3_600_000) } });
        await deliverRecordedLapseNotices();
        const fetchImpl = vi.fn<typeof fetch>(async input => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [] });
            if (path.endsWith('/b2_list_file_versions')) return Response.json({ files: [] });
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        vi.stubGlobal('fetch', fetchImpl);
        const renewed: Pick<PolarClient, 'listSubscriptionsForRef'> = { listSubscriptionsForRef: async () => [{
            id: 'renewed-vault', product_id: productId, status: 'active', recurring_interval: 'month', units: 1,
        }] };
        expect(await eraseExpiredBackupVaultForAccount(accountId, process.env, new Date(), renewed)).toBeNull();
        expect(fetchImpl).not.toHaveBeenCalled();
        const lapsed = { listSubscriptionsForRef: async () => [] };
        expect(await eraseExpiredBackupVaultForAccount(accountId, process.env, new Date(), lapsed)).toBe(true);
        expect(await db.simpleCache.findUnique({ where: { key: `backup-vault.b2-attached.v1:${accountId}` } })).toBeNull();
    });

    it('keeps a cleanup claim exclusive until its B2 attempt finishes', async () => {
        await markBackupVaultAttached(accountId);
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`,
            value: new Date(Date.now() - 31 * 86_400_000).toISOString() } });
        await deliverRecordedLapseNotices();
        let releaseFirst!: () => void;
        const firstRelease = new Promise<void>(resolve => { releaseFirst = resolve; });
        let firstEntered!: () => void;
        const entered = new Promise<void>(resolve => { firstEntered = resolve; });
        let authorizations = 0;
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
            const path = new URL(String(input)).pathname;
            if (!path.endsWith('/b2_authorize_account')) throw new Error(`unexpected B2 operation: ${path}`);
            if (++authorizations === 1) { firstEntered(); await firstRelease; }
            return new Response('{}', { status: 503 });
        }));
        const lapsedPolar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        const first = eraseExpiredBackupVaultForAccount(accountId, process.env, new Date(), lapsedPolar);
        await entered;
        const polar: PolarClient = { listSubscriptionsForRef: async () => [{ id: 'renewed-vault', product_id: productId,
            status: 'active', recurring_interval: 'month', units: 1 }], listOrdersForRef: async () => [] };
        let secondResult: boolean | null;
        try {
            secondResult = await eraseExpiredBackupVaultForAccount(accountId, process.env, new Date(), lapsedPolar);
            await reconcileBillingForRef(accountId, { env: process.env, polar });
        } finally {
            releaseFirst();
            expect(await first).toBe(false);
        }
        expect(secondResult).toBeNull();
        await reconcileBillingForRef(accountId, { env: process.env, polar });
        expect(await db.simpleCache.findUnique({ where: { key: `billing.polar-backup-vault.v1:${accountId}` } })).not.toBeNull();
    });

    it('does not reopen the old repository while B2 is still settling an expired worker’s delete', async () => {
        const prefix = `accounts/${accountId}/vault/`;
        await markBackupVaultAttached(accountId);
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${accountId}`,
            value: new Date(Date.now() - 31 * 86_400_000).toISOString() } });
        await deliverRecordedLapseNotices();
        Object.assign(process.env, { POLAR_ACCESS_TOKEN: 'polar_oat_vault_test', POLAR_WEBHOOK_SECRET: 'whsec_test',
            HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
            HAPPIER_COST_RATES__CONFIG: JSON.stringify({ v: 1, voice: { inputPerMillionTokens: 2,
                cachedInputPerMillionTokens: 0.5, outputPerMillionTokens: 8, sttPerMinute: 0.2,
                ttsPerMillionCharacters: 10 }, storageUsdPerGiBMonth: 1 }),
        });
        const cleanupAt = new Date();
        const deleteStarted = createDeferred<void>();
        const finishDelete = createDeferred<void>();
        const files = [
            { fileName: `${prefix}data/pack`, fileId: 'pack-v1', action: 'upload', contentLength: 25 },
            { fileName: `${prefix}config`, fileId: 'config-v1', action: 'upload', contentLength: 1 },
        ];
        let workerInterrupted = false;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            const body = init?.body ? JSON.parse(String(init.body)) : {};
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [] });
            if (path.endsWith('/b2_list_file_versions')) {
                if (init?.signal && workerInterrupted) return new Response('{}', { status: 503 });
                return Response.json({ files: files.filter(file => file.fileName.startsWith(body.prefix)) });
            }
            if (path.endsWith('/b2_delete_file_version')) {
                deleteStarted.resolve();
                await finishDelete.promise;
                const index = files.findIndex(file => file.fileId === body.fileId && file.fileName === body.fileName);
                if (index >= 0) files.splice(index, 1);
                if (workerInterrupted) return new Response('{}', { status: 503 });
                return Response.json({ fileName: body.fileName, fileId: body.fileId });
            }
            if (path.endsWith('/b2_create_key')) return Response.json({ applicationKeyId: 'scoped-id',
                applicationKey: 'scoped-secret', namePrefix: body.namePrefix, bucketIds: ['bucket-1'],
                capabilities: body.capabilities, expirationTimestamp: Date.now() + 3_600_000 });
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        vi.stubGlobal('fetch', fetchImpl);
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        registerAccountPlanRoute(app);
        const plan = () => app.inject({ method: 'GET', url: '/v1/account/plan?includeQuota=1', headers: { 'x-test-user-id': accountId } });
        const dayKey = cleanupAt.toISOString().slice(0, 10);
        await materializeDailyAccountCosts(process.env, dayKey, fetchImpl);
        expect((await plan()).json().quota?.live.backupVaultBytesEstimate).toBe(26);
        const cleanup = eraseExpiredBackupVaultForAccount(accountId, process.env, cleanupAt, {
            listSubscriptionsForRef: async () => [],
        });
        const credential = () => app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
            headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 0, operation: 'recover' } });
        try {
            await Promise.race([deleteStarted.promise, cleanup.then(() => { throw new Error('B2 delete did not start'); })]);
            const before = await plan();
            expect(before.statusCode, before.body).toBe(200);
            expect(before.json().backupVaultReplacement).toEqual({ previousDeletedAt: cleanupAt.toISOString(), renewed: false });
            await db.globalLock.update({ where: { key: `backup-vault.deleting.v1:${accountId}` },
                data: { expiresAt: new Date(Date.now() - 1) } });
            const polar: PolarClient = { listSubscriptionsForRef: async () => [{ id: 'renewed-vault', product_id: productId,
                status: 'active', recurring_interval: 'month', units: 1 }], listOrdersForRef: async () => [] };
            await reconcileBillingForRef(accountId, { env: process.env, polar });
            const paidPlan = (await plan()).json();
            expect(paidPlan.backupVaultReplacement).toEqual({ previousDeletedAt: cleanupAt.toISOString(), renewed: true });
            expect(paidPlan.quota?.live).toBeDefined();
            expect(paidPlan.quota.live.backupVaultBytesEstimate).toBeUndefined();
            const response = await credential();
            expect(response.statusCode).toBe(200);
            const renewed = response.json();
            expect(renewed.prefix).not.toBe(prefix.slice(0, -1));
            expect(renewed).toMatchObject({ usageBytes: 0, repositoryPrefix: null });
            const newFile = { fileName: `${renewed.prefix}/config`, fileId: 'new-config', action: 'upload', contentLength: 7 };
            files.push(newFile);
            await materializeDailyAccountCosts(process.env, dayKey, fetchImpl);
            expect(await db.accountDailyCostRollup.findUnique({ where: { accountId_dayKey: { accountId, dayKey } } }))
                .toMatchObject({ vaultBytes: 7n });

            workerInterrupted = true;
            finishDelete.resolve();
            expect(await cleanup).toBe(false);
            workerInterrupted = false;
            expect(await eraseExpiredBackupVaults(process.env, new Date(), polar)).toBe(1);
            expect(files).toEqual([newFile]);
            const { readBackupVaultAccessForHost } = await import('../../../../cli/src/deployments/backups/vaultAccess');
            const access = await readBackupVaultAccessForHost({
                accountId, token: 'fixture-account', serverHttpBaseUrl: 'https://home.example.test',
                requestedBytes: 0, operation: 'recover',
                fetchImpl: async (url, init) => {
                    const response = await app.inject({ method: 'POST', url: new URL(String(url)).pathname,
                        headers: { 'x-test-user-id': accountId, 'content-type': 'application/json' },
                        payload: String(init?.body) });
                    return new Response(response.body, { status: response.statusCode });
                },
            });
            expect(access).toMatchObject({ config: { prefix: renewed.prefix }, usageBytes: 7, repositoryPrefix: '' });
        } finally {
            finishDelete.resolve();
            await cleanup;
            await app.close();
        }
    });

    it('does not strand a newly minted key when cancellation finishes during issuance', async () => {
        await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, accountId, {
            productId, tierId: 'vault_100gb', storageBytes: 100 * GB,
        }));
        const keys = new Map<string, { applicationKeyId: string; keyName: string; namePrefix: string; bucketIds: string[]; capabilities: string[] }>();
        let canceled = false;
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            const body = init?.body ? JSON.parse(String(init.body)) as Record<string, string> : {};
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_file_versions')) {
                if (!canceled) {
                    canceled = true;
                    await reconcileBillingForRef(accountId, { env: process.env, polar });
                }
                return Response.json({ files: [], nextFileName: null, nextFileId: null });
            }
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [...keys.values()], nextApplicationKeyId: null });
            if (path.endsWith('/b2_create_key')) {
                const key = { applicationKeyId: 'late-key', keyName: body.keyName, namePrefix: body.namePrefix,
                    bucketIds: ['bucket-1'], capabilities: ['writeFiles'] };
                keys.set(key.applicationKeyId, key);
                return Response.json({ ...key, applicationKey: 'late-secret', capabilities: body.capabilities,
                    expirationTimestamp: Date.now() + 3_600_000 });
            }
            if (path.endsWith('/b2_delete_key')) { keys.delete(body.applicationKeyId); return Response.json({}); }
            throw new Error(`unexpected B2 operation: ${path}`);
        });
        vi.stubGlobal('fetch', fetchImpl);
        const app = createAuthenticatedTestApp();
        registerBackupVaultRoutes(app, { env: process.env, fetchImpl });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/backup-vault/credentials',
                headers: { 'x-test-user-id': accountId }, payload: { requestedBytes: 1 } });
            expect(response.statusCode).toBe(403);
            expect(keys.size).toBe(0);
        } finally { await app.close(); }
    });
});
