import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import tweetnacl from 'tweetnacl';
import { buildHomeHubArtifactIdV1 } from '@happier-dev/protocol/home';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { createSessionWithCiphertexts } from '../../src/testkit/sessions';
import { readCliAccessKey } from '../../src/testkit/cliAccessKey';
import { prepareRetainedEncryptedSession } from '../../src/testkit/retainedEncryptedSession';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { createTestAuth } from '../../src/testkit/auth';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { sessionListOccurrenceId } from '../../src/testkit/uiE2e/sessionListRowTestId';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { expect, test, type Page, type Request, type Response, type TestInfo } from '@playwright/test';
import { type HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { createHomeQrReverseInviteV2, encodeHomeQrInviteV2Payload, parseHomeQrInviteV2Payload, parseHomeQrPairingStatusV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { firstOpenAppUrl, requireFirstOpenFixtureHome, prepareFirstOpenExternalFixture, resolveFirstOpenFixtureTarget } from '../../src/testkit/uiE2e/firstOpenFixtureTarget';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { readDaemonDiagnostics, startTestDaemon } from '../../src/testkit/daemon/daemon';
import { describeNewerHomeRefusals, startHttpRequestRecordingProxy, type HttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { repoRootDir } from '../../src/testkit/paths';
import { prepareNativeCustody } from '../../../../apps/cli/src/test-setup';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { resolveTestDbProvider, startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { startCliAuthLoginForTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { approveTerminalConnect } from '../../src/testkit/uiE2e/approveTerminalConnect';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { gotoCommittedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { openAccountSettingsFromHome } from '../../src/testkit/uiE2e/openAccountSettingsFromHome';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const testDir = run.testDir('first-open-browser');
const uiEnv = {
    ...process.env,
    EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-first-open`,
};

test.use({
    ...secretBearingBrowserCapturePolicy,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1440, height: 900 },
    launchOptions: async ({ browserName }, use) => {
        // Chromium supplies the scanner's fake camera stream. The detector stub supplies the codes.
        await use(browserName === 'chromium'
            ? { args: ['--enable-unsafe-swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }
            : {});
    },
});
// Each new browser downloads the whole development App, twice in the two-device cases.
test.describe.configure({ timeout: 420_000 });

let server: StartedServer | undefined;
let ui: StartedUiWeb | undefined;
let uiBaseUrl: string;
let fixtureHomeUrl: string;
let newerHomeProxy: HttpRequestRecordingProxy | undefined;
let newerHomeActive = false;
const exerciseNewerHome = process.env.HAPPIER_E2E_FIRST_OPEN_NEWER_HOME === '1';
const target = resolveFirstOpenFixtureTarget(process.env);
const liveStack = target.kind === 'external';

test.beforeAll(async () => {
    if (target.kind === 'external') {
        if (exerciseNewerHome) throw new Error('The newer Home journey needs an owned fixture Home');
        const { appUrl, homeUrl } = await prepareFirstOpenExternalFixture(target);
        uiBaseUrl = appUrl;
        fixtureHomeUrl = homeUrl;
        console.log('First Open worker Home ready', homeUrl);
        return;
    }
    const startupBudgetMs = resolveUiWebBeforeAllTimeoutMs(uiEnv);
    test.setTimeout(startupBudgetMs);
    const port = await reserveAvailablePort();
    const directHomeUrl = `http://127.0.0.1:${port}`;
    if (exerciseNewerHome) {
        newerHomeProxy = await startHttpRequestRecordingProxy({
            targetBaseUrl: directHomeUrl, simulateNewerHome: () => newerHomeActive,
        });
    }
    const homeUrl = newerHomeProxy?.baseUrl ?? directHomeUrl;
    server = await startServerLight({
        testDir,
        port,
        ...(exerciseNewerHome ? { startupTimeoutMs: startupBudgetMs } : {}),
        dbProvider: resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }),
        extraEnv: {
            HAPPIER_PUBLIC_SERVER_URL: homeUrl,
            ...(newerHomeProxy ? { HAPPIER_CANONICAL_SERVER_URL: homeUrl } : {}),
            AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_PAIRING__DESKTOP_QR_MOBILE_SCAN_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
        },
    });
    await requireFirstOpenFixtureHome(server.baseUrl);
    fixtureHomeUrl = newerHomeProxy?.baseUrl ?? server.baseUrl;
    if (target.kind === 'shared-expo') {
        uiBaseUrl = firstOpenAppUrl(target.uiUrl, '/', homeUrl);
        return;
    }
    ui = await startUiWeb({
        testDir,
        env: { ...uiEnv, EXPO_PUBLIC_HAPPY_SERVER_URL: homeUrl },
    });
    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
});

test.afterAll(async () => {
    try {
        await ui?.stop();
    } finally {
        try { await server?.stop(); } finally { await newerHomeProxy?.stop(); }
    }
});

async function openApp(page: Page, path = '/') {
    if (target.kind !== 'local') {
        page.on('response', response => {
            if (new URL(response.url()).pathname.endsWith('/index.ts.bundle')) {
                console.log('First-open bundle', response.status(), response.url());
            }
        });
    }
    await gotoCommittedWithRetries(page, firstOpenAppUrl(
        uiBaseUrl, path, target.kind === 'shared-expo' ? newerHomeProxy?.baseUrl ?? server?.baseUrl : undefined,
    ));
    // A new browser downloads the whole App first. That is not part of the next step's own time.
    await page.locator('#root [data-testid]').first().waitFor({ state: 'attached', timeout: 180_000 });
}

async function expectHome(page: Page) {
    await expect(page.getByTestId('home-hub')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('welcome-decision-panel')).toBeHidden({ timeout: 60_000 });
}

function homeComposer(page: Page) {
    return page.getByTestId('hub-composer.open')
        .or(page.getByTestId('hub-composer.intent').getByTestId('new-session-composer-input'));
}

function emptyMyWork(page: Page) {
    return page.getByTestId('navigation-sidebar').getByTestId('sessions-empty-state-list');
}

async function waitForWelcomeMethods(page: Page) {
    const welcome = page.getByTestId('welcome-decision-panel');
    await expect(welcome).toBeVisible({ timeout: 60_000 });
    await expect(welcome.getByTestId('welcome-auth-loading')).toBeHidden({ timeout: 60_000 });
}

async function revealRecoveryKey(
    page: Page,
    openSettings = (device: Page) => openApp(device, '/settings/account'),
): Promise<string> {
    await openSettings(page);
    const reveal = page.getByTestId('settings-account-recovery-key-reveal');
    await expect(reveal).toBeVisible({ timeout: 60_000 });
    await reveal.press('Enter');
    await page.getByTestId('web-modal-confirm').click();
    await expect(reveal).toHaveAttribute('aria-label', 'Hide recovery key');
    const key = (await page.getByTestId('settings-account-recovery-key-value').innerText()).trim();
    await reveal.press('Enter');
    if (!key) throw new Error('The recovery key is empty');
    return key;
}

async function enterRecoveryKey(page: Page, key: string) {
    await page.getByTestId('restore-manual-secret-input').fill(key);
    await page.getByTestId('restore-manual-submit').click();
    await expectHome(page);
}

async function openRecoveryKeyWay(page: Page) {
    await waitForWelcomeMethods(page);
    await page.getByTestId('welcome-scan-existing-home').click();
    const input = page.getByTestId('restore-manual-secret-input');
    const recoveryWay = page.getByTestId('restore-open-manual');
    await expect(input.or(recoveryWay).first()).toBeVisible();
    if (await recoveryWay.isVisible()) await recoveryWay.click();
    await expect(input).toBeVisible();
}

function countRequests(page: Page, path: string, method: string) {
    let count = 0;
    const observe = (request: Request) => {
        if (request.method() === method && new URL(request.url()).pathname === path) count += 1;
    };
    page.on('request', observe);
    return {
        value: () => count,
        stop: () => page.off('request', observe),
    };
}

function observeConnectResponses(page: Page) {
    const paths = new Set([
        '/v1/features',
        '/v1/features/authenticated',
        '/v1/auth',
        '/v1/auth/request/status',
        '/v1/auth/response',
        '/v1/auth/pairing/start',
        '/v1/auth/pairing/status',
        '/v1/auth/account/response',
        '/v2/auth/account/request',
        '/v1/account/encryption/currentness',
    ]);
    const results = new Map<string, number>();
    const onResponse = (response: Response) => {
        const path = new URL(response.url()).pathname;
        if (!paths.has(path)) return;
        const key = `${response.request().method()} ${path} ${response.status()}`;
        results.set(key, (results.get(key) ?? 0) + 1);
    };
    page.on('response', onResponse);
    return {
        report() {
            if (process.env.HAPPIER_FIRST_OPEN_CAPTURE_DIR) console.log('Connect responses', Object.fromEntries(results));
        },
        stop() { page.off('response', onResponse); },
    };
}

const openingSeenStorageKey = 'mmkv.default\\ui-state:onboarding-history-v1:openingSeenAt';

function readOpeningMarker(page: Page) {
    return page.evaluate(key => Number(localStorage.getItem(key)), openingSeenStorageKey);
}

async function observeOpeningScene(page: Page) {
    await page.addInitScript(() => {
        const observer = new MutationObserver(() => {
            if (!document.querySelector('[data-testid="first-open.scene"]')) return;
            document.documentElement.dataset.openingSceneMounted = 'true';
            observer.disconnect();
        });
        observer.observe(document, { childList: true, subtree: true });
    });
    return () => page.evaluate(() => document.documentElement.dataset.openingSceneMounted === 'true');
}

/**
 * Counts the different pictures the opening draws. A test browser without a graphics card would get the Still form, so
 * its renderer is presented as an ordinary one.
 */
async function observeOpeningPictures(page: Page) {
    await page.addInitScript(() => {
        const pictures = new Set<number>();
        Object.assign(window, { __openingPictures: pictures });
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, options?: Record<string, unknown>) {
            return getContext.call(this, kind, kind === 'webgl2' ? { ...options, failIfMajorPerformanceCaveat: false } : options);
        } as typeof getContext;
        const gl = WebGL2RenderingContext.prototype;
        const getParameter = gl.getParameter;
        gl.getParameter = function (name) {
            const value: unknown = getParameter.call(this, name);
            return typeof value === 'string' ? value.replace(/SwiftShader/g, 'Graphics') : value;
        };
        const draw = gl.drawArraysInstanced;
        gl.drawArraysInstanced = function (...args) {
            draw.apply(this, args);
            const canvas = this.canvas as HTMLCanvasElement;
            if (pictures.size >= 3 || !canvas.closest?.('[data-testid="first-open.scene"]')) return;
            const pixels = new Uint8Array(canvas.width * canvas.height * 4);
            this.readPixels(0, 0, canvas.width, canvas.height, this.RGBA, this.UNSIGNED_BYTE, pixels);
            let picture = 0;
            for (let at = 3; at < pixels.length; at += 4) if (pixels[at]) picture = (Math.imul(picture, 31) + at) | 0;
            if (picture) pictures.add(picture);
        };
    });
    return () => page.evaluate(() => (window as unknown as { __openingPictures: Set<number> }).__openingPictures.size);
}

test('firstOpen.02.F2 and firstOpen.02.F3 remember a first open across a second signed-out boot', async ({ page }) => {
    const sceneMounted = await observeOpeningScene(page);
    await openApp(page);
    const welcome = page.getByTestId('welcome-decision-panel');
    await expect(welcome).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => readOpeningMarker(page)).toBeGreaterThan(0);
    const firstOpenedAt = await readOpeningMarker(page);

    await page.reload({ waitUntil: 'commit' });
    await expect(welcome).toBeVisible({ timeout: 60_000 });
    expect(await readOpeningMarker(page)).toBe(firstOpenedAt);
    expect(await sceneMounted()).toBe(false);
    if (liveStack) {
        // Metro can register an async factory before any caller evaluates it.
        const openingModules = await page.evaluate(() => {
            const metro = (globalThis as typeof globalThis & {
                __r?: { getModules?: () => Map<number, { verboseName?: string; isInitialized?: boolean }> };
            }).__r;
            const modules = metro?.getModules?.();
            if (!modules?.size) throw new Error('The repo-dev Metro module registry is unavailable');
            return Array.from(modules.values())
                .filter(module => module.isInitialized && /\/firstOpen\/FirstOpen(?:Host|Scene)\.tsx$/.test(module.verboseName ?? ''))
                .map(module => module.verboseName);
        });
        expect(openingModules).toEqual([]);
    }
});

function welcomeSignInDestination(page: Page) {
    // A phone with a camera opens on the scanner, whose way to paste a link shows in every camera state.
    return page.getByTestId('restore-requester-qr').or(page.getByTestId('restore-pairing-link-input'))
        .or(page.getByTestId('restore-enter-pairing-link'))
        .filter({ visible: true }).first();
}

test('firstOpen.02.F5 opens a usable welcome in the Still form with system reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const sceneMounted = await observeOpeningScene(page);

    await openApp(page);
    await expect(page.getByTestId('welcome-primary-start')).toBeEnabled({ timeout: 60_000 });
    await expect.poll(() => readOpeningMarker(page)).toBeGreaterThan(0);
    await page.getByTestId('welcome-scan-existing-home').click();
    await expect(welcomeSignInDestination(page)).toBeVisible();
    expect(await sceneMounted()).toBe(false);
});

