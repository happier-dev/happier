import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repo = pathToFileURL(`${resolve('.')}/`);
const fromRepo = path => import(new URL(path, repo).href);
const { chromium, expect } = createRequire(new URL('packages/tests/package.json', repo))('@playwright/test');
const { values } = parseArgs({ options: {
    app: { type: 'string' }, home: { type: 'string' }, 'app-revision': { type: 'string' },
} });
const app = new URL(values.app);
const home = new URL(values.home);
assert.equal(app.protocol, 'https:');
assert.equal(home.protocol, 'https:');
assert.match(values['app-revision'], /^[a-f0-9]{40}$/u, 'Pass the observed loaded App revision');
const [
    { createPqEnrolledTestAccount, createTestAccountRecoveryAuth }, { startTestDaemon }, { runCliJson },
    { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS },
    { buildAuthBootstrapStorageSnapshot }, { installAuthBootstrapStorageSnapshot },
    { observeBrowserMachineRpcCalls }, { formatRecoveryKey }, { RPC_METHODS },
] = await Promise.all([
    fromRepo('packages/tests/src/testkit/auth.ts'), fromRepo('packages/tests/src/testkit/daemon/daemon.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/cliJson.ts'), fromRepo('packages/tests/src/testkit/fakeClaude.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/browserMachineRpcObservation.ts'),
    fromRepo('packages/protocol/src/auth/recoveryKey.ts'), fromRepo('packages/protocol/src/rpc/methods.ts'),
]);
const features = await fetch(new URL('/v1/features', home));
assert.equal(features.status, 200);
const { homeConnectionDescriptor } = await features.json();
const serverId = homeConnectionDescriptor?.homeServerIdentityId;
assert.match(serverId, /^srv_[\w-]+$/u);
console.info('Resources bed', { app: app.origin, home: home.origin, serverId, revision: values['app-revision'] });

const testDir = await mkdtemp(join(tmpdir(), 'happier-resources-about-'));
console.info('Fixture directory', testDir);
const cliHomeDir = join(testDir, 'home');
const releaseFile = join(testDir, 'release');
await mkdir(cliHomeDir, { mode: 0o700 });
await writeFile(join(testDir, 'AGENTS.md'), '# Disposable Session Resources fixture\n');
const shim = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'provider'),
    scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: releaseFile, captureEnvironmentKeys: [] });
const { auth } = await createPqEnrolledTestAccount(home.origin, serverId);
const cli = (label, args, stdin) => runCliJson({
    testDir, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin, label, args: [...args, '--json'], stdin, env: process.env,
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
});
let daemon;
let browser;
let failure;
const cleanupFailures = [];
try {
    const login = await cli('pair', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
        JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(auth.accountSigningSeed) } }));
    assert.ok(login.ok && typeof login.data?.machineId === 'string', 'Recovery pairing returned a Machine');
    const { machineId } = login.data;
    daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env: {
        ...process.env, CI: '1', HOME: cliHomeDir, HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home.origin,
        HAPPIER_WEBAPP_URL: app.origin, HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: testDir, HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1', HAPPIER_CLAUDE_PATH: shim.executablePath,
        HAPPIER_CLAUDE_CONFIG_DIR: shim.configDir,
    } });
    const created = await cli('create-session', ['session', 'create', '--path', testDir, '--machine-id', machineId,
        '--agent', 'claude', '--permission-mode', 'read-only', '--terminal-json', '{"mode":"plain"}']);
    assert.ok(created.ok && typeof created.data?.session?.id === 'string', 'Signed CLI created a Session');
    const sessionId = created.data.session.id;
    const message = 'DAEMON_RUNTIME_CONTINUITY_HOLD_session_resources';
    const sent = await cli('hold-session', ['session', 'actions', 'execute', sessionId, 'session.message.send', '--input-json',
        JSON.stringify({ sessionId, message, localId: randomUUID(), reply: 'none' })]);
    assert.ok(sent.ok && sent.data?.result?.status !== 'rejected', 'Signed CLI sent the hold message');
    await expect.poll(async () => (await readFakeClaudeLogEvents(shim.logPath).catch(() => []))
        .some(event => event.type === 'runtime_continuity_provider_effect_entered' && event.userTextPreview?.startsWith(message)),
    { timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS }).toBe(true);
    console.info('Signed CLI fixture ready');

    browser = await chromium.launch();
    for (const phone of [false, true]) {
        const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
            hasTouch: phone, isMobile: phone });
        const page = await context.newPage();
        // The signed App learns its exact descriptor from Home.
        await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({ serverUrl: home.origin,
            serverIdentityId: serverId, mode: 'dataKey', auth, storageScope: '' }));
        const calls = observeBrowserMachineRpcCalls(page);
        const about = new URL(phone ? `/session/${sessionId}/info` : `/session/${sessionId}`, app);
        about.searchParams.set('serverId', serverId);
        about.searchParams.set('happier_hmr', '0');
        if (!phone) about.searchParams.set('right', 'info');
        const document = await page.goto(about.href, { waitUntil: 'domcontentloaded', timeout: 180_000 });
        assert.ok(document?.ok(), 'The retained App served the Session route');
        await page.getByTestId('session-info-about-more').click({ timeout: 180_000 });
        await page.getByTestId('session-info-resources').click();
        const resources = page.getByTestId('session-resources');
        await expect(resources.getByTestId('session-resources-memory')).toContainText(/\d+(?:[.,]\d+)?\s+[KMGT]iB/u, { timeout: 90_000 });
        await expect.poll(() => calls.includes(RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1)).toBe(true);
        const row = resources.getByTestId(/^machine-processes-row-p:[A-Za-z0-9_-]+(?::cell)?$/u).first();
        await expect(row).toBeVisible();
        const rowId = await row.getAttribute('data-testid');
        assert.ok(rowId, 'The process had a rendered row');
        await row.click();
        await page.getByTestId(phone ? 'machine-processes-back' : 'session-rightpanel-header.back').click();
        await expect(resources.getByTestId(rowId)).toBeVisible();
        if (phone) {
            await page.getByTestId('session-resources-route-back').click();
            await expect(page.getByTestId('session-info-about-more')).toBeVisible();
        }
        console.info(phone ? 'Phone Resources detail and Back passed' : 'Desktop Resources detail and Back passed');
        await context.close();
    }
} catch (error) {
    failure = error;
} finally {
    for (const cleanup of [
        () => browser?.close(), () => writeFile(releaseFile, ''), () => daemon?.stop(), async () => {
            const authorization = token => ({ authorization: `Bearer ${token}` });
            const erase = token => fetch(new URL('/v1/auth/account/delete', home), { method: 'POST',
                headers: { ...authorization(token), 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: 'DELETE' }) });
            let erased = await erase(auth.token);
            if (erased.status === 403) erased = await erase((await createTestAccountRecoveryAuth(home.origin, auth, 'ml-dsa-65')).token);
            const former = await fetch(new URL('/v1/account/profile', home), { headers: authorization(auth.token) });
            assert.equal(erased.status, 200);
            assert.equal(former.status, 401);
            console.info('Disposable Account erased and former credential refused');
        },
    ]) {
        try { await cleanup(); } catch (error) { cleanupFailures.push(error); }
    }
}
if (cleanupFailures.length > 0) console.error('Fixture cleanup', ...cleanupFailures);
if (failure) throw failure;
if (cleanupFailures.length > 0) process.exitCode = 1;
