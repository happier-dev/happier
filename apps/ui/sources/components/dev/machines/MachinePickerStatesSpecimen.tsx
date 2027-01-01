import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  createMachineFixture,
  createMachineMetadataFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storageStore';
import { NewSessionMachineSelectionContent } from '@/components/sessions/new/components/NewSessionMachineSelectionContent';
import type { ManagedMachineSelectionOffer } from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import {
  MachineSizeColumns,
  MachineSizeFact,
} from '@/components/machines/summary/MachineSummaryStrip';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Text } from '@/components/ui/text/Text';
import { WorkflowProjectTargetControl } from '@/components/workflows/editor/WorkflowProjectTargetControl';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { useDeviceType } from '@/utils/platform/responsive';
import { SELECTION_LIST_LARGE_POPOVER_SIZE } from '@/components/ui/selectionList/_constants';
import { buildTemporaryComputerSelectionRows } from '@/components/sessions/new/components/machineSelection/buildTemporaryComputerSelectionRows';
import type { TemporaryComputerAvailability } from '@/components/sessions/new/hooks/useTemporaryComputerAvailability';
import type { TemporaryComputerSelection } from '@/components/sessions/new/components/machineSelection/useMachineSelectionListModel';
import { describeTemporaryComputerUnavailability } from '@/components/sessions/new/hooks/temporaryComputerCopy';
import { buildCloudComputerOffers, buildCloudComputerReadRow } from '@/components/sessions/new/components/machineSelection/cloudComputerOffers';
import { MACHINE_PICKER_METRICS } from '@/components/sessions/new/components/machineSelection/MachineSelectionRowColumns';
import { cloudComputerSizeFacts } from '@/components/settings/machines/managed/cloudComputerPresentation';
import { CloudComputerMark, MANAGED_PROVISIONER_MARK_SIZE } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';

/**
 * Dev-only: the composer's machine picker (machine-pick-1204 group A) drawn by the real picker content and list model
 * with fixed machines, presets and actions. Live vitals come only from a reporting machine, so online rows here keep
 * their columns empty; sizes come from what the fixture publishes (none for a Machine outside the store: "—").
 * `?scene=cols|error|offline|homes` (`homes`: the same machines split across two Homes, the several-Home path).
 * `retry-wait` / `retry-ready`: the Temporary computer row under a publication rate limit whose reset is still ahead
 * (no Retry) or has passed (Retry again), drawn by the real row and copy owners.
 * `cloud-1|cloud-2|cloud-4|cloud-none|cloud-encrypted|cloud-first`: the cloud computers the Home provides, from the real
 * offer builder: one, two or four sources of hours, one of two without hours left, an encrypted Account, and a person
 * who has no computer yet. `cloud-team|cloud-team-own|cloud-all-none|cloud-loading|cloud-failed`: only a Team pays, two Teams
 * pay their own provider (one also has hours), no source has hours left, the first read, and a failed one.
 * `cloud-team-guest`: a Team pays, but this person is its guest. `cloud-team-not-ready|cloud-team-in-use|cloud-team-limit`: the
 * Team's own provider can't start here yet, has all its computers in use, or reached its monthly limit.
 * `cloud-stop`: the person's hours are used up and three computers run, so the Stop entry opens them with their Sessions (five,
 * none, not known); those Sessions belong to a Home of this specimen's own, never to the signed-in one.
 * `schedule`: a schedule's "Triggers run on" chips, whose Machine list names two people's computers, one of them Restricted.
 */
const SERVER_NAME = 'Personal Home';
const SECOND_SERVER_NAME = 'Team Home';
const NOW = Date.now();
const HOUR = 60 * 60 * 1000;
const noop = () => {};

const machine = (
  id: string,
  name: string,
  platform: string,
  state: 'online' | 'asleep' | 'offline',
  extra: Partial<Machine> = {},
): Machine =>
  createMachineFixture({
    id,
    active: state === 'online',
    activeAt:
      state === 'online'
        ? NOW
        : NOW - (state === 'asleep' ? 3 * HOUR : 4 * 24 * HOUR),
    metadata: createMachineMetadataFixture({
      host: name,
      displayName: name,
      platform,
    }),
    ...(state === 'asleep'
      ? {
          managedInputRuntime: {
            nativeReady: false,
            wakeState: 'asleep',
            state: 'asleep',
            newSessionWake: { kind: 'available' },
          },
        }
      : {}),
    ...extra,
  } as Partial<Machine>);