test('J1 | firstOpen.F1.newHere | firstOpen.03.F1 keeps Welcome in front until Home is ready for typing', async ({ page }, testInfo) => {
    await openApp(page);
    await waitForWelcomeMethods(page);
    await expect(page.getByTestId('first-open.scene')).toBeHidden();
    const start = page.getByTestId('welcome-primary-start');
    const provision = countRequests(page, '/v1/auth', 'POST');
    const checkContinuity = await sampleWelcomeMove(page);
    const sidebarDuringArrival = await page.evaluateHandle(() => {
        const state = { moving: false, showedLoading: false };
        const observer = new MutationObserver(() => {
            if (!document.querySelector('[data-testid="welcome-host"][inert]')) return;
            state.moving = true;
            state.showedLoading ||= Boolean(document.querySelector(
                '[data-testid="navigation-sidebar"] [data-testid="session-getting-started-kind-loading"]',
            ));
        });
        observer.observe(document.body, {
            subtree: true, childList: true, attributes: true, attributeFilter: ['inert'],
        });
        return { state, observer };
    });
    try {
        await start.click();
        await expectHome(page);
        await expect(homeComposer(page).filter({ visible: true }).and(page.locator(':focus'))).toHaveCount(1);
        await checkContinuity();
        expect(await sidebarDuringArrival.evaluate(probe => probe.state)).toEqual({
            moving: true, showedLoading: false,
        });
        expect(provision.value()).toBe(1);
    } catch (error) {
        const layout = await page.evaluate(() => {
            const ids = ['welcome-decision-panel', 'home-hub', 'home-hero', 'home-planet', 'hub-composer.open', 'hub-composer.intent'];
            return {
                path: location.pathname,
                elements: Object.fromEntries(ids.map(id => {
                    const element = document.querySelector(`[data-testid="${id}"]`);
                    const box = element?.getBoundingClientRect();
                    return [id, box ? { width: box.width, height: box.height } : null];
                })),
                focus: document.activeElement?.getAttribute('data-testid') ?? null,
            };
        }).catch(() => null);
        await writeFile(testInfo.outputPath('signup-arrival-state.json'), JSON.stringify({ layout, signupRequests: provision.value() })).catch(() => {});
        throw error;
    } finally {
        await sidebarDuringArrival.evaluate(probe => probe.observer.disconnect());
        await sidebarDuringArrival.dispose();
        provision.stop();
    }

    await expect.poll(() => new URL(page.url()).pathname).toBe('/');
    await expect(page.getByTestId('app-sidebar-nav:sessions').filter({ visible: true })).toBeVisible();
    const empty = emptyMyWork(page);
    await expect(empty).toBeVisible();
    await expect(empty.getByTestId('sessions-empty-state-first-run-action')).toBeVisible();
    await expect(page.getByTestId('navigation-sidebar').locator('[data-testid^="session-list-item-"]')).toHaveCount(0);

    // A reload proves the real landing persisted an Account on this device.
    await page.reload({ waitUntil: 'commit' });
    await expectHome(page);
});

test('J4 | phone signup lands at the root tab shell', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page);
    await waitForWelcomeMethods(page);
    await expect(page.getByTestId('first-open.scene')).toBeHidden();
    await page.getByTestId('welcome-primary-start').click();
    await expectHome(page);
    await expect.poll(() => new URL(page.url()).pathname).toBe('/');
    const nav = page.getByTestId('home-hub-phone-nav-row');
    await expect(nav.getByTestId('main-header-home-line')).toBeVisible();
    await expect(nav.getByTestId('main-header-account-avatar')).toBeVisible();
    await expect(page.getByTestId('tabbar-start-new-session')).toBeVisible();
    await expect(page.getByTestId('home-back')).toBeHidden();
});

/**
 * A new person's own computer: Create Account, the terminal's own `auth login` approved in the App, then its daemon.
 * Everything the computer knows comes from that link; only the Agent's executable is a stand-in.
 */
async function connectOwnComputer(page: Page, testInfo: TestInfo) {
    const home = fixtureHomeUrl;
    // On Linux a source daemon starts Sessions through the CLI's own native helper.
    if (process.platform === 'linux') await prepareNativeCustody(join(repoRootDir(), 'apps', 'cli'), undefined, { sessionTargets: false });
    await openApp(page);
    await waitForWelcomeMethods(page);
    if (liveStack) {
        await createDisposableHomeJourneyAccount(page, home);
    } else {
        await page.getByTestId('welcome-primary-start').click();
    }
    await expectHome(page);

    const cliHomeDir = testInfo.outputPath('cli-home');
    const webappUrl = new URL(uiBaseUrl).origin;
    const cliEnv = { ...process.env, CI: '1', HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_VARIANT: 'dev' };
    const cli = await startCliAuthLoginForTerminalConnect({
        testDir: testInfo.outputPath('terminal'), cliHomeDir, serverUrl: home, webappUrl,
        waitForConnectUrlReady: false, env: cliEnv,
    });
    try {
        // A navigation error would print the link's pairing proof.
        await openApp(page, `/terminal/connect${new URL(cli.connectUrl).hash}`).catch(() => { throw new Error('Could not open the terminal link'); });
        const accept = page.getByTestId('terminal-connect-approve');
        await expect(accept).toBeEnabled({ timeout: 60_000 });
        await accept.click();
        await cli.waitForSuccess();
    } finally {
        await cli.stop();
    }
    await expectHome(page);

    return startTestDaemon({
        testDir: testInfo.outputPath('daemon'),
        happyHomeDir: cliHomeDir,
        env: {
            ...cliEnv, HOME: cliHomeDir, HAPPIER_SERVER_URL: home, HAPPIER_WEBAPP_URL: webappUrl,
            HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        },
        requireMachineControlReady: true,
    });
}

function transcriptMessage(page: Page, text: string) {
    return page.locator('[data-testid^="transcript-message-"]:not([data-testid*=":"])').filter({ hasText: text }).first();
}

/** Asks from Home's composer, waits for the first reply and returns the Session's id. */
async function askFromHome(page: Page, prompt: string) {
    const resting = page.getByTestId('hub-composer.open').filter({ visible: true });
    const input = page.getByTestId('hub-composer.intent').getByTestId('new-session-composer-input');
    await expect(resting.or(input).first()).toBeVisible();
    if (await resting.isVisible()) await resting.click();
    await input.fill(prompt);
    const send = page.getByTestId('new-session-composer-send').filter({ visible: true });
    await expect(send).toBeEnabled({ timeout: 60_000 });
    await send.click();
    await expect(page).toHaveURL(url => url.pathname.startsWith('/session/'), { timeout: 120_000 });
    await expect(transcriptMessage(page, prompt)).toBeVisible({ timeout: 120_000 });
    await expect(transcriptMessage(page, 'FAKE_CLAUDE_OK_1')).toBeVisible({ timeout: 120_000 });
    return decodeURIComponent(new URL(page.url()).pathname.split('/')[2]!);
}

