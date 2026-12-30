import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import {
  createAccountAndReachConnectMachineState,
  gotoDomContentLoadedWithPathFallback,
  gotoDomContentLoadedWithRetries,
  normalizeLoopbackBaseUrl,
} from '../../src/testkit/uiE2e/pageNavigation';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { createSession, fetchSessionsV2 } from '../../src/testkit/sessions';
import { fetchJson } from '../../src/testkit/http';
import { postPlainUiTextMessage } from '../../src/testkit/sessionHandoffUiMessages';
import {
  appendBrowserDiagnostics,
  collectBrowserDiagnostics,
} from '../../src/testkit/uiE2e/browserDiagnostics';

test.use(secretBearingBrowserCapturePolicy);

import { sessionListOccurrenceId, sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';
import { createPlainSession, resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const DIFF_SYNTAX_TOGGLE_ID = 'settings-feature-toggle-files.diffSyntaxHighlighting';

async function createAccountWithoutDaemon(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
}>): Promise<void> {
  await gotoDomContentLoadedWithPathFallback(params.page, `${params.uiBaseUrl}/`, '/', 120_000);
  await waitForInitialAppUi({ page: params.page, timeoutMs: 420_000 });
  await createAccountIfNeeded(params.page);
}

async function createAccountIfNeeded(page: Page): Promise<void> {
  await createAccountAndReachConnectMachineState({ page });
}

async function addAndEnterSecondaryHome(page: Page, uiBaseUrl: string, server: StartedServer): Promise<void> {
  await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/settings/server`, '/settings/server', 120_000);
  const addMenu = page.getByTestId('settings.homes.addMenu.trigger').filter({ visible: true });
  await expect(addMenu).toBeVisible({ timeout: 60_000 });
  await addMenu.click();
  await page.getByTestId('dropdown-option-home').click();
  await page.getByTestId('add-home-sheet.choice:direct').click();
  await page.getByTestId('already-use-happier.home-address').fill(server.baseUrl);
  const primary = page.getByTestId('add-home-sheet.primary');
  await primary.click();
  const newAccount = page.getByTestId('welcome-way-new-account');
  await expect(newAccount).toBeVisible({ timeout: 60_000 });
  await newAccount.click();
  await primary.click();
  const open = page.getByTestId('add-home.open-home');
  await expect(open).toBeVisible({ timeout: 60_000 });
  await open.click();
  await expect(open).toBeHidden({ timeout: 60_000 });
}

async function switchToPrimaryHome(page: Page, uiBaseUrl: string, server: StartedServer): Promise<void> {
  const id = await resolveCanonicalServerIdForUi(server.baseUrl);
  await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/settings/server`, '/settings/server', 120_000);
  const row = page.getByTestId(`settings.homes.row.${id}`).filter({ visible: true });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.click();
  const select = page.getByTestId('settings.homes.home.switch');
  await expect(select).toBeVisible({ timeout: 60_000 });
  await select.click();
  await expect(page.getByTestId('settings.homes.home.header')).toContainText('In use here', { timeout: 60_000 });
}

function deriveServerIdFromUrl(serverUrl: string): string {
  const normalized = serverUrl.trim();
  const parsed = new URL(normalized);
  const port = parsed.port ? `-${parsed.port}` : '';
  const base = `${parsed.hostname.toLowerCase()}${port}`;
  return base.replace(/[^a-z0-9._-]/g, '_').replace(/_+/g, '_') || 'custom';
}

/**
 * Collects the account access tokens the production UI persisted for its
 * authenticated Homes. Credential records live under `auth_credentials*` keys
 * whose exact spelling varies by server scope and storage-scope suffix, so the
 * scan accepts every key in that namespace and the caller disambiguates tokens
 * by probing each Home through its real HTTP boundary instead of replicating
 * the storage key derivation here.
 */
async function collectAuthTokensFromBrowserStorage(page: Page): Promise<string[]> {
  return await page.evaluate(() => {
    const tokens = new Set<string>();
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key || !key.startsWith('auth_credentials')) continue;
      try {
        const parsed = JSON.parse(window.localStorage.getItem(key) ?? '') as { token?: unknown };
        if (typeof parsed.token === 'string' && parsed.token.trim()) tokens.add(parsed.token.trim());
      } catch {
        // Malformed or unrelated credential-shaped entry; keep scanning.
      }
    }
    return [...tokens];
  });
}

