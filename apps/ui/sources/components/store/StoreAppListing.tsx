import { DeploymentTemplateMappingCorrection } from '@/components/projects/deployments/DeploymentTemplateMappingCorrection';
import { formatContentDigestPrefix } from '@/utils/formatContentDigestPrefix';
import { describeTemplateDiagnostic } from './describeTemplateDiagnostic';
import { storePublisherLine } from './catalog/StoreVerifiedBadge';
import { isStorePublisherVerified } from './catalog/storeCommunityFacts';
import { useRegistrySourceDescriptor } from '@/registries/useRegistrySourceRevision';
import { appListingByline, appListingCatalogFacts, appListingHeadlineFacts, appListingImage, appListingProse, curatedListingSentence } from './catalog/storeAppListingFacts';
import { useRegistryCuration } from '@/registries/useRegistrySuggestions';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import * as React from 'react';
import { useStoreChosenMachine } from '@/components/settings/plugins/model/useStoreMachineScope';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
  CapabilityAddDetailAction,
  CapabilityListingDetail,
  type CapabilityListingConfig,
} from '@/components/capabilities/add/CapabilityAddModal';
import { CapabilityListingSections } from '@/components/capabilities/add/CapabilityListingSections';
import { CapabilityDetailHeader } from '@/components/capabilities/detail/CapabilityDetailHeader';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { storeListingShareUrl } from './storeListingShareUrl';
import { useIsFocused, useIsPresented } from '@/components/appShell/workspace/destinationRoute';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { StoreItemMark, type StoreMarkFacts } from './catalog/StoreItemMark';
import { storeKindWord } from './catalog/storeKindCopy';
import { storeCuratedRegistryCategories, storeRegistryCurationIdentity } from './catalog/storeRegistryCuration';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { admitRegistrySummaryMark } from '@/registries/registryBrandMark';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { Modal } from '@/modal';
import { t } from '@/text';

import { catalogText, showStoreAppPreparation } from './StoreAppPreparation';
import { useStoreListingName, useStoreListingPaneTitle } from './storeListingPaneTitle';
import type { SavedMachinePresetReference } from '@/sync/domains/machines/presets/machinePresetEditDraft';
import { StoreAddToPresetButton, StorePresetEditorHandoff, StorePresetSavedAction, type StorePresetChoice } from './presets/StoreAddToPreset';
import { storeAppPresetItem, type StorePresetDoorItem } from './presets/storePresetDoor';
import {
  useStoreAppListing,
  type StoreAppListingSelection,
  type StoreAppListingState,
} from './useStoreAppListing';

export type StoreAppListingControllerState = Readonly<{
  listing: StoreAppListingState | null;
  lifetime: ServerAccountScopeLifetime | null;
}>;

/**
 * The App listing's data leaf (STORE-EDITORIAL's one hook): mounted only once the active Registry Account
 * exists, and read only while the listing is presented.
 */
export function StoreAppListingController(
  props: Readonly<{
    selection: StoreAppListingSelection;
    lifetime?: ServerAccountScopeLifetime;
    children: (state: StoreAppListingControllerState) => React.ReactNode;
  }>,
): React.ReactNode {
  const activeLifetime = useActiveServerAccountScopeLifetime();
  const lifetime = props.lifetime ?? activeLifetime;
  const { sourceId, itemId, version } = props.selection;
  // The host keys this controller by the exact pointer; the selection stays one value for its lifetime.
  const selection = React.useMemo(
    () => ({ sourceId, itemId, ...(version ? { version } : {}) }),
    [sourceId, itemId, version],
  );
  if (!lifetime) return props.children({ listing: null, lifetime: null });
  const key = JSON.stringify([
    lifetime.scope.serverId,
    lifetime.scope.accountId,
  ]);
  return (
    <StoreAppListingRead
      key={key}
      lifetime={lifetime}
      selection={selection}
    >
      {props.children}
    </StoreAppListingRead>
  );
}

