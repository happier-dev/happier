import { describe, expect, it } from 'vitest';
import { getAgentModelConfig } from '@happier-dev/agents';

import { resolveNativeAgentModelApplyPolicy } from './resolveNativeAgentModelApplyPolicy';

describe('resolveNativeAgentModelApplyPolicy', () => {
  it('admits a native Codex model change on the existing Session', () => {
    const config = getAgentModelConfig('codex');
    if (!config) throw new Error('Codex model configuration is missing');
    expect(resolveNativeAgentModelApplyPolicy(config)).toBe('live');
  });

  it.each([
    [{ supportsSelection: false, nonAcpApplyScope: 'next_prompt' }, 'unsupported'],
    [{ supportsSelection: true, nonAcpApplyScope: 'spawn_only' }, 'restart_session'],
    [{
      supportsSelection: true,
      nonAcpApplyScope: 'next_prompt',
      acpApplyBehavior: 'restart_session',
    }, 'restart_session'],
    [{
      supportsSelection: true,
      nonAcpApplyScope: 'next_prompt',
      acpApplyBehavior: 'set_model',
    }, 'live'],
  ] as const)('maps native Agent model capability %o to %s', (modelConfig, expected) => {
    expect(resolveNativeAgentModelApplyPolicy(modelConfig)).toBe(expected);
  });
});
