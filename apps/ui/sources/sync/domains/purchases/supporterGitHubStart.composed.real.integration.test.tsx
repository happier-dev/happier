import { randomUUID } from 'node:crypto';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { AccountSupporterPutRequestV1Schema, type AccountSupporterPutRequestV1 } from '@happier-dev/protocol/plans/supporterV1';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { registerOAuthCallbackRoute } from '../../../../../server/sources/app/api/routes/connect/oauthExternal/registerOAuthCallbackRoute';
import { withAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerSupporterRoutes } from '../../../../../server/sources/app/billing/registerSupporterRoutes';
import { registerSupporterGitHubStart } from '../../../../../server/sources/app/supporter/supporterLinks';
import { db } from '../../../../../server/sources/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';

import { checkPurchaseAgain, claimGithubSponsorship, completeSupporterGitHubClaim } from './purchaseFlow';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { githubHttp, serverUndiciEntry } = await vi.hoisted(async () => {
    const { createRequire } = await import('node:module');
    const requireFromServer = createRequire(new URL('../../../../../server/package.json', import.meta.url));
    return {
        githubHttp: vi.fn<(url: URL) => Promise<Response>>(),
        serverUndiciEntry: requireFromServer.resolve('undici/index.js'),
    };
});
// Keep the real endpoint policy, token exchange and sponsorship reader. Replace network I/O only.
vi.mock('node:dns/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:dns/promises')>();
    return { ...actual, lookup: (host: string, options: never) =>
        host === 'github.com' || host === 'api.github.com'
            ? Promise.resolve([{ address: '140.82.112.4', family: 4 }])
            : actual.lookup(host, options) };
});
vi.mock(serverUndiciEntry, async (importOriginal) => ({
    ...await importOriginal<typeof import('undici/index.js')>(), fetch: githubHttp,
}));

const callbackPath = '/v1/oauth/github/callback';
const callbackUrl = `https://oauth-home.example.test${callbackPath}`;
const startPath = '/v1/supporter/github/start';
const completePath = '/v1/supporter/github/complete';
const appOrigin = 'https://cloud.happier.dev';
const oauthEnv = {
    POLAR_ACCESS_TOKEN: 'polar-test',
    GITHUB_CLIENT_ID: 'github-test',
    GITHUB_CLIENT_SECRET: 'github-test-secret',
    GITHUB_REDIRECT_URL: callbackUrl,
    HAPPIER_FEATURE_SUPPORTER__ENABLED: 'true',
};
const realAuth = { authentication: 'real' } as const;

let database: Awaited<ReturnType<typeof createLightSqliteHarness>>;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-supporter-github-start-', initAuth: true, env: oauthEnv });
});
afterAll(async () => { await database?.close(); });

async function createSignedAccount() {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
    return { id: account.id, token };
}

const registerRoutes: Parameters<typeof withAuthenticatedTestApp>[0] = (app) => {
    registerSupporterGitHubStart(app, oauthEnv);
    registerSupporterRoutes(app, { billingConfigured: true });
    registerOAuthCallbackRoute(app);
};

it('completes a signed GitHub claim through the real App after its App return', async () => {
    githubHttp.mockImplementation(async (input: URL) => {
        if (input.origin === 'https://github.com' && input.pathname === '/login/oauth/access_token') {
            return Response.json({ access_token: 'fixture-access-token' });
        }
        if (input.origin === 'https://api.github.com' && input.pathname === '/graphql') {
            return Response.json({ data: {
                viewer: { login: 'FixtureSponsor', sponsorshipsAsSponsor: {
                    nodes: [{ isActive: true, isOneTimePayment: false, sponsorable: { login: 'happier-dev' } }],
                    pageInfo: { hasNextPage: false, endCursor: null },
                } },
            } });
        }
        if (input.origin === 'https://api.github.com' && input.pathname === '/search/issues') return Response.json({ total_count: 0 });
        throw new Error('Unexpected GitHub network request');
    });
    const account = await createSignedAccount();
    const opened = vi.fn<(url: string, target: string, features: string) => null>(() => null);
    await withAuthenticatedTestApp(registerRoutes, async (app) => {
        const receipts: Array<{ path: string; status: number }> = [];
        const home = await serveActionHomes({
            homes: [{ key: 'cloud', serverUrl: HAPPIER_CLOUD_ORIGIN, accountId: account.id, accountMode: 'plain', credentials: { token: account.token } }],
            route: async (request) => {
                if (request.method !== 'POST' || (request.path !== startPath && request.path !== completePath)) return undefined;
                const sameProof = request.headers.get('authorization') === `Bearer ${account.token}`;
                expect(sameProof).toBe(true);
                const result = await app.inject({
                    method: 'POST', url: request.path, headers: Object.fromEntries(request.headers), payload: JSON.stringify(request.body),
                });
                receipts.push({ path: request.path, status: result.statusCode });
                return Response.json(result.json(), { status: result.statusCode });
            },
        });
        vi.stubGlobal('window', { location: new URL(`${appOrigin}/settings/plan`) });
        vi.stubGlobal('open', opened);
        try {
            const started = await claimGithubSponsorship(account.id, true);
            expect(receipts).toEqual([{ path: startPath, status: 200 }]);
            expect(started).toBe(true);
            expect(opened).toHaveBeenCalledTimes(1);
            const authorize = new URL(opened.mock.calls[0]![0]);
            expect(authorize.origin + authorize.pathname).toBe('https://github.com/login/oauth/authorize');
            expect(authorize.searchParams.get('redirect_uri')).toBe(callbackUrl);
            expect(authorize.searchParams.get('scope')?.split(' ')).toContain('read:user');
            const state = authorize.searchParams.get('state');
            if (!state) throw new Error('GitHub authorize URL omitted state');
            const consent = await app.inject({ url: `${callbackPath}?${new URLSearchParams({ code: 'fixture-code', state })}` });
            expect(consent.statusCode).toBe(302);
            expect(githubHttp.mock.calls.map(([url]) => url.pathname)).toEqual([
                '/login/oauth/access_token', '/graphql', '/search/issues',
            ]);
            const location = new URL(String(consent.headers.location));
            expect(location.origin + location.pathname).toBe(`${appOrigin}/settings/plan`);
            const completion = location.searchParams.get('github');
            if (!completion) throw new Error('GitHub return omitted the App completion');
            expect(await db.supporterRecord.findUnique({ where: { accountId: account.id } })).toBeNull();

            expect(await completeSupporterGitHubClaim(account.id, completion)).toBe('sponsor');
            expect(receipts).toEqual([{ path: startPath, status: 200 }, { path: completePath, status: 200 }]);
            expect(await db.supporterRecord.findUnique({ where: { accountId: account.id } })).toMatchObject({
                kind: 'github_sponsor', githubLogin: 'fixturesponsor',
            });
        } finally {
            vi.unstubAllGlobals();
            await home.dispose();
        }
    }, realAuth);
});