test('J3 | a new person connects a computer, reopens the Session and gets a second reply', async ({ page }, testInfo) => {
    test.setTimeout(900_000);
    const daemon = await connectOwnComputer(page, testInfo);
    try {
        const firstPrompt = 'Say hello from my new computer';
        const secondPrompt = 'Say hello again after reopening';
        await askFromHome(page, firstPrompt);
        const sessionPath = new URL(page.url()).pathname;
        const messages = page.getByTestId('transcript-chat-list').locator(
            '[data-testid^="transcript-message-"]:not([data-testid*=":"]):not([data-testid="transcript-message-cursor"])',
        );

        await test.step('Reload the same Session with exactly one prompt and one reply', async () => {
            await page.reload({ waitUntil: 'commit' });
            await expect(messages, 'Reopened transcript contains two messages').toHaveCount(2, { timeout: 120_000 });
            await expect(messages.filter({ hasText: firstPrompt })).toHaveCount(1);
            await expect(messages.filter({ hasText: 'FAKE_CLAUDE_OK_1' })).toHaveCount(1);
            expect(new URL(page.url()).pathname).toBe(sessionPath);
        });

        await test.step('Send a second prompt and read its reply in the reopened Session', async () => {
            await page.getByTestId('session-composer-input').fill(secondPrompt);
            const send = page.getByTestId('session-composer-send');
            await expect(send).toBeEnabled();
            await send.click();
            await expect(messages.filter({ hasText: 'FAKE_CLAUDE_OK_2' }), 'Second reply in reopened Session')
                .toHaveCount(1, { timeout: 120_000 });
            await expect(messages.filter({ hasText: secondPrompt })).toHaveCount(1);
            await expect(messages).toHaveCount(4);
            expect(new URL(page.url()).pathname).toBe(sessionPath);
        });
    } finally {
        const stopped = await daemon.stop().then(() => true, () => false);
        expect.soft(stopped, 'Stopping the disposable daemon and its Sessions').toBe(true);
    }
});

test('J5 | the first Session is in My work, on the Sessions page and behind the phone tabs', async ({ page }, testInfo) => {
    test.setTimeout(900_000);
    if (!server) throw new Error('The Sessions library journey needs its own Home');
    const ownedHome = server.baseUrl;
    const consoleIssues = new Set<string>();
    let sawNewerHomeUpdate = false;
    if (newerHomeProxy) {
        page.on('websocket', socket => {
            if (new URL(socket.url()).host !== new URL(newerHomeProxy!.baseUrl).host) return;
            socket.on('framereceived', ({ payload }) => {
                if (typeof payload === 'string' && payload.includes('"zzNewField":true')) sawNewerHomeUpdate = true;
            });
        });
        page.on('console', message => {
            if (!newerHomeActive) return;
            if (message.type() !== 'error' && message.type() !== 'warning') return;
            for (const refusal of describeNewerHomeRefusals(message.text())) consoleIssues.add(refusal);
        });
    }
    let daemon: Awaited<ReturnType<typeof connectOwnComputer>> | undefined;
    async function collectRefusals() {
        if (!newerHomeProxy) return [];
        const logs = daemon ? await readDaemonDiagnostics(daemon) : {};
        return [
            ...Array.from(consoleIssues, issue => `App console — ${issue}`),
            ...describeNewerHomeRefusals(Object.values(logs).filter((log): log is string => typeof log === 'string').join('\n'))
                .map(issue => `Background service — ${issue}`),
        ];
    }
    try {
        daemon = await test.step('Create an Account and connect its test computer', () => connectOwnComputer(page, testInfo));
        newerHomeActive = true;
        const sessionId = await askFromHome(page, 'Find me again later');
        const occurrence = sessionListOccurrenceId(await resolveCanonicalServerIdForUi(ownedHome), sessionId);
        const inSession = (url: URL) => url.pathname === `/session/${encodeURIComponent(sessionId)}`;

        const myWork = page.getByTestId('navigation-sidebar').getByTestId(`session-list-item-${occurrence}`);
        await expect(myWork).toBeVisible({ timeout: 60_000 });

        await page.getByTestId('app-rail-more.trigger').filter({ visible: true }).click();
        await page.getByTestId('app-rail-more:sessionsLibrary').click();
        await expect(page).toHaveURL(url => url.pathname === '/sessions');
        await page.getByTestId('sessions-library').getByTestId(`sessions-library-row:${occurrence}`).click();
        await expect(page).toHaveURL(inSession);

        // The same person at phone size, from a cold start. With work to return to, the phone opens on My work.
        await page.setViewportSize({ width: 390, height: 844 });
        await openApp(page);
        const row = page.getByTestId(`session-list-item-${occurrence}`).filter({ visible: true });
        await expect(row).toBeVisible({ timeout: 60_000 });
        await page.getByTestId('tabbar-tab-projects').click();
        await expect(row).toBeHidden();
        await page.getByTestId('tabbar-tab-sessions').click();
        await row.click();
        await expect(page).toHaveURL(inSession);
        await expect(transcriptMessage(page, 'FAKE_CLAUDE_OK_1')).toBeVisible({ timeout: 60_000 });
        await page.goBack();
        await expect(row).toBeVisible();

        await test.step('With more Sessions than one page, All loads the oldest only when continued', async () => {
            const home = ownedHome;
            // No open App: Sessions that arrive live would be listed without reading a page.
            await page.goto('about:blank');
            // The approved terminal holds this Account's keys, so it can add stored Sessions without starting an Agent.
            const credentials = decodeStoredCredentials(await readCliAccessKey(testInfo.outputPath('cli-home')));
            if (!credentials) throw new Error('The connected computer has no Account credentials');
            const seedSession = await prepareRetainedEncryptedSession(home, credentials);
            const seedStoredSession = () => seedSession({ path: '/work/first-open', host: 'fixture', homeDir: '/work', flavor: 'claude' });
            const oldest = await seedStoredSession();
            for (let i = 0; i < SESSION_LIST_PAGE_DEFAULT_LIMIT; i += 5) {
                await Promise.all(Array.from({ length: 5 }, seedStoredSession));
            }

            await page.setViewportSize({ width: 1440, height: 900 });
            await openApp(page, '/sessions');
            const library = page.getByTestId('sessions-library');
            await library.getByTestId('sessions-library:tab:all').click();
            const next = library.getByTestId('sessions-library:continue');
            const olderRow = library.getByTestId(`sessions-library-row:${sessionListOccurrenceId(await resolveCanonicalServerIdForUi(home), oldest.sessionId)}`);
            await expect(next).toBeEnabled({ timeout: 60_000 });
            // Only the rows near the viewport are drawn: look at the end of the loaded page.
            await next.scrollIntoViewIfNeeded();
            await expect(olderRow).toBeHidden();
            const listed = countRequests(page, '/v2/sessions', 'GET');
            const queried = countRequests(page, '/v2/sessions/query', 'POST');
            try {
                await next.click();
                await expect(olderRow).toBeVisible();
                await expect(next).toBeHidden();
                console.log('firstOpen.05.F4 Sessions All continuation', { listed: listed.value(), queried: queried.value() });
                expect(listed.value() + queried.value()).toBe(1);
            } finally {
                listed.stop();
                queried.stop();
            }
        });
        expect(await collectRefusals(), 'Clients refused newer Home answers').toEqual([]);
        if (newerHomeProxy) {
            expect(sawNewerHomeUpdate, 'App received an augmented WebSocket update').toBe(true);
            const requests = newerHomeProxy.entries();
            expect(requests.some(({ method, path }) =>
                (method === 'GET' && /^\/v2\/sessions(?:[?]|$)/.test(path))
                || (method === 'POST' && path === '/v2/sessions/query')),
            'App listed Sessions through the Home proxy').toBe(true);
        }
    } catch (cause) {
        const refusals = await collectRefusals();
        if (refusals.length) throw new Error(`Clients refused newer Home answers:\n${refusals.join('\n')}`, { cause });
        throw cause;
    } finally {
        newerHomeActive = false;
        await daemon?.stop();
    }
});

test('firstOpen.waveC.legacy | an older Account code opens the current recovery for each sign-in state', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const oldLink = '/account?accountConnectKey=retired-test-code';
    const recovery = page.getByTestId('legacy-account-create-new-qr');

    await test.step('the signed-out recovery opens the current Restore flow', async () => {
        await openApp(page, oldLink);
        await expect(recovery).toBeVisible({ timeout: 60_000 });
        await recovery.click();
        await expect(page.getByTestId('restore-route-content')).toBeVisible({ timeout: 60_000 });
    });

    await openApp(page);
    await waitForWelcomeMethods(page);
    await page.getByTestId('welcome-primary-start').click();
    await expectHome(page);
    await test.step('the signed-in recovery opens Add Phone', async () => {
        await openApp(page, oldLink);
        await expect(recovery).toBeVisible({ timeout: 60_000 });
        await recovery.click();
        await expect(page.getByTestId('add-phone-panel')).toBeVisible({ timeout: 60_000 });
        await expect(page).toHaveURL(url => url.pathname === '/settings/add-phone');
    });
});

