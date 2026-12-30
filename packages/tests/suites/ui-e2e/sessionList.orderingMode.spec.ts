import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { registerPlainMachine } from '../../src/testkit/machineIdentity';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { createPlainAccountToken, openAppWithPlainAccount, PLAIN_ACCOUNT_SERVER_ENV } from '../../src/testkit/uiE2e/plainAccountBrowser';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import {
  createPlainSession,
  readSessionFolderDragSettings,
  readVisibleSessionRowOrder,
  resolveCanonicalServerIdForUi,
  sessionOrderKey,
} from '../../src/testkit/uiE2e/sessionFoldersDrag';
import {
  buildSessionOrganizationImportRequestFromFolderSettings,
  importSessionOrganization,
} from '../../src/testkit/uiE2e/sessionOrganization';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

import { sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';

test.use(secretBearingBrowserCapturePolicy);

let rowServerId: string;
const rowTestId = (sessionId: string) => sessionListRowTestId(rowServerId, sessionId);

const run = createRunDirs({ runLabel: 'ui-e2e-session-list-ordering-mode' });

const SEEDED_MACHINE_ID = 'seeded-session-list-ordering-machine';

const SESSION_CREATE_TIMESTAMP_SEPARATION_MS = 35;
const STORAGE_SCOPE = `e2e-session-list-ordering-${run.runId}`;

async function pauseForDistinctCreatedAt(): Promise<void> {
  await new Promise((resolvePause) => setTimeout(resolvePause, SESSION_CREATE_TIMESTAMP_SEPARATION_MS));
}

async function selectListLayout(page: Page, layout: 'projects' | 'recent_activity'): Promise<void> {
  await page.getByTestId('session-list-view-options-trigger').filter({ visible: true }).click();
  const option = page.getByTestId(`dropdown-option-layout_${layout}`);
  await expect(option).toBeVisible({ timeout: 60_000 });
  await option.click();
  await page.keyboard.press('Escape');
  await expect(option).toHaveCount(0);
}

async function waitForVisibleSessionOrder(page: Page, sessionIds: readonly string[]): Promise<string[]> {
  const expectedIds = new Set(sessionIds);
  await expect.poll(async () => {
    const visible = await readVisibleSessionRowOrder(page, { serverId: rowServerId, sessionIds: [...expectedIds] });
    return visible.filter((id) => expectedIds.has(id));
  }, { timeout: 120_000 }).toHaveLength(sessionIds.length);

  const visible = await readVisibleSessionRowOrder(page, { serverId: rowServerId, sessionIds: [...expectedIds] });
  return visible.filter((id) => expectedIds.has(id));
}

async function readFirstProjectGroupKey(page: Page): Promise<string> {
  const testId = await page.locator('[data-testid^="session-list-project-header:"]:not([data-testid$=":rollup"]):not([data-testid$=":highlight"])').first().getAttribute('data-testid');
  const prefix = 'session-list-project-header:';
  if (!testId?.startsWith(prefix)) throw new Error('missing session list project header testID');
  return testId.slice(prefix.length);
}

async function expectVisibleSessionOrder(page: Page, orderedSessionIds: readonly string[]): Promise<void> {
  const expectedIds = new Set(orderedSessionIds);
  await expect.poll(async () => {
    const visible = await readVisibleSessionRowOrder(page, { serverId: rowServerId, sessionIds: [...expectedIds] });
    return visible.filter((id) => expectedIds.has(id));
  }, { timeout: 120_000 }).toEqual([...orderedSessionIds]);
}

async function reloadAndWaitForImportedOrganizationProjection(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  projectGroupKey: string;
  orderedSessionIds: readonly string[];
}>): Promise<void> {
  const organizationResponse = params.page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/v2/session-organization')
      && response.request().method() === 'GET'
      && response.status() === 200;
  }, { timeout: 120_000 });

  await gotoDomContentLoadedWithRetries(params.page, `${params.uiBaseUrl}/?happier_hmr=0`, 120_000);
  const response = await organizationResponse;
  const body = await response.json() as {
    snapshot?: {
      version?: unknown;
      orderEntries?: Array<{
        scopeKind?: unknown;
        scopeKey?: unknown;
        itemKind?: unknown;
        itemKey?: unknown;
        sortKey?: unknown;
      }>;
    };
  };
  expect(body.snapshot?.version).toEqual(expect.any(Number));
  const importedOrder = (body.snapshot?.orderEntries ?? [])
    .filter((entry) => entry.scopeKind === 'group'
      && entry.scopeKey === params.projectGroupKey
      && entry.itemKind === 'session'
      && typeof entry.itemKey === 'string')
    .sort((left, right) => String(left.sortKey ?? '').localeCompare(String(right.sortKey ?? '')))
    .map((entry) => entry.itemKey as string)
    .filter((sessionId) => params.orderedSessionIds.includes(sessionId));
  expect(importedOrder).toEqual([...params.orderedSessionIds]);
  await expectVisibleSessionOrder(params.page, params.orderedSessionIds);
}

