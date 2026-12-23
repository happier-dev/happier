/**
 * Apply the pinned Kuma App and reopen its exact Environment from Installed.
 *
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storeAppliedApp.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_SHA
 *
 * Use a Docker-capable host that can run one disposable source daemon.
 * Pass --watch-service on Linux to include a transient user unit and confirm
 * that its watch stays separate from the deployed App's service.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';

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
import { MachineServicesDiscoveryResultV1Schema, MachineServicesListResultV1Schema, MachineServiceWatchMutationResultV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';
import { MACHINE_SERVICE_ACTION_IDS } from '@happier-dev/protocol/local/services/actionIdsV1';

import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../auth';
import { startTestDaemon } from '../daemon/daemon';
import { fetchMachineIdentities } from '../machineIdentity';
import { readLoggedCommandProcessOutcome } from '../process/spawnProcess';
import { runCliJson } from '../uiE2e/cliJson';
import { fillSecretField } from '../uiE2e/fillSecretField';

const inventoryPath = '/v1/deployments/environments';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'check-config': { type: 'boolean' },
        'watch-service': { type: 'boolean' },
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
    const watchService = values['watch-service'] === true;
    if (watchService) assert.equal(process.platform, 'linux');
    return { app: origin(values['bed-url']), home: origin(values['home-url']), homeId, appSha, watchService,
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
    let retireWatch: (() => Promise<void>) | undefined;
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
    const invoke = async (id: typeof listAction | typeof getAction | typeof MACHINE_SERVICE_ACTION_IDS[number],
        input: Record<string, unknown>, flags: string[] = []) => {
        const result = await cli(['actions', 'invoke', id, '--input-json',
            JSON.stringify({ ...input, serverId: config.homeId }), ...flags, '--json']);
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
        await fillSecretField(recoveryInput, recovery, 'the recovery key');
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

        if (config.watchService) {
            step = 'watch a separate transient user service on the exact Machine';
            const run = promisify(execFile);
            const unit = `qa-store-watch-${randomUUID().slice(0, 8)}.service`;
            const watchMachineId = machineId;
            const machine = `/machines/${encodeURIComponent(watchMachineId)}?${new URLSearchParams({
                serverId: config.homeId, tab: 'services',
            })}`;
            const serviceList = async () => {
                const result = MachineServicesListResultV1Schema.parse(await invoke('machines.services.list', { machineId: watchMachineId },
                    ['--machine-id', watchMachineId]));
                assert(result.kind === 'snapshot');
                return result.services;
            };
            const instance = (service: Awaited<ReturnType<typeof serviceList>>[number]) =>
                service.nativeInstance?.nativeResourceId === `user/${unit}`;
            await run('systemd-run', ['--user', '--quiet', '--unit', unit, '--property=Type=exec', '/usr/bin/sleep', 'infinity']);
            retireWatch = async () => {
                try {
                    const watched = (await serviceList()).find(instance);
                    if (watched?.watchId && watched.watchRevision) {
                        const removed = MachineServiceWatchMutationResultV1Schema.parse(await invoke('machines.services.unwatch', {
                            machineId: watchMachineId, watchId: watched.watchId, expectedRevision: watched.watchRevision,
                        }, ['--machine-id', watchMachineId, '--yes']));
                        assert(removed.kind === 'applied' || removed.kind === 'unchanged');
                    }
                } finally {
                    await run('systemctl', ['--user', 'stop', unit]);
                }
            };
            step = 'read the exact transient unit from the signed native discovery';
            const discovery = MachineServicesDiscoveryResultV1Schema.parse(await invoke('machines.services.discovery',
                { machineId: watchMachineId }, ['--machine-id', watchMachineId]));
            assert(discovery.kind === 'snapshot');
            const candidate = discovery.candidates.find(service => service.nativeResourceId === `user/${unit}`);
            assert(candidate, 'The daemon discovery did not return the disposable user unit');
            step = 'open the Machine Services watch picker';
            await open(machine);
            await visible('machine-services-watch').click();
            step = 'find the exact observed systemd unit in the watch picker';
            await page.getByPlaceholder('Search services', { exact: true }).filter({ visible: true }).fill(candidate.name);
            const choice = visible(`machine-services-watch-candidate:${candidate.candidateId}`);
            const refusal = visible('machine-services-watch-outcome');
            await choice.or(refusal).first().waitFor();
            assert(await choice.isVisible(), 'The Watch picker refused native discovery');
            await choice.click();
            step = 'confirm the selected watch and read its owner receipt';
            await visible('machine-services-watch-confirm').click();
            await page.getByText(candidate.name, { exact: true }).filter({ visible: true }).first().waitFor();
            const services = await serviceList();
            const watchedRows = services.filter(instance);
            assert.equal(watchedRows.length, 1);
            const [watched] = watchedRows;
            assert.equal(watched.authority, 'machine');
            assert.equal(watched.state, 'running');
            const watchId = watched.watchId;
            assert(watchId);
            const managedRows = services.filter(service => service.environmentId === row.id);
            assert.equal(managedRows.length, 1);
            assert.equal(managedRows[0].authority, 'project');
            assert.equal(managedRows[0].watchId, undefined);
            step = 'confirm the Environment retains its own service in Machine Services';
            await visible(`machine-services-environment-${row.id}:open`).waitFor();
            console.log(JSON.stringify({ journey: 'store-watched-service', step: 'signed-native-watch-and-app',
                appSha: config.appSha, watchId, environmentId: row.id, nativeStatus: watched.state, environmentServices: managedRows.length }));

            await page.setViewportSize({ width: 390, height: 844 });
            step = 'mount the Store All inventory and match one distinct watch and App';
            const serviceRequests: { path: string; document: string }[] = [];
            page.on('request', request => {
                const url = new URL(request.url());
                if (url.origin === config.home && MACHINE_SERVICE_ACTION_IDS.some(action => url.pathname.startsWith(`/v1/actions/${action}`))) {
                    serviceRequests.push({ path: url.pathname, document: new URL(request.frame().url(), config.app).pathname });
                }
            });
            await open('/plugins?view=installed');
            const installedWatches = page.getByTestId(/^store\.installed\.section\.watchedService\.row\./).filter({ visible: true });
            const installedWatch = installedWatches.filter({ hasText: unit });
            await installedWatch.waitFor();
            const ownApp = page.getByTestId(/^store\.installed\.section\.app\.row\./).filter({ visible: true })
                .and(page.locator(`[data-testid$=":${row.id}"]`));
            await ownApp.waitFor();
            const watchRows = await installedWatches.evaluateAll(rows => rows.map(row => row.getAttribute('data-testid')));
            console.log(JSON.stringify({ journey: 'store-watched-service', step: 'installed-transport', appSha: config.appSha,
                watchRows, serviceRequests }));
            assert.equal(watchRows.length, 1);
            step = 'open the exact watched Service route from Installed';
            await installedWatch.click();
            const watchRoute = (url: URL) => url.pathname === `/machines/${machineId}`
                && url.searchParams.get('tab') === 'services' && url.searchParams.get('page') === 'service'
                && url.searchParams.get('service') === watchId;
            try {
                await page.waitForURL(watchRoute);
            } catch (error) {
                const url = new URL(page.url());
                console.log(JSON.stringify({ journey: 'store-watched-service', step: 'opening-route',
                    path: url.pathname, tab: url.searchParams.get('tab'), page: url.searchParams.get('page'),
                    matchesService: url.searchParams.get('service') === watchId,
                    detailVisible: await visible('machine-service-page').isVisible() }));
                throw error;
            }
            step = 'read the exact watched native status and its Back control';
            const detail = visible('machine-service-page');
            await visible('machine-service-back').waitFor();
            const title = detail.getByText(watched.name, { exact: true }).first();
            const unavailable = visible('machine-service-gone').or(visible('machine-service-error')).first();
            await title.or(unavailable).first().waitFor();
            assert(await title.isVisible(), 'The watched Service detail could not read the recorded service');
            await detail.getByTestId('machine-service-facts').getByText(/^Running\b/).first().waitFor();
            const allServiceRequests = serviceRequests.filter(request => request.document === '/plugins');
            console.log(JSON.stringify({ journey: 'store-watched-service', step: 'opened-native-status', appSha: config.appSha,
                machineId, watchId, environmentId: row.id, nativeStatus: watched.state,
                environmentServices: managedRows.length, allServiceRequests: allServiceRequests.length }));
            step = 'check that viewing Store All starts no native service Actions';
            assert.deepEqual(allServiceRequests, []);
            return;
        }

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
        await retireWatch?.().catch(() => cleanupFailures.push('remove the exact watch and stop the transient unit'));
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
