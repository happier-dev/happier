import { describe, expect, it } from 'vitest';

import { t } from '@/text';

import { describeWorkflowRunComputer, readWorkflowRunAgainOnNewComputer, readWorkflowRunPresetPlacement } from './workflowRunComputer';

const price = { kind: 'price', prices: [{ amount: '0.12', currency: 'USD', unit: 'hour', observedAt: 1, source: 'https://provider.test' }] } as const;

describe('describeWorkflowRunComputer', () => {
  it.each([
    ['its price, size and who bills', { effect: 'delete', size: ['2 CPU', '4 GB'], payer: { kind: 'provider', provider: 'Hetzner', cost: price } },
      () => [t('cloudComputers.eachRunMakesPriced', { price: `$0.12 ${t('managedMachines.price.perHour')}` }), '2 CPU', '4 GB', t('cloudComputers.billedBy', { provider: 'Hetzner' })]],
    ['no amount while the price is read', { effect: 'stop', size: [], payer: { kind: 'provider', provider: 'Hetzner', cost: null } },
      () => [t('cloudComputers.eachRunMakes'), t('cloudComputers.billedBy', { provider: 'Hetzner' })]],
    ['a provider without a price once', { effect: 'delete', size: [], payer: { kind: 'provider', provider: 'Hetzner', cost: { kind: 'unpriced', provider: 'Hetzner' } } },
      () => [t('cloudComputers.eachRunMakes'), t('managedMachines.price.unavailable', { provider: 'Hetzner' })]],
    ['no bill on a computer of the person', { effect: 'delete', size: [], payer: { kind: 'provider', provider: 'Lima', cost: { kind: 'local' } } },
      () => [t('cloudComputers.eachRunMakes'), t('managedMachines.price.noBill')]],
    ['whose hours, and that a kept one goes on', { effect: 'keep', size: ['2 CPU'], payer: { kind: 'home', facts: ['Your hours', '24 of 30 h'] } },
      () => [t('cloudComputers.eachRunMakes'), '2 CPU', 'Your hours', '24 of 30 h', t('cloudComputers.staysAfterRun')]],
  ] as const)('says %s', (_name, input, parts) => {
    expect(describeWorkflowRunComputer(input)).toBe(parts().join(' · '));
  });
});

it('reads the saved computer only where a Run is placed on it directly', () => {
  const placement = { kind: 'preset', homeId: 'srv_home', presetId: 'preset-one' } as const;
  expect(readWorkflowRunPresetPlacement({ directory: '~', sessionPlacement: placement })).toEqual(placement);
  expect(readWorkflowRunPresetPlacement({ directory: '~', sessionPlacement: { kind: 'pool', homeId: 'srv_home', poolId: 'pool-one' } } as never)).toBeNull();
  expect(readWorkflowRunPresetPlacement({ machineId: 'machine-1', directory: '/repo' })).toBeNull();
  expect(readWorkflowRunPresetPlacement(null)).toBeNull();
});

it('runs again on a new computer of the same preset, with the same files, only once the old one is gone', () => {
  const gone = { allocation: 'confirmed-absent', homeId: 'srv_home', preset: { id: 'preset-one', revision: 1 } } as const;
  const source = { target: { serverId: 'srv_home', machineId: 'laptop' }, directory: '/repo' };
  // A started Run was placed on the computer itself; the preset is not in what it accepted.
  const accepted = { sessionPlacement: { kind: 'machine', target: { serverId: 'srv_home', machineId: 'cloud-one' },
    projectFiles: { kind: 'copy_once' }, projectFilesSource: source } } as const;
  expect(readWorkflowRunAgainOnNewComputer(gone, accepted)).toEqual({ directory: '~', sessionPlacement: { kind: 'preset', homeId: 'srv_home',
    presetId: 'preset-one', projectFiles: { kind: 'copy_once' }, projectFilesSource: source } });
  expect(readWorkflowRunAgainOnNewComputer(gone, {})).toEqual({ directory: '~', sessionPlacement: { kind: 'preset', homeId: 'srv_home', presetId: 'preset-one' } });
  expect(readWorkflowRunAgainOnNewComputer({ ...gone, allocation: 'may-exist' }, accepted)).toBeNull();
  expect(readWorkflowRunAgainOnNewComputer({ ...gone, preset: undefined }, accepted)).toBeNull();
  expect(readWorkflowRunAgainOnNewComputer(undefined, accepted)).toBeNull();
});
