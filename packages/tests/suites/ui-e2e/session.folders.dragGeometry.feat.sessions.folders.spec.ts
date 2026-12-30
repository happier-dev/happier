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
  dragSessionWithGeometryProbe,
  dragSessionWithLongTaskProbe,
  expectOrderMapContainsBefore,
  resolveCanonicalServerIdForUi,
  sessionOrderKey,
  setSessionFolderDragSettings,
  type CapturedRect,
  type SessionFoldersSetting,
} from '../../src/testkit/uiE2e/sessionFoldersDrag';

/**
 * UI e2e coverage for the session-list drag geometry and performance boundary.
 *
 * The sibling spec `session.folders.dragAndDrop.feat.sessions.folders.spec.ts`
 * owns committed drop outcomes. Owner-level component tests cover frozen-list
 * projection. This spec retains only contracts that require a live browser:
 *
 *  - the single viewport-level drop overlay renders its blue line at the
 *    pointer's target row after the real list has scrolled during the drag;
 *  - a coarse, intentionally forgiving long-task probe catches a catastrophic
 *    main-thread regression without flaking on slow CI.
 */

import { sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';

test.use(secretBearingBrowserCapturePolicy);

let rowServerId: string;
const rowTestId = (sessionId: string) => sessionListRowTestId(rowServerId, sessionId);

const run = createRunDirs({ runLabel: 'ui-e2e-session-folders-drag-geometry' });

const SEEDED_MACHINE_ID = 'seeded-session-drag-geometry-machine';

const FOLDER_TOP_ID = 'geo_top';
const FOLDER_BOTTOM_ID = 'geo_bottom';
const STORAGE_SCOPE = `e2e-session-drag-geometry-${run.runId}`;

/** Number of root-level filler sessions so the list scrolls and virtualizes. */
const FILLER_SESSION_COUNT = 28;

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
      id: FOLDER_TOP_ID,
      name: 'Geo Top',
      parentId: null,
      sortKey: 'a0',
      workspace: params.workspace,
    }),
    folderSetting({
      id: FOLDER_BOTTOM_ID,
      name: 'Geo Bottom',
      parentId: null,
      sortKey: 'z0',
      workspace: params.workspace,
    }),
  ];
  return { v: 1, folders };
}

/** Vertical centre of a rect. */
function centreY(rect: CapturedRect): number {
  return rect.top + rect.height / 2;
}

