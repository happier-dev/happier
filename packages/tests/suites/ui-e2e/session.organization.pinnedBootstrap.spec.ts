import { test, expect, type Page, type Response } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createTestAuth } from '../../src/testkit/auth';
import { registerMachineIdentity } from '../../src/testkit/machineIdentity';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { buildCredentialsAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { seedDismissedPendingSetupIntent } from '../../src/testkit/uiE2e/pendingSetupIntent';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { resolveCanonicalServerIdForUi, createPlainSession } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import {
  fetchSessionOrganizationSnapshot,
  importSessionOrganization,
  readPinnedSessionIdsFromOrganizationSnapshot,
} from '../../src/testkit/uiE2e/sessionOrganization';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

import { sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';

test.use(secretBearingBrowserCapturePolicy);

let rowServerId: string;
const rowTestId = (sessionId: string) => sessionListRowTestId(rowServerId, sessionId);

const run = createRunDirs({ runLabel: 'ui-e2e-session-organization-pinned-bootstrap' });

const PINNED_SESSION_COUNT = 101;
const SEED_CONCURRENCY = 10;
const SEEDED_MACHINE_ID = 'seeded-session-organization-pinned-machine';
const STORAGE_SCOPE = `e2e-session-organization-pinned-${run.runId}`;

type SessionListCapture = Readonly<{
  url: string;
  sessionIds: readonly string[];
  hasCursor: boolean;
  hasPinnedSessionIdsParam: boolean;
}>;

type SessionListResponseBody = Readonly<{
  sessions?: ReadonlyArray<Readonly<{
    id?: unknown;
  }>>;
  /** The ordinary first page, when the filtered query carried it. */
  ordinary?: Readonly<{ sessionIds?: readonly unknown[] }>;
}>;

function sortKeyForIndex(index: number): string {
  return String(index + 1).padStart(8, '0');
}

function createSessionListCaptureCollector(page: Page): SessionListCapture[] {
  const captures: SessionListCapture[] = [];

  page.on('response', (response) => {
    void captureSessionListResponse({ response, captures });
  });

  return captures;
}

async function captureSessionListResponse(params: Readonly<{
  response: Response;
  captures: SessionListCapture[];
}>): Promise<void> {
  const url = params.response.url();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  const carriedByQuery = parsed.pathname === '/v2/sessions/query';
  if ((parsed.pathname !== '/v2/sessions' && !carriedByQuery) || !params.response.ok()) return;

  const body = await params.response.json().catch(() => null) as SessionListResponseBody | null;
  if (carriedByQuery && !body?.ordinary) return;
  const listedIds = carriedByQuery
    ? body?.ordinary?.sessionIds ?? []
    : body?.sessions?.map((session) => session.id) ?? [];
  const sessionIds = listedIds.filter((id): id is string => typeof id === 'string' && id.length > 0);

  params.captures.push({
    url,
    sessionIds,
    hasCursor: parsed.searchParams.has('cursor'),
    hasPinnedSessionIdsParam: parsed.searchParams.has('pinnedSessionIds'),
  });
}

async function seedSessions(params: Readonly<{
  baseUrl: string;
  token: string;
  count: number;
}>): Promise<string[]> {
  const rootPath = repoRootDir();
  const sessionIds = new Array<string>(params.count);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < params.count) {
      const index = nextIndex;
      nextIndex += 1;
      sessionIds[index] = await createPlainSession({
        baseUrl: params.baseUrl,
        token: params.token,
        title: `pinned bootstrap ${index + 1} ${run.runId}`,
        rootPath,
        machineId: SEEDED_MACHINE_ID,
        tagPrefix: 'session-organization-pinned-bootstrap',
      });
    }
  }

  await Promise.all(Array.from(
    { length: Math.min(SEED_CONCURRENCY, params.count) },
    () => worker(),
  ));
  return sessionIds;
}

async function expectInitialSessionListResponseContainsPinnedSessions(params: Readonly<{
  captures: readonly SessionListCapture[];
  pinnedSessionIds: readonly string[];
}>): Promise<void> {
  const pinnedSessionIdSet = new Set(params.pinnedSessionIds);

  await expect.poll(() => {
    const matching = params.captures.find((capture) => {
      if (capture.hasCursor || capture.hasPinnedSessionIdsParam) return false;
      const responseSessionIds = new Set(capture.sessionIds);
      for (const sessionId of pinnedSessionIdSet) {
        if (!responseSessionIds.has(sessionId)) return false;
      }
      return true;
    });
    return matching?.sessionIds.length ?? 0;
  }, { timeout: 180_000 }).toBeGreaterThanOrEqual(params.pinnedSessionIds.length);
}

async function expectNoSessionListRequestUsesPinnedIds(captures: readonly SessionListCapture[]): Promise<void> {
  await expect.poll(() => captures.some((capture) => capture.hasPinnedSessionIdsParam), {
    timeout: 5_000,
  }).toBe(false);
}

