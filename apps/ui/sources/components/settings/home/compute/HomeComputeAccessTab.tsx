import * as React from 'react';
import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeAccessV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeAdministrationPlansPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { useHomeConsoleFeatures } from '@/components/settings/home/governance/HomeConsoleNavigation';
import { isHomeConsoleDestinationAvailable } from '@/components/settings/home/governance/homeConsoleDestinations';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { setHomeComputeAccess } from '@/sync/ops/home/homeComputeOperations';
import { t } from '@/text';

import { HomeComputeLimitRow } from './HomeComputeLimitRow';
import { alertHomeComputeFailure, type HomeComputeWrite } from './useHomeCompute';

/** Who may start computers on the Home's providers. On a Home with plans the plans say it, so this only points there. */
export function HomeComputeAccessTab(props: Readonly<{
  context: HomeAdministrationContext;
  read: HomeComputeReadV1;
  write: HomeComputeWrite;
  disabled: boolean;
}>) {
  const { context: { scope, projection }, read, write, disabled } = props;
  const router = useRouter();
  const features = useHomeConsoleFeatures(scope.serverId);
  const [choosing, setChoosing] = React.useState<HomeComputeAccessV1['who'] | null>(null);
  if (read.plansDecide) {
    return (
      <ItemGroup title={t('homeGovernance.compute.who')} action={isHomeConsoleDestinationAvailable('plans', projection, features) ? (
        <SectionActionButton testID="home-compute-open-plans" title={t('homeGovernance.compute.openPlans')} destination
          onPress={() => router.push(homeAdministrationPlansPath(scope.serverId))} />
      ) : undefined}>
        <Item testID="home-compute-plans-decide" mode="info" title={t('homeGovernance.compute.plansDecide')}
          subtitle={t('homeGovernance.compute.plansDecideBody')} subtitleLines={0} showChevron={false} />
      </ItemGroup>
    );
  }
  const save = (change: (access: HomeComputeAccessV1) => HomeComputeAccessV1) => write(({ revision, access }) =>
    setHomeComputeAccess({ scope, expectedRevision: revision, access: change(access) }));
  const saveLimit = async (key: 'machinesAtOncePerPerson' | 'standardHoursPerPersonPerMonth', value: number | null) => {
    const result = await save(({ [key]: _previous, ...access }) => ({ ...access, ...(value === null ? {} : { [key]: value }) }));
    return result.kind === 'failed' ? homeGovernanceFailureNotice(result.failure).body : null;
  };
  const { access } = read;
  return (
    <>
      <ItemGroup>
        <SegmentedChoiceItem
          testID="home-compute-who"
          testIDPrefix="home-compute-who"
          title={t('homeGovernance.compute.who')}
          options={[
            { id: 'everyone', label: t('homeGovernance.compute.everyone') },
            { id: 'nobody', label: t('homeGovernance.compute.nobody'), description: t('homeGovernance.compute.nobodyBody') },
          ]}
          value={choosing ?? access.who}
          disabled={disabled || choosing !== null}
          onChange={async (who) => {
            if (who === access.who) return;
            setChoosing(who);
            const result = await save((current) => ({ ...current, who }));
            setChoosing(null);
            await alertHomeComputeFailure(result);
          }}
        />
      </ItemGroup>
      {access.who === 'everyone' ? (
        <ItemGroup title={t('homeGovernance.compute.eachPerson')} description={t('homeGovernance.compute.eachPersonBody')}>
          <HomeComputeLimitRow testID="home-compute-person-hours" kind="count" disabled={disabled}
            title={t('homeGovernance.compute.hoursPerMonth')} hint={t('homeGovernance.compute.hoursPerMonthBody')}
            value={access.standardHoursPerPersonPerMonth} onCommit={(value) => saveLimit('standardHoursPerPersonPerMonth', value)} />
          <HomeComputeLimitRow testID="home-compute-person-at-once" kind="count" disabled={disabled}
            title={t('homeGovernance.compute.atOnce')}
            value={access.machinesAtOncePerPerson} onCommit={(value) => saveLimit('machinesAtOncePerPerson', value)} />
        </ItemGroup>
      ) : null}
    </>
  );
}