test('firstOpen.waveC.credentialReturn | cold stored credentials reopen Add Phone and the exact Session sharing destination', async ({ browser }) => {
    if (!server) throw new Error('Credential return requires an isolated fixture Home');
    const baseUrl = server.baseUrl;
    const fixture = await createTestAuth(baseUrl);
    const { sessionId } = await createSessionWithCiphertexts({
        baseUrl,
        token: fixture.token,
        metadataCiphertextBase64: encryptLegacyBase64({
            name: 'Cold return witness', path: '/work/cold-return', homeDir: '/work', flavor: 'claude',
        }, fixture.accountSigningSeed),
    });
    const snapshot = buildAuthBootstrapStorageSnapshot({
        serverUrl: baseUrl, auth: fixture, mode: 'legacy',
        storageScope: uiEnv.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE,
        serverIdentityId: await resolveCanonicalServerIdForUi(baseUrl),
    });
    for (const destination of [
        { path: '/settings/add-phone', testId: 'add-phone-panel', finalPath: '/settings/add-phone' },
        { path: `/session/${sessionId}/sharing`, testId: 'session-collaboration-surface', finalPath: `/session/${sessionId}` },
    ]) {
        await test.step(`opening ${destination.testId} in a cold browser`, async () => {
            const context = await browser.newContext({ reducedMotion: 'reduce' });
            try {
                const restored = await context.newPage();
                await installAuthBootstrapStorageSnapshot(restored, snapshot);
                await openApp(restored, destination.path);
                await expect(restored.getByTestId(destination.testId)).toBeVisible({ timeout: 60_000 });
                await expect(restored).toHaveURL(url => url.pathname === destination.finalPath
                    || url.pathname.startsWith(`${destination.finalPath}/`));
                await expect(restored.getByTestId('welcome-decision-panel')).toBeHidden();
            } finally {
                await context.close();
            }
        });
    }
});

test('firstOpen.01.F2.write changes Home background once and keeps the selection after reload', async ({ page }) => {
    await openApp(page);
    await page.getByTestId('welcome-primary-start').click();
    await expectHome(page);

    const look = page.getByTestId('look-chip');
    const none = page.getByTestId('look-source:none');
    await look.press('Enter');
    await expect(page.getByTestId('look-panel')).toBeVisible();
    await expect(page.getByTestId('look-source:planet')).toHaveAttribute('aria-checked', 'true');

    const settings = countRequests(page, '/v2/account/settings', 'POST');
    try {
        const [saved] = await Promise.all([
            page.waitForResponse(response =>
                response.request().method() === 'POST' && new URL(response.url()).pathname === '/v2/account/settings',
            ),
            none.press('Enter'),
        ]);
        expect(saved.ok()).toBe(true);
        expect(settings.value()).toBe(1);
    } finally {
        settings.stop();
    }

    await page.reload({ waitUntil: 'commit' });
    await expectHome(page);
    await look.press('Enter');
    await expect(none).toHaveAttribute('aria-checked', 'true');
});

async function readOriginalAccountId(homeUrl: string, token: string): Promise<string> {
    const profile = await fetch(new URL('/v1/account/profile?projection=self', homeUrl), {
        headers: { authorization: `Bearer ${token}` },
    });
    if (!profile.ok) throw new Error('The disposable Account profile could not be read');
    return AccountProfileSchema.parse(await profile.json()).id;
}

async function openAccountScannerFromSettings(page: Page) {
    await page.getByTestId('settings-account-add-device').click();
    await page.getByTestId('settings-account-link-new-device').click();
    await expect(page.getByTestId('scan-account-wizard')).toBeVisible();
}

let homeJourneyAccount: { baseUrl: string; token: string } | undefined;

async function createDisposableHomeJourneyAccount(page: Page, baseUrl: string) {
    const home = new URL(baseUrl);
    const [signup, click] = await Promise.allSettled([
        page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home.origin && (url.pathname === '/v1/auth' || url.pathname === '/v2/auth/account/create')
                && response.request().method() === 'POST' && response.ok();
        }).then(async response => {
            const auth: unknown = await response.json();
            if (!auth || typeof auth !== 'object' || !('token' in auth) || typeof auth.token !== 'string') {
                throw new Error('Welcome did not return the disposable Account bearer');
            }
            homeJourneyAccount = { baseUrl, token: auth.token };
            return auth.token;
        }),
        page.getByTestId('welcome-primary-start').click(),
    ]);
    if (click.status === 'rejected') throw click.reason;
    if (signup.status === 'rejected') throw signup.reason;
    return signup.value;
}

test.afterEach(async ({ request }) => {
    const account = homeJourneyAccount;
    if (!account) return;
    homeJourneyAccount = undefined;
    const headers = { authorization: `Bearer ${account.token}` };
    const deleted = await request.post(new URL('/v1/auth/account/delete', account.baseUrl).href, {
        headers, data: { confirmation: 'DELETE' },
    }).then(response => response.status(), () => null);
    const profile = await request.get(new URL('/v1/account/profile', account.baseUrl).href, { headers })
        .then(response => response.status(), () => null);
    expect.soft(deleted, 'Disposable Home Account deletion').toBe(200);
    expect.soft(profile, 'Deleted Home Account bearer').toBe(401);
    console.log('FO_QA1_ACCOUNT_ERASURE', { erase: deleted, readback: profile });
});

function measureTriageTraffic(page: Page, home: string) {
    const origin = new URL(home).origin;
    let sent = 0;
    let received = 0;
    const methods = new Map<string, number>();
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin !== origin || !/^\/v[123]\//.test(url.pathname)) return;
        const path = /^\/v1\/artifacts\/[0-9a-f-]{36}$/.test(url.pathname)
            ? '/v1/artifacts/:id' : url.pathname;
        const key = `${request.method()} ${path}`;
        methods.set(key, (methods.get(key) ?? 0) + 1);
    });
    page.on('websocket', socket => {
        if (new URL(socket.url()).host !== new URL(home).host) return;
        socket.on('framesent', () => sent++);
        socket.on('framereceived', () => received++);
    });
    return () => ({ http: Object.fromEntries([...methods].sort()), socketFrames: { sent, received } });
}

test('firstOpen.07.F3 edits Triage inputs in the signed second client and reopens them', async ({ page, browser }) => {
    test.setTimeout(300_000);
    const baseUrl = server?.baseUrl ?? new URL(uiBaseUrl).searchParams.get('server');
    if (!baseUrl) throw new Error('First Open F3 requires a fixture Home');
    const home = new URL(baseUrl);
    const workerTraffic = measureTriageTraffic(page, baseUrl);
    try {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await openApp(page);
        await waitForWelcomeMethods(page);
        const token = await createDisposableHomeJourneyAccount(page, baseUrl);
        await expectHome(page);
        const recoveryKey = await revealRecoveryKey(page);
        const accountId = await readOriginalAccountId(baseUrl, token);
        const layoutUrl = new URL(`/v1/artifacts/${buildHomeHubArtifactIdV1(accountId)}`, home);
        const isLayoutWrite = (request: Request) => request.method() === 'POST' && request.url() === layoutUrl.href;
        await openApp(page);
        await expectHome(page);

        const section = 'default:happier.triage/latest';
        const headerId = `home-hub.section.${section}.headerInput`;
        const header = page.getByTestId(headerId);
        await expect(header).toContainText('Needs you');
        await page.getByTestId('home-hub.customize').click();
        await page.getByTestId('home-hub.customizing.add').click();
        await page.getByTestId('home-hub.add.search').fill('PRs & Issues');
        await page.getByTestId('home-hub.add.entry.plugin-happier.triage/latest').click();
        await page.getByTestId('home-hub.add.detail.field.view.option.1').click();
        await page.getByTestId('home-hub.add.detail.submit').click();
        await page.keyboard.press('Escape');
        await page.getByTestId('home-hub.customizing.done').click();
        const sibling = page.getByTestId(/^home-hub\.section\..*\.headerInput$/).filter({ hasText: 'By repository' });
        await expect(sibling).toHaveCount(1);
        const siblingId = await sibling.getAttribute('data-testid');
        if (!siblingId || siblingId === headerId) throw new Error('The second Triage placement must have its own identity');
        await expect(header).toContainText('Needs you');

        await header.press('Enter');
        const needsYou = page.getByRole('menuitemradio', { name: 'Needs you' });
        const byRepository = page.getByRole('menuitemradio', { name: 'By repository' });
        await expect(needsYou).toHaveAttribute('aria-checked', 'true');
        await expect(byRepository).toHaveAttribute('aria-checked', 'false');
        await Promise.all([
            page.waitForResponse(response => response.ok() && isLayoutWrite(response.request())),
            byRepository.press('Enter'),
        ]);
        await expect(header).toContainText('By repository');

        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
        try {
            const second = await context.newPage();
            const receiverTraffic = measureTriageTraffic(second, baseUrl);
            try {
                await openApp(second);
                await openRecoveryKeyWay(second);
                await enterRecoveryKey(second, recoveryKey).catch(() => {
                    throw new Error('F3 Recovery Key sign-in did not open Home on the second client');
                });
                const secondHeader = second.getByTestId(headerId);
                const secondSibling = second.getByTestId(siblingId);
                await expect(secondHeader).toContainText('By repository');
                await expect(secondSibling).toContainText('By repository');

                await second.bringToFront();
                await second.getByTestId(`home-hub.section.${section}.frame`).hover();
                const triggerId = `home-hub.${section}.menuTrigger`;
                const trigger = second.getByTestId(triggerId);
                const editInputs = second.getByTestId('editInputs').and(second.getByRole('button', { name: /Edit inputs/ }));
                await trigger.click();
                try {
                    await expect(editInputs).toBeVisible();
                } catch (error) {
                    const state = await second.evaluate((id) => ({
                        focused: document.hasFocus(),
                        visibility: document.visibilityState,
                        expanded: document.querySelector(`[data-testid="${id}"]`)?.getAttribute('aria-expanded'),
                        visibleActionRows: [...document.querySelectorAll('[role="button"][data-testid]')]
                            .filter(item => item.getClientRects().length > 0 && !item.closest('[aria-hidden="true"]'))
                            .map(item => item.getAttribute('data-testid')),
                    }), triggerId).catch(() => null);
                    await test.info().attach('second-client-triage-overflow-state', { body: JSON.stringify(state), contentType: 'application/json' });
                    throw error;
                }
                await second.keyboard.press('Escape');
                await expect(editInputs).toBeHidden();
                await expect(trigger).toBeFocused();
                await trigger.click();
                await editInputs.click();

                const wizard = `home-hub.section.${section}.editInputs`;
                const view = `${wizard}.field.view`;
                const submit = second.getByTestId(`${wizard}.submit`);
                await expect(second.getByTestId(`${view}.option.1`)).toHaveAttribute('aria-checked', 'true');
                let unchangedWrites = 0;
                const countUnchanged = (request: Request) => { if (isLayoutWrite(request)) unchangedWrites++; };
                second.on('request', countUnchanged);
                try {
                    await submit.click();
                    await expect(submit).toBeHidden();
                    expect(unchangedWrites, 'The second client keeps the existing layout on unchanged submit').toBe(0);
                } finally {
                    second.off('request', countUnchanged);
                }

                await trigger.click();
                await editInputs.click();
                await second.getByTestId(`${view}.option.0`).click();
                await Promise.all([
                    second.waitForResponse(response => response.ok() && isLayoutWrite(response.request())),
                    submit.click(),
                ]);
                await expect(secondHeader).toContainText('Needs you');
                await expect(secondSibling).toContainText('By repository');
                await second.reload({ waitUntil: 'commit' });
                await expectHome(second);
                await expect(secondHeader).toContainText('Needs you');
                await expect(secondSibling).toContainText('By repository');

                await page.reload({ waitUntil: 'commit' });
                await expectHome(page);
                await expect(header).toContainText('Needs you');
                await expect(page.getByTestId(siblingId)).toContainText('By repository');
                console.log('FO_QA1_TRIAGE_SECOND_CLIENT_PASSED');
            } finally {
                console.log('FO_QA1_SECOND_CLIENT_TOTAL', JSON.stringify(receiverTraffic()));
            }
        } finally {
            await context.close();
        }
    } finally {
        console.log('FO_QA1_PRIMARY_CLIENT_TOTAL', JSON.stringify(workerTraffic()));
    }
});

