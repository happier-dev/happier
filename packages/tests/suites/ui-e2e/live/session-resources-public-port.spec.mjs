import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../../../src/testkit/auth.ts';
import { startTestDaemon } from '../../../src/testkit/daemon/daemon.ts';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../../src/testkit/fakeClaude.ts';
import { resolveCliTestLaunchSpec } from '../../../src/testkit/process/cliLaunchSpec.ts';
import { waitFor } from '../../../src/testkit/timing.ts';
import { runCliJson } from '../../../src/testkit/uiE2e/cliJson.ts';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { MachineProcessesListResultV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';

const { values } = parseArgs({ options: {
    help: { type: 'boolean' }, home: { type: 'string' }, app: { type: 'string' }, 'home-revision': { type: 'string' }, port: { type: 'string' },
} });
if (values.help) {
    console.info('Usage: session-resources-public-port.spec.mjs --home=<HTTPS URL> --app=<HTTPS URL> --home-revision=<SHA> --port=<reserved port>');
    process.exit(0);
}
const { chromium } = createRequire(import.meta.url)('@playwright/test');
const home = new URL(values.home);
const app = new URL(values.app);
assert.equal(home.protocol, 'https:');
assert.equal(app.protocol, 'https:');
assert.match(values['home-revision'], /^[a-f0-9]{40}$/u, 'Pass the observed loaded Home revision');
const port = Number(values.port);
assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Pass the reserved canary port');
const features = await fetch(new URL('/v1/features', home));
assert.equal(features.status, 200);
const config = await features.json();
const serverId = config.homeConnectionDescriptor?.homeServerIdentityId;
assert.match(serverId, /^srv_[\w-]+$/u);
assert.equal(config.features?.localServices?.publicPreview?.enabled, true, 'Use an owned Home with the public preview feature and durable audit sink');
console.info('Public Port bed', { home: home.origin, serverId, revision: values['home-revision'] });

const testDir = await mkdtemp(join(tmpdir(), 'happier-resources-public-port-'));
const cliHomeDir = join(testDir, 'home');
const releaseFile = join(testDir, 'release');
await mkdir(cliHomeDir, { mode: 0o700 });
await writeFile(join(testDir, 'AGENTS.md'), '# Disposable public preview fixture\n');
const env = { ...process.env, CI: '1', HAPPIER_SESSION_AUTOSTART_DAEMON: '0' };
const cliLaunchSpec = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
const cli = (label, args, stdin) => runCliJson({
    testDir, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin, label, args: [...args, '--json'], stdin, env, cliLaunchSpec,
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
});
const execFileAsync = promisify(execFile);

// A public link carries a bearer capability. Capture signed replies in memory so the normal CLI artifact writer never persists the URL.
async function executeSigned(label, args) {
    const { stdout } = await execFileAsync(cliLaunchSpec.command, [...cliLaunchSpec.args, ...args, '--json'], {
        cwd: cliLaunchSpec.cwd, env: { ...env, ...cliLaunchSpec.env, HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home.origin,
            HAPPIER_WEBAPP_URL: app.origin, HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_VARIANT: 'dev' },
    }).catch(error => ({ stdout: error.stdout ?? '' }));
    for (const line of stdout.trim().split('\n').reverse()) {
        let answer;
        try { answer = JSON.parse(line); } catch { continue; }
        if (typeof answer?.ok !== 'boolean' || typeof answer.kind !== 'string') continue;
        assert(answer.ok, `${label} refused (${answer.error?.code ?? 'unknown'})`);
        return answer.data?.result ?? answer.data;
    }
    assert.fail(`${label} did not return a signed result`);
}

const accountRequest = (token, path, init) => fetch(new URL(path, home), {
    ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
});

let auth;
let daemon;
let browser;
let cleanupTerminal;
let cleanupExposure;
let failure;
const cleanupFailures = [];
try {
    auth = await createTestAuth(home.origin);
    const profile = await accountRequest(auth.token, '/v1/account/profile');
    assert.equal(profile.status, 200);
    const { id: accountId } = await profile.json();
    assert.match(accountId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu);
    console.info('Disposable Account created', { accountId, serverId });
    ({ auth } = await createPqEnrolledTestAccount(home.origin, serverId, auth));
    const paired = await cli('pair', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
        JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(auth.accountSigningSeed) } }));
    assert(paired.ok && typeof paired.data?.machineId === 'string');
    const { machineId } = paired.data;
    const shim = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'provider'),
        scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: releaseFile, captureEnvironmentKeys: [] });
    daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, cliLaunchSpec, env: {
        ...env, HOME: cliHomeDir, HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home.origin, HAPPIER_WEBAPP_URL: app.origin,
        HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: testDir,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        HAPPIER_CLAUDE_PATH: shim.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: shim.configDir,
    } });
    const created = await cli('create-session', ['session', 'create', '--path', testDir, '--machine-id', machineId,
        '--agent', 'claude', '--permission-mode', 'read-only', '--terminal-json', '{"mode":"plain"}']);
    assert(created.ok && typeof created.data?.session?.id === 'string');
    const sessionId = created.data.session.id;
    const action = (id, input) => executeSigned(id, ['session', 'actions', 'execute', sessionId, id, '--input-json', JSON.stringify(input)]);
    const settle = async result => {
        if (result.kind !== 'approval_request_created') return result;
        const decision = await action('approval.request.decide', { artifactId: result.artifactId, decision: 'approve' });
        assert(decision.status === 'executed' && decision.execution?.ok === true, 'The signed decision executed successfully');
        return decision.execution.result;
    };

    const canary = randomUUID();
    const content = join(testDir, 'http-fixture');
    await mkdir(content);
    await writeFile(join(content, 'index.html'), canary);
    const bound = { machineId, serverId, sessionId };
    const terminal = await settle(await action('machines.terminal.open', {
        ...bound, cwd: testDir, terminalKey: 'public-port-canary',
        launch: { kind: 'shell_command', command: `python3 -u -m http.server ${port} --bind 127.0.0.1 --directory http-fixture` },
    }));
    assert(terminal.ok && typeof terminal.terminalId === 'string');
    cleanupTerminal = async () => settle(await action('machines.terminal.close', { machineId, serverId, terminalId: terminal.terminalId }));
    const canaryLocal = async () => {
        const response = await fetch(`http://127.0.0.1:${port}/`).catch(() => null);
        return response?.ok === true && (await response.text()).trim() === canary;
    };
    await waitFor(canaryLocal, { context: 'Selected Terminal serves the canary on loopback' });
    await executeSigned('Services inventory refresh', ['services', 'inventory', 'refresh', '--machine-id', machineId]);
    const readListener = async () => {
        const observation = MachineProcessesListResultV1Schema.parse(await action('machines.processes.list', {
            ...bound, scope: 'happier', view: 'tree',
        }));
        const owner = observation.owners.find(row => row.owner.kind === 'terminal' && row.owner.terminalId === terminal.terminalId);
        return owner?.members.flatMap(member => member.level === 'proven' ? (member.ports ?? [])
            .filter(entry => entry.port === port).map(entry => ({ pid: member.pid, born: member.startedAtMs, ref: member.ref, entryId: entry.inventoryEntryId })) : [])[0];
    };
    let listener;
    await waitFor(async () => Boolean(listener = await readListener()), {
        context: 'Processes projects the exact proven Terminal listener', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
    });
    const registered = await settle(await action('localServices.preview.openOrCreate', { machineId, sessionId, inventoryEntryId: listener.entryId }));
    const previewId = registered.preview?.resource?.previewId;
    assert.equal(typeof previewId, 'string');
    const target = { machineId, sessionId, previewId };
    const readExposures = async () => (await settle(await action('localServices.publicPreview.status', target))).exposures;
    const revoke = async exposureId => settle(await action('localServices.publicPreview.revoke', { ...target, exposureId }));
    assert.equal((await readExposures()).length, 0);
    const pending = await action('localServices.publicPreview.create', { ...target, mode: 'secret_link', ttlMs: 300_000 });
    if (pending.exposure?.exposureId) cleanupExposure = () => revoke(pending.exposure.exposureId);
    assert.equal(pending.kind, 'approval_request_created');
    assert.equal((await readExposures()).length, 0, 'Pending Ask has no public effect');
    const { exposure } = await settle(pending);
    assert(typeof exposure?.exposureId === 'string');
    const { exposureId } = exposure;
    cleanupExposure = () => revoke(exposureId);
    const active = (await readExposures()).find(row => row.exposureId === exposureId && row.state === 'active');
    assert(active && URL.canParse(active.publicUrl), 'The signed owner read the active HTTPS preview');
    const publicAddress = new URL(active.publicUrl);
    assert(publicAddress.protocol === 'https:' && publicAddress.origin !== home.origin, 'Public Port serves on a separate HTTPS origin');
    browser = await chromium.launch();
    const page = await browser.newPage();
    const anonymousRead = async () => {
        try {
            const response = await page.goto(publicAddress.href, { waitUntil: 'domcontentloaded' });
            return response?.ok() === true && (await page.locator('body').innerText()).trim() === canary;
        } catch { return false; }
    };
    await waitFor(anonymousRead, { context: 'Anonymous Chromium reads the exact public canary' });
    const revoked = await revoke(exposureId);
    assert.equal(revoked.exposureId, exposureId);
    assert(Number.isInteger(revoked.revokedAt) && revoked.revokedAt < exposure.expiresAt, 'Revoke settled before TTL');
    cleanupExposure = undefined;
    assert(!(await readExposures()).some(row => row.exposureId === exposureId && row.state === 'active'));
    assert.equal(await anonymousRead(), false, 'The anonymous browser loses access after revoke');
    assert.deepEqual(await readListener(), listener, 'The exact local Terminal listener remains');
    assert.equal(await canaryLocal(), true, 'The local canary continues serving');
    console.info('Signed publish, anonymous read and signed revoke passed', { exposureId, terminalId: terminal.terminalId });
} catch (error) {
    failure = error;
} finally {
    for (const [label, cleanup] of [
        ['public exposure', () => cleanupExposure?.()], ['Terminal', () => cleanupTerminal?.()], ['browser', () => browser?.close()],
        ['provider release', () => writeFile(releaseFile, '')], ['daemon', () => daemon?.stop()], ['disposable Account', async () => {
            if (!auth) return;
            const erase = token => accountRequest(token, '/v1/auth/account/delete', {
                method: 'POST', body: JSON.stringify({ confirmation: 'DELETE' }),
            });
            let response = await erase(auth.token);
            if (response.status === 401 || response.status === 403) {
                const current = await createTestAccountRecoveryAuth(home.origin, auth, 'ml-dsa-65')
                    .catch(() => createTestAccountRecoveryAuth(home.origin, auth));
                response = await erase(current.token);
            }
            const former = await accountRequest(auth.token, '/v1/account/profile');
            if (response.status === 503 && former.status === 200) {
                response = await erase(auth.token);
            }
            const formerStatus = response.ok && former.status === 200 ? (await accountRequest(auth.token, '/v1/account/profile')).status : former.status;
            assert.equal(response.status, 200);
            assert.equal(formerStatus, 401);
            console.info('Disposable Account erased and former credential refused');
        }],
    ]) {
        try { await cleanup(); } catch { cleanupFailures.push(label); }
    }
}
if (cleanupFailures.length > 0) console.error('Fixture cleanup failed', cleanupFailures);
if (failure) throw failure;
if (cleanupFailures.length > 0) process.exitCode = 1;
