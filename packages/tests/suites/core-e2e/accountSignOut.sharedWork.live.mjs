import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude.ts';
import { fetchAccountId, setUsername, addFriend } from '../../src/testkit/socialFriends.ts';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '../../../protocol/src/auth/accountSignIns.ts';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '../../../protocol/src/clientCompatibility/accountStoredContentCompatibilityV1.ts';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '../../../protocol/src/sessions/control/contract.ts';
import { expect } from '@playwright/test';
import { chromium } from 'playwright';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata.ts';
import { createTestAccountRecoveryAuth, createTestTerminalAuth, createTestAuth } from '../../src/testkit/auth.ts';
import { formatRecoveryKey } from '../../../protocol/src/auth/recoveryKey.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';
import { startHttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy.ts';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort.ts';
import { startServerLight } from '../../src/testkit/process/serverLight.ts';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook.ts';

// Run from the repository root with the workspace source runtime and a shared App URL.
const app = new URL(process.argv[2]).origin;
const fixtureDir = await mkdtemp(join(tmpdir(), 'happier-shared-work-home-'));
const port = await reserveAvailablePort();
const proxy = await startHttpRequestRecordingProxy({ targetBaseUrl: 'http://127.0.0.1:' + port });
console.log(JSON.stringify({ launched: 'disposable real Home source fixture', logs: fixtureDir }));
const fixture = await startServerLight({
    testDir: fixtureDir, port, dbProvider: 'sqlite', startupTimeoutMs: 180_000,
    extraEnv: {
        NODE_OPTIONS: withWorkspaceSourceRuntime(process.env).NODE_OPTIONS,
        HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
        HAPPIER_PUBLIC_SERVER_URL: proxy.baseUrl,
        HAPPIER_CANONICAL_SERVER_URL: proxy.baseUrl,
        HAPPIER_WEBAPP_URL: app,
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
    },
}).catch(async error => { await proxy.stop(); throw error; });
const home = proxy.baseUrl;
const features = await fetch(new URL('/v1/features', home));
assert.equal(features.status, 200);
const identity = (await features.json()).capabilities?.serverIdentity?.serverIdentityId;
assert.ok(identity);
const consumer = new URL(app);
consumer.searchParams.set('server', home);
consumer.searchParams.set('happier_hmr', '0');
console.log(JSON.stringify({ home, identity, app }));
const out = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));
const wait = { timeout: 90_000 };
const flags = ['--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', 'apps/cli/src/index.ts'];
let temp;
let browser;
let page;
const pageErrorKinds = new Set();
let stage = 'Home preflight';

