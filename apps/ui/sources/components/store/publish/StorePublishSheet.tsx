import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Checkbox, Collection, type CollectionAnatomy } from '@happier-dev/plugin-ui/components';
import {
  HappierField,
  HappierMetadata,
  HappierRadioChoiceList,
  HappierTextField,
  useHappierCollection,
} from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { buildCapabilityCollectionAnatomy } from '@/components/capabilities/row/buildCapabilityCollectionAnatomy';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import {
  publishCommunityListingToDestination,
  publishCommunityListingVersionToDestination,
  readCommunityIndexPublisherPreview,
  storePublishDestinationIndexUrl,
  storePublishDestinationForListing,
  type CommunityIndexPublisherFailure,
  type StorePublishDestination,
} from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import type { StorePublishedAsV1 } from '@happier-dev/protocol/registries';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { StoreItemMark } from '../catalog/StoreItemMark';
import { StorePayloadPreview } from '../catalog/StorePayloadPreviewView';
import { isStoreArtifactPayload, isStoreExactDocumentPayload } from '../catalog/storePayloadPreview';
import { storeKindWord } from '../catalog/storeKindCopy';
import { StoreFrozenDesignGalleryCapture, type StoreFrozenDesignGalleryCaptureProps, type StoreFrozenDesignGalleryFailure } from './StoreFrozenDesignGalleryCapture';
import { StoreListingGalleryField } from './StoreListingGalleryField';
import { appendStoreGalleryUploads, EMPTY_STORE_LISTING_GALLERY, storeGalleryImageUri, storeGalleryMetadata, type StoreListingGallery } from './storeListingGallery';
import {
  buildStorePublishInput,
  deriveStoreListingSlug,
  STORE_PUBLISH_LICENCES,
  storePublishFailureMessage,
  storePublishLicenceName,
  type StorePublication,
  type StorePublishDraft,
  type StorePublishLicence,
} from './storePublication';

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
  }>;

type PublicationReceipt = Readonly<{ slug: string; version: string; destination: StorePublishDestination }>;
type Phase =
  | Readonly<{ kind: 'draft'; failure: CommunityIndexPublisherFailure | null }>
  | Readonly<{ kind: 'publishing' }>
  | (Readonly<{ kind: 'published'; sourceLink: 'saving' | 'saved' | 'failed' }> & PublicationReceipt);
type PublisherPreview = Readonly<{
  destination: StorePublishDestination;
  slug: string | undefined;
  result: Awaited<ReturnType<typeof readCommunityIndexPublisherPreview>>;
}>;

type PublicationCard = Readonly<{
  title: string;
  byline: string;
  summary: string;
  kind: StorePublication['registryKind'];
  coverUri?: string;
  newListing: boolean;
}>;

const readOnlyCard = { isItemActivatable: () => false } as const;
const passThroughPage = (children: React.ReactNode) => children;
const publicationCardKey = () => 'publication';
/** The preview is the card as the Store shows it; it opens nothing. */
const ignoreOpen = () => {};

