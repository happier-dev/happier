import * as React from 'react';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { Modal } from '@/modal';
import { t } from '@/text';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import { ComputeLimitRow } from './ComputeLimitRow';
import { alertComputeFailure, computeRefusal, type ComputeOwner } from './computeOwner';
import { ComputeSizesRow } from './ComputeSizesRow';
import {
  COMPUTE_STATES,
  computeHourRate,
  computeProviderName,
  computeProviderSizes,
  computeSpend,
  computeStartRefusal,
  computeStateDescription,
  computeStateLabel,
  computeStoppedCost,
  formatComputeUsd,
  type ComputeProviderRow,
  type ComputeRead,
} from './computePresentation';
import { ComputeStateNotices } from './ComputeStateNotices';

/**
 * One provider (lab cloud-machines-r2 a5): whether it takes new computers, its key, its limits, and removing it.
 * `denied` stands in place of all of it for somebody who may not see it.
 */
export function ComputeProviderPage(props: Readonly<{ owner: ComputeOwner; providerId: string; banners: React.ReactNode; denied?: React.ReactNode; keyNote?: string }>) {
  const { owner, denied } = props;
  const { read } = owner.state;
  const row = denied ? undefined : read?.providers.find(({ entry }) => entry.id === props.providerId);
  return (
    <>
      {read && row ? <ProviderHeader owner={owner} read={read} row={row} /> : <PageHeader title={t('homeGovernance.compute.title')} />}
      {props.banners}
      {denied ?? (
        <ComputeStateNotices owner={owner}>
          {(current) => row ? <ProviderSections owner={owner} read={current} row={row} keyNote={props.keyNote} /> : (
            <ItemGroup>
              <SurfaceStateCard testID={`${owner.testID}-provider-gone`} kind="unavailable" size="line" title={t('homeGovernance.compute.refusedGone')} />
            </ItemGroup>
          )}
        </ComputeStateNotices>
      )}
    </>
  );
}

type LimitKey = 'machinesAtOnce' | 'monthlySpendUsd' | 'standardHourUsd';

function ProviderHeader(props: Readonly<{ owner: ComputeOwner; read: ComputeRead; row: ComputeProviderRow }>) {
  const { row } = props;
  const spend = computeSpend(row);
  return (
    <PageHeader
      testID={`${props.owner.testID}-provider-header`}
      alwaysShowTitle
      title={computeProviderName(props.read, row.entry.id)}
      leading={<ConnectedServiceMark legacyServiceId={null} service={row.service ?? row.entry.provider} size="page" />}
      meta={[
        { key: 'running', text: t('homeGovernance.compute.runningCount', { count: row.running }) },
        ...(row.stopped > 0 ? [{ key: 'stopped', text: t('homeGovernance.compute.stoppedCount', { count: row.stopped }) }] : []),
        ...(spend === null ? [] : [{ key: 'spend', text: `${formatComputeUsd(spend)} ${t('homeGovernance.compute.thisMonth')}` }]),
      ]}
    />
  );
}