test('J2 pairing | firstOpen.F2.approve | firstOpen.03.F2 confirms the new device before approving it and lands it on the same Account', async ({ page, browser, request }, testInfo) => {
    // Includes Home's real pairing expiry and the signed CLI readback.
    test.setTimeout(420_000);
    const home = server?.baseUrl ?? new URL(uiBaseUrl).searchParams.get('server');
    if (!home) throw new Error('Device approval needs a fixture Home');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openApp(page);
    await waitForWelcomeMethods(page);

    const requesterContext = await browser.newContext({ reducedMotion: 'reduce' });
    const requester = await requesterContext.newPage();
    const requesterStatuses = new Set<number>();
    requester.on('response', response => {
        if (new URL(response.url()).pathname === '/v2/auth/account/request') requesterStatuses.add(response.status());
    });
    let stage = 'creating the disposable approver Account';
    let token: string | undefined;
    const acknowledgments = { requesterApproved: false, approverAdded: false };
    try {
        await page.bringToFront();
        const provision = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === new URL(home).origin && response.ok() && response.request().method() === 'POST'
                && (url.pathname === '/v1/auth' || url.pathname === '/v2/auth/account/create');
        }, { timeout: 60_000 });
        void provision.catch(() => {});
        await page.getByTestId('welcome-primary-start').press('Enter');
        const signup = await (await provision).json();
        if (typeof signup.token !== 'string') throw new Error('The approver Account did not return a fixture bearer');
        token = signup.token;
        await expectHome(page);
        stage = 'navigating the requester to Welcome';
        await requester.bringToFront();
        await openApp(requester);
        stage = 'waiting for the requester’s Welcome methods';
        await waitForWelcomeMethods(requester);
        stage = 'opening pairing from Welcome on the requester';
        await requester.getByTestId('welcome-scan-existing-home').click();
        stage = 'showing the registered requester QR';
        await expect(requester.getByTestId('restore-requester-qr')).toBeVisible({ timeout: 60_000 });

        stage = 'disclosing the requester link';
        await requester.getByTestId('restore-requester-link-details').click();
        const linkField = requester.getByTestId('restore-requester-link-value');
        const originalLink = (await linkField.inputValue()).trim();
        if (!originalLink) throw new Error('Pairing link is empty');
        stage = 'waiting for the real requester expiry and replacement';
        await expect(requester.getByTestId('restore-requester-countdown')).toBeVisible();
        await requester.waitForFunction(previous => {
            const field = document.querySelector('[data-testid="restore-requester-link-value"]');
            return field instanceof HTMLInputElement && field.value !== '' && field.value !== previous;
        }, originalLink, { timeout: 150_000 });
        const link = (await linkField.inputValue()).trim();
        if (!link || link === originalLink) throw new Error('The expired pairing link was not replaced');

        const rendezvous = countRequests(page, '/v1/auth/pairing/start', 'POST');
        const approval = countRequests(page, '/v1/auth/account/response', 'POST');
        try {
            stage = 'landing on the signed-in device confirmation';
            await openApp(page, '/restore?view=link');
            await page.bringToFront();
            await page.getByTestId('restore-pairing-link-input').fill(link);
            const approve = page.getByTestId('restore-enrollment-approve');
            await expect(approve).toBeVisible();
            await expect(approve).toBeEnabled();
            stage = 'checking that confirmation preceded the writes';
            expect(rendezvous.value()).toBe(0);
            expect(approval.value()).toBe(0);

            stage = 'showing Approved on the requester and one Added notice on the approver';
            const added = page.getByTestId('current-session-presentation-notice')
                .filter({ hasText: /was added\. It is in Devices\.$/ });
            // Both acknowledgments can leave before the other browser finishes landing.
            await Promise.all([
                expect(requester.getByTestId('restore-requester-approved')).toBeVisible({ timeout: 45_000 })
                    .then(() => { acknowledgments.requesterApproved = true; }),
                expect(added).toHaveCount(1, { timeout: 60_000 }).then(() => { acknowledgments.approverAdded = true; }),
                approve.click().then(() => requester.bringToFront()),
            ]);
            stage = 'checking the approver write counts';
            expect(rendezvous.value()).toBe(1);
            expect(approval.value()).toBe(1);
            stage = 'reaching Home after approval';
            await Promise.all([expectHome(page), expectHome(requester)]);
            await expect.poll(() => new URL(page.url()).pathname).toBe('/');
            await expect.poll(() => new URL(requester.url()).pathname).toBe('/');
        } finally {
            rendezvous.stop();
            approval.stop();
        }
        stage = 'opening and dismissing the tour from the new Home';
        const tour = requester.getByTestId('onboarding-showcase-story');
        const takeTour = requester.getByTestId('home-hub.status.tour');
        await expect(tour).toBeHidden();
        await takeTour.click();
        await expect(requester.getByTestId('onboarding-showcase-story-deck')).toBeVisible();
        await requester.getByTestId('onboarding-showcase-story-skip').click();
        await expect(tour).toBeHidden();
        await expect(takeTour).toBeHidden();

        stage = 'checking both devices opened the same Account';
        await Promise.all([openApp(page, '/settings/account'), openApp(requester, '/settings/account')]);
        const [original, paired] = await Promise.all([
            page.getByTestId('settings-account-id').innerText({ timeout: 60_000 }),
            requester.getByTestId('settings-account-id').innerText({ timeout: 60_000 }),
        ]);
        if (!original || paired !== original) throw new Error('Pairing opened a different Account');

        stage = 'checking the approved Account with the signed CLI';
        const cli = {
            testDir: testInfo.outputPath('approval-cli'),
            cliHomeDir: testInfo.outputPath('approval-cli-home'),
            serverUrl: home,
            webappUrl: new URL(uiBaseUrl).origin,
            env: { ...process.env, CI: '1', HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_VARIANT: 'dev' },
        };
        const cliLogin = await startCliAuthLoginForTerminalConnect({ ...cli, waitForConnectUrlReady: false });
        try {
            const terminalLink = new URL('/terminal/connect', uiBaseUrl);
            terminalLink.search = new URL(uiBaseUrl).search;
            terminalLink.searchParams.set('server', home);
            terminalLink.hash = new URL(cliLogin.connectUrl).hash;
            await requester.goto(terminalLink.href, { waitUntil: 'commit' }).catch(() => {
                throw new Error('Could not open the terminal link');
            });
            await expect(requester.getByTestId('terminal-connect-approve')).toBeEnabled({ timeout: 60_000 });
            const authenticated = cliLogin.waitForSuccess();
            void authenticated.catch(() => {});
            await approveTerminalConnect({ page: requester, cliAuthentication: authenticated });
            await authenticated;
            const status = await runCliJson({ ...cli, label: 'approved-account-status', args: ['auth', 'status', '--json'] });
            const profile = await request.get(new URL('/v1/account/profile', home).href, {
                headers: { authorization: `Bearer ${token}` },
            });
            expect(profile.status()).toBe(200);
            const { id } = AccountProfileSchema.parse(await profile.json());
            expect(status).toMatchObject({ ok: true, kind: 'auth_status', data: { authenticated: true, accountId: id } });
        } finally {
            const stopped = await cliLogin.stop().then(() => true, () => false);
            expect.soft(stopped, 'Closing the disposable CLI sign-in').toBe(true);
        }
    } catch {
        const readiness = await requester.evaluate(() => ({
            welcome: Boolean(document.querySelector('[data-testid="welcome-decision-panel"]')),
            welcomeLoading: Boolean(document.querySelector('[data-testid="welcome-auth-loading"]')),
            registeredQr: Boolean(document.querySelector('[data-testid="restore-requester-qr"]')),
            pendingQr: Boolean(document.querySelector('[data-testid="restore-requester-qr-pending"]')),
            recoveryKeyWay: Boolean(document.querySelector('[data-testid="restore-open-manual"]')),
        })).catch(() => null);
        // Never attach the QR bearer or the Playwright call log for credential-bearing input.
        throw new Error(`Pairing stopped while ${stage}. Requester: ${JSON.stringify({ readiness, acknowledgments, statuses: [...requesterStatuses] })}`);
    } finally {
        const closed = await requesterContext.close().then(() => true, () => false);
        expect.soft(closed, 'Closing the requester context').toBe(true);
        if (token) {
            const headers = { authorization: `Bearer ${token}` };
            const deletion = await request.post(new URL('/v1/auth/account/delete', home).href, {
                headers, data: { confirmation: 'DELETE' },
            }).then(response => response.status(), () => null);
            const readback = await request.get(new URL('/v1/account/profile', home).href, { headers })
                .then(response => response.status(), () => null);
            expect.soft(deletion, 'Erasing the disposable approver Account').toBe(200);
            expect.soft(readback, 'Reading the erased Account with its old bearer').toBe(401);
        }
    }
});

