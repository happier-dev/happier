import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium, type Response } from '@playwright/test';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
    AccountErasureResponseV1Schema,
} from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries/registryActionsV1';
import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../auth.ts';
import { startTestDaemon } from '../daemon/daemon.ts';
import { fetchMachineIdentities } from '../machineIdentity.ts';
import { runCliJson } from '../uiE2e/cliJson.ts';
import { fillSecretField } from '../uiE2e/fillSecretField.ts';

const sourceId = 'builtin:claude-plugins';
const itemId = 'figma';
const pinnedCommit = '43a06ff1738935ad5c3d9b0437b5373aaf45cdc3';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, frames: { type: 'string' }, 'directory-only': { type: 'boolean' }, 'desktop-light-only': { type: 'boolean' }, 'check-config': { type: 'boolean' },
    } });
    const origin = (value: string | undefined) => {
        const url = new URL(value ?? '');
        assert.equal(url.href, url.origin + '/');
        assert(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)));
        return url.origin;
    };
    const homeId = values['home-id'] ?? '';
    const appSha = values['app-sha'] ?? '';
    assert.match(homeId, /^srv_[A-Za-z0-9_-]+$/);
    assert.match(appSha, /^[a-f0-9]{40}$/i);
    return { app: origin(values['bed-url']), home: origin(values['home-url']), homeId, appSha,
        frames: values.frames, directoryOnly: values['directory-only'] === true, desktopLightOnly: values['desktop-light-only'] === true, checkOnly: values['check-config'] === true };
}

