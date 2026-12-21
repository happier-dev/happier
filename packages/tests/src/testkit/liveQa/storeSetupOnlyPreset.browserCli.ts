import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from '@playwright/test';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
} from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { MachinePresetWireOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';

import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../auth';
import { startTestDaemon } from '../daemon/daemon';
import { fetchMachineIdentities } from '../machineIdentity';
import { runCliJson } from '../uiE2e/cliJson';

const profilePath = '/v1/account/profile';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'check-config': { type: 'boolean' },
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
        checkOnly: values['check-config'] === true };
}

async function replay(config: ReturnType<typeof configuration>) {
    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'happier-store-setup-only-'));
    const cliHome = join(testDir, 'cli');
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
    let auth: TestSigningAuth | undefined;
    let step = 'create a disposable Account';
    try {
        const provisioned = await createTestAuth(config.home, { allowPlain: true });
        auth = provisioned;
        const recovery = formatRecoveryKey(provisioned.accountSigningSeed);
        await writeFile(join(testDir, 'recovery'), recovery, { mode: 0o600 });
        const recovered = await createTestAccountRecoveryAuth(config.home, provisioned);
        auth = recovered;
        step = 'sign in the source CLI through Account recovery';
        const login = await runCliJson({
            testDir, cliHomeDir: cliHome, serverUrl: config.home, webappUrl: config.app, env: process.env,
            label: 'setup-only-auth', args: ['auth', 'login', '--secrets-json-stdin', '--json'],
            stdin: JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }),
            timeoutMs: null, launchOptions: { preferSourceEntrypoint: true },
        });
        if (!login.ok) {
            console.error(JSON.stringify({ step, code: login.error?.code }));
            assert(login.ok);
        }
        step = 'read the disposable Account Profile';
        const ownProfile = await fetch(new URL(profilePath, config.home), {
            headers: { Authorization: `Bearer ${recovered.token}` }, redirect: 'error',
        });
        assert.equal(ownProfile.status, 200);
        const { id: accountId } = await ownProfile.json();
        assert(typeof accountId === 'string' && accountId);

        async function readPresets(action: 'machines.presets.list', id?: never): Promise<ReturnType<typeof MachinePresetWireOutputSchemasV1['machines.presets.list']['parse']>>;
        async function readPresets(action: 'machines.presets.get', id: string): Promise<ReturnType<typeof MachinePresetWireOutputSchemasV1['machines.presets.get']['parse']>>;
        async function readPresets(action: 'machines.presets.list' | 'machines.presets.get', id?: string) {
            const result = await runCliJson({
                testDir, cliHomeDir: cliHome, serverUrl: config.home, webappUrl: config.app, env: process.env,
                label: action, args: ['actions', 'invoke', action, '--input-json',
                    JSON.stringify({ homeId: config.homeId, ...(id ? { id } : {}) }), '--json'], timeoutMs: null,
                launchOptions: { preferSourceEntrypoint: true },
            });
            assert(result.ok, `Signed ${action} refused: ${result.error?.code ?? 'unknown'}`);
            const data = result.data as { execution?: { result: unknown } } | undefined;
            return MachinePresetWireOutputSchemasV1[action].parse(data?.execution?.result ?? data);
        }
        step = 'read the initial signed Account preset list';
        const initialPresets = await readPresets('machines.presets.list');
        assert(initialPresets.kind === 'listed' && initialPresets.presets.length === 0);
        step = 'enroll a disposable Machine for the Software declaration';
        const daemonEnv: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SERVER_URL: config.home, HAPPIER_WEBAPP_URL: config.app,
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' };
        delete daemonEnv.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID;
        daemon = await startTestDaemon({ testDir, happyHomeDir: cliHome, requireMachineControlReady: true, env: daemonEnv });
        const machines = await fetchMachineIdentities({ baseUrl: config.home, token: recovered.token });
        assert.equal(machines.length, 1);

        step = 'mount the recovery door in the shared App';
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        };
        await open(`/?${new URLSearchParams({ server: config.home })}`);
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        step = 'mount the manual recovery field';
        const manual = visible('restore-open-manual');
        const input = visible('restore-manual-secret-input');
        await manual.or(input).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        const signedProfile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === profilePath
                && response.request().method() === 'GET' && response.status() === 200;
        }, { timeout: 90_000 });
        void signedProfile.catch(() => {});
        await input.fill(recovery);
        step = 'submit recovery and receive the signed Profile in the Browser';
        await visible('restore-manual-submit').click();
        await signedProfile;
        step = 'match the signed Account in Settings';
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();

        step = 'open Google Chrome from the actual Discover Software shelf';
        await open('/plugins?view=discover');
        await visible('store.discover.directory.chrome.add.add').click();
        step = 'confirm the exact Chrome listing header';
        await visible('store.software.listing.header').getByText('Google Chrome', { exact: true }).waitFor();
        step = 'open Add to a preset on the actual Chrome listing';
        const writes: string[] = [];
        page.on('request', request => {
            const url = new URL(request.url());
            if (url.origin !== config.home || request.method() !== 'POST') return;
            if (['/v1/machines/presets/create', '/v1/actions/machines.presets.create'].includes(url.pathname)) writes.push('preset-create');
            else if (/machines\.(setup\.apply|managed\.acquire)|deployments\.(publish|environments\.create)|secrets\.create/.test(url.pathname)) writes.push(url.pathname);
        });
        await visible('store.software.listing.addToPreset').click();
        step = 'choose New preset from the Chrome listing';
        await visible('store.software.listing.addToPreset.new').click();
        step = 'wait for the return control in the Store preset handoff';
        const cancel = visible('store.preset.new.cancel');
        await cancel.waitFor();
        step = 'read the mounted provider choices inside the preset handoff';
        const picker = visible('managed-picker');
        const providerState = page.getByTestId(/^managed-picker\.provisioners\./).filter({ visible: true })
            .or(visible('managed-picker.empty')).or(visible('managed-picker.unavailable')).first();
        await providerState.waitFor();
        const providerChoices = await picker.getByTestId(/^managed-picker\.provisioners\./).filter({ visible: true }).count();
        const setupOnly = visible('managed-picker.setup-only');
        const setupOnlyAvailable = await setupOnly.isVisible();
        step = 'cancel back to the exact listing and read signed presets again';
        await cancel.click();
        await visible('store.software.listing.addToPreset').waitFor();
        assert.deepEqual(await readPresets('machines.presets.list'), initialPresets);
        assert.deepEqual(writes, []);
        console.log(JSON.stringify({ journey: 'store-setup-only-preset', appSha: config.appSha,
            step: 'provider-picker-observed', providerChoices, setupOnlyAvailable, canCancel: true, writes }));
        step = 'offer a new setup-only preset without choosing a provider';
        assert(setupOnlyAvailable, 'New preset must offer the canonical provider-free setup editor');

        step = 'open the setup-only editor and verify it remains inert before saving';
        await visible('store.software.listing.addToPreset').click();
        await visible('store.software.listing.addToPreset.new').click();
        await setupOnly.click();
        step = 'read the seeded Chrome item from the native setup editor';
        const chromeSetup = visible('managed-config.setup.item.0');
        try {
            await chromeSetup.getByText('Google Chrome', { exact: true }).waitFor();
        } finally {
            console.log(JSON.stringify({ journey: 'store-setup-only-preset', appSha: config.appSha,
                step, path: new URL(page.url()).pathname, chromeItem: await chromeSetup.isVisible(),
                save: await visible('managed-config.create').isVisible(),
                cancel: await visible('managed-config.continuation-cancel').isVisible() }));
        }
        await visible('managed-config.continuation-cancel').waitFor();
        assert.deepEqual(writes, []);

        step = 'save the exact Chrome item through the existing preset writer';
        const name = 'QA Chrome setup';
        await visible('managed-config.receipt:rename').click();
        await visible('web-prompt-input').fill(name);
        await visible('web-prompt-confirm').click();
        step = 'submit the named setup-only preset and return to its listing';
        await visible('managed-config.create').click();
        await visible('store.software.listing.header').getByText('Google Chrome', { exact: true }).waitFor();
        await visible('store.software.listing.addToPreset').waitFor();
        assert.deepEqual(writes, ['preset-create']);

        step = 'read back the exact sealed setup through signed CLI';
        const listed = await readPresets('machines.presets.list');
        assert(listed.kind === 'listed' && listed.presets.length === 1);
        const [row] = listed.presets;
        const found = await readPresets('machines.presets.get', row.id);
        assert(found.kind === 'found');
        assert.equal(found.preset.id, row.id);
        assert.deepEqual(found.preset.owner, { kind: 'account', accountId });
        assert.equal(found.preset.controller, undefined);
        assert.equal(found.preset.controllerPoolId, undefined);
        const content = found.opened?.kind === 'opened' ? found.opened.content
            : found.preset.content.t === 'plain' ? found.preset.content.v : undefined;
        assert(content);
        assert.equal(content.name, name);
        assert.equal(content.launch, undefined);
        assert.deepEqual(content.setup?.items, [{
            kind: 'softwareRecipe',
            selection: { ref: { pluginId: 'happier.machine.recipes', recipeId: 'google-chrome', revision: '1' }, inputs: {} },
        }]);

        step = 'reopen the saved native preset with its Edit action';
        await open(`/settings/machines/presets/${encodeURIComponent(row.id)}?${new URLSearchParams({ serverId: config.homeId })}`);
        await visible('machine-preset.detail').getByText(name, { exact: true }).first().waitFor();
        await visible('machine-preset.edit').waitFor();
        await page.goBack({ waitUntil: 'domcontentloaded' });
        await visible('store.software.listing.addToPreset').or(visible('store.discover.directory.chrome.add.add')).first().waitFor();
        assert.deepEqual(writes, ['preset-create']);
        console.log(JSON.stringify({ journey: 'store-setup-only-preset', appSha: config.appSha,
            presetId: row.id, result: 'passed' }));
    } catch (error) {
        console.error(`Store setup-only preset observation stopped at ${step} (${error instanceof Error ? error.name : 'unknown error'})`);
        process.exitCode = 1;
    } finally {
        await browser?.close().catch(() => { console.error('Browser close failed.'); process.exitCode = 1; });
        await daemon?.stop().catch(() => { console.error('Disposable daemon stop failed.'); process.exitCode = 1; });
        try {
            if (auth) {
                const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
                const erase = () => fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, config.home), {
                    method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                });
                let response = await erase();
                if (response.status === 401 || response.status === 403) {
                    await response.body?.cancel();
                    const recovered = await createTestAccountRecoveryAuth(config.home, auth, 'ml-dsa-65');
                    headers.Authorization = `Bearer ${recovered.token}`;
                    response = await erase();
                }
                assert.equal(response.status, 200);
                assert.equal((await fetch(new URL(profilePath, config.home), { headers, redirect: 'error' })).status, 401);
                console.log('Disposable Account erased and former credential refused.');
            }
            await rm(testDir, { recursive: true, force: true });
        } catch {
            console.error(`Fixture cleanup failed. Private material retained at ${testDir}.`);
            process.exitCode = 1;
        }
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply a QA bed URL, Home URL, Home ID and the observed full App SHA.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Store setup-only preset configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
