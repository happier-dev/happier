import { describe, expect, it } from 'vitest';
import { getAgentModelConfig } from '@happier-dev/agents';
import { CLAUDE_AGENT_MODEL_CONFIG } from '../../../../../packages/plugins/claude/src/agent/models';
import { ANTHROPIC_STATIC_MODELS } from '../../../../../packages/plugins/claude/src/provider/catalog';
import { projectNativeCatalogModels } from './nativeCatalogModels';

const claudeModelConfig = getAgentModelConfig('claude');

describe('native Agent catalog context', () => {
  it('uses the Claude Code default while retaining the Provider catalog membership and offered levels', () => {
    const sonnet = ANTHROPIC_STATIC_MODELS.find(model => model.id === 'claude-sonnet-5-5')!;
    const [fallback, native] = projectNativeCatalogModels([sonnet], CLAUDE_AGENT_MODEL_CONFIG);
    expect([fallback?.id, native?.id]).toEqual(['default', 'claude-sonnet-5-5']);
    const effort = (model: typeof sonnet | typeof native) => model?.modelOptions?.find(option => option.id === 'reasoning_effort');
    expect(effort(sonnet)?.currentValue).toBe('high');
    expect(effort(native)).toMatchObject({ currentValue: 'medium', options: effort(sonnet)?.options });
  });
  it('uses the native standard window rather than the Provider API window without changing membership or larger models', () => {
    const models = projectNativeCatalogModels([
      { id: 'claude-sonnet-4-6', name: 'Sonnet', contextWindowTokens: 1_000_000 },
      { id: 'claude-opus-5', name: 'Opus', contextWindowTokens: 1_000_000 },
      { id: 'future-model', name: 'Future' },
    ], claudeModelConfig);
    expect(models).toEqual([
      { id: 'default', name: 'Default', capabilities: { structuredOutput: 'unknown' } },
      { id: 'claude-sonnet-4-6', name: 'Sonnet', contextWindowTokens: 200_000 },
      { id: 'claude-opus-5', name: 'Opus', contextWindowTokens: 1_000_000 },
      { id: 'future-model', name: 'Future' },
    ]);
  });

  it('retains a smaller observed window within the native capacity', () => {
    expect(projectNativeCatalogModels([
      { id: 'claude-sonnet-4-6', name: 'Sonnet', contextWindowTokens: 128_000 },
    ], claudeModelConfig)[1]?.contextWindowTokens).toBe(128_000);
  });

  it('preserves reported capacity and unknown capacity when the Agent has no declaration', () => {
    expect(projectNativeCatalogModels([
      { id: 'reported-model', name: 'Reported', contextWindowTokens: 300_000 },
      { id: 'unknown-model', name: 'Unknown' },
    ], null)).toEqual([
      { id: 'default', name: 'Default', capabilities: { structuredOutput: 'unknown' } },
      { id: 'reported-model', name: 'Reported', contextWindowTokens: 300_000 },
      { id: 'unknown-model', name: 'Unknown' },
    ]);
  });
});
