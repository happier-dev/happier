import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repo = pathToFileURL(`${resolve('.')}/`);
const fromRepo = path => import(new URL(path, repo).href);
const { chromium, expect } = createRequire(new URL('packages/tests/package.json', repo))('@playwright/test');
const { values } = parseArgs({ options: {
    app: { type: 'string' }, home: { type: 'string' }, 'app-revision': { type: 'string' },
    'playwright-endpoint': { type: 'string' },
} });
const app = new URL(values.app);
const home = new URL(values.home);
assert.equal(app.protocol, 'https:');
assert.equal(home.protocol, 'https:');
assert.match(values['app-revision'], /^[a-f0-9]{40}$/u, 'Pass the observed loaded App revision');

const [authKit, { startTestDaemon }, { runCliJson }, fakeClaude, { formatRecoveryKey }, { buildAuthBootstrapStorageSnapshot },
    { installAuthBootstrapStorageSnapshot }, { resolveCanonicalServerIdForUi }, { createSkillStore }] = await Promise.all([
    fromRepo('packages/tests/src/testkit/auth.ts'), fromRepo('packages/tests/src/testkit/daemon/daemon.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/cliJson.ts'), fromRepo('packages/tests/src/testkit/fakeClaude.ts'),
    fromRepo('packages/protocol/src/auth/recoveryKey.ts'), fromRepo('packages/tests/src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/sessionFoldersDrag.ts'),
    fromRepo('apps/cli/src/prompts/skills/store/skillStore.ts'),
]);

const serverId = await resolveCanonicalServerIdForUi(home.origin);
const root = await mkdtemp(join(tmpdir(), 'happier-sessions-monitoring-'));
const cleanup = [];
let auth;
let browser;
let failure;

async function holdSession(name) {
    const testDir = join(root, name);
    const cliHomeDir = join(testDir, 'home');
    const releaseFile = join(testDir, 'release');
    await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
    await writeFile(join(testDir, 'AGENTS.md'), '# Disposable Session Resources fixture\n');
    const shim = await fakeClaude.createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'provider'),
        scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: releaseFile, captureEnvironmentKeys: [] });
    const cli = (label, args, stdin) => runCliJson({ testDir, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin,
        label, args: [...args, '--json'], stdin, env: process.env, acceptedExitCodes: [1],
        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true } });
    const paired = await cli('pair', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
        JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(auth.accountSigningSeed) } }));
    assert(paired.ok && typeof paired.data?.machineId === 'string', 'Signed recovery paired the fixture Machine');
    const { machineId } = paired.data;
    const daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env: {
        ...process.env, CI: '1', HOME: cliHomeDir, HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home.origin,
        HAPPIER_WEBAPP_URL: app.origin, HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: testDir, HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1', HAPPIER_CLAUDE_PATH: shim.executablePath,
        HAPPIER_CLAUDE_CONFIG_DIR: shim.configDir,
    } });
    cleanup.push(async () => {
        try { await writeFile(releaseFile, ''); } finally { await daemon.stop(); }
        await createSkillStore({ happyHomeDir: cliHomeDir }).retire();
    });
    const created = await cli('create-session', ['session', 'create', '--path', testDir, '--machine-id', machineId,
        '--agent', 'claude', '--permission-mode', 'read-only', '--terminal-json', '{"mode":"plain"}']);
    assert(created.ok && typeof created.data?.session?.id === 'string', 'Signed CLI created the fixture Session');
    const sessionId = created.data.session.id;
    const action = async (id, input) => {
        const answer = await cli(`action-${randomUUID()}`, ['session', 'actions', 'execute', sessionId, id,
            '--input-json', JSON.stringify(input)]);
        assert(answer.ok, `${id} failed with ${answer.error?.code ?? 'no result'}`);
        return answer.data.result;
    };
    const message = `DAEMON_RUNTIME_CONTINUITY_HOLD_sessions_monitoring_${name}`;
    const sent = await action('session.message.send', { sessionId, message, localId: randomUUID(), reply: 'none' });
    assert.notEqual(sent.status, 'rejected');
    await expect.poll(async () => (await fakeClaude.readFakeClaudeLogEvents(shim.logPath).catch(() => []))
        .some(event => event.type === 'runtime_continuity_provider_effect_entered' && event.userTextPreview?.startsWith(message)),
    { timeout: fakeClaude.FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS }).toBe(true);
    return { sessionId, machineId, action };
}

