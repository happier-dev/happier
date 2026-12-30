import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ProviderUsageParseResultV1Schema } from '@happier-dev/protocol/providers/contributions';
import { describe, expect, it } from 'vitest';

import * as plugin from '../manifest.js';
import { PLUGIN_MANIFEST } from '../manifest.js';

describe('OLLAMA_PROVIDER_CONTRIBUTION', () => {
  it('declares the verified no-auth local endpoints, catalog, and bounded discovery contract', () => {
    expect(PLUGIN_MANIFEST.contributes.providers[0]).toMatchObject({
      v: 1,
      id: 'ollama',
      kind: 'local',
      endpointTemplates: [
        { id: 'ollama-native', protocol: 'ollama-native' },
        { id: 'ollama-openai-chat', protocol: 'openai-chat' },
        { id: 'ollama-openai-responses', protocol: 'openai-responses' },
      ],
      catalog: {
        source: 'static+probe',
        staticModels: [{ id: 'qwen2.5-coder:1.5b-base', contextWindowTokens: 32768,
          inlineCompletion: { operationId: 'native-fim', tokenAccounting: 'utf8-bytes', promptOverheadTokens: 3 } },
          { contextWindowTokens: 8192,
            nextEdit: { operationId: 'next-edit', tokenAccounting: 'utf8-bytes', promptOverheadTokens: 0 } }],
        sourceRegistryVersion: 'ollama-tags/v1',
        probes: [{ endpointTemplateId: 'ollama-native', path: '/api/tags', parser: 'ollama-tags' }],
      },
      managedRuntime: {
        kind: 'managed',
        endpointTemplateIds: [
          'ollama-native',
          'ollama-openai-chat',
          'ollama-openai-responses',
        ],
      },
      discovery: {
        v: 1,
        listener: {
          executableBasenames: ['ollama', 'ollama.exe'],
          argvMatch: { mode: 'containsAll', tokens: ['serve'] },
          defaultPorts: [11434],
        },
        availabilityProbe: { endpointTemplateId: 'ollama-native', path: '/api/tags', parser: 'ollama-tags' },
        catalogFallback: {
          endpointTemplateId: 'ollama-native', lookupNames: ['ollama'], fixedArgs: ['list'],
          parser: 'ollama-list-table', endpointEnvName: 'OLLAMA_HOST',
        },
      },
    });
    expect(PLUGIN_MANIFEST.contributes.providers[0].discovery)
      .not.toHaveProperty('managedStart');
    expect(PLUGIN_MANIFEST.contributes.providers[0].inlineCompletion).toEqual([
      { id: 'native-fim', mode: 'native-fim', endpointTemplateId: 'ollama-native', path: '/api/generate', wireFormat: 'ollama-generate' },
      { id: 'next-edit', mode: 'next-edit-codec', codec: 'rewrite-window-v1', endpointTemplateId: 'ollama-native', path: '/api/generate', wireFormat: 'ollama-generate' },
    ]);
  });

  it('does not invent authentication or an unverified Anthropic binding', () => {
    const contribution = PLUGIN_MANIFEST.contributes.providers[0];
    expect(contribution).not.toHaveProperty('credential');
    expect(contribution.endpointTemplates.map((entry) => entry.protocol)).not.toContain('anthropic');
  });

  it('registers a cloud-only reader for included and purchased usage without pooling the two balances', async () => {
    const cloud = PLUGIN_MANIFEST.contributes.providers.find(provider => provider.id === 'ollama-cloud');
    expect(cloud?.usageSources).toEqual([
      { id: 'balance', endpointTemplateId: 'ollama-native', path: '/api/balance', parser: 'ollama-cloud-balance', requiresMachineInBrowser: true },
    ]);
    expect(PLUGIN_MANIFEST.contributes.providers.find(provider => provider.id === 'ollama')?.usageSources).toBeUndefined();
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: plugin });
    try {
      const parse = kit.registration('providers', 'ollama-cloud')?.usageParsers?.['ollama-cloud-balance'];
      if (!parse) throw new Error('Ollama Cloud balance reader is unavailable');
      const read = (body: unknown) => ProviderUsageParseResultV1Schema.parse(parse(body)).meters;
      expect(read({ included: { balance_usd: 72.5, allowance_usd: 100,
        period: { from: '2026-09-15T09:30:00Z', until: '2026-10-15T09:30:00Z' } },
        purchased: { balance_usd: 25 },
      })).toMatchObject([
        { meterId: 'included-credits', remaining: 72.5, limit: 100, unit: 'usd', limitScope: 'account',
          resetsAt: Date.parse('2026-10-15T09:30:00Z') },
        { meterId: 'account-credits', remaining: 25, limit: null, unit: 'usd', limitScope: 'account' },
      ]);
      expect(read({ included: {
        session: { remaining_percent: 75, resets_at: '2026-10-01T07:00:00Z' },
        weekly: { remaining_percent: 0, resets_at: '2026-10-05T00:00:00Z' },
      }, purchased: { balance_usd: 0 } })).toMatchObject([
        { meterId: 'included-session', remainingPct: 75, used: null, limit: null,
          resetsAt: Date.parse('2026-10-01T07:00:00Z') },
        { meterId: 'included-weekly', remainingPct: 0, used: null, limit: null,
          resetsAt: Date.parse('2026-10-05T00:00:00Z') },
        { meterId: 'account-credits', remaining: 0, limit: null },
      ]);
      expect(() => read({ error: 'invalid API key' })).toThrow(TypeError);
    } finally {
      await kit.dispose();
    }
  });
});
