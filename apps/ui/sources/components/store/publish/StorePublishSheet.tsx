import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Checkbox } from '@happier-dev/plugin-ui/components';
import {
  HappierField,
  HappierMetadata,
  HappierRadioChoiceList,
  HappierTextField,
} from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useProfile } from '@/sync/store/hooks';
import {
  publishCommunityListingToDestination,
  publishCommunityListingVersionToDestination,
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
  const profileName = useProfile((profile) => profile.name ?? null);
  const [draft, setDraft] = React.useState<StorePublishDraft>(() => ({
    title: props.name,
    summary: '',
    description: '',
    tags: '',
    category: '',
    licence: 'ccBy',
    customLicence: '',
    byline: profileName ?? '',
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
  const input = buildStorePublishInput(draft, props.publication);
  const byline = draft.byline.trim();
  const { setChrome, onClose, publishedAs, onPublished, publication } = props;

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
    if (!consent || !selectedDestination) return;
    if (!publishedAs && !input) return;
    setPhase({ kind: 'publishing' });
    const result = publishedAs
      ? await publishCommunityListingVersionToDestination(selectedDestination, publishedAs.listingId, {
          version: publication.payload.version,
          payload: publication.payload,
        })
      : await publishCommunityListingToDestination(selectedDestination, input!);
    if (result.ok) await saveSourceLink({ ...result.value, destination: selectedDestination });
    else setPhase({ kind: 'draft', failure: result });
  }, [consent, input, publication.payload, publishedAs, saveSourceLink, selectedDestination]);

  const published = phase.kind === 'published';
  const publishedSlug = published ? phase.slug : null;
  const publishedDestinationId = published ? phase.destination.id : null;
  const canPublish = phase.kind === 'draft' && consent && selectedDestination !== undefined && (publishedAs !== undefined || input !== null);
  const title = draft.title.trim() || props.name;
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
              disabled={phase.kind === 'publishing'}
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
    publishedDestinationId,
    publishedSlug,
    router,
    setChrome,
    title,
  ]);

  const facts = [
    { label: t('capabilities.store.community.publish.visibility'), value: t('capabilities.store.community.publish.visibilityValue') },
    { label: t('capabilities.store.community.publish.byline'), value: byline },
    { label: t('capabilities.store.community.publish.licence'), value: storePublishLicenceName(draft) },
    ...(published
      ? [
          { label: t('capabilities.store.community.publish.listedOn'), value: phase.destination.label },
          { label: t('capabilities.store.community.publish.link'), value: phase.slug },
          { label: t('capabilities.store.community.publish.version'), value: `v${phase.version}` },
        ]
      : selectedDestination ? [{ label: t('capabilities.store.community.publish.listedOn'), value: selectedDestination.label }] : []),
  ];
  const preview = (
    <View style={styles.preview} testID="store.publish.preview">
      <View style={styles.previewHead}>
        <StoreItemMark
          facts={{ kind: props.publication.registryKind, title, listing: true }}
          size={40}
        />
        <View style={styles.previewText}>
          <Text variant="label" emphasis="semiBold" numberOfLines={2}>
            {title}
          </Text>
          <Text variant="meta" style={styles.quiet} numberOfLines={1}>
            {[
              byline,
              storeKindWord(props.publication.registryKind),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>
      </View>
      {draft.summary.trim() ? (
        <Text variant="body" style={styles.quiet} numberOfLines={3}>
          {draft.summary.trim()}
        </Text>
      ) : null}
    </View>
  );

  const { payload } = props.publication;
  const content = isStoreArtifactPayload(payload) || isStoreExactDocumentPayload(payload) || payload.kind === 'asset' ? (
    <View style={styles.section} testID="store.publish.content">
      <View style={styles.asideHead}>
        <Text variant="label" emphasis="semiBold">{t('capabilities.store.community.publish.contentTitle')}</Text>
        <Text variant="meta" style={styles.quiet}>
          {t('capabilities.store.community.publish.contentHint')}
        </Text>
      </View>
      <StorePayloadPreview payload={payload} title={props.name} exact bounded />
    </View>
  ) : null;

  if (published)
    return (
      <CorePluginUiPresentationScope>
        <View
          style={[styles.result, { paddingHorizontal: gutter }]}
          testID="store.publish.result"
        >
          {preview}
          <HappierMetadata theme={pluginTheme} entries={facts} />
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
  return (
    <CorePluginUiPresentationScope>
      <View style={[styles.grid(phone), { paddingHorizontal: gutter }]}>
        <View style={styles.form}>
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
                onChange={setSelectedDestinationId}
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
              value={draft.byline}
              disabled={disabled}
              required
              onChangeText={(value) => update('byline', value)}
              theme={pluginTheme}
              testID="store.publish.byline"
            />
          </HappierField>
        </View>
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
          {phase.kind === 'draft' && (phase.failure || !selectedDestination) ? (
            <SurfaceStateCard
              kind="error"
              size="line"
              testID="store.publish.failure"
              title={storePublishFailureMessage(phase.failure ?? { ok: false, code: 'not_found' })}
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
  preview: {
    gap: theme.space.s8,
    padding: theme.space.s16,
    borderRadius: theme.borderRadius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.base,
  },
  previewHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  previewText: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  removed: { gap: theme.space.s6 },
  section: { gap: theme.space.s8 },
  quiet: { color: theme.colors.text.secondary },
  result: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
}));