function StoreAppListingRead(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    selection: StoreAppListingSelection;
    children: (state: StoreAppListingControllerState) => React.ReactNode;
  }>,
): React.ReactNode {
  const presented = useIsPresented();
  const demand = React.useMemo(() => ({ presented }), [presented]);
  const listing = useStoreAppListing({
    selection: props.selection,
    lifetime: props.lifetime,
    demand,
  });
  return props.children({ listing, lifetime: props.lifetime });
}

export type StoreAppListingPresented = Extract<
  StoreAppListingState,
  { kind: 'ready' | 'needs_review' }
>;

/**
 * One App listing (lab store `h:detail`): who it is and its one action, the headline facts, what it runs and
 * can reach, then Versions and Source. A template Happier can't map yet shows what needs review instead of an
 * action that cannot succeed.
 */
export function StoreAppListing(
  props: Readonly<{
    state: StoreAppListingPresented;
    lifetime: ServerAccountScopeLifetime;
    pushed: boolean;
    onClose: () => void;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const { state, lifetime } = props;
  const initialMachine = useStoreChosenMachine();
  const { item } = state;
  const summary = item.summary;
  const name = storeAppListingName(state);
  const ready = state.kind === 'ready' ? state : null;
  // Saving the pinned App and its correction to a preset deploys nothing.
  const templateRef = ready?.templateRef;
  const appMappingCorrection = ready?.appMappingCorrection;
  const presetItem = React.useMemo(
    (): StorePresetDoorItem | null => templateRef ? storeAppPresetItem(name, templateRef, appMappingCorrection) : null,
    [templateRef, name, appMappingCorrection],
  );
  const [presetHandoff, setPresetHandoff] = React.useState<StorePresetChoice | SavedMachinePresetReference | null>(null);
  const savedPreset = presetHandoff && 'id' in presetHandoff ? presetHandoff : null;
  const choice = presetHandoff && 'preset' in presetHandoff ? presetHandoff : null;
  const returnFromPreset = React.useCallback((saved?: SavedMachinePresetReference) => setPresetHandoff(saved ?? null), []);
  // The App's header carries its kind in the kicker, so the pane around it stays bare (S10 fix 7); a phone page's bar
  // names the App (lab store `h:detail`).
  useStoreListingPaneTitle(choice || props.pushed ? null : '');
  useStoreListingName(choice ? null : name);
  // The listing that asked owns its install sheet: once it stops being presented (a route change, Back, a
  // closed pane) the sheet is withdrawn with it, never left open over another page.
  const focused = useIsFocused();
  const visible = useLayoutPresentationActive();
  const presented = focused && visible;
  const sheetId = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (presented || !sheetId.current) return;
    Modal.hide(sheetId.current);
    sheetId.current = null;
  }, [presented]);
  React.useEffect(() => () => {
    if (sheetId.current) Modal.hide(sheetId.current);
  }, []);

  const config: CapabilityListingConfig<typeof item> = {
    testID: 'store.app.listing',
    catalog: {
      itemKey: () => JSON.stringify([summary.sourceId, summary.itemId]),
    },
    detailFooter: () => ({
      primary: {
        label: t('capabilities.store.appPage.install'),
        onPress: async () => {
          if (ready) sheetId.current = showStoreAppPreparation({ ready, lifetime, name, initialMachine });
          return null;
        },
        ...(ready
          ? {}
          : {
              disabledReason: t('capabilities.store.appPage.needsReviewHint'),
            }),
      },
      ...(savedPreset ? { secondary: <StorePresetSavedAction testID="store.app.listing.addToPreset" preset={savedPreset} /> }
        : presetItem ? { secondary: (
        <StoreAddToPresetButton
          testID="store.app.listing.addToPreset"
          serverId={lifetime.scope.serverId}
          item={presetItem}
          name={name}
          onChoose={setPresetHandoff}
        />
      ) } : {}),
      provenance: (
        <Text variant="meta" style={{ color: theme.colors.text.secondary }}>
          {t('capabilities.store.appPage.installNote')}
        </Text>
      ),
    }),
    renderDetail: () => <StoreAppListingBody state={state} scope={lifetime.scope} />,
  };
  if (choice && presetItem) {
    return <StorePresetEditorHandoff choice={choice} item={presetItem} onReturn={returnFromPreset} />;
  }
  return (
    <CapabilityListingDetail
      config={config}
      item={item}
      onClose={props.onClose}
      pushed={props.pushed}
    />
  );
}

