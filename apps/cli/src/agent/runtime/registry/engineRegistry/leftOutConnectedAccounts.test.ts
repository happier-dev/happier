import { describe, expect, it, vi } from 'vitest';

import { omitAccountsReplacedByProvider } from './leftOutConnectedAccounts';

const SUPPRESSED_SERVICE = { pluginId: 'happier.agent.codex', localId: 'openai-api-key' } as const;
const KEPT_SERVICE = { pluginId: 'happier.agent.codex', localId: 'other-service' } as const;

function makeHandoff(suppressIds: readonly string[], ownedEnvKeys: readonly string[] = []) {
  return {
    sessionBindingMetadata: {
      runtimeBindingBasis: {
        agentSupport: {
          authIsolation: {
            suppressConnectedServiceIds: suppressIds,
            ownedEnvKeys,
          },
        },
      },
    },
  } as unknown as Parameters<typeof omitAccountsReplacedByProvider>[0]['handoff'];
}

function makeAccounts(services: readonly Readonly<{ pluginId: string; localId: string; purpose: string }>[]) {
  return services.map(({ pluginId, localId, purpose }) => ({
    purpose,
    account: { service: { pluginId, localId } },
  })) as unknown as Parameters<typeof omitAccountsReplacedByProvider>[0]['accounts'];
}

describe('omitAccountsReplacedByProvider', () => {
  it('skips lazy connected-account launch resolution when no account is replaced', async () => {
    const resolveConnectedAccountLaunchCatalogEntry = vi.fn(async () => null);
    const accounts = makeAccounts([{ ...KEPT_SERVICE, purpose: 'model_upstream' }]);
    const result = await omitAccountsReplacedByProvider({
      handoff: makeHandoff(['happier.agent.codex/openai-api-key']),
      accounts,
      agent: {
        catalogEntry: {
          id: 'codex',
          cliSubcommand: 'codex',
          vendorResumeSupport: 'experimental',
          resolveConnectedAccountLaunchCatalogEntry,
        },
      },
    });
    expect(result).toEqual({ accounts, environmentKeys: [] });
    expect(resolveConnectedAccountLaunchCatalogEntry).not.toHaveBeenCalled();
  });

  it('resolves lazy connected-account launch uses on demand when switching a retained runner leaf to a Provider', async () => {
    const resolveConnectedAccountLaunchCatalogEntry = vi.fn(async () => ({
      id: 'codex',
      cliSubcommand: 'codex',
      vendorResumeSupport: 'experimental' as const,
      connectedAccountEnvironmentUses: [
        { purpose: 'model_upstream', environmentKey: 'HAPPIER_OPENAI_API_KEY' },
        { purpose: 'model_upstream', environmentKey: 'OPENAI_BASE_URL' },
      ],
      connectedAccountFileEnvironmentUses: [
        { purpose: 'model_upstream', fileId: 'credentials', environmentKey: 'HAPPIER_CODEX_KEY_FILE' },
      ],
    }));
    const accounts = makeAccounts([
      { ...SUPPRESSED_SERVICE, purpose: 'model_upstream' },
      { ...KEPT_SERVICE, purpose: 'secondary' },
    ]);
    const result = await omitAccountsReplacedByProvider({
      handoff: makeHandoff(['happier.agent.codex/openai-api-key'], ['OPENAI_BASE_URL']),
      accounts,
      agent: {
        catalogEntry: {
          id: 'codex',
          cliSubcommand: 'codex',
          vendorResumeSupport: 'experimental',
          resolveConnectedAccountLaunchCatalogEntry,
        },
      },
    });
    expect(resolveConnectedAccountLaunchCatalogEntry).toHaveBeenCalledTimes(1);
    expect(result.accounts).toEqual([accounts![1]]);
    expect(result.environmentKeys).toEqual(['HAPPIER_OPENAI_API_KEY', 'HAPPIER_CODEX_KEY_FILE']);
  });
});
