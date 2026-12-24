import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { selectFirstAvailableMachineForNewSession } from '../../src/testkit/uiE2e/createSessionFromNewSessionComposer';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const ACP_STUB_PROVIDER_PATH = resolve(repoRootDir(), 'packages/tests/fixtures/acp-stub-provider/acp-stub-provider.mjs');

async function createConfiguredAcpBackend(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  backendId: string;
}>): Promise<void> {
  await gotoDomContentLoadedWithRetries(params.page, `${params.uiBaseUrl}/settings/acp`);
  await expect(params.page.getByTestId('settings.acpCatalog.addBackend')).toHaveCount(1, { timeout: 60_000 });
  await params.page.getByTestId('settings.acpCatalog.addBackend').click();

  await expect(params.page.getByTestId('settings.acpCatalog.backendEditor.id')).toHaveCount(1, { timeout: 60_000 });
  await params.page.getByTestId('settings.acpCatalog.backendEditor.id').fill(params.backendId);
  await params.page.getByTestId('settings.acpCatalog.backendEditor.name').fill(params.backendId);
  await params.page.getByTestId('settings.acpCatalog.backendEditor.title').fill('UI ACP Stub Backend');
  await params.page.getByTestId('settings.acpCatalog.backendEditor.command').fill('node');
  await params.page.getByTestId('settings.acpCatalog.backendEditor.args').fill(ACP_STUB_PROVIDER_PATH);
  const resumeSupportId = 'settings.acpCatalog.backendEditor.supportsLoadSession';
  await expect(params.page.getByTestId(resumeSupportId)).not.toBeChecked();
  await params.page.getByTestId(resumeSupportId).click();
  await expect(params.page.getByTestId(resumeSupportId)).toBeChecked();
  const steerSupportId = 'settings.acpCatalog.backendEditor.supportsInFlightSteer';
  await expect(params.page.getByTestId(steerSupportId)).not.toBeChecked();
  await params.page.getByTestId(steerSupportId).click();
  await expect(params.page.getByTestId(steerSupportId)).toBeChecked();
  const saveButton = params.page.getByTestId('settings.acpCatalog.backendEditor.save');
  await expect(saveButton).toBeEnabled();
  await saveButton.click();

  await expect(params.page.getByTestId(`settings.acpCatalog.backend.${params.backendId}`)).toHaveCount(1, { timeout: 60_000 });
  await params.page.getByTestId(`settings.acpCatalog.backend.${params.backendId}`).click();
  await expect(params.page.getByTestId(resumeSupportId)).toBeChecked();
  await expect(params.page.getByTestId(steerSupportId)).toBeChecked();
  await params.page.getByTestId(resumeSupportId).click();
  await expect(params.page.getByTestId(resumeSupportId)).not.toBeChecked();
  await params.page.getByTestId(steerSupportId).click();
  await expect(params.page.getByTestId(steerSupportId)).not.toBeChecked();
  await params.page.getByTestId('settings.acpCatalog.backendEditor.save').click();
  await params.page.getByTestId(`settings.acpCatalog.backend.${params.backendId}`).click();
  await expect(params.page.getByTestId(resumeSupportId)).not.toBeChecked();
  await expect(params.page.getByTestId(steerSupportId)).not.toBeChecked();
  await params.page.getByTestId(resumeSupportId).click();
  await params.page.getByTestId(steerSupportId).click();
  await params.page.getByTestId('settings.acpCatalog.backendEditor.save').click();
}

