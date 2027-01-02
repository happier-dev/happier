import { StoreListingVersionRow } from './StoreListingVersionRow';
import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { List } from '@happier-dev/plugin-ui/components';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { storePublishArtifactKindsForRegistryKindV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { isArtifactInventoryLoaded, isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useShallow } from 'zustand/react/shallow';
import { stripMarkdown } from '@happier-dev/protocol/messages/markdownPlainText';
import type {
  CommunityIndexMetadataPatchV1,
  RegistryKindV1,
} from '@happier-dev/protocol/registries';

import { registrySourceFailureLine } from '@/registries/describeRegistrySourceStatus';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RegistrySourcesUnavailable } from '@/components/capabilities/add/RegistrySourcesUnavailable';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { Modal } from '@/modal';
import {
  readMyCommunityListings,
  storeListingGalleryImageUrl,
  storePublishDestinationIndexUrl,
  storePublishDestinationForListing,
  updateCommunityListingMetadata,
  withdrawCommunityListing,
  type CommunityIndexPublisherFailure,
  type StorePublishDestination,
} from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { useDeviceType } from '@/utils/platform/responsive';

import { StoreItemMark } from '../catalog/StoreItemMark';
import { storeListingCategoryLabel, storeListingKindWord } from '../catalog/storeKindCopy';
import { StoreListingCategoryField } from '../publish/StoreListingCategoryField';
import { STORE_KIND_ORDER, type StoreKind } from '../catalog/storeKinds';
import {
  readStoreListingTags,
  readStorePublishLicence,
  STORE_PUBLISH_LICENCES,
  storePublishFailureMessage,
  storePublishLicenceName,
  type StorePublishDraft,
  type StorePublishLicence,
  readArtifactPublishedAs,
} from '../publish/storePublication';
import { alertStorePreparationFailure } from '../publish/alertStorePreparationFailure';
import { StoreListingGalleryField } from '../publish/StoreListingGalleryField';
import { storeGalleryMetadata, type StoreListingGallery } from '../publish/storeListingGallery';
import { heldCopyScope } from './useHeldStoreCopy';
import { SavedStoreDestinationState } from '../publish/SavedStoreDestinationState';
import { useStorePublishDestinations } from '../publish/useStorePublishDestinations';
import { showStoreAppealSheet } from './StoreAppealSheet';
import { StorePublishedListingActions, usePublishedListingTarget } from './StorePublishedListingActions';

type MyListing = Extract<
  Awaited<ReturnType<typeof readMyCommunityListings>>,
  Readonly<{ ok: true }>
>['value']['listings'][number];
type ListingStatus = MyListing['status'];
type NavigationHref = Parameters<ReturnType<typeof useRouter>['push']>[0];

const HEADER_MARK_PX = 40;
const updatedDate = Object.freeze({ day: 'numeric', month: 'short' } as const);
const LIST_LAYOUT = {
  estimatedRowHeight: HAPPIER_COLLECTION_LIST_METRICS.catalogRow.minHeight,
};
function asStoreKind(kind: RegistryKindV1): StoreKind | null {
  return STORE_KIND_ORDER.find((candidate) => candidate === kind) ?? null;
}

function ListingMark(props: Readonly<{ listing: MyListing; size: number }>) {
  const { theme } = useUnistyles();
  const { kind } = props.listing;
  const storeKind = asStoreKind(kind);
  if (storeKind)
    return (
      <StoreItemMark
        facts={{ kind: storeKind, title: props.listing.title, listing: true }}
        size={props.size}
      />
    );
  return (
    <Icon
      name="squares-four"
      size={Math.min(props.size, ICON_SIZE.md)}
      color={theme.colors.text.secondary}
    />
  );
}

/** The newest version is the one the listing serves. */
function currentVersion(listing: MyListing) {
  return listing.versions.reduce<MyListing['versions'][number] | null>(
    (latest, version) =>
      latest === null || version.createdAt > latest.createdAt
        ? version
        : latest,
    null,
  );
}

/** A live listing's picture has a public address; a restricted one's comes with its owner's read. */
function listingImageUri(destination: StorePublishDestination, listing: MyListing, key: string): string | undefined {
  if (listing.status === 'live') return storeListingGalleryImageUrl(destination, listing.slug, key);
  const media = listing.restrictedGallery?.find(candidate => candidate.key === key);
  return media && `data:${media.mediaType};base64,${media.contentBase64}`;
}

function StatusBadge(
  props: Readonly<{ status: ListingStatus; testID: string }>,
) {
  const label = t(`capabilities.store.community.mine.status.${props.status}`);
  // Live is the quiet default; only a state that needs the publisher speaks.
  if (props.status === 'live')
    return (
      <StatusPill
        testID={props.testID}
        variant="neutral"
        chrome="plain"
        hideDot
        label={label}
      />
    );
  return (
    <StatusPill
      testID={props.testID}
      variant={props.status === 'restricted' ? 'danger' : 'neutral'}
      hideDot
      label={label}
    />
  );
}

type OwnedListing = Readonly<{
  destination: StorePublishDestination;
  listing: MyListing;
  refreshFailure: CommunityIndexPublisherFailure | null;
}>;
const NO_DESTINATIONS: readonly StorePublishDestination[] = [];

type ListingsState = Readonly<{
  destinations: readonly StorePublishDestination[];
  slug: string | null;
  listings: readonly OwnedListing[] | null;
  failure: CommunityIndexPublisherFailure | null;
  loading: boolean;
}>;

function listingKey({ destination, listing }: OwnedListing): string {
  return JSON.stringify([destination.id, listing.slug]);
}

