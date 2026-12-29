import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { resolveUiWebSourceFingerprint } from '../../src/testkit/process/uiWebSourceFingerprint';
import {
  installVoiceMediaInstrumentation,
  resolveVoiceBrowserQaBeforeAllTimeoutMs,
  startVoiceBrowserQaStack,
  startVoiceQaBoundaryServer,
  type VoiceBrowserQaStack,
  type VoiceQaBoundaryServer,
} from '../../src/testkit/uiE2e/voiceBrowserQaHarness';

import { installFakeTauriDesktopBridge } from '../../src/testkit/uiE2e/fakeTauriDesktop';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';

const verifyRemoval = process.env.HAPPIER_QA_VOICE_VISUAL_REMOVED === '1';
const requestedShell = process.env.HAPPIER_QA_VOICE_SHELL;
const uiExportDir = process.env.HAPPIER_QA_VOICE_EXPORT_DIR;
const shells = requestedShell === 'desktop' ? (['desktop'] as const)
  : requestedShell === 'web' || !verifyRemoval ? (['web'] as const)
  : (['web', 'desktop'] as const);

const run = createRunDirs({ runLabel: 'ui-e2e-voice-media' });

test.describe('voice Q2: production capture with file-backed microphone', () => {
  test.describe.configure({ mode: 'serial' });
  const suiteDir = run.testDir('voice-media-production-capture');
  let stack: VoiceBrowserQaStack | null = null;
  let boundary: VoiceQaBoundaryServer | null = null;
  let uiSourceFingerprint: string | null = null;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(resolveVoiceBrowserQaBeforeAllTimeoutMs());
    // Pin the worker browser before the cold source-entrypoint daemon/Metro
    // bootstrap. Launching a nested Chromium process only after several
    // minutes of child-process startup is rejected intermittently by macOS's
    // Mach rendezvous service, while the already-owned worker browser remains
    // stable throughout the same bootstrap.
    void browser;
    if (verifyRemoval) expect(existsSync(resolve(repoRootDir(), 'packages/voice-visual'))).toBe(false);
    await mkdir(suiteDir, { recursive: true });
    boundary = await startVoiceQaBoundaryServer();
    const uiSourceFingerprintBeforeStart = resolveUiWebSourceFingerprint();
    stack = await startVoiceBrowserQaStack({
      suiteDir,
      uiExportDir,
      storageScope: uiExportDir ? (process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE ?? '') : `e2e-voice-media-${run.runId}`,
      initialLocalSttBaseUrl: new URL('/v1', boundary.baseUrl).href,
      accountMode: 'data_key',
      routeProfile: 'relay',
      daemonAgentEnv: {
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: run.runId,
      },
    });
    uiSourceFingerprint = resolveUiWebSourceFingerprint();
    if (uiSourceFingerprint !== uiSourceFingerprintBeforeStart) {
      throw new Error('ui_source_changed_during_voice_media_runtime_bootstrap');
    }
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await stack?.stopRunnableSessions().catch(() => {});
    await stack?.ui.stop().catch(() => {});
    await stack?.daemon.stop().catch(() => {});
    await stack?.server.stop().catch(() => {});
    await boundary?.stop().catch(() => {});
  });

  for (const shell of shells) {
    test(`${shell} records fixture speech, restores the Session on Back, and releases the microphone`, async ({ page }, testInfo) => {
      test.setTimeout(600_000);
      if (!stack || !boundary) throw new Error('voice media harness missing');
      const desktop = shell === 'desktop';
      if (desktop) {
        await installFakeTauriDesktopBridge(page, { state: { platform: 'windows', strategy: 'custom-controls' } });
      }
      const pageErrors: string[] = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await testInfo.attach('voice-q2-runtime-identity.json', {
        body: Buffer.from(JSON.stringify({
          sourceFingerprint: uiSourceFingerprint,
          uiMode: stack.ui.mode,
        }, null, 2)),
        contentType: 'application/json',
      });
      await installAuthBootstrapStorageSnapshot(page, stack.authBootstrapSnapshot);
      await installVoiceMediaInstrumentation(page);

      const conversationsUrl = new URL('/settings/voice/conversations', stack.uiBaseUrl);
      await page.goto(conversationsUrl.href, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('settings.voice.section.provider')).toBeVisible({ timeout: 60_000 });
      const endpointUrl = new URL('/v1', boundary.baseUrl).href;
      const sttEndpoint = page.getByTestId('voice-speech-setting:baseUrl.field');
      await expect(sttEndpoint).toBeVisible({ timeout: 60_000 });
      await expect(sttEndpoint).toHaveValue(endpointUrl);
      if (verifyRemoval) await expect(page.locator('[data-testid^="settings.voice.visual."]')).toHaveCount(0);
      if (desktop) await expect(page.getByTestId('desktop-window-controls-minimize')).toBeVisible();

      const sessionId = await spawnSessionFromDaemon({
        daemon: stack.daemon,
        directory: suiteDir,
        signal: AbortSignal.timeout(120_000),
      });
      const composer = page.getByTestId('session-composer-input');
      const sessionPath = `/session/${sessionId}`;
      const sessionUrl = new URL(sessionPath, stack.uiBaseUrl);
      const homeServerId = stack.authBootstrapSnapshot.sessionStorage.activeServerId;
      if (!homeServerId) throw new Error('Voice fixture is missing its Home server ID');
      sessionUrl.searchParams.set('serverId', homeServerId);
      await page.goto(sessionUrl.href, { waitUntil: 'domcontentloaded', timeout: 120_000 });
      await expect(composer).toBeVisible({ timeout: 120_000 });
      await expect(page.getByTestId('voice-top-bar-rest')).toBeVisible({ timeout: 60_000 });

      const media = () => page.evaluate(() => (window as typeof window & {
        __happierVoiceMediaQa?: {
          calls: number;
          activeTracks: number;
          stoppedTracks: number;
          maxInputLevel: number;
          tracks: ReadonlyArray<{ kind: string; readyState: MediaStreamTrackState }>;
        };
      }).__happierVoiceMediaQa);
      expect(await media()).toMatchObject({ calls: 0, activeTracks: 0, tracks: [] });
      await page.getByTestId('voice-top-bar-rest').click();
      const label = page.getByTestId('voice-top-bar-label');
      const end = page.getByTestId('voice-top-bar-transport-end');
      const send = page.getByTestId('voice-top-bar-transport-send');
      const transcript = page.getByTestId('transcript-chat-list');
      const glance = page.getByTestId('voice-glance-popover');
      const settings = glance.getByTestId('voice-glance-popover-settings');

      await expect(label).toHaveAccessibleName(/Listening/, { timeout: 60_000 });
      const listeningMedia = await media();
      await testInfo.attach('voice-q2-listening.json', {
        body: JSON.stringify({ shell, media: listeningMedia, pageErrors }),
        contentType: 'application/json',
      });
      expect(listeningMedia).toMatchObject({
        calls: 1,
        activeTracks: 1,
        stoppedTracks: 0,
        tracks: [{ kind: 'audio', readyState: 'live' }],
      });
      await expect.poll(async () => (await media())?.maxInputLevel, { timeout: 30_000 }).toBeGreaterThan(0.005);

      const originalUrl = page.url();
      const browserHistory = await page.context().newCDPSession(page);
      await label.focus();
      await page.keyboard.press('Enter');
      await expect(glance).toBeVisible();
      await settings.focus();
      await page.keyboard.press('Escape');
      await expect(glance).toBeHidden();
      await expect(label).toBeFocused();

      await page.keyboard.press('Enter');
      await settings.focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/settings\/voice(?:[?#]|$)/);
      await expect(end).toBeVisible();
      await expect(glance).toBeHidden();
      const { currentIndex, entries } = await browserHistory.send('Page.getNavigationHistory');
      const previousEntry = entries[currentIndex - 1];
      expect(previousEntry?.url).toBe(originalUrl);
      await browserHistory.send('Page.navigateToHistoryEntry', { entryId: previousEntry.id });
      await browserHistory.detach();
      await expect.soft(page).toHaveURL(originalUrl);
      await expect.soft(composer).toBeVisible();
      await expect(label).toHaveAccessibleName(/Listening/);
      await expect.poll(media).toMatchObject({ calls: 1, activeTracks: 1, stoppedTracks: 0 });
      await label.press('Enter');
      await expect(glance.getByTestId('voice-glance-popover-transport-end')).toBeVisible();
      await settings.focus();
      await page.keyboard.press('Escape');
      await expect(label).toBeFocused();

      // Let the file-backed device deliver the complete short utterance.
      await page.waitForTimeout(3_000);
      const requestsBeforeSend = boundary.getTranscriptionRequestCount();
      await send.click();
      try {
        await expect.poll(() => boundary?.getTranscriptionRequestCount() ?? 0, { timeout: 60_000 })
          .toBe(requestsBeforeSend + 1);
      } catch (error) {
        const status = await label.getAttribute('aria-label', { timeout: 1_000 }).catch(() => null);
        throw new Error(`No speech POST after Send (${shell}); Voice status: ${status ?? 'unavailable'}`, { cause: error });
      } finally {
        await testInfo.attach('voice-q2-after-send.json', {
          body: JSON.stringify({
            shell,
            media: await media(),
            requestCount: boundary.getTranscriptionRequestCount(),
            lastRequest: boundary.getLastTranscriptionRequest(),
            pageErrors,
          }),
          contentType: 'application/json',
        });
      }
      expect(boundary.getLastTranscriptionRequest()).toMatchObject({
        contentType: expect.stringMatching(/^multipart\/form-data;\s*boundary=/i),
        bodyByteLength: expect.any(Number),
      });
      expect(boundary.getLastTranscriptionRequest()?.bodyByteLength ?? 0).toBeGreaterThan(1_024);
      await expect(transcript.getByText('check repository status', { exact: true })).toHaveCount(1, {
        timeout: 120_000,
      });
      await expect(page).toHaveURL(originalUrl);
      await end.click();
      await expect(end).toBeHidden();
      await expect.poll(async () => {
        const current = await media();
        return current && { activeTracks: current.activeTracks, allTracksStopped: current.stoppedTracks === current.calls };
      }).toEqual({ activeTracks: 0, allTracksStopped: true });

      const endMedia = await media();
      if (uiExportDir) expect(stack.ui.mode).toBe('export');
      expect(pageErrors).toEqual([]);
      console.log('Voice capture and Send verified', {
        shell,
        tracksWhileListening: listeningMedia?.tracks,
        requestCount: boundary.getTranscriptionRequestCount() - requestsBeforeSend,
        requestBytes: boundary.getLastTranscriptionRequest()?.bodyByteLength,
      });
      await testInfo.attach('voice-q2-production-capture.json', {
        body: Buffer.from(JSON.stringify({ sessionId, desktop, originalUrl, media: endMedia }, null, 2)),
        contentType: 'application/json',
      });
    });
  }
});
