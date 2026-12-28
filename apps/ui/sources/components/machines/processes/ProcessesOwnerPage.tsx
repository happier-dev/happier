import * as React from 'react';
import { View, type Pressable } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ProcessRowV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import { useMachinePageState } from '@/components/machines/page/machinePageContext';
import { useMachinePagePresenceOnline } from '@/components/machines/page/machinePagePresence';
import { MachineTabSubHead } from '@/components/machines/page/MachineTabSubHead';
import type {
  MachinePageTabBodyProps,
  MachinePageTabParams,
} from '@/components/machines/page/machinePageTabQuery';
import { readMachinePublishedResources } from '@/components/machines/summary/machineResourceSentences';
import { resolveMachineCpuCapacityCores } from '@/components/machines/vitals/machineVitalsPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useMachineProcesses } from '@/sync/domains/machines/processes/useMachineProcesses';
import { t } from '@/text';

import { OwnerMeters } from './OwnerMeters';
import { ProcessesDetailView } from './ProcessesDetailView';
import { ProcessesFreshnessChip, useProcessesFreshness } from './processesFreshness';
import { ProcessesStateCard } from './ProcessesStateCard';
import {
  formatProcessCpu,
  formatProcessMemory,
  ProcessOwnershipPill,
} from './processesCollectionAnatomy';
import {
  describeProcessIdentity,
  describeProcessTitle,
  ProcessOwnerMark,
  useProcessOwnerStatus,
  useProcessOwnerTitles,
} from './processOwnerIdentity';
import {
  buildMachineProcessesView,
  type ProcessesAppMemberItem,
  type ProcessesOwnerItem,
} from './processesPresentation';
import { useProcessRowActions } from './ProcessRowMenu';
import {
  canResumeOwnSessionTree,
  ProcessesControllerContext,
  useProcessesController,
} from './useProcessesController';

type ProcessesParams = Extract<MachinePageTabParams, { id: 'processes' }>;

/**
 * Phone (lab `rp` Dp): a row pushes its owner — identity, its two meters, its processes, then the actions as
 * a quiet button row with the destructive one last and one sentence of consequence — and a process pushes
 * its detail. An external app (All processes) pushes its own page: its two meters and each of its processes
 * with the same row menu as the tree. The same watch and the same Actions as the tree.
 */
