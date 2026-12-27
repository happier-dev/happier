import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveAnchoredListMoveV1 } from '@happier-dev/protocol/actions/anchoredListOrderV1';
import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { HomeAdministrationSection } from '@/components/settings/home/governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeAdministrationComputeProviderPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import {
  EntityFlatReorderList,
  EntityFlatReorderRow,
  entityReorderPreview,
  entityReorderRefused,
  type EntityFlatReorderBinding,
} from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { setHomeComputeProviders } from '@/sync/ops/home/homeComputeOperations';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { HomeComputeAccessTab } from './HomeComputeAccessTab';
import { HomeComputeLimitRow } from './HomeComputeLimitRow';
import { HomeComputeStateNotices } from './HomeComputeStateNotices';
import { showHomeComputeKeySheet } from './HomeComputeKeySheet';
import {
  formatHomeComputeHours,
  formatHomeComputeUsd,
  homeComputeProviderName,
  homeComputeProviderProblem,
  homeComputeSpend,
  homeComputeStateLabel,
  homeComputeTotals,
  type HomeComputeProviderRow,
} from './homeComputePresentation';
import { HomeComputeRunningTab } from './HomeComputeRunningTab';
import { useHomeCompute, useHomeComputeWrite, type HomeCompute, type HomeComputeWrite } from './useHomeCompute';

const ORDER_SURFACE = 'home-compute-providers';
const SET_ACTION = 'home.compute.providers.set';
type Tab = 'providers' | 'running' | 'access';

/**
 * Cloud computers (lab cloud-machines-r2 a1, b1, b3): the providers this Home makes computers with, in the order it
 * tries them, the computers that are on, and who may start one. Owners only; nobody else's page asks for any of it.
 */
export const HomeAdministrationComputeScreen = React.memo(function HomeAdministrationComputeScreen(props: Readonly<{ serverId: string }>) {
  const compute = useHomeCompute(props.serverId);
  const read = compute.snapshot?.data ?? null;
  return (
    <HomeAdministrationSection
      serverId={props.serverId}
      title={t('homeGovernance.compute.title')}
      description={t(read?.plansDecide ? 'homeGovernance.compute.descriptionPlans' : 'homeGovernance.compute.description')}
      pageActions={(context) => read && read.providers.length > 0 && !read.isDeploymentLocked ? {
        primaryAction: {
          testID: 'home-compute-add',
          icon: 'plus',
          title: t('homeGovernance.compute.addProvider'),
          disabled: !canChange(context, compute),
          onPress: () => showHomeComputeKeySheet({ kind: 'connect', context }),
        },
      } : {}}
    >
      {(context) => <HomeComputeStateNotices context={context} compute={compute}>
        {(current) => <ComputeTabs context={context} compute={compute} read={current} />}
      </HomeComputeStateNotices>}
    </HomeAdministrationSection>
  );
});

export function canChange(context: HomeAdministrationContext, compute: HomeCompute): boolean {
  return context.mutationsAvailable && compute.snapshot?.data?.isDeploymentLocked === false && compute.snapshot.failure === null;
}

type BodyProps = Readonly<{ context: HomeAdministrationContext; compute: HomeCompute; read: HomeComputeReadV1 }>;

function ComputeTabs(props: BodyProps) {
  const { context, compute, read } = props;
  const [tab, setTab] = React.useState<Tab>('providers');
  const write = useHomeComputeWrite(compute, context);
  const changeable = canChange(context, compute);
  if (read.providers.length === 0) {
    return (
      <ItemGroup>
        <SurfaceStateCard
          testID="home-compute-empty"
          kind="empty"
          size="details"
          iconName="desktop"
          title={t('homeGovernance.compute.emptyTitle')}
          reason={t('homeGovernance.compute.emptyBody', { providers: read.choices.map(({ name }) => name).join(', ') })}
          note={t('homeGovernance.compute.emptyNote')}
          action={read.isDeploymentLocked ? undefined : {
            testID: 'home-compute-empty-add',
            label: t('homeGovernance.compute.addProvider'),
            disabled: !changeable,
            onPress: () => showHomeComputeKeySheet({ kind: 'connect', context }),
          }}
        />
      </ItemGroup>
    );
  }
  const { running } = homeComputeTotals(read);
  return (
    <>
      <ItemGroup surface="none">
        <SegmentedTabBar
          testIDPrefix="home-compute-tab"
          segmentSizing="content"
          overflow="scroll"
          tabs={[
            { id: 'providers', label: t('homeGovernance.compute.providers') },
            { id: 'running', label: t('homeGovernance.compute.running'), ...(running > 0 ? { count: String(running) } : {}) },
            { id: 'access', label: t('homeGovernance.compute.access') },
          ]}
          activeTabId={tab}
          onSelectTab={setTab}
        />
      </ItemGroup>
      {tab === 'running' ? <HomeComputeRunningTab context={context} read={read} onStopped={compute.refresh} />
        : tab === 'access' ? <HomeComputeAccessTab context={context} read={read} write={write} disabled={!changeable} />
          : <ProvidersTab context={context} read={read} write={write} disabled={!changeable} />}
    </>
  );
}