/** Read once per destination on open. Mutations patch the addressed listing in the held results. */
function useMyListings(destinations: readonly StorePublishDestination[], slug: string | null) {
  const [state, setState] = React.useState<ListingsState>();
  const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
  const reading = React.useRef(false);
  React.useEffect(() => {
    if (destinations.length === 0) return;
    const request = new AbortController();
    reading.current = true;
    setState(current => ({
      destinations,
      slug,
      listings: current?.destinations === destinations && current.slug === slug ? current.listings : null,
      failure: null,
      loading: true,
    }));
    void Promise.all(destinations.map(async destination => ({
      destination, result: await readMyCommunityListings(destination, { slug, includeGallery: true, signal: request.signal }),
    }))).then(results => {
      if (request.signal.aborted) return;
      reading.current = false;
      setState(current => {
        const listings = results.flatMap(({ destination, result }): OwnedListing[] => result.ok
          ? result.value.listings.map(listing => ({ destination, listing, refreshFailure: null }))
          : current?.listings?.filter(row => row.destination === destination)
            .map(row => ({ ...row, refreshFailure: result })) ?? []);
        const failure = results.find(({ result }) => !result.ok)?.result;
        return {
          destinations,
          slug,
          listings: listings.length > 0 || results.some(({ result }) => result.ok) ? listings : null,
          failure: failure && !failure.ok ? failure : null,
          loading: false,
        };
      });
    });
    return () => {
      request.abort();
      reading.current = false;
    };
  }, [attempt, destinations, slug]);
  const patch = React.useCallback((entry: OwnedListing, change: (listing: MyListing) => MyListing) => {
    const key = listingKey(entry);
    setState(current => current?.destinations === destinations && current.slug === slug ? {
      ...current,
      listings: current.listings?.map(row => listingKey(row) === key ? { ...row, listing: change(row.listing) } : row) ?? null,
    } : current);
    // An answer asked for before this change would put the old listing back.
    if (reading.current) retry();
  }, [destinations, slug]);
  const held = state?.destinations === destinations && state.slug === slug ? state : null;
  return { listings: held?.listings ?? null, failure: held?.failure ?? null, loading: held?.loading ?? destinations.length > 0, reload: retry, patch };
}

/** My listings reads from the Index that owns the listing, including a connected service. */
export function StoreMyListingsScreen(
  props: Readonly<{ slug: string | null; destinationId?: string }>,
): React.ReactNode {
  const scope = useAccountSettingsScope();
  const { destinations, loading, communityRefusal, refreshCommunity, saved } = useStorePublishDestinations(scope, true, props.destinationId);
  const exact = props.destinationId !== undefined;
  const destination = saved?.destination;
  const lastExactRequest = React.useRef(NO_DESTINATIONS);
  const previous = lastExactRequest.current[0];
  const exactRequest = !destination ? NO_DESTINATIONS
    : previous?.id === destination.id
      && areServerAccountScopesEqual(previous.scope, destination.scope)
      && storePublishDestinationIndexUrl(previous) === storePublishDestinationIndexUrl(destination)
      && (destination.kind !== 'account_service' || previous.kind === 'account_service' && previous.publisherSubject === destination.publisherSubject)
      ? lastExactRequest.current
      : [destination];
  React.useLayoutEffect(() => {
    lastExactRequest.current = exactRequest;
  }, [exactRequest]);
  const requested = exact ? exactRequest : loading ? NO_DESTINATIONS : destinations;
  const mine = useMyListings(requested, props.slug);
  const router = useRouter();
  const go = React.useCallback(
    (href: string) => {
      router.push(href as NavigationHref);
    },
    [router],
  );
  const phone = useDeviceType() === 'phone';
  const matches = mine.listings?.filter(row => row.listing.slug === props.slug);
  const entry = matches?.length === 1 ? matches[0] : matches?.find(row => row.destination.kind === 'home');

  const showCommunityOutage = !exact && communityRefusal === 'unreachable'
    && (requested.length === 0 || (props.slug === null && props.destinationId === undefined));

  const hasListings = (mine.listings?.length ?? 0) > 0;
  let body: React.ReactNode;
  if (requested.length === 0 && saved && scope && (exact || saved.problem === 'unreachable' || saved.problem === 'checking'))
    body = <SavedStoreDestinationState saved={saved} scope={scope} />;
  else if (exact && requested.length === 0)
    body = (
      <SurfaceStateCard
        testID="store.mine.unavailable"
        size="page"
        kind="unavailable"
        title={t('capabilities.store.community.publish.errors.listing_unavailable')}
      />
    );
  else if (requested.length === 0 && !loading)
    body = showCommunityOutage ? null : (
      <SurfaceStateCard
        testID="store.mine.unavailable"
        size="page"
        kind="unavailable"
        title={t(communityRefusal === 'notOpen' ? 'capabilities.store.startHere.publishNotOpen' : 'capabilities.store.community.publish.errors.not_found')}
      />
    );
  else if (mine.failure && (mine.listings === null || (props.slug === null && !hasListings)))
    body = (
      <SurfaceStateCard
        testID="store.mine.failed"
        size="page"
        kind="error"
        title={t('capabilities.store.community.mine.loadFailed')}
        reason={storePublishFailureMessage(mine.failure, props.slug === null ? undefined : 'listing')}
        action={{
          label: t('capabilities.store.retry'),
          onPress: () => void mine.reload(),
          testID: 'store.mine.retry',
        }}
      />
    );
  else if (mine.listings === null) body = null;
  else if (props.slug !== null)
    return entry ? (
      <ListingBack>
        <ListingDetail
          key={listingKey(entry)}
          destination={entry.destination}
          listing={entry.listing}
          refreshFailure={entry.refreshFailure}
          refreshing={mine.loading}
          onChange={(change) => mine.patch(entry, change)}
          reload={mine.reload}
        />
      </ListingBack>
    ) : (
      <ItemList pageColumn="wide" testID="store.mine.detail">
        <PageContentColumn>
          <SurfaceStateCard
            testID="store.mine.detail.missing"
            size="page"
            kind="unavailable"
            title={t('capabilities.store.community.publish.errors.listing_unavailable')}
          />
        </PageContentColumn>
      </ItemList>
    );
  else if (mine.listings.length === 0)
    body = showCommunityOutage ? null : (
      <SurfaceStateCard
        testID="store.mine.empty"
        size="page"
        kind="empty"
        replacesContent
        title={t('capabilities.store.community.mine.empty')}
        reason={t('capabilities.store.community.mine.emptyHint')}
      />
    );
  else
    body = (
      <ItemGroup surface="none" testID="store.mine.list">
        {phone ? null : <ListingColumnHeads />}
        <List
          testID="store.mine.rows"
          items={mine.listings}
          keyForItem={listingKey}
          pageLayout={LIST_LAYOUT}
          renderItem={(row) => (
            <ListingRow
              destination={row.destination}
              listing={row.listing}
              destinationLabel={destinations.length > 1 ? row.destination.label : undefined}
              onAppealed={mine.reload}
              onWithdrawn={() => mine.patch(row, held => ({ ...held, status: 'withdrawn' }))}
              onOpen={() =>
                go(
                  buildPluginsHomeRoute('app', {
                    view: 'mine',
                    listing: row.listing.slug,
                    listingDestination: row.destination.id,
                  }),
                )
              }
            />
          )}
        />
      </ItemGroup>
    );

  const restricted =
    mine.listings?.find((row) => row.listing.status === 'restricted') ?? null;
  return (
    <CorePluginUiPresentationScope>
      <ItemList
        pageColumn="wide"
        keyboardShouldPersistTaps="handled"
        testID="store.mine"
      >
        <PageContentColumn>
          <PageHeader
            testID="store.mine.header"
            title={t('capabilities.store.community.mine.title')}
            alwaysShowTitle
            description={t('capabilities.store.community.mine.subtitle')}
            // What can be published is one of the person's own things: its Share holds Publish to Store.
            primaryAction={requested.length === 0 ? undefined : {
              testID: 'store.mine.publish',
              title: t('capabilities.store.community.mine.publishListing'),
              icon: 'plus',
              presentation: 'secondary',
              onPress: () => go('/artifacts'),
            }}
          />
          {mine.listings === null && ((!exact && loading) || mine.loading) && !mine.failure ? (
            <ItemGroup surface="none" testID="store.mine.loading">
              <SkeletonRows rows={3} accessibilityLabel={t('common.loading')} />
            </ItemGroup>
          ) : null}
          {showCommunityOutage ? (
            <View style={styles.inset}>
              <RegistrySourcesUnavailable
                testID="store.mine.unavailable"
                size={requested.length === 0 ? 'page' : 'line'}
                failures={[{
                  key: 'account-service',
                  ...registrySourceFailureLine({}, t('capabilities.store.community.publish.destinationAccountService')),
                  allSources: requested.length === 0,
                  onRetry: refreshCommunity,
                }]}
              />
            </View>
          ) : null}
          {restricted ? (
            <RestrictedNotice destination={restricted.destination} listing={restricted.listing} onAppealed={mine.reload} />
          ) : null}
          {hasListings && mine.failure ? (
            <View style={styles.inset}>
              <SurfaceStateCard
                testID="store.mine.refreshFailed"
                size="line"
                kind="warning"
                title={t('capabilities.store.community.mine.loadFailed')}
                action={{
                  label: t('capabilities.store.retry'),
                  onPress: () => void mine.reload(),
                }}
              />
            </View>
          ) : null}
          {body === null ? null : (
            <View
              style={
                mine.listings === null || mine.listings.length === 0
                  ? styles.inset
                  : null
              }
            >
              {body}
            </View>
          )}
        </PageContentColumn>
      </ItemList>
    </CorePluginUiPresentationScope>
  );
}

