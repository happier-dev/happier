import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import {
    AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema,
    HomeMonitorPlacementSetInputV1Schema, HomeMonitorPlacementSetResultV1Schema,
} from '@happier-dev/protocol/automations/automationApiV3';
import { HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { homeDomainActionTransportV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import {
    admitAccountWritePolicy, AutomationStoredWorkflowDefinitionV2Schema, DeploymentEnvironmentCreateResultV1Schema,
    DeploymentEnvironmentCreateStorageInputV1Schema, deriveAccountMachineKeyFromRecoverySecret,
    sealAccountScopedBlobCiphertext, sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { ProjectSourcesCreateInputV1Schema, ProjectSourcesCreateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBindingsSetStorageInputV1Schema } from '@happier-dev/protocol/deployments/deploymentStorageInputsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createEncryptedArtifactViaApi, type ArtifactRecord } from '../../src/testkit/artifactApi';
import { createMachineInstallationIdentityFixture, registerMachineIdentity } from '../../src/testkit/machineIdentity';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import tweetnacl from 'tweetnacl';
import { parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { buildHomeHubArtifactIdV1 } from '@happier-dev/protocol/home';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1, SessionTurnMutationV1Schema } from '@happier-dev/protocol';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema, AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { randomBytes, randomUUID } from 'node:crypto';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { createSessionWithCiphertexts } from '../../src/testkit/sessions';
import { createTestAuth } from '../../src/testkit/auth';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { sessionListOccurrenceId } from '../../src/testkit/uiE2e/sessionListRowTestId';
import { setUiFeatureToggle } from '../../src/testkit/uiE2e/setUiFeatureToggle';
import { writeUsageEvent } from '../../src/testkit/usageAnalytics';
import { captureAuthBootstrapStorageSnapshot, installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { createUsageWidgetPresets, flattenWidgetLayoutWidgetsV1, WidgetAreaPresetV1Schema } from '@happier-dev/protocol/widgets';
import { expect, test, type Page, type Request, type Response, type TestInfo, type WebSocket } from '@playwright/test';
import { HomeConnectionDescriptorV1Schema, type HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { createHomeQrReverseInviteV2, encodeHomeQrInviteV2Payload, parseHomeQrInviteV2Payload, parseHomeQrPairingStatusV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { HAPPIER_APP_STORE_SHORT_URL, HAPPIER_GOOGLE_PLAY_SHORT_URL } from '@happier-dev/protocol/server/urls';
import { parseTerminalConnectLinkV4Parameters } from '@happier-dev/protocol/auth/terminalConnectLinkV4';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { firstOpenAppUrl, requireFirstOpenFixtureHome, prepareFirstOpenExternalFixture, resolveFirstOpenFixtureTarget } from '../../src/testkit/uiE2e/firstOpenFixtureTarget';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { repoRootDir } from '../../src/testkit/paths';
import { prepareNativeCustody } from '../../../../apps/cli/src/test-setup';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { resolveTestDbProvider, startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { startCliAuthLoginForTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { approveTerminalConnect } from '../../src/testkit/uiE2e/approveTerminalConnect';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { assertSameHomeComposerRestingBox, measureHomeComposerRestingBox } from '../../src/testkit/uiE2e/homeComposerRestingBox';
import { gotoCommittedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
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
test.describe.configure({ timeout: 120_000 });

let server: StartedServer | undefined;
let ui: StartedUiWeb | undefined;
let uiBaseUrl: string;
const target = resolveFirstOpenFixtureTarget(process.env);
const liveStack = target.kind === 'external';

test.beforeAll(async () => {
    if (target.kind === 'external') {
        const { appUrl, homeUrl } = await prepareFirstOpenExternalFixture(target);
        uiBaseUrl = appUrl;
        console.log('First Open worker Home ready', homeUrl);
        return;
    }
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiEnv));
    const port = await reserveAvailablePort();
    server = await startServerLight({
        testDir,
        port,
        dbProvider: resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }),
        extraEnv: {
            HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
            AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_PAIRING__DESKTOP_QR_MOBILE_SCAN_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
        },
    });
    await requireFirstOpenFixtureHome(server.baseUrl);
    if (target.kind === 'shared-expo') {
        uiBaseUrl = firstOpenAppUrl(target.uiUrl, '/', server.baseUrl);
        return;
    }
    ui = await startUiWeb({
        testDir,
        env: { ...uiEnv, EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl },
    });
    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
});

test.afterAll(async () => {
    try {
        await ui?.stop();
    } finally {
        await server?.stop();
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
        uiBaseUrl, path, target.kind === 'shared-expo' ? server?.baseUrl : undefined,
    ));
    // A new browser downloads the whole App first. That is not part of the next step's own time.
    await page.locator('#root [data-testid]').first().waitFor({ state: 'attached', timeout: 60_000 });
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

type OpeningInput = 'escape' | 'covered' | 'revealed';
type OpeningInputReceipt = {
    trusted: boolean;
    scene: boolean;
    building: boolean;
    hitLogin: boolean;
    opacity: number | null;
    prevented: boolean;
};

async function openWithTrustedOpeningInput(page: Page, input: OpeningInput): Promise<OpeningInputReceipt> {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.bringToFront();
    await page.exposeFunction('pressDuringOpening', (position: { x: number; y: number } | null) =>
        position ? page.mouse.click(position.x, position.y) : page.keyboard.press('Escape'));
    await page.addInitScript(({ input, openingSeenStorageKey }) => {
        const browser = window as typeof window & {
            pressDuringOpening: (position: { x: number; y: number } | null) => Promise<void>;
            readOpeningInput?: () => OpeningInputReceipt | 'retired';
        };
        // This interaction fixture needs Play. Hold the first real Welcome layout until the
        // real renderer paints. The cold and reduced-motion cases exercise normal admission.
        const layoutHold = document.createElement('style');
        layoutHold.textContent = '[data-testid="unauth-shell-step-transition"] { display: none !important; }';
        let playingFrames = 0;
        let sawScene = false;
        const probe = {
            isReveal(animation: Animation) {
                return animation.playState === 'running' && animation.effect instanceof KeyframeEffect
                    && animation.effect.getKeyframes().some(frame => 'visibility' in frame);
            },
            loginOpacity(login: HTMLElement, panel: Element | null) {
                for (let node: HTMLElement | null = login; node && node !== panel; node = node.parentElement) {
                    if (node.getAnimations().some(probe.isReveal)) return Number(getComputedStyle(node).opacity);
                }
                return null;
            },
            sample() {
                const scene = document.querySelector('[data-testid="first-open.scene"]');
                const login = document.querySelector<HTMLElement>('[data-testid="welcome-scan-existing-home"]');
                const panel = login?.closest('[data-testid="welcome-decision-panel"]') ?? null;
                const opacity = login ? probe.loginOpacity(login, panel) : null;
                return { scene, login, opacity, building: Boolean(panel?.getAnimations({ subtree: true }).some(probe.isReveal)) };
            },
            capture(event: KeyboardEvent | PointerEvent) {
                if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
                const { scene, login, opacity, building } = probe.sample();
                const atDispatch = {
                    trusted: event.isTrusted, scene: scene !== null, building, opacity,
                    hitLogin: event.target instanceof Node && Boolean(login?.contains(event.target)),
                };
                // Sample paint before the stage handles the event and consumption after it.
                browser.readOpeningInput = () => ({ ...atDispatch, prevented: event.defaultPrevented });
            },
            onFrame() {
                const { scene, login, opacity, building } = probe.sample();
                if (layoutHold.isConnected && scene?.querySelector('[data-glyph-linked][data-glyph-first-draw-ms]')) {
                    layoutHold.remove();
                }
                if (sawScene && !scene) {
                    browser.readOpeningInput = () => 'retired';
                    return;
                }
                sawScene ||= Boolean(scene);
                if (scene && document.visibilityState === 'visible') {
                    if (input === 'escape') {
                        // Let the first paint pass before pressing into the scene's keyboard effect.
                        playingFrames = building && scene.querySelector('[data-glyph-first-draw-ms]') ? playingFrames + 1 : 0;
                        if (playingFrames >= 2) {
                            void browser.pressDuringOpening(null);
                            return;
                        }
                    } else if (login && opacity !== null && (input === 'covered' ? opacity === 0 : opacity >= 0.05)) {
                        const bounds = login.getBoundingClientRect();
                        const x = Math.round(bounds.x + bounds.width / 2);
                        const y = Math.round(bounds.y + bounds.height / 2);
                        const hit = document.elementFromPoint(x, y);
                        if (hit && login.contains(hit) === (input === 'revealed')) {
                            void browser.pressDuringOpening({ x, y });
                            return;
                        }
                    }
                }
                requestAnimationFrame(probe.onFrame);
            },
            holdFirstLayout() {
                const root = document.documentElement;
                if (!root) return;
                documentReady.disconnect();
                if (Number(localStorage.getItem(openingSeenStorageKey)) > 0) return;
                root.append(layoutHold);
                if (input === 'escape') window.addEventListener('keydown', probe.capture, true);
                else window.addEventListener('pointerdown', probe.capture, true);
                requestAnimationFrame(probe.onFrame);
            },
        };
        const documentReady = new MutationObserver(probe.holdFirstLayout);
        documentReady.observe(document, { childList: true });
        probe.holdFirstLayout();
    }, { input, openingSeenStorageKey });
    await openApp(page);
    const receipt = await page.waitForFunction(() => (window as Window & {
        readOpeningInput?: () => OpeningInputReceipt | 'retired';
    }).readOpeningInput?.() ?? false, undefined, { timeout: 60_000 });
    const observed = await receipt.jsonValue();
    if (observed === 'retired') throw new Error('Opening retired before the browser could dispatch trusted input');
    if (!observed) throw new Error('Opening input was not observed');
    return observed;
}

function welcomeSignInDestination(page: Page) {
    return page.getByTestId('restore-requester-qr').or(page.getByTestId('restore-pairing-link-input'))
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

test('firstOpen.02.F4 skips a playing opening with Escape and lands focus in welcome', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const sceneMounted = await observeOpeningScene(page);
    const input = await openWithTrustedOpeningInput(page, 'escape');
    expect(input).toMatchObject({ trusted: true, scene: true, building: true, prevented: true });
    const welcome = page.getByTestId('welcome-decision-panel');
    const scene = page.getByTestId('first-open.scene');
    await expect(scene).not.toBeAttached();
    await expect(welcome.getByTestId('welcome-primary-start')).toBeVisible();
    await expect(welcome.getByRole('heading').first()).toBeFocused();
    expect(await page.evaluate(() => performance.getEntriesByName('first_open:destination-handoff').length)).toBe(1);

    const openedAt = await readOpeningMarker(page);
    expect(openedAt).toBeGreaterThan(0);
    await page.reload({ waitUntil: 'commit' });
    await expect(welcome).toBeVisible({ timeout: 60_000 });
    expect(await readOpeningMarker(page)).toBe(openedAt);
    expect(await sceneMounted()).toBe(false);
});

for (const phase of ['covered', 'revealed'] as const) {
    test(`firstOpen.04.F6 handles a trusted ${phase} Welcome press on first boot`, async ({ page }) => {
        const press = await openWithTrustedOpeningInput(page, phase);
        const login = page.getByTestId('welcome-scan-existing-home');
        const scene = page.getByTestId('first-open.scene');
        const restore = welcomeSignInDestination(page);
        expect(press).toMatchObject({ trusted: true, scene: true, hitLogin: phase === 'revealed' });
        if (phase === 'covered') {
            expect(press).toMatchObject({ opacity: 0, prevented: true });
            await expect(scene).not.toBeAttached();
            await expect(restore).toBeHidden();
            await expect(login).toBeVisible();
            await expect(page.getByTestId('welcome-decision-panel').getByRole('heading').first()).toBeFocused();
            await login.click();
        } else {
            expect(press.opacity).toBeGreaterThan(0);
            expect(press.prevented).toBe(false);
        }
        await expect(restore).toBeVisible({ timeout: 60_000 });
    });
}

test('J1 | firstOpen.F1.newHere | firstOpen.03.F1 keeps Welcome in front until Home is ready for typing', async ({ page }, testInfo) => {
    await openApp(page);
    await waitForWelcomeMethods(page);
    await expect(page.getByTestId('first-open.scene')).toBeHidden();
    const start = page.getByTestId('welcome-primary-start');
    const provision = countRequests(page, '/v1/auth', 'POST');
    const checkContinuity = await sampleWelcomeMove(page, 'home-hero');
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
    if (!server) throw new Error('Connecting a computer needs its own Home');
    const home = server.baseUrl;
    // On Linux a source daemon starts Sessions through the CLI's own native helper.
    if (process.platform === 'linux') await prepareNativeCustody(join(repoRootDir(), 'apps', 'cli'), undefined, { sessionTargets: false });
    await openApp(page);
    await waitForWelcomeMethods(page);
    await page.getByTestId('welcome-primary-start').click();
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

test('J3 | a new person connects a computer, asks for something and reads the first reply', async ({ page }, testInfo) => {
    test.setTimeout(900_000);
    const daemon = await connectOwnComputer(page, testInfo);
    try {
        await askFromHome(page, 'Say hello from my new computer');
    } finally {
        await daemon.stop();
    }
});

test('J5 | the first Session is in My work, on the Sessions page and behind the phone tabs', async ({ page }, testInfo) => {
    test.setTimeout(900_000);
    const daemon = await connectOwnComputer(page, testInfo);
    try {
        const sessionId = await askFromHome(page, 'Find me again later');
        const occurrence = sessionListOccurrenceId(await resolveCanonicalServerIdForUi(server!.baseUrl), sessionId);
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
    } finally {
        await daemon.stop();
    }
});

test('firstOpen.05 ship journey | My work and Sessions', async ({ page, browser }) => {
    test.skip(liveStack, 'Uses the lane-owned disposable Home fixture');
    if (!server) throw new Error('Missing first-open Home fixture');
    const baseUrl = server.baseUrl;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openApp(page);
    await waitForWelcomeMethods(page);
    const [signup] = await Promise.all([
        page.waitForResponse(response => response.url() === new URL('/v1/auth', baseUrl).href
            && response.request().method() === 'POST' && response.ok()),
        page.getByTestId('welcome-primary-start').click(),
    ]);
    const { token } = await signup.json();
    if (typeof token !== 'string') throw new Error('First-open fixture did not receive an Account token');
    await expectHome(page);

    await test.step('firstOpen.05.F2 | Kinds stay with their Space until reload', async () => {
        const title = page.getByTestId('session-list-space-title').filter({ visible: true });
        const selectFromTitle = async (testId: string) => {
            await title.click();
            await page.getByTestId(testId).filter({ visible: true }).click();
        };
        const openKinds = async () => {
            await selectFromTitle('session-list-space-menu-filter');
            await page.locator('[data-happy-popover-portal-host]')
                .getByText('Kinds', { exact: true }).filter({ visible: true }).click();
        };
        const kind = (value: 'sessions' | 'runs') => page
            .getByTestId(`dropdown-option-collection-filter___value___show_____${value}____null_`)
            .filter({ visible: true });
        const closeKinds = async () => {
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
        };

        await selectFromTitle('session-list-space-menu-new');
        await page.getByTestId('session-list-space-name').fill('Kinds fixture');
        await page.getByTestId('session-list-space-submit').click();
        await expect(title.getByText('Kinds fixture', { exact: true }), 'Creating the Space selects its title').toBeVisible();
        const savedTab = page.getByRole('tab', { name: /Kinds fixture/ }).filter({ visible: true });
        const savedSpaceId = (await savedTab.getAttribute('data-testid'))?.replace(/^session-list-spaces:/, '');
        if (!savedSpaceId) throw new Error('Missing fixture Space tab identity');

        const writes = countRequests(page, '/v2/account/settings', 'POST');
        try {
            await openKinds();
            await expect(kind('sessions')).toHaveAttribute('aria-checked', 'true');
            await expect(kind('runs')).toHaveAttribute('aria-checked', 'true');
            await kind('sessions').click();
            await expect(kind('sessions')).toHaveAttribute('aria-checked', 'false');
            await closeKinds();

            await selectFromTitle('session-list-space-menu:my-work');
            await expect(title.getByText('My work', { exact: true })).toBeVisible();
            await selectFromTitle(`session-list-space-menu:${savedSpaceId}`);
            await expect(title.getByText('Kinds fixture', { exact: true }), 'Switching back restores the saved Space title').toBeVisible();
            await openKinds();
            await expect(kind('sessions')).toHaveAttribute('aria-checked', 'false');
            await expect(kind('runs')).toHaveAttribute('aria-checked', 'true');
            expect(writes.value()).toBe(0);
        } finally {
            writes.stop();
        }

        await page.reload({ waitUntil: 'commit' });
        await expectHome(page);
        await expect(title.getByText('Kinds fixture', { exact: true }), 'Reload restores the saved Space title').toBeVisible();
        await openKinds();
        await expect(kind('sessions')).toHaveAttribute('aria-checked', 'true');
        await expect(kind('runs')).toHaveAttribute('aria-checked', 'true');
        await closeKinds();
    });

    await test.step('firstOpen.05.F4 | More opens the Sessions page independently of My work', async () => {
        await page.getByTestId('app-rail-more.trigger').filter({ visible: true }).click();
        await page.getByTestId('app-rail-more:sessionsLibrary').click();
        await expect(page).toHaveURL(/\/sessions(?:[?#]|$)/);
        await expect(page.getByTestId('sessions-library')).toBeVisible();
        const library = page.getByTestId('sessions-library');
        await expect(library.getByRole('heading', { name: 'Sessions', exact: true })).toBeVisible();
        await expect(library.getByTestId('sessions-library:first-run')).toBeVisible();
        await expect(library.getByTestId('sessions-library:tab:active')).toBeVisible();
        await expect(library.getByTestId('sessions-library:tab:all')).toBeVisible();
        await expect(library.getByTestId('sessions-library:tab:archived')).toBeVisible();
        await expect(library.getByTestId('sessions-library:search:toggle')).toBeVisible();
        await expect(library.getByTestId('session-list-filter-open')).toBeVisible();
        await expect(library.getByTestId('sessions-library:view')).toBeVisible();
        await expect(library.getByTestId('sessions-library:new:header')).toBeHidden();
    });

    await test.step('firstOpen.05.F4 | Filters, disclosure, grouping and visible Usage on populated Sessions', async () => {
        const headers = { authorization: `Bearer ${token}` };
        const accountEncryption = await page.request.get(new URL('/v1/account/encryption', baseUrl).href, { headers });
        const { mode } = AccountEncryptionModeResponseSchema.parse(await accountEncryption.json());
        const recovery = mode === 'e2ee' ? parseRecoveryKey(await revealRecoveryKey(page)) : null;
        if (recovery?.ok === false) throw new Error('Invalid recovery key for the encrypted fixture');
        const seedSession = async (name: string): Promise<{ sessionId: string }> => {
            const metadata = { name, path: '/work/library', homeDir: '/work', flavor: 'claude' };
            if (recovery?.ok) return createSessionWithCiphertexts({ baseUrl, token,
                metadataCiphertextBase64: encryptLegacyBase64(metadata, recovery.bytes),
            });
            const owner = createSessionOwnerMetadataV1({ metadata });
            if (!owner.ok) throw new Error('The plain Session fixture did not produce owner metadata');
            const response = await page.request.post(new URL('/v1/sessions', baseUrl).href, { headers, data: {
                tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata, agentState: null })) },
                ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
                agentState: null, dataEncryptionKey: null,
            } });
            expect(response.status()).toBe(200);
            return { sessionId: (await response.json()).session.id };
        };
        const lead = await seedSession('Library lead');
        const report = await seedSession('Library report');
        const manager = await page.request.post(new URL(`/v1/sessions/${encodeURIComponent(report.sessionId)}/manager`, baseUrl).href, {
            headers,
            data: { managerSessionId: lead.sessionId, expectedManagerSessionId: null },
        });
        expect(manager.status()).toBe(200);
        const serverId = await resolveCanonicalServerIdForUi(baseUrl);
        const leadId = `sessions-library-row:${sessionListOccurrenceId(serverId, lead.sessionId)}`;
        const reportId = `sessions-library-row:${sessionListOccurrenceId(serverId, report.sessionId)}`;
        await test.step('firstOpen.05.F6 | Phone Sessions discloses a report separately from opening its lead', async () => {
            const phone = await browser.newContext({
                viewport: { width: 390, height: 844 }, hasTouch: true,
                storageState: await page.context().storageState(), reducedMotion: 'reduce',
            });
            try {
                const phonePage = await phone.newPage();
                await openApp(phonePage);
                await setUiFeatureToggle({
                    page: phonePage, baseUrl: uiBaseUrl, featureId: 'sessions.direct', enabled: true, reloadUrl: phonePage.url(),
                });
                const more = phonePage.getByTestId('phone-launcher-button').filter({ visible: true });
                const sessions = phonePage.getByTestId('compact-app-destination:sessionsLibrary').filter({ visible: true });
                await more.tap();
                await sessions.tap();
                await expect(phonePage).toHaveURL(url => url.pathname === '/sessions');
                const library = phonePage.getByTestId('sessions-library');
                const back = phonePage.getByTestId('sessions-library-back');
                await expect(back).toBeVisible();
                await expect(phonePage.getByTestId('phone-launcher-button')).toBeHidden();
                await library.getByTestId('sessions-library:tab:all').tap();
                await expect(library.getByRole('tablist', { name: 'Sessions' }).getByRole('tab'))
                    .toHaveText(['Active', 'All', 'Archived']);
                await library.getByTestId('sessions-library:view').tap();
                const viewSheet = phonePage.getByTestId('popover-phone-sheet');
                await expect(viewSheet).toBeVisible();
                await expect(viewSheet.getByTestId('sessions-library:group:none')).toBeVisible();
                await expect(viewSheet.getByTestId('sessions-library:view.column:branch')).toBeVisible();
                await viewSheet.getByTestId('popover-sheet.close').tap();
                await expect(viewSheet).toBeHidden();
                await library.getByTestId('sessions-library:new:header').tap({ trial: true });
                const branch = library.getByTestId(`${leadId}:branch`);
                const reportRow = library.getByTestId(reportId);
                await expect(branch).toBeVisible();
                if (await branch.getAttribute('aria-expanded') === 'true') await branch.tap();
                await expect(reportRow).toBeHidden();
                await expect(branch).toHaveAttribute('aria-expanded', 'false');
                const title = library.getByText('Library lead', { exact: true });
                const byline = library.getByTestId(leadId).getByText('~/library', { exact: true });
                await expect(title).toBeVisible();
                await expect(byline).toBeVisible();
                const [titleBox, bylineBox] = await Promise.all([title.boundingBox(), byline.boundingBox()]);
                expect(bylineBox!.y).toBeGreaterThan(titleBox!.y);

                await branch.tap();
                await expect(branch).toHaveAttribute('aria-expanded', 'true');
                await expect(reportRow).toBeVisible();
                await expect(phonePage).toHaveURL(url => url.pathname === '/sessions');
                await library.getByTestId(leadId).tap();
                await expect(phonePage).toHaveURL(url => url.pathname === `/session/${lead.sessionId}`);
                await phonePage.goBack();
                await expect(library).toBeVisible();
                const listQueries = countRequests(phonePage, '/v2/sessions/query', 'POST');
                try {
                    await back.tap();
                    await expect(phonePage).toHaveURL(url => url.pathname === '/');
                    if (!(await sessions.isVisible())) await more.tap();
                    await expect(sessions.getByTestId('sessions-library:more-count')).toHaveText(/^2(?: last loaded)?$/u);
                    expect(listQueries.value()).toBe(0);
                } finally {
                    listQueries.stop();
                }
                await phonePage.getByTestId('external-sessions-browse-button').filter({ visible: true }).tap();
                await expect(phonePage).toHaveURL(url => url.pathname === '/external/browse');
                await expect(phonePage.getByTestId('direct-session-candidates-search-input')).toBeVisible();
                await phonePage.getByTestId('external-sessions-browse:back').tap();
                await expect(phonePage).toHaveURL(url => url.pathname === '/');
                await expect(phonePage.getByTestId('tabbar-tab-sessions').filter({ visible: true })).toBeVisible();

                const direct = await phone.newPage();
                await openApp(direct, '/sessions');
                await expect(direct.getByTestId('sessions-library')).toBeVisible();
                await expect(direct.getByTestId('phone-launcher-button')).toBeHidden();
                await direct.getByTestId('sessions-library-back').tap();
                await expect(direct).toHaveURL(url => url.pathname === '/');
            } finally {
                await phone.close();
            }
        });
        await writeUsageEvent({ baseUrl, token, request: {
            sessionId: lead.sessionId, observedAt: Date.now(), agentId: 'claude', source: 'claude_sdk', scope: 'turn_delta',
            externalKey: 'library-session-accounting', isCumulative: false,
            tokens: { input: 24, output: 13, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 37 },
            cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' },
        } });

        const reads = countRequests(page, '/v2/usage/query-batch', 'POST');
        try {
            await openApp(page, '/sessions');
            await expect(page.getByTestId('sessions-library:active-empty')).toBeVisible();
            await page.getByTestId('sessions-library:show-all').click();
            const library = page.getByTestId('sessions-library');
            const leadRow = library.getByTestId(leadId);
            const reportRow = library.getByTestId(reportId);
            const branch = library.getByTestId(`${leadId}:branch`);
            await expect(leadRow).toBeVisible();
            await expect(reportRow).toBeVisible();

            await library.getByTestId('sessions-library:tab:archived').click();
            await expect(library.getByTestId('sessions-library:archive-empty')).toBeVisible();
            await library.getByTestId('sessions-library:tab:all').click();
            await expect(reportRow).toBeVisible();

            await branch.click();
            await expect(reportRow).toBeHidden();
            await branch.click();
            await expect(reportRow).toBeVisible();
            expect(reads.value()).toBe(0);

            await page.getByTestId('sessions-library:search:toggle').click();
            await library.getByRole('textbox').fill('zz-unmatched-library-session');
            await expect(library.getByTestId('sessions-library:no-match')).toBeVisible();
            await library.getByTestId('sessions-library:clear-filters').click();
            await expect(reportRow).toBeVisible();

            await library.getByTestId('sessions-library:view').click();
            await page.getByTestId('sessions-library:group:sectionsAndFolders').click();
            await expect(reportRow).toBeVisible();
            await page.getByTestId('sessions-library:view.column:branch').click();
            await page.getByTestId('sessions-library:view.column:usage').click();
            await page.keyboard.press('Escape');
            await expect(leadRow.getByTestId('sessions-library:usage')).toBeVisible();
            await expect(leadRow.getByTestId('sessions-library:usage')).toContainText(/\b37\b/);
            expect(reads.value()).toBeGreaterThan(0);

            const usagePage = await page.context().newPage();
            try {
                await openApp(usagePage, `/session/${encodeURIComponent(lead.sessionId)}/usage`);
                await expect(usagePage.getByTestId('usage-page').getByText(/\b37\b/).filter({ visible: true }).first()).toBeVisible();
            } finally {
                await usagePage.close();
            }

            const archived = await page.request.post(new URL(`/v2/sessions/${encodeURIComponent(lead.sessionId)}/archive`, baseUrl).href, {
                headers, data: {},
            });
            expect(archived.status()).toBe(200);
            await expect(leadRow).toBeHidden();
            await expect(reportRow).toBeVisible();
            await library.getByTestId('sessions-library:tab:archived').click();
            await expect(leadRow).toBeVisible();
            await expect(reportRow).toBeHidden();
        } finally {
            reads.stop();
        }
    });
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

test('firstOpen.F13.terminal | firstOpen.06 ship journey connects a Machine and phone to the same Home', async ({ page, browser }, testInfo) => {
    test.setTimeout(420_000);
    const serverUrl = server?.baseUrl ?? new URL(uiBaseUrl).searchParams.get('server');
    if (!serverUrl) throw new Error('The terminal replay needs the selected Home');
    const homeAppUrl = (pathname: string) => {
        const url = new URL(pathname, uiBaseUrl);
        for (const [key, value] of new URL(uiBaseUrl).searchParams) {
            if (!url.searchParams.has(key)) url.searchParams.set(key, value);
        }
        url.searchParams.set('server', serverUrl);
        return url;
    };
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await gotoCommittedWithRetries(page, homeAppUrl('/').href);
    await waitForWelcomeMethods(page);
    const [signup] = await Promise.all([
        page.waitForResponse(response => response.url() === new URL('/v1/auth', serverUrl).href
            && response.request().method() === 'POST' && response.ok(), { timeout: 60_000 }),
        page.getByTestId('welcome-primary-start').click(),
    ]);
    const { token } = await signup.json();
    if (typeof token !== 'string') throw new Error('The terminal replay did not receive a fixture Account bearer');
    const reads = countRequests(page, '/v1/auth/request/status', 'GET');
    const approvals = countRequests(page, '/v1/auth/response', 'POST');
    let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
    let stopCli: (() => Promise<void>) | undefined;
    let failed = false;
    try {
        await ensureAccountReadyForConnect({ page, clickCreateAccount: false });
        await expect.poll(async () => {
            const currentness = await fetch(new URL('/v1/account/encryption/currentness', serverUrl), {
                headers: { authorization: `Bearer ${token}` },
            });
            if (!currentness.ok) return false;
            const account = await currentness.json();
            return account.mode === 'e2ee' && Boolean(account.signedXWingRecipient);
        }, { message: 'The fixture Account has enrolled its signing key', timeout: 60_000 }).toBe(true);
        const cliEnv = { ...process.env, CI: '1', HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_VARIANT: 'dev' };
        const features = await fetch(new URL('/v1/features', serverUrl));
        const descriptor = HomeConnectionDescriptorV1Schema.safeParse((await features.json()).homeConnectionDescriptor);
        if (!descriptor.success) throw new Error('The fixture Home did not publish an enrollment descriptor');
        const startCli = (label: string, useDefaultAuthMethod = false, form: 'descriptor' | 'url-only' = 'descriptor') => startCliAuthLoginForTerminalConnect({
            testDir: testInfo.outputPath(label),
            cliHomeDir: testInfo.outputPath(join(label, 'cli-home')),
            serverUrl, webappUrl: uiBaseUrl,
            waitForConnectUrlReady: false,
            useDefaultAuthMethod,
            ...(form === 'descriptor' ? { homeConnectionDescriptor: descriptor.data } : {}),
            env: cliEnv,
        });
        const expectTerminalHome = async (target: Page, destination = '/') => {
            await expect.poll(() => new URL(target.url()).pathname).toBe(destination);
            await expect(target.getByTestId('home-hub').or(target.getByTestId('session-getting-started-setup-primary-card')).filter({ visible: true }).first())
                .toBeVisible({ timeout: 60_000 });
        };
        const expectTerminal = expect.configure({ timeout: 60_000 });
        const openLink = async (href: string, receiver = page) => {
            const link = homeAppUrl('/terminal/connect');
            link.hash = new URL(href).hash;
            // Navigation diagnostics must not reveal the CLI's pairing proof.
            await receiver.goto(link.href, { waitUntil: 'commit' }).catch(() => { throw new Error('Could not open the terminal link'); });
        };
        for (const method of ['default', 'web'] as const) {
            await test.step(`cold signed-in Connect from unseeded CLI ${method}`, async () => {
                await expectTerminalHome(page);
                const probe = await startCli(`terminal-cold-${method}`, method === 'default', 'url-only');
                stopCli = probe.stop;
                const params = new URLSearchParams(new URL(probe.connectUrl).hash.slice(1));
                if (params.has('v4') || !params.has('key') || !params.has('serverIdentityId')) {
                    throw new Error('Unseeded CLI did not emit an identity-bearing URL-only link');
                }
                const entryResponses = observeConnectResponses(page);
                let pageErrors = 0;
                const onPageError = () => { pageErrors += 1; };
                page.on('pageerror', onPageError);
                const readsBefore = reads.value();
                try {
                    await openLink(probe.connectUrl);
                    const accept = page.getByTestId('terminal-connect-approve');
                    await expectTerminal(accept).toBeEnabled();
                    await page.getByTestId('terminal-connect-details').click();
                    await page.getByTestId('terminal-connect-how-back').click();
                    await expectTerminal(accept).toBeEnabled();
                    await page.getByTestId('terminal-connect-reject').click();
                    await page.getByTestId('terminal-connect-go-home').click();
                    await expectTerminalHome(page);
                    expect(reads.value() - readsBefore).toBe(1);
                    expect(approvals.value()).toBe(0);
                } catch (error) {
                    const testIds = [
                        'app-boot-loading', 'launch-curtain', 'workspace-account-restoring',
                        'terminal-connect-surface', 'terminal-connect-approve', 'terminal-connect-details',
                        'terminal-connect-sign-in', 'terminal-connect-next', 'terminal-connect-go-home',
                    ];
                    const visible = await Promise.all(testIds.map(id => page.getByTestId(id).first().isVisible().catch(() => false)));
                    console.log('Cold terminal entry', {
                        method, onConnectRoute: new URL(page.url()).pathname === '/terminal/connect',
                        visible: testIds.filter((_, index) => visible[index]), pageErrors,
                    });
                    entryResponses.report();
                    throw error;
                } finally {
                    page.off('pageerror', onPageError);
                    entryResponses.stop();
                }
                await probe.stop();
                stopCli = undefined;
            });
        }
        const probeReads = reads.value();
        const observe = () => ({ reads: reads.value() - probeReads, approvals: approvals.value() });
        const cli = await startCli('terminal', true);
        stopCli = cli.stop;
        const expectPhoneHome = async (receiver: Page) => {
            await expectTerminal(receiver).toHaveURL(url => url.pathname === '/home');
            await expectHome(receiver);
            await expectTerminal(homeComposer(receiver).filter({ visible: true })).toHaveCount(1);
        };
        const recoverToPhoneHome = async (receiver: Page, href: string) => {
            const status = countRequests(receiver, '/v1/auth/request/status', 'GET');
            const approval = countRequests(receiver, '/v1/auth/response', 'POST');
            try {
                await openLink(href, receiver);
                await receiver.getByTestId('terminal-connect-go-home').click();
                await expectPhoneHome(receiver);
                expect(status.value()).toBe(0);
                expect(approval.value()).toBe(0);
            } finally {
                status.stop();
                approval.stop();
            }
        };
        const acceptWithoutRepeatingDetails = async (receiver: Page) => {
            const accept = receiver.getByTestId('terminal-connect-approve');
            await expectTerminal(accept).toBeEnabled();
            const currentness = countRequests(receiver, '/v1/account/encryption/currentness', 'GET');
            const publicFeatures = countRequests(receiver, '/v1/features', 'GET');
            const accountFeatures = countRequests(receiver, '/v1/features/authenticated', 'GET');
            const homeHost = new URL(serverUrl).host;
            let homeSocketOpens = 0;
            const onSocket = (socket: WebSocket) => {
                const url = new URL(socket.url());
                if (url.host === homeHost && /^\/v1\/updates\/?$/.test(url.pathname)) homeSocketOpens += 1;
            };
            receiver.on('websocket', onSocket);
            try {
                const [approved] = await Promise.all([
                    receiver.waitForResponse(response => new URL(response.url()).pathname === '/v1/auth/response'
                        && response.request().method() === 'POST'),
                    accept.click(),
                ]);
                expect(new URL(approved.url()).origin === new URL(serverUrl).origin, 'approval reached the selected Home').toBe(true);
                expect(currentness.value(), 'additional currentness reads after Accept').toBe(0);
                expect(publicFeatures.value() + accountFeatures.value(), 'additional features reads after Accept').toBe(0);
                expect(homeSocketOpens, 'additional Home WebSocket opens after Accept').toBe(0);
                return approved;
            } finally {
                currentness.stop();
                publicFeatures.stop();
                accountFeatures.stop();
                receiver.off('websocket', onSocket);
            }
        };
        await test.step('firstOpen.06.F7 | the CLI prints both stores before the pairing QR and web fallback', async () => {
            const output = await readFile(cli.proc.stdoutPath, 'utf8');
            const apple = output.indexOf(HAPPIER_APP_STORE_SHORT_URL);
            const google = output.indexOf(HAPPIER_GOOGLE_PLAY_SHORT_URL);
            const pairing = output.indexOf('Scan this QR code');
            const fallback = output.indexOf('Web (fallback)');
            expect(apple >= 0 && google >= 0 && Math.max(apple, google) < pairing && pairing < fallback).toBe(true);
            expect(output.slice(pairing, fallback).includes('[redacted QR row]')).toBe(true);
        });
        const legacy = new URL(cli.connectUrl);
        const params = new URLSearchParams(legacy.hash.slice(1));
        const envelope = parseTerminalConnectLinkV4Parameters(params);
        if (envelope) {
            params.delete('v4');
            params.set('key', envelope.publicKeyB64Url);
            params.set('server', envelope.homeConnectionDescriptor.canonicalServerUrl);
            params.set('pairingSecret', envelope.pairing.secretB64Url);
            params.set('createdAt', String(envelope.pairing.createdAtMs));
            params.set('expiresAt', String(envelope.pairing.expiresAtMs));
            params.set('serverIdentityId', envelope.homeConnectionDescriptor.homeServerIdentityId);
        }
        const expired = new URL(legacy);
        const expiredParams = new URLSearchParams(params);
        expiredParams.set('createdAt', '1');
        expiredParams.set('expiresAt', '2');
        expired.hash = expiredParams.toString();
        const malformed = new URL(legacy);
        malformed.hash = 'v4=malformed';
        params.delete('serverIdentityId');
        params.delete('supportsTokenOnly');
        legacy.hash = params.toString();
        await openLink(legacy.href);
        await expectTerminal(page.getByTestId('terminal-connect-next')).toBeVisible();
        await expectTerminal(page.getByText('This link is from an older Happier', { exact: true })).toBeVisible();
        await openLink(expired.href);
        await expectTerminal(page.getByText('This link has expired', { exact: true })).toBeVisible();
        await openLink(malformed.href);
        await expectTerminal(page.getByTestId('terminal-connect-go-home')).toBeVisible();
        await expect(page.getByTestId('terminal-connect-approve')).toHaveCount(0);
        expect(observe()).toEqual({ reads: 0, approvals: 0 });
        await test.step('Go to Home recovers an empty Account on a 390px phone', async () => {
            await page.setViewportSize({ width: 390, height: 844 });
            await recoverToPhoneHome(page, malformed.href);
            await page.setViewportSize({ width: 1440, height: 900 });
        });

        await openLink(cli.connectUrl);
        const approve = page.getByTestId('terminal-connect-approve');
        await expectTerminal(approve).toBeEnabled();
        if (!envelope?.machineName) throw new Error('The descriptor did not name the fixture Machine');
        await expectTerminal(page.getByText('The terminal name comes from this link.')).toBeVisible();
        expect(observe()).toEqual({ reads: 1, approvals: 0 });
        if (process.env.HAPPIER_FIRST_OPEN_CAPTURE_DIR) {
            for (const { look, viewport, colorScheme } of [connectLooks[0], connectLooks[3]]) {
                await page.setViewportSize(viewport);
                await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
                await captureConnectFrame(page, 'terminal-consent', look);
                await page.getByTestId('terminal-connect-details').click();
                await captureConnectFrame(page, 'terminal-details', look);
                await page.getByTestId('terminal-connect-how-back').click();
            }
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
        }
        const approved = await acceptWithoutRepeatingDetails(page);
        expect(approved.status()).toBe(200);
        const binding = await approved.json();
        if (binding.installationBinding !== 'stored' || typeof binding.machineId !== 'string' || !binding.machineId) {
            throw new Error('The selected Home did not return a stored Machine binding');
        }
        await expectTerminalHome(page);
        await expect(page.getByTestId('terminal-connect-continue')).toHaveCount(0);
        await cli.waitForSuccess();
        expect(observe()).toEqual({ reads: 1, approvals: 1 });

        await test.step('firstOpen.06.F1 | the Machine control settles after the CLI registers', async () => {
            const machine = page.getByTestId('agent-input-machine-chip');
            const selectedMachineName = envelope.machineName;
            const registeredMachineUrl = new URL(`/v1/machines/${encodeURIComponent(binding.machineId)}`, serverUrl);
            const readApprovedMachine = () => fetch(registeredMachineUrl, {
                headers: { authorization: `Bearer ${token}` },
            });
            await expectTerminal(machine).toHaveAccessibleName(selectedMachineName);
            await expect(machine).toBeEnabled();
            const beforeDaemon = await readApprovedMachine();
            expect([200, 404]).toContain(beforeDaemon.status);
            if (beforeDaemon.ok) {
                const { machine: pendingMachine } = await beforeDaemon.json();
                expect(pendingMachine?.id === binding.machineId && pendingMachine.active === false,
                    'any existing record for the admitted Machine is offline before the daemon starts').toBe(true);
            }
            const draft = page.getByTestId('hub-composer.intent').getByTestId('new-session-composer-input');
            const restingComposer = page.getByTestId('hub-composer.open');
            if (await restingComposer.isVisible()) await restingComposer.click();
            await draft.fill('A draft while the Machine joins');
            await expectTerminal(machine).toHaveAccessibleName(selectedMachineName);
            daemon = await startTestDaemon({
                testDir: testInfo.outputPath('terminal-daemon'),
                happyHomeDir: testInfo.outputPath(join('terminal', 'cli-home')),
                env: { ...cliEnv, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: uiBaseUrl, HAPPIER_DISABLE_CAFFEINATE: '1' },
                requireMachineControlReady: true,
            });
            await expect.poll(async () => {
                const registration = await readApprovedMachine();
                if (!registration.ok) return false;
                const { machine: registeredMachine } = await registration.json();
                return registeredMachine?.id === binding.machineId && registeredMachine.active === true;
            }, { message: 'the selected Home registered the admitted Machine as online', timeout: 60_000 }).toBe(true);
            await expectTerminal(machine).toHaveAccessibleName(selectedMachineName);
            await expect(draft).toHaveText('A draft while the Machine joins');
            expect(observe()).toEqual({ reads: 1, approvals: 1 });
        });

        await test.step('firstOpen.06.F2 | the consumed terminal link presents Used', async () => {
            await openLink(cli.connectUrl);
            await expectTerminal(page.getByTestId('terminal-connect-go-home')).toBeVisible();
            await expectTerminal(page.getByText('This link was already used', { exact: true })).toBeVisible();
            await expect(approve).toHaveCount(0);
            expect(observe()).toEqual({ reads: 2, approvals: 1 });
        });

        await test.step('firstOpen.06.F4 | terminal paste presents the same Used state on the scanner', async () => {
            await test.step('opening the terminal scanner on the selected Home', async () => {
                await gotoCommittedWithRetries(page, homeAppUrl('/scan/terminal').href);
                await expectTerminal(page).toHaveURL(url => url.pathname === '/scan/terminal');
            });
            await test.step('waiting for the scanner sheet and choosing paste', async () => {
                await page.bringToFront();
                await expectTerminal(page.getByTestId('scan-terminal-wizard')).toBeVisible();
                const enterUrl = page.getByTestId('scan-terminal-enter-url');
                await expectTerminal(enterUrl).toBeVisible();
                await enterUrl.click();
            });
            const input = page.getByTestId('restore-pairing-link-input');
            await input.pressSequentially(cli.connectUrl.charAt(0));
            await input.fill(cli.connectUrl).catch(() => {
                throw new Error('Could not paste the terminal link');
            });
            await page.getByTestId('restore-pairing-link-submit').click();
            await expectTerminal(page.getByTestId('terminal-connect-go-home')).toBeVisible();
            await expectTerminal(page.getByText('This link was already used', { exact: true })).toBeVisible();
            await expect(approve).toHaveCount(0);
            expect(new URL(page.url()).pathname).toBe('/scan/terminal');
            expect(observe()).toEqual({ reads: 3, approvals: 1 });
        });
        await page.getByTestId('terminal-connect-go-home').click();
        await expectTerminalHome(page);
        await test.step('firstOpen.06.F3 | in-app sign-in resumes both supported terminal link forms', async () => {
            const recoveryKey = await test.step('reading the recovery key from mounted Account settings', () =>
                revealRecoveryKey(page, openAccountSettingsFromHome));
            for (const form of ['descriptor', 'url-only'] as const) {
                const fresh = await browser.newContext({ reducedMotion: 'reduce' });
                let nextCli: Awaited<ReturnType<typeof startCli>> | undefined;
                let stage = 'starting CLI';
                try {
                    nextCli = await startCli(`terminal-signed-out-${form}`, false, form);
                    const signedOut = await fresh.newPage();
                    const status = countRequests(signedOut, '/v1/auth/request/status', 'GET');
                    const consent = countRequests(signedOut, '/v1/auth/response', 'POST');
                    const href = nextCli.connectUrl;
                    const params = new URLSearchParams(new URL(href).hash.slice(1));
                    const isDescriptor = Boolean(parseTerminalConnectLinkV4Parameters(params));
                    if (form === 'url-only') {
                        if (isDescriptor || !params.has('key') || !params.has('serverIdentityId')) {
                            throw new Error('The CLI did not emit an identity-bearing URL-only link');
                        }
                    } else {
                        if (!isDescriptor) throw new Error('The CLI did not emit a descriptor link');
                        stage = 'reopening a used link';
                        await openLink(cli.connectUrl, signedOut);
                        await expectTerminal(signedOut.getByTestId('terminal-connect-go-home')).toBeVisible();
                        await expect(signedOut.getByTestId('terminal-connect-sign-in')).toHaveCount(0);
                        expect(status.value()).toBe(1);
                    }
                    const readsBefore = status.value();
                    stage = 'admitting the terminal link';
                    await openLink(href, signedOut);
                    await signedOut.evaluate(() => { document.documentElement.dataset.firstOpenDocument = 'terminal'; });
                    const signIn = signedOut.getByTestId('terminal-connect-sign-in');
                    await expectTerminal(signIn).toBeEnabled();
                    const linkNameHint = signedOut.getByText('The terminal name comes from this link.');
                    if (form === 'descriptor') {
                        await expectTerminal(linkNameHint).toBeVisible();
                    } else {
                        await expect(linkNameHint).toHaveCount(0);
                    }
                    await signIn.click();
                    expect(status.value()).toBe(readsBefore + 1);
                    expect(consent.value()).toBe(0);
                    stage = 'restoring the Account';
                    await test.step(`restoring the Account from the ${form} sign-in sheet`, async () => {
                        await openRecoveryKeyWay(signedOut);
                        await signedOut.getByTestId('restore-manual-secret-input').fill(recoveryKey);
                        await signedOut.getByTestId('restore-manual-submit').click();
                    });
                    stage = 'approving the admitted request';
                    expect((await acceptWithoutRepeatingDetails(signedOut)).status()).toBe(200);
                    await expectTerminalHome(signedOut);
                    expect(await signedOut.evaluate(() => document.documentElement.dataset.firstOpenDocument === 'terminal'),
                        'sign-in and approval returned to Home in the same document').toBe(true);
                    await nextCli.waitForSuccess();
                    expect(status.value()).toBe(readsBefore + 1);
                    expect(consent.value()).toBe(1);
                    console.log(`Terminal ${form} sign-in returned to the same document with one status read and one approval`);
                } catch {
                    throw new Error(`The ${form} sign-in journey failed while ${stage}`);
                } finally {
                    await Promise.all([nextCli?.stop(), fresh.close()]);
                }
            }
        });

        await test.step('firstOpen.06.F6 | a fresh phone joins the same Account', async () => {
            const original = await readOriginalAccountId(serverUrl, token);
            await expectTerminal(page).toHaveURL(url => url.pathname === '/settings/account');
            await page.goBack();
            await expectTerminal(page).toHaveURL(url => url.pathname === '/settings');
            await page.getByTestId('settings-add-your-phone-shortcut.action').click();
            await expectTerminal(page).toHaveURL(/\/settings\/add-phone(?:\?|$)/);
            const pairingCode = page.getByTestId('add-phone-qr');
            const appStore = page.getByTestId('add-phone-app-store');
            const googlePlay = page.getByTestId('add-phone-google-play');
            await expectTerminal(appStore).toBeVisible();
            await expectTerminal(googlePlay).toBeVisible();
            await expectTerminal(pairingCode).toHaveAttribute('aria-label', /\S/);
            await expectTerminal(page.getByTestId('add-phone-copy-link')).toBeEnabled();
            await expectTerminal(page.getByTestId('add-phone-cancel')).toBeEnabled();
            const [apple, google, pairing] = await Promise.all([
                appStore.boundingBox(), googlePlay.boundingBox(), pairingCode.boundingBox(),
            ]);
            if (!apple || !google || !pairing) throw new Error('The store and pairing codes must be measurable');
            expect(Math.max(apple.y + apple.height, google.y + google.height)).toBeLessThan(pairing.y);
            await test.step('DG-10 | the waiting line is inside the code card and the actions are centered below', async () => {
                const panel = page.getByTestId('add-phone-panel');
                const scan = panel.getByTestId('add-phone-scan-step');
                const card = scan.getByTestId('add-phone-code-card');
                const originalViewport = page.viewportSize();
                const looks = process.env.HAPPIER_FIRST_OPEN_CAPTURE_DIR ? connectLooks : [connectLooks[0], connectLooks[2]];
                try {
                    for (const { look, viewport, colorScheme } of looks) {
                        await page.setViewportSize(viewport);
                        await page.emulateMedia({ colorScheme });
                        // The page header names the step, so the panel on the page draws no title of its own.
                        await expect(panel.getByTestId('add-phone-title')).toHaveCount(0);
                        const [head, code, qr, status, copy, cancel] = await Promise.all([
                            panel.getByTestId('connect-family-head').boundingBox(),
                            card.boundingBox(),
                            card.getByTestId('add-phone-qr').boundingBox(),
                            card.getByTestId('add-phone-status').boundingBox(),
                            scan.getByTestId('add-phone-copy-link').boundingBox(),
                            scan.getByTestId('add-phone-cancel').boundingBox(),
                        ]);
                        if (!head || !code || !qr || !status || !copy || !cancel) {
                            throw new Error('The phone heading, code card and actions must be measurable');
                        }
                        expect(head.y + head.height).toBeLessThan(code.y);
                        expect(qr.y + qr.height).toBeLessThan(status.y);
                        expect(status.y + status.height).toBeLessThan(code.y + code.height);
                        expect(copy.y).toBeGreaterThan(code.y + code.height);
                        const actionsLeft = Math.min(copy.x, cancel.x);
                        const actionsRight = Math.max(copy.x + copy.width, cancel.x + cancel.width);
                        expect(Math.abs((actionsLeft + actionsRight) / 2 - (code.x + code.width / 2))).toBeLessThan(2);
                        if (viewport.width === 390) {
                            expect(Math.abs(cancel.x - copy.x)).toBeLessThan(2);
                            expect(Math.abs(cancel.width - copy.width)).toBeLessThan(2);
                            expect(cancel.y).toBeGreaterThan(copy.y + copy.height);
                        } else {
                            expect(Math.abs(cancel.y - copy.y)).toBeLessThan(2);
                            expect(cancel.x).toBeGreaterThan(copy.x + copy.width);
                        }
                        await captureConnectFrame(page, 'add-phone-steps', look);
                    }
                } finally {
                    if (originalViewport) await page.setViewportSize(originalViewport);
                    await page.emulateMedia({ colorScheme: null });
                }
            });
            const phoneLink = await test.step('reading the ready phone link from Settings', async () => {
                await page.getByTestId('add-phone-pairing-link-details').click();
                const link = (await page.getByTestId('add-phone-pairing-link-value').inputValue()).trim();
                if (!link) throw new Error('The Home-displayed pairing link is empty');
                return link;
            });

            const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
            let restrictedCli: Awaited<ReturnType<typeof startCli>> | undefined;
            let stage = 'pairing through the Home-displayed code';
            try {
                console.log('Terminal journey reached fresh phone authorization');
                const joining = await phone.newPage();
                await joining.bringToFront();
                await test.step('authorizing the phone from the link form', async () => {
                    stage = 'opening the phone’s Home enrollment link form';
                    await gotoCommittedWithRetries(joining, homeAppUrl('/').href);
                    await joining.getByTestId('welcome-scan-existing-home').click();
                    const openPaste = joining.getByTestId('restore-enter-pairing-link');
                    await expectTerminal(openPaste).toBeEnabled();
                    await openPaste.click();
                    await expectTerminal(joining.getByTestId('pairing-link-entry-form')).toBeVisible();
                    const targetOrigin = new URL(serverUrl).origin;
                    const observedPost = (response: Response, path: string) => {
                        const url = new URL(response.url());
                        return url.origin === targetOrigin && url.pathname === path && response.request().method() === 'POST';
                    };
                    const registered = joining.waitForResponse(response => observedPost(response, '/v1/auth/pairing/request'), { timeout: 60_000 });
                    const authorization = joining.waitForResponse(async response => {
                        if (!observedPost(response, '/v2/auth/account/request') || !response.ok()) return false;
                        const result: { state?: unknown } = await response.json();
                        return result.state === 'authorized';
                    }, { timeout: 60_000 });
                    void registered.catch(() => {});
                    void authorization.catch(() => {});
                    const input = joining.getByTestId('restore-pairing-link-input');
                    stage = 'registering the phone on the selected Home';
                    // Enter one character first so this exercises the form's submitted path.
                    await input.pressSequentially(phoneLink.slice(0, 1));
                    await input.fill(phoneLink);
                    await joining.getByTestId('restore-pairing-link-submit').click();
                    const registration = await registered;
                    if (registration.status() !== 200) {
                        stage = `registering the phone on the selected Home (HTTP ${registration.status()})`;
                        throw new Error('The selected Home rejected the enrollment request');
                    }
                    const request = registration.request().postDataJSON();
                    expect(request.homeServerIdentityId === descriptor.data.homeServerIdentityId,
                        'phone enrollment was bound to the selected Home identity').toBe(true);
                    stage = 'settling the registered phone on the trusted Home';
                    // The running app pauses trusted polling while its tab is hidden.
                    await page.bringToFront();
                    await expectTerminal(page.getByTestId('add-phone-complete')).toBeVisible();
                    await joining.bringToFront();
                    await authorization;
                    stage = 'returning from phone enrollment to the root shell';
                    await expect.poll(() => new URL(joining.url()).pathname, { timeout: 60_000 }).toBe('/');
                });
                stage = 'opening Home from the enrolled phone';
                console.log('Terminal journey reached enrolled phone Home');
                await test.step(stage, async () => {
                    await joining.getByTestId('phone-launcher-button').filter({ visible: true }).click();
                    await joining.getByTestId('phone-launcher-home').click();
                    await expectPhoneHome(joining);
                });
                stage = 'reconnecting the enrolled phone to Home';
                const paired = await test.step(stage, async () => {
                    const accountId = await reloadPhoneAndReadAccountId(joining, serverUrl);
                    await expectPhoneHome(joining);
                    return accountId;
                });
                if (!original || original !== paired) throw new Error('The phone opened a different Account');
                console.log('Terminal journey reopened the same signed Account on phone');
                stage = 'recovering to Home from a malformed terminal link on the enrolled phone';
                await test.step(stage, () => recoverToPhoneHome(joining, malformed.href));
                await test.step('firstOpen.06.F1 | a paired credential returns to Home with the Team restriction notice', async () => {
                    stage = 'approving a terminal with the paired credential';
                    restrictedCli = await startCli('terminal-restricted-team');
                    await openLink(restrictedCli.connectUrl, joining);
                    const notice = joining.getByTestId('current-session-presentation-notice')
                        .filter({ hasText: /team that requires a specific sign-in method/i });
                    const receipt = await acceptWithoutRepeatingDetails(joining);
                    expect(receipt.status()).toBe(200);
                    expect(await receipt.json()).toMatchObject({ unattendedTeamAccess: 'authentication_evidence_unavailable' });
                    await expectTerminal(notice).toBeVisible();
                    await expectTerminalHome(joining, '/home');
                    await restrictedCli.waitForSuccess();
                });
            } catch {
                // Playwright's input call log can contain the single-use pairing link.
                throw new Error(`The fresh phone failed while ${stage}`);
            } finally {
                await Promise.all([restrictedCli?.stop(), phone.close()]);
            }
        });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        reads.stop();
        approvals.stop();
        const cleanup = await Promise.allSettled([stopCli?.(), daemon?.stop()]);
        try {
            const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
            const deletion = await fetch(new URL('/v1/auth/account/delete', serverUrl), {
                method: 'POST', headers, body: JSON.stringify({ confirmation: 'DELETE' }),
            });
            const profile = await fetch(new URL('/v1/account/profile', serverUrl), { headers });
            if (deletion.status !== 200 || profile.status !== 401 || cleanup.some(result => result.status === 'rejected')) {
                throw new Error(`Fixture teardown reported Account deletion ${deletion.status} and profile readback ${profile.status}`);
            }
        } catch (error) {
            if (!failed) throw error;
            console.error('First-open terminal fixture cleanup failed');
        }
    }
});

test('Home reserves the resting composer box before opening the editor', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await openApp(page);
    await page.getByTestId('welcome-primary-start').click();
    await expectHome(page);

    const closed = page.getByTestId('hub-composer.open');
    const seat = page.getByTestId('hub-composer.intent');
    const editor = seat.getByTestId('agent-input-composer');
    await expect(closed).toBeVisible();
    await expect(closed.getByTestId('agent-input-document-preview-text')).toHaveText(/\S/);
    await expect(editor).toHaveCount(0);
    await page.evaluate(async () => { await document.fonts.ready; });
    const before = await measureHomeComposerRestingBox(page);
    await closed.press('Enter');
    await expect(editor).toBeVisible();
    await expect(closed).toHaveCount(0);
    assertSameHomeComposerRestingBox(before, await measureHomeComposerRestingBox(page));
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

test('firstOpen.01.F1.rest produces zero Home planet draws over 60 seconds with Digits off', async ({ page }) => {
    await page.clock.install();
    await page.addInitScript(() => {
        let draws = 0;
        const record = (canvas: HTMLCanvasElement | OffscreenCanvas) => {
            if (!(canvas instanceof HTMLCanvasElement) || !canvas.closest('[data-testid="home-planet"]')) return;
            document.documentElement.dataset.homePlanetTestDraws = String(++draws);
        };
        const gl = WebGL2RenderingContext.prototype;
        const drawArrays = gl.drawArrays;
        gl.drawArrays = function (...args) {
            drawArrays.apply(this, args);
            record(this.canvas);
        };
        const drawArraysInstanced = gl.drawArraysInstanced;
        gl.drawArraysInstanced = function (...args) {
            drawArraysInstanced.apply(this, args);
            record(this.canvas);
        };
        const ctx = CanvasRenderingContext2D.prototype;
        const clearRect = ctx.clearRect;
        ctx.clearRect = function (...args) {
            clearRect.apply(this, args);
            record(this.canvas);
        };
    });

    await openApp(page);
    await page.getByTestId('welcome-primary-start').click();
    await expectHome(page);
    await expect(page.getByTestId('home-planet').locator('[data-glyph-first-draw-ms]')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('look-chip').press('Enter');
    const digits = page.getByTestId('look-digits').getByRole('switch');
    await expect(digits).toBeVisible();
    if (await digits.getAttribute('aria-checked') === 'true') {
        const [saved] = await Promise.all([
            page.waitForResponse(response =>
                response.request().method() === 'POST' && new URL(response.url()).pathname === '/v2/account/settings',
            ),
            digits.press('Space'),
        ]);
        expect(saved.ok()).toBe(true);
    }
    await expect(digits).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('look-panel')).toBeHidden();
    const drawCount = () => page.evaluate(() => Number(document.documentElement.dataset.homePlanetTestDraws));
    const before = await drawCount();
    expect(before).toBeGreaterThan(0);
    await page.clock.runFor(60_000);
    expect((await drawCount()) - before).toBe(0);
});

async function readOriginalAccountId(homeUrl: string, token: string): Promise<string> {
    const profile = await fetch(new URL('/v1/account/profile?projection=self', homeUrl), {
        headers: { authorization: `Bearer ${token}` },
    });
    if (!profile.ok) throw new Error('The disposable Account profile could not be read');
    return AccountProfileSchema.parse(await profile.json()).id;
}

async function reloadPhoneAndReadAccountId(page: Page, homeUrl: string): Promise<string> {
    const home = new URL(homeUrl);
    const [profile] = await Promise.all([
        page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home.origin && url.pathname === '/v1/account/profile'
                && response.request().method() === 'GET' && response.ok();
        }, { timeout: 60_000 }),
        page.reload({ waitUntil: 'commit' }),
    ]);
    return AccountProfileSchema.parse(await profile.json()).id;
}

async function openAccountSettingsFromHome(page: Page) {
    await page.bringToFront();
    await page.getByTestId('app-rail-account')
        .or(page.getByTestId('main-header-account-avatar')).filter({ visible: true }).click();
    await page.getByTestId('connection-popover-settings').click();
    await page.getByTestId('settings-overview-account')
        .or(page.getByTestId('settings-catalog-page-item.account')).filter({ visible: true }).click();
}

async function openAccountScannerFromSettings(page: Page) {
    await page.getByTestId('settings-account-add-device').click();
    await page.getByTestId('settings-account-link-new-device').click();
    await expect(page.getByTestId('scan-account-wizard')).toBeVisible();
}

async function saveFirstOpenCheckAndEnvironment(page: Page, baseUrl: string, token: string): Promise<string> {
    async function request(path: string, data?: unknown): Promise<unknown> {
        const url = new URL(path, baseUrl).href;
        const headers = { Authorization: `Bearer ${token}` };
        const response = data === undefined ? await page.request.get(url, { headers })
            : await page.request.post(url, { headers, data });
        if (!response.ok()) throw new Error(`Home fixture ${path} returned HTTP ${response.status()}`);
        return await response.json();
    }
    const serverId = await resolveCanonicalServerIdForUi(baseUrl);
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(await request(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1));
    const recovery = currentness.mode === 'e2ee' ? parseRecoveryKey(await revealRecoveryKey(page)) : null;
    if (recovery?.ok === false) throw new Error('Invalid recovery key for the encrypted Home fixture');
    const material = recovery?.ok ? { type: 'dataKey' as const,
        machineKey: deriveAccountMachineKeyFromRecoverySecret(recovery.bytes), contentRoot: deriveAccountContentRootV2(recovery.bytes) } : null;
    const metadata = { host: 'release-site', displayName: 'Release site', platform: 'linux',
        homeDir: '/home/qa', happyHomeDir: '/home/qa/.happier', happyCliVersion: '0.0.0-qa' };
    const publicKey = material ? tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey : null;
    const dataKey = randomBytes(32);
    const machine = await registerMachineIdentity({
        baseUrl, token, installation: createMachineInstallationIdentityFixture(),
        metadata: publicKey ? encryptDataKeyBase64(metadata, dataKey) : encodePlainMachineStoredContent(metadata),
        dataEncryptionKey: publicKey ? Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
            dataKey, recipientPublicKey: publicKey, randomBytes })).toString('base64') : MACHINE_PLAIN_DATA_KEY_MARKER,
    });
    if (machine.status !== 200 || !machine.machine) throw new Error(`Home fixture Machine registration returned HTTP ${machine.status}`);
    const source = ProjectSourcesCreateOutputV1Schema.parse(await request('/v1/projects/sources', ProjectSourcesCreateInputV1Schema.parse({
        serverId, requestKey: randomUUID(), name: 'Release site',
    })));
    if (!source.ok) throw new Error(`Home fixture Source refused (${source.error})`);
    const kind = DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1;
    const artifactId = randomUUID();
    const header = { kind, title: 'Production' };
    const body = { body: JSON.stringify(DeploymentEnvironmentContentV1Schema.parse({
        name: 'Production', retainPreviousDeployments: 1, bindings: [],
        definition: { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [] } },
    })) };
    const kindTag = encodeArtifactKindV1({ kind: 'other', kindHint: kind });
    const artifact = material && publicKey ? await createEncryptedArtifactViaApi({
        baseUrl, token, artifactId, kind: kindTag, headerJson: header, bodyJson: body,
        cliAccessKey: { token, encryption: { publicKey: Buffer.from(publicKey).toString('base64'),
            machineKey: Buffer.from(material.machineKey).toString('base64'), contentRoot: Buffer.from(material.contentRoot).toString('base64') } },
        ...(currentness.mode === 'e2ee' && currentness.signedXWingRecipient ? { homeId: serverId } : {}),
    }) : await request('/v1/artifacts', {
        id: artifactId, kind: kindTag, header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent(body),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    }) as ArtifactRecord;
    const environment = DeploymentEnvironmentCreateResultV1Schema.parse(await request('/v1/deployments/environments',
        DeploymentEnvironmentCreateStorageInputV1Schema.parse({
            serverId, projectSourceId: source.source.id, requestKey: randomUUID(), protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.machineId,
            contentArtifactId: artifact.id, contentHeaderVersion: artifact.headerVersion, contentBodyVersion: artifact.bodyVersion,
        })));
    if (!environment.ok) throw new Error(`Home fixture Environment refused (${environment.error})`);
    // The collector is registered and deliberately offline. The saved assignment qualifies the Environment
    // for the Telemetry picker and lets the mounted widget report the unavailable collector.
    const telemetry = DeploymentActionOutputSchemasV1['deployments.bindings.set'].parse(
        await request(`/v1/deployments/environments/${environment.environmentId}/bindings`, DeploymentBindingsSetStorageInputV1Schema.parse({
            serverId, environmentId: environment.environmentId, expectedRevision: environment.revision,
            contentArtifactId: artifact.id, contentHeaderVersion: artifact.headerVersion, contentBodyVersion: artifact.bodyVersion,
            referencedSavedSecretRevisions: [], grants: [], telemetryMachineId: machine.machineId,
        })),
    );
    if (!telemetry.ok) throw new Error(`Home fixture Telemetry assignment refused (${telemetry.error})`);

    const automationId = randomUUID();
    const workflow = AutomationStoredWorkflowDefinitionV2Schema.parse({ workspace: { directory: '/home/qa' },
        executionTarget: { kind: 'session' }, inlineDefinition: { version: 1, inputs: [], defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        }, blocks: [{ kind: 'step', id: 'release', document: { text: 'Review the release.', references: [], attachments: [] },
            input: [], result: { kind: 'text' } }] } });
    // The disabled definition keeps the saved Check out of the worker without seeding a result.
    await request('/v3/automations', AutomationDefinitionCreateRequestSchema.parse({
        automationId, name: 'Release site', enabled: false, triggers: [], assignments: [], executionRecipe: {
            v: 2, templateVersion: 1, triggerEvidence: null, workflow: material ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                kind: 'automation_template_payload', payload: workflow, material, randomBytes,
                writePolicy: admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null }),
            }) } : { t: 'plain', v: workflow },
        },
    }));
    HomeMonitorPlacementSetResultV1Schema.parse(await request(homeDomainActionTransportV1(HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1).path,
        HomeMonitorPlacementSetInputV1Schema.parse({
            placement: 'server', automationId, triggerId: randomUUID(), expectedRevision: null,
            definition: { kind: 'http', target: { endpoint: 'https://release.example/health', expectStatus: 200 },
                intervalSeconds: 300, timeoutMs: 1000, consecutiveFailuresBeforeAlerting: 1 },
        })));
    const saved = AutomationDefinitionDetailSchema.parse(await request(`/v3/automations/${automationId}`));
    expect(saved).toMatchObject({ enabled: false, lastRunAt: null, triggers: [expect.objectContaining({ kind: 'pluginEvent' })] });
    return environment.environmentId;
}

