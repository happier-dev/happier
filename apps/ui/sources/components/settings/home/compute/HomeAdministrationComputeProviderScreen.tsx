import * as React from 'react';

import { ComputeProviderPage } from '@/components/settings/compute/ComputeProviderDetail';
import { HomeAdministrationSection } from '@/components/settings/home/governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { usePrivateBrokerConfigured } from '@/sync/domains/plans/accountPlanResource';
import { t } from '@/text';

import { HomeComputeDenied } from './HomeComputeDenied';
import { useHomeComputeOwner } from './useHomeCompute';

/** One provider of the Home. */
export const HomeAdministrationComputeProviderScreen = React.memo(function HomeAdministrationComputeProviderScreen(
  props: Readonly<{ serverId: string; providerId: string }>,
) {
  return (
    <HomeAdministrationSection serverId={props.serverId} title={t('homeGovernance.compute.title')} childRendersHeader>
      {(context, banners) => <ProviderPage context={context} banners={banners} providerId={props.providerId} />}
    </HomeAdministrationSection>
  );
});

function ProviderPage(props: Readonly<{ context: HomeAdministrationContext; banners: React.ReactNode; providerId: string }>) {
  const { context } = props;
  const canManage = context.projection.capabilities.manageHomeSettings;
  const hasBroker = usePrivateBrokerConfigured(context.scope.serverId, canManage);
  return <ComputeProviderPage owner={useHomeComputeOwner(context)} providerId={props.providerId} banners={props.banners}
    {...(hasBroker ? { keyNote: t('homeGovernance.compute.keyBroker') } : {})}
    {...(canManage ? {} : { denied: <HomeComputeDenied /> })} />;
}
