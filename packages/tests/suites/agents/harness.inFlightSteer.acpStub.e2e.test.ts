import { describe, expect, it } from 'vitest';

import { runProviderContractMatrix } from '../../src/testkit/providers/harness';

describe('providers harness: in-flight steer (acp stub provider)', () => {
  const providersEnabled = (process.env.HAPPIER_E2E_PROVIDERS ?? '').toString().trim() === '1';
  const stubEnabled = (process.env.HAPPIER_E2E_PROVIDER_CODEX_ACP_STUB ?? '').toString().trim() === '1';

  it.skipIf(!(providersEnabled && stubEnabled))(
    'routes a second message as in-flight steer (no interrupt) and completes with expected trace markers',
    async () => {
      const res = await runProviderContractMatrix({ providerIds: ['codex_acp_stub'], scenarioIds: ['acp_in_flight_steer'] });
      if (!res.ok) throw new Error(res.error);
      expect(res.ok).toBe(true);
      expect(res.skipped).toBeUndefined();
    },
    900_000,
  );
});
