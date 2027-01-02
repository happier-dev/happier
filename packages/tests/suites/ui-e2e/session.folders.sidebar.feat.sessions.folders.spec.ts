import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { openSessionListRowMenu } from '../../src/testkit/uiE2e/sessionListRowMenu';
import { createPlainAccountToken, openAppWithPlainAccount, PLAIN_ACCOUNT_SERVER_ENV } from '../../src/testkit/uiE2e/plainAccountBrowser';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import {
  createPlainSession,
  expectFolderAssignment,
  setSessionFolderAssignment,
  resolveCanonicalServerIdForUi,
} from '../../src/testkit/uiE2e/sessionFoldersDrag';

import { sessionListOccurrenceId, sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';
import { buildSessionOrganizationImportRequestFromFolderSettings, importSessionOrganization } from '../../src/testkit/uiE2e/sessionOrganization';

test.use(secretBearingBrowserCapturePolicy);

let rowServerId: string;
const rowTestId = (sessionId: string) => sessionListRowTestId(rowServerId, sessionId);

const run = createRunDirs({ runLabel: 'ui-e2e-session-folders-sidebar' });

const FOLDER_ID = 'lane_j_folder';
const FOLDER_NAME = 'Lane J folder';
const SEEDED_MACHINE_ID = 'seeded-session-folders-machine';
const STORAGE_SCOPE = `e2e-${run.runId}`;

test.describe('ui e2e: session folders sidebar', () => {
  const suiteDir = run.testDir('session-folders-sidebar-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let token: string | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    await mkdir(cliHomeDir, { recursive: true });
    await writeFile(resolve(join(cliHomeDir, 'AGENTS.md')), '# UI e2e fixture\n', 'utf8');

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: { ...PLAIN_ACCOUNT_SERVER_ENV, HAPPIER_FEATURE_SESSIONS_FOLDERS__ENABLED: '1' },
    });

    token = await createPlainAccountToken(server.baseUrl);
    await upsertPlainAccountSettingsV2({
      baseUrl: server.baseUrl,
      token,
      settings: { experiments: true, featureToggles: { 'sessions.folders': true } },
    });

    rowServerId = await resolveCanonicalServerIdForUi(server.baseUrl);

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: STORAGE_SCOPE,
        HAPPIER_E2E_UI_WEB_MODE: 'export',
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('carries the same Folder disclosure from My work to Sessions after a Move to', async ({ page }) => {
    test.setTimeout(720_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');

    const diagnostics = collectBrowserDiagnostics({ page });
    try {
      await page.setViewportSize({ width: 1440, height: 900 });

      const rootPath = repoRootDir();
      const serverId = rowServerId;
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

      await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });

      await expect(page.getByTestId(rowTestId(firstSessionId))).toHaveCount(1, { timeout: 120_000 });

      await openSessionListRowMenu(page, { serverId: rowServerId, sessionId: firstSessionId });
      await expect(page.getByTestId('dropdown-option-ui_session_move-to-folder')).toHaveCount(1, { timeout: 60_000 });
      await page.getByTestId('dropdown-option-ui_session_move-to-folder').click();
      await page.getByTestId(`dropdown-option-session_section_move_section_${FOLDER_ID}`).click();
      await expectFolderAssignment({ baseUrl: server.baseUrl, token, sessionId: firstSessionId, folderId: FOLDER_ID });

      const sidebarFolderDisclosure = page.getByTestId(`session-folder-header-${FOLDER_ID}:fold`);
      const sidebarRow = page.getByTestId(rowTestId(firstSessionId));
      await expect(sidebarFolderDisclosure).toBeVisible();
      await expect(sidebarRow).toBeVisible();
      await sidebarFolderDisclosure.click();
      await expect(sidebarFolderDisclosure).toHaveAttribute('aria-expanded', 'false');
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
      await expect(sidebarFolderDisclosure).toHaveAttribute('aria-expanded', 'true');
      await expect(sidebarRow).toBeVisible();

      await openSessionListRowMenu(page, { serverId: rowServerId, sessionId: firstSessionId });
      await expect(page.getByTestId('dropdown-option-ui_session_move-to-folder')).toHaveCount(1, { timeout: 60_000 });
      await page.getByTestId('dropdown-option-ui_session_move-to-folder').click();
      await page.getByTestId('dropdown-option-session_section_move_project').click();

      await expectFolderAssignment({ baseUrl: server.baseUrl, token, sessionId: firstSessionId, folderId: null });
      await sidebarFolderDisclosure.click();
      await expect(sidebarRow).toBeVisible();
    } catch (error) {
      throw appendBrowserDiagnostics(error, diagnostics());
    }
  });

  test('bulk moves Sessions with mixed Folder assignments', async ({ page }) => {
    test.setTimeout(720_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');
    const diagnostics = collectBrowserDiagnostics({ page });
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      const serverId = rowServerId;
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
      await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });
      await expect(page.getByTestId(`session-folder-header-${FOLDER_ID}`)).toBeVisible();
      for (const sessionId of sessionIds) {
        await expect(page.getByTestId(rowTestId(sessionId))).toHaveCount(1, { timeout: 120_000 });
      }
      await page.getByTestId(rowTestId(sessionIds[0]!)).click({ button: 'right' });
      await page.getByText('Select', { exact: true }).filter({ visible: true }).first().click();
      await expect(page.getByTestId('session-list-selection-count')).toHaveAttribute('data-selected-count', '1');
      // While selecting, a click on a row adds it.
      await page.getByTestId(rowTestId(sessionIds[1]!)).click();
      await expect(page.getByTestId('session-list-selection-count')).toHaveAttribute('data-selected-count', '2');
      await page.getByTestId('session-list-selection-action-session-move-to-folder').click();
      const destination = page.getByTestId(`session-folder-selection:root:option:session.section.move:section:${FOLDER_ID}`);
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
