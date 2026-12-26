/**
 * Replay Installed inventory on a compatible QA App and Home.
 *
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storeInstalled.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_SHA
 *
 * Use a host that can run one disposable source daemon. --check-config
 * checks the inputs without contacting either service.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium, type Request, type Response, type Route } from '@playwright/test';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionInputOptionValueKey } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { ActionOptionsResolveResultSchema } from '@happier-dev/protocol/actions/specs/catalog';
import { MACHINE_SERVICE_ACTION_IDS } from '@happier-dev/protocol/local/services/actionIdsV1';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
} from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import {
    DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 as createAction,
    DEPLOYMENT_ENVIRONMENT_DELETE_ACTION_ID_V1 as deleteAction,
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 as getAction,
    DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 as listAction,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../auth';
import { startTestDaemon } from '../daemon/daemon';
import { readLoggedCommandProcessOutcome } from '../process/spawnProcess';
import { runCliJson } from '../uiE2e/cliJson';
import { fillSecretField } from '../uiE2e/fillSecretField';

const inventoryPath = '/v1/deployments/environments';
const pageSize = 5;

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'check-config': { type: 'boolean' }, 'mixed-search': { type: 'boolean' },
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
        mixedSearch: values['mixed-search'] === true, checkOnly: values['check-config'] === true };
}

type InventoryPage = Readonly<{
    items: ReadonlyArray<{ id: string; projectSourceId: string }>;
    nextCursor?: string | null;
    coverage?: 'complete' | 'partial';
}>;

async function replay(config: ReturnType<typeof configuration>) {
    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'happier-store-installed-'));
    const cliHomeDir = join(testDir, 'cli');
    const env: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SERVER_URL: config.home, HAPPIER_WEBAPP_URL: config.app,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' };
    delete env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID;
    const cleanupFailures: string[] = [];
    const environmentNames = new Map<string, string>();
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
    const invoke = async (id: typeof createAction | typeof listAction | typeof getAction | typeof deleteAction,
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
        const inventoryRead = (status: number, machineId?: string) => {
            const reply = page.waitForResponse(response => reads(response, inventoryPath, status)
                && (machineId === undefined || new URL(response.url()).searchParams.get('machineId') === machineId));
            void reply.catch(() => {});
            return reply;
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

        if (config.mixedSearch) {
            step = 'start the disposable source daemon';
            daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env });

            step = 'choose the exact enrolled Machine and create its inert native Environment rows';
            await open('/plugins?view=kind&kind=software');
            await page.getByText('Node.js', { exact: true }).filter({ visible: true }).first().click();
            const targets = page.getByTestId(/^store\.software\.listing\.target\./).filter({ visible: true });
            await targets.first().waitFor();
            assert.equal(await targets.count(), 1);
            const machineId = (await targets.first().getAttribute('data-testid'))?.split('.').at(-1);
            assert(machineId);

            step = 'read the enrolled Machine Software choices through signed Action options';
            const optionsSourceId = 'machines.setup.software.available';
            const resolved = await cli(['actions', 'invoke', ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, '--machine-id', machineId,
                '--input-json', JSON.stringify({ optionsSourceId, draftInput: { homeId: config.homeId, machineId } }), '--json']);
            assert(resolved.ok);
            const options = ActionOptionsResolveResultSchema.parse(resolved.data);
            assert.equal(options.optionsSourceId, optionsSourceId);
            assert(options.options.length > 0);

            step = 'browse real App and Software results on the exact Machine without fleet discovery';
            const previousListing = new URL(page.url());
            const catalogReads: string[] = [];
            const onCatalogRequest = (request: Request) => {
                const url = new URL(request.url());
                if (url.origin === config.home) catalogReads.push(url.pathname);
            };
            page.on('request', onCatalogRequest);
            const mixed = new URLSearchParams({ view: 'search',
                filters: JSON.stringify({ kind: { include: ['app', 'software'], exclude: [] } }) });
            await open(`/plugins?${mixed}`);
            const chooser = visible('store.search.software.machine');
            step = 'find the Software Machine condition or a typed unavailable result';
            const unreachable = visible('store.search.software.unreachable');
            await chooser.or(unreachable).first().waitFor();
            assert(await chooser.isVisible(), 'The disposable Machine must be available to select');
            await chooser.click();
            step = 'pick the exact Machine in the native chooser';
            await visible(`store.search.software.machine:${machineId}`).click();
            step = 'match the selected Machine and Home in the route';
            await page.waitForURL(url => {
                const rawTarget = url.searchParams.get('softwareTarget');
                if (!rawTarget) return false;
                const target = JSON.parse(rawTarget);
                return target.machine?.machineId === machineId && target.machine?.serverIdentityId === config.homeId
                    && target.scope?.accountId === accountId;
            });
            const catalogApp = page.getByTestId(/^store\.kind\.search\.row\.app\|builtin:compose-catalog\|/).filter({ visible: true }).first();
            const optionIds = options.options.map(option =>
                `store.kind.search.row.${actionInputOptionValueKey(option.value)}`);
            const [firstOptionId, ...otherOptionIds] = optionIds;
            assert(firstOptionId, 'The Machine must offer signed software');
            const rows = page.getByTestId(/^store\.kind\.search\.row\./).filter({ visible: true });
            const signedSoftware = otherOptionIds.reduce((locator, id) => locator.or(page.getByTestId(id)),
                page.getByTestId(firstOptionId)).filter({ visible: true }).first();
            try {
                step = 'match a native compose-catalog App from the mixed preview';
                await catalogApp.waitFor();
                step = 'match an actual signed Machine Software choice in the mixed preview';
                await signedSoftware.waitFor();
            } catch (error) {
                const sample = await rows.evaluateAll(elements => elements.slice(0, 12).map(element => element.getAttribute('data-testid')));
                console.log(JSON.stringify({ journey: 'store-installed-mixed', appSha: config.appSha, step, sample }));
                throw error;
            }
            const mixedRows = await rows.count();
            const appRowId = await catalogApp.getAttribute('data-testid');
            const softwareRowId = await signedSoftware.getAttribute('data-testid');
            assert(softwareRowId && optionIds.includes(softwareRowId));
            page.off('request', onCatalogRequest);
            step = 'return to the exact Software listing from mixed Search';
            await page.goBack();
            if (new URL(page.url()).pathname !== previousListing.pathname) await page.goBack();
            await targets.first().waitFor();
            const forbidden = catalogReads.filter(path => path.startsWith(`${inventoryPath}/`)
                || [getAction, ...MACHINE_SERVICE_ACTION_IDS].some(action => path.startsWith(`/v1/actions/${action}`)));
            assert.deepEqual(forbidden, []);
            console.log(JSON.stringify({ journey: 'store-installed-mixed', appSha: config.appSha, machineId,
                signedSoftwareChoices: options.options.length, mixedRows, appRowId, softwareRowId, fleetProbes: forbidden.length }));
            return;
        }

        step = 'distinguish a loading App inventory from native confirmed empty';
        await page.setViewportSize({ width: 390, height: 844 });
        const inventory = (url: URL) => url.origin === config.home && url.pathname === inventoryPath;
        const installed = '/plugins?view=installed';
        const pending = Promise.withResolvers<void>();
        const holdInventory = async (route: Route) => {
            if (route.request().method() !== 'GET') return route.fallback();
            await pending.promise;
            await route.continue();
        };
        await page.route(inventory, holdInventory);
        const requested = page.waitForRequest(request => inventory(new URL(request.url())) && request.method() === 'GET');
        void requested.catch(() => {});
        let emptyRead = inventoryRead(200);
        try {
            await open(installed);
            await requested;
            step = 'mount the loading presentation while the native App response is held';
            await visible('store.installed.loading').waitFor();
        } finally {
            pending.resolve();
        }
        step = 'receive the real empty App inventory';
        const empty: InventoryPage = await (await emptyRead).json();
        assert.deepEqual(empty.items, []);
        assert.equal(empty.nextCursor, null);
        assert.notEqual(empty.coverage, 'partial');
        const complete = visible('store.installed.header');
        const browse = visible('store.installed.empty').getByText('Browse the Store', { exact: true });
        step = 'continue in Installed after the empty App response';
        await complete.waitFor();
        await page.unroute(inventory, holdInventory);

        // At the HTTP boundary keep the producer's admitted rows and vary its coverage fact.
        const incompleteInventory = async (route: Route) => {
            if (route.request().method() !== 'GET') return route.fallback();
            const response = await route.fetch();
            if (!response.ok()) return route.fulfill({ response });
            await route.fulfill({ json: { ...await response.json(), coverage: 'partial' },
                headers: { 'Access-Control-Allow-Origin': config.app } });
        };
        const incompleteApps = visible('store.installed.coverage.incomplete').getByText(/\bApps\b/i).first();
        step = 'mount native incomplete coverage with the same empty App inventory';
        await page.route(inventory, incompleteInventory);
        emptyRead = inventoryRead(200);
        await open(installed);
        const partial: InventoryPage = await (await emptyRead).json();
        assert.deepEqual(partial.items, empty.items);
        assert.equal(partial.nextCursor, empty.nextCursor);
        assert.equal(partial.coverage, 'partial');
        await incompleteApps.waitFor();
        await page.unroute(inventory, incompleteInventory);

        const unavailable = async (route: Route) => {
            if (route.request().method() !== 'GET') return route.fallback();
            await route.fulfill({ status: 503, json: { ok: false, error: 'deployment_unavailable' },
                headers: { 'Access-Control-Allow-Origin': config.app } });
        };
        step = 'mount an unavailable App inventory and retry to the same native empty rows';
        await page.route(inventory, unavailable);
        const refusal = inventoryRead(503);
        await open(installed);
        await refusal;
        const unavailableApps = visible('store.installed.coverage.unavailable').getByText(/\bApps\b/i).first();
        await unavailableApps.waitFor();
        const retry = visible('store.installed.coverage.unavailable.retry');
        await retry.waitFor();
        await page.unroute(inventory, unavailable);
        emptyRead = inventoryRead(200);
        await retry.click();
        const recovered: InventoryPage = await (await emptyRead).json();
        assert.deepEqual(recovered.items, empty.items);
        assert.notEqual(recovered.coverage, 'partial');
        await unavailableApps.waitFor({ state: 'hidden' });
        await browse.or(visible('store.installed.search')).first().waitFor();

        step = 'start the disposable source daemon';
        await page.setViewportSize({ width: 1440, height: 900 });
        daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env });

        step = 'choose the exact enrolled Machine and create its inert native Environment rows';
        await open('/plugins?view=kind&kind=software');
        await page.getByText('Node.js', { exact: true }).filter({ visible: true }).first().click();
        const targets = page.getByTestId(/^store\.software\.listing\.target\./).filter({ visible: true });
        await targets.first().waitFor();
        assert.equal(await targets.count(), 1);
        const machineId = (await targets.first().getAttribute('data-testid'))?.split('.').at(-1);
        assert(machineId);
        const machineName = await targets.first().getAttribute('aria-label');
        assert(machineName);
        const name = `qa-installed-${randomUUID().slice(0, 8)}`;
        let projectSourceId: string | undefined;
        for (let index = 0; index <= pageSize; index++) {
            const environmentName = `${name}-${index}`;
            const created = DeploymentActionOutputSchemasV1[createAction].parse(await invoke(createAction, {
                name: environmentName, requestKey: randomUUID(), mode: 'apply',
                ...(projectSourceId ? { projectSourceId } : { newProject: { name, requestKey: randomUUID(),
                    owner: { kind: 'account', accountId } } }),
                controllerMachineId: machineId, protection: 'nonProduction', purpose: 'standard',
                deployerMode: 'managers', definition: { from: 'image', image: 'nginx:1', port: 80 },
            }, ['--machine-id', machineId, '--yes']));
            assert('ok' in created && created.ok && 'environmentId' in created && created.environmentId);
            environmentNames.set(created.environmentId, environmentName);
            projectSourceId ??= created.projectSourceId;
            assert.equal(created.projectSourceId, projectSourceId);
        }
        assert(projectSourceId);

        step = 'save a Skill from its ordinary editor and open phone Installed';
        await open('/settings/skills/new');
        const skillName = `${name}-skill`;
        await page.locator('.monaco-editor .view-line').filter({ visible: true }).first().click();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText(`---\nname: ${skillName}\ndescription: A disposable mixed inventory Skill.\n---\n\nRead the selected item.\n`);
        await visible('skill.draft.instructions:lint').getByText('Name and description are set', { exact: true }).waitFor();
        await Promise.all([
            page.waitForURL(/\/settings\/skills\/(?!new(?:\?|$))[^/?]+/),
            visible('skill.draft.add').click(),
        ]);
        await visible('skill.detail.header').getByRole('heading', { name: skillName, exact: true }).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });

        const paged = async (route: Route) => {
            if (route.request().method() !== 'GET') return route.fallback();
            const url = new URL(route.request().url());
            url.searchParams.set('limit', String(pageSize));
            await route.continue({ url: url.href });
        };
        const skill = page.getByText(skillName, { exact: true }).filter({ visible: true }).first();
        const appRow = (id: string) => page.getByTestId(/^store\.installed\.section\.app\.row\./)
            .and(page.locator(`[data-testid$=":${id}"]`)).filter({ visible: true }).first();
        await page.route(inventory, paged);
        let read = inventoryRead(200);
        await open('/plugins?view=installed');
        const first: InventoryPage = await (await read).json();
        assert.equal(first.items.length, pageSize);
        assert(first.nextCursor);
        await appRow(first.items[0].id).waitFor();
        await skill.waitFor();

        step = 'keep populated App rows visible under native incomplete coverage';
        await page.route(inventory, incompleteInventory);
        const populatedRead = inventoryRead(200);
        await open(installed);
        const populated: InventoryPage = await (await populatedRead).json();
        assert.deepEqual(new Set(populated.items.map(row => row.id)), new Set(environmentNames.keys()));
        assert.equal(populated.coverage, 'partial');
        await incompleteApps.waitFor();
        await appRow(populated.items[0].id).waitFor();
        await skill.waitFor();
        step = 'qualify the loaded count when App coverage is incomplete';
        await page.setViewportSize({ width: 1440, height: 900 });
        const column = visible('app-shell-column-toggle');
        await column.waitFor();
        if (await column.getAttribute('aria-label') === 'Expand') await column.click();
        const present = visible('store.installed.present');
        await present.waitFor();
        const loadedCount = await present.innerText();
        console.log(JSON.stringify({ transition: 'installed-loaded-count', apps: populated.items.length, loadedCount }));
        const qualifiedCount = /^(\d+) managed items loaded so far\./.exec(loadedCount);
        assert(qualifiedCount && Number(qualifiedCount[1]) >= populated.items.length + 1);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.unroute(inventory, incompleteInventory);

        step = 'recover native availability while the independently saved Skill stays visible';
        await page.route(inventory, unavailable);
        read = inventoryRead(503);
        await open('/plugins?view=installed');
        await read;
        await visible('store.installed.coverage.unavailable').waitFor();
        await skill.waitFor();
        await page.unroute(inventory, unavailable);
        read = inventoryRead(200);
        await visible('store.installed.coverage.unavailable.retry').click();
        const restored: InventoryPage = await (await read).json();
        assert.deepEqual(restored.items.map(row => row.id), first.items.map(row => row.id));
        await appRow(first.items[0].id).waitFor();
        await skill.waitFor();

        await page.unroute(inventory, paged);
        step = 'open Tools on the exact Machine';
        read = inventoryRead(200, machineId);
        await open(`/machines/${encodeURIComponent(machineId)}?${new URLSearchParams({ serverId: config.homeId, tab: 'tools' })}`);
        await visible('machine-tools').waitFor();
        step = 'receive the native inventory scoped to the Machine';
        const mounted: InventoryPage = await (await read).json();
        assert.deepEqual(new Set(mounted.items.map(row => row.id)), new Set(environmentNames.keys()));
        step = 'focus the Machine Tools Apps section';
        await visible('machine-tools.filter.apps').click();
        await visible('machine.inventory.section.apps').scrollIntoViewIfNeeded();
        step = 'mount a native App row in the Machine Tools inventory';
        await page.getByTestId(/^machine\.inventory\.section\.apps\.row\./).filter({ visible: true }).first().waitFor();

        step = 'open the Installed filter editor';
        await page.setViewportSize({ width: 1440, height: 900 });
        await open('/plugins?view=installed');
        await visible('installed.filter-filter-open').click();
        step = 'select the exact Machine in Installed';
        await page.getByPlaceholder('Add filter…', { exact: true }).filter({ visible: true }).fill(machineName);
        await page.getByRole('menuitemcheckbox', { name: machineName }).filter({ visible: true }).click();
        const scopeToken = visible('installed.filter-filter-token:machine');
        const done = visible('installed.filter-editor-done');
        if (await done.isVisible()) await done.click();
        await scopeToken.waitFor();
        const scopedRoute = new URL(page.url());
        await page.setViewportSize({ width: 390, height: 844 });
        await page.route(inventory, paged);
        step = 'cold reopen the exact Machine scope and receive its first native page';
        read = inventoryRead(200, machineId);
        await open(scopedRoute.pathname + scopedRoute.search);
        const scopedFirst: InventoryPage = await (await read).json();
        assert.equal(scopedFirst.items.length, pageSize);
        assert(scopedFirst.nextCursor);
        assert(scopedFirst.items.every(row => environmentNames.has(row.id)));
        await scopeToken.waitFor();
        const exactScope = await scopeToken.innerText();
        assert(exactScope.trim());
        const search = page.locator('input[data-testid="store.installed.search"], [data-testid="store.installed.search"] input')
            .filter({ visible: true }).first();
        await search.fill(name);

        step = 'page the search without losing the Machine scope';
        await visible('store.installed.section.app.all').click();
        const next = visible('store.installed.section.app.next');
        await next.waitFor();
        read = inventoryRead(200, machineId);
        await next.click();
        const continuation = await read;
        assert.equal(new URL(continuation.url()).searchParams.get('cursor'), scopedFirst.nextCursor);
        const later: InventoryPage = await continuation.json();
        assert.equal(later.items.length, 1);
        assert.equal(await scopeToken.innerText(), exactScope);
        assert.equal(await search.inputValue(), name);
        const [selected] = later.items;
        assert.deepEqual(new Set([...scopedFirst.items, selected].map(row => row.id)), new Set(environmentNames.keys()));
        assert.equal(selected.projectSourceId, projectSourceId);
        const selectedName = environmentNames.get(selected.id);
        assert(selectedName);
        await appRow(selected.id).click();
        await page.waitForURL(url => url.pathname === `/deployments/${projectSourceId}`
            && url.searchParams.get('deploymentEnvironment') === selected.id);
        await visible('project-deployments.environment.header').getByRole('heading', { name: selectedName, exact: true }).waitFor();
        await page.unroute(inventory, paged);

        step = 'read the same Machine inventory and selected Environment through signed CLI';
        const listed = DeploymentActionOutputSchemasV1[listAction].parse(await invoke(listAction, { machineId }));
        assert(listed.ok);
        assert.deepEqual(new Set(listed.items.map(row => row.id)), new Set(environmentNames.keys()));
        const exact = await getEnvironment(selected.id);
        assert.equal(exact.projectSourceId, projectSourceId);
        assert.equal(exact.controllerMachineId, machineId);
        assert.equal(exact.createdByAccountId, accountId);
        console.log(JSON.stringify({ journey: 'store-installed', result: 'passed', appSha: config.appSha,
            homeId: config.homeId, machineId, projectSourceId, environmentId: exact.id, availability: [200, 503, 200],
            emptyCoverage: ['loading', 'available', 'partial', 'unavailable', 'available'], loadedCount,
            scopedPaging: { machineId, search: name, firstPage: scopedFirst.items.length, nextPage: later.items.length } }));
    } catch (error) {
        console.error(JSON.stringify({ journey: 'store-installed', result: 'failed', appSha: config.appSha,
            step, errorType: error instanceof Error ? error.name : 'unknown error',
            process: readLoggedCommandProcessOutcome(error) }));
        process.exitCode = 1;
    } finally {
        await browser?.close().catch(() => cleanupFailures.push('close the Browser'));
        for (const id of environmentNames.keys()) {
            try {
                const environment = await getEnvironment(id);
                assert(environment.owner.kind === 'account' && environment.owner.accountId === accountId);
                const removed = DeploymentActionOutputSchemasV1[deleteAction].parse(await invoke(deleteAction, {
                    environmentId: id, expectedRevision: environment.revision, requestKey: randomUUID(),
                }, ['--yes']));
                assert(removed.ok);
            } catch {
                cleanupFailures.push(`erase the exact inert Environment ${id}`);
            }
        }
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
        for (const failure of cleanupFailures) console.error(`Installed inventory cleanup could not ${failure}`);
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
if (config?.checkOnly) console.log('Installed inventory configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
