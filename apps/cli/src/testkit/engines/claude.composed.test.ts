import { expect, it, vi } from 'vitest';
import { computeSessionConfigOptionControlsFromOverride, resolveSessionConfigOptionOverridesFromMetadata } from '@happier-dev/agents';
import { CLAUDE_CODE_STATIC_MODELS } from '../../../../../packages/plugins/claude/src/provider/catalog';
import { openSession } from './host';
import { withClaudeEngine } from './claude';
import recording from './recordings/claude.json';
import { describeEngine } from './engineContract';

describeEngine('Claude', withClaudeEngine, recording);

it('shows the applied effort from a running Session until a later choice takes effect', async () => {
  await withClaudeEngine(async engine => {
    const model = 'claude-sonnet-5-5';
    const configOptions = CLAUDE_CODE_STATIC_MODELS.find(candidate => candidate.id === model)?.modelOptions ?? [];
    const conversation = await openSession({ ...engine, model, effort: 'high' }, 'First message');
    try {
      const readEffortControl = () => {
        const metadata = conversation.readMetadata();
        return computeSessionConfigOptionControlsFromOverride({ agentId: engine.agentId, configOptions, modelScope: { modelId: model, activeMetadata: metadata },
          overrides: resolveSessionConfigOptionOverridesFromMetadata({ metadata, configOptions }),
        })?.find(control => control.option.id === engine.effortOption);
      };
      await vi.waitFor(() => expect(engine.vendor.prompts[0]).toMatchObject({ model, effort: 'high' }));
      await engine.vendor.say('The model is running');
      await vi.waitFor(() => expect(conversation.readMetadata()?.sessionModelsV1?.availableModels
        .find(candidate => candidate.id === model)?.modelOptions?.find(option => option.id === engine.effortOption)?.currentValue).toBe('high'));
      expect(readEffortControl()).toMatchObject({ option: { currentValue: 'high' }, requestedValue: 'high', isPending: false });
      await conversation.chooseEffort('low');
      expect(readEffortControl()).toMatchObject({ option: { currentValue: 'high' }, requestedValue: 'low', isPending: true });
    } finally {
      await engine.vendor.finishTurn();
      await conversation.dispose();
    }
  });
});
