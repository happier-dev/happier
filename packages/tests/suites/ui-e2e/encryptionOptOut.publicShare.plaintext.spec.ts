import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createAccountAndReachConnectMachineState, gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';
import { fetchJson } from '../../src/testkit/http';
import { createPlainSession, currentSessionContentHeaders } from '../../src/testkit/sessions';
import { collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';

const run = createRunDirs({ runLabel: 'ui-e2e' });

async function openShareInFreshContext(params: Readonly<{
  baseContext: BrowserContext;
  url: string;
  onPageCreated?: (page: Page) => void;
}>): Promise<Page> {
  const browser = params.baseContext.browser();
  if (!browser) throw new Error('Missing browser instance');
  const context = await browser.newContext();
  const page = await context.newPage();
  params.onPageCreated?.(page);
  // The Home answers a link only on the link's own address.
  await gotoDomContentLoadedWithRetries(page, params.url, 90_000, { exactOrigin: true });
  return page;
}

async function readAuthTokenFromBrowserStorage(page: Page): Promise<string> {
  const token = await page.evaluate(() => {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith('auth_credentials')) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as { token?: unknown };
        if (typeof parsed.token === 'string' && parsed.token.trim()) return parsed.token.trim();
      } catch {}
    }
    return null;
  });
  if (typeof token === 'string' && token.trim()) return token.trim();
  throw new Error('Failed to read auth token from browser storage');
}

async function postPlainMessage(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  localId: string;
  messageRole: 'user' | 'agent';
  content: unknown;
}>): Promise<number> {
  const response = await fetchJson<{ didWrite?: unknown; message?: { seq?: unknown } }>(`${params.baseUrl}/v2/sessions/${params.sessionId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
      ...currentSessionContentHeaders,
      'Idempotency-Key': params.localId,
    },
    body: JSON.stringify({
      localId: params.localId,
      messageRole: params.messageRole,
      content: { t: 'plain', v: { role: params.messageRole, content: params.content } },
    }),
    timeoutMs: 20_000,
  });
  const seq = response.data?.message?.seq;
  if (response.status !== 200 || response.data?.didWrite !== true || typeof seq !== 'number') {
    throw new Error(`Failed to seed plaintext ${params.messageRole} message (status=${response.status})`);
  }
  return seq;
}

/** A Home shares a person's message only after the turn that answered it has ended, as in a real Session. */
async function storeCompletedTurn(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  userSeq: number;
  answerSeq: number;
}>): Promise<void> {
  const turnId = `turn-${randomUUID()}`;
  const observedAt = Date.now();
  const transcriptAnchors = {
    startUserMessageSeq: params.userSeq,
    userMessageSeqs: [params.userSeq],
    startSeqInclusive: params.userSeq,
    endSeqInclusive: params.answerSeq,
    finalAssistantMessageSeq: params.answerSeq,
  };
  for (const step of [{ action: 'begin', observedAt }, { action: 'complete', observedAt: observedAt + 1, transcriptAnchors }]) {
    const response = await fetchJson<{ applied?: unknown }>(`${params.baseUrl}/v1/sessions/${params.sessionId}/turns/mutations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${params.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ v: 1, sessionId: params.sessionId, turnId, agentId: 'claude', mutationId: `mutation-${randomUUID()}`, ...step }),
      timeoutMs: 20_000,
    });
    if (response.status !== 200 || response.data?.applied !== true) {
      throw new Error(`Could not store the finished turn (${step.action}, status=${response.status})`);
    }
  }
}

