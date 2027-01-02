import * as React from 'react';
import { View } from 'react-native';
import type { RegistryItemV1 } from '@happier-dev/protocol/registries';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { PortableCrewContents } from '@/components/settings/crews/PortableCrewContents';
import {
  isStoreArtifactPayload, isStoreExactDocumentPayload, openStoreCrewCopy, openStorePayloadPreview,
} from '@/components/store/catalog/storePayloadPreview';
import { StorePayloadPreview } from '@/components/store/catalog/StorePayloadPreviewView';
import { showStoreAssetPackComparison } from '@/components/store/StoreAssetPackComparison';
import { StoreListingDetails } from '@/components/store/StoreListingDetails';
import { StoreListingMediaGallery } from '@/components/store/StoreListingGallery';
import { StoreListingByline } from '@/components/store/community/StoreListingByline';
import { StoreListingVersionRow } from '@/components/store/community/StoreListingVersionRow';
import { showTextComparison } from '@/components/ui/code/diff/TextComparisonModal';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
  readCommunityIndexReportedListing, type CommunityIndexReportedListingV1,
} from '@/sync/ops/home/communityIndexModerationOperations';
import type { HomeGovernanceQueryOutcome } from '@/sync/ops/home/homeGovernanceActionExecution';
import { t } from '@/text';

import { HomeActivityRow } from './HomeAdministrationActivityScreen';
import { homeAdministrationTargetActivityPath } from './homeAdministrationRoutes';
import { homeGovernanceFailureNotice } from './homeGovernanceLabels';

async function versionText({ summary, payload }: RegistryItemV1) {
  if (isStoreArtifactPayload(payload) || isStoreExactDocumentPayload(payload)) {
    const preview = await openStorePayloadPreview(payload, summary.title);
    if (preview) return preview.exactText;
  }
  return JSON.stringify(payload, null, 2);
}

function ListingPreview({ item, lifetime }: Readonly<{
  item: RegistryItemV1 | null;
  lifetime: ServerAccountScopeLifetime;
}>) {
  if (item) {
    const { payload, summary } = item;
    if (payload.kind === 'asset' || isStoreArtifactPayload(payload) || isStoreExactDocumentPayload(payload)) {
      return <Item title={null} showChevron={false} mode="info" accessoryLayout="stacked" rightElement={
        <StorePayloadPreview
          payload={payload}
          title={summary.title}
          exact
          exactLabel={t('tools.agentTeamView.content')}
          bounded
        />
      } />;
    }
    const crew = openStoreCrewCopy(payload);
    if (crew) return <PortableCrewContents copy={crew} scope={lifetime.scope} testID="home-community-report-crew" />;
  }
  return <Item title={t('capabilities.store.community.listing.previewUnavailable')} mode="info" showChevron={false} />;
}

export function useCommunityReportListing(
  lifetime: ServerAccountScopeLifetime | null | undefined,
  reportId: string,
  readAt: number | null,
) {
  const ordinaryRead = React.useRef<AbortController | null>(null);
  const [attempt, readAgain] = React.useReducer((count: number) => count + 1, 0);
  const [result, setResult] = React.useState<HomeGovernanceQueryOutcome<CommunityIndexReportedListingV1> | null>(null);

  const retry = React.useCallback(() => {
    setResult(null);
    readAgain();
  }, []);
  const applyComparisonRead = useEventCallback((listing: CommunityIndexReportedListingV1, startedAt: AbortController | null) => {
    if (!lifetime?.isCurrent()) return;
    // A background read that began after Compare has newer facts, or is about to.
    if (ordinaryRead.current !== startedAt && result?.kind !== 'failed') return;
    const previous = result?.kind === 'succeeded' ? result.value : undefined;
    const previousKeys = previous?.preview?.listingDetails?.galleryKeys;
    const nextKeys = listing.preview?.listingDetails?.galleryKeys;
    ordinaryRead.current?.abort();
    setResult({ kind: 'succeeded', value: { ...listing, gallery: previous?.gallery } });
    if (JSON.stringify(previousKeys ?? []) !== JSON.stringify(nextKeys ?? [])) readAgain();
  });

  React.useLayoutEffect(() => { setResult(null); }, [lifetime, reportId]);
  React.useEffect(() => {
    if (!lifetime) return;
    const controller = new AbortController();
    ordinaryRead.current = controller;
    const isCurrent = () => !controller.signal.aborted && lifetime.isCurrent();
    function settle(outcome: HomeGovernanceQueryOutcome<CommunityIndexReportedListingV1>) {
      if (isCurrent()) setResult(outcome);
    }
    void readCommunityIndexReportedListing({ scope: lifetime.scope, reportId, signal: controller.signal, isCurrent }).then(
      settle,
      () => settle({ kind: 'failed', failure: { kind: 'unknown', code: null, retryable: true } }),
    );
    return () => {
      controller.abort();
      ordinaryRead.current = null;
    };
  }, [lifetime, reportId, attempt, readAt]);
  /** Called as Compare starts; its answer updates the listing unless a newer background read began meanwhile. */
  const beginComparisonRead = React.useCallback(() => {
    const startedAt = ordinaryRead.current;
    return (listing: CommunityIndexReportedListingV1) => applyComparisonRead(listing, startedAt);
  }, [applyComparisonRead]);
  return { result, retry, beginComparisonRead };
}

