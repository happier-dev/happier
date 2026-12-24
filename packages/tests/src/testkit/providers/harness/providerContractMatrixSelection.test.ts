import { afterEach, describe, expect, it, vi } from 'vitest';

import { runProviderContractMatrix } from '.';

afterEach(() => vi.unstubAllEnvs());

describe('explicit provider contract matrix selection', () => {
  it('rejects an empty or duplicate requested provider set', async () => {
    await expect(runProviderContractMatrix({ providerIds: [] })).resolves.toEqual({
      ok: false,
      error: 'provider_contract_matrix_requested_providers_empty',
    });
    await expect(runProviderContractMatrix({ providerIds: ['codex', 'codex'] })).resolves.toEqual({
      ok: false,
      error: 'provider_contract_matrix_requested_provider_duplicate:codex',
    });
  });

  it('rejects a requested provider absent from the canonical catalog', async () => {
    await expect(runProviderContractMatrix({
      providerIds: ['not-a-canonical-agent'],
    })).resolves.toEqual({
      ok: false,
      error: 'provider_contract_matrix_requested_provider_missing:not-a-canonical-agent',
    });
  });
  it('fails when the environment asks for no engine, or for a plugin without a specification', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDERS', '1');
    await expect(runProviderContractMatrix()).resolves.toMatchObject({ ok: false });
    vi.stubEnv('HAPPIER_E2E_PROVIDER_CUSTOM_ACP', '1');
    await expect(runProviderContractMatrix()).resolves.toEqual({
      ok: false,
      error: 'provider_contract_matrix_requested_provider_missing:custom-acp',
    });
  });

  // The engine is not installed: only a refusal of the filter itself names the filter.
  it.each([
    ['HAPPIER_E2E_PROVIDER_SCENARIOS', ','],
    ['HAPPIER_E2E_PROVIDER_SCENARIOS', 'read_known_file,,search_known_token'],
    ['HAPPIER_E2E_PROVIDER_SCENARIOS', 'no_such_scenario'],
    ['HAPPIER_E2E_PROVIDER_SCENARIO_TIER', 'everything'],
  ])('refuses the malformed filter %s=%s before it prepares or starts anything', async (name, value) => {
    vi.stubEnv(name, value);
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    vi.stubEnv('HAPPIER_E2E_PROVIDER_CODEBUDDY_BIN', '/not/installed');
    await expect(runProviderContractMatrix({ providerIds: ['codebuddy'], skipWorkspacePreparation: true }))
      .resolves.toMatchObject({ ok: false, error: expect.stringMatching(/scenario (filter|id|tier)/i) });
  });

  it('fails when a requested engine cannot run on this machine', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    vi.stubEnv('HAPPIER_E2E_PROVIDER_CODEBUDDY_BIN', '/not/installed');
    await expect(runProviderContractMatrix({ providerIds: ['codebuddy'], skipWorkspacePreparation: true }))
      .resolves.toMatchObject({ ok: false, error: expect.stringContaining('/not/installed') });
  });
});
