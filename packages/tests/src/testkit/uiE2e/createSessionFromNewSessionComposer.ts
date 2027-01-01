import { expect, type Page } from '@playwright/test';

import { gotoDomContentLoadedWithPathFallback, gotoDomContentLoadedWithRetries, type NavigationOptions } from './pageNavigation';
import { selectNewSessionAgent } from './selectNewSessionAgent';

export type CreateSessionFromNewSessionComposerReadiness = 'route' | 'first-turn-reload-safe';

export type CreatedSessionFromNewSessionComposer = Readonly<{
  sessionId: string;
  sessionHref: string;
}>;

type CreateSessionFromNewSessionComposerParams = NavigationOptions & Readonly<{
  page: Page;
  uiBaseUrl: string;
  machineId: string;
  prompt: string;
  agentId?: string;
  readiness?: CreateSessionFromNewSessionComposerReadiness;
  newSessionUrl?: string;
  confirmStart?: () => Promise<void>;
}>;

type MachineSelectionOpenResult = 'picker_open' | 'returned_to_new';

const COMMITTED_TRANSCRIPT_MESSAGE_SELECTOR = '[data-testid^="transcript-message-"]:not([data-testid*=":"])';

export function visibleNewSessionComposer(page: Page) {
  return page.locator('[data-testid="new-session-composer-input"]:visible').first();
}

function normalizePathname(input: string): string {
  try {
    const pathname = new URL(input).pathname.replace(/\/+$/, '');
    return pathname || '/';
  } catch {
    return '/';
  }
}

async function waitForCount(
  page: Page,
  locator: { count: () => Promise<number> },
  expectedCount: number,
  timeoutMs: number,
  pollIntervalMs = 250,
): Promise<boolean> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if ((await locator.count()) === expectedCount) {
      return true;
    }
    await page.waitForTimeout(pollIntervalMs);
  }
  return (await locator.count()) === expectedCount;
}

function machineOptionLocator(page: Page) {
  try {
    return page.locator('[data-testid^="new-session-machine:"], [data-testid^="new-session-machine-option:"]');
  } catch {
    return page.locator('[data-testid^="new-session-machine:"]');
  }
}

type MachineClickResult = 'clicked' | 'absent' | 'present_not_actionable';

async function clickFirstMachineMatch(page: Page, machineId: string): Promise<MachineClickResult> {
  const oldExact = page.getByTestId(`new-session-machine:${machineId}`);
  const exact = (await oldExact.count()) > 0 ? oldExact : page.getByTestId(`new-session-machine-option:${machineId}`);
  if ((await exact.count()) === 0) {
    return 'absent';
  }

  const clickTarget =
    typeof (exact as { first?: () => { click: (options?: { timeout?: number, force?: boolean }) => Promise<void> } }).first === 'function'
      ? (exact as { first: () => { click: (options?: { timeout?: number, force?: boolean }) => Promise<void> } }).first()
      : (exact as { click: (options?: { timeout?: number, force?: boolean }) => Promise<void> });

  try {
    await clickTarget.click({ timeout: 5_000 });
    return 'clicked';
  } catch {
    return 'present_not_actionable';
  }
}

export async function selectCurrentPathCheckoutIfPresent(page: Page): Promise<void> {
  let checkoutChip: ReturnType<Page['getByTestId']>;
  try {
    checkoutChip = page.getByTestId('new-session-checkout-chip');
  } catch {
    return;
  }

  if ((await checkoutChip.count()) === 0) return;
  try {
    await checkoutChip.click({ timeout: 5_000 });
  } catch {
    return;
  }

  const currentPathOption = page.getByTestId('selection-list:worktree-root:option:current_path');
  if (await waitForCount(page, currentPathOption, 1, 5_000)) {
    await currentPathOption.click({ timeout: 5_000 });
  }
}

