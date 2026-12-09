import { describe, expect, it } from 'vitest';

import {
  GROK_ACP_HISTORY,
  projectGrokUserMessageProviderCheckpoint,
} from './historyControls.js';

describe('Grok history controls', () => {
  it('captures only the official user-message promptIndex coordinate', () => {
    expect(projectGrokUserMessageProviderCheckpoint({
      text: 'prompt',
      _meta: { modelId: 'grok-4.5', promptIndex: 7 },
    })).toEqual({ kind: 'grok_prompt_index', promptIndex: 7 });
    expect(projectGrokUserMessageProviderCheckpoint({
      text: 'prompt',
      _meta: { promptIndex: -1 },
    })).toBeNull();
    expect(projectGrokUserMessageProviderCheckpoint({
      text: 'prompt',
      promptIndex: 7,
    })).toBeNull();
  });

  it('forks the whole session without a target and an exact turn inclusively with its prompt index', () => {
    expect(GROK_ACP_HISTORY.fork?.methods).toEqual([
      'x.ai/session/fork',
      '_x.ai/session/fork',
    ]);
    expect(GROK_ACP_HISTORY.fork?.buildParams({
      sourceProviderSessionId: 'grok-session-1',
      sourceCwd: '/source',
      newCwd: '/fork',
    })).toEqual({
      sourceSessionId: 'grok-session-1',
      sourceCwd: '/source',
      newCwd: '/fork',
    });
    expect(GROK_ACP_HISTORY.fork?.buildParams({
      sourceProviderSessionId: 'grok-session-1',
      sourceCwd: '/source',
      newCwd: '/fork',
      providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 7 },
    })).toEqual({
      sourceSessionId: 'grok-session-1',
      sourceCwd: '/source',
      newCwd: '/fork',
      targetPromptIndex: 7,
    });
    expect(GROK_ACP_HISTORY.fork?.readProviderSessionId({
      newSessionId: 'grok-session-2',
    })).toBe('grok-session-2');
  });

  it('accepts only an exact nonempty provider session identity from fork', () => {
    // Grok minted the forked id, so padding is identity, not noise to strip --
    // it is returned byte-exact. Only a blank or non-string value is rejected.
    expect(GROK_ACP_HISTORY.fork?.readProviderSessionId({
      newSessionId: '  provider\nses/AB+cd==  ',
    })).toBe('  provider\nses/AB+cd==  ');
    expect(GROK_ACP_HISTORY.fork?.readProviderSessionId({
      newSessionId: '   \n  ',
    })).toBeNull();
    expect(GROK_ACP_HISTORY.fork?.readProviderSessionId({
      newSessionId: '',
    })).toBeNull();
    expect(GROK_ACP_HISTORY.fork?.readProviderSessionId({
      newSessionId: 7,
    })).toBeNull();
  });
});
