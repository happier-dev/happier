import assert from 'node:assert/strict';
import { once } from 'node:events';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';

import { STORAGE_INVENTORY_READ_ACTION_ID_V1, StorageInventoryV1Schema } from '@happier-dev/protocol';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { formatHappierDataBytes } from '../../../../plugin-ui/src/presentation/data/formatBytes.ts';

import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../../../src/testkit/auth.ts';
import { seedCliAuthForTestAccount } from '../../../src/testkit/cliAuth.ts';
import { startTestDaemon } from '../../../src/testkit/daemon/daemon.ts';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { runCliJson } from '../../../src/testkit/uiE2e/cliJson.ts';
import { seedDismissedPendingSetupIntent } from '../../../src/testkit/uiE2e/pendingSetupIntent.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

// Run in a named QA unit against an admitted Home and an existing managed Chromium seat.
const { values } = parseArgs({ options: { app: { type: 'string' }, home: { type: 'string' }, 'app-asset': { type: 'string' } } });
const app = new URL(values.app);
const home = new URL(values.home);
const cdpUrl = process.env.HAPPIER_QA_BROWSER_CDP;
assert.equal(app.href, `${app.origin}/`);
assert.equal(home.href, `${home.origin}/`);
assert.match(cdpUrl ?? '', /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/?$/u);

const title = 'Storage QA Notes';
const fixtures = [
    { name: 'alpha', text: 'Alpha note '.repeat(60) },
    { name: 'beta', text: 'Beta note '.repeat(78) },
];
const pluginId = name => `local.storage-qa-${name}`;
const label = name => `${pluginId(name)}/notes`;

function pluginSource({ name, text }) {
    // Both plugins write the same row and Collection ids through separate admitted Collection handles.
    return `
import { rename, watch, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

const notes = defineAccountCollection({
    id: 'notes', schemaVersion: 1,
    schema: defineProtocolObject({ id: defineProtocolString(), text: defineProtocolString() }, { policy: 'closed' }),
    rowIdField: 'id', identityFields: [], serverReadable: ['id'], indexes: [],
});
export const { manifest, activate, collectionMigrations } = definePlugin({
    id: ${JSON.stringify(pluginId(name))}, version: '0.1.0', displayName: ${JSON.stringify(title)},
    runtime: { apiVersion: 1 }, entrypoints: { daemon: './dist/index.js', development: './src/index.ts' },
    accountCollections: { notes },
    hostAccess: { required: [{ id: 'fixture-storage', capability: 'storage.account',
        reason: 'Write a disposable QA note with its Account.', scope: { enabled: true } }], optional: [] },
    backgroundServices: [{
        declaration: { id: 'fixture-note', placement: 'daemon', activation: 'continuous' },
        async runner({ services, signal }) {
            const folder = process.env.HAPPIER_STORAGE_QA_FIXTURE;
            if (!folder || !services.storage.account) throw new Error('Storage QA fixture context unavailable.');
            const collection = services.storage.account.collection(notes);
            const name = ${JSON.stringify(name)};
            const id = 'disposable-note';
            const commands = watch(folder, { signal });
            const read = () => collection.get(id, { signal });
            async function record(command, row) {
                const target = join(folder, name + '-' + command);
                const temporary = target + '.tmp';
                await writeFile(temporary, JSON.stringify(row && { text: row.value.text, revision: row.revision }), { mode: 0o600 });
                await rename(temporary, target);
            }
            const row = await read() ?? await collection.put({ id, text: ${JSON.stringify(text)} }, { expectedRevision: 'absent', signal });
            await record('written', row);
            for await (const { filename, eventType } of commands) {
                if (eventType !== 'rename') continue;
                if (filename === name + '-remove') {
                    const prior = await read();
                    if (prior) await collection.forget(id, { expectedRevision: prior.revision, signal });
                    await record('removed', await read());
                }
                if (filename === name + '-inspect') await record('inspected', await read());
            }
        },
    }],
});
`;
}

const testDir = await mkdtemp(join(tmpdir(), 'happier-storage-account-collections-'));
const cliHomeDir = join(testDir, 'cli');
const commands = join(testDir, 'commands');
await mkdir(commands, { mode: 0o700 });
let signer;
let signingMode = 'ed25519';
let daemon;
let browser;
let context;

async function waitForResult(file, command) {
    const watcher = watch(commands);
    const child = daemon.proc.child;
    const stopObservation = new AbortController();
    const exited = child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve('exit') : once(child, 'exit', { signal: stopObservation.signal }).then(() => 'exit', error => {
            if (!stopObservation.signal.aborted) throw error;
        });
    try {
        let event = once(watcher, 'change');
        if (command) await writeFile(join(commands, command), 'run', { mode: 0o600 });
        for (;;) {
            const data = await readFile(join(commands, file), 'utf8').catch(error => {
                if (error.code === 'ENOENT') return null;
                throw error;
            });
            if (data) return JSON.parse(data);
            assert.notEqual(await Promise.race([event, exited]), 'exit', `The daemon exited while waiting for ${file}`);
            event = once(watcher, 'change');
        }
    } finally {
        watcher.close();
        stopObservation.abort();
    }
}

