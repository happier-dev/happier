import { describe, expect, it } from 'vitest';

import { INTEGRATIONS_SERVER_CONFIG } from '../../serverConfig/entries/integrationsEntries.js';
import { HomeComputeAccessV1Schema, HomeComputeProvidersV1Schema } from './homeComputeV1.js';

const entry = { id: 'e2b', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, state: 'active' as const };

describe('Home compute providers', () => {
  it('keeps the start order and refuses two accounts with one id', () => {
    const list = [{ ...entry, id: 'second' }, entry];
    expect(HomeComputeProvidersV1Schema.parse(list).map(item => item.id)).toEqual(['second', 'e2b']);
    expect(HomeComputeProvidersV1Schema.safeParse([entry, entry]).success).toBe(false);
  });

  it('accepts a monthly limit only with the rate it is counted from', () => {
    expect(HomeComputeProvidersV1Schema.safeParse([{ ...entry, monthlySpendUsd: 50 }]).success).toBe(false);
    expect(HomeComputeProvidersV1Schema.safeParse([{ ...entry, monthlySpendUsd: 50, standardHourUsd: 0.1 }]).success).toBe(true);
  });

  it('starts a Home without settings with no provider and open access', () => {
    expect(HomeComputeProvidersV1Schema.parse(INTEGRATIONS_SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDERS.default)).toEqual([]);
    expect(HomeComputeAccessV1Schema.parse(INTEGRATIONS_SERVER_CONFIG.HAPPIER_COMPUTE_ACCESS.default)).toEqual({ who: 'everyone' });
  });
});
