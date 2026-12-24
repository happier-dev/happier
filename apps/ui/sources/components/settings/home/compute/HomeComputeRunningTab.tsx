import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { HomeComputeMachineV1, HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';

import { formatMachineDuration } from '@/components/machines/durationWords';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeGovernanceFailureNotice, homePagedReadFailureLabel } from '@/components/settings/home/governance/homeGovernanceLabels';
import { HomePagedReadFailure } from '@/components/settings/home/governance/HomePagedReadFailure';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useHomePagedList } from '@/hooks/home/useHomePagedList';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { listHomeComputeMachines, stopHomeComputeMachine } from '@/sync/ops/home/homeComputeOperations';
import { t } from '@/text';

import { homeComputeProviderName, homeComputeSizeText } from './homeComputePresentation';

/** The computers this Home pays for that are on: whose, where, how big and for how long, each with Stop. */
export function HomeComputeRunningTab(props: Readonly<{ context: HomeAdministrationContext; read: HomeComputeReadV1; onStopped: () => void }>) {
  const { context, read, onStopped } = props;
  const { scope } = context;
  const list = useHomePagedList<HomeComputeMachineV1>({
    key: JSON.stringify([scope.serverId, scope.accountId]),
    lifetime: context.credentialLifetime,
    read: (cursor) => listHomeComputeMachines({ scope, cursor }),
  });
  const { reload } = list;
  const [stopping, setStopping] = React.useState<ReadonlySet<string>>(() => new Set());
  const stop = useEventCallback(async (machine: HomeComputeMachineV1, name: string) => {
    if (!await Modal.confirm(t('homeGovernance.compute.stopTitle', { name }), t('homeGovernance.compute.stopBody'),
      { confirmText: t('homeGovernance.compute.stop'), destructive: true })) return;
    setStopping((current) => new Set(current).add(machine.managedId));
    const outcome = await stopHomeComputeMachine({ scope, managedId: machine.managedId });
    setStopping((current) => new Set([...current].filter((id) => id !== machine.managedId)));
    if (outcome.kind === 'approval_pending') return context.requestApproval?.(outcome.artifactId);
    reload();
    onStopped();
    if (outcome.kind === 'failed') {
      const notice = homeGovernanceFailureNotice(outcome.failure);
      await Modal.alertAsync(notice.title, notice.body);
    }
  });
  if (list.rows.length === 0) {
    return (
      <ItemGroup>
        {list.failure ? (
          <HomePagedReadFailure testID="home-compute-running-failed" failure={list.failure} fallback={t('homeGovernance.compute.runningFailed')}
            reload={reload} serverId={scope.serverId} />
        ) : list.status !== 'ready' ? (
          <ItemLoadStateRows testID="home-compute-running-loading" state={{ kind: 'loading' }} rows={3} accessibilityLabel={t('homeGovernance.loading')} />
        ) : (
          <SurfaceStateCard testID="home-compute-running-empty" kind="empty" size="details" iconName="desktop"
            title={t('homeGovernance.compute.runningEmptyTitle')} reason={t('homeGovernance.compute.runningEmptyBody')} />
        )}
      </ItemGroup>
    );
  }
  return (
    <>
      {list.failure ? (
        <ItemGroup surface="none">
          <SurfaceFreshnessLine testID="home-compute-running-stale" asOf={list.readAt}
            reason={homePagedReadFailureLabel(list.failure, t('homeGovernance.compute.runningFailed'))} busy={list.status === 'refreshing'}
            action={{ label: t('homeGovernance.retry'), onPress: reload }} />
        </ItemGroup>
      ) : null}
      <ItemGroup>
        <CollectionRows>
          {list.rows.map((machine) => (
            <MachineRow key={machine.managedId} machine={machine} provider={homeComputeProviderName(read, machine.providerId)}
              viewerAccountId={scope.accountId} readAt={list.readAt ?? Date.now()} isStopping={stopping.has(machine.managedId)}
              disabled={!context.mutationsAvailable || list.failure !== null} onStop={stop} />
          ))}
        </CollectionRows>
      </ItemGroup>
      {list.hasMore ? (
        <ItemGroup surface="none">
          <SectionButtonRow>
            <RoundButton testID="home-compute-running-more" size="small" display="inverted" title={t('homeGovernance.loadMore')}
              loading={list.status === 'loading_more'} disabled={list.status === 'loading_more'} onPress={list.loadMore} />
          </SectionButtonRow>
        </ItemGroup>
      ) : null}
    </>
  );
}

const MachineRow = React.memo(function MachineRow(props: Readonly<{
  machine: HomeComputeMachineV1;
  provider: string;
  viewerAccountId: string;
  readAt: number;
  isStopping: boolean;
  disabled: boolean;
  onStop: (machine: HomeComputeMachineV1, name: string) => void;
}>) {
  const { machine } = props;
  const person = resolveAccountDisplayName({ profile: machine.profile, accountId: machine.accountId, viewerAccountId: props.viewerAccountId });
  const state = machine.status === 'starting' ? t('homeGovernance.compute.starting')
    : machine.status === 'stopping' ? t('homeGovernance.compute.stopping')
    : machine.status === 'deleting' ? t('homeGovernance.compute.deleting')
      : t('homeGovernance.compute.since', { time: formatMachineDuration(props.readAt - machine.since) });
  return (
    <Item
      testID={`home-compute-machine:${machine.managedId}`}
      mode="info"
      title={person.name}
      leftElement={<Avatar id={machine.accountId} size={PAGE_LIST_METRICS.rowIdentityMarkPx} imageUrl={machine.profile.avatarUrl ?? null}
        monogram={person.named ? person.name : null} />}
      subtitle={`${props.provider} · ${homeComputeSizeText(machine.size)}`}
      subtitleAccessory={<Text variant="meta" style={styles.quiet}>{state}</Text>}
      subtitleLines={2}
      showChevron={false}
      rightElement={machine.status === 'stopping' || machine.status === 'deleting' ? undefined : (
        <View>
          <RoundButton testID={`home-compute-stop:${machine.managedId}`} size="small" display="secondary" title={t('homeGovernance.compute.stop')}
            accessibilityLabel={`${t('homeGovernance.compute.stop')}: ${person.name}`} loading={props.isStopping}
            disabled={props.disabled || props.isStopping} onPress={() => props.onStop(machine, person.name)} />
        </View>
      )}
    />
  );
});

const styles = StyleSheet.create((theme) => ({ quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] } }));
