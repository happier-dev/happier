import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

const { fetchChanges } = vi.hoisted(() => ({
  fetchChanges: vi.fn(),
}));

vi.mock('@/api/changes', () => ({
  fetchChanges,
}));

vi.mock('@/api/connection/requestSupervision/reportRequestOutcomeToSupervisor', () => ({
  handleRequestAuthenticationFailure: vi.fn(() => false),
}));

import {
  commitActiveAcpCatalog,
  commitActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { runSessionChangesSyncOnConnect } from './session/sessionChangesSyncOnConnect';

describe('Runtime Account settings unrelated-write fan-out cost contracts', () => {
  afterEach(() => {
    vi.clearAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('keeps absent acpCatalog ready (never resetting to loading) on unrelated Account settings version advances', () => {
    const scopeKey = 'acct-settings-fanout';
    const rawV1 = { sessionListLayoutV1: 'projects' };
    commitActiveAccountSettingsSnapshot({
      source: 'network',
      scopeKey,
      settings: accountSettingsParse(rawV1),
      rawSettings: rawV1,
      settingsVersion: 1,
      loadedAtMs: 1_000,
      settingsSecretsReadKeys: [],
    });
    const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
    commitActiveAcpCatalog({
      scopeKey,
      lifetimeToken,
      catalog: { status: 'ready', revision: 'absent', sourceSettingsVersion: 1, backends: [] } as never,
    });
    expect(getActiveAccountSettingsSnapshot()?.acpCatalog).toMatchObject({ status: 'ready', revision: 'absent' });

    // Unrelated Account setting write advances settingsVersion 1 -> 2 without acpCatalogSettingsV1.
    const rawV2 = { sessionListLayoutV1: 'recent_activity' };
    commitActiveAccountSettingsSnapshot({
      source: 'network',
      scopeKey,
      settings: accountSettingsParse(rawV2),
      rawSettings: rawV2,
      settingsVersion: 2,
      loadedAtMs: 2_000,
      settingsSecretsReadKeys: [],
    });
    expect(getActiveAccountSettingsSnapshot()?.acpCatalog).toMatchObject({ status: 'ready', revision: 'absent' });

    // Genuine legacy acpCatalogSettingsV1 arrival must still reset absent acpCatalog to loading.
    const rawV3 = { ...rawV2, acpCatalogSettingsV1: { v: 1, backends: [] } };
    commitActiveAccountSettingsSnapshot({
      source: 'network',
      scopeKey,
      settings: accountSettingsParse(rawV3),
      rawSettings: rawV3,
      settingsVersion: 3,
      loadedAtMs: 3_000,
      settingsSecretsReadKeys: [],
    });
    expect(getActiveAccountSettingsSnapshot()?.acpCatalog).toEqual({ status: 'loading' });
  });

  it('issues 0 demanded catalog refreshes in runSessionChangesSyncOnConnect for unrelated Account settings writes, while refreshing legacy-key and direct catalog changes', async () => {
    const scopeKey = 'acct-session-fanout';
    const rawV1 = { sessionListLayoutV1: 'projects' };
    commitActiveAccountSettingsSnapshot({
      source: 'network',
      scopeKey,
      settings: accountSettingsParse(rawV1),
      rawSettings: rawV1,
      settingsVersion: 1,
      loadedAtMs: 1_000,
      settingsSecretsReadKeys: [],
    });

    const refreshCatalogs = vi.fn(async () => {});
    fetchChanges.mockResolvedValueOnce({
      status: 'ok',
      response: {
        nextCursor: 10,
        changes: [
          { cursor: 10, kind: 'account', entityId: 'self', changedAt: 2_000, hint: { settingsVersion: 2 } },
        ],
      },
    });
    await runSessionChangesSyncOnConnect({
      reason: 'live',
      token: 'tok-1',
      sessionId: 'sess-1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'acct-1',
      readChangesCursor: async () => 9,
      writeChangesCursor: async () => {},
      catchUpSessionMessages: async () => {},
      syncSessionSnapshotFromServer: async () => true,
      refreshAccountSettingsForMinimumVersion: async () => {
        const rawV2 = { sessionListLayoutV1: 'recent_activity' };
        commitActiveAccountSettingsSnapshot({
          source: 'network',
          scopeKey,
          settings: accountSettingsParse(rawV2),
          rawSettings: rawV2,
          settingsVersion: 2,
          loadedAtMs: 2_000,
          settingsSecretsReadKeys: [],
        });
      },
      refreshDemandedAccountCatalogs: refreshCatalogs,
      onDebug: vi.fn(),
    });
    // Unrelated Account settings write -> 0 catalog refreshes.
    expect(refreshCatalogs).not.toHaveBeenCalled();

    // Legacy mcpServersSettingsV1 present -> refreshes only mcpServers.
    fetchChanges.mockResolvedValueOnce({
      status: 'ok',
      response: {
        nextCursor: 11,
        changes: [
          { cursor: 11, kind: 'account', entityId: 'self', changedAt: 3_000, hint: { settingsVersion: 3 } },
        ],
      },
    });
    await runSessionChangesSyncOnConnect({
      reason: 'live',
      token: 'tok-1',
      sessionId: 'sess-1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'acct-1',
      readChangesCursor: async () => 10,
      writeChangesCursor: async () => {},
      catchUpSessionMessages: async () => {},
      syncSessionSnapshotFromServer: async () => true,
      refreshAccountSettingsForMinimumVersion: async () => {
        const rawV3 = { sessionListLayoutV1: 'recent_activity', mcpServersSettingsV1: { v: 1, servers: [] } };
        commitActiveAccountSettingsSnapshot({
          source: 'network',
          scopeKey,
          settings: accountSettingsParse(rawV3),
          rawSettings: rawV3,
          settingsVersion: 3,
          loadedAtMs: 3_000,
          settingsSecretsReadKeys: [],
        });
      },
      refreshDemandedAccountCatalogs: refreshCatalogs,
      onDebug: vi.fn(),
    });
    expect(refreshCatalogs).toHaveBeenCalledTimes(1);
    expect(refreshCatalogs).toHaveBeenCalledWith(['mcpServers']);
  });
});
