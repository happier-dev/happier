import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

installApprovalCommonModuleMocks();
vi.mock('socket.io-client', async importOriginal =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();

import * as deviceLocalStorage from '@/auth/storage/deviceLocalStorage';
import { createRunnerActivationKeyCustody, type RunnerActivationKeyCustody } from '@/sync/domains/ephemeralRunner/runnerActivationKeyCustody';
import { listRunnerCreatorCustodyActivationIds } from '@/sync/domains/ephemeralRunner/runnerCreatorLaunchCustody';

import { AccountDeletedLocalCleanupError, completeAccountDeletion } from './accountDeletionLifecycle';
describe('completeAccountDeletion', () => {
  let target: ServerAccountScopeLifetime;
  let custody: RunnerActivationKeyCustody;
  let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
  beforeEach(async () => {
    vi.restoreAllMocks();
    connection = await restoreServerAccountForTest({ serverUrl: 'https://account-cleanup.test', accountId: 'account-a',
      credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().activateProfileScope({ serverId: resolveServerProfileScopeIdForIdentifier(connection.home.id), accountId: 'account-a' });
    const captured = captureActiveServerAccountScopeLifetime();
    if (!captured) throw new Error('Expected real Account cleanup lifetime');
    target = captured;
    custody = await createRunnerActivationKeyCustody(target.scope);
  });
  afterEach(async () => { vi.restoreAllMocks(); await connection?.dispose(); connection = null; });
  it('deletes remotely, erases exact Runner custody, then removes local credentials', async () => {
    const remote = vi.fn(async () => {
      expect(await deviceLocalStorage.readDeviceLocalStorageString(custody.keyHandle)).not.toBeNull();
      return { status: 'deleted' as const, unconfirmedExternalSteps: [] };
    });
    const local = vi.fn(async () => {
      expect(await deviceLocalStorage.readDeviceLocalStorageString(custody.keyHandle)).toBeNull();
      expect(await listRunnerCreatorCustodyActivationIds(target.scope)).toEqual([]);
    });
    await completeAccountDeletion({ target, deleteCurrentAccount: remote, replace: vi.fn(), logout: async (o) => { await o?.beforeMutation?.(); await local(); return { kind: 'completed' }; } });
    expect(remote).toHaveBeenCalledOnce();
    expect(local).toHaveBeenCalledOnce();
  });
  it.each([['is deleted', false], ['could not be deleted', true]] as const)('when the Account %s, this device still holds its saved settings: %s', async (_name, kept) => {
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { loadAccountSettings, loadPendingAccountSettings, saveAccountSettings, savePendingAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const other = { ...target.scope, accountId: 'account-b' };
    // Filed before this Home had its own identity.
    const { getServerProfileLegacyServerIds, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    await setServerProfileIdentityForUrl(connection!.home.serverUrl, 'srv_erased_home');
    const [earlierId] = getServerProfileLegacyServerIds('srv_erased_home');
    if (!earlierId) throw new Error('Expected an earlier id of the Home');
    const earlier = { ...target.scope, serverId: earlierId };
    const own = { ...target.scope, serverId: 'srv_erased_home' };
    for (const scope of [own, earlier, other]) {
      saveAccountSettings(scope, settingsParse({ wrapChatCodeBlocks: true }), 3);
      savePendingAccountSettings(scope, { wrapChatCodeBlocks: true });
    }
    await completeAccountDeletion({ target: { ...target, scope: own }, replace: vi.fn(),
      deleteCurrentAccount: async () => { if (kept) throw new Error('failed'); return { status: 'deleted', unconfirmedExternalSteps: [] }; },
      logout: async (o) => { await o?.beforeMutation?.(); return { kind: 'completed' }; } }).catch(() => undefined);
    for (const scope of [own, earlier]) {
      expect([loadAccountSettings(scope).version, loadPendingAccountSettings(scope)]).toEqual(kept ? [3, { wrapChatCodeBlocks: true }] : [null, {}]);
    }
    expect([loadAccountSettings(other).version, loadPendingAccountSettings(other)]).toEqual([3, { wrapChatCodeBlocks: true }]);
  });
  it('says when this device could not remove what it kept, and a retry removes only that', async () => {
    const forget = await import('@/sync/domains/state/forgetStoredAccounts');
    // The browser refuses its database once.
    const stored = vi.spyOn(forget, 'forgetStoredAccounts').mockRejectedValueOnce(new Error('QuotaExceededError'));
    const remote = vi.fn(async () => ({ status: 'deleted' as const, unconfirmedExternalSteps: [] }));
    const logout = vi.fn(async (o?: Readonly<{ beforeMutation?: () => void | Promise<void> }>) => { await o?.beforeMutation?.(); return { kind: 'completed' as const }; });
    const failure = await completeAccountDeletion({ target, deleteCurrentAccount: remote, replace: vi.fn(), logout }).catch(error => error);
    expect(failure).toBeInstanceOf(AccountDeletedLocalCleanupError);
    await expect((failure as AccountDeletedLocalCleanupError).retryLocalCleanup()).resolves.toMatchObject({ kind: 'completed', erasure: { status: 'deleted' } });
    expect(remote).toHaveBeenCalledOnce();
    expect(logout).toHaveBeenCalledOnce();
    expect(stored).toHaveBeenCalledTimes(2);
  });
  it('keeps the note of an erased Account on a phone until its saved lists are gone', async () => {
    const { Platform } = await import('react-native');
    const { MMKV } = await import('react-native-mmkv');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const lists = await import('@/sync/domains/state/warmCachePersistence');
    const os = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const { serverId, accountId } = target.scope;
    const cache = new MMKV({ id: lists.WARM_CACHE_STORAGE_ID });
    let refused: { mockRestore(): void } | undefined;
    try {
      await lists.prepareWarmCacheStorage();
      lists.saveUsageSummaryWarmCache(serverId, accountId, { v: 1, entries: [] });
      const saved = cache.getAllKeys().filter(key => key.includes(accountId));
      expect(saved).toHaveLength(1);
      const remove = MMKV.prototype.delete;
      refused = vi.spyOn(MMKV.prototype, 'delete').mockImplementation(function (this: InstanceType<typeof MMKV>, key: string) {
        if (saved.includes(key)) throw new Error('storage refused');
        remove.call(this, key);
      });
      const remote = vi.fn(async () => ({ status: 'deleted' as const, unconfirmedExternalSteps: [] }));
      const failure = await completeAccountDeletion({ target, deleteCurrentAccount: remote, replace: vi.fn(),
        logout: async o => { await o?.beforeMutation?.(); return { kind: 'completed' }; } }).catch(error => error);
      expect(failure).toBeInstanceOf(AccountDeletedLocalCleanupError);
      const pending = () => TokenStorage.hasPendingNativeAccountErasure(connection!.home.serverUrl, target.scope);
      expect(await pending()).toBe(true);
      refused.mockRestore();
      await expect((failure as AccountDeletedLocalCleanupError).retryLocalCleanup()).resolves.toMatchObject({ kind: 'completed' });
      expect(cache.getAllKeys().filter(key => key.includes(accountId))).toEqual([]);
      expect(await pending()).toBe(false);
      expect(remote).toHaveBeenCalledOnce();
    } finally {
      refused?.mockRestore();
      Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    }
  });
  it.each([['is deleted', undefined], ['could not be deleted', 'key_challenge']] as const)('when the Account %s, the next sign-in here is offered as last time: %s', async (_name, method) => {
    const { lastSignInMethodState } = await import('@/sync/domains/state/onboardingUiState');
    lastSignInMethodState.set('method', 'key_challenge');
    await completeAccountDeletion({ target, replace: vi.fn(),
      deleteCurrentAccount: async () => { if (method) throw new Error('failed'); return { status: 'disabled_pending_completion' }; },
      logout: async (o) => { await o?.beforeMutation?.(); return { kind: 'completed' }; } }).catch(() => undefined);
    expect(lastSignInMethodState.read('method') ?? undefined).toBe(method);
  });
  it('retains local state when remote deletion fails', async () => { const replace = vi.fn(); await expect(completeAccountDeletion({ target, deleteCurrentAccount: async () => { throw new Error('failed'); }, replace, logout: async (o) => { await o?.beforeMutation?.(); return { kind: 'completed' }; } })).rejects.toThrow('failed'); expect(replace).not.toHaveBeenCalled(); expect(await deviceLocalStorage.readDeviceLocalStorageString(custody.keyHandle)).not.toBeNull(); });
  it('continues erasure and reports manual revocation when upstream OAuth revoke is unavailable', async () => {
    const order: string[] = [];
    const result = await completeAccountDeletion({ target,
      readManagedResourcePreview: async () => ({ resources: [], erasureBlocked: false }),
      revokeOauthConnectedAccounts: async () => { order.push('revoke'); throw new Error('daemon offline'); },
      deleteCurrentAccount: async () => { order.push('erase'); return { status: 'deleted', unconfirmedExternalSteps: [] }; },
      replace: vi.fn(),
      logout: async (options) => { await options?.beforeMutation?.(); return { kind: 'completed' }; },
    });
    expect(order).toEqual(['revoke', 'erase']);
    expect(result).toMatchObject({ erasure: { status: 'deleted', unconfirmedExternalSteps: [] }, manualRevokeRequired: true });
  });
  it('retains the manual revoke notice when local cleanup fails after erasure', async () => {
    const failure = await completeAccountDeletion({ target,
      revokeOauthConnectedAccounts: async () => false,
      deleteCurrentAccount: async () => ({ status: 'deleted', unconfirmedExternalSteps: [] }),
      replace: vi.fn(),
      logout: async (options) => { await options?.beforeMutation?.(); throw new Error('cleanup'); },
    }).then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(AccountDeletedLocalCleanupError);
    expect(failure).toMatchObject({ manualRevokeRequired: true });
  });
  it('distinguishes Runner cleanup failure after confirmed deletion and never removes credentials', async () => {
    let credentialsRemoved = false;
    const logout = vi.fn(async (o?: Readonly<{ beforeMutation?: () => void | Promise<void> }>) => {
      await o?.beforeMutation?.();
      credentialsRemoved = true;
      return { kind: 'completed' as const };
    });
    // Device-local storage is the persistence boundary; the custody owners remain real.
    const actualRemove = deviceLocalStorage.removeDeviceLocalStorageString;
    const remove = vi.spyOn(deviceLocalStorage, 'removeDeviceLocalStorageString');
    remove.mockImplementationOnce(async () => { throw new Error('staged file busy'); });
    const remote = vi.fn(async () => ({ status: 'deleted' as const, unconfirmedExternalSteps: [] }));
    const failure = await completeAccountDeletion({ target, deleteCurrentAccount: remote, replace: vi.fn(), logout })
      .then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(AccountDeletedLocalCleanupError);
    expect(logout).toHaveBeenCalledOnce();
    expect(credentialsRemoved).toBe(false);

    remove.mockImplementation(actualRemove);
    await expect((failure as AccountDeletedLocalCleanupError).retryLocalCleanup()).resolves.toEqual({ kind: 'completed', erasure: { status: 'deleted', unconfirmedExternalSteps: [] } });
    expect(remote).toHaveBeenCalledOnce();
    expect(logout).toHaveBeenCalledTimes(2);
    expect(credentialsRemoved).toBe(true);
  });
  it('distinguishes credential cleanup failure after confirmed deletion', async () => { await expect(completeAccountDeletion({ target, deleteCurrentAccount: async () => ({ status: 'deleted', unconfirmedExternalSteps: [] }), replace: vi.fn(), logout: async (o) => { await o?.beforeMutation?.(); throw new Error('cleanup'); } })).rejects.toBeInstanceOf(AccountDeletedLocalCleanupError); });
});