/** Asks once, then withdraws; null when the person kept the listing. */
async function withdrawListing(destination: StorePublishDestination, listing: MyListing) {
  const confirmed = await Modal.confirm(
    t('capabilities.store.community.mine.withdrawTitle', { name: listing.title }),
    t('capabilities.store.community.mine.withdrawBody'),
    { confirmText: t('capabilities.store.community.mine.withdraw'), destructive: true },
  );
  return confirmed ? withdrawCommunityListing(destination, listing.slug) : null;
}

/** The wide list's heads, on the rows' own edges: each word stands over its column. */
function ListingColumnHeads() {
  const head = (key: 'listing' | 'status' | 'reports' | 'updated') => (
    <Text variant="meta" emphasis="semiBold" numberOfLines={1} style={styles.quiet}>{t(`capabilities.store.community.mine.columns.${key}`)}</Text>
  );
  return (
    <View style={styles.heads} testID="store.mine.heads">
      <View style={styles.listingHead}>{head('listing')}</View>
      <View style={styles.columns}>
        <View style={styles.statusColumn}>{head('status')}</View>
        <View style={styles.reportsColumn}>{head('reports')}</View>
        <View style={styles.updatedColumn}>{head('updated')}</View>
        <View style={styles.menuColumn} />
      </View>
    </View>
  );
}