const connectLooks = [
    { look: 'dl', viewport: { width: 1440, height: 900 }, colorScheme: 'light' },
    { look: 'pl', viewport: { width: 390, height: 844 }, colorScheme: 'light' },
] as const;

/**
 * Building captures for the connect family: mask secret QR codes and links on the approving or inviting device. Off unless
 * HAPPIER_FIRST_OPEN_CAPTURE_DIR names a folder, so the spec stays a journey test.
 */
async function captureConnectFrame(page: Page, scene: string, look: string) {
    const dir = process.env.HAPPIER_FIRST_OPEN_CAPTURE_DIR;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.waitForTimeout(600);
    await page.screenshot({
        path: join(dir, `${scene}-${look}.jpg`), type: 'jpeg', quality: 82, animations: 'disabled',
        mask: [page.getByTestId('restore-pairing-link-input'), page.getByTestId('restore-requester-qr'),
            page.getByTestId('restore-requester-link-value'), page.getByTestId('add-phone-qr'),
            page.getByTestId('add-phone-pairing-link-value')],
    });
}

for (const { look, viewport, colorScheme } of connectLooks) {
    test(`firstOpen.06.F5 approves a new device by scan, direct resume and paste, and names each problem (${look})`, async ({ browser }) => {
        test.setTimeout(300_000);
        const approverContext = await browser.newContext({ viewport, colorScheme, reducedMotion: 'reduce', permissions: ['camera'] });
        const requesterContext = await browser.newContext();
        let stage = 'signing up the approver';
        let lastPage: Page | undefined;
        let network: ReturnType<typeof observeConnectResponses> | undefined;
        try {
            // The detector is the camera's decoder: it reads the one code the journey shows it, then nothing.
            await approverContext.addInitScript(() => {
                const scope = globalThis as typeof globalThis & { firstOpenScanValue?: string; BarcodeDetector?: unknown };
                scope.BarcodeDetector = class {
                    static async getSupportedFormats() { return ['qr_code']; }
                    async detect() {
                        const rawValue = scope.firstOpenScanValue;
                        if (!rawValue) return [];
                        scope.firstOpenScanValue = undefined;
                        return [{ rawValue, format: 'qr_code', boundingBox: { x: 40, y: 40, width: 160, height: 160 },
                            cornerPoints: [{ x: 40, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 200 }, { x: 40, y: 200 }] }];
                    }
                };
            });
            const page = await approverContext.newPage();
            lastPage = page;
            network = observeConnectResponses(page);
            await openApp(page);
            await waitForWelcomeMethods(page);
            await page.getByTestId('welcome-primary-start').click();
            await expectHome(page);

            stage = 'showing the requester code';
            const requester = await requesterContext.newPage();
            await openApp(requester);
            await waitForWelcomeMethods(requester);
            await requester.getByTestId('welcome-scan-existing-home').click();
            await expect(requester.getByTestId('restore-requester-qr')).toBeVisible();
            await requester.getByTestId('restore-requester-link-details').click();
            const link = (await requester.getByTestId('restore-requester-link-value').inputValue()).trim();
            if (!link) throw new Error('Pairing link is empty');

            const rendezvous = countRequests(page, '/v1/auth/pairing/start', 'POST');
            const approvalPath = '/v1/auth/account/response';
            const approval = countRequests(page, approvalPath, 'POST');
            const waitForApprovalResponse = () => page.waitForResponse(response =>
                response.request().method() === 'POST' && new URL(response.url()).pathname === approvalPath);
            const question = page.getByTestId('restore-requester-approval-title').filter({ hasText: /^Add .+\?$/ });
            const approve = page.getByTestId('restore-enrollment-approve');
            const notice = page.getByTestId('current-session-presentation-notice');
            try {
                stage = 'opening the account scanner';
                await openAccountSettingsFromHome(page);
                await openAccountScannerFromSettings(page);
                await captureConnectFrame(page, 'scan', look);
                stage = 'feeding the requester code to the scanner';
                await page.evaluate(value => {
                    (globalThis as typeof globalThis & { firstOpenScanValue?: string }).firstOpenScanValue = value;
                }, link);
                stage = 'showing the scanned code confirmation';
                await expect(question).toBeVisible({ timeout: 30_000 });
                await expect(approve).toBeEnabled();
                expect(rendezvous.value()).toBe(0);
                expect(approval.value()).toBe(0);
                const name = (await question.innerText()).replace(/^Add (.+)\?$/, '$1');
                await captureConnectFrame(page, 'device-question', look);

                stage = 'declining the code';
                await page.getByTestId('restore-enrollment-cancel').click();
                const declined = notice.filter({ hasText: /wasn’t added\./ });
                await expect(declined).toHaveCount(1);
                const openAgain = declined.getByTestId('current-session-presentation-notice-action');
                // The notice host keeps its action available while hovered.
                await openAgain.hover();
                await captureConnectFrame(page, 'device-not-added', look);
                expect(rendezvous.value()).toBe(0);
                expect(approval.value()).toBe(0);
                stage = 'pressing Open again';
                await openAgain.click();
                stage = 'showing the question after Open again';
                await expect(question).toBeVisible();

                stage = 'losing the Home on Add';
                await page.route('**/v1/auth/pairing/start', route => route.abort('failed'));
                await approve.click();
                await expect(page.getByTestId('restore-requester-approval-title')).toHaveText(/^Can’t reach /);
                await expect(page.getByTestId('restore-enrollment-retry')).toBeVisible();
                await captureConnectFrame(page, 'device-unreachable', look);
                await page.unroute('**/v1/auth/pairing/start');

                stage = 'adding on Try again';
                let release!: () => void;
                const held = new Promise<void>(resolve => { release = resolve; });
                await page.route('**/v1/auth/pairing/start', async route => { await held; await route.continue(); });
                // Only a requested row has a label. Pending and refusal responses keep their original wire shape.
                let rewroteRequestedLabel = false;
                await page.route('**/v1/auth/pairing/status**', async route => {
                    if (route.request().method() !== 'GET') return route.fallback();
                    const response = await route.fetch();
                    const status = response.ok() ? parseHomeQrPairingStatusV2(await response.json()) : null;
                    if (status?.state !== 'requested') return route.fulfill({ response });
                    await route.fulfill({ response, json: { ...status, requestedDeviceLabel: 'Rewritten laptop' } });
                    rewroteRequestedLabel = true;
                });
                stage = 'pressing Try again';
                await page.getByTestId('restore-enrollment-retry').click();
                stage = 'showing the disabled Adding action';
                await expect(page.getByTestId('restore-enrollment-adding')).toBeDisabled();
                await expect(page.getByTestId('restore-enrollment-cancel')).toHaveCount(0);
                await captureConnectFrame(page, 'device-adding', look);
                stage = 'showing the Added notice and requester Approved after Try again';
                const added = notice.filter({ hasText: /was added\. It is in Devices\.$/ });
                const [addedText, , accepted] = await Promise.all([
                    expect(added).toHaveCount(1, { timeout: 45_000 }).then(() => added.innerText()),
                    expect(requester.getByTestId('restore-requester-approved'))
                        .toHaveText('Approved', { timeout: 45_000 }),
                    waitForApprovalResponse(),
                    Promise.resolve().then(release),
                ]);
                expect(accepted.status()).toBe(200);
                expect(rewroteRequestedLabel).toBe(true);
                expect(addedText.toLowerCase()).toContain(name.toLowerCase());
                expect(addedText).not.toContain('Rewritten laptop');
                await captureConnectFrame(page, 'device-added', look);
                await page.unroute('**/v1/auth/pairing/start');
                await page.unroute('**/v1/auth/pairing/status**');
                expect(approval.value()).toBe(1);

                stage = 'pasting the used code';
                await openAccountScannerFromSettings(page);
                await page.getByTestId('scan-account-enter-url').click();
                await expect(page.getByTestId('restore-pairing-link-input')).toBeVisible();
                await captureConnectFrame(page, 'device-paste', look);
                await page.getByTestId('restore-pairing-link-input').fill(link);
                await page.getByTestId('restore-pairing-link-submit').click();
                await expect(question).toBeVisible();
                expect(approval.value()).toBe(1);
                const [used] = await Promise.all([waitForApprovalResponse(), approve.click()]);
                expect(used.status()).toBe(409);
                expect(await used.json()).toEqual({ error: 'already_completed' });
                await expect(page.getByTestId('restore-requester-approval-title')).toHaveText('The new device was already added');
                await expect(page.getByTestId('restore-enrollment-open-devices')).toBeVisible();
                await expect(page.getByTestId('restore-enrollment-go-home')).toBeVisible();
                await captureConnectFrame(page, 'device-already-added', look);
                expect(approval.value()).toBe(2);

                stage = 'presenting a code for another Home';
                const inputLink = new URL(link);
                const inputInvite = parseHomeQrInviteV2Payload(inputLink.searchParams.get('payload') ?? '', { nowMs: Date.now() });
                if (!inputInvite) throw new Error('Requester invite could not be inspected');
                const issueCodeForHome = async (home: HomeConnectionDescriptorV1) => {
                    const { invite } = await createHomeQrReverseInviteV2({
                        home,
                        nowMs: Date.now(),
                        requestedDeviceLabel: 'Marta’s phone',
                    });
                    const inviteLink = new URL(inputLink);
                    inviteLink.searchParams.set('payload', encodeHomeQrInviteV2Payload(invite));
                    return inviteLink.href;
                };
                const submitCode = async (code: string, label: string) => {
                    stage = `returning Home before ${label}`;
                    await page.getByTestId('restore-enrollment-go-home').click();
                    const homePath = viewport.width === 390 ? '/home' : '/';
                    await expect(page).toHaveURL(url => url.pathname === homePath);
                    await expectHome(page);
                    stage = `opening Account settings before ${label}`;
                    if (homePath === '/home') {
                        // This standalone Home does not render the phone tab shell's Account control.
                        await openApp(page, '/settings/account');
                    } else {
                        await openAccountSettingsFromHome(page);
                    }
                    stage = `opening the scanner before ${label}`;
                    await openAccountScannerFromSettings(page);
                    stage = `opening the paste form before ${label}`;
                    await page.getByTestId('scan-account-enter-url').click();
                    stage = `pasting and submitting ${label}`;
                    const input = page.getByTestId('restore-pairing-link-input');
                    await expect(input).toBeVisible();
                    await input.fill(code);
                    await page.getByTestId('restore-pairing-link-submit').click();
                };
                const wrongHomeCode = await issueCodeForHome({ ...inputInvite.home, homeServerIdentityId: 'srv_connect_other_home' });
                const startsBeforeWrongHome = rendezvous.value();
                await submitCode(wrongHomeCode, 'the wrong-Home code');
                stage = 'presenting the typed wrong-Home refusal';
                await expect(page.getByTestId('restore-requester-approval-title')).toHaveText('This code is for another Home');
                await expect(approve).toHaveCount(0);
                await expect(page.getByTestId('restore-enrollment-go-home')).toBeVisible();
                expect(rendezvous.value()).toBe(startsBeforeWrongHome);
                expect(approval.value()).toBe(2);
                await captureConnectFrame(page, 'device-wrong-home', look);

                stage = 'presenting a typed refusal from the Home';
                await submitCode(await issueCodeForHome(inputInvite.home), 'the present-user refusal fixture');
                stage = 'presenting the typed present-user refusal';
                await expect(question).toBeVisible();
                const startPath = '**/v1/auth/pairing/start';
                const startsBeforeRefusal = rendezvous.value();
                await page.route(startPath, route => route.request().method() === 'POST'
                    ? route.fulfill({ status: 403, json: { error: 'present_user_required' },
                        headers: { 'access-control-allow-origin': new URL(uiBaseUrl).origin } })
                    : route.fallback());
                try {
                    await approve.click();
                    await expect(page.getByTestId('restore-requester-approval-title')).toHaveText('Marta’s phone wasn’t added');
                    await expect(page.getByTestId('restore-enrollment-go-home')).toBeVisible();
                    await expect(page.getByTestId('restore-enrollment-retry')).toHaveCount(0);
                    expect(rendezvous.value()).toBe(startsBeforeRefusal + 1);
                    expect(approval.value()).toBe(2);
                    await captureConnectFrame(page, 'device-refused', look);
                } finally {
                    await page.unroute(startPath);
                }
            } finally {
                rendezvous.stop();
                approval.stop();
            }

            stage = 'pasting an expired code';
            const later = await approverContext.newPage();
            lastPage = later;
            await openApp(later);
            await expectHome(later);
            await openAccountSettingsFromHome(later);
            await openAccountScannerFromSettings(later);
            await later.clock.install();
            await later.getByTestId('scan-account-enter-url').click();
            await later.clock.setSystemTime(Date.now() + 2 * 60 * 60_000);
            const expiredRendezvous = countRequests(later, '/v1/auth/pairing/start', 'POST');
            try {
                await later.getByTestId('restore-pairing-link-input').fill(link);
                await later.getByTestId('restore-pairing-link-submit').click();
                await expect(later.getByTestId('restore-requester-approval-title')).toHaveText('This code has expired');
                await expect(later.getByTestId('restore-enrollment-approve')).toHaveCount(0);
                await expect(later.getByTestId('restore-enrollment-scan-new')).toBeVisible();
                await captureConnectFrame(later, 'device-expired', look);
                expect(expiredRendezvous.value()).toBe(0);
            } finally {
                expiredRendezvous.stop();
            }
        } catch {
            // Never attach the code, its link or the Playwright call log for credential-bearing input; the masked
            // approver frame is the only picture kept.
            network?.report();
            if (lastPage) await captureConnectFrame(lastPage, `failed-${stage.replace(/\W+/g, '-')}`, look).catch(() => undefined);
            let witness = '';
            if (lastPage && !lastPage.isClosed()) {
                const path = new URL(lastPage.url()).pathname;
                const route = path === '/' || path === '/home' ? 'home'
                    : path.startsWith('/settings') ? 'settings'
                    : path === '/scan/account' ? 'scanner' : 'other';
                const [home, avatar, scanner, paste, problem] = await Promise.all([
                    lastPage.getByTestId('home-hub').isVisible().catch(() => false),
                    lastPage.getByTestId('main-header-account-avatar').filter({ visible: true }).count().catch(() => 0),
                    lastPage.getByTestId('scan-account-wizard').isVisible().catch(() => false),
                    lastPage.getByTestId('restore-pairing-link-input').isVisible().catch(() => false),
                    lastPage.getByTestId('restore-requester-approval-title').isVisible().catch(() => false),
                ]);
                witness = ` (route=${route}, home=${home}, avatar=${avatar}, scanner=${scanner}, paste=${paste}, problem=${problem})`;
            }
            throw new Error(`New-device approval stopped while ${stage}${witness}`);
        } finally {
            network?.stop();
            await requesterContext.close();
            await approverContext.close();
        }
    });
}

