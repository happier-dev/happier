import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { registerPlainMachine } from '../../src/testkit/machineIdentity';
import { createPlainAccountToken, openAppWithPlainAccount, PLAIN_ACCOUNT_SERVER_ENV } from '../../src/testkit/uiE2e/plainAccountBrowser';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import {
  createPlainSession,
  dragFolderToTarget,
  dragSessionToTarget,
  dragSessionWithGeometryProbe,
  expectFolderAssignment,
  expectFolderBeforeSibling,
  expectFolderParent,
  expectOrderMapContainsBefore,
  readSessionFolderDragSettings,
  resolveCanonicalServerIdForUi,
  sessionOrderKey,
  setSessionFolderAssignment,
  setSessionFolderDragSettings,
  type SessionFoldersSetting,
} from '../../src/testkit/uiE2e/sessionFoldersDrag';

import { sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';

test.use(secretBearingBrowserCapturePolicy);

let rowServerId: string;
const rowTestId = (sessionId: string) => sessionListRowTestId(rowServerId, sessionId);

const run = createRunDirs({ runLabel: 'ui-e2e-session-folders-drag' });

const SEEDED_MACHINE_ID = 'seeded-session-folders-drag-machine';

const FOLDER_ALPHA_ID = 'drag_alpha';
const FOLDER_BETA_ID = 'drag_beta';
const FOLDER_ALPHA_CHILD_ID = 'drag_alpha_child';
/** Older root Sessions below the dragged ones, so the list is longer than the window. */
const FILLER_SESSION_COUNT = 28;
const STORAGE_SCOPE = `e2e-session-folders-drag-${run.runId}`;

function folderSetting(params: Readonly<{
  id: string;
  name: string;
  parentId: string | null;
  sortKey: string;
  workspace: SessionFoldersSetting['folders'][number]['workspace'];
}>): SessionFoldersSetting['folders'][number] {
  return {
    id: params.id,
    workspace: params.workspace,
    parentId: params.parentId,
    name: params.name,
    createdAt: 1,
    updatedAt: 1,
    sortKey: params.sortKey,
  };
}

function buildSessionFolderSettings(params: Readonly<{
  workspace: SessionFoldersSetting['folders'][number]['workspace'];
}>): SessionFoldersSetting {
  const folders = [
    folderSetting({
      id: FOLDER_ALPHA_ID,
      name: 'Drag Alpha',
      parentId: null,
      sortKey: 'a0',
      workspace: params.workspace,
    }),
    folderSetting({
      id: FOLDER_BETA_ID,
      name: 'Drag Beta',
      parentId: null,
      sortKey: 'b0',
      workspace: params.workspace,
    }),
    folderSetting({
      id: FOLDER_ALPHA_CHILD_ID,
      name: 'Drag Alpha Child',
      parentId: FOLDER_ALPHA_ID,
      sortKey: 'a1',
      workspace: params.workspace,
    }),
  ];
  return { v: 1, folders };
}

test.describe('ui e2e: session folders drag and drop', () => {
  const suiteDir = run.testDir('session-folders-drag-suite');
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
    await registerPlainMachine({ baseUrl: server.baseUrl, token, machineId: SEEDED_MACHINE_ID });

    rowServerId = await resolveCanonicalServerIdForUi(server.baseUrl);

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPIER_MACHINE_ONLINE_GRACE_MS: process.env.EXPO_PUBLIC_HAPPIER_MACHINE_ONLINE_GRACE_MS ?? '300000',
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

  test('session folders drag supports root, nested, blocked, and scrolled drops', async ({ page }) => {
    test.setTimeout(900_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');
    const serverBaseUrl = server.baseUrl;
    const authToken = token;
    const uiBaseUrlForTest = uiBaseUrl;

    const rootPath = repoRootDir();
    const serverId = rowServerId;
    const workspace = {
      t: 'workspaceScope' as const,
      serverId,
      machineId: SEEDED_MACHINE_ID,
      rootPath,
    };

    const create = (title: string) => createPlainSession({
      baseUrl: serverBaseUrl,
      token: authToken,
      title: `${title} ${run.runId}`,
      rootPath,
      machineId: SEEDED_MACHINE_ID,
      tagPrefix: 'session-folders-drag',
    });
    // The newest Session stands first, and every root Session stands after the folders.
    const fillerSessionIds: string[] = [];
    for (let index = 0; index < FILLER_SESSION_COUNT; index += 1) {
      fillerSessionIds.push(await create(`drag filler ${String(index).padStart(2, '0')}`));
    }
    const farSessionId = fillerSessionIds[0]!;
    const rootSessionId = await create('drag root');
    const siblingSessionId = await create('drag sibling');
    const nestedSessionId = await create('drag nested');

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });

    const seededFolderSettings = buildSessionFolderSettings({ workspace });
    const refreshFolderDragView = async (): Promise<void> => {
      await setSessionFolderDragSettings({
        page,
        baseUrl: uiBaseUrlForTest,
        apiBaseUrl: serverBaseUrl,
        token: authToken,
        serverId,
        sessionFoldersV1: seededFolderSettings,
      });
    };

    await refreshFolderDragView();
    await setSessionFolderAssignment({
      baseUrl: server.baseUrl,
      token,
      sessionId: nestedSessionId,
      folderId: FOLDER_ALPHA_ID,
    });
    await refreshFolderDragView();

    await expect(page.getByTestId(rowTestId(rootSessionId))).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId(rowTestId(nestedSessionId))).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId(rowTestId(siblingSessionId))).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId(`session-folder-header-${FOLDER_ALPHA_ID}`)).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId(`session-folder-header-${FOLDER_BETA_ID}`)).toHaveCount(1, { timeout: 120_000 });

    const api = { baseUrl: serverBaseUrl, token: authToken };

    // A root Session goes before another root Session.
    await dragSessionToTarget(page, { serverId,
      sessionId: rootSessionId,
      targetTestId: rowTestId(siblingSessionId),
      targetEdge: 'top',
    });
    await expectOrderMapContainsBefore({
      ...api,
      serverId,
      firstKey: sessionOrderKey(serverId, rootSessionId),
      secondKey: sessionOrderKey(serverId, siblingSessionId),
    });
    await expectFolderAssignment({ ...api, sessionId: rootSessionId, folderId: null });

    // It goes into a folder and out again. Leaving a folder keeps no place, so the Project is marked and not a slot.
    await dragSessionToTarget(page, { serverId,
      sessionId: rootSessionId,
      targetTestId: `session-folder-header-${FOLDER_BETA_ID}`,
      targetEdge: 'middle',
    });
    await expectFolderAssignment({ ...api, sessionId: rootSessionId, folderId: FOLDER_BETA_ID });
    await expect(page.getByTestId(rowTestId(rootSessionId))).toHaveCount(1);
    const out = await dragSessionWithGeometryProbe(page, { serverId,
      sessionId: rootSessionId,
      targetTestId: rowTestId(siblingSessionId),
      targetEdge: 'bottom',
    });
    expect(out.overlayLine).toBeNull();
    expect(out.overlayOutline).not.toBeNull();
    await expectFolderAssignment({ ...api, sessionId: rootSessionId, folderId: null });

    // Beside its Project's own Sessions again, it takes the place it is dropped at.
    await expect(page.getByTestId(rowTestId(rootSessionId))).toHaveCount(1);
    await dragSessionToTarget(page, { serverId,
      sessionId: rootSessionId,
      targetTestId: rowTestId(siblingSessionId),
      targetEdge: 'bottom',
    });
    await expectOrderMapContainsBefore({
      ...api,
      serverId,
      firstKey: sessionOrderKey(serverId, siblingSessionId),
      secondKey: sessionOrderKey(serverId, rootSessionId),
    });

    // A folder goes before its sibling, then into it.
    await dragFolderToTarget(page, {
      sourceFolderId: FOLDER_BETA_ID,
      targetTestId: `session-folder-header-${FOLDER_ALPHA_ID}`,
      targetEdge: 'top',
    });
    await expectFolderBeforeSibling({ ...api, serverId, firstFolderId: FOLDER_BETA_ID, secondFolderId: FOLDER_ALPHA_ID });
    await dragFolderToTarget(page, {
      sourceFolderId: FOLDER_BETA_ID,
      targetTestId: `session-folder-header-${FOLDER_ALPHA_ID}`,
      targetEdge: 'middle',
    });
    await expectFolderParent({ ...api, serverId, folderId: FOLDER_BETA_ID, parentId: FOLDER_ALPHA_ID });

    // A folder never goes into its own child.
    const beforeBlockedMove = await readSessionFolderDragSettings({ baseUrl: server.baseUrl, token, serverId });
    await dragFolderToTarget(page, {
      sourceFolderId: FOLDER_ALPHA_ID,
      targetTestId: `session-folder-header-${FOLDER_BETA_ID}`,
      targetEdge: 'middle',
      requireDropOverlay: false,
    });
    await page.waitForTimeout(350);
    const afterBlockedMove = await readSessionFolderDragSettings({ baseUrl: server.baseUrl, token, serverId });
    expect(afterBlockedMove.sessionFoldersV1.folders).toEqual(beforeBlockedMove.sessionFoldersV1.folders);

    // Holding at the list's edge scrolls it during a drag: down and out of a folder, then up and into one.
    const down = await dragSessionWithGeometryProbe(page, { serverId,
      sessionId: nestedSessionId,
      targetTestId: rowTestId(farSessionId),
      targetEdge: 'top',
      scrollDuringDrag: 'to-bottom',
    });
    expect(down.scrollTopAtDrop).toBeGreaterThan(down.scrollTopBefore);
    expect(down.overlayLine).toBeNull();
    await expectFolderAssignment({ ...api, sessionId: nestedSessionId, folderId: null });

    const up = await dragSessionToTarget(page, { serverId,
      sessionId: farSessionId,
      targetTestId: `session-folder-header-${FOLDER_ALPHA_CHILD_ID}`,
      targetEdge: 'middle',
      scrollDuringDrag: 'to-top',
    });
    expect(up.scrollTopAtDrop).toBeLessThan(up.scrollTopBefore);
    await expectFolderAssignment({ ...api, sessionId: farSessionId, folderId: FOLDER_ALPHA_CHILD_ID });
  });
});
