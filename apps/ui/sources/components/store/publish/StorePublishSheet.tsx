import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierMetadata,
  HappierRadioChoiceList,
  HappierStoreListingCard,
  HappierTextField,
} from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { PortableCrewContents } from '@/components/settings/crews/PortableCrewContents';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import {
  publishCommunityListingToDestination,
  publishCommunityListingVersionToDestination,
  readCommunityIndexPublisherPreview,
  readMyCommunityListings,
  storePublishDestinationIndexUrl,
  storePublishDestinationForListing,
  type CommunityIndexPublisherFailure,
  type CommunityIndexPublisherResult,
  type StorePublishDestination,
} from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import type { CommunityIndexRepublishReceiptV1, StorePublishedAsV1 } from '@happier-dev/protocol/registries';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { requestSaveFile } from '@/sync/runtime/files/requestSaveFile';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { StoreItemMark } from '../catalog/StoreItemMark';
import { StorePublishedListingActions, usePublishedListingTarget } from '../community/StorePublishedListingActions';
import { readStoreWorkflowSetup, STORE_WORKFLOW_SETUP_MESSAGE } from '../community/storeWorkflowDraft';
import { StorePayloadPreview } from '../catalog/StorePayloadPreviewView';
import { isStoreArtifactPayload, isStoreExactDocumentPayload } from '../catalog/storePayloadPreview';
import { joinList } from '@/utils/text/joinList';
import { storeKindWord, storeListingCategoryValue } from '../catalog/storeKindCopy';
import { StoreFrozenDesignGalleryCapture, type StoreFrozenDesignGalleryCaptureProps, type StoreFrozenDesignGalleryFailure } from './StoreFrozenDesignGalleryCapture';
import { StoreListingGalleryField } from './StoreListingGalleryField';
import { appendStoreGalleryUploads, EMPTY_STORE_LISTING_GALLERY, storeGalleryImageUri, storeGalleryMetadata, type StoreListingGallery } from './storeListingGallery';
import {
  buildStoreCatalogFile,
  buildStorePublishInput,
  STORE_PUBLISH_LICENCES,
  storePublishFailureMessage,
  storePublishLicenceName,
  type StorePublication,
  type StorePublishDraft,
  type StorePublishLicence,
} from './storePublication';
import { StoreListingCategoryField } from './StoreListingCategoryField';
import { SavedStoreDestinationState } from './SavedStoreDestinationState';
import { StorePublishCrewNeeds } from './StorePublishCrewNeeds';
import { useSavedStoreDestination } from './useStorePublishDestinations';

export type StorePublishSheetProps = CustomModalInjectedProps &
  Readonly<{
    scope: ServerAccountScope;
    /** The private item's own name; the listing title starts from it. */
    name: string;
    publication: StorePublication;
    /** Present when this source item was already published to a listing; submits the next immutable version. */
    publishedAs?: StorePublishedAsV1;
    /** Available publish destinations (Home index and/or connected Account Service Community Index). */
    destinations?: readonly StorePublishDestination[];
    onPublished?: (receipt: Readonly<{ slug: string; version: string; indexUrl: string }>) => Promise<void | boolean> | void | boolean;
    /** The person goes on to their listing: whatever opened this sheet closes too. */
    onNavigate?: () => void;
  }>;

/** The destination that is no Index: a file the person hosts as their own catalog. */
const CATALOG_FILE_DESTINATION_ID = 'catalog-file';
/** The Store this item is already listed on, while it can't be used. */
const SAVED_DESTINATION_ID = 'saved';

type PublicationReceipt = Readonly<CommunityIndexRepublishReceiptV1 & { destination: StorePublishDestination }>;
type Phase =
  | Readonly<{ kind: 'draft'; failure: CommunityIndexPublisherFailure | null }>
  | Readonly<{ kind: 'publishing' }>
  | (Readonly<{ kind: 'published'; sourceLink: 'saving' | 'saved' | 'failed' }> & PublicationReceipt);
type PublisherPreview = Readonly<{
  destination: StorePublishDestination;
  slug: string | undefined;
  result: Awaited<ReturnType<typeof readCommunityIndexPublisherPreview>>;
  suggestedByline?: string;
}>;

type PublishDraft = Omit<StorePublishDraft, 'byline'> & { byline?: string };

