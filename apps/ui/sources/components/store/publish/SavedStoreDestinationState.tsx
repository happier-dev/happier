import * as React from 'react';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';

import { useConnectHappierCloud } from '@/components/account/auth/useHappierCloudSuggestion';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { homeAdministrationFeaturesPath, homeAdministrationHappierCloudPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useHomeGovernanceViewerAccess } from '@/hooks/home/useHomeGovernanceSnapshot';
import { describeRegistrySourceFailure } from '@/registries/describeRegistrySourceStatus';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { SavedStoreDestination } from './useStorePublishDestinations';

type SavedStoreDestinationStateProps = Readonly<{
  saved: SavedStoreDestination;
  scope: ServerAccountScope;
  onClose?: () => void;
}>;

/** Inside the chosen destination, on its title's edge: why the Store this item is listed on can't be used now, and the one way on. */
export function SavedStoreDestinationState(props: SavedStoreDestinationStateProps) {
  return <HappierBodyEdgeContext.Provider value><DestinationState {...props} /></HappierBodyEdgeContext.Provider>;
}

function DestinationState({ saved, scope, onClose }: SavedStoreDestinationStateProps) {
  const router = useRouter();
  const openAccountSettings = useConnectHappierCloud(onClose);
  const managesHome = useHomeGovernanceViewerAccess(scope)?.access.capabilities.manageHomeSettings === true;
  if (saved.problem === 'checking') {
    return <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} accessibilitySemantics="status" />;
  }
  const openHomeSettings = () => {
    onClose?.();
    router.push(saved.onHome ? homeAdministrationFeaturesPath(scope.serverId) : homeAdministrationHappierCloudPath(scope.serverId));
  };
  const { title, action } = {
    unreachable: { title: describeRegistrySourceFailure(null, saved.unreachable), action: { label: t('common.retry'), onPress: saved.retry } },
    off: { title: t('capabilities.store.community.publish.errors.not_found'),
      action: managesHome ? { label: t('modals.openSettings'), onPress: openHomeSettings } : undefined },
    notOpen: { title: t('capabilities.store.startHere.publishNotOpen'), action: undefined },
    signedOut: { title: t('capabilities.store.community.publish.signInToPublish', { name: saved.label }),
      action: { label: t('modals.openSettings'), onPress: openAccountSettings } },
  }[saved.problem];
  return <SurfaceStateCard
    kind={saved.problem === 'unreachable' ? 'error' : 'warning'}
    size="line"
    testID="store.publish.failure"
    title={title}
    action={action ? { ...action, testID: 'store.publish.destination.recover' } : undefined}
  />;
}
