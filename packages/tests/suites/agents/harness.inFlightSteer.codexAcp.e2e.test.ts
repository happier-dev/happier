import { describe, expect, it } from 'vitest';

import { runProviderContractMatrix } from '../../src/testkit/providers/harness';

describe('providers harness: in-flight steer (codex ACP)', () => {
  const providersEnabled = (process.env.HAPPIER_E2E_PROVIDERS ?? '').toString().trim() === '1';
  const codexEnabled = (process.env.HAPPIER_E2E_PROVIDER_CODEX ?? '').toString().trim() === '1';

  it.skipIf(!(providersEnabled && codexEnabled))(
    'routes a second message as in-flight steer (no interrupt) using real Codex ACP',
    async () => {
      const res = await runProviderContractMatrix({ providerIds: ['codex'], scenarioIds: ['acp_in_flight_steer'] });
      if (!res.ok) throw new Error(res.error);
      expect(res.ok).toBe(true);
      expect(res.skipped).toBeUndefined();
    },
    900_000,
  );
});
