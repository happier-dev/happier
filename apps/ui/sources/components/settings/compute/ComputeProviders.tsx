import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveAnchoredListMoveV1 } from '@happier-dev/protocol/actions/anchoredListOrderV1';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import {
  EntityFlatReorderList,
  EntityFlatReorderRow,
  entityReorderPreview,
  entityReorderRefused,
  type EntityFlatReorderBinding,
} from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ComputeCell } from './ComputeCell';
import type { ComputeOwner } from './computeOwner';
import {
  computeProviderName,
  computeProviderProblem,
  computeSpend,
  computeStateLabel,
  computeTotals,
  formatComputeHours,
  formatComputeUsd,
  type ComputeProviderRow,
  type ComputeRead,
} from './computePresentation';

const SET_ORDER = 'compute.providers.order';
type ReorderExecute = EntityFlatReorderBinding['execute'];

/** What the owner's providers do now and cost this month, then the providers in the order they are tried (lab b3, d1). */
export function ComputeProviders(props: Readonly<{ owner: ComputeOwner; read: ComputeRead; startOrderRecovery?: React.ReactNode }>) {
  const { owner, read } = props;
  const { scope, testID } = owner;
  const surfaceId = `${testID}-providers`;
  const disabled = !owner.canChange;
  const phone = useDeviceType() === 'phone';
  const totals = computeTotals(read);
  const startOrderDescription = t('homeGovernance.compute.startOrderBody');
  const items = React.useMemo(() => read.providers.map(({ entry }) => ({ id: entry.id, title: computeProviderName(read, entry.id) })), [read]);
  const execute = useEventCallback(async (effect: Parameters<ReorderExecute>[0]): Promise<Awaited<ReturnType<ReorderExecute>>> => {
    const order = effect.actionId === SET_ORDER && effect.input && typeof effect.input === 'object' && 'order' in effect.input ? effect.input.order : null;
    if (!Array.isArray(order)) return { status: 'refused', reason: { code: 'reorder_invalid_intent', message: t('entityDragDrop.reasons.gone') } };
    // A provider connected meanwhile keeps its place at the end.
    const result = await owner.setProviders((entries) => [...entries].sort((left, right) => place(order, left.id) - place(order, right.id)));
    if (result.kind === 'failed') {
      return { status: 'refused', reason: { code: result.failure.code ?? 'reorder_unavailable', message: result.failure.body } };
    }
    return result.kind === 'saved' ? { status: 'applied' }
      : { status: 'refused', reason: { code: 'approval_pending', message: t('approvals.waitingForYou') } };
  });
  const binding = React.useMemo<EntityFlatReorderBinding>(() => ({
    scope: disabled ? null : scope,
    kind: 'navigation-item',
    items,
    getItem: (id) => items.some((item) => item.id === id) ? { kind: 'navigation-item', scope, surfaceId: surfaceId, itemId: id } : null,
    getSourceId: (item) => item.kind === 'navigation-item' && item.surfaceId === surfaceId ? item.itemId : null,
    resolve: (sourceId, position) => {
      const ids = items.map((item) => item.id);
      const order = resolveAnchoredListMoveV1(ids, sourceId, position);
      if (!order || order.every((id, index) => id === ids[index])) return entityReorderRefused('same-position');
      return { status: 'allowed', effect: { actionId: SET_ORDER, input: { order: [...order] }, preview: entityReorderPreview(position, items) } };
    },
    execute,
  }), [disabled, execute, items, scope, surfaceId]);
  return (
    <>
      <ItemGroup surface="none">
        <FactStrip
          testID={`${testID}-facts`}
          layout="columns"
          divided
          narrow={phone}
          reserveDetail
          facts={[
            { key: 'running', label: t('homeGovernance.compute.runningNow'), value: String(totals.running),
              ...(totals.stopped > 0 ? { detail: t('homeGovernance.compute.stoppedCount', { count: totals.stopped }) } : {}) },
            { key: 'hours', label: t('homeGovernance.compute.hoursThisMonth'), value: formatComputeHours(totals.hours), detail: t('homeGovernance.compute.hoursDetail', { size: cloudComputerSizeText('standard') }) },
            { key: 'spend', label: t('homeGovernance.compute.spend'),
              value: totals.spend === null ? t('homeGovernance.compute.notTracked') : formatComputeUsd(totals.spend),
              ...(totals.isSpendPartial ? { detail: t('homeGovernance.compute.spendPartly') } : {}) },
          ]}
        />
      </ItemGroup>
      <ItemGroup
        title={t('homeGovernance.compute.startOrder')}
        description={props.startOrderRecovery
          ? <>{startOrderDescription}{'\n'}{props.startOrderRecovery}</>
          : startOrderDescription}
      >
        <EntityFlatReorderList binding={binding} testID={`${testID}-order`} alwaysOrganizing>
          {read.providers.map((row, index) => (
            <ProviderRow
              key={row.entry.id}
              owner={owner}
              row={row}
              name={items[index]!.title}
              phone={phone}
              reorderable={!disabled && read.providers.length > 1}
              showDivider={index < read.providers.length - 1}
            />
          ))}
        </EntityFlatReorderList>
      </ItemGroup>
    </>
  );
}

