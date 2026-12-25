import { type Page } from '@playwright/test';

import { startTestDaemon, type StartedDaemon } from '../daemon/daemon';
import { approveTerminalConnect } from './approveTerminalConnect';
import { startCliAuthLoginForTerminalConnect } from './cliTerminalConnect';
import { acknowledgeTerminalConnectSuccessIfPresent } from './acknowledgeTerminalConnectSuccessIfPresent';
import { gotoCommittedWithRetries, gotoDomContentLoadedWithPathFallback } from './pageNavigation';
import { ensureAccountReadyForConnect } from './ensureAccountReadyForConnect';
import { ensurePendingTerminalConnectReadyForApproval } from './terminalConnectApprovalFlow';
import { waitForInitialAppUi } from './waitForInitialAppUi';
import { createAccountAndReachConnectMachineState } from './createAccountAndReachConnectMachineState';
import type { CliTestLaunchSpec } from '../process/cliLaunchSpec';
import type { EnvOverrides } from '../env';

type AuthenticateAndStartDaemonParams = Readonly<{
  page: Page;
  testDir: string;
  cliHomeDir: string;
  serverUrl: string;
  uiBaseUrl: string;
  initialUiUrl?: string;
  createAccount?: boolean;
  accountReadyTimeoutMs?: number;
  allowStoredCredentialsWithoutReady?: boolean;
  waitForSignedAccount?: () => Promise<void>;
  beforeTerminalConnect?: (page: Page) => Promise<void>;
  initialUiGotoTimeoutMs?: number;
  initialUiReadyTimeoutMs?: number;
  terminalConnectUrlTimeoutMs?: number;
  daemonStartupTimeoutMs?: number;
  requireMachineControlReady?: boolean;
  extraEnv?: EnvOverrides;
  cliLaunchSpec?: CliTestLaunchSpec;
  variant?: 'dev' | 'stable';
}>;

export async function authenticateTerminal(params: AuthenticateAndStartDaemonParams): Promise<void> {
  await gotoCommittedWithRetries(params.page, params.initialUiUrl ?? params.uiBaseUrl, params.initialUiGotoTimeoutMs);
  await waitForInitialAppUi({
    page: params.page,
    timeoutMs: params.initialUiReadyTimeoutMs,
    reloadOnFailure: false,
  });
  if (params.allowStoredCredentialsWithoutReady === true) {
    try {
      await ensureAccountReadyForConnect({
        page: params.page,
        timeoutMs: params.accountReadyTimeoutMs ?? 120_000,
        clickCreateAccount: params.createAccount !== false,
      });
    } catch (error) {
      const hasStoredCredentials = await params.page.evaluate(() => {
        for (let index = 0; index < localStorage.length; index += 1) {
          const key = localStorage.key(index);
          if (!key?.startsWith('auth_credentials')) continue;
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          try {
            const parsed = JSON.parse(raw) as { token?: unknown };
            if (typeof parsed.token === 'string' && parsed.token.trim()) return true;
          } catch {
            // Keep scanning; a malformed unrelated server scope is not enough.
          }
        }
        return false;
      });
      if (!hasStoredCredentials) throw error;
    }
  } else if (params.createAccount === false) {
    await ensureAccountReadyForConnect({
      page: params.page,
      timeoutMs: params.accountReadyTimeoutMs ?? 120_000,
      clickCreateAccount: false,
    });
  } else {
    await createAccountAndReachConnectMachineState({
      page: params.page,
      requirePersistedAuthCredentials: false,
      waitForSignedAccount: params.waitForSignedAccount,
    });
  }

  await params.beforeTerminalConnect?.(params.page);

  const cliLogin = await startCliAuthLoginForTerminalConnect({
    testDir: params.testDir,
    cliHomeDir: params.cliHomeDir,
    serverUrl: params.serverUrl,
    webappUrl: params.uiBaseUrl,
    cliLaunchSpec: params.cliLaunchSpec,
    connectUrlTimeoutMs: params.terminalConnectUrlTimeoutMs,
    env: {
      ...process.env,
      ...(params.extraEnv ?? {}),
      CI: '1',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_VARIANT: params.variant ?? 'dev',
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    },
  });

  try {
    const gotoConnectUrl = async (url: string, timeoutMs: number): Promise<void> => {
      await gotoDomContentLoadedWithPathFallback(params.page, url, '/terminal/connect', timeoutMs);
    };
    await gotoConnectUrl(cliLogin.connectUrl, params.terminalConnectUrlTimeoutMs ?? 120_000);
    await ensurePendingTerminalConnectReadyForApproval({
      page: params.page,
      connectUrlForBrowser: cliLogin.connectUrl,
      gotoConnectUrl,
      restoreAccount: async () => {
        await ensureAccountReadyForConnect({
          page: params.page,
          timeoutMs: 120_000,
          clickCreateAccount: false,
        });
      },
      timeoutMs: params.terminalConnectUrlTimeoutMs,
    });
    const cliAuthentication = cliLogin.waitForSuccess();
    await approveTerminalConnect({ page: params.page, cliAuthentication });
    await cliAuthentication;
    await acknowledgeTerminalConnectSuccessIfPresent(params.page);
  } finally {
    await cliLogin.stop().catch(() => {});
  }
}

export async function authenticateAndStartDaemon(params: AuthenticateAndStartDaemonParams): Promise<StartedDaemon> {
  await authenticateTerminal(params);
  return await startTestDaemon({
    testDir: params.testDir,
    happyHomeDir: params.cliHomeDir,
    startupTimeoutMs: params.daemonStartupTimeoutMs,
    requireMachineControlReady: params.requireMachineControlReady,
    env: {
      ...process.env,
      ...(params.extraEnv ?? {}),
      CI: '1',
      HAPPIER_HOME_DIR: params.cliHomeDir,
      HAPPIER_SERVER_URL: params.serverUrl,
      HAPPIER_WEBAPP_URL: params.uiBaseUrl,
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_VARIANT: params.variant ?? 'dev',
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    },
    cliLaunchSpec: params.cliLaunchSpec,
  });
}
