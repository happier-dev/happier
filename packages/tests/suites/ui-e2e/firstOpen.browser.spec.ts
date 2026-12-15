import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { randomUUID } from 'node:crypto';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { createSessionWithCiphertexts } from '../../src/testkit/sessions';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { sessionListOccurrenceId } from '../../src/testkit/uiE2e/sessionListRowTestId';
import { setUiFeatureToggle } from '../../src/testkit/uiE2e/setUiFeatureToggle';
import { writeUsageEvent } from '../../src/testkit/usageAnalytics';
import { expect, test, type Page, type Request } from '@playwright/test';
import { parseTerminalConnectLinkV4Parameters } from '@happier-dev/protocol/auth/terminalConnectLinkV4';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ensureQaUiUrlHasHmrDisabled, resolveQaUiUrl } from '../../../../scripts/qa/resolveQaUiUrl.mjs';
import { resolveTestDbProvider, startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { startCliAuthLoginForTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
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
    launchOptions: { args: ['--enable-unsafe-swiftshader'] },
});
test.describe.configure({ timeout: 120_000 });

let server: StartedServer | undefined;
let ui: StartedUiWeb | undefined;
let uiBaseUrl: string;
const liveStack = Boolean(process.env.HAPPIER_QA_STACK_RUNTIME_JSON_PATH);

test.beforeAll(async () => {
    if (liveStack) {
        uiBaseUrl = ensureQaUiUrlHasHmrDisabled(resolveQaUiUrl());
        const serverUrl = new URL(uiBaseUrl).searchParams.get('server');
        if (!serverUrl) throw new Error('First-open QA requires a running Expo web and Home server');
        const response = await fetch(new URL('/v1/features', serverUrl));
        const features = await response.json();
        const advertised = features.capabilities?.server;
        if (advertised?.canonicalServerUrl) {
            const url = new URL(uiBaseUrl);
            url.searchParams.set('server', advertised.canonicalServerUrl);
            uiBaseUrl = url.href;
        }
        console.log('First-open Home', response.status, advertised?.webappUrl);
        return;
    }
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiEnv));
    server = await startServerLight({
        testDir,
        dbProvider: resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }),
        extraEnv: {
            AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_PAIRING__DESKTOP_QR_MOBILE_SCAN_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
        },
    });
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
    const url = new URL(path, uiBaseUrl);
    if (liveStack) {
        for (const [key, value] of new URL(uiBaseUrl).searchParams) {
            if (!url.searchParams.has(key)) url.searchParams.set(key, value);
        }
        page.on('response', response => {
            if (new URL(response.url()).pathname.endsWith('/index.ts.bundle')) {
                console.log('First-open bundle', response.status(), response.url());
            }
        });
    }
    await gotoCommittedWithRetries(page, url.href);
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

async function revealRecoveryKey(page: Page): Promise<string> {
    await openApp(page, '/settings/account');
    const reveal = page.getByTestId('settings-account-recovery-key-reveal');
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

function readOpeningMarker(page: Page) {
    return page.evaluate(() => {
        const key = 'mmkv.default\\ui-state:onboarding-history-v1:openingSeenAt';
        return Number(localStorage.getItem(key));
    });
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

test('firstOpen.02.F5 opens a usable welcome in the Still form with system reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const sceneMounted = await observeOpeningScene(page);

    await openApp(page);
    await expect(page.getByTestId('welcome-primary-start')).toBeEnabled({ timeout: 60_000 });
    await expect.poll(() => readOpeningMarker(page)).toBeGreaterThan(0);
    await page.getByTestId('welcome-scan-existing-home').click();
    await expect(page.getByTestId('restore-requester-qr').or(page.getByTestId('restore-sign-in-ways')).first()).toBeVisible();
    expect(await sceneMounted()).toBe(false);
});

test('firstOpen.02.F4 skips a playing opening with Escape and lands focus in welcome', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page);
    const welcome = page.getByTestId('welcome-decision-panel');
    await expect(welcome).toBeAttached({ timeout: 60_000 });

    const scene = page.getByTestId('first-open.scene');
    await expect(scene.locator('[data-glyph-first-draw-ms]')).toBeAttached();
    await expect.poll(() => readOpeningMarker(page)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(scene).not.toBeAttached();
    await expect(welcome.getByTestId('welcome-primary-start')).toBeVisible();
    await expect(welcome.getByRole('heading').first()).toBeFocused();
    await expect.poll(() => page.evaluate(() => performance.getEntriesByName('first_open:destination-handoff').length)).toBe(1);
});

