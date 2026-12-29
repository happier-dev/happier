import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { expect, test, type Request, type WebSocketRoute } from '@playwright/test';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildHomeHubArtifactIdV1 } from '@happier-dev/protocol/home';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createOwnServerDockerBoundary } from '../../../../apps/cli/src/deployments/targets/ownServer/ownServerDeployment.testkit';
import { prepareAutomationsEverywhereDeployment } from '../../src/testkit/automationsEverywhereDeployment';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { startCliAuthLoginForTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { waitForDaemonMachineId } from '../../src/testkit/uiE2e/daemonMachineId';
import { firstOpenAppUrl, requireFirstOpenFixtureHome } from '../../src/testkit/uiE2e/firstOpenFixtureTarget';
import { gotoCommittedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const testDir = run.testDir('first-open-home-widgets');
const uiEnv = {
    ...process.env,
    EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-first-open-home-widgets`,
};

test.use({
    ...secretBearingBrowserCapturePolicy,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
});
test.describe.configure({ timeout: 420_000 });

let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
let server: Awaited<ReturnType<typeof startServerLight>> | undefined;
let ui: Awaited<ReturnType<typeof startUiWeb>> | undefined;
let appUrl: string;
let token: string | undefined;
const daemons: Awaited<ReturnType<typeof startTestDaemon>>[] = [];

test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiEnv));
    postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    const port = await reserveAvailablePort();
    server = await startServerLight({
        testDir, port, dbProvider: 'postgres',
        extraEnv: {
            DATABASE_URL: postgres.homeDatabaseUrl,
            HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
            AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
        },
    });
    await requireFirstOpenFixtureHome(server.baseUrl);
    const sharedExpo = process.env.HAPPIER_E2E_FIRST_OPEN_SHARED_EXPO_URL;
    if (sharedExpo) {
        appUrl = firstOpenAppUrl(sharedExpo, '/', server.baseUrl);
        return;
    }
    ui = await startUiWeb({ testDir, env: { ...uiEnv, EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl } });
    appUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
});

test.afterEach(async ({ request }) => {
    try {
        const stopped = await Promise.allSettled(daemons.splice(0).map(daemon => daemon.stop()));
        for (const result of stopped) if (result.status === 'rejected') throw result.reason;
    } finally {
        if (token && server) {
            const response = await request.post(new URL('/v1/auth/account/delete', server.baseUrl).href, {
                headers: { authorization: `Bearer ${token}` }, data: { confirmation: 'DELETE' },
            });
            token = undefined;
            expect(response.status(), 'Disposable Home Account deletion').toBe(200);
        }
    }
});

test.afterAll(async () => {
    test.setTimeout(120_000);
    try {
        await ui?.stop();
    } finally {
        try {
            await server?.stop();
        } finally {
            await postgres?.stop();
        }
    }
});

test('J128 | opens default Home and keeps its first widget placements', async ({ page, request }, testInfo) => {
    // Two computers join and one publishes an app, all from source.
    test.setTimeout(900_000);
    if (!server) throw new Error('Missing Home widgets fixture server');
    const home = new URL(server.baseUrl);
    const hub = page.getByTestId('home-hub');
    const section = (id: string) => hub.getByTestId(`home-hub.section.${id}`);
    const triageId = 'default:happier.triage/latest';
    const triage = section(triageId);
    const artifactRequests: Request[] = [];
    let layoutId: string;
    // The App reads Artifacts one by one or in a batch. The first saved layout is created, later ones are updated.
    const layoutRequest = (request: Request): 'read' | 'write' | null => {
        const url = new URL(request.url());
        if (url.origin !== home.origin) return null;
        const method = request.method();
        if (url.pathname === `/v1/artifacts/${layoutId}`) return method === 'GET' ? 'read' : 'write';
        if (method !== 'POST') return null;
        if (url.pathname === '/v1/artifacts/read') return request.postDataJSON()?.artifactIds?.includes(layoutId) ? 'read' : null;
        return url.pathname === '/v1/artifacts' && request.postDataJSON()?.id === layoutId ? 'write' : null;
    };
    const isLayoutWrite = (request: Request) => layoutRequest(request) === 'write';
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin === home.origin && url.pathname.startsWith('/v1/artifacts')) artifactRequests.push(request);
    });
    const isUpdates = (url: URL) => url.host === home.host && url.pathname === '/v1/updates/';
    // Every Home connection of the App. Socket.IO connects by polling and moves to a WebSocket when it can.
    const updates = new Set<WebSocketRoute>();
    let homeOut = false;
    await page.routeWebSocket(isUpdates, route => {
        if (homeOut) { void route.close({ code: 1001, reason: 'Home is out of reach' }); return; }
        updates.add(route);
        route.connectToServer();
    });
    await page.route(isUpdates, route => homeOut ? route.abort() : route.fallback());
    const open = async (path = '/') => {
        updates.clear();
        await gotoCommittedWithRetries(page, firstOpenAppUrl(appUrl, path));
    };

    const webappUrl = new URL(appUrl).origin;
    const cliHomeOf = (label: string) => testInfo.outputPath(label, 'cli-home');
    // Only Docker itself is replaced on the computer that publishes; its containers answer as real ones would.
    const dockerDir = testInfo.outputPath('docker');
    const docker = await createOwnServerDockerBoundary(dockerDir);
    const joinComputer = async (label: string) => {
        const cliHomeDir = cliHomeOf(label);
        const env = {
            ...process.env, PATH: `${dockerDir}${delimiter}${process.env.PATH ?? ''}`, CI: '1', HAPPIER_VARIANT: 'dev',
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        };
        const cli = await startCliAuthLoginForTerminalConnect({
            testDir: testInfo.outputPath(label, 'terminal'), cliHomeDir, serverUrl: home.origin, webappUrl,
            waitForConnectUrlReady: false, env,
        });
        try {
            await open(`/terminal/connect${new URL(cli.connectUrl).hash}`).catch(() => {
                throw new Error('Could not open the terminal link');
            });
            const approve = page.getByTestId('terminal-connect-approve');
            await expect(approve).toBeEnabled({ timeout: 60_000 });
            await approve.click();
            await cli.waitForSuccess();
        } finally {
            await cli.stop();
        }
        await expect(hub).toBeVisible({ timeout: 60_000 });
        daemons.push(await startTestDaemon({
            testDir: testInfo.outputPath(label, 'daemon'),
            happyHomeDir: cliHomeDir,
            env: { ...env, HOME: cliHomeDir, HAPPIER_SERVER_URL: home.origin, HAPPIER_WEBAPP_URL: webappUrl,
                HAPPIER_DISABLE_CAFFEINATE: '1' },
            requireMachineControlReady: true,
        }));
    };
    const openAddWidget = async () => {
        await page.getByTestId('home-hub.customize').click();
        await page.getByTestId('home-hub.customizing.add').click();
        await expect(page.getByTestId('home-hub.add.search')).toBeVisible();
    };
    const finishCustomizing = async () => {
        await page.keyboard.press('Escape');
        await page.getByTestId('home-hub.customizing.done').click();
    };

    await test.step('Sign up into default Home with one layout read and zero writes', async () => {
        await open();
        const welcome = page.getByTestId('welcome-decision-panel');
        await expect(welcome).toBeVisible({ timeout: 180_000 });
        await expect(welcome.getByTestId('welcome-auth-loading')).toBeHidden();
        const [signup] = await Promise.all([
            page.waitForResponse(response => {
                const url = new URL(response.url());
                return url.origin === home.origin && ['/v1/auth', '/v2/auth/account/create'].includes(url.pathname)
                    && response.request().method() === 'POST' && response.ok();
            }),
            page.getByTestId('welcome-primary-start').click(),
        ]);
        const auth: { token?: unknown } = await signup.json();
        if (typeof auth.token !== 'string') throw new Error('Signup did not issue a disposable Account credential');
        token = auth.token;
        const accountId = readAccountIdFromToken(token);
        if (!accountId) throw new Error('Signup did not identify a disposable Account');
        await expect(hub).toBeVisible({ timeout: 60_000 });
        await expect(welcome).toBeHidden();
        for (const id of ['default:builtin:usage_parallel', 'default:builtin:usage_capacity', 'default:happier.triage/latest',
            'automations', 'default:builtin:your_home', 'default:builtin:local_services_app', 'default:builtin:usage_daily']) {
            const card = section(id);
            await card.scrollIntoViewIfNeeded();
            await expect(card).toBeVisible();
        }
        layoutId = buildHomeHubArtifactIdV1(accountId);
        const countLayout = (kind: 'read' | 'write') => artifactRequests.filter(request => layoutRequest(request) === kind).length;
        await expect.poll(() => countLayout('read')).toBeGreaterThan(0);
        const coldLayout = { reads: countLayout('read'), writes: countLayout('write') };
        console.log('Home widgets cold layout traffic', coldLayout);
        expect(coldLayout).toEqual({ reads: 1, writes: 0 });
    });

    await test.step('The first computer clears Home’s machine-required states', async () => {
        const addMachine = page.getByTestId('hub-setup.addMachine');
        const machineRequired = triage.getByText('Needs a Machine', { exact: true });
        await expect(addMachine).toBeVisible();
        await triage.scrollIntoViewIfNeeded();
        await expect(machineRequired).toBeVisible();
        await joinComputer('first-computer');
        await expect(addMachine).toBeHidden();
        await triage.scrollIntoViewIfNeeded();
        await expect(triage.getByTestId(`home-hub.section.${triageId}.body`)).toBeVisible();
        await expect(machineRequired).toBeHidden();
    });

    // The Machines card invites a second connection when the Home has a fleet of one.
    let machinesId: string;
    const fleetSummary = () => section(machinesId).getByTestId(`home-hub.section.${machinesId}.widget.summary`);
    const fleetRows = () => section(machinesId).getByTestId(/^home-hub\.section\..+\.widget\.machine\.[^.]+$/);
    await test.step('Add Machines, see the online count and a row, and reload the placement', async () => {
        await joinComputer('second-computer');
        await openAddWidget();
        await page.getByTestId('home-hub.add.entry.plugin-builtin:machine_fleet').click();
        await page.getByTestId('home-hub.add.detail.size.wide').click();
        await Promise.all([
            page.waitForResponse(response => response.ok() && isLayoutWrite(response.request())),
            page.getByTestId('home-hub.add.detail.submit').click(),
        ]);
        await finishCustomizing();
        const machines = hub.getByTestId(/^home-hub\.section\..+\.frame$/)
            .filter({ has: page.getByText('Machines', { exact: true }) });
        await machines.scrollIntoViewIfNeeded();
        const frameId = await machines.getAttribute('data-testid');
        if (!frameId) throw new Error('Machines was not placed on Home');
        machinesId = frameId.slice('home-hub.section.'.length, -'.frame'.length);
        await expect(fleetSummary()).toContainText('2 of 2');
        await expect(fleetRows().first()).toBeVisible();

        await page.reload({ waitUntil: 'commit' });
        await section(machinesId).scrollIntoViewIfNeeded();
        await expect(fleetSummary()).toContainText('2 of 2');
        await expect(fleetRows().first()).toBeVisible();
    });

    const statusEntry = page.getByTestId('home-hub.add.entry.plugin-builtin:deployment_status');
    const status = hub.getByTestId(/^home-hub\.section\..+\.frame$/)
        .filter({ has: page.getByText('Status', { exact: true }) });
    const statusEmpty = status.getByTestId(/\.widget\.empty$/);
    await test.step('Saving the first Check reveals Status in Add widget', async () => {
        await openAddWidget();
        await expect(page.getByTestId('home-hub.add.entry.plugin-builtin:machine_fleet')).toBeVisible();
        await expect(page.getByTestId('home-hub.add.pending.yours')).toBeHidden();
        await expect(statusEntry).toHaveCount(0);
        await finishCustomizing();

        await open('/monitoring');
        await page.getByTestId('monitoring.empty.addCheck').click();
        await page.getByTestId('health-setup-kind.trigger').click();
        await page.getByRole('radio', { name: 'Heartbeat', exact: true }).click();
        await page.getByTestId('home-check.add').click();
        // The new check's own page, named by its automation and trigger.
        await expect(page.getByTestId(/^services\.check\.[^.]+\.[0-9a-f-]{36}$/)).toBeVisible({ timeout: 60_000 });

        await open();
        await openAddWidget();
        await expect(statusEntry).toBeVisible();
        await statusEntry.click();
        await Promise.all([
            page.waitForResponse(response => response.ok() && isLayoutWrite(response.request())),
            page.getByTestId('home-hub.add.detail.submit').click(),
        ]);
        await finishCustomizing();
        await status.scrollIntoViewIfNeeded();
        await expect(statusEmpty).toBeVisible();
    });

    await test.step('At 390 px the cards stack, their controls open, and a keyboard opens a Machine', async () => {
        const limits = section('default:builtin:usage_capacity');
        await expect.poll(async () => {
            const [a, b] = await Promise.all([limits.boundingBox(), triage.boundingBox()]);
            return a !== null && b !== null && a.x + a.width <= b.x && Math.abs(a.y - b.y) < 1;
        }).toBe(true);
        // On a phone `/` is the Sessions tab and Home is a page of its own.
        await page.setViewportSize({ width: 390, height: 844 });
        await open('/home');
        await expect(limits).toBeVisible({ timeout: 60_000 });
        await expect(triage).toBeVisible();
        await expect.poll(async () => {
            const [a, b] = await Promise.all([limits.boundingBox(), triage.boundingBox()]);
            return a !== null && b !== null && a.y + a.height <= b.y
                && a.x >= 0 && b.x >= 0 && a.x + a.width <= 390 && b.x + b.width <= 390;
        }).toBe(true);

        const choice = triage.getByTestId(`home-hub.section.${triageId}.headerInput`);
        await choice.click();
        await expect(page.getByRole('menuitemradio', { name: 'Needs you' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menuitemradio', { name: 'Needs you' })).toBeHidden();
        const more = page.getByTestId(`home-hub.${triageId}.menuTrigger`);
        await more.click();
        await expect(page.getByTestId('editInputs')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('editInputs')).toBeHidden();

        await section(machinesId).scrollIntoViewIfNeeded();
        const row = fleetRows().first();
        const rowId = await row.getAttribute('data-testid');
        const machineId = rowId?.split('.').at(-1);
        if (!machineId) throw new Error('The Machines card did not render a computer to open');
        await row.focus();
        await expect(row).toBeFocused();
        await row.press('Enter');
        await expect(page).toHaveURL(url => url.pathname.endsWith(`/machines/${machineId}`));
    });

    await test.step('Status makes no collection reads behind another page and reconciles on return', async () => {
        const machinePage = new URL(page.url()).pathname;
        await page.goBack({ waitUntil: 'commit' });
        await expect(page).toHaveURL(url => url.pathname === '/home');
        await status.scrollIntoViewIfNeeded();
        await expect(statusEmpty).toBeInViewport();

        const isStatusRead = (request: Request) => {
            const url = new URL(request.url());
            return url.origin === home.origin && url.pathname === '/v1/deployments/environments'
                && !url.searchParams.has('projectSourceId') && !url.searchParams.has('machineId')
                && !url.searchParams.has('projection') && request.method() === 'GET';
        };
        let statusReads = 0;
        page.on('request', request => { if (isStatusRead(request)) statusReads++; });
        await page.goForward({ waitUntil: 'commit' });
        await expect(page).toHaveURL(url => url.pathname === machinePage);
        await expect(status).not.toBeInViewport();

        // The Home goes out of reach, a Project appears there, and the reconnect brings that change to the parked Home.
        if (updates.size === 0) throw new Error('The App did not connect to its Home');
        const beforeReconnect = statusReads;
        homeOut = true;
        await Promise.all([...updates].map(route => route.close({ code: 1001, reason: 'Home is out of reach' })));
        const created = await request.post(new URL('/v1/projects/sources', home).href, {
            headers: { authorization: `Bearer ${token}` },
            data: { serverId: home.origin, name: 'Parked Home', requestKey: testInfo.testId },
        });
        expect(created.status(), 'Project created while the App is away').toBe(200);
        await Promise.all([
            page.waitForResponse(response => {
                const url = new URL(response.url());
                return url.origin === home.origin && url.pathname === '/v2/changes' && response.ok();
            }),
            Promise.resolve().then(() => { homeOut = false; }),
        ]);
        // Long enough for a wrong read behind the Machine page to show.
        await page.waitForTimeout(2_000);
        const hiddenReads = statusReads - beforeReconnect;

        const beforeReturn = statusReads;
        await Promise.all([
            page.waitForResponse(response => response.ok() && isStatusRead(response.request())),
            (async () => {
                await page.goBack({ waitUntil: 'commit' });
                await expect(page).toHaveURL(url => url.pathname === '/home');
                await status.scrollIntoViewIfNeeded();
            })(),
        ]);
        await expect(statusEmpty).toBeVisible();
        console.log('Home widgets Status collection traffic', { hiddenReads, resumedReads: statusReads - beforeReturn });
        expect(hiddenReads).toBe(0);
        expect(statusReads - beforeReturn).toBeGreaterThan(0);
    });

    await test.step('An app published to a computer shows on Status with its health, and a failure shows there too', async () => {
        const cliHomeDir = cliHomeOf('first-computer');
        const serverId = await resolveCanonicalServerIdForUi(home.origin);
        const callsDir = testInfo.outputPath('publish');
        await mkdir(callsDir, { recursive: true });
        let calls = 0;
        const invoke = async (actionId: ActionId, input: unknown) => {
            const reply = await runCliJson({
                testDir: callsDir, cliHomeDir, serverUrl: home.origin, webappUrl, label: `publish-${++calls}`,
                env: { ...process.env, HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' },
                launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
                args: ['actions', 'invoke', actionId, '--input-json', JSON.stringify(input), '--yes', '--json', '--server-id', home.origin],
                acceptedExitCodes: [0, 1],
            });
            if (!reply.ok) throw new Error(`${actionId}: ${JSON.stringify(reply.error)}`);
            return reply.data;
        };
        const source = ProjectSourcesReadOutputV1Schema.parse(await invoke('projects.sources.create', {
            serverId, name: 'Published app', requestKey: randomUUID(),
        }));
        if (!source.ok) throw new Error(`Project setup: ${source.error}`);
        const machineId = await waitForDaemonMachineId({ cliHomeDir });
        const { environmentId } = await prepareAutomationsEverywhereDeployment({
            serverId, projectSourceId: source.source.id, name: 'Live', machine: { homeDir: cliHomeDir, target: { machineId } }, docker, invoke,
        });

        await page.setViewportSize({ width: 1440, height: 900 });
        await open(`/deployments/${encodeURIComponent(source.source.id)}?serverId=${encodeURIComponent(serverId)}`
            + `&deploymentEnvironment=${encodeURIComponent(environmentId)}`);
        const deploy = page.getByTestId('project-deployments.environment.deploy');
        await expect(deploy).toBeEnabled({ timeout: 60_000 });
        await deploy.click();
        await page.getByTestId('actions.confirmation-review.decision-approve').click();
        await expect.poll(() => docker.readRunningImageConfig('app').catch(() => null), { timeout: 120_000 }).toEqual(expect.any(String));

        await open();
        await expect(hub).toBeVisible({ timeout: 60_000 });
        await status.scrollIntoViewIfNeeded();
        await expect(status.getByTestId(new RegExp(`\\.widget\\.environment\\.${environmentId}$`))).toBeVisible({ timeout: 60_000 });
        await expect(status).toContainText('Published app');
        await expect(status).toContainText('Live');
        await expect(status).toContainText('Passing', { timeout: 60_000 });
        await expect(statusEmpty).toBeHidden();

        await docker.changeNativeHealth('app', 'unhealthy');
        await expect(status).toContainText('Down', { timeout: 60_000 });
    });
});
