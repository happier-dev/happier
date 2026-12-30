import { expect, it } from 'vitest';
import type { AgentAcpModelState } from '@happier-dev/plugin-sdk/agents/runtime';

import { antigravityModelControls } from './modelControls.js';

const state: AgentAcpModelState = {
  currentModelId: 'gemini-4-neon',
  availableModels: [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    { id: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
  ],
};
const resolve = (modelId: string, modelState: AgentAcpModelState | null) =>
  antigravityModelControls.resolveModelUpdate!({ modelId, modelState });

it('leaves advertised and unknown ids to the host catalog admission', () => {
  expect(resolve('gemini-4-neon', state)).toBeNull();
  expect(resolve('gpt-oss-120b-medium', state)).toBeNull();
  expect(resolve('gemini-9-medium', state)).toBeNull();
  expect(resolve('gemini-4-neon-medium', null)).toBeNull();
});