for (const phase of ['covered', 'revealed'] as const) {
    test(`firstOpen.04.F6 handles a trusted ${phase} Welcome press on first boot`, async ({ page }) => {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.bringToFront();
        await page.addInitScript(() => {
            const openingPressProbe = {
                readControlOpacity(control: Element) {
                    const welcome = control.closest('[data-testid="welcome-decision-panel"]');
                    for (let node: Element | null = control; node && node !== welcome; node = node.parentElement) {
                        if (node.getAnimations().some(animation => animation.effect instanceof KeyframeEffect
                            && animation.effect.getKeyframes().some(frame => 'opacity' in frame))) {
                            return Number(getComputedStyle(node).opacity);
                        }
                    }
                    return null;
                },
            };
            Object.assign(window, { openingPressProbe });
            document.addEventListener('pointerdown', event => {
                const target = event.target instanceof Element
                    ? event.target.closest('[data-testid="welcome-scan-existing-home"]')
                    : null;
                if (!target) return;
                document.documentElement.dataset.openingPress = JSON.stringify({
                    trusted: event.isTrusted,
                    scene: document.querySelector('[data-testid="first-open.scene"]') !== null,
                    opacity: openingPressProbe.readControlOpacity(target),
                });
            }, true);
        });
        await openApp(page);
        const login = page.getByTestId('welcome-scan-existing-home');
        const scene = page.getByTestId('first-open.scene');
        const restore = page.getByTestId('restore-requester-qr').or(page.getByTestId('restore-sign-in-ways')).first();
        const target = await page.waitForFunction(phase => {
            const login = document.querySelector('[data-testid="welcome-scan-existing-home"]');
            const opening = document.querySelector('[data-testid="first-open.scene"]');
            if (!(login instanceof HTMLElement) || !opening) return false;
            const opacity = (window as Window & { openingPressProbe: { readControlOpacity: (control: Element) => number | null } })
                .openingPressProbe.readControlOpacity(login);
            if (opacity === null || (phase === 'covered' ? opacity !== 0 : opacity < 0.05)) return false;
            const { x, y, width, height } = login.getBoundingClientRect();
            const center = { x: x + width / 2, y: y + height / 2 };
            return login.contains(document.elementFromPoint(center.x, center.y)) && center;
        }, phase, { timeout: 60_000 });
        const { x, y } = await target.jsonValue();
        await page.mouse.click(x, y);
        const press = await page.evaluate(() => JSON.parse(document.documentElement.dataset.openingPress ?? 'null'));
        expect(press).toMatchObject({ trusted: true, scene: true });
        if (phase === 'covered') {
            expect(press.opacity).toBe(0);
            await expect(scene).not.toBeAttached();
            await expect(restore).toBeHidden();
            await expect(login).toBeVisible();
            await expect(page.getByTestId('welcome-decision-panel').getByRole('heading').first()).toBeFocused();
            await login.click();
        } else {
            expect(press.opacity).toBeGreaterThan(0);
        }
        await expect(restore).toBeVisible();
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
                await more.tap();
                await phonePage.getByTestId('compact-app-destination:sessionsLibrary').tap();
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
                await back.tap();
                await expect(phonePage).toHaveURL(url => url.pathname === '/');

                await more.tap();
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

test('firstOpen.F13.terminal reads the CLI request at Accept and stops URL-only legacy links before transport', async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openApp(page);
    await page.getByTestId('welcome-primary-start').click();
    await expectHome(page);
    const serverUrl = server?.baseUrl ?? new URL(uiBaseUrl).searchParams.get('server');
    if (!serverUrl) throw new Error('The terminal replay needs the selected Home');
    const cli = await startCliAuthLoginForTerminalConnect({
        testDir: testInfo.outputPath('terminal'),
        cliHomeDir: testInfo.outputPath(join('terminal', 'cli-home')),
        serverUrl, webappUrl: uiBaseUrl,
        waitForConnectUrlReady: false,
        env: { ...process.env, CI: '1', HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_VARIANT: 'dev' },
    });
    const reads = countRequests(page, '/v1/auth/request/status', 'GET');
    const approvals = countRequests(page, '/v1/auth/response', 'POST');
    const observe = () => ({ reads: reads.value(), approvals: approvals.value() });
    const openLink = async (href: string) => {
        // Navigation diagnostics must not reveal the CLI's pairing proof.
        await page.goto(href, { waitUntil: 'commit' }).catch(() => { throw new Error('Could not open the terminal link'); });
    };
    try {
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
        }
        params.delete('serverIdentityId');
        params.delete('supportsTokenOnly');
        legacy.hash = params.toString();
        await openLink(legacy.href);
        await expect(page.getByTestId('terminal-connect-next')).toBeVisible();
        await expect(page.getByText('Update required', { exact: true })).toBeVisible();
        expect(observe()).toEqual({ reads: 0, approvals: 0 });

        await openLink(cli.connectUrl);
        const approve = page.getByTestId('terminal-connect-approve');
        await expect(approve).toBeEnabled();
        expect(observe()).toEqual({ reads: 0, approvals: 0 });
        const status = page.waitForResponse(response => response.request().method() === 'GET'
            && new URL(response.url()).pathname === '/v1/auth/request/status');
        await approve.click();
        expect(await (await status).json()).toMatchObject({ status: 'pending', supportsV2: true });
        await expect(page.getByTestId('terminal-connect-continue')).toBeVisible();
        expect(observe()).toEqual({ reads: 1, approvals: 1 });
        await cli.waitForSuccess();
        await page.getByTestId('terminal-connect-continue').click();
        await expect.poll(() => new URL(page.url()).pathname).toBe('/');
        expect(observe()).toEqual({ reads: 1, approvals: 1 });
    } finally {
        reads.stop();
        approvals.stop();
        await cli.stop();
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

test('firstOpen.F2.approve | firstOpen.03.F2 confirms the new device before approving it and lands it on the same Account', async ({ page, browser }) => {
    await openApp(page);
    await page.getByTestId('welcome-primary-start').click();
    await expectHome(page);

    const requesterContext = await browser.newContext();
    let stage = 'showing the requester QR';
    try {
        const requester = await requesterContext.newPage();
        await openApp(requester);
        await requester.bringToFront();
        await waitForWelcomeMethods(requester);
        await requester.getByTestId('welcome-scan-existing-home').click();
        const qr = requester.getByTestId('restore-requester-qr');
        await expect(qr).toBeVisible();

        stage = 'disclosing the requester link';
        await requester.getByTestId('restore-requester-link-details').click();
        const link = (await requester.getByTestId('restore-requester-link-value').inputValue()).trim();
        if (!link) throw new Error('Pairing link is empty');

        const rendezvous = countRequests(page, '/v1/auth/pairing/start', 'POST');
        const approval = countRequests(page, '/v1/auth/account/response', 'POST');
        try {
            stage = 'landing on the signed-in device confirmation';
            await openApp(page, '/restore?view=link');
            await page.bringToFront();
            await page.getByTestId('restore-pairing-link-input').fill(link);
            const confirm = page.getByText(/^Add .+ to your Account on .+\?$/);
            const approve = page.getByTestId('restore-enrollment-approve');
            await expect(confirm).toBeVisible();
            await expect(approve).toBeEnabled();
            stage = 'checking that confirmation preceded the writes';
            expect(rendezvous.value()).toBe(0);
            expect(approval.value()).toBe(0);

            stage = 'returning the approver to Home with one Added notice';
            await approve.click();
            await expectHome(page);
            await expect(page.getByTestId('current-session-presentation-notice')
                .filter({ hasText: 'The new device was added to this Home.' })).toHaveCount(1);

            stage = 'showing Approved';
            await requester.bringToFront();
            await expect(requester.getByTestId('restore-requester-approved')).toHaveText('Approved', { timeout: 45_000 });
            stage = 'checking the approver write counts';
            expect(rendezvous.value()).toBe(1);
            expect(approval.value()).toBe(1);
            stage = 'reaching Home after approval';
            await expectHome(requester);
        } finally {
            rendezvous.stop();
            approval.stop();
        }
        stage = 'checking both devices opened the same Account';
        await Promise.all([openApp(page, '/settings/account'), openApp(requester, '/settings/account')]);
        const [original, paired] = await Promise.all([
            page.getByTestId('settings-account-id').innerText(),
            requester.getByTestId('settings-account-id').innerText(),
        ]);
        if (!original || paired !== original) throw new Error('Pairing opened a different Account');
    } catch {
        // Never attach the QR bearer or the Playwright call log for credential-bearing input.
        throw new Error(`Pairing stopped while ${stage}`);
    } finally {
        await requesterContext.close();
    }
});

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
    await expect(page.getByTestId('team-join-invalid')).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => readOpeningMarker(page)).toBeGreaterThan(0);
    await expect(page.getByTestId('home-hub')).toBeHidden();
    await page.getByTestId('unauth-shell-back-chevron').click();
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
        expect(frames.some(frame => frame.outgoing > 0)).toBe(true);
        expect(frames.some(frame => frame.incoming > 0)).toBe(true);
        // One continuous move: no painted frame shows neither step.
        expect(frames.filter(frame => frame.outgoing === 0 && frame.incoming === 0)).toEqual([]);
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

test('firstOpen.04.F7 keeps Back usable and returns focus under the system reduced-motion preference', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openApp(page);
    await waitForWelcomeMethods(page);
    const login = page.getByTestId('welcome-scan-existing-home');
    const checkContinuity = await sampleWelcomeMove(page);
    await login.press('Enter');
    const qr = page.getByTestId('restore-requester-qr');
    await expect(qr.or(page.getByTestId('restore-sign-in-ways')).first()).toBeVisible();
    await checkContinuity();
    await page.getByTestId('unauth-shell-back-chevron').click();
    await expect(login).toBeVisible();

    await expect(login).toBeFocused();
});