it('claims a Contributor pass with a self-hosted Home and brings its number back there', async () => {
    githubHttp.mockReset().mockImplementation(async (input: URL) => {
        if (input.pathname === '/login/oauth/access_token') return Response.json({ access_token: 'fixture-access-token' });
        if (input.pathname === '/search/issues') return Response.json({ total_count: 1 });
        if (input.pathname === '/graphql') {
            return Response.json({ data: { viewer: { login: 'FixtureContributor', sponsorshipsAsSponsor: {
                nodes: [], pageInfo: { hasNextPage: false, endCursor: null },
            } } } });
        }
        throw new Error('Unexpected GitHub network request');
    });
    const homeOrigin = 'https://my-home.example.test:8443';
    const opened = vi.fn<(url: string, target: string, features: string) => null>(() => null);
    const saved: AccountSupporterPutRequestV1[] = [];
    await withAuthenticatedTestApp(registerRoutes, async (app) => {
        const homes = await serveActionHomes({
            homes: [
                { key: 'cloud', serverUrl: HAPPIER_CLOUD_ORIGIN, accountId: 'cloud-account', accountMode: 'plain' },
                { key: 'self-hosted', serverUrl: homeOrigin, accountId: 'home-account', accountMode: 'plain' },
            ],
            route: async (request) => {
                if (request.home === 'self-hosted' && request.path === '/v1/account/supporter') {
                    if (request.method === 'PUT') saved.push(AccountSupporterPutRequestV1Schema.parse(request.body));
                    const code = saved.at(-1)?.code;
                    return Response.json({ record: code
                        ? { number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null, code } : null });
                }
                if (request.home !== 'cloud' || !request.path.startsWith('/v1/supporter/')) return undefined;
                // Cloud learns the supporter code only, never a Home credential.
                expect(request.headers.get('authorization')).toBeNull();
                const result = await app.inject({
                    method: 'POST', url: request.path, headers: { 'content-type': 'application/json' }, payload: JSON.stringify(request.body),
                });
                return Response.json(result.json(), { status: result.statusCode });
            },
        });
        vi.stubGlobal('window', { location: new URL(`${homeOrigin}/settings/plan`) });
        vi.stubGlobal('open', opened);
        try {
            expect(await claimGithubSponsorship('home-account')).toBe(true);
            const state = new URL(opened.mock.calls[0]![0]).searchParams.get('state') ?? '';
            const consent = await app.inject({ url: `${callbackPath}?${new URLSearchParams({ code: 'fixture-code', state })}` });
            const back = new URL(consent.body.match(/href="([^"]+)"/)?.[1] ?? '');
            expect(back.origin + back.pathname).toBe(`${homeOrigin}/settings/plan`);

            expect(await completeSupporterGitHubClaim('home-account', back.searchParams.get('github') ?? '')).toBe('contributor');
            await checkPurchaseAgain();
            const issued = await db.contributorRecord.findUniqueOrThrow({ where: { code: saved[0]!.code } });
            expect(saved.at(-1)?.facts?.contributor).toEqual({ number: issued.number, since: issued.createdAt.toISOString() });
        } finally {
            vi.unstubAllGlobals();
            await homes.dispose();
        }
    }, realAuth);
});

it('refuses a non-App return destination before GitHub consent', async () => {
    const account = await createSignedAccount();
    await withAuthenticatedTestApp(registerRoutes, async (app) => {
        const response = await app.inject({
            method: 'POST', url: startPath, headers: { authorization: `Bearer ${account.token}` },
            payload: { returnUrl: 'https://legacy-app.example.test/settings' },
        });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: 'invalid_return_url' });
    }, realAuth);
});
