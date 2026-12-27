import { describe, expect, it } from 'vitest';
import { parseOllamaTags } from '../../../../../packages/plugins/ollama/src/provider/contribution';
import { parseLmStudioModels } from '../../../../../packages/plugins/lmstudio/src/provider/contribution';
import { parseClaudeModelCatalog } from '../../../../../packages/plugins/claude/src/provider/catalog';

import {
  ProviderCatalogFormatUnavailableError,
  parseProviderCatalogResponse,
  resolveProviderCatalogFormatParser,
} from './parsers';

const declaredParsers = { 'ollama-tags': parseOllamaTags, 'lmstudio-native-models': parseLmStudioModels,
  'claude-models': parseClaudeModelCatalog };
const parseCatalog: typeof parseProviderCatalogResponse = (parser, input, contributed) =>
  parseProviderCatalogResponse(parser, input, { ...declaredParsers, ...contributed });

describe('parseProviderCatalogResponse', () => {
  it('preserves a completion model with complete large Ollama capability metadata', () => {
    const capabilities = ['completion', ...Array.from({ length: 33 }, (_, index) => `future-${index}-${'x'.repeat(65)}`)];
    expect(parseCatalog('ollama-tags', { models: [{ model: 'completion-model', capabilities }] }).models)
      .toEqual([expect.objectContaining({ id: 'completion-model' })]);
    expect(parseCatalog('ollama-tags', { models: [{ model: 'embedding-model', capabilities: capabilities.slice(1) }] }).models).toEqual([]);
  });
  it('keeps literal display labels in the shared Anthropic wire codec for custom templates', () => {
    expect(parseProviderCatalogResponse('anthropic-models', { data: [{ id: 'model', display_name: 'Claude Future' }] }))
      .toEqual({ models: [{ id: 'model', name: 'Claude Future' }], loadStates: [] });
  });
  it('parses only the declared OpenAI models discriminant', () => {
    expect(parseCatalog('openai-models', {
      data: [{ id: 'gpt-a' }, { id: 'gpt-b', name: 'GPT B' }],
    })).toEqual({
      models: [{ id: 'gpt-a' }, { id: 'gpt-b', name: 'GPT B' }],
      loadStates: [],
    });
    expect(() => parseCatalog('openai-models', { models: [{ id: 'wrong' }] }))
      .toThrow('missing data');
  });

  it('parses Anthropic model rows through the contributed Claude parser', () => {
    expect(parseCatalog('claude-models', {
      data: [
        {
          id: 'claude-future-6',
          display_name: 'Claude Future 6',
          type: 'model',
          max_input_tokens: 1_000_000,
          capabilities: {
            effort: {
              supported: true,
              low: { supported: true },
              medium: { supported: true },
              high: { supported: true },
              xhigh: { supported: true },
              max: { supported: true },
            },
          },
        },
        { id: 'claude-sonnet-4-6', type: 'model' },
      ],
      has_more: false,
    })).toEqual({
      models: [
        {
          id: 'claude-future-6',
          name: 'Future 6',
          contextWindowTokens: 1_000_000,
          capabilities: { reasoningControls: 'supported' },
          modelOptions: [{
            id: 'reasoning_effort',
            name: 'Thinking',
            type: 'select',
            currentValue: 'high',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
              { value: 'xhigh', name: 'XHigh' },
              { value: 'max', name: 'Max' },
            ],
          }],
        },
        { id: 'claude-sonnet-4-6', upstreamRef: { vendor: 'anthropic', vendorModelId: 'claude-sonnet-4-6' } },
      ],
      loadStates: [],
    });

    expect(() => parseCatalog('claude-models', {
      data: [{ id: 'same' }, { id: 'same' }],
    })).toThrow('Duplicate');
    expect(() => parseCatalog('claude-models', {
      data: [{ id: 'claude-opus-4-6', display_name: 42 }],
    })).toThrow('display_name');
    expect(() => parseCatalog('claude-models', {
      models: [{ id: 'wrong-envelope' }],
    })).toThrow('missing data');

    expect(parseCatalog('claude-models', {
      data: [{ id: 'glm-4.6', display_name: 'GLM 4.6' }],
    }).models).toEqual([{ id: 'glm-4.6', name: 'GLM 4.6' }]);

    const thirdParty = parseCatalog('claude-models', {
      data: [{ id: 'third-party-model', capabilities: { effort: { supported: true,
        high: { supported: true }, xhigh: { supported: true } } } }],
    }).models[0];
    expect(thirdParty?.modelOptions?.map(option => option.id)).toEqual(['reasoning_effort']);
    expect(thirdParty?.modelOptions?.[0]?.options?.map(option => option.value)).toEqual(['high', 'xhigh']);
  });

  it('rejects malformed Anthropic context and effort capability facts', () => {
    const parseRow = (row: unknown) => parseCatalog('claude-models', { data: [row] });

    expect(() => parseRow({ id: 'bad-context', max_input_tokens: 0 }))
      .toThrow('max_input_tokens');
    expect(() => parseRow({ id: 'bad-context', max_input_tokens: 100_000_001 }))
      .toThrow('max_input_tokens');
    expect(() => parseRow({ id: 'bad-effort', capabilities: { effort: { supported: 'yes' } } }))
      .toThrow('effort');
    expect(() => parseRow({
      id: 'bad-tier',
      capabilities: { effort: { supported: true, low: { supported: 'yes' } } },
    })).toThrow('low');
    expect(() => parseRow({
      id: 'empty-effort',
      capabilities: { effort: { supported: true, low: { supported: false } } },
    })).toThrow('supported tier');

    expect(parseRow({
      id: 'no-effort',
      capabilities: { effort: { supported: false } },
    }).models).toEqual([{
      id: 'no-effort',
      capabilities: { reasoningControls: 'unsupported' },
    }]);
  });

  it('preserves exact Ollama model capabilities and excludes explicitly non-completion models', () => {
    expect(parseCatalog('ollama-tags', {
      models: [
        { name: 'legacy-without-capabilities:latest' },
        {
          model: 'thinking-tools:latest',
          name: 'ignored-alias',
          capabilities: ['completion', 'tools', 'thinking'],
        },
        {
          model: 'completion-tools:latest',
          capabilities: ['completion', 'tools', 'insert'],
        },
        { model: 'qwen3-embedding:8b', capabilities: ['embedding'] },
      ],
    })).toEqual({
      models: [
        { id: 'legacy-without-capabilities:latest' },
        {
          id: 'thinking-tools:latest',
          capabilities: {
            toolRoundTrips: 'supported',
            reasoningControls: 'supported',
          },
        },
        {
          id: 'completion-tools:latest',
          capabilities: {
            toolRoundTrips: 'supported',
            reasoningControls: 'unsupported',
          },
        },
      ],
      loadStates: [],
    });
  });

  it('rejects malformed Ollama capability metadata instead of guessing model usability', () => {
    expect(() => parseCatalog('ollama-tags', {
      models: [{ model: 'malformed', capabilities: 'completion' }],
    })).toThrow('capabilities');
  });

  it('publishes LM Studio model keys and distinct loaded instance routes with their configured context', () => {
    expect(parseCatalog('lmstudio-native-models', {
      models: [
        { key: 'publisher/model-a', display_name: 'Model A', type: 'llm', loaded_instances: [] },
        { key: 'publisher/model-b', type: 'llm', max_context_length: 32768, loaded_instances: [
          { id: 'publisher/model-b', config: { context_length: 8192 } },
          { id: 'instance-1', config: { context_length: 4096 } },
          { id: 'instance-2' },
        ] },
        { key: 'publisher/embed-only', type: 'embedding', loaded_instances: [] },
      ],
    })).toEqual({
      models: [
        { id: 'publisher/model-a', name: 'Model A' },
        { id: 'publisher/model-b', contextWindowTokens: 8192 },
        { id: 'instance-1', contextWindowTokens: 4096 },
        { id: 'instance-2' },
      ],
      loadStates: [
        { modelId: 'publisher/model-a', loadState: 'unloaded' },
        { modelId: 'publisher/model-b', loadState: 'loaded', loadedInstance: true },
        { modelId: 'instance-1', loadState: 'loaded', loadedInstance: true },
        { modelId: 'instance-2', loadState: 'loaded', loadedInstance: true },
      ],
    });
  });

  it('keeps what LM Studio says about pictures, for the model and its loaded instance', () => {
    const row = (key: string, capabilities?: object) => ({ key, type: 'llm', loaded_instances: [{ id: `${key}:2` }], ...(capabilities ? { capabilities } : {}) });
    const { models } = parseCatalog('lmstudio-native-models', { models: [
      row('sees', { vision: true }), row('blind', { vision: false }), row('unstated', { trained_for_tool_use: true }), row('silent'),
    ] });
    expect(models.map(({ id, capabilities }) => [id, capabilities])).toEqual([
      ['sees', { imageInput: 'supported' }], ['sees:2', { imageInput: 'supported' }],
      ['blind', { imageInput: 'unsupported' }], ['blind:2', { imageInput: 'unsupported' }],
      ['unstated', { toolRoundTrips: 'supported' }], ['unstated:2', { toolRoundTrips: 'supported' }],
      ['silent', undefined], ['silent:2', undefined],
    ]);
  });

  it('keeps legacy LM Studio rows without type metadata and rejects malformed explicit types', () => {
    expect(parseCatalog('lmstudio-native-models', {
      models: [{ key: 'legacy/model', loaded_instances: [] }],
    }).models).toEqual([{ id: 'legacy/model' }]);
    expect(() => parseCatalog('lmstudio-native-models', {
      models: [{ key: 'malformed', type: 42 }],
    })).toThrow('type');
  });

  it('parses a Provider-contributed catalog format the host does not bundle', () => {
    const contributed = {
      'acme-catalog-v3': (input: unknown) => ({
        models: (input as { entries: readonly { slug: string; label: string }[] })
          .entries.map((entry) => ({ id: entry.slug, name: entry.label })),
        loadStates: [{ modelId: 'acme/one', loadState: 'loaded' as const }],
      }),
    };
    expect(parseCatalog('acme-catalog-v3', {
      entries: [{ slug: 'acme/one', label: 'Acme One' }, { slug: 'acme/two', label: 'Acme Two' }],
    }, contributed)).toEqual({
      models: [{ id: 'acme/one', name: 'Acme One' }, { id: 'acme/two', name: 'Acme Two' }],
      loadStates: [{ modelId: 'acme/one', loadState: 'loaded' }],
    });
  });

  it('reports a declared format with no reachable implementation instead of guessing one', () => {
    expect(() => parseCatalog('acme-catalog-v3', { data: [{ id: 'gpt-a' }] }))
      .toThrow(ProviderCatalogFormatUnavailableError);
    expect(() => parseCatalog('acme-catalog-v3', { data: [{ id: 'gpt-a' }] }, {}))
      .toThrow(ProviderCatalogFormatUnavailableError);
  });

  it('uses the declaring plugin implementation instead of a host vendor default (01E)', () => {
    const declared = () => ({ models: [{ id: 'declared', name: 'Declared model' }] });
    expect(parseCatalog('ollama-tags', { models: [{ model: 'wire-model' }] }, {
      'ollama-tags': declared,
    })).toEqual({ models: [{ id: 'declared', name: 'Declared model' }], loadStates: [] });
    expect(resolveProviderCatalogFormatParser('ollama-tags', { 'ollama-tags': declared }))
      .toBe(declared);
    expect(() => parseProviderCatalogResponse('ollama-tags', { models: [{ model: 'wire-model' }] }))
      .toThrow(ProviderCatalogFormatUnavailableError);
  });

  it('preserves complete contributed catalogs while rejecting duplicate identities and inherited implementations', () => {
    const duplicates = { 'acme-catalog-v3': () => ({ models: [{ id: 'same' }, { id: 'same' }] }) };
    expect(() => parseCatalog('acme-catalog-v3', {}, duplicates)).toThrow('Duplicate');

    const oversized = {
      'acme-catalog-v3': () => ({
        models: Array.from({ length: 5_001 }, (_row, index) => ({ id: `acme/${index}` })),
      }),
    };
    expect(parseCatalog('acme-catalog-v3', {}, oversized).models).toHaveLength(5_001);

    const inherited = Object.create({ 'acme-catalog-v3': () => ({ models: [{ id: 'acme/one' }] }) }) as
      Record<string, () => { models: readonly { id: string }[] }>;
    expect(() => parseCatalog('acme-catalog-v3', {}, inherited))
      .toThrow(ProviderCatalogFormatUnavailableError);
  });

  it('validates contributed load-state identity and shape at the parser boundary', () => {
    const parsers = (loadStates: unknown) => ({
      'acme-catalog-v3': () => ({ models: [{ id: 'acme/one' }, { id: 'acme/two' }], loadStates }),
    }) as unknown as Record<string, () => { models: readonly { id: string }[] }>;

    expect(parseCatalog('acme-catalog-v3', {}, parsers([
      { modelId: 'acme/two', loadState: 'loaded' },
    ])).loadStates).toEqual([{ modelId: 'acme/two', loadState: 'loaded' }]);

    expect(() => parseCatalog('acme-catalog-v3', {}, parsers([
      { modelId: 'acme/one', loadState: 'warming' },
    ]))).toThrow();
    expect(() => parseCatalog('acme-catalog-v3', {}, parsers([
      { modelId: 'acme/one', loadState: 'loaded' },
      { modelId: 'acme/one', loadState: 'unloaded' },
    ]))).toThrow('Duplicate');
    expect(() => parseCatalog('acme-catalog-v3', {}, parsers([
      { modelId: 'acme/absent', loadState: 'loaded' },
    ]))).toThrow('absent from the catalog');
    expect(() => parseCatalog('acme-catalog-v3', {}, parsers('loaded')))
      .toThrow('must be an array');
  });

  it('rejects duplicate identities from bundled formats', () => {
    expect(() => parseCatalog('openai-models', { data: [{ id: 'same' }, { id: 'same' }] }))
      .toThrow('Duplicate');

  });
});