const OWN = [
  machine('maya-mbp', 'maya-mbp', 'darwin', 'online'),
  machine('devbox', 'devbox', 'linux', 'online'),
  machine('gpu-box', 'gpu-box', 'linux', 'asleep'),
  machine('vps-1', 'vps-1', 'linux', 'online'),
  machine('lima', 'Lima · ubuntu-dev', 'linux', 'asleep'),
  machine('docker', 'Docker container · node-api', 'linux', 'asleep'),
  ...Array.from({ length: 24 }, (_, index) =>
    machine(
      `old-${index}`,
      `ci-runner-${String(index + 1).padStart(2, '0')}`,
      'linux',
      'offline',
    ),
  ),
];
const SHARED = [
  machine('build-01', 'build-01', 'linux', 'online', {
    isShared: true,
    access: {
      custodian: { accountId: 'account-mara', displayName: 'Mara' },
      role: 'use',
      resourceMode: 'plain',
      accessState: 'ready',
    },
  } as Partial<Machine>),
];
const MACHINES = [...OWN, ...SHARED];
const adasMachine = (id: string, name: string, accessClass: 'full' | 'restricted') => machine(id, name, 'linux', 'online', {
  isShared: true, accessClass,
  access: { custodian: { accountId: 'account-ada', displayName: 'Ada Lindqvist' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
} as Partial<Machine>);
const SCHEDULE_MACHINES = [
  machine('workstation', 'workstation-berlin', 'linux', 'offline'),
  adasMachine('ada-build', 'build-server-02', 'restricted'),
  adasMachine('ada-workstation', 'workstation-berlin', 'full'),
];
for (const row of [...MACHINES, ...SCHEDULE_MACHINES])
  publishMachineActivity(
    row,
    { active: row.active, activeAt: row.activeAt },
    [],
  );

const GB = 1024 ** 3;
const PRESETS = [
  {
    id: 'node',
    title: 'Node 22',
    kind: 'Vercel sandbox',
    line: 'fathom · removed with its Session',
    size: { cpuCores: 2, memoryBytes: 4 * GB },
    provisionerKind: 'sandbox',
  },
  {
    id: 'python',
    title: 'Python 3.12',
    kind: 'Docker container',
    line: 'On maya-mbp · fresh each Session',
    size: { cpuCores: 2, memoryBytes: 4 * GB },
    provisionerKind: 'sandbox',
  },
  {
    id: 'gpu',
    title: 'GPU notebook',
    kind: 'Daytona sandbox',
    line: 'fathom · kept until you delete it',
    size: { cpuCores: 4, memoryBytes: 16 * GB, diskBytes: 50 * GB },
    provisionerKind: 'sandbox',
  },
] as const;

const own = (hours: number) => ({ includedMillicredits: 30_000, availableMillicredits: hours * 1_000 });
const team = (id: string, name: string, hours: number) => ({ team: { id, name }, ...own(hours) });
const CLOUD_SOURCES: Readonly<Record<string, Parameters<typeof buildCloudComputerOffers>[0]['offer']>> = {
  'cloud-1': { sizes: ['small'], encrypted: false, sources: [own(24.5)] },
  'cloud-2': { sizes: ['small'], encrypted: false, sources: [own(24.5), team('fathom', 'Fathom', 30)] },
  'cloud-4': { sizes: ['small'], encrypted: false, sources: [own(24.5), team('fathom', 'Fathom', 30), team('northwind', 'Northwind Trading Company', 3.2), team('studio', 'Studio', 12)] },
  'cloud-none': { sizes: ['small'], encrypted: false, sources: [own(0), team('fathom', 'Fathom', 30)] },
  'cloud-encrypted': { sizes: ['small'], encrypted: true, sources: [own(30)] },
  'cloud-team': { sizes: ['small'], encrypted: false, sources: [team('fathom', 'Fathom', 30)] },
  'cloud-team-own': { sizes: ['small'], encrypted: false, sources: [own(24.5), { ...team('fathom', 'Fathom', 0), directTeamProviderSizes: ['small'] }, { ...team('studio', 'Studio', 12), directTeamProviderSizes: ['standard'] }] },
  'cloud-team-guest': { sizes: ['small'], encrypted: false, sources: [own(24.5)], teamFundingRefusals: [{ team: { id: 'fathom', name: 'Fathom' }, code: 'team_seat_required' }] },
  'cloud-team-not-ready': { sizes: [], encrypted: false, encryptedStartReady: false, sources: [{ ...team('fathom', 'Fathom', 0), directTeamProviderSizes: ['small'] }] },
  'cloud-team-in-use': { sizes: ['small'], encrypted: false, sources: [own(24.5)], teamFundingRefusals: [{ team: { id: 'fathom', name: 'Fathom' }, code: 'concurrent_computer_limit_reached' }] },
  'cloud-team-limit': { sizes: ['small'], encrypted: false, sources: [own(24.5)], teamFundingRefusals: [{ team: { id: 'fathom', name: 'Fathom' }, code: 'spend_limit_reached' }] },
  'cloud-all-none': { sizes: ['small'], encrypted: false, sources: [own(0), team('fathom', 'Fathom', 0)] },
  'cloud-stop': { sizes: ['small'], encrypted: false, sources: [own(0), team('fathom', 'Fathom', 30)] },
  'cloud-first': { sizes: ['small'], encrypted: false, sources: [own(30)] },
};

const STOP_HOME = 'machine-picker-specimen-home';
const STOP_RUNNING = [
  { managedId: 'billing', enrolledMachineId: 'specimen-billing' },
  { managedId: 'docs', enrolledMachineId: 'specimen-docs' },
  { managedId: 'joining' },
];
const STOP_NAMES = { 'specimen-billing': 'billing-api', 'specimen-docs': 'docs-site-preview-for-the-spring-release-candidate' };
const STOP_SESSIONS = [
  'Export invoices as CSV', 'Retry failed refund webhooks and tell the customer when the second attempt also fails',
  'Tax rates for Norway', 'Reminder emails', 'Tidy the ledger tests',
];
function publishStopSessions() {
  storage.getState().applyServerScopedSessionListRows(STOP_HOME, STOP_SESSIONS.map((name, index) =>
    buildSessionListRenderableFromSession(createSessionFixture({
      id: `machine-picker-specimen-${index}`, serverId: STOP_HOME, active: true, updatedAt: NOW - index,
      metadata: { ...createSessionFixture().metadata!, machineId: 'specimen-billing', name, summary: { text: name, updatedAt: 1 } },
    }))), { source: 'ordinary', mode: 'append' });
}

/** The place of a schedule as its window shows it (`TriggerRunsOnRow`, `value`), on this specimen's machines. */
function ScheduleRunsOnSpecimen() {
  return (
    <View style={styles.schedule} testID="machine-picker-specimen">
      <WorkflowProjectTargetControl purpose="trigger" presentation="value" testIDPrefix="machine-picker-specimen"
        target={{ machineId: 'ada-workstation', directory: '/home/ada/projects/storefront' }}
        machineName="workstation-berlin" machines={SCHEDULE_MACHINES} onChange={noop} />
    </View>
  );
}

export function MachinePickerStatesSpecimen(
  props: Readonly<{ scene: string }>,
) {
  const phone = useDeviceType() === 'phone';
  React.useEffect(() => { if (props.scene === 'cloud-stop') publishStopSessions(); }, [props.scene]);
  const account = useActiveServerAccountScope();
  // Signed out, the rows stand for a Home of this specimen's own.
  const serverId = account?.serverId ?? STOP_HOME;
  const groups = React.useMemo(() => {
    if (!serverId) return [];
    const group = (id: string, name: string, rows: readonly Machine[]) => ({
      serverId: id,
      serverName: name,
      loading: false,
      signedOut: false,
      machines: rows.map((row) => ({ ...row, serverId: id, serverName: name })),
    });
    // The second Home is the same one under another id: its rows read the same store facts.
    return props.scene === 'homes'
      ? [
          group(serverId, SERVER_NAME, OWN.slice(0, 6)),
          group(`${serverId}#team`, SECOND_SERVER_NAME, [...OWN.slice(6, 9), ...SHARED]),
        ]
      : [group(serverId, SERVER_NAME, props.scene === 'cloud-first' ? [] : MACHINES)];
  }, [props.scene, serverId]);
  const recent = React.useMemo(
    () => props.scene === 'cloud-first' ? [] :
      MACHINES.filter((row) => row.id === 'maya-mbp' || row.id === 'devbox'),
    [props.scene],
  );
  const favorites = React.useMemo(
    () => props.scene === 'cloud-first' ? [] : MACHINES.filter((row) => row.id === 'gpu-box'),
    [props.scene],
  );
  const managedMachines = React.useMemo(
    (): readonly ManagedMachineSelectionOffer[] =>
      serverId
        ? [
            ...(props.scene === 'cloud-loading' || props.scene === 'cloud-failed'
              ? [buildCloudComputerReadRow(serverId, props.scene === 'cloud-loading' ? 'pending' : 'failed', noop)] : []),
            ...buildCloudComputerOffers({
              compact: phone, homeId: props.scene === 'cloud-stop' ? STOP_HOME : serverId, homeName: SERVER_NAME, accountId: 'account', presets: [], nowMs: NOW,
              offer: CLOUD_SOURCES[props.scene] ?? null, projectTeamId: props.scene === 'cloud-4' ? 'northwind' : null,
              running: props.scene === 'cloud-1' || props.scene === 'cloud-none' ? [{ managedId: 'running' }]
                : props.scene === 'cloud-stop' ? STOP_RUNNING : [],
              runningNames: STOP_NAMES, onOpenRunning: noop,
              partsFor: (size) => ({
                mark: <CloudComputerMark size={MANAGED_PROVISIONER_MARK_SIZE.rail} />,
                columns: phone ? <MachineSizeFact size={cloudComputerSizeFacts(size)} />
                  : <MachineSizeColumns size={cloudComputerSizeFacts(size)} metrics={MACHINE_PICKER_METRICS} />,
              }),
              onChoose: noop,
            }),
            ...(props.scene === 'error' || props.scene === 'cloud-first'
              ? []
              : PRESETS.map((preset): ManagedMachineSelectionOffer => ({
                  id: `managed-machine:${serverId}:preset:${preset.id}:1`,
                  homeId: serverId,
                  presetId: preset.id,
                  kind: 'preset',
                  title: preset.title,
                  subtitle: preset.line,
                  provisionerKind: preset.provisionerKind,
                  onSelect: noop,
                  kindTag: (
                    <Text variant="meta" numberOfLines={1}>
                      {preset.kind}
                    </Text>
                  ),
                  columnsLine: (
                    <Text variant="meta" numberOfLines={1}>
                      {preset.line}
                    </Text>
                  ),
                  columns: phone ? (
                    <MachineSizeFact size={preset.size} />
                  ) : (
                    <MachineSizeColumns
                      size={preset.size}
                      metrics={['cpu', 'memory', 'disk']}
                    />
                  ),
                }))),
            {
              id: `managed-machine:${serverId}:one-off`,
              homeId: serverId,
              kind: 'one-off',
              title: 'One-off machine…',
              subtitle: 'A sandbox or server just for this Session',
              onSelect: noop,
            },
          ]
        : [],
    [phone, props.scene, serverId],
  );
  const failure = React.useMemo(
    () => (props.scene === 'error' ? { onRetry: noop } : null),
    [props.scene],
  );
  const temporaryComputers = React.useMemo((): readonly TemporaryComputerSelection[] => {
    if (!serverId) return [];
    const resetAtMs = props.scene === 'retry-wait' ? Date.now() + 20 * 60_000
      : props.scene === 'retry-ready' ? Date.now() - 60_000 : null;
    if (resetAtMs === null) {
      return [{ serverId, artifactTarget: 'darwin-arm64', selected: false, workspace: null, onSelect: noop }];
    }
    const availability: TemporaryComputerAvailability = {
      status: 'unavailable', reason: 'request_failed', retry: noop,
      publicationFailure: { reason: 'rate_limited', resetAtMs },
    };
    return buildTemporaryComputerSelectionRows({
      serverId, availability, launchBlockText: null,
      selectedTarget: { kind: 'temporary_computer', serverId, artifactTarget: 'darwin-arm64', workspace: { kind: 'choose_on_endpoint' } },
      unavailableText: describeTemporaryComputerUnavailability(availability), onSelect: noop,
    });
  }, [props.scene, serverId]);
  const selected = props.scene === 'cloud-first' || props.scene === 'cloud-team-guest' ? null : MACHINES[0]!;
  if (props.scene === 'schedule') return <ScheduleRunsOnSpecimen />;
  return (
    <View style={styles.stage}>
      <View
        style={[styles.card, phone ? styles.cardPhone : null]}
        testID="machine-picker-specimen"
      >
        <FloatingOverlay
          maxHeight={536}
          surfaceChrome="theme"
          scrollEnabled={false}
        >
          <NewSessionMachineSelectionContent
            groups={groups}
            selectedMachine={selected}
            selectedServerId={serverId || null}
            recentMachines={recent}
            favoriteMachines={favorites}
            onSelectMachine={noop}
            onSelectScopedMachine={noop}
            serverId={serverId || null}
            managedMachines={managedMachines}
            managedMachinesFailure={failure}
            onSelectManagedMachine={noop}
            onOpenManagedPresets={noop}
            onConnectMachine={noop}
            temporaryComputers={temporaryComputers}
            onToggleFavorite={noop}
            maxHeight={536}
            testIdPrefix="machine-picker-specimen"
          />
        </FloatingOverlay>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  stage: {
    flex: 1,
    alignItems: 'center',
    padding: theme.space.s16,
    backgroundColor: theme.colors.surface.base,
  },
  schedule: {
    flex: 1,
    padding: theme.space.s16,
    backgroundColor: theme.colors.surface.base,
  },
  // The composer popover's width cap, from its owner.
  card: {
    width: SELECTION_LIST_LARGE_POPOVER_SIZE.maxWidthCap,
  },
  cardPhone: {
    width: '100%',
  },
}));
