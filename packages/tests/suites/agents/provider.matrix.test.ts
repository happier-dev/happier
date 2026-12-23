import { describe, expect, it } from 'vitest';

import { runProviderContractMatrix } from '../../src/testkit/providers/harness';
import { PROVIDER_PRESET_IDS, resolveRequestedProviders } from '../../src/testkit/providers/presets/presets';

// Extended runs of a large ACP Agent can legitimately exceed 40 minutes on a loaded machine;
// the providers:run commands own the shorter smoke budget.
const TIMEOUT_MS = 4_800_000;

describe('providers: contract matrix (harness)', () => {
  const providersEnabled = (process.env.HAPPIER_E2E_PROVIDERS ?? '').trim() === '1';
  const requested = resolveRequestedProviders(process.env);

  it.skipIf(providersEnabled)('runs nothing while providers are disabled', async () => {
    expect(await runProviderContractMatrix()).toMatchObject({ ok: true, skipped: {} });
  });

  it.runIf(providersEnabled)('asks only for engines that have a specification', () => {
    expect(requested.missing).toEqual([]);
    expect(requested.providerIds).not.toEqual([]);
  });

  for (const id of PROVIDER_PRESET_IDS) {
    it.runIf(providersEnabled && requested.providerIds.includes(id))(
      `runs provider scenario matrix for ${id} when enabled`,
      async () => {
        expect(await runProviderContractMatrix({ providerIds: [id] })).toEqual({ ok: true });
      },
      TIMEOUT_MS,
    );
  }
});
