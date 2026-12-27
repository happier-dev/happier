import * as React from 'react';
import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { HomeAdministrationSection } from '@/components/settings/home/governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeAdministrationComputePath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { removeHomeComputeProvider, setHomeComputeProviders } from '@/sync/ops/home/homeComputeOperations';
import { t } from '@/text';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import { canChange } from './HomeAdministrationComputeScreen';
import { showHomeComputeKeySheet } from './HomeComputeKeySheet';
import { HomeComputeLimitRow } from './HomeComputeLimitRow';
import {
  formatHomeComputeUsd,
  HOME_COMPUTE_STATES,
  homeComputeProviderName,
  homeComputeSpend,
  homeComputeStartRefusal,
  homeComputeStateDescription,
  homeComputeStateLabel,
  type HomeComputeProviderRow,
} from './homeComputePresentation';
import { HomeComputeStateNotices } from './HomeComputeStateNotices';
import { alertHomeComputeFailure, useHomeCompute, useHomeComputeWrite, type HomeCompute } from './useHomeCompute';

type LimitKey = 'machinesAtOnce' | 'monthlySpendUsd' | 'standardHourUsd';

/** One provider of the Home (lab cloud-machines-r2 a5): whether it takes new computers, its key, its limits, and removing it. */
export const HomeAdministrationComputeProviderScreen = React.memo(function HomeAdministrationComputeProviderScreen(
  props: Readonly<{ serverId: string; providerId: string }>,
) {
  const compute = useHomeCompute(props.serverId);
  return (
    <HomeAdministrationSection serverId={props.serverId} title={t('homeGovernance.compute.title')} childRendersHeader>
      {(context, banners) => {
        const read = compute.snapshot?.data ?? null;
        const row = read?.providers.find(({ entry }) => entry.id === props.providerId);
        return (
          <>
            {read && row ? <ProviderHeader read={read} row={row} /> : <PageHeader title={t('homeGovernance.compute.title')} />}
            {banners}
            <HomeComputeStateNotices context={context} compute={compute}>
              {(current) => row ? <ProviderSections context={context} compute={compute} read={current} row={row} /> : (
                <ItemGroup>
                  <SurfaceStateCard testID="home-compute-provider-gone" kind="unavailable" size="line" title={t('homeGovernance.compute.refusedGone')} />
                </ItemGroup>
              )}
            </HomeComputeStateNotices>
          </>
        );
      }}
    </HomeAdministrationSection>
  );
});

function ProviderHeader(props: Readonly<{ read: HomeComputeReadV1; row: HomeComputeProviderRow }>) {
  const { row } = props;
  const spend = homeComputeSpend(row);
  return (
    <PageHeader
      testID="home-compute-provider-header"
      alwaysShowTitle
      title={homeComputeProviderName(props.read, row.entry.id)}
      leading={<ConnectedServiceMark legacyServiceId={null} service={row.service ?? row.entry.provider} size="page" />}
      meta={[
        { key: 'running', text: t('homeGovernance.compute.runningCount', { count: row.running }) },
        ...(row.stopped > 0 ? [{ key: 'stopped', text: t('homeGovernance.compute.stoppedCount', { count: row.stopped }) }] : []),
        ...(spend === null ? [] : [{ key: 'spend', text: `${formatHomeComputeUsd(spend)} ${t('homeGovernance.compute.thisMonth')}` }]),
      ]}
    />
  );
}