function PublicationCardPreview({ card }: Readonly<{ card: PublicationCard }>) {
  const rows = React.useMemo(() => [card], [card]);
  const model = useHappierCollection<PublicationCard>({ items: rows, keyOf: publicationCardKey, openKey: null, onOpenChange: ignoreOpen });
  const hasCover = Boolean(card.coverUri);
  const anatomy = React.useMemo<CollectionAnatomy<PublicationCard>>(() => ({
    ...buildCapabilityCollectionAnatomy<PublicationCard>({
      title: item => item.title,
      description: item => item.summary || null,
      mark: item => item.coverUri ? null : <StoreItemMark facts={{ kind: item.kind, title: item.title, listing: true }} size={40} />,
      facts: () => ({}),
      accessibilityLabel: item => item.title,
      testID: () => 'store.publish.preview.card',
    }),
    where: item => [item.byline, storeKindWord(item.kind)].filter(Boolean).join(' · '),
    ...(hasCover ? { previewAspectRatio: 16 / 10, preview: (item: PublicationCard) => item.coverUri ? (
      <SafeExpoImage source={{ uri: item.coverUri }} contentFit="cover" style={styles.cover} testID="store.publish.preview.cover" />
    ) : null } : {}),
    ...(card.newListing ? { signal: () => t('capabilities.store.community.listing.likes', { count: 0, shown: '0' }) } : {}),
  }), [hasCover, card.newListing]);
  return (
    <CoreCollectionScope renderPageScroller={passThroughPage}>
      <Collection model={model} anatomy={anatomy} accessibilityLabel={t('capabilities.store.community.publish.previewTitle')}
        presentation="grid" detail="none" scroll="page" minCardWidth={336} minListWidth={280}
        minDetailWidth={280} preferredListRatio={1} selection={readOnlyCard} testID="store.publish.preview" />
    </CoreCollectionScope>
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
  const [draft, setDraft] = React.useState<StorePublishDraft>(() => ({
    title: props.name,
    summary: '',
    description: '',
    tags: '',
    category: '',
    licence: 'ccBy',
    customLicence: '',
    byline: '',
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
  const selectedDestination = props.publishedAs
    ? storePublishDestinationForListing(destinations, props.publishedAs)
    : selectedDestinationId === null ? destinations[0] : destinations.find(item => item.id === selectedDestinationId);
  const [consent, setConsent] = React.useState(false);
  const [phase, setPhase] = React.useState<Phase>({
    kind: 'draft',
    failure: null,
  });
  const [previewState, setPreviewState] = React.useState<PublisherPreview | null>(null);
  const [previewAttempt, retryPreview] = React.useReducer(attempt => attempt + 1, 0);
  const listingSlug = props.publishedAs?.listingId;
  React.useEffect(() => {
    if (!selectedDestination) return;
    const request = new AbortController();
    void readCommunityIndexPublisherPreview(selectedDestination, listingSlug, request.signal).then(result => {
      if (!request.signal.aborted) setPreviewState({ destination: selectedDestination, slug: listingSlug, result });
    });
    return () => request.abort();
  }, [listingSlug, previewAttempt, selectedDestination]);
  const activePreview = previewState && previewState.destination === selectedDestination && previewState.slug === listingSlug
    ? previewState.result : undefined;
  const publisherFacts = activePreview?.ok ? activePreview.value : undefined;
  const publicByline = publisherFacts && 'publicByline' in publisherFacts ? publisherFacts.publicByline : null;
  const existingListing = publisherFacts && 'listing' in publisherFacts ? publisherFacts.listing : undefined;
  const expectedWorkflowVersion = existingListing?.expectedWorkflowVersion;
  const refreshPreview = () => {
    setConsent(false);
    setPhase({ kind: 'draft', failure: null });
    setPreviewState(null);
    retryPreview();
  };
  const update = React.useCallback(
    <K extends keyof StorePublishDraft>(key: K, value: StorePublishDraft[K]) => {
      // The confirmation names one byline: a new public name asks again.
      if (key === 'byline') setConsent(false);
      setDraft((current) =>
        current[key] === value ? current : { ...current, [key]: value },
      );
    },
    [],
  );
  const updateGallery = React.useCallback((change: (gallery: StoreListingGallery) => StoreListingGallery) => {
    setDraft(current => ({ ...current, gallery: change(current.gallery ?? EMPTY_STORE_LISTING_GALLERY) }));
  }, []);
  const byline = existingListing?.publisherByline ?? publicByline ?? draft.byline.trim();
  const { setChrome, onClose, publishedAs, onPublished, publication } = props;

  const frozenGallery = !publishedAs && publication.payload.kind === 'designTemplate' ? publication.payload.contentBase64 : null;
  const [galleryCapture, setGalleryCapture] = React.useState<'preparing' | 'done' | { reason: StoreFrozenDesignGalleryFailure }>('preparing');
  const galleryPreparing = frozenGallery !== null && galleryCapture === 'preparing';
  const input = !galleryPreparing && publisherFacts && !listingSlug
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

  const publish = React.useCallback(async () => {
    if (!consent || !selectedDestination || !(publishedAs ? existingListing : input)) return;
    setPhase({ kind: 'publishing' });
    const result = publishedAs
      ? await publishCommunityListingVersionToDestination(selectedDestination, publishedAs.listingId, {
          version: publication.payload.version,
          payload: publication.payload,
          ...(expectedWorkflowVersion ? { expectedWorkflowVersion } : {}),
        })
      : await publishCommunityListingToDestination(selectedDestination, input!);
    if (result.ok) await saveSourceLink({ ...result.value, destination: selectedDestination });
    else setPhase({ kind: 'draft', failure: result });
  }, [consent, existingListing, expectedWorkflowVersion, input, publication.payload, publishedAs, saveSourceLink, selectedDestination]);

  const published = phase.kind === 'published';
  const publishedSlug = published ? phase.slug : null;
  const publishedDestinationId = published ? phase.destination.id : null;
  const canPublish = phase.kind === 'draft' && consent && (existingListing !== undefined || input !== null);
  const title = existingListing?.title ?? (draft.title.trim() || props.name);
  const summary = existingListing?.summary ?? draft.summary.trim();
  const license = existingListing?.license ?? (publishedAs ? '' : storePublishLicenceName(draft));
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: published ? 'published' : 'draft',
      title: published ? t('capabilities.store.community.publish.liveTitle', { name: title }) : t('capabilities.store.community.publish.title'),
      subtitle: published
        ? t('capabilities.store.community.publish.liveSubtitle')
        : t('capabilities.store.community.publish.subtitle', { name: props.name }),
      footer: (
        <CorePluginUiPresentationScope inherit>
        {published ? (
        <ModalCardFooterActions>
          {publishedSlug && publishedDestinationId ? (
            <RoundButton
              display="secondary"
              title={t('capabilities.store.community.publish.openMyListings')}
              testID="store.publish.mine"
              onPress={() => {
                onClose();
                const href = buildPluginsHomeRoute('app', {
                  view: 'mine',
                  listing: publishedSlug,
                  listingDestination: publishedDestinationId,
                });
                const result = runGuardedNavigation(() => router.push(href as Parameters<typeof router.push>[0]));
                if (result !== true) fireAndForget(result, { tag: 'StorePublishSheet.openMyListings' });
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
          lead={
            <Checkbox
              testID="store.publish.consent"
              checked={consent}
              label={byline
                ? t('capabilities.store.community.publish.consentAs', { name: byline })
                : t('capabilities.store.community.publish.consent')}
              disabled={phase.kind === 'publishing' || !publisherFacts}
              onChange={setConsent}
            />
          }
        >
          <RoundButton
            title={t('capabilities.store.community.publish.primary')}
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
    consent,
    onClose,
    phase.kind,
    props.name,
    publish,
    published,
    publisherFacts,
    publishedDestinationId,
    publishedSlug,
    router,
    setChrome,
    title,
  ]);

  const bylineFact = { label: t('capabilities.store.community.publish.byline'), value: byline };
  const licenceFact = { label: t('capabilities.store.community.publish.licence'), value: license };
  const listedOn = t('capabilities.store.community.publish.listedOn');
  const facts = published ? [
    { label: t('capabilities.store.community.publish.link'), value: phase.slug },
    { label: t('capabilities.store.community.publish.version'), value: `v${phase.version}` },
    { label: listedOn, value: phase.destination.label },
    licenceFact,
    bylineFact,
  ] : [
    { label: t('capabilities.store.community.publish.visibility'), value: t('capabilities.store.community.publish.visibilityValue') },
    bylineFact,
    licenceFact,
    ...(selectedDestination ? [{ label: listedOn, value: selectedDestination.label }] : []),
  ];
  const coverKey = storeGalleryMetadata(draft.gallery).cover;
  const cover = draft.gallery?.items.find(item => item.key === coverKey);
  const preview = <PublicationCardPreview card={{
    title, summary, byline, kind: publication.registryKind, newListing: !publishedAs,
    coverUri: cover ? storeGalleryImageUri(cover) : undefined,
  }} />;

  const { payload } = props.publication;
  const content = isStoreArtifactPayload(payload) || isStoreExactDocumentPayload(payload) || payload.kind === 'asset' ? (
    <View style={styles.section} testID="store.publish.content">
      {payload.kind === 'designTemplate' ? null : <View style={styles.asideHead}>
        <Text variant="label" emphasis="semiBold">{t('capabilities.store.community.publish.contentTitle')}</Text>
        <Text variant="meta" style={styles.quiet}>
          {t('capabilities.store.community.publish.contentHint')}
        </Text>
      </View>}
      <StorePayloadPreview payload={payload} title={props.name} exact bounded collapseVisual={payload.kind === 'designTemplate'} />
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
            <View style={styles.aside(phone)}>{preview}</View>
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
  const previewFailure = activePreview && !activePreview.ok ? activePreview : null;
  const failure = phase.kind === 'draft' ? phase.failure ?? previewFailure : null;
  const needsPreviewRetry = previewFailure || failure?.code === 'byline_changed'
    || expectedWorkflowVersion !== undefined && failure?.code === 'version_exists';
  return (
    <CorePluginUiPresentationScope>
      <View style={[styles.grid(phone), { paddingHorizontal: gutter }]}>
        {!publishedAs ? <View style={styles.form}>
          {!publishedAs && destinations.length > 1 ? (
            <HappierField
              label={t('capabilities.store.community.publish.destinationLabel')}
              description={t('capabilities.store.community.publish.destinationHint')}
              theme={pluginTheme}
            >
              <HappierRadioChoiceList<string>
                presentation="rows"
                theme={pluginTheme}
                options={destinations.map((dest) => ({
                  id: dest.id,
                  title: dest.label,
                }))}
                accessibilityLabel={t('capabilities.store.community.publish.destinationLabel')}
                value={selectedDestination?.id ?? null}
                disabled={disabled}
                onChange={(id) => {
                  if (id === selectedDestination?.id) return;
                  setConsent(false);
                  setPhase({ kind: 'draft', failure: null });
                  setPreviewState(null);
                  setSelectedDestinationId(id);
                }}
                testIDPrefix="store.publish.destination"
              />
            </HappierField>
          ) : null}
          <HappierField
            label={t('capabilities.store.community.publish.titleLabel')}
            theme={pluginTheme}
            hint={deriveStoreListingSlug(draft.title) || undefined}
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
          {/* The same free-text Category My listings edits later; it files the listing in the Store. */}
          <HappierField
            label={t('capabilities.store.community.publish.categoryLabel')}
            hint={t('capabilities.store.community.publish.categoryHint')}
            theme={pluginTheme}
          >
            <HappierTextField
              label={t('capabilities.store.community.publish.categoryLabel')}
              value={draft.category ?? ''}
              disabled={disabled}
              onChangeText={(value) => update('category', value)}
              theme={pluginTheme}
              testID="store.publish.category"
            />
          </HappierField>
          <HappierField
            label={t('capabilities.store.community.publish.summaryLabel')}
            hint={t('capabilities.store.community.publish.summaryHint')}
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
          <HappierField
            label={t('capabilities.store.community.publish.descriptionLabel')}
            description={t('capabilities.store.community.publish.descriptionHint')}
            theme={pluginTheme}
          >
            <MarkdownCodeEditorField
              value={draft.description}
              onChange={(value) => update('description', value)}
              resetKey={`store-publish:${props.publication.registryKind}:${props.name}`}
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
          <HappierField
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
          </HappierField>
          <HappierField
            label={t('capabilities.store.community.publish.licenceLabel')}
            description={t('capabilities.store.community.publish.licenceHint')}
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
            hint={t('capabilities.store.community.publish.bylineHint')}
            theme={pluginTheme}
          >
            <HappierTextField
              label={t('capabilities.store.community.publish.bylineLabel')}
              value={publicByline ?? draft.byline}
              disabled={disabled || !publisherFacts || publicByline !== null}
              required
              onChangeText={(value) => update('byline', value)}
              theme={pluginTheme}
              testID="store.publish.byline"
            />
          </HappierField>
        </View> : null}
        <View style={styles.aside(phone)}>
          <View style={styles.asideHead}>
            <Text variant="label" emphasis="semiBold">{t('capabilities.store.community.publish.previewTitle')}</Text>
            <Text variant="meta" style={styles.quiet}>
              {t('capabilities.store.community.publish.previewHint')}
            </Text>
          </View>
          {preview}
          <HappierMetadata theme={pluginTheme} entries={facts} />
          {content}
          {props.publication.removed ? <View style={styles.removed}>
            <View style={styles.asideHead}>
              <Text variant="label" emphasis="semiBold">{t('capabilities.store.community.publish.removedTitle')}</Text>
              <Text variant="meta" style={styles.quiet}>
                {t('capabilities.store.community.publish.removedHint')}
              </Text>
            </View>
            {props.publication.removed.length === 0 ? (
              <Text variant="meta" style={styles.quiet}>
                {t('capabilities.store.community.publish.removedNothing')}
              </Text>
            ) : (
              props.publication.removed.map((item) => (
                <Text key={item.label} variant="meta" style={styles.quiet}>
                  {`${item.label} · ${item.detail}`}
                </Text>
              ))
            )}
          </View> : null}
          {phase.kind === 'draft' && (failure || !selectedDestination) ? (
            <SurfaceStateCard
              kind="error"
              size="line"
              testID="store.publish.failure"
              title={storePublishFailureMessage(failure ?? { ok: false, code: 'not_found' })}
              action={needsPreviewRetry ? {
                label: t('common.retry'), testID: 'store.publish.preview.retry', onPress: refreshPreview,
              } : undefined}
            />
          ) : null}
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
  removed: { gap: theme.space.s6 },
  section: { gap: theme.space.s8 },
  quiet: { color: theme.colors.text.secondary },
  result: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
}));