test('firstOpen.F3.newAccountWay | firstOpen.03.F3 leaves approval and provisions one new Account', async ({ page }) => {
    await openApp(page);
    await waitForWelcomeMethods(page);
    await page.getByTestId('welcome-scan-existing-home').click();
    const qr = page.getByTestId('restore-requester-qr');
    await expect(qr).toBeVisible();

    const provision = countRequests(page, '/v1/auth', 'POST');
    try {
        await page.getByTestId('restore-new-account').click();
        await expectHome(page);
        await expect(qr).toBeHidden();
        expect(provision.value()).toBe(1);
    } finally {
        provision.stop();
    }
});

test('firstOpen.F4.recoveryKey | firstOpen.03.F4 opens the same Account from a fresh profile using its recovery key', async ({ page, browser }) => {
    await openApp(page);
    await page.getByTestId('welcome-primary-start').click();
    await expectHome(page);

    const restoredContext = await browser.newContext();
    try {
        const restored = await restoredContext.newPage();
        await openApp(restored);
        await openRecoveryKeyWay(restored);

        const key = await revealRecoveryKey(page);
        const accountId = await page.getByTestId('settings-account-id').innerText();

        const challenge = countRequests(restored, '/v1/auth/challenge', 'POST');
        const redeem = countRequests(restored, '/v1/auth', 'POST');
        try {
            await enterRecoveryKey(restored, key);
            expect(challenge.value()).toBe(1);
            expect(redeem.value()).toBe(1);
        } finally {
            challenge.stop();
            redeem.stop();
        }

        await openApp(restored, '/settings/account');
        const restoredAccount = await restored.getByTestId('settings-account-id').innerText();
        if (!accountId || restoredAccount !== accountId) throw new Error('Recovery opened a different Account');
    } catch {
        // The browser can include the recovery credential in locator and navigation error details.
        throw new Error('Recovery key sign-in did not redeem one challenge and open the same Account');
    } finally {
        await restoredContext.close();
    }
});

test('a fresh browser can open the standalone recovery-key route and restore an enrolled Account', async ({ page, browser }) => {
    const home = server?.baseUrl ?? new URL(uiBaseUrl).searchParams.get('server');
    if (!home) throw new Error('Recovery needs a fixture Home');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openApp(page);
    await waitForWelcomeMethods(page);
    const signup = page.waitForResponse(response => response.url() === new URL('/v1/auth', home).href
        && response.request().method() === 'POST' && response.ok(), { timeout: 60_000 });
    const enrollment = page.waitForResponse(response => response.url() === new URL('/v1/account/encryption', home).href
        && response.request().method() === 'PATCH' && response.request().postDataJSON()?.operation === 'enroll_pq' && response.ok(), { timeout: 60_000 });
    void enrollment.catch(() => {});
    await page.getByTestId('welcome-primary-start').click();
    const { token } = await (await signup).json() as { token: string };
    const headers = { authorization: `Bearer ${token}` };
    let stage = 'enrolling the fixture Account';
    let fresh: Awaited<ReturnType<typeof browser.newContext>> | undefined;
    const errors: Error[] = [];
    try {
        await enrollment;
        await expectHome(page);
        const key = await revealRecoveryKey(page);
        const accountId = await page.getByTestId('settings-account-id').innerText();
        stage = 'opening the standalone key form';
        fresh = await browser.newContext({ reducedMotion: 'reduce' });
        const restored = await fresh.newPage();
        await openApp(restored, '/restore/manual');
        const input = restored.getByTestId('restore-manual-secret-input');
        await expect(input).toBeVisible();
        stage = 'submitting the recovery key from the standalone form';
        await input.fill(key, { force: true });
        await restored.getByTestId('restore-manual-submit').click();
        await expectHome(restored);
        stage = 'checking the recovered Account';
        await openApp(restored, '/settings/account');
        if (!accountId || await restored.getByTestId('settings-account-id').innerText() !== accountId) {
            throw new Error('Recovery opened a different Account');
        }
    } catch {
        // The key input and Playwright's locator errors can contain credential material.
        errors.push(new Error(`Standalone recovery stopped while ${stage}`));
    } finally {
        try {
            const deletion = await fetch(new URL('/v1/auth/account/delete', home), {
                method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify({ confirmation: 'DELETE' }),
            });
            const readback = await fetch(new URL('/v1/account/profile', home), { headers });
            if (deletion.status !== 200 || readback.status !== 401) {
                errors.push(new Error(`Fixture Account erasure returned ${deletion.status}, bearer readback returned ${readback.status}`));
            }
        } catch {
            errors.push(new Error('Could not verify fixture Account erasure'));
        } finally {
            await fresh?.close().catch(() => { errors.push(new Error('Could not close the recovery browser context')); });
        }
    }
    if (errors.length > 0) throw new AggregateError(errors, errors.map(error => error.message).join('\n'));
});

