import { expect, test, type Locator, type Page } from '@playwright/test';

import { createTestAuth } from '../../src/testkit/auth';
import { registerMachineIdentity } from '../../src/testkit/machineIdentity';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionsV2 } from '../../src/testkit/sessions';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { seedDismissedPendingSetupIntent } from '../../src/testkit/uiE2e/pendingSetupIntent';
import {
  resolveCanonicalServerIdForUi,
  createPlainSession,
  readVisibleSessionRowOrder,
} from '../../src/testkit/uiE2e/sessionFoldersDrag';
import {
  fetchSessionOrganizationSnapshot,
  readPinnedSessionIdsFromOrganizationSnapshot,
} from '../../src/testkit/uiE2e/sessionOrganization';
import { buildCredentialsAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

import { sessionListOccurrenceId, sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';

test.use(secretBearingBrowserCapturePolicy);

let rowServerId: string;
const rowTestId = (sessionId: string) => sessionListRowTestId(rowServerId, sessionId);

const run = createRunDirs({ runLabel: 'ui-e2e-session-list-multi-select-actions' });

const SEEDED_MACHINE_ID = 'seeded-session-list-multi-select-machine';
const SESSION_CREATE_TIMESTAMP_SEPARATION_MS = 35;
const STORAGE_SCOPE = `e2e-session-list-multi-select-${run.runId}`;

const testIds = {
  row: rowTestId,
  selectionCheckbox: (sessionId: string) => `session-list-selection-checkbox-${sessionListOccurrenceId(rowServerId, sessionId)}`,
  selectionActionBar: 'session-list-selection-action-bar',
  selectionCount: 'session-list-selection-count',
  selectionProgress: 'session-list-selection-progress',
  selectionResult: 'session-list-selection-result',
  selectionCancel: 'session-list-selection-cancel',
  selectionAction: (actionId: string) => `session-list-selection-action-${safeActionId(actionId)}`,
  selectionConfirm: (actionId: string) => `session-list-selection-confirm-${safeActionId(actionId)}`,
} as const;

type Deferred = Readonly<{
  promise: Promise<void>;
  resolve: () => void;
}>;

function createDeferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

function safeActionId(actionId: string): string {
  const stableActionId = actionId.startsWith('ui.') ? actionId.slice(3) : actionId;
  return stableActionId.replace(/[^a-zA-Z0-9_-]+/g, '-');
}

async function pauseForDistinctCreatedAt(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SESSION_CREATE_TIMESTAMP_SEPARATION_MS));
}

async function expectPinnedSessions(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionIds: readonly string[];
}>): Promise<void> {
  await expect.poll(async () => {
    const snapshot = await fetchSessionOrganizationSnapshot({
      baseUrl: params.baseUrl,
      token: params.token,
      request: {
        includeFolders: false,
        includeTags: false,
        includeLabels: false,
      },
    });
    const pinnedSessionIds = new Set(readPinnedSessionIdsFromOrganizationSnapshot(snapshot));
    return params.sessionIds.every((sessionId) => pinnedSessionIds.has(sessionId));
  }, { timeout: 60_000 }).toBe(true);
}

async function expectRowsVisible(page: Page, sessionIds: readonly string[]): Promise<void> {
  for (const sessionId of sessionIds) {
    await expect(page.getByTestId(testIds.row(sessionId))).toHaveCount(1, { timeout: 120_000 });
  }
}

async function readVisibleOrderForSeededSessions(page: Page, sessionIds: readonly string[]): Promise<string[]> {
  const expectedIds = new Set(sessionIds);
  await expect.poll(async () => {
    const visibleOrder = await readVisibleSessionRowOrder(page, { serverId: rowServerId, sessionIds });
    return visibleOrder.filter((sessionId) => expectedIds.has(sessionId));
  }, { timeout: 120_000 }).toHaveLength(sessionIds.length);

  const visibleOrder = await readVisibleSessionRowOrder(page, { serverId: rowServerId, sessionIds });
  return visibleOrder.filter((sessionId) => expectedIds.has(sessionId));
}

async function seedSessions(params: Readonly<{
  baseUrl: string;
  token: string;
  count: number;
  titlePrefix: string;
}>): Promise<string[]> {
  const rootPath = repoRootDir();
  const sessionIds: string[] = [];
  for (let index = 0; index < params.count; index += 1) {
    if (index > 0) await pauseForDistinctCreatedAt();
    sessionIds.push(await createPlainSession({
      baseUrl: params.baseUrl,
      token: params.token,
      title: `${params.titlePrefix} ${index + 1}`,
      rootPath,
      machineId: SEEDED_MACHINE_ID,
      tagPrefix: 'session-list-multi-select',
    }));
  }
  return sessionIds;
}

