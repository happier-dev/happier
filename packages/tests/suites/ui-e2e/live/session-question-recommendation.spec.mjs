import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repo = pathToFileURL(`${resolve('.')}/`);
const fromRepo = path => import(new URL(path, repo).href);
const { chromium, expect: playwrightExpect } = createRequire(new URL('packages/tests/package.json', repo))('@playwright/test');
const [
    { formatRecoveryKey }, { deriveAccountContentRootV2 }, { SessionNeedsYouRaiseInputV1Schema, SessionNeedsYouRaiseOutputV1Schema },
    { LINUX_USER_SESSION_ENV_KEYS }, { createTestAccountRecoveryAuth }, { startTestDaemon }, { parseMcpActionExecuteResult },
    { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, readFakeClaudeSessionMcpToolOutcome },
    { withLiveUsageAccountLifetime }, { repoRootDir }, { readDecryptedSessionMetadataV2 }, { fetchSessionV2 },
    { waitFor }, { runCliJson }, { spawnSessionFromDaemon },
] = await Promise.all([
    fromRepo('packages/protocol/src/auth/recoveryKey.ts'), fromRepo('packages/protocol/src/crypto/keyDerivation.ts'),
    fromRepo('packages/protocol/src/sessions/permissions/questionV1.ts'), fromRepo('apps/cli/src/utils/processEnv/environmentKeys.ts'),
    fromRepo('packages/tests/src/testkit/auth.ts'), fromRepo('packages/tests/src/testkit/daemon/daemon.ts'),
    fromRepo('packages/tests/src/testkit/externalMcp.ts'), fromRepo('packages/tests/src/testkit/fakeClaude.ts'),
    fromRepo('packages/tests/src/testkit/liveQa/usageLiveAccount.mjs'), fromRepo('packages/tests/src/testkit/paths.ts'),
    fromRepo('packages/tests/src/testkit/sessionHandoffMetadata.ts'), fromRepo('packages/tests/src/testkit/sessions.ts'),
    fromRepo('packages/tests/src/testkit/timing.ts'), fromRepo('packages/tests/src/testkit/uiE2e/cliJson.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/spawnSessionFromDaemon.ts'),
]);

// Run on a QA-browser worker with the observed App, its canonical QA Home and
// the worker's existing managed CDP endpoint. This spec closes only its context.
const { values } = parseArgs({ options: {
    app: { type: 'string' }, 'app-sha': { type: 'string' }, home: { type: 'string' },
    'home-id': { type: 'string' }, 'cdp-url': { type: 'string' },
} });
const app = new URL(values.app);
const home = new URL(values.home);
const cdp = new URL(values['cdp-url']);
assert.equal(app.protocol, 'https:');
assert.equal(home.protocol, 'https:');
assert.match(cdp.origin, /^http:\/\/127\.0\.0\.1:\d+$/u);
assert.match(values['app-sha'] ?? '', /^[a-f0-9]{40}$/u);
assert.match(values['home-id'] ?? '', /^srv_[\w-]+$/u);

const recommendation = 'Try the direct path for this small change.';
const questionId = 'path';
const waitOptions = { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 1_000 };
const expect = playwrightExpect.configure({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
const testLabel = 'session-question-recommendation';
let stage = 'verify the selected QA Home';
let cleanupFailed = false;
function emit(step, data = {}) {
    if (step === 'fixture_retirement_failed') cleanupFailed = true;
    console.log(JSON.stringify({ step, ...data }));
}

async function restoreAccount(page, auth, accountId) {
    const restore = new URL('/restore/manual', app);
    restore.search = new URLSearchParams({ server: home.origin, returnTo: '/' });
    await page.bringToFront();
    assert((await page.goto(restore.href, { waitUntil: 'commit' }))?.ok());
    const keyInput = page.getByTestId('restore-manual-wizard').locator('input');
    await keyInput.waitFor({ timeout: 240_000 });
    const profileRead = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === home.origin && url.pathname === '/v1/account/profile' && response.ok();
    }, { timeout: 240_000 });
    const [profile] = await Promise.all([profileRead, (async () => {
        await keyInput.fill(formatRecoveryKey(auth.accountSigningSeed));
        await page.getByTestId('restore-manual-submit').click();
    })()]);
    assert.equal((await profile.json()).id, accountId);
    const shell = page.getByTestId('navigation-sidebar').or(page.getByTestId('main-app-tabbar')).filter({ visible: true }).first();
    const skip = page.getByTestId('onboarding-showcase-story-skip');
    await shell.or(skip).first().waitFor({ timeout: 240_000 });
    if (await skip.isVisible()) await skip.click();
    await expect(shell).toBeVisible();
}

