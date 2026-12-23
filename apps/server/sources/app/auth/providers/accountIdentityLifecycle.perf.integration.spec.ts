import { Socket } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';

import { resolveApiTrustProxy } from '@/app/api/utils/apiProxyTrust';
import { eventRouter } from '@/app/events/eventRouter';
import { admitCertificateGatewayRequest } from '@/app/net/requestIngress';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readMtlsRequestEvidence } from './mtls/mtlsIdentity';
import { fetchLinkedProvidersForAccount } from './linkedProviders';
import * as lifecycle from './accountIdentityLifecycle';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import {
    publishProviderLinkedIdentityChangesInTx,
    removeIdentitiesForProviderInTx,
} from './accountIdentityLifecycle';

describe('AccountIdentity lifecycle batched publication cost contract (W34-K)', () => {
    let harness: LightSqliteHarness;
    const statements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'w34k-identity-lifecycle-perf-',
            env: { HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
            initEncrypt: true,
            onSqliteStatementAttempt: (sql) => statements.push(sql),
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    function forwardedIdentity(index: number, version: string, source: 'san_upn' | 'san_email' = 'san_upn') {
        const gatewayAddress = '192.0.2.10';
        const env = {
            HAPPIER_SERVER_TRUST_PROXY: gatewayAddress,
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: '1',
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: source,
        };
        const socket = new Socket();
        Object.defineProperty(socket, 'remoteAddress', { value: gatewayAddress });
        const request = { socket };
        const trustGateway = resolveApiTrustProxy(env);
        if (typeof trustGateway !== 'function') throw new Error('test gateway did not compile a trust policy');
        admitCertificateGatewayRequest(request, trustGateway);
        const evidence = readMtlsRequestEvidence({
            request,
            env,
            headers: {
                'x-happier-client-cert-upn': `person-${index}@example.test`,
                'x-happier-client-cert-email': `person-${index}@mail.example.test`,
                'x-happier-client-cert-sha256': version,
            },
        });
        if (evidence.status !== 'recognized') throw new Error('test gateway did not produce the identity');
        return evidence.identity;
    }

    async function createMtlsLinks(size: number) {
        const accounts = await db.account.createManyAndReturn({
            data: Array.from({ length: size }, (_, index) => ({ publicKey: `certificate-account-${index}` })),
            select: { id: true },
        });
        const identities = await db.accountIdentity.createManyAndReturn({
            data: accounts.map(({ id }, index) => ({
                accountId: id,
                provider: 'mtls',
                ...forwardedIdentity(index, 'original'),
                showOnProfile: false,
            })),
            select: { id: true, accountId: true, providerUserId: true, providerLogin: true, profile: true },
        });
        const byAccount = new Map(identities.map((identity) => [identity.accountId, identity]));
        return accounts.map(({ id }) => byAccount.get(id)!);
    }

    it.each([2, 20])('updates %i verified mTLS links in bounded statements without publishing private evidence', async (size) => {
        const rows = await createMtlsLinks(size);
        const changes = rows.map((current, index) => ({
            current,
            next: forwardedIdentity(index, 'renewed'),
        }));
        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => lifecycle.applyMtlsIdentityChangesInTx(tx, changes)),
        );

        expect(new Set(result)).toEqual(new Set(rows.map(({ accountId }) => accountId)));
        const after = await db.accountIdentity.findMany({ where: { provider: 'mtls' } });
        expect(after).toHaveLength(size);
        expect(after).toEqual(expect.arrayContaining(rows.map(({ id, accountId, providerUserId }) =>
            expect.objectContaining({ id, accountId, providerUserId, profile: expect.objectContaining({ fingerprint: 'renewed' }) }),
        )));
        expect(await db.accountChange.count()).toBe(0);
        expect(summary?.sqlCount).toBeLessThanOrEqual(7);

        const unchanged = changes.map(({ current, next }) => ({ current: { ...current, profile: next.profile }, next }));
        const replay = await captureSqlTelemetry(() =>
            inTx((tx) => lifecycle.applyMtlsIdentityChangesInTx(tx, unchanged)),
        );
        expect(replay.result).toEqual([]);
        expect(replay.summary?.sqlFingerprints?.filter(({ verb }) => /^(update|insert|delete)$/iu.test(verb))).toEqual([]);
        expect(await db.accountChange.count()).toBe(0);
    });

    it.each([[2, 1], [146, 2]])('rebinds %i certificate subjects using a portable insert budget and indexed subject lookup', async (size, inserts) => {
        const rows = await createMtlsLinks(size);
        statements.length = 0;
        await inTx((tx) => lifecycle.applyMtlsIdentityChangesInTx(tx, rows.map((current, index) => ({
            current,
            next: forwardedIdentity(index, 'mapped', 'san_email'),
        }))));

        const identityReads = statements.filter((sql) => /^select\b/iu.test(sql.trim()) && /AccountIdentity/iu.test(sql));
        expect(identityReads.some((sql) => /providerUserId["`]?\s+IN\s*\(/iu.test(sql))).toBe(true);
        expect(identityReads.some((sql) => /\bOR\b/iu.test(sql))).toBe(false);
        const identityInserts = statements.filter((sql) => /insert into\s+[^\s]*AccountIdentity/iu.test(sql));
        expect(identityInserts).toHaveLength(inserts);
        expect(identityInserts.every((sql) => (sql.match(/\?/gu)?.length ?? 0) <= 950)).toBe(true);
        expect(await db.accountIdentity.count({ where: { provider: 'mtls' } })).toBe(size);
    });

    it('replaces changed mTLS subject lifetimes atomically and refuses a subject held by another account', async () => {
        const rows = await createMtlsLinks(3);
        const [first, second, third] = rows;
        await expect(inTx((tx) => lifecycle.applyMtlsIdentityChangesInTx(tx, [
            { current: first, next: forwardedIdentity(3, 'replacement') },
            { current: second, next: forwardedIdentity(2, 'collision') },
        ]))).rejects.toBeInstanceOf(lifecycle.ProviderAlreadyLinkedError);
        expect(await db.accountIdentity.findMany({ select: { id: true } })).toEqual(
            expect.arrayContaining(rows.map(({ id }) => ({ id }))),
        );

        const eligibility = {
            eligibilityStatus: 'ineligible' as const,
            eligibilityReason: 'directory_membership_required',
            eligibilityCheckedAt: new Date('2026-01-01T00:00:00Z'),
            eligibilityNextCheckAt: new Date('2026-01-02T00:00:00Z'),
        };
        await db.accountIdentity.update({ where: { id: first.id }, data: eligibility });
        const next = forwardedIdentity(0, 'replacement', 'san_email');
        await expect(inTx((tx) => lifecycle.applyMtlsIdentityChangesInTx(tx, [
            { current: first, next },
        ]))).resolves.toEqual([first.accountId]);
        expect(await db.accountIdentity.findUnique({ where: { id: first.id } })).toBeNull();
        expect(await db.accountIdentity.findMany({ where: { provider: 'mtls' } })).toEqual(expect.arrayContaining([
            expect.objectContaining({
                accountId: first.accountId, providerUserId: next.providerUserId, providerLogin: next.providerLogin, profile: next.profile,
                ...eligibility,
            }),
            expect.objectContaining({ id: second.id }),
            expect.objectContaining({ id: third.id }),
        ]));
        const publicLink = await inTx((tx) => fetchLinkedProvidersForAccount({ tx, accountId: first.accountId }));
        expect(publicLink).toEqual([{
            id: 'mtls', login: null, displayName: null, avatarUrl: null, profileUrl: null, showOnProfile: false,
        }]);
        expect(await db.accountChange.count()).toBe(0);
    });

    it('publishes linked-identity changes for 24 accounts in O(1) batched SQL instead of N per-account markAccountChanged loops', async () => {
        const providerId = 'oidc_perf_batch';
        const accountCount = 24;
        const accounts = await db.account.createManyAndReturn({
            data: Array.from({ length: accountCount }, (_, index) => ({
                publicKey: `w34k-id-pub-${index}`,
                username: `w34kuser${index}`,
            })),
            select: { id: true },
        });
        await db.accountIdentity.createMany({
            data: accounts.map((account, index) => ({
                accountId: account.id,
                provider: providerId,
                providerUserId: `sub-${index}`,
                providerLogin: `login-${index}`,
                profile: { subject: `sub-${index}` },
                showOnProfile: true,
            })),
        });

        const emittedAccountUpdates: Array<{ userId: string; seq: number }> = [];
        vi.spyOn(eventRouter, 'emitUpdate').mockImplementation((event) => {
            if (event.payload.body.t === 'update-account') {
                emittedAccountUpdates.push({ userId: event.userId, seq: event.payload.seq });
            }
        });

        const { result: publishedIds, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => publishProviderLinkedIdentityChangesInTx(tx, providerId)),
        );

        expect(publishedIds).toHaveLength(accountCount);
        expect(emittedAccountUpdates).toHaveLength(accountCount);
        expect(emittedAccountUpdates.every((entry) => entry.seq === 1)).toBe(true);

        const changes = await db.accountChange.findMany({
            where: { kind: 'account', entityId: ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1 },
            orderBy: { accountId: 'asc' },
        });
        expect(changes).toHaveLength(accountCount);
        expect(changes.every((row) => row.cursor === 1)).toBe(true);
        expect(changes.every((row) => (row.hint as { linkedProviders?: boolean } | null)?.linkedProviders === true)).toBe(true);

        // Cost contract: O(1) batched publication instead of O(N) per-account markAccountChanged SQL (55 before -> ~11 after).
        expect(summary?.sqlCount ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(16);
    });

    it('removes provider identities for 24 accounts and publishes updates in O(1) batched SQL', async () => {
        const providerId = 'oidc_perf_remove';
        const accountCount = 24;
        const accounts = await db.account.createManyAndReturn({
            data: Array.from({ length: accountCount }, (_, index) => ({
                publicKey: `w34k-id-rem-${index}`,
            })),
            select: { id: true },
        });
        await db.accountIdentity.createMany({
            data: accounts.map((account, index) => ({
                accountId: account.id,
                provider: providerId,
                providerUserId: `rem-sub-${index}`,
                providerLogin: `rem-login-${index}`,
                profile: { subject: `rem-sub-${index}` },
                showOnProfile: false,
            })),
        });

        const emittedAccountUpdates: Array<{ userId: string; seq: number }> = [];
        vi.spyOn(eventRouter, 'emitUpdate').mockImplementation((event) => {
            if (event.payload.body.t === 'update-account') {
                emittedAccountUpdates.push({ userId: event.userId, seq: event.payload.seq });
            }
        });

        const { result: removedIds, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => removeIdentitiesForProviderInTx(tx, providerId)),
        );

        expect(removedIds).toHaveLength(accountCount);
        expect(emittedAccountUpdates).toHaveLength(accountCount);
        expect(await db.accountIdentity.count({ where: { provider: providerId } })).toBe(0);
        expect(await db.accountChange.count({
            where: { kind: 'account', entityId: ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1 },
        })).toBe(accountCount);

        // Cost contract: publication phase drops from O(N) markAccountChanged SQL (79 before -> 35 after, removing 44 SQL queries).
        expect(summary?.sqlCount ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(40);
    });
});
