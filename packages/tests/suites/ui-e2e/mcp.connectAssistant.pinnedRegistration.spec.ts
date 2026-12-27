import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

import { expect, test } from '@playwright/test';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';

import { createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';

const home = process.env.HAPPIER_E2E_CONNECT_PUBLIC_HOME_URL;
const app = process.env.HAPPIER_E2E_CONNECT_PUBLIC_APP_URL;

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

test('pinned rmcp registration survives sign-in and returns to the native callback', async ({ page }) => {
    test.skip(!home || !app, 'Requires a disposable Connect Home and its App');
    if (!home || !app) return;
    test.setTimeout(300_000);

    const homeOrigin = new URL(home).origin;
    const appOrigin = new URL(app).origin;
    const resource = `${homeOrigin}/mcp`;
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const callback = new URL('http://127.0.0.1/callback?source=native');
    let code: string | null = null;
    const receiver = createServer((incoming, reply) => {
        const url = new URL(incoming.url ?? '/', callback.origin);
        if (url.pathname !== callback.pathname || url.searchParams.get('source') !== 'native'
            || url.searchParams.get('state') !== state || !url.searchParams.get('code')) {
            reply.writeHead(404).end();
            return;
        }
        code = url.searchParams.get('code');
        reply.writeHead(200, { 'cache-control': 'no-store' }).end('Native callback received');
    });

    let accountToken: string | undefined;
    try {
        receiver.listen(0, callback.hostname);
        await once(receiver, 'listening');
        const address = receiver.address();
        if (!address || typeof address === 'string') throw new Error('Missing native callback port');
        callback.port = String(address.port);

        // Captured at the HTTP boundary from rmcp 088185a77dec42396f1cce65265042307b4a6ae0.
        // The loopback port belongs to this test run.
        const registration = {
            client_name: 'Local assistant',
            redirect_uris: [callback.href],
            grant_types: ['authorization_code', 'refresh_token'],
            token_endpoint_auth_method: 'none',
            response_types: ['code'],
            scope: 'mcp:tools',
            application_type: 'native',
        };
        const discovery = await fetch(`${homeOrigin}/.well-known/oauth-authorization-server`);
        expect(discovery.status).toBe(200);
        const metadata = await discovery.json();
        expect(metadata.issuer).toBe(homeOrigin);
        for (const endpoint of [metadata.registration_endpoint, metadata.authorization_endpoint, metadata.token_endpoint]) {
            expect(new URL(endpoint).origin).toBe(homeOrigin);
        }
        const registered = await fetch(metadata.registration_endpoint, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(registration),
        });
        expect(registered.status).toBe(201);
        const effective = await registered.json();
        expect(effective.redirect_uris).toEqual(registration.redirect_uris);
        expect(effective.client_name).toBe(registration.client_name);
        expect(effective.token_endpoint_auth_method).toBe(registration.token_endpoint_auth_method);
        expect(effective.response_types).toEqual(registration.response_types);
        expect(effective.grant_types).toEqual(registration.grant_types);

        const raw = await createTestAuth(homeOrigin, { allowPlain: true });
        accountToken = raw.token;
        accountToken = (await createTestAccountRecoveryAuth(homeOrigin, raw)).token;
        const authorize = new URL(metadata.authorization_endpoint);
        authorize.search = new URLSearchParams({
            response_type: 'code', client_id: effective.client_id, redirect_uri: callback.href,
            scope: registration.scope, resource, state, code_challenge_method: 'S256',
            code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        }).toString();
        const resumed = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === homeOrigin && url.pathname === authorize.pathname
                && url.searchParams.get('resume') === '1' && response.request().method() === 'GET'
                && response.status() === 200;
        }, { timeout: 110_000 });
        void resumed.catch(() => {});
        const opened = await page.goto(authorize.href, { waitUntil: 'commit' });
        expect(opened?.status()).toBe(200);
        expect(new URL(page.url()).origin).toBe(appOrigin);

        const manual = page.getByTestId('restore-manual-secret-input');
        await expect.poll(async () => {
            for (const id of ['brand-hero-get-started', 'welcome-scan-existing-home', 'restore-open-manual']) {
                const step = page.getByTestId(id);
                if (await step.isVisible()) {
                    await step.click();
                    return false;
                }
            }
            return manual.isVisible();
        }, { timeout: 90_000 }).toBe(true);
        await manual.fill(formatRecoveryKey(raw.accountSigningSeed));
        await page.getByTestId('restore-manual-submit').click();
        await page.getByRole('dialog', { name: 'This account isn’t encrypted on this Home', exact: true })
            .getByRole('button', { name: 'Continue', exact: true }).click();
        const connect = page.getByTestId('mcp-oauth-consent-connect');
        await expect(connect).toBeVisible({ timeout: 90_000 });
        await resumed;
        await page.getByTestId('mcp-oauth-consent-full').click();
        await connect.click();
        await page.waitForURL(url => url.origin === callback.origin && url.pathname === callback.pathname);
        if (!code) throw new Error('Native callback did not deliver a code with the registered query and state');

        const exchange = await fetch(metadata.token_endpoint, {
            method: 'POST', body: new URLSearchParams({
                grant_type: 'authorization_code', code, client_id: effective.client_id,
                redirect_uri: callback.href, code_verifier: verifier, resource,
            }),
        });
        expect(exchange.status).toBe(200);
        const token = await exchange.json();
        expect(typeof token.access_token).toBe('string');
        expect(token.refresh_token === token.access_token, 'Refresh renews the same connection').toBe(true);
    } finally {
        if (receiver.listening) {
            receiver.closeAllConnections();
            await new Promise<void>(resolve => receiver.close(() => resolve()));
        }
        if (accountToken) {
            try {
                const headers = { authorization: `Bearer ${accountToken}`, 'content-type': 'application/json' };
                const erased = await fetch(`${homeOrigin}/v1/auth/account/delete`, {
                    method: 'POST', headers, body: JSON.stringify({ confirmation: 'DELETE' }),
                });
                const former = await fetch(`${homeOrigin}/v1/account/profile`, { headers });
                expect.soft(erased.status, 'Fixture erasure').toBe(200);
                expect.soft(former.status, 'Former fixture Profile').toBe(401);
            } catch {
                expect.soft(false, 'Fixture erasure received a Home response').toBe(true);
            }
        }
    }
});
