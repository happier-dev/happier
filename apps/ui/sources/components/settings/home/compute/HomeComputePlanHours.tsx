import * as React from 'react';

import { useDestinationVisibility } from '@/components/appShell/workspace/destinationInstanceContext';
import { homeBillingPlanIds, homeBillingPlanName, homeBillingCatalogPlanId } from '@/components/settings/home/billing/homeBillingPresentation';
import { HomePagedReadFailure } from '@/components/settings/home/governance/HomePagedReadFailure';
import { Item } from '@/components/ui/lists/Item';
import { withItemGroupDividers } from '@/components/ui/lists/ItemGroup.dividers';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import { homePlansRead } from '@/sync/engine/home/governance/homeBillingReads';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

/** The cloud hours each of the Home's plans gives a person a month, as Plans says them. */
export function HomeComputePlanHours({ scope }: Readonly<{ scope: ServerAccountScope }>) {
  const { snapshot, refresh } = useHomeAdministrationRead(homePlansRead, scope, undefined, useDestinationVisibility());
  const plans = snapshot?.data ?? null;
  if (!plans) {
    return snapshot?.failure
      ? <HomePagedReadFailure testID="home-compute-plan-hours-failed" failure={snapshot.failure} reload={refresh} serverId={scope.serverId}
          fallback={t('homeGovernance.plansEditor.readFailed')} />
      : <ItemLoadStateRows testID="home-compute-plan-hours-loading" state={{ kind: 'loading' }} rows={3} accessibilityLabel={t('homeGovernance.loading')} />;
  }
  return <HomeComputePlanHourRows plans={plans} />;
}

export function HomeComputePlanHourRows({ plans }: Readonly<{ plans: HomePlans }>) {
  return withItemGroupDividers(homeBillingPlanIds(plans).map((id) => {
    const planId = homeBillingCatalogPlanId(id);
    const limits = planId === null ? plans.baseLimits : plans.plans.find((plan) => plan.id === planId)?.limits;
    const hours = limits?.cloudComputerHoursPerMonth;
    return <Item key={id} testID={`home-compute-plan-hours:${id}`} mode="info" title={homeBillingPlanName(planId, plans)} showChevron={false}
      detail={hours === undefined ? '–' : t('cloudComputers.planHours', { hours: formatWithCachedNumberFormatter(hours ?? 0) })} />;
  }));
}
