import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useDestinationFocusSignal, useDestinationVisibilitySignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { formatMachineDuration } from '@/components/machines/durationWords';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useHomePagedList } from '@/hooks/home/useHomePagedList';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ComputeCell } from './ComputeCell';
import { alertComputeFailure, type ComputeOutcome, type ComputeOwner } from './computeOwner';
import { computeProviderName, formatComputeHours, formatComputeUsd, type ComputeMachine, type ComputeRead } from './computePresentation';

/** The computers on the owner’s providers, with the person, provider, size, paying Team and time on. */
export function ComputeMachines(props: Readonly<{
  owner: ComputeOwner;
  read: ComputeRead;
  /** On a page with more than the list, the section names itself. */
  title?: Readonly<{ title: string; description?: string }>;
}>) {
  const { owner, read, title } = props;
  const { testID, subscribeMachineChanges } = owner;
  const phone = useDeviceType() === 'phone';
  const list = useHomePagedList<ComputeMachine>({
    key: owner.listKey,
    ...(owner.lifetime === undefined ? {} : { lifetime: owner.lifetime }),
    read: owner.listMachines,
  });
  const { refresh } = list;
  const focus = useDestinationFocusSignal();
  const visibility = useDestinationVisibilitySignal();
  React.useEffect(() => {
    let focused = focus.get();
    let visible = visibility.get();
    const onPresentationChange = () => {
      const nextFocused = focus.get();
      const nextVisible = visibility.get();
      const returned = nextVisible && (!visible || (nextFocused && !focused));
      focused = nextFocused;
      visible = nextVisible;
      if (returned) refresh();
    };
    const stopFocus = focus.subscribe(onPresentationChange);
    const stopVisibility = visibility.subscribe(onPresentationChange);
    return () => { stopFocus(); stopVisibility(); };
  }, [focus, refresh, visibility]);
  React.useEffect(() => {
    if (!subscribeMachineChanges) return;
    return subscribeMachineChanges(() => {
      if (visibility.get()) refresh();
    });
  }, [refresh, subscribeMachineChanges, visibility]);
  const [ending, setEnding] = React.useState<ReadonlySet<string>>(() => new Set());
  const end = async (machine: ComputeMachine, send: (managedId: string) => Promise<ComputeOutcome<unknown>>) => {
    setEnding((current) => new Set(current).add(machine.managedId));
    const outcome = await send(machine.managedId);
    setEnding((current) => new Set([...current].filter((id) => id !== machine.managedId)));
    if (outcome.kind === 'waiting') return;
    // Also after a refusal: the computer may have changed in the meantime.
    refresh();
    owner.state.refresh();
    await alertComputeFailure(outcome);
  };
  const stop = useEventCallback(async (machine: ComputeMachine, name: string) => {
    if (await Modal.confirm(t('homeGovernance.compute.stopTitle', { name }), t('homeGovernance.compute.stopBody'),
      { confirmText: t('homeGovernance.compute.stop'), destructive: true })) await end(machine, owner.stopMachine);
  });
  const remove = useEventCallback(async (machine: ComputeMachine, name: string) => {
    if (owner.deleteMachine && await Modal.confirm(t('homeGovernance.compute.deleteTitle', { name }), t('homeGovernance.compute.deleteBody'),
      { cancelText: t('common.keep'), confirmText: t('common.delete'), destructive: true })) await end(machine, owner.deleteMachine);
  });
  const hasCosts = list.rows.some((machine) => machine.estimatedCostUsd !== undefined);
  if (list.rows.length === 0) {
    return (
      <ItemGroup {...title}>
        {list.failure ? (
          owner.machinesReadFailure.render({ testID: `${testID}-running-failed`, failure: list.failure, reload: refresh })
        ) : list.status !== 'ready' ? (
          <ItemLoadStateRows testID={`${testID}-running-loading`} state={{ kind: 'loading' }} rows={3} accessibilityLabel={t('homeGovernance.loading')} />
        ) : (
          <SurfaceStateCard testID={`${testID}-running-empty`} kind="empty" size="details" iconName="desktop"
            title={owner.words().machinesEmptyTitle} reason={owner.words().machinesEmptyBody} />
        )}
      </ItemGroup>
    );
  }
  return (
    <>
      {list.failure ? (
        <ItemGroup surface="none">
          <SurfaceFreshnessLine testID={`${testID}-running-stale`} asOf={list.readAt}
            reason={owner.machinesReadFailure.label(list.failure)} busy={list.status === 'refreshing'}
            action={{ label: t('homeGovernance.retry'), onPress: refresh }} />
        </ItemGroup>
      ) : null}
      <ItemGroup {...title}>
        <CollectionRows>
          {list.rows.map((machine) => (
            <MachineRow key={machine.managedId} machine={machine} provider={computeProviderName(read, machine.providerId)}
              testID={testID} phone={phone} hasCosts={hasCosts}
              viewerAccountId={owner.scope.accountId} readAt={list.readAt ?? Date.now()} isEnding={ending.has(machine.managedId)}
              disabled={!owner.canChangeMachines || list.failure !== null} onStop={stop} {...(owner.deleteMachine ? { onDelete: remove } : {})} />
          ))}
        </CollectionRows>
      </ItemGroup>
      {list.hasMore ? (
        <ItemGroup surface="none">
          <SectionButtonRow>
            <RoundButton testID={`${testID}-running-more`} size="small" display="inverted" title={t('homeGovernance.loadMore')}
              loading={list.status === 'loading_more'} disabled={list.status === 'loading_more' || list.status === 'refreshing'} onPress={list.loadMore} />
          </SectionButtonRow>
        </ItemGroup>
      ) : null}
    </>
  );
}

