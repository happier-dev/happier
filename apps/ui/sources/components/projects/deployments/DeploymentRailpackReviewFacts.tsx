import * as React from 'react';
import type { DeploymentRailpackReviewV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

const RAILPACK_COPY = 'projects.deployments.preparation.railpack';

export function DeploymentRailpackReviewFacts(props: Readonly<{
  strategy: DeploymentRailpackReviewV1;
  testID: string;
}>) {
  const { overrides, bindingPhases } = props.strategy;
  // Railpack decides everything itself: a heading over nothing would read as a missing answer.
  if (Object.keys(overrides).length === 0 && bindingPhases.length === 0) return null;
  return <ItemGroup title="Railpack" testID={props.testID}>
    {overrides.root === undefined ? null : <Item mode="info" title={t(`${RAILPACK_COPY}.root`)} detail={overrides.root} />}
    {overrides.framework === undefined ? null : <Item mode="info" title={t('projects.deployments.preparation.framework')} detail={overrides.framework} />}
    {overrides.start === undefined ? null : <Item mode="info" title={t(`${RAILPACK_COPY}.start`)} detail={overrides.start} />}
    {overrides.port === undefined ? null : <Item mode="info" title={t('projects.deployments.preparation.listeningPort')} detail={String(overrides.port)} />}
    {bindingPhases.map(({ name, phase }) => <Item key={`${name}:${phase}`} mode="info" title={name}
      detail={t(phase === 'build' ? 'projects.deployments.phaseBuild' : 'projects.deployments.phaseRuntime')} />)}
  </ItemGroup>;
}
