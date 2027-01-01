import { expect, type Page } from '@playwright/test';

import { gotoDomContentLoadedWithPathFallback } from './pageNavigation';

async function setSessionSettingsSwitch(params: Readonly<{
  page: Page;
  route: string;
  testId: string;
  enabled: boolean;
}>): Promise<void> {
  await gotoDomContentLoadedWithPathFallback(
    params.page,
    params.route,
    new URL(params.route).pathname,
  );

  const item = params.page.getByTestId(params.testId);
  await expect(item).toHaveCount(1, { timeout: 60_000 });

  const toggle = item.getByRole('switch');
  await expect(toggle).toHaveCount(1, { timeout: 60_000 });
  const checked = String(params.enabled);
  if ((await toggle.getAttribute('aria-checked')) !== checked) {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-checked', checked, { timeout: 60_000 });
}

export async function setSessionReplayEnabled(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  enabled: boolean;
}>): Promise<void> {
  await setSessionSettingsSwitch({
    page: params.page,
    route: `${params.uiBaseUrl}/settings/session/resume`,
    testId: 'settings-session-replay-enabled-item',
    enabled: params.enabled,
  });
}

export async function ensureSessionReplayForkEnabled(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
}>): Promise<void> {
  await setSessionReplayEnabled({ ...params, enabled: true });
}

export async function ensureSessionTranscriptToolCallsGrouped(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
}>): Promise<void> {
  await setSessionSettingsSwitch({
    page: params.page,
    route: `${params.uiBaseUrl}/settings/session/transcript`,
    testId: 'settings-session-transcript-tool-calls-group',
    enabled: true,
  });
}
