import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { DeploymentReadControllerV1, DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

import { formatDeploymentLiveAddress } from './deploymentLiveAddressFacts';
import { deploymentHealthFact } from './deploymentPresentation';
import { useDeploymentLiveAddress } from './useDeploymentLiveAddress';
import { useDeploymentEnvironmentHealthRecord } from './useDeploymentReads';

/**
 * What a person checks before Production (deploy auto-mode U9): the source Environment's address and health, read from
 * its own owners (the live-address owner, the health aggregate and its word). They describe the version that is running
 * there, so an older version being promoted shows neither. It decides nothing itself.
 */
export const DeploymentReviewPreview = React.memo(function DeploymentReviewPreview(props: Readonly<{
  controller: DeploymentReadControllerV1 | null;
  environmentId: string;
  /** The version being promoted. */
  deploymentId: string;
  demand: DeploymentReadDemandV1;
  onOpenAddress: (url: string) => void;
}>) {
  const { theme } = useUnistyles();
  const record = useDeploymentEnvironmentHealthRecord(props.controller, props.environmentId, props.demand);
  const detail = record.snapshot.value;
  const activeId = detail?.runtimeTargetLink?.activeDeploymentId ?? null;
  const shown = detail !== null && (activeId === null || activeId === props.deploymentId);
  const live = useDeploymentLiveAddress(props.controller, props.environmentId, shown ? activeId : null, props.demand);
  if (!shown) return null;
  const health = deploymentHealthFact(detail.healthAggregate);
  const toneColor = health.tone === 'danger' ? theme.colors.state.danger.textForeground
    : health.tone === 'attention' ? theme.colors.state.warning.textForeground : undefined;
  const url = live.address?.url ?? null;
  const addressTitle = url ? formatDeploymentLiveAddress(url)
    : t(live.none ? 'projects.sources.noAddress' : 'projects.deployments.review.previewNotLive');
  return (
    <ItemGroup testID="project-deployments.review.preview" title={t('projects.deployments.review.previewTitle')}
      description={t('projects.deployments.review.previewDescription')}>
      <Item
        testID="project-deployments.review.preview.address"
        icon={<Icon name="globe" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
        title={addressTitle}
        subtitle={t('projects.deployments.review.previewAddressNote')}
        showChevron={false}
        {...(url ? { onPress: () => props.onOpenAddress(url) } : {})}
      />
      <Item
        testID="project-deployments.review.preview.health"
        icon={<Icon name="pulse" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
        title={health.value}
        {...(toneColor ? { titleStyle: { color: toneColor } } : {})}
        subtitle={t('projects.deployments.review.previewHealthNote')}
        showChevron={false}
      />
    </ItemGroup>
  );
});
