import * as React from 'react';
import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeAccessV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ComputeLimitRow } from '@/components/settings/compute/ComputeLimitRow';
import { computeRefusal } from '@/components/settings/compute/computeOwner';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeAdministrationPlansPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { useHomeConsoleFeatures } from '@/components/settings/home/governance/HomeConsoleNavigation';
import { isHomeConsoleDestinationAvailable } from '@/components/settings/home/governance/homeConsoleDestinations';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { t } from '@/text';

import { HomeComputeAccessChoice } from './HomeComputeAudience';
import { HomeComputePlanHours } from './HomeComputePlanHours';
import type { HomeComputeOwner } from './useHomeCompute';

/** Who may start computers on the Home's providers. On a Home with plans the plans say it, so this only points there. */
export function HomeComputeAccessTab(props: Readonly<{
  context: HomeAdministrationContext;
  owner: HomeComputeOwner;
  read: HomeComputeReadV1;
}>) {
  const { context, owner, read } = props;
  const { scope, projection } = context;
  const router = useRouter();
  const features = useHomeConsoleFeatures(scope.serverId, read.plansDecide ? scope : null, projection);
  if (read.plansDecide) {
    return (
      <ItemGroup title={t('homeGovernance.compute.who')} action={isHomeConsoleDestinationAvailable('plans', projection, features) ? (
        <SectionActionButton testID="home-compute-open-plans" title={t('homeGovernance.compute.openPlans')} destination
          onPress={() => router.push(homeAdministrationPlansPath(scope.serverId))} />
      ) : undefined}>
        <HomeComputePlansDecide />
        <HomeComputePlanHours scope={scope} />
      </ItemGroup>
    );
  }
  return <HomeComputeAccessSections owner={owner} access={read.access}
    choice={<HomeComputeAccessChoice context={context} owner={owner} access={read.access} />} />;
}

export function HomeComputePlansDecide() {
  return <Item testID="home-compute-plans-decide" mode="info" title={t('homeGovernance.compute.plansDecide')}
    subtitle={t('homeGovernance.compute.plansDecideBody')} subtitleLines={0} showChevron={false} />;
}

/** Without plans: who may start a computer, and how much each of them gets. */
export function HomeComputeAccessSections(props: Readonly<{ owner: HomeComputeOwner; access: HomeComputeAccessV1; choice: React.ReactNode }>) {
  const { owner, access } = props;
  const disabled = !owner.canChange;
  const saveLimit = async (key: 'machinesAtOncePerPerson' | 'standardHoursPerPersonPerMonth', value: number | null) => {
    return computeRefusal(await owner.setAccess(({ [key]: _previous, ...access }) => ({ ...access, ...(value === null ? {} : { [key]: value }) })));
  };
  return (
    <>
      <ItemGroup title={t('homeGovernance.compute.who')}>
        {props.choice}
      </ItemGroup>
      {access.who === 'nobody' ? null : (
        <ItemGroup title={t('homeGovernance.compute.eachPerson')} description={t('homeGovernance.compute.eachPersonBody')}>
          <ComputeLimitRow testID="home-compute-person-hours" kind="count" disabled={disabled}
            title={t('homeGovernance.compute.hoursPerMonth')} hint={t('homeGovernance.compute.hoursPerMonthBody', { size: cloudComputerSizeText('standard') })}
            value={access.standardHoursPerPersonPerMonth} onCommit={(value) => saveLimit('standardHoursPerPersonPerMonth', value)} />
          <ComputeLimitRow testID="home-compute-person-at-once" kind="count" disabled={disabled}
            title={t('homeGovernance.compute.atOnce')}
            value={access.machinesAtOncePerPerson} onCommit={(value) => saveLimit('machinesAtOncePerPerson', value)} />
        </ItemGroup>
      )}
    </>
  );
}
