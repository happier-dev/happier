import { AxiosError } from 'axios';
import { describe, expect, it, vi } from 'vitest';

import { hydrateProviderAccountUsageStoreFromConnectedServiceInventory } from './currentSourceHydration';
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

  it('stops a failed hydration when its daemon lifecycle retires', async () => {
    const error = new Error('hydration failed');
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

  it('activates on the first real hydration while the account inventory keeps changing', async () => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    let inventories = 0;
    const result = await activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
      enabled: true,
      awaitReadiness: async () => {},
      hydrate: async ({ accounts }) => {
        await hydrateProviderAccountUsageStoreFromConnectedServiceInventory({
          accounts, credentials: { token: 'token', encryption: null }, store: createProviderAccountUsageStore(), nowMs: 1_000,
          api: {
            listAccounts: async () => {
              inventories++;
              return { service, accounts: inventories % 2 === 1 ? [{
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
    expect(inventories).toBe(1);
  });

  it('does not retry permanent hydration failures', async () => {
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
