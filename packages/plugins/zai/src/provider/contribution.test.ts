import { describe, expect, it } from 'vitest';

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
});
