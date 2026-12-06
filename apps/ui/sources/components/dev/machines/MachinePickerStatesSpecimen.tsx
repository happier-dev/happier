import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  createMachineFixture,
  createMachineMetadataFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { NewSessionMachineSelectionContent } from '@/components/sessions/new/components/NewSessionMachineSelectionContent';
import type { ManagedMachineSelectionOffer } from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import {
  MachineSizeColumns,
  MachineSizeFact,
} from '@/components/machines/summary/MachineSummaryStrip';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Text } from '@/components/ui/text/Text';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * Dev-only: the composer's machine picker (machine-pick-1204 group A) drawn by the real picker content and list model
 * with fixed machines, presets and actions. Live vitals come only from a reporting machine, so online rows here keep
 * their columns empty; sizes come from what the fixture publishes (none for a Machine outside the store: "—").
 * `?scene=cols|error|offline`.
 */
const SERVER_NAME = 'Personal Home';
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
for (const row of MACHINES)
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
  },
  {
    id: 'python',
    title: 'Python 3.12',
    kind: 'Docker container',
    line: 'On maya-mbp · fresh each Session',
    size: { cpuCores: 2, memoryBytes: 4 * GB },
  },
  {
    id: 'gpu',
    title: 'GPU notebook',
    kind: 'Daytona sandbox',
    line: 'fathom · kept until you delete it',
    size: { cpuCores: 4, memoryBytes: 16 * GB, diskBytes: 50 * GB },
  },
] as const;

export function MachinePickerStatesSpecimen(
  props: Readonly<{ scene: string }>,
) {
  const phone = useDeviceType() === 'phone';
  const account = useActiveServerAccountScope();
  const serverId = account?.serverId ?? '';
  const groups = React.useMemo(
    () =>
      serverId
        ? [
            {
              serverId,
              serverName: SERVER_NAME,
              loading: false,
              signedOut: false,
              machines: MACHINES.map((row) => ({
                ...row,
                serverId,
                serverName: SERVER_NAME,
              })),
            },
          ]
        : [],
    [serverId],
  );
  const recent = React.useMemo(
    () =>
      MACHINES.filter((row) => row.id === 'maya-mbp' || row.id === 'devbox'),
    [],
  );
  const favorites = React.useMemo(
    () => MACHINES.filter((row) => row.id === 'gpu-box'),
    [],
  );
  const managedMachines = React.useMemo(
    (): readonly ManagedMachineSelectionOffer[] =>
      serverId
        ? [
            ...(props.scene === 'error'
              ? []
              : PRESETS.map((preset): ManagedMachineSelectionOffer => ({
                  id: `managed-machine:${serverId}:preset:${preset.id}:1`,
                  homeId: serverId,
                  presetId: preset.id,
                  kind: 'preset',
                  title: preset.title,
                  subtitle: preset.line,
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
  const selected = MACHINES[0]!;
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
            temporaryComputers={
              serverId
                ? [
                    {
                      serverId,
                      artifactTarget: 'darwin-arm64',
                      selected: false,
                      workspace: null,
                      onSelect: noop,
                    },
                  ]
                : []
            }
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
  card: {
    width: 556,
  },
  cardPhone: {
    width: '100%',
  },
}));