async function replay(config: ReturnType<typeof configuration>) {
    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'happier-store-machine-plugin-'));
    const cliHomeDir = join(testDir, 'cli');
    const env: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SERVER_URL: config.home, HAPPIER_WEBAPP_URL: config.app,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' };
    delete env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID;
    let auth: TestSigningAuth | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const daemons: Awaited<ReturnType<typeof startTestDaemon>>[] = [];
    let step = 'create a signed disposable Account';
    const cli = (args: string[], stdin?: string, homeDir = cliHomeDir) => runCliJson({
        testDir, cliHomeDir: homeDir, serverUrl: config.home, webappUrl: config.app, env, args, stdin,
        label: randomUUID(), timeoutMs: null, launchOptions: { preferSourceEntrypoint: true },
    });
    try {
        const features = await fetch(new URL('/v1/features', config.home), { redirect: 'error' });
        assert.equal(features.status, 200);
        assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, config.homeId);
        auth = await createTestAuth(config.home, { allowPlain: true });
        const recovery = formatRecoveryKey(auth.accountSigningSeed);
        await writeFile(join(testDir, 'recovery'), recovery, { mode: 0o600 });
        auth = await createTestAccountRecoveryAuth(config.home, auth);
        const profile = await fetch(new URL('/v1/account/profile', config.home), {
            headers: { Authorization: `Bearer ${auth.token}` }, redirect: 'error',
        });
        assert.equal(profile.status, 200);
        const accountId = (await profile.json()).id;
        assert(accountId);

        step = 'enroll two independent signed Machines';
        const machineHomeDirs = config.frames ? [cliHomeDir] : [cliHomeDir, join(testDir, 'other-cli')];
        const machineIds: string[] = [];
        for (const [index, homeDir] of machineHomeDirs.entries()) {
            const login = await cli(['auth', 'login', '--secrets-json-stdin', '--json'],
                JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }), homeDir);
            assert(login.ok);
            if (config.frames) break;
            daemons.push(await startTestDaemon({
                testDir: join(testDir, `daemon-${index}`), happyHomeDir: homeDir, requireMachineControlReady: true, env,
            }));
            const machines = await fetchMachineIdentities({ baseUrl: config.home, token: auth.token });
            const added = machines.filter(machine => !machineIds.includes(machine.id));
            assert.equal(added.length, 1);
            machineIds.push(added[0]!.id);
        }

        step = 'read the exact native Registry selection and signed plugin inventories';
        const signed = await cli(['registries', 'items', 'read', '--kind', 'plugin', '--source-id', sourceId,
            '--item-id', itemId, '--json']);
        assert(signed.ok);
        const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(signed.data);
        assert.equal(item.summary.sourceId, sourceId);
        assert.equal(item.summary.itemId, itemId);
        assert(item.payload.kind === 'plugin' && 'git' in item.payload);
        assert.equal(new URL(item.payload.git.locator).hostname, 'github.com');
        assert.equal(new URL(item.payload.git.locator).pathname.replace(/\.git$/, ''), '/figma/mcp-server-guide');
        assert.equal(item.payload.git.ref, pinnedCommit);
        const inventories = async () => Promise.all(machineIds.map(async (machineId, index) => {
            const reply = await cli(['actions', 'invoke', 'plugins.list', '--machine-id', machineId,
                '--input-json', JSON.stringify({ projection: 'summary' }), '--json'], undefined, machineHomeDirs[index]);
            const data = reply.data as { ok?: boolean; kind?: string; plugins?: unknown[]; pendingChanges?: unknown[] };
            assert(reply.ok && data?.ok && data.kind === 'plugins_list' && Array.isArray(data.plugins)
                && Array.isArray(data.pendingChanges), 'Signed plugin inventory was unavailable');
            return { plugins: data.plugins, pendingChanges: data.pendingChanges };
        }));
        const before = await inventories();
        console.log(JSON.stringify({ transition: 'signed-native-plugin-pin', sourceId, itemId,
            pin: pinnedCommit, accountId, machineIds }));

        step = 'recover that same Account in one phone Browser';
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'commit', timeout: 90_000 });
        };
        const reads = (response: Response, path: string, method: string) => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === path && response.request().method() === method;
        };
        await open(`/?${new URLSearchParams({ server: config.home })}`);
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        const manual = visible('restore-open-manual');
        const recoveryInput = visible('restore-manual-secret-input');
        await manual.or(recoveryInput).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        await fillSecretField(recoveryInput, recovery, 'the recovery key');
        const signedProfile = page.waitForResponse(response => reads(response, '/v1/account/profile', 'GET') && response.status() === 200);
        void signedProfile.catch(() => {});
        await visible('restore-manual-submit').click();
        await signedProfile;
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();

        step = 'open the same source-qualified native Plugin listing in Store';
        let installWrites = 0;
        page.on('request', request => {
            const url = new URL(request.url());
            if (request.method() !== 'GET' && /(?:^|\/)plugins\.install(?:$|\/)/.test(url.pathname)) installWrites++;
        });
        const selection = { type: 'registryItem', kind: 'plugin', sourceId, itemId };
        await open(`/plugins/listing?${new URLSearchParams({ selection: JSON.stringify(selection) })}`);
        const header = visible('settings.plugins.listing.header');
        await header.getByText(item.summary.title, { exact: true }).waitFor();
        await header.getByText('Claude plugins', { exact: true }).waitFor();
        const consent = visible('settings.plugins.listing.consent');
        await consent.waitFor();
        assert.match(await consent.innerText(), /figma\/mcp-server-guide/);
        assert.match(await consent.innerText(), new RegExp(pinnedCommit.slice(0, 7)));

        if (config.frames) {
            await mkdir(config.frames, { recursive: true });
            const directoryId = 'settings.plugins.marketplace.discover';
            const discoverRows = visible(directoryId).locator('[data-testid^="settings.plugins.marketplace.entry."]').filter({ visible: true });
            const sizes = config.desktopLightOnly ? [[1440, 900]] : [[1440, 900], [390, 844]];
            const themes = config.desktopLightOnly ? ['light'] as const : ['light', 'dark'] as const;
            const viewOrder = config.directoryOnly ? ['directory'] as const : ['listing', 'directory'] as const;
            for (const view of viewOrder) {
                step = `mount the native Plugin ${view}`;
                if (view === 'directory') {
                    await visible('settings.plugins.listing.crumb.browse').click();
                    await page.waitForURL(url => url.pathname === '/plugins' && url.searchParams.get('view') === 'browse');
                    await visible(directoryId).waitFor();
                    await discoverRows.first().waitFor().catch(async error => {
                        const status = page.getByTestId(`${directoryId}.status`).first();
                        console.log(JSON.stringify({ transition: 'plugin-browse-state',
                            directory: await visible(directoryId).isVisible(), rows: await discoverRows.count(),
                            status: await status.isVisible() ? await status.innerText() : null }));
                        throw error;
                    });
                }
                const landmark = view === 'listing' ? header : visible(directoryId);
                for (const [width, height] of sizes) {
                    await page.setViewportSize({ width, height });
                    for (const theme of themes) {
                        step = `capture the native Plugin ${view} at ${width} in ${theme}`;
                        await page.emulateMedia({ colorScheme: theme });
                        await landmark.waitFor();
                        if (view === 'directory') {
                            await discoverRows.first().waitFor();
                            if (width === 1440) {
                                await page.getByText('Store', { exact: true }).filter({ visible: true }).first().waitFor();
                                await page.getByText('Discover', { exact: true }).filter({ visible: true }).first().waitFor();
                                await page.getByText('Updates', { exact: true }).filter({ visible: true }).first().waitFor();
                            }
                        }
                        await page.mouse.move(0, 0);
                        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                        assert.equal(await page.locator('[data-testid^="settings.plugins.marketplace.entry."]:hover').count(), 0);
                        const frame = `plugin-${view}-${width}-${theme}.png`;
                        await page.screenshot({ path: join(config.frames, frame), animations: 'disabled' });
                        console.log(JSON.stringify({ transition: 'plugin-family-frame', frame, width, height, theme, view,
                            appSha: config.appSha, sourceId, itemId, pin: pinnedCommit }));
                    }
                }
            }
            assert.equal(installWrites, 0);
            return;
        }

        step = 'open the mounted Install on Machine picker';
        const picker = visible('settings.plugins.listing.installOn.chip');
        await picker.click();
        const pickerList = visible('settings.plugins.listing.installOn.picker-list');
        await pickerList.waitFor();
        const options = machineIds.map(machineId =>
            visible(`settings.plugins.listing.installOn.picker-option:${machineId}`));
        step = 'match the two exact signed Machine IDs in the listing picker';
        await Promise.all(options.map(option => option.waitFor()));
        await options[1]!.click();
        await pickerList.waitFor({ state: 'hidden' });
        await picker.click();
        await options[1]!.waitFor();
        const selected = options[1]!;
        assert((await selected.getAttribute('aria-selected')) === 'true'
            || (await selected.getAttribute('aria-checked')) === 'true',
        'The picker did not retain the chosen Machine');
        await page.keyboard.press('Escape');
        await pickerList.waitFor({ state: 'hidden' });
        console.log(JSON.stringify({ transition: 'exact-machines-in-picker', chosenMachine: machineIds[1] }));

        step = 'open Install on Machines from that exact consent';
        await visible('settings.plugins.listing.installOnMachines').click();
        const choose = visible('settings.plugins.installOnMachines.choose');
        await choose.waitFor();
        step = 'select both exact Machines in the consent sheet';
        for (const machineId of machineIds) {
            const choice = visible(`settings.plugins.installOnMachines.target.${machineId}`);
            await choice.waitFor();
            assert.equal(await choice.getAttribute('role'), 'switch');
            if (await choice.getAttribute('aria-checked') !== 'true') await choice.click();
            assert.equal(await choice.getAttribute('aria-checked'), 'true');
        }
        step = 'dismiss the phone consent sheet before it admits an install';
        await visible('settings.plugins.installOnMachines.submit').waitFor();
        await visible('modal-card-close').click();
        await choose.waitFor({ state: 'hidden' });
        await consent.waitFor();
        assert.equal(installWrites, 0);
        assert.deepEqual(await inventories(), before);
        console.log(JSON.stringify({ journey: 'store-machine-plugin-consent', appSha: config.appSha,
            homeId: config.homeId, sourceId, itemId, pin: pinnedCommit, machineIds, installWrites,
            signedInventoryUnchanged: true, phase: 'choose-and-cancel', result: 'passed' }));
    } catch (error) {
        console.error(`Store Machine Plugin replay stopped at ${step}`, error instanceof Error ? error.message.split('\n')[0] : '');
        process.exitCode = 1;
    } finally {
        const failures: string[] = [];
        await browser?.close().catch(() => failures.push('close Browser'));
        for (const daemon of daemons.reverse()) await daemon.stop().catch(() => failures.push('stop disposable daemon'));
        let accountErased = !auth;
        if (auth) {
            const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
            try {
                const erase = () => fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, config.home), {
                    method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                });
                let erased = await erase();
                if (erased.status === 401 || erased.status === 403) {
                    await erased.body?.cancel();
                    auth = await createTestAccountRecoveryAuth(config.home, auth, 'ml-dsa-65');
                    headers.Authorization = `Bearer ${auth.token}`;
                    erased = await erase();
                }
                assert.equal(erased.status, 200);
                const outcome = AccountErasureResponseV1Schema.parse(await erased.json());
                assert.equal((await fetch(new URL('/v1/account/profile', config.home), { headers, redirect: 'error' })).status, 401);
                accountErased = outcome.status === 'deleted';
                console.log(JSON.stringify({ transition: 'account-retirement', status: outcome.status, formerCredential: 401 }));
                if (!accountErased) failures.push('confirm terminal Account erasure');
            } catch {
                failures.push('verify disposable Account erasure');
            }
        }
        if (accountErased) await rm(testDir, { recursive: true, force: true }).catch(() => failures.push('remove owned scratch'));
        else console.error(`Private fixture retained for cleanup at ${testDir}`);
        if (failures.length) {
            console.error(`Store Machine Plugin cleanup still owed: ${failures.join(', ')}`);
            process.exitCode = 1;
        }
    }
}

const config = configuration();
if (!config.checkOnly) await replay(config);
