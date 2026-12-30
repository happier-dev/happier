import { describe, expect, it } from 'vitest';

import type { Metadata } from '@/api/types';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

import { applyClaudeEffectiveModelUpdate, applyClaudeResultContextWindow } from './effectiveModelUpdate';
import { createClaudeSessionModelsReconciler } from './reconcileClaudeSessionModelsState';

// Boundary fake: the client is the server transport; assertions target the resulting metadata.
function createFixture() {
  let metadata: Metadata = createTestMetadata({});
  const events: unknown[] = [];
  const shared = {
    client: {
      sendSessionEvent: (event: unknown) => { events.push(event); },
      updateMetadata: (updater: (current: Metadata) => Metadata) => { metadata = updater(metadata); },
      getMetadataSnapshot: () => metadata,
    },
    reconcileModels: createClaudeSessionModelsReconciler(),
    logPrefix: '[test]',
  };
  return {
    shared,
    events,
    savedWindow: (modelId: string) => metadata.sessionModelsV1?.availableModels
      .find((model) => model.id === modelId)?.contextWindowTokens,
    currentModelId: () => metadata.sessionModelsV1?.currentModelId,
  };
}

describe('applyClaudeResultContextWindow', () => {
  it('saves the window Claude reported for the main model, not for a subagent model', () => {
    const fixture = createFixture();
    applyClaudeEffectiveModelUpdate({ ...fixture.shared, modelId: 'claude-next-1', source: 'sdk' });

    applyClaudeResultContextWindow({
      ...fixture.shared,
      modelId: 'claude-next-1',
      modelUsage: {
        'claude-next-1': { inputTokens: 10, contextWindow: 500_000 },
        'claude-subagent-1': { inputTokens: 9_000, contextWindow: 1_000_000 },
      },
    });
    // The next reply carries no window and must not erase the saved one.
    applyClaudeEffectiveModelUpdate({ ...fixture.shared, modelId: 'claude-next-1', source: 'sdk' });

    expect(fixture.savedWindow('claude-next-1')).toBe(500_000);
    expect(fixture.currentModelId()).toBe('claude-next-1');
    expect(fixture.events).toEqual([]);
  });

  it('restores the reported window when the session returns to an earlier model', () => {
    const fixture = createFixture();
    const reply = (modelId: string) => applyClaudeEffectiveModelUpdate({ ...fixture.shared, modelId, source: 'sdk' });
    reply('claude-next-1');
    applyClaudeResultContextWindow({ ...fixture.shared, modelId: 'claude-next-1', modelUsage: { 'claude-next-1': { contextWindow: 500_000 } } });

    reply('claude-next-2');
    expect(fixture.savedWindow('claude-next-2')).toBeUndefined();
    reply('claude-next-1');

    expect(fixture.savedWindow('claude-next-1')).toBe(500_000);
  });

  it('saves nothing when the result does not name the main model', () => {
    const fixture = createFixture();
    applyClaudeEffectiveModelUpdate({ ...fixture.shared, modelId: 'claude-opus-4-6', source: 'sdk' });

    applyClaudeResultContextWindow({
      ...fixture.shared,
      modelId: 'claude-opus-4-6',
      // The opt-in variant must not turn the 200k base entry into a 1M one.
      modelUsage: { 'claude-opus-4-6[1m]': { contextWindow: 1_000_000 } },
    });

    expect(fixture.savedWindow('claude-opus-4-6')).toBeUndefined();
    expect(fixture.currentModelId()).toBe('claude-opus-4-6');
  });
});