export async function openNewSessionMachineSelection(
  params: NavigationOptions & Readonly<{
    page: Page;
    uiBaseUrl: string;
    popoverWaitMs?: number;
    routeFallbackWaitMs?: number;
  }>,
): Promise<MachineSelectionOpenResult> {
  const popoverWaitMs = params.popoverWaitMs ?? 3_000;
  const routeFallbackWaitMs = params.routeFallbackWaitMs ?? 60_000;
  const machineChip = params.page.getByTestId('agent-input-machine-chip');
  const machineOptions = machineOptionLocator(params.page).first();
  const machineChipCount = await machineChip.count();

  if (machineChipCount > 0) {
    try {
      await machineChip.click({ timeout: 5_000 });
      if (await waitForCount(params.page, machineOptions, 1, popoverWaitMs)) {
        return 'picker_open';
      }
    } catch {
      // The route picker is the canonical fallback when the inline composer chip
      // is temporarily covered by an animation or overlay.
    }

  }

  const pickerUrl = new URL(`${params.uiBaseUrl}/new/pick/machine`);
  const currentUrl = new URL(params.page.url());
  if (normalizePathname(currentUrl.toString()) === '/new') {
    pickerUrl.search = currentUrl.search;
  }
  await gotoDomContentLoadedWithPathFallback(
    params.page,
    pickerUrl.toString(),
    '/new/pick/machine',
    routeFallbackWaitMs,
    params,
  );

  const startedAt = Date.now();
  while (Date.now() - startedAt < routeFallbackWaitMs) {
    if ((await machineOptions.count()) === 1) {
      return 'picker_open';
    }

    if (normalizePathname(params.page.url()) === '/new') {
      return 'returned_to_new';
    }

    await params.page.waitForTimeout(250);
  }

  await expect(machineOptions).toHaveCount(1, { timeout: 1 });
  return 'picker_open';
}

export async function openNewSessionPathSelection(
  params: NavigationOptions & Readonly<{
    page: Page;
    uiBaseUrl: string;
    popoverWaitMs?: number;
    routeFallbackWaitMs?: number;
  }>,
): Promise<void> {
  const popoverWaitMs = params.popoverWaitMs ?? 3_000;
  const routeFallbackWaitMs = params.routeFallbackWaitMs ?? 60_000;
  // Phase 11 SelectionList migration: the path picker is backed by the
  // SelectionList primitive; the input mounts under
  // `path-selection-list:header:input`. The legacy `path-selector-input`
  // testID was deleted with `PathSelector.tsx` so we no longer accept it.
  const pathInput = params.page.locator(
      '[data-testid="path-selection-list:header:input"]',
  );

  await params.page.getByTestId('agent-input-path-chip').click();
  if (await waitForCount(params.page, pathInput, 1, popoverWaitMs)) {
    return;
  }

  await gotoDomContentLoadedWithPathFallback(
    params.page,
    `${params.uiBaseUrl}/new/pick/path`,
    '/new/pick/path',
    routeFallbackWaitMs,
    params,
  );
  await expect(pathInput).toHaveCount(1, { timeout: routeFallbackWaitMs });
}

export async function selectNewSessionMachine(
  params: NavigationOptions & Readonly<{ page: Page; uiBaseUrl: string; machineId: string }>,
): Promise<void> {
  const { page, machineId } = params;
  const machineSelectionResult = await openNewSessionMachineSelection(params);
  const pickDeadlineMs = Date.now() + 120_000;
  while (true) {
    const clickResult = await clickFirstMachineMatch(page, machineId);
    if (clickResult === 'clicked') {
      const openMachinePopover = page.locator('[data-happy-popover-portal-host] [data-testid="new-session-machine-list"]:visible');
      await expect(openMachinePopover).toHaveCount(0, { timeout: 5_000 });
      return;
    }

    if (machineSelectionResult === 'returned_to_new' && clickResult === 'absent') {
      break;
    }

    if (Date.now() > pickDeadlineMs) {
      if (clickResult === 'present_not_actionable') {
        throw new Error(`Machine selector was present but not actionable for machine ${machineId} within 120000ms.`);
      }
      await expect(
        page.locator(
          `[data-testid="new-session-machine:${machineId}"], [data-testid="new-session-machine-option:${machineId}"]`,
        ),
      ).toHaveCount(1, { timeout: 1 });
    }

    await page.waitForTimeout(250);
  }
}

