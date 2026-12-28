import { describe, expect, it } from 'vitest';
import { budgetInlineCompletionContext, mergeProviderCatalogV1 } from '@happier-dev/protocol';

import { PLUGIN_MANIFEST } from '../manifest.js';
import * as plugin from '../manifest.js';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ProviderUsageParseResultV1Schema } from '@happier-dev/protocol/providers/contributions';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { assertBundledProviderVerificationV1 } from '../../../../../apps/cli/scripts/build-owned/bundledProviderVerification';
import verification from './verification/deepseek.json';

describe('DEEPSEEK_PROVIDER_CONTRIBUTION', () => {
  it('names a source for every declared fact', () => {
    expect(assertBundledProviderVerificationV1({
      buildQualifiedContributionKey: buildQualifiedPluginContributionKey, pluginId: PLUGIN_MANIFEST.id,
      contribution: PLUGIN_MANIFEST.contributes.providers[0], verification, todayUtc: verification.reviewedAt,
    }).contributionKey).toBe('happier.provider.deepseek/deepseek');
  });

  it('projects current model identifiers and the effort levels from the hosted model inventory', async () => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: plugin });
    try {
      const catalog = PLUGIN_MANIFEST.contributes.providers[0]?.catalog;
      if (catalog?.source !== 'static+probe') throw new Error('Expected DeepSeek static and dynamic catalog');
      const [probe] = catalog.probes;
      expect(probe?.path).toBe('/models');
      const parse = probe && kit.registration('providers', 'deepseek')?.catalogParsers?.[probe.parser];
      if (!parse) throw new Error('Missing DeepSeek model parser');
      const inventory = parse({ object: 'list', data: [
        { id: 'deepseek-flash', object: 'model', owned_by: 'deepseek', name: 'DeepSeek-V4.1-Flash', context_window: 1048576,
          max_output_tokens: 393216, input_modalities: ['text', 'image'],
          api_capabilities: { anthropic_messages: { system_prompt_update: 'in-history', tool_update: 'addition-only' } },
          effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' } },
        { id: 'deepseek-v4-pro', object: 'model', owned_by: 'deepseek', input_modalities: ['text'] },
        { id: 'deepseek-new', object: 'model', owned_by: 'deepseek' },
      ] });
      expect(inventory.models).toEqual([
        expect.objectContaining({ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', contextWindowTokens: 1048576,
          capabilities: { imageInput: 'supported', reasoningControls: 'supported' }, modelOptions: [expect.objectContaining({
            id: 'reasoning_effort', currentValue: 'high', options: [
              { value: 'none', name: 'Off' },
              { value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'max', name: 'Max' },
            ],
          })] }),
        { id: 'deepseek-v4-pro', capabilities: { imageInput: 'unsupported' } },
        { id: 'deepseek-new' },
      ]);
      const baselineMessages = { anthropic: { systemPromptUpdate: 'leading-only', toolUpdate: 'leading-only' } } as const;
      const { rows } = mergeProviderCatalogV1({
        staticModels: catalog.staticModels.map(model => ({
          ...model, maxOutputTokens: 65536, apiCapabilities: baselineMessages,
        })),
        manualModels: [],
        probeState: { snapshot: { models: inventory.models, observedAt: 20, stale: false }, staleProbeModels: [] },
      });
      expect(rows.find(({ descriptor }) => descriptor.id === 'deepseek-flash')?.descriptor).toMatchObject({
        name: 'DeepSeek V4.1 Flash', maxOutputTokens: 393216,
        apiCapabilities: { anthropic: { systemPromptUpdate: 'in-history', toolUpdate: 'addition-only' } },
        capabilities: { imageInput: 'supported', reasoningControls: 'supported' },
        modelOptions: inventory.models[0]?.modelOptions,
      });
      expect(rows.find(({ descriptor }) => descriptor.id === 'deepseek-v4-pro')?.descriptor).toMatchObject({
        maxOutputTokens: 65536,
        apiCapabilities: baselineMessages,
        inlineCompletion: { operationId: 'native-fim', maxOutputTokens: 4096 },
      });
      expect(rows.find(({ descriptor }) => descriptor.id === 'deepseek-v4-pro')?.descriptor.capabilities?.imageInput)
        .toBe('unsupported');
    } finally { await kit.dispose(); }
  });

  it('ignores context and effort metadata outside the decoded model row', async () => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: plugin });
    try {
      const parse = kit.registration('providers', 'deepseek')?.catalogParsers?.['deepseek-models'];
      if (!parse) throw new Error('Missing DeepSeek model parser');
      const model = Object.defineProperties({ id: 'deepseek-flash' }, {
        context_window: { value: 1048576 },
        effort: { value: { supported_levels: ['max'], default_level: 'max' } },
        input_modalities: { value: ['image'] },
        max_output_tokens: { get: () => { throw new Error('Catalog properties must be data'); } },
        api_capabilities: { get: () => { throw new Error('Catalog properties must be data'); } },
      });
      expect(parse({ data: [
        model,
        { id: 'empty', input_modalities: [] },
        { id: 'unknown', input_modalities: [true], max_output_tokens: -1,
          api_capabilities: { anthropic_messages: { system_prompt_update: 'leading-only', tool_update: 'mid-turn' } } },
        { id: 'partial', max_output_tokens: '393216',
          api_capabilities: { anthropic_messages: { system_prompt_update: 'in-history' } } },
      ] }).models).toEqual([{ id: 'deepseek-flash' }, { id: 'empty' }, { id: 'unknown' }, { id: 'partial' }]);
      expect(() => parse({ data: [{ id: 'deepseek-flash', context_window: 100_000_001 }] })).toThrow(TypeError);
    } finally { await kit.dispose(); }
  });

  it('registers the balance reader and admits separate denominated balances without a cap or conversion', async () => {
    expect(PLUGIN_MANIFEST.contributes.providers[0]?.usageSources).toEqual([
      { id: 'balance', endpointTemplateId: 'deepseek-openai-chat', path: '/user/balance', parser: 'deepseek-balance' },
    ]);
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: plugin });
    try {
      const parse = kit.registration('providers', 'deepseek')?.usageParsers?.['deepseek-balance'];
      expect(parse).toBeTypeOf('function');
      if (!parse) throw new Error('Missing DeepSeek balance parser');
      const result = ProviderUsageParseResultV1Schema.parse(parse({ is_available: true, balance_infos: [
        { currency: 'CNY', total_balance: '-0.0123', granted_balance: '0.00', topped_up_balance: '-0.0123' },
        { currency: 'USD', total_balance: '110.50', granted_balance: '10.00', topped_up_balance: '100.50' },
      ] }));
      expect(result.meters).toMatchObject([
        { meterId: 'balance-CNY', remaining: -0.0123, currency: 'CNY', unit: 'unknown', used: null, limit: null, utilizationPct: null, limitScope: 'account' },
        { meterId: 'balance-USD', remaining: 110.5, currency: 'USD', unit: 'usd', used: null, limit: null, utilizationPct: null, limitScope: 'account' },
      ]);
      expect(parse({ is_available: false, balance_infos: [] }).meters).toEqual([]);
      for (const total_balance of ['', '  ', 'NaN', 'Infinity', '0x10', 4, null]) {
        expect(() => parse({ is_available: false, balance_infos: [{ currency: 'CNY', total_balance }] })).toThrow();
      }
      expect(() => parse({ is_available: true })).toThrow();
    } finally { await kit.dispose(); }
  });
  it('advertises inline FIM only on the proven current model identity without changing legacy chat aliases', () => {
    const catalog = PLUGIN_MANIFEST.contributes.providers[0]?.catalog;
    if (catalog?.source !== 'static+probe') throw new Error('Expected DeepSeek static+probe catalog');
    expect(catalog.staticModels.filter(model => 'inlineCompletion' in model).map(model => model.id)).toEqual(['deepseek-v4-pro']);
    expect(new Set(catalog.staticModels.map(model => model.id)).size).toBe(catalog.staticModels.length);
    expect(catalog.staticModels.find(model => model.id === 'deepseek-flash')).toMatchObject({
      aliases: expect.arrayContaining(['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-chat', 'deepseek-reasoner']),
    });
    expect(catalog.staticModels.map(({ id, contextWindowTokens }) => [id, contextWindowTokens])).toEqual([
      ['deepseek-flash', 1_048_576],
      ['deepseek-v4-pro', 1_048_576],
    ]);
    const fim = catalog.staticModels.find(model => model.id === 'deepseek-v4-pro');
    expect(fim).toMatchObject({
      upstreamRef: { vendor: 'deepseek', vendorModelId: 'deepseek-v4-pro' },
      inlineCompletion: { outputTokens: 4096 },
    });
    expect(fim && budgetInlineCompletionContext(fim, { prefix: '', suffix: '' })).not.toBeNull();
  });

  it('keeps Anthropic and OpenAI credential semantics protocol-specific', () => {
    expect(PLUGIN_MANIFEST.contributes.providers[0]).toMatchObject({
      v: 1,
      id: 'deepseek',
      kind: 'frontier',
      endpointTemplates: [
        { id: 'deepseek-fim', protocol: 'openai-completions', baseUrl: 'https://api.deepseek.com/beta' },
        { id: 'deepseek-anthropic', protocol: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic' },
        { id: 'deepseek-openai-chat', protocol: 'openai-chat', baseUrl: 'https://api.deepseek.com/v1' },
        { id: 'deepseek-openai-responses', protocol: 'openai-responses', baseUrl: 'https://api.deepseek.com',
          capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unsupported', reasoningControls: 'supported' } },
      ],
      credential: {
        kind: 'apiKey',
        keyUrl: 'https://platform.deepseek.com/api_keys',
        transports: [
          {
            id: 'deepseek-anthropic-x-api-key',
            protocols: ['anthropic'],
            uses: ['runtime'],
            destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
          },
          {
            id: 'deepseek-openai-bearer',
            protocols: ['openai-chat', 'openai-completions', 'openai-responses'],
            uses: ['probe', 'runtime'],
            destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
          },
        ],
      },
      catalog: {
        source: 'static+probe',
        probes: [{ endpointTemplateId: 'deepseek-openai-chat', path: '/models', parser: 'deepseek-models' }],
      },
      legacyProfileMigrations: [{
        sourceProfileId: 'deepseek',
        descriptorRevision: 2,
        credentialBinding: { legacyEnvVarName: 'DEEPSEEK_AUTH_TOKEN', credentialSlotId: 'apiKey' },
        primaryModel: { agentTargetKey: 'agent:claude', legacyEnvVarName: 'ANTHROPIC_MODEL', defaultModelId: 'deepseek-flash' },
        implicitModelAliasReplacements: [
          { legacyModelId: 'deepseek-chat', replacementModelId: 'deepseek-flash' },
          { legacyModelId: 'deepseek-reasoner', replacementModelId: 'deepseek-flash' },
        ],
        migratedEnvironmentVariables: expect.arrayContaining([
          { name: 'ANTHROPIC_MODEL', value: '${DEEPSEEK_MODEL:-deepseek-v4-flash}' },
        ]),
        retainedEnvironmentVariables: expect.arrayContaining([
          { name: 'ANTHROPIC_SMALL_FAST_MODEL', value: '${DEEPSEEK_SMALL_FAST_MODEL:-deepseek-v4-flash}' },
        ]),
      }],
    });
  });

  it('keeps an omitted membership policy on the existing augmenting static+probe union', () => {
    const catalog = PLUGIN_MANIFEST.contributes.providers[0]?.catalog;
    expect(catalog).not.toHaveProperty('membershipPolicy');
    expect(catalog?.source).toBe('static+probe');
    if (catalog?.source !== 'static+probe') throw new Error('Expected DeepSeek static+probe catalog');

    expect(mergeProviderCatalogV1({
      staticModels: catalog.staticModels,
      manualModels: [],
      probeState: {
        snapshot: {
          models: [{ id: 'deepseek-account-model', name: 'Account model' }],
          observedAt: 20,
          stale: false,
        },
        staleProbeModels: [],
      },
    }).rows.map((row) => row.descriptor.id)).toEqual([
      'deepseek-flash',
      'deepseek-v4-pro',
      'deepseek-account-model',
    ]);
  });
});