test.describe('ui e2e: session list drag geometry', () => {
  const suiteDir = run.testDir('session-drag-geometry-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let token: string | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs({
      ...process.env,
      HAPPIER_E2E_UI_WEB_MODE: 'export',
    }));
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

  test('drop indicator tracks the pointer after the virtualized list scrolls', async ({ page }) => {
    test.setTimeout(900_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');

    const rootPath = repoRootDir();
    const serverId = rowServerId;
    const workspace = {
      t: 'workspaceScope' as const,
      serverId,
      machineId: SEEDED_MACHINE_ID,
      rootPath,
    };

    // The geometry regression requires a real scrollable, virtualized list. The newest Session stands
    // first, so the dragged one starts at the top and the first one created stands at the far end.
    const fillerSessionIds: string[] = [];
    for (let index = 0; index < FILLER_SESSION_COUNT; index += 1) {
      fillerSessionIds.push(await createPlainSession({
        baseUrl: server.baseUrl,
        token,
        title: `geo filler ${String(index).padStart(2, '0')} ${run.runId}`,
        rootPath,
        machineId: SEEDED_MACHINE_ID,
        tagPrefix: 'session-drag-geometry',
      }));
    }
    const farSessionId = fillerSessionIds[0]!;
    const dragSessionId = await createPlainSession({
      baseUrl: server.baseUrl,
      token,
      title: `geo drag ${run.runId}`,
      rootPath,
      machineId: SEEDED_MACHINE_ID,
      tagPrefix: 'session-drag-geometry',
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });

    await setSessionFolderDragSettings({
      page,
      baseUrl: uiBaseUrl,
      apiBaseUrl: server.baseUrl,
      token,
      serverId,
      sessionFoldersV1: buildSessionFolderSettings({ workspace }),
    });

    await expect(page.getByTestId(rowTestId(dragSessionId))).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId(`session-folder-header-${FOLDER_BOTTOM_ID}`)).toHaveCount(1, { timeout: 120_000 });

    // Scroll the list during a held drag. Before the content-coordinate fix,
    // stale window bounds put the indicator several rows off the pointer.
    const probe = await dragSessionWithGeometryProbe(page, { serverId: rowServerId,
      sessionId: dragSessionId,
      targetTestId: rowTestId(farSessionId),
      targetEdge: 'top',
      scrollDuringDrag: 'to-bottom',
    });
    expect(
      probe.scrollTopAtDrop,
      'the geometry assertion must exercise a real list scroll',
    ).toBeGreaterThan(probe.scrollTopBefore);
    if (!probe.overlayLine || !probe.targetRect) {
      throw new Error(`no drop line at the far row while dragging after a scroll: ${JSON.stringify(probe)}`);
    }
    // The line belongs at the top edge of the row under the pointer; one row (30 px) off is already the wrong place.
    expect(
      Math.abs(centreY(probe.overlayLine) - probe.targetRect.top),
      'drop line must stand at the target row after scrolling (wrong-blue-line regression)',
    ).toBeLessThan(12);

    await expectOrderMapContainsBefore({
      baseUrl: server.baseUrl,
      token,
      serverId,
      firstKey: sessionOrderKey(serverId, dragSessionId),
      secondKey: sessionOrderKey(serverId, farSessionId),
    });
    // The newest Session already stood before the far row: only its neighbour proves that it moved there.
    await expectOrderMapContainsBefore({
      baseUrl: server.baseUrl,
      token,
      serverId,
      firstKey: sessionOrderKey(serverId, fillerSessionIds[1]!),
      secondKey: sessionOrderKey(serverId, dragSessionId),
    });
  });

  test('perf probe: a session drag does not catastrophically block the main thread', async ({ page }) => {
    test.setTimeout(900_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');

    const rootPath = repoRootDir();
    const serverId = rowServerId;
    const workspace = {
      t: 'workspaceScope' as const,
      serverId,
      machineId: SEEDED_MACHINE_ID,
      rootPath,
    };

    const perfSessionId = await createPlainSession({
      baseUrl: server.baseUrl,
      token,
      title: `geo perf ${run.runId}`,
      rootPath,
      machineId: SEEDED_MACHINE_ID,
      tagPrefix: 'session-drag-geometry-perf',
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });
    await setSessionFolderDragSettings({
      page,
      baseUrl: uiBaseUrl,
      apiBaseUrl: server.baseUrl,
      token,
      serverId,
      sessionFoldersV1: buildSessionFolderSettings({ workspace }),
    });

    await expect(page.getByTestId(rowTestId(perfSessionId))).toHaveCount(1, { timeout: 120_000 });
    // The list keeps its rows still during a drag, so the target must be there before it starts.
    await expect(page.getByTestId(`session-folder-header-${FOLDER_TOP_ID}`)).toHaveCount(1, { timeout: 120_000 });

    const { longTasks } = await dragSessionWithLongTaskProbe(page, { serverId: rowServerId,
      sessionId: perfSessionId,
      targetTestId: `session-folder-header-${FOLDER_TOP_ID}`,
      targetEdge: 'middle',
    });

    // Intentionally forgiving thresholds. The pre-fix drag measured ~1742 ms
    // of main-thread blocking across 14 long tasks (plan section 1.2); the
    // post-fix drag should be a small fraction of that. These bounds only
    // catch a *catastrophic* regression and stay generous so the probe never
    // flakes on slow/shared CI runners. Precise FPS work is for manual QA.
    expect(
      longTasks.totalMs,
      'total main-thread blocking during a drag must not regress to the pre-fix ~1742ms baseline',
    ).toBeLessThan(1200);
  });
});
