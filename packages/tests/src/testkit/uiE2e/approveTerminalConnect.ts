import { type Page } from '@playwright/test';

type TerminalConnectApproveLocator = Readonly<{
  count: () => Promise<number>;
  click: (options?: Readonly<{ timeout?: number; noWaitAfter?: boolean }>) => Promise<void>;
}>;

export type TerminalConnectApprovePage = Readonly<{
  locator: (selector: string) => TerminalConnectApproveLocator;
  getByTestId?: (testId: string) => TerminalConnectApproveLocator;
  getByRole: (role: 'button', options: Readonly<{
    name: string;
    exact?: boolean;
    disabled?: boolean;
  }>) => TerminalConnectApproveLocator;
  waitForTimeout: (ms: number) => Promise<void>;
  waitForURL?: (matcher: (url: URL) => boolean, options?: Readonly<{ timeout?: number }>) => Promise<void>;
}>;

function first(locator: TerminalConnectApproveLocator): TerminalConnectApproveLocator {
  const maybeWithFirst = locator as TerminalConnectApproveLocator & { first?: () => TerminalConnectApproveLocator };
  return typeof maybeWithFirst.first === 'function' ? maybeWithFirst.first() : locator;
}

async function findVisibleApproveLocator(
  page: TerminalConnectApprovePage,
  enabledOnly: boolean,
): Promise<TerminalConnectApproveLocator | null> {
  const enabledSelector = enabledOnly ? ':not(:disabled):not([aria-disabled="true"])' : '';
  const visibleByTestId = first(page.locator(`[data-testid="terminal-connect-approve"]:visible${enabledSelector}`));
  if ((await visibleByTestId.count()) > 0) {
    return visibleByTestId;
  }

  const roleButton = first(page.getByRole('button', {
    name: 'Accept Connection',
    exact: true,
    disabled: enabledOnly ? false : undefined,
  }));
  if ((await roleButton.count()) > 0) {
    return roleButton;
  }

  return null;
}

async function didLeaveTerminalConnect(page: TerminalConnectApprovePage, timeoutMs: number): Promise<boolean> {
  if (typeof page.waitForURL !== 'function') {
    return true;
  }

  try {
    await page.waitForURL((url) => !url.pathname.startsWith('/terminal/connect'), { timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

export async function approveTerminalConnect(params: Readonly<{
  page: Page | TerminalConnectApprovePage;
  timeoutMs?: number;
  cliAuthentication?: Promise<void>;
}>): Promise<void> {
  const { page, timeoutMs = 60_000, cliAuthentication } = params;
  const intervalMs = 250;
  const deadlineAt = performance.now() + timeoutMs;
  const remainingMs = () => Math.max(1, Math.ceil(deadlineAt - performance.now()));
  let stopped = false;
  let clicked = false;
  let expectation = 'waiting for an enabled Accept Connection button';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(
      `Terminal Connect did not complete within ${timeoutMs} ms: ${expectation}`,
    )), timeoutMs);
  });
  const authentication = cliAuthentication?.then(() => {
    if (!clicked) throw new Error('CLI authenticated before the Accept Connection click');
  }, (cause: unknown) => {
    throw new Error(`CLI authentication failed: ${expectation}`, { cause });
  });
  const acknowledgements = [
    first(page.locator('[data-testid="terminal-connect-continue"]:visible')),
    first(page.locator('[data-testid="web-modal-confirm"]:visible')),
    first(page.locator('[data-testid="web-modal-button-0"]:visible')),
  ];

  async function driveBrowser() {
    let acknowledged: TerminalConnectApproveLocator | undefined;
    while (!stopped) {
      const approve = await findVisibleApproveLocator(page, true);
      if (stopped) return;
      if (approve && !acknowledged) {
        clicked = true;
        expectation = 'clicked approval and waiting for the browser to process it';
        await approve.click({ timeout: remainingMs(), noWaitAfter: true });
      }
      if (clicked && !stopped) {
        if (acknowledged && (await acknowledged.count()) === 0) acknowledged = undefined;
        if (!acknowledged) {
          for (const action of acknowledgements) {
            if ((await action.count()) === 0) continue;
            if (stopped) return;
            await action.click({ timeout: remainingMs(), noWaitAfter: true });
            acknowledged = action;
            break;
          }
        }
        const approvalVisible = await findVisibleApproveLocator(page, false);
        if (stopped) return;
        expectation = approvalVisible
          ? 'clicked approval and the button is still visible in the browser'
          : 'clicked approval and the button disappeared, browser completion is still pending';
        if (!authentication && (acknowledged || !approvalVisible)
          && await didLeaveTerminalConnect(page, Math.min(intervalMs, remainingMs()))) {
          return;
        }
      }
      if (!stopped) await page.waitForTimeout(Math.min(intervalMs, remainingMs()));
    }
  }

  try {
    await Promise.race([deadline, driveBrowser(), ...(authentication ? [authentication] : [])]);
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
}