/**
 * The App listing's body (identity, headline facts, what it runs and can reach, Versions and Source): the Store's
 * listing and the Deploy an app chooser show the same words for one App; each host supplies its own one action.
 */
export function StoreAppListingBody(props: Readonly<{ state: StoreAppListingPresented; scope?: ServerAccountScope }>): React.ReactElement {
  const { theme } = useUnistyles();
  const { state } = props;
  const { item, catalogRef } = state;
  const summary = item.summary;
  const app = state.kind === 'ready' ? state.app : null;
  const name = storeAppListingName(state);
  // The same mark the App's Store row draws (one owner for list and detail, D28): its admitted artwork, else the kind's.
  const markFacts = React.useMemo(
    (): StoreMarkFacts => ({ kind: 'app', title: summary.title, brand: admitRegistrySummaryMark(summary).brandMark ?? null }),
    [summary],
  );
  const presented = useIsPresented();
  // The strip keeps only what no row below says again (S10 fix 9): volumes and the first-run admin are rows.
  const facts = React.useMemo((): FactStripFact[] => !app ? [] : appListingHeadlineFacts({
    services: app.compose.services.length,
    memoryBytes: app.minimumResources?.memoryBytes ?? null,
    license: state.license,
  }).map((fact): FactStripFact => {
    switch (fact.key) {
      case 'runs': return { key: fact.key, label: t('capabilities.store.appPage.runsLabel'),
        value: t('capabilities.store.appPage.services', { count: fact.services }) };
      case 'needs': return { key: fact.key, label: t('capabilities.store.appPage.needsLabel'),
        value: t('capabilities.store.appPage.memory', { size: formatAppDataBytes(fact.memoryBytes, { kind: 'memory' }) }) };
      case 'licence': return { key: fact.key, label: t('capabilities.store.appPage.licenceLabel'), value: fact.license };
    }
  }), [app, state.license]);
  const image = React.useMemo(() => app ? appListingImage(app.compose) : null, [app]);
  // The sentence the App's row shows, from the curation the Store already reads (S10 fix 8).
  const curation = useRegistryCuration({ ...(props.scope ? { scope: props.scope } : {}) }, presented);
  const curated = React.useMemo(() => curatedListingSentence(curation.curation, summary), [curation.curation, summary]);
  const { categoryByIdentity } = React.useMemo(() => storeCuratedRegistryCategories(curation.curation), [curation.curation]);
  const category = categoryByIdentity.get(storeRegistryCurationIdentity(summary))?.title ?? summary.appMetadata?.category?.trim();

  const catalogSource = useRegistrySourceDescriptor(summary.sourceId, presented, props.scope);
  const catalogFacts = appListingCatalogFacts({ version: summary.version, appVersion: app?.data?.version,
    repository: summary.links?.repository, catalog: catalogSource });
  // The exact pin is a catalog fact, not a version: it titles Versions only when nothing else can (S10 fix 11).
  const exactPin = catalogRef.kind === 'gitTree' ? (catalogRef.commit.trim()
    ? t('capabilities.store.appPage.catalogCommit', { ref: catalogRef.commit.trim().slice(0, 7) }) : null)
    : catalogRef.kind === 'version' ? (catalogRef.version.trim() && catalogRef.version.trim() !== '0.0.0' ? catalogRef.version.trim() : null)
    : catalogRef.digest.trim() ? t('capabilities.store.appPage.catalogContent', { ref: formatContentDigestPrefix(catalogRef.digest.trim()) }) : null;
  const release = catalogFacts.version?.trim();
  // The version the install runs: the App's release, else the image tag its primary service follows.
  const appRelease = release === '0.0.0' ? null : release || null;
  const imageTag = state.kind === 'ready' ? state.imageTag : null;
  const runs = appRelease ?? (imageTag ? t('capabilities.store.appPage.imageTagVersion', { tag: imageTag }) : null);
  const versionTitle = runs ?? exactPin;
  const website = summary.links?.website ?? app?.documentationUrl;
  const byline = React.useMemo(() => appListingByline({ summary, curation: curation.curation, repository: catalogFacts.repository,
    website, sourceTitle: catalogFacts.sourceTitle, version: runs }), [summary, curation.curation, catalogFacts.repository, website, catalogFacts.sourceTitle, runs]);
  const menuItems = useStoreAppListingMenu(summary, props.scope);
  const current = catalogFacts.sourceTitle
    ? t('capabilities.detail.listing.currentIn', { source: catalogFacts.sourceTitle }) : t('capabilities.detail.listing.current');
  const versionNote = summary.updatedAt
    ? `${current} · ${t('capabilities.store.appPage.updated', { date: formatCalendarDate(summary.updatedAt) })}` : null;
  const prose = appListingProse({ curated, summary: summary.description, about: catalogText(app?.description) });
  // What it is above the name: the kind and, when the catalog files it, its category (S10 fix 7).
  const kicker = [storeKindWord('app'), category].filter(Boolean).join(' · ');
  // A verified creator is named with the check beside the name; otherwise the name is one of the header's facts.
  const verified = isStorePublisherVerified(summary.publisher);
  const glyph = (icon: IconName) => (
    <Icon name={icon} size={ICON_SIZE.md} color={theme.colors.text.secondary} />
  );

  return (
    <View>
      <ItemGroup surface="none" header="none">
        <BareSectionContent>
          <View style={styles.head}>
            <CapabilityDetailHeader
              testID="store.app.listing.header"
              mark={<StoreItemMark facts={markFacts} size={30} />}
              kicker={kicker}
              title={name}
              details={verified ? storePublisherLine(summary.publisher, summary.publisher?.name ?? '', 'store.app.verified') : null}
              {...(prose.purpose ? { purpose: prose.purpose } : {})}
              facts={{
                // Who makes it, who vouches for it and the version it runs, on one line; the kind leads the kicker.
                extra: [
                  verified ? null : byline.maker,
                  byline.pickedByHappier ? t('capabilities.store.appPage.pickedByHappier') : byline.sourceTitle,
                  byline.version,
                ].filter((fact): fact is string => Boolean(fact)),
              }}
              menuItems={menuItems}
              menuInPhoneBar
            />
            <CapabilityAddDetailAction />
            {facts.length > 0 ? (
              <View style={styles.facts}>
                <FactStrip testID="store.app.listing.facts" facts={facts} />
              </View>
            ) : null}
            {prose.about ? (
              <Text
                variant="reading"
                style={{ color: theme.colors.text.primary }}
              >
                {prose.about}
              </Text>
            ) : null}
          </View>
        </BareSectionContent>
      </ItemGroup>
      {state.kind === 'needs_review' ? (
        <ItemGroup
          testID="store.app.listing.review"
          title={t('capabilities.store.appPage.reviewTitle')}
          description={t('capabilities.store.appPage.reviewDescription')}
        >
          {state.diagnostics.map((diagnostic) => (
            <Item
              key={`${diagnostic.field}:${diagnostic.reason}`}
              mode="info"
              icon={glyph('warning-circle')}
              title={
                <Text variant="body" style={styles.mono}>
                  {diagnostic.field}
                </Text>
              }
              subtitle={describeTemplateDiagnostic(diagnostic.reason)}
            />
          ))}
        </ItemGroup>
      ) : null}
      {state.kind === 'needs_review' && state.reviewSource ? <DeploymentTemplateMappingCorrection
        source={state.reviewSource} onReview={state.correctMappings} testID="store.app.mapping" /> : null}
      {app ? (
        <ItemGroup title={t('capabilities.store.appPage.reachTitle')}>
          {image ? (
            <Item
              testID="store.app.listing.image"
              mode="info"
              icon={glyph('package')}
              title={<Text variant="body" style={styles.mono}>{image.reference}</Text>}
              subtitle={image.pinned ? t('capabilities.store.appPage.imagePinned')
                : t('capabilities.store.appPage.imageFollowsTag', { tag: image.tag ?? 'latest' })}
            />
          ) : null}
          {app.domains.map((domain) => (
            <Item
              key={`domain:${domain.key}`}
              testID={`store.app.listing.domain.${domain.key}`}
              mode="info"
              icon={glyph('globe')}
              title={
                domain.protocol === 'tcp'
                  ? t('capabilities.store.appPage.internalTitle', {
                      service: domain.service,
                      port: domain.containerPort,
                    })
                  : t('capabilities.store.appPage.addressTitle')
              }
              subtitle={t('capabilities.store.appPage.addressBody', {
                service: domain.service,
                port: domain.containerPort,
              })}
            />
          ))}
          {app.volumes.some((volume) => volume.persistent) ? (
            <Item
              mode="info"
              icon={glyph('hard-drives')}
              title={t('capabilities.store.appPage.keptTitle', {
                count: app.volumes.filter((volume) => volume.persistent)
                  .length,
              })}
              subtitle={t('capabilities.store.appPage.keptBody', {
                count: app.volumes.filter((volume) => volume.persistent).length,
              })}
            />
          ) : null}
          {app.generatedSecrets.length > 0 ? (
            <Item
              mode="info"
              icon={glyph('key')}
              title={t('capabilities.store.appPage.secretsTitle', {
                count: app.generatedSecrets.length,
              })}
              subtitle={t('capabilities.store.appPage.secretsBody')}
            />
          ) : null}
          {app.firstRunSetup ? (
            <Item
              testID="store.app.listing.firstRun"
              mode="info"
              icon={glyph('user-circle')}
              title={t('capabilities.store.appPage.firstRunTitle')}
              subtitle={t('capabilities.store.appPage.firstRunBody')}
            />
          ) : null}
        </ItemGroup>
      ) : null}
      <CapabilityListingSections
        testID="store.app.listing"
        facts={{
          version: versionTitle,
          versionNote,
          license: state.license,
          catalogTemplateLicense: summary.appMetadata?.catalogTemplateLicense,
          sourceTitle: catalogFacts.sourceTitle,
          links: {
            ...(catalogFacts.repository
              ? { repository: catalogFacts.repository }
              : {}),
            ...(website ? { website } : {}),
          },
        }}
      />
    </View>
    );
}