async function selectMachineForNewSession(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  backendTargetKey?: string;
}>): Promise<void> {
  const backendTargetKeyQuery = typeof params.backendTargetKey === 'string' && params.backendTargetKey.trim().length > 0
    ? `?backendTargetKey=${encodeURIComponent(params.backendTargetKey.trim())}`
    : '';

  await gotoDomContentLoadedWithRetries(params.page, `${params.uiBaseUrl}/new${backendTargetKeyQuery}`);
  await expect(params.page.getByTestId('new-session-composer-input')).toHaveCount(1, { timeout: 120_000 });
  await selectFirstAvailableMachineForNewSession({ page: params.page, uiBaseUrl: params.uiBaseUrl });

  await params.page.waitForURL((url: URL) => url.pathname.endsWith('/new'), { timeout: 60_000 });
  await expect(params.page.getByTestId('new-session-composer-input')).toHaveCount(1, { timeout: 60_000 });
}
test.describe('ui e2e: ACP catalog settings', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('settings-acp-catalog-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let daemon: StartedDaemon | null = null;
  let uiBaseUrl: string | null = null;

  test.beforeAll(async () => {
    test.setTimeout(900_000);
    await mkdir(cliHomeDir, { recursive: true });

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-acp-catalog-${run.runId}`,
        HAPPIER_E2E_UI_WEB_MODE: 'export',
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterEach(async () => {
    await daemon?.stop().catch(() => {});
    daemon = null;
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await daemon?.stop().catch(() => {});
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('renders the ACP catalog settings screen after auth and daemon startup', async ({ page }) => {
    test.setTimeout(180_000);
    if (!server || !uiBaseUrl) throw new Error('missing fixtures');

    const testDir = resolve(join(suiteDir, 't1-acp-catalog'));
    await mkdir(testDir, { recursive: true });
    daemon = await authenticateAndStartDaemon({
      page,
      testDir,
      cliHomeDir,
      serverUrl: server.baseUrl,
      uiBaseUrl,
    });

    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/acp`);
    await expect(page.getByTestId('settings.acpCatalog.builtIn.kiro')).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId('settings.acpCatalog.builtIn.grok')).toHaveCount(0);
    await expect(page.getByTestId('settings.acpCatalog.addBackend')).toHaveCount(1, { timeout: 60_000 });
  });

  test('creates and launches a configured ACP backend from the new-session flow', async ({ page }) => {
    test.setTimeout(360_000);
    if (!server || !uiBaseUrl) throw new Error('missing fixtures');

    const testDir = resolve(join(suiteDir, 't2-acp-catalog-new-session'));
    await mkdir(testDir, { recursive: true });

    daemon = await authenticateAndStartDaemon({
      page,
      testDir,
      cliHomeDir,
      serverUrl: server.baseUrl,
      uiBaseUrl,
    });

    const backendId = 'ui-acp-stub-backend';
    const sentinel = `ui-e2e-${run.runId}`;

    await createConfiguredAcpBackend({
      page,
      uiBaseUrl,
      backendId,
    });

    await selectMachineForNewSession({
      page,
      uiBaseUrl,
      backendTargetKey: `acpBackend:${backendId}`,
    });
    await expect(page).toHaveURL(new RegExp(`backendTargetKey=acpBackend%3A${backendId}`));

    await expect(page.getByTestId('new-session-composer-input')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('new-session-composer-input').fill(`ACP_STUB_USAGE_UPDATE=${sentinel}`);
    const newSessionSend = page.getByTestId('new-session-composer-send');
    await expect(newSessionSend).toBeEnabled();
    await newSessionSend.click();

    const transcript = page.getByTestId('transcript-chat-list');
    const composer = page.locator('textarea[data-testid="session-composer-input"]:visible');
    const send = page.getByTestId('session-composer-send');
    await expect(composer).toHaveCount(1, { timeout: 180_000 });
    await expect(transcript.getByText(`ACP_STUB_USAGE_UPDATE_DONE ${sentinel}`)).toHaveCount(1, { timeout: 120_000 });

    const steer = `${sentinel}-steer`;
    await composer.fill(`ACP_STUB_PRIMARY=${sentinel}`);
    await expect(send).toBeEnabled();
    await send.click();
    await expect(transcript.getByText(`ACP_STUB_RUNNING primary=${sentinel}`)).toBeVisible({ timeout: 60_000 });

    // A new account defaults to adding a busy send to the current turn.
    // The stub can emit DONE only if it receives the steer while the primary prompt is open.
    await composer.fill(`ACP_STUB_STEER=${steer}`);
    await expect(send).toBeEnabled();
    await send.click();
    await expect(transcript.getByText(`ACP_STUB_DONE primary=${sentinel} steer=${steer}`)).toBeVisible({ timeout: 60_000 });
  });
});