type PublicationCard = Readonly<{
  title: string;
  byline: string;
  summary: string;
  kind: StorePublication['registryKind'];
  coverUri?: string;
  newListing: boolean;
}>;

const CARD_AVATAR_SIZE = 16;

/** The preview is the card as the Store shows it; it opens nothing. */
function PublicationCardPreview({ card }: Readonly<{ card: PublicationCard }>) {
  const { theme } = useUnistyles();
  return (
    <HappierStoreListingCard
      title={card.title}
      byline={card.byline ? (
        <View style={styles.byline}>
          <Avatar id={card.byline} monogram={card.byline} size={CARD_AVATAR_SIZE} />
          <Text variant="meta" emphasis="semiBold" numberOfLines={1} style={styles.bylineName}>{card.byline}</Text>
          <Text variant="meta" numberOfLines={1} style={styles.quiet}>{`· ${storeKindWord(card.kind)}`}</Text>
        </View>
      ) : storeKindWord(card.kind)}
      summary={card.summary || null}
      cover={card.coverUri ? (
        <SafeExpoImage source={{ uri: card.coverUri }} contentFit="cover" style={styles.cover} testID="store.publish.preview.cover" />
      ) : undefined}
      mark={card.coverUri ? undefined : <StoreItemMark facts={{ kind: card.kind, title: card.title, listing: true }} size={40} />}
      factsStart={card.newListing ? t('capabilities.store.community.publish.newListing') : null}
      factsEnd={card.newListing ? (
        <View accessible accessibilityLabel={t('capabilities.store.community.listing.likes', { count: 0, shown: '0' })} style={styles.likes} testID="store.publish.preview.likes">
          <Icon name="heart" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
          <Text variant="meta" style={styles.quiet}>0</Text>
        </View>
      ) : null}
      testID="store.publish.preview.card"
    />
  );
}

/**
 * Publish to Store (Plan B FB1): a public, unencrypted copy of a private item. The kind's owner has already frozen the
 * payload; this step collects the listing's words, licence and byline beside a running preview, and publishes only
 * after the person confirms the copy is public. Once live, every later edit happens in My listings.
 */
