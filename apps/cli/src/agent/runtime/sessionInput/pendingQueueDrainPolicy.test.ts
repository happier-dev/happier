import { describe, expect, it } from 'vitest';

import { resolveRuntimeAwarePendingForegroundSteerability } from './pendingQueueDrainPolicy';

describe('pending queue foreground steerability', () => {
  it('uses live provider capability instead of the account send-timing preference', () => {
    expect(resolveRuntimeAwarePendingForegroundSteerability({
      hasActiveProviderTurn: true,
      canSteerPrompt: true,
    })).toBe('steerable');
  });

  it('fails closed while the active provider turn cannot actually be steered', () => {
    expect(resolveRuntimeAwarePendingForegroundSteerability({
      hasActiveProviderTurn: true,
      canSteerPrompt: false,
    })).toBe('unsteerable');
  });
});