try {
    auth = await authKit.createTestAuth(home.origin);
    const { readAccountIdFromToken } = await fromRepo('apps/cli/src/cloud/decodeJwtPayload.ts');
    console.info('Signed monitoring fixture', { home: home.origin, serverId, app: app.origin, revision: values['app-revision'], root,
        accountId: readAccountIdFromToken(auth.token) });
    ({ auth } = await authKit.createPqEnrolledTestAccount(home.origin, serverId, auth));
    const machines = await Promise.allSettled([holdSession('first'), holdSession('second')]);
    for (const result of machines) if (result.status === 'rejected') throw result.reason;
    const [first, second] = machines.map(result => result.value);
    assert.notEqual(first.machineId, second.machineId);
    browser = values['playwright-endpoint'] ? await chromium.connect(values['playwright-endpoint']) : await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1720, height: 900 } });
    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({ serverUrl: home.origin,
        serverIdentityId: serverId, mode: 'dataKey', auth, storageScope: '' }));
    const route = new URL('/sessions?happier_hmr=0', app);
    const response = await page.goto(route.href, { waitUntil: 'commit', timeout: 180_000 });
    assert(response?.ok(), 'The current App served the Sessions Library');
    const library = page.getByTestId('sessions-library');
    await expect(library).toBeVisible({ timeout: 180_000 });
    await library.getByTestId('sessions-library:tab:all').click();
    const view = library.getByTestId('sessions-library:view');
    for (const [field, wanted] of [['cpu', 'true'], ['memory', 'true'], ['project', 'false'], ['startedBy', 'false'], ['updated', 'false']]) {
        const option = page.getByTestId(`sessions-library:view.column:${field}`);
        if (!await option.isVisible()) await view.click();
        if (await option.getAttribute('aria-checked') !== wanted) await option.click();
    }
    await page.keyboard.press('Escape');
    const cell = (fixture, metric) => library.getByTestId(`sessions-library-row:session:${JSON.stringify([serverId, fixture.sessionId])}`)
        .getByTestId(`sessions-library:${metric}`);
    const measured = (fixture, metric) => expect(cell(fixture, metric)).toHaveText(/\d/u, { timeout: 60_000 });
    const setMode = async mode => {
        const target = { serverId, machineId: first.machineId };
        const current = await first.action('machines.resources.policy.get', target);
        const applied = await first.action('machines.resources.policy.set', { ...target, expectedRevision: current.revision,
            patch: { monitoring: { mode } } });
        assert.equal(applied.status, 'applied');
        const readback = await first.action('machines.resources.policy.get', target);
        assert.equal(readback.policy.monitoring.mode, mode);
    };
    for (const metric of ['cpu', 'memory']) {
        await expect(library.getByTestId(`sessions-library:collection:sort:${metric}`)).toBeVisible();
        await measured(first, metric);
        await measured(second, metric);
    }
    await setMode('off');
    for (const metric of ['cpu', 'memory']) {
        await expect(cell(first, metric)).toHaveText('—', { timeout: 60_000 });
        await measured(second, metric);
    }
    await setMode('while_viewing');
    for (const metric of ['cpu', 'memory']) {
        await measured(first, metric);
        await measured(second, metric);
    }
    console.info('Fitted CPU and Memory recovered after signed Off and While Viewing on one Machine');
} catch (error) {
    failure = error;
} finally {
    const results = await Promise.allSettled([...cleanup.map(stop => stop()), browser?.close()]);
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (auth) try {
        const authorization = token => ({ authorization: `Bearer ${token}` });
        const erase = token => fetch(new URL('/v1/auth/account/delete', home), { method: 'POST',
            headers: { ...authorization(token), 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: 'DELETE' }) });
        const profile = () => fetch(new URL('/v1/account/profile', home), { headers: authorization(auth.token) });
        let token = auth.token;
        let erased = await erase(token);
        if (erased.status === 403) {
            token = (await authKit.createTestAccountRecoveryAuth(home.origin, auth, 'ml-dsa-65')).token;
            erased = await erase(token);
        }
        let formerProfile = await profile();
        if (erased.status === 503 && formerProfile.status === 200) {
            erased = await erase(token);
            formerProfile = await profile();
        }
        console.info('Disposable Account retirement', { erased: erased.status, formerProfile: formerProfile.status });
        assert.equal(erased.status, 200);
        assert.equal(formerProfile.status, 401);
    } catch (error) { failures.push(error); }
    if (!failure && failures.length === 0) {
        try { await rm(root, { recursive: true, force: true }); }
        catch (error) { failures.push(error); }
    }
    if (failures.length) console.error('Fixture cleanup', new AggregateError(failures));
    if (failure) throw failure;
    if (failures.length) throw new AggregateError(failures, 'Fixture cleanup failed');
}