export function CommunityReportListing({ lifetime, reportId, result, retry, beginComparisonRead }: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  reportId: string;
  result: ReturnType<typeof useCommunityReportListing>['result'];
  retry: () => void;
  beginComparisonRead: ReturnType<typeof useCommunityReportListing>['beginComparisonRead'];
}>) {
  const router = useRouter();
  const compareRequest = React.useRef<AbortController | null>(null);
  const comparisonModal = React.useRef<string | null>(null);

  React.useLayoutEffect(() => () => {
    compareRequest.current?.abort();
    if (comparisonModal.current) Modal.hide(comparisonModal.current);
    comparisonModal.current = null;
  }, [lifetime, reportId]);

  async function compare(compareVersion: string) {
    compareRequest.current?.abort();
    const controller = new AbortController();
    compareRequest.current = controller;
    const applyComparisonRead = beginComparisonRead();
    const isCurrent = () => !controller.signal.aborted && lifetime.isCurrent();
    try {
      const outcome = await readCommunityIndexReportedListing({
        scope: lifetime.scope, reportId, compareVersion, signal: controller.signal, isCurrent,
      });
      if (!isCurrent()) return;
      if (outcome.kind === 'failed') {
        void Modal.alertAsync(t('common.error'), homeGovernanceFailureNotice(outcome.failure, { effect: 'read' }).body);
        return;
      }
      applyComparisonRead(outcome.value);
      const { preview, comparison } = outcome.value;
      if (!preview || !comparison) {
        void Modal.alertAsync(t('common.error'), t('capabilities.store.community.listing.previewUnavailable'));
        return;
      }
      const title = preview.summary.title;
      const subtitle = `${comparison.summary.version} → ${preview.summary.version}`;
      if (comparison.payload.kind === 'asset' && preview.payload.kind === 'asset') {
        comparisonModal.current = showStoreAssetPackComparison({ older: comparison.payload, newer: preview.payload, title, subtitle });
        return;
      }
      const [oldText, newText] = await Promise.all([versionText(comparison), versionText(preview)]);
      if (!isCurrent()) return;
      comparisonModal.current = showTextComparison({
        oldText,
        newText,
        filePath: title,
        subtitle,
      });
    } catch {
      if (isCurrent()) void Modal.alertAsync(t('common.error'), t('capabilities.store.community.listing.previewUnavailable'));
    } finally {
      if (compareRequest.current === controller) compareRequest.current = null;
    }
  }

  if (!lifetime.isCurrent()) return null;
  if (!result || result.kind === 'failed') {
    return <ItemGroup>
      <ItemLoadStateRows
        accessibilityLabel={t('homeGovernance.loading')}
        state={result ? {
          kind: 'failed',
          reason: homeGovernanceFailureNotice(result.failure, { effect: 'read' }).body,
          onRetry: result.failure.retryable ? retry : undefined,
        } : { kind: 'loading' }}
        rows={2}
      />
    </ItemGroup>;
  }

  const { value: listing } = result;
  const status = listing.status === 'restricted' || listing.status === 'withdrawn' || listing.status === 'live'
    ? t(`capabilities.store.community.mine.status.${listing.status}`) : undefined;
  const summary = listing.preview?.summary;
  const currentVersion = summary?.version;
  const details = listing.preview?.listingDetails;
  const now = Date.now();
  return <>
    <ItemGroup title={t('common.preview')} description={status}>
      {summary ? <Item
        testID="home-community-report-summary"
        title={summary.title}
        subtitle={summary.description}
        subtitleLines={0}
        showChevron={false}
        mode="info"
        accessoryLayout="stacked"
        rightElement={<StoreListingByline summary={summary} follow={null} showLikes />}
      /> : null}
      <ListingPreview item={listing.preview} lifetime={lifetime} />
      {listing.gallery?.length || details && (details.markdownDescription.trim() || details.tags.length > 0) ? (
        <Item title={null} showChevron={false} mode="info" accessoryLayout="stacked" rightElement={
          <View>
            {listing.gallery ? <StoreListingMediaGallery media={listing.gallery} /> : null}
            <StoreListingDetails details={details} />
          </View>
        } />
      ) : null}
    </ItemGroup>
    {listing.versions.length > 0 ? (
      <ItemGroup testID="home-community-report-versions" title={t('capabilities.store.community.mine.versionsTitle')}>
        {listing.versions.map(version => (
          <StoreListingVersionRow
            key={version.version}
            testID={`home-community-report-version:${version.version}`}
            current={currentVersion === version.version}
            version={version}
            onCompare={currentVersion && currentVersion !== version.version ? () => { void compare(version.version); } : undefined}
          />
        ))}
      </ItemGroup>
    ) : null}
    <ItemGroup title={t('homeGovernance.communityReports.history')}>
      {listing.history.items.map(event => <HomeActivityRow key={event.id} event={event} now={now} scope={lifetime.scope} />)}
      {listing.history.items.length === 0 ? (
        <Item title={t('homeGovernance.activity.emptyTitle')} mode="info" showChevron={false} />
      ) : null}
      {listing.history.nextCursor ? (
        <Item
          testID="home-community-report-history"
          icon={<Icon name="clock" />}
          title={t('homeGovernance.activity.showOlder')}
          onPress={() => router.push(homeAdministrationTargetActivityPath(lifetime.scope.serverId, listing.id))}
        />
      ) : null}
    </ItemGroup>
  </>;
}
