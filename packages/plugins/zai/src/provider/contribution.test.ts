import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ProviderUsageParseResultV1Schema } from '@happier-dev/protocol/providers/contributions';
import { describe, expect, it } from 'vitest';

import * as plugin from '../manifest.js';
import { PLUGIN_MANIFEST } from '../manifest.js';

describe('ZAI_PROVIDER_CONTRIBUTION', () => {
  it('declares both official Coding Plan protocols without inventing a catalog probe', () => {
    expect(PLUGIN_MANIFEST.contributes.providers[0]).toMatchObject({
      v: 1,
      id: 'zai',
      kind: 'frontier',
      endpointTemplates: [
        { id: 'zai-anthropic', protocol: 'anthropic', baseUrl: 'https://api.z.ai/api/anthropic' },
        { id: 'zai-openai-chat', protocol: 'openai-chat', baseUrl: 'https://api.z.ai/api/coding/paas/v4' },
      ],
      credential: {
        kind: 'apiKey',
        transports: [{
          id: 'zai-http-bearer',
          protocols: ['anthropic', 'openai-chat'],
          uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
        }, {
          id: 'zai-usage-authorization',
          protocols: ['anthropic'],
          uses: ['probe'],
          destination: { kind: 'httpHeader', name: 'Authorization', format: 'raw' },
        }],
      },
      catalog: {
        source: 'static',
        staticModels: expect.arrayContaining([
          expect.objectContaining({ id: 'glm-5.2', upstreamRef: { vendor: 'zai', vendorModelId: 'glm-5.2' } }),
          expect.objectContaining({ id: 'glm-5-turbo', upstreamRef: { vendor: 'zai', vendorModelId: 'glm-5-turbo' } }),
          expect.objectContaining({ id: 'glm-4.7', upstreamRef: { vendor: 'zai', vendorModelId: 'glm-4.7' } }),
        ]),
      },
      legacyProfileMigrations: [{
        sourceProfileId: 'zai',
        credentialBinding: { legacyEnvVarName: 'Z_AI_AUTH_TOKEN', credentialSlotId: 'apiKey' },
        primaryModel: { agentTargetKey: 'agent:claude', legacyEnvVarName: 'ANTHROPIC_MODEL', defaultModelId: 'GLM-4.6' },
      }],
    });
  });

  it('lists every current Coding Plan model with its published context window', () => {
    expect(PLUGIN_MANIFEST.contributes.providers[0].catalog.staticModels).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'glm-5.4', contextWindowTokens: 1_000_000 }),
      expect.objectContaining({ id: 'glm-5.3', contextWindowTokens: 1_000_000 }),
      expect.objectContaining({ id: 'glm-5.3-flash', contextWindowTokens: 1_000_000 }),
    ]));
  });

  it('registers the Coding Plan quota reader and keeps the five-hour and weekly windows separate', async () => {
    expect(PLUGIN_MANIFEST.contributes.providers[0]?.usageSources).toEqual([
      { id: 'coding-plan-quota', endpointTemplateId: 'zai-anthropic',
        path: '/api/monitor/usage/quota/limit', parser: 'zai-coding-plan-quota' },
    ]);
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: plugin });
    try {
      const parse = kit.registration('providers', 'zai')?.usageParsers?.['zai-coding-plan-quota'];
      if (!parse) throw new Error('Z.AI Coding Plan quota parser is unavailable');
      const result = ProviderUsageParseResultV1Schema.parse(parse({ code: 200, data: { limits: [
        { type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 0 },
        { type: 'CREDIT_LIMIT', unit: 6, number: 1, percentage: 38, nextResetTime: 1797292800000 },
        { type: 'CREDIT_LIMIT', unit: 6, number: 2, percentage: 5 },
      ] } }));
      expect(result.meters).toMatchObject([
        { meterId: 'coding-plan-5-hour', utilizationPct: 0, used: null, limit: null,
          resetsAt: null, limitScope: 'account', source: 'provider_api', confidence: 'exact' },
        { meterId: 'coding-plan-weekly', utilizationPct: 38, used: null, limit: null,
          resetsAt: 1797292800000, limitScope: 'account', source: 'provider_api', confidence: 'exact' },
      ]);
      expect(() => parse({ code: 401, data: { limits: [] } })).toThrow(TypeError);
    } finally {
      await kit.dispose();
    }
  });
});