export async function createSessionFromNewSessionComposer(
  params: CreateSessionFromNewSessionComposerParams,
): Promise<CreatedSessionFromNewSessionComposer> {
  const { page, uiBaseUrl } = params;

  if (params.newSessionUrl) {
    // Desktop docks this composer on Home, so the mounted control proves readiness, not the pathname.
    await page.goto(params.newSessionUrl, { waitUntil: 'load', timeout: 120_000 });
    await expect(visibleNewSessionComposer(page)).toHaveCount(1, { timeout: 120_000 });
  } else {
    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/new`, '/new', undefined, params);
  }
  await selectNewSessionMachine(params);

  // The selected Machine can return to the docked composer on its host screen.
  const newSessionComposer = visibleNewSessionComposer(page);
  await expect(newSessionComposer).toHaveCount(1, { timeout: 60_000 });
  await selectCurrentPathCheckoutIfPresent(page);
  if (params.agentId) await selectNewSessionAgent({ page, agentId: params.agentId });

  return sendFromNewSessionComposer(params);
}

export async function sendFromNewSessionComposer(
  params: Pick<CreateSessionFromNewSessionComposerParams, 'page' | 'prompt' | 'confirmStart' | 'readiness'>,
): Promise<CreatedSessionFromNewSessionComposer> {
  const { page, prompt } = params;
  await visibleNewSessionComposer(page).fill(prompt);
  const send = page.getByTestId('new-session-composer-send');
  await expect(send).toBeEnabled({ timeout: 60_000 });
  await send.click();
  await params.confirmStart?.();

  const sessionComposer = page.getByTestId('session-composer-input').filter({ visible: true });
  const openStartedSession = page.getByTestId('new-session-docked-open').filter({ visible: true });
  const composerTimeoutMs = 180_000;
  const composerDeadlineMs = Date.now() + composerTimeoutMs;
  await expect(sessionComposer.or(openStartedSession).first()).toBeVisible({ timeout: composerTimeoutMs });
  if (!(await sessionComposer.first().isVisible())) {
    // The dock can keep showing Open while navigation mounts the Session composer.
    await openStartedSession.first().click();
  }
  await expect(sessionComposer.first()).toBeVisible({ timeout: Math.max(1, composerDeadlineMs - Date.now()) });

  const sessionHref = page.url();
  const pathname = new URL(sessionHref).pathname;
  const parts = pathname.split('/').filter(Boolean);
  const sessionId = parts[0] === 'session' ? parts[1] : null;
  if (!sessionId) {
    throw new Error(`failed to parse session id from url: ${sessionHref}`);
  }

  if (params.readiness === 'first-turn-reload-safe') {
    const committedPrompt = page.locator(COMMITTED_TRANSCRIPT_MESSAGE_SELECTOR).filter({ hasText: prompt });
    if (!(await waitForCount(page, committedPrompt, 1, 180_000))) {
      await expect(committedPrompt).toHaveCount(1, { timeout: 1 });
    }
  }

  return { sessionId, sessionHref };
}

export async function reloadCreatedSessionFromNewSessionComposer(params: Readonly<{
  page: Page;
  session: CreatedSessionFromNewSessionComposer;
  timeoutMs?: number;
}>): Promise<void> {
  const timeoutMs = params.timeoutMs ?? 120_000;
  await gotoDomContentLoadedWithRetries(params.page, params.session.sessionHref, timeoutMs);
  await expect(params.page.getByTestId('transcript-chat-list')).toHaveCount(1, {
    timeout: timeoutMs,
  });
}
