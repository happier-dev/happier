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
import { alertComputeFailure, type ComputeChangeResult, type ComputeOwner } from './computeOwner';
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
  const withdrawn = entry.broker?.withdrawn === true;
  // The key and the signed terms of a Broker's entry are only its signer's to replace.
  const isKeyOwner = !entry.broker || entry.broker.signedEntry.entry.accountId === owner.scope.accountId;
  const name = computeProviderName(read, entry.id);
  const [choosing, setChoosing] = React.useState<HomeComputeProviderV1['state'] | null>(null);
  const [isRemoving, setIsRemoving] = React.useState(false);
  const save = (change: (entry: HomeComputeProviderV1) => HomeComputeProviderV1) =>
    owner.setProviders((entries) => entries.map((item) => item.id === entry.id ? change(item) : item));
  const saveTerms = async (change: (entry: HomeComputeProviderV1) => HomeComputeProviderV1): Promise<ComputeChangeResult> => {
    if (!entry.broker) return save(change);
    if (withdrawn) return { kind: 'closed' };
    const { allowedSizes, machinesAtOnce, monthlySpendUsd, standardHourUsd } = change(entry);
    return owner.showKeySheet({ kind: 'replace', providerId: entry.id, review: { revision: read.revision,
      terms: { allowedSizes, machinesAtOnce, monthlySpendUsd, standardHourUsd } } });
  };
  const saveLimit = async (key: LimitKey, value: number | null): Promise<ComputeChangeResult> => {
    if (key === 'standardHourUsd' && value === null && entry.monthlySpendUsd !== undefined) {
      return { kind: 'failed', failure: { code: null, title: t('common.error'), body: t('homeGovernance.compute.spendLimitFirst') } };
    }
    return saveTerms(({ [key]: _previous, ...item }) => ({ ...item, ...(value === null ? {} : { [key]: value }) }) as HomeComputeProviderV1);
  };
  const changeState = async (state: HomeComputeProviderV1['state']) => {
    setChoosing(state);
    const result = owner.setProviderState ? await owner.setProviderState(entry.id, state)
      : await save((item) => ({ ...item, state }));
    setChoosing(null);
    await alertComputeFailure(result);
  };
  const sizes = computeProviderSizes(read, row);
  const machines = row.running + row.stopped;
  const isTakingOut = !!entry.broker && !withdrawn;
  // Once it only drains, letting its computers go on is no longer a choice.
  const asksAboutComputers = isTakingOut && isKeyOwner && machines > 0 && entry.state !== 'draining';
  const removeTitle = t(isTakingOut ? 'homeGovernance.compute.takeOutProvider' : 'homeGovernance.compute.removeProvider', { name });
  const remove = async () => {
    setIsRemoving(true);
    try {
      let confirmation: Parameters<ComputeOwner['remove']>[1];
      if (entry.broker && owner.previewRemoval) {
        const preview = await owner.previewRemoval(entry);
        if (preview.kind !== 'succeeded') return alertComputeFailure(preview);
        confirmation = { revision: read.revision, removal: preview.value };
      }
      const removal = confirmation?.removal;
      const takingOut = isTakingOut && removal?.kind !== 'homeOnly';
      if (takingOut && asksAboutComputers) {
        const choice = await chooseTakeOut(removeTitle, machines);
        if (choice === null) return;
        if (choice === 'letGoOn') return await changeState('draining');
        return await alertComputeFailure(await owner.remove(entry.id, confirmation));
      }
      const body = removal?.kind === 'homeOnly' ? t('homeGovernance.compute.removeWithoutBrokerWithdrawalBody')
        : takingOut ? t('homeGovernance.compute.takeOutBody')
          : removal?.kind === 'abandonment' && removal.managedIds.length
            ? t('homeGovernance.compute.abandonComputersBody', { computers: removal.managedIds.join('\n') })
            : t('homeGovernance.compute.removeBody', { name });
      if (!await Modal.confirm(takingOut ? removeTitle : t('homeGovernance.compute.removeProvider', { name }), body,
        { confirmText: takingOut ? t('homeGovernance.compute.takeOut') : t('common.remove'), destructive: true })) return;
      const result = await owner.remove(entry.id, confirmation);
      if (result.kind === 'saved' && !takingOut) return router.replace(owner.listPath as Href);
      await alertComputeFailure(result);
    } finally {
      setIsRemoving(false);
    }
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
          disabled={disabled || choosing !== null || withdrawn}
          onChange={(state) => {
            if (state !== entry.state || (state === 'active' && owner.setProviderState && entry.broker && isKeyOwner)) void changeState(state);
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
          subtitle={!isKeyOwner ? `${t('homeGovernance.compute.brokerStoredKey')} ${t('homeGovernance.compute.brokerKeyOwner')}`
            : t(entry.broker ? 'homeGovernance.compute.brokerStoredKey' : 'homeGovernance.compute.keyBody')}
          subtitleLines={0}
          showChevron={false}
          rightElement={row.service && isKeyOwner ? (
            <RoundButton testID={`${testID}-key-replace`} size="small" display="secondary" title={t('homeGovernance.compute.replaceKey')}
              disabled={disabled || withdrawn} onPress={() => { void owner.showKeySheet({ kind: 'replace', providerId: entry.id }); }} />
          ) : undefined}
        />
      </ItemGroup>
      <ItemGroup title={t('homeGovernance.compute.limits')} description={t('homeGovernance.compute.limitsBody')}>
        <ComputeLimitRow testID={`${testID}-at-once`} kind="count" disabled={disabled || withdrawn} readOnly={!isKeyOwner} title={t('homeGovernance.compute.atOnce')}
          value={entry.machinesAtOnce} onCommit={(value) => saveLimit('machinesAtOnce', value)} />
        <ComputeLimitRow testID={`${testID}-hour-price`} kind="usd" disabled={disabled || withdrawn} readOnly={!isKeyOwner} title={t('homeGovernance.compute.hourPrice')}
          hint={owner.words().hourPriceBody} placeholder={t('homeGovernance.compute.notTracked')}
          value={entry.standardHourUsd} onCommit={(value) => saveLimit('standardHourUsd', value)} />
        <ComputeLimitRow testID={`${testID}-spend-limit`} kind="usd" disabled={disabled || withdrawn || entry.standardHourUsd === undefined} readOnly={!isKeyOwner}
          title={t('homeGovernance.compute.spendLimit')} hint={entry.standardHourUsd === undefined ? t('homeGovernance.compute.priceFirst') : undefined}
          value={entry.monthlySpendUsd} onCommit={(value) => saveLimit('monthlySpendUsd', value)} />
        {sizes.length > 0 ? (
          <ComputeSizesRow testID={`${testID}-sizes`} offered={sizes} allowed={entry.allowedSizes} disabled={disabled || withdrawn} readOnly={!isKeyOwner}
            onCommit={async (allowedSizes) => alertComputeFailure(await saveTerms((item) => ({ ...item, allowedSizes })))} />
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
          title={removeTitle}
          subtitle={asksAboutComputers ? t('homeGovernance.compute.takeOutChoiceBody') : isTakingOut ? t('homeGovernance.compute.takeOutBody')
            : !entry.broker && machines > 0 ? t('homeGovernance.compute.removeFirst', { count: machines })
              : t('homeGovernance.compute.removeBody', { name })}
          subtitleLines={0}
          showChevron={false}
          loading={isRemoving}
          disabled={disabled || isRemoving || (!entry.broker && machines > 0)}
          onPress={() => { void remove(); }}
        />
      </ItemGroup>
    </>
  );
}

/** What happens to the computers of a provider that is taken out of use; null when the person closes the question. */
async function chooseTakeOut(title: string, count: number): Promise<'letGoOn' | 'delete' | null> {
  let choice: 'letGoOn' | 'delete' | null = null;
  await Modal.alertAsync(title, t('homeGovernance.compute.takeOutAsk', { count }), [
    { text: t('homeGovernance.compute.takeOutLetGoOn'), onPress: () => { choice = 'letGoOn'; } },
    { text: t('homeGovernance.compute.takeOutDelete', { count }), style: 'destructive', onPress: () => { choice = 'delete'; } },
    { text: t('common.cancel'), style: 'cancel' },
  ]);
  return choice;
}