async function publishCompletedHomeTurns(page: Page, baseUrl: string, token: string, dayStart: number, count: number) {
    const headers = { authorization: `Bearer ${token}` };
    const modeResponse = await page.request.get(new URL('/v1/account/encryption', baseUrl).href, { headers });
    expect(modeResponse.ok()).toBe(true);
    const { mode } = AccountEncryptionModeResponseSchema.parse(await modeResponse.json());
    const recovery = mode === 'e2ee' ? parseRecoveryKey(await revealRecoveryKey(page)) : null;
    if (recovery?.ok === false) throw new Error('Invalid recovery key for the encrypted Home Usage fixture');

    for (let index = 0; index < count; index += 1) {
        const name = `Home Usage run ${index + 1}`;
        const metadata = { name, path: '/work/home', homeDir: '/work', flavor: 'claude' };
        let sessionId: string;
        if (recovery?.ok) {
            ({ sessionId } = await createSessionWithCiphertexts({ baseUrl, token,
                metadataCiphertextBase64: encryptLegacyBase64(metadata, recovery.bytes),
            }));
        } else {
            const owner = createSessionOwnerMetadataV1({ metadata });
            if (!owner.ok) throw new Error('The plain Home Usage fixture did not produce owner metadata');
            const session = await page.request.post(new URL('/v1/sessions', baseUrl).href, { headers, data: {
                tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata, agentState: null })) },
                ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
                agentState: null, dataEncryptionKey: null,
            } });
            expect(session.status()).toBe(200);
            sessionId = (await session.json()).session.id;
        }
        const turnId = randomUUID();
        const start = dayStart + (8 * 60 + index * 6) * 60_000;
        const finish = start + 3 * 60_000;
        for (const [action, observedAt] of [['begin', start], ['complete', finish]] as const) {
            const written = await page.request.post(new URL(`/v1/sessions/${sessionId}/turns/mutations`, baseUrl).href, {
                headers,
                data: SessionTurnMutationV1Schema.parse({ v: 1, sessionId, agentId: 'claude', turnId, action,
                    observedAt, mutationId: randomUUID() }),
            });
            expect(written.status()).toBe(200);
            expect(await written.json()).toMatchObject({ applied: true });
        }
        await writeUsageEvent({ baseUrl, token, request: {
            sessionId, turnId, observedAt: finish, agentId: 'claude', source: 'claude_sdk', scope: 'turn_delta',
            externalKey: turnId, isCumulative: false,
            tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
            cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' },
        } });
    }
}

