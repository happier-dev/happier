import { describe, expect, it } from 'vitest';
import { readManagedCheckoutAccountUse } from './readManagedCheckoutAccountUse';

describe('readManagedCheckoutAccountUse W53-C concurrency cost contract', () => {
  it('probes same-machine sessions with bounded concurrency on archive-wake (non-pass) scans and preserves early exit', async () => {
    const sessions = Array.from({ length: 12 }, (_, index) => ({
      id: `other-${index}`,
      computerMachineBinding: { machineId: 'controller' },
    }));

    let inFlight = 0;
    let maxInFlight = 0;
    let totalCalls = 0;

    const result = await readManagedCheckoutAccountUse({
      sessionId: 'archived',
      machineId: 'controller',
      managedId: 'target-sandbox',
      fetchPage: async () => ({ sessions, hasNext: false, nextCursor: null }),
      readManagedId: async () => {
        totalCalls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        return 'different-sandbox';
      },
    });

    expect(result).toBe(false);
    expect(totalCalls).toBe(12);
    expect(maxInFlight).toBeGreaterThanOrEqual(6);
    expect(maxInFlight).toBeLessThanOrEqual(8);
  });

  it('short-circuits without launching remaining probes once a matching managedId is found', async () => {
    const sessions = Array.from({ length: 24 }, (_, index) => ({
      id: `other-${index}`,
      computerMachineBinding: { machineId: 'controller' },
    }));

    let started = 0;
    const result = await readManagedCheckoutAccountUse({
      sessionId: 'archived',
      machineId: 'controller',
      managedId: 'target-sandbox',
      fetchPage: async () => ({ sessions, hasNext: false, nextCursor: null }),
      readManagedId: async (sessionId) => {
        started += 1;
        await new Promise((resolve) => setTimeout(resolve, sessionId === 'other-0' ? 2 : 25));
        return sessionId === 'other-0' ? 'target-sandbox' : 'different-sandbox';
      },
    });

    expect(result).toBe(true);
    expect(started).toBeLessThanOrEqual(8);
  });
});