function ListingRow(
  props: Readonly<{ destination: StorePublishDestination; listing: MyListing; destinationLabel?: string; onOpen: () => void; onWithdrawn: () => void; onAppealed: () => void }>,
) {
  const { destination, listing } = props;
  const phone = useDeviceType() === 'phone';
  const current = currentVersion(listing);
  const coverUri = listing.cover ? listingImageUri(destination, listing, listing.cover) : undefined;
  const withdrawn = listing.status === 'withdrawn';
  const facts = [props.destinationLabel, t('capabilities.store.community.mine.row', {
    kind: storeListingKindWord(listing.kind),
    version: current?.version ?? '',
    licence: listing.license,
  })].filter(Boolean).join(' · ');
  const status = <StatusBadge status={listing.status} testID={`store.mine.row.${listing.slug}.status`} />;
  const reports = listing.reportCount > 0 ? (
    <Text variant="meta" style={styles.quiet} testID={`store.mine.row.${listing.slug}.reports`}>
      {t('capabilities.store.community.mine.reports', { count: listing.reportCount })}
    </Text>
  ) : null;
  const updated = current ? formatWithCachedDateTimeFormatter(current.createdAt, undefined, updatedDate) : null;
  const withdraw = async () => {
    const result = await withdrawListing(destination, listing);
    if (result === null) return;
    if (result.ok) props.onWithdrawn();
    else Modal.alert(t('common.error'), storePublishFailureMessage(result, 'listing'));
  };
  const actions: ItemAction[] = [
    ...(listing.status === 'restricted' ? [{ id: 'appeal', title: t('capabilities.store.community.mine.appeal'), icon: 'flag' as const,
      onPress: () => showStoreAppealSheet({ destination, slug: listing.slug, onSent: props.onAppealed }) }] : []),
    { id: 'details', title: t('capabilities.store.community.mine.detailsTitle'), icon: 'pencil-simple' as const, onPress: props.onOpen },
    ...(withdrawn ? [] : [{ id: 'withdraw', title: t('capabilities.store.community.mine.withdraw'), icon: 'trash' as const,
      destructive: true, onPress: () => void withdraw() }]),
  ];
  const menu = <ItemRowActions title={listing.title} actions={actions} overflowOnly overflowPhoneSheet={{}}
    overflowTriggerTestID={`store.mine.row.${listing.slug}.more`} />;
  return (
    <Item
      testID={`store.mine.row.${listing.slug}`}
      rowRole="catalogRow"
      density="compact"
      title={listing.title}
      titleLines={0}
      titleStyle={withdrawn ? styles.withdrawn : undefined}
      leadingMedia={
        <View style={[styles.cover, withdrawn ? styles.withdrawn : null]}>
          {coverUri ? <SafeExpoImage source={{ uri: coverUri }} contentFit="cover" style={styles.coverImage} />
            : <ListingMark listing={listing} size={ICON_SIZE.md} />}
        </View>
      }
      subtitle={phone ? (
        <View style={styles.phoneFacts}>
          <Text variant="body" style={styles.quiet}>{facts}</Text>
          <View style={styles.rowFacts}>{status}{reports}</View>
        </View>
      ) : facts}
      // The menu is its own control beside the row's press; the columns open the listing like the row does.
      rightElementOutsidePressable
      rightElement={phone ? menu : (
        <View style={styles.columns}>
          <Pressable style={styles.columns} onPress={props.onOpen} accessible={false} focusable={false} tabIndex={-1}>
            <View style={styles.statusColumn}>{status}</View>
            <View style={styles.reportsColumn}>
              {listing.reportCount > 0 ? (
                <Text variant="body" style={styles.figure} testID={`store.mine.row.${listing.slug}.reports`}>{listing.reportCount}</Text>
              ) : <Text variant="body" style={[styles.figure, styles.none]}>0</Text>}
            </View>
            <View style={styles.updatedColumn}>{updated ? <Text variant="meta" style={styles.quiet}>{updated}</Text> : null}</View>
          </Pressable>
          <View style={styles.menuColumn}>{menu}</View>
        </View>
      )}
      showChevron={false}
      showDivider={false}
      onPress={props.onOpen}
    />
  );
}

/** A restricted listing says why and how to answer, once, above everything else. */
function RestrictedNotice(
  props: Readonly<{ destination: StorePublishDestination; listing: MyListing; onAppealed: () => void }>,
) {
  const { destination, listing } = props;
  return (
    <AttentionBanner
      testID="store.mine.restricted"
      title={t('capabilities.store.community.mine.restrictedTitle', {
        name: listing.title,
      })}
      description={t('capabilities.store.community.mine.restrictedBody', {
        reason:
          listing.restrictionReason ??
          t('capabilities.store.community.listing.restrictedFallback'),
      })}
      action={{
        label: t('capabilities.store.community.mine.appeal'),
        display: 'default',
        onPress: () => showStoreAppealSheet({ destination, slug: listing.slug, onSent: props.onAppealed }),
        testID: 'store.mine.appeal',
      }}
    />
  );
}

type DetailsDraft = StorePublishDraft & { gallery: StoreListingGallery };
type GalleryEdit = (gallery: StoreListingGallery) => StoreListingGallery;
type DetailsEdits = Partial<Omit<DetailsDraft, 'gallery'>> & { gallery?: readonly GalleryEdit[] };

function listingGallery(listing: MyListing): StoreListingGallery {
  return { cover: listing.cover, items: listing.galleryKeys.map(key => ({ key })) };
}

function applyGalleryEdits(gallery: StoreListingGallery, edits?: readonly GalleryEdit[]): StoreListingGallery {
  return edits?.reduce((current, change) => change(current), gallery) ?? gallery;
}

function galleryPatchOf(listing: MyListing, gallery: StoreListingGallery) {
  const { cover, galleryKeys, galleryMedia } = storeGalleryMetadata(gallery);
  return {
    ...(galleryKeys.join('\n') !== listing.galleryKeys.join('\n') ? { galleryKeys } : {}),
    ...(gallery.cover !== listing.cover && cover !== listing.cover ? { cover } : {}),
    ...(galleryMedia ? { galleryMedia } : {}),
  };
}

function draftOf(listing: MyListing): DetailsDraft {
  return {
    title: listing.title,
    summary: listing.summary,
    description: listing.markdownDescription,
    tags: listing.tags.join(', '),
    category: listing.category ?? '',
    gallery: listingGallery(listing),
    ...readStorePublishLicence(listing.license),
    byline: listing.publisherByline,
  };
}

/** Only the fields the person changed; the listing's kind and versions are never part of a details save. */
function patchOf(
  listing: MyListing,
  baseline: DetailsDraft,
  draft: DetailsDraft,
  tags: readonly string[],
): CommunityIndexMetadataPatchV1 | null {
  const patch: {
    -readonly [
      K in keyof CommunityIndexMetadataPatchV1
    ]: CommunityIndexMetadataPatchV1[K];
  } = {};
  const title = draft.title === baseline.title ? listing.title : draft.title.trim();
  if (title !== listing.title) patch.title = title;
  const summary = draft.summary === baseline.summary ? listing.summary : draft.summary.trim();
  if (summary !== listing.summary) patch.summary = summary;
  if (draft.description !== listing.markdownDescription)
    patch.markdownDescription = draft.description;
  if (tags !== listing.tags && (tags.length !== listing.tags.length || tags.some((tag, index) => tag !== listing.tags[index]))) {
    patch.tags = [...tags];
  }
  const category = draft.category === baseline.category ? listing.category : draft.category?.trim() || null;
  if (category !== listing.category) patch.category = category;
  Object.assign(patch, galleryPatchOf(listing, draft.gallery));
  const license = storePublishLicenceName(draft);
  if (license !== listing.license) patch.license = license;
  const byline = draft.byline === baseline.byline ? listing.publisherByline : draft.byline.trim();
  if (byline !== listing.publisherByline) patch.publisherByline = byline;
  if (!title || !license || !byline) return null;
  return Object.keys(patch).length > 0 ? patch : null;
}

