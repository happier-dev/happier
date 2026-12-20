/**
 * Apply the pinned Kuma App and reopen its exact Environment from Installed.
 *
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storeAppliedApp.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_SHA
 *
 * Use a Docker-capable host that can run one disposable source daemon. --check-config
 * checks the inputs without contacting either service.
 */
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
} from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import {
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 as getAction,
    DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 as listAction,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentActionOutputSchemasV1, DeploymentReceiptGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../auth';
import { startTestDaemon } from '../daemon/daemon';
import { fetchMachineIdentities } from '../machineIdentity';
import { readLoggedCommandProcessOutcome } from '../process/spawnProcess';
import { runCliJson } from '../uiE2e/cliJson';

const inventoryPath = '/v1/deployments/environments';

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
    const testDir = await mkdtemp(join(tmpdir(), 'happier-store-applied-app-'));
    const cliHomeDir = join(testDir, 'cli');
    const env: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SERVER_URL: config.home, HAPPIER_WEBAPP_URL: config.app,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' };
    delete env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID;
    const cleanupFailures: string[] = [];
    const name = `qa-store-kuma-${randomUUID().slice(0, 8)}`;
    let machineId: string | undefined;
    let applyAttempted = false;
    let retire: (() => Promise<void>) | undefined;
    let auth: TestSigningAuth | undefined;
    let accountId: string | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
    let step = 'create the disposable Account';
    const recoveryPath = join(testDir, 'recovery');
    const cli = (args: string[], stdin?: string) => runCliJson({
        testDir, cliHomeDir, serverUrl: config.home, webappUrl: config.app, env, args, stdin,
        label: randomUUID(), timeoutMs: null, launchOptions: { preferSourceEntrypoint: true },
    });
    const invoke = async (id: typeof listAction | typeof getAction,
        input: Record<string, unknown>) => {
        const result = await cli(['actions', 'invoke', id, '--input-json',
            JSON.stringify({ ...input, serverId: config.homeId }), '--json']);
        assert(result.ok, `Signed ${id} refused`);
        return result.data;
    };
    const getEnvironment = async (environmentId: string) => {
        const result = DeploymentActionOutputSchemasV1[getAction].parse(await invoke(getAction, { environmentId }));
        assert(result.ok);
        return result.environment;
    };
    const ownedEnvironment = async () => {
        assert(machineId && accountId);
        const listed = DeploymentActionOutputSchemasV1[listAction].parse(await invoke(listAction, { machineId }));
        assert(listed.ok);
        const owned = listed.items.filter(row => row.name === name && row.controllerMachineId === machineId
            && row.createdByAccountId === accountId && row.owner?.kind === 'account' && row.owner.accountId === accountId);
        assert(owned.length <= 1);
        return owned[0];
    };
    try {
        const features = await fetch(new URL('/v1/features', config.home), { redirect: 'error' });
        assert.equal(features.status, 200);
        assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, config.homeId);
        auth = await createTestAuth(config.home, { allowPlain: true });
        auth = await createTestAccountRecoveryAuth(config.home, auth);
        const recovery = formatRecoveryKey(auth.accountSigningSeed);
        await writeFile(recoveryPath, recovery, { mode: 0o600 });
        const ownProfile = await fetch(new URL('/v1/account/profile', config.home), {
            headers: { Authorization: `Bearer ${auth.token}` }, redirect: 'error',
        });
        assert.equal(ownProfile.status, 200);
        accountId = (await ownProfile.json()).id;
        assert(accountId);
        step = 'sign in the source CLI';
        const login = await cli(['auth', 'login', '--secrets-json-stdin', '--json'],
            JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }));
        assert(login.ok);
        step = 'recover that same Account in the Browser';
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        };
        const reads = (response: Response, path: string, status: number) => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === path
                && response.request().method() === 'GET' && response.status() === status;
        };
        await open(`/?${new URLSearchParams({ server: config.home })}`);
        step = 'mount the recovery door for the signed disposable Home';
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        const manual = visible('restore-open-manual');
        const recoveryInput = visible('restore-manual-secret-input');
        await manual.or(recoveryInput).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        await recoveryInput.fill(recovery);
        const signedProfile = page.waitForResponse(response => reads(response, '/v1/account/profile', 200));
        void signedProfile.catch(() => {});
        step = 'submit recovery and receive the signed Profile in the Browser';
        await visible('restore-manual-submit').click();
        await signedProfile;
        step = 'read the exact signed identity in Account Settings';
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();

        step = 'enroll the disposable Machine';
        daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env });
        const machines = await fetchMachineIdentities({ baseUrl: config.home, token: auth.token });
        assert.equal(machines.length, 1);
        assert(machines[0].active);
        machineId = machines[0].id;

        const control = (id: string) => page.getByTestId(id).and(page.locator('input, textarea'))
            .or(page.getByTestId(id).locator('input, textarea')).filter({ visible: true }).first();
        const prepare = (suffix: string) => visible(`store.app.prepare.${suffix}`);
        const menu = visible('project-deployments.environment.menu');
        const recover = prepare('recover');
        const route = (row: { id: string; projectSourceId: string }) =>
            `/deployments/${encodeURIComponent(row.projectSourceId)}?${new URLSearchParams({
                serverId: config.homeId, deploymentEnvironment: row.id,
            })}`;

        step = 'open the exact pinned App listing';
        await open('/plugins/listing?' + new URLSearchParams({ selection: JSON.stringify({
            type: 'registryItem', kind: 'app', sourceId: 'builtin:compose-catalog', itemId: 'uptime-kuma',
            version: 'c8fcfc5cb405fae365adeaa89f5955916aa64118',
        }) }));
        await visible('store.app.listing.header').getByText('Uptime Kuma', { exact: true }).waitFor();
        await visible('store.app.listing:primary').click();

        step = 'review the pinned App for the exact disposable Machine and new Project';
        await control('store.app.prepare.environmentName').fill(name);
        const domains = page.locator('input[data-testid^="store.app.prepare.domain."], [data-testid^="store.app.prepare.domain."] input')
            .filter({ visible: true });
        for (const [index, domain] of (await domains.all()).entries()) await domain.fill(`${name}-${index}.example.test`);
        await prepare('machine').waitFor();
        await prepare('machine.trigger').or(prepare('machine')).first().click();
        const candidate = prepare(`machine-machine-option:${machineId}`);
        await candidate.waitFor();
        assert.equal(await page.getByTestId(/^store\.app\.prepare\.machine-machine-option:/).filter({ visible: true }).count(), 1);
        await candidate.and(page.locator(':not([aria-disabled="true"])')).click();
        const project = control('store.app.prepare.project.newName');
        if (!await project.isVisible()) {
            await prepare('project').click();
            await page.getByText('New project', { exact: true }).filter({ visible: true }).first().click();
        }
        await project.fill(name);
        await prepare('review').click();
        const prepared = prepare('prepared');
        await prepared.waitFor();
        assert((await prepared.innerText()).includes(name));
        await prepare('back').waitFor();

        retire = async () => {
            const row = await ownedEnvironment();
            if (!row) return;
            await page.setViewportSize({ width: 1440, height: 900 });
            await open(route(row));
            await menu.click();
            await visible('project-deployments.environment.menu.delete').click();
            const confirm = visible('project-deployments.disposition.confirm');
            await confirm.waitFor();
            const volumes = page.getByTestId(/^project-deployments\.disposition\.volume\..*\.delete$/).filter({ visible: true });
            for (const volume of await volumes.all()) {
                const id = await volume.getAttribute('data-testid');
                assert(id);
                await volume.click();
                const field = control(id.replace(/\.delete$/, '.confirmation'));
                const expected = await field.getAttribute('placeholder');
                assert(expected);
                await field.fill(expected);
            }
            await confirm.click();
            await page.waitForURL(url => url.searchParams.get('deploymentEnvironment') !== row.id, { timeout: 180_000 });
            assert.equal(await ownedEnvironment(), undefined);
        };
        step = 'confirm Apply and settle the native deploy receipt';
        const terminal = page.waitForResponse(async response => {
            const url = new URL(response.url());
            if (url.origin !== config.home || !url.pathname.startsWith('/v1/deployments/receipts/')
                || response.request().method() !== 'GET' || response.status() !== 200) return false;
            const parsed = DeploymentReceiptGetResultV1Schema.safeParse(await response.json().catch(() => null));
            return parsed.success && parsed.data.ok && parsed.data.deployment.operation === 'deploy'
                && parsed.data.deployment.settledAtMs != null;
        }, { timeout: 180_000 });
        void terminal.catch(() => {});
        applyAttempted = true;
        await prepare('confirm').click();
        await menu.or(recover).first().waitFor({ timeout: 150_000 });
        if (await recover.isVisible()) {
            await recover.filter({ hasText: /open environment/i }).waitFor();
            await recover.click();
        }
        await menu.waitFor();
        const receipt = DeploymentReceiptGetResultV1Schema.parse(await (await terminal).json());
        assert(receipt.ok);
        assert.equal(receipt.deployment.state, 'succeeded');
        const row = await ownedEnvironment();
        assert(row);
        assert.equal(receipt.deployment.environmentId, row.id);

        step = 'reopen the exact admitted App from Installed on the phone';
        await page.setViewportSize({ width: 390, height: 844 });
        const inventory = page.waitForResponse(response => reads(response, inventoryPath, 200));
        void inventory.catch(() => {});
        await open('/plugins?view=installed');
        const { items } = await (await inventory).json();
        assert(Array.isArray(items) && items.some(item => item.id === row.id && item.projectSourceId === row.projectSourceId));
        const appRow = page.getByTestId(/^store\.installed\.section\.app\.row\./).filter({ visible: true })
            .and(page.locator(`[data-testid$=":${row.id}"]`));
        await appRow.click();
        await page.waitForURL(url => url.pathname === `/deployments/${row.projectSourceId}`
            && url.searchParams.get('deploymentEnvironment') === row.id);
        await visible('project-deployments.environment.header').getByRole('heading', { name, exact: true }).waitFor();

        step = 'read the same Environment, owner and Machine through signed CLI';
        const exact = await getEnvironment(row.id);
        assert.equal(exact.projectSourceId, row.projectSourceId);
        assert.equal(exact.controllerMachineId, machineId);
        assert(exact.owner.kind === 'account' && exact.owner.accountId === accountId);
        console.log(JSON.stringify({ journey: 'store-applied-app', result: 'passed', appSha: config.appSha,
            homeId: config.homeId, machineId, projectSourceId: exact.projectSourceId, environmentId: exact.id,
            deploymentId: receipt.deployment.id }));
    } catch (error) {
        console.error(JSON.stringify({ journey: 'store-applied-app', result: 'failed', appSha: config.appSha,
            step, errorType: error instanceof Error ? error.name : 'unknown error',
            process: readLoggedCommandProcessOutcome(error) }));
        process.exitCode = 1;
    } finally {
        if (applyAttempted) await retire?.().catch(() => cleanupFailures.push('retire the exact owned deployment and Environment'));
        await browser?.close().catch(() => cleanupFailures.push('close the Browser'));
        await daemon?.stop().catch(() => cleanupFailures.push('stop the disposable daemon'));
        let accountErased = !auth;
        if (auth) {
            try {
                const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
                const result = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, config.home), {
                    method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                });
                assert.equal(result.status, 200);
                assert.equal((await fetch(new URL('/v1/account/profile', config.home), { headers, redirect: 'error' })).status, 401);
                accountErased = true;
                console.log('Disposable Account erased and former credential refused.');
            } catch {
                cleanupFailures.push('erase or verify the disposable Account');
            }
        }
        if (accountErased) {
            await rm(testDir, { recursive: true, force: true }).catch(() => cleanupFailures.push('remove the disposable CLI home'));
        } else {
            console.error(`Private fixture retained for cleanup at ${testDir}`);
        }
        for (const failure of cleanupFailures) console.error(`Applied App cleanup could not ${failure}`);
        if (cleanupFailures.length > 0) process.exitCode = 1;
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply a QA bed URL, Home URL, Home ID and the observed full App SHA.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Applied App configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
