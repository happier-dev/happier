import { describe, expect, it } from 'vitest';
import {
  resolveEffectiveProviderEndpointV1,
  resolveProviderBindingCompatibilityWithFingerprintV1,
} from '@happier-dev/protocol';

import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate, PLUGIN_MANIFEST } from '../manifest.js';

describe('OPENROUTER_PROVIDER_CONTRIBUTION', () => {
  it('projects exact upstream identities from its declared model parser', async () => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const catalog = PLUGIN_MANIFEST.contributes.providers[0]?.catalog;
      if (catalog?.source !== 'probe') throw new Error('Expected an OpenRouter catalog probe');
      const parser = kit.registration('providers', 'openrouter')?.catalogParsers?.[catalog.probes[0]!.parser];
      expect(parser?.({ data: [
        { id: 'openai/gpt-4:free', canonical_slug: 'openai/gpt-4', context_length: 128000 },
        { id: 'custom/gpt-4' },
      ] }).models).toEqual([
        { id: 'openai/gpt-4:free', contextWindowTokens: 128000, upstreamRef: { vendor: 'openai', vendorModelId: 'gpt-4' } },
        { id: 'custom/gpt-4' },
      ]);
    } finally {
      await kit.dispose();
    }
  });

  it('retains the observed strict output support of models from the Responses catalog', async () => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const contribution = PLUGIN_MANIFEST.contributes.providers[0];
      const catalog = contribution?.catalog;
      if (catalog?.source !== 'probe') throw new Error('Expected the OpenRouter catalog probe');
      const probe = catalog.probes[0]!;
      expect(contribution?.endpointTemplates.find(endpoint => endpoint.id === probe.endpointTemplateId)?.protocol)
        .toBe('openai-responses');
      const parser = kit.registration('providers', 'openrouter')?.catalogParsers?.[probe.parser];
      const models = parser?.({ data: [
        { id: 'openai/gpt-oss-20b', supported_parameters: ['tools', 'response_format', 'structured_outputs'] },
        { id: 'control/tools-only', supported_parameters: ['tools'] },
        { id: 'control/unreported' },
      ] }).models;
      expect(models?.[0]).toMatchObject({
        apiCapabilities: { openaiResponses: { structuredOutput: 'supported' } },
        capabilities: { toolRoundTrips: 'supported' },
      });
      expect(models?.[0]?.capabilities?.structuredOutput).toBeUndefined();
      expect(models?.[1]?.apiCapabilities).toBeUndefined();
      expect(models?.[2]?.apiCapabilities).toBeUndefined();
    } finally {
      await kit.dispose();
    }
  });

  it('qualifies the observed Claude Haiku 5.5 schema tool on Messages only', async () => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const catalog = PLUGIN_MANIFEST.contributes.providers[0]?.catalog;
      if (catalog?.source !== 'probe') throw new Error('Expected the OpenRouter catalog probe');
      const parser = kit.registration('providers', 'openrouter')?.catalogParsers?.[catalog.probes[0]!.parser];
      const models = parser?.({ data: [
        { id: 'anthropic/claude-haiku-5.5', supported_parameters: ['tools'] },
        { id: 'anthropic/claude-haiku-4.5', supported_parameters: ['tools', 'structured_outputs'] },
        { id: 'anthropic/claude-haiku-5.5:batch', supported_parameters: ['tools'] },
      ] }).models;
      const [withoutTools] = parser?.({ data: [
        { id: 'anthropic/claude-haiku-5.5', supported_parameters: ['structured_outputs'] },
      ] }).models ?? [];
      expect(models?.[0]?.apiCapabilities).toEqual({ anthropic: { structuredOutput: 'supported' } });
      expect(models?.[1]?.apiCapabilities).toEqual({ openaiResponses: { structuredOutput: 'supported' } });
      expect(models?.[2]?.apiCapabilities).toBeUndefined();
      expect(withoutTools?.apiCapabilities).toEqual({ openaiResponses: { structuredOutput: 'supported' } });
    } finally {
      await kit.dispose();
    }
  });

  it('declares OpenAI and Claude Code endpoints using the OpenRouter account key', () => {
    expect(PLUGIN_MANIFEST.contributes.providers[0]).toMatchObject({
      v: 1,
      id: 'openrouter',
      kind: 'aggregator',
      endpointTemplates: [
        { id: 'openrouter-openai-chat', protocol: 'openai-chat', baseUrl: 'https://openrouter.ai/api/v1' },
        {
          id: 'openrouter-openai-responses',
          protocol: 'openai-responses',
          baseUrl: 'https://openrouter.ai/api/v1',
          capabilities: { statefulResponses: 'unsupported' },
        },
        { id: 'openrouter-anthropic', protocol: 'anthropic', baseUrl: 'https://openrouter.ai/api' },
      ],
      credential: {
        kind: 'apiKey',
        keyUrl: 'https://openrouter.ai/keys',
        transports: [{
          id: 'openrouter-http-bearer',
          protocols: ['openai-chat', 'openai-responses', 'anthropic'],
          uses: ['probe', 'runtime'],
          destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
        }],
      },
      catalog: {
        source: 'probe',
        probes: [
          { endpointTemplateId: 'openrouter-openai-responses', path: '/api/v1/models/user', parser: 'openrouter-models' },
          { endpointTemplateId: 'openrouter-openai-responses', path: '/api/v1/presets', parser: 'openrouter-presets', supplemental: true },
        ],
      },
    });
  });

  it.each(PLUGIN_MANIFEST.contributes.providers[0].endpointTemplates)(
    'lets $id opt in to gateway response caching with a chosen lifetime',
    (template) => {
      const publicHeaders = { 'x-openrouter-cache': 'true', 'x-openrouter-cache-ttl': '600' };
      expect(template).toMatchObject({ publicHeaderHints: {
        'x-openrouter-cache': expect.any(String),
        'x-openrouter-cache-ttl': expect.any(String),
      } });
      expect(resolveEffectiveProviderEndpointV1({ connection: {}, template }).publicHeaders).toEqual({});
      expect(resolveEffectiveProviderEndpointV1({
        template,
        connection: { endpointOverrides: [{ endpointTemplateId: template.id, publicHeaders }] },
      }).publicHeaders).toEqual(publicHeaders);
    },
  );

  it.each(PLUGIN_MANIFEST.contributes.providers[0].endpointTemplates)(
    'keeps dedicated batch model IDs out of $protocol Session bindings',
    (template) => {
      const provider = PLUGIN_MANIFEST.contributes.providers[0];
      const resolve = (id: string) => resolveProviderBindingCompatibilityWithFingerprintV1({
        agentTargetKey: 'backend:fixture:built_in',
        adapterVersion: 1,
        endpoints: provider.endpointTemplates,
        credential: provider.credential,
        agent: {
          acceptsProtocols: [template.protocol],
          required: { streaming: true },
          credentialSupport: {
            supportsNoAuth: false,
            apiKeyTransports: [{ protocol: template.protocol, destination: {
              kind: 'httpHeader', names: ['authorization'], formats: ['bearer'],
            } }],
          },
          authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
          materialization: 'engineConfig',
          applyPolicy: 'restart_session',
          supportsFreeformModelIds: true,
        },
        model: { id, name: id },
      }).result;

      expect(resolve('qwen/qwen3.8-27b:batch')).toMatchObject({
        status: 'incompatible', reasons: ['no_compatible_protocol'],
      });
      for (const id of ['qwen/qwen3.8-27b', 'qwen/qwen3.8-27b:nitro', '@preset/support-replies']) {
        expect(resolve(id)).toMatchObject({ selectedProtocol: template.protocol });
      }
    },
  );
});