test.describe('ui e2e: session organization pinned bootstrap', () => {
  const suiteDir = run.testDir('session-organization-pinned-bootstrap-suite');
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
      extraEnv: {
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    });

    const auth = await createTestAuth(server.baseUrl, { allowPlain: true });
    if ('accountMachineKey' in auth) throw new Error('Pinned bootstrap requires a Plain fixture Account');
    token = auth.token;
    await registerMachineIdentity({
      baseUrl: server.baseUrl,
      token,
      machineId: SEEDED_MACHINE_ID,
      metadata: 'session-organization-pinned-bootstrap-machine',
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

  test('loads more than 100 server-backed pins in the pinned section from the initial session list response', async ({ page }) => {
    test.setTimeout(900_000);
    if (!server || !uiBaseUrl || !token) throw new Error('missing server/ui fixtures');

    const pinnedSessionIds = await seedSessions({
      baseUrl: server.baseUrl,
      token,
      count: PINNED_SESSION_COUNT,
    });

    await importSessionOrganization({
      baseUrl: server.baseUrl,
      token,
      request: {
        pins: pinnedSessionIds.map((sessionId, index) => ({
          sessionId,
          sortKey: sortKeyForIndex(index),
        })),
        folders: [],
        tags: [],
        tagAssignments: [],
        orderEntries: [],
        labels: [],
      },
    });

    const snapshot = await fetchSessionOrganizationSnapshot({
      baseUrl: server.baseUrl,
      token,
      request: {
        includeFolders: false,
        includeTags: false,
        includeLabels: false,
      },
    });
    expect(readPinnedSessionIdsFromOrganizationSnapshot(snapshot)).toHaveLength(PINNED_SESSION_COUNT);
    // The one session that is not pinned keeps the shared project's heading in the list, far below the pins.
    await seedSessions({ baseUrl: server.baseUrl, token, count: 1 });

    const initialListCaptures = createSessionListCaptureCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedDismissedPendingSetupIntent(page, STORAGE_SCOPE);
    await installAuthBootstrapStorageSnapshot(page, buildCredentialsAuthBootstrapStorageSnapshot({
      serverUrl: server.baseUrl,
      serverIdentityId: rowServerId,
      storageScope: STORAGE_SCOPE,
      credentials: { token },
    }));
    const homeUrl = new URL('/', uiBaseUrl);
    homeUrl.searchParams.set('server', server.baseUrl);
    homeUrl.searchParams.set('happier_hmr', '0');
    await gotoDomContentLoadedWithRetries(page, homeUrl.href, 300_000);
    await waitForInitialAppUi({ page, timeoutMs: 180_000 });

    await expectInitialSessionListResponseContainsPinnedSessions({
      captures: initialListCaptures,
      pinnedSessionIds,
    });
    await expectNoSessionListRequestUsesPinnedIds(initialListCaptures);
    await expect(page.getByTestId('session-list-header:pinned-v1')).toHaveCount(1, { timeout: 120_000 });
    const firstPin = page.getByTestId(rowTestId(pinnedSessionIds[0]));
    await expect(firstPin).toHaveCount(1, { timeout: 120_000 });
    await test.step('Go to project takes a pinned row to its project heading', async () => {
      const projectHeading = page.locator('[data-testid^="session-list-project-header:"]:not([data-testid$=":rollup"]):not([data-testid$=":highlight"])');
      const highlight = page.locator('[data-testid^="session-list-project-header:"][data-testid$=":highlight"]');
      await expect(projectHeading).toHaveCount(0);

      await firstPin.click({ button: 'right' });
      await page.getByTestId('dropdown-option-row_go-to-project').click();

      await expect(highlight).toBeVisible();
      await expect(projectHeading.first()).toBeInViewport();
      await expect(highlight).toHaveCount(0);
    });
    await test.step('the open session menu changes its list pin and copies information without developer mode', async () => {
      const sessionId = pinnedSessionIds[0];
      await page.goto(`${uiBaseUrl}/session/${sessionId}?serverId=${encodeURIComponent(rowServerId)}`, { waitUntil: 'domcontentloaded' });
      const menu = page.getByTestId('session-header-action-menu-trigger');
      await expect(menu).toBeVisible({ timeout: 60_000 });
      await menu.click();
      await page.getByTestId('dropdown-option-ui_session_unpin').click();
      const readPins = async () => readPinnedSessionIdsFromOrganizationSnapshot(await fetchSessionOrganizationSnapshot({
        baseUrl: server!.baseUrl, token: token!, request: { includeFolders: false, includeTags: false, includeLabels: false },
      }));
      await expect.poll(readPins).not.toContain(sessionId);
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await menu.click();
      await expect(page.getByTestId('dropdown-option-ui_session_pin')).toBeVisible();
      await page.getByTestId('dropdown-option-session_copy').click();
      await page.getByTestId('dropdown-option-session_copyDebugInformation').click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toContain(`Happier session ID: ${sessionId}`);
      await menu.click();
      await page.getByTestId('dropdown-option-ui_session_pin').click();
      await expect.poll(readPins).toContain(sessionId);
    });
  });
});