let homeJourneyAccount: { baseUrl: string; token: string } | undefined;
test.afterEach(async ({ request }) => {
    const account = homeJourneyAccount;
    if (!account) return;
    homeJourneyAccount = undefined;
    const headers = { authorization: `Bearer ${account.token}` };
    const deleted = await request.post(new URL('/v1/auth/account/delete', account.baseUrl).href, {
        headers, data: { confirmation: 'DELETE' },
    });
    expect(deleted.status(), 'Disposable Home Account deletion').toBe(200);
    const profile = await request.get(new URL('/v1/account/profile', account.baseUrl).href, { headers });
    expect(profile.status(), 'Deleted Home Account bearer').toBe(401);
    console.log('FO_QA1_ACCOUNT_ERASURE', { erase: deleted.status(), readback: profile.status() });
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
        const [signup] = await Promise.all([
            page.waitForResponse(response => {
                const url = new URL(response.url());
                return url.origin === home.origin && (url.pathname === '/v1/auth' || url.pathname === '/v2/auth/account/create')
                    && response.request().method() === 'POST' && response.ok();
            }),
            page.getByTestId('welcome-primary-start').click(),
        ]);
        const auth: unknown = await signup.json();
        if (!auth || typeof auth !== 'object' || !('token' in auth) || typeof auth.token !== 'string') {
            throw new Error('Welcome did not return the disposable F3 Account bearer');
        }
        homeJourneyAccount = { baseUrl, token: auth.token };
        await expectHome(page);
        const recoveryKey = await revealRecoveryKey(page);
        const accountId = await readOriginalAccountId(baseUrl, auth.token);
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

test('firstOpen.07 ship journey | default Home, Usage, saved inputs and compact reachability', async ({ page, browser }) => {
    test.skip(liveStack, 'Uses the lane-owned disposable Home fixture');
    if (!server) throw new Error('Missing first-open Home fixture');
    const baseUrl = server.baseUrl;
    const queries = countRequests(page, '/v3/automations', 'GET');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openApp(page);
    await waitForWelcomeMethods(page);
    const [signup] = await Promise.all([
        page.waitForResponse(response => response.url() === new URL('/v1/auth', baseUrl).href
            && response.request().method() === 'POST' && response.ok()),
        page.getByTestId('welcome-primary-start').click(),
    ]);
    const { token } = await signup.json();
    if (typeof token !== 'string') throw new Error('First-open fixture did not receive an Account token');
    homeJourneyAccount = { baseUrl, token };
    await expectHome(page);

    const widget = (id: string) => page.getByTestId(`home-hub.section.default:builtin:${id}.frame`);
    const catalogueEntry = (id: string) => page.getByTestId(`home-hub.add.entry.${id}`);
    const submitWidget = page.getByTestId(/^home-hub\.add\..*\.submit$/).filter({ visible: true });
    const addWidget = async (id: string, configure?: () => Promise<void>) => {
        await catalogueEntry(id).click();
        await configure?.();
        await submitWidget.click();
        await expect(page.getByTestId(`home-hub.add.entry.${id}.added`)).toBeVisible();
    };
    const machines = 'plugin-builtin:machine_fleet';
    await test.step('firstOpen.07.F1 | the real Home opens without a saved layout', async () => {
        await expect(widget('usage_parallel')).toBeVisible();
        await expect(widget('usage_capacity')).toBeVisible();
        await expect(widget('your_home')).toBeVisible();
        await expect(widget('local_services_app')).toBeVisible();
        await expect(widget('usage_daily')).toBeVisible();
        await expect(widget('machine_fleet')).toHaveCount(0);
        await expect(widget('usage_resets')).toHaveCount(0);
        await expect(page.getByTestId('home-hub.section.default:happier.triage/latest.frame')).toBeVisible();
    });
    await test.step('firstOpen.07.F2 | Today recovers folded Sessions and matches the Usage timeline', async () => {
        // Keep all writes and both browser reads on the same UTC day, away from midnight.
        const today = new Date();
        const dayStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 1);
        const runCount = 16;
        await publishCompletedHomeTurns(page, baseUrl, token, dayStart, runCount);
        const auth = await captureAuthBootstrapStorageSnapshot(page);
        const context = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1440, height: 900 } });
        try {
            const usage = await context.newPage();
            await installAuthBootstrapStorageSnapshot(usage, auth);
            await usage.clock.setFixedTime(new Date(dayStart + 12 * 60 * 60_000));
            await openApp(usage);
            await expectHome(usage);
            const todayCard = usage.getByTestId('home-hub.section.default:builtin:usage_parallel.frame');
            const summary = todayCard.getByTestId(/\.summary$/);
            await expect(summary).toContainText('48 min');
            const lanes = todayCard.getByTestId(/\.lanes-lane-label-\d+$/);
            const overflow = todayCard.getByTestId(/(?<!\.laterToday)\.overflow\.toggle$/);
            await expect(overflow).toHaveAttribute('aria-expanded', 'false');
            const foldedCount = await lanes.count();
            expect(foldedCount).toBeGreaterThan(0);
            expect(foldedCount).toBeLessThan(runCount);
            await expect(lanes.filter({ hasText: /^Home Usage run 1$/ })).toHaveCount(0);
            await overflow.press('Enter');
            await expect(overflow).toHaveAttribute('aria-expanded', 'true');
            await expect(lanes).toHaveCount(runCount);
            await expect(lanes.filter({ hasText: /^Home Usage run 1$/ })).toBeVisible();
            await overflow.press('Enter');
            await expect(overflow).toHaveAttribute('aria-expanded', 'false');
            await expect(lanes).toHaveCount(foldedCount);

            await todayCard.hover();
            await usage.getByTestId('home-hub.default:builtin:usage_parallel.menuTrigger').click();
            await expect(usage.getByRole('menuitem', { name: /Edit inputs/ })).toBeVisible();
            await usage.keyboard.press('Escape');
            await expect(usage.getByRole('menuitem', { name: /Edit inputs/ })).toBeHidden();

            const preset = WidgetAreaPresetV1Schema.parse(createUsageWidgetPresets().find(view => view.id === 'how-you-work'));
            const placement = flattenWidgetLayoutWidgetsV1(preset.items).find(({ instance }) =>
                instance.definition.kind === 'builtin' && instance.definition.id === 'usage_parallel');
            if (!placement) throw new Error('How you work does not include the Usage timeline');
            await openApp(usage, '/settings/usage?layoutId=how-you-work');
            const timeline = `usage-area.widget.${placement.instance.id}`;
            await usage.getByTestId(`${timeline}.frame`).hover();
            await usage.getByTestId(`${timeline}.menuTrigger`).click();
            await usage.getByRole('menuitem', { name: /Edit inputs/ }).click();
            const style = `${timeline}.editInputs.field.style`;
            await usage.getByTestId(`${style}.control.trigger`).click();
            await usage.getByText('Machine timeline', { exact: true }).click();
            await usage.getByTestId(`${timeline}.editInputs.submit`).click();
            await expect(usage.getByTestId(`${timeline}.body.summary`)).toContainText('48 min');
        } finally {
            await context.close();
        }
    });
    await openApp(page);
    await expectHome(page);

    try {
        const customize = page.getByTestId('home-hub.customize');
        await customize.click();
        const editing = page.getByTestId('home-hub.customizing');
        await expect(editing).toBeVisible({ timeout: 60_000 });
        await expect(customize).toHaveCount(0);
        await editing.getByTestId('home-hub.customizing.add').click();
        const search = page.getByTestId('home-hub.add.search');
        await test.step('firstOpen.07.F5 | the empty saved-Check catalogue holds back Status', async () => {
            await search.fill('Status');
            await expect.poll(queries.value).toBeGreaterThan(0);
            await expect(page.getByTestId('home-hub.add.entry.plugin-builtin:deployment_status')).toHaveCount(0);
        });
        await test.step('firstOpen.07.F4 | Checks can be added without a selected Check', async () => {
            await search.fill('Check');
            await page.getByTestId('home-hub.add.entry.plugin-builtin:service_check').click();
            await expect(page.getByTestId(/^home-hub\.add\.setupPreview\.builtin:service_check\.empty$/)).toBeVisible();
            const add = page.getByTestId(/^home-hub\.add\..*\.submit$/).filter({ visible: true });
            await expect(add).toBeEnabled();
            await add.click();
            await expect(page.getByTestId('home-hub.add.entry.plugin-builtin:service_check.added')).toBeVisible();
        });
        await test.step('firstOpen.07.F5 | place both Machines sizes and Messages', async () => {
            await search.clear();
            for (const size of ['small', 'wide'] as const) {
                await addWidget(machines, () => page.getByTestId(`home-hub.add.detail.size.${size}`).click());
            }
            await addWidget('plugin-happier.channels/conversations-widget');
        });
    } finally {
        queries.stop();
    }
    await page.keyboard.press('Escape');
    await page.getByTestId('home-hub.customizing.done').click();
    await test.step('firstOpen.07.F4/F5 | a never-run Check reveals Status and Home renders an Environment row', async () => {
        const environmentId = await saveFirstOpenCheckAndEnvironment(page, baseUrl, token);
        await openApp(page);
        await expectHome(page);
        await page.getByTestId('home-hub.customize').click();
        await page.getByTestId('home-hub.customizing.add').click();
        const chooseInput = async (input: 'check' | 'environment') => {
            const field = `home-hub.add.detail.field.${input}`;
            await page.getByTestId(`${field}.control.trigger`).click();
            await page.getByTestId(`${field}.option.0`).click();
        };
        await addWidget('plugin-builtin:service_check', () => chooseInput('check'));
        await addWidget('plugin-happier.telemetry/app-vitals', async () => {
            await expect(submitWidget).toBeDisabled();
            await chooseInput('environment');
            await expect(submitWidget).toBeEnabled();
        });
        await addWidget('plugin-happier.telemetry/slowest-routes', () => chooseInput('environment'));
        await addWidget('plugin-builtin:deployment_status');
        await page.keyboard.press('Escape');
        await page.getByTestId('home-hub.customizing.done').click();

        const frame = page.getByTestId(/^home-hub\.section\..*\.frame$/)
            .filter({ has: page.getByText('Status', { exact: true }) });
        await frame.scrollIntoViewIfNeeded();
        const environmentRow = frame.getByTestId(new RegExp(`\\.environment\\.${environmentId}$`));
        await expect(environmentRow).toBeVisible();
        await expect(environmentRow).toContainText('Production');
        const appVitals = page.getByTestId(/^home-hub\.section\..*\.frame$/)
            .filter({ has: page.getByText('App vitals', { exact: true }) });
        await appVitals.scrollIntoViewIfNeeded();
        await expect(appVitals.getByTestId('telemetry.app-vitals.unavailable')).toBeVisible();
    });
    await test.step('firstOpen.07.F6 | the saved cards are reachable on the phone', async () => {
        const frames = page.getByTestId(/^home-hub\.section\..*\.frame$/);
        const savedIds = await frames.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')!));
        await page.setViewportSize({ width: 390, height: 844 });
        await page.reload({ waitUntil: 'commit' });
        await expectHome(page);
        for (const id of savedIds) await expect(page.getByTestId(id)).toBeVisible();
        await widget('local_services_app').scrollIntoViewIfNeeded();
        await expect(widget('local_services_app')).toBeInViewport();
        await page.getByTestId('home-hub.customize').click();
        await page.getByTestId('home-hub.customizing.add').click();
        await expect(page.getByTestId('home-hub.add.search')).toBeVisible();
    });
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
    { look: 'dd', viewport: { width: 1440, height: 900 }, colorScheme: 'dark' },
    { look: 'pl', viewport: { width: 390, height: 844 }, colorScheme: 'light' },
    { look: 'pd', viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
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
                        recipientProfile: 'box-bundle',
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

test('firstOpen.02.F6 | firstOpen.03.F12 | firstOpen.F12.inviteOutcomes remembers first open on the invitation route and preserves its invalid outcome', async ({ page }) => {
    await openApp(page, '/join/invalid');
    const invalid = page.getByTestId('team-join-invalid');
    await expect(invalid).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => readOpeningMarker(page)).toBeGreaterThan(0);
    await expect(page.getByTestId('home-hub')).toBeHidden();
    await invalid.getByTestId('unauth-shell-leave').click();
    await expect(page.getByTestId('welcome-decision-panel')).toBeVisible();
});

