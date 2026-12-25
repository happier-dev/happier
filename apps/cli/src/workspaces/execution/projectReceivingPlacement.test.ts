import { describe, expect, it } from 'vitest';

import { assertProjectReceivingPlacement } from './projectReceivingPlacement';

const poolId = '12345678-1234-4234-8234-123456789abc';

describe('assertProjectReceivingPlacement', () => {
  it('admits a connected member of the opened Pool', async () => {
    await expect(assertProjectReceivingPlacement({
      choice: { kind: 'workers', destination: { kind: 'pool', poolId, selection: 'automatic' } },
      sourceMachineId: 'source-machine',
      receivingMachineId: 'receiver-machine',
      readPool: async () => ({
        ok: true,
        result: {
          pool: {
            id: poolId,
            name: 'Builders',
            description: null,
            revision: 1,
            createdAt: 1,
            updatedAt: 1,
            members: [{ machineId: 'receiver-machine', priorityTier: 0, enabled: true, state: 'connected' }],
          },
          availability: { state: 'known', connectedCount: 1, enabledCount: 1 },
        },
      }),
    })).resolves.toBeUndefined();
  });
});