export function StorePublishSheet(
  props: StorePublishSheetProps,
): React.ReactElement {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const phone = useDeviceType() === 'phone';
  const gutter = useFlowSheetGutterPx();
  const router = useRouter();
  const [draft, setDraft] = React.useState<PublishDraft>(() => ({
    title: props.name,
    summary: '',
    description: '',
    tags: '',
    category: storeListingCategoryValue(props.publication.registryKind),
    licence: 'ccBy',
    customLicence: '',
  }));
  const defaultDestination = React.useMemo<StorePublishDestination>(
    () => ({
      kind: 'home',
      id: `home:${props.scope.serverId}`,
      label: t('capabilities.store.community.publish.listedOnValue'),
      scope: props.scope,
    }),
    [props.scope],
  );
  const destinations = React.useMemo<readonly StorePublishDestination[]>(
    () => props.destinations ?? [defaultDestination],
    [defaultDestination, props.destinations],
  );
  const [selectedDestinationId, setSelectedDestinationId] = React.useState<string | null>(null);
  const offeredDestination = props.publishedAs ? storePublishDestinationForListing(destinations, props.publishedAs) : undefined;
  const saved = useSavedStoreDestination(props.scope, offeredDestination ? undefined : props.publishedAs);
  // An item that is already listed stays with its listing; only the person turns it into a file.
  const toFile = selectedDestinationId === CATALOG_FILE_DESTINATION_ID || (!props.publishedAs && destinations.length === 0);
  const publishedAs = toFile ? undefined : props.publishedAs;
  const selectedDestination = publishedAs
    ? offeredDestination ?? saved?.destination
    : selectedDestinationId === null ? destinations[0] : destinations.find(item => item.id === selectedDestinationId);
  // A Crew's author can still write what it works best with, which freezes its copy again.
  const [publication, setPublication] = React.useState(props.publication);
  const [settled, setSettled] = React.useState(true);
  const [phase, setPhase] = React.useState<Phase>({
    kind: 'draft',
    failure: null,
  });
  const [previewState, setPreviewState] = React.useState<PublisherPreview | null>(null);
  const [previewAttempt, retryPreview] = React.useReducer(attempt => attempt + 1, 0);
  const listingSlug = publishedAs?.listingId;
  React.useEffect(() => {
    if (!selectedDestination) return;
    const request = new AbortController();
    void readCommunityIndexPublisherPreview(selectedDestination, listingSlug, request.signal).then(async result => {
      if (request.signal.aborted) return;
      const preview = { destination: selectedDestination, slug: listingSlug, result };
      setPreviewState(preview);
      if (result.ok && 'publicByline' in result.value && result.value.publicByline === null) {
        const mine = await readMyCommunityListings(selectedDestination, { signal: request.signal });
        const suggestedByline = mine.ok ? mine.value.listings[0]?.publisherByline : undefined;
        if (!request.signal.aborted && suggestedByline) setPreviewState({ ...preview, suggestedByline });
      }
    });
    return () => request.abort();
  }, [listingSlug, previewAttempt, selectedDestination]);
  const activePreview = previewState && previewState.destination === selectedDestination && previewState.slug === listingSlug
    ? previewState : undefined;
  const publisherFacts = activePreview?.result.ok ? activePreview.result.value : undefined;
  const publicByline = publisherFacts && 'publicByline' in publisherFacts ? publisherFacts.publicByline : null;
  const existingListing = publisherFacts && 'listing' in publisherFacts ? publisherFacts.listing : undefined;
  const expectedWorkflowVersion = existingListing?.expectedWorkflowVersion;
  const refreshPreview = () => {
    setPhase({ kind: 'draft', failure: null });
    setPreviewState(null);
    retryPreview();
  };
  const update = React.useCallback(
    <K extends keyof PublishDraft>(key: K, value: PublishDraft[K]) => {
      setDraft((current) =>
        current[key] === value ? current : { ...current, [key]: value },
      );
    },
    [],
  );
  const updateGallery = React.useCallback((change: (gallery: StoreListingGallery) => StoreListingGallery) => {
    setDraft(current => ({ ...current, gallery: change(current.gallery ?? EMPTY_STORE_LISTING_GALLERY) }));
  }, []);
  const editableByline = draft.byline ?? activePreview?.suggestedByline ?? '';
  const byline = existingListing?.publisherByline ?? publicByline ?? editableByline.trim();
  const { setChrome, onClose, onPublished, scope } = props;

  const frozenGallery = !listingSlug && publication.payload.kind === 'designTemplate' ? publication.payload.contentBase64 : null;
  const [galleryCapture, setGalleryCapture] = React.useState<'preparing' | 'done' | { reason: StoreFrozenDesignGalleryFailure }>('preparing');
  const galleryPreparing = frozenGallery !== null && galleryCapture === 'preparing';
  const input = (toFile || !galleryPreparing && publisherFacts) && !listingSlug
    ? buildStorePublishInput({ ...draft, byline }, publication)
    : null;
  const completeGallery = React.useCallback<StoreFrozenDesignGalleryCaptureProps['onComplete']>(images => {
    updateGallery(current => appendStoreGalleryUploads(current, images));
    setGalleryCapture('done');
  }, [updateGallery]);
  const failGallery = React.useCallback<StoreFrozenDesignGalleryCaptureProps['onFailure']>(reason => {
    setGalleryCapture({ reason });
  }, []);

  const saveSourceLink = React.useCallback(async (receipt: PublicationReceipt) => {
    setPhase({ kind: 'published', ...receipt, sourceLink: 'saving' });
    let saved = false;
    try {
      saved = await onPublished?.({
        slug: receipt.slug,
        version: receipt.version,
        indexUrl: storePublishDestinationIndexUrl(receipt.destination),
      }) !== false;
    } catch {
      // The listing already exists. Retry writes only its link on the source item.
    }
    setPhase({ ...receipt, kind: 'published', sourceLink: saved ? 'saved' : 'failed' });
  }, [onPublished]);

  const { payload } = publication;
  const workflowSetup = React.useMemo(() => readStoreWorkflowSetup(payload), [payload]);
  const needsManualMigration = workflowSetup === 'legacy_run_when_requires_manual_migration';
  const publish = React.useCallback(async () => {
    if (needsManualMigration) return;
    if (toFile) {
      if (!input) return;
      setPhase({ kind: 'publishing' });
      const saved = await requestSaveFile({ fileName: `${input.slug}.catalog.json`,
        source: { kind: 'text', text: JSON.stringify(buildStoreCatalogFile(input), null, 2) } }, scope);
      if (saved.status === 'saved') onClose();
      else setPhase({ kind: 'draft', failure: saved.status === 'failed' ? { ok: false, code: 'action', failure: saved } : null });
      return;
    }
    if (!selectedDestination) return;
    if (listingSlug ? !existingListing || existingListing.status === 'withdrawn' : !input) return;
    setPhase({ kind: 'publishing' });
    const result = listingSlug
      ? await publishCommunityListingVersionToDestination(selectedDestination, listingSlug, {
          version: payload.version,
          payload,
          ...(expectedWorkflowVersion ? { expectedWorkflowVersion } : {}),
        })
      : await publishCommunityListingToDestination(selectedDestination, input!).then((created): CommunityIndexPublisherResult<CommunityIndexRepublishReceiptV1> =>
          created.ok ? { ok: true, value: { ...created.value, status: 'live' } } : created);
    if (result.ok) {
      await saveSourceLink({ ...result.value, destination: selectedDestination });
    }
    else setPhase({ kind: 'draft', failure: result });
  }, [existingListing, expectedWorkflowVersion, input, listingSlug, needsManualMigration, onClose, payload, saveSourceLink, scope, selectedDestination, toFile]);

  const previewResult = activePreview?.result;
  const previewFailure = previewResult && !previewResult.ok ? previewResult : null;
  const publishFailure = phase.kind === 'draft' ? phase.failure : null;
  const failure = phase.kind === 'draft' ? publishFailure ?? previewFailure : null;
  const needsPreviewRetry = previewFailure !== null || failure?.code === 'byline_changed'
    || expectedWorkflowVersion !== undefined && failure?.code === 'version_exists';
  // Beside the button that was pressed: the sheet's end can be out of view.
  const failureTarget = listingSlug ? 'listing' : undefined;
  const publishFailureMessage = publishFailure ? storePublishFailureMessage(publishFailure, failureTarget) : null;
  const published = phase.kind === 'published';
  const restricted = published && phase.status === 'restricted';
  const publishedSlug = published ? phase.slug : null;
  const publishedDestinationId = published ? phase.destination.id : null;
  const listingTarget = usePublishedListingTarget(published && !restricted ? { ...phase, listingKind: publication.registryKind } : null);
  const canPublish = phase.kind === 'draft' && settled && !needsManualMigration
    && (existingListing !== undefined ? existingListing.status !== 'withdrawn' : input !== null);
  const title = existingListing?.title ?? (draft.title.trim() || props.name);
  const summary = existingListing?.summary ?? draft.summary.trim();
  const license = existingListing?.license ?? (listingSlug ? '' : storePublishLicenceName(draft));
  const listingStatus = existingListing?.status;
  const publicDraft = !listingSlug || listingStatus === 'live';
  // Unchanged content keeps its version, so only the receipt names one.
  const versionNotice = listingStatus === 'restricted'
    ? t('capabilities.store.community.publish.restrictedVersionNotice')
    : listingStatus === 'withdrawn' ? t('capabilities.store.community.publish.errors.listing_unavailable')
    : listingStatus === 'live' ? t('capabilities.store.community.publish.publicNoticeAs', { name: byline }) : null;
  const { onNavigate } = props;
  const leaveForListing = React.useCallback(() => {
    onClose();
    onNavigate?.();
  }, [onClose, onNavigate]);
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: published ? 'published' : 'draft',
      title: published ? t(restricted ? 'capabilities.store.community.mine.restrictedTitle' : 'capabilities.store.community.publish.liveTitle', { name: title })
        : t(toFile ? 'capabilities.store.community.publish.destinationFile' : 'capabilities.store.community.publish.title'),
      subtitle: published
        ? t(restricted ? 'capabilities.store.community.listing.restrictedFallback' : 'capabilities.store.community.publish.liveSubtitle')
        : toFile ? t('capabilities.store.community.publish.destinationFileHint')
        : t('capabilities.store.community.publish.subtitle', { name: props.name }),
      footer: (
        <CorePluginUiPresentationScope inherit>
        {published ? (
        <ModalCardFooterActions lead={listingTarget ? <StorePublishedListingActions target={listingTarget}
            canCopy onNavigate={leaveForListing} testIDPrefix="store.publish" /> : null}>
          {publishedSlug && publishedDestinationId ? (
            <RoundButton
              display="secondary"
              title={t('capabilities.store.community.publish.openMyListings')}
              testID="store.publish.mine"
              onPress={() => {
                leaveForListing();
                const href = buildPluginsHomeRoute('app', {
                  view: 'mine',
                  listing: publishedSlug,
                  listingDestination: publishedDestinationId,
                });
                router.push(href as Parameters<typeof router.push>[0]);
              }}
            />
          ) : null}
          <RoundButton
            title={t('common.done')}
            testID="store.publish.done"
            onPress={onClose}
          />
        </ModalCardFooterActions>
      ) : (
        <ModalCardFooterActions
          cancel={{ onPress: onClose, testID: 'store.publish.cancel' }}
          status={publishFailureMessage ? publishFailureMessage : toFile ? null : listingSlug ? versionNotice : byline
            ? t('capabilities.store.community.publish.publicNoticeAs', { name: byline })
            : t(publisherFacts ? 'capabilities.store.community.publish.bylineMissing' : 'capabilities.store.community.publish.publicNotice')}
          statusTone={publishFailureMessage ? 'danger' : undefined}
          statusTestID={publishFailureMessage && !needsPreviewRetry ? 'store.publish.failure' : 'store.publish.notice'}
        >
          <RoundButton
            title={toFile ? t('capabilities.store.community.publish.saveFile')
              : listingSlug ? t('capabilities.store.community.publish.newVersion')
              : selectedDestination?.kind === 'account_service'
                ? t('capabilities.store.community.publish.primaryTo', { name: selectedDestination.label })
                : t('capabilities.store.community.publish.primary')}
            testID="store.publish.primary"
            disabled={!canPublish}
            loading={phase.kind === 'publishing'}
            onPress={() => {
              void publish();
            }}
          />
        </ModalCardFooterActions>
        )}
        </CorePluginUiPresentationScope>
      ),
    });
  }, [
    byline,
    canPublish,
    leaveForListing,
    onClose,
    phase.kind,
    props.name,
    publish,
    published,
    listingSlug,
    needsPreviewRetry,
    publishFailureMessage,
    publisherFacts,
    publishedDestinationId,
    listingTarget,
    publishedSlug,
    restricted,
    router,
    selectedDestination,
    setChrome,
    title,
    toFile,
    versionNotice,
  ]);

  const visibility = listingStatus === 'restricted' || listingStatus === 'withdrawn'
    ? t(`capabilities.store.community.mine.status.${listingStatus}`)
    : publicDraft ? t('capabilities.store.community.publish.visibilityValue') : null;
  const bylineFact = { label: t('capabilities.store.community.publish.byline'), value: byline };
  const licenceFact = { label: t('capabilities.store.community.publish.licence'), value: license };
  const listedOn = t('capabilities.store.community.publish.listedOn');
  const listedOnLabel = selectedDestination?.label ?? (publishedAs ? saved?.label : undefined);
  const facts = published ? [
    { label: t('capabilities.store.community.publish.link'),
      // A listing on the website has an address people can read; one in a Home's own Store opens in the App.
      value: listingTarget?.kind === 'website' ? listingTarget.href.replace(/^https:\/\//, '') : phase.slug },
    { label: t('capabilities.store.community.publish.version'), value: `v${phase.version}` },
    { label: listedOn, value: phase.destination.label },
    licenceFact,
    bylineFact,
  ] : [
    ...(!toFile && visibility ? [{ label: t('capabilities.store.community.publish.visibility'), value: visibility,
      ...(publicDraft ? { leading: <Icon name="globe" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> } : {}) }] : []),
    ...(byline ? [bylineFact] : []),
    ...(license ? [licenceFact] : []),
    ...(listedOnLabel ? [{ label: listedOn, value: listedOnLabel }] : []),
  ];
  const coverKey = storeGalleryMetadata(draft.gallery).cover;
  const cover = draft.gallery?.items.find(item => item.key === coverKey);
  const preview = <PublicationCardPreview card={{
    title, summary, byline, kind: publication.registryKind, newListing: !listingSlug && !toFile,
    coverUri: cover ? storeGalleryImageUri(cover) : undefined,
  }} />;

  // A catalog file is not a listing, so its words speak of the file.
  const wording = toFile ? 'capabilities.store.community.publish.file' : 'capabilities.store.community.publish';

  const companionTitles = payload.kind === 'workflow' && 'format' in payload
    ? [...(payload.prompts ?? []).map(prompt => prompt.title), ...(payload.members ?? []).map(member => member.title)]
    : [];
  const { crew } = publication;
  const crewCopy = crew?.copy;
  const crewNeeds = crew ? <ListPresentationProvider value="page" pageInsets="contained">
    <StorePublishCrewNeeds scope={props.scope} crew={crew} onRevised={setPublication} onSettled={setSettled} />
  </ListPresentationProvider> : null;
  const content = isStoreArtifactPayload(payload) || isStoreExactDocumentPayload(payload) || payload.kind === 'asset' ? (
    <View style={styles.section} testID="store.publish.content">
      {/* A file's contents open under their own name below, so only an Asset pack's gallery needs the title. */}
      {payload.kind === 'designTemplate' || (toFile && payload.kind !== 'asset') ? null : <View style={styles.asideHead}>
        <Text variant="label" emphasis="semiBold">{t(`${wording}.contentTitle`)}</Text>
        {publicDraft ? <Text variant="meta" style={styles.quiet}>
          {t('capabilities.store.community.publish.contentHint')}
        </Text> : null}
      </View>}
      <StorePayloadPreview payload={payload} title={props.name} exact bounded collapseVisual={payload.kind === 'designTemplate'}
        exactLabel={toFile ? t(`${wording}.contentTitle`) : undefined} />
    </View>
  ) : null;

  if (published)
    return (
      <CorePluginUiPresentationScope>
        <View
          style={[styles.result, { paddingHorizontal: gutter }]}
          testID="store.publish.result"
        >
          <View style={styles.grid(phone)}>
            <View style={styles.aside(phone)}><View>{preview}</View></View>
            <View style={styles.aside(phone)}><HappierMetadata theme={pluginTheme} entries={facts} /></View>
          </View>
          {phase.sourceLink === 'failed' ? (
            <SurfaceStateCard
              kind="warning"
              size="line"
              title={t('capabilities.store.community.publish.sourceLinkFailed')}
              testID="store.publish.sourceLink.failed"
              action={{
                label: t('common.retry'),
                testID: 'store.publish.sourceLink.retry',
                onPress: () => { void saveSourceLink(phase); },
              }}
            />
          ) : null}
        </View>
      </CorePluginUiPresentationScope>
    );

  const licences = STORE_PUBLISH_LICENCES.map((id) => ({
    id,
    title: t(`capabilities.store.community.publish.licences.${id}.title`),
    description: t(`capabilities.store.community.publish.licences.${id}.description`),
    ...(id === 'custom'
      ? {
          detail: (
            <HappierTextField
              label={t('capabilities.store.community.publish.customLicenceLabel')}
              value={draft.customLicence}
              onChangeText={(value) => update('customLicence', value)}
              theme={pluginTheme}
              testID="store.publish.customLicence"
            />
          ),
        }
      : {}),
  }));
  const disabled = phase.kind === 'publishing';
  const destinationChoices = saved ? [{
    id: SAVED_DESTINATION_ID,
    title: saved.label,
    ...(saved.destination ? {} : { detail: <SavedStoreDestinationState saved={saved} scope={scope} onClose={onClose} /> }),
  }] : destinations.map((dest) => ({ id: dest.id, title: dest.label }));
  const chosenDestinationId = toFile ? CATALOG_FILE_DESTINATION_ID : saved ? SAVED_DESTINATION_ID : selectedDestination?.id ?? null;
  return (
    <CorePluginUiPresentationScope>
      <View style={[styles.grid(phone), { paddingHorizontal: gutter }]}>
        {listingSlug && selectedDestination && crewNeeds ? <View style={styles.form}>{crewNeeds}</View> : null}
        {!publishedAs || !selectedDestination ? <View style={styles.form}>
          {destinationChoices.length > 0 ? (
            <HappierField
              label={t('capabilities.store.community.publish.destinationLabel')}
              description={t('capabilities.store.community.publish.destinationHint')}
              theme={pluginTheme}
            >
              <HappierRadioChoiceList<string>
                presentation="rows"
                theme={pluginTheme}
                options={[...destinationChoices, {
                  id: CATALOG_FILE_DESTINATION_ID,
                  title: t('capabilities.store.community.publish.destinationFile'),
                  description: t('capabilities.store.community.publish.destinationFileHint'),
                }]}
                accessibilityLabel={t('capabilities.store.community.publish.destinationLabel')}
                value={chosenDestinationId}
                disabled={disabled}
                onChange={(id) => {
                  if (id === chosenDestinationId) return;
                  setPhase({ kind: 'draft', failure: null });
                  setPreviewState(null);
                  setSelectedDestinationId(id);
                }}
                testIDPrefix="store.publish.destination"
              />
            </HappierField>
          ) : null}
          {listingSlug ? null : <>
          <HappierField
            label={t('capabilities.store.community.publish.titleLabel')}
            theme={pluginTheme}
          >
            <HappierTextField
              label={t('capabilities.store.community.publish.titleLabel')}
              value={draft.title}
              disabled={disabled}
              required
              onChangeText={(value) => update('title', value)}
              theme={pluginTheme}
              testID="store.publish.title"
            />
          </HappierField>
          <StoreListingCategoryField
            testID="store.publish.category"
            value={draft.category ?? ''}
            disabled={disabled}
            onChange={(value) => update('category', value)}
          />
          <HappierField
            label={t('capabilities.store.community.publish.summaryLabel')}
            hint={t(`${wording}.summaryHint`)}
            theme={pluginTheme}
          >
            <HappierTextField
              label={t('capabilities.store.community.publish.summaryLabel')}
              value={draft.summary}
              multiline
              disabled={disabled}
              onChangeText={(value) => update('summary', value)}
              theme={pluginTheme}
              testID="store.publish.summary"
            />
          </HappierField>
          {toFile ? null : <>
          <HappierField
            label={t('capabilities.store.community.publish.descriptionLabel')}
            description={t('capabilities.store.community.publish.descriptionHint')}
            theme={pluginTheme}
          >
            <MarkdownCodeEditorField
              value={draft.description}
              onChange={(value) => update('description', value)}
              resetKey={`store-publish:${publication.registryKind}:${props.name}`}
              language="markdown"
              readOnly={disabled}
              testID="store.publish.description"
            />
          </HappierField>
          {galleryPreparing && frozenGallery !== null ? <StoreFrozenDesignGalleryCapture
            contentBase64={frozenGallery} onComplete={completeGallery} onFailure={failGallery} /> : null}
          <StoreListingGalleryField gallery={draft.gallery ?? EMPTY_STORE_LISTING_GALLERY}
            disabled={disabled || galleryPreparing} onChange={updateGallery} />
          {typeof galleryCapture === 'object' ? (
            <Text accessibilityLiveRegion="polite" testID={`store.gallery.capture.failure.${galleryCapture.reason}`}>
              {galleryCapture.reason === 'native_frame_adapter_unavailable'
                || galleryCapture.reason === 'hosted_web_profile_isolation_unavailable'
                ? t('capabilities.store.community.publish.imageCaptureUnavailable')
                : t('capabilities.store.community.publish.imageCaptureFailed')}
            </Text>
          ) : null}
          </>}
          {crewNeeds}
          {toFile ? null : <HappierField
            label={t('capabilities.store.community.publish.tagsLabel')}
            hint={t('capabilities.store.community.publish.tagsHint')}
            theme={pluginTheme}
          >
            <HappierTextField
              label={t('capabilities.store.community.publish.tagsLabel')}
              value={draft.tags}
              disabled={disabled}
              autoCapitalize="none"
              onChangeText={(value) => update('tags', value)}
              theme={pluginTheme}
              testID="store.publish.tags"
            />
          </HappierField>}
          <HappierField
            label={t('capabilities.store.community.publish.licenceLabel')}
            description={t(`${wording}.licenceHint`)}
            theme={pluginTheme}
          >
            <HappierRadioChoiceList<StorePublishLicence>
              presentation="rows"
              theme={pluginTheme}
              options={licences}
              accessibilityLabel={t('capabilities.store.community.publish.licenceLabel')}
              value={draft.licence}
              disabled={disabled}
              onChange={(value) => update('licence', value)}
              testIDPrefix="store.publish.licence"
            />
          </HappierField>
          <HappierField
            label={t('capabilities.store.community.publish.bylineLabel')}
            hint={t(`${wording}.bylineHint`)}
            theme={pluginTheme}
          >
            <HappierTextField
              label={t('capabilities.store.community.publish.bylineLabel')}
              value={publicByline ?? editableByline}
              disabled={disabled || !toFile && !publisherFacts || publicByline !== null}
              required
              onChangeText={(value) => update('byline', value)}
              theme={pluginTheme}
              testID="store.publish.byline"
            />
          </HappierField>
          </>}
        </View> : null}
        <View style={styles.aside(phone)}>
          {failure && needsPreviewRetry ? (
            <SurfaceStateCard
              kind="error"
              size="line"
              testID="store.publish.failure"
              title={storePublishFailureMessage(failure, failureTarget)}
              action={{ label: t('common.retry'), testID: 'store.publish.preview.retry', onPress: refreshPreview }}
            />
          ) : null}
          <View style={styles.asideHead}>
            <Text variant="label" emphasis="semiBold">{t('capabilities.store.community.publish.previewTitle')}</Text>
            {publicDraft ? <Text variant="meta" style={styles.quiet}>
              {t(`${wording}.previewHint`)}
            </Text> : null}
          </View>
          {/* The card fills its parent; here it keeps its own height instead of the column's. */}
          <View>{preview}</View>
          {companionTitles.length > 0 ? <Text variant="meta" style={styles.quiet} testID="store.publish.also-published">
            {t('capabilities.store.community.publish.alsoPublished', { titles: joinList(companionTitles) })}
          </Text> : null}
          {needsManualMigration || workflowSetup === 'unavailable' ? <SurfaceStateCard
            kind="warning"
            size="line"
            title={t(STORE_WORKFLOW_SETUP_MESSAGE[workflowSetup])}
          /> : null}
          <HappierMetadata theme={pluginTheme} entries={facts} />
          {crewCopy ? <View testID="store.publish.included" style={styles.section}>
            <Text variant="label" emphasis="semiBold">{t('crews.included')}</Text>
            <ListPresentationProvider value="page" pageInsets="contained">
              <PortableCrewContents copy={crewCopy} omittedRoleRows={crew?.omittedRoleRows} scope={props.scope}
                hints={false} testID="store.publish.crew" />
            </ListPresentationProvider>
          </View> : null}
          {content}
          {publication.removed && (publicDraft || publication.removed.length > 0) ? <View style={styles.removed}>
            <View style={styles.asideHead}>
              <Text variant="label" emphasis="semiBold">{t('capabilities.store.community.publish.removedTitle')}</Text>
              <Text variant="meta" style={styles.quiet}>
                {t('capabilities.store.community.publish.removedHint')}
              </Text>
            </View>
            {publication.removed.length === 0 ? (
              <Text variant="meta" style={styles.quiet}>
                {t(`${wording}.removedNothing`)}
              </Text>
            ) : (
              publication.removed.map((item) => (
                <Text key={item.label} variant="meta" style={styles.quiet}>
                  {item.detail ? `${item.label} · ${item.detail}` : item.label}
                </Text>
              ))
            )}
          </View> : null}
        </View>
      </View>
    </CorePluginUiPresentationScope>
  );
}

const styles = StyleSheet.create((theme) => ({
  grid: (phone: boolean) => ({
    flexDirection: phone ? 'column' : 'row',
    alignItems: 'flex-start',
    gap: theme.space.s24,
    paddingBottom: theme.space.s16,
  }),
  form: { flex: 5, minWidth: 0, alignSelf: 'stretch', gap: theme.space.s16 },
  aside: (phone: boolean) => ({
    flex: phone ? undefined : 4,
    minWidth: 0,
    alignSelf: 'stretch',
    gap: theme.space.s16,
  }),
  asideHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    columnGap: theme.space.s8,
  },
  cover: { width: '100%', height: '100%' },
  byline: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minWidth: 0 },
  bylineName: { flexShrink: 1, minWidth: 0 },
  likes: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  removed: { gap: theme.space.s6 },
  section: { gap: theme.space.s8 },
  quiet: { color: theme.colors.text.secondary },
  result: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
}));