type ReorderExecute = EntityFlatReorderBinding['execute'];

function ProvidersTab(props: Readonly<{ context: HomeAdministrationContext; read: HomeComputeReadV1; write: HomeComputeWrite; disabled: boolean }>) {
  const { context: { scope }, read, write, disabled } = props;
  const phone = useDeviceType() === 'phone';
  const totals = homeComputeTotals(read);
  const items = React.useMemo(() => read.providers.map(({ entry }) => ({ id: entry.id, title: homeComputeProviderName(read, entry.id) })), [read]);
  const execute = useEventCallback(async (effect: Parameters<ReorderExecute>[0]): Promise<Awaited<ReturnType<ReorderExecute>>> => {
    const order = effect.actionId === SET_ACTION && effect.input && typeof effect.input === 'object' && 'order' in effect.input ? effect.input.order : null;
    if (!Array.isArray(order)) return { status: 'refused', reason: { code: 'reorder_invalid_intent', message: t('entityDragDrop.reasons.gone') } };
    const result = await write(({ revision, providers }) => setHomeComputeProviders({ scope, expectedRevision: revision,
      // A provider connected meanwhile keeps its place at the end.
      providers: providers.map(({ entry }) => entry).sort((left, right) => place(order, left.id) - place(order, right.id)) }));
    if (result.kind === 'failed') {
      return { status: 'refused', reason: { code: result.failure.code ?? 'reorder_unavailable', message: homeGovernanceFailureNotice(result.failure).body } };
    }
    return result.kind === 'saved' ? { status: 'applied' }
      : { status: 'refused', reason: { code: 'approval_pending', message: t('approvals.waitingForYou') } };
  });
  const binding = React.useMemo<EntityFlatReorderBinding>(() => ({
    scope: disabled ? null : scope,
    kind: 'navigation-item',
    items,
    getItem: (id) => items.some((item) => item.id === id) ? { kind: 'navigation-item', scope, surfaceId: ORDER_SURFACE, itemId: id } : null,
    getSourceId: (item) => item.kind === 'navigation-item' && item.surfaceId === ORDER_SURFACE ? item.itemId : null,
    resolve: (sourceId, position) => {
      const ids = items.map((item) => item.id);
      const order = resolveAnchoredListMoveV1(ids, sourceId, position);
      if (!order || order.every((id, index) => id === ids[index])) return entityReorderRefused('same-position');
      return { status: 'allowed', effect: { actionId: SET_ACTION, input: { order: [...order] }, preview: entityReorderPreview(position, items) } };
    },
    execute,
  }), [disabled, execute, items, scope]);
  return (
    <>
      <ItemGroup surface="none">
        <FactStrip
          testID="home-compute-facts"
          layout="columns"
          divided
          narrow={phone}
          reserveDetail
          facts={[
            { key: 'running', label: t('homeGovernance.compute.runningNow'), value: String(totals.running),
              ...(totals.stopped > 0 ? { detail: t('homeGovernance.compute.stoppedCount', { count: totals.stopped }) } : {}) },
            { key: 'hours', label: t('homeGovernance.compute.hoursThisMonth'), value: formatHomeComputeHours(totals.hours), detail: t('homeGovernance.compute.hoursDetail') },
            { key: 'spend', label: t('homeGovernance.compute.spend'),
              value: totals.spend === null ? t('homeGovernance.compute.notTracked') : formatHomeComputeUsd(totals.spend),
              ...(totals.isSpendPartial ? { detail: t('homeGovernance.compute.spendPartly') } : {}) },
          ]}
        />
      </ItemGroup>
      <ItemGroup title={t('homeGovernance.compute.startOrder')} description={t('homeGovernance.compute.startOrderBody')}>
        <EntityFlatReorderList binding={binding} testID="home-compute-order" alwaysOrganizing>
          {read.providers.map((row, index) => (
            <ProviderRow
              key={row.entry.id}
              serverId={scope.serverId}
              row={row}
              name={items[index]!.title}
              phone={phone}
              reorderable={!disabled && read.providers.length > 1}
              showDivider={index < read.providers.length - 1}
            />
          ))}
        </EntityFlatReorderList>
      </ItemGroup>
      <ItemGroup>
        <HomeComputeLimitRow
          testID="home-compute-daily-spend"
          kind="usd"
          title={t('homeGovernance.compute.dailySpendLimit')}
          hint={t('homeGovernance.compute.dailySpendLimitBody')}
          value={read.dailySpendUsd}
          disabled={disabled}
          onCommit={async (dailySpendUsd) => {
            const result = await write(({ revision }) => setHomeComputeProviders({ scope, expectedRevision: revision, dailySpendUsd }));
            return result.kind === 'failed' ? homeGovernanceFailureNotice(result.failure).body : null;
          }}
        />
      </ItemGroup>
    </>
  );
}