export function ProcessesOwnerPage(
  props: Omit<MachinePageTabBodyProps, 'params'> &
    Readonly<{
      params: ProcessesParams;
      /** Back is about to show the list: the row that stands for this page there. */
      onReturnToList: (key: string) => void;
    }>,
) {
  const { serverId, machineId, machineName, online: pageOnline, setParams, params, onReturnToList } = props;
  // The read and its states follow presence, as the tree's do; stopping waits for the Machine to answer.
  const online = useMachinePagePresenceOnline(pageOnline);
  const { theme } = useUnistyles();
  const { target } = useMachinePageState();
  const daemonState: unknown = target.machine?.daemonState;
  const published = React.useMemo(
    () => readMachinePublishedResources(daemonState),
    [daemonState],
  );
  const processes = useMachineProcesses({
    serverId,
    machineId,
    scope: params.page === 'app' ? 'all' : 'happier',
    view: 'tree',
    online,
    ...(params.page === 'process' && params.process
      ? { detailToken: params.process }
      : {}),
  });
  const answer = processes.answer?.state === 'live' ? processes.answer : null;
  const titles = useProcessOwnerTitles(answer?.owners, serverId);
  const binding = processes.accountBinding;
  const returnFocus = React.useRef<string | null>(null);
  const focusReturningRow = React.useCallback((target: React.ComponentRef<typeof Pressable> | null) => {
    if (!target) return;
    returnFocus.current = null;
    target.focus();
  }, []);
  const back = React.useCallback(() => {
    returnFocus.current = params.page === 'process' && params.owner ? params.process ?? null : null;
    if (params.page === 'owner') onReturnToList(`o:${params.owner}`);
    else if (params.page === 'app') onReturnToList(`a:${params.app}`);
    else if (!params.owner) onReturnToList(`l:${params.process}`);
    setParams(
      params.page === 'process' && params.owner
        ? { id: 'processes', page: 'owner', owner: params.owner }
        : params.page === 'app'
          ? { id: 'processes', scope: 'all', ...(params.sort ? { sort: params.sort } : {}) }
          : { id: 'processes' },
    );
  }, [onReturnToList, params.app, params.owner, params.page, params.process, params.sort, setParams]);
  const controller = useProcessesController({
    serverId,
    machineId,
    machineName,
    answer,
    titles,
    binding,
    // Presence chooses the state card; a failed request blocks the actions, as on the tree.
    unavailableReason: online === null ? t('common.unknown') : !online
      ? t('machineProcesses.states.offlineTitle', { machine: machineName })
      : processes.heldCaptureAtMs !== null || pageOnline === false ? t('machineProcesses.menu.unavailable', { machine: machineName }) : null,
    focusAfter: () => {},
  });
  const view = React.useMemo(
    () =>
      answer
        ? buildMachineProcessesView({
            answer,
            scope: params.page === 'app' ? 'all' : 'happier',
            sort: { key: params.sort ?? 'memory', direction: 'descending' },
            ...(params.page === 'app' ? { hidden: controller.hidden } : {}),
          })
        : null,
    [answer, controller.hidden, params.page, params.sort],
  );

  const freshness = useProcessesFreshness({
    processes, online, serverId, machineId, barAccessoryShown: props.barAccessoryShown === true,
  });
  const notice = props.barAccessoryShown ? null : <ProcessesFreshnessChip freshness={freshness} />;
  const backTo = { label: t('machineProcesses.phone.back'), onPress: back, testID: 'machine-processes-back' };
  const backLink = <MachineTabSubHead title={null} back={backTo} notice={notice} />;
  if (!answer || !view)
    return (
      <View style={styles.page}>
        {backLink}
        <ProcessesStateCard status={processes.status} reason={processes.reason} failure={processes.failure}
          online={online} machineName={machineName} onRetry={processes.retry} />
      </View>
    );

  const memoryTotal = published?.host?.memoryTotalBytes ?? null;
  const cores = published?.host ? resolveMachineCpuCapacityCores(published.host) : null;
  if (params.page === 'process') {
    const process = answer.owners
      .flatMap((owner) => owner.members.map((row) => ({ row, owner })))
      .find((entry) => entry.row.ref === params.process);
    const left = answer.leftBehind.find((row) => row.ref === params.process);
    const row = process?.row ?? left;
    if (!row)
      return (
        <View style={styles.page}>
          {backLink}
          <SurfaceStateCard
            kind="empty"
            title={t('machineProcesses.kill.recheckedGone')}
          />
        </View>
      );
    return (
      <View style={styles.page} testID="machine-processes-process-page">
        <ProcessesDetailView
          row={row}
          owner={process?.owner.owner ?? left?.owner ?? null}
          ownerTitle={process ? (titles.get(process.owner.rowId) ?? null) : null}
          machineName={machineName}
          platform={answer.platform}
          homeDir={target.machine?.metadata?.homeDir}
          samples={answer.history?.[row.ref]}
          ceiling={process?.owner.ceiling}
          onCopyCommand={row.level === 'proven' ? controller.copy : null}
          onOpenSession={controller.openSession}
          onBack={back}
          notice={notice}
        />
      </View>
    );
  }

  if (params.page === 'app') {
    const app = view.items.find((item) => item.kind === 'app' && item.app.appGroup === params.app);
    if (!app || app.kind !== 'app')
      return (
        <View style={styles.page}>
          {backLink}
          <SurfaceStateCard kind="empty" title={t('machineProcesses.kill.recheckedGone')} />
        </View>
      );
    const members = view.items.filter(
      (item): item is ProcessesAppMemberItem => item.kind === 'appMember' && item.parentKey === app.key,
    );
    return (
      <ProcessesControllerContext.Provider value={controller}>
        <View style={styles.page} testID="machine-processes-app-page">
          <MachineTabSubHead title={app.app.appGroup} back={backTo} notice={notice}
            mark={<Icon name="desktop" size={20} color={theme.colors.text.secondary} />} />
          <OwnerMeters memoryBytes={app.memoryBytes} cpuPercent={app.cpuPercent} memoryTotal={memoryTotal} cores={cores} />
          <ItemGroup title={t('machineProcesses.phone.ownerProcesses', { count: members.length })}>
            {members.map((item) => <AppMemberRow key={item.key} item={item} />)}
          </ItemGroup>
        </View>
      </ProcessesControllerContext.Provider>
    );
  }

  const owner = view.items.find(
    (item): item is ProcessesOwnerItem =>
      item.kind === 'owner' && item.owner.rowId === params.owner,
  );
  if (!owner)
    return (
      <View style={styles.page}>
        {backLink}
        <SurfaceStateCard
          kind="empty"
          title={t('machineProcesses.kill.recheckedGone')}
        />
      </View>
    );
  const members = view.items.filter(
    (item) => item.kind === 'process' && item.ownerKey === owner.key,
  );
  // An owner whose only top-level process is its root draws that root as the owner row, so the tree has no
  // row for it; the phone page lists it first so the count above the list is true and the process can open.
  const root = owner.rootRef ? owner.owner.members.find((row) => row.ref === owner.rootRef) : undefined;
  const canStop = controller.canStop(owner);
  const ownerProcesses: readonly Readonly<{ key: string; row: ProcessRowV1; cpuPercent: number | null; memoryBytes: number | null }>[] = [
    ...(root && !members.some((item) => item.kind === 'process' && item.row.ref === root.ref)
      ? [{ key: `p:${root.rowId}`, row: root, cpuPercent: root.cpuPercent ?? null, memoryBytes: root.memoryBytes }]
      : []),
    ...members.flatMap((item) => (item.kind === 'process' ? [item] : [])),
  ];
  return (
    <View style={styles.page} testID="machine-processes-owner-page">
      <OwnerHeader
        back={backTo}
        notice={notice}
        owner={owner}
        title={titles.get(owner.owner.rowId) ?? ''}
        serverId={serverId}
        machineId={machineId}
      />
      <OwnerMeters memoryBytes={owner.memoryBytes} cpuPercent={owner.cpuPercent} memoryTotal={memoryTotal} cores={cores} />
      {owner.owner.ceiling ? <ItemGroup
        title={t('machineProcesses.ceiling.title')}
        description={t('machineProcesses.ceiling.scopeHelp')}
      >
        <Item testID="machine-processes-ceiling-usage" mode="info" title={t('machineProcesses.tiles.memory')}
          detail={formatProcessMemory(owner.memoryBytes, owner.owner.ceiling)} />
        <Item testID="machine-processes-ceiling-throttles" mode="info"
          title={owner.owner.ceiling.throttleCount5m === undefined ? t('machineProcesses.ceiling.throttlesUnknown')
            : t('machineProcesses.ceiling.throttles', { count: owner.owner.ceiling.throttleCount5m })} />
      </ItemGroup> : null}
      <ItemGroup
        title={t('machineProcesses.phone.ownerProcesses', {
          count: owner.processCount,
        })}
      >
        {ownerProcesses.map((item) => (
          <Item
            key={item.key}
            testID={`machine-processes-owner-row-${item.key}`}
            title={describeProcessTitle(item.row)}
            subtitle={
              <View style={styles.inline}>
                <ProcessIdentityText row={item.row} />
                <Text
                  style={styles.quiet}
                >{`${formatProcessCpu(item.cpuPercent)} ${t('machineProcesses.columns.cpu')}`}</Text>
                <ProcessOwnershipPill level={item.row.level} />
              </View>
            }
            detail={formatProcessMemory(item.memoryBytes)}
            pressableRef={returnFocus.current === item.row.ref ? focusReturningRow : undefined}
            onPress={() =>
              setParams({
                id: 'processes',
                page: 'process',
                process: item.row.ref,
                owner: owner.owner.rowId,
              })
            }
          />
        ))}
      </ItemGroup>
      <ItemGroup surface="none" header="none">
        <View style={styles.actions}>
          {owner.owner.owner.kind === 'session' ? (
            <>
              <RoundButton
                size="small"
                display="secondary"
                title={t('machineProcesses.menu.openSession')}
                onPress={() =>
                  owner.owner.owner.kind === 'session' &&
                  controller.openSession(owner.owner.owner.sessionId)
                }
              />
              {canStop ? (
                <RoundButton
                  size="small"
                  display="secondary"
                  title={t('machineProcesses.menu.stopSession')}
                  disabled={controller.unavailableReason !== null}
                  onPress={() => {
                    controller.stop(owner);
                    back();
                  }}
                />
              ) : null}
            </>
          ) : null}
          {owner.owner.owner.kind !== 'happier' && owner.rootRef ? (
            <RoundButton
              size="small"
              display="destructive"
              title={t('machineProcesses.menu.killTree')}
              disabled={controller.unavailableReason !== null}
              onPress={() => controller.killTree(owner)}
            />
          ) : null}
        </View>
        {canResumeOwnSessionTree(owner) ? (
          <Text style={styles.footnote}>{t('machineProcesses.phone.ownerFoot')}</Text>
        ) : null}
      </ItemGroup>
    </View>
  );
}

