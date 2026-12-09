import { describe, expect, it } from 'vitest';

import { buildGrokAcpRuntimeDefinition } from './definition.js';

describe('Grok ACP delivery definition', () => {
  it('preserves measured Grok prompt usage without inferring an unreported total', () => {
    const definition = buildGrokAcpRuntimeDefinition({});
    const usage = Reflect.get(definition, 'usage') as Readonly<{
      projectPromptUsage?: (input: Readonly<{ usage: unknown; promptResponse: unknown }>) => unknown;
    }> | undefined;

    expect(usage?.projectPromptUsage?.({
      usage: {
        inputTokens: 70,
        outputTokens: 30,
        cachedReadTokens: 20,
        cacheCreationTokens: 5,
        reasoningTokens: 10,
        costUsdTicks: 2_500_000_000,
        costIsPartial: false,
        usageIsIncomplete: false,
      },
      promptResponse: {},
    })).toEqual({
      tokens: {
        input: 70,
        output: 30,
        cacheRead: 20,
        cacheWrite: 5,
        reasoning: 10,
      },
      cost: {
        total: 0.25,
        reportedUsd: 0.25,
        costSource: 'provider_reported',
      },
    });
  });
});
