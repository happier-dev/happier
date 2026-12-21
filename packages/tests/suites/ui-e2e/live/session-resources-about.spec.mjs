import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkPartialResources, preparePartialResourcesFixture } from './fixtures/session-resources-partial.mjs';

const repo = pathToFileURL(`${resolve('.')}/`);
const fromRepo = path => import(new URL(path, repo).href);
const { chromium, expect } = createRequire(new URL('packages/tests/package.json', repo))('@playwright/test');
const { values } = parseArgs({ options: {
    app: { type: 'string' }, home: { type: 'string' }, 'app-revision': { type: 'string' },
    'background-cdp-url': { type: 'string' }, 'partial-observation': { type: 'boolean' },
    'selected-stop-resume': { type: 'boolean' }, 'workflow-stop-resume': { type: 'boolean' },
    'passive-ask': { type: 'boolean' },
} });
const app = new URL(values.app);
const home = new URL(values.home);
assert.equal(app.protocol, 'https:');
assert.equal(home.protocol, 'https:');
assert.match(values['app-revision'], /^[a-f0-9]{40}$/u, 'Pass the observed loaded App revision');
const [
    { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth }, { startTestDaemon }, { runCliJson },
    { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, readFakeClaudeSessionMcpToolOutcome, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS },
    { buildAuthBootstrapStorageSnapshot }, { installAuthBootstrapStorageSnapshot },
    { observeBrowserMachineRpcCalls }, { formatRecoveryKey }, { RPC_METHODS },
    { waitFor }, { MachineProcessesListResultV1Schema },
] = await Promise.all([
    fromRepo('packages/tests/src/testkit/auth.ts'), fromRepo('packages/tests/src/testkit/daemon/daemon.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/cliJson.ts'), fromRepo('packages/tests/src/testkit/fakeClaude.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/browserMachineRpcObservation.ts'),
    fromRepo('packages/protocol/src/auth/recoveryKey.ts'), fromRepo('packages/protocol/src/rpc/methods.ts'),
    fromRepo('packages/tests/src/testkit/timing.ts'), fromRepo('packages/protocol/src/machines/processes/machineProcessesV1.ts'),
]);
const features = await fetch(new URL('/v1/features', home));
assert.equal(features.status, 200);
const { homeConnectionDescriptor } = await features.json();
const serverId = homeConnectionDescriptor?.homeServerIdentityId;
assert.match(serverId, /^srv_[\w-]+$/u);
console.info('Resources bed', { app: app.origin, home: home.origin, serverId, revision: values['app-revision'] });

async function checkBackground(page, resources, rowId, calls, cleanupFailures) {
    const visibility = () => page.evaluate(() => document.visibilityState);
    const method = RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1;
    const cover = await page.context().newPage();
    try {
        await cover.bringToFront();
        await expect.poll(visibility, { timeout: 15_000 }).toBe('hidden');
        const hiddenAt = calls.length;
        await sleep(26_000);
        assert.equal(await visibility(), 'hidden');
        const hiddenCalls = calls.slice(hiddenAt).filter(call => call === method).length;
        console.info('Hidden scoped calls', hiddenCalls);
        assert.equal(hiddenCalls, 0);

        await page.bringToFront();
        await expect.poll(visibility, { timeout: 15_000 }).toBe('visible');
        const visibleAt = calls.length;
        await expect.poll(() => calls.slice(visibleAt).includes(method), { timeout: 26_000 }).toBe(true);
        await expect(resources.getByTestId(rowId)).toBeVisible();
        console.info('Foreground resumed scoped watch and restored the same row');
    } finally {
        for (const result of await Promise.allSettled([cover.close(), page.close()])) {
            if (result.status === 'rejected') cleanupFailures.push(result.reason);
        }
    }
}

async function checkPassiveAsk({ page, machineId, calls }) {
    const settings = new URL(`/machines/${machineId}`, app);
    settings.search = new URLSearchParams({ serverId, tab: 'settings', happier_hmr: '0' }).toString();
    const document = await page.goto(settings.href, { waitUntil: 'commit', timeout: 180_000 });
    assert.ok(document?.ok(), 'The current App served Machine Settings');
    await expect(page.getByTestId('machine-resources-ask')).toBeVisible({ timeout: 180_000 });
    // Cover the same observation window as the hidden Resources demand check.
    await sleep(26_000);
    const demands = calls.filter(method => method === RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1
        || method === RPC_METHODS.DAEMON_PROCESSES_WATCH || method === RPC_METHODS.DAEMON_VITALS_WATCH);
    assert.deepEqual(demands, [], 'Passive Ask started no scoped, broad, or Vitals watch');
    console.info('Passive Ask used no Resources or Vitals Home socket demand');
}

