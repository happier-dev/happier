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
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
    AccountErasureResponseV1Schema,
} from '@happier-dev/protocol/auth/accountErasure';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import {
    ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
    AccountApiTokenChildCreateRequestV1Schema,
    AccountApiTokensCreateActionOutputV1Schema,
    AccountApiTokensListActionOutputV1Schema,
    accountApiTokenLabelBindingV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import {
    createMcp2026HttpRequestHeadersV1,
    createMcp2026RequestMetadataV1,
} from '@happier-dev/protocol/mcp/protocol2026V1';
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
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth, type TestSigningAuth } from '../../src/testkit/auth';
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
    let home: { baseUrl: string; stop?: () => Promise<void> } | undefined;
    let ui: { baseUrl: string; stop?: () => Promise<void> } | undefined;
    const sharedHome = process.env.HAPPIER_CONNECT_QA_HOME_URL;
    const sharedApp = process.env.HAPPIER_CONNECT_QA_APP_URL;
    const sharedIdentity = process.env.HAPPIER_CONNECT_QA_HOME_ID;
    const sharedSource = process.env.HAPPIER_CONNECT_QA_SOURCE_SHA;
    if ([sharedHome, sharedApp, sharedIdentity, sharedSource].some(Boolean)
        && !(sharedHome && sharedApp && sharedIdentity && sharedSource)) {
        throw new Error('Shared Connect QA requires both endpoints, the Home identity and the loaded SHA');
    }
    const run = createRunDirs({ runLabel: 'ui-e2e' });
    let disposableAccountToken: string | undefined;

    function ownAccount(baseUrl: string, token: string) {
        if (baseUrl === sharedHome) disposableAccountToken = token;
    }

    test.afterEach(async ({}, testInfo) => {
        const token = disposableAccountToken;
        disposableAccountToken = undefined;
        if (!sharedHome || !token) return;
        let failure = 'Home request failed';
        try {
            const erased = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, sharedHome), {
                method: 'POST', headers: { authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
            });
            const result = erased.ok ? AccountErasureResponseV1Schema.safeParse(await erased.json()) : undefined;
            if (result?.success && result.data.status === 'deleted') return;
            failure = `HTTP ${erased.status}`;
        } catch {
            // Report cleanup separately without exposing the credential.
        }
        const message = `Disposable Account erasure failed (${failure})`;
        if (testInfo.status === 'passed') throw new Error(message);
        await testInfo.attach('Account erasure', { body: message });
    });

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
        callbackPort = await reserveAvailablePort();
        if (sharedHome && sharedApp) {
            const features = await fetch(new URL('/v1/features', sharedHome));
            expect(features.status).toBe(200);
            const response = FeaturesResponseSchema.parse(await features.json());
            expect(response.capabilities.serverIdentity.serverIdentityId, 'Connect bed Home identity').toBe(sharedIdentity);
            expect(response.capabilities.encryption?.defaultAccountMode, 'Connect bed has a Plain default').toBe('plain');
            home = { baseUrl: sharedHome };
            ui = { baseUrl: sharedApp };
            testInfo.annotations.push({ type: 'runtime', description: `${sharedSource} Home ${sharedHome} App ${sharedApp}` });
            return;
        }
        const testDir = run.testDir('mcp-connect-assistant');
        const uiPort = await reserveAvailablePort();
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
        const startedUi = await startUiWeb({
            testDir, port: uiPort,
            env: {
                ...process.env,
                EXPO_PUBLIC_HAPPIER_SERVER_URL: home.baseUrl,
                EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
            },
        });
        ui = startedUi;
        testInfo.annotations.push({ type: 'runtime', description: `Home source (PGlite) at ${home.baseUrl}; web ${startedUi.mode} at ${ui.baseUrl}` });
    });

    test.afterAll(async () => {
        const results = await Promise.allSettled([ui?.stop?.(), home?.stop?.()]);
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

    async function signIntoFixtureAccount(page: Page, homeBaseUrl: string, auth: TestSigningAuth) {
        const accountId = readAccountIdFromToken(auth.token);
        if (!accountId) throw new Error('Fixture sign-in has no Account identity');
        const welcome = page.getByTestId('welcome-decision-panel');
        await expect(welcome).toBeVisible({ timeout: 60_000 });
        await expect(welcome.getByTestId('welcome-auth-loading')).toBeHidden({ timeout: 60_000 });
        await page.getByTestId('welcome-scan-existing-home').click();
        const input = page.getByTestId('restore-manual-secret-input');
        const recoveryWay = page.getByTestId('restore-open-manual');
        await expect(input.or(recoveryWay).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
        if (await recoveryWay.isVisible()) await recoveryWay.click();
        let signedIn: PlaywrightResponse;
        try {
            await input.fill(formatRecoveryKey(auth.accountSigningSeed));
            [signedIn] = await Promise.all([
                page.waitForResponse(response => {
                    const url = new URL(response.url());
                    return isHomeUrl(url, homeBaseUrl) && url.pathname === '/v1/auth'
                        && response.request().method() === 'POST' && response.ok();
                }, { timeout: 60_000 }),
                page.getByTestId('restore-manual-submit').click(),
            ]);
        } catch {
            // A locator failure can contain the recovery key.
            throw new Error('The recovery key did not sign in to the disposable Account');
        }
        const { token } = await signedIn.json() as { token: string };
        expect(readAccountIdFromToken(token)).toBe(accountId);
    }

    async function openConsent(page: Page, authorize: URL, signIn?: () => Promise<void>) {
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
            await signIn?.();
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

    async function assistantClientId(baseUrl: string, callback: string) {
        if (baseUrl !== sharedHome) return clientId;
        const posted = await fetch(new URL('/oauth/mcp/register', baseUrl), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_name: 'Consent fixture assistant', redirect_uris: [callback] }),
        });
        expect(posted.status).toBe(201);
        const { client_id: registered } = await posted.json() as { client_id: string };
        expect(Boolean(registered)).toBe(true);
        return registered;
    }

    async function connect(
        page: Page,
        chooseAccess: () => Promise<void>,
        target: Readonly<{ baseUrl: string }> | undefined = home,
        signIn?: () => Promise<void>,
    ) {
        if (!target) throw new Error('Missing Home fixture');
        const callback = `http://127.0.0.1:${callbackPort}/mcp/callback`;
        const oauthClientId = await assistantClientId(target.baseUrl, callback);
        const resource = `${target.baseUrl}/mcp`;
        const verifier = randomBytes(32).toString('base64url');
        const state = randomBytes(24).toString('base64url');
        const authorize = new URL('/oauth/mcp/authorize', target.baseUrl);
        authorize.search = new URLSearchParams({
            response_type: 'code', client_id: oauthClientId, redirect_uri: callback, state,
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
            await openConsent(page, authorize, signIn);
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
                grant_type: 'authorization_code', client_id: oauthClientId, redirect_uri: callback,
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
                bearer,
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

    async function openProfileRules(page: Page, webapp: string, profileId: string, actionId: string) {
        await gotoDomContentLoadedWithRetries(page, new URL('/settings/actions', webapp).href);
        const profile = page.getByTestId(`settings-actions:approval-profile:${profileId}`);
        // Settings hydrates the selected Home's profile catalog after the app document loads.
        await expect(profile).toBeVisible({ timeout: 60_000 });
        await profile.click();
        await expect(page.getByTestId(`settings-actions:action:${actionId}:mode:off`)).toBeVisible({ timeout: 60_000 });
    }

    async function confirmReplayPreservesSignIn(page: Page, expectedAccountId: string): Promise<string> {
        if (!home || !ui) throw new Error('Missing Home or app fixture');
        const homeOrigin = home.baseUrl;
        const callback = `http://127.0.0.1:${callbackPort}/mcp/callback`;
        const authorize = new URL('/oauth/mcp/authorize', homeOrigin);
        authorize.search = new URLSearchParams({
            response_type: 'code',
            client_id: await assistantClientId(homeOrigin, callback),
            redirect_uri: callback,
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
        ownAccount(home.baseUrl, fixture.token);
        if ('accountMachineKey' in fixture) throw new Error('Connect requires a plain fixture Account');
        const auth = await createTestAccountRecoveryAuth(home.baseUrl, fixture);
        ownAccount(home.baseUrl, auth.token);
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
        const header = buildApprovalProfileArtifactHeaderV1(initial);
        const created = await page.request.post(new URL('/v1/artifacts', home.baseUrl).href, {
            headers: { authorization, ...buildAccountStoredContentCompatibilityHttpHeadersV1(
                CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            ) },
            data: {
                id: profileId,
                kind: deriveArtifactStoredKindV1(header),
                header: encodePlainArtifactStoredContent(header),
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
            await openProfileRules(page, settings.origin, profileId, allowAction);
            const narrowed = page.waitForResponse(response => {
                const url = new URL(response.url());
                return isHomeUrl(url, home?.baseUrl) && url.pathname === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1
                    && response.request().method() === 'POST';
            });
            await page.getByTestId(`settings-actions:action:${allowAction}:mode:off`).click();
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
            ownAccount(home.baseUrl, fixture.token);
            const serverUrl = home.baseUrl;
            const features = await page.request.get(new URL('/v1/features', serverUrl).href);
            expect(features.ok()).toBe(true);
            const identity = FeaturesResponseSchema.parse(await features.json()).capabilities.serverIdentity.serverIdentityId;
            if (!identity) throw new Error('Missing fixture Home identity');

            const enrolled = 'accountMachineKey' in fixture
                ? await createPqEnrolledTestAccount(serverUrl, identity, fixture)
                : null;
            const auth = enrolled?.auth ?? await createTestAccountRecoveryAuth(serverUrl, fixture);
            ownAccount(serverUrl, auth.token);
            const startAccountMachine = async (name: string) => {
                const cliHome = join(testDir, name);
                const terminal = enrolled
                    ? { auth: await createTestTerminalAuth(serverUrl, enrolled.auth, 'ml-dsa-65'), mode: 'dataKey' as const }
                    : { auth: await createTestTerminalAuth(serverUrl, auth), mode: 'tokenOnly' as const };
                const { machineId } = await seedCliAuthForTestAccount({
                    ...terminal, cliHome, serverUrl, expectedHomeServerIdentityId: identity,
                });
                const daemon = await startTestDaemon({
                    testDir: cliHome, happyHomeDir: cliHome, requireMachineControlReady: true,
                    env: { ...process.env, CI: '1', HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: serverUrl,
                        HAPPIER_WEBAPP_URL: webapp, HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_VARIANT: 'dev',
                        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' },
                });
                stop.unshift(() => daemon.stop());
                return machineId;
            };

            // Both are reachable Machines of this Account. Consent grants only the first.
            const machineId = await startAccountMachine('allowed-machine');
            const otherMachineId = await startAccountMachine('other-machine');

            expect(otherMachineId).not.toBe(machineId);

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
                    await expect(page.getByTestId('mcp-oauth-consent-connect')).toBeEnabled();
                });
                const decision = page.waitForRequest(request => new URL(request.url()).pathname === '/oauth/mcp/authorize' && request.method() === 'POST');
                await page.getByTestId('mcp-oauth-consent-connect').click();
                posted = (await decision).postDataJSON() as Record<string, unknown>;
            }, home, () => signIntoFixtureAccount(page, serverUrl, auth));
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
                    isError: true, body: { errorCode: 'approval_required', details: { artifactId: expect.any(String), status: 'open' } },
                });
            });
        } finally {
            for (const close of stop) {
                try { await close(); } catch { await testInfo.attach('limited consent fixture cleanup failed', { body: 'A test-owned process did not stop.' }); }
            }
        }
    });

    async function expectHomeStatus(
        path: string, status: number, expected: number, readJson: () => Promise<unknown>,
    ) {
        if (status === expected) return;
        const body = await readJson().catch(() => undefined);
        const error: unknown = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
        const rpcCode = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        const knownHttpCodes = ['invalid_request', 'invalid_token', 'credential_scope_denied',
            'credential_grant_updating', 'approval_profile_changed', 'approval_profile_unavailable'];
        const code = typeof rpcCode === 'number' ? rpcCode
            : typeof error === 'string' && knownHttpCodes.includes(error) ? error : 'unavailable';
        expect(status, `Home POST ${path} returned ${status}, typed error ${code}`).toBe(expected);
    }

    test('signs in from an assistant request and retries only the interrupted connection after reopening', async ({ page }) => {
        if (!home || !ui) throw new Error('Missing Home or app fixture');
        const homeBaseUrl = home.baseUrl;
        const webapp = normalizeLoopbackBaseUrl(ui.baseUrl);
        const fixture = await createTestAuth(homeBaseUrl, { allowPlain: true });
        ownAccount(homeBaseUrl, fixture.token);
        if ('accountMachineKey' in fixture) throw new Error('This journey requires a plain fixture Account');
        const auth = await createTestAccountRecoveryAuth(homeBaseUrl, fixture);
        ownAccount(homeBaseUrl, auth.token);
        const features = await page.request.get(new URL('/v1/features', homeBaseUrl).href);
        const identity = FeaturesResponseSchema.parse(await features.json()).capabilities.serverIdentity.serverIdentityId;
        if (!identity) throw new Error('Missing fixture Home identity');

        // Same reason as above: the add menu only creates inheriting profiles. Every later revision comes from the editor.
        const profileId = randomUUID();
        const initial = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: 'Two assistants', unlistedDefault: 'off', actions: {
                [allowAction]: { enabled: true }, [stillAllowedAction]: { enabled: true } } } });
        const header = buildApprovalProfileArtifactHeaderV1(initial);
        const created = await page.request.post(new URL('/v1/artifacts', homeBaseUrl).href, {
            headers: { authorization: `Bearer ${auth.token}`, ...buildAccountStoredContentCompatibilityHttpHeadersV1(
                CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
            data: { id: profileId, kind: deriveArtifactStoredKindV1(header),
                header: encodePlainArtifactStoredContent(header),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(initial) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER },
        });
        await expectHomeStatus('/v1/artifacts', created.status(), 200, () => created.json());
        const signIn = () => test.step('sign in from the signed-out assistant request', async () => {
            await expect(page.getByTestId('mcp-oauth-consent-full')).toHaveCount(0);
            await signIntoFixtureAccount(page, homeBaseUrl, auth);
        });

        let consentDecisions = 0;
        const observeConsent = (request: PlaywrightRequest) => {
            const url = new URL(request.url());
            if (isHomeUrl(url, homeBaseUrl) && url.pathname === '/oauth/mcp/authorize' && request.method() === 'POST') {
                consentDecisions += 1;
            }
        };
        page.on('request', observeConsent);

        const chooseProfile = async () => {
            await page.getByTestId('mcp-oauth-consent-limited').click();
            await page.getByTestId('api-token-grant-actions').click();
            await page.getByTestId(`api-token-grant-actions-choice:profile:${profileId}`).click();
            await page.getByTestId('mcp-oauth-consent-step-done').click();
            await page.getByTestId('mcp-oauth-consent-connect').click();
        };
        const connections: Awaited<ReturnType<typeof connect>>[] = [];
        try {
            connections.push(await connect(page, chooseProfile, home, signIn));
            connections.push(await connect(page, chooseProfile));
            expect(consentDecisions).toBe(2);
            const byId = (tokenId: string) => {
                const connection = connections.find(candidate => candidate.tokenId === tokenId);
                if (!connection) throw new Error('The app updated a key this journey did not create');
                return connection;
            };
            const outcome = async (tokenId: string, actionId: string) => {
                const { isError, body } = await call(byId(tokenId).client, actionId);
                return isError ? body.errorCode : 'ok';
            };
            const asPerson = async (path: string, data: object) => {
                const response = await page.request.post(new URL(path, homeBaseUrl).href, { headers: { authorization: `Bearer ${auth.token}` }, data });
                await expectHomeStatus(path, response.status(), 200, () => response.json());
                return await response.json();
            };
            const parent = connections[0]!;
            const { grant } = AccountApiTokensListActionOutputV1Schema.parse(
                await asPerson(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, { tokenId: parent.tokenId })).tokens[0]!;
            if (!grant.oauth) throw new Error('A connected assistant has no OAuth binding');
            const childId = randomUUID();
            const childPath = ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1;
            const issued = await fetch(new URL(childPath, homeBaseUrl), {
                method: 'POST',
                headers: { authorization: `Bearer ${parent.bearer}`, 'content-type': 'application/json' },
                body: JSON.stringify(AccountApiTokenChildCreateRequestV1Schema.parse({
                    tokenId: childId, expiresAt: new Date(Date.now() + 600_000).toISOString(),
                    label: sealPrivateLabelV1({ mode: 'plain', binding: accountApiTokenLabelBindingV1(childId), value: 'Fixture child' }),
                    grant,
                })),
            });
            await expectHomeStatus(childPath, issued.status, 200, () => issued.json());
            const child = AccountApiTokensCreateActionOutputV1Schema.parse(await issued.json());
            expect(child.apiToken).toMatchObject({ tokenId: childId, parentTokenId: parent.tokenId, embedConfig: null });
            /** A valid request reaches the tool with the child key. After withdrawal Home refuses the same key. */
            const expectChildStatus = async (expected: 200 | 401) => {
                const path = '/mcp';
                const method = 'tools/call';
                const headers = createMcp2026HttpRequestHeadersV1(method, { authorization: `Bearer ${child.token}` });
                headers.set('mcp-name', ACTION_EXECUTE_TOOL_NAME);
                const response = await fetch(new URL(path, homeBaseUrl), {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {
                        name: ACTION_EXECUTE_TOOL_NAME,
                        arguments: { actionId: stillAllowedAction, input: {} },
                        _meta: createMcp2026RequestMetadataV1({ name: 'connect-test', version: '1' }, {}),
                    } }),
                });
                try {
                    await expectHomeStatus(path, response.status, expected, () => response.json());
                    if (expected === 200) {
                        const reply: unknown = await response.json();
                        expect(reply).toMatchObject({ result: { content: expect.any(Array) } });
                        expect(reply).not.toMatchObject({ result: { isError: true } });
                    }
                } finally {
                    if (!response.bodyUsed) await response.body?.cancel();
                }
            };
            await expectChildStatus(200);
            for (const { tokenId } of connections) expect(await outcome(tokenId, allowAction)).toBe('ok');

            const openEditor = () => openProfileRules(page, webapp, profileId, allowAction);
            const setAllowed = async (allowed: boolean) => {
                await page.getByTestId(`settings-actions:action:${allowAction}:mode:${allowed ? 'allowed' : 'off'}`).click();
                await page.getByTestId('settings-actions:approval-profile-draft:save').click();
            };
            const isUpdate = (url: URL) => isHomeUrl(url, homeBaseUrl) && url.pathname === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1;
            const updates: string[] = [];
            page.on('request', request => {
                if (isUpdate(new URL(request.url())) && request.method() === 'POST') updates.push((request.postDataJSON() as { tokenId: string }).tokenId);
            });
            /** Let the save's first key update through and decide what happens to its second, after the profile was saved. */
            const interceptSecondUpdate = async (second: (send: () => Promise<void>, drop: () => Promise<void>) => Promise<void>) => {
                let seen = 0;
                await page.route(isUpdate, async route => {
                    if (route.request().method() !== 'POST') return route.continue();
                    seen += 1;
                    if (seen !== 2) return route.continue();
                    await second(() => route.continue(), () => route.abort('connectionfailed'));
                });
            };

            await test.step('narrow the profile while the second update is held', async () => {
                await openEditor();
                let release!: () => void;
                const released = new Promise<void>(resolve => { release = resolve; });
                await interceptSecondUpdate(async send => { await released; await send(); });
                try {
                    await setAllowed(false);
                    await expect.poll(() => updates.length, { timeout: 60_000 }).toBe(2);
                    const [reached, waiting] = updates as [string, string];
                    await expect.poll(() => outcome(reached, stillAllowedAction)).toBe('ok');
                    expect(await outcome(reached, allowAction)).toBe('credential_scope_denied');
                    // The authenticated connection returns a typed refusal while its update is held.
                    expect(await outcome(waiting, stillAllowedAction)).toBe('credential_grant_updating');
                    await expectChildStatus(401);
                    release();
                    await expect.poll(() => outcome(waiting, stillAllowedAction), { timeout: 60_000 }).toBe('ok');
                    expect(await outcome(waiting, allowAction)).toBe('credential_scope_denied');
                } finally {
                    release();
                    await page.unroute(isUpdate);
                }
            });

            await test.step('explicitly confirm widening on both keys before the interrupted narrowing', async () => {
                updates.length = 0;
                await openEditor();
                await setAllowed(true);
                const confirm = page.getByTestId('web-modal-confirm');
                await expect(confirm).toBeVisible();
                expect(updates).toEqual([]);
                await confirm.click();
                await expect.poll(() => new Set(updates).size, { timeout: 60_000 }).toBe(connections.length);
                expect(new Set(updates)).toEqual(new Set(connections.map(({ tokenId }) => tokenId)));
                for (const { tokenId } of connections) {
                    await expect.poll(() => outcome(tokenId, allowAction), { timeout: 60_000 }).toBe('ok');
                }
            });

            const left = await test.step('narrow the profile while the second update fails', async () => {
                updates.length = 0;
                await openEditor();
                await interceptSecondUpdate(async (_send, drop) => { await drop(); });
                await setAllowed(false);
                await expect.poll(() => updates.length, { timeout: 60_000 }).toBe(2);
                const [reached, lagging] = updates as [string, string];
                await expect.poll(() => outcome(reached, stillAllowedAction)).toBe('ok');
                expect(await outcome(reached, allowAction)).toBe('credential_scope_denied');
                expect(await outcome(lagging, stillAllowedAction)).toBe('credential_grant_updating');
                await page.unroute(isUpdate);
                return { reached, lagging };
            });

            await test.step('reopen the app and press Retry on the key left behind', async () => {
                const storedGrant = async (tokenId: string) => AccountApiTokensListActionOutputV1Schema.parse(
                    await asPerson(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, { tokenId })).tokens[0]!.grant;
                const reachedBefore = await storedGrant(left.reached);
                updates.length = 0;
                // A fresh load: whatever the save remembered in memory is gone, so only the Home's stored state can show it.
                const manage = new URL(`/settings/account/api-tokens/${encodeURIComponent(left.lagging)}`, webapp);
                manage.searchParams.set('serverId', identity);
                await gotoCommittedWithRetries(page, manage.href);
                const retry = page.getByTestId('settings-api-token-profile.retry');
                await expect(retry).toBeVisible({ timeout: 60_000 });
                // Reopening repairs nothing by itself, and costs no update.
                expect(await outcome(left.lagging, stillAllowedAction)).toBe('credential_grant_updating');
                expect(updates).toEqual([]);

                const [retried] = await Promise.all([
                    page.waitForResponse(response => {
                        const request = response.request();
                        return isUpdate(new URL(response.url())) && request.method() === 'POST'
                            && (request.postDataJSON() as { tokenId: string }).tokenId === left.lagging;
                    }, { timeout: 60_000 }),
                    retry.click(),
                ]);
                await expectHomeStatus(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, retried.status(), 200, () => retried.json());
                await expect(retry).toBeHidden();
                expect(updates).toEqual([left.lagging]);
                // The same bearer, on the same open client, now follows the saved rules.
                expect(await outcome(left.lagging, stillAllowedAction)).toBe('ok');
                expect(await outcome(left.lagging, allowAction)).toBe('credential_scope_denied');
                expect((await storedGrant(left.lagging)).approvalProfile).toEqual(reachedBefore.approvalProfile);
                expect(await storedGrant(left.reached)).toEqual(reachedBefore);
                expect(await outcome(left.reached, allowAction)).toBe('credential_scope_denied');
            });
            expect(consentDecisions, 'Retry kept the original connections without a new approval').toBe(2);
        } finally {
            page.off('request', observeConsent);
            for (const connection of connections) await connection.close();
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
