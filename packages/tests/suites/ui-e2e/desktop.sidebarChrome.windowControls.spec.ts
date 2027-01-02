import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import {
  gotoCommittedWithRetries,
  gotoDomContentLoadedWithPathFallback,
  normalizeLoopbackBaseUrl,
} from '../../src/testkit/uiE2e/pageNavigation';
import {
  installFakeTauriDesktopBridge,
  readFakeTauriDesktopState,
} from '../../src/testkit/uiE2e/fakeTauriDesktop';
import { mutateUiE2eLocalSettings } from '../../src/testkit/uiE2e/localSettingsStorage';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const storageScope = `e2e-desktop-sidebar-chrome-${run.runId}`;

async function createAccountWithoutDaemon(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
}>): Promise<void> {
  await gotoDomContentLoadedWithPathFallback(params.page, `${params.uiBaseUrl}/`, '/', 180_000);
  await waitForInitialAppUi({ page: params.page, timeoutMs: 180_000 });
  const continueToAuth = params.page.getByTestId('setup.continueToAuth');
  if ((await continueToAuth.count()) > 0) {
    await expect(continueToAuth).toBeEnabled({ timeout: 120_000 });
    await continueToAuth.click();
  }
  await ensureAccountReadyForConnect({ page: params.page, timeoutMs: 120_000 });
  await expect.poll(async () => (
    await params.page.getByTestId('sidebar-view').count()
    + await params.page.getByTestId('sidebar-expand-button').count()
    + await params.page.getByTestId('session-getting-started-kind-connect_machine').count()
  ), { timeout: 120_000 }).toBeGreaterThan(0);
}

async function launchDesktopShell(page: Page, params: Readonly<{
  uiBaseUrl: string;
  updateVersion?: string;
}>): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installFakeTauriDesktopBridge(page, {
    state: {
      platform: 'windows',
      strategy: 'custom-controls',
      updateAvailable: params.updateVersion ? { version: params.updateVersion } : null,
    },
  });
  await createAccountWithoutDaemon({ page, uiBaseUrl: params.uiBaseUrl });
}

async function titleStripDragPoint(page: Page): Promise<{ x: number; y: number }> {
  const strip = await page.getByTestId('app-shell-title-strip').boundingBox();
  if (!strip) throw new Error('missing App title strip bounds');
  return { x: strip.x + strip.width / 2, y: strip.y + strip.height / 2 };
}