test.describe('ui e2e: session list ordering mode', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-list-ordering-mode-suite');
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
      settings: {
        experiments: true,
        featureToggles: { 'sessions.folders': true },
      },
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

  test('keeps the custom Project order while the list shows Recent activity', async ({ page }) => {
    test.setTimeout(720_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');

    const rootPath = repoRootDir();
    const oldestSessionId = await createPlainSession({
      baseUrl: server.baseUrl,
      token,
      title: `ordering oldest ${run.runId}`,
      rootPath,
      machineId: SEEDED_MACHINE_ID,
      tagPrefix: 'session-list-ordering',
    });
    await pauseForDistinctCreatedAt();
    const middleSessionId = await createPlainSession({
      baseUrl: server.baseUrl,
      token,
      title: `ordering middle ${run.runId}`,
      rootPath,
      machineId: SEEDED_MACHINE_ID,
      tagPrefix: 'session-list-ordering',
    });
    await pauseForDistinctCreatedAt();
    const newestSessionId = await createPlainSession({
      baseUrl: server.baseUrl,
      token,
      title: `ordering newest ${run.runId}`,
      rootPath,
      machineId: SEEDED_MACHINE_ID,
      tagPrefix: 'session-list-ordering',
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });

    await expect(page.getByTestId(rowTestId(oldestSessionId))).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId(rowTestId(middleSessionId))).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId(rowTestId(newestSessionId))).toHaveCount(1, { timeout: 120_000 });

    const baselineDateOrder = await waitForVisibleSessionOrder(page, [
      oldestSessionId,
      middleSessionId,
      newestSessionId,
    ]);
    const movedSessionId = baselineDateOrder[baselineDateOrder.length - 1]!;
    const customOrder = [
      movedSessionId,
      ...baselineDateOrder.filter((sessionId) => sessionId !== movedSessionId),
    ];

    const projectGroupKey = await readFirstProjectGroupKey(page);
    const serverId = rowServerId;
    const customOrderMap = {
      [projectGroupKey]: customOrder.map((sessionId) => sessionOrderKey(serverId, sessionId)),
    };
    await importSessionOrganization({
      baseUrl: server.baseUrl,
      token,
      request: buildSessionOrganizationImportRequestFromFolderSettings({
        serverId,
        sessionFoldersV1: { v: 1, folders: [] },
        sessionListGroupOrderV1: customOrderMap,
      }),
    });
    await reloadAndWaitForImportedOrganizationProjection({
      page,
      uiBaseUrl,
      projectGroupKey,
      orderedSessionIds: customOrder,
    });

    const organizationRouteParams = {
      baseUrl: server.baseUrl,
      token,
      serverId,
    };
    const customOrderSnapshot = (await readSessionFolderDragSettings(organizationRouteParams)).sessionListGroupOrderV1;
    expect(Object.values(customOrderSnapshot).some((keys) => Array.isArray(keys) && keys.length >= 2)).toBe(true);

    await selectListLayout(page, 'recent_activity');
    await expectVisibleSessionOrder(page, baselineDateOrder);
    expect((await readSessionFolderDragSettings(organizationRouteParams)).sessionListGroupOrderV1).toEqual(customOrderSnapshot);

    await selectListLayout(page, 'projects');
    await expectVisibleSessionOrder(page, customOrder);
    expect((await readSessionFolderDragSettings(organizationRouteParams)).sessionListGroupOrderV1).toEqual(customOrderSnapshot);
  });
});