for (const [width, height] of [[1224, 600], [390, 640], [1440, 900], [390, 844]] as const) {
    test(`firstOpen.F15.notices keeps Login fixed through notice arrival, replacement and retry at ${width}×${height}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        let response: 'outage' | 'incompatible' | 'available' = 'outage';
        let releaseDiscovery = () => {};
        let discoveryPending = new Promise<void>(resolve => { releaseDiscovery = resolve; });
        const discovery = /^https?:\/\/[^/]+\/v1\/(features|auth\/entry)(\?.*)?$/;
        await page.route(discovery, async route => {
            await discoveryPending;
            if (response === 'outage') await route.abort('connectionrefused');
            else if (response === 'incompatible' && route.request().method() === 'GET') {
                await route.fulfill({ json: { features: null }, headers: { 'access-control-allow-origin': '*' } });
            } else await route.continue();
        });
        const features = countRequests(page, '/v1/features', 'GET');
        const entry = countRequests(page, '/v1/auth/entry', 'POST');
        try {
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await openApp(page);
            const welcome = page.getByTestId('welcome-decision-panel').and(page.locator(':not([aria-hidden="true"])'));
            const notice = welcome.getByTestId('welcome-auth-blocked');
            const login = welcome.getByTestId('welcome-scan-existing-home');
            await expect(login).toBeVisible({ timeout: 60_000 });
            // While the Home's ways in load, the welcome holds the primary door's place and offers no dead-end door.
            const pendingDoor = welcome.getByTestId('welcome-primary-door-pending');
            await expect(pendingDoor).toHaveCount(1);
            await expect(welcome.getByTestId('welcome-account-service-choose')).toHaveCount(0);
            releaseDiscovery();
            // An unreachable Home settles into its own ways (a truthful change of form); from here the notice changes alone.
            await expect(notice).toBeVisible({ timeout: 60_000 });
            const hideNotice = await page.addStyleTag({ content:
                '[data-testid="welcome-notice-slot"] { height: 0 !important; padding: 0 !important; margin: 0 !important; overflow: hidden; }',
            });
            const settledFrame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            await login.focus();
            await settledFrame();
            const door = await login.boundingBox();
            expect(door).not.toBeNull();

            // Isolate notice arrival from the different controls shown while discovery is still pending.
            await hideNotice.evaluate(element => element.remove());
            await settledFrame();
            await expect(login).toBeFocused();
            expect(await login.boundingBox()).toEqual(door);

            const before = { features: features.value(), entry: entry.value() };
            const firstNotice = await notice.innerText();
            const firstNoticeBox = await notice.boundingBox();
            expect(firstNoticeBox).not.toBeNull();
            const retry = welcome.getByTestId('welcome-auth-blocked-retry');
            response = 'incompatible';
            discoveryPending = new Promise<void>(resolve => { releaseDiscovery = resolve; });
            await retry.press('Enter');
            await login.focus();
            // Give the replacement the space a longer translation needs, regardless of the runner fonts.
            await page.addStyleTag({ content: `[data-testid="welcome-auth-blocked"] { min-height: ${(firstNoticeBox?.height ?? 0) + 48}px; }` });
            releaseDiscovery();
            await expect.poll(() => notice.innerText()).not.toBe(firstNotice);
            expect((await notice.boundingBox())?.height).toBeGreaterThan(firstNoticeBox?.height ?? 0);
            await expect(login).toBeFocused();
            expect(await login.boundingBox()).toEqual(door);
            expect(features.value() - before.features).toBe(1);
            expect(entry.value() - before.entry).toBe(1);

            response = 'available';
            await retry.press('Enter');
            await expect(welcome.getByTestId('welcome-primary-start')).toBeVisible();
            await expect(notice).toBeHidden();
            await expect(login).toBeVisible();
            expect(features.value() - before.features).toBe(2);
            expect(entry.value() - before.entry).toBe(2);
        } finally {
            releaseDiscovery();
            features.stop();
            entry.stop();
        }
    });
}

// Samples every painted frame of a Welcome step move: the departing heading (live or its paint copy) and the
// arriving step's heading. A string keeps the transpiler's helper names out of the page.
const welcomeMoveSampler = `((incomingTestId) => {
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
        const incoming = incomingTestId
            ? document.querySelector('[data-testid="' + incomingTestId + '"] [role="heading"]')
            : Array.from(document.querySelectorAll('[role="heading"]'))
                .find(element => !element.closest('[data-testid="welcome-decision-panel"]') && !element.closest('body > [inert]'));
        frames.push({ at, outgoing: Math.max(opacity(live), opacity(copy)), incoming: opacity(incoming ?? null) });
        state.frame = requestAnimationFrame(tick);
    };
    state.frame = requestAnimationFrame(tick);
    return state;
})`;

async function sampleWelcomeMove(page: Page, incomingTestId?: string) {
    const probe = await page.evaluateHandle(`${welcomeMoveSampler}(${JSON.stringify(incomingTestId ?? null)})`);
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

test('firstOpen.04.F1 and firstOpen.04.F2 keep a double-click on the Approve step and return focus on Back', async ({ page }) => {
    await openApp(page);
    await waitForWelcomeMethods(page);
    const login = page.getByTestId('welcome-scan-existing-home');
    await expect(login).toBeVisible({ timeout: 60_000 });
    const qrRequest = '**/v2/auth/account/request';
    let releaseRegistration = () => {};
    const registrationPending = new Promise<void>(resolve => { releaseRegistration = resolve; });
    const starts = countRequests(page, '/v2/auth/account/request', 'POST');
    await page.route(qrRequest, async route => {
        await registrationPending;
        await route.continue();
    });
    const captures = await page.evaluateHandle(() => {
        const count = { freezes: 0 };
        const observer = new MutationObserver(records => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    if (node instanceof HTMLElement && node.inert && node.getAttribute('aria-hidden') === 'true') {
                        count.freezes++;
                    }
                }
            }
        });
        observer.observe(document.body, { childList: true });
        return { count, observer };
    });
    const checkContinuity = await sampleWelcomeMove(page);
    try {
        await login.dblclick();
        const pendingQr = page.getByTestId('restore-requester-qr-pending');
        const qr = page.getByTestId('restore-requester-qr');
        await expect(pendingQr).toBeVisible();
        await expect(qr).toBeHidden();
        const destination = pendingQr.or(page.getByTestId('onboarding-wizard-bare-title'));
        await expect(page.locator(':focus').and(destination)).toHaveCount(1);
        await expect.poll(starts.value).toBe(1);
        releaseRegistration();
        await expect(qr).toBeFocused();
        expect(starts.value()).toBe(1);
        expect(await captures.evaluate(probe => probe.count.freezes)).toBe(1);
        await checkContinuity();
        // Settled: no retained paint copy.
        await expect(page.locator('body > [inert][aria-hidden="true"]')).toHaveCount(0);

        await page.getByTestId('unauth-shell-back-chevron').click();
        await expect(login).toBeFocused();
        await expect(qr).toBeHidden();
        await expect(page.getByTestId('step-motion-glyphs')).toHaveCount(0);
        await expect(page.locator('body > [inert][aria-hidden="true"]')).toHaveCount(0);
    } finally {
        await captures.evaluate(probe => probe.observer.disconnect());
        await captures.dispose();
        releaseRegistration();
        starts.stop();
        await page.unroute(qrRequest);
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
            const checkContinuity = await sampleWelcomeMove(page);
            await login.press('Enter');
            await expect(welcomeSignInDestination(page)).toBeVisible();
            await checkContinuity();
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
