import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import type { SocketCollector } from '../../src/testkit/socketClient';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { expect, test, type WebSocketRoute } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createRunDirs } from '../../src/testkit/runDir';
import {
  anySessionAttentionIndicator,
  connectAuthenticatedSessionPublisher,
  expectRowInSection,
  expectRowNotInSection,
  publishAgentState,
  publishRuntimeActivity,
  startPresenceKeepAlive,
  seedAttentionSession,
  seedReadyMarker,
  sessionAttentionIndicator,
  sessionListAttentionTestIds,
  sessionRow,
  sessionStatusWord,
  sessionWorkingSpinner,
  updateSessionRuntimeStatus,
} from '../../src/testkit/uiE2e/sessionListAttentionStatus';
import { createPlainAccountToken, openAppWithPlainAccount, PLAIN_ACCOUNT_SERVER_ENV } from '../../src/testkit/uiE2e/plainAccountBrowser';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
test.use(secretBearingBrowserCapturePolicy);

let rowServerId: string;

const run = createRunDirs({ runLabel: 'ui-e2e-session-list-attention-status' });

const STORAGE_SCOPE = `e2e-session-list-attention-status-${run.runId}`;

test.describe('ui e2e: session list attention status', () => {
  const suiteDir = run.testDir('session-list-attention-status-suite');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let token: string | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    await mkdir(suiteDir, { recursive: true });

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: PLAIN_ACCOUNT_SERVER_ENV,
    });

    token = await createPlainAccountToken(server.baseUrl);

    rowServerId = await resolveCanonicalServerIdForUi(server.baseUrl);

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: STORAGE_SCOPE,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('marks working rows, says finished rows are unread, and leaves quiet rows unmarked', async ({ page }) => {
    test.setTimeout(420_000);
    if (!server || !token || !uiBaseUrl) throw new Error('missing session list attention fixtures');

    const quiet = await seedAttentionSession({ baseUrl: server.baseUrl, token, title: `Quiet attention ${run.runId}` });
    const working = await seedAttentionSession({ baseUrl: server.baseUrl, token, title: `Working attention ${run.runId}` });
    const ready = await seedAttentionSession({ baseUrl: server.baseUrl, token, title: `Ready attention ${run.runId}` });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });
    for (const session of [quiet, working, ready]) {
      await expect(sessionRow(page, session.id, rowServerId)).toHaveCount(1, { timeout: 120_000 });
    }

    const workingPublisher = await connectAuthenticatedSessionPublisher({
      baseUrl: server.baseUrl,
      token,
      sessionId: working.id,
    });
    try {
      await updateSessionRuntimeStatus({ baseUrl: server.baseUrl, token, sessionId: working.id, latestTurnStatus: 'in_progress' });
      await seedReadyMarker({ baseUrl: server.baseUrl, token, sessionId: ready.id });
      await updateSessionRuntimeStatus({ baseUrl: server.baseUrl, token, sessionId: ready.id, latestTurnStatus: 'completed' });

      await expect(sessionWorkingSpinner(page, working.id, rowServerId)).toHaveCount(1, { timeout: 60_000 });
      // A finished row says its news in the title's weight, not with a second mark.
      await expect(sessionRow(page, ready.id, rowServerId)).toHaveAccessibleName(/unread/i, { timeout: 60_000 });
      await expect(anySessionAttentionIndicator(page, ready.id, rowServerId)).toHaveCount(0);
      await expect(anySessionAttentionIndicator(page, quiet.id, rowServerId)).toHaveCount(0);
      await expect(sessionRow(page, quiet.id, rowServerId)).not.toHaveAccessibleName(/unread|working/i);
      // Status words are off by default.
      await expect(sessionStatusWord(page, working.id, rowServerId)).toHaveCount(0);
    } finally {
      workingPublisher.close();
    }
  });

  test('says the plain state beside the row when status words are on', async ({ page }) => {
    test.setTimeout(420_000);
    if (!server || !token || !uiBaseUrl) throw new Error('missing session list attention fixtures');

    const working = await seedAttentionSession({ baseUrl: server.baseUrl, token, title: `Working words ${run.runId}` });
    const ready = await seedAttentionSession({ baseUrl: server.baseUrl, token, title: `Ready words ${run.runId}` });
    await upsertPlainAccountSettingsV2({
      baseUrl: server.baseUrl, token,
      settings: { sessionListStatusWords: true, sessionListWorkingStatusAnimatedTextEnabled: false },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });
    for (const session of [working, ready]) {
      await expect(sessionRow(page, session.id, rowServerId)).toHaveCount(1, { timeout: 120_000 });
    }

    const workingPublisher = await connectAuthenticatedSessionPublisher({
      baseUrl: server.baseUrl,
      token,
      sessionId: working.id,
    });
    try {
      await updateSessionRuntimeStatus({ baseUrl: server.baseUrl, token, sessionId: working.id, latestTurnStatus: 'in_progress' });
      await seedReadyMarker({ baseUrl: server.baseUrl, token, sessionId: ready.id });
      await updateSessionRuntimeStatus({ baseUrl: server.baseUrl, token, sessionId: ready.id, latestTurnStatus: 'completed' });

      await expect(sessionStatusWord(page, working.id, rowServerId)).toHaveText(/working/i, { timeout: 60_000 });
      await expect(sessionStatusWord(page, ready.id, rowServerId)).toHaveText(/unread/i, { timeout: 60_000 });
    } finally {
      workingPublisher.close();
    }
  });

  test('moves live working rows to the working section and finished ones back to their place', async ({ page }) => {
    test.setTimeout(540_000);
    if (!server || !token || !uiBaseUrl) throw new Error('missing session list attention fixtures');

    const live = await seedAttentionSession({ baseUrl: server.baseUrl, token, title: `Live working placement ${run.runId}` });
    const cancelled = await seedAttentionSession({ baseUrl: server.baseUrl, token, title: `Cancelled working placement ${run.runId}` });

    await page.setViewportSize({ width: 1440, height: 900 });
    await upsertPlainAccountSettingsV2({
      baseUrl: server.baseUrl, token, settings: { sessionListAttentionPlacementV1: 'top' },
    });
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });

    await expect(sessionRow(page, live.id, rowServerId)).toHaveCount(1, { timeout: 120_000 });
    await expect(sessionRow(page, cancelled.id, rowServerId)).toHaveCount(1, { timeout: 120_000 });
    const livePublisher = await connectAuthenticatedSessionPublisher({
      baseUrl: server.baseUrl,
      token,
      sessionId: live.id,
    });
    let cancelledPublisher: Readonly<{ close: () => void }> | null = null;
    try {
      cancelledPublisher = await connectAuthenticatedSessionPublisher({
        baseUrl: server.baseUrl,
        token,
        sessionId: cancelled.id,
      });
      await updateSessionRuntimeStatus({ baseUrl: server.baseUrl, token, sessionId: live.id, latestTurnStatus: 'in_progress' });
      await expect(page.getByTestId(sessionListAttentionTestIds.workingHeader)).toHaveCount(1, { timeout: 60_000 });
      await expectRowInSection({ serverId: rowServerId, page, headerTestId: sessionListAttentionTestIds.workingHeader, sessionId: live.id });
      await expect(sessionRow(page, live.id, rowServerId)).toHaveCount(0);

      await seedReadyMarker({ baseUrl: server.baseUrl, token, sessionId: live.id });
      await updateSessionRuntimeStatus({ baseUrl: server.baseUrl, token, sessionId: live.id, latestTurnStatus: 'completed' });
      // Only a request asks for the person: a finished reply returns to its own place, unread.
      await expect(sessionRow(page, live.id, rowServerId)).toHaveAccessibleName(/unread/i, { timeout: 60_000 });
      await expect(sessionRow(page, live.id, rowServerId, 'working')).toHaveCount(0);
      await expect(sessionRow(page, live.id, rowServerId, 'needsYou')).toHaveCount(0);

      await updateSessionRuntimeStatus({ baseUrl: server.baseUrl, token, sessionId: cancelled.id, latestTurnStatus: 'in_progress' });
      await expectRowInSection({ serverId: rowServerId, page, headerTestId: sessionListAttentionTestIds.workingHeader, sessionId: cancelled.id });
      await updateSessionRuntimeStatus({ baseUrl: server.baseUrl, token, sessionId: cancelled.id, latestTurnStatus: 'cancelled' });
      await expectRowNotInSection({ serverId: rowServerId, page, headerTestId: sessionListAttentionTestIds.workingHeader, sessionId: cancelled.id });
    } finally {
      cancelledPublisher?.close();
      livePublisher.close();
    }
  });
  test('keeps an approved permission settled when an old socket update arrives', async ({ page }) => {
    test.setTimeout(360_000);
    if (!server || !token || !uiBaseUrl) throw new Error('missing session list attention fixtures');

    const session = await seedAttentionSession({ baseUrl: server.baseUrl, token, title: 'Settled permission e2e' });
    const browserDiagnostics = collectBrowserDiagnostics({ page });
    let publisher: SocketCollector | null = null;
    let stopKeepAlive: (() => void) | null = null;
    let pendingUpdate: Readonly<{ route: WebSocketRoute; packet: string }> | null = null;
    const readPendingUpdate = () => pendingUpdate;
    // Replay a real server packet at the transport boundary. The UI still runs its
    // actual decoding, socket handler, batching, store and row subscriptions.
    await page.routeWebSocket(url => url.pathname === '/v1/updates/', route => {
      const upstream = route.connectToServer();
      upstream.onMessage(message => {
        if (typeof message === 'string' && message.startsWith('42')) {
          let event: unknown;
          try { event = JSON.parse(message.slice(2)); } catch { /* Other Socket.IO packets pass through. */ }
          const data: unknown = Array.isArray(event) && event[0] === 'update' ? event[1] : null;
          const body = data && typeof data === 'object' && 'body' in data ? data.body : null;
          if (body && typeof body === 'object' && 'id' in body && body.id === session.id
            && 'pendingPermissionRequestCount' in body && body.pendingPermissionRequestCount === 1) {
            pendingUpdate = { route, packet: message };
          }
        }
        route.send(message);
      });
    });
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await upsertPlainAccountSettingsV2({
        baseUrl: server.baseUrl, token, settings: { sessionListAttentionPlacementV1: 'both' },
      });
      await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });
      await expect(sessionRow(page, session.id, rowServerId)).toHaveCount(1, { timeout: 120_000 });
      publisher = await connectAuthenticatedSessionPublisher({ baseUrl: server.baseUrl, token, sessionId: session.id, thinking: false });
      stopKeepAlive = startPresenceKeepAlive(publisher, session.id);
      await publishRuntimeActivity({ socket: publisher, sessionId: session.id, snapshot: { state: 'active', activeCount: 1 } });
      await publishAgentState({ baseUrl: server.baseUrl, token, sessionId: session.id, pendingPermissionRequestCount: 1,
        agentState: { requests: {
          'e2e-permission': { tool: 'Bash', arguments: { command: 'ls' }, createdAt: Date.now() },
        } },
      });
      const permissionIndicator = sessionAttentionIndicator(page, session.id, 'permission_required', rowServerId);
      await expect(permissionIndicator).toHaveCount(1, { timeout: 60_000 });
      await expectRowInSection({ serverId: rowServerId, page, headerTestId: sessionListAttentionTestIds.attentionHeader, sessionId: session.id });
      await expect.poll(() => pendingUpdate !== null).toBe(true);
      await sessionRow(page, session.id, rowServerId).click();
      // The approval card is the one place the open Session says that a permission waits.
      const approvalCard = page.getByTestId('agentInput.permissionRequests.fixed');
      await expect(approvalCard).toHaveCount(1, { timeout: 60_000 });

      await publishAgentState({ baseUrl: server.baseUrl, token, sessionId: session.id, pendingPermissionRequestCount: 0,
        agentState: { requests: {}, completedRequests: {
          'e2e-permission': { tool: 'Bash', arguments: { command: 'ls' }, status: 'approved', completedAt: Date.now() },
        } },
      });
      await expect(permissionIndicator).toHaveCount(0, { timeout: 60_000 });
      await expect(approvalCard).toHaveCount(0);
      await expect(sessionWorkingSpinner(page, session.id, rowServerId)).toHaveCount(1, { timeout: 60_000 });
      const stale = readPendingUpdate();
      if (!stale) throw new Error('Missing captured pending update');
      stale.route.send(stale.packet);
      // A subsequent real update provides an observable barrier after the replay.
      await publishRuntimeActivity({ socket: publisher, sessionId: session.id, snapshot: { state: 'idle', activeCount: 0 } });
      await expect(sessionWorkingSpinner(page, session.id, rowServerId)).toHaveCount(0, { timeout: 60_000 });
      await expect(permissionIndicator).toHaveCount(0);
      await expect(approvalCard).toHaveCount(0);
      await sessionRow(page, session.id, rowServerId).screenshot({ path: test.info().outputPath('permission-settled-after-stale-update.png') });
    } catch (error) {
      throw appendBrowserDiagnostics(error, browserDiagnostics().replaceAll(token, '[redacted]'));
    } finally {
      stopKeepAlive?.();
      publisher?.close();
    }
  });

  test('keeps quiet background work in Working until its activity is reported idle', async ({ page }) => {
    test.setTimeout(420_000);
    if (!server || !token || !uiBaseUrl) throw new Error('missing session list attention fixtures');

    const session = await seedAttentionSession({ baseUrl: server.baseUrl, token, title: 'Background design review' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await upsertPlainAccountSettingsV2({
      baseUrl: server.baseUrl, token,
      settings: { sessionListAttentionPlacementV1: 'top', sessionListStatusWords: true, sessionListWorkingStatusAnimatedTextEnabled: false },
    });
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: server.baseUrl, serverId: rowServerId, storageScope: STORAGE_SCOPE, token });
    await expect(sessionRow(page, session.id, rowServerId)).toHaveCount(1, { timeout: 120_000 });
    const publisher = await connectAuthenticatedSessionPublisher({ baseUrl: server.baseUrl, token, sessionId: session.id, thinking: false });
    const stopKeepAlive = startPresenceKeepAlive(publisher, session.id);
    try {
      await publishRuntimeActivity({ socket: publisher, sessionId: session.id, snapshot: { state: 'active', activeCount: 1 } });
      await seedReadyMarker({ baseUrl: server.baseUrl, token, sessionId: session.id });
      await updateSessionRuntimeStatus({ baseUrl: server.baseUrl, token, sessionId: session.id, latestTurnStatus: 'completed' });

      // A reply during background work stays in Working and is read by opening it.
      await expectRowInSection({ serverId: rowServerId, page, headerTestId: sessionListAttentionTestIds.workingHeader, sessionId: session.id });
      const workingRow = sessionRow(page, session.id, rowServerId, 'working');
      const workingWord = sessionStatusWord(page, session.id, rowServerId, 'working');
      await expect(sessionWorkingSpinner(page, session.id, rowServerId, 'working')).toHaveCount(1);
      await expect(workingRow).toHaveAccessibleName(/background.*unread/i, { timeout: 60_000 });
      await expect(sessionRow(page, session.id, rowServerId, 'needsYou')).toHaveCount(0);
      await workingRow.click();
      await expect(workingRow).not.toHaveAccessibleName(/unread/i, { timeout: 60_000 });
      await expect(workingWord).toHaveText(/working in background/i);

      // Presence is sent on change, not as a beat: silence past the 120 s signal budget is not news.
      await page.waitForTimeout(125_000);
      await expect(workingWord).toHaveText(/working in background/i);

      // Reported idle ends it, and a new reply is then unread in the row's own place.
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 180_000);
      await expect(workingRow).toHaveCount(1, { timeout: 120_000 });
      await seedReadyMarker({ baseUrl: server.baseUrl, token, sessionId: session.id });
      await publishRuntimeActivity({ socket: publisher, sessionId: session.id, snapshot: { state: 'idle', activeCount: 0 } });
      await expect(workingRow).toHaveCount(0, { timeout: 60_000 });
      await expect(sessionRow(page, session.id, rowServerId)).toHaveAccessibleName(/unread/i, { timeout: 60_000 });
      await expect(sessionRow(page, session.id, rowServerId, 'needsYou')).toHaveCount(0);
    } finally {
      stopKeepAlive();
      publisher.close();
    }
  });
});