test.describe('ui e2e: plaintext mode + public share', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('encryption-optout-public-share-suite');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_SERVER_URL: server?.baseUrl ?? '',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      HAPPIER_E2E_UI_WEB_MODE: 'export',
      HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS ?? '900000',
      HAPPIER_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
      HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(suiteDir, { recursive: true });

    // The App keeps every loopback address as localhost, so the Home calls itself that too.
    const port = await reserveAvailablePort();
    const homeUrl = `http://localhost:${port}`;
    server = await startServerLight({
      testDir: suiteDir,
      port,
      dbProvider: 'sqlite',
      extraEnv: {
        // Keep web create-account stable (binding signature is not reliably available on web).
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        // A Home makes public links only with a separate viewer address and a request limiter.
        HAPPIER_CANONICAL_SERVER_URL: homeUrl,
        HAPPIER_PUBLIC_SERVER_URL: homeUrl,
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'localhost',
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...uiWebEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: homeUrl,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('toggles account to plaintext, writes a plaintext session, and opens a public link', async ({ page, context }, testInfo) => {
    test.setTimeout(420_000);
    if (!server || !ui) throw new Error('missing server/ui fixtures');
    if (!uiBaseUrl) throw new Error('missing ui base url');

    const testDir = resolve(join(suiteDir, 't1-plaintext-public-share'));
    await mkdir(testDir, { recursive: true });

    const diagnostics = collectBrowserDiagnostics({ page });

    let thrown: unknown = null;
    try {
      await gotoDomContentLoadedWithRetries(page, uiBaseUrl);
      await waitForInitialAppUi({ page, timeoutMs: 120_000 });
      await createAccountAndReachConnectMachineState({ page });

      await page.goto(`${uiBaseUrl}/settings/account/security`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('settings-account-encryption-mode-switch')).toHaveCount(1, { timeout: 120_000 });

      const migrateOk = page.waitForResponse(
        (resp) =>
          new URL(resp.url()).pathname === '/v1/account/encryption/migrate' && resp.request().method() === 'POST' && resp.status() === 200,
        { timeout: 60_000 },
      );
      await page.getByTestId('settings-account-encryption-mode').click();
      await page.getByTestId('actions.confirmation-review.decision-approve').click();
      const migrateResp = await migrateOk;
      const migrateJson = (await migrateResp.json()) as { success?: unknown; mode?: unknown };
      expect(migrateJson?.success).toBe(true);
      expect(migrateJson?.mode).toBe('plain');

      const tag = `ui-e2e-plain-${run.runId}`;
      const message = `hello from plain ${run.runId}`;

      // `happier session create` and `send` start a real agent now. This journey is about the link, so its Session is only stored.
      const account = { baseUrl: server.baseUrl, token: await readAuthTokenFromBrowserStorage(page) };
      const sessionId = await createPlainSession({
        ...account,
        tag,
        metadata: { path: testDir, flavor: 'claude' },
      });
      const trackingPixelUrl = `https://tracking.invalid/pixel.gif?run=${encodeURIComponent(run.runId)}`;
      const trackingPixelAlt = `tracking pixel guard ${run.runId}`;

      const userSeq = await postPlainMessage({ ...account, sessionId, localId: 'person-1', messageRole: 'user', content: { type: 'text', text: message } });
      const text = `Agent-authored image boundary: ![${trackingPixelAlt}](${trackingPixelUrl})`;
      const answerSeq = await postPlainMessage({
        ...account, sessionId, localId: 'agent-1', messageRole: 'agent',
        content: { type: 'output', data: { type: 'assistant', uuid: 'agent-1', message: { content: [{ type: 'text', text }] } } },
      });
      await storeCompletedTurn({ ...account, sessionId, userSeq, answerSeq });

      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionId}`, 120_000);
      // The Session's name is its first message, so look for it among the messages.
      await expect(page.getByTestId('transcript-chat-list').getByText(message)).toHaveCount(1, { timeout: 120_000 });

      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionId}/sharing`, 120_000);
      await page.getByTestId(/:session-access-public-link$/).click({ timeout: 120_000 });
      await page.getByTestId('session-public-link-options-create').click({ timeout: 60_000 });
      // The field hides the link's key; Copy carries the whole link.
      await expect(page.getByTestId('session-public-link-url')).toHaveText(/\/s\//, { timeout: 60_000 });
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.getByTestId('session-public-link-copy').click();
      const shareUrl = await page.evaluate(() => navigator.clipboard.readText());
      expect(new URL(shareUrl).pathname).toMatch(/^\/s\/[^/]+$/);

      const trackingPixelRequests: string[] = [];
      const sharePage = await openShareInFreshContext({
        baseContext: context,
        url: shareUrl,
        onPageCreated: (freshPage) => {
          freshPage.on('request', (request) => {
            if (request.url().startsWith(trackingPixelUrl)) trackingPixelRequests.push(request.url());
          });
        },
      });
      // The link opens the Home's own viewer page, not the App.
      await sharePage.getByRole('button', { name: 'Continue', exact: true }).click({ timeout: 120_000 });
      const sharedMessages = sharePage.locator('#public-share-viewer [data-message-id]');
      await expect(sharedMessages.getByText(message)).toHaveCount(1, { timeout: 120_000 });
      await expect(sharedMessages.filter({ hasText: 'Agent-authored image boundary' })).toContainText(trackingPixelAlt, { timeout: 120_000 });
      expect(trackingPixelRequests).toEqual([]);
      await sharePage.context().close().catch(() => {});
    } catch (error) {
      thrown = error;
      throw error;
    } finally {
      if (thrown) {
        await testInfo.attach('browser-diagnostics.md', { body: diagnostics(), contentType: 'text/markdown' });
      }
    }
  });
});