async function readQuestionState(sessionId, auth, accountId) {
    const signer = await createTestAccountRecoveryAuth(home.origin, auth, 'ml-dsa-65', undefined, { requireExistingAccount: true });
    const profile = await fetch(new URL('/v1/account/profile', home), { headers: { authorization: `Bearer ${signer.token}` } });
    assert.equal(profile.status, 200);
    assert.equal((await profile.json()).id, accountId);
    return async () => (await readDecryptedSessionMetadataV2({
        baseUrl: home.origin, sessionId, token: signer.token, includeAgentState: true,
        machineKeys: [auth.accountMachineKey],
        accountEncryptionMaterials: [{ type: 'dataKey', machineKey: auth.accountMachineKey,
            contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed) }],
    })).agentState;
}

try {
    const features = await fetch(new URL('/v1/features', home));
    assert.equal(features.status, 200);
    const data = await features.json();
    assert.equal(data.capabilities.serverIdentity.serverIdentityId, values['home-id']);
    assert.equal(new URL(data.homeConnectionDescriptor.canonicalServerUrl).origin, home.origin);

    await withLiveUsageAccountLifetime({ home, label: testLabel, emit }, async ({ auth, accountId, serverId, scratch }, retire) => {
        assert(!accountId.startsWith('5e3a0581'), 'Use the fresh disposable Account');
        const cliHomeDir = join(scratch, 'cli');
        const workspace = repoRootDir();
        const cliLaunchSpec = { command: process.execPath, args: ['--conditions=happier-source', '--import',
            join(workspace, 'packages/cli-common/registerSourceRuntime.mjs'), join(workspace, 'apps/cli/src/index.ts')] };
        const vendor = await createIsolatedFakeClaudeControlShim({ testDir: scratch, scenario: 'session-mcp-tool',
            captureEnvironmentKeys: [], logFullStdin: false });
        const userSessionEnv = Object.fromEntries(LINUX_USER_SESSION_ENV_KEYS.map(key => [key, process.env[key]]));
        const env = { ...userSessionEnv, PATH: process.env.PATH, CI: '1', HOME: cliHomeDir, HAPPIER_HOME_DIR: cliHomeDir,
            HAPPIER_SERVER_URL: home.origin, HAPPIER_WEBAPP_URL: app.origin, HAPPIER_VARIANT: 'dev',
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
            HAPPIER_CLAUDE_PATH: vendor.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: vendor.configDir,
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' };
        const cli = async (label, args, stdin) => {
            const result = await runCliJson({ testDir: scratch, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin,
                env, cliLaunchSpec, label, timeoutMs: null, acceptedExitCodes: [0, 1], args: [...args, '--json'], stdin });
            assert(result.ok, `${label} was refused`);
            return result.data;
        };

        stage = 'start the disposable Machine and native Agent Session';
        await cli('pair', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'], JSON.stringify({
            v: 1, secrets: { recoveryKey: formatRecoveryKey(auth.accountSigningSeed) },
        }));
        assert.equal((await cli('pair-status', ['auth', 'status'])).accountId, accountId);
        const daemon = await startTestDaemon({ testDir: scratch, happyHomeDir: cliHomeDir, env, cliLaunchSpec, requireMachineControlReady: true });
        let context;
        try {
            const sessionId = await spawnSessionFromDaemon({ daemon, directory: scratch,
                request: { terminal: { mode: 'plain' }, permissionMode: 'default' } });
            const browser = await chromium.connectOverCDP(cdp.origin);
            context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
            const page = await context.newPage();
            page.setDefaultTimeout(FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS);
            stage = 'sign in to the running App and open the real Session';
            const bundleReady = page.waitForResponse(response => {
                const url = new URL(response.url());
                return url.origin === app.origin && response.ok()
                    && /(?:\/index\.ts\.bundle|\/_expo\/static\/js\/web\/[^/]+\.js)$/u.test(url.pathname);
            }, { timeout: 240_000 });
            await Promise.all([bundleReady, restoreAccount(page, auth, accountId)]);
            const sessionUrl = new URL(`/session/${sessionId}`, app);
            sessionUrl.search = new URLSearchParams({ server: home.origin, serverId });
            assert((await page.goto(sessionUrl.href, { waitUntil: 'domcontentloaded' }))?.ok());
            await expect(page.getByTestId('session-composer-input').filter({ visible: true }).first()).toBeVisible();

            stage = 'produce the recommendation through the real Agent Action';
            await cli('ordinary-turn', ['session', 'send', sessionId, 'Shell question control turn.', '--wait']);
            await waitFor(async () => (await fetchSessionV2(home.origin, auth.token, sessionId)).latestTurnStatus === 'completed', waitOptions);
            const commandId = randomUUID();
            const input = SessionNeedsYouRaiseInputV1Schema.parse({ sessionId, mode: 'continue', type: 'decision', lasting: false,
                recommendation, assumption: 'Use the direct path until the person answers.', title: 'Choose a path',
                questions: [{ id: questionId, type: 'singleChoice', prompt: 'Which path should the worker take?', required: true,
                    choices: [{ id: 'direct', label: 'Direct' }, { id: 'scenic', label: 'Scenic' }] }] });
            await cli('ask', ['session', 'send', sessionId, JSON.stringify({ id: commandId, name: 'action_execute',
                arguments: { actionId: 'session.needs_you.raise', input } })]);
            let outcome;
            await waitFor(async () => Boolean(outcome = await readFakeClaudeSessionMcpToolOutcome(vendor.logPath, commandId)), waitOptions);
            assert(outcome.result && !outcome.failure, 'The Agent MCP call did not complete');
            const receipt = parseMcpActionExecuteResult(outcome.result);
            assert(receipt.ok, 'The Agent question was refused');
            const { requestId } = SessionNeedsYouRaiseOutputV1Schema.parse(receipt.result);
            const readPending = await readQuestionState(sessionId, auth, accountId);
            assert.equal((await readPending())?.requests?.[requestId]?.questionV1?.recommendation, recommendation);

            const card = page.getByTestId('ask-user-question').filter({ has: page.getByTestId('ask-user-question.recommendation'), visible: true }).first();
            const directChoice = card.getByTestId('ask-user-question.option:0:0');
            const scenicChoice = card.getByTestId('ask-user-question.option:0:1');
            stage = 'mount the question in the open Session';
            await expect(card.getByTestId('ask-user-question.recommendation')).toContainText(recommendation);
            for (const width of [1440, 390]) {
                stage = `reopen and read the card at ${width}`;
                await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
                assert((await page.goto(sessionUrl.href, { waitUntil: 'domcontentloaded' }))?.ok());
                await expect(card.getByTestId('ask-user-question.recommendation')).toBeVisible();
                await expect(card.getByTestId('ask-user-question.recommendation')).toContainText(recommendation);
                await expect(directChoice).toHaveAttribute('aria-checked', 'false');
                await expect(scenicChoice).toHaveAttribute('aria-checked', 'false');
                emit('recommendation_visible', { width, requestId });
            }

            stage = 'submit the alternate choice and independently read settlement';
            await scenicChoice.click();
            await expect(scenicChoice).toHaveAttribute('aria-checked', 'true');
            await card.getByTestId('ask-user-question.submit').click();
            const readSettlement = await readQuestionState(sessionId, auth, accountId);
            let settled;
            await waitFor(async () => Boolean((settled = await readSettlement())?.completedRequests?.[requestId]), waitOptions);
            const completed = settled.completedRequests[requestId];
            assert.equal(settled.requests?.[requestId], undefined);
            assert.equal(completed.status, 'approved');
            assert.equal(completed.questionV1?.recommendation, recommendation);
            assert.deepEqual(completed.structuredAnswersV1?.[questionId], ['scenic']);
            emit('signed_answer_verified', { sessionId, requestId, appSha: values['app-sha'] });
        } finally {
            await retire('browser_context', () => context?.close());
            await retire('daemon', () => daemon.stop());
        }
    });
} catch (error) {
    // Playwright's action error can contain the form input. Keep it out of the replay log.
    emit('test_failed', { stage, error: error?.name ?? 'Error' });
    process.exitCode = 1;
}
// A connected browser's CDP transport is released when this process exits.
process.exit(process.exitCode ?? (cleanupFailed ? 1 : 0));
