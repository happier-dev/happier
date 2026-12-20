import { describe, expect, it, vi } from 'vitest';

describe('Provider Action source import order', () => {
  // Mediation route policy reads requester roles from the Provider Action owner. Loading the Provider
  // RPC schemas first must not reach that owner before the schemas it maps are initialized.
  it('initializes the Provider Action owner when the Provider RPC schemas load first', async () => {
    vi.resetModules();
    const rpc = await import('../rpc/providers.js');
    const actions = await import('./providerActionsV1.js');
    expect(rpc.DaemonProviderModelRefreshRequestV1Schema).toBeDefined();
    expect(actions.PROVIDER_ACTION_INPUT_SCHEMAS_V1['providers.models.refresh']).toBe(rpc.DaemonProviderModelRefreshRequestV1Schema);
    expect(actions.readRequesterProviderMachineActionRoleV1('providers.usage.refresh')).toBe('use');
  }, 30_000);
});
