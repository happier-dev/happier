import { test, expect, type Page } from '@playwright/test';
import { recordCanvasPngText } from '../../src/testkit/uiE2e/recordCanvasPngText';
import { createUsageWidgetPresets, flattenWidgetLayoutWidgetsV1, WidgetAreaPresetV1Schema, type UsageWidgetPresetId } from '@happier-dev/protocol/widgets';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import {
  UsageSourcesActionListV1Schema, UsageSourceResultV1Schema,
  type UsageSourceActionId, type UsageSourceActionInputById,
} from '@happier-dev/protocol/usage/usageSources';
import {
  USAGE_SOURCE_CONSENT_SET_ACTION_ID, USAGE_SOURCE_DISCOVER_ACTION_ID,
  USAGE_SOURCE_HISTORY_DELETE_ACTION_ID, USAGE_SOURCE_STOP_ACTION_ID,
} from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { usageViewReadyExpression } from '../../../../apps/stack/scripts/perf/journeys/usage.mjs';
import { createRunDirs } from '../../src/testkit/runDir';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { resolveTestDbProvider, startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { writeUsageEvent } from '../../src/testkit/usageAnalytics';
import {
  gotoDomContentLoadedWithRetries,
  normalizeLoopbackBaseUrl,
  waitForAuthenticatedRouteUi,
} from '../../src/testkit/uiE2e/pageNavigation';
import { buildAuthBootstrapStorageSnapshot, buildCredentialsAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { createSession } from '../../src/testkit/sessions';
import { registerMachineIdentity } from '../../src/testkit/machineIdentity';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount, seedCliTokenOnlyAuthForServer } from '../../src/testkit/cliAuth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { enrollProjectDaemonHome } from '../../src/testkit/daemon/projectDaemonEnrollment';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { waitForTerminalConnectReadySurface } from '../../src/testkit/uiE2e/terminalConnectApprovalFlow';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const storageScope = `e2e-usage-dashboard-${run.runId}`;
const presets = createUsageWidgetPresets();
const overview = 'overview' satisfies UsageWidgetPresetId;
const recap = 'recap' satisfies UsageWidgetPresetId;
const sources = 'sources' satisfies UsageWidgetPresetId;

function widget(layout: UsageWidgetPresetId, definition?: string) {
  const preset = presets.find(preset => preset.id === layout);
  const placement = preset && flattenWidgetLayoutWidgetsV1(WidgetAreaPresetV1Schema.parse(preset).items).find(({ instance }) =>
    !definition || (instance.definition.kind === 'builtin' && instance.definition.id === definition));
  if (!placement) throw new Error(`Missing Usage fixture widget for ${layout}/${definition ?? 'lead'}`);
  return `usage-area.widget.${placement.instance.id}`;
}

const summary = widget(overview, 'usage_period_summary');
const daily = widget(overview, 'usage_daily');
const privateModel = 'recap-private-model-witness';
const summaryHeroId = `${summary}.body.hero-value`;

async function selectView(page: Page, id: UsageWidgetPresetId) {
  const picker = page.getByTestId('usage-views.current');
  if (await picker.isVisible()) {
    await picker.click();
    await page.getByTestId(`usage-views.current.option.${id}`).click();
  } else {
    await page.getByTestId(`usage-views.tabs:${id}`).click();
  }
  await expect(page).toHaveURL(url => url.searchParams.get('layoutId') === id);
  await expect(page.getByTestId(`${widget(id)}.frame.title`)).toBeVisible();
}

async function openWidgetMenu(page: Page, id: string) {
  await page.getByTestId(id).hover();
  await page.getByTestId(`${id}.menuTrigger`).click();
}

test.describe('ui e2e: usage dashboard', () => {
  test.use({ viewport: { width: 1200, height: 900 } });

  const suiteDir = run.testDir('usage-dashboard-suite');

  let server: StartedServer | null = null;
  let plainHome: Promise<StartedServer> | undefined;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;

  async function startUsageHome(mode: 'plain' | 'e2ee', testDir: string) {
    const port = await reserveAvailablePort();
    return startServerLight({
      testDir,
      port,
      dbProvider: resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }),
      extraEnv: {
        HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode,
        HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1',
        HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1',
      },
    });
  }

  function selectUsageHome(mode: 'plain' | 'e2ee') {
    if (mode === 'e2ee') {
      if (!server) throw new Error('Missing encrypted Home fixture');
      return server;
    }
    return plainHome ??= startUsageHome('plain', run.testDir('usage-dashboard-plain-home'));
  }

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
      HAPPIER_E2E_UI_WEB_MODE: process.env.HAPPIER_E2E_UI_WEB_MODE ?? 'export',
      HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS ?? '900000',
      HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS:
        process.env.HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS ?? '600000',
      HAPPIER_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
      HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(suiteDir, { recursive: true });

    server = await startUsageHome('e2ee', suiteDir);

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...uiWebEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
    await plainHome?.then(plain => plain.stop()).catch(() => {});
  });

  async function createUsageAccount(serverUrl: string, mode: 'e2ee' | 'plain') {
    const requestHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
    const features = await fetchJson<unknown>(`${serverUrl}/v1/features`);
    const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!homeId) throw new Error('Missing fixture Home identity');
    if (mode === 'plain') {
      const signing = await createTestAuth(serverUrl, { allowPlain: true });
      if ('accountMachineKey' in signing) throw new Error('Plain fixture unexpectedly acquired an Account key');
      const auth = await createTestAccountRecoveryAuth(serverUrl, signing);
      const headers = requestHeaders(auth.token);
      const reply = await fetchJson<unknown>(`${serverUrl}/v1/account/encryption`, {
        headers,
      });
      expect(reply.status).toBe(200);
      expect(AccountEncryptionModeResponseSchema.parse(reply.data).mode).toBe('plain');
      const terminal = await createTestTerminalAuth(serverUrl, auth);
      const authSnapshot = buildCredentialsAuthBootstrapStorageSnapshot({
        serverUrl, serverIdentityId: homeId, credentials: { token: auth.token }, storageScope,
      });
      return { serverUrl, homeId, auth, terminal, headers, authSnapshot, authMode: 'tokenOnly' as const };
    }

    const signing = await createTestAuth(serverUrl);
    const enrollment = await createTestAccountRecoveryAuth(serverUrl, signing);
    const enrollmentHeaders = requestHeaders(enrollment.token);
    const profile = await fetchJson<{ id: string }>(`${serverUrl}/v1/account/profile`, { headers: enrollmentHeaders });
    if (profile.status !== 200 || !profile.data?.id) throw new Error('Missing fixture Account identity');
    await enrollAccountFromRecoverySecretV1({
      homeId,
      accountId: profile.data.id,
      recoverySecret: enrollment.accountSigningSeed,
      randomBytes,
      credentialIsCurrent: async () => true,
      mutate: async body => {
        const reply = await fetchJson<unknown>(`${serverUrl}/v1/account/encryption`, {
          method: 'PATCH', headers: enrollmentHeaders, body: JSON.stringify(body),
        });
        expect(reply.status).toBe(200);
        return AccountPqEnrollmentMutationResponseV1Schema.parse(reply.data);
      },
    });
    const auth = await createTestAccountRecoveryAuth(serverUrl, signing, 'ml-dsa-65');
    const authMode = 'dataKey' as const;
    const authSnapshot = buildAuthBootstrapStorageSnapshot({
      serverUrl,
      serverIdentityId: homeId,
      auth,
      mode: authMode,
      storageScope,
    });
    return { serverUrl, homeId, auth, headers: requestHeaders(auth.token), authSnapshot, authMode };
  }

  function enrollUsageTerminal(page: Page, testDir: string, cliHome: string, account: Awaited<ReturnType<typeof createUsageAccount>>) {
    if (account.authMode === 'tokenOnly') {
      return seedCliTokenOnlyAuthForServer({ cliHome, serverUrl: account.serverUrl, token: account.terminal.token });
    }
    if (!uiBaseUrl) throw new Error('Missing Web fixture for terminal enrollment');
    const sourceEnv = withWorkspaceSourceRuntime(process.env);
    return enrollProjectDaemonHome({
      testDir, homeDir: cliHome, serverUrl: account.serverUrl, webappUrl: uiBaseUrl, serverId: account.homeId,
      sourceOptions: sourceEnv.NODE_OPTIONS ?? '',
      account: { auth: account.auth, uiCredentials: buildTestAccountCliAuthCredentials({ auth: account.auth, mode: account.authMode }) },
      completeTerminalConnect: async ({ connectUrl, waitForSuccess }) => {
        await gotoDomContentLoadedWithRetries(page, connectUrl);
        expect(await waitForTerminalConnectReadySurface(page)).toBe('approve');
        await page.getByTestId('terminal-connect-approve').click();
        await waitForSuccess();
      },
    });
  }

  async function invokeNativeUsage<Action extends UsageSourceActionId>(
    params: Omit<Parameters<typeof runCliJson>[0], 'label' | 'args'>,
    action: Action, target: UsageSourceActionInputById[Action],
  ) {
    const result = await runCliJson({ ...params, label: `usage-native-${action}-${randomUUID()}`,
      args: ['actions', 'invoke', action, '--machine-id', target.machineId,
        '--yes', '--json', '--input-json', JSON.stringify(target)],
    });
    expect(result.ok, action).toBe(true);
    return result.data;
  }

  test('reads and customizes Usage, admits an outside source, and saves a private Recap', async ({ page }) => {
    test.setTimeout(540_000);
    if (!server || !uiBaseUrl) throw new Error('missing fixtures');

    const serverUrl = server.baseUrl;
    const webUrl = uiBaseUrl;
    const diagnostics = collectBrowserDiagnostics({ page });
    const auth = await createTestAccountRecoveryAuth(serverUrl, await createTestAuth(serverUrl));
    const terminal = await createTestTerminalAuth(serverUrl, auth);
    const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
    const profile = await fetchJson<{ id: string }>(`${serverUrl}/v1/account/profile`, { headers });
    const features = await fetchJson<unknown>(`${serverUrl}/v1/features`, { headers });
    const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (profile.status !== 200 || !profile.data?.id || !homeId) throw new Error('Missing fixture Account or Home identity');
    await enrollAccountFromRecoverySecretV1({
      homeId,
      accountId: profile.data.id,
      recoverySecret: auth.accountSigningSeed,
      randomBytes,
      credentialIsCurrent: async () => true,
      mutate: async body => {
        const reply = await fetchJson<unknown>(`${serverUrl}/v1/account/encryption`, { method: 'PATCH', headers, body: JSON.stringify(body) });
        expect(reply.status).toBe(200);
        return AccountPqEnrollmentMutationResponseV1Schema.parse(reply.data);
      },
    });
    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
      serverUrl,
      serverIdentityId: homeId,
      auth,
      mode: 'dataKey',
      storageScope,
    }));

    const token = auth.token;
    const sessionAlpha = await createSession(serverUrl, token);
    const sessionBeta = await createSession(serverUrl, token);
    const machine = await registerMachineIdentity({ baseUrl: serverUrl, token });
    expect(machine.status).toBe(200);
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;

    await writeUsageEvent({
      baseUrl: serverUrl,
      token,
      request: {
        sessionId: sessionAlpha.sessionId,
        observedAt: now - 10 * day,
        agentId: 'claude',
        backendMode: 'claude:remote',
        modelId: 'claude-3.7-sonnet',
        projectKey: 'project-a',
        workspaceId: 'workspace-a',
        source: 'claude_sdk',
        scope: 'turn_delta',
        externalKey: 'usage-dashboard-alpha-turn-1',
        turnId: 'turn-1',
        isCumulative: false,
        tokens: { input: 90, output: 30, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 120 },
        cost: { reportedUsd: 1.75, estimatedUsd: 1.25, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
      },
    });
    await writeUsageEvent({
      baseUrl: serverUrl,
      token,
      request: {
        sessionId: sessionAlpha.sessionId,
        observedAt: now - day,
        agentId: 'claude',
        backendMode: 'claude:remote',
        modelId: privateModel,
        machineId: machine.machineId,
        projectKey: 'project-a',
        workspaceId: 'workspace-a',
        source: 'claude_sdk',
        scope: 'turn_delta',
        externalKey: 'usage-dashboard-alpha-turn-2',
        turnId: 'turn-2',
        isCumulative: false,
        tokens: { input: 42, output: 18, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 60 },
        cost: { reportedUsd: 0.85, estimatedUsd: 0.55, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
      },
    });
    await writeUsageEvent({
      baseUrl: serverUrl,
      token,
      request: {
        sessionId: sessionAlpha.sessionId,
        observedAt: now,
        agentId: 'codex',
        backendMode: 'codex:app-server',
        modelId: 'gpt-5-codex',
        machineId: machine.machineId,
        projectKey: 'project-b',
        workspaceId: 'workspace-a',
        source: 'codex_app_server',
        scope: 'turn_delta',
        externalKey: 'usage-dashboard-alpha-turn-3',
        turnId: 'turn-3',
        isCumulative: false,
        tokens: { input: 30, output: 14, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 44 },
        cost: { reportedUsd: 0.5, estimatedUsd: 0.42, currency: 'USD', costSource: 'pricing_estimate', billingContext: 'api_usage' },
      },
    });
    await writeUsageEvent({
      baseUrl: serverUrl,
      token,
      request: {
        sessionId: sessionBeta.sessionId,
        observedAt: now,
        agentId: 'claude',
        backendMode: 'claude:remote',
        modelId: 'claude-3.7-sonnet',
        projectKey: 'project-b',
        workspaceId: 'workspace-b',
        source: 'claude_sdk',
        scope: 'turn_delta',
        externalKey: 'usage-dashboard-beta-turn-1',
        turnId: 'turn-1',
        isCumulative: false,
        tokens: { input: 18, output: 12, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
        cost: { reportedUsd: 0.45, estimatedUsd: 0.33, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
      },
    });

    try {
      await test.step('Cold Overview reserves the measured cards and settles with seeded accounting', async () => {
        const accounting = (url: URL) => url.pathname === '/v2/usage/query-batch';
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        await page.route(accounting, async route => {
          await held;
          await route.continue();
        });
        const cards = [daily, summary];
        const heldGeometry: Array<{ x: number; y: number; width: number; height: number }> = [];
        try {
          const query = new URLSearchParams({ happier_hmr: '0', layoutId: overview, period: '30days', metric: 'tokens' });
          await Promise.all([
            page.waitForRequest(request => request.method() === 'POST' && accounting(new URL(request.url()))),
            gotoDomContentLoadedWithRetries(page, `${webUrl}/settings/usage?${query}`, 420_000),
          ]);
          await waitForAuthenticatedRouteUi({
            page,
            expectedPathname: '/settings/usage',
            requiredTestIds: ['usage-page.header', 'usage-views', 'usage-filters'],
            reloadOnFailure: false,
            timeoutMs: 180_000,
          });
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          for (const card of cards) {
            await expect(page.getByTestId(`${card}.body.loading`)).toBeVisible();
            const box = await page.getByTestId(card).boundingBox();
            expect(box?.height).toBeGreaterThan(0);
            heldGeometry.push(box!);
          }
        } finally {
          release();
          await page.unrouteAll({ behavior: 'wait' });
        }
        await page.waitForFunction(usageViewReadyExpression([{ testId: summaryHeroId, text: '254' }], overview));
        for (const [index, card] of cards.entries()) {
          await expect(page.getByTestId(`${card}.body.loading`)).toHaveCount(0);
          const settled = (await page.getByTestId(card).boundingBox())!;
          const placeholder = heldGeometry[index]!;
          for (const edge of ['x', 'y', 'width'] as const) {
            expect(Math.abs(settled[edge] - placeholder[edge]), `${card} ${edge} shift`).toBeLessThanOrEqual(1);
          }
          // Allow one frame-title line for text in the settled presentation.
          const title = await page.getByTestId(`${card}.frame.title`).boundingBox();
          expect(Math.abs(settled.height - placeholder.height), `${card} height shift`).toBeLessThanOrEqual(title!.height);
        }
      });

      await test.step('Switch each requested preset and narrow to seven days', async () => {
        for (const id of ['costs', 'plans', 'coach', 'work', 'how-you-work', recap, overview] as const) {
          await selectView(page, id);
        }
        const periodOption = page.getByTestId('usage-filters.period:7days');
        if (!(await periodOption.isVisible())) await page.getByTestId('usage-filters.period').click();
        await periodOption.click();
        await page.waitForFunction(usageViewReadyExpression([{ testId: summaryHeroId, text: '134' }], overview));
        await expect(page).toHaveURL(url => url.searchParams.get('period') === '7days'
          || JSON.parse(url.searchParams.get('scope') ?? '{}').period?.relative === '7days');
      });

      await test.step('Open the chart’s exact values using its keyboard menu', async () => {
        const trigger = page.getByTestId(`${daily}.menuTrigger`);
        await trigger.press('Enter');
        const exactValues = page.getByRole('button').and(page.getByTestId(/^values/u));
        await expect(exactValues).toBeVisible();
        const tabStops = await page.locator('[tabindex="0"], button, input, a[href]').count();
        for (let index = 0; index < tabStops && !(await exactValues.evaluate(el => el === document.activeElement)); index++) {
          await page.keyboard.press('Tab');
        }
        await expect(exactValues).toBeFocused();
        await page.keyboard.press('Enter');
        const values = page.getByTestId(`${daily}.frame`).getByRole('table');
        await expect(values).toBeVisible();
        await expect(values).toContainText('60');
      });

      await test.step('Read Agent, Machine and source scopes and explicitly retry a refused Usage read', async () => {
        const readScope = async (filters: Record<string, string[]>, tokens: number) => {
          const query = new URLSearchParams({ happier_hmr: '0', layoutId: overview, period: '7days', metric: 'tokens',
            scope: JSON.stringify(filters) });
          await gotoDomContentLoadedWithRetries(page, `${webUrl}/settings/usage?${query}`, 420_000);
          await expect(page.getByTestId(summaryHeroId)).toContainText(String(tokens));
        };
        await readScope({ agents: ['claude'] }, 90);
        await readScope({ machines: [machine.machineId] }, 104);
        await readScope({ sources: ['codex_app_server'] }, 44);

        const accounting = (url: URL) => url.pathname === '/v2/usage/query-batch';
        let refused = 0;
        let forwarded = 0;
        let retrying = false;
        await page.route(accounting, async route => {
          if (route.request().method() !== 'POST') {
            await route.continue();
          } else if (retrying) {
            forwarded++;
            await route.continue();
          } else {
            refused++;
            await route.fulfill({
              status: 503,
              headers: { 'access-control-allow-origin': new URL(webUrl).origin },
              json: { error: 'service_unavailable' },
            });
          }
        });
        try {
          const query = new URLSearchParams({ happier_hmr: '0', layoutId: overview, period: '7days', metric: 'tokens',
            scope: JSON.stringify({ agents: ['claude'], machines: [machine.machineId], sources: ['claude_sdk'] }) });
          await gotoDomContentLoadedWithRetries(page, `${webUrl}/settings/usage?${query}`, 420_000);
          const retry = page.getByTestId('usage-page.unread.retry')
            .or(page.getByTestId('usage-page.header.retry')).first();
          await expect(retry).toBeVisible();
          expect(refused).toBeGreaterThan(0);
          await expect(page.getByTestId(summaryHeroId)).toHaveCount(0);
          retrying = true;
          await retry.click();
          await expect(page.getByTestId(summaryHeroId)).toContainText('60');
          expect(forwarded).toBeGreaterThan(0);
          await expect(retry).toHaveCount(0);
        } finally {
          await page.unrouteAll({ behavior: 'wait' });
        }
        await readScope({}, 134);
      });

      await test.step('Persist an edit, add and remove placements, then undo a preset reset', async () => {
        const title = page.getByTestId(`${summary}.frame.title`);
        await openWidgetMenu(page, summary);
        await page.getByTestId('rename').click();
        const renamed = 'Seeded review summary';
        const field = page.getByTestId(`${summary}-title-input`);
        await field.fill(renamed);
        await field.press('Enter');
        await expect(title).toHaveText(renamed);

        const cardTitles = page.getByTestId(/^usage-area\.widget\.[^.]+\.frame\.title$/u);
        const originalCards = await cardTitles.evaluateAll(elements => elements.map(el => el.getAttribute('data-testid')));
        const before = originalCards.length;
        await page.getByTestId('usage-area.add').click();
        await page.getByTestId('usage-area.addPopover.entry.plugin-builtin:usage_flow').click();
        await page.getByTestId('usage-area.addPopover.detail.submit').click();
        await expect(cardTitles).toHaveCount(before + 1);
        const added = (await cardTitles.evaluateAll(elements => elements.map(el => el.getAttribute('data-testid'))))
          .find(id => id !== null && !originalCards.includes(id));
        if (!added) throw new Error('The widget addition did not create a new placement');
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('usage-area.addPopover')).toBeHidden();
        await openWidgetMenu(page, daily);
        await page.getByTestId('remove').click();
        await expect(page.getByTestId(daily)).toHaveCount(0);
        await page.getByTestId('usage-area.preset.reset').click();
        await expect(page.getByTestId(daily)).toBeVisible();
        await expect(title).not.toHaveText(renamed);
        await page.getByTestId('current-session-presentation-notice-undo').click();
        await expect(page.getByTestId(daily)).toHaveCount(0);
        await expect(title).toHaveText(renamed);
        await expect(cardTitles).toHaveCount(before);
        await expect(page.getByTestId(added)).toBeVisible();
      });

      await test.step('Consent to one native source and dismiss another discovered source', async () => {
        const cliHome = join(suiteDir, 'usage-cli');
        const claudeHome = join(suiteDir, 'claude-native');
        const codexHome = join(suiteDir, 'codex-native');
        const claudeProject = join(claudeHome, 'projects', 'seeded-project');
        const codexSessions = join(codexHome, 'sessions');
        await mkdir(claudeProject, { recursive: true });
        await mkdir(codexSessions, { recursive: true });
        await writeFile(join(claudeProject, 'seeded.jsonl'), '{}\n');
        await writeFile(join(codexSessions, 'rollout-seeded.jsonl'), '{}\n');
        const enrollment = await seedCliAuthForTestAccount({ cliHome, serverUrl, auth: terminal, mode: 'dataKey' });
        const daemon = await startTestDaemon({ testDir: suiteDir, happyHomeDir: cliHome, env: {
          ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: webUrl,
          HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
          CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome,
        } });
        try {
          await selectView(page, sources);
          const machine = `${widget(sources, 'usage_sources')}.body.machine.${enrollment.machineId}`;
          const add = page.getByTestId(new RegExp(`^${machine.replaceAll('.', '\\.')}\\.source\\..+\\.add$`));
          const claude = add.and(page.getByRole('button', { name: /\bclaude-native(?:[/\\]|,)/u }));
          const codex = add.and(page.getByRole('button', { name: /\bcodex-native(?:[/\\]|,)/u }));
          await page.getByTestId(machine).scrollIntoViewIfNeeded();
          await claude.waitFor();
          await codex.waitFor();
          const claudeSource = (await claude.getAttribute('data-testid'))!.slice(0, -'.add'.length);
          const codexSource = (await codex.getAttribute('data-testid'))!.slice(0, -'.add'.length);
          const counted = page.getByTestId(`${claudeSource}.counted`);
          const showClaudeFolders = page.getByTestId(`${machine}.agent.claude.more.toggle`);
          await claude.click();
          const consent = page.getByTestId('actions.confirmation-review.decision-approve');
          await consent.click();
          await expect(consent).toBeHidden();
          await claude.waitFor({ state: 'detached' });
          await expect(counted.or(showClaudeFolders).first()).toBeVisible();
          if (await showClaudeFolders.isVisible() && await showClaudeFolders.getAttribute('aria-expanded') === 'false') {
            await showClaudeFolders.click();
          }
          await expect(counted).toHaveAttribute('aria-checked', 'true');
          await page.getByTestId(`${codexSource}.options`).click();
          await page.getByTestId(`${codexSource}.notNow`).click();
          await expect(page.getByTestId(`${codexSource}.add`)).toHaveCount(0);
          await page.getByTestId(`${machine}.dismissed.toggle`).click();
          await expect(page.getByTestId(`${codexSource}.restore`)).toBeVisible();
          await expect(counted).toHaveAttribute('aria-checked', 'true');
        } finally {
          await daemon.stop();
        }
      });

      await test.step('Inspect the text painted into both downloaded Recap PNGs', async () => {
        await selectView(page, recap);
        const recapBody = `${widget(recap, 'usage_recap')}.body`;
        await page.getByTestId(`${recapBody}.share`).click();
        for (const field of ['names', 'dollars']) {
          await expect(page.getByTestId(`usage-recap-field-${field}.switch`)).toHaveAttribute('aria-checked', 'false');
        }
        const modelMix = page.getByTestId('usage-recap-field-modelMix.switch');
        await modelMix.click();
        await expect(modelMix).toHaveAttribute('aria-checked', 'true');
        const readPaintedText = await recordCanvasPngText(page);
        const save = page.getByTestId('usage-recap-composer.save');
        const saveImage = async () => {
          const [download] = await Promise.all([
            page.waitForEvent('download'),
            save.click(),
          ]);
          expect(download.suggestedFilename()).toMatch(/\.png$/u);
          const imagePath = await download.path();
          if (!imagePath) throw new Error('Recap download has no local PNG');
          const png = await readFile(imagePath);
          expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
          const text = await readPaintedText(png);
          await expect(page.getByTestId('usage-recap-image.modal')).toHaveCount(0);
          await expect(save).toBeEnabled();
          return { png, text };
        };
        const privateRecap = await saveImage();
        expect(privateRecap.text).not.toContain(privateModel);
        expect(privateRecap.text).not.toMatch(/[$€£]/u);
        for (const field of ['names', 'dollars']) {
          const toggle = page.getByTestId(`usage-recap-field-${field}.switch`);
          await toggle.click();
          await expect(toggle).toHaveAttribute('aria-checked', 'true');
        }
        const explicitRecap = await saveImage();
        expect(explicitRecap.text).toContain(privateModel);
        expect(explicitRecap.text).toMatch(/[$€£]/u);
        expect(privateRecap.png.equals(explicitRecap.png)).toBe(false);
      });
    } catch (error) {
      throw appendBrowserDiagnostics(error, diagnostics());
    }
  });

  test('generates a story from native Usage and exports the same total as PNG', { tag: '@usage' }, async ({ page }) => {
    test.setTimeout(540_000);
    if (!server || !uiBaseUrl) throw new Error('missing fixtures');
    const serverUrl = server.baseUrl;
    const webUrl = uiBaseUrl;
    const account = await createUsageAccount(serverUrl, 'e2ee');
    await installAuthBootstrapStorageSnapshot(page, account.authSnapshot);

    const testDir = run.testDir('usage-recap-story');
    const cliHomeDir = join(testDir, 'cli-home');
    const workspace = join(testDir, 'workspace');
    await mkdir(workspace, { recursive: true });
    const paired = await enrollUsageTerminal(page, testDir, cliHomeDir, account);
    const nativeExecutable = await writeFakeCodexAppServerScript({
      dir: testDir, requestLogPath: join(testDir, 'vendor-requests.jsonl'),
      turnResponseUsage: { inputTokens: 17, outputTokens: 7, totalTokens: 24 },
    });
    const env = {
      ...withWorkspaceSourceRuntime(process.env), CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: webUrl,
      HAPPIER_CODEX_APP_SERVER_BIN: nativeExecutable, HAPPIER_CODEX_PATH: nativeExecutable, HAPPIER_CODEX_BACKEND_MODE: 'appServer',
    };
    const daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, env, requireMachineControlReady: true });
    try {
      // Only the vendor response is scripted. The native runtime is
      // responsible for accounting, Home for reading it, and Usage for the story.
      const startMs = Date.now();
      const session = await runCliJson({ testDir, cliHomeDir, serverUrl, webappUrl: webUrl, env, label: 'recap-native-turn', acceptedExitCodes: [1],
        args: ['session', 'create', '--path', workspace, '--agent', 'codex', '--machine-id', paired.machineId,
          '--terminal-json', '{"mode":"plain"}', '--prompt', 'Count this turn in Recap.', '--json'],
      });
      if (!session.ok) {
        const error = session.error;
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code : 'unknown';
        const cause = ActionFailureCauseV1Schema.safeParse(
          error && typeof error === 'object' && 'failureCause' in error ? error.failureCause : undefined,
        );
        const reason = cause.success ? [cause.data.phase, cause.data.errorCode].filter(Boolean).join(' ') : '';
        throw new Error(`Could not start the Recap witness turn (${[code, reason].filter(Boolean).join(', ')})`);
      }
      await expect.poll(async () => {
        const response = await fetchJson<unknown>(`${serverUrl}/v2/usage/query`, {
          method: 'POST', headers: account.headers,
          body: JSON.stringify({ dateRange: { startMs, endMs: Date.now() } }),
        });
        expect(response.status).toBe(200);
        return UsageAnalyticsQueryResponseSchema.parse(response.data).totals.tokens.total;
      }, { timeout: 60_000 }).toBe(24);

      await test.step('Read the downloaded story PNG', async () => {
        const recapUrl = `${webUrl}/settings/usage?happier_hmr=0&layoutId=${recap}&metric=tokens`;
        await gotoDomContentLoadedWithRetries(page, recapUrl);
        await waitForAuthenticatedRouteUi({ page, targetUrl: recapUrl, expectedPathname: '/settings/usage',
          requiredTestIds: ['usage-page.header', `${widget(recap, 'usage_recap')}.frame.title`],
        });
        const recapBody = `${widget(recap, 'usage_recap')}.body`;
        await page.getByTestId(`${recapBody}.play`).click();
        const story = page.getByTestId('usage-recap-story-slide-usage');
        await expect(story.getByTestId('usage-recap-story-facts')).toHaveAccessibleName(/\b24\b/u);
        await page.getByTestId('usage-recap-story-share').click();
        await expect(story).toHaveCount(0);
        await page.getByTestId('usage-recap-format:story').click();
        for (const field of ['names', 'dollars']) {
          await expect(page.getByTestId(`usage-recap-field-${field}.switch`)).toHaveAttribute('aria-checked', 'false');
        }
        const readPaintedText = await recordCanvasPngText(page);
        const save = page.getByTestId('usage-recap-composer.save');
        const saveImage = async () => {
          const [download] = await Promise.all([
            page.waitForEvent('download'),
            save.click(),
          ]);
          expect(download.suggestedFilename()).toMatch(/-story-.*\.png$/u);
          const imagePath = await download.path();
          if (!imagePath) throw new Error('Recap download has no local PNG');
          const png = await readFile(imagePath);
          expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
          const text = await readPaintedText(png);
          await expect(page.getByTestId('usage-recap-image.modal')).toHaveCount(0);
          await expect(save).toBeEnabled();
          return { png, text };
        };
        const exported = await saveImage();
        expect(exported.text).toMatch(/\b24\b/u);
        expect(exported.text).not.toContain('gpt-5.4');
        expect(exported.text).not.toMatch(/[$€£]/u);
        expect(exported.png.readUInt32BE(16)).toBeLessThan(exported.png.readUInt32BE(20));
      });
    } finally {
      await daemon.stop();
    }
  });

  for (const mode of ['plain', 'e2ee'] as const) {
    test(`imports, stops and deletes one source while keeping another (${mode})`, { tag: '@usage' }, async ({ page }) => {
      test.setTimeout(540_000);
      if (!uiBaseUrl) throw new Error('missing Web fixture');
      const { baseUrl: serverUrl } = await selectUsageHome(mode);
      const webUrl = uiBaseUrl;
      const testDir = run.testDir(`usage-sources-${mode}`);
      const now = Date.now();
      const day = 86_400_000;
      const account = await createUsageAccount(serverUrl, mode);
      const { headers, authSnapshot } = account;
      const cliHome = join(testDir, 'usage-cli');
      const claudeHome = join(testDir, 'claude-native');
      const codexHome = join(testDir, 'codex-native');
      const claudeProject = join(claudeHome, 'projects', 'seeded-project');
      const codexSessions = join(codexHome, 'sessions');
      await mkdir(claudeProject, { recursive: true });
      await mkdir(codexSessions, { recursive: true });
      const timestamp = new Date(now - 60_000).toISOString();
      await writeFile(join(claudeProject, 'seeded.jsonl'), `${JSON.stringify({
        type: 'assistant', timestamp, sessionId: 'claude-native-fixture', uuid: 'claude-native-record',
        message: { id: 'claude-native-inference', model: 'claude-sonnet-4-20250514',
          usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
      })}\n`);
      const nativeId = 'usage-dashboard-native';
      const nativeLog = [
        { type: 'session_meta', timestamp, payload: { id: nativeId } },
        { type: 'token_usage_record', timestamp, payload: {
          thread_id: nativeId, response_id: 'usage-dashboard-native-inference', model: 'gpt-5.4',
          usage: { input_tokens: 41, output_tokens: 23, total_tokens: 64 },
        } },
      ].map(record => JSON.stringify(record)).join('\n');
      await writeFile(join(codexSessions, 'rollout-seeded.jsonl'), `${nativeLog}\n`);

      const totals = async () => {
        const response = await fetchJson<unknown>(`${serverUrl}/v2/usage/query`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ dateRange: { startMs: now - 30 * day, endMs: Date.now() }, breakdowns: ['source'] }),
        });
        expect(response.status).toBe(200);
        const { totals, breakdowns } = UsageAnalyticsQueryResponseSchema.parse(response.data);
        const sourceTokens = (source: string) => breakdowns?.source?.find(row => row.key === source)?.tokens.total ?? 0;
        return {
          total: totals.tokens.total,
          claudeNative: sourceTokens('claude-assistant-usage'),
          codexNative: sourceTokens('codex-native-accounting'),
        };
      };
      const beforeImport = { total: 0, claudeNative: 0, codexNative: 0 };
      await installAuthBootstrapStorageSnapshot(page, authSnapshot);
      const enrollment = await enrollUsageTerminal(page, testDir, cliHome, account);
      const daemonEnv = {
        ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: webUrl,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome,
      };
      const daemon = await startTestDaemon({
        testDir, happyHomeDir: cliHome, env: daemonEnv, requireMachineControlReady: true,
      });
      try {
        const cli = {
          testDir, cliHomeDir: cliHome, serverUrl, webappUrl: webUrl, env: daemonEnv,
          };
        const target = { serverId: enrollment.serverId, machineId: enrollment.machineId };
        const inventory = UsageSourcesActionListV1Schema.parse(await invokeNativeUsage(cli, USAGE_SOURCE_DISCOVER_ACTION_ID, target)).sources;
        const claudeSource = inventory.find(source => source.accountingSources?.includes('claude-assistant-usage'));
        const codexSource = inventory.find(source => source.accountingSources?.includes('codex-native-accounting'));
        if (!claudeSource || !codexSource) throw new Error('The Machine did not discover both native usage sources');
        expect(claudeSource.discoveredFileCount).toBe(1);
        expect(codexSource.discoveredFileCount).toBe(1);
        const codex = { ...target, sourceId: codexSource.sourceId };
        const claude = { ...target, sourceId: claudeSource.sourceId };
        expect(await totals()).toEqual(beforeImport);
        await invokeNativeUsage(cli, USAGE_SOURCE_CONSENT_SET_ACTION_ID, { ...codex, enabled: true });
        const imported = { ...beforeImport, total: 64, codexNative: 64 };
        await expect.poll(totals).toEqual(imported);
        await invokeNativeUsage(cli, USAGE_SOURCE_CONSENT_SET_ACTION_ID, { ...claude, enabled: true });
        const bothSources = { ...imported, total: 79, claudeNative: 15 };
        await expect.poll(totals).toEqual(bothSources);

        const stopped = await invokeNativeUsage(cli, USAGE_SOURCE_STOP_ACTION_ID, codex);
        expect(UsageSourceResultV1Schema.parse(stopped).source.consent).toBe('disabled');
        expect(await totals()).toEqual(bothSources);

        await invokeNativeUsage(cli, USAGE_SOURCE_HISTORY_DELETE_ACTION_ID, codex);
        await expect.poll(totals).toEqual({ ...beforeImport, total: 15, claudeNative: 15 });
      } finally {
        await daemon.stop();
      }
    });
  }
});
