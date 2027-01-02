import * as React from 'react';
import type { HomeComputeReadV1, HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';

import { ComputeMachines } from '@/components/settings/compute/ComputeMachines';
import { computeTotals } from '@/components/settings/compute/computePresentation';
import { ComputeProviders } from '@/components/settings/compute/ComputeProviders';
import { ComputeSpending } from '@/components/settings/compute/ComputeSpending';
import { ComputeStateNotices } from '@/components/settings/compute/ComputeStateNotices';
import { HomeAdministrationSection } from '@/components/settings/home/governance/HomeAdministrationSection';
import { HomeSignInAddressSetup } from '@/components/settings/home/governance/HomeSignInAddressSetup';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useHomeSettingsSelection } from '@/hooks/home/useHomeSettingsWithCompanion';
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
          onPress: () => { void showHomeComputeKeySheet({ context, target: { kind: 'connect' } }); },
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
  const [selectedTab, setTab] = React.useState<Tab>('providers');
  // Computers can outlive the provider that made them, so Running stays reachable; nobody can start one without a provider.
  const hasProviders = read.providers.length > 0;
  const tab = !hasProviders && selectedTab === 'access' ? 'providers' : selectedTab;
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
            ...(hasProviders ? [{ id: 'access' as const, label: t('homeGovernance.compute.access') }] : []),
          ]}
          activeTabId={tab}
          onSelectTab={setTab}
        />
      </ItemGroup>
      {tab === 'running' ? <ComputeMachines owner={owner} read={read} />
        : tab === 'access' ? <HomeComputeAccessTab context={context} owner={owner} read={read} />
          : hasProviders ? <ProvidersTab context={context} owner={owner} read={read} />
            : <ComputeSetup owner={owner} read={read} />}
    </>
  );
}

export function ComputeSetup({ owner, read }: Readonly<{ owner: HomeComputeOwner; read: HomeComputeReadV1 }>) {
  return (
    <ItemGroup>
      <SurfaceStateCard
        testID="home-compute-empty"
        kind="empty"
        size="details"
        iconName="desktop"
        title={t('homeGovernance.compute.emptyTitle')}
        reason={t('homeGovernance.compute.emptyBody', { providers: read.choices.map(({ name }) => name).join(', '), who: owner.words().whichBody })}
        note={t('homeGovernance.compute.emptyNote')}
        action={read.isDeploymentLocked ? undefined : {
          testID: 'home-compute-empty-add',
          label: t('homeGovernance.compute.addProvider'),
          disabled: !owner.canChange,
          onPress: () => { void owner.showKeySheet({ kind: 'connect' }); },
        }}
      />
    </ItemGroup>
  );
}

function isHomeSignInAddressMissing(settings: HomeSettingsProjectionV1): boolean {
  const entry = settings.entries.find(({ key }) => key === SERVER_CONFIG.HAPPIER_CANONICAL_SERVER_URL.key);
  return entry?.value === null;
}

function ProvidersTab(props: Readonly<{ context: HomeAdministrationContext; owner: HomeComputeOwner; read: HomeComputeReadV1 }>) {
  const { context, owner, read } = props;
  const { settings: signInAddressMissing } = useHomeSettingsSelection(context.scope, true, isHomeSignInAddressMissing);
  return (
    <>
      <ComputeProviders owner={owner} read={read} startOrderRecovery={signInAddressMissing ? <HomeSignInAddressSetup scope={context.scope} /> : undefined} />
      <ComputeSpending owner={owner} read={read} limits={read.payerSpendLimits ?? { dailySpendUsd: read.dailySpendUsd }}
        onDaily={owner.setDailySpend} {...(owner.setMonthlySpend ? { onMonthly: owner.setMonthlySpend } : {})} />
    </>
  );
}