function run(executable, args, settings = {}) {
    const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'pipe'], env: settings.env ?? process.env });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    const errors = [];
    child.stderr.on('data', chunk => errors.push(chunk));
    child.stdin.on('error', () => {});
    child.stdin.end(settings.stdin);
    const settled = Promise.race([
        once(child, 'close').then(([exit]) => ({ exit, output: () => Buffer.concat(chunks).toString('utf8') })),
        once(child, 'error').then(([error]) => { throw error; }),
    ]);
    void settled.catch(() => {});
    return { child, settled, output: () => Buffer.concat(chunks).toString('utf8'),
        errors: () => Buffer.concat(errors).toString('utf8') };
}
const cliEnv = dir => ({
    CI: '1', FORCE_COLOR: '0', HAPPIER_HOME_DIR: dir,
    HAPPIER_ACTIVE_SERVER_ID: '', HAPPIER_SERVER_URL: home, HAPPIER_PUBLIC_SERVER_URL: home, HAPPIER_LOCAL_SERVER_URL: home,
    HAPPIER_WEBAPP_URL: consumer.origin, HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(), TSX_TSCONFIG_PATH: 'apps/cli/tsconfig.json',
});
const local = (dir, args, stdin) => run(process.execPath, [...flags, ...args], { env: { ...process.env, ...cliEnv(dir) }, stdin });
const request = (pathname, token, body) => fetch(new URL(pathname, home), {
    headers: { ...(token ? { authorization: `Bearer ${token}`, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), redirect: 'error',
});
const status = async token => (await request('/v1/account/profile', token)).status;
function envelope(output, check) {
    const lines = output.split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
        if (!lines[index].trimStart().startsWith('{')) continue;
        for (let end = index; end < lines.length; end += 1) {
            let item;
            try { item = JSON.parse(lines.slice(index, end + 1).join('\n')); } catch { continue; }
            if (check(item)) return item;
            break;
        }
    }
    return null;
}
const defaultHomeSignIn = ['auth', 'recovery-key', 'login', '--secrets-json-stdin', '--json'];
const safeCode = value => typeof value === 'string' && /^[a-z0-9_]{1,90}$/.test(value) ? value : undefined;
const erase = [];
async function persistErasureCredentials() {
    const file = join(temp, 'erasure-credentials.json');
    await writeFile(file + '.next', JSON.stringify({ home, tokens: erase }), { mode: 0o600 });
    await rename(file + '.next', file);
}
let daemon;
const route = pathname => {
    const url = new URL(consumer);
    url.pathname = pathname;
    return url.href;
};
const navigate = async (target, pathname) => {
    const document = await target.goto(route(pathname), { waitUntil: 'domcontentloaded', ...wait });
    if (document?.status() !== 200) out('App document refusal', { status: document?.status() });
    assert.equal(document?.status(), 200);
};
const mount = async auth => {
    const target = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page = target;
    target.setDefaultTimeout(wait.timeout);
    target.on('pageerror', error => pageErrorKinds.add(error.name));
    await installAuthBootstrapStorageSnapshot(target, buildAuthBootstrapStorageSnapshot({
        auth, mode: 'tokenOnly', storageScope: 'default', serverIdentityId: identity, serverUrl: home,
    }));
    await navigate(target, '/');
    return target;
};

try {
    const [health, features] = await Promise.all([request('/ready'), request('/v1/features')]);
    assert.deepEqual([health.status, features.status, (await features.json()).capabilities?.serverIdentity?.serverIdentityId], [200, 200, identity]);
    out(stage, { home: identity, ready: 200 });
    stage = 'independent custodian and Guest sign-ins';
    temp = await mkdtemp(join(tmpdir(), 'happier-shared-work-'));
    out('owned fixture directory', { directory: temp });
    const workspace = join(temp, 'workspace');
    await mkdir(workspace);
    async function provision() {
        const original = await createTestAuth(home, { allowPlain: true });
        const index = erase.push(original.token) - 1;
        await persistErasureCredentials();
        const auth = await createTestAccountRecoveryAuth(home, original);
        const encryption = await request('/v1/account/encryption', auth.token);
        assert.equal((await encryption.json()).mode, 'plain');
        erase[index] = auth.token;
        await persistErasureCredentials();
        return auth;
    }
    const custodian = await provision();
    const guestAccount = await provision();
    const retained = await createTestAccountRecoveryAuth(home, guestAccount);
    erase[erase.length - 1] = retained.token;
    await persistErasureCredentials();
    assert.notEqual(guestAccount.token, retained.token);
    const [ownerId, guestId] = await Promise.all([fetchAccountId(home, custodian.token), fetchAccountId(home, guestAccount.token)]);
    assert.notEqual(ownerId, guestId);
    const suffix = randomUUID().slice(0, 10);
    const guestName = 'ads_guest_' + suffix;
    await Promise.all([setUsername(home, custodian.token, 'ads_owner_' + suffix), setUsername(home, retained.token, guestName)]);
    await addFriend(home, custodian.token, guestId);
    await addFriend(home, retained.token, ownerId);
    out(stage, { separateAccounts: true, separateGuestSignIns: true });

    stage = 'start owned development daemon';
    const ownerCli = join(temp, 'custodian');
    const input = JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(custodian.accountSigningSeed) } });
    stage = 'custodian CLI enrollment on the shared Home';
    const enrolled = await local(ownerCli, defaultHomeSignIn, input).settled;
    const enrolledResult = envelope(enrolled.output(), value => typeof value?.ok === 'boolean');
    out(stage, { cliExit: enrolled.exit, ok: enrolledResult?.ok, code: safeCode(enrolledResult?.error?.code ?? enrolledResult?.code) });
    assert.equal(enrolled.exit, 0);
    const machineId = enrolledResult?.data?.machineId;
    assert.ok(machineId);
    stage = 'custodian daemon registers presence';
    daemon = local(ownerCli, ['daemon', 'start-sync']);
    const machineReady = async () => {
        const response = await request('/v1/machines', custodian.token);
        if (response.status !== 200) { out('custodian Machine inventory unavailable', { status: response.status }); return false; }
        const payload = await response.json();
        const rows = Array.isArray(payload) ? payload : payload.machines ?? [];
        return rows.some(row => row.id === machineId && row.active === true);
    };
    await Promise.race([expect.poll(machineReady, wait).toBe(true), daemon.settled.then(({exit}) => {
        if (stage === 'custodian daemon registers presence') {
            const output = daemon.output() + daemon.errors();
            const known = ['MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND','Machine registration failed','already running','auth_invalid','startup failed','Auth failed','EADDRINUSE'];
            out('custodian daemon exit before readiness', { exit, signals: known.filter(marker => output.includes(marker)) });
        }
        throw new Error('Owned daemon exited before readiness');
    })]);
    out(stage, { ready: true });
    stage = 'custodian grants Full Machine access';
    const sharePath = '/v1/machines/' + machineId + '/access';
    const share = await fetch(new URL(sharePath, home), {
        method: 'PUT',
        headers: { authorization: 'Bearer ' + custodian.token, 'content-type': 'application/json',
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
        body: JSON.stringify({ principal: { kind: 'account', accountId: guestId }, level: 'admin', accessClass: 'full' }),
    });
    const mutation = await share.json();
    out(stage, { http: share.status, outcome: safeCode(mutation.kind), code: safeCode(mutation.code) });
    assert.equal(share.status, 200);
    assert.equal(mutation.kind, 'saved');
    const shareRead = await request(sharePath, custodian.token);
    const audience = (await shareRead.json()).grants.find(row => row.principal?.accountId === guestId)?.audience;
    assert.equal(audience?.find(member => member.accountId === guestId)?.readiness, 'ready');

    const leaving = guestAccount;
    assert.notEqual(leaving.token, retained.token);
    stage = 'start hosted work from the recorded Guest Account sign-in';
    const guestCli = join(temp, 'guest');
    await mkdir(guestCli);
    const now = Date.now();
    const launchInput = {
        executionTarget: { serverId: identity, machineId },
        directory: { kind: 'path', path: workspace },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        permissionMode: 'read-only', approvalProfileId: null,
        configuration: {
            mode: { value: null, updatedAtMs: now },
            model: { value: null, updatedAtMs: now, selectionSource: 'explicit' },
            permissionIntent: { value: 'read-only', updatedAtMs: now },
            options: {},
        },
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    };
    const bornAfter = proxy.entries().at(-1)?.id ?? 0;
    const began = await run(process.execPath, [...flags.slice(0, 3),
        fileURLToPath(new URL('./accountSignOut.sharedWorkGuestStart.fixture.mjs', import.meta.url))
    ], { env: { ...process.env, ...cliEnv(guestCli) },
        stdin: JSON.stringify({ home, identity, guestId, token: leaving.token, launchInput }) }).settled;
    const launchResult = envelope(began.output(), item => typeof item?.ok === 'boolean');
    out(stage, { cliExit: began.exit, ok: launchResult?.ok, code: safeCode(launchResult?.code),
        status: safeCode(launchResult?.status), phase: safeCode(launchResult?.phase) });
    assert.equal(began.exit, 0);
    const sessionId = launchResult?.sessionId;
    assert.ok(sessionId, 'The requester Action must return its actual created Session');
    const guestBearer = 'Bearer ' + leaving.token;
    const birth = proxy.entries().filter(entry => entry.id > bornAfter && entry.method === 'POST'
        && new URL(entry.path, home).pathname === '/v1/sessions'
        && entry.statusCode === 200 && entry.headers.authorization === guestBearer);
    assert.ok(birth.length > 0, 'The real worker must create its Session with the originating sign-in');
    out('observed actual worker birth with the leaving Guest sign-in', { requests: birth.length });
    stage = 'open the same Guest sign-in on the mounted shared App';
    browser = await chromium.launch({ headless: true });
    page = await mount(leaving);
    const { metadata } = await readDecryptedSessionMetadataV2({ baseUrl: home, token: leaving.token, sessionId, accountEncryptionMode: 'plain' });
    assert.equal(metadata.machineId, machineId);
    const sessionUrl = new URL('/v2/sessions/' + sessionId, home);
    sessionUrl.searchParams.set('projection', SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION);
    const session = async token => (await fetch(sessionUrl, { headers: {
        authorization: 'Bearer ' + token,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
    }})).status;
    const before = await Promise.all([session(leaving.token), session(retained.token)]);
    assert.deepEqual(before, [200, 200]);
    out(stage, { activeGuest: before[0], retainedGuest: before[1], differentMachineCustodian: true });

    stage = 'cancel current-device sign-out with work on a shared Machine';
    await navigate(page, '/settings/account');
    const logout = page.getByTestId('settings-account-logout');
    await expect(logout).toBeVisible(wait);
    await logout.click();
    const cancel = page.getByTestId('actions.confirmation-review.decision-reject');
    await expect(cancel).toBeVisible(wait);
    await cancel.click();
    assert.equal(await session(leaving.token), 200);
    out(stage, { sharedWorkStillReachesHome: 200 });

    stage = 'confirm current-device sign-out and observe the next Home request';
    await logout.click();
    const [revoked] = await Promise.all([
        page.waitForResponse(response => response.url() === new URL(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, home).href
            && response.request().method() === 'POST', wait),
        page.getByTestId('actions.confirmation-review.decision-approve').click(),
    ]);
    const result = await Promise.all([session(leaving.token), session(retained.token), status(custodian.token), machineReady()]);
    out(stage, { signOut: revoked.status(), hostedGuestNextRequest: result[0], retainedGuest: result[1],
        custodian: result[2], custodianMachineReady: result[3] });
    assert.equal(revoked.status(), 200);
    assert.equal((await revoked.json()).status, 'signed_out');
    assert.deepEqual(result, [401, 200, 200, true]);
} catch (error) {
    const route = page ? new URL(page.url()).pathname.replace(/\/[a-z0-9_-]{20,}(?=\/|$)/ig, '/:id') : undefined;
    out('journey failed', { stage, error: error.name, route, pageErrorKinds: [...pageErrorKinds] });
    process.exitCode = 1;
} finally {
    await browser?.close().catch(() => { out('browser cleanup failed'); process.exitCode ||= 2; });
    let allErased = true;
    for (const token of [...erase].reverse()) {
        try {
            const deleted = await request('/v1/auth/account/delete', token, { confirmation: 'DELETE' });
            const formerProfile = await status(token);
            out('disposable Account erasure', { status: deleted.status, formerProfile });
            if (deleted.status !== 200 || formerProfile !== 401) {
                allErased = false;
                process.exitCode ||= 2;
            }
        } catch (error) {
            allErased = false;
            out('disposable Account erasure failed', { error: error.name });
            process.exitCode ||= 2;
        }
    }
    if (daemon?.child.exitCode === null && daemon?.child.signalCode === null) {
        daemon.child.kill();
        await daemon.settled;
    }
    try {
        await proxy.stop();
    } finally {
        await fixture.stop();
        out('disposable Source Home stopped');
    }
    if (temp && allErased) {
        async function unlockFixtureDirectories(directory) {
            await chmod(directory, 0o700);
            for (const entry of await readdir(directory, { withFileTypes: true })) {
                if (entry.isDirectory()) await unlockFixtureDirectories(join(directory, entry.name));
            }
        }
        await unlockFixtureDirectories(temp);
        await rm(temp, { recursive: true, force: true });
    }
}
