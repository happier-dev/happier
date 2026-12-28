import { describe, expect, it } from 'vitest';

import { resolveCliSessionAttachBackendId } from './resolveCliSessionAttachBackendId';

describe('resolveCliSessionAttachBackendId', () => {
  it('uses the current qualified Agent when an old configured flavor remains', () => {
    expect(resolveCliSessionAttachBackendId({
      flavor: 'acp:ReviewBot',
      runtimeDescriptorV1: {
        v: 1,
        agentIdentity: { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' },
        agent: { providerSessionId: 'omp_1' },
      },
    })).toBe('ohMyPi');
  });

  it('accepts a concrete legacy ACP flavor but rejects the nested customAcp placeholder', () => {
    expect(resolveCliSessionAttachBackendId({ flavor: 'acp:review-bot' })).toBe('review-bot');
    expect(resolveCliSessionAttachBackendId({ flavor: 'acp:customAcp' })).toBeNull();
  });
});