async function expectSelectionCount(page: Page, count: number): Promise<void> {
  await expect(page.getByTestId(testIds.selectionActionBar)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId(testIds.selectionCount)).toHaveAttribute('data-selected-count', String(count), {
    timeout: 60_000,
  });
}

async function enterSelectionFromRow(page: Page, sessionId: string): Promise<void> {
  await page.getByTestId(testIds.row(sessionId)).click({ button: 'right' });
  await page.getByText('Select', { exact: true }).filter({ visible: true }).first().click();
  await expectSelectionCount(page, 1);
}

function normalizeSelectedState(value: string | null): boolean | null {
  if (value === 'true' || value === 'checked' || value === 'selected') return true;
  if (value === 'false' || value === 'unchecked' || value === 'unselected') return false;
  return null;
}

async function readSelectionControlState(locator: Locator): Promise<boolean | null> {
  const value = await locator.evaluate((element) => (
    element.getAttribute('aria-checked')
    ?? element.getAttribute('data-selected')
    ?? element.getAttribute('data-state')
  ));
  return normalizeSelectedState(value);
}

async function expectSessionSelectionState(page: Page, sessionId: string, selected: boolean): Promise<void> {
  const checkbox = page.getByTestId(testIds.selectionCheckbox(sessionId));
  await expect(checkbox).toHaveCount(1, { timeout: 60_000 });
  await expect.poll(
    async () => readSelectionControlState(checkbox),
    { timeout: 60_000 },
  ).toBe(selected);
}

async function clickSelectionAction(page: Page, actionId: string): Promise<void> {
  const action = page.getByTestId(testIds.selectionAction(actionId));
  await expect(action).toHaveCount(1, { timeout: 60_000 });
  await action.click();

  const confirm = page.getByTestId(testIds.selectionConfirm(actionId));
  const progress = page.getByTestId(testIds.selectionProgress);
  const result = page.getByTestId(testIds.selectionResult);
  await expect(confirm.or(progress).or(result).first()).toBeAttached({ timeout: 60_000 });
  if (await confirm.isVisible()) {
    await expect(confirm).toBeEnabled({ timeout: 60_000 });
    await confirm.click();
  }
}

async function expectBulkResult(params: Readonly<{
  page: Page;
  actionId: string;
  succeeded: number;
  failed?: number;
  skipped?: number;
}>): Promise<void> {
  const result = params.page.getByTestId(testIds.selectionResult);
  await expect(result).toHaveAttribute('data-action-id', params.actionId, { timeout: 60_000 });
  await expect(result).toHaveAttribute('data-succeeded-count', String(params.succeeded), { timeout: 60_000 });
  await expect(result).toHaveAttribute('data-failed-count', String(params.failed ?? 0), { timeout: 60_000 });
  await expect(result).toHaveAttribute('data-skipped-count', String(params.skipped ?? 0), { timeout: 60_000 });
}

/** The bar stays after an action (the selection survives it), so leaving is the bar's own ✕. */
async function exitSelection(page: Page): Promise<void> {
  await page.getByTestId(testIds.selectionCancel).click();
  await expect(page.getByTestId(testIds.selectionActionBar)).toHaveCount(0, { timeout: 60_000 });
}

