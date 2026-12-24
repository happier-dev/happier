import type { DeploymentPlatformProvenanceV1 } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import type { DeploymentRemovalReviewV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

type VolumeRemovalFactProps = Readonly<{
  serverId: string | null;
  accountId?: string;
  testID: string;
}> & (
  | Readonly<{ phase: 'review'; volumeRemoval: DeploymentRemovalReviewV1['volumeRemoval'] }>
  | Readonly<{ phase: 'receipt'; volumeRemoval: DeploymentPlatformProvenanceV1['observation']['volumeRemoval'] }>
);

/** What happens to the provider's stored data, in one sentence. */
export function describeDeploymentVolumeRemoval({ phase, volumeRemoval }: Pick<VolumeRemovalFactProps, 'phase' | 'volumeRemoval'>) {
  if (!volumeRemoval) return null;
  const review = phase === 'review';
  const unverifiedCreation = volumeRemoval.kind === 'unchecked' || volumeRemoval.kind === 'kept-unchecked'
    ? volumeRemoval.unverifiedCreation : undefined;
  const preservedReason = unverifiedCreation && t('projects.deployments.review.railwayVolumeCreationUnverified');
  let title: string;
  switch (volumeRemoval.kind) {
    case 'removed':
      title = volumeRemoval.volume
        ? t(review ? 'projects.deployments.review.namedVolumeWillRemove' : 'projects.deployments.review.namedVolumeRemoved', volumeRemoval.volume)
        : t(review ? 'projects.deployments.review.railwayVolumeWillRemove' : 'projects.deployments.review.railwayVolumeRemoved');
      break;
    case 'kept':
      title = t(review ? 'projects.deployments.review.railwayVolumeWillKeep' : 'projects.deployments.review.railwayVolumeKept',
        { count: volumeRemoval.otherEnvironments });
      break;
    case 'unchecked':
      title = unverifiedCreation?.name ?? preservedReason ?? t('projects.deployments.review.railwayVolumeUnchecked');
      break;
    case 'kept-unchecked':
      title = unverifiedCreation?.name ?? preservedReason ?? t('projects.deployments.review.railwayVolumeKeptUnchecked');
      break;
  }
  return { title, preservedReason, unverifiedCreation, url: volumeRemoval.kind === 'kept' ? volumeRemoval.url : unverifiedCreation?.url };
}

/** Present the provider's storage consequence before approval and its observed outcome on the receipt. */
export function DeploymentVolumeRemovalFact({ phase, volumeRemoval, serverId, accountId, testID }: VolumeRemovalFactProps) {
  const fact = describeDeploymentVolumeRemoval({ phase, volumeRemoval });
  if (!fact) return null;
  const { title, preservedReason, unverifiedCreation, url } = fact;
  const open = url ? () => requestOpenExternalUrl(url, {
    serverId: serverId ?? undefined, expectedAccountId: accountId,
  }) : undefined;
  const subtitle = unverifiedCreation?.name ? preservedReason : open ? t('projects.deployments.review.railwayVolumeOpen') : undefined;
  return <ItemGroup title={t('projects.deployments.factData')}>
    <Item title={title} titleLines={0} mode={open ? undefined : 'info'}
      testID={open ? `${testID}.open` : testID} onPress={open}
      subtitle={subtitle} />
  </ItemGroup>;
}
