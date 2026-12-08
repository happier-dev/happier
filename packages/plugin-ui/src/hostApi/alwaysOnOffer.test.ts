import { expect, it, vi } from 'vitest';

import * as hostApi from './index.public.js';

it('reads the Home offer through the existing account plan action and preserves its status', async () => {
  const offer = {
    homeKind: 'cloud', homeName: 'Field Station',
    alwaysOn: { status: 'active', monthlyPriceCents: 1900, currency: 'usd' },
    managedServers: { active: 4, included: 3, addOnUnits: 1, unitPriceCents: 400 },
    serverMonitors: { active: 28, included: 25, addOnPackSize: 25, addOnUnits: 1, packPriceCents: 900 },
  };
  const executeAction = vi.fn(async () => ({ offers: { alwaysOn: offer } }));
  const signal = new AbortController().signal;
  const host = { executeAction } as unknown as Pick<hostApi.PluginUiHostApi, 'executeAction'>;
  expect(typeof hostApi.readAlwaysOnOffer).toBe('function');
  expect(await hostApi.readAlwaysOnOffer(host, signal)).toEqual(offer);
  expect(executeAction).toHaveBeenCalledWith('account.plan.get', {}, { signal });
  executeAction.mockResolvedValueOnce({ offers: {} } as Awaited<ReturnType<typeof executeAction>>);
  expect(await hostApi.readAlwaysOnOffer(host)).toBeNull();
});
