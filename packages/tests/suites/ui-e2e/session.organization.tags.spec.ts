import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { registerPlainMachine } from '../../src/testkit/machineIdentity';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { createPlainAccountToken, openAppWithPlainAccount, PLAIN_ACCOUNT_SERVER_ENV } from '../../src/testkit/uiE2e/plainAccountBrowser';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { resolveCanonicalServerIdForUi, createPlainSession } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { readSessionTagLabelsFromOrganizationSnapshot } from '../../src/testkit/uiE2e/sessionOrganization';
import { sessionListRowControl } from '../../src/testkit/uiE2e/sessionListRowMenu';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

import { sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';

test.use(secretBearingBrowserCapturePolicy);

let rowServerId: string;
const rowTestId = (sessionId: string) => sessionListRowTestId(rowServerId, sessionId);

const run = createRunDirs({ runLabel: 'ui-e2e-session-organization-tags' });

const SEEDED_MACHINE_ID = 'seeded-session-organization-tags-machine';

const STORAGE_SCOPE = `e2e-session-organization-tags-${run.runId}`;
const SESSION_CREATE_TIMESTAMP_SEPARATION_MS = 35;

const testIds = {
  row: rowTestId,
  rowTagAction: 'session-item-tag-action',
  createTagOption: 'dropdown-option-__create__',
  // The filter's funnel stands at the end of the header's search field.
  searchToggle: 'session-list-search-input:toggle',
  filterTrigger: 'session-list-filter-open',
} as const;

async function pauseForDistinctCreatedAt(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SESSION_CREATE_TIMESTAMP_SEPARATION_MS));
}

async function seedSessions(params: Readonly<{
  baseUrl: string;
  token: string;
  count: number;
}>): Promise<string[]> {
  const rootPath = repoRootDir();
  const sessionIds: string[] = [];
  for (let index = 0; index < params.count; index += 1) {
    if (index > 0) await pauseForDistinctCreatedAt();
    sessionIds.push(await createPlainSession({
      baseUrl: params.baseUrl,
      token: params.token,
      title: `tag e2e ${index + 1} ${run.runId}`,
      rootPath,
      machineId: SEEDED_MACHINE_ID,
      tagPrefix: 'session-organization-tags',
    }));
  }
  return sessionIds;
}

async function expectAssignedTagLabels(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  labels: readonly string[];
}>): Promise<void> {
  await expect.poll(
    () => readSessionTagLabelsFromOrganizationSnapshot(params),
    { timeout: 60_000 },
  ).toEqual([...params.labels].sort((left, right) => left.localeCompare(right)));
}

async function expectRowsVisible(page: Page, sessionIds: readonly string[]): Promise<void> {
  for (const sessionId of sessionIds) {
    await expect(page.getByTestId(testIds.row(sessionId))).toHaveCount(1, { timeout: 120_000 });
  }
}

async function openSessionTagMenu(page: Page, sessionId: string): Promise<void> {
  const row = page.getByTestId(testIds.row(sessionId));
  await expect(row).toHaveCount(1, { timeout: 120_000 });
  const tagAction = sessionListRowControl(page, { serverId: rowServerId, sessionId }, testIds.rowTagAction);
  // The row's actions follow the pointer, and a closing menu can take the hover away: come back to the row.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await row.hover({ timeout: 5_000 });
    await tagAction.click({ timeout: 5_000 });
    await expect(page.locator('input[placeholder^="Add or search tag"]')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
}

async function reloadSessionList(page: Page, uiBaseUrl: string): Promise<void> {
  await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 300_000);
  await waitForInitialAppUi({ page, timeoutMs: 180_000 });
}

test.describe('ui e2e: session organization tags', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-organization-tags-suite');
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
      extraEnv: PLAIN_ACCOUNT_SERVER_ENV,
    });

    token = await createPlainAccountToken(server.baseUrl);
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

  test('creates, persists, filters, and removes a server-backed session tag assignment', async ({ page }) => {
    test.setTimeout(720_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');

    const [taggedSessionId, untaggedSessionId] = await seedSessions({
      baseUrl: server.baseUrl,
      token,
      count: 2,
    });
    const tagLabel = `ui-e2e-tag-${run.runId}`;

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });
    await expectRowsVisible(page, [taggedSessionId, untaggedSessionId]);

    await openSessionTagMenu(page, taggedSessionId);
    await page.locator('input[placeholder^="Add or search tag"]').fill(tagLabel);
    await page.getByTestId(testIds.createTagOption).click();
    await expectAssignedTagLabels({
      baseUrl: server.baseUrl,
      token,
      sessionId: taggedSessionId,
      labels: [tagLabel],
    });

    await reloadSessionList(page, uiBaseUrl);
    await expectRowsVisible(page, [taggedSessionId, untaggedSessionId]);

    // The filter menu's search finds a tag by its name and keeps the menu open.
    await page.getByTestId(testIds.searchToggle).filter({ visible: true }).click();
    await page.getByTestId(testIds.filterTrigger).filter({ visible: true }).click();
    const filterSearch = page.locator('input:focus');
    await expect(filterSearch).toBeVisible({ timeout: 60_000 });
    await filterSearch.fill(tagLabel);
    const tagChoice = page.getByRole('menuitemcheckbox').filter({ hasText: tagLabel });
    await tagChoice.click();
    await expect(page.getByTestId(testIds.row(taggedSessionId))).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId(testIds.row(untaggedSessionId))).toHaveCount(0, { timeout: 60_000 });

    await tagChoice.click();
    await expectRowsVisible(page, [taggedSessionId, untaggedSessionId]);
    await page.keyboard.press('Escape');
    await expect(tagChoice).toHaveCount(0);
    await expectRowsVisible(page, [taggedSessionId, untaggedSessionId]);

    await openSessionTagMenu(page, taggedSessionId);
    await page.locator('[data-testid^="session-tags-menu-item:"][data-part="row"]').filter({ hasText: tagLabel }).click();
    await expectAssignedTagLabels({
      baseUrl: server.baseUrl,
      token,
      sessionId: taggedSessionId,
      labels: [],
    });

    await reloadSessionList(page, uiBaseUrl);
    await expectRowsVisible(page, [taggedSessionId, untaggedSessionId]);
  });
});
