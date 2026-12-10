import { describe, expect, it } from 'vitest';
import { prepareQwenConnectedAccount } from './connectedAccount.js';

describe('Qwen prepareQwenConnectedAccount W75 perf cost contract', () => {
  it('resolves all 3 QWEN_ACCOUNT_SOURCES bindings concurrently', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const result = await prepareQwenConnectedAccount(
      { modelId: 'qwen-test' },
      {
        services: {
          connectedAccounts: {
            async getBinding() {
              inFlight += 1;
              if (inFlight > maxInFlight) maxInFlight = inFlight;
              await new Promise((r) => setTimeout(r, 15));
              inFlight -= 1;
              return null;
            },
            async materialize() {
              throw new Error('unreachable');
            },
          },
        },
      },
    );
    expect(result).toBeNull();
    expect(maxInFlight).toBe(3);
  });
});