async function settleWorkflowStop({ action, approve, input, cli, machineId, testDir, assertPending }) {
    const created = await cli('create-workflow-session', ['session', 'create', '--path', testDir,
        '--machine-id', machineId, '--agent', 'claude', '--permission-mode', 'read-only']);
    const anchor = created.data?.session?.id;
    assert(created.ok && typeof anchor === 'string', 'The signed Workflow has a separate Session owner');
    const runId = randomUUID();
    const workflow = (actionId, input) => action(actionId, actionId, { runId, ...input }, anchor);
    const definition = { version: 1, blocks: [{ kind: 'action', id: 'stop', actionId: 'machines.processes.stop',
        input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal', value }])),
    }] };
    const accepted = await workflow('workflow.run.start', { executionTarget: { kind: 'session' }, source: { kind: 'inline', definition } });
    const startAsked = accepted.kind === 'approval_request_created';
    if (startAsked) {
        await assertPending(accepted);
        await approve(accepted);
    } else assert.equal(accepted.run.id, runId);
    const invocation = async () => (await workflow('workflow.run.invocations.list', { includeContent: true }))
        .invocationDetails.find(row => row.progress.invocationPath.blockId === 'stop');

    let receipt = await workflow('workflow.run.wait', { conditions: ['attention', 'terminal'] });
    if (receipt.observation === 'needs_attention') {
        const pending = (await invocation())?.progress.execution?.output;
        await assertPending(pending);
        await approve(pending);
        receipt = await workflow('workflow.run.wait', { conditions: ['terminal'] });
    } else assert(startAsked, 'Workflow Stop must wait for signed approval');
    assert.equal(receipt.run.state, 'succeeded');
    const completed = await invocation();
    assert.equal(completed?.index.lifecycle, 'completed');
    return completed.progress.result;
}

async function checkSelectedStopResume({ page, cli, sessionId, machineId, serverId, shim, testDir, workflowStop }) {
    const action = async (label, actionId, input, anchor = sessionId) => {
        const result = await cli(label, ['session', 'actions', 'execute', anchor, actionId,
            '--input-json', JSON.stringify(input)]);
        assert(result.ok, `${actionId} failed with ${result.error?.code ?? 'no result'}`);
        return result.data.result;
    };
    const binding = { machineId, serverId };
    const owner = async label => {
        const answer = MachineProcessesListResultV1Schema.parse(await action(label, 'machines.processes.list', {
            ...binding, sessionId, scope: 'happier', view: 'tree',
        }));
        return answer.owners.find(row => row.owner.kind === 'session' && row.owner.sessionId === sessionId);
    };
    const selected = (await owner('select-stop-root'))?.root;
    assert(selected?.level === 'proven', 'The tmux Session exposed its physical root');
    const resources = page.getByTestId('session-resources');
    const visibleRow = ref => resources.getByTestId(`machine-processes-row-p:${ref}:cell`);
    await expect(visibleRow(selected.ref)).toBeVisible({ timeout: 90_000 });
    const input = {
        ...binding, targets: [{ ref: selected.ref, expect: { level: selected.level, owner: { kind: 'session', sessionId } } }],
    };
    const assertPending = async pending => {
        assert.equal(pending?.kind, 'approval_request_created');
        assert.equal((await owner('read-before-stop-approval'))?.root?.ref, selected.ref);
    };
    const approve = async pending => {
        const decision = await action('approve-stop', 'approval.request.decide', {
            artifactId: pending.artifactId, decision: 'approve',
        });
        assert(decision.status === 'executed' && decision.execution.ok);
        return decision.execution.result;
    };
    let outcome;
    if (workflowStop) {
        outcome = await settleWorkflowStop({ action, approve, input, cli, machineId, testDir, assertPending });
    } else {
        const pending = await action('selected-stop', 'machines.processes.stop', input);
        await assertPending(pending);
        outcome = await approve(pending);
    }
    assert.equal(outcome?.status, 'ended');
    assert(outcome.outcomes.some(row => row.ref === selected.ref && row.outcome === 'ended'));
    assert.notEqual((await owner('read-after-stop-approval'))?.root?.ref, selected.ref);
    const message = 'DAEMON_RUNTIME_CONTINUITY_HOLD_selected_stop_resume';
    const sent = await action('resume-stopped-session', 'session.message.send', { sessionId, message, localId: randomUUID(), reply: 'none' });
    assert.notEqual(sent.status, 'rejected');
    await expect.poll(async () => (await readFakeClaudeLogEvents(shim.logPath).catch(() => []))
        .some(event => event.type === 'runtime_continuity_provider_effect_entered' && event.userTextPreview?.startsWith(message)),
    { timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS }).toBe(true);
    const replacement = (await owner('read-resumed-owner'))?.members.find(row => row.level === 'proven' && row.ref !== selected.ref);
    assert(replacement, 'The same Session returned with a new proven process');
    await expect(visibleRow(selected.ref)).toHaveCount(0, { timeout: 90_000 });
    await expect(visibleRow(replacement.ref)).toBeVisible({ timeout: 90_000 });
    console.info('Signed selected-process Stop and Send resumed the Session', {
        carrier: workflowStop ? 'Workflow' : 'CLI', sessionId, stopped: selected.ref, replacement: replacement.ref,
    });
}

