import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { test, expect, type Page, type Request as PlaywrightRequest, type Response as PlaywrightResponse } from '@playwright/test';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    FeaturesResponseSchema,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    ApprovalProfileArtifactV1Schema,
    buildApprovalProfileArtifactHeaderV1,
} from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import {
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { listActionSpecMcpToolBindings } from '@happier-dev/protocol/actions/actionSpecs';
import { USAGE_PRICE_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';

import {
    connectRemoteMcpClient, createRemoteMcpOutputRedaction,
    type RemoteBridgeConfig,
} from '../../../../apps/cli/src/mcp/bridges/connectRemoteMcpClient';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createEncryptedArtifactViaApi } from '../../src/testkit/artifactApi';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { buildCredentialsAuthBootstrapStorageSnapshot, buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { createRunDirs } from '../../src/testkit/runDir';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb } from '../../src/testkit/process/uiWeb';
import { gotoCommittedWithRetries, gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';

const clientId = 'https://connect-assistant-fixture.example.test/client.json';
const allowAction = 'artifact.list';
const askAction = 'workflow.run.list';
const stillAllowedAction = USAGE_PRICE_ACTION_IDS.get;
const omittedAction = 'discussion.list';

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

test.describe('Connect an assistant through the real web continuation', () => {
    test.describe.configure({ timeout: 300_000 });

    let callbackPort: number;
    let home: Awaited<ReturnType<typeof startServerLight>> | undefined;
    let ui: Awaited<ReturnType<typeof startUiWeb>> | undefined;
    const run = createRunDirs({ runLabel: 'ui-e2e' });

    /** The app may address a loopback Home as `localhost` or `127.0.0.1`; both are the same Home. */
    const isHomeUrl = (url: URL, homeBaseUrl: string | undefined) =>
        homeBaseUrl !== undefined && normalizeLoopbackBaseUrl(url.origin) === normalizeLoopbackBaseUrl(homeBaseUrl);

    async function startHome(testDir: string, appUrl: string, accountMode: 'plain' | 'e2ee') {
        const homePort = await reserveAvailablePort();
        const callback = `http://127.0.0.1:${callbackPort}/mcp/callback`;
        const preload = new URL('../../src/testkit/oauth/mcpConnectClientDocument.preload.mjs', import.meta.url).href;
        return await startServerLight({
            testDir,
            dbProvider: 'pglite',
            port: homePort,
            extraEnv: {
                HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
                NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${preload}`].filter(Boolean).join(' '),
                HAPPIER_TEST_MCP_CLIENT_DOCUMENT: JSON.stringify({
                    client_id: clientId,
                    client_name: 'Consent fixture assistant',
                    redirect_uris: [callback],
                }),
                HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${homePort}`,
                HAPPIER_WEBAPP_URL: appUrl,
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
                AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: accountMode,
                HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
            },
        });
    }

    test.beforeAll(async ({}, testInfo) => {
        test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
        const testDir = run.testDir('mcp-connect-assistant');
        const uiPort = await reserveAvailablePort();
        callbackPort = await reserveAvailablePort();
        const callback = `http://127.0.0.1:${callbackPort}/mcp/callback`;
        home = await startHome(testDir, `http://127.0.0.1:${uiPort}`, 'plain');
        // Check the test-owned document through Home before bringing up the web bundler.
        const probe = new URL('/oauth/mcp/authorize', home.baseUrl);
        probe.search = new URLSearchParams({
            response_type: 'code', client_id: clientId, redirect_uri: callback, resource: `${home.baseUrl}/mcp`,
            code_challenge_method: 'S256', code_challenge: randomBytes(32).toString('base64url'),
        }).toString();
        const metadata = await fetch(probe, { headers: { accept: 'application/json' } });
        if (!metadata.ok) {
            const error = await metadata.json() as { error?: string; error_description?: string };
            throw new Error(`Fixture Home rejected the client document (${metadata.status}): ${error.error}, ${error.error_description}`);
        }
        ui = await startUiWeb({
            testDir, port: uiPort,
            env: {
                ...process.env,
                EXPO_PUBLIC_HAPPIER_SERVER_URL: home.baseUrl,
                EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
            },
        });
        testInfo.annotations.push({ type: 'runtime', description: `Home source (PGlite) at ${home.baseUrl}; web ${ui.mode} at ${ui.baseUrl}` });
    });

    test.afterAll(async () => {
        const results = await Promise.allSettled([ui?.stop(), home?.stop()]);
        const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        if (failures.length > 0) throw new AggregateError(failures, 'Failed to stop Connect browser fixtures');
    });

    // Bootstrap a separate tab so the tested tab cannot silently restore a lost sign-in.
    async function seedSignedInBrowser(
        page: Page,
        appUrl: string,
        snapshot: ReturnType<typeof buildCredentialsAuthBootstrapStorageSnapshot>,
    ) {
        const bootstrap = await page.context().newPage();
        try {
            const url = new URL('/__connect-sign-in-fixture', appUrl).href;
            await bootstrap.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
            await bootstrap.goto(url);
            await installAuthBootstrapStorageSnapshot(bootstrap, snapshot);
        } finally {
            await bootstrap.close();
        }
    }

    async function openConsent(page: Page, authorize: URL) {
        const diagnostics = collectBrowserDiagnostics({ page, metadataOnly: true });
        let refusal: PlaywrightResponse | undefined;
        const observeResume = (response: PlaywrightResponse) => {
            const url = new URL(response.url());
            if (!response.ok() && url.pathname === authorize.pathname
                && url.searchParams.get('resume') === '1' && response.request().method() === 'GET') {
                refusal = response;
            }
        };
        page.on('response', observeResume);
        try {
            await gotoDomContentLoadedWithRetries(page, authorize.href);
            await expect(page.getByTestId('mcp-oauth-consent-full')).toBeVisible({ timeout: 120_000 });
        } catch (error) {
            const location = new URL(page.url());
            let resumeDiagnostic = 'No failed resume reply';
            if (refusal) {
                const reply = await refusal.json().catch(() => undefined) as { error?: string; error_description?: string } | undefined;
                resumeDiagnostic = `Resume HTTP ${refusal.status()}: ${reply?.error}, ${reply?.error_description}`;
            }
            throw appendBrowserDiagnostics(error,
                `${location.pathname} (has return request: ${location.searchParams.has('returnTo')})\n${resumeDiagnostic}\n${diagnostics()}`);
        } finally {
            page.off('response', observeResume);
        }
    }

    async function connect(page: Page, chooseAccess: () => Promise<void>, target = home) {
        if (!target) throw new Error('Missing Home fixture');
        const callback = `http://127.0.0.1:${callbackPort}/mcp/callback`;
        const resource = `${target.baseUrl}/mcp`;
        const verifier = randomBytes(32).toString('base64url');
        const state = randomBytes(24).toString('base64url');
        const authorize = new URL('/oauth/mcp/authorize', target.baseUrl);
        authorize.search = new URLSearchParams({
            response_type: 'code', client_id: clientId, redirect_uri: callback, state,
            code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
            resource, scope: 'mcp:tools',
        }).toString();

        let receivedCode: string | null = null;
        const listener = createServer((request, response) => {
            const url = new URL(request.url ?? '/', callback);
            if (url.pathname === '/complete') {
                response.writeHead(200).end('Callback received');
                return;
            }
            if (url.pathname !== '/mcp/callback' || url.searchParams.get('state') !== state) {
                response.writeHead(404).end();
                return;
            }
            receivedCode = url.searchParams.get('code');
            // Keep the accepted code out of the visible callback URL.
            response.writeHead(303, { location: '/complete', 'cache-control': 'no-store' }).end();
        });
        listener.listen(callbackPort, '127.0.0.1');
        try {
            await once(listener, 'listening');
            await openConsent(page, authorize);
            await chooseAccess();
            await page.waitForURL(`http://127.0.0.1:${callbackPort}/complete`);
            expect(Boolean(receivedCode), 'loopback callback received an authorization code').toBe(true);
        } finally {
            if (listener.listening) {
                const closed = once(listener, 'close');
                listener.close();
                await closed;
            }
        }
        const exchanged = await fetch(new URL('/oauth/mcp/token', target.baseUrl), {
            method: 'POST',
            body: new URLSearchParams({
                grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback,
                code: receivedCode!, code_verifier: verifier, resource,
            }),
        });
        expect(exchanged.status).toBe(200);
        const { access_token: bearer, token_id: tokenId } = await exchanged.json() as {
            access_token: string;
            token_id: string;
        };
        const config: RemoteBridgeConfig = {
            transport: 'http', url: resource, headers: { authorization: `Bearer ${bearer}` }, redactionValues: [],
        };
        const redaction = createRemoteMcpOutputRedaction(config);
        try {
            const client = await connectRemoteMcpClient(config, redaction);
            return {
                client,
                tokenId,
                async close() {
                    try {
                        await client.close();
                    } finally {
                        redaction.close();
                    }
                },
            };
        } catch (error) {
            redaction.close();
            throw error;
        }
    }

    async function call(client: Awaited<ReturnType<typeof connectRemoteMcpClient>>, actionId: string, generic = false) {
        const name = listActionSpecMcpToolBindings().find(([, id]) => id === actionId)?.[0];
        if (!name) throw new Error(`Missing MCP tool for ${actionId}`);
        const result = await client.callTool(generic
            ? { name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input: {} } }
            : { name, arguments: {} });
        const content = Array.isArray(result.content) ? result.content[0] : undefined;
        if (!content || content.type !== 'text') throw new Error('Expected the Home tool result');
        return { isError: result.isError ?? false, body: JSON.parse(content.text) as Record<string, unknown> };
    }

    async function openProfileActionEditor(page: Page, webapp: string, profileId: string, actionId: string) {
        // Open the app shell at Settings and let the profile editor build the dotted Action route.
        await gotoCommittedWithRetries(page, new URL('/settings/actions', webapp).href);
        await page.getByTestId(`settings-actions:approval-profile:${profileId}`).click();
        await page.getByPlaceholder('Search actions', { exact: true }).fill(actionId);
        await page.getByTestId(`settings-actions:action:${actionId}`).click();
        await expect(page.getByTestId(`settings-actions:action:${actionId}:header`)).toBeVisible();
    }

    async function confirmReplayPreservesSignIn(page: Page, expectedAccountId: string): Promise<string> {
        if (!home || !ui) throw new Error('Missing Home or app fixture');
        const homeOrigin = home.baseUrl;
        const authorize = new URL('/oauth/mcp/authorize', homeOrigin);
        authorize.search = new URLSearchParams({
            response_type: 'code',
            client_id: clientId,
            redirect_uri: `http://127.0.0.1:${callbackPort}/mcp/callback`,
            state: randomBytes(24).toString('base64url'),
            code_challenge_method: 'S256',
            code_challenge: randomBytes(32).toString('base64url'),
            resource: `${homeOrigin}/mcp`,
        }).toString();
        await openConsent(page, authorize);
        await page.getByTestId('mcp-oauth-consent-full').click();
        const approve = page.getByTestId('mcp-oauth-consent-connect');
        await expect(approve).toBeEnabled();

        // Send a preceding decision through Home and deliver the second actual Home reply to the app.
        let precedingStatus: number | undefined;
        let decisionStatus: number | undefined;
        let decisionReply: unknown;
        let resumedResponse: PlaywrightResponse | undefined;
        const authorizeEndpoint = (url: URL) => url.origin === authorize.origin && url.pathname === authorize.pathname;
        const observeResume = (response: PlaywrightResponse) => {
            const url = new URL(response.url());
            if (authorizeEndpoint(url) && url.searchParams.get('resume') === '1' && response.request().method() === 'GET') {
                resumedResponse = response;
            }
        };
        const authRequests: string[] = [];
        const observeAuth = (request: PlaywrightRequest) => {
            const url = new URL(request.url());
            if (url.pathname === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 || url.pathname === '/v1/auth') {
                authRequests.push(url.pathname);
            }
        };
        page.on('request', observeAuth);
        try {
            await page.route(authorizeEndpoint, async route => {
                if (route.request().method() !== 'POST') return route.continue();
                const { consent_token } = route.request().postDataJSON() as { consent_token: string };
                const preceding = await route.fetch({
                    maxRedirects: 0,
                    postData: { consent_token, decision: 'deny' },
                });
                precedingStatus = preceding.status();
                const decision = await route.fetch({ maxRedirects: 0 });
                decisionStatus = decision.status();
                decisionReply = await decision.json();
                await route.fulfill({ response: decision });
            });

            await test.step('show the Home replay refusal', async () => {
                await approve.click();
                await expect(page.getByTestId('mcp-oauth-consent-problem')).toBeVisible({ timeout: 60_000 });
                expect(precedingStatus).toBe(200);
                expect(decisionStatus).toBe(400);
                expect(decisionReply).toMatchObject({ error: 'invalid_request', reason: 'consent_expired' });
            });
            await page.unroute(authorizeEndpoint);
            page.on('response', observeResume);
            await test.step('retry without changing sign-in', async () => {
                await page.getByTestId('mcp-oauth-consent-retry').click();
                await expect(page.getByTestId('mcp-oauth-consent-full')).toBeVisible({ timeout: 60_000 });
                expect(authRequests).toEqual([]);
            });
        } finally {
            page.off('request', observeAuth);
            page.off('response', observeResume);
            await page.unroute(authorizeEndpoint);
        }
        expect(resumedResponse?.status()).toBe(200);
        if (!resumedResponse) throw new Error('Try again did not send a new resume request');
        const authorization = await resumedResponse.request().headerValue('authorization');
        if (!authorization?.startsWith('Bearer ')) throw new Error('The consent retry has no signed-in request');
        expect(readAccountIdFromToken(authorization.slice('Bearer '.length)), 'retry kept the signed-in Account').toBe(expectedAccountId);
        return authorization;
    }

    test('connects a signed-in Account, handles replay and narrows the same bearer after a rules edit', async ({ page }) => {
        if (!home || !ui) throw new Error('Missing Home or app fixture');
        const settings = new URL('/settings/actions', normalizeLoopbackBaseUrl(ui.baseUrl));
        const fixture = await createTestAuth(home.baseUrl, { allowPlain: true });
        if ('accountMachineKey' in fixture) throw new Error('Connect requires a plain fixture Account');
        const auth = await createTestAccountRecoveryAuth(home.baseUrl, fixture);
        const response = await page.request.get(new URL('/v1/features', home.baseUrl).href);
        expect(response.status()).toBe(200);
        const identity = FeaturesResponseSchema.parse(await response.json()).capabilities.serverIdentity.serverIdentityId;
        if (!identity) throw new Error('Missing fixture Home identity');

        await seedSignedInBrowser(page, settings.origin, buildCredentialsAuthBootstrapStorageSnapshot({
            serverUrl: home.baseUrl,
            serverIdentityId: identity,
            credentials: { token: auth.token },
            storageScope: `e2e-${run.runId}`,
        }));
        const accountId = readAccountIdFromToken(auth.token);
        if (!accountId) throw new Error('Fixture sign-in has no Account identity');
        const authorization = await test.step('reject a used consent and resume with the same sign-in',
            () => confirmReplayPreservesSignIn(page, accountId));

        // Seed a selected-only profile with three rules through the real Artifact HTTP transport, so the test controls
        // its exact rows. The grant comes from browser consent and the next rules revision from the mounted Settings
        // editor below, whose edits wait in its draft until Save.
        const profileId = randomUUID();
        const initial = ApprovalProfileArtifactV1Schema.parse({
            kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: 'Assistant test profile', unlistedDefault: 'off', actions: {
                [allowAction]: { enabled: true },
                [stillAllowedAction]: { enabled: true },
                [askAction]: { approvalRequiredSurfaces: ['mcp'] },
            } },
        });
        const created = await page.request.post(new URL('/v1/artifacts', home.baseUrl).href, {
            headers: { authorization, ...buildAccountStoredContentCompatibilityHttpHeadersV1(
                CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            ) },
            data: {
                id: profileId,
                header: encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(initial)),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(initial) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            },
        });
        expect(created.status()).toBe(200);

        const { client, close } = await connect(page, async () => {
            await expect(page.getByTestId('mcp-oauth-consent-encrypted-content').and(page.getByRole('switch'))).toHaveCount(0);
            await page.getByTestId('mcp-oauth-consent-limited').click();
            // Limited's Actions step offers the saved profiles the Home says can decide here (U5).
            await page.getByTestId('api-token-grant-actions').click();
            await page.getByTestId(`api-token-grant-actions-choice:profile:${profileId}`).click();
            await page.getByTestId('mcp-oauth-consent-step-done').click();
            const approve = page.getByTestId('mcp-oauth-consent-connect');
            await expect(approve).toBeEnabled();
            const decision = page.waitForRequest(request => {
                const url = new URL(request.url());
                return url.pathname === '/oauth/mcp/authorize' && request.method() === 'POST';
            });
            await approve.press('Enter');
            const body: unknown = (await decision).postDataJSON();
            for (const field of ['encrypted_content', 'encrypted_content_proof', 'token_id']) {
                expect(body).not.toHaveProperty(field);
            }
        });
        try {
            expect(await call(client, allowAction)).toMatchObject({ isError: false });
            expect(await call(client, omittedAction, true)).toMatchObject({
                isError: true, body: { errorCode: 'credential_scope_denied' },
            });
            expect(await call(client, askAction)).toMatchObject({
                isError: true, body: { errorCode: 'approval_required', details: { artifactId: expect.any(String), status: 'open' } },
            });
            await openProfileActionEditor(page, settings.origin, profileId, allowAction);
            const assistantControl = page.getByTestId(`settings-actions:action:${allowAction}:target:mcp`);
            await expect(assistantControl).toBeVisible({ timeout: 60_000 });
            const narrowed = page.waitForResponse(response => {
                const url = new URL(response.url());
                return isHomeUrl(url, home?.baseUrl) && url.pathname === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1
                    && response.request().method() === 'POST';
            });
            const off = assistantControl.getByTestId(`settings-actions:action:${allowAction}:target:mcp:mode:off`);
            if (await off.count()) await off.click();
            else await assistantControl.getByTestId(`settings-actions:action:${allowAction}:target:mcp:enabled`).click();
            // A profile edit waits in its draft; Save writes it and updates the keys that use it.
            await page.getByTestId('settings-actions:approval-profile-draft:save').click();
            expect((await narrowed).status()).toBe(200);
            expect(await call(client, allowAction)).toMatchObject({
                isError: true, body: { errorCode: 'credential_scope_denied' },
            });
            expect(await call(client, stillAllowedAction)).toMatchObject({
                isError: false, body: { v: 1, modelCount: expect.any(Number) },
            });
        } finally {
            await close();
        }
    });

    test('issues the Actions picked in the consent sheet unchanged, and the bearer runs, refuses and asks on the real Machine', async ({ page }, testInfo) => {
        if (!home || !ui) throw new Error('Missing Home or app fixture');
        const webapp = normalizeLoopbackBaseUrl(ui.baseUrl);
        const testDir = run.testDir('mcp-connect-assistant-limited');
        const stop: Array<() => Promise<void>> = [];
        try {
            const fixture = await createTestAuth(home.baseUrl, { allowPlain: true });
            if ('accountMachineKey' in fixture) throw new Error('Limited consent uses a plain fixture Account');
            const auth = await createTestAccountRecoveryAuth(home.baseUrl, fixture);
            const features = await page.request.get(new URL('/v1/features', home.baseUrl).href);
            const identity = FeaturesResponseSchema.parse(await features.json()).capabilities.serverIdentity.serverIdentityId;
            if (!identity) throw new Error('Missing fixture Home identity');

            const serverUrl = home.baseUrl;
            async function startAccountMachine(name: string) {
                const cliHome = join(testDir, name);
                const { machineId } = await seedCliAuthForTestAccount({
                    cliHome, serverUrl, auth: fixture, mode: 'tokenOnly',
                });
                const daemon = await startTestDaemon({
                    testDir: cliHome, happyHomeDir: cliHome, requireMachineControlReady: true,
                    env: { ...process.env, CI: '1', HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: serverUrl,
                        HAPPIER_WEBAPP_URL: webapp, HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_VARIANT: 'dev',
                        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' },
                });
                stop.unshift(() => daemon.stop());
                return machineId;
            }

            // Both are reachable Machines of this Account. Consent grants only the first.
            const machineId = await startAccountMachine('allowed-machine');
            const otherMachineId = await startAccountMachine('other-machine');

            await seedSignedInBrowser(page, webapp, buildCredentialsAuthBootstrapStorageSnapshot({
                serverUrl: home.baseUrl, serverIdentityId: identity, credentials: { token: auth.token }, storageScope: `e2e-${run.runId}`,
            }));
            const machineAction = 'machines.scheduled.list';
            const askOnMachine = 'machines.scheduled.watch';
            let posted: Record<string, unknown> | undefined;
            const { client, tokenId, close } = await connect(page, async () => {
                await page.getByTestId('mcp-oauth-consent-limited').click();
                await expect(page.getByTestId('mcp-oauth-consent-connect')).toBeDisabled();
                await test.step('pick two Actions, one asking first', async () => {
                    await page.getByTestId('api-token-grant-actions').click();
                    // Limited starts with an empty custom grant. Open that selection before adding Actions.
                    await page.getByTestId('api-token-grant-actions-choice:open').click();
                    const search = page.getByTestId('api-token-grant-actions-picker.search');
                    for (const id of [machineAction, askOnMachine]) {
                        await search.fill(id);
                        await page.getByTestId(`action-picker.action:${id}`).click();
                    }
                    await search.fill(askOnMachine);
                    await page.getByTestId(`action-picker.mode:${askOnMachine}:ask_first`).click();
                    await page.getByTestId('mcp-oauth-consent-step-done').click();
                });
                await test.step('keep the connection to this Machine', async () => {
                    await page.getByTestId('api-token-grant-targets').click();
                    await page.getByTestId('api-token-grant-targets-scope-only').click();
                    await page.getByTestId(`api-token-grant-machine:${machineId}`).click({ timeout: 60_000 });
                    await page.getByTestId('mcp-oauth-consent-step-done').click();
                });
                // Back leaves with a different scope chosen than the one kept, so a change leaking out of the step shows in what is sent.
                await test.step('Back takes back only the open step', async () => {
                    await page.getByTestId('api-token-grant-targets').click();
                    await page.getByTestId('api-token-grant-targets-scope-all').click();
                    await page.getByTestId('mcp-oauth-consent-step-back').click();
                    await expect(page.getByTestId('mcp-oauth-consent-step-done')).toHaveCount(0);
                });
                const decision = page.waitForRequest(request => new URL(request.url()).pathname === '/oauth/mcp/authorize' && request.method() === 'POST');
                await page.getByTestId('mcp-oauth-consent-connect').click();
                posted = (await decision).postDataJSON() as Record<string, unknown>;
            });
            stop.unshift(close);

            // What the sheet sent is exactly the picks, the Ask and the Machine; the Home issued it unchanged apart from `oauth`.
            expect(posted?.grant).toMatchObject({
                actions: { families: [], ids: [machineAction, askOnMachine] },
                actionPolicy: { [askOnMachine]: { approvalRequiredSurfaces: ['api', 'mcp'] } },
                targets: { sessions: [], machines: [machineId] },
            });
            const listed = await page.request.post(new URL(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, home.baseUrl).href, {
                headers: { authorization: `Bearer ${auth.token}` }, data: {} });
            const issued = ((await listed.json()) as { tokens: Array<{ tokenId: string; grant: Record<string, unknown> }> })
                .tokens.find(token => token.tokenId === tokenId);
            const { oauth: _oauth, ...issuedGrant } = issued?.grant ?? {};
            expect(issuedGrant).toEqual(posted?.grant);

            const onMachine = async (actionId: string, target: string) => {
                const result = await client.callTool({ name: ACTION_EXECUTE_TOOL_NAME,
                    arguments: { actionId, machineId: target, input: { serverId: identity, machineId: target, pageSize: 5 } } });
                const content = Array.isArray(result.content) ? result.content[0] : undefined;
                if (!content || content.type !== 'text') throw new Error('Expected the Home tool result');
                return { isError: result.isError ?? false, body: JSON.parse(content.text) as Record<string, unknown> };
            };
            await test.step('the same bearer runs the picked Action on the Machine', async () => {
                expect(await onMachine(machineAction, machineId)).toMatchObject({ isError: false });
            });
            await test.step('and refuses another Machine, an Action left out, and asks for the one set to Ask first', async () => {
                expect.soft(await onMachine(machineAction, otherMachineId)).toMatchObject({
                    isError: true, body: { errorCode: 'credential_scope_denied' },
                });
                expect.soft(await call(client, omittedAction)).toMatchObject({
                    isError: true, body: { errorCode: 'credential_scope_denied' },
                });
                expect.soft(await onMachine(askOnMachine, machineId)).toMatchObject({
                    isError: true, body: { errorCode: 'approval_required' },
                });
            });
        } finally {
            for (const close of stop) {
                try { await close(); } catch { await testInfo.attach('limited consent fixture cleanup failed', { body: 'A test-owned process did not stop.' }); }
            }
        }
    });

    test('the connected assistant reads encrypted content until the person withdraws consent in Manage', async ({ page }, testInfo) => {
        if (!ui) throw new Error('Missing app fixture');
        const webapp = normalizeLoopbackBaseUrl(ui.baseUrl);
        const testDir = run.testDir('mcp-connect-assistant-encrypted');
        const encryptedHome = await startHome(testDir, webapp, 'e2ee');
        const stop: Array<() => Promise<void>> = [() => encryptedHome.stop()];
        try {
            const features = await page.request.get(new URL('/v1/features', encryptedHome.baseUrl).href);
            expect(features.status()).toBe(200);
            const identity = FeaturesResponseSchema.parse(await features.json()).capabilities.serverIdentity.serverIdentityId;
            if (!identity) throw new Error('Missing encrypted fixture Home identity');

            const { auth } = await createPqEnrolledTestAccount(encryptedHome.baseUrl, identity);
            const terminal = await createTestTerminalAuth(encryptedHome.baseUrl, auth, 'ml-dsa-65');
            const daemonHome = join(testDir, 'daemon-home');
            const { machineId } = await seedCliAuthForTestAccount({
                cliHome: daemonHome, serverUrl: encryptedHome.baseUrl, auth: terminal, mode: 'dataKey',
                expectedHomeServerIdentityId: identity,
            });
            const artifactId = randomUUID();
            const canary = `encrypted-fixture-${randomUUID()}`;
            const cliAccessKey = buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' });
            if (!('encryption' in cliAccessKey)) throw new Error('Artifact fixture requires the encrypted Account key');
            await createEncryptedArtifactViaApi({
                baseUrl: encryptedHome.baseUrl, token: auth.token, homeId: identity, artifactId,
                headerJson: { title: 'Assistant fixture' }, bodyJson: { body: canary },
                cliAccessKey,
            });

            const daemon = await startTestDaemon({
                testDir, happyHomeDir: daemonHome, requireMachineControlReady: true,
                env: {
                    ...process.env,
                    CI: '1',
                    HAPPIER_HOME_DIR: daemonHome,
                    HAPPIER_SERVER_URL: encryptedHome.baseUrl,
                    HAPPIER_WEBAPP_URL: webapp,
                    HAPPIER_DISABLE_CAFFEINATE: '1',
                    HAPPIER_VARIANT: 'dev',
                    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
                },
            });
            stop.unshift(() => daemon.stop());

            await seedSignedInBrowser(page, webapp, buildAuthBootstrapStorageSnapshot({
                serverUrl: encryptedHome.baseUrl, serverIdentityId: identity, auth, mode: 'dataKey',
                storageScope: `e2e-${run.runId}`,
            }));
            const { client, tokenId, close } = await connect(page, async () => {
                await page.getByTestId('mcp-oauth-consent-full').click();
                const encrypted = page.getByTestId('mcp-oauth-consent-encrypted-content').and(page.getByRole('switch'));
                await expect(encrypted).not.toBeChecked();
                await encrypted.click();
                await expect(encrypted).toBeChecked();
                await page.getByTestId('mcp-oauth-consent-connect').click();
            }, encryptedHome);
            stop.unshift(close);

            const readEncrypted = async () => {
                const result = await client.callTool({
                    name: ACTION_EXECUTE_TOOL_NAME,
                    arguments: { actionId: 'artifact.get', machineId, input: { artifactId } },
                });
                const content = Array.isArray(result.content) ? result.content[0] : undefined;
                if (!content || content.type !== 'text') throw new Error('Expected the Home tool result');
                return { isError: result.isError ?? false, text: content.text };
            };
            await test.step('lend encrypted content through the daemon', async () => {
                const granted = await readEncrypted();
                expect(granted.isError).toBe(false);
                expect(granted.text).toContain(canary);
            });

            await test.step('withdraw consent in Manage and refuse the next call', async () => {
                const detail = new URL(`/settings/account/api-tokens/${encodeURIComponent(tokenId)}`, webapp);
                detail.searchParams.set('serverId', identity);
                const diagnostics = collectBrowserDiagnostics({ page, metadataOnly: true });
                let listStatus: number | undefined;
                let listedRow: Promise<string> | undefined;
                const observeList = (response: PlaywrightResponse) => {
                    const url = new URL(response.url());
                    if (isHomeUrl(url, encryptedHome.baseUrl) && url.pathname === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) {
                        listStatus = response.status();
                        // Metadata only: which label branch the app's opener will take for this connection.
                        listedRow = response.json().then((body: { tokens?: Array<Record<string, any>> }) => {
                            const row = body.tokens?.find(token => token.tokenId === tokenId);
                            if (!row) return `connection absent from ${body.tokens?.length ?? 0} rows`;
                            const label = row.label as Record<string, any> | undefined;
                            return `connection listed; label ${label?.content?.t ?? 'none'}; recipient envelope ${label?.recipientEnvelope ? 'present' : 'absent'}`;
                        }, () => 'list body unreadable');
                    }
                };
                const encrypted = page.getByTestId('settings-api-token-detail-encrypted-content').and(page.getByRole('switch'));
                page.on('response', observeList);
                try {
                    await gotoCommittedWithRetries(page, detail.href);
                    await expect(page.getByTestId('settings-api-token-detail')).toBeVisible({ timeout: 60_000 });
                    await expect(encrypted).toBeChecked({ timeout: 60_000 });
                } catch (error) {
                    const path = new URL(page.url()).pathname.replace(tokenId, '[connection]');
                    const missing = await page.getByTestId('settings-api-token-detail-missing').count();
                    const loading = await page.getByTestId('settings-api-token-detail-loading').count();
                    throw appendBrowserDiagnostics(error, `Manage at ${path}; list HTTP ${listStatus ?? 'no reply'}; `
                        + `${listedRow ? await listedRow : 'no list body'}; `
                        + `record missing: ${missing > 0}; loading: ${loading > 0}\n${diagnostics()}`);
                } finally {
                    page.off('response', observeList);
                }
                const withdrew = page.waitForResponse(response => {
                    const url = new URL(response.url());
                    return isHomeUrl(url, encryptedHome.baseUrl) && url.pathname === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1
                        && response.request().method() === 'POST';
                });
                await encrypted.click();
                expect((await withdrew).status()).toBe(200);
                await expect(encrypted).not.toBeChecked();

                const after = await readEncrypted();
                expect(after.isError).toBe(true);
                expect(JSON.parse(after.text)).toMatchObject({ errorCode: 'e2ee_machine_required' });
                expect(after.text).not.toContain(canary);
            });
        } finally {
            for (const close of stop) {
                try {
                    await close();
                } catch {
                    await testInfo.attach('encrypted consent fixture cleanup failed', { body: 'A test-owned process did not stop.' });
                }
            }
        }
    });

});
