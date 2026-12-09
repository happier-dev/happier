import { describe, expect, it } from 'vitest';
import type { PluginAgentAcpModelSuffixOptionV2 } from '@happier-dev/protocol';
import type { AgentAcpModel } from '@happier-dev/plugin-sdk/agents/runtime';

import { buildAcpModelSuffixOptionControls } from './modelSuffixOption';

describe('modelSuffixOption O(M) projection cost contract', () => {
  it('projects a 240-model suffix matrix in O(M) without O(M^2) per-model linear scans', () => {
    const declaration: PluginAgentAcpModelSuffixOptionV2 = {
      id: 'reasoning_effort',
      name: 'Reasoning',
      values: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
      trailingOption: {
        id: 'context_window',
        name: 'Context',
        defaultValue: { value: 'standard', name: 'Standard' },
        values: [
          { value: 'extended', name: '1M', segment: '1m' },
        ],
      },
    };

    const controls = buildAcpModelSuffixOptionControls(declaration);

    let idGetterReads = 0;
    const makeTrackedModel = (id: string, name: string): AgentAcpModel => {
      const model = { name } as AgentAcpModel;
      Object.defineProperty(model, 'id', {
        enumerable: true,
        get() {
          idGetterReads += 1;
          return id;
        },
      });
      return model;
    };

    // 40 stems x 3 efforts x 2 context sizes = 240 models.
    const availableModels: AgentAcpModel[] = [];
    for (let s = 0; s < 40; s += 1) {
      for (const [effort, effortName] of [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']] as const) {
        availableModels.push(makeTrackedModel(`model-${s}-${effort}`, `Model ${s} ${effortName}`));
        availableModels.push(makeTrackedModel(`model-${s}-${effort}-1m`, `Model ${s} ${effortName} 1M`));
      }
    }

    const projected = controls.projectModelState!({
      normalizedModelState: {
        currentModelId: 'model-19-high-1m',
        availableModels,
      },
    });

    expect(projected.availableModels).toHaveLength(40);
    expect(projected.currentModelId).toBe('model-19');
    const selected = projected.availableModels[19]!;
    expect(selected.id).toBe('model-19');
    expect(selected.modelOptions?.map(opt => [opt.id, opt.currentValue])).toEqual([
      ['reasoning_effort', 'high'],
      ['context_window', 'extended'],
    ]);

    // BEFORE: O(M^2) scans across availableModels.some() + projectedVariants.find()
    // read model.id > 45,000 times for 240 models!
    // AFTER: O(M) Set/Map indexing reads model.id <= 3,000 times (~15x-30x reduction).
    expect(idGetterReads).toBeLessThanOrEqual(3_000);
  });
});
