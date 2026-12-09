import { PLUGIN_MANIFEST as GROK_MANIFEST } from '@happier-dev/plugins-grok/manifest';
import { PROVIDER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { describe, expect, it } from 'vitest';
import { ProviderContributionV1Schema } from '@happier-dev/protocol/providers/contributions/v1';
import { chooseProviderGatewayContributionV1, readProviderGatewayFamilyAvailabilityV1 } from '@happier-dev/protocol/providers/gatewayContributionsV1';

import { CLIPROXYAPI_PROVIDER_CONTRIBUTION } from './contribution.js';

describe('managed header-only families', () => {
  const contributionKey = 'happier.provider.cliproxyapi/cliproxyapi';
  const declarations = [{
    contributionKey,
    definition: ProviderContributionV1Schema.parse(CLIPROXYAPI_PROVIDER_CONTRIBUTION),
    provenance: 'external' as const,
  }];

  it('declares unavailable account families for presentation without adding executable purposes', () => {
    const localizedText = expect.objectContaining({
      key: expect.any(String), fallback: expect.any(String),
    });
    const unavailableFamilies = [
      { purpose: 'devin-upstream', service: { pluginId: 'happier.agent.devin', localId: 'devin-account' }, title: localizedText, unavailableReason: localizedText },
    ];
    expect(declarations[0]!.definition).toHaveProperty('managedRuntime.unavailableConnectedAccounts', unavailableFamilies);
    const presentation = readProviderGatewayFamilyAvailabilityV1(contributionKey, declarations)!;
    expect(presentation.filter((family) => family.status === 'unavailable')).toEqual(
      unavailableFamilies.map((family) => ({ ...family, status: 'unavailable' })),
    );
    expect(presentation.filter((family) => family.status === 'available').map((family) => family.purpose).sort())
      .toEqual(['anthropic-upstream', 'antigravity-upstream', 'gemini-upstream', 'kimi-upstream', 'meta-upstream', 'openai-upstream', 'openrouter-upstream', 'xai-upstream']);
    const xaiFamily = presentation.find(family => family.purpose === 'xai-upstream')!;
    expect(xaiFamily.service.pluginId).toBe(GROK_MANIFEST.id);
    expect(GROK_MANIFEST.contributes.connectedAccountDescriptors.some(service => service.id === xaiFamily.service.localId)).toBe(true);
    expect(GROK_MANIFEST.contributes.agents[0]!.connectedAccounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ service: xaiFamily.service.localId }),
    ]));
    expect(declarations[0]!.definition.connectedAccounts).toHaveLength(8);
    expect(declarations[0]!.definition.requestAuthUses).toHaveLength(8);
  });

  it.each([
    ['devin-upstream', { pluginId: 'happier.agent.devin', localId: 'devin-account' }],
  ] as const)('returns typed unavailable for %s without selecting another family', (purpose, service) => {
    for (const input of [{ purpose }, { service }, { contributionKey, purpose, service }]) {
      const result = chooseProviderGatewayContributionV1(declarations, input);
      expect(PROVIDER_ACTION_OUTPUT_SCHEMAS_V1['providers.gateways.choose'].parse(result)).toEqual({
        status: 'unavailable', choices: [],
        unavailableFamilies: [{ contributionKey, ...declarations[0]!.definition.managedRuntime!.unavailableConnectedAccounts!.find(row => row.purpose === purpose)! }],
      });
    }
  });

  it.each([
    ['openai-upstream', { pluginId: 'happier.agent.codex', localId: 'openai-codex' }],
    ['openrouter-upstream', { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' }],
    ['kimi-upstream', { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }],
    ['xai-upstream', { pluginId: 'happier.agent.grok', localId: 'xai' }],
    ['antigravity-upstream', { pluginId: 'happier.agent.antigravity', localId: 'antigravity-account' }],
  ])('selects executable %s through the same chooser', (purpose, service) => {
    expect(chooseProviderGatewayContributionV1(declarations, {
      contributionKey,
      purpose, service,
    })).toMatchObject({ status: 'selected', contribution: { contributionKey } });
  });
});