function place(order: readonly unknown[], id: string): number {
  const index = order.indexOf(id);
  return index < 0 ? order.length : index;
}

const ProviderRow = React.memo(function ProviderRow(props: Readonly<{
  serverId: string;
  row: HomeComputeProviderRow;
  name: string;
  phone: boolean;
  reorderable: boolean;
  showDivider: boolean;
}>) {
  const { row, phone } = props;
  const { entry } = row;
  const router = useRouter();
  const problem = homeComputeProviderProblem(row);
  const state = homeComputeStateLabel(entry.state);
  const running = t('homeGovernance.compute.runningCount', { count: row.running });
  const atOnce = entry.machinesAtOnce === undefined ? null : t('homeGovernance.compute.ofAtOnce', { count: entry.machinesAtOnce });
  const spend = homeComputeSpend(row);
  const spent = spend === null ? '' : formatHomeComputeUsd(spend);
  const price = entry.standardHourUsd === undefined ? t('homeGovernance.compute.noPrice')
    : t('homeGovernance.compute.anHour', { amount: formatHomeComputeUsd(entry.standardHourUsd) });
  const ofMonth = spend === null ? null : entry.monthlySpendUsd === undefined ? t('homeGovernance.compute.thisMonth')
    : t('homeGovernance.compute.ofAmount', { amount: formatHomeComputeUsd(entry.monthlySpendUsd) });
  const facts = [state, price, ...(phone ? [running, [spent, ofMonth].filter(Boolean).join(' ')] : [])].filter(Boolean).join(' · ');
  return (
    <EntityFlatReorderRow id={entry.id}>
      {({ renderHandle }) => (
        <View style={styles.row}>
          {props.reorderable ? <View style={styles.grip}>{renderHandle(`home-compute-provider:${entry.id}.grip`)}</View> : null}
          <View style={styles.item}>
            {/* The group sees the whole order as its one, last row. */}
            <ItemGroupRowPositionBoundary>
              <Item
                testID={`home-compute-provider:${entry.id}`}
                title={props.name}
                leftElement={<ConnectedServiceMark legacyServiceId={null} service={row.service ?? entry.provider} size="row" />}
                subtitle={problem ? `${problem}\n${facts}` : facts}
                subtitleLines={problem ? 3 : 2}
                {...(problem ? { subtitleLeading: <View style={collectionListStyles.troubleDot} /> } : {})}
                rightElement={phone ? undefined : (
                  <View style={styles.cells}>
                    <Cell width={88} value={running} detail={atOnce} />
                    <Cell width={144} value={spent} detail={ofMonth} />
                  </View>
                )}
                keepChevronWithRightElement
                showDivider={props.showDivider}
                onPress={() => router.push(homeAdministrationComputeProviderPath(props.serverId, entry.id))}
              />
            </ItemGroupRowPositionBoundary>
          </View>
        </View>
      )}
    </EntityFlatReorderRow>
  );
});

function Cell(props: Readonly<{ width: number; value: string; detail: string | null }>) {
  return (
    <View style={[styles.cell, { minWidth: props.width }]}>
      <Text variant="body" style={styles.value} numberOfLines={1}>{props.value}</Text>
      {props.detail ? <Text variant="meta" style={styles.quiet} numberOfLines={1}>{props.detail}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: 'row', alignItems: 'center' },
  grip: { paddingLeft: theme.space.s8 },
  item: { flex: 1, minWidth: 0 },
  cells: { flexDirection: 'row', gap: theme.space.s24 },
  cell: { alignItems: 'flex-end' },
  value: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