type SavePhase =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'saving' }>
  | Readonly<{ kind: 'saved' }>
  | Readonly<{ kind: 'failed'; failure: CommunityIndexPublisherFailure }>;

type ListingDetailEdit = keyof DetailsDraft;

function ListingDetailField({ field, title, summary, editable, expanded, toggle, children }: Readonly<{
  field: ListingDetailEdit;
  title: string;
  /** The saved value at rest (a chip line for Tags); the open editor replaces it. */
  summary?: React.ReactNode;
  editable: boolean;
  expanded: boolean;
  toggle: (field: ListingDetailEdit) => void;
  children?: React.ReactNode;
}>) {
  const action = expanded ? t('common.done') : t('common.edit');
  return (
    <>
      <Item
        title={title}
        subtitle={expanded ? undefined : summary || undefined}
        subtitleLines={2}
        showChevron={false}
        rightElement={editable ? (
          <RoundButton
            size="mini"
            display="ghost"
            title={action}
            accessibilityLabel={`${action} · ${title}`}
            testID={`store.mine.details.edit.${field}`}
            onPress={() => toggle(field)}
          />
        ) : undefined}
      />
      {children}
    </>
  );
}

/**
 * A phone's Back from a listing, to My listings when nothing is behind it. A listing shares the Store's own path, which
 * counts as a main screen, so `usePhoneDestinationBack` would give it none.
 */
function ListingBack(props: Readonly<{ children: React.ReactNode }>) {
  const inheritedBack = useNavigationBackControl();
  const router = useRouter();
  const phone = useDeviceType() === 'phone';
  const pageBack = usePageBackControl('store.mine.detail.back', () =>
    safeRouterBack({
      router,
      fallbackHref: buildPluginsHomeRoute('app', { view: 'mine' }) as NavigationHref,
    }),
  );
  return (
    <NavigationBackChromeProvider control={phone ? pageBack : inheritedBack}>
      {props.children}
    </NavigationBackChromeProvider>
  );
}