async function resolveServerAccountToken(page: Page, server: StartedServer): Promise<string> {
  const candidates = await collectAuthTokensFromBrowserStorage(page);
  for (const token of candidates) {
    try {
      await fetchSessionsV2(server.baseUrl, token, { limit: 1 });
      return token;
    } catch {
      // Token belongs to another Home or is not authenticated there.
    }
  }
  throw new Error(`no browser-stored account token authenticates against ${server.baseUrl}`);
}

async function listServerSessionIds(server: StartedServer, token: string): Promise<string[]> {
  return (await fetchSessionsV2(server.baseUrl, token, { limit: 50 })).sessions.map((session) => session.id);
}

type HomeSearchHit = Readonly<{
  sessionId: string;
  seqFrom: number;
  seqTo: number;
  summary: string;
}>;

async function searchHomeTranscript(
  server: StartedServer,
  token: string,
  query: string,
): Promise<readonly HomeSearchHit[]> {
  const response = await fetchJson<{ ok?: boolean; hits?: HomeSearchHit[] }>(`${server.baseUrl}/v1/home/search`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ v: 1, query, scope: { type: 'global' }, mode: 'auto' }),
    timeoutMs: 15_000,
  });
  if (response.status !== 200 || response.data?.ok !== true || !Array.isArray(response.data.hits)) return [];
  return response.data.hits;
}