function ProviderSections(props: Readonly<{ context: HomeAdministrationContext; compute: HomeCompute; read: HomeComputeReadV1; row: HomeComputeProviderRow }>) {
  const { context, compute, read, row } = props;
  const { scope } = context;
  const { entry } = row;
  const router = useRouter();
  const write = useHomeComputeWrite(compute, context);
  const disabled = !canChange(context, compute);
  const name = homeComputeProviderName(read, entry.id);
  const [choosing, setChoosing] = React.useState<HomeComputeProviderV1['state'] | null>(null);
  const [isRemoving, setIsRemoving] = React.useState(false);
  const save = (change: (entry: HomeComputeProviderV1) => HomeComputeProviderV1) => write(({ revision, providers }) =>
    setHomeComputeProviders({ scope, expectedRevision: revision, providers: providers.map(({ entry: item }) => item.id === entry.id ? change(item) : item) }));
  const saveLimit = async (key: LimitKey, value: number | null) => {
    if (key === 'standardHourUsd' && value === null && entry.monthlySpendUsd !== undefined) return t('homeGovernance.compute.spendLimitFirst');
    const result = await save(({ [key]: _previous, ...item }) => ({ ...item, ...(value === null ? {} : { [key]: value }) }) as HomeComputeProviderV1);
    return result.kind === 'failed' ? homeGovernanceFailureNotice(result.failure).body : null;
  };
  const machines = row.running + row.stopped;
  const remove = async () => {
    if (!await Modal.confirm(t('homeGovernance.compute.removeProvider', { name }), t('homeGovernance.compute.removeBody', { name }),
      { confirmText: t('common.remove'), destructive: true })) return;
    setIsRemoving(true);
    const result = await write(({ revision }) => removeHomeComputeProvider({ scope, expectedRevision: revision, providerId: entry.id }));
    setIsRemoving(false);
    if (result.kind === 'saved') return router.replace(homeAdministrationComputePath(scope.serverId));
    await alertHomeComputeFailure(result);
  };
  const { lastStart } = row;
  return (
    <>
      <ItemGroup title={t('homeGovernance.compute.newComputers')}>
        <SegmentedChoiceItem
          testID="home-compute-state"
          testIDPrefix="home-compute-state"
          title={t('homeGovernance.compute.takesNew')}
          options={HOME_COMPUTE_STATES.map((id) => ({ id, label: homeComputeStateLabel(id), description: homeComputeStateDescription(id) }))}
          value={choosing ?? entry.state}
          disabled={disabled || choosing !== null}
          onChange={async (state) => {
            if (state === entry.state) return;
            setChoosing(state);
            const result = await save((item) => ({ ...item, state }));
            setChoosing(null);
            await alertHomeComputeFailure(result);
          }}
        />
        <Item testID="home-compute-last-start" mode="info" title={t('homeGovernance.compute.lastStart')} showChevron={false}
          subtitle={homeComputeStartRefusal(row) ?? undefined}
          detail={lastStart ? `${t(lastStart.result === 'started' ? 'homeGovernance.compute.startWorked' : 'homeGovernance.compute.startNotWorked')} · ${formatRelativeTime(lastStart.at)}`
            : t('homeGovernance.compute.startNever')} />
      </ItemGroup>
      <ItemGroup title={t('homeGovernance.compute.key')}>
        <Item
          testID="home-compute-key"
          mode="info"
          title={t(row.hasKey ? 'homeGovernance.compute.keyStored' : 'homeGovernance.compute.keyMissing')}
          subtitle={t('homeGovernance.compute.keyBody')}
          subtitleLines={0}
          showChevron={false}
          rightElement={row.service ? (
            <RoundButton testID="home-compute-key-replace" size="small" display="secondary" title={t('homeGovernance.compute.replaceKey')}
              disabled={disabled} onPress={() => showHomeComputeKeySheet({ kind: 'replace', context, providerId: entry.id })} />
          ) : undefined}
        />
      </ItemGroup>
      <ItemGroup title={t('homeGovernance.compute.limits')} description={t('homeGovernance.compute.limitsBody')}>
        <HomeComputeLimitRow testID="home-compute-at-once" kind="count" disabled={disabled} title={t('homeGovernance.compute.atOnce')}
          value={entry.machinesAtOnce} onCommit={(value) => saveLimit('machinesAtOnce', value)} />
        <HomeComputeLimitRow testID="home-compute-hour-price" kind="usd" disabled={disabled} title={t('homeGovernance.compute.hourPrice')}
          hint={t('homeGovernance.compute.hourPriceBody')} placeholder={t('homeGovernance.compute.notTracked')}
          value={entry.standardHourUsd} onCommit={(value) => saveLimit('standardHourUsd', value)} />
        <HomeComputeLimitRow testID="home-compute-spend-limit" kind="usd" disabled={disabled || entry.standardHourUsd === undefined}
          title={t('homeGovernance.compute.spendLimit')} hint={entry.standardHourUsd === undefined ? t('homeGovernance.compute.priceFirst') : undefined}
          value={entry.monthlySpendUsd} onCommit={(value) => saveLimit('monthlySpendUsd', value)} />
      </ItemGroup>
      <ItemGroup>
        <Item
          testID="home-compute-remove"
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
