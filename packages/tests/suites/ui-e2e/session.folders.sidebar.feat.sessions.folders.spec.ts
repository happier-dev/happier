import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { seedDismissedPendingSetupIntent } from '../../src/testkit/uiE2e/pendingSetupIntent';
import { setUiFeatureToggle } from '../../src/testkit/uiE2e/setUiFeatureToggle';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { openSessionListRowMenu } from '../../src/testkit/uiE2e/sessionListRowMenu';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';
import { createTestAuthMtls } from '../../src/testkit/auth';
import { startForwardedHeaderProxy } from '../../src/testkit/uiE2e/forwardedHeaderProxy';
import {
  createPlainSession,
  expectFolderAssignment,
  setSessionFolderAssignment,
  resolveCanonicalServerIdForUi,
} from '../../src/testkit/uiE2e/sessionFoldersDrag';

import { sessionListOccurrenceId, sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';
import { buildSessionOrganizationImportRequestFromFolderSettings, importSessionOrganization } from '../../src/testkit/uiE2e/sessionOrganization';

let rowServerId: string;
const rowTestId = (sessionId: string) => sessionListRowTestId(rowServerId, sessionId);

const run = createRunDirs({ runLabel: 'ui-e2e-session-folders-sidebar' });

const FOLDER_ID = 'lane_j_folder';
const FOLDER_NAME = 'Lane J folder';
const SEEDED_MACHINE_ID = 'seeded-session-folders-machine';
const STORAGE_SCOPE = `e2e-${run.runId}`;
const IDENTITY_HEADERS = {
  email: `session-folders-${run.runId}@example.com`,
  issuer: 'happier-ui-e2e-session-folders',
  fingerprint: `session-folders-${run.runId}`,
} as const;

test.describe('ui e2e: session folders sidebar', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-folders-sidebar-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let proxyStop: (() => Promise<void>) | null = null;
  let token: string | null = null;
  let uiServerUrl: string | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    await mkdir(cliHomeDir, { recursive: true });
    await writeFile(resolve(join(cliHomeDir, 'AGENTS.md')), '# UI e2e fixture\n', 'utf8');

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0',
        HAPPIER_FEATURE_SESSIONS_FOLDERS__ENABLED: '1',

        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',

        HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '1',
        HAPPIER_FEATURE_AUTH_MTLS__MODE: 'forwarded',
        HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: '1',
        HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
        HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: 'san_email',
        HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: 'example.com',
        HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: IDENTITY_HEADERS.issuer,
        HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: 'x-happier-client-cert-email',
        HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: 'x-happier-client-cert-issuer',
        HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: 'x-happier-client-cert-sha256',

        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '1',
        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: 'mtls',
      },
    });

    const proxy = await startForwardedHeaderProxy({
      targetBaseUrl: server.baseUrl,
      identityHeaders: {
        'x-happier-client-cert-email': IDENTITY_HEADERS.email,
        'x-happier-client-cert-issuer': IDENTITY_HEADERS.issuer,
        'x-happier-client-cert-sha256': IDENTITY_HEADERS.fingerprint,
      },
    });
    proxyStop = proxy.stop;
    uiServerUrl = proxy.baseUrl;

    const auth = await createTestAuthMtls(server.baseUrl, {
      email: IDENTITY_HEADERS.email,
      issuer: IDENTITY_HEADERS.issuer,
      fingerprint: IDENTITY_HEADERS.fingerprint,
    });
    token = auth.token;

    rowServerId = await resolveCanonicalServerIdForUi(proxy.baseUrl);

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: proxy.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: STORAGE_SCOPE,
        HAPPIER_E2E_UI_WEB_MODE: 'export',
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await proxyStop?.().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('carries the same Folder disclosure from My work to Sessions after a Move to', async ({ page }) => {
    test.setTimeout(720_000);
    if (!server || !uiBaseUrl || !token || !uiServerUrl) throw new Error('missing server/ui fixtures');

    const diagnostics = collectBrowserDiagnostics({ page });
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await seedDismissedPendingSetupIntent(page, STORAGE_SCOPE);
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 300_000);
      await waitForInitialAppUi({ page, timeoutMs: 180_000 });

      const rootPath = repoRootDir();
      const serverId = await resolveCanonicalServerIdForUi(uiServerUrl);
      const firstSessionId = await createPlainSession({
        baseUrl: server.baseUrl,
        token,
        title: `folder move target ${run.runId}`,
        rootPath,
        machineId: SEEDED_MACHINE_ID,
        tagPrefix: 'session-folders',
      });

      await importSessionOrganization({
        baseUrl: server.baseUrl,
        token,
        request: buildSessionOrganizationImportRequestFromFolderSettings({
          serverId,
          sessionFoldersV1: {
            v: 1,
            folders: [{
              id: FOLDER_ID,
              workspace: { t: 'workspaceScope', serverId, machineId: SEEDED_MACHINE_ID, rootPath },
              parentId: null, name: FOLDER_NAME, createdAt: 1, updatedAt: 1,
            }],
          },
        }),
      });

      await setUiFeatureToggle({
        page,
        baseUrl: uiBaseUrl,
        featureId: 'sessions.folders',
        enabled: true,
      });

      await expect(page.getByTestId(rowTestId(firstSessionId))).toHaveCount(1, { timeout: 120_000 });

      await openSessionListRowMenu(page, { serverId: rowServerId, sessionId: firstSessionId });
      await expect(page.getByTestId('dropdown-option-ui_session_move-to-folder')).toHaveCount(1, { timeout: 60_000 });
      await page.getByTestId('dropdown-option-ui_session_move-to-folder').click();
      await expect(page.getByTestId('session-list-move-sheet')).toHaveCount(1, { timeout: 60_000 });
      await expect(page.getByRole('option', { name: new RegExp(FOLDER_NAME) })).toHaveCount(1, { timeout: 60_000 });
      await page.getByRole('option', { name: new RegExp(FOLDER_NAME) }).click();
      await expectFolderAssignment({ baseUrl: server.baseUrl, token, sessionId: firstSessionId, folderId: FOLDER_ID });

      const sidebarFolder = page.getByTestId(`session-folder-header-${FOLDER_ID}:open`);
      const sidebarRow = page.getByTestId(rowTestId(firstSessionId));
      await expect(sidebarFolder).toBeVisible();
      await expect(page.getByTestId(`session-folder-drop-target-${FOLDER_ID}`)).toHaveCount(1, { timeout: 60_000 });
      await expect(sidebarRow).toBeVisible();
      await sidebarFolder.click();
      await expect(sidebarFolder).toHaveAttribute('aria-expanded', 'false');
      await expect(sidebarRow).toBeHidden();

      await page.getByTestId('app-rail-more.trigger').filter({ visible: true }).click();
      await page.getByTestId('app-rail-more:sessionsLibrary').click();
      const library = page.getByTestId('sessions-library');
      await library.getByTestId('sessions-library:tab:all').click();
      await library.getByTestId('sessions-library:view').click();
      await page.getByTestId('sessions-library:group:sectionsAndFolders').click();
      await page.keyboard.press('Escape');
      const libraryFolder = library.getByTestId(/^sessions-library-row:header:/)
        .filter({ has: page.getByText(FOLDER_NAME, { exact: true }) });
      const libraryDisclosure = libraryFolder.getByTestId(/:branch$/);
      const libraryRow = library.getByTestId(`sessions-library-row:${sessionListOccurrenceId(serverId, firstSessionId)}`);
      await expect(libraryDisclosure).toBeVisible();
      await expect(libraryRow).toBeHidden();
      await libraryDisclosure.click();
      await expect(libraryRow).toBeVisible();

      await page.goBack();
      await expect(sidebarFolder).toHaveAttribute('aria-expanded', 'true');
      await expect(sidebarRow).toBeVisible();

      await openSessionListRowMenu(page, { serverId: rowServerId, sessionId: firstSessionId });
      await expect(page.getByTestId('dropdown-option-ui_session_move-to-folder')).toHaveCount(1, { timeout: 60_000 });
      await page.getByTestId('dropdown-option-ui_session_move-to-folder').click();
      await expect(page.getByTestId('session-list-move-sheet')).toHaveCount(1, { timeout: 60_000 });
      await expect(page.getByRole('option', { name: /Workspace root/i })).toHaveCount(1, { timeout: 60_000 });
      await page.getByRole('option', { name: /Workspace root/i }).click();

      await expectFolderAssignment({ baseUrl: server.baseUrl, token, sessionId: firstSessionId, folderId: null });
      await sidebarFolder.click();
      await expect(sidebarRow).toBeVisible();
    } catch (error) {
      throw appendBrowserDiagnostics(error, diagnostics());
    }
  });

  test('bulk moves Sessions with mixed Folder assignments', async ({ page }) => {
    test.setTimeout(720_000);
    if (!server || !uiBaseUrl || !token || !uiServerUrl) throw new Error('missing server/ui fixtures');
    const diagnostics = collectBrowserDiagnostics({ page });
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await seedDismissedPendingSetupIntent(page, STORAGE_SCOPE);
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 300_000);
      await waitForInitialAppUi({ page, timeoutMs: 180_000 });
      const serverId = await resolveCanonicalServerIdForUi(uiServerUrl);
      const sessionIds = [];
      for (const label of ['assigned', 'unassigned']) {
        sessionIds.push(await createPlainSession({ baseUrl: server.baseUrl, token,
          title: `${label} bulk folder session ${run.runId}`, rootPath: repoRootDir(),
          machineId: SEEDED_MACHINE_ID, tagPrefix: 'session-folders-bulk' }));
      }
      await importSessionOrganization({
        baseUrl: server.baseUrl,
        token,
        request: buildSessionOrganizationImportRequestFromFolderSettings({
          serverId,
          sessionFoldersV1: { v: 1, folders: [{ id: FOLDER_ID,
            workspace: { t: 'workspaceScope', serverId, machineId: SEEDED_MACHINE_ID, rootPath: repoRootDir() },
            parentId: null, name: FOLDER_NAME, createdAt: 1, updatedAt: 1 }] },
        }),
      });
      await setSessionFolderAssignment({ baseUrl: server.baseUrl, token, sessionId: sessionIds[0]!, folderId: FOLDER_ID });
      await setUiFeatureToggle({ page, baseUrl: uiBaseUrl, featureId: 'sessions.folders', enabled: true });
      await expect(page.getByTestId(`session-folder-header-${FOLDER_ID}`)).toBeVisible();
      const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
      for (const sessionId of sessionIds) {
        const row = page.getByTestId(rowTestId(sessionId));
        await expect(row).toHaveCount(1, { timeout: 120_000 });
        await row.click({ modifiers: [modifier] });
      }
      await expect(page.getByTestId('session-list-selection-count')).toHaveAttribute('data-selected-count', '2');
      await page.getByTestId('session-list-selection-action-session-move-to-folder').click();
      const destination = page.getByTestId(`session-folder-selection:root:option:session-folder-move-folder-${FOLDER_ID}`);
      await expect(destination).toBeEnabled();
      await destination.click();
      await expect(page.getByTestId('session-list-selection-result')).toHaveAttribute('data-succeeded-count', '2', { timeout: 60_000 });
      for (const sessionId of sessionIds) {
        await expectFolderAssignment({ baseUrl: server.baseUrl, token, sessionId, folderId: FOLDER_ID });
      }
    } catch (error) {
      throw appendBrowserDiagnostics(error, diagnostics());
    }
  });
});