/** The listing's rare operations behind its ⋯. */
function useStoreAppListingMenu(summary: Readonly<{ sourceId: string; itemId: string }>, scope: ServerAccountScope | undefined): readonly PageHeaderMenuAction[] {
  const copy = useClipboardWrite(scope);
  const { sourceId, itemId } = summary;
  return React.useMemo(() => [{
    id: 'copyLink',
    title: t('shareSheet.copyLink'),
    testID: 'store.app.listing.copyLink',
    onSelect: async () => {
      const copied = await copy(storeListingShareUrl(buildStoreListingRoute({ type: 'registryItem', kind: 'app', sourceId, itemId })));
      publishPresentationNotice({ key: 'store.app.listing.copyLink', severity: copied ? 'info' : 'error',
        message: t(copied ? 'shareSheet.linkCopied' : 'shareSheet.copyLinkFailed') });
    },
  }], [copy, itemId, sourceId]);
}

/** The App's name as its listing says it: the template's own title, else the catalog's. */
export function storeAppListingName(state: StoreAppListingPresented): string {
  return catalogText(state.kind === 'ready' ? state.app.title : undefined) ?? state.item.summary.title;
}

const styles = StyleSheet.create((theme) => ({
  head: { gap: theme.space.s8 },
  facts: { paddingTop: theme.space.s12 },
  mono: { ...Typography.mono() },
}));
