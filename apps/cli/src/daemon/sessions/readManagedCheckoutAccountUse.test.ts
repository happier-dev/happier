import { describe, expect, it, vi } from 'vitest';
import { readManagedCheckoutAccountUse } from './readManagedCheckoutAccountUse';

describe('managed checkout Account use', () => {
  it('proves no other active Session can be on the controller only after complete active pagination', async () => {
    const fetchPage = vi.fn(async (cursor?: string) => cursor
      ? { sessions: [{ id: 'remote', computerMachineBinding: { homeId: 'home', machineId: 'other' } }],
          hasNext: false, nextCursor: null }
      : { sessions: [{ id: 'archived', computerMachineBinding: { homeId: 'home', machineId: 'controller' } }],
          hasNext: true, nextCursor: 'next' });
    expect(await readManagedCheckoutAccountUse({ sessionId: 'archived', machineId: 'controller', fetchPage })).toBe(false);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('retains when another Session is on the controller or placement is unknown', async () => {
    for (const other of [
      { id: 'other', computerMachineBinding: { homeId: 'home', machineId: 'controller' } },
      { id: 'other' },
    ]) {
      expect(await readManagedCheckoutAccountUse({ sessionId: 'archived', machineId: 'controller',
        fetchPage: async () => ({ sessions: [other], hasNext: false, nextCursor: null }) })).toBe(true);
    }
  });

  it('ignores a proved different managed resource and retains same or unreadable resource identity', async () => {
    const fetchPage = async () => ({ sessions: [{ id: 'other', computerMachineBinding: {
      homeId: 'home', machineId: 'controller' } }], hasNext: false, nextCursor: null });
    expect(await readManagedCheckoutAccountUse({ sessionId: 'archived', machineId: 'controller', managedId: 'target',
      readManagedId: async () => 'different', fetchPage })).toBe(false);
    expect(await readManagedCheckoutAccountUse({ sessionId: 'archived', machineId: 'controller', managedId: 'target',
      readManagedId: async () => 'target', fetchPage })).toBe(true);
    expect(await readManagedCheckoutAccountUse({ sessionId: 'archived', machineId: 'controller', managedId: 'target',
      readManagedId: async () => null, fetchPage })).toBe(true);
  });

  it('retains when the active inventory is incomplete', async () => {
    expect(await readManagedCheckoutAccountUse({ sessionId: 'archived', machineId: 'controller',
      fetchPage: async () => ({ sessions: [], hasNext: true, nextCursor: null }) })).toBe(true);
    expect(await readManagedCheckoutAccountUse({ sessionId: 'archived', machineId: 'controller',
      fetchPage: async () => ({ sessions: [], hasNext: false, nextCursor: null,
        membershipUnavailableReason: 'unavailable' }) })).toBe(true);
  });
});