/** What a row named by its display name also is ("Dev server · node"); nothing for a row its title already says. */
function ProcessIdentityText(props: Readonly<{ row: Parameters<typeof describeProcessIdentity>[0] }>) {
  const identity = describeProcessIdentity(props.row);
  return identity ? <Text numberOfLines={1} style={styles.quiet}>{identity}</Text> : null;
}

/** One process of an external app: its name and figures, with the tree's own row menu (copy its name, Kill). */
function AppMemberRow(props: Readonly<{ item: ProcessesAppMemberItem }>) {
  const { item } = props;
  const menu = useProcessRowActions(item).accessory;
  return (
    <Item
      testID={`machine-processes-app-row-${item.key}`}
      title={item.row.name}
      subtitle={
        <Text style={styles.quiet}>{`${formatProcessCpu(item.cpuPercent)} ${t('machineProcesses.columns.cpu')}`}</Text>
      }
      rightElement={
        <View style={styles.inline}>
          <Text style={styles.quiet}>{formatProcessMemory(item.memoryBytes)}</Text>
          {menu}
        </View>
      }
      rightElementOutsidePressable
      showChevron={false}
    />
  );
}

function OwnerHeader(
  props: Readonly<{
    owner: ProcessesOwnerItem;
    title: string;
    serverId: string;
    machineId: string;
    notice: React.ReactNode;
    back: Readonly<{ label: string; onPress: () => void; testID: string }>;
  }>,
) {
  const status = useProcessOwnerStatus(props.owner.owner.owner, props.serverId);
  return (
    <MachineTabSubHead
      title={props.title}
      back={props.back}
      notice={props.notice}
      mark={
        <ProcessOwnerMark
          owner={props.owner.owner.owner}
          serverId={props.serverId}
          machineId={props.machineId}
          size={20}
        />
      }
    >
      {status ? (
        <Text
          style={[styles.quiet, status.color ? { color: status.color } : null]}
        >
          {status.text}
        </Text>
      ) : null}
    </MachineTabSubHead>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    gap: theme.space.s16,
  },
  inline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  quiet: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s8,
  },
  footnote: {
    marginTop: theme.space.s12,
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
}));
