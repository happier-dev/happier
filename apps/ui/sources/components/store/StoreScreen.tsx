import * as React from 'react';

import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useStoreProjectScope } from '@/components/settings/plugins/model/useStoreProjectScope';
import { StoreMachineSelectionProvider } from '@/components/settings/plugins/model/useStoreMachineScope';
import { PluginSurfaceProjectionDemand } from '@/components/plugins/surfaces/PluginSurfaceProjectionDemand';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';

import {
  StoreCategoryPage,
  StoreDiscoverPage,
  StoreJobPage,
  StoreJobsPage,
} from './discover/StoreDiscoverPages';
import type { StoreDirectoryKind } from './StoreKindPage';
import { StoreKindSurface } from './StoreKindSurface';
import { STORE_BROWSE_KIND_ORDER } from './catalog/storeKinds';

const LazyPluginSettingsHomeScreen = retryableLazy(() => import('@/components/settings/plugins/PluginSettingsHomeScreen'));
const LazyStoreKindPage = retryableLazy(() => import('./StoreKindPage').then((m) => ({ default: m.StoreKindPage })));
const LazyStoreSearchPage = retryableLazy(() => import('./StoreSearchPage').then((m) => ({ default: m.StoreSearchPage })));
const LazyStoreSoftwarePage = retryableLazy(() => import('./StoreSoftwarePage').then((m) => ({ default: m.StoreSoftwarePage })));
const LazyInstalledPage = retryableLazy(() => import('./inventory/InstalledPage').then((m) => ({ default: m.InstalledPage })));
const LazyStoreUpdatesScreen = retryableLazy(() => import('./updates/StoreUpdatesScreen').then((m) => ({ default: m.StoreUpdatesScreen })));
const LazyStoreMyListingsScreen = retryableLazy(() => import('./community/StoreMyListingsScreen').then((m) => ({ default: m.StoreMyListingsScreen })));

const DIRECTORY_KINDS = STORE_BROWSE_KIND_ORDER.filter(kind => kind !== 'software' && kind !== 'plugin');
function isDirectoryKind(kind: unknown): kind is StoreDirectoryKind {
  return typeof kind === 'string' && DIRECTORY_KINDS.some(candidate => candidate === kind);
}

/**
 * The app Store destination's one page dispatcher (`/plugins?view=…`). Discover is the default page.
 *
 * Mount points by owner (S40-UI lanes): Discover, Browse by job, a job and a category belong here (S40-UI-A).
 * Kind pages and search are S40-UI-B's and the Plugins kind still opens the existing Plugins page
 * (S40-UI-B recomposes it); `view=installed` is S50-UI's Installed. A legacy `?plugin=` deep link and `view=browse` keep that page.
 */
export const StoreScreen = React.memo(function StoreScreen() {
  const presented = useLayoutPresentationActive();
  const accountScope = useAccountSettingsScope();
  const params = useLocalSearchParams<{
    view?: string;
    job?: string;
    category?: string;
    catalogSource?: string;
    kind?: string;
    plugin?: string;
    listing?: string;
    listingDestination?: string;
  }>();
  const { project } = useStoreProjectScope();
  const view = typeof params.view === 'string' ? params.view : undefined;
  const discover = view === 'discover' || (view === undefined && params.plugin === undefined);
  const catalogSourceId = params.catalogSource === undefined ? undefined
    : typeof params.catalogSource === 'string' && params.catalogSource.trim() ? params.catalogSource : null;
  let page: React.ReactElement;
  let hasOwnProjectionDemand = false;
  if (discover) {
    page = <StoreDiscoverPage project={project} storeRoot={view === undefined} />;
    hasOwnProjectionDemand = true;
  } else if (view === 'kind' && params.kind === 'software')
    page = <LazyStoreSoftwarePage presented={presented} />;
  else if (view === 'kind' && typeof params.kind === 'string' && (params.kind === 'app' || !isDirectoryKind(params.kind) && params.kind !== 'plugin'))
    page = <StoreKindSurface kind={params.kind} mode="browse" presented={presented} />;
  else if (view === 'kind' && isDirectoryKind(params.kind)) {
    page = <LazyStoreKindPage kind={params.kind} presented={presented} />;
    hasOwnProjectionDemand = true;
  } else if (view === 'search') {
    page = <LazyStoreSearchPage presented={presented} />;
    hasOwnProjectionDemand = true;
  // Installed is every kind Happier manages (S50-UI); Settings → Plugins keeps the plugin-only list.
  } else if (view === 'installed') page = <LazyInstalledPage projectKey={project?.projectKey ?? null} />;
  else if (view === 'updates') page = <LazyStoreUpdatesScreen />;
  else if (view === 'mine') page = <LazyStoreMyListingsScreen
    slug={typeof params.listing === 'string' && params.listing ? params.listing : null}
    destinationId={params.listingDestination === undefined ? undefined : typeof params.listingDestination === 'string' ? params.listingDestination : ''}
  />;
  else if (view === 'jobs') {
    page = <StoreJobsPage />;
    hasOwnProjectionDemand = true;
  } else if (view === 'job' && typeof params.job === 'string') {
    page = <StoreJobPage jobId={params.job} catalogSourceId={catalogSourceId} />;
    hasOwnProjectionDemand = true;
  } else if (view === 'category' && typeof params.category === 'string') {
    page = <StoreCategoryPage categoryId={params.category} catalogSourceId={catalogSourceId} />;
    hasOwnProjectionDemand = true;
  } else page = <LazyPluginSettingsHomeScreen />;

  return <>
    {hasOwnProjectionDemand ? null : <PluginSurfaceProjectionDemand accountScope={accountScope} enabled={presented} />}
    <StoreMachineSelectionProvider presented={presented} accountScope={accountScope}>
      {discover ? page : <React.Suspense fallback={<SkeletonRows rows={5} accessibilityLabel={t('common.loading')} />}>{page}</React.Suspense>}
    </StoreMachineSelectionProvider>
  </>;
});
