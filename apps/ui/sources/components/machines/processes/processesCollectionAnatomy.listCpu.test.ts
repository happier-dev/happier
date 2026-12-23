import { describe, expect, it } from 'vitest';

import { describeProcessListCpu } from './processesCollectionAnatomy';

// The row's CPU word follows the same decision as the meters above it (lab r3b, owner D1).
const known = { reading: { cpu: { state: 'known', value: 0 }, memory: { state: 'known', value: 1 } }, cpuPercent: 0 } as const;
const warming = { reading: { cpu: { state: 'warming' }, memory: { state: 'known', value: 1 } }, cpuPercent: null } as const;
const missing = { reading: { cpu: { state: 'missing' }, memory: { state: 'missing' } }, cpuPercent: null } as const;

describe('describeProcessListCpu', () => {
  it('says a measured zero as a rate while live', () => {
    expect(describeProcessListCpu(known, { held: false, settled: true })).toBe('0% CPU');
  });
  it('shows no rate on a held answer, while an unreadable row still says so', () => {
    expect(describeProcessListCpu(known, { held: true, settled: true })).toBeNull();
    expect(describeProcessListCpu(warming, { held: true, settled: true })).toBeNull();
    expect(describeProcessListCpu(missing, { held: true, settled: true })).toBe('Couldn’t be measured');
  });
  it('leaves "Measuring…" to the meter until the first CPU total, then names a new process on its own row', () => {
    expect(describeProcessListCpu(warming, { held: false, settled: false })).toBeNull();
    expect(describeProcessListCpu(warming, { held: false, settled: true })).toBe('Measuring…');
  });
});
