import { test, expect, type Page } from '@playwright/test';
import { createUsageWidgetPresets, flattenWidgetLayoutWidgetsV1, WidgetAreaPresetV1Schema, type UsageWidgetPresetId } from '@happier-dev/protocol/widgets';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { usageViewReadyExpression } from '../../../../apps/stack/scripts/perf/journeys/usage.mjs';
import { createRunDirs } from '../../src/testkit/runDir';
import { createTestAuth } from '../../src/testkit/auth';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { writeUsageEvent } from '../../src/testkit/usageAnalytics';
import {
  gotoDomContentLoadedWithRetries,
  normalizeLoopbackBaseUrl,
  waitForAuthenticatedRouteUi,
} from '../../src/testkit/uiE2e/pageNavigation';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { createSession } from '../../src/testkit/sessions';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';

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
const summaryHeroId = `${summary}.body.hero`;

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
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_SERVER_URL: server?.baseUrl ?? '',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
      HAPPIER_E2E_UI_WEB_MODE: 'export',
      HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS ?? '900000',
      HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS:
        process.env.HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS ?? '600000',
      HAPPIER_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
      HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(suiteDir, { recursive: true });

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
      },
    });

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
  });

  test('reads and customizes Usage, admits an outside source, and saves a private Recap', async ({ page }) => {
    test.setTimeout(540_000);
    if (!server || !uiBaseUrl) throw new Error('missing fixtures');

    const serverUrl = server.baseUrl;
    const webUrl = uiBaseUrl;
    const diagnostics = collectBrowserDiagnostics({ page });
    const auth = await createTestAuth(serverUrl);
    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
      serverUrl: serverUrl,
      auth,
      mode: 'legacy',
      storageScope,
    }));

    const token = auth.token;
    const sessionAlpha = await createSession(serverUrl, token);
    const sessionBeta = await createSession(serverUrl, token);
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
        const heldHeights: number[] = [];
        try {
          const query = new URLSearchParams({ happier_hmr: '0', layoutId: overview, period: '30days', metric: 'tokens' });
          await gotoDomContentLoadedWithRetries(page, `${webUrl}/settings/usage?${query}`, 420_000);
          await waitForAuthenticatedRouteUi({
            page,
            expectedPathname: '/settings/usage',
            requiredTestIds: ['usage-page.header', 'usage-views', 'usage-filters'],
            timeoutMs: 180_000,
          });
          for (const card of cards) {
            await expect(page.getByTestId(`${card}.body.loading`)).toBeVisible();
            const height = await page.getByTestId(card).evaluate(element => element.getBoundingClientRect().height);
            expect(height).toBeGreaterThan(0);
            heldHeights.push(height);
          }
        } finally {
          release();
          await page.unroute(accounting);
        }
        await expect(page.getByTestId(summaryHeroId)).toContainText('254');
        await page.waitForFunction(usageViewReadyExpression([{ testId: summaryHeroId, text: '254', within: true }], overview));
        for (const [index, card] of cards.entries()) {
          await expect(page.getByTestId(`${card}.body.loading`)).toHaveCount(0);
          const settled = await page.getByTestId(card).evaluate(element => element.getBoundingClientRect().height);
          expect(Math.round(settled)).toBeGreaterThanOrEqual(Math.round(heldHeights[index]));
        }
      });

      await test.step('Switch each requested preset and narrow to seven days', async () => {
        for (const id of ['costs', 'plans', 'coach', 'work', 'how-you-work', recap, overview] as const) {
          await selectView(page, id);
        }
        const periodOption = page.getByTestId('usage-filters.period:7days');
        if (!(await periodOption.isVisible())) await page.getByTestId('usage-filters.period').click();
        await periodOption.click();
        await page.waitForFunction(usageViewReadyExpression([{ testId: summaryHeroId, text: '134', within: true }], overview));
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
        const values = page.getByTestId(`${daily}.body.chart-values`);
        await expect(values).toBeVisible();
        await expect(values).toContainText('60');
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
        const enrollment = await seedCliAuthForTestAccount({ cliHome, serverUrl: serverUrl, auth, mode: 'legacy' });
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
          await expect(add).toHaveCount(2);
          const first = (await add.first().getAttribute('data-testid'))!.slice(0, -'.add'.length);
          const second = (await add.last().getAttribute('data-testid'))!.slice(0, -'.add'.length);
          await page.getByTestId(`${first}.add`).click();
          await expect(page.getByTestId(`${first}.counted`)).toHaveAttribute('aria-checked', 'true');
          await page.getByTestId(`${second}.options`).click();
          await page.getByTestId(`${second}.notNow`).click();
          await expect(page.getByTestId(`${second}.add`)).toHaveCount(0);
          await page.getByTestId(`${machine}.dismissed.toggle`).click();
          await expect(page.getByTestId(`${second}.restore`)).toBeVisible();
          await expect(page.getByTestId(`${first}.counted`)).toHaveAttribute('aria-checked', 'true');
        } finally {
          await daemon.stop();
        }
      });

      await test.step('Download the Recap and inspect the capture target for private fields', async () => {
        await selectView(page, recap);
        const recapBody = `${widget(recap, 'usage_recap')}.body`;
        await page.getByTestId(`${recapBody}.share`).click();
        for (const field of ['names', 'dollars']) {
          await expect(page.getByTestId(`usage-recap-field-${field}.switch`)).toHaveAttribute('aria-checked', 'false');
        }
        const modelMix = page.getByTestId('usage-recap-field-modelMix.switch');
        await modelMix.click();
        await expect(modelMix).toHaveAttribute('aria-checked', 'true');
        const captureTexts: string[] = [];
        await page.exposeFunction('recordUsageRecapCapture', (text: string) => captureTexts.push(text));
        const saveImage = async () => {
          // Observe the card mounted for PNG capture. It receives the export model independently of the preview.
          await page.evaluate(() => {
            const record = (window as Window & { recordUsageRecapCapture?: (text: string) => void }).recordUsageRecapCapture;
            if (!record) throw new Error('Recap capture observer is unavailable');
            const observer = new MutationObserver(() => {
              const card = document.querySelector('[data-testid="usage-recap-image.card"]');
              if (card?.textContent) {
                record(card.textContent);
                observer.disconnect();
              }
            });
            observer.observe(document.body, { childList: true, subtree: true });
          });
          const captureIndex = captureTexts.length;
          const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.getByTestId('usage-recap-composer.save').click(),
          ]);
          expect(download.suggestedFilename()).toMatch(/\.png$/u);
          const imagePath = await download.path();
          if (!imagePath) throw new Error('Recap download has no local PNG');
          const png = await readFile(imagePath);
          expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
          await expect.poll(() => captureTexts.length).toBe(captureIndex + 1);
          return { png, text: captureTexts[captureIndex] };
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
});
