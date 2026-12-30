import { expect, it } from 'vitest';

import { attributeMachineUsage } from './machineUsageAttribution.js';

const machine = { usedMemoryBytes: 100, cpuBusyPercent: 50 };
const happier = { processCount: 2, memoryBytes: 30, cpuPercent: 10 };

it('leaves the rest of the machine unknown while a left-behind process has no reading', () => {
  const rest = (leftBehind: Parameters<typeof attributeMachineUsage>[0]['leftBehind']) =>
    attributeMachineUsage({ happier, leftBehind }, machine).everythingElse;
  // Each reading stands alone: a missing one hides only its own remainder.
  expect(rest({ processCount: 1, memoryBytes: null, cpuPercent: 5 })).toEqual({ memoryBytes: null, cpuPercent: 35 });
  expect(rest({ processCount: 1, memoryBytes: 20 })).toEqual({ memoryBytes: 50, cpuPercent: null });
  expect(rest({ processCount: 1, memoryBytes: 0, cpuPercent: 0 })).toEqual({ memoryBytes: 70, cpuPercent: 40 });
  expect(rest({ processCount: 0, memoryBytes: null })).toEqual({ memoryBytes: 70, cpuPercent: 40 });
});