try {
    const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
    assert.equal(features.status, 200);
    const { homeServerIdentityId } = HomeConnectionDescriptorV1Schema.parse((await features.json()).homeConnectionDescriptor);
    const account = await createTestAuth(home.origin);
    signer = account;
    const enrollment = await createPqEnrolledTestAccount(home.origin, homeServerIdentityId, account);
    signer = enrollment.auth;
    signingMode = 'ml-dsa-65';
    const { serverId } = await seedCliAuthForTestAccount({
        mode: 'dataKey', auth: enrollment.terminal, cliHome: cliHomeDir, serverUrl: home.origin,
        expectedHomeServerIdentityId: homeServerIdentityId,
    });
    const repoRoot = repoRootDir();
    const cliLaunchSpec = {
        command: process.execPath, cwd: repoRoot,
        args: ['--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', './apps/cli/src/index.ts'],
        env: { TSX_TSCONFIG_PATH: join(repoRoot, 'apps/cli/tsconfig.runtime.json') },
    };
    const cliEnv = { PATH: process.env.PATH, HAPPIER_STORAGE_QA_FIXTURE: commands, HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' };
    daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, env: cliEnv, cliLaunchSpec, requireMachineControlReady: true });
    async function cli(name, args) {
        const result = await runCliJson({ label: name, testDir, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin,
            env: cliEnv, cliLaunchSpec, args: [...args, '--json'] });
        assert.equal(result.ok, true, name);
        return result.data;
    }
    const invoke = (name, actionId, input) => cli(name, ['actions', 'invoke', actionId, '--server-id', serverId, '--input-json', JSON.stringify(input), '--yes']);
    let betaOriginal;
    for (const fixture of fixtures) {
        const name = `storage-qa-${fixture.name}`;
        const path = join(testDir, name);
        await cli(`scaffold ${name}`, ['plugins', 'create', path]);
        await writeFile(join(path, 'src', 'index.ts'), pluginSource(fixture));
        const proposed = await cli(`install ${name}`, ['plugins', 'install', path, '--dev']);
        if (proposed.kind === 'approval_request_created') {
            assert.equal(proposed.actionId, 'plugins.install');
            const { artifactId } = proposed;
            const review = await invoke(`review ${name}`, 'approval.request.get', { artifactId });
            assert.equal(review.artifactId, artifactId);
            assert.equal(review.request.actionId, 'plugins.install');
            const reviewedOperand = JSON.stringify(review.request);
            assert.ok(reviewedOperand.includes(JSON.stringify(path)));
            assert.ok(reviewedOperand.includes(pluginId(fixture.name)));
            const decision = await invoke(`approve ${name}`, 'approval.request.decide', { artifactId, decision: 'approve' });
            assert.equal(decision.status, 'executed');
        }
        const written = await waitForResult(`${fixture.name}-written`);
        assert.equal(written.text, fixture.text);
        if (fixture.name === 'beta') betaOriginal = written;
    }
    async function inventory(name) {
        const output = StorageInventoryV1Schema.parse(await invoke(name, STORAGE_INVENTORY_READ_ACTION_ID_V1, { kinds: ['pluginCollections'] }));
        return output.page.items.filter(row => row.location.kind === 'pluginCollection' && row.location.pluginId.startsWith('local.storage-qa-'));
    }
    const before = await inventory('before removal');
    assert.equal(before.length, 2);
    assert.notEqual(before[0].storedSizeBytes, before[1].storedSizeBytes);

    browser = await chromium.connectOverCDP(cdpUrl);
    context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const accountStorage = page.getByTestId('storage:account');
    const storagePage = new URL('/settings/storage', app);
    storagePage.searchParams.set('server', home.origin);
    storagePage.searchParams.set('happier_hmr', '0');
    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
        serverUrl: home.origin, serverIdentityId: homeServerIdentityId, storageScope: '', mode: 'dataKey', auth: signer,
    }));
    await seedDismissedPendingSetupIntent(page, '', { serverUrl: home.origin, serverIdentityId: homeServerIdentityId });
    const requests = [];
    let phase = 'desktop List';
    // A request belongs to the step that sent it, however late its reply.
    const sentIn = new WeakMap();
    page.on('request', request => sentIn.set(request, phase));
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.origin === app.origin && (url.pathname === values['app-asset'] || url.pathname.startsWith('/_expo/static/js/web/index-'))) {
            console.log(JSON.stringify({ asset: url.pathname, status: response.status() }));
        }
        if (url.origin !== home.origin || !['/v1/artifacts/storage/usage', '/v1/plugins/availability/materializations/read'].includes(url.pathname)) return;
        const request = response.request();
        requests.push({ phase: sentIn.get(request), route: url.pathname, method: request.method(), status: response.status(), ms: Math.round(request.timing().responseStart) });
    });
    const row = name => page.getByTestId(`storage:item:pluginCollections-${label(name)}`);
    const map = page.getByTestId('storage:map');
    const size = new Map();
    for (const { name } of fixtures) {
        const item = before.find(candidate => candidate.location.pluginId === pluginId(name));
        assert.equal(item?.location.collectionId, 'notes');
        assert.ok(item.storedSizeBytes > 0);
        size.set(name, formatHappierDataBytes(item.storedSizeBytes, { kind: 'storage' }));
    }

    async function openStorage() {
        await page.goto(storagePage.href, { waitUntil: 'commit' });
        await accountStorage.waitFor({ timeout: 90_000 });
    }
    async function assertInstalledRows() {
        for (const { name } of fixtures) {
            // The Home's census carries no name for a local-folder plugin, so its Collection shows its own id.
            await expect(row(name)).toHaveAccessibleName(new RegExp(label(name)), { timeout: 30_000 });
            await expect(row(name).getByText(label(name), { exact: true })).toBeVisible();
            await expect(row(name)).toContainText(size.get(name));
        }
    }

    await openStorage();
    await assertInstalledRows();
    assert.equal(requests.filter(request => request.phase === phase && request.route.endsWith('/usage')).length, 1);
    assert.equal(requests.filter(request => request.phase === phase && request.route.endsWith('/materializations/read')).length, 1);
    phase = 'Collections filter';
    const filter = page.getByTestId('storage:filter:pluginCollections');
    if (await filter.isVisible()) {
        await Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname === '/v1/artifacts/storage/usage'),
            filter.click(),
        ]);
    }
    await expect(map).toHaveCount(0);

    phase = 'desktop Map';
    await page.getByTestId('storage:shape:map').click();
    for (const { name } of fixtures) {
        const named = map.getByText(label(name), { exact: true });
        // The Map is a lazily loaded part of the page.
        await expect(named).toBeVisible({ timeout: 30_000 });
        await expect(named.locator('..')).toContainText(size.get(name));
    }
    assert.equal(requests.filter(request => request.phase === phase).length, 0);

    phase = 'phone List';
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(map).toHaveCount(0);
    await assertInstalledRows();
    assert.equal(await page.getByTestId('storage:shape:map').count(), 0);

    assert.equal(await waitForResult('alpha-removed', 'alpha-remove'), null);
    assert.deepEqual(await waitForResult('beta-inspected', 'beta-inspect'), betaOriginal);
    const after = await inventory('after removal');
    assert.deepEqual(after.filter(item => item.location.pluginId === pluginId('beta')),
        before.filter(item => item.location.pluginId === pluginId('beta')));
    assert.equal(after.find(item => item.location.pluginId === pluginId('alpha'))?.storedSizeBytes, 0);

    const proposed = await cli('uninstall Beta', ['plugins', 'uninstall', pluginId('beta')]);
    if (proposed.kind === 'approval_request_created') {
        assert.equal(proposed.actionId, 'plugins.uninstall');
        const { artifactId } = proposed;
        const review = await invoke('review Beta uninstall', 'approval.request.get', { artifactId });
        assert.equal(review.request.actionId, 'plugins.uninstall');
        assert.ok(JSON.stringify(review.request).includes(pluginId('beta')));
        const decision = await invoke('approve Beta uninstall', 'approval.request.decide', { artifactId, decision: 'approve' });
        assert.equal(decision.status, 'executed');
    }
    assert.deepEqual(await inventory('after uninstall'), after);

    phase = 'phone reload after uninstall';
    await openStorage();
    await expect(row('beta').getByText(label('beta'), { exact: true })).toBeVisible();
    await expect(row('beta')).toContainText(size.get('beta'));
    await expect(row('alpha').getByText(label('alpha'), { exact: true })).toBeVisible();
    await expect(row('alpha')).toContainText('0 B');
    await expect(row('beta').getByText(label('beta'), { exact: true })).toHaveCount(1);
    console.log(JSON.stringify({ retained: label('beta'), before: before.map(row => ({ location: row.location, bytes: row.storedSizeBytes })), requests }));
} finally {
    for (const [label, cleanup] of [
        ['Browser context close', () => context?.close()],
        ['Browser disconnect', () => browser?.close()],
        ['Disposable daemon stop', () => daemon?.stop()],
        ['Disposable Account erasure', async () => {
            if (!signer) return;
            const recovery = await createTestAccountRecoveryAuth(home.origin, signer, signingMode);
            const headers = { ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                authorization: `Bearer ${recovery.token}`, 'content-type': 'application/json' };
            const response = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, home), { method: 'POST', headers,
                body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }) });
            assert.equal(response.status, 200);
        }],
        ['Owned fixture directory removal', () => rm(testDir, { recursive: true, force: true })],
    ]) {
        try { await cleanup(); }
        catch { process.exitCode = 1; console.error(`${label} failed`); }
    }
}