const testDir = await mkdtemp(join(tmpdir(), 'happier-resources-about-'));
console.info('Fixture directory', testDir);
const cliHomeDir = join(testDir, 'home');
const releaseFile = join(testDir, 'release');
await mkdir(cliHomeDir, { mode: 0o700 });
await writeFile(join(testDir, 'AGENTS.md'), '# Disposable Session Resources fixture\n');
const shim = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'provider'),
    scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: releaseFile, captureEnvironmentKeys: [] });
const partial = values['partial-observation'];
const workflowStop = values['workflow-stop-resume'];
assert(!(workflowStop && values['selected-stop-resume']), 'Choose a single selected Stop carrier');
const selectedStop = values['selected-stop-resume'] || workflowStop;
const passiveAsk = values['passive-ask'];
assert(!(selectedStop && (partial || values['background-cdp-url'])), 'Choose one Resources replay mode');
assert(!(passiveAsk && (selectedStop || partial || values['background-cdp-url'])), 'Choose one Resources replay mode');
if (partial) {
    assert.equal(process.platform, 'linux', 'The partial observation fixture controls Linux procfs');
    assert(!values['background-cdp-url'], 'Use a fresh Chromium context for the partial observation');
}
const cli = (label, args, stdin) => runCliJson({
    testDir, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin, label, args: [...args, '--json'], stdin, env: process.env,
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
});
let daemon;
let browser;
let auth;
let failure;
const cleanupFailures = [];
try {
    auth = await createTestAuth(home.origin);
    ({ auth } = await createPqEnrolledTestAccount(home.origin, serverId, auth));
    const login = await cli('pair', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
        JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(auth.accountSigningSeed) } }));
    assert.ok(login.ok && typeof login.data?.machineId === 'string', 'Recovery pairing returned a Machine');
    const { machineId } = login.data;
    const partialFixture = partial ? await preparePartialResourcesFixture(testDir, shim.executablePath) : null;
    daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env: {
        ...process.env, ...partialFixture?.env, CI: '1', HOME: cliHomeDir, HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home.origin,
        HAPPIER_WEBAPP_URL: app.origin, HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: testDir, HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1', HAPPIER_CLAUDE_PATH: shim.executablePath,
        HAPPIER_CLAUDE_CONFIG_DIR: shim.configDir,
    } });
    const terminal = selectedStop
        ? { mode: 'tmux', tmux: { sessionName: `sr-${randomUUID().slice(0, 8)}`, isolated: true, tmpDir: join(testDir, 'tmux') } }
        : { mode: 'plain' };
    if (selectedStop) await mkdir(terminal.tmux.tmpDir, { mode: 0o700 });
    const created = await cli('create-session', ['session', 'create', '--path', testDir, '--machine-id', machineId,
        '--agent', 'claude', '--permission-mode', 'read-only', '--terminal-json', JSON.stringify(terminal)]);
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

    const backgroundCdpUrl = values['background-cdp-url'];
    if (backgroundCdpUrl) {
        const browserMetadata = await fetch(new URL('/json/version', backgroundCdpUrl));
        assert.equal(browserMetadata.status, 200);
        const { webSocketDebuggerUrl } = await browserMetadata.json();
        browser = await chromium.connectOverCDP(webSocketDebuggerUrl, { noDefaults: true });
    } else {
        browser = await chromium.launch();
    }
    for (const phone of backgroundCdpUrl || partial || selectedStop || passiveAsk ? [false] : [false, true]) {
        const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
        const context = backgroundCdpUrl ? browser.contexts()[0] : await browser.newContext({ viewport, hasTouch: phone, isMobile: phone });
        const page = backgroundCdpUrl ? context.pages()[0] : await context.newPage();
        if (backgroundCdpUrl) {
            assert.equal(page.url(), 'about:blank', 'Use a disposable headed browser');
            await page.setViewportSize(viewport);
        }
        // The signed App learns its exact descriptor from Home.
        await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({ serverUrl: home.origin,
            serverIdentityId: serverId, mode: 'dataKey', auth, storageScope: '' }));
        const calls = observeBrowserMachineRpcCalls(page);
        if (passiveAsk) await checkPassiveAsk({ page, machineId, calls });
        const about = new URL(phone ? `/session/${sessionId}/info` : `/session/${sessionId}`, app);
        about.searchParams.set('serverId', serverId);
        about.searchParams.set('happier_hmr', '0');
        if (!phone) about.searchParams.set('right', 'info');
        const document = await page.goto(about.href, { waitUntil: 'domcontentloaded', timeout: 180_000 });
        assert.ok(document?.ok(), 'The retained App served the Session route');
        await page.getByTestId('session-info-about-more').click({ timeout: 180_000 });
        await page.getByTestId('session-info-resources').click();
        const resources = page.getByTestId('session-resources');
        const row = resources.getByTestId(/^machine-processes-row-p:[A-Za-z0-9_-]+(?::cell)?$/u).first();
        if (selectedStop) {
            await checkSelectedStopResume({ page, cli, sessionId, machineId, serverId, shim, testDir, workflowStop });
            await context.close();
            continue;
        }
        if (partialFixture) {
            await checkPartialResources({ page, cli, testDir, sessionId, machineId, serverId,
                selection: partialFixture.selection, makeProvider: createIsolatedFakeClaudeControlShim,
                readToolOutcome: readFakeClaudeSessionMcpToolOutcome, waitFor, providerTimeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
                parseProcesses: raw => MachineProcessesListResultV1Schema.parse(raw) });
            await context.close();
            continue;
        }
        if (!backgroundCdpUrl) {
            await expect(resources.getByTestId('session-resources-memory')).toContainText(/\d+(?:[.,]\d+)?\s+[KMGT]iB/u, { timeout: 90_000 });
        }
        await expect(row).toBeVisible({ timeout: 90_000 });
        await expect.poll(() => calls.includes(RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1)).toBe(true);
        if (passiveAsk) {
            assert(!calls.includes(RPC_METHODS.DAEMON_PROCESSES_WATCH), 'The Resources positive control stayed scoped');
            console.info('Opening Resources showed the live runner and started an exact scoped Home socket watch');
        }
        const rowId = await row.getAttribute('data-testid');
        assert.ok(rowId, 'The process had a rendered row');
        if (backgroundCdpUrl) {
            console.info('Visible Resources scoped watch observed');
            await checkBackground(page, resources, rowId, calls, cleanupFailures);
            continue;
        }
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
        () => writeFile(releaseFile, ''), () => daemon?.stop(), async () => {
            if (!auth) return;
            const authorization = token => ({ authorization: `Bearer ${token}` });
            const erase = token => fetch(new URL('/v1/auth/account/delete', home), { method: 'POST',
                headers: { ...authorization(token), 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: 'DELETE' }) });
            let erased = await erase(auth.token);
            if (erased.status === 403) erased = await erase((await createTestAccountRecoveryAuth(home.origin, auth, 'ml-dsa-65')).token);
            const former = await fetch(new URL('/v1/account/profile', home), { headers: authorization(auth.token) });
            assert.equal(erased.status, 200);
            assert.equal(former.status, 401);
            console.info('Disposable Account erased and former credential refused');
        }, () => browser?.close(),
    ]) {
        try { await cleanup(); } catch (error) { cleanupFailures.push(error); }
    }
}
if (cleanupFailures.length > 0) console.error('Fixture cleanup', ...cleanupFailures);
if (failure) throw failure;
if (cleanupFailures.length > 0) process.exitCode = 1;
