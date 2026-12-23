import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { REGISTRY_UPDATES_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../auth.ts';
import { startTestDaemon } from '../daemon/daemon.ts';
import { runCliJson } from '../uiE2e/cliJson.ts';
import { fillSecretField } from '../uiE2e/fillSecretField.ts';

const sourceId = 'builtin:mcp-registry';
const itemId = 'io.github.microsoft/playwright-mcp';
const oldVersion = '0.0.85';
const newVersion = '0.0.86';
const catalogPath = '/v1/account/entity-rows/mcp';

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
    const testDir = await mkdtemp(join(tmpdir(), 'happier-store-mcp-update-'));
    const cliHomeDir = join(testDir, 'cli');
    const env: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SERVER_URL: config.home, HAPPIER_WEBAPP_URL: config.app,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' };
    delete env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID;
    let auth: TestSigningAuth | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
    let step = 'create a signed disposable Account';
    const cli = (args: string[], stdin?: string) => runCliJson({
        testDir, cliHomeDir, serverUrl: config.home, webappUrl: config.app, env, args, stdin,
        label: randomUUID(), timeoutMs: null, launchOptions: { preferSourceEntrypoint: true },
    });
    try {
        const features = await fetch(new URL('/v1/features', config.home), { redirect: 'error' });
        assert.equal(features.status, 200);
        assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, config.homeId);
        auth = await createTestAccountRecoveryAuth(config.home, await createTestAuth(config.home, { allowPlain: true }));
        const recovery = formatRecoveryKey(auth.accountSigningSeed);
        await writeFile(join(testDir, 'recovery'), recovery, { mode: 0o600 });
        const profile = await fetch(new URL('/v1/account/profile', config.home), {
            headers: { Authorization: `Bearer ${auth.token}` }, redirect: 'error',
        });
        assert.equal(profile.status, 200);
        const accountId = (await profile.json()).id;
        assert(accountId);

        step = 'sign in the CLI and enroll the update-check Machine';
        const login = await cli(['auth', 'login', '--secrets-json-stdin', '--json'],
            JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }));
        assert(login.ok);
        daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env });

        step = 'recover that same Account in one phone Browser';
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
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

        step = 'save the real older registry version without enabling or starting the server';
        const selection = { type: 'registryItem', kind: 'mcpServer', sourceId, itemId, version: oldVersion };
        await open(`/plugins/listing?${new URLSearchParams({ selection: JSON.stringify(selection) })}`);
        await visible('mcp.add.detail.header').getByText(`v${oldVersion}`, { exact: true }).waitFor();
        const whereId = 'mcp.add.detail.where';
        const off = visible(`${whereId}:everywhere:off`);
        if (!await off.isVisible()) await visible(`${whereId}:sentence`).click();
        const selected = async () => (await Promise.all(['aria-checked', 'aria-selected', 'aria-pressed']
            .map(attribute => off.getAttribute(attribute)))).includes('true');
        if (!await selected()) await off.click();
        assert(await selected());
        const save = page.getByRole('button', { name: 'Add server', exact: true }).filter({ visible: true }).first();
        const [added] = await Promise.all([page.waitForResponse(response => reads(response, catalogPath, 'POST')), save.click()]);
        assert.equal(added.status(), 200);
        assert.equal((await added.json()).status, 'updated');
        await visible('mcp.add:open-added').click();
        await page.waitForURL(/\/settings\/mcp\/[^/?]+/);
        const serverPath = new URL(page.url()).pathname;
        const serverId = decodeURIComponent(serverPath.split('/').at(-1) ?? '');
        assert(serverId);
        const readSaved = async () => {
            const read = await cli(['actions', 'invoke', 'mcp.servers.read', '--input-json',
                JSON.stringify({ serverId }), '--json']);
            assert(read.ok);
            const saved = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.read'].parse(read.data);
            assert(saved.status === 'present');
            assert(saved.server.origin?.kind === 'registry');
            console.log(JSON.stringify({ transition: 'saved-registry-pin', sourceId: saved.server.origin.provenance.sourceId,
                itemId: saved.server.origin.provenance.itemId, ref: saved.server.origin.provenance.ref,
                upstream: saved.server.origin.upstream ?? null,
                bindingStates: saved.bindings.map(binding => binding.enabled) }));
            assert.equal(saved.server.origin.provenance.sourceId, sourceId);
            assert.equal(saved.server.origin.provenance.itemId, itemId);
            const pin = saved.server.origin.provenance.ref;
            assert(pin.kind === 'version');
            assert.equal(pin.version, oldVersion);
            assert(saved.bindings.every(binding => binding.enabled === false));
            return saved;
        };
        await readSaved();

        step = 'run Store Check now against the enrolled Machine and real registry';
        await open('/plugins?view=updates');
        const check = visible('store.updates.checkNow');
        const actionRoot = '/v1/actions/';
        const [checked] = await Promise.all([
            page.waitForResponse(response => reads(response, actionRoot + REGISTRY_UPDATES_CHECK_ACTION_ID_V1, 'POST')),
            check.click(),
        ]);
        assert.equal(checked.status(), 200);
        await check.getByText('Check now', { exact: true }).waitFor();
        step = 'read the finite check result from the signed MCP owner and Store surface';
        const afterCheck = await readSaved();
        const updateState = visible('store.updates');
        const mcpRows = visible('store.updates.rows.mcpServer');
        const noSources = visible('store.updates.noSources');
        const notChecked = visible('store.updates.notChecked');
        const upToDate = visible('store.updates.upToDate');
        const warning = visible('store.updates.checkFailed');
        console.log(JSON.stringify({ transition: 'settled', status: checked.status(), noSources: await noSources.isVisible(),
            notChecked: await notChecked.isVisible(), upToDate: await upToDate.isVisible(), warning: await warning.isVisible(),
            surface: (await updateState.innerText()).slice(0, 1100) }));
        assert(afterCheck.server.origin?.kind === 'registry');
        assert.deepEqual(afterCheck.server.origin.upstream,
            { state: 'update_available', latest: { kind: 'version', version: newVersion } });
        const row = page.getByTestId(/^store\.updates\.row\./)
            .filter({ hasText: `${oldVersion} → ${newVersion}`, visible: true }).first();
        await mcpRows.or(warning).first().waitFor();
        await row.or(warning).first().waitFor();
        if (await warning.isVisible() && !await row.isVisible()) {
            await visible('store.updates.checkFailed.retry').waitFor();
            assert.fail(`Store Check now settled with ${await warning.innerText()}`);
        }
        console.log(JSON.stringify({ transition: 'checked', status: checked.status(), version: await row.innerText() }));

        step = 'press the Review control for the exact Store Update row';
        const rowId = await row.getAttribute('data-testid');
        assert(rowId);
        const review = visible(`${rowId}.review`);
        await review.waitFor();
        await review.click();
        step = 'follow the exact saved MCP Settings route';
        await page.waitForURL(url => url.pathname === serverPath);
        console.log(JSON.stringify({ transition: 'review-route', match: true }));
        step = 'open MCP owner review for the saved version without applying';
        const panel = visible('mcp.server.update.review.panel');
        await visible('mcp.server.update.review').click();
        await panel.getByText(new RegExp(newVersion.replaceAll('.', '\\.'))).first().waitFor();
        await visible('mcp.server.update.review.panel.apply').waitFor();
        await readSaved();
        console.log(JSON.stringify({ journey: 'store-updates-mcp', appSha: config.appSha, homeId: config.homeId,
            serverId, sourceId, itemId, oldVersion, newVersion, reviewMounted: true, result: 'passed' }));
    } catch (error) {
        console.error(`Store Updates replay stopped at ${step}`, error instanceof Error ? error.message.split('\n')[0] : '');
        process.exitCode = 1;
    } finally {
        const failures: string[] = [];
        await browser?.close().catch(() => failures.push('close Browser'));
        await daemon?.stop().catch(() => failures.push('stop disposable daemon'));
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
            console.error(`Store Updates cleanup still owed: ${failures.join(', ')}`);
            process.exitCode = 1;
        }
    }
}

const config = configuration();
if (!config.checkOnly) await replay(config);
