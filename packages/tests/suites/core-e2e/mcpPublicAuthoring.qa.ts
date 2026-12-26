/** Start the source App on the runner. To use an existing App, pass
 * --bed-url and its verified --loaded-sha together.
 */
import { execFileSync } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, expect, type Page } from '@playwright/test';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';

import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { connectRemoteMcpClient, createRemoteMcpOutputRedaction } from '../../../../apps/cli/src/mcp/bridges/connectRemoteMcpClient';
import { consumeDeferredCliApprovalResult } from '../../../../apps/cli/src/session/actions/approvals/deferredResult';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { parseToolJson } from '../../src/testkit/externalMcp';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';
import { startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { createRunDirs } from '../../src/testkit/runDir';
import { startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { approveTerminalConnect } from '../../src/testkit/uiE2e/approveTerminalConnect';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { gotoCommittedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';

const { values } = parseArgs({ options: {
    'bed-url': { type: 'string' }, 'loaded-sha': { type: 'string' }, 'browser-cdp': { type: 'string' },
} });
assert.equal(Boolean(values['bed-url']), Boolean(values['loaded-sha']), 'Supply both the existing App origin and its observed revision');
const providedApp = values['bed-url'] ? appOrigin(values['bed-url']) : undefined;
if (providedApp) assert.match(values['loaded-sha'] ?? '', /^[a-f0-9]{40}$/u, 'Expected the observed full App revision');
const expectedSourceRevision = providedApp ? undefined : readCheckoutRevision(repoRootDir());

function appOrigin(address: string): URL {
    const url = new URL(address);
    const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    assert.ok(url.href === url.origin + '/' && (url.protocol === 'https:' || url.protocol === 'http:' && isLoopback), 'Expected an App origin');
    return url;
}

function readCheckoutRevision(directory: string): string {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' }).trim();
}

async function verifySourceApp(app: StartedUiWeb): Promise<void> {
    const pid = app.proc?.child.pid;
    assert.ok(pid, 'Expected a live source App process');
    const cwd = await realpath('/proc/' + pid + '/cwd');
    assert.equal(cwd, await realpath(join(repoRootDir(), 'apps', 'ui')), 'App must run in this exact checkout');
    assert.equal(readCheckoutRevision(cwd), expectedSourceRevision, 'App checkout revision changed');
}

const pluginId = 'examples.public-sdk-review-assistant';
const actionId = `${pluginId}/actions/review-summary`;
const clientId = 'https://connect-authoring-fixture.example.test/client.json';
const callback = 'http://127.0.0.1:9/mcp/callback';
const run = createRunDirs({ runLabel: 'authoring-a4' });
const testDir = run.testDir('public-authoring');
const pluginRoot = join(repoRootDir(), 'packages/plugin-sdk/examples/public-authoring');
const launchOptions = { preferSourceEntrypoint: true, skipSharedDepsBuild: true };

async function buildAuthoringPlugin() {
    console.info('[authoring-a4] public build started');
    const built = await runCliJson({
        testDir, label: 'author-build', args: ['plugins', 'dev', 'build', pluginRoot, '--json'],
        cliHomeDir: join(testDir, 'author-home'), serverUrl: 'http://127.0.0.1:9', webappUrl: 'http://127.0.0.1:9',
        env: withWorkspaceSourceRuntime(process.env), launchOptions, timeoutMs: null, acceptedExitCodes: [1],
    });
    assert.partialDeepStrictEqual(built, { ok: true, kind: 'plugins_dev_build' });
    console.info('[authoring-a4] public build passed');
}

async function connectAssistant(
    fixture: ProjectDaemonFixture,
    account: Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>,
    consentToEncryptedContent: boolean,
) {
    const baseUrl = fixture.server.baseUrl;
    const accountToken = account.auth.token;
    const resource = new URL('/mcp', baseUrl);
    const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } };
    let contentConsent: { encrypted_content?: 'via_home'; encrypted_content_proof: string; token_id: string } | undefined;
    if (resolveCliAccountScopedCryptoMaterial(account.credentials)?.contentRoot) {
        const accountId = readAccountIdFromToken(accountToken);
        const accountContentRoot = resolveCliAccountScopedCryptoMaterial(account.credentials)?.contentRoot;
        assert.ok(accountId && accountContentRoot, 'Disposable Connect Account has encrypted content material');
        const tokenId = randomUUID();
        contentConsent = {
            ...(consentToEncryptedContent ? { encrypted_content: 'via_home' } : {}),
            encrypted_content_proof: createRemoteAssistantConsentProofV2({
                accountContentRoot, serverIdentityId: fixture.serverId, accountId, tokenId,
                grant: { ...grant, oauth: { resource: resource.href, scope: 'mcp:tools',
                    ...(consentToEncryptedContent ? { encryptedContent: 'via_home' } : {}) } },
            }),
            token_id: tokenId,
        };
    }
    const verifier = randomBytes(32).toString('base64url');
    const approved = await fetch(new URL('/oauth/mcp/authorize', baseUrl), {
        method: 'POST',
        headers: { authorization: `Bearer ${accountToken}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ response_type: 'code', client_id: clientId, redirect_uri: callback,
            resource: resource.href, scope: 'mcp:tools', code_challenge_method: 'S256',
            code_challenge: createHash('sha256').update(verifier).digest('base64url'), decision: 'approve',
            ...contentConsent,
            grant }),
    });
    assert.equal(approved.status, 200, 'Home OAuth authorization status');
    const { code } = await approved.json() as { code: string };
    const exchanged = await fetch(new URL('/oauth/mcp/token', baseUrl), {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback,
            code, code_verifier: verifier, resource: resource.href }),
    });
    assert.equal(exchanged.status, 200, 'Home OAuth exchange status');
    const { access_token: bearer } = await exchanged.json() as { access_token: string };
    const config = { transport: 'http' as const, url: resource.href,
        headers: { authorization: `Bearer ${bearer}` }, redactionValues: [bearer] };
    const redaction = createRemoteMcpOutputRedaction(config);
    try {
        const client = await connectRemoteMcpClient(config, redaction);
        return { async call(machineId: string, input: { transcript: string }) {
            const reply = await client.callTool({ name: ACTION_EXECUTE_TOOL_NAME,
                arguments: { actionId, machineId, input } });
            const payload = parseToolJson<unknown>(reply);
            if (!reply.isError) return { ok: true as const, result: payload };
            const errorCode = readActionErrorCodeV1(payload);
            assert.ok(errorCode, 'Home MCP returned a typed tool refusal');
            return { ok: false as const, errorCode };
        }, async close() {
            try { await client.close(); } finally { redaction.close(); }
        } };
    } catch (error) {
        redaction.close();
        throw error;
    }
}

type ProjectDaemonFixture = Awaited<ReturnType<typeof startProjectDaemonFixture>>;
let home: ProjectDaemonFixture | undefined;
let sourceApp: StartedUiWeb | undefined;

async function resolveApp(homeUrl: string): Promise<URL> {
    if (providedApp) {
        console.info('[authoring-a4] App', values['loaded-sha'], 'at', providedApp.origin);
        return providedApp;
    }
    console.info('[authoring-a4] starting source App');
    sourceApp = await startUiWeb({
        testDir,
        env: {
            ...process.env,
            EXPO_PUBLIC_HAPPY_SERVER_URL: homeUrl,
            EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: run.runId,
            HAPPIER_E2E_UI_WEB_MODE: 'metro',
        },
    });
    await verifySourceApp(sourceApp);
    const app = appOrigin(sourceApp.baseUrl);
    console.info('[authoring-a4] source App', expectedSourceRevision, 'at', app.origin);
    return app;
}

async function signInBrowser(page: Page, app: URL, homeUrl: string, recoverySecret: Uint8Array) {
    const welcome = new URL('/', app);
    welcome.searchParams.set('server', homeUrl);
    welcome.searchParams.set('happier_hmr', '0');
    await gotoCommittedWithRetries(page, welcome.href);
    await page.getByTestId('welcome-scan-existing-home').click();
    const secret = page.getByTestId('restore-manual-secret-input');
    const manual = page.getByTestId('restore-open-manual');
    await expect(secret.or(manual).filter({ visible: true }).first()).toBeVisible();
    if (await manual.isVisible()) await manual.click();
    try {
        await secret.fill(formatRecoveryKey(recoverySecret));
    } catch {
        // Playwright diagnostics can include the value passed to fill.
        throw new Error('Could not enter the disposable Account recovery key');
    }
    const signedIn = page.waitForResponse(response => response.ok()
        && new URL(response.url()).origin === homeUrl && new URL(response.url()).pathname === '/v1/account/profile');
    await page.getByTestId('restore-manual-submit').click();
    await signedIn;
}

async function installAuthoringPlugin() {
    console.info('[authoring-a4] Home startup started');
    let page: Page | undefined;
    let app: URL | undefined;
    const fixture = home = await startProjectDaemonFixture({ testDir, dbProvider: 'pglite',
        async completeTerminalConnect({ connectUrl, waitForSuccess }) {
            if (!page || !app) throw new Error('Browser sign-in required before terminal pairing');
            const link = new URL(connectUrl);
            const url = new URL(`${link.pathname}${link.search}${link.hash}`, app);
            url.searchParams.set('happier_hmr', '0');
            try {
                await gotoCommittedWithRetries(page, url.href);
                await approveTerminalConnect({ page });
                await waitForSuccess();
            } catch {
                // Playwright diagnostics can include the private terminal link.
                throw new Error('Browser terminal pairing did not finish');
            }
        },
        serverPreloadModules: [fileURLToPath(new URL('../../src/testkit/oauth/mcpConnectClientDocument.preload.mjs', import.meta.url))],
        serverEnv: {
            HAPPIER_TEST_MCP_CLIENT_DOCUMENT: JSON.stringify({
                client_id: clientId, client_name: 'Authoring QA', redirect_uris: [callback],
            }),
            AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
        } });
    console.info('[authoring-a4] Home ready');
    const browserApp = await resolveApp(fixture.server.baseUrl);
    app = browserApp;
    const owner = await fixture.createAccount('author');
    const accountId = readAccountIdFromToken(owner.auth.token);
    assert.ok(accountId, 'Disposable owner Account ID');
    console.info(`[authoring-a4] disposable owner Account ${accountId} Home ${fixture.serverId}`);
    const browser = values['browser-cdp'] ? await chromium.connectOverCDP(values['browser-cdp']) : await chromium.launch();
    const machine = await (async () => {
        try {
            page = await browser.newPage();
            await signInBrowser(page, browserApp, fixture.server.baseUrl, owner.auth.accountSigningSeed);
            console.info('[authoring-a4] browser signed in');
            return await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath() } });
        } finally { await browser.close(); }
    })();
    console.info('[authoring-a4] daemon enrolled');
    const cli = (label: string, args: string[]) => runCliJson({
        testDir, label, args: [...args, '--json'], cliHomeDir: machine.homeDir,
        serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl,
        env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions },
        launchOptions,
        timeoutMs: null, acceptedExitCodes: [1],
    });
    const submitted = await cli('author-install', ['plugins', 'install', pluginRoot, '--dev']);
    assert.partialDeepStrictEqual(submitted, { ok: true, kind: 'plugins_install' });
    console.info('[authoring-a4] development install submitted');
    const terminal = await owner.actionsFromEnrolledCli(machine);
    const installed = await consumeDeferredCliApprovalResult({ ok: true, result: submitted.data }, {
        onApprovalRequested: async (artifactId, signal) => {
            console.info('[authoring-a4] install approval requested');
            const decision = await terminal.execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, decision: 'approve' }, {
                signal, presentUserConfirmation: { actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 },
            });
            if (!decision.ok) throw new Error(`Install approval refused (${decision.errorCode})`);
            console.info('[authoring-a4] install approval decision returned');
            return decision;
        },
        execute: terminal.execute, token: owner.credentials.token, serverHttpBaseUrl: fixture.actionServerApiUrl,
    });
    assert.partialDeepStrictEqual(installed, { ok: true, result: { outcome: 'applied', change: { kind: 'committed', pluginId } } });
    console.info('[authoring-a4] development install applied');
    const status = await cli('author-occurrence', ['plugins', 'status']);
    assert.equal(status.ok, true, 'Plugin status command');
    const data = status.data as { plugins?: Array<{ pluginId?: string; phase?: string; occurrenceId?: string }> };
    const occurrence = data.plugins?.find(item => item.pluginId === pluginId && item.phase === 'active');
    assert.ok(occurrence?.occurrenceId, 'Public authoring plugin has an active occurrence');
    console.info('[authoring-a4] occurrence active');
    return { fixture, owner, machine, terminal };
}

async function runJourney() {
    await buildAuthoringPlugin();
    const { fixture, owner, machine, terminal } = await installAuthoringPlugin();
    console.info('[authoring-a4] Session start requested');
    const agent = await startSessionMcpAgent({ testDir, directory: machine.workspaceDir,
        daemonState: machine.daemon.state, executeAsPerson: terminal.execute });
    try {
        console.info('[authoring-a4] Session started and the ordinary turn was accepted');
        const input = { transcript: 'The installed Review Summary tool ran.' };
        const expected = { ok: true, result: { summary: input.transcript, bullets: [input.transcript] } };
        console.info('[authoring-a4] Session-local MCP call started');
        assert.partialDeepStrictEqual(await agent.execute(actionId, input), expected);
        console.info('[authoring-a4] Session-local MCP result verified');
        console.info('[authoring-a4] Connect OAuth authorization started');
        const noConsent = await connectAssistant(fixture, owner, false);
        try {
            assert.partialDeepStrictEqual(await noConsent.call(machine.target.machineId, input),
                { ok: false, errorCode: 'e2ee_machine_required' });
        } finally { await noConsent.close(); }
        console.info('[authoring-a4] Connect OAuth encrypted content refusal verified');
        const assistant = await connectAssistant(fixture, owner, true);
        try {
            console.info('[authoring-a4] Connect OAuth action call started');
            assert.partialDeepStrictEqual(await assistant.call(machine.target.machineId, input), expected);
        } finally { await assistant.close(); }
        console.info('[authoring-a4] Connect OAuth action result verified');
        const foreign = await fixture.createAccount('foreign');
        const foreignId = readAccountIdFromToken(foreign.auth.token);
        assert.ok(foreignId, 'Disposable comparator Account ID');
        console.info(`[authoring-a4] disposable comparator Account ${foreignId} Home ${fixture.serverId}`);
        const refused = await connectAssistant(fixture, foreign, true);
        try {
            assert.partialDeepStrictEqual(await refused.call(machine.target.machineId, input),
                { ok: false, errorCode: 'target_not_local' });
        } finally { await refused.close(); }
        console.info('[authoring-a4] Connect OAuth foreign Machine refusal verified');
    } finally { await agent.stop(); }
}

try {
    await runJourney();
    if (sourceApp) await verifySourceApp(sourceApp);
} catch (error) {
    process.exitCode = 1;
    console.error(error);
} finally {
    try { await sourceApp?.stop(); } catch (error) {
        process.exitCode = 1;
        console.error('[authoring-a4] App cleanup failed', error);
    }
    try { await home?.stop(); } catch (error) {
        process.exitCode = 1;
        console.error('[authoring-a4] Home cleanup failed', error);
    }
}
