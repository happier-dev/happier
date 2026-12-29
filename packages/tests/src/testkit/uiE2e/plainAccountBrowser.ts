import type { Page } from '@playwright/test';

import { createTestAuth } from '../auth';
import { buildCredentialsAuthBootstrapStorageSnapshot } from './buildAuthBootstrapStorageSnapshot';
import { gotoDomContentLoadedWithRetries } from './pageNavigation';
import { seedDismissedPendingSetupIntent } from './pendingSetupIntent';
import { installAuthBootstrapStorageSnapshot } from './readLegacyAuthSecretFromLocalStorage';
import { waitForInitialAppUi } from './waitForInitialAppUi';

/** A Home whose new Accounts store plain content, so a test can seed readable Sessions over HTTP. */
export const PLAIN_ACCOUNT_SERVER_ENV = {
  HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
  HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
  AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
  HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
  HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
  HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
} as const;

export async function createPlainAccountToken(serverBaseUrl: string): Promise<string> {
  const auth = await createTestAuth(serverBaseUrl, { allowPlain: true });
  if ('accountMachineKey' in auth) throw new Error('Expected a Plain fixture Account');
  return auth.token;
}

/**
 * Opens the App signed in to a seeded Plain Account. The credentials are installed as an init script, so later
 * navigations of the same page stay signed in. Specs using it apply `secretBearingBrowserCapturePolicy`.
 */
export async function openAppWithPlainAccount(page: Page, params: Readonly<{
  uiBaseUrl: string;
  serverBaseUrl: string;
  serverId: string;
  storageScope: string;
  token: string;
}>): Promise<void> {
  await seedDismissedPendingSetupIntent(page, params.storageScope);
  await installAuthBootstrapStorageSnapshot(page, buildCredentialsAuthBootstrapStorageSnapshot({
    serverUrl: params.serverBaseUrl,
    serverIdentityId: params.serverId,
    storageScope: params.storageScope,
    credentials: { token: params.token },
  }));
  const homeUrl = new URL('/', params.uiBaseUrl);
  homeUrl.searchParams.set('server', params.serverBaseUrl);
  homeUrl.searchParams.set('happier_hmr', '0');
  await gotoDomContentLoadedWithRetries(page, homeUrl.href, 300_000);
  await waitForInitialAppUi({ page, timeoutMs: 180_000 });
}
