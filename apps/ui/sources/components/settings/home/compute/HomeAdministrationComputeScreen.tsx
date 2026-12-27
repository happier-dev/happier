import * as React from 'react';
import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';

import { ComputeLimitRow } from '@/components/settings/compute/ComputeLimitRow';
import { ComputeMachines } from '@/components/settings/compute/ComputeMachines';
import { computeRefusal } from '@/components/settings/compute/computeOwner';
import { computeTotals } from '@/components/settings/compute/computePresentation';
import { ComputeProviders } from '@/components/settings/compute/ComputeProviders';
import { ComputeStateNotices } from '@/components/settings/compute/ComputeStateNotices';
import { HomeAdministrationSection } from '@/components/settings/home/governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { HomeComputeAccessTab } from './HomeComputeAccessTab';
import { HomeComputeDenied } from './HomeComputeDenied';
import { showHomeComputeKeySheet } from './HomeComputeKeySheet';
import { useHomeCompute, useHomeComputeOwner, type HomeComputeOwner } from './useHomeCompute';

type Tab = 'providers' | 'running' | 'access';

/**
 * Cloud computers (lab cloud-machines-r2 a1, b1, b3): the providers this Home makes computers with, in the order it
 * tries them, the computers that are on, and who may start one. Owners only; nobody else's page asks for any of it.
 */
export const HomeAdministrationComputeScreen = React.memo(function HomeAdministrationComputeScreen(props: Readonly<{ serverId: string }>) {
  const { snapshot } = useHomeCompute(props.serverId);
  const read = snapshot?.data ?? null;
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
          disabled: !context.mutationsAvailable || snapshot?.failure != null,
          onPress: () => showHomeComputeKeySheet({ context, target: { kind: 'connect' } }),
        },
      } : {}}
    >
      {(context) => context.projection.capabilities.manageHomeSettings ? <ComputeBody context={context} /> : <HomeComputeDenied />}
    </HomeAdministrationSection>
  );
});

function ComputeBody({ context }: Readonly<{ context: HomeAdministrationContext }>) {
  const owner = useHomeComputeOwner(context);
  return <ComputeStateNotices owner={owner}>{(read) => <ComputeTabs context={context} owner={owner} read={read} />}</ComputeStateNotices>;
}

function ComputeTabs(props: Readonly<{ context: HomeAdministrationContext; owner: HomeComputeOwner; read: HomeComputeReadV1 }>) {
  const { context, owner, read } = props;
  const [tab, setTab] = React.useState<Tab>('providers');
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
            disabled: !owner.canChange,
            onPress: () => owner.showKeySheet({ kind: 'connect' }),
          }}
        />
      </ItemGroup>
    );
  }
  const { running } = computeTotals(read);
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
      {tab === 'running' ? <ComputeMachines owner={owner} read={read} />
        : tab === 'access' ? <HomeComputeAccessTab context={context} owner={owner} read={read} />
          : <ProvidersTab owner={owner} read={read} />}
    </>
  );
}

function ProvidersTab(props: Readonly<{ owner: HomeComputeOwner; read: HomeComputeReadV1 }>) {
  const { owner, read } = props;
  return (
    <>
      <ComputeProviders owner={owner} read={read} />
      <ItemGroup>
        <ComputeLimitRow
          testID="home-compute-daily-spend"
          kind="usd"
          title={t('homeGovernance.compute.dailySpendLimit')}
          hint={t('homeGovernance.compute.dailySpendLimitBody')}
          value={read.dailySpendUsd}
          disabled={!owner.canChange}
          onCommit={async (dailySpendUsd) => computeRefusal(await owner.setDailySpend(dailySpendUsd))}
        />
      </ItemGroup>
    </>
  );
}