function place(order: readonly unknown[], id: string): number {
  const index = order.indexOf(id);
  return index < 0 ? order.length : index;
}

function ProviderRow(props: Readonly<{
  owner: ComputeOwner;
  row: ComputeProviderRow;
  name: string;
  phone: boolean;
  reorderable: boolean;
  showDivider: boolean;
}>) {
  const { row, phone, owner: { testID, providerPath } } = props;
  const { entry } = row;
  const router = useRouter();
  const problem = computeProviderProblem(row);
  const state = computeStateLabel(entry.state);
  const running = t('homeGovernance.compute.runningCount', { count: row.running });
  const atOnce = entry.machinesAtOnce === undefined ? null : t('homeGovernance.compute.ofAtOnce', { count: entry.machinesAtOnce });
  const spend = computeSpend(row);
  const spent = spend === null ? '' : formatComputeUsd(spend);
  const price = entry.standardHourUsd === undefined ? t('homeGovernance.compute.noPrice')
    : t('homeGovernance.compute.anHour', { amount: formatComputeUsd(entry.standardHourUsd) });
  const ofMonth = spend === null ? null : entry.monthlySpendUsd === undefined ? t('homeGovernance.compute.thisMonth')
    : t('homeGovernance.compute.ofAmount', { amount: formatComputeUsd(entry.monthlySpendUsd) });
  const facts = [state, price, ...(phone ? [running, [spent, ofMonth].filter(Boolean).join(' ')] : [])].filter(Boolean).join(' · ');
  return (
    <EntityFlatReorderRow id={entry.id}>
      {({ renderHandle }) => (
        <View style={styles.row}>
          {props.reorderable ? <View style={styles.grip}>{renderHandle(`${testID}-provider:${entry.id}.grip`)}</View> : null}
          <View style={styles.item}>
            {/* The group sees the whole order as its one, last row. */}
            <ItemGroupRowPositionBoundary>
              <Item
                testID={`${testID}-provider:${entry.id}`}
                title={props.name}
                leftElement={<ConnectedServiceMark legacyServiceId={null} service={row.service ?? entry.provider} size="row" />}
                subtitle={problem ? `${problem}\n${facts}` : facts}
                subtitleLines={problem ? (phone ? 4 : 3) : 2}
                {...(problem ? { subtitleLeading: <View style={collectionListStyles.troubleDot} /> } : {})}
                rightElement={phone ? undefined : (
                  <View style={styles.cells}>
                    <ComputeCell width={88} value={running} detail={atOnce} />
                    <ComputeCell width={144} value={spent} detail={ofMonth} />
                  </View>
                )}
                rightElementPassive
                keepChevronWithRightElement
                showDivider={props.showDivider}
                onPress={() => router.push(providerPath(entry.id) as Href)}
              />
            </ItemGroupRowPositionBoundary>
          </View>
        </View>
      )}
    </EntityFlatReorderRow>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: 'row', alignItems: 'center' },
  grip: { paddingLeft: theme.space.s8 },
  item: { flex: 1, minWidth: 0 },
  cells: { flexDirection: 'row', gap: theme.space.s24 },
}));
