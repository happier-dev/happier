import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { GSC_OAUTH_SCOPE } from '@happier-dev/plugins-seo/identity';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { createPrivateGscOAuthSigningInput, HOSTED_GSC_BROKER_CONSENT_PATH, PRIVATE_BROKER_GSC_EFFECT_PATH, SignedPrivateGscOAuthIntentSchema }
    from '@happier-dev/protocol/growth/privateGscOAuth';
import { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { registerPrivateGscConsentRoute } from '@/app/api/routes/connect/connectedServicesV2/registerPrivateGscConsentRoute';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { PRIVATE_BROKER_GSC_RUN_PATH } from '@/app/growth/privateGscScheduledContract';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

describe('private Search Console credential enrollment', () => {
    it('exchanges the exact state and provider PKCE on a separate callback and keeps only sealed credentials', async () => {
        const storage = await createBrokerTestDatabase();
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const redirectUri = 'https://oauth-broker.example.test/gsc/callback';
        const binding = {
            brokerId: 'private-broker', homeId: 'home-a', accountId: 'account-a',
            tenantId: 'account-a', projectId: 'growth-site', resourceId: 'broker:gsc', resourceRevision: 1,
        };
        const signingSeed = randomBytes(32);
        const accountSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
        const token = randomBytes(32).toString('base64url');
        const grants: URLSearchParams[] = [];
        const providerQueries: string[] = [];
        const fetchProvider: typeof fetch = async (target, init) => {
            const url = new URL(String(target));
            if (url.pathname.endsWith('/searchAnalytics/query')) {
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-bearer');
                expect(decodeURIComponent(url.pathname)).toContain('/sites/sc-domain:example.test/');
                providerQueries.push(url.pathname);
                return Response.json({ rows: [] });
            }
            expect(url.href).toBe('https://oauth2.googleapis.com/token');
            const grant = new URLSearchParams(String(init?.body));
            grants.push(grant);
            return Response.json({ access_token: 'synthetic-bearer',
                refresh_token: grant.get('grant_type') === 'refresh_token' ? 'synthetic-rotated' : 'synthetic-refresh',
                expires_in: 3600, token_type: 'Bearer', scope: GSC_OAUTH_SCOPE });
        };
        try {
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId: binding.brokerId, submissionTokens: [
                    { homeId: binding.homeId, token },
                ], key: { keyId: 'broker-test-key', publicKey, privateKey }, fetchProvider,
                gscOAuth: { redirectUri, client: { clientId: 'test-gsc-client', clientSecret: 'test-gsc-secret' } },
            });
            try {
                const authorization = new URL(await broker.gscOAuth!.beginEnrollment({
                    binding, accountSigningPublicKey, connectedAccountId: 'connected-gsc', property: 'sc-domain:example.test', proofLifetimeMs: 60_000,
                }));
                const state = authorization.searchParams.get('state')!;
                expect(authorization.origin).toBe('https://accounts.google.com');
                expect(authorization.searchParams.get('redirect_uri')).toBe(redirectUri);
                expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
                const callback = broker.gscOAuth!.callback;
                const route = new URL(redirectUri).pathname;
                expect((await broker.app.inject({ method: 'GET', url: route })).statusCode).toBe(403);
                const request = (state: string) => callback.inject({
                    method: 'GET', url: route, query: { state, code: 'synthetic-code' },
                });
                expect((await request('not-issued-by-broker')).statusCode).toBe(403);
                expect(grants).toEqual([]);
                const receipt = await request(state);
                expect(receipt.statusCode).toBe(200);
                expect(receipt.json()).toEqual({ ok: true });
                expect(receipt.headers['cache-control']).toBe('no-store');
                expect((await request(state)).statusCode).toBe(403);
                expect(grants).toHaveLength(1);
                expect(grants[0]?.get('redirect_uri')).toBe(redirectUri);
                expect(grants[0]?.get('code')).toBe('synthetic-code');
                const key = createHash('sha256').update(grants[0]?.get('code_verifier') ?? '').digest('base64url');
                expect(key).toBe(authorization.searchParams.get('code_challenge'));
                const sql = await storage.database.query('SELECT envelope FROM broker_credential_binding WHERE resource_id = $1',
                    [binding.resourceId]);
                expect(sql.rows).toHaveLength(1);
                expect(sql.rows[0]).toMatchObject({ envelope: expect.any(Object) });
                const persisted = JSON.stringify(sql.rows);
                expect(persisted).not.toContain('synthetic-bearer');
                expect(persisted).not.toContain('synthetic-refresh');
                const signed = async (operation: 'gsc.sync' | 'gsc.withdraw' | 'gsc.arm' | 'gsc.disarm', scope: object = {}) => {
                    const issuedAt = Date.now();
                    const intent = SignedPrivateGscOAuthIntentSchema.shape.request.parse({ ...binding, operation, operationId: randomUUID(), issuedAt, expiresAt: issuedAt + 60_000,
                        ...((operation === 'gsc.sync' || operation === 'gsc.arm') ? { connectedAccountId: 'connected-gsc', property: 'sc-domain:example.test' } : {}),
                        ...scope });
                    const bytes = createPrivateGscOAuthSigningInput(intent);
                    return { request: intent, signature: encodeBase64(await signAccountMlDsa65(bytes, signingSeed, randomBytes), 'base64url') };
                };
                const send = (payload: Awaited<ReturnType<typeof signed>>) => broker.app.inject({
                    method: 'POST', url: '/v1/private/growth/search-console',
                    headers: { authorization: `Bearer ${token}` }, payload,
                });
                const sync = await signed('gsc.sync');
                const forgedRequest = { ...sync.request, property: 'sc-domain:other.test' };
                const forged = await send({ ...sync, request: forgedRequest });
                expect(forged.statusCode, forged.body).toBe(403);
                expect(grants).toHaveLength(1);
                const synced = await send(sync);
                expect(grants).toHaveLength(2);
                expect(providerQueries).toHaveLength(3);
                expect(synced.statusCode, synced.body).toBe(200);
                expect(synced.json()).toMatchObject({
                    ok: true, snapshot: { daily: [], queries: [], pages: [], decay: null },
                });
                expect(synced.body).not.toContain('synthetic-');
                expect((await send(sync)).json()).toEqual(synced.json());
                expect(grants).toHaveLength(2);
                expect(grants[1]?.get('refresh_token')).toBe('synthetic-refresh');
                expect(providerQueries).toHaveLength(3);

                const schedule = {
                    siteId: 'growth-site', automationId: 'daily-growth', triggerId: 'daily-schedule', triggerRevision: 2,
                    startsAt: Date.now() - 86_403_000,
                    schedule: { kind: 'interval', everyMs: 86_400_000, timezone: null, scheduleExpr: null },
                };
                const run = (different: object = {}) => broker.app.inject({
                    method: 'POST', url: '/v1/private/growth/search-console/run',
                    headers: { authorization: `Bearer ${token}` },
                    payload: {
                        homeId: binding.homeId, accountId: binding.accountId, resourceId: binding.resourceId,
                        resourceRevision: binding.resourceRevision, siteId: schedule.siteId,
                        connectedAccountId: 'connected-gsc', property: 'sc-domain:example.test',
                        automationId: schedule.automationId, triggerId: schedule.triggerId,
                        triggerRevision: schedule.triggerRevision, scheduledFor: schedule.startsAt, leaseExpiresAt: Date.now() + 30_000,
                        ...different,
                    },
                });
                expect((await run()).statusCode).toBe(409);
                const otherSite = await send(await signed('gsc.arm', { ...schedule, siteId: 'another-site' }));
                expect(otherSite.statusCode, otherSite.body).toBe(403);
                expect(otherSite.json()).toMatchObject({ ok: false, errorCode: 'broker_scope_mismatch' });
                const arming = await send(await signed('gsc.arm', schedule));
                expect(arming.statusCode, arming.body).toBe(200);
                const laterProposal = await send(await signed('gsc.arm', { ...schedule, startsAt: schedule.startsAt + 4_000 }));
                expect(laterProposal.statusCode, laterProposal.body).toBe(200);
                expect(laterProposal.json()).toEqual({ ok: true, startsAt: schedule.startsAt });
                const differentCadence = await send(await signed('gsc.arm', { ...schedule,
                    schedule: { ...schedule.schedule, everyMs: 90_000_000 } }));
                expect(differentCadence.statusCode, differentCadence.body).toBe(409);
                expect((await run({ siteId: 'another-site' })).statusCode).toBe(409);
                expect((await run({ accountId: 'another-account' })).statusCode).toBe(409);
                expect((await run({ property: 'sc-domain:another.example' })).statusCode).toBe(409);
                expect((await run({ triggerRevision: 1 })).statusCode).toBe(409);
                expect((await run({ scheduledFor: schedule.startsAt + 1 })).statusCode).toBe(409);
                expect((await run({ scheduledFor: schedule.startsAt + 2 * schedule.schedule.everyMs })).statusCode).toBe(409);
                expect(grants).toHaveLength(2);
                const scheduled = await run();
                expect(scheduled.statusCode, scheduled.body).toBe(200);
                expect(scheduled.json()).toMatchObject({ ok: true, snapshot: { decay: null } });
                expect((await run()).json()).toEqual(scheduled.json());
                expect(grants).toHaveLength(3);
                expect(providerQueries).toHaveLength(6);

                const disarmScope = { siteId: schedule.siteId, automationId: schedule.automationId,
                    triggerId: schedule.triggerId, triggerRevision: schedule.triggerRevision };
                expect((await send(await signed('gsc.disarm', { ...disarmScope, siteId: 'other-site' }))).statusCode).toBe(403);
                expect((await send(await signed('gsc.disarm', { ...disarmScope, triggerRevision: 1 }))).statusCode).toBe(409);
                const disarm = await signed('gsc.disarm', disarmScope);
                expect((await send(disarm)).json()).toEqual({ ok: true });
                expect((await send(disarm)).json()).toEqual({ ok: true });
                expect((await send(await signed('gsc.arm', schedule))).statusCode).toBe(409);

                // A second enrollment withdraws independently of the first.
                const second = { ...binding, resourceId: 'broker:gsc-second', projectId: 'second-site' };
                const secondConsent = new URL(await broker.gscOAuth!.beginEnrollment({ binding: second, accountSigningPublicKey,
                    connectedAccountId: 'connected-gsc', property: 'sc-domain:second.test', proofLifetimeMs: 60_000 }));
                expect((await request(secondConsent.searchParams.get('state')!)).statusCode).toBe(200);
                expect((await send(await signed('gsc.withdraw', second))).json()).toEqual({ ok: true });
                expect((await storage.database.query('SELECT envelope, withdrawn FROM broker_credential_binding WHERE resource_id = $1',
                    [second.resourceId])).rows).toEqual([{ envelope: null, withdrawn: true }]);

                const withdrawal = await signed('gsc.withdraw');
                const home = createAuthenticatedTestApp();
                registerPrivateGscConsentRoute(home);
                const brokerOrigin = 'https://private-gsc-worker.example.test';
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', brokerOrigin);
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', token);
                const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
                    const url = new URL(String(input));
                    expect(url.origin).toBe(brokerOrigin);
                    const result = await broker.app.inject({ method: 'POST', url: url.pathname,
                        headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
                    return new Response(result.body, { status: result.statusCode });
                });
                const sendHome = (accountId: string, payload = withdrawal) => home.inject({
                    method: 'POST', url: HOSTED_GSC_BROKER_CONSENT_PATH,
                    headers: { 'x-test-user-id': accountId, 'content-type': 'application/json' }, payload,
                });
                try {
                    expect((await sendHome('different-account')).statusCode).toBe(403);
                    const nextSchedule = { ...schedule, triggerRevision: schedule.triggerRevision + 1 };
                    const nextArm = await signed('gsc.arm', nextSchedule);
                    const forwarded = await sendHome(binding.accountId, nextArm);
                    expect(forwarded.statusCode, forwarded.body).toBe(200);
                    expect(forwarded.json()).toEqual({ ok: true, startsAt: nextSchedule.startsAt });
                    const withdrawn = await sendHome(binding.accountId);
                    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                    expect(withdrawn.json()).toEqual({ ok: true });
                    expect((await sendHome(binding.accountId)).json()).toEqual({ ok: true });
                } finally {
                    transport.mockRestore();
                    vi.unstubAllEnvs();
                    await home.close();
                }
                expect((await send(await signed('gsc.sync'))).statusCode).toBe(409);
                expect((await run({ scheduledFor: schedule.startsAt + schedule.schedule.everyMs })).statusCode).toBe(409);
                expect(grants).toHaveLength(4);
                expect((await storage.database.query('SELECT envelope, withdrawn FROM broker_credential_binding WHERE resource_id = $1',
                    [binding.resourceId])).rows).toEqual([{ envelope: null, withdrawn: true }]);
            } finally {
                await broker.close();
            }
        } finally {
            signingSeed.fill(0);
            privateKey.fill(0);
            await storage.close();
        }
    });

    it.each([
        { boundary: 'another Happier Account', home: 'home-a', account: 'account-b' },
        { boundary: 'another Home', home: 'home-b', account: 'account-a' },
    ])('withdrawing a Broker enrollment preserves $boundary on the same Google grant', async ({ home, account }) => {
        const storage = await createBrokerTestDatabase();
        const recipient = await createXWingDraft11Recipient(randomBytes(32));
        const homes = new Map(['home-a', 'home-b'].map(homeId => [homeId, randomUUID()]));
        // Distinct refresh credentials can belong to the same user and Google Cloud project.
        let revoked = false;
        let revocations = 0;
        const queries = new Map<string, number>();
        const fetchProvider: typeof fetch = async (target, init) => {
            const url = new URL(String(target));
            if (url.origin === 'https://oauth2.googleapis.com') {
                const form = new URLSearchParams(String(init?.body));
                const id = form.get('code') ?? form.get('refresh_token') ?? form.get('token') ?? '';
                if (id !== 'a' && id !== 'b') throw new Error('Unrecognized fixture grant');
                if (url.pathname === '/revoke') {
                    revocations++;
                    revoked = true;
                    return new Response(null, { status: 200 });
                }
                if (url.pathname !== '/token') throw new Error('Unexpected Google OAuth route');
                if (revoked) return Response.json({ error: 'invalid_grant' }, { status: 400 });
                return Response.json({ access_token: id, refresh_token: id, expires_in: 3600, token_type: 'Bearer', scope: GSC_OAUTH_SCOPE });
            }
            if (!url.pathname.endsWith('/searchAnalytics/query')) throw new Error('Unexpected provider request');
            const id = new Headers(init?.headers).get('authorization')?.slice(7) ?? '';
            if (id !== 'a' && id !== 'b') throw new Error('Unrecognized fixture credential');
            queries.set(id, (queries.get(id) ?? 0) + 1);
            const { dimensions } = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
            return Response.json({ rows: dimensions.length === 2 ? [{ keys: ['growth', `https://${id}.example.test/guide`],
                clicks: 3, impressions: 9, ctr: 1 / 3, position: 2 }] : [] });
        };
        let closeBroker: (() => Promise<void>) | undefined;
        const seeds: Uint8Array[] = [];
        const time = Date.now();
        const everyMs = 86_400_000;
        try {
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId: 'private-broker',
                submissionTokens: [...homes].map(([homeId, token]) => ({ homeId, token })),
                key: { keyId: 'test-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey },
                fetchProvider, gscOAuth: { redirectUri: 'https://broker.example.test/gsc/callback',
                    client: { clientId: 'fixture-client', clientSecret: 'fixture-secret' } },
            });
            closeBroker = broker.close;
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(time);
            async function enroll(id: 'a' | 'b', homeId: string, accountId: string) {
                const seed = randomBytes(32);
                seeds.push(seed);
                const binding = { brokerId: 'private-broker', homeId, accountId, tenantId: accountId,
                    projectId: `site-${id}`, resourceId: `broker:gsc-${id}`, resourceRevision: 1 };
                const connectedAccountId = `connection-${id}`;
                const property = `sc-domain:${id}.example.test`;
                const oauth = broker.gscOAuth!;
                const auth = new URL(await oauth.beginEnrollment({ binding, connectedAccountId, property, proofLifetimeMs: 60_000,
                    accountSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') }));
                const callback = await oauth.callback.inject({ url: '/gsc/callback',
                    query: { state: auth.searchParams.get('state')!, code: id } });
                expect(callback.statusCode).toBe(200);
                const scope = { siteId: binding.projectId, automationId: `automation-${id}`, triggerId: `trigger-${id}`, triggerRevision: 1 };
                const headers = { authorization: `Bearer ${homes.get(homeId)}` };
                async function effect(operation: 'gsc.arm' | 'gsc.disarm' | 'gsc.withdraw' | 'gsc.sync', extra = {}) {
                    const request = SignedPrivateGscOAuthIntentSchema.shape.request.parse({
                        ...binding, operation, operationId: randomUUID(), issuedAt: Date.now(), expiresAt: Date.now() + 60_000, ...extra,
                    });
                    const signature = encodeBase64(await signAccountMlDsa65(createPrivateGscOAuthSigningInput(request), seed, randomBytes), 'base64url');
                    return broker.app.inject({ method: 'POST', url: PRIVATE_BROKER_GSC_EFFECT_PATH, headers, payload: { request, signature } });
                }
                const armed = await effect('gsc.arm', { ...scope, connectedAccountId, property, startsAt: time,
                    schedule: { kind: 'interval', everyMs, timezone: null, scheduleExpr: null } });
                expect(armed.statusCode, armed.body).toBe(200);
                return {
                    withdraw: () => effect('gsc.withdraw'),
                    sync: () => effect('gsc.sync', { connectedAccountId, property }),
                    run: (scheduledFor: number, includeQueryPages = false) => broker.app.inject({ method: 'POST',
                        url: PRIVATE_BROKER_GSC_RUN_PATH, headers, ...(includeQueryPages ? { query: { includeQueryPages: '1' } } : {}),
                        payload: { ...scope, homeId, accountId, resourceId: binding.resourceId, resourceRevision: 1,
                            connectedAccountId, property, scheduledFor, leaseExpiresAt: Date.now() + 30_000 } }),
                };
            }
            const a = await enroll('a', 'home-a', 'account-a');
            const b = await enroll('b', home, account);
            const basic = await a.run(time);
            expect(basic.statusCode).toBe(200);
            expect(basic.json().snapshot).not.toHaveProperty('queryPages');
            const attached = await b.run(time, true);
            expect(attached.statusCode).toBe(200);
            expect(attached.json().snapshot.queryPages).toEqual([{ keys: ['growth', 'https://b.example.test/guide'],
                clicks: 3, impressions: 9, ctr: 1 / 3, position: 2 }]);
            expect(queries.get('a')).toBeGreaterThan(0);
            expect(queries.get('b')).toBeGreaterThan(0);
            const queriesBeforeWithdrawal = queries.get('a');
            expect((await a.withdraw()).json()).toEqual({ ok: true });
            vi.setSystemTime(time + everyMs + 1);
            expect((await a.run(time + everyMs)).statusCode).toBe(409);
            expect((await a.sync()).statusCode).toBe(409);
            expect(queries.get('a')).toBe(queriesBeforeWithdrawal);
            const rows = await storage.database.query(
                'SELECT resource_id, envelope IS NULL AS cleared, withdrawn FROM broker_credential_binding ORDER BY resource_id');
            expect(rows.rows).toEqual([
                { resource_id: 'broker:gsc-a', cleared: true, withdrawn: true },
                { resource_id: 'broker:gsc-b', cleared: false, withdrawn: false },
            ]);
            const siblingQueriesBefore = queries.get('b')!;
            const sibling = await b.run(time + everyMs);
            const result = sibling.json<{ ok: boolean; errorCode?: string }>();
            expect.soft({ ok: result.ok, errorCode: result.errorCode }, 'untouched schedule status')
                .toEqual({ ok: true, errorCode: undefined });
            expect.soft(queries.get('b'), 'the untouched schedule should still query Google').toBeGreaterThan(siblingQueriesBefore);
            expect(revocations, 'withdrawing local access sends no Google revocation').toBe(0);
        } finally {
            vi.useRealTimers();
            seeds.forEach(seed => seed.fill(0));
            recipient.secretKey.fill(0);
            try {
                await closeBroker?.();
            } finally {
                await storage.close();
            }
        }
    }, 60_000);

    it('erases a pending enrollment when the Home closes its Account, and only that Account', async () => {
        const storage = await createBrokerTestDatabase();
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const redirectUri = 'https://oauth-broker.example.test/gsc/callback';
        const token = randomBytes(32).toString('base64url');
        const grants: string[] = [];
        const fetchProvider: typeof fetch = async target => {
            grants.push(String(target));
            return Response.json({ access_token: 'synthetic-bearer', refresh_token: 'synthetic-refresh',
                expires_in: 3600, token_type: 'Bearer', scope: GSC_OAUTH_SCOPE });
        };
        const signingSeed = randomBytes(32);
        const accountSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
        const binding = (accountId: string) => ({ brokerId: 'private-broker', homeId: 'home-a', accountId,
            tenantId: accountId, projectId: 'growth-site', resourceId: `broker:gsc:${accountId}`, resourceRevision: 1 });
        try {
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId: 'private-broker', submissionTokens: [{ homeId: 'home-a', token }],
                key: { keyId: 'broker-test-key', publicKey, privateKey }, fetchProvider,
                gscOAuth: { redirectUri, client: { clientId: 'test-gsc-client', clientSecret: 'test-gsc-secret' } },
            });
            try {
                const begin = async (accountId: string) => new URL(await broker.gscOAuth!.beginEnrollment({
                    binding: binding(accountId), accountSigningPublicKey, connectedAccountId: 'connected-gsc',
                    property: 'sc-domain:example.test', proofLifetimeMs: 60_000,
                })).searchParams.get('state')!;
                const late = { binding: { ...binding('account-a'), resourceId: 'broker:gsc:late' },
                    accountSigningPublicKey, connectedAccountId: 'connected-gsc', property: 'sc-domain:example.test', proofLifetimeMs: 60_000 };
                const erasedState = await begin('account-a');
                const keptState = await begin('account-b');
                const closed = await broker.app.inject({ method: 'POST', url: DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
                    headers: { authorization: `Bearer ${token}` }, payload: { operation: 'account.close', homeId: 'home-a', accountId: 'account-a' } });
                expect(closed.statusCode, closed.body).toBe(200);
                const beginLate = broker.gscOAuth!.beginEnrollment(late).then(() => true, () => false);
                await expect.soft(beginLate).resolves.toBe(false);
                expect.soft((await storage.database.query("SELECT 1 FROM broker_credential_binding WHERE resource_id = 'broker:gsc:late'")).rows)
                    .toEqual([]);
                const attempts = await storage.database.query<{ resource_id: string }>('SELECT resource_id FROM broker_gsc_oauth_attempt');
                expect(attempts.rows).toEqual([{ resource_id: 'broker:gsc:account-b' }]);
                const route = new URL(redirectUri).pathname;
                const callback = (state: string) => broker.gscOAuth!.callback.inject({ method: 'GET', url: route, query: { state, code: 'synthetic-code' } });
                expect((await callback(erasedState)).statusCode).toBe(403);
                expect(grants).toEqual([]);
                expect((await callback(keptState)).statusCode).toBe(200);
            } finally {
                await broker.close();
            }
        } finally {
            signingSeed.fill(0);
            privateKey.fill(0);
            await storage.close();
        }
    });
});