function ProviderSections(props: Readonly<{ owner: ComputeOwner; read: ComputeRead; row: ComputeProviderRow; keyNote?: string }>) {
  const { owner, read, row } = props;
  const { testID } = owner;
  const { entry } = row;
  const router = useRouter();
  const disabled = !owner.canChange;
  const name = computeProviderName(read, entry.id);
  const [choosing, setChoosing] = React.useState<HomeComputeProviderV1['state'] | null>(null);
  const [isRemoving, setIsRemoving] = React.useState(false);
  const save = (change: (entry: HomeComputeProviderV1) => HomeComputeProviderV1) =>
    owner.setProviders((entries) => entries.map((item) => item.id === entry.id ? change(item) : item));
  const saveLimit = async (key: LimitKey, value: number | null) => {
    if (key === 'standardHourUsd' && value === null && entry.monthlySpendUsd !== undefined) return t('homeGovernance.compute.spendLimitFirst');
    return computeRefusal(await save(({ [key]: _previous, ...item }) => ({ ...item, ...(value === null ? {} : { [key]: value }) }) as HomeComputeProviderV1));
  };
  const sizes = computeProviderSizes(read, row);
  const machines = row.running + row.stopped;
  const remove = async () => {
    if (!await Modal.confirm(t('homeGovernance.compute.removeProvider', { name }), t('homeGovernance.compute.removeBody', { name }),
      { confirmText: t('common.remove'), destructive: true })) return;
    setIsRemoving(true);
    const result = await owner.remove(entry.id);
    setIsRemoving(false);
    if (result.kind === 'saved') return router.replace(owner.listPath as Href);
    await alertComputeFailure(result);
  };
  const { lastStart } = row;
  const details = read.operatorDetails?.[entry.id];
  const rates = details?.sizeRates ?? [];
  const stoppedCost = computeStoppedCost(details?.billing, name);
  return (
    <>
      <ItemGroup title={t('homeGovernance.compute.newComputers')}>
        <SegmentedChoiceItem
          testID={`${testID}-state`}
          testIDPrefix={`${testID}-state`}
          title={t('homeGovernance.compute.takesNew')}
          options={COMPUTE_STATES.map((id) => ({ id, label: computeStateLabel(id), description: computeStateDescription(id) }))}
          value={choosing ?? entry.state}
          disabled={disabled || choosing !== null}
          onChange={async (state) => {
            if (state === entry.state) return;
            setChoosing(state);
            const result = await save((item) => ({ ...item, state }));
            setChoosing(null);
            await alertComputeFailure(result);
          }}
        />
        <Item testID={`${testID}-last-start`} mode="info" title={t('homeGovernance.compute.lastStart')} showChevron={false}
          subtitle={computeStartRefusal(row) ?? undefined}
          detail={lastStart ? `${t(lastStart.result === 'started' ? 'homeGovernance.compute.startWorked' : 'homeGovernance.compute.startNotWorked')} · ${formatRelativeTime(lastStart.at)}`
            : t('homeGovernance.compute.startNever')} />
        {details && details.failedLeaseCount > 0 ? (
          <Item testID={`${testID}-failed-starts`} mode="info" title={t('homeGovernance.compute.failedStarts')} showChevron={false}
            subtitle={t('homeGovernance.compute.failedStartsBody')} subtitleLines={0} detail={String(details.failedLeaseCount)} />
        ) : null}
      </ItemGroup>
      <ItemGroup title={t('homeGovernance.compute.key')}>
        <Item
          testID={`${testID}-key`}
          mode="info"
          title={t(row.hasKey ? 'homeGovernance.compute.keyStored' : 'homeGovernance.compute.keyMissing')}
          subtitle={[t('homeGovernance.compute.keyBody'), props.keyNote].filter(Boolean).join('\n')}
          subtitleLines={0}
          showChevron={false}
          rightElement={row.service ? (
            <RoundButton testID={`${testID}-key-replace`} size="small" display="secondary" title={t('homeGovernance.compute.replaceKey')}
              disabled={disabled} onPress={() => owner.showKeySheet({ kind: 'replace', providerId: entry.id })} />
          ) : undefined}
        />
      </ItemGroup>
      <ItemGroup title={t('homeGovernance.compute.limits')} description={t('homeGovernance.compute.limitsBody')}>
        <ComputeLimitRow testID={`${testID}-at-once`} kind="count" disabled={disabled} title={t('homeGovernance.compute.atOnce')}
          value={entry.machinesAtOnce} onCommit={(value) => saveLimit('machinesAtOnce', value)} />
        <ComputeLimitRow testID={`${testID}-hour-price`} kind="usd" disabled={disabled} title={t('homeGovernance.compute.hourPrice')}
          hint={owner.words().hourPriceBody} placeholder={t('homeGovernance.compute.notTracked')}
          value={entry.standardHourUsd} onCommit={(value) => saveLimit('standardHourUsd', value)} />
        <ComputeLimitRow testID={`${testID}-spend-limit`} kind="usd" disabled={disabled || entry.standardHourUsd === undefined}
          title={t('homeGovernance.compute.spendLimit')} hint={entry.standardHourUsd === undefined ? t('homeGovernance.compute.priceFirst') : undefined}
          value={entry.monthlySpendUsd} onCommit={(value) => saveLimit('monthlySpendUsd', value)} />
        {sizes.length > 0 ? (
          <ComputeSizesRow testID={`${testID}-sizes`} offered={sizes} allowed={entry.allowedSizes} disabled={disabled}
            onCommit={async (allowedSizes) => alertComputeFailure(await save((item) => ({ ...item, allowedSizes })))} />
        ) : null}
      </ItemGroup>
      {rates.length > 0 || stoppedCost ? (
        <ItemGroup title={t('homeGovernance.compute.costs')} description={rates.length > 0 ? t('homeGovernance.compute.costsBody') : undefined}>
          {rates.map(({ size }) => (
            <Item key={size} testID={`${testID}-rate:${size}`} mode="info" title={cloudComputerSizeText(size)} showChevron={false}
              detail={computeHourRate(read, entry.id, size) ?? undefined} />
          ))}
          {stoppedCost ? (
            <Item testID={`${testID}-stopped-cost`} mode="info" title={t('homeGovernance.compute.whileStopped')} subtitle={stoppedCost} subtitleLines={0} showChevron={false} />
          ) : null}
        </ItemGroup>
      ) : null}
      <ItemGroup>
        <Item
          testID={`${testID}-remove`}
          destructive
          title={t('homeGovernance.compute.removeProvider', { name })}
          subtitle={machines > 0 ? t('homeGovernance.compute.removeFirst', { count: machines }) : t('homeGovernance.compute.removeBody', { name })}
          subtitleLines={0}
          showChevron={false}
          loading={isRemoving}
          disabled={disabled || isRemoving || machines > 0}
          onPress={() => { void remove(); }}
        />
      </ItemGroup>
    </>
  );
}
