import { describe, expect, it } from 'vitest';

import { createOhMyPiOutputDiagnosticProjector } from './providerFailures.js';

const CODEX = { pluginId: 'happier.agent.codex', localId: 'openai-codex' } as const;
const CLAUDE = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' } as const;

type Details = { runtimeAuthClassification?: Record<string, unknown>; usageLimit?: Record<string, unknown> };
const detailsOf = (value: { details?: unknown } | null) => value?.details as Details | undefined;

// oh-my-pi sends a failed turn's `errorMessage` as one plain agent_message_chunk ending with `end_turn`, without the
// provider (can1357/oh-my-pi 49dc75e819b0 packages/coding-agent/src/modes/acp/acp-agent.ts:2228-2251). Only its Codex
// handler names the provider in the text (packages/ai/src/providers/openai-codex/response-handler.ts:72-91).
describe('oh-my-pi provider failure attribution', () => {
  const project = createOhMyPiOutputDiagnosticProjector(
    new Map<string, typeof CODEX | typeof CLAUDE>([['openai-codex', CODEX], ['anthropic', CLAUDE]]),
  );

  it('names the selected Codex account for the ChatGPT usage limit, with its reset', () => {
    const before = Date.now();
    const classification = detailsOf(project('You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.'))
      ?.runtimeAuthClassification;
    expect(classification).toMatchObject({
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex',
      // Text that ended a turn offers the pool switch but never rotates on its own.
      quotaScope: 'unknown', retryAfterMs: 42 * 60_000, source: 'stable_provider_message',
    });
    expect(classification?.resetsAtMs).toBeGreaterThanOrEqual(before + 42 * 60_000);
  });

  it('reads the ChatGPT rate limit as a rate limit of the Codex account', () => {
    expect(detailsOf(project('ChatGPT rate limit exceeded.'))?.runtimeAuthClassification)
      .toMatchObject({ kind: 'rate_limit', limitCategory: 'rate_limit', serviceId: 'happier.agent.codex/openai-codex' });
  });

  it('names nobody when Codex is not a selected account or the text is not the whole reply', () => {
    expect(createOhMyPiOutputDiagnosticProjector(new Map([['anthropic', CLAUDE]]))(
      'You have hit your ChatGPT usage limit.')).toBeNull();
    expect(project('The CLI printed: You have hit your ChatGPT usage limit.')).toBeNull();
    expect(project('rate limit exceeded')).toBeNull();
  });
});