async function expectDiffSyntaxToggleChecked(page: Page, uiBaseUrl: string, checked: boolean): Promise<void> {
  await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/features?happier_hmr=0`, 180_000);
  const toggle = page.getByTestId(DIFF_SYNTAX_TOGGLE_ID);
  await expect(toggle).toHaveCount(1, { timeout: 60_000 });
  if (checked) {
    await expect(toggle).toBeChecked({ timeout: 60_000 });
  } else {
    await expect(toggle).not.toBeChecked({ timeout: 60_000 });
  }
}

test.describe('ui e2e: server/account scoped settings', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('settings-server-account-scope-suite');

  let primaryServer: StartedServer | null = null;
  let secondaryServer: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let secondaryServerPort: number | null = null;

  /** Same address and data every time, so a stopped Home can come back. */
  const startSecondaryHome = (dataDirMode?: 'reuse-existing') => startServerLight({
    testDir: resolve(join(suiteDir, 'secondary-server')),
    dbProvider: 'sqlite',
    dataDirMode,
    __portAllocator: async () => secondaryServerPort!,
    extraEnv: {
      HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
      HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home',
    },
  });

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-settings-scope-${run.runId}`,
    };

    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(suiteDir, { recursive: true });

    primaryServer = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
        HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home',
      },
    });

    secondaryServerPort = await reserveAvailablePort();
    secondaryServer = await startSecondaryHome();

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...uiWebEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: primaryServer.baseUrl,
      },
      skipWorkspacePrebuild: process.env.HAPPIER_E2E_SKIP_UI_WORKSPACE_PREBUILD === '1',
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await secondaryServer?.stop().catch(() => {});
    await primaryServer?.stop().catch(() => {});
  });

  test('keeps two persisted Homes isolated through scoped Universal Search, group focus, one-Home offline, and reconnect', async ({ page }) => {
    test.setTimeout(720_000);
    if (!primaryServer || !secondaryServer || !secondaryServerPort || !uiBaseUrl) {
      throw new Error('missing server/ui fixtures');
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await createAccountWithoutDaemon({ page, uiBaseUrl });
    const primaryServerId = deriveServerIdFromUrl(primaryServer.baseUrl);
    const primaryRowServerId = await resolveCanonicalServerIdForUi(primaryServer.baseUrl);
    const secondaryRowServerId = await resolveCanonicalServerIdForUi(secondaryServer.baseUrl);

    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/features?happier_hmr=0`, 180_000);
    const primaryToggle = page.getByTestId(DIFF_SYNTAX_TOGGLE_ID);
    await expect(primaryToggle).toHaveCount(1, { timeout: 60_000 });
    await expect(primaryToggle).toBeChecked({ timeout: 60_000 });
    await primaryToggle.click();
    await expect(primaryToggle).not.toBeChecked({ timeout: 60_000 });

    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
    await page.getByTestId('server-settings-add-server-toggle').click();
    await page.getByTestId('server-settings-add-url-input').fill(secondaryServer.baseUrl);
    await page.getByTestId('server-settings-add-name-input').fill('Settings Scope B');
    await page.getByTestId('server-settings-add-confirm').click();
    const continueSwitch = page.getByRole('button', { name: 'Continue' });
    await expect(continueSwitch).toHaveCount(1, { timeout: 60_000 });
    await continueSwitch.click();
    await waitForInitialAppUi({ page, timeoutMs: 420_000 });
    await createAccountIfNeeded(page);
    const secondaryServerId = deriveServerIdFromUrl(secondaryServer.baseUrl);

    await expectDiffSyntaxToggleChecked(page, uiBaseUrl, true);

    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
    await expect(page.getByTestId(`saved-server-switch-${primaryServerId}`)).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId(`saved-server-switch-${primaryServerId}`).click();
    await expectDiffSyntaxToggleChecked(page, uiBaseUrl, false);

    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
    await page.getByRole('button', { name: /Add Relay Group/ }).click();
    await page.getByPlaceholder('My Relay Group').fill('Home A + B');
    await page.getByRole('button', { name: /Settings Scope B/ }).click();
    await page.getByRole('button', { name: 'Save group' }).click();
    await expect(page.getByText('Home A + B', { exact: true })).toHaveCount(1, { timeout: 60_000 });

    // Seed one real session per Home through the canonical testkit HTTP boundary
    // (`POST /v1/sessions`), attributed to the account the production UI created
    // on that Home. Tokens come from the browser storage the UI itself wrote and
    // are disambiguated per Home by authenticating against each server.
    const primaryAccountToken = await resolveServerAccountToken(page, primaryServer);
    const secondaryAccountToken = await resolveServerAccountToken(page, secondaryServer);
    const primarySession = await createSession(primaryServer.baseUrl, primaryAccountToken);
    const secondarySession = await createSession(secondaryServer.baseUrl, secondaryAccountToken);

    // J09-10: put a unique canonical plaintext transcript row on Home B, then
    // wait on the real Home route until Lane 07's derived index publishes it.
    const searchWitness = `secondary-home-search-${run.runId}`;
    await postPlainUiTextMessage({
      baseUrl: secondaryServer.baseUrl,
      token: secondaryAccountToken,
      sessionId: secondarySession.sessionId,
      text: searchWitness,
      localId: `universal-search-${run.runId}`,
    });
    let secondarySearchHit: HomeSearchHit | undefined;
    await expect.poll(async () => {
      secondarySearchHit = (await searchHomeTranscript(
        secondaryServer!,
        secondaryAccountToken,
        searchWitness,
      )).find((hit) => hit.sessionId === secondarySession.sessionId && hit.summary.includes(searchWitness));
      return secondarySearchHit !== undefined;
    }, {
      message: 'Home B search index should publish the canonical transcript row',
      timeout: 120_000,
    }).toBe(true);
    expect(await searchHomeTranscript(primaryServer, primaryAccountToken, searchWitness)).toEqual([]);

    // Server-side attribution: each Home owns exactly its own seeded session.
    expect(await listServerSessionIds(primaryServer, primaryAccountToken)).toEqual([primarySession.sessionId]);
    expect(await listServerSessionIds(secondaryServer, secondaryAccountToken)).toEqual([secondarySession.sessionId]);

    const browserDiagnostics = collectBrowserDiagnostics({ page });
    try {
      // Home A remains focused immediately before opening the one production
      // Universal Search surface. Its scoped setting is a visible focus witness.
      await expectDiffSyntaxToggleChecked(page, uiBaseUrl, false);
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 180_000);
      const searchButton = page.getByTestId('sessions-search-all-button');
      await expect(searchButton).toBeVisible({ timeout: 120_000 });

      // A 640 CSS-pixel viewport represents a 1280-pixel window at 200% browser
      // zoom. The modal keeps its controls inside the viewport and exposes the
      // canonical dialog/input/button semantics; Escape returns focus.
      await page.setViewportSize({ width: 640, height: 450 });
      await searchButton.focus();
      await searchButton.click();
      const dialog = page.getByRole('dialog');
      const modal = page.getByTestId('universal-search:modal');
      const searchInput = page.getByTestId('selection-list:header:input');
      await expect(dialog).toHaveAttribute('aria-modal', 'true');
      await expect(modal).toBeVisible();
      await expect(searchInput).toBeFocused();
      await expect(page.getByTestId('universal-search:scope')).toBeVisible();
      await expect(page.getByTestId('universal-search:close')).toBeVisible();
      const modalBounds = await modal.boundingBox();
      expect(modalBounds).not.toBeNull();
      expect(modalBounds!.x).toBeGreaterThanOrEqual(0);
      expect(modalBounds!.x + modalBounds!.width).toBeLessThanOrEqual(640);
      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);
      await expect(searchButton).toBeFocused();

      await page.setViewportSize({ width: 1440, height: 900 });
      await searchButton.click();
      await page.getByTestId('universal-search:scope').click();
      await page.getByRole('option', { name: 'Settings Scope B', exact: true }).click();
      await expect(page.getByTestId('universal-search:scope')).toHaveAttribute('aria-label', 'Settings Scope B');
      await searchInput.fill(searchWitness);

      const exactSearchHit = secondarySearchHit!;
      const result = page.getByTestId(
        `universal-search:option:transcript:${secondarySession.sessionId}:${exactSearchHit.seqFrom}:${exactSearchHit.seqTo}`,
      );
      await expect(result).toBeVisible({ timeout: 120_000 });
      await result.click();
      await expect(page).toHaveURL(new RegExp(`/session/${secondarySession.sessionId}(?:[/?#]|$)`), { timeout: 120_000 });

      // Activating Home B's exact result switches through the established
      // transcript path. Home A's persisted credential and scoped state remain
      // intact and can be resumed without another authentication ceremony.
      await expectDiffSyntaxToggleChecked(page, uiBaseUrl, true);
      await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
      await page.getByTestId(`saved-server-switch-${primaryServerId}`).click();
      await expectDiffSyntaxToggleChecked(page, uiBaseUrl, false);
      expect(await listServerSessionIds(primaryServer, primaryAccountToken)).toEqual([primarySession.sessionId]);
    } catch (error) {
      throw appendBrowserDiagnostics(error, browserDiagnostics());
    }

    // UI projection: the focused A runtime projects A's row while the secondary
    // (non-focused) Home runtime projects B's row in the same session list.
    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 180_000);
    await expect(page.getByTestId(sessionListRowTestId(primaryRowServerId, primarySession.sessionId))).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId(sessionListRowTestId(secondaryRowServerId, secondarySession.sessionId))).toHaveCount(1, { timeout: 120_000 });

    await secondaryServer.stop();
    secondaryServer = null;

    // A stays interactive with B offline: its session row remains visible and
    // its scoped setting remains writable.
    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 180_000);
    await expect(page.getByTestId(sessionListRowTestId(primaryRowServerId, primarySession.sessionId))).toHaveCount(1, { timeout: 120_000 });

    await expectDiffSyntaxToggleChecked(page, uiBaseUrl, false);
    const primaryToggleWhileSecondaryOffline = page.getByTestId(DIFF_SYNTAX_TOGGLE_ID);
    await primaryToggleWhileSecondaryOffline.click();
    await expect(primaryToggleWhileSecondaryOffline).toBeChecked({ timeout: 60_000 });

    secondaryServer = await startSecondaryHome('reuse-existing');

    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
    await expect(page.getByTestId(`saved-server-row-${primaryServerId}`)).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId(`saved-server-row-${secondaryServerId}`)).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByText('Home A + B', { exact: true })).toHaveCount(1, { timeout: 60_000 });

    // Reconnect on the same URL/data re-projects each Home's session exactly
    // once: no duplicate rows in the list and no duplicated session rows on
    // either server.
    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 180_000);
    await expect(page.getByTestId(sessionListRowTestId(primaryRowServerId, primarySession.sessionId))).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId(sessionListRowTestId(secondaryRowServerId, secondarySession.sessionId))).toHaveCount(1, { timeout: 120_000 });
    expect(await listServerSessionIds(primaryServer, primaryAccountToken)).toEqual([primarySession.sessionId]);
    expect(await listServerSessionIds(secondaryServer, secondaryAccountToken)).toEqual([secondarySession.sessionId]);

    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
    await page.getByTestId(`saved-server-switch-${secondaryServerId}`).click();
    await expectDiffSyntaxToggleChecked(page, uiBaseUrl, true);

    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
    await page.getByTestId(`saved-server-switch-${primaryServerId}`).click();
    await expectDiffSyntaxToggleChecked(page, uiBaseUrl, true);
  });

  test('two saved Homes make no HTTP requests during a quiet minute', async ({ page }) => {
    test.setTimeout(720_000);
    if (!primaryServer || !secondaryServer || !uiBaseUrl) throw new Error('missing server/ui fixtures');

    const primary = primaryServer;
    const secondary = secondaryServer;
    const baseUrl = uiBaseUrl;
    await page.setViewportSize({ width: 1440, height: 900 });
    await createAccountWithoutDaemon({ page, uiBaseUrl: baseUrl });
    const seed = async (server: StartedServer, title: string) => {
      await createPlainSession({
        baseUrl: server.baseUrl,
        token: await resolveServerAccountToken(page, server),
        title,
        rootPath: join(suiteDir, 'project'),
        machineId: 'quiet-home-fixture',
        tagPrefix: 'quiet-home',
      });
    };
    await seed(primary, 'Quiet Home A');
    await addAndEnterSecondaryHome(page, baseUrl, secondary);
    await seed(secondary, 'Quiet Home B');
    await gotoDomContentLoadedWithRetries(page, `${baseUrl}/?happier_hmr=0`, 180_000);
    await expect(page.getByRole('button', { name: /^Quiet Home B\b/ }).filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });

    await switchToPrimaryHome(page, baseUrl, primary);
    await gotoDomContentLoadedWithRetries(page, `${baseUrl}/?happier_hmr=0`, 180_000);
    await expect(page.getByRole('button', { name: /^Quiet Home A\b/ }).filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
    await expect(page.getByRole('button', { name: /^Quiet Home B\b/ }).filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });

    // Exclude the initial projection and connection setup. Engine.IO WebSocket
    // heartbeats are outside this HTTP assertion.
    await sleep(60_000);
    const origins = new Set([new URL(primary.baseUrl).origin, new URL(secondary.baseUrl).origin]);
    const requests: string[] = [];
    const observe = (request: import('@playwright/test').Request) => {
      const url = new URL(request.url());
      if (origins.has(url.origin)) requests.push(`${request.method()} ${url.origin}${url.pathname}`);
    };
    page.on('request', observe);
    try {
      await sleep(60_000);
      expect(requests, 'HTTP requests to either Home after the Session list settles').toEqual([]);
    } finally {
      page.off('request', observe);
    }
  });

  test('two Homes with 300 Sessions list together, page to the oldest, and go on when one Home is off', async ({ page }) => {
    test.setTimeout(900_000);
    if (!primaryServer || !secondaryServer || !uiBaseUrl) throw new Error('missing server/ui fixtures');
    const primary = primaryServer;
    const baseUrl = uiBaseUrl;
    const perHome = 150;

    await page.setViewportSize({ width: 1440, height: 900 });
    await createAccountWithoutDaemon({ page, uiBaseUrl: baseUrl });
    await addAndEnterSecondaryHome(page, baseUrl, secondaryServer);
    await switchToPrimaryHome(page, baseUrl, primary);
    const readHome = async (server: StartedServer) => ({
      serverId: await resolveCanonicalServerIdForUi(server.baseUrl),
      baseUrl: server.baseUrl,
      token: await resolveServerAccountToken(page, server),
    });
    const homes = [await readHome(primary), await readHome(secondaryServer)] as const;

    // No open App: Sessions that arrive live would be listed without reading a page.
    await page.goto('about:blank');
    const seedBoth = (name: string) => Promise.all(homes.map(async (home, index) => ({
      serverId: home.serverId,
      sessionId: await createPlainSession({
        baseUrl: home.baseUrl,
        token: home.token,
        title: `Home ${index + 1} ${name}`,
        rootPath: join(suiteDir, 'project'),
        machineId: 'two-homes-fixture',
        tagPrefix: 'two-homes',
      }),
    })));
    const [oldestA, oldestB] = await seedBoth('oldest');
    for (let index = 0; index < perHome - 2; index += 4) {
      await Promise.all(Array.from({ length: 4 }, (_, offset) => seedBoth(`Session ${index + offset}`)));
    }
    const [newestA, newestB] = await seedBoth('newest');

    const library = page.getByTestId('sessions-library');
    type Seeded = Readonly<{ serverId: string; sessionId: string }>;
    const homeRow = (row: Seeded) => page.getByTestId(sessionListRowTestId(row.serverId, row.sessionId)).filter({ visible: true });
    const libraryRow = (row: Seeded) => library.getByTestId(`sessions-library-row:${sessionListOccurrenceId(row.serverId, row.sessionId)}`);
    const next = library.getByTestId('sessions-library:continue');
    const retry = library.getByTestId('sessions-library:retry');
    const openHome = () => gotoDomContentLoadedWithRetries(page, `${baseUrl}/?happier_hmr=0`, 180_000);
    const openAllSessions = async () => {
      await gotoDomContentLoadedWithRetries(page, `${baseUrl}/sessions?happier_hmr=0`, 180_000);
      await library.getByTestId('sessions-library:tab:all').click({ timeout: 120_000 });
      await expect(libraryRow(newestA)).toBeVisible({ timeout: 60_000 });
    };
    // Only the rows near the viewport are drawn, so follow the pages down as a person does.
    const continueTo = async (row: Seeded) => {
      await library.hover();
      await expect(async () => {
        if (await next.isVisible()) await next.click();
        await page.mouse.wheel(0, 100_000);
        await expect(libraryRow(row)).toBeVisible({ timeout: 1_000 });
      }).toPass({ timeout: 120_000 });
    };

    await test.step('Home and Sessions show the work of both Homes', async () => {
      await openHome();
      await expect(homeRow(newestA).first()).toBeVisible({ timeout: 120_000 });
      // The side list groups by Home: the second Home follows the rows of the first.
      await homeRow(newestA).first().hover();
      // A page that arrives meanwhile can move it above the window: then look through the list again.
      await expect(async () => {
        await page.mouse.wheel(0, -100_000);
        await expect(async () => {
          await page.mouse.wheel(0, 500);
          await expect(homeRow(newestB).first()).toBeInViewport({ timeout: 1_000 });
        }).toPass({ timeout: 20_000 });
      }).toPass({ timeout: 120_000 });
      await openAllSessions();
      await expect(libraryRow(newestB)).toBeVisible({ timeout: 60_000 });
      await expect(retry).toBeHidden();
    });

    await test.step('The next pages reach the oldest Session of each Home', async () => {
      await expect(next).toBeEnabled({ timeout: 60_000 });
      await next.scrollIntoViewIfNeeded();
      await expect(libraryRow(oldestA)).toBeHidden();
      await expect(libraryRow(oldestB)).toBeHidden();
      await continueTo(oldestA);
      await continueTo(oldestB);
    });

    await secondaryServer.stop();
    secondaryServer = null;
    await test.step('With one Home off, Sessions says so and the other Home pages on', async () => {
      await openHome();
      await expect(homeRow(newestA).first()).toBeVisible({ timeout: 120_000 });
      await openAllSessions();
      await continueTo(oldestA);
      await expect(retry).toBeInViewport({ timeout: 60_000 });
    });

    secondaryServer = await startSecondaryHome('reuse-existing');
    await test.step('When the Home is back, Retry lists its Sessions again', async () => {
      // The App may reconnect by itself first; then there is nothing left to retry.
      await expect(async () => {
        if (await retry.isVisible()) await retry.click();
        await expect(retry).toBeHidden({ timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      await page.mouse.wheel(0, -100_000);
      await expect(libraryRow(newestB)).toBeVisible({ timeout: 60_000 });
    });
  });
});
