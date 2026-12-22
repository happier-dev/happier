import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, unlink, writeFile } from 'node:fs/promises';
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
    'passive-ask': { type: 'boolean' }, 'scoped-about-command': { type: 'boolean' },
    'cover-and-warming': { type: 'boolean' }, 'read-failed-retry': { type: 'boolean' },
    'cold-encrypted-reopen': { type: 'boolean' }, 'ship-journey': { type: 'boolean' },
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
    { waitFor }, { MachineProcessesListResultV1Schema }, { CurrentUiContextSnapshotV1Schema },
    { readAccountIdFromToken },
] = await Promise.all([
    fromRepo('packages/tests/src/testkit/auth.ts'), fromRepo('packages/tests/src/testkit/daemon/daemon.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/cliJson.ts'), fromRepo('packages/tests/src/testkit/fakeClaude.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/browserMachineRpcObservation.ts'),
    fromRepo('packages/protocol/src/auth/recoveryKey.ts'), fromRepo('packages/protocol/src/rpc/methods.ts'),
    fromRepo('packages/tests/src/testkit/timing.ts'), fromRepo('packages/protocol/src/machines/processes/machineProcessesV1.ts'),
    fromRepo('packages/protocol/src/plugins/ui/currentUiContext.ts'),
    fromRepo('apps/cli/src/cloud/decodeJwtPayload.ts'),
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

async function checkScopedAboutCommand({ page, cli, message, calls }) {
    const more = page.getByTestId('session-info-about-more');
    const aboutResources = page.getByTestId('session-info-resources');
    const transcript = page.getByTestId('markdown-enriched-run').getByText(message, { exact: true });
    const scopedCalls = () => calls.filter(method => method === RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1).length;
    const memory = /\d+(?:[.,]\d+)?\s+[KMGT]iB/u;

    await expect(aboutResources).toContainText(memory, { timeout: 90_000 });
    assert(scopedCalls() > 0, 'Expanded About opened a scoped watch');
    await more.click();
    await expect(aboutResources).toHaveCount(0);
    await expect(transcript).toBeVisible();
    const collapsedAt = scopedCalls();
    // Use the same observation window as the hidden Resources demand control.
    await sleep(26_000);
    assert.equal(scopedCalls(), collapsedAt);
    await more.click();
    await expect(aboutResources).toContainText(memory);
    await expect.poll(scopedCalls).toBeGreaterThan(collapsedAt);
    await expect(transcript).toBeVisible();

    const invoke = (actionId, input) => cli(actionId, ['actions', 'invoke', actionId,
        '--input-json', JSON.stringify(input), '--yes', '--server-id', home.origin]);
    const read = await invoke('ui.current_context.read', {});
    assert(read.ok, `Current UI context read failed with ${read.error?.code}`);
    const commands = CurrentUiContextSnapshotV1Schema.parse(read.data).commands
        .filter(command => command.title === 'Resources');
    assert.equal(commands.length, 1, 'The expanded About leaf exposed one scoped Resources command');
    const opened = await invoke('ui.current_context.command.invoke', { commandId: commands[0].id });
    assert(opened.ok, `Mounted Resources command failed with ${opened.error?.code}`);
    await expect(page.getByTestId('session-resources')).toBeVisible();
    await expect(transcript).toBeVisible();
    console.info('Signed About collapse retired its watch and the scoped command preserved the transcript');
}

function sessionResourcesUrl(sessionId) {
    const url = new URL(`/session/${sessionId}`, app);
    url.search = new URLSearchParams({ serverId, right: 'resources', happier_hmr: '0' });
    return url;
}

function firstProcessRow(page) {
    return page.getByTestId('session-resources')
        .getByTestId(/^machine-processes-row-p:[A-Za-z0-9_-]+(?::cell)?$/u).first();
}

async function checkCoverAndWarming({ page, cli, sessionId, machineId, warmingSelection, calls, viewport }) {
    const url = sessionResourcesUrl(sessionId);
    url.searchParams.set('details', 'file');
    url.searchParams.set('path', 'AGENTS.md');
    await page.setViewportSize({ ...viewport, width: 1760 });
    const document = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    assert.ok(document?.ok());
    const details = page.getByTestId('multi-pane-details-docked').or(page.getByTestId('multi-pane-details-overlay'));
    const resources = page.getByTestId('session-resources');
    const row = firstProcessRow(page);
    await expect(details).toBeVisible({ timeout: 90_000 });
    await expect(row).toBeVisible({ timeout: 90_000 });
    const rowId = await row.getAttribute('data-testid');
    const scopedCalls = () => calls.filter(method => method === RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1).length;
    assert(scopedCalls() > 0, 'Uncovered Resources used a scoped watch');
    await page.setViewportSize({ ...viewport, width: 900 });
    await expect(details).toBeVisible();
    await expect(resources).toBeHidden();
    const coveredAt = scopedCalls();
    await sleep(26_000);
    assert.equal(scopedCalls(), coveredAt);
    await page.setViewportSize({ ...viewport, width: 1760 });
    await expect(resources.getByTestId(rowId)).toBeVisible();
    await expect.poll(scopedCalls).toBeGreaterThan(coveredAt);

    const target = { machineId, serverId, sessionId };
    const owner = await cli('warming-owned-members', ['session', 'actions', 'execute', sessionId,
        'machines.processes.list', '--input-json', JSON.stringify({ ...target, scope: 'happier', view: 'tree' })]);
    assert(owner.ok, `Finite owner failed with ${owner.error?.code}`);
    const tree = MachineProcessesListResultV1Schema.parse(owner.data.result);
    const members = tree.owners?.find(owner => owner.owner.kind === 'session' && owner.owner.sessionId === sessionId)?.members ?? [];
    assert(members.length > 0, 'Warming fixture needs live proof of the selected members');
    await writeFile(warmingSelection, ['-', ...members.map(member => member.pid)].join(' '));
    const cpu = resources.getByTestId('session-resources-cpu');
    const memory = resources.getByTestId('session-resources-memory');
    await expect(cpu.getByText('Measuring…', { exact: true })).toBeVisible({ timeout: 90_000 });
    await expect(memory).toContainText(/\d+(?:[.,]\d+)?\s+[KMGT]iB/u);
    await writeFile(warmingSelection, '');
    await expect(cpu.getByText(/^\d[\d.,]*\s*%$/u)).toBeVisible({ timeout: 90_000 });
    console.info('Details cover retired scoped demand and CPU warming recovered with Memory still present');
}

async function checkReadFailedRetry({ browser, page, cli, sessionId, machineId, readFailure, authSnapshot, viewport }) {
    const document = await page.goto(sessionResourcesUrl(sessionId).href, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    assert.ok(document?.ok());
    const owner = await cli('unavailable-finite-owner', ['session', 'actions', 'execute', sessionId,
        'machines.processes.list', '--input-json', JSON.stringify({ machineId, serverId, sessionId, view: 'session-summary' })]);
    assert(owner.ok, `Finite owner failed with ${owner.error?.code}`);
    const receipt = MachineProcessesListResultV1Schema.parse(owner.data.result);
    assert.equal(receipt.kind, 'session-summary');
    assert.equal(receipt.result.state, 'unavailable');
    assert.equal(receipt.result.reason, 'read_failed');
    const card = page.getByTestId('session-resources').getByTestId('machine-processes-error');
    await expect(card).toBeVisible({ timeout: 90_000 });
    await card.getByText('Technical details', { exact: false }).first().click();
    const code = card.getByTestId('machine-processes-error-details-code');
    await expect(code).toHaveText('read_failed');
    const retry = card.getByTestId('machine-processes-retry');
    await expect(retry).toBeVisible();

    const passive = await browser.newContext({ viewport });
    try {
        const settings = await passive.newPage();
        await installAuthBootstrapStorageSnapshot(settings, authSnapshot);
        await checkPassiveAsk({ page: settings, machineId, calls: observeBrowserMachineRpcCalls(settings) });
        await expect(code).toHaveText('read_failed');
    } finally {
        await passive.close();
    }

    await unlink(readFailure);
    await retry.click();
    await expect(firstProcessRow(page)).toBeVisible({ timeout: 90_000 });
    console.info('Passive Ask used no demand during a live read_failed state and Retry restored the process');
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
async function prepareMachine(directory) {
    const cliHomeDir = join(directory, 'home');
    const releaseFile = join(directory, 'release');
    await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, 'AGENTS.md'), '# Disposable Session Resources fixture\n');
    const shim = await createIsolatedFakeClaudeControlShim({ testDir: join(directory, 'provider'),
        scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: releaseFile, captureEnvironmentKeys: [] });
    const cli = (label, args, stdin) => runCliJson({
        testDir: directory, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin, label, args: [...args, '--json'], stdin, env: process.env,
        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    });
    return { directory, cliHomeDir, releaseFile, shim, cli };
}
/** Pair a real daemon, then create a Session on it that holds a live runner. */
async function admitMachine({ directory, cliHomeDir, shim, cli }, { auth, terminal, env = {} }) {
    const login = await cli('pair', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
        JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(auth.accountSigningSeed) } }));
    assert.ok(login.ok && typeof login.data?.machineId === 'string', 'Recovery pairing returned a Machine');
    const { machineId } = login.data;
    const daemon = await startTestDaemon({ testDir: directory, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env: {
        ...process.env, ...env, CI: '1', HOME: cliHomeDir, HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home.origin,
        HAPPIER_WEBAPP_URL: app.origin, HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: directory, HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1', HAPPIER_CLAUDE_PATH: shim.executablePath,
        HAPPIER_CLAUDE_CONFIG_DIR: shim.configDir,
    } });
    daemons.push(daemon);
    const created = await cli('create-session', ['session', 'create', '--path', directory, '--machine-id', machineId,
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
    return { directory, cli, daemon, machineId, sessionId, message };
}
const machine = await prepareMachine(testDir);
const { cli, shim } = machine;
const partial = values['partial-observation'];
const workflowStop = values['workflow-stop-resume'];
assert(!(workflowStop && values['selected-stop-resume']), 'Choose a single selected Stop carrier');
const selectedStop = values['selected-stop-resume'] || workflowStop;
const passiveAsk = values['passive-ask'];
const scopedAbout = values['scoped-about-command'];
const coverAndWarming = values['cover-and-warming'];
const readFailedRetry = values['read-failed-retry'];
const coldReopen = values['cold-encrypted-reopen']
    ? await import('./fixtures/session-encrypted-cold-open.mjs') : null;
const journey = values['ship-journey'] ? await import('./fixtures/session-resources-journey.mjs') : null;
assert([scopedAbout, selectedStop, partial, passiveAsk, coverAndWarming, readFailedRetry, coldReopen, journey, values['background-cdp-url']]
    .filter(Boolean).length <= 1, 'Choose one Resources replay mode');
const warmingSelection = coverAndWarming ? join(testDir, 'warming-procfs') : null;
const readFailure = readFailedRetry ? join(testDir, 'fail-procfs') : null;
if (coverAndWarming || readFailedRetry) assert.equal(process.platform, 'linux', 'The replay controls Linux procfs');
const nativeReadingFixture = coverAndWarming || readFailedRetry ? {
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import', new URL('./fixtures/session-resources-procfs.mjs', import.meta.url).href]
        .filter(Boolean).join(' '),
    ...(warmingSelection ? { HAPPIER_TEST_RESOURCES_PROCFS_SELECTION: warmingSelection } : {}),
    ...(readFailure ? { HAPPIER_TEST_RESOURCES_PROCFS_READ_FAILURE: readFailure } : {}),
} : null;
if (warmingSelection) await writeFile(warmingSelection, '');
if (partial) {
    assert.equal(process.platform, 'linux', 'The partial observation fixture controls Linux procfs');
    assert(!values['background-cdp-url'], 'Use a fresh Chromium context for the partial observation');
}
const secondMachine = journey ? await prepareMachine(join(testDir, 'second')) : null;
const daemons = [];
let browser;
let auth;
// An Account whose erasure fails can still be retired after this process ends.
const erasureAuthFile = join(testDir, 'erasure-auth.json');
let failure;
const cleanupFailures = [];
try {
    auth = await createTestAuth(home.origin);
    await writeFile(erasureAuthFile, JSON.stringify(auth, (_key, value) => value instanceof Uint8Array ? [...value] : value), { mode: 0o600 });
    const accountId = readAccountIdFromToken(auth.token);
    assert.match(accountId, /^[0-9a-f-]{36}$/u);
    console.info('Disposable Account provisioned', { accountId, serverId });
    if (coldReopen) await coldReopen.seedPredecessorSessions({ home: home.origin, auth, path: testDir });
    const withoutMachine = journey ? await journey.seedSessionsWithoutMachine({ home: home.origin, auth, path: testDir }) : null;
    ({ auth } = await createPqEnrolledTestAccount(home.origin, serverId, auth));
    const partialFixture = partial ? await preparePartialResourcesFixture(testDir, shim.executablePath) : null;
    const terminal = selectedStop
        ? { mode: 'tmux', tmux: { sessionName: `sr-${randomUUID().slice(0, 8)}`, isolated: true, tmpDir: join(testDir, 'tmux') } }
        : { mode: 'plain' };
    if (selectedStop) await mkdir(terminal.tmux.tmpDir, { mode: 0o700 });
    const first = await admitMachine(machine, { auth, terminal, env: { ...partialFixture?.env, ...nativeReadingFixture } });
    const { machineId, sessionId, message } = first;
    const second = secondMachine ? await admitMachine(secondMachine, { auth, terminal }) : null;
    if (readFailure) await writeFile(readFailure, '');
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
    for (const phone of backgroundCdpUrl || partial || selectedStop || passiveAsk || scopedAbout || nativeReadingFixture || coldReopen || journey
        ? [false] : [false, true]) {
        const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
        const context = backgroundCdpUrl ? browser.contexts()[0] : await browser.newContext({ viewport, hasTouch: phone, isMobile: phone });
        const page = backgroundCdpUrl ? context.pages()[0] : await context.newPage();
        if (backgroundCdpUrl) {
            assert.equal(page.url(), 'about:blank', 'Use a disposable headed browser');
            await page.setViewportSize(viewport);
        }
        // The signed App learns its exact descriptor from Home.
        const authSnapshot = buildAuthBootstrapStorageSnapshot({ serverUrl: home.origin,
            serverIdentityId: serverId, mode: 'dataKey', auth, storageScope: '' });
        await installAuthBootstrapStorageSnapshot(page, authSnapshot);
        if (journey) {
            await context.close();
            await journey.checkResourcesJourney({ browser, app, serverId, authSnapshot, first, second, withoutMachine, expect });
            continue;
        }
        if (coldReopen) {
            await coldReopen.reopenEncryptedSessionFromLibrary({ page, app, serverId, sessionId, message, expect });
            await context.close();
            continue;
        }
        const calls = observeBrowserMachineRpcCalls(page);
        if (warmingSelection || readFailure) {
            if (warmingSelection) await checkCoverAndWarming({ page, cli, sessionId, machineId, warmingSelection, calls, viewport });
            else await checkReadFailedRetry({ browser, page, cli, sessionId, machineId, readFailure, authSnapshot, viewport });
            await context.close();
            continue;
        }
        if (passiveAsk) await checkPassiveAsk({ page, machineId, calls });
        const about = new URL(phone ? `/session/${sessionId}/info` : `/session/${sessionId}`, app);
        about.searchParams.set('serverId', serverId);
        about.searchParams.set('happier_hmr', '0');
        if (!phone) about.searchParams.set('right', 'info');
        const document = await page.goto(about.href, { waitUntil: 'domcontentloaded', timeout: 180_000 });
        assert.ok(document?.ok(), 'The retained App served the Session route');
        await page.getByTestId('session-info-about-more').click({ timeout: 180_000 });
        if (scopedAbout) await checkScopedAboutCommand({ page, cli, message, calls });
        else await page.getByTestId('session-info-resources').click();
        const resources = page.getByTestId('session-resources');
        const row = firstProcessRow(page);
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
        ...[machine, secondMachine].filter(Boolean).map(({ releaseFile }) => () => writeFile(releaseFile, '')),
        ...daemons.map(daemon => () => daemon.stop()), async () => {
            if (!auth) return;
            const authorization = token => ({ authorization: `Bearer ${token}` });
            const erase = token => fetch(new URL('/v1/auth/account/delete', home), { method: 'POST',
                headers: { ...authorization(token), 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: 'DELETE' }) });
            let { token } = auth;
            let erased = await erase(token);
            if (erased.status === 403) {
                ({ token } = await createTestAccountRecoveryAuth(home.origin, auth, 'ml-dsa-65'));
                erased = await erase(token);
            }
            for (let retry = 0; erased.status === 503 && retry < 4; retry += 1) {
                await sleep(15_000);
                erased = await erase(token);
            }
            const former = await fetch(new URL('/v1/account/profile', home), { headers: authorization(auth.token) });
            assert.equal(erased.status, 200, `Account erasure answered ${erased.status}: ${await erased.text()}`);
            assert.equal(former.status, 401);
            await unlink(erasureAuthFile);
            console.info('Disposable Account erased and former credential refused');
        }, () => browser?.close(),
    ]) {
        try { await cleanup(); } catch (error) { cleanupFailures.push(error); }
    }
}
if (cleanupFailures.length > 0) console.error('Fixture cleanup', ...cleanupFailures);
if (failure) throw failure;
if (cleanupFailures.length > 0) process.exitCode = 1;
