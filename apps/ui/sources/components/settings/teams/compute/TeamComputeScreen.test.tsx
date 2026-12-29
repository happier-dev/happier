import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeComputeConnectionInventoryV1, TeamComputeMachinesListResultV1, TeamComputeReadV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { accountDisplayProfileFixture, collectRenderedTestIds, renderScreen, standardCleanup, teamCapabilitiesFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit';
import { createBrokerRentalEntryFixture } from '@/dev/testkit/fixtures/brokerRentalOfferFixture';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createModalModuleMock } from '@/dev/testkit/mocks/modal';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const modal = createModalModuleMock({ confirmResult: true });
installSettingsViewCommonModuleMocks({
  storage: 'real',
  modal: () => modal.module,
  router: async () => ({
    useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
    useNavigation: () => ({ setOptions: vi.fn() }),
    useLocalSearchParams: () => ({}),
  }),
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { t } = await import('@/text');
const { TeamComputeProviderScreen, TeamComputeScreen } = await import('./TeamComputeScreen');

type Machine = TeamComputeMachinesListResultV1['items'][number];
type Provider = TeamComputeReadV1['providers'][number];

const PATH = '/v1/teams/compute';
const e2b = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, name: 'E2B', service: { pluginId: 'happier.machine.e2b', localId: 'e2b-account' } };
const boat = { provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, name: 'Boat', service: { pluginId: 'happier.machine.boat', localId: 'boat-account' } };
const provider = (id: string, choice: typeof e2b): Provider => ({
  entry: { id, provider: choice.provider, state: 'active' }, name: choice.name, service: choice.service,
  hasKey: true, running: 0, stopped: 0, standardHoursThisMonth: 0,
});
const machine = (managedId: string, name: string, more: Partial<Machine>): Machine => ({
  managedId, accountId: `account-${managedId}`, profile: accountDisplayProfileFixture(name), providerId: 'first', size: 'small',
  since: Date.now() - 60_000, status: 'running', canStop: true, standardHoursThisMonth: 12, ...more,
} as Machine);

/** One change of the Team's limits: the hours of every member, those of one, or what the Team may spend. */
function savedMemberLimit(read: TeamComputeReadV1, change: any): Partial<TeamComputeReadV1> {
  const { memberOverride, payerSpendLimits, standardHoursPerMemberPerMonth = read.memberLimit.standardHoursPerMemberPerMonth } = change;
  const { [memberOverride?.accountId as string]: _previous, ...others } = read.memberOverrides ?? {};
  const spend = { ...read.payerSpendLimits, ...payerSpendLimits };
  return {
    memberLimit: { revision: read.memberLimit.revision + 1, standardHoursPerMemberPerMonth },
    ...(memberOverride ? { memberOverrides: memberOverride.standardHoursPerMonth === undefined ? others
      : { ...others, [memberOverride.accountId]: memberOverride.standardHoursPerMonth } } : {}),
    ...(payerSpendLimits ? { payerSpendLimits: Object.fromEntries(Object.entries(spend).filter(([, usd]) => usd !== null)) } : {}),
  };
}

/** A Team that keeps what is written to it, and refuses a change made against an older state. */
async function openTeam(options: Readonly<{ manages?: boolean; read?: Partial<TeamComputeReadV1>; machines?: readonly Machine[]; beforeMachineChange?: () => Promise<void>;
  inventory?: readonly HomeComputeConnectionInventoryV1[]; identity?: string; isOlder?: boolean }> = {}) {
  const serverId = await harness.addHome({ name: 'Acme', serverUrl: 'https://acme.example', accountId: 'account-nora', teamsEnabled: true,
    ...(options.identity ? { serverIdentityId: options.identity } : {}) });
  await harness.selectHomes([serverId]);
  harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({
    capabilities: teamCapabilitiesFixture({ viewRoster: true, manageMembers: options.manages ?? true }) }) });
  let read: TeamComputeReadV1 = { revision: 3, isDeploymentLocked: false, providers: [], choices: [boat, e2b], memberLimit: { revision: 5, standardHoursPerMemberPerMonth: null }, ...options.read };
  const refusals = new Map<string, string>();
  const onWrite = (path: string, next: (input: any) => Partial<TeamComputeReadV1>) => harness.answer(serverId, `${PATH}/${path}`, { select: (input) => {
    const refusal = refusals.get(path);
    if (refusal) return { status: 409, body: { error: refusal } };
    const { expectedRevision, memberLimit } = input as { expectedRevision: number; memberLimit?: { expectedRevision: number } };
    if (expectedRevision !== read.revision || (memberLimit && memberLimit.expectedRevision !== read.memberLimit.revision)) {
      return { status: 409, body: { error: 'home_settings_revision_conflict' } };
    }
    read = { ...read, ...next(input) };
    return { body: answered(input) };
  } });
  // Sizes are only for an App that asks for them, and an older Home refuses the question.
  const answered = (input: unknown) => (input as { includeProviderPolicy?: true }).includeProviderPolicy ? read : { ...read,
    choices: read.choices.map(({ sizes: _sizes, ...choice }) => choice),
    providers: read.providers.map((row) => { const { allowedSizes: _allowed, ...entry } = row.entry; return { ...row, entry }; }) };
  harness.answer(serverId, `${PATH}/get`, { select: (input) => options.isOlder && (input as { includeProviderPolicy?: true }).includeProviderPolicy
    ? { status: 400, body: { error: 'invalid_team_input' } } : { body: answered(input) } });
  onWrite('providers/set', ({ providers, memberLimit }) => ({
    ...(providers ? { revision: read.revision + 1, providers: providers.map((entry: Provider['entry']) => ({ ...read.providers.find((row) => row.entry.id === entry.id)!, entry })) } : {}),
    ...(memberLimit ? savedMemberLimit(read, memberLimit) : {}),
  }));
  onWrite('providers/connect', ({ provider: chosen }) => ({ revision: read.revision + 1, providers: [...read.providers, provider('added', chosen.localId === 'boat' ? boat : e2b)] }));
  onWrite('providers/remove', ({ providerId }) => ({ revision: read.revision + 1, providers: read.providers.filter(({ entry }) => entry.id !== providerId),
    invalidProviders: read.invalidProviders?.filter(({ id }) => id !== providerId) }));
  let machines = [...options.machines ?? []];
  harness.answer(serverId, `${PATH}/machines/list`, { select: (input) => {
    const { includeInventory, includeRecovery } = input as { includeInventory?: true; includeRecovery?: true };
    // A Home from before these options refuses the whole request.
    if (options.isOlder && (includeInventory || includeRecovery)) return { status: 400, body: { error: 'invalid_team_input' } };
    return { body: { items: machines, ...(includeInventory && options.inventory ? { inventory: options.inventory } : {}), nextCursor: null } };
  } });
  harness.answer(serverId, `${PATH}/machines/stop`, { select: async (input) => {
    await options.beforeMachineChange?.();
    machines = machines.map((row) => row.managedId === (input as { managedId: string }).managedId ? { ...row, status: 'stopped', canStop: false } as Machine : row);
    return { body: { ok: true } };
  } });
  harness.answer(serverId, `${PATH}/machines/delete`, { select: async (input) => {
    await options.beforeMachineChange?.();
    if (refusals.has('machines/delete')) return { status: 409, body: { error: refusals.get('machines/delete') } };
    machines = machines.filter((row) => row.managedId !== (input as { managedId: string }).managedId);
    return { body: { ok: true } };
  } });
  return {
    serverId,
    refuse: (path: string, error: string) => refusals.set(path, error),
    /** Somebody else's change, behind this page's back. */
    meanwhile: (next: Partial<TeamComputeReadV1>) => { read = { ...read, ...next }; },
    open: () => renderScreen(<TeamComputeScreen serverId={serverId} teamId="team-1" />),
  };
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
const ids = (screen: Screen) => collectRenderedTestIds(screen.tree.toJSON());
const sent = (path: string) => harness.requestsFor(`${PATH}/${path}`).map((request) => request.input as any);
const appears = (screen: Screen, testID: string) => waitForHomeGovernance(() => expect(ids(screen)).toContain(testID));
const HOURS = 'team-compute-member-hours.input';
const field = (screen: Screen, testID: string) => screen.tree.findAll((node) => node.props?.testID === testID && typeof node.props?.onChangeText === 'function')[0]!;
async function fill(screen: Screen, testID: string, text: string) {
  await act(async () => { field(screen, testID).props.onChangeText(text); });
  await act(async () => { field(screen, testID).props.onBlur(); });
}
/** Presses an entry of a computer's menu. */
async function choose(screen: Screen, managedId: string, action: string) {
  const { actions } = screen.tree.findAll((node) => node.props?.overflowTriggerTestID === `team-compute-actions:${managedId}` && node.props?.actions)[0]!.props;
  await act(async () => { actions.find((entry: { id: string }) => entry.id === action).onPress(); });
}