test('firstOpen.F14.returning | firstOpen.03.F14 reopens the recovery-key way after signing out on the same device', async ({ page, browser }) => {
    test.setTimeout(240_000);
    if (!server) throw new Error('F14 requires an isolated disposable Home');
    const home = server.baseUrl;
    await openApp(page);
    const signup = page.waitForResponse(response => response.url() === new URL('/v1/auth', home).href
        && response.request().method() === 'POST' && response.ok(), { timeout: 60_000 });
    void signup.catch(() => {});
    await page.getByTestId('welcome-primary-start').click();
    const { token } = await (await signup).json() as { token: string };
    const headers = { authorization: `Bearer ${token}` };
    let returningContext: Awaited<ReturnType<typeof browser.newContext>> | undefined;
    let stage = 'reading the original Account and recovery key';
    const errors: Error[] = [];
    try {
        await expectHome(page);
        const key = await revealRecoveryKey(page);
        const accountId = (await page.getByTestId('settings-account-id').innerText()).trim();
        if (!accountId) throw new Error('Fixture Account ID is missing');
        stage = 'signing in on the returning device for the first time';
        returningContext = await browser.newContext({ reducedMotion: 'reduce' });
        const returning = await returningContext.newPage();
        await openApp(returning);
        await openRecoveryKeyWay(returning);
        await enterRecoveryKey(returning, key);

        stage = 'signing out from Account settings';
        await openApp(returning, '/settings/account');
        const signOut = returning.waitForResponse(response => response.url() === new URL(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, home).href
            && response.request().method() === 'POST', { timeout: 60_000 });
        void signOut.catch(() => {});
        await returning.getByTestId('settings-account-logout').click();
        const welcome = returning.getByTestId('welcome-decision-panel').filter({ visible: true });
        const approve = returning.getByTestId('actions.confirmation-review.decision-approve').filter({ visible: true });
        await expect(approve.or(welcome).first()).toBeVisible({ timeout: 60_000 });
        if (await approve.isVisible()) {
            await approve.click();
            await expect(approve).toBeHidden();
        }
        expect((await signOut).status()).toBe(200);
        stage = 'waiting for returning Welcome';
        await waitForWelcomeMethods(returning);
        await expect(returning.getByText(/^(Welcome back\.|Good to see you\.|Glad you're here\.|Welcome home\.)$/)).toBeVisible();

        stage = 'signing back in with the recovery key and reaching Home';
        await openRecoveryKeyWay(returning);
        await enterRecoveryKey(returning, key);
        stage = 'checking the recovered Account at Settings';
        await openApp(returning, '/settings/account');
        expect((await returning.getByTestId('settings-account-id').innerText()).trim()).toBe(accountId);
    } catch {
        // Locator failures can include the recovery key.
        errors.push(new Error(`Returning recovery stopped while ${stage}`));
    } finally {
        try {
            // The original device retains the bearer used to erase its fixture Account.
            const deletion = await fetch(new URL('/v1/auth/account/delete', home), {
                method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify({ confirmation: 'DELETE' }),
            });
            const readback = await fetch(new URL('/v1/account/profile', home), { headers });
            if (deletion.status !== 200 || readback.status !== 401) {
                errors.push(new Error(`Fixture Account erasure returned ${deletion.status}, bearer readback returned ${readback.status}`));
            }
        } catch {
            errors.push(new Error('Could not verify fixture Account erasure'));
        } finally {
            await returningContext?.close().catch(() => { errors.push(new Error('Could not close the returning browser context')); });
        }
    }
    if (errors.length > 0) throw new AggregateError(errors, errors.map(error => error.message).join('\n'));
});

test('firstOpen.02.F6 | firstOpen.03.F12 | firstOpen.F12.inviteOutcomes plays the first open on the invitation route and preserves its invalid outcome', async ({ page }) => {
    const openingPictures = await observeOpeningPictures(page);
    await openApp(page, '/join/invalid');
    const invalid = page.getByTestId('team-join-invalid');
    await expect(invalid).toBeVisible({ timeout: 60_000 });
    // The marker below is written before anything plays; an opening that plays draws several different pictures.
    await expect.poll(openingPictures, { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
    await expect.poll(() => readOpeningMarker(page)).toBeGreaterThan(0);
    await expect(page.getByTestId('home-hub')).toBeHidden();
    await invalid.getByTestId('unauth-shell-leave').click();
    await expect(page.getByTestId('welcome-decision-panel')).toBeVisible();
});

test('firstOpen.F15.notices names an unreachable Home at start and opens the ways in once it answers', async ({ page }) => {
    let reachable = false;
    await page.route(/^https?:\/\/[^/]+\/v1\/(features|auth\/entry)(\?.*)?$/, route => reachable ? route.continue() : route.abort('connectionrefused'));
    await openApp(page);
    const welcome = page.getByTestId('welcome-decision-panel').and(page.locator(':not([aria-hidden="true"])'));
    // A Home the link names gets its own page; the App's default Home is a notice on Welcome.
    const notice = page.getByTestId('home-unreachable').or(welcome.getByTestId('welcome-auth-blocked'));
    await expect(notice).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('home-unreachable-use-another').or(welcome.getByTestId('welcome-scan-existing-home'))).toBeVisible();

    reachable = true;
    await page.getByTestId('home-unreachable-retry').or(welcome.getByTestId('welcome-auth-blocked-retry')).click();
    await expect(welcome.getByTestId('welcome-primary-start')).toBeVisible({ timeout: 60_000 });
    await expect(notice).toBeHidden();
});

// Samples every painted frame of a Welcome step move: the departing heading (live or its paint copy) and the
// arriving Home heading. A string keeps the transpiler's helper names out of the page.
const welcomeMoveSampler = `(() => {
    const frames = [];
    const opacity = (element) => {
        if (!element || !element.getBoundingClientRect().width) return 0;
        let value = 1;
        for (let node = element; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.visibility === 'hidden') return 0;
            value *= Number(style.opacity);
        }
        return value;
    };
    const state = { frame: 0, frames };
    const tick = (at) => {
        const live = document.querySelector('[data-testid="welcome-decision-panel"] [role="heading"]');
        const copy = document.querySelector('body > [inert][aria-hidden="true"] [role="heading"]');
        const incoming = document.querySelector('[data-testid="home-hero"] [role="heading"]');
        frames.push({ at, outgoing: Math.max(opacity(live), opacity(copy)), incoming: opacity(incoming) });
        state.frame = requestAnimationFrame(tick);
    };
    state.frame = requestAnimationFrame(tick);
    return state;
})`;

async function sampleWelcomeMove(page: Page) {
    const probe = await page.evaluateHandle(`${welcomeMoveSampler}()`);
    return async () => {
        const frames = await probe.evaluate((state: { frame: number; frames: Array<{ at: number; outgoing: number; incoming: number }> }) => {
            cancelAnimationFrame(state.frame);
            return state.frames;
        });
        await probe.dispose();
        // Welcome fades in over the launch shell first; the move starts once its heading shows.
        const shown = frames.findIndex(frame => frame.outgoing > 0);
        expect(shown).toBeGreaterThanOrEqual(0);
        expect(frames.some(frame => frame.incoming > 0)).toBe(true);
        // One continuous move: no painted frame shows neither step.
        expect(frames.slice(shown).filter(frame => frame.outgoing === 0 && frame.incoming === 0)).toEqual([]);
    };
}

test('firstOpen.04.F1 and firstOpen.04.F2 open Login once on a double-click and return focus on one Back', async ({ page }) => {
    await openApp(page);
    await waitForWelcomeMethods(page);
    const login = page.getByTestId('welcome-scan-existing-home');
    const starts = countRequests(page, '/v2/auth/account/request', 'POST');
    try {
        await login.dblclick();
        await expect(welcomeSignInDestination(page)).toBeVisible({ timeout: 60_000 });
        // A new Home without a secure address opens on the link, which asks the Home for nothing.
        expect(starts.value()).toBeLessThanOrEqual(1);

        await page.getByTestId('unauth-shell-back-chevron').click();
        await expect(login).toBeFocused();
        await expect(page.getByTestId('unauth-shell-route-restore')).toBeHidden();
    } finally {
        starts.stop();
    }
});

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    test(`firstOpen.04.F7 keeps Back usable and returns focus under the system reduced-motion preference at ${width}×${height}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto('data:text/html,<title>Previous page</title>');
        await openApp(page);
        await waitForWelcomeMethods(page);
        const login = page.getByTestId('welcome-scan-existing-home');
        const restore = page.getByTestId('unauth-shell-route-restore');
        const welcomeUrl = page.url();
        const welcomeDocument = await page.evaluateHandle(() => document);
        try {
            await login.press('Enter');
            await expect(welcomeSignInDestination(page)).toBeVisible();
            await page.getByTestId('unauth-shell-back-chevron').click();
            await expect(login).toBeFocused();
            await expect(restore).toBeHidden();

            await login.press('Enter');
            await expect(welcomeSignInDestination(page)).toBeVisible();
            await page.goBack({ waitUntil: 'commit' });
            await expect(page).toHaveURL(welcomeUrl);
            expect(await page.evaluate(previous => document === previous, welcomeDocument)).toBe(true);
            await expect(login).toBeFocused();
            await expect(restore).toBeHidden();
            const welcomeEntry: unknown = await page.evaluate(() => history.state);

            await page.goForward({ waitUntil: 'commit' });
            await expect.poll(() => page.evaluate(() => history.state)).toEqual(welcomeEntry);
            await expect(restore).toBeHidden();
            await expect(login).toBeFocused();

            await page.goBack({ waitUntil: 'commit' });
            await expect(page).toHaveTitle('Previous page');
        } finally {
            await welcomeDocument.dispose();
        }
    });
}
