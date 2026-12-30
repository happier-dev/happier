import { describe, expect, it } from 'vitest';

import { formatRetentionDuration } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { createBrokerRentalEntryFixture, createBrokerRentalOfferFixture } from '@/dev/testkit/fixtures/brokerRentalOfferFixture';
import { t } from '@/text';

import { describeScheduledRunComputerLimit, describeWorkflowRunComputer, readWorkflowRunAgainOnNewComputer, readWorkflowRunPresetPlacement } from './workflowRunComputer';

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

describe('describeScheduledRunComputerLimit', () => {
  const terms = (id: string, more: Parameters<typeof createBrokerRentalEntryFixture>[0]['terms'], maxRunMs?: number) =>
    createBrokerRentalEntryFixture({ id, signedBy: 'operator', terms: more, maxRunMs });
  const offer = (...entries: readonly ReturnType<typeof terms>[]) => ({ ...createBrokerRentalOfferFixture(entries), encrypted: true });
  const line = (duration: string, hours: string) => t('cloudComputers.runComputerKeptFor', { duration, hours });
  const own = (size: 'small' | 'standard' | 'large') => ({ kind: 'home', size }) as const;
  const team = { id: 'team-1', name: 'Design' };

  it('names the longest time and the hours this size uses in it', () => {
    expect(describeScheduledRunComputerLimit(offer(terms('a', {})), own('small'))).toBe(line(formatRetentionDuration(24 * 3_600_000), '12'));
    // The shortest limit of all holds, whichever provider starts it.
    expect(describeScheduledRunComputerLimit(offer(terms('a', {}), terms('b', {}, 7_200_000)), own('large'))).toBe(line(formatRetentionDuration(7_200_000), '4'));
    // Never fewer than it can use.
    expect(describeScheduledRunComputerLimit(offer(terms('a', {}, 5_400_000)), own('small'))).toBe(line(formatRetentionDuration(5_400_000), '0.8'));
  });

  it('counts the hours of the Team that pays, not a computer its own provider would make', () => {
    const paid = { ...own('small'), teamId: team.id };
    const from = (source: object) => ({ ...offer(terms('a', {})), sources: [{ team, includedMillicredits: 40_000, availableMillicredits: 40_000, ...source }] });
    expect(describeScheduledRunComputerLimit(from({}), paid)).toBe(line(formatRetentionDuration(24 * 3_600_000), '12'));
    expect(describeScheduledRunComputerLimit(from({ directTeamProviderSizes: ['small'] }), paid)).toBeNull();
    expect(describeScheduledRunComputerLimit(offer(terms('a', {})), paid)).toBeNull();
  });

  it('says nothing where one of the values is missing', () => {
    const signed = terms('a', {});
    expect(describeScheduledRunComputerLimit(null, own('small'))).toBeNull();
    expect(describeScheduledRunComputerLimit(offer(), own('small'))).toBeNull();
    expect(describeScheduledRunComputerLimit(offer({ ...signed, broker: undefined }), own('small'))).toBeNull();
    expect(describeScheduledRunComputerLimit(offer(signed), own('standard'))).toBeNull();
    expect(describeScheduledRunComputerLimit({ ...offer(signed), encrypted: false }, own('small'))).toBeNull();
    expect(describeScheduledRunComputerLimit({ ...offer(signed), encryptedStartReady: false }, own('small'))).toBeNull();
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
  const gone = { allocation: 'confirmed-absent', homeId: 'srv_home', preset: { id: 'preset-one', revision: 1, contentEncryptionMode: 'plain' } } as const;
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
