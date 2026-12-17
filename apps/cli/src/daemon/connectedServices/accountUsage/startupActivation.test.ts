import { AxiosError } from 'axios';
import { describe, expect, it, vi } from 'vitest';

import { ConnectedServiceCurrentSourceHydrationConflictError, hydrateProviderAccountUsageStoreFromConnectedServiceInventory } from './currentSourceHydration';
import { createProviderAccountUsageStore } from './store';
import { activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration } from './startupActivation';

describe('provider-account usage startup activation', () => {
  it('starts quota policy only after readiness and hydration', async () => {
    const order: string[] = [];
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const coordinator = {
      listStatusReadAccounts: vi.fn(async () => { order.push('list'); return [{ service, accountId: 'work' }]; }),
    };
    const result = await activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
      enabled: true,
      awaitReadiness: async () => { order.push('ready'); },
      hydrate: async ({ accounts }) => {
        order.push(`hydrate:${accounts.map(account => account.accountId).join(',')}`);
        return {};
      },
      createCoordinator: () => { order.push('create'); return coordinator; },
      startLoop: () => { order.push('loop'); return { stop: vi.fn() }; },
      onActivationError: vi.fn(),
    });
    expect(result.status).toBe('active');
    expect(order).toEqual(['create', 'ready', 'list', 'hydrate:work', 'loop']);
  });

  it('keeps automatic quota work disabled when hydration fails', async () => {
    const startLoop = vi.fn();
    await expect(activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
      enabled: true,
      awaitReadiness: async () => {},
      hydrate: async () => { throw new Error('hydration failed'); },
      createCoordinator: () => ({ listStatusReadAccounts: async () => [] }),
      startLoop,
      onActivationError: vi.fn(),
    })).resolves.toMatchObject({ status: 'quota_policy_disabled' });
    expect(startLoop).not.toHaveBeenCalled();
  });

  it('waits for an inventory change after a conflict and retries from the new admitted accounts', async () => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const listStatusReadAccounts = vi.fn()
      .mockResolvedValueOnce([{ service, accountId: 'earlier' }])
      .mockResolvedValue([{ service, accountId: 'current' }]);
    const hydrate = vi.fn()
      .mockRejectedValueOnce(new ConnectedServiceCurrentSourceHydrationConflictError('source changed'))
      .mockResolvedValue({});
    let inventoryChanged: (() => void) | undefined;
    const subscribeInventoryChanges = (_coordinator: unknown, listener: () => void) => {
      inventoryChanged = listener;
      return () => { inventoryChanged = undefined; };
    };

    const activation = activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
      enabled: true,
      awaitReadiness: async () => {},
      subscribeInventoryChanges,
      hydrate,
      createCoordinator: () => ({ listStatusReadAccounts }),
      startLoop: () => ({ stop: vi.fn() }),
      onActivationError: vi.fn(),
    });

    await vi.waitFor(() => expect(hydrate).toHaveBeenCalledOnce());
    await new Promise<void>(resolve => setImmediate(resolve));
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(hydrate).toHaveBeenCalledOnce();
    inventoryChanged?.();
    await expect(activation).resolves.toMatchObject({ status: 'active' });
    expect(hydrate.mock.calls).toEqual([
      [{ accounts: [{ service, accountId: 'earlier' }] }],
      [{ accounts: [{ service, accountId: 'current' }] }],
    ]);
    expect(inventoryChanged).toBeUndefined();
  });

  it('waits for a live inventory change after a Home listing timeout with no timer retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const abort = new AbortController();
    try {
      const listStatusReadAccounts = vi.fn()
        .mockRejectedValueOnce(new AxiosError('timeout of 30000ms exceeded', AxiosError.ECONNABORTED))
        .mockResolvedValue([]);
      const startLoop = vi.fn();
      let inventoryChanged: (() => void) | undefined;
      const activation = activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
        enabled: true,
        signal: abort.signal,
        awaitReadiness: async () => {},
        subscribeInventoryChanges: (_coordinator, listener) => {
          inventoryChanged = listener;
          return () => { inventoryChanged = undefined; };
        },
        retryIntervalMs: 30_000,
        hydrate: async () => ({}),
        createCoordinator: () => ({ listStatusReadAccounts }),
        startLoop,
        onActivationError: vi.fn(),
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(listStatusReadAccounts).toHaveBeenCalledOnce();
      expect(startLoop).not.toHaveBeenCalled();
      expect(inventoryChanged, 'timeout must leave activation subscribed for recovery').toBeTypeOf('function');
      inventoryChanged?.();
      await expect(activation).resolves.toMatchObject({ status: 'active' });
      expect(listStatusReadAccounts).toHaveBeenCalledTimes(2);
      expect(startLoop).toHaveBeenCalledOnce();
      expect(inventoryChanged).toBeUndefined();
    } finally {
      abort.abort();
      vi.useRealTimers();
    }
  });

  it('recovers a source-link conflict on the quota cadence without an inventory push', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const quotaCadenceMs = 30_000;
      const hydrate = vi.fn()
        .mockRejectedValueOnce(new ConnectedServiceCurrentSourceHydrationConflictError('source link changed'))
        .mockResolvedValue({});
      const activation = activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
        enabled: true,
        awaitReadiness: async () => {},
        retryIntervalMs: quotaCadenceMs,
        hydrate,
        createCoordinator: () => ({ listStatusReadAccounts: async () => [] }),
        startLoop: vi.fn(),
        onActivationError: vi.fn(),
      });
      await new Promise<void>(resolve => setImmediate(resolve));
      await new Promise<void>(resolve => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(quotaCadenceMs - 1);
      expect(hydrate).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await expect(activation).resolves.toMatchObject({ status: 'active' });
      expect(hydrate).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('stops transient-conflict hydration when its daemon lifecycle retires', async () => {
    const error = new ConnectedServiceCurrentSourceHydrationConflictError('source keeps changing');
    let current = true;
    const hydrate = async () => { current = false; throw error; };
    const onActivationError = vi.fn();

    await expect(activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
      enabled: true,
      isCurrent: () => current,
      awaitReadiness: async () => {},
      hydrate,
      createCoordinator: () => ({ listStatusReadAccounts: async () => [] }),
      startLoop: () => ({ stop: vi.fn() }),
      onActivationError,
    })).resolves.toMatchObject({ status: 'quota_policy_disabled', error: { code: 'daemon_shutting_down' } });

    expect(onActivationError).toHaveBeenCalledWith(expect.objectContaining({ code: 'daemon_shutting_down' }));
  });

  it('activates after repeated real inventory conflicts settle beyond the previous retry cutoff', async () => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    let inventories = 0;
    let inventoryChanged: (() => void) | undefined;
    const result = await activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
      enabled: true,
      awaitReadiness: async () => {},
      subscribeInventoryChanges: (_coordinator, listener) => { inventoryChanged = listener; return () => { inventoryChanged = undefined; }; },
      hydrate: async ({ accounts }) => {
        await hydrateProviderAccountUsageStoreFromConnectedServiceInventory({
          accounts, credentials: { token: 'token', encryption: null }, store: createProviderAccountUsageStore(), nowMs: 1_000,
          api: {
            getAccountEncryptionMode: async () => 'plain',
            listAccounts: async () => {
              inventories++;
              if (inventories <= 12 && inventories % 2 === 0) inventoryChanged?.();
              return { service, accounts: inventories <= 12 && inventories % 2 === 1 ? [{
              ref: { service, accountId: 'work' }, status: 'connected', authenticationModeId: 'oauth',
              revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
              configurationReady: true, configurationRevision: 'cfg-current', kind: 'oauth', expiresAt: null,
              providerIdentity: { accountId: 'acct-work' }, displayName: 'Work', scopes: [],
              }] : [] };
            },
            listGroups: async () => ({ groups: [] }),
            resolveSource: async () => null,
            readProviderAccountUsageRecord: async () => null,
          },
        });
        return {};
      },
      createCoordinator: () => ({ listStatusReadAccounts: async () => [{ service, accountId: 'work' }] }),
      startLoop: () => ({ stop: () => {} }),
      onActivationError: () => {},
    });
    expect(result.status).toBe('active');
    expect(inventories).toBe(14);
  });

  it('does not retry non-conflict hydration failures', async () => {
    const error = new Error('hydration failed');
    const hydrate = vi.fn().mockRejectedValue(error);

    await expect(activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
      enabled: true,
      awaitReadiness: async () => {},
      hydrate,
      createCoordinator: () => ({ listStatusReadAccounts: async () => [] }),
      startLoop: vi.fn(),
      onActivationError: vi.fn(),
    })).resolves.toEqual({
      status: 'quota_policy_disabled', error, automationStatus: { status: 'unavailable', reason: 'usage_hydration_failed' },
    });

    expect(hydrate).toHaveBeenCalledTimes(1);
  });
});