beforeEach(async () => {
  resetTeamsSnapshotsForTests();
  resetTeamsDirectoryEngineForTests();
  resetTeamActionClientForTests();
  await harness.reset();
  await harness.selectHomes([]);
  vi.clearAllMocks();
});
afterEach(standardCleanup);

describe('Team › Cloud computers', () => {
  it('reads nothing for somebody who does not manage the Team’s credentials', async () => {
    const team = await openTeam({ manages: false });
    const page = await team.open();
    await appears(page, 'team-compute-forbidden');
    expect(page.getTextContent()).toContain(t('teams.compute.managersOnly'));
    const detail = await renderScreen(<TeamComputeProviderScreen serverId={team.serverId} teamId="team-1" providerId="first" />);
    await appears(detail, 'team-compute-forbidden');
    expect(sent('get')).toEqual([]);
  });

  it('connects the first provider for the Team', async () => {
    const team = await openTeam();
    const page = await team.open();
    await appears(page, 'team-compute-empty');
    // The page itself offers the first one; its head doesn't ask twice.
    expect(ids(page)).not.toContain('team-compute-add');
    await page.pressByTestIdAsync('team-compute-empty-add');
    const { component: Sheet, props } = modal.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<any>; props: object };
    const onClose = vi.fn();
    const setChrome = vi.fn();
    const sheet = await renderScreen(<Sheet {...props} onClose={onClose} setChrome={setChrome} />);
    await sheet.pressByTestIdAsync('team-compute-choice:happier.machine.e2b/e2b');
    await act(async () => { field(sheet, 'team-compute-key-input').props.onChangeText('e2b_key'); });
    const footer = await renderScreen(setChrome.mock.calls.at(-1)![0].footer);
    await act(async () => { footer.findByTestId('team-compute-key-save')?.props.onPress(); });
    await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalled());
    expect(sent('providers/connect')).toEqual([{ teamId: 'team-1', expectedRevision: 3, provider: e2b.provider, key: 'e2b_key' }]);
    await appears(page, 'team-compute-provider:added');
    await appears(page, 'team-compute-add');
  });

  it('keeps the typed key on the device when the Team requires a Broker and has no pin', async () => {
    const team = await openTeam({ read: { brokerRequired: true } });
    const page = await team.open();
    await appears(page, 'team-compute-empty');
    await page.pressByTestIdAsync('team-compute-empty-add');
    const { component: Sheet, props } = modal.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<any>; props: object };
    const onClose = vi.fn();
    const setChrome = vi.fn();
    const sheet = await renderScreen(<Sheet {...props} onClose={onClose} setChrome={setChrome} />);
    await sheet.pressByTestIdAsync('team-compute-choice:happier.machine.e2b/e2b');
    await act(async () => { field(sheet, 'team-compute-key-input').props.onChangeText('only-the-device-sees-this-key'); });
    const footer = await renderScreen(setChrome.mock.calls.at(-1)![0].footer);
    await act(async () => { await footer.findByTestId('team-compute-key-save')?.props.onPress(); });
    expect(sent('providers/connect')).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([['account-nora', true], ['account-lee', false]])('says who can replace a key the Broker keeps, and offers it to them alone (connected by %s)', async (signedBy, isOwn) => {
    const entry = createBrokerRentalEntryFixture({ id: 'first', signedBy, terms: { machinesAtOnce: 3, standardHourUsd: 0.12, allowedSizes: ['small'] } });
    const team = await openTeam({ read: { brokerRequired: true, providers: [{ ...provider('first', boat), entry }], choices: [{ ...boat, sizes: ['small', 'standard'] }] } });
    const page = await renderScreen(<TeamComputeProviderScreen serverId={team.serverId} teamId="team-1" providerId="first" />);
    await appears(page, 'team-compute-key');
    expect(page.getTextContent().includes(t('homeGovernance.compute.brokerKeyOwner'))).toBe(!isOwn);
    expect(page.findByTestId('team-compute-key-replace') !== null).toBe(isOwn);
    // What only its signer can change is a value to everybody else, never a field that refuses.
    expect(page.findAllByTestId('team-compute-at-once.input').length > 0).toBe(isOwn);
    if (isOwn) return;
    for (const [row, value] of [['at-once', '3'], ['hour-price', '$0.12'], ['spend-limit', t('homeGovernance.compute.noLimit')], ['sizes', 'machineSummary.sizeCpu(count=2)']] as const) {
      expect(page.getTextContent(page.findByTestId(`team-compute-${row}`)!)).toContain(value);
    }
    expect(page.findAllByTestId('team-compute-sizes').every(node => !node.props.onPress)).toBe(true);
  });

  it('saves a member limit, keeps 0 apart from none, and clears it again', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] } });
    const page = await team.open();
    await appears(page, HOURS);
    expect(field(page, HOURS).props.value).toBe('');
    await fill(page, HOURS, '0');
    await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(1));
    await waitForHomeGovernance(() => expect(field(page, HOURS).props.value).toBe('0'));
    await fill(page, HOURS, '');
    expect(sent('providers/set')).toEqual([
      { teamId: 'team-1', expectedRevision: 3, memberLimit: { expectedRevision: 5, standardHoursPerMemberPerMonth: 0 } },
      { teamId: 'team-1', expectedRevision: 3, memberLimit: { expectedRevision: 6, standardHoursPerMemberPerMonth: null } },
    ]);
  });

  it('gives one member other hours: unlimited, none, and the Team’s own again', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)], memberOverrides: { mia: null },
      memberLimit: { revision: 5, standardHoursPerMemberPerMonth: 20 } } });
    harness.answer(team.serverId, '/v1/teams/members/list', { body: { items: [
      teamMembershipFixture({ id: 'm-mia', accountId: 'mia', account: accountDisplayProfileFixture('Mia') }),
      teamMembershipFixture({ id: 'm-lee', accountId: 'lee', account: accountDisplayProfileFixture('Lee') })], nextCursor: null } });
    const page = await team.open();
    const MIA = 'team-compute-member:mia.input';
    await appears(page, MIA);
    await waitForHomeGovernance(() => expect(page.getTextContent()).toContain('Mia'));
    // No number is no limit for this member, although the Team has one.
    expect(field(page, MIA).props.value).toBe('');
    await fill(page, MIA, '0');
    await waitForHomeGovernance(() => expect(field(page, MIA).props.value).toBe('0'));
    await fill(page, MIA, '');
    await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(2));
    await page.pressByTestIdAsync('team-compute-member-default:mia');
    await waitForHomeGovernance(() => expect(ids(page)).not.toContain(MIA));
    expect(sent('providers/set').map(({ memberLimit }) => memberLimit)).toEqual([
      { expectedRevision: 5, memberOverride: { accountId: 'mia', standardHoursPerMonth: 0 } },
      { expectedRevision: 6, memberOverride: { accountId: 'mia', standardHoursPerMonth: null } },
      { expectedRevision: 7, memberOverride: { accountId: 'mia' } },
    ]);

    await page.pressByTestIdAsync('team-compute-member-add');
    const { component: Picker, props } = modal.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<any>; props: object };
    const picker = await renderScreen(<Picker {...props} onClose={vi.fn()} setChrome={vi.fn()} />);
    await appears(picker, 'team-credential-audience-pick-member:m-lee');
    await picker.pressByTestIdAsync('team-credential-audience-pick-member:m-lee');
    await appears(page, 'team-compute-member:lee.input');
    // They start with the hours they had.
    expect(sent('providers/set').at(-1).memberLimit).toEqual({ expectedRevision: 8, memberOverride: { accountId: 'lee', standardHoursPerMonth: 20 } });
  });

  it('limits what the Team may spend a day and a month, and keeps a refused amount with its reason', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)], payerSpendLimits: { monthlySpendUsd: 50 } } });
    const page = await team.open();
    const DAILY = 'team-compute-daily-spend.input';
    const MONTHLY = 'team-compute-monthly-spend.input';
    await appears(page, DAILY);
    expect(page.getTextContent()).toContain(t('homeGovernance.compute.notCounted', { providers: 'Boat' }));
    expect(field(page, MONTHLY).props.value).toBe('50');
    await fill(page, DAILY, '0');
    await waitForHomeGovernance(() => expect(field(page, DAILY).props.value).toBe('0'));
    await fill(page, MONTHLY, '');
    await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(2));
    expect(sent('providers/set').map(({ memberLimit }) => memberLimit)).toEqual([
      { expectedRevision: 5, payerSpendLimits: { dailySpendUsd: 0 } },
      { expectedRevision: 6, payerSpendLimits: { monthlySpendUsd: null } },
    ]);
    team.refuse('providers/set', 'team_forbidden');
    await fill(page, MONTHLY, '80');
    await appears(page, `${MONTHLY}.error`);
    expect(field(page, MONTHLY).props.value).toBe('80');
  });

  it('offers neither on a Home from before them', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] } });
    const page = await team.open();
    await appears(page, HOURS);
    expect(ids(page).filter((id) => /member-add|spend/.test(id))).toEqual([]);
  });

  it('shows what somebody else saved meanwhile and keeps the typed number until the person saves it again', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] } });
    const page = await team.open();
    await appears(page, HOURS);
    team.meanwhile({ memberLimit: { revision: 8, standardHoursPerMemberPerMonth: 20 } });
    await fill(page, HOURS, '35');
    await appears(page, `${HOURS}.error`);
    expect(page.getTextContent(page.findByTestId(`${HOURS}.error`)!)).toContain('homeGovernance.compute.changedMeanwhile(value=20)');
    expect(field(page, HOURS).props.value).toBe('35');
    // Leaving the field again doesn't overwrite the other person's value; Enter does.
    await act(async () => { field(page, HOURS).props.onBlur(); });
    expect(sent('providers/set')).toHaveLength(1);
    await act(async () => { field(page, HOURS).props.onSubmitEditing(); });
    expect(sent('providers/set').at(-1)).toEqual({ teamId: 'team-1', expectedRevision: 3, memberLimit: { expectedRevision: 8, standardHoursPerMemberPerMonth: 35 } });
    await waitForHomeGovernance(() => expect(ids(page)).not.toContain(`${HOURS}.error`));
  });

  it('saves which sizes new computers on the Team’s provider may have, and leaves an older Home as it was', async () => {
    const sizes: HomeComputeSizeV1[] = ['small', 'standard'];
    const openProvider = async (isOlder: boolean) => {
      const team = await openTeam({ isOlder, read: { providers: [provider('first', boat)], choices: [{ ...boat, sizes }, e2b] } });
      const page = await renderScreen(<TeamComputeProviderScreen serverId={team.serverId} teamId="team-1" providerId="first" />);
      await appears(page, 'team-compute-at-once');
      return page;
    };
    const page = await openProvider(false);
    await appears(page, 'team-compute-sizes');
    const menu = () => page.tree.findAll((node) => node.props?.items && node.props?.onOpenChange && node.props?.onSelect)[0]!.props;
    await act(async () => { menu().onOpenChange(true); });
    await act(async () => { menu().onSelect('small'); });
    await act(async () => { menu().onOpenChange(false); });
    await waitForHomeGovernance(() => expect(page.getTextContent(page.findByTestId('team-compute-sizes')!)).toContain('machineSummary.sizeCpu(count=2)'));
    expect(sent('providers/set')).toEqual([{ teamId: 'team-1', expectedRevision: 3, includeProviderPolicy: true,
      providers: [{ id: 'first', provider: boat.provider, state: 'active', allowedSizes: ['small'] }] }]);
    expect(ids(await openProvider(true))).not.toContain('team-compute-sizes');
  });

  it('keeps the others usable beside a provider that can’t be read, which can only be removed', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)], invalidProviders: [{ id: 'broken', code: 'invalid_compute_provider_entry' }] } });
    const page = await team.open();
    await appears(page, 'team-compute-unreadable:broken');
    expect(ids(page)).toContain('team-compute-provider:first');
    await page.pressByTestIdAsync('team-compute-unreadable-remove:broken');
    await waitForHomeGovernance(() => expect(ids(page)).not.toContain('team-compute-unreadable:broken'));
    expect(sent('providers/remove')).toEqual([{ teamId: 'team-1', expectedRevision: 3, providerId: 'broken' }]);
  });

  it('settles Stop and Delete when the page hides and shows the results on return', async () => {
    let answer = createDeferred<void>();
    const team = await openTeam({ read: { providers: [provider('first', boat)] },
      machines: [machine('a', 'Ana', { estimatedCostUsd: 1.5 }), machine('b', 'Ben', { status: 'stopped', canStop: false })],
      beforeMachineChange: () => answer.promise });
    const tree = (visible: boolean) => <DestinationInstanceContext.Provider value={{
      tabId: 'team-compute', ref: { kind: 'settings', params: {} }, pathname: '/settings/teams/team-1/compute',
      focused: visible, visible, isFocused: () => visible, stackOwned: true,
    }}><TeamComputeScreen serverId={team.serverId} teamId="team-1" /></DestinationInstanceContext.Provider>;
    const page = await renderScreen(tree(true));
    try {
      await appears(page, 'team-compute-machine:a');
      expect(page.getTextContent()).toContain('$1.50');
      await choose(page, 'a', 'stop');
      await waitForHomeGovernance(() => expect(sent('machines/stop')).toEqual([{ teamId: 'team-1', managedId: 'a' }]));
      expect(modal.spies.confirm.mock.calls.at(-1)!.slice(0, 2)).toEqual(['homeGovernance.compute.stopTitle(name=Ana)', 'homeGovernance.compute.stopBody']);
      const beforeStop = sent('machines/list').length;
      await page.update(tree(false));
      await act(async () => { answer.resolve(); });
      expect(sent('machines/list')).toHaveLength(beforeStop);
      await page.update(tree(true));
      await waitForHomeGovernance(() => expect(page.getTextContent(page.findByTestId('team-compute-machine:a')!))
        .toContain(t('homeGovernance.compute.stopped')));
      expect(sent('machines/list')).toHaveLength(beforeStop + 1);

      answer = createDeferred<void>();
      await choose(page, 'b', 'delete');
      await waitForHomeGovernance(() => expect(sent('machines/delete')).toEqual([{ teamId: 'team-1', managedId: 'b', reviewedDependencies: true }]));
      expect(modal.spies.confirm.mock.calls.at(-1)!.slice(0, 2)).toEqual(['homeGovernance.compute.deleteTitle(name=Ben)', 'homeGovernance.compute.deleteBody']);
      const beforeDelete = sent('machines/list').length;
      await page.update(tree(false));
      await act(async () => { answer.resolve(); });
      expect(sent('machines/list')).toHaveLength(beforeDelete);
      await page.update(tree(true));
      await waitForHomeGovernance(() => expect(ids(page)).not.toContain('team-compute-machine:b'));
      expect(sent('machines/list')).toHaveLength(beforeDelete + 1);
      expect(modal.spies.confirm).toHaveBeenCalledTimes(2);
    } finally {
      answer.resolve();
      await page.unmount();
    }
  });

  it('deletes a computer without a Happier record on the Team’s provider, and says why it could not', async () => {
    const DELETE = managedMachineActionEndpointPathV1('machines.managed.delete');
    const team = await openTeam({ read: { providers: [provider('first', boat)] }, machines: [machine('a', 'Ana', {})], identity: 'srv_acme',
      inventory: [{ providerId: 'first', status: 'checked', lastCheckedAt: Date.now(), items: [{ nativeId: 'sbx-one', managedId: 'managed-one' }] }] });
    const page = await team.open();
    await appears(page, 'team-compute-leftover:sbx-one');
    expect(ids(page)).toContain('team-compute-machine:a');
    harness.answer(team.serverId, DELETE, { status: 503, body: { code: 'provider_unavailable' } });
    await page.pressByTestIdAsync('team-compute-leftover-delete:sbx-one');
    await waitForHomeGovernance(() => expect(modal.spies.alertAsync.mock.calls.at(-1)).toContain('homeGovernance.compute.refusedUnavailable'));
    harness.answer(team.serverId, DELETE, { body: { kind: 'provider-inventory-deleted' } });
    await page.pressByTestIdAsync('team-compute-leftover-delete:sbx-one');
    await waitForHomeGovernance(() => expect(ids(page)).not.toContain('team-compute-leftover:sbx-one'));
    expect(harness.requestsFor(DELETE).at(-1)!.input).toEqual({ homeId: 'srv_acme', intent: 'delete', reviewedDependencies: true,
      providerInventory: { teamId: 'team-1', providerId: 'first', nativeId: 'sbx-one', managedId: 'managed-one' } });
  });

  it('lists the Team’s computers on a Home that doesn’t know about unrecorded ones', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] }, machines: [machine('a', 'Ana', {})], isOlder: true });
    const page = await team.open();
    await appears(page, 'team-compute-machine:a');
  });

  it('reads the list again when a computer changed before it could be deleted', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] }, machines: [machine('a', 'Ana', {})] });
    const page = await team.open();
    await appears(page, 'team-compute-machine:a');
    team.refuse('machines/delete', 'home_compute_machine_changed');
    const before = sent('machines/list').length;
    await choose(page, 'a', 'delete');
    await waitForHomeGovernance(() => expect(sent('machines/list').length).toBe(before + 1));
    expect(modal.spies.alertAsync.mock.calls.at(-1)).toContain('homeGovernance.compute.refusedMachineChanged');
  });
});