type RowProps = Readonly<{
  machine: ComputeMachine;
  provider: string;
  testID: string;
  phone: boolean;
  /** Some computer in the list has a price, so every row keeps the column. */
  hasCosts: boolean;
  viewerAccountId: string;
  readAt: number;
  isEnding: boolean;
  disabled: boolean;
  onStop: (machine: ComputeMachine, name: string) => void;
  onDelete?: (machine: ComputeMachine, name: string) => void;
}>;

const MachineRow = React.memo(function MachineRow(props: RowProps) {
  const { machine, phone } = props;
  const { theme } = useUnistyles();
  const person = resolveAccountDisplayName({ profile: machine.profile, accountId: machine.accountId, viewerAccountId: props.viewerAccountId });
  const state = machine.status === 'starting' ? t('homeGovernance.compute.starting')
    : machine.status === 'stopping' ? t('homeGovernance.compute.stopping')
    : machine.status === 'deleting' ? t('homeGovernance.compute.deleting')
    : machine.status === 'stopped' ? t('homeGovernance.compute.stopped')
      : t('homeGovernance.compute.since', { time: formatMachineDuration(props.readAt - machine.since) });
  const hours = machine.standardHoursThisMonth === undefined ? null : t('cloudComputers.hours', { hours: formatComputeHours(machine.standardHoursThisMonth) });
  const cost = machine.estimatedCostUsd === undefined ? null : formatComputeUsd(machine.estimatedCostUsd);
  const what = `${props.provider} · ${cloudComputerSizeText(machine.size)}${machine.teamName ? ` · ${machine.teamName}` : ''}`;
  const used = hours === null ? null : [`${hours} ${t('homeGovernance.compute.inMonth')}`, ...(cost === null ? [] : [`${cost} ${t('homeGovernance.compute.estimated')}`])].join(' · ');
  const action = <MachineAction {...props} name={person.name} />;
  return (
    <Item
      testID={`${props.testID}-machine:${machine.managedId}`}
      mode="info"
      title={person.name}
      leftElement={<Avatar id={machine.accountId} size={PAGE_LIST_METRICS.rowIdentityMarkPx} imageUrl={machine.profile.avatarUrl ?? null} />}
      subtitle={phone && used ? `${what}\n${used}` : what}
      subtitleAccessory={(
        <View style={styles.state}>
          <StatusDot size={6} color={machine.status === 'running' ? theme.colors.status.connected : theme.colors.text.tertiary} />
          <Text variant="meta" style={styles.quiet}>{state}</Text>
        </View>
      )}
      subtitleLines={phone && used ? 3 : 2}
      showChevron={false}
      rightElement={phone || hours === null ? action : (
        <View style={styles.cells}>
          <ComputeCell width={88} value={hours} detail={t('homeGovernance.compute.inMonth')} />
          {props.hasCosts ? <ComputeCell width={88} value={cost ?? '–'} detail={cost === null ? null : t('homeGovernance.compute.estimated')} /> : null}
          <View style={styles.action}>{action}</View>
        </View>
      )}
    />
  );
});

/** Stop alone is a button; with Delete beside it both stand in the row's menu. */
function MachineAction(props: RowProps & Readonly<{ name: string }>) {
  const { machine, name, onStop, onDelete, testID } = props;
  const disabled = props.disabled || props.isEnding;
  const id = `:${machine.managedId}`;
  if (!onDelete) {
    return machine.canStop ? (
      <View>
        <RoundButton testID={`${testID}-stop${id}`} size="small" display="secondary" title={t('homeGovernance.compute.stop')}
          accessibilityLabel={`${t('homeGovernance.compute.stop')}: ${name}`} loading={props.isEnding}
          disabled={disabled} onPress={() => onStop(machine, name)} />
      </View>
    ) : null;
  }
  if (machine.status === 'deleting') return null;
  return (
    <ItemRowActions
      title={name}
      overflowOnly
      overflowTriggerTestID={`${testID}-actions${id}`}
      actions={[
        ...(machine.canStop ? [{ id: 'stop', title: t('homeGovernance.compute.stop'), icon: 'stop' as const, inlineTestID: `${testID}-stop${id}`,
          disabled, onPress: () => onStop(machine, name) }] : []),
        { id: 'delete', title: t('common.delete'), icon: 'trash' as const, inlineTestID: `${testID}-delete${id}`, destructive: true,
          disabled, onPress: () => onDelete(machine, name) },
      ]}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
  state: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  cells: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s24 },
  action: { minWidth: theme.space.s32, alignItems: 'flex-end' },
}));