/** The version history; its header publishes the next version from the item this Account published. */
function ListingVersions({ destination, listing, reload, children }: Readonly<{
  destination: StorePublishDestination;
  listing: MyListing;
  reload: () => void;
  children: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  const { scope } = destination;
  const kinds = React.useMemo(() => {
    const publishKinds = storePublishArtifactKindsForRegistryKindV1(listing.kind);
    // Design Share records the listing on the live Work, which the Design Action freezes for publication.
    return listing.kind === 'designTemplate' ? [...publishKinds, DESIGN_WORK_ARTIFACT_KIND_V1] : publishKinds;
  }, [listing.kind]);
  const { artifactId, sourceKind, loaded, allRead } = useStorage(useShallow(state => {
    if (!areServerAccountScopesEqual(state.settingsScope, scope)) return { artifactId: null, sourceKind: null, loaded: false, allRead: false };
    const source = Object.values(state.artifacts).find(artifact => {
      const header = artifact.rawHeader;
      if (artifact.access !== 'owner' || !header || typeof header.kind !== 'string' || !kinds.includes(header.kind)) return false;
      const publication = readArtifactPublishedAs(header);
      return publication?.listingId === listing.slug && !!storePublishDestinationForListing([destination], publication);
    });
    return { artifactId: source?.id ?? null, sourceKind: source?.rawHeader?.kind ?? null, loaded: isArtifactInventoryReady(state, kinds), allRead: isArtifactInventoryLoaded(state, kinds) };
  }), heldCopyScope);
  const { failed, retry } = useArtifactInventoryRead(listing.status !== 'withdrawn' && artifactId === null && !loaded, kinds);
  const freeze = React.useRef<AbortController | null>(null);
  const [opening, setOpening] = React.useState(false);
  React.useEffect(() => () => freeze.current?.abort(), []);
  const section = (action: React.ReactNode, note: React.ReactNode) => (
    <ItemGroup
      testID="store.mine.versions"
      title={t('capabilities.store.community.mine.versionsTitle')}
      description={t('capabilities.store.community.mine.versionsHint')}
      action={action}
    >
      {note}
      {children}
    </ItemGroup>
  );
  if (listing.status === 'withdrawn') return section(undefined, null);
  if (!artifactId) {
    if (!loaded && failed) return section(undefined,
      <SurfaceStateCard
        testID="store.mine.source.failed"
        size="line"
        kind="error"
        title={t('artifacts.browser.loadFailedTitle')}
        action={{ label: t('capabilities.store.retry'), testID: 'store.mine.source.retry', onPress: retry }}
      />
    );
    // A locked Work may be the source, so the hint needs every matching item to be readable.
    return section(undefined, allRead && !failed && listing.kind === 'designTemplate' ? (
      <Item mode="info" showChevron={false} testID="store.mine.publishFromRepository"
        title={t('capabilities.store.community.mine.publishFromRepository')} />
    ) : null);
  }
  const openVersion = async () => {
    if (freeze.current) return;
    const controller = new AbortController();
    freeze.current = controller;
    setOpening(true);
    try {
      const [{ showStorePublishSheet }, prepare] = await Promise.all([
        import('../publish/showStorePublishSheet'),
        sourceKind === DESIGN_WORK_ARTIFACT_KIND_V1
          ? import('@/components/sharing/documents/designPreviewShareSubject').then(module => module.prepareDesignStorePreview)
          : import('../publish/freezeArtifactForStore').then(module => module.freezeArtifactForStore),
      ]);
      const frozen = await prepare(scope, artifactId, controller.signal);
      if (controller.signal.aborted) return;
      if (!frozen?.publishedAs || frozen.publishedAs.listingId !== listing.slug
        || !storePublishDestinationForListing([destination], frozen.publishedAs)) {
        Modal.alert(t('common.error'), t('capabilities.store.community.publish.errors.invalid_payload'));
        return;
      }
      showStorePublishSheet({
        scope, name: frozen.name, publication: frozen.publication, publishedAs: frozen.publishedAs,
        destinations: [destination], onPublished: reload,
      });
    } catch (error) {
      if (!controller.signal.aborted) alertStorePreparationFailure(error, () => { void openVersion(); });
    } finally {
      freeze.current = null;
      if (!controller.signal.aborted) setOpening(false);
    }
  };
  return section(
    <RoundButton title={t('capabilities.store.community.publish.newVersion')} testID="store.mine.publishVersion"
      size="small" display="secondary" disabled={opening}
      leading={<Icon name="plus" size={ICON_SIZE.xs} color={theme.colors.text.primary} />}
      onPress={() => void openVersion()} />, null);
}

function ListingDetail(
  props: Readonly<{
    destination: StorePublishDestination;
    listing: MyListing;
    refreshFailure: CommunityIndexPublisherFailure | null;
    refreshing: boolean;
    reload: () => void;
    onChange: (change: (listing: MyListing) => MyListing) => void;
  }>,
) {
  const { destination, listing, refreshFailure, refreshing, reload, onChange } = props;
  const { theme } = useUnistyles();
  const baseline = React.useMemo(() => draftOf(listing), [listing]);
  const [edits, setEdits] = React.useState<DetailsEdits>({});
  // Apply the person’s gallery edits to the latest listing after a refresh.
  const gallery = React.useMemo(
    () => applyGalleryEdits(baseline.gallery, edits.gallery),
    [baseline.gallery, edits.gallery],
  );
  const draft = { ...baseline, ...edits, gallery };
  const [save, setSave] = React.useState<SavePhase>({ kind: 'idle' });
  const [edit, setEdit] = React.useState<ListingDetailEdit | null>(null);
  const toggleEdit = (field: ListingDetailEdit) => setEdit(current => current === field ? null : field);
  const [withdrawFailure, setWithdrawFailure] =
    React.useState<CommunityIndexPublisherFailure | null>(null);
  const update = React.useCallback(
    <K extends keyof Omit<DetailsDraft, 'gallery'>>(key: K, value: DetailsDraft[K]) => {
      setEdits((current) => {
        if (value !== baseline[key]) return { ...current, [key]: value };
        if (!(key in current)) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
      setSave((current) =>
        current.kind === 'saving' ? current : { kind: 'idle' },
      );
    },
    [baseline],
  );
  const updateGallery = React.useCallback((change: GalleryEdit) => {
    setEdits(current => ({ ...current, gallery: [...(current.gallery ?? []), change] }));
    setSave(current => current.kind === 'saving' ? current : { kind: 'idle' });
  }, []);
  const editable = (listing.status === 'live' || listing.status === 'restricted') && save.kind !== 'saving';
  const draftTags = draft.tags === baseline.tags ? listing.tags : readStoreListingTags(draft.tags, listing.tags);
  const patch = patchOf(listing, baseline, draft, draftTags);
  const current = refreshFailure || refreshing ? null : currentVersion(listing);
  const live = listing.status === 'live';
  const listingTarget = usePublishedListingTarget(live && current ? {
    destination, slug: listing.slug, version: current.version, listingKind: listing.kind,
  } : null);
  const storedImageUrl = (key: string) => listingImageUri(destination, listing, key);
  const galleryUnavailable = listing.status === 'restricted'
    && listing.galleryKeys.some(key => !listing.restrictedGallery?.some(media => media.key === key));
  const coverUri = listing.cover ? storedImageUrl(listing.cover) : undefined;
  const rowEditProps = (field: ListingDetailEdit) => ({ field, editable, expanded: edit === field, toggle: toggleEdit });
  const textField = (field: 'title' | 'summary' | 'tags', summary?: React.ReactNode) => {
    const title = t(`capabilities.store.community.publish.${field}Label`);
    return <ListingDetailField key={field} {...rowEditProps(field)} title={title} summary={summary ?? draft[field] ?? undefined}>
      {edit === field ? (
        <Item title={null} showChevron={false} accessoryLayout="stacked" rightElement={
          <FieldTextInput
            testID={`store.mine.details.${field}`}
            value={draft[field] ?? ''}
            multiline={field === 'summary'}
            growWithText={field === 'summary'}
            autoCapitalize={field === 'tags' ? 'none' : undefined}
            editable={editable}
            accessibilityLabel={title}
            onChangeText={value => update(field, value)}
          />
        } />
      ) : null}
    </ListingDetailField>;
  };
  const tagChips = draftTags.length === 0 ? undefined : (
    <View style={styles.tags} testID="store.mine.details.tagChips">
      {draftTags.map(tag => <StatusPill key={tag} variant="neutral" hideDot labelVariant="phrase" label={tag} />)}
    </View>
  );
  const versions = [...listing.versions].sort(
    (a, b) => b.createdAt - a.createdAt,
  );

  const saveDetails = async () => {
    if (!patch) return;
    setSave({ kind: 'saving' });
    let submitted = patch;
    let refreshed: MyListing | undefined;
    if (patch.galleryKeys !== undefined) {
      const result = await readMyCommunityListings(destination, { slug: listing.slug, includeGallery: true });
      if (!result.ok) {
        setSave({ kind: 'failed', failure: result });
        return;
      }
      refreshed = result.value.listings.find(row => row.slug === listing.slug);
      if (!refreshed) {
        setSave({ kind: 'failed', failure: { ok: false, code: 'not_found' } });
        return;
      }
      const { galleryKeys: _keys, galleryMedia: _media, cover: _cover, ...metadata } = patch;
      const updatedGallery = applyGalleryEdits(listingGallery(refreshed), edits.gallery);
      const galleryPatch = galleryPatchOf(refreshed, updatedGallery);
      submitted = {
        ...metadata,
        ...galleryPatch,
        ...(galleryPatch.galleryKeys === undefined ? {} : { expectedGalleryKeys: refreshed.galleryKeys }),
      };
    }
    if (Object.keys(submitted).length > 0) {
      const result = await updateCommunityListingMetadata(destination, listing.slug, submitted);
      if (!result.ok) {
        setSave({ kind: 'failed', failure: result });
        return;
      }
    }
    onChange(held => {
      const gallerySource = refreshed ?? held;
      const galleryKeys = submitted.galleryKeys ?? gallerySource.galleryKeys;
      return {
        ...held,
        ...(submitted.title === undefined ? {} : { title: submitted.title }),
        ...(submitted.summary === undefined ? {} : { summary: submitted.summary }),
        ...(submitted.markdownDescription === undefined ? {} : { markdownDescription: submitted.markdownDescription }),
        ...(submitted.tags === undefined ? {} : { tags: submitted.tags }),
        ...(submitted.category === undefined ? {} : { category: submitted.category }),
        cover: submitted.cover === undefined ? gallerySource.cover : submitted.cover,
        galleryKeys,
        ...(held.status === 'restricted' && (refreshed || submitted.galleryKeys !== undefined) ? {
          restrictedGallery: [...(gallerySource.restrictedGallery ?? []), ...(submitted.galleryMedia ?? [])]
            .filter(media => galleryKeys.includes(media.key)),
        } : {}),
        ...(submitted.license === undefined ? {} : { license: submitted.license }),
        ...(submitted.publisherByline === undefined ? {} : { publisherByline: submitted.publisherByline }),
      };
    });
    setEdits({});
    setEdit(null);
    setSave({ kind: 'saved' });
  };

  const withdraw = async () => {
    const result = await withdrawListing(destination, listing);
    if (result === null) return;
    if (!result.ok) {
      setWithdrawFailure(result);
      return;
    }
    setWithdrawFailure(null);
    onChange((held) => ({ ...held, status: 'withdrawn' }));
  };

  const licenceOptions = STORE_PUBLISH_LICENCES.map((id) => ({
    id,
    label: t(`capabilities.store.community.publish.licences.${id}.title`),
  }));
  const status = t(
    `capabilities.store.community.mine.status.${listing.status}`,
  );
  return (
    <CorePluginUiPresentationScope>
      <ItemList
        pageColumn="wide"
        keyboardShouldPersistTaps="handled"
        testID="store.mine.detail"
      >
        <PageContentColumn>
          <PageHeader
            testID="store.mine.detail.header"
            title={listing.title}
            kicker={t('capabilities.store.community.mine.title')}
            alwaysShowTitle
            alwaysShowBack
            actions={listingTarget ? <StorePublishedListingActions target={listingTarget} testIDPrefix="store.mine.detail" /> : undefined}
            leading={
              <PageHeaderMarkSlot>
                {coverUri ? <SafeExpoImage source={{ uri: coverUri }} contentFit="cover"
                  style={styles.detailCover} testID="store.mine.detail.cover" />
                  : <ListingMark listing={listing} size={HEADER_MARK_PX} />}
              </PageHeaderMarkSlot>
            }
            meta={[
              { key: 'status', text: status },
              ...(live ? [{ key: 'destination', text: destination.label }] : []),
              ...(current
                ? [
                    {
                      key: 'version',
                      text: t(
                        'capabilities.store.community.mine.versionLabel',
                        { version: current.version },
                      ),
                    },
                  ]
                : []),
              { key: 'kind', text: storeListingKindWord(listing.kind) },
            ]}
          />
          {listing.status === 'restricted' ? (
            <RestrictedNotice destination={destination} listing={listing} onAppealed={reload} />
          ) : null}
          {refreshFailure ? (
            <View style={styles.inset}>
              <SurfaceStateCard
                testID="store.mine.detail.refreshFailed"
                size="line"
                kind="warning"
                title={t('capabilities.store.community.mine.loadFailed')}
                reason={storePublishFailureMessage(refreshFailure, 'listing')}
                action={{ label: t('capabilities.store.retry'), testID: 'store.mine.detail.retry', onPress: reload }}
              />
            </View>
          ) : null}

          <ItemGroup
            testID="store.mine.details"
            title={t('capabilities.store.community.mine.detailsTitle')}
            description={t('capabilities.store.community.mine.detailsHint')}
          >
            {textField('title')}
            {textField('summary')}
            {textField('tags', tagChips)}
            <ListingDetailField {...rowEditProps('description')}
              title={t('capabilities.store.community.publish.descriptionLabel')} summary={stripMarkdown(draft.description)}>
              {edit === 'description' ? (
                <Item title={null} showChevron={false} accessoryLayout="stacked" rightElement={
                  <MarkdownCodeEditorField
                    value={draft.description}
                    onChange={value => update('description', value)}
                    resetKey={`store-mine:${listing.slug}`}
                    language="markdown"
                    readOnly={!editable}
                    accessibilityLabel={t('capabilities.store.community.publish.descriptionLabel')}
                  />
                } />
              ) : null}
            </ListingDetailField>
            <ListingDetailField {...rowEditProps('gallery')} editable={editable && !galleryUnavailable}
              title={t('capabilities.store.community.publish.galleryLabel')}
              summary={galleryUnavailable ? t('capabilities.store.community.publish.errors.listing_unavailable') : undefined}>
              {!galleryUnavailable && (edit === 'gallery' || draft.gallery?.items.length) ? (
                <Item title={null} showChevron={false} accessoryLayout="stacked" rightElement={
                  <StoreListingGalleryField
                    unlabelled
                    gallery={draft.gallery}
                    disabled={!editable || edit !== 'gallery'}
                    storedImageUrl={storedImageUrl}
                    onChange={updateGallery}
                  />
                } />
              ) : null}
            </ListingDetailField>
            <ListingDetailField {...rowEditProps('category')}
              title={t('capabilities.store.community.publish.categoryLabel')}
              summary={draft.category ? storeListingCategoryLabel(draft.category) : undefined}>
              {edit === 'category' ? (
                <Item title={null} showChevron={false} accessoryLayout="stacked" rightElement={
                  <StoreListingCategoryField
                    unlabelled
                    testID="store.mine.details.category"
                    value={draft.category ?? ''}
                    listed={listing.category}
                    disabled={!editable}
                    onChange={value => update('category', value)}
                  />
                } />
              ) : null}
            </ListingDetailField>
            <ListingDetailField {...rowEditProps('licence')}
              title={t('capabilities.store.community.publish.licenceLabel')} summary={storePublishLicenceName(draft)}>
              {edit === 'licence' ? (
                <>
                  <SegmentedChoiceItem<StorePublishLicence>
                    testIDPrefix="store.mine.details.licence"
                    title={t('capabilities.store.community.publish.licenceLabel')}
                    accessoryLayout="adaptive"
                    value={draft.licence}
                    options={licenceOptions.map(option => editable ? option : { ...option, disabled: true })}
                    onChange={value => update('licence', value)}
                  />
                  {draft.licence === 'custom' ? (
                    <Item title={null} showChevron={false} accessoryLayout="stacked" rightElement={
                      <FieldTextInput
                        testID="store.mine.details.customLicence"
                        value={draft.customLicence}
                        editable={editable}
                        accessibilityLabel={t('capabilities.store.community.publish.customLicenceLabel')}
                        onChangeText={value => update('customLicence', value)}
                      />
                    } />
                  ) : null}
                </>
              ) : null}
            </ListingDetailField>
            <ListingDetailField {...rowEditProps('byline')}
              title={t('capabilities.store.community.publish.bylineLabel')} summary={draft.byline}>
              {edit === 'byline' ? (
                <Item title={null} showChevron={false} accessoryLayout="stacked" rightElement={
                  <FieldTextInput
                    testID="store.mine.details.byline"
                    value={draft.byline}
                    editable={editable}
                    accessibilityLabel={t('capabilities.store.community.publish.bylineLabel')}
                    onChangeText={value => update('byline', value)}
                  />
                } />
              ) : null}
            </ListingDetailField>
            <Item
              testID="store.mine.details.kind"
              title={t('capabilities.store.community.mine.kindLabel')}
              subtitle={t('capabilities.store.community.mine.kindLocked')}
              detail={storeListingKindWord(listing.kind)}
              mode="info"
              showChevron={false}
              rightElement={
                <Icon name="lock" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
              }
            />
          </ItemGroup>
          <View style={[styles.inset, styles.saveRow]}>
            {save.kind === 'failed' ? (
              <View style={styles.saveNote}>
                <SurfaceStateCard
                  testID="store.mine.details.failure"
                  kind="error"
                  size="line"
                  title={storePublishFailureMessage(save.failure, 'listing')}
                />
              </View>
            ) : save.kind === 'saved' ? (
              <Text
                variant="meta"
                style={[styles.quiet, styles.saveNote]}
                testID="store.mine.details.saved"
              >
                {t('capabilities.store.community.mine.saved')}
              </Text>
            ) : (
              <View style={styles.saveNote} />
            )}
            {Object.keys(edits).length > 0 ? (
              <RoundButton
                title={t('common.discardChanges')}
                display="inverted"
                testID="store.mine.details.discard"
                disabled={!editable}
                onPress={() => {
                  setEdits({});
                  setEdit(null);
                  setSave({ kind: 'idle' });
                }}
              />
            ) : null}
            <RoundButton
              title={t('capabilities.store.community.mine.save')}
              testID="store.mine.details.save"
              disabled={!editable || patch === null}
              loading={save.kind === 'saving'}
              onPress={() => void saveDetails()}
            />
          </View>

          <ListingVersions destination={destination} listing={listing} reload={reload}>
            {versions.map((version) => (
              <StoreListingVersionRow
                key={version.version}
                testID={`store.mine.version.${version.version}`}
                version={version}
                current={version.version === current?.version}
              />
            ))}
          </ListingVersions>

          {listing.status === 'withdrawn' ? null : (
            <ItemGroup testID="store.mine.withdrawGroup">
              <Item
                testID="store.mine.withdraw"
                title={t('capabilities.store.community.mine.withdraw')}
                subtitle={
                  withdrawFailure
                    ? storePublishFailureMessage(withdrawFailure, 'listing')
                    : t('capabilities.store.community.mine.withdrawBody')
                }
                destructive
                showChevron={false}
                onPress={() => void withdraw()}
              />
            </ItemGroup>
          )}
        </PageContentColumn>
      </ItemList>
    </CorePluginUiPresentationScope>
  );
}

const styles = StyleSheet.create((theme) => ({
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s4, paddingTop: theme.space.s2 },
  detailCover: { width: HEADER_MARK_PX, height: HEADER_MARK_PX, borderRadius: theme.borderRadius.md },
  inset: { paddingHorizontal: resolveItemGroupContentHorizontalInsetPx() },
  rowFacts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
  phoneFacts: { gap: theme.space.s4, paddingTop: theme.space.s2 },
  heads: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    paddingBottom: theme.space.s8,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border.default,
  },
  listingHead: {
    flex: 1,
    minWidth: 0,
    paddingLeft: PAGE_LIST_METRICS.rowLeadingMediaPx.width + HAPPIER_COLLECTION_LIST_METRICS.catalogRow.markGap,
  },
  columns: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s24 },
  statusColumn: { width: 96, alignItems: 'flex-start' },
  reportsColumn: { width: 72, alignItems: 'flex-end' },
  updatedColumn: { width: 72, alignItems: 'flex-start' },
  menuColumn: { width: theme.space.s32, alignItems: 'flex-end' },
  figure: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  none: { color: theme.colors.text.tertiary },
  cover: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset },
  coverImage: { width: '100%', height: '100%' },
  withdrawn: { opacity: HAPPIER_COLLECTION_LIST_METRICS.dimmedOpacity },
  quiet: { color: theme.colors.text.secondary },
  saveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: theme.space.s12,
    paddingBottom: theme.space.s16,
  },
  saveNote: { flex: 1, minWidth: 0 },
}));
