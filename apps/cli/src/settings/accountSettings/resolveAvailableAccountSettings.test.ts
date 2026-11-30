import { accountSettingsParse } from '@happier-dev/protocol';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { Credentials } from '@/persistence';

import {
  getActiveAccountSettingsSnapshot,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from './activeAccountSettingsSnapshot';
import { resolveAvailableAccountSettings } from './resolveAvailableAccountSettings';
import { resolveAccountSettingsScopeKey } from './accountSettingsScopeKey';
import { createActionSettingsProvider } from '../actionsSettingsProvider';

function credentials(token: string): Credentials {
  return {
    token,
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
  };
}

describe('resolveAvailableAccountSettings', () => {
  const originalMode = process.env.HAPPIER_ACCOUNT_SETTINGS_MODE;

  beforeEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
  });

  afterEach(() => {
    if (originalMode === undefined) delete process.env.HAPPIER_ACCOUNT_SETTINGS_MODE;
    else process.env.HAPPIER_ACCOUNT_SETTINGS_MODE = originalMode;
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('does not return the active Account B snapshot to a caller that supplied Account A credentials', async () => {
    const accountA = credentials('account-a');
    const accountB = credentials('account-b');
    const activeAccountB = {
      source: 'network' as const,
      settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
      settingsVersion: 4,
      loadedAtMs: 4,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey(accountB),
    };
    setActiveAccountSettingsSnapshot(activeAccountB);
    process.env.HAPPIER_ACCOUNT_SETTINGS_MODE = 'never';

    const resolved = await resolveAvailableAccountSettings({ credentials: accountA });

    expect(resolved).not.toBe(activeAccountB.settings);
    expect(getActiveAccountSettingsSnapshot()?.scopeKey).toBe(
      resolveAccountSettingsScopeKey(accountA),
    );
  });

  it('does not treat source-none defaults as a readable Account creation preference', async () => {
    const account = credentials('account-without-readable-settings');
    process.env.HAPPIER_ACCOUNT_SETTINGS_MODE = 'never';
    const resolved = await resolveAvailableAccountSettings({ credentials: account });
    expect(getActiveAccountSettingsSnapshot()).toMatchObject({ source: 'none', scopeKey: resolveAccountSettingsScopeKey(account) });
    expect(resolved).toBeNull();
    expect(await resolveAvailableAccountSettings({ credentials: account })).toBeNull();
    expect(createActionSettingsProvider({ scopeKey: resolveAccountSettingsScopeKey(account) }).getAccountSettings()).toBeNull();
  });

  it('leaves focused Settings published when a finite read has no available Settings', async () => {
    const focused = credentials('focused-settings');
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 9,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(focused) });
    const incumbent = getActiveAccountSettingsSnapshot();
    process.env.HAPPIER_ACCOUNT_SETTINGS_MODE = 'never';

    expect(await resolveAvailableAccountSettings({ credentials: credentials('finite-settings'), publication: 'invocation' })).toBeNull();
    expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
  });

  it('cancels a finite fallback read at Home and leaves the foreground Settings untouched', async () => {
    delete process.env.HAPPIER_ACCOUNT_SETTINGS_MODE;
    const controller = new AbortController();
    const wire = Promise.withResolvers<{ status: number; data: unknown }>();
    const started = Promise.withResolvers<void>();
    let transportSignal: { readonly aborted: boolean } | undefined;
    const settings = vi.spyOn(axios, 'get').mockImplementation(async (_url, config) => {
      transportSignal = config?.signal;
      started.resolve();
      return wire.promise;
    });
    const resolved = runWithServerHttpBaseUrl('https://finite-settings.test', () => resolveAvailableAccountSettings({
      credentials: { token: 'finite-cancelled-settings', encryption: null },
      publication: 'invocation', signal: controller.signal,
    })).catch((error: unknown) => error);
    try {
      await started.promise;
      controller.abort();
      wire.resolve({ status: 200, data: { version: 3, content: null } });
      expect(await resolved).toMatchObject({ name: 'AbortError' });
      expect(transportSignal?.aborted).toBe(true);
      expect(getActiveAccountSettingsSnapshot()).toBeNull();
    } finally {
      wire.resolve({ status: 200, data: { version: 3, content: null } });
      await resolved;
      settings.mockRestore();
    }
  });

  it('admits default-on upkeep after a readable Account snapshot establishes stored absence', async () => {
    const account = credentials('account-with-readable-empty-settings');
    const settings = accountSettingsParse({ memoryUseInNewBots: false });
    setActiveAccountSettingsSnapshot({ source: 'network', settings,
      rawSettings: { memoryUseInNewBots: false }, settingsVersion: 0, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(account) });
    expect(await resolveAvailableAccountSettings({ credentials: account })).toBe(settings);
    expect(createActionSettingsProvider({ scopeKey: resolveAccountSettingsScopeKey(account) }).getAccountSettings())
      .toMatchObject({ memoryUpkeepInNewBots: true, memoryUseInNewBots: false });
  });
});
