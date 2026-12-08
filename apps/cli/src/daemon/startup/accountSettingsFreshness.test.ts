import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  refreshAccountSettingsForMinimumVersion: vi.fn(),
}));

vi.mock('@/settings/accountSettings/refreshAccountSettingsForMinimumVersion', () => ({
  refreshAccountSettingsForMinimumVersion: mocks.refreshAccountSettingsForMinimumVersion,
}));

import { refreshAccountSettingsForDaemonRequest } from './accountSettingsFreshness';

describe('refreshAccountSettingsForDaemonRequest', () => {
  it('uses the version-checked cache fast-path instead of forcing an HTTP refresh when the hint is satisfied', async () => {
    mocks.refreshAccountSettingsForMinimumVersion.mockResolvedValueOnce({ settingsVersion: 14 });
    const credentials = {
      token: 'daemon-token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
    };

    await expect(refreshAccountSettingsForDaemonRequest({
      credentials,
      accountSettingsVersionHint: 14,
    })).resolves.toEqual({ ok: true });

    expect(mocks.refreshAccountSettingsForMinimumVersion).toHaveBeenCalledExactlyOnceWith({
      credentials,
      minSettingsVersion: 14,
      mode: 'blocking',
    });
  });

  it('skips blocking HTTP refresh when active snapshot already satisfies minSettingsVersion', async () => {
    const actual = await vi.importActual<typeof import('@/settings/accountSettings/refreshAccountSettingsForMinimumVersion')>(
      '@/settings/accountSettings/refreshAccountSettingsForMinimumVersion',
    );
    const { deriveSettingsSecretsReadKeysForCredentials } = await import('@/settings/secrets/settingsSecretsKey');
    const credentials = {
      token: 'daemon-token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
    };
    const bootstrapAccountSettingsContext = vi.fn();
    mocks.refreshAccountSettingsForMinimumVersion.mockImplementationOnce((params) =>
      actual.refreshAccountSettingsForMinimumVersion({
        ...params,
        deps: {
          resolveScopeKey: () => 'scope-1',
          getActiveSnapshot: () => ({
            source: 'network',
            scopeKey: 'scope-1',
            settings: {} as never,
            settingsVersion: 14,
            loadedAtMs: Date.now(),
            settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials),
          }),
          getActiveLifetimeToken: () => 1,
          bootstrapAccountSettingsContext,
        },
      }),
    );

    await expect(refreshAccountSettingsForDaemonRequest({
      credentials,
      accountSettingsVersionHint: 14,
    })).resolves.toEqual({ ok: true });

    expect(bootstrapAccountSettingsContext).toHaveBeenCalledTimes(0);
  });
});
