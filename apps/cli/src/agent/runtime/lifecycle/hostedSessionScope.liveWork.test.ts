import { expect, it } from 'vitest';

import { bindHostedSessionLiveWork, readHostedSessionScope, runInHostedSessionScope } from './hostedSessionScope';

it('releases live-work readers from a scope still held by asynchronous resources', async () => {
  const state = { session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', settledAt: 1 } as const;
  await runInHostedSessionScope({ environment: {} }, async () => {
    const previous = bindHostedSessionLiveWork(async () => state);
    const current = bindHostedSessionLiveWork(async () => state);
    try {
      previous.unbind();
      await expect(readHostedSessionScope()?.readLiveWork?.()).resolves.toEqual(state);
    } finally {
      current.unbind();
    }
    expect(readHostedSessionScope()?.readLiveWork).toBeUndefined();
  });
});
