import { describe, expect, it } from 'vitest';

import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { formatRetentionDuration } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { createBrokerRentalEntryFixture, createBrokerRentalOfferFixture } from '@/dev/testkit/fixtures/brokerRentalOfferFixture';
import { createMachinePoolViewFixture } from '@/dev/testkit/fixtures/machinePoolFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { t } from '@/text';

import { describeScheduledRunComputerLimit, describeWorkflowPoolNewComputers, describeWorkflowRunComputer, readWorkflowRunAgainOnNewComputer, readWorkflowRunPresetPlacement } from './workflowRunComputer';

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

describe('describeWorkflowPoolNewComputers', () => {
  type PresetInput = Partial<Parameters<typeof createPlainManagedMachinePresetFixture>[0]>;
  const preset = (id: string, more: PresetInput = {}) => createPlainManagedMachinePresetFixture({ id, homeId: 'srv_home', revision: 1, name: id,
    owner: { kind: 'account', accountId: 'me' }, funding: { kind: 'home', size: 'standard' }, workflowRunEndEffect: 'delete', ...more }).opened;
  const member = (presetId: string, maximumMachines: number, there = 0, more = {}) => ({ presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 1,
    maximumMachines, machines: Array.from({ length: there }, (_, index) => ({ machineId: `${presetId}-${index}`, state: 'connected' as const })), ...more });
  const pool = (members: readonly ReturnType<typeof member>[], canManage = true) => {
    const view = createMachinePoolViewFixture({ memberMachineIds: ['desk'] });
    return { ...view, access: { canManage, canResolve: true, canViewMembers: true }, pool: { ...view.pool, members: [...view.pool.members, ...members] } };
  };
  const team = { id: 'team-1', name: 'Design' };
  const answer = (more: object = {}) => ({ sizes: ['small', 'standard', 'large'] as const, sources: [{ includedMillicredits: 30_000, availableMillicredits: 24_010 }], ...more });
  const say = (members: readonly ReturnType<typeof member>[], presets: readonly ReturnType<typeof preset>[], offer: object | null = answer(), canManage = true) =>
    describeWorkflowPoolNewComputers({ view: pool(members, canManage), presets, accountId: 'me', offer: { offer: offer as never, loading: false } });
  const line = (...parts: readonly string[]) => parts.join(' · ');
  const standard = cloudComputerSizeText('standard');

  it('names the most new computers, who pays and the hours they can use at most', () => {
    // One of three is there already. The hours are rounded up: never fewer than can be used.
    expect(say([member('a', 3, 1)], [preset('a')])).toBe(line(t('cloudComputers.stepsMayGetNew', { count: 2 }), standard,
      t('cloudComputers.yourHours'), t('cloudComputers.togetherAtMostLeft', { hours: '24.1' })));
    // The saved computer's own limit still applies; sizes that differ aren't named, and one of them stays on.
    expect(say([member('a', 3), member('b', 5)], [preset('a', { workflowRunEndEffect: undefined }),
      preset('b', { funding: { kind: 'home', size: 'small' }, simultaneousLimit: { maximum: 2 } })])).toBe(line(t('cloudComputers.stepsMayGetNew', { count: 5 }),
      t('cloudComputers.yourHours'), t('cloudComputers.togetherAtMostLeft', { hours: '24.1' }), t('cloudComputers.mayStayAfterRun')));
  });

  it('names only who pays where nothing counts the hours or the Team’s own provider is paid', () => {
    const paid = preset('a', { funding: { kind: 'home', size: 'standard', teamId: team.id } });
    expect(say([member('a', 1)], [preset('a')], answer({ sources: [{ includedMillicredits: null, availableMillicredits: null }] })))
      .toBe(line(t('cloudComputers.stepsMayGetNew', { count: 1 }), standard, t('cloudComputers.yourHours')));
    expect(say([member('a', 1)], [paid], answer({ sources: [{ team, includedMillicredits: 0, availableMillicredits: 0, directTeamProviderSizes: ['standard'] }] })))
      .toBe(line(t('cloudComputers.stepsMayGetNew', { count: 1 }), standard, t('cloudComputers.teamProvider', { team: team.name })));
    // The Home didn't answer: what the Pool itself says stays said, without an amount.
    expect(say([member('a', 1)], [preset('a')], null)).toBe(line(t('cloudComputers.stepsMayGetNew', { count: 1 }), standard, t('cloudComputers.yourHours')));
  });

  it('keeps to the first saved computer’s payer', () => {
    const teams = answer({ sources: [...answer().sources, { team, includedMillicredits: 9_000, availableMillicredits: 9_000 }] });
    expect(say([member('a', 2), member('b', 4)], [preset('a', { funding: { kind: 'home', size: 'standard', teamId: team.id } }), preset('b')], teams))
      .toBe(line(t('cloudComputers.stepsMayGetNew', { count: 2 }), standard, t('cloudComputers.teamHours', { team: team.name }), t('cloudComputers.togetherAtMostLeft', { hours: '9' })));
  });

  it('counts only saved computers that start without the person’s signature', () => {
    const signed = { providerId: 'signed', sizes: ['standard', 'large'], entryDigest: 'digest' };
    const mine = [member('a', 2), member('b', 3)];
    const presets = [preset('a'), preset('b', { funding: { kind: 'home', size: 'large' } })];
    expect(say(mine, presets, answer({ providers: [signed] }))).toBeNull();
    expect(say(mine, presets, answer({ providers: [signed, { providerId: 'open', sizes: ['large'] }] }))).toContain(t('cloudComputers.stepsMayGetNew', { count: 3 }));
  });

  it.each([
    ['only own computers', () => say([], [])],
    ['a Pool that has all it may have', () => say([member('a', 2, 2)], [preset('a')])],
    ['a saved computer that is off', () => say([member('a', 2, 0, { enabled: false })], [preset('a')])],
    ['an archived one', () => say([member('a', 2)], [preset('a', { archivedAt: 1 })])],
    ['one without Home hours', () => say([member('a', 2)], [preset('a', { funding: undefined,
      launch: { provider: { pluginId: 'test.compute', localId: 'lima' }, schemaVersion: 1, name: 'Lima', choices: {} } })])],
    ['one a computer of the person makes', () => say([member('a', 2)], [preset('a', { controllerPoolId: '00000000-0000-4000-8000-000000000002' as never })])],
    ['somebody else’s saved computer', () => say([member('a', 2)], [preset('a', { owner: { kind: 'account', accountId: 'other' } })])],
    ['a Pool of somebody else', () => say([member('a', 2)], [preset('a')], answer(), false)],
    ['hours that are used up', () => say([member('a', 2)], [preset('a')], answer({ sources: [{ includedMillicredits: 30_000, availableMillicredits: 0 }] }))],
    ['hours the person no longer has', () => say([member('a', 2)], [preset('a')], answer({ sources: [] }))],
    ['an encrypted Account', () => say([member('a', 2)], [preset('a')], answer({ encrypted: true }))],
    ['a size the Home refuses', () => say([member('a', 2)], [preset('a')], answer({ sizePolicyRefusals: [{ size: 'standard', code: 'home_compute_policy_excluded' }] }))],
    ['an offer still being read', () => describeWorkflowPoolNewComputers({ view: pool([member('a', 2)]), presets: [preset('a')], accountId: 'me', offer: { offer: null, loading: true } })],
  ])('promises nothing for %s', (_name, read) => {
    expect(read()).toBeNull();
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
