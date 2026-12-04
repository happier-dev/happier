import { describe, expect, it } from 'vitest';

import {
  buildProviderObservedUserPromptHandoffMeta,
  readProviderObservedUserPromptHandoff,
} from './providerObservedUserPrompt';

describe('provider-observed user prompt handoff meta', () => {
  it('round-trips an attribution, including null', () => {
    expect(readProviderObservedUserPromptHandoff(buildProviderObservedUserPromptHandoffMeta('local-1'))).toEqual({ localId: 'local-1' });
    expect(readProviderObservedUserPromptHandoff(buildProviderObservedUserPromptHandoffMeta(null))).toEqual({ localId: null });
  });

  it('reads no attribution from rows that carry none', () => {
    expect(readProviderObservedUserPromptHandoff({ providerObservedUserPrompt: true })).toBeNull();
    expect(readProviderObservedUserPromptHandoff(undefined)).toBeNull();
    expect(readProviderObservedUserPromptHandoff([])).toBeNull();
  });

  it('reads an unreadable attribution as attributed to no input', () => {
    for (const value of [null, 'local-1', { v: 2, localId: 'local-1' }, { v: 1, localId: 7 }, { v: 1, localId: '' }]) {
      expect(readProviderObservedUserPromptHandoff({ providerObservedUserPromptHandoff: value })).toEqual({ localId: null });
    }
  });
});
