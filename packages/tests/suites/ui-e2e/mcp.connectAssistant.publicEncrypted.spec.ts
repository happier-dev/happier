import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';

import { connectRemoteMcpClient, createRemoteMcpOutputRedaction, type RemoteBridgeConfig } from '../../../../apps/cli/src/mcp/bridges/connectRemoteMcpClient';
import { createEncryptedArtifactViaApi } from '../../src/testkit/artifactApi';
import { createPqEnrolledTestAccount, createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { gotoDomContentLoadedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';

const home = process.env.HAPPIER_E2E_CONNECT_PUBLIC_E2EE_HOME_URL;
const app = process.env.HAPPIER_E2E_CONNECT_PUBLIC_APP_URL;

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

test('public DCR grants and withdraws encrypted Action access for the same credential', async ({ page, request }, testInfo) => {
    test.skip(!home || !app, 'Requires a disposable public Home with E2EE Accounts and its App');
    if (!home || !app) return;
    test.setTimeout(300_000);
    const origin = new URL(home).origin;
    expect(new URL(origin).protocol).toBe('https:');
    expect(new URL(origin).port).toBe('');
    const appOrigin = new URL(app).origin;
    const features = await request.get(`${origin}/v1/features`);
    expect(features.status()).toBe(200);
    const identity = FeaturesResponseSchema.parse(await features.json()).capabilities.serverIdentity.serverIdentityId;
    if (!identity) throw new Error('Public Home omitted its identity');
    const raw = await createTestAuth(origin);
    let accountToken = raw.token;
    const cleanups: Array<() => void | Promise<void>> = [];
    try {
        const { auth } = await createPqEnrolledTestAccount(origin, identity, raw);
        accountToken = auth.token;
        const terminal = await createTestTerminalAuth(origin, auth, 'ml-dsa-65');
        const testDir = testInfo.outputPath('test-home');
        const daemonHome = join(testDir, 'daemon-home');
        const { machineId } = await seedCliAuthForTestAccount({
            cliHome: daemonHome, serverUrl: origin, auth: terminal, mode: 'dataKey', expectedHomeServerIdentityId: identity,
        });
        const artifactId = randomUUID();
        const body = `Owned encrypted fixture ${randomUUID()}`;
        const cliAccessKey = buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' });
        if (!('encryption' in cliAccessKey)) throw new Error('Fixture Account requires encrypted storage');
        await createEncryptedArtifactViaApi({
            baseUrl: origin, token: auth.token, homeId: identity, artifactId,
            headerJson: { title: 'Public consent QA' }, bodyJson: { body }, cliAccessKey,
        });
        const daemon = await startTestDaemon({
            testDir, happyHomeDir: daemonHome, requireMachineControlReady: true,
            env: {
                ...process.env, CI: '1', HAPPIER_HOME_DIR: daemonHome, HAPPIER_SERVER_URL: origin, HAPPIER_WEBAPP_URL: appOrigin,
                HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_VARIANT: 'dev', HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            },
        });
        cleanups.unshift(async () => { await daemon.stop(); });

        const state = randomBytes(24).toString('base64url');
        let receivedCode: string | null = null;
        const receiver = createServer((incoming, reply) => {
            const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
            if (url.pathname === '/complete') {
                reply.writeHead(200).end('Callback received');
            } else if (url.pathname === '/oauth/callback' && url.searchParams.get('state') === state) {
                receivedCode = url.searchParams.get('code');
                reply.writeHead(303, { location: '/complete', 'cache-control': 'no-store' }).end();
            } else {
                reply.writeHead(404).end();
            }
        });
        receiver.listen(0, '127.0.0.1');
        cleanups.unshift(() => new Promise<void>((resolve, reject) => receiver.close(error => error ? reject(error) : resolve())));
        await once(receiver, 'listening');
        const address = receiver.address();
        if (!address || typeof address === 'string') throw new Error('Loopback receiver has no TCP port');
        const loopback = `http://127.0.0.1:${address.port}`;
        const callback = `${loopback}/oauth/callback`;
        const resource = `${origin}/mcp`;
        const registered = await request.post(`${origin}/oauth/mcp/register`, {
            data: { client_name: 'Public E2EE consent QA', redirect_uris: [callback] },
        });
        expect(registered.status()).toBe(201);
        const { client_id: clientId } = await registered.json() as { client_id: string };
        const verifier = randomBytes(32).toString('base64url');
        const authorize = new URL('/oauth/mcp/authorize', origin);
        authorize.search = new URLSearchParams({
            response_type: 'code', client_id: clientId, redirect_uri: callback, resource, state, scope: 'mcp:tools',
            code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        }).toString();
        const bootstrap = await page.context().newPage();
        try {
            const url = new URL('/__connect-sign-in-fixture', appOrigin).href;
            await bootstrap.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
            await bootstrap.goto(url);
            await installAuthBootstrapStorageSnapshot(bootstrap, buildAuthBootstrapStorageSnapshot({
                serverUrl: origin, serverIdentityId: identity, auth, mode: 'dataKey', storageScope: `public-connect-${artifactId}`,
            }));
        } finally {
            await bootstrap.close();
        }
        await gotoDomContentLoadedWithRetries(page, authorize.href);
        await page.getByTestId('mcp-oauth-consent-full').click();
        const consent = page.getByTestId('mcp-oauth-consent-encrypted-content').and(page.getByRole('switch'));
        await expect(consent).not.toBeChecked();
        await page.getByTestId('mcp-oauth-consent-connect').click();
        await page.waitForURL(`${loopback}/complete`);
        if (!receivedCode) throw new Error('Loopback received no code matching the request state');
        const exchanged = await request.post(`${origin}/oauth/mcp/token`, {
            form: { grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback, resource,
                code: receivedCode, code_verifier: verifier },
        });
        expect(exchanged.status()).toBe(200);
        const { access_token: bearer, token_id: tokenId } = await exchanged.json() as { access_token: string; token_id: string };
        const config: RemoteBridgeConfig = {
            transport: 'http', url: resource, headers: { authorization: `Bearer ${bearer}` }, redactionValues: [],
        };
        const redaction = createRemoteMcpOutputRedaction(config);
        cleanups.unshift(() => redaction.close());
        const client = await connectRemoteMcpClient(config, redaction);
        cleanups.unshift(() => client.close());
        const folder = `Public consent fixture ${randomUUID()}`;
        const call = async (actionId: string, input: object, expected: string) => {
            const result = await client.callTool({ name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input, machineId } });
            const content = Array.isArray(result.content) ? result.content[0] : undefined;
            if (!content || content.type !== 'text') throw new Error('Home omitted its Action result');
            return { isError: result.isError === true, found: content.text.includes(expected), errorCode: JSON.parse(content.text).errorCode };
        };
        const read = () => call('artifact.get', { artifactId }, body);
        const create = () => call('session.folders.create', { name: folder }, folder);
        const verifyBlocked = async () => {
            const blocked = { isError: true, found: false, errorCode: 'e2ee_machine_required' };
            expect(await read()).toEqual(blocked);
            expect(await create()).toEqual(blocked);
        };
        await verifyBlocked();

        const detail = new URL(`/settings/account/api-tokens/${encodeURIComponent(tokenId)}`, appOrigin);
        detail.searchParams.set('serverId', identity);
        await gotoDomContentLoadedWithRetries(page, detail.href);
        const manage = page.getByTestId('settings-api-token-detail-encrypted-content').and(page.getByRole('switch'));
        await expect(manage).toBeVisible({ timeout: 60_000 });
        const setConsent = async (enabled: boolean) => {
            const saved = page.waitForResponse(response => {
                const url = new URL(response.url());
                return url.origin === origin && url.pathname === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 && response.request().method() === 'POST';
            });
            await manage.click();
            expect((await saved).status()).toBe(200);
            await expect(manage).toBeChecked({ checked: enabled });
        };
        await setConsent(true);
        const allowed = { isError: false, found: true, errorCode: undefined };
        expect(await read()).toEqual(allowed);
        expect(await create()).toEqual(allowed);
        expect(await call('session.folders.list', {}, folder)).toEqual(allowed);
        await setConsent(false);
        await verifyBlocked();
    } finally {
        let failed = false;
        for (const close of cleanups) {
            try { await close(); } catch { failed = true; }
        }
        try {
            const headers = { authorization: `Bearer ${accountToken}` };
            const deleted = await request.post(`${origin}/v1/auth/account/delete`, { headers, data: { confirmation: 'DELETE' } });
            failed ||= deleted.status() !== 200;
            const former = await request.get(`${origin}/v1/account/profile`, { headers });
            failed ||= former.status() !== 401;
        } catch { failed = true; }
        if (failed) {
            await testInfo.attach('Public consent cleanup failed', { body: 'A fixture process or Account was not retired.' });
            if (testInfo.errors.length === 0) throw new Error('Public consent cleanup failed');
        }
    }
});
