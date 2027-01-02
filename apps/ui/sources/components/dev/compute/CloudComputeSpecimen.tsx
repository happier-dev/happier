import * as React from 'react';
import type { HomeComputeReadV1, TeamComputeReadV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeAccessV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { MachinePickerStatesSpecimen } from '@/components/dev/machines/MachinePickerStatesSpecimen';
import { ComputeKeySheet, showComputeKeySheet, type ComputeKeySheetInjectedProps } from '@/components/settings/compute/ComputeKeySheet';
import { ComputeMachines } from '@/components/settings/compute/ComputeMachines';
import type { ComputeOwner, ComputeWriteResult } from '@/components/settings/compute/computeOwner';
import type { ComputeMachine, ComputeRead } from '@/components/settings/compute/computePresentation';
import { ComputeProviderPage } from '@/components/settings/compute/ComputeProviderDetail';
import { ComputeProviders } from '@/components/settings/compute/ComputeProviders';
import { ComputeSpending } from '@/components/settings/compute/ComputeSpending';
import { ComputeStateNotices } from '@/components/settings/compute/ComputeStateNotices';
import { HomeComputeAccessSections, HomeComputePlansDecide } from '@/components/settings/home/compute/HomeComputeAccessTab';
import { HomeComputeAudience, HomeComputeAudiencePicker, type HomeComputePrincipals } from '@/components/settings/home/compute/HomeComputeAudience';
import { HomeComputePlanHourRows } from '@/components/settings/home/compute/HomeComputePlanHours';
import { ComputeSetup } from '@/components/settings/home/compute/HomeAdministrationComputeScreen';
import { describeHomeComputeWho, type HomeComputeOwner } from '@/components/settings/home/compute/useHomeCompute';
import { TeamComputeMemberHoursSection } from '@/components/settings/teams/compute/TeamComputeMemberHours';
import type { TeamComputeOwner } from '@/components/settings/teams/compute/useTeamComputeOwner';
import type { TeamSectionContext } from '@/components/settings/teams/teamSectionContext';
import { presentShareSheet } from '@/components/sharing/presentShareSheet';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { accountDisplayProfileFixture, homeAccountRowFixture, homePlansFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { teamCapabilitiesFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { t } from '@/text';

/**
 * Dev-only: the Home's and a Team's Cloud computers pages through their real components, with an owner that keeps what
 * is changed for as long as the page is open. Nothing reads or writes an Account.
 *
 * `scene`: `providers`, `provider`, `running`, `access`, `access-plans`, `key-who` (the step after a new key),
 * `setup` (no provider yet), `key-replace` (a new key for a provider that has computers), `team`,
 * `picker` (a guest of a Team that pays).
 * `state`: `normal`; `unlimited` (no limits, everyone, nothing the Home does not report); `nobody` (may start one); `refused` (every change is);
 * `loading`; `private` (the private service keeps the key of each provider); `private-refused` (and every change is refused).
 */
const SCOPE = Object.freeze({ serverId: 'cloud-compute-specimen', accountId: 'maya' });
const NOW = Date.now();
const HOUR = 3_600_000;
const noop = () => {};

const choice = (id: string, name: string) => ({ provider: { pluginId: `happier.machine.${id}`, localId: id }, name,
  service: { pluginId: `happier.machine.${id}`, localId: `${id}-account` } });
const boat = choice('boat', 'Boat');
const e2b = choice('e2b', 'E2B');

const providers: ComputeRead['providers'] = [
  { entry: { id: 'boat', provider: boat.provider, state: 'active', machinesAtOnce: 10, standardHourUsd: 0.12, monthlySpendUsd: 200 },
    name: boat.name, service: boat.service, hasKey: true, running: 2, stopped: 4, standardHoursThisMonth: 312, lastStart: { result: 'started', at: NOW - HOUR } },
  { entry: { id: 'e2b', provider: e2b.provider, state: 'active' }, name: e2b.name, service: e2b.service, hasKey: true, running: 1, stopped: 0,
    standardHoursThisMonth: 40, lastStart: { result: 'started', at: NOW - 5 * HOUR } },
];
const reported: Partial<ComputeRead> = {
  operatorDetails: {
    boat: { sizeRates: [{ size: 'small', estimatedHourUsd: 0.06 }, { size: 'standard', estimatedHourUsd: 0.12 }, { size: 'large', estimatedHourUsd: 0.24 }],
      billing: { location: 'cloud', stoppedBilling: 'not-billed', storageCharges: [{ amount: '0.08', currency: 'USD', unit: 'GB-month', source: 'boat', observedAt: NOW }] },
      failedLeaseCount: 3 },
    e2b: { sizeRates: [], failedLeaseCount: 0 },
  },
};
const common = { revision: 1, isDeploymentLocked: false, choices: [boat, e2b] };

const HOME: HomeComputeReadV1 = { ...common, providers, ...reported, payerSpendLimits: { dailySpendUsd: 25, monthlySpendUsd: 400 },
  access: { who: 'selected', accountIds: ['alex', 'jules'], teamIds: ['research'], standardHoursPerPersonPerMonth: 40, machinesAtOncePerPerson: 2 }, plansDecide: false };
const TEAM: TeamComputeReadV1 = { ...common, providers, ...reported, payerSpendLimits: { dailySpendUsd: 10, monthlySpendUsd: 150 },
  memberLimit: { revision: 1, standardHoursPerMemberPerMonth: 20 }, memberOverrides: { alex: 60, jules: null, noor: 0 } };
type BrokerCredential = NonNullable<ComputeRead['providers'][number]['entry']['broker']>;
/** The parts the page reads; nothing here is signed or checked. */
const keptPrivately = ({ entry, ...row }: ComputeRead['providers'][number]): ComputeRead['providers'][number] => ({ ...row, entry: { ...entry,
  broker: { entryDigest: 'specimen', signedEntry: { signature: 'specimen', entry: { accountId: SCOPE.accountId } } } as BrokerCredential } });
const unlimitedProviders: ComputeRead['providers'] = providers.map((row) => ({ ...row, entry: { id: row.entry.id, provider: row.entry.provider, state: 'active' } }));
const UNLIMITED_HOME: HomeComputeReadV1 = { ...common, providers: unlimitedProviders, payerSpendLimits: {}, access: { who: 'everyone' }, plansDecide: false };
const NOBODY_HOME: HomeComputeReadV1 = { ...HOME, access: { who: 'nobody' } };
const UNLIMITED_TEAM: TeamComputeReadV1 = { ...common, providers: unlimitedProviders, payerSpendLimits: {},
  memberLimit: { revision: 1, standardHoursPerMemberPerMonth: null }, memberOverrides: {} };

const PEOPLE = [['maya', 'Maya Park'], ['alex', 'Alex Rivera'], ['jules', 'Jules Chen'], ['noor', 'Noor Haddad'], ['tomas', 'Tomas Lind']] as const;
const profile = (name: string) => accountDisplayProfileFixture(name.split(' ')[0]!, { name, lastName: name.split(' ')[1]! });
const PRINCIPALS: HomeComputePrincipals = {
  people: { rows: PEOPLE.map(([id, name]) => homeAccountRowFixture(id, { profile: profile(name) })), status: 'ready', error: null, cursor: null, hasMore: false,
    loadMore: async () => {}, retry: noop },
  teams: { rows: [{ id: 'research', name: 'Research', logoUrl: null }, { id: 'platform', name: 'Platform', logoUrl: null }], isLoading: false, hasFailed: false, retry: noop },
};
const ROSTER = PEOPLE.map(([id, name]) => teamMembershipFixture({ id: `m-${id}`, accountId: id, account: profile(name) }));
const plansCatalog = homePlansFixture();
const PLANS = homePlansFixture({ limits: Object.fromEntries(plansCatalog.plans.map(({ id }, index) => [id, { cloudComputerHoursPerMonth: 20 * (index + 1) }])) });

const machine = (managedId: string, name: string, providerId: string, size: 'small' | 'standard' | 'large', hours: number, teamName?: string): ComputeMachine => ({
  managedId, accountId: managedId, profile: profile(name), providerId, size, status: 'running', canStop: true, since: NOW - hours * HOUR, ...(teamName ? { teamName } : {}) });
const MACHINES = [machine('a', 'Alex Rivera', 'boat', 'standard', 3, 'Research'), machine('j', 'Jules Chen', 'boat', 'large', 7), machine('n', 'Noor Haddad', 'e2b', 'small', 1)];

const TEAM_CONTEXT: TeamSectionContext = {
  scope: SCOPE, address: { serverId: SCOPE.serverId, teamId: 'research' }, homeName: 'Personal Home', staleReadFailure: null, mutationsAvailable: true,
  team: teamSummaryFixture({ id: 'research', name: 'Research', capabilities: teamCapabilitiesFixture({ manageMembers: true }) }),
  archived: false, canMutate: true, approvalPending: false, refresh: noop, requestApproval: noop, settleLeave: noop,
};

const REFUSED: ComputeWriteResult = { kind: 'failed', failure: { code: null, title: 'Change not saved', body: 'This Home could not be reached. Nothing was changed.' } };

/** What both pages ask of their owner, answered from the state of this specimen. */
function useOwner<Read extends ComputeRead>(state: string, testID: ComputeOwner['testID'], normal: Read, unlimited: Read) {
  const isPrivate = state === 'private' || state === 'private-refused';
  const [read, setRead] = React.useState(() => state === 'unlimited' ? unlimited
    : isPrivate ? { ...normal, providers: normal.providers.map(keptPrivately) } : normal);
  const save = React.useCallback(async (change: (read: Read) => Read): Promise<ComputeWriteResult> => {
    if (state === 'refused' || state === 'private-refused') return REFUSED;
    setRead((current) => ({ ...change(current), revision: current.revision + 1 }));
    return { kind: 'saved' };
  }, [state]);
  const owner = React.useMemo<ComputeOwner<Read>>(() => {
    const inert = async () => ({ kind: 'waiting' as const });
    const owner: ComputeOwner<Read> = {
      testID, scope: SCOPE, listKey: `specimen:${testID}`, canChange: true, canChangeMachines: true,
      state: { read: state === 'loading' ? null : read, readAt: NOW, failure: null, isLoading: state === 'loading', refresh: noop },
      setProviders: (change) => save((current) => {
        const entries = change(current.providers.map(({ entry }) => entry));
        return { ...current, providers: entries.map((entry) => ({ ...current.providers.find((row) => row.entry.id === entry.id)!, entry })) };
      }),
      connect: () => save((current) => current),
      replaceKey: ({ providerId, review }) => save((current) => ({ ...current, providers: current.providers.map((row) =>
        row.entry.id === providerId ? { ...row, entry: { ...row.entry, ...review?.terms } } : row) })),
      ...(isPrivate ? { previewRemoval: async () => ({ kind: 'succeeded' as const, value: { kind: 'withdrawal' as const } }) } : {}),
      // A provider the private service keeps stays on the page until its computers are gone.
      remove: (providerId) => save((current) => ({ ...current, providers: current.providers.flatMap((row) => row.entry.id !== providerId ? [row]
        : row.entry.broker ? [{ ...row, entry: { ...row.entry, state: 'draining' as const, broker: { ...row.entry.broker, withdrawn: true as const } } }] : []) })),
      listMachines: async () => ({ kind: 'succeeded', value: { items: MACHINES, nextCursor: null } }),
      stopMachine: inert, deleteLeftover: inert,
      machinesReadFailure: { label: () => '', render: () => null },
      showKeySheet: (target) => showComputeKeySheet((sheet) => <ComputeKeySheet {...sheet} owner={owner} target={target} />),
      listPath: '/settings/home/specimen', providerPath: () => '/settings/home/specimen',
      words: () => ({ which: t('homeGovernance.compute.which'), whichBody: t('homeGovernance.compute.whichChosen'),
        hourPriceBody: '', machinesEmptyTitle: t('homeGovernance.compute.runningEmptyTitle'), machinesEmptyBody: t('homeGovernance.compute.runningEmptyBody') }),
    };
    return owner;
  }, [isPrivate, read, save, state, testID]);
  return { owner, save };
}

const spendLimits = (limits: ComputeRead['payerSpendLimits'], change: Readonly<Record<string, number | null | undefined>>) =>
  Object.fromEntries(Object.entries({ ...limits, ...change }).filter(([, usd]) => usd !== null));

function useHomeOwner(state: string): HomeComputeOwner {
  const { owner, save } = useOwner(state, 'home-compute', state === 'nobody' ? NOBODY_HOME : HOME, UNLIMITED_HOME);
  return React.useMemo(() => ({ ...owner,
    words: () => ({ ...owner.words(), whichBody: describeHomeComputeWho(owner.state.read) }),
    setAccess: (change: (access: HomeComputeAccessV1) => HomeComputeAccessV1) => save((read) => ({ ...read, access: change(read.access) })),
    setDailySpend: (dailySpendUsd: number | null) => save((read) => ({ ...read, payerSpendLimits: spendLimits(read.payerSpendLimits, { dailySpendUsd }) })),
    setMonthlySpend: (monthlySpendUsd: number | null) => save((read) => ({ ...read, payerSpendLimits: spendLimits(read.payerSpendLimits, { monthlySpendUsd }) })),
  }), [owner, save]);
}

function useTeamOwner(state: string): TeamComputeOwner {
  const { owner, save } = useOwner(state, 'team-compute', TEAM, UNLIMITED_TEAM);
  return React.useMemo<TeamComputeOwner>(() => ({ ...owner,
    setMemberLimit: (standardHoursPerMemberPerMonth) => save((read) => ({ ...read, memberLimit: { ...read.memberLimit, standardHoursPerMemberPerMonth } })),
    setPayerSpendLimits: (change) => save((read) => ({ ...read, payerSpendLimits: spendLimits(read.payerSpendLimits, change) })),
    setMemberOverride: ({ accountId, standardHoursPerMonth }) => save((read) => {
      const { [accountId]: _previous, ...others } = read.memberOverrides ?? {};
      return { ...read, memberOverrides: standardHoursPerMonth === undefined ? others : { ...others, [accountId]: standardHoursPerMonth } };
    }),
  }), [owner, save]);
}

/** Its own owner, as the real list has, so its ticks follow what is chosen. */
function Picker({ state, onClose }: Readonly<{ state: string; onClose: () => void }>) {
  const owner = useHomeOwner(state);
  const [query, setQuery] = React.useState('');
  const { read } = owner.state;
  return read ? <HomeComputeAudiencePicker owner={owner} access={read.access} principals={PRINCIPALS} query={query} onQuery={setQuery}
    search={{ rows: [], searching: false, failure: null, retry: noop }} onClose={onClose} /> : null;
}

function Audience({ owner, access, state }: Readonly<{ owner: HomeComputeOwner; access: HomeComputeAccessV1; state: string }>) {
  return <HomeComputeAudience owner={owner} access={access} principals={PRINCIPALS} onAdd={(event) => {
    const anchor = resolvePressTriggerAnchor(event);
    presentShareSheet({ component: Picker, props: { state }, title: t('homeGovernance.compute.chosenAdd'), testID: 'home-compute-audience-sheet', ...(anchor ? { anchor } : {}) });
  }} />;
}

function KeySheet({ state, ...sheet }: Readonly<{ state: string }> & ComputeKeySheetInjectedProps) {
  const owner = useHomeOwner(state);
  const { read } = owner.state;
  return <ComputeKeySheet {...sheet} owner={owner} target={{ kind: 'connect' }}
    audience={read ? <Audience owner={owner} access={read.access} state={state} /> : undefined} />;
}

function ReplaceKeySheet({ state, ...sheet }: Readonly<{ state: string }> & ComputeKeySheetInjectedProps) {
  return <ComputeKeySheet {...sheet} owner={useHomeOwner(state)} target={{ kind: 'replace', providerId: 'boat' }} />;
}

function HomeScene({ scene, state }: Readonly<{ scene: string; state: string }>) {
  const owner = useHomeOwner(state);
  React.useEffect(() => {
    if (scene === 'key-who') void showComputeKeySheet((sheet) => <KeySheet {...sheet} state={state} />);
    if (scene === 'key-replace') void showComputeKeySheet((sheet) => <ReplaceKeySheet {...sheet} state={state} />);
  }, [scene, state]);
  if (scene === 'provider') return <ComputeProviderPage owner={owner} providerId="boat" banners={null} />;
  return (
    <>
      <PageHeader title={t('homeGovernance.compute.title')} description={t('homeGovernance.compute.description')} />
      <ComputeStateNotices owner={owner}>
        {(read) => scene === 'setup' ? <ComputeSetup owner={owner} read={read} />
          : scene === 'running' ? <ComputeMachines owner={owner} read={read} />
          : scene === 'access' ? <HomeComputeAccessSections owner={owner} access={read.access} choice={<Audience owner={owner} access={read.access} state={state} />} />
            : scene === 'access-plans' ? <ItemGroup title={t('homeGovernance.compute.who')}><HomeComputePlansDecide /><HomeComputePlanHourRows plans={PLANS} /></ItemGroup>
              : (
                <>
                  <ComputeProviders owner={owner} read={read} />
                  <ComputeSpending owner={owner} read={read} limits={read.payerSpendLimits ?? {}} onDaily={owner.setDailySpend} onMonthly={owner.setMonthlySpend} />
                </>
              )}
      </ComputeStateNotices>
    </>
  );
}

function TeamScene({ state }: Readonly<{ state: string }>) {
  const owner = useTeamOwner(state);
  return (
    <>
      <PageHeader title={t('homeGovernance.compute.title')} description={t('teams.compute.description')} />
      <ComputeStateNotices owner={owner}>
        {(read) => (
          <>
            <ComputeProviders owner={owner} read={read} />
            <ComputeSpending owner={owner} read={read} limits={read.payerSpendLimits ?? {}}
              onDaily={(dailySpendUsd) => owner.setPayerSpendLimits!({ dailySpendUsd })} onMonthly={(monthlySpendUsd) => owner.setPayerSpendLimits!({ monthlySpendUsd })} />
            <TeamComputeMemberHoursSection context={TEAM_CONTEXT} owner={owner} read={read} roster={ROSTER} />
          </>
        )}
      </ComputeStateNotices>
    </>
  );
}

export function CloudComputeSpecimen({ scene, state }: Readonly<{ scene: string; state: string }>) {
  if (scene === 'picker') return <MachinePickerStatesSpecimen scene="cloud-team-guest" />;
  return <ItemList key={`${scene}:${state}`}>{scene === 'team' ? <TeamScene state={state} /> : <HomeScene scene={scene} state={state} />}</ItemList>;
}
