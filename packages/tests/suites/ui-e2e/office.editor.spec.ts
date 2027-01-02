import { expect as baseExpect, test, type Page } from '@playwright/test';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_OPERATION_GET_ACTION_ID_V1, ACTION_OPERATION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ActionOperationGetV1ResponseSchema, ActionOperationListV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { MACHINE_ACCESS_GRANT_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machine/accessActionIdsV1';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { MachineAccessMutationResultV1Schema, MachineKeyPreparationResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { TEAM_CREATE_ACTION_ID_V1, TEAM_MEMBER_ADD_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { OFFICE_EDITOR_OPEN } from '../../../plugins/office-editor/src/openContract';
import { runCaptureResult } from '../../../../apps/stack/scripts/utils/proc/proc.mjs';
import { buildProjectOpenRoute } from '../../../../apps/ui/sources/components/projects/activation/projectOpenRoute.mjs';
import { prepareNativeCustody } from '../../../../apps/cli/src/test-setup';
import { createTestAuth } from '../../src/testkit/auth';
import { applyTrustedLocalPluginFixture } from '../../src/testkit/externalSessionLiveLifecycleFixture';
import type { StartedDaemon } from '../../src/testkit/daemon/daemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { claimTestHomeOwner } from '../../src/testkit/homeOwner';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { waitFor } from '../../src/testkit/timing';
import { readBrowserBearerToken } from '../../src/testkit/uiE2e/assertBrowserCanAccessSession';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { createAccountAndReachConnectMachineState } from '../../src/testkit/uiE2e/createAccountAndReachConnectMachineState';
import { execGit } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { waitForDaemonMachineId } from '../../src/testkit/uiE2e/daemonMachineId';
import { officeFixtureDigest, startOfficeStandInVendor } from '../../src/testkit/uiE2e/officeStandInVendor';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { toTestIdSafeValue } from '../../src/testkit/uiE2e/testIdSafeValue';
import { waitForFrameByTestId } from '../../src/testkit/uiE2e/waitForFrameByTestId';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const fileName = 'editor-trial.xlsx';
const variants = [
    { mode: 'plain', viewport: { width: 1440, height: 900 }, projectNewSessionTestId: 'project-shell-header.newSession' },
    { mode: 'e2ee', viewport: { width: 390, height: 844 }, projectNewSessionTestId: 'project-header-new-session' },
] as const;
const workbookEditions = {
    original: 'sheet-plain.xlsx',
    saved: 'workbook-review-after.xlsx',
    newest: 'sheet-priced.xlsx',
    draft: 'workbook-review-before.xlsx',
} as const;
// Every answer here crosses the Home and the computer, so a busy worker needs more than the suite's 5 s.
const expect = baseExpect.configure({ timeout: 60_000 });
const menu = 'file-details-header.menu.trigger';
const editorFrame = 'iframe[data-testid=connected-editor-frame]';
const editorClose = 'connected-editor-close';
const copyDraft = 'connected-editor-save-copy';
const dropDraft = 'connected-editor-use-newest';
const homePreviewPath = /^\/(?:v1\/local-services\/(?:preview|public)(?:[/?-]|$)|preview-service(?:[/?]|$))/u;

function workbookFixture(name: string) {
    return readFile(join(repoRootDir(), 'packages/plugins/document-previews/test/fixtures/office', name));
}

test.use({ ...secretBearingBrowserCapturePolicy, ignoreHTTPSErrors: true });

type ProjectTarget = Readonly<{
    appUrl: string;
    serverId: string;
    machineId: string;
    workspace: string;
    projectNewSessionTestId: (typeof variants)[number]['projectNewSessionTestId'];
}>;

async function attachProject(page: Page, target: ProjectTarget) {
    const checkout = buildProjectOpenRoute({ serverId: target.serverId, machineId: target.machineId,
        source: { kind: 'folder', path: target.workspace }, materialization: { kind: 'attach' } });
    const openProjectUrl = new URL(checkout.pathname, target.appUrl);
    openProjectUrl.search = new URLSearchParams(checkout.params).toString();
    await gotoDomContentLoadedWithRetries(page, openProjectUrl.href, 120_000);
    const submit = page.getByTestId('projects.open.submit');
    await expect(submit).toBeEnabled({ timeout: 120_000 });
    await submit.click();
}

async function openProjectSessionFiles(page: Page, target: ProjectTarget) {
    await attachProject(page, target);
    const newSession = page.getByTestId(target.projectNewSessionTestId).filter({ visible: true });
    await expect(newSession, 'the Project header offers New Session').toBeVisible({ timeout: 120_000 });
    const projectUrl = page.url();
    await newSession.click();
    const composer = page.getByTestId('new-session-composer-input').filter({ visible: true });
    await composer.fill('Review the workbook in this Project Checkout.');
    const send = page.getByTestId('new-session-composer-send');
    // Send waits for the computer, which can be out of reach for a moment on a busy worker.
    await expect(send).toBeEnabled({ timeout: 120_000 });
    await send.click();
    const docked = page.getByTestId('new-session-docked-open').filter({ visible: true });
    const running = page.getByTestId('session-composer-input').filter({ visible: true });
    await expect(running.or(docked).first()).toBeVisible({ timeout: 120_000 });
    if (!(await running.first().isVisible())) await docked.click();
    await expect(running.first()).toBeVisible({ timeout: 120_000 });
    const sessionId = new URL(page.url()).pathname.match(/^\/session\/([^/]+)/)?.[1];
    if (!sessionId) throw new Error('Project composer did not create a Session');
    return { projectUrl, filesUrl: new URL(`/session/${sessionId}/files`, target.appUrl).href };
}

// Somebody else's computer starts an Agent only with the guest's own account or key. The files need no Agent,
// so the guest works in the Project's Code page.
async function openProjectCode(page: Page, target: ProjectTarget) {
    await attachProject(page, target);
    await expect(page.getByTestId(target.projectNewSessionTestId).filter({ visible: true })).toBeVisible({ timeout: 120_000 });
    const project = new URL(page.url()).pathname.match(/^\/projects\/(?!open(?:\/|$))[^/]+/)?.[0];
    if (!project) throw new Error('The Project has no address');
    const code = new URL(`${project}/code`, target.appUrl);
    code.searchParams.set('serverId', target.serverId);
    return code.href;
}

async function connectOfficeAccount(page: Page, appUrl: string, destination: string) {
    const settings = new URL('/settings/connected-services/account', appUrl);
    settings.searchParams.set('pluginId', 'happier.office-editor');
    settings.searchParams.set('localId', 'collabora');
    settings.searchParams.set('add', '1');
    await gotoDomContentLoadedWithRetries(page, settings.href, 120_000);
    const server = page.getByTestId('connected-account-configuration:server');
    await expect(server, 'the installed Collabora connection must be available').toBeVisible();
    await server.fill(destination);
    await page.getByRole('button', { name: 'Connect', exact: true }).last().click();
    await expect(page.getByText(`Connected just now as ${new URL(destination).host}.`)).toBeVisible();
}

async function captureWorkbookFailure(page: Page, phase: string) {
    const mainFrame = page.mainFrame();
    // Read DOM markers only. Frame addresses and iframe attributes can hold the private editor launch.
    const frames = await Promise.all(page.frames().map(async (frame, index) => {
        const main = frame === mainFrame;
        // No named function in here: the test's compiler gives those a helper the page doesn't have.
        const read = await frame.evaluate(isMain => {
            const office = document.getElementById('office');
            const screen = isMain && location.pathname.match(/^\/session\/[^/]+(?:\/(files|details))?\/?$/);
            return {
                surface: screen ? (screen[1] ?? 'session') : undefined,
                elements: Array.from(document.querySelectorAll('[data-testid]')).map(element => ({
                    id: element.getAttribute('data-testid'),
                    visible: element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible',
                })),
                ...(office ? {
                    officeAlert: !!office.closest('[role="alert"]') || !!office.querySelector('[role="alert"]'),
                    officeViewer: office.querySelector('[data-testid="office-page"]')?.getAttribute('data-viewer'),
                } : {}),
            };
        }, main).catch((error: unknown) => {
            // Name why the document can't be read. The message can hold an address, so that is taken out.
            console.info(`Office frame ${index} unreadable: ${String(error).split('\n')[0]!.replace(/[a-z]+:\/\/\S+/giu, '<address>').slice(0, 200)}`);
            return null;
        });
        if (!read) return { index, main, markers: null };
        const { elements, ...facts } = read;
        return { index, main, markers: { ...facts,
            testIds: [...new Set(elements.map(element => element.id))],
            visibleTestIds: [...new Set(elements.filter(element => element.visible).map(element => element.id))],
        } };
    }));
    const width = page.viewportSize()?.width;
    console.info(`Office ${width}px ${phase}: ${JSON.stringify(frames)}`);

    const folder = process.env.HAPPIER_OFFICE_EDITOR_FAILURE_DIR;
    const main = frames.find(frame => frame.main)?.markers;
    // A page whose document can't be read is the one that needs its picture most.
    if (!folder || (main && (!main.surface || !main.visibleTestIds.some(id =>
        id === 'session-files-screen' || id === 'file-details-header.title')))) return;
    await saveMaskedPicture(page, folder, `${width}-${phase}`);
}

/** The editor frame and every field stay out of the picture. */
async function saveMaskedPicture(page: Page, folder: string, name: string) {
    await mkdir(folder, { recursive: true });
    await page.screenshot({
        path: join(folder, `office-failure-${name}-retry-${test.info().retry}.png`),
        animations: 'disabled',
        timeout: 20_000,
        style: `${editorFrame}, input, textarea, [contenteditable="true"] { visibility: hidden !important; }`,
    });
}

async function openWorkbook(page: Page, filesUrl: string) {
    await gotoDomContentLoadedWithRetries(page, filesUrl, 120_000);
    const row = page.getByTestId(`repository-tree-row-${toTestIdSafeValue(fileName)}`).filter({ visible: true });
    // Returning to Files can restore the detail that was already open.
    const workbook = page.getByTestId('file-details-header.title').filter({ hasText: fileName, visible: true });
    let phase = 'workbook-locating';
    try {
        // On a phone the address opens Files itself; the file its tab held can show for a moment before.
        const phone = (page.viewportSize()?.width ?? 0) < 600;
        await expect(phone ? row.first() : workbook.or(row).first(), 'the workbook is open or available in Files')
            .toBeVisible();
        if (!phone && await workbook.first().isVisible()) {
            phase = 'workbook-restored';
        } else {
            phase = 'workbook-clicking';
            await row.click();
            phase = 'workbook-clicked';
        }
        await expect(workbook.first()).toHaveText(fileName, { timeout: 60_000 });
    } catch (error) {
        await captureWorkbookFailure(page, phase).catch(() => console.info(`Office ${phase}: capture failed`));
        throw error;
    }
}

async function openFileMenu(page: Page) {
    await page.getByTestId(menu).click();
    await expect(page.getByTestId('file-menu-download')).toBeVisible();
}

async function openReviewedEditor(page: Page, destination: string) {
    try {
        const preview = await waitForFrameByTestId(page, 'office-page');
        await expect(preview.getByTestId('office-page')).toHaveAttribute('data-viewer', 'ready', { timeout: 60_000 });
    } catch (error) {
        await captureWorkbookFailure(page, 'preview').catch(() => console.info('Office preview: capture failed'));
        throw error;
    }
    await openFileMenu(page);
    await page.getByTestId(/^file-menu-connected-editor-/).and(page.getByRole('menuitem')).click();
    const dialog = page.getByTestId('connected-editor-dialog');
    await expect(dialog.getByRole('img', { name: fileName })).toBeVisible();
    await expect(dialog.getByTestId('connected-editor-server')).toHaveText(new URL(destination).host);
    await dialog.getByTestId('connected-editor-open').click();
    // Scope the frame by its rendered vendor content. Never read or log its private launch URL.
    await waitForFrameByTestId(page, 'office-stand-in-loaded');
    // The document has the whole page below the head, on a phone too: a frame without a height is 150 px.
    const box = await page.locator(editorFrame).boundingBox();
    const viewport = page.viewportSize();
    if (!box || !viewport) throw new Error('The open editor has no place on the page.');
    expect(box.height).toBeGreaterThan(viewport.height * 0.8);
}

async function changeWorkbook(page: Page, edition: keyof typeof workbookEditions) {
    const frame = await waitForFrameByTestId(page, 'office-stand-in-loaded');
    await frame.getByRole('textbox', { name: 'Workbook text' }).fill(edition);
    await expect(frame.getByRole('status')).toHaveText('Edit pending');
    return frame;
}

async function closeEditor(page: Page) {
    await page.getByTestId(editorClose).click();
    await expect(page.locator(editorFrame)).toHaveCount(0);
}

async function switchToAnotherAccount(page: Page, appUrl: string) {
    await gotoDomContentLoadedWithRetries(page, new URL('/settings/account', appUrl).href, 120_000);
    await page.getByTestId('settings-account-logout').click();
    const welcome = page.getByTestId('welcome-decision-panel').filter({ visible: true });
    const approve = page.getByTestId('actions.confirmation-review.decision-approve').filter({ visible: true });
    await expect(approve.or(welcome).first()).toBeVisible();
    if (await approve.isVisible()) await approve.click();
    await expect(welcome).toBeVisible();
    await createAccountAndReachConnectMachineState({ page, requirePersistedAuthCredentials: false });
}

async function readWorkbookDigests(workspace: string) {
    const names = await readdir(workspace, { withFileTypes: true });
    return await Promise.all(names.filter(name => name.isFile() && name.name.endsWith('.xlsx'))
        .map(async name => officeFixtureDigest(await readFile(join(workspace, name.name)))));
}

async function expectOutsideAccountRefusal(serverUrl: string, target: {
    machineId: string;
    rootPath: string;
    path: string;
}) {
    const outsider = await createTestAuth(serverUrl, { allowPlain: true });
    const socket = createUserScopedSocketCollector(serverUrl, outsider.token, {
        autoReconnect: false, captureEvents: false, declareCurrentAccountStoredContentCompatibility: true,
    });
    try {
        socket.connect();
        await waitFor(() => socket.isConnected(), { context: 'outsider Account connected to Home' });
        const refused = await socket.rpcCall(`${target.machineId}:${RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE}`, {
            rootPath: target.rootPath, path: target.path,
        });
        expect({ ok: refused.ok, errorCode: refused.errorCode, hasResult: refused.result !== undefined })
            .toEqual({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, hasResult: false });
    } finally {
        socket.close();
    }
}

async function expectNoHomePreviewRequests(server: StartedServer) {
    const output = await readFile(server.proc.stdoutPath, 'utf8');
    const paths = output.split(/\r?\n/u).flatMap(line => {
        if (!line.startsWith('{')) return [];
        try {
            const log: { msg?: string; req?: { url?: string } } = JSON.parse(line);
            return log.msg === 'incoming request' && typeof log.req?.url === 'string' ? [log.req.url] : [];
        } catch {
            return [];
        }
    });
    expect(paths.some(path => path.startsWith('/v1/account/')), 'Home request logging captured authenticated traffic').toBe(true);
    expect(paths.filter(path => homePreviewPath.test(path)).length, 'Home document Preview request count').toBe(0);
}

async function captureWalkScreenshot(page: Page, width: number, phase: string) {
    const folder = process.env.HAPPIER_OFFICE_EDITOR_EVIDENCE_DIR;
    if (!folder) return;
    // Named screenshots follow asserted Office states with synthetic workbook content.
    // Pairing, signup, credentials and generic failure screenshots stay disabled.
    await mkdir(folder, { recursive: true });
    await page.screenshot({
        path: join(folder, `editor-walk-${width}-${phase}.png`),
        animations: 'disabled',
    });
}

async function shareOwnerMachineWithTeamMember(page: Page, params: Readonly<{
    testDir: string;
    cliHomeDir: string;
    serverUrl: string;
    webappUrl: string;
    serverId: string;
    machineId: string;
    ownerAccount: string;
    memberAccount: string;
}>) {
    // The F9 Team fixture and guest-file journey share the same signed Action path.
    const invoke = async (label: string, actionId: string, input: unknown) => {
        const reply = await runCliJson({
            testDir: params.testDir, cliHomeDir: params.cliHomeDir, serverUrl: params.serverUrl,
            webappUrl: params.webappUrl, env: process.env, label, acceptedExitCodes: [0, 1],
            launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
            args: ['actions', 'invoke', actionId, '--input-json', JSON.stringify(input), '--yes', '--json',
                '--server-id', params.serverUrl],
        });
        expect(reply.ok, `the owner's signed ${label} Action succeeded`).toBe(true);
        return reply.data;
    };
    const team = TeamCreationResultV1Schema.parse(await invoke('team-create', TEAM_CREATE_ACTION_ID_V1, {
        v: 1, initialOwnerAccountId: params.ownerAccount, name: 'Workbook collaborators', requestKey: randomUUID(),
    }));
    await invoke('team-member-add', TEAM_MEMBER_ADD_ACTION_ID_V1, {
        v: 1, teamId: team.id, accountId: params.memberAccount, role: 'member', historyAccess: 'all_existing',
    });
    const target = { serverId: params.serverId, machineId: params.machineId };
    // A paired terminal only asks for the share. Its signed-in person approves it in the App.
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(await invoke('machine-grant', MACHINE_ACCESS_GRANT_SET_ACTION_ID_V1, {
        ...target, principal: { kind: 'account', accountId: params.memberAccount }, level: 'view', accessClass: 'full',
    }));
    await gotoDomContentLoadedWithRetries(page,
        `${params.webappUrl}/inbox/approvals/${encodeURIComponent(artifactId)}?serverId=${encodeURIComponent(params.serverId)}`, 120_000);
    await page.getByTestId('approvals.approve').click();
    const readRequest = async () => ApprovalRequestGetResultV1Schema.parse(
        await invoke('machine-grant-read', 'approval.request.get', { artifactId })).request;
    await expect.poll(async () => (await readRequest()).status, 'the approved share took effect').toBe('executed');
    const grant = MachineAccessMutationResultV1Schema.parse((await readRequest()).execution?.result);
    expect(grant.kind, 'the owner shared the computer').toBe('saved');
    if (grant.kind === 'saved' && grant.canPrepareKeys) {
        const keys = MachineKeyPreparationResultV1Schema.parse(await invoke('machine-prepare-keys', 'machines.access.prepareKeys', target));
        expect(keys.kind).toBe('prepared');
    }
}

async function expectPrivateLaunchAbsentFromActivity(params: Readonly<{
    vendor: Awaited<ReturnType<typeof startOfficeStandInVendor>>;
    testDir: string;
    cliHomeDir: string;
    serverUrl: string;
    webappUrl: string;
    serverId: string;
    machineId: string;
    accountId: string;
    createdAtFromMs: number;
}>) {
    const env = sanitizeCliTestEnv({
        ...process.env,
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
    });
    const launch = await resolveCliTestLaunchSpec({ testDir: params.testDir, env }, {
        preferSourceEntrypoint: true,
    });
    const scope = { serverId: params.serverId, machineId: params.machineId };
    const read = async (actionId: string, input: unknown): Promise<unknown> => {
        // The paired CLI signs the request. Capture the raw reply before parsing
        // without using the CLI test helper that retains stdout and stderr.
        const reply = await runCaptureResult(launch.command, [
            ...launch.args, 'actions', 'invoke', actionId, '--input-json', JSON.stringify(input),
            '--server-id', params.serverUrl, '--machine-id', params.machineId, '--json',
        ], {
            cwd: launch.cwd ?? repoRootDir(),
            env: {
                ...env,
                ...launch.env,
                CI: '1',
                HAPPIER_SESSION_AUTOSTART_DAEMON: '0',
                HAPPIER_HOME_DIR: params.cliHomeDir,
                HAPPIER_SERVER_URL: params.serverUrl,
                HAPPIER_WEBAPP_URL: params.webappUrl,
                HAPPIER_VARIANT: 'dev',
            },
            timeoutMs: 120_000,
        });
        expect(params.vendor.containsPrivateMaterial(reply.out + reply.err),
            'the raw Activity reply contains private launch material').toBe(false);
        expect(reply.ok, 'the signed Activity read succeeded').toBe(true);
        for (const line of reply.out.split(/\r?\n/u).reverse()) {
            if (!line.trimStart().startsWith('{')) continue;
            let envelope: { ok?: boolean; kind?: string; data?: { execution?: { result?: unknown }; result?: unknown } };
            try { envelope = JSON.parse(line); } catch { continue; }
            if (envelope?.ok === true && typeof envelope.kind === 'string') {
                return envelope.data?.execution?.result ?? envelope.data?.result ?? envelope.data;
            }
        }
        throw new Error('The signed Activity read did not return a result');
    };
    try {
        const listed = ActionOperationListV1ResponseSchema.safeParse(await read(ACTION_OPERATION_LIST_ACTION_ID_V1, {
            ...scope, createdAtFromMs: params.createdAtFromMs,
        }));
        if (!listed.success) throw new Error('The signed Activity list returned an invalid result');
        const actionId = buildQualifiedPluginContributionKey(OFFICE_EDITOR_OPEN);
        const matches = listed.data.items.filter(operation => operation.actionId === actionId);
        expect(matches.length, 'the opened editor has one Activity record').toBe(1);
        const found = ActionOperationGetV1ResponseSchema.safeParse(await read(ACTION_OPERATION_GET_ACTION_ID_V1, {
            ...scope, operationId: matches[0]!.operationId,
        }));
        expect(found.success && found.data.kind === 'found' && found.data.operation.state === 'succeeded'
            && found.data.operation.scope.accountId === params.accountId,
            'the exact Activity record belongs to the requester and shows a successful close').toBe(true);
    } finally {
        await launch.cleanup?.();
    }
}

for (const { mode, viewport, projectNewSessionTestId } of variants) {
    test.describe(`connected Office editor (${mode}, ${viewport.width}px)`, () => {
        test.use({ viewport });
        const testDir = run.testDir(`office-editor-${mode}`);
        const workspace = join(testDir, 'workspace');
        const workbookPath = join(workspace, fileName);
        const cliHomeDir = join(testDir, 'cli-home');
        const storageScope = `e2e-${run.runId}-office-editor-${mode}`;
        const env = {
            ...process.env,
            CI: '0',
            EXPO_PUBLIC_DEBUG: '1',
            EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
        };
        let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
        let server: StartedServer | undefined;
        let vendor: Awaited<ReturnType<typeof startOfficeStandInVendor>> | undefined;
        let ui: StartedUiWeb | undefined;
        let daemon: StartedDaemon | undefined;

        test.beforeAll(async () => {
            test.setTimeout(2 * resolveUiWebBeforeAllTimeoutMs(env));
            await mkdir(workspace, { recursive: true });
            execGit(workspace, ['init']);
            await writeFile(workbookPath, await workbookFixture('sheet-plain.xlsx'));
            const edits = await Promise.all(Object.entries(workbookEditions).map(async ([name, fixture]) =>
                [name, await workbookFixture(fixture)] as const));
            vendor = await startOfficeStandInVendor(testDir, new Map(edits));
            await prepareNativeCustody(join(repoRootDir(), 'apps', 'cli'), undefined, { sessionTargets: false });
            postgres = await startDatabaseWorkbenchPostgres();
            server = await startServerLight({
                testDir, dbProvider: 'postgres', startupTimeoutMs: 300_000,
                extraEnv: {
                    DATABASE_URL: postgres.homeDatabaseUrl,
                    HAPPIER_SERVER_LOG_FORMAT: 'json',
                    HAPPIER_SERVER_LOG_LEVEL: 'info',
                    AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
                    HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
                    HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
                    HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__ENABLED: '1',
                    HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ENABLED: '1',
                    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                    HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode,
                },
            });
            console.info(`Office ${mode}: Home ready`);
            const uiEnv = { ...env, EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl };
            ui = await startUiWeb({ testDir, env: uiEnv });
            console.info(`Office ${mode}: browser App ready`);
        });

        test.afterAll(async () => {
            test.setTimeout(180_000);
            const outcomes = [];
            for (const service of [daemon, ui, server, postgres, vendor]) {
                outcomes.push(...await Promise.allSettled([service?.stop()]));
            }
            const errors = outcomes.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
            if (errors.length > 0) throw new AggregateError(errors, 'Office editor fixture cleanup failed');
        });

        async function reportFailedPages(pages: readonly Page[], who: string) {
            const controls = ['brand-hero-get-started', 'welcome-primary-start', 'welcome-create-account',
                'welcome-decision-panel', 'onboarding-wizard-skip', 'home-hub', 'session-getting-started-kind-connect_machine',
                'projects.open.submit', projectNewSessionTestId, 'session-files-screen', 'new-session-composer-input', 'new-session-composer-send',
                'repository-tree-toolbar', menu, 'connected-editor-dialog',
                'connected-editor-saved', copyDraft, dropDraft];
            const folder = process.env.HAPPIER_OFFICE_EDITOR_FAILURE_DIR;
            for (const [index, candidate] of pages.entries()) {
                if (folder) await saveMaskedPicture(candidate, folder, `${mode}-${who}-${index}`)
                    .catch((error: unknown) => console.info(`Office ${mode}: no picture (${String(error).split('\n')[0]!.replace(/[a-z]+:\/\/\S+/giu, '<address>').slice(0, 160)})`));
                const covering = await candidate.getByTestId(copyDraft).first().evaluate(button => {
                    const box = button.getBoundingClientRect();
                    return document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2).slice(0, 6)
                        .map(element => `${element.closest('[data-testid]')?.getAttribute('data-testid') ?? element.tagName} ${element.getAttribute('class') ?? ''} ${Math.round(element.getBoundingClientRect().y)}+${Math.round(element.getBoundingClientRect().height)}`);
                }, undefined, { timeout: 2_000 }).catch(() => null);
                if (covering) console.info(`Office ${mode}: over the copy button ${JSON.stringify(covering)}`);
                const state = await Promise.all(controls.map(async id => [
                    id, await candidate.getByTestId(id).first().isVisible().catch(() => false),
                ] as const));
                // No page URLs, inputs, frame URLs, console payloads or browser storage leave this probe.
                console.info(`Office ${mode}: visible controls (${who}) ${JSON.stringify(state.filter(([, visible]) => visible).map(([id]) => id))}`);
            }
        }

        test.afterEach(async ({ context }, info) => {
            if (info.status !== info.expectedStatus) await reportFailedPages(context.pages(), 'page');
        });

        test(`${mode === 'plain' ? 'owner and guest edit' : 'owner edits'} through the same real Project Checkout and daemon`, async ({ page, browser }) => {
            test.setTimeout(resolveUiWebBeforeAllTimeoutMs(env));
            if (!server || !ui || !vendor) throw new Error('The App, Home and stand-in vendor must be running');
            const activeVendor = vendor;
            const serverUrl = server.baseUrl;
            const appUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
            const initialBytes = await workbookFixture('sheet-plain.xlsx');
            const lastSaveBytes = await workbookFixture('workbook-review-after.xlsx');
            const otherWriterBytes = await workbookFixture('sheet-priced.xlsx');
            const refusedDraft = await workbookFixture('workbook-review-before.xlsx');
            const allDigests = new Set([initialBytes, lastSaveBytes, otherWriterBytes, refusedDraft].map(officeFixtureDigest));
            expect(allDigests.size).toBe(4);
            const agent = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false });
            daemon = await authenticateAndStartDaemon({
                page, testDir, cliHomeDir,
                serverUrl, uiBaseUrl: appUrl, requireMachineControlReady: true,
                extraEnv: { HAPPIER_CLAUDE_PATH: agent.executablePath, CLAUDE_CONFIG_DIR: agent.configDir,
                    HAPPIER_TAILSCALE_BIN: vendor.tailscaleBin, NODE_EXTRA_CA_CERTS: vendor.caCertificatePath,
                    HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: workspace },
            });
            const ownerToken = await readBrowserBearerToken(page);
            const ownerAccount = await fetchAccountId(serverUrl, ownerToken);
            const accountState = await fetch(new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, serverUrl), {
                headers: { authorization: `Bearer ${ownerToken}` },
            });
            expect(accountState.status).toBe(200);
            const currentness = await accountState.json() as { mode?: string };
            expect(currentness.mode).toBe(mode);
            console.info(`Office ${mode}: daemon paired`);
            // When the loaded App provides Office separately, use the normal daemon
            // development-install path with the run's manifest-bearing plugin root.
            const officePluginRoot = process.env.HAPPIER_E2E_OFFICE_PLUGIN_ROOT;
            if (officePluginRoot) {
                await applyTrustedLocalPluginFixture({ daemonPort: daemon.state.httpPort,
                    controlToken: daemon.state.controlToken, pluginRoot: officePluginRoot,
                    pluginId: 'happier.office-editor', interactionId: 'office-editor-stand-in' });
            }
            const [serverId, machineId] = await Promise.all([
                resolveCanonicalServerIdForUi(serverUrl),
                waitForDaemonMachineId({ cliHomeDir }),
            ]);
            const projectTarget = { appUrl, serverId, machineId, workspace, projectNewSessionTestId };
            const { projectUrl, filesUrl } = await openProjectSessionFiles(page, projectTarget);
            await openWorkbook(page, filesUrl);
            await openFileMenu(page);
            console.info(`Office ${mode}: ordinary Files and Download control passed`);
            await expect(page.getByTestId(/^file-menu-connected-editor-/)).toHaveCount(0);

            const destination = vendor.vendorUrl;
            await connectOfficeAccount(page, appUrl, destination);

            await openWorkbook(page, filesUrl);
            const browserMessages: string[] = [];
            page.context().on('console', message => { browserMessages.push(message.text()); });
            const createdAtFromMs = Date.now();
            await openReviewedEditor(page, destination);
            console.info(`Office ${mode}: vendor frame opened`);
            await captureWalkScreenshot(page, viewport.width, 'open');
            const original = vendor.launch(0);
            expect(original.openedDigest).toBe(officeFixtureDigest(initialBytes));
            await expectOutsideAccountRefusal(serverUrl, { machineId, rootPath: workspace, path: workbookPath });
            await expect(original.probePrivateAddresses()).resolves.toEqual({ wrong: 404, missing: 404 });
            await expectNoHomePreviewRequests(server);

            const edited = await changeWorkbook(page, 'saved');
            await edited.getByRole('button', { name: 'Save' }).click();
            await expect(edited.getByRole('status')).toHaveText('Saved by vendor');
            expect(officeFixtureDigest(await readFile(workbookPath))).toBe(officeFixtureDigest(lastSaveBytes));
            await closeEditor(page);
            await expect(original.unlock()).resolves.toBe(200);
            await expect(page.getByTestId('connected-editor-saved')).toBeVisible();
            await expectPrivateLaunchAbsentFromActivity({
                vendor, testDir, cliHomeDir, serverUrl, webappUrl: appUrl,
                serverId, machineId, accountId: ownerAccount, createdAtFromMs,
            });
            await openReviewedEditor(page, destination);
            const vanish = vendor.launch(1);
            expect(vanish.openedDigest).toBe(officeFixtureDigest(lastSaveBytes));
            await changeWorkbook(page, 'original');
            expect(officeFixtureDigest(await readFile(workbookPath))).toBe(officeFixtureDigest(lastSaveBytes));

            const context = page.context();
            await page.close();
            await expect(vanish.saveOnExit()).resolves.toEqual({ status: 200 });
            await expect(vanish.unlock()).resolves.toBe(200);
            expect(officeFixtureDigest(await readFile(workbookPath))).toBe(officeFixtureDigest(initialBytes));

            console.info(`Office ${mode}: save, close, reopen and tab-loss bytes verified`);
            const reopenedPage = await context.newPage();
            reopenedPage.on('crash', () => console.info(`Office ${mode}: the reopened page crashed`));
            await openWorkbook(reopenedPage, filesUrl);
            await expect(reopenedPage.getByTestId('connected-editor-saved')).toHaveCount(0);
            await openReviewedEditor(reopenedPage, destination);
            expect(vendor.launch(2).openedDigest).toBe(officeFixtureDigest(initialBytes));
            await closeEditor(reopenedPage);
            await expect(vendor.launch(2).unlock()).resolves.toBe(200);
            await expect(reopenedPage.getByTestId(menu)).toBeVisible();
            await expect(reopenedPage.getByTestId('connected-editor-saved')).toHaveCount(0);

            async function refuseEdit(index: number, newerBytes: Uint8Array) {
                await openReviewedEditor(reopenedPage, destination);
                await changeWorkbook(reopenedPage, 'draft');
                await writeFile(workbookPath, newerBytes);
                await closeEditor(reopenedPage);
                const stale = activeVendor.launch(index);
                await expect(stale.saveOnExit()).resolves.toEqual({ status: 409, conflictCode: 1010 });
                await expect(stale.unlock()).resolves.toBe(200);
                expect(officeFixtureDigest(await readFile(workbookPath))).toBe(officeFixtureDigest(newerBytes));
                await expect(reopenedPage.getByTestId(copyDraft)).toHaveText('Save as a copy');
                await expect(reopenedPage.getByTestId(dropDraft)).toHaveText('Use this, drop mine');
                if (index === 3) await captureWalkScreenshot(reopenedPage, viewport.width, 'refused');
            }
            await refuseEdit(3, otherWriterBytes);
            await openWorkbook(reopenedPage, filesUrl);
            // The page loads anew and asks the computer for the kept version first.
            await expect(reopenedPage.getByTestId(copyDraft)).toBeVisible();
            await reopenedPage.getByTestId(copyDraft).click();
            await expect(reopenedPage.getByTestId(copyDraft)).toHaveCount(0);
            const expectedCopies = [officeFixtureDigest(otherWriterBytes), officeFixtureDigest(refusedDraft)].sort();
            expect((await readWorkbookDigests(workspace)).sort()).toEqual(expectedCopies);

            await refuseEdit(4, lastSaveBytes);
            await reopenedPage.getByTestId(dropDraft).click();
            await expect(reopenedPage.getByTestId(dropDraft)).toHaveCount(0);
            await openWorkbook(reopenedPage, filesUrl);
            await expect(reopenedPage.getByTestId(dropDraft)).toHaveCount(0);
            expect((await readWorkbookDigests(workspace)).sort())
                .toEqual([officeFixtureDigest(lastSaveBytes), officeFixtureDigest(refusedDraft)].sort());

            console.info(`Office ${mode}: stale refusal and both recovery choices verified`);
            const guestEdits = mode === 'plain';
            if (guestEdits) {
                const claim = await claimTestHomeOwner({ server, accountId: ownerAccount, dbProvider: 'postgres', env });
                expect(claim.result.status).toBe('claimed');
                const guestContext = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
                guestContext.on('console', message => { browserMessages.push(message.text()); });
                try {
                    const guestPage = await guestContext.newPage();
                    await gotoDomContentLoadedWithRetries(guestPage, appUrl, 120_000);
                    await createAccountAndReachConnectMachineState({ page: guestPage, requirePersistedAuthCredentials: false });
                    const guestToken = await readBrowserBearerToken(guestPage);
                    const memberAccount = await fetchAccountId(serverUrl, guestToken);
                    expect(memberAccount === ownerAccount, 'the guest joined with a distinct Account').toBe(false);
                    const guestMode = await fetch(new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, serverUrl), {
                        headers: { authorization: `Bearer ${guestToken}` },
                    });
                    expect(guestMode.status).toBe(200);
                    expect((await guestMode.json() as { mode?: string }).mode).toBe(mode);
                    const approvalPage = await context.newPage();
                    await shareOwnerMachineWithTeamMember(approvalPage, { testDir, cliHomeDir, serverUrl,
                        webappUrl: appUrl, serverId, machineId, ownerAccount, memberAccount });
                    await approvalPage.close();

                    const guestFilesUrl = await openProjectCode(guestPage, projectTarget);
                    await openWorkbook(guestPage, guestFilesUrl);
                    await openFileMenu(guestPage);
                    await expect(guestPage.getByTestId(/^file-menu-connected-editor-/)).toHaveCount(0);
                    await connectOfficeAccount(guestPage, appUrl, destination);
                    await openWorkbook(guestPage, guestFilesUrl);
                    await openReviewedEditor(guestPage, destination);
                    const guestLaunch = vendor.launch(5);
                    expect(guestLaunch.openedDigest).toBe(officeFixtureDigest(lastSaveBytes));
                    const guestEdited = await changeWorkbook(guestPage, 'newest');
                    await guestEdited.getByRole('button', { name: 'Save' }).click();
                    await expect(guestEdited.getByRole('status')).toHaveText('Saved by vendor');
                    expect(officeFixtureDigest(await readFile(workbookPath))).toBe(officeFixtureDigest(otherWriterBytes));
                    await closeEditor(guestPage);
                    await expect(guestLaunch.unlock()).resolves.toBe(200);
                    await expect(guestPage.getByTestId('connected-editor-saved')).toBeVisible();
                    const guestStorage = await guestPage.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
                    expect(vendor.containsPrivateMaterial(guestStorage), 'the guest browser storage has no private launch').toBe(false);
                } catch (error) {
                    // The guest's own browser closes here, before the failure is reported.
                    await reportFailedPages(guestContext.pages(), 'guest');
                    throw error;
                } finally {
                    await guestContext.close();
                }
                console.info(`Office ${mode}: Team guest with a separate Connected Account edited the shared workbook`);
            }

            if (viewport.width === 1440) {
                await gotoDomContentLoadedWithRetries(reopenedPage, projectUrl, 120_000);
                await reopenedPage.getByTestId('project-rightpanel-action:files').click();
                const projectFiles = reopenedPage.getByTestId('project-rightpanel-surface-files');
                await expect(projectFiles).toBeVisible();
                await projectFiles.getByTestId(`repository-tree-row-${toTestIdSafeValue(fileName)}`).click();
            }
            await openReviewedEditor(reopenedPage, destination);
            expect(vendor.launch(guestEdits ? 6 : 5).openedDigest)
                .toBe(officeFixtureDigest(guestEdits ? otherWriterBytes : lastSaveBytes));
            if (viewport.width === 1440) {
                const switchPage = await context.newPage();
                await switchToAnotherAccount(switchPage, appUrl);
                const nextAccount = await fetchAccountId(serverUrl, await readBrowserBearerToken(switchPage));
                expect(nextAccount === ownerAccount, 'the browser must now be signed in to a distinct Account').toBe(false);
                await expect(reopenedPage.locator(editorFrame)).toHaveCount(0, { timeout: 60_000 });
                await expect(switchPage.getByTestId(copyDraft)).toHaveCount(0);
                await switchPage.close();
                console.info(`Office ${mode}: Account switch closed the original frame`);
            } else {
                await daemon.stop();
                // The open editor stays, with one line that its computer is away. A result that still got through ends it instead.
                await expect(reopenedPage.getByTestId('connected-editor-away')
                    .or(reopenedPage.getByTestId('connected-editor-stopped-none'))).toBeVisible();
                console.info(`Office ${mode}: daemon stopped reached the App`);
            }
            const browserStorage = await reopenedPage.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
            const logs = [daemon.proc, server.proc, ui.proc].flatMap(proc => proc ? [proc.stdoutPath, proc.stderrPath] : []);
            const processOutput = await Promise.all(logs.map(path => readFile(path, 'utf8')));
            const captured = JSON.stringify([browserMessages, browserStorage, processOutput]);
            expect(vendor.containsPrivateMaterial(captured), 'private launch must stay out of captured logs and browser storage').toBe(false);
            await expectNoHomePreviewRequests(server);
        });
    });
}