test.describe('ui e2e: desktop sidebar chrome window controls', () => {
  test.describe.configure({ mode: 'serial' });
  // The fake Windows bridge and the webview must present the same platform.
  test.use({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' });

  const suiteDir = run.testDir('desktop-sidebar-chrome-suite');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
      HAPPIER_E2E_UI_WEB_MODE: 'metro',
      HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
    };

    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(suiteDir, { recursive: true });

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...uiWebEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('renders desktop controls in the title strip and update status in navigation', async ({ page }) => {
    test.setTimeout(420_000);
    if (!uiBaseUrl) throw new Error('missing ui base url');

    await launchDesktopShell(page, { uiBaseUrl, updateVersion: '9.9.9' });

    const titleStrip = page.getByTestId('app-shell-title-strip');
    await expect(titleStrip).toBeVisible({ timeout: 60_000 });
    const trailing = titleStrip.getByTestId('app-shell-title-strip-trailing');
    await expect(trailing.getByTestId('desktop-window-controls-host')).toHaveCount(1);
    await expect(page.getByTestId('desktop-window-controls-host')).toHaveCount(1);
    await expect(page.getByTestId('desktop-window-controls-minimize')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('desktop-window-controls-toggle-maximize')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('desktop-window-controls-close')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('app-rail-updates')).toBeVisible({ timeout: 60_000 });

    for (const id of ['app-shell-back', 'app-shell-forward', 'app-shell-column-toggle']) {
      await expect(titleStrip.getByTestId(id)).toBeVisible({ timeout: 60_000 });
    }
    await expect(page.getByTestId('app-sidebar-nav:inbox')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible({ timeout: 60_000 });

    const point = await titleStripDragPoint(page);
    await page.mouse.click(point.x, point.y);
    await expect.poll(async () => readFakeTauriDesktopState(page), { timeout: 60_000 }).toMatchObject({
      controls: { dragCount: 1 },
    });

    await page.mouse.dblclick(point.x, point.y);
    await expect.poll(async () => readFakeTauriDesktopState(page), { timeout: 60_000 }).toMatchObject({
      controls: {
        toggleMaximizeCount: 1,
      },
      isMaximized: true,
    });

    await page.getByTestId('desktop-window-controls-minimize').click();
    await page.getByTestId('desktop-window-controls-toggle-maximize').click();
    await page.getByTestId('desktop-window-controls-close').click();

    await expect.poll(async () => readFakeTauriDesktopState(page), { timeout: 60_000 }).toMatchObject({
      controls: {
        closeCount: 1,
        minimizeCount: 1,
        toggleMaximizeCount: 2,
      },
      isMaximized: false,
    });
  });

  test('does not render Tauri desktop controls in plain web mode', async ({ page }) => {
    test.setTimeout(300_000);
    if (!uiBaseUrl) throw new Error('missing ui base url');

    await page.setViewportSize({ width: 1440, height: 900 });
    await createAccountWithoutDaemon({ page, uiBaseUrl });

    await expect(page.getByTestId('desktop-window-controls-host')).toHaveCount(0);
    await expect(page.getByTestId('desktop-window-controls-minimize')).toHaveCount(0);
    const titleStrip = page.getByTestId('app-shell-title-strip');
    await expect(titleStrip).toBeVisible();
    await expect(titleStrip).not.toHaveAttribute('data-desktop-window-drag-region', 'true');
  });

  test('admits synthetic pet tray activity through the desktop bridge without global chrome', async ({ page }) => {
    test.setTimeout(300_000);
    if (!uiBaseUrl) throw new Error('missing ui base url');
    const syntheticSessionId = 'pets-overlay-tray-synthetic-session';
    const syntheticHomeId = 'pets-overlay-tray-synthetic-home';
    const address = { serverId: syntheticHomeId, sessionId: syntheticSessionId };

    await page.setViewportSize({ width: 800, height: 600 });
    await installFakeTauriDesktopBridge(page, {
      state: {
        currentWindowLabel: 'pet_overlay',
        desktopPetOverlayState: {
          activity: {
            state: 'needsYou',
            address,
            sessionId: syntheticSessionId,
            trayItems: [{
              id: `needsYou:${syntheticSessionId}:e2e`,
              dismissKey: `needsYou:${syntheticSessionId}:e2e`,
              address,
              sessionId: syntheticSessionId,
              activity: 'needsYou',
              title: 'Synthetic pet overlay session',
              subtitle: null,
              contextLine: null,
              accessibilityContext: null,
              actions: { open: true, dismiss: true, quickReply: true },
            }],
          },
        },
        platform: 'windows',
        strategy: 'custom-controls',
        updateAvailable: { version: '9.9.9' },
      },
    });
    const overlayUrl = `${uiBaseUrl}/desktop/pet-overlay?happier_hmr=0&desktopPetOverlayWindow=1`;
    await gotoCommittedWithRetries(page, overlayUrl, 180_000);
    await expect(page.getByTestId('desktop-pet-overlay-root')).toHaveCount(1, { timeout: 120_000 });
    await mutateUiE2eLocalSettings({ page, settingsPatch: { petsEnabledOverride: 'enabled' } });
    await gotoCommittedWithRetries(page, overlayUrl, 180_000);

    await expect(page.getByTestId('desktop-pet-overlay-root')).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId('desktop-window-controls-host')).toHaveCount(0);
    await expect(page.getByTestId('desktop-sidebar-chrome')).toHaveCount(0);
    await expect(page.getByTestId('root-shell-app-update-status-tag')).toHaveCount(0);
    await expect(page.getByTestId('app-update-status-tag')).toHaveCount(0);

    await expect.poll(async () => (
      await readFakeTauriDesktopState(page)
    ).invokeLog.some((entry) => entry.command === 'desktop_pet_overlay_read_window_state'), {
      timeout: 120_000,
    }).toBe(true);

    const trayItem = page.getByTestId(`desktop-pet-overlay-tray-item-${syntheticSessionId}`);
    await expect(trayItem).toHaveCount(1, { timeout: 120_000 });
    await expect(trayItem).toHaveAttribute('data-pet-no-drag', 'true');
    await trayItem.click();

    const mainWindowRequests = async () => (await readFakeTauriDesktopState(page)).invokeLog
      .filter((entry) => entry.command === 'desktop_pet_overlay_show_main_window');
    await expect.poll(mainWindowRequests, { timeout: 120_000 }).toMatchObject([{
      args: { payload: { reason: 'tray-action', targetServerId: syntheticHomeId, targetSessionId: syntheticSessionId } },
    }]);

    await trayItem.hover();
    await page.getByTestId(`desktop-pet-overlay-tray-reply-action-${syntheticSessionId}`).click();
    await expect(page.getByTestId(`desktop-pet-overlay-tray-reply-input-${syntheticSessionId}`)).toBeVisible();
    expect(await mainWindowRequests()).toHaveLength(1);
  });
});