test.describe('ui e2e: session list multi-select actions', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-list-multi-select-actions-suite');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let uiHomeUrl: string;
  let token: string | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    });

    uiHomeUrl = server.baseUrl;
    const auth = await createTestAuth(server.baseUrl, { allowPlain: true });
    if ('accountMachineKey' in auth) throw new Error('Multiselect requires a Plain fixture Account');
    token = auth.token;
    await registerMachineIdentity({
      baseUrl: server.baseUrl,
      token,
      machineId: SEEDED_MACHINE_ID,
      metadata: 'session-list-multi-select-machine',
    });

    rowServerId = await resolveCanonicalServerIdForUi(uiHomeUrl);

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: uiHomeUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: STORAGE_SCOPE,
        HAPPIER_E2E_UI_WEB_MODE: process.env.HAPPIER_E2E_UI_WEB_MODE ?? 'export',
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  async function openSeededHome(page: Page, appUrl: string, accountToken: string): Promise<void> {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedDismissedPendingSetupIntent(page, STORAGE_SCOPE);
    await installAuthBootstrapStorageSnapshot(page, buildCredentialsAuthBootstrapStorageSnapshot({
      serverUrl: uiHomeUrl,
      serverIdentityId: rowServerId,
      storageScope: STORAGE_SCOPE,
      credentials: { token: accountToken },
    }));
    const url = new URL('/', appUrl);
    url.searchParams.set('server', uiHomeUrl);
    url.searchParams.set('happier_hmr', '0');
    await gotoDomContentLoadedWithRetries(page, url.href, 300_000);
    await expect(page.getByTestId('home-hub').filter({ visible: true })).toHaveCount(1, { timeout: 180_000 });
  }

  test('selects non-contiguous sessions with the row menu and checkboxes and pins them in one local batch', async ({ page }) => {
    test.setTimeout(720_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');

    const seededIds = await seedSessions({
      baseUrl: server.baseUrl,
      token,
      count: 3,
      titlePrefix: 'multi-select pin',
    });

    await openSeededHome(page, uiBaseUrl, token);
    await expectRowsVisible(page, seededIds);

    const visibleIds = await readVisibleOrderForSeededSessions(page, seededIds);
    const selectedIds = [visibleIds[0]!, visibleIds[2]!];
    await enterSelectionFromRow(page, selectedIds[0]!);
    await expectSessionSelectionState(page, selectedIds[0]!, true);

    await page.getByTestId(testIds.selectionCheckbox(selectedIds[1]!)).click();
    await expectSelectionCount(page, 2);
    await expectSessionSelectionState(page, selectedIds[0]!, true);
    await expectSessionSelectionState(page, selectedIds[1]!, true);

    await clickSelectionAction(page, 'ui.session.pin');
    await expectBulkResult({ page, actionId: 'ui.session.pin', succeeded: selectedIds.length });

    await expectPinnedSessions({
      baseUrl: server.baseUrl,
      token,
      sessionIds: selectedIds,
    });
    // The selection survives the action and the verbs re-derive, so a second action needs no reselect.
    await expectSelectionCount(page, selectedIds.length);
    await expect(page.getByTestId(testIds.selectionAction('ui.session.unpin'))).toHaveCount(1, { timeout: 60_000 });
    await exitSelection(page);
  });

  test('selects a Shift range and archives it with progress and result state @smoke', async ({ page }) => {
    test.setTimeout(720_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');

    const seededIds = await seedSessions({
      baseUrl: server.baseUrl,
      token,
      count: 4,
      titlePrefix: 'Fix account sign-in',
    });

    await openSeededHome(page, uiBaseUrl, token);
    await expectRowsVisible(page, seededIds);

    const visibleIds = await readVisibleOrderForSeededSessions(page, seededIds);
    const rangeIds = visibleIds.slice(1, 4);
    await enterSelectionFromRow(page, rangeIds[0]!);

    await page.getByTestId(testIds.row(rangeIds[rangeIds.length - 1]!)).click({ modifiers: ['Shift'] });
    await expectSelectionCount(page, rangeIds.length);
    for (const sessionId of rangeIds) {
      await expectSessionSelectionState(page, sessionId, true);
    }

    const archiveGate = createDeferred();
    const homeOrigin = new URL(uiHomeUrl).origin;
    const archiveUrl = (url: URL) => url.origin === homeOrigin && /^\/v2\/sessions\/[^/]+\/archive$/.test(url.pathname);
    const requestedIds = new Set<string>();
    await page.route(archiveUrl, async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        const sessionId = new URL(request.url()).pathname.split('/')[3]!;
        requestedIds.add(sessionId);
        await archiveGate.promise;
      }
      await route.continue();
    });

    try {
      await clickSelectionAction(page, 'ui.session.archive');
      const progress = page.getByTestId(testIds.selectionProgress);
      await expect(progress).toHaveAttribute('data-action-id', 'ui.session.archive', { timeout: 60_000 });
      await expect.poll(() => requestedIds.size, { timeout: 60_000 }).toBeGreaterThan(0);
      const pendingSessionId = requestedIds.values().next().value!;
      expect(rangeIds).toContain(pendingSessionId);
      await expect(page.getByTestId(rowTestId(pendingSessionId)))
        .toHaveAccessibleName(/archiving/i, { timeout: 60_000 });
      archiveGate.resolve();

      await expectBulkResult({ page, actionId: 'ui.session.archive', succeeded: rangeIds.length });
      expect(requestedIds).toEqual(new Set(rangeIds));
    } finally {
      archiveGate.resolve();
      await page.unrouteAll({ behavior: 'wait' });
    }

    const { sessions: archivedSessions } = await fetchSessionsV2(server.baseUrl, token, { archivedOnly: true });
    expect(new Set(archivedSessions.map(session => session.id))).toEqual(new Set(rangeIds));
    for (const sessionId of rangeIds) {
      await expect(page.getByTestId(testIds.row(sessionId))).toHaveCount(0, { timeout: 120_000 });
    }
    await expect(page.getByTestId(testIds.row(visibleIds[0]!))).toBeVisible();

    await exitSelection(page);
  });
});
