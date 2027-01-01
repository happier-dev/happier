import { actionInputOptionValueKey } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { MarketplaceCatalogReferenceV1 } from '@happier-dev/protocol/marketplace';
import type { HappierCapabilityFactsInput } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { StoreProjectScopeChip } from './StoreProjectScopeChip';
import { StoreCatalogChips } from './StoreCatalogChips';
import { storePublisherLine } from './catalog/StoreVerifiedBadge';
import { isStorePublisherVerified, storeCommunityFacts, storeVerificationLabel } from './catalog/storeCommunityFacts';
import { storeCuratedRegistryCategories, storeCuratedRegistryItems, storeRegistryCurationIdentity } from './catalog/storeRegistryCuration';
import { StoreAppDefinitionEntries } from './StoreAppDefinitionEntries';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Icon } from '@/components/ui/icons/Icon';
import { ITEM_CHEVRON_SIZE } from '@/components/ui/lists/itemDensityMetrics';
import {
  Collection,
  type CollectionAnatomy,
  type CollectionGroupAction,
  useHappierCollection,
} from '@happier-dev/plugin-ui';
import { HAPPIER_PICKS_SOURCE_ID, type RegistrySourceDescriptorV1, type RegistryKindV1 } from '@happier-dev/protocol/registries';
import type { AccountProviderDeclarationV1 } from '@happier-dev/protocol/providers/catalog/accountModelProjectionV1';

import { RegistryShelfAddControl, registryShelfAddControlEndInset } from '@/components/capabilities/add/RegistryShelf';
import { buildCapabilityCollectionAnatomy } from '@/components/capabilities/row/buildCapabilityCollectionAnatomy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { storeEditorialGroupKey } from './catalog/storeEditorialIdentity';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { RegistrySourcesUnavailable } from '@/components/capabilities/add/RegistrySourcesUnavailable';
import { Text } from '@/components/ui/text/Text';
import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';
import { useRegistrySources } from '@/registries/useRegistrySources';
import { registrySourceFailureLine, type RegistryFailureStatus } from '@/registries/describeRegistrySourceStatus';
import { useStoreDirectoryState } from '@/components/settings/plugins/model/usePluginsOpenItem';
import { useMcpAdded, useSkillAdded, useAgentAdded, useAssetPackAdded, useCopyAdded, useProviderAdded } from './catalog/storeAdded';
import { useStoreOpenReference, useOpenStoreCategory } from './catalog/useStoreOpenReference';
import { StoreItemMark } from './catalog/StoreItemMark';
import { hydrateStoreRegistryIdentity, StoreRegistryIdentityProvider } from './catalog/StoreRegistryIdentity';
import { StoreListingPaneHost, StoreListingPaneOpenContext, useOpenStoreListing, useStoreListingSelection } from './StoreListing';
import { StoreBrowserExtensionInstallResult, StoreBrowserExtensionLinkResult } from './StoreBrowserExtensionLinkResult';
import { readWebStoreExtensionId } from './catalog/storeBrowserExtensions';
import type { StoreListingReference } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import {
  isStoreCopyKind,
  isStoreLibraryKind,
  storeKinds,
  type StoreAgentItem,
  type StoreKind,
  type StoreLibraryKind,
} from './catalog/storeKinds';
import {
  type StoreKindList,
} from './StoreKindScreen';
import { useStoreFilterFields } from './catalog/useStoreFilterFields';
import { StoreDirectory as StoreQueryDirectory, StoreSearch, useSourceCatalogOf, type SourceCatalog, type StoreSearchState } from './StoreSearch';
import type { SettingsCollectionFilter } from '@/components/settings/shell/settingsCollectionAdapter';
import { StoreDiscover } from './StoreDiscover';
import { StoreDiscoverItemMark } from './discover/StoreDirectorySection';
import { StoreDirectoryUnavailable } from './StoreDirectoryUnavailable';
import { StoreFromHappierSection } from './StoreFromHappierSection';
import { useBundledCrewRows, useBundledWorkflowRows } from './storeFromHappierRows';
import { isInvitedStoreKind, StoreKindInvitation } from './StoreKindInvitation';
import { kindCopy } from './catalog/storeKindCopy';
export { kindCopy } from './catalog/storeKindCopy';
import { projectStoreThemeCard, storeThemeSummary, themeMatchesMode, type StoreThemeItem } from './catalog/storeThemes';
import { STORE_THEME_CARD_MIN_WIDTH, useStoreThemeCardAnatomy } from './storeThemeCardAnatomy';
import { getThemeRegistryLifecycle } from '@/theme/profiles/themeTryOnRuntime';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { REGISTRY_SOURCE_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { StoreThemeCardView } from './storeThemeViewTypes';
import type { ThemeProfileMode } from '@/theme/profiles/themeProfileTypes';
import type { RegistryCuration } from '@/registries/useRegistrySuggestions';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { THEME_MINIATURE_CARD_MIN_WIDTH } from '@/components/settings/appearance/ThemeModePreview';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { StoreMachineScopeContext, StoreMachineSelectionContext, useStoreChosenMachine } from '@/components/settings/plugins/model/useStoreMachineScope';
import { usePluginThemeSources } from '@/theme/profiles/usePluginThemeList';
import { accountPetRegistryKey, collectAddedRegistryPets, projectStorePetCard, type StorePetCardView, type StorePetItem } from './catalog/storePets';
import { STORE_PET_CARD_MIN_WIDTH, STORE_PET_CARD_MIN_WIDTH_PHONE, useStorePetCardAnatomy } from './storePetCardAnatomy';
import { useCreatePetSession } from '@/components/pets/useCreatePetSession';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useStorage, usePeripheralFeedDemand } from '@/sync/domains/state/storage';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { retainDeep, retainKeyedRows } from '@/sync/domains/state/structuralSharing';

export type StoreDirectoryKind = Exclude<StoreKind, 'plugin' | 'software'>;
/** The catalog row's mark box draws a bare logo at this size inside it (S10 catalogRow). */
export const ROW_MARK_PX = 26;
/** Rows a long section previews before its All N › (two rows of the wide page's two columns). */
export const STORE_SECTION_PREVIEW_ROWS = 4;
/** The page is the scroller: the directory's Collection draws none of its own. */
const passThroughScroller = (children: React.ReactNode) => children;

/** One directory row: the native item it came from and how it reads, never a second identity. */
export type DirectoryRow = Readonly<{
  key: string;
  title: string;
  description: string | null;
  mark: React.ReactNode;
  group: string;
  facts?: HappierCapabilityFactsInput;
  /** Opens its listing (the pane beside the page, or its own page on a phone). */
  open: () => void;
  disabled?: boolean;
  /** The + : the kind's own Add owner at this exact item. Defaults to `open` (rows whose home is a page). */
  add?: () => void;
  /** Native action wording for a mixed-kind directory. */
  addLabel?: string;
  /** The Account already holds this exact item (the kind's Installed reader); the + reads Added. */
  added?: boolean;
  /** Built-in entries open their own page; there is nothing to add. */
  addable?: boolean;
  /** The Registry item a catalog row stands for (`useRegistryRows`), for a host that picks one (Deploy an app). */
  item?: RegistryCatalogItemSummary;
}>;
export type DirectoryGroup = Readonly<{
  key: string;
  title: string;
  description?: string;
  /** Native categories and collections share Discover's source-qualified browse destination. */
  category?: Readonly<{ categoryId: string; catalogSourceId: string; total: number }>;
}>;

/** A Store kind page (lab `h:apps`, translated per kind): header, search with its catalog, then sections of catalog rows. */
export function StoreKindPage(
  props: Readonly<{ kind: StoreDirectoryKind; presented: boolean }>,
): React.ReactNode {
  const demand = React.useMemo(() => ({ presented: props.presented }), [props.presented]);
  const machine = useStoreChosenMachine();
  const machineSelection = React.useContext(StoreMachineSelectionContext);
  if (props.kind === 'browserExtension' && machineSelection && !machine) return <BrowserExtensionMachineRequired presented={props.presented} />;
  return <StoreDiscover demand={demand} project={null}>{({ curation, complete }) =>
    <KindQuery {...props} demand={demand} curation={curation.curation} curationComplete={complete}
      curationRead={curation.layout} />
  }</StoreDiscover>;
}

function BrowserExtensionMachineRequired(props: Readonly<{ presented: boolean }>) {
  const directory = useStoreDirectoryState();
  const machineSelection = React.useContext(StoreMachineSelectionContext)!;
  const query = directory.state?.query ?? '';
  return <StoreKindFrame kind="browserExtension" presented={props.presented}
    query={query} onQueryChange={directory.setQuery}>
    {props.presented ? <StoreBrowserExtensionLinkResult query={query} /> : null}
    <SurfaceStateCard kind="unavailable" size="page" testID="store.kind.browserExtension.needsMachine"
      title={t('widgetGlances.needsMachineTitle')} reason={t('capabilities.store.kinds.browserExtension.chooseMachine')}
      action={{ label: t('settingsPlugins.targetSelection.chooseMachine'), onPress: () => machineSelection.setPickerOpen(true) }} />
  </StoreKindFrame>;
}

/** Reads admitted editorial pages and their stable layout state; other catalog publications leave the page still. */
const KindQuery = React.memo(function KindQuery(props: Readonly<{ kind: StoreDirectoryKind; presented: boolean;
  demand: Readonly<{ presented: boolean }>; curation: RegistryCuration['curation']; curationComplete: boolean; curationRead: RegistryCuration['layout'] }>) {
  const fields = useStoreFilterFields(props.curation, props.presented);
  const directory = useStoreDirectoryState();
  const source = directory.state?.filters.source;
  const sourceIsStated = props.kind !== 'provider' && source?.include.length === 1 && source.exclude.length === 0;
  return <StoreQueryDirectory kind={props.kind} demand={props.demand} fields={fields}
    statedFields={sourceIsStated ? ['source'] : undefined}
    curation={props.curation} curationComplete={props.curationComplete}
    unavailable={<StoreDirectoryUnavailable view="kind" kind={props.kind} />}>
    {state => <KindResults kind={props.kind} presented={props.presented} state={state} curation={props.curation}
      curationRead={props.curationRead} />}
  </StoreQueryDirectory>;
});

function KindResults(props: Readonly<{ kind: StoreDirectoryKind; presented: boolean; state: StoreSearchState;
  curation: RegistryCuration['curation']; curationRead: RegistryCuration['layout'] }>) {
  const { state } = props;
  const { filter } = state;
  const source = filter.filters.source;
  const sourceId = source?.include.length === 1 && source.exclude.length === 0 ? source.include[0]! : null;
  const setSourceId = React.useCallback((id: string | null) => filter.setFilters(filters => {
    const { source: _source, ...rest } = filters;
    return id ? { ...rest, source: { include: [id], exclude: [] } } : rest;
  }), [filter.setFilters]);
  const visible = React.useMemo(() => new Set<unknown>(state.rows), [state.rows]);
  const registryItems = React.useMemo(() => state.rows.filter((row): row is RegistryCatalogItemSummary => 'kind' in row && 'itemId' in row), [state.rows]);
  const editorial = React.useMemo(() => ({ curation: props.curation, sourceFailures: props.curationRead.sourceFailures }),
    [props.curation, props.curationRead.sourceFailures]);
  // Only the page's own kind has a list; the others stay undefined and cost nothing.
  const browserExtension = useVisibleKindList(state.lists.browserExtension, visible, editorial);
  const designTemplate = useVisibleKindList(state.lists.designTemplate, visible, null);
  const designSystem = useVisibleKindList(state.lists.designSystem, visible, null);
  const workflow = useVisibleKindList(state.lists.workflow, visible, null);
  const asset = useVisibleKindList(state.lists.asset, visible, null);
  const starter = useVisibleKindList(state.lists.starter, visible, editorial);
  const app = useVisibleKindList(state.lists.app, visible, editorial);
  const theme = useVisibleKindList(state.lists.theme, visible, null);
  const pet = useVisibleKindList(state.lists.pet, visible, editorial);
  const mcpServer = useVisibleKindList(state.lists.mcpServer, visible, editorial);
  const skill = useVisibleKindList(state.lists.skill, visible, editorial);
  const agent = useVisibleKindList(state.lists.agent, visible, editorial);
  const provider = useVisibleKindList(state.lists.provider, visible, null);
  const library = useVisibleKindList(isStoreLibraryKind(props.kind) ? state.lists[props.kind] : undefined, visible, null);
  const { sourceTitle } = state.catalog;
  const unfiltered = Object.keys(filter.filters).length === 0;
  const browsing = !state.query.trim() && unfiltered;
  // What ships with the App leads its kind's page whatever any catalog answers; a condition asks for catalog rows.
  const bundledWorkflows = useBundledWorkflowRows(state.query, props.kind === 'workflow' && unfiltered);
  const bundledCrews = useBundledCrewRows(state.query, props.kind === 'crew' && unfiltered);
  const catalogsSpeakForEmpty = bundledWorkflows.length + bundledCrews.length === 0;
  // Which modes a theme covers narrows the Themes page from its filter row, beside the catalog (lab C1).
  const [themeMode, setThemeMode] = React.useState<ThemeProfileMode | null>(null);
  // Only a Community Index counts uses, and it answers whole, so ranking the loaded rows ranks all of them.
  const [mostUsedChosen, setMostUsed] = React.useState(false);
  const countsUses = React.useMemo(() => registryItems.some(item => item.adoption !== undefined), [registryItems]);
  const mostUsed = mostUsedChosen && countsUses;
  const condition = props.kind === 'theme' || countsUses ? <>
    {props.kind === 'theme' ? <ThemeModeFilter mode={themeMode} onModeChange={setThemeMode} /> : null}
    {countsUses ? <StoreOrderFilter mostUsed={mostUsed} onMostUsedChange={setMostUsed} /> : null}
  </> : null;
  const frame = (body: React.ReactNode) => (
    <StoreRegistryIdentityProvider items={registryItems}>
    <StoreKindFrame
      kind={props.kind}
      query={state.query}
      onQueryChange={state.setQuery}
      sourceId={sourceId}
      onSourceChange={setSourceId}
      presented={props.presented}
      filter={filter}
      {...(condition ? { condition } : {})}
    >
      {props.kind === 'workflow' ? <StoreFromHappierSection kind="workflow" rows={bundledWorkflows} query={state.query}
        description={t('capabilities.store.startHere.fromHappier.workflow')} /> : null}
      {props.kind === 'crew' ? <StoreFromHappierSection kind="crew" rows={bundledCrews} query={state.query}
        description={t('crews.startersDescription')} /> : null}
      {body}
    </StoreKindFrame>
    </StoreRegistryIdentityProvider>
  );
  // Other browse pages keep their initial editorial wait. A settled curation
  // failure or a retry leaves the directory's own catalogs visible.
  const curationSettled = React.useRef(false);
  if (!props.curationRead.loading) curationSettled.current = true;
  if (kindPageWaitsForCuration({ browsing, kind: props.kind, curationRead: props.curationRead, settled: curationSettled.current })) return frame(
    <SkeletonRows testID={`store.kind.${props.kind}.loading`} rows={5} accessibilityLabel={t('common.loading')} />);
  switch (props.kind) {
    case 'browserExtension': {
      // A pasted Chrome Web Store link or ID installs that extension, whether or not the catalog lists it or is reachable.
      const extensionId = readWebStoreExtensionId(state.query);
      return frame(<>{extensionId ? <StoreBrowserExtensionInstallResult extensionId={extensionId} /> : null}{browserExtension
        ? <RegistryDirectory kind="browserExtension" list={browserExtension} catalog={state.catalog} query={state.query} browsing={browsing} onSeeSource={setSourceId}
          showEmptyState={extensionId === null} />
        : <Directory kind={props.kind} rows={[]} groups={[]} list={{ loading: false, hasNextPage: false }} query={state.query} sourceTitle={sourceTitle}
          showEmptyState={extensionId === null} />}</>);
    }
    case 'designTemplate':
    case 'designSystem':
    case 'workflow': {
      const list = { designTemplate, designSystem, workflow }[props.kind];
      if (list) return frame(<CopyDirectory kind={props.kind} mostUsed={mostUsed} list={list} catalog={state.catalog} query={state.query} presented={props.presented} browsing={browsing} onSeeSource={setSourceId} showEmptyState={catalogsSpeakForEmpty} />);
      break;
    }
    case 'asset':
      if (asset) return frame(<AssetPackDirectory mostUsed={mostUsed} list={asset} catalog={state.catalog} query={state.query}
        presented={props.presented} browsing={browsing} onSeeSource={setSourceId} />);
      break;
    case 'starter':
      if (starter) return frame(<RegistryDirectory kind="starter" addLabel={t('capabilities.store.startProject')} list={starter} catalog={state.catalog}
        query={state.query} browsing={browsing} onSeeSource={setSourceId} />);
      break;
    case 'app':
      if (app) return frame(<RegistryDirectory kind="app" list={app} catalog={state.catalog} query={state.query} browsing={browsing} onSeeSource={setSourceId} />);
      break;
    case 'theme':
      if (theme) return frame(<ThemeDirectory mostUsed={mostUsed} list={theme} sourceTitle={sourceTitle} query={state.query} mode={themeMode} onModeChange={setThemeMode} />);
      break;
    case 'pet':
      if (pet) return frame(<PetDirectory list={pet} sourceTitle={sourceTitle} query={state.query} presented={props.presented}
          browsing={browsing} onSeeSource={setSourceId} />);
      break;
    case 'mcpServer':
      if (mcpServer) return frame(<McpDirectory list={mcpServer} catalog={state.catalog} query={state.query} presented={props.presented} browsing={browsing} onSeeSource={setSourceId} />);
      break;
    case 'skill':
      if (skill) return frame(<SkillDirectory list={skill} catalog={state.catalog} query={state.query} presented={props.presented} browsing={browsing} onSeeSource={setSourceId} />);
      break;
    case 'agent':
      if (agent) return frame(<AgentDirectory list={agent} sourceTitle={sourceTitle} query={state.query} presented={props.presented} browsing={browsing} onSeeSource={setSourceId} />);
      break;
    case 'provider':
      if (provider) return frame(<ProviderDirectory list={provider} query={state.query} presented={props.presented} />);
      break;
    default:
      if (library) return frame(<CopyDirectory kind={props.kind} mostUsed={mostUsed} list={library} catalog={state.catalog} query={state.query} presented={props.presented} browsing={browsing} onSeeSource={setSourceId} showEmptyState={catalogsSpeakForEmpty} />);
  }
  return frame(<Directory kind={props.kind} rows={[]} groups={[]} list={{ loading: false, hasNextPage: false }} query={state.query} sourceTitle={sourceTitle}
    showEmptyState={catalogsSpeakForEmpty} />);
}

type KindListEditorial = Readonly<{ curation: readonly unknown[]; sourceFailures: readonly unknown[] }>;

/**
 * A kind's visible list. Its items, curation and outages keep their arrays across a loading publication (two per kind per
 * keystroke) and across a rebuilt page of the same items, so the directory's row builders see unchanged inputs.
 */
function useVisibleKindList<List extends Readonly<{ items: readonly unknown[]; curation?: readonly unknown[]; sourceFailures?: readonly unknown[] }>>(
  list: List | undefined, visible: ReadonlySet<unknown>, editorial: KindListEditorial | null): List | undefined {
  const held = React.useRef<KindListParts | undefined>(undefined);
  const parts = React.useMemo(() => held.current = retainDeep(held.current, {
    items: list?.items.filter(item => visible.has(item)),
    curation: editorial && list?.curation ? [...editorial.curation, ...list.curation] : list?.curation,
    sourceFailures: editorial && list?.sourceFailures ? [...editorial.sourceFailures, ...list.sourceFailures] : list?.sourceFailures,
  }), [list?.items, list?.curation, list?.sourceFailures, visible, editorial]);
  // The spread keeps the kind's own list type; only arrays it already holds are narrowed or prefixed.
  return React.useMemo(() => list && { ...list, items: parts.items, ...(parts.curation ? { curation: parts.curation } : {}),
    ...(parts.sourceFailures ? { sourceFailures: parts.sourceFailures } : {}) } as List, [list, parts]);
}
type KindListParts = Readonly<{ items: readonly unknown[] | undefined; curation: readonly unknown[] | undefined; sourceFailures: readonly unknown[] | undefined }>;

/** The one decision on whether a kind page waits for curated positions: only while a cold curation is arriving. */
export function kindPageWaitsForCuration(input: Readonly<{ browsing: boolean; kind: StoreDirectoryKind;
  curationRead: Readonly<{ hasValue: boolean; loading: boolean }>; settled?: boolean }>): boolean {
  // Themes and Asset packs get their sections from their own list pages.
  if (input.kind === 'theme' || input.kind === 'asset' || input.kind === 'provider') return false;
  return input.browsing && !input.curationRead.hasValue && input.curationRead.loading && input.settled !== true;
}

/** A kind page's frame: header, search with its one condition beside it, the directory, and the listing pane. */
export function StoreKindFrame(
  props: Readonly<{
    kind: StoreDirectoryKind | 'software' | 'bot';
    query: string;
    onQueryChange: (query: string) => void;
    sourceId?: string | null;
    onSourceChange?: (sourceId: string | null) => void;
    /** A kind whose condition is not a catalog (Software reads one Machine) supplies its own control; `fill` is true where it stacks under the search (a phone). */
    accessory?: React.ReactNode;
    /** The kind's one either-or (Themes' Any | Light | Dark): it ends the filter row on a wide page and takes its own row on a phone. */
    condition?: React.ReactNode;
    presented: boolean;
    filter?: StoreSearchState['filter'];
    children: React.ReactNode;
  }>,
): React.ReactNode {
  const copy = kindCopy(props.kind);
  const registryKind =
    props.kind === 'provider' || props.kind === 'software' ? null : props.kind === 'bot' ? 'plugin' : props.kind;
  // A phone has no room for the condition beside the search: it stacks under it at full width.
  const stacked = useDeviceType() === 'phone';
  const machineSelection = React.useContext(StoreMachineSelectionContext);
  const scopeChip = props.kind === 'browserExtension' && machineSelection
    ? <MachineAdministrationTargetSelector selection={machineSelection.selection} presentation="chip"
      testIDPrefix="store.browserExtension.machine" chipOpen={machineSelection.pickerOpen} onChipOpenChange={machineSelection.setPickerOpen} />
    : <StoreProjectScopeChip />;
  const registrySelect = registryKind && props.onSourceChange ? (
    <CatalogSelect
      kind={registryKind}
      presented={props.presented}
      sourceId={props.sourceId ?? null}
      onSourceChange={props.onSourceChange}
    />
  ) : undefined;
  // Software reads one Machine; Bot templates and portable themes belong to no project.
  const scoped = props.kind !== 'software' && props.kind !== 'bot' && props.kind !== 'theme' && props.kind !== 'pet';
  // A kind's own create entry (Apps' definitions, Create a pet…): the header actions on wide pages, the band on a phone.
  const createEntry = props.kind === 'app' ? <StoreAppDefinitionEntries /> : props.kind === 'pet' ? <CreatePetEntry /> : null;
  return (
    <StoreListingPaneHost title={copy.title} testID={`store.kind.${props.kind}`}>
    <StoreKindFrameBody kind={props.kind} title={copy.title} description={copy.description} search={copy.search}
      stacked={stacked} scoped={scoped} createEntry={createEntry} scopeChip={scopeChip} query={props.query}
      onQueryChange={props.onQueryChange} {...(props.filter ? { filter: props.filter } : {})}
      {...(props.accessory ? { accessory: props.accessory } : {})} {...(registrySelect ? { registrySelect } : {})}
      {...(props.condition ? { condition: props.condition } : {})}>
      {props.children}
    </StoreKindFrameBody>
    </StoreListingPaneHost>
  );
}

/**
 * A kind page's head and directory, inside the listing pane host: with a listing open beside it the head keeps one
 * toolbar row, so the catalog choice leaves the band for the search's filter menu (its Source condition; UI
 * refinements 2026-11-18, Store toolbar).
 */
export function StoreKindFrameBody(props: Readonly<{
  kind: StoreDirectoryKind | 'software' | 'bot';
  title: string;
  description: string;
  search: string;
  stacked: boolean;
  scoped: boolean;
  createEntry: React.ReactNode;
  scopeChip: React.ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
  filter?: StoreSearchState['filter'];
  accessory?: React.ReactNode;
  registrySelect?: React.ReactNode;
  condition?: React.ReactNode;
  children: React.ReactNode;
}>): React.ReactNode {
  const paneOpen = React.useContext(StoreListingPaneOpenContext);
  // With a listing open beside the directory, the catalog choice leaves the band for the search's filter menu (its
  // Source condition), so the head keeps its rows (PAGE-ACCEPT-176 R3-D5).
  const catalogs = props.accessory ?? (paneOpen ? undefined : props.registrySelect);
  // The project scope is the chip under the title at every width (S40 Store "scope below title"; DESIGN Catalogs §1),
  // never a control beside the search; the title row keeps only the kind's one create entry, which a pushed phone
  // page folds into its bar's "⋯" (DESIGN-ACCEPT-STORE-S10-1218 fix 6).
  const scope = props.scoped ? props.scopeChip : null;
  const hasBand = scope != null || catalogs != null || props.condition != null;
  return (
    <ItemList pageColumn="wide" testID={`store.kind.${props.kind}`}>
      <PageContentColumn>
        {/* The main-screen head every main page draws (ruling 11-13), its search open across the column as the Store's
            pages are search-first (owner 12-19), the funnel ending the field; what narrows the page (scope, catalog,
            conditions) sits in the band under it. */}
        <MainScreenHeader
          testID={`store.kind.${props.kind}.header`}
          title={props.title}
          description={props.description}
          {...(props.createEntry ? { actions: props.createEntry } : {})}
          search={{
            value: props.query,
            onChangeText: props.onQueryChange,
            placeholder: props.search,
            testID: `store.kind.${props.kind}.search`,
            open: true,
            ...(props.filter?.filterButton ? { trailing: props.filter.filterButton } : {}),
          }}
          band={!hasBand ? undefined : props.stacked ? <>
            {/* A phone: the scope chip under the title, then the catalogs on their own strip, then the kind's either-or. */}
            {scope != null || props.accessory !== undefined
              ? <View style={styles.phoneScope}>{scope}{props.accessory ?? null}</View> : null}
            {props.accessory === undefined && catalogs ? catalogs : null}
            {props.condition ? <View style={styles.phoneConditions}>{props.condition}</View> : null}
          </> : (
            // One filter row: the scope chip leads, then what narrows the page by catalog, the kind's either-or ends it.
            <View style={styles.filterRow}>
              {scope}
              {catalogs}
              {props.condition ? <View style={styles.filterRowEnd}>{props.condition}</View> : null}
            </View>
          )}
          conditions={props.filter?.tokenRow}
        />
        {props.children}
      </PageContentColumn>
    </ItemList>
  );
}

/** Only registry-backed kinds choose a catalog (S40 §5), one press per catalog; it narrows remote demand before fetching. */
function CatalogSelect(
  props: Readonly<{
    kind: RegistryKindV1;
    presented: boolean;
    sourceId: string | null;
    onSourceChange: (sourceId: string | null) => void;
  }>,
): React.ReactNode {
  const registry = useRegistrySources(props.kind, props.presented);
  const pluginSources = usePluginThemeSources(props.presented && props.kind === 'theme');
  const sources = [...registry.sources.filter((source) => source.enabled),
    ...Array.from(pluginSources, ([id, title]) => ({ id, title }))];
  // Held in place while the catalogs load, so the search beside it never changes width on arrival.
  if (registry.hasValue && sources.length < 2 && props.sourceId === null) return null;
  return <StoreCatalogChips testIDPrefix={`store.kind.${props.kind}.catalog`} sources={sources}
    sourceId={props.sourceId} onSourceChange={props.onSourceChange}
    disabled={!registry.hasValue && pluginSources.size === 0} />;
}

type RegistryList = StoreKindList<'mcpServer'>;

/**
 * Browsing a kind with several sections: each catalog's section previews its first rows and keeps the rest behind its
 * All N ›, which narrows this same page to that catalog (lab h:apps). A page whose only section is that catalog stays whole.
 */
export function previewSourceSections<Row extends Readonly<{ group: string }>>(input: Readonly<{
  rows: readonly Row[];
  groups: readonly Readonly<{ key: string }>[];
  pages: readonly Readonly<{ sourceId: string; nextCursor: string | null }>[];
  /** Null while conditions already narrow the page. */
  onSeeSource: ((sourceId: string) => void) | null;
}>): Readonly<{ rows: readonly Row[]; capped: boolean; groupAction?: (groupKey: string) => CollectionGroupAction | null }> {
  const { rows, groups, pages, onSeeSource } = input;
  if (!onSeeSource || groups.length < 2) return { rows, capped: false };
  const counts = new Map<string, number>();
  for (const row of rows) if (row.group.startsWith(SOURCE_GROUP_PREFIX)) counts.set(row.group, (counts.get(row.group) ?? 0) + 1);
  const shown = new Map<string, number>();
  const preview = rows.filter(row => {
    if (!row.group.startsWith(SOURCE_GROUP_PREFIX)) return true;
    const next = (shown.get(row.group) ?? 0) + 1;
    shown.set(row.group, next);
    return next <= STORE_SECTION_PREVIEW_ROWS;
  });
  if (preview.length === rows.length) return { rows, capped: false };
  const groupAction = (groupKey: string): CollectionGroupAction | null => {
    if (!groupKey.startsWith(SOURCE_GROUP_PREFIX)) return null;
    const sourceId = groupKey.slice(SOURCE_GROUP_PREFIX.length);
    const count = counts.get(groupKey) ?? 0;
    const page = pages.find(candidate => candidate.sourceId === sourceId);
    if (count <= STORE_SECTION_PREVIEW_ROWS && page?.nextCursor == null) return null;
    const known = page?.nextCursor === null;
    return { label: known ? t('capabilities.store.search.allOf', { count }) : t('capabilities.store.search.all'),
      onPress: () => onSeeSource(sourceId), kind: 'link' };
  };
  return { rows: preview, capped: true, groupAction };
}

const SOURCE_GROUP_PREFIX = 'source:';
/** Whether a row stands in its own catalog's section ("From Data services"), which already names that catalog. */
export const isStoreOwnSourceGroup = (row: Readonly<{ group: string; item?: RegistryCatalogItemSummary }>) =>
  row.item !== undefined && row.group === `${SOURCE_GROUP_PREFIX}${row.item.sourceId}`;
const EMPTY_CURATED: readonly RegistryCatalogItemSummary[] = [];

type ThemeDirectoryRow = DirectoryRow & Readonly<{ card: StoreThemeCardView }>;

/**
 * Both Store entry points compose registry rows with the joined library's plugin references. What a card's own
 * near-viewport acquisition settles (no theme at all, or none of the chosen mode) withdraws its row; it starts no read.
 */
export function useStoreThemeRows(list: Readonly<{ items: readonly StoreThemeItem[]; curation: RegistryList['curation'] }>,
  openRegistry: (item: RegistryCatalogItemSummary) => void, sourceTitle: (sourceId: string) => string,
  mode: ThemeProfileMode | null = null) {
  const open = useOpenStoreListing();
  const scope = useAccountSettingsScope();
  const presented = useLayoutPresentationActive();
  const lifecycle = getThemeRegistryLifecycle();
  const latestOpen = React.useRef(open);
  latestOpen.current = open;
  const held = React.useRef<Readonly<{ rows: readonly ThemeDirectoryRow[]; groups: readonly DirectoryGroup[] }> | null>(null);
  const candidates = React.useMemo(() => list.items.filter((item): item is RegistryCatalogItemSummary => item.kind !== 'pluginTheme'), [list.items]);
  const subscribe = React.useCallback((notify: () => void) => {
    const stop = presented ? candidates.flatMap(item => item.version
      ? [lifecycle.subscribePreview({ sourceId: item.sourceId, itemId: item.itemId, version: item.version }, scope, notify)] : []) : [];
    return () => { for (const dispose of stop) dispose(); };
  }, [candidates, lifecycle, scope, presented]);
  const isExcluded = React.useCallback((item: RegistryCatalogItemSummary) => {
    const listing = item.version ? { sourceId: item.sourceId, itemId: item.itemId, version: item.version } : null;
    return listing !== null && lifecycle.isPreviewExcluded(listing, scope)
      || !themeMatchesMode(item, mode, listing ? lifecycle.readPreview(listing, scope)?.item.payload.themes : undefined);
  }, [lifecycle, scope, mode]);
  const read = React.useCallback(() => JSON.stringify(candidates.filter(isExcluded).map(item => item.itemId)), [candidates, isExcluded]);
  const exclusions = React.useSyncExternalStore(subscribe, read, read);
  const registryItems = React.useMemo(() => candidates.filter(item => !isExcluded(item)), [candidates, isExcluded, exclusions]);
  const registry = useRegistryRows({ items: registryItems, curation: list.curation }, openRegistry, sourceTitle);
  return React.useMemo(() => {
    const before = held.current;
    const previousRows = new Map(before?.rows.map(row => [row.key, row]));
    const plugins = list.items.flatMap((item): ThemeDirectoryRow[] => {
      if (item.kind !== 'pluginTheme' || !themeMatchesMode(item, mode)) return [];
      const summary = storeThemeSummary(item);
      return [{ key: summary.key, title: summary.title, description: item.pluginName, mark: null,
        group: `plugin:${item.pluginId}`, card: projectStoreThemeCard(item, item.pluginName),
        open: previousRows.get(summary.key)?.open ?? (() => latestOpen.current({ type: 'pluginTheme', reference: {
          kind: 'plugin', pluginId: item.pluginId, contributionId: item.contributionId } })) }];
    });
    const cards = new Map(registryItems.map(item => { const card = projectStoreThemeCard(item, sourceTitle(item.sourceId)); return [card.key, card] as const; }));
    const rows = registry.rows.flatMap((row): ThemeDirectoryRow[] => { const card = cards.get(row.key); return card ? [{ ...row, card }] : []; });
    const groups = new Map(plugins.map(row => [row.group, { key: row.group, title: row.card.byline }]));
    const retainedRows = retainKeyedRows(before?.rows, [...plugins, ...rows], row => row.key);
    const retainedGroups = retainKeyedRows(before?.groups, [...groups.values(), ...registry.groups], group => group.key);
    if (before?.rows === retainedRows && before.groups === retainedGroups) return before;
    held.current = { rows: retainedRows, groups: retainedGroups };
    return held.current;
  }, [list.items, registryItems, registry.rows, registry.groups, sourceTitle, open, mode]);
}

/** The shared directory owns selection, source failures and pagination; UI-B supplies the card anatomy. */
function ThemeDirectory(props: Readonly<{ mostUsed: boolean; list: StoreKindList<'theme'>; sourceTitle: (sourceId: string) => string; query: string; mode: ThemeProfileMode | null;
  onModeChange: (mode: ThemeProfileMode | null) => void }>) {
  const { mode, onModeChange: setMode } = props;
  const phone = useDeviceType() === 'phone';
  const open = useOpenRegistryItem();
  const { sourceTitle } = props;
  const registry = useStoreThemeRows(props.list, open, sourceTitle, mode);
  const rows = registry.rows;
  const cardAnatomy = useStoreThemeCardAnatomy();
  const anatomy = React.useMemo<CollectionAnatomy<ThemeDirectoryRow>>(() => ({
    glyph: row => cardAnatomy.glyph(row.card),
    title: row => cardAnatomy.title(row.card),
    where: row => cardAnatomy.where?.(row.card),
    titleMeta: row => cardAnatomy.titleMeta?.(row.card),
    reason: row => cardAnatomy.reason?.(row.card),
    preview: row => cardAnatomy.preview?.(row.card),
    ...(cardAnatomy.previewAspectRatio ? { previewAspectRatio: cardAnatomy.previewAspectRatio } : {}),
    accessibilityLabel: row => cardAnatomy.accessibilityLabel?.(row.card) ?? row.title,
    testID: row => cardAnatomy.testID?.(row.card) ?? row.key,
    columnTitles: cardAnatomy.columnTitles,
  }), [cardAnatomy]);
  const modeLabel = mode === null ? t('themeStore.anyMode') : mode === 'light' ? t('themeCard.light') : t('themeCard.dark');
  return <Directory kind="theme" mostUsed={props.mostUsed} rows={rows} groups={registry.groups} list={props.list} sourceTitle={sourceTitle}
    query={props.query || (mode === null ? '' : modeLabel)}
    {...(!props.query && mode !== null ? { onClear: () => setMode(null) } : {})}
    anatomy={anatomy} presentation="grid"
    // Phones keep two miniatures across (lab C1P); wider pages three across, two beside the open listing (C2).
    minCardWidth={phone ? THEME_MINIATURE_CARD_MIN_WIDTH : STORE_THEME_CARD_MIN_WIDTH} />;
}

/** Which modes a theme covers is a 2–4 option either-or: the one segmented control (finding 3), kept on phones. */
function ThemeModeFilter(props: Readonly<{ mode: ThemeProfileMode | null; onModeChange: (mode: ThemeProfileMode | null) => void }>) {
  const phone = useDeviceType() === 'phone';
  return <SegmentedTabBar<'any' | ThemeProfileMode> role="radiogroup" segmentSizing={phone ? 'equal' : 'content'}
    accessibilityLabel={t('themeStore.modeFilter')} testIDPrefix="store.theme.modes" activeTabId={props.mode ?? 'any'}
    onSelectTab={id => props.onModeChange(id === 'any' ? null : id)}
    tabs={[{ id: 'any', label: t('themeStore.anyMode'), testID: 'store.theme.modes.any' },
      { id: 'light', label: t('themeCard.light'), testID: 'store.theme.modes.light' },
      { id: 'dark', label: t('themeCard.dark'), testID: 'store.theme.modes.dark' }]} />;
}

/** A kind whose catalogs count uses offers them as its order; the catalogs' own order stays the resting one. */
function StoreOrderFilter(props: Readonly<{ mostUsed: boolean; onMostUsedChange: (mostUsed: boolean) => void }>) {
  const phone = useDeviceType() === 'phone';
  return <SegmentedTabBar<'catalog' | 'mostUsed'> role="radiogroup" segmentSizing={phone ? 'equal' : 'content'}
    accessibilityLabel={t('capabilities.store.order.label')} testIDPrefix="store.kind.order" activeTabId={props.mostUsed ? 'mostUsed' : 'catalog'}
    onSelectTab={id => props.onMostUsedChange(id === 'mostUsed')}
    tabs={[{ id: 'catalog', label: t('capabilities.store.order.catalog'), testID: 'store.kind.order.catalog' },
      { id: 'mostUsed', label: t('capabilities.store.order.mostUsed'), testID: 'store.kind.order.mostUsed' }]} />;
}

type PetDirectoryRow = DirectoryRow & Readonly<{ card: StorePetCardView }>;
const isRegistryPet = (item: StorePetItem): item is RegistryCatalogItemSummary => item.kind !== 'builtInPet';

/**
 * Store › Pets (lab r12-store-A): Built-in first with its own All N ›, then one section per pet catalog previewing its
 * first row behind All N ›, all as pet cards on the shared directory (source states, selection, Load more).
 */
function PetDirectory(props: Readonly<{ list: StoreKindList<'pet'>; sourceTitle: (sourceId: string) => string; query: string; presented: boolean; browsing: boolean;
  onSeeSource: (sourceId: string) => void }>) {
  const phone = useDeviceType() === 'phone';
  const openRegistry = useOpenRegistryItem();
  const openListing = useOpenStoreListing();
  const { sourceTitle } = props;
  const syncEnabled = useFeatureEnabled('pets.sync');
  usePeripheralFeedDemand('accountPets', props.presented && syncEnabled);
  const accountPetsById = useStorage(state => state.accountPetsById);
  const held = React.useMemo(() => collectAddedRegistryPets(accountPetsById), [accountPetsById]);
  const isAdded = React.useCallback((item: RegistryCatalogItemSummary) => held.has(accountPetRegistryKey(item.sourceId, item.itemId)), [held]);
  const registryItems = React.useMemo(() => props.list.items.filter(isRegistryPet), [props.list.items]);
  const registryList = React.useMemo(() => ({ items: registryItems, curation: props.list.curation,
    ...(props.browsing ? { curatedKind: 'pet' as const } : {}) }), [registryItems, props.list.curation, props.browsing]);
  const registry = useRegistryRows(registryList, openRegistry, sourceTitle, isAdded);
  const [allBuiltIns, setAllBuiltIns] = React.useState(false);
  const builtIns = React.useMemo(() => props.list.items.flatMap((item): PetDirectoryRow[] => item.kind !== 'builtInPet' ? [] : [{
    key: `pet|builtIn|${item.pet.id}`, title: item.pet.manifest.displayName, description: null, mark: null, group: 'builtIn',
    addable: false, card: projectStorePetCard(item, '', false), open: () => openListing({ type: 'builtInPet', petId: item.pet.id }),
  }]), [props.list.items, openListing]);
  const rows = React.useMemo(() => {
    const cards = new Map(registryItems.map(item => {
      const card = projectStorePetCard(item, sourceTitle(item.sourceId), isAdded(item));
      return [card.key, card] as const;
    }));
    const shownBuiltIns = props.browsing && !allBuiltIns ? builtIns.slice(0, STORE_SECTION_PREVIEW_ROWS) : builtIns;
    return [...shownBuiltIns, ...registry.rows.flatMap((row): PetDirectoryRow[] => {
      const card = cards.get(row.key);
      return card ? [{ ...row, card }] : [];
    })];
  }, [registryItems, sourceTitle, isAdded, builtIns, props.browsing, allBuiltIns, registry.rows]);
  const groups = React.useMemo(() => [
    ...(builtIns.length ? [{ key: 'builtIn', title: t('capabilities.store.builtIn'), description: t('settingsPets.store.builtInDescription') }] : []),
    ...registry.groups,
  ], [builtIns.length, registry.groups]);
  const preview = useSourceSectionPreview(rows, groups, props.list, props.browsing ? props.onSeeSource : undefined);
  const groupAction = React.useCallback((groupKey: string): CollectionGroupAction | null => {
    if (groupKey !== 'builtIn') return preview.groupAction?.(groupKey) ?? null;
    return props.browsing && !allBuiltIns && builtIns.length > STORE_SECTION_PREVIEW_ROWS
      ? { label: t('capabilities.store.search.allOf', { count: builtIns.length }), kind: 'link', onPress: () => setAllBuiltIns(true) } : null;
  }, [preview.groupAction, props.browsing, allBuiltIns, builtIns.length]);
  const cardAnatomy = useStorePetCardAnatomy();
  const anatomy = React.useMemo<CollectionAnatomy<PetDirectoryRow>>(() => ({
    glyph: row => cardAnatomy.glyph(row.card),
    title: row => cardAnatomy.title(row.card),
    where: row => cardAnatomy.where?.(row.card),
    titleMeta: row => cardAnatomy.titleMeta?.(row.card),
    reason: row => cardAnatomy.reason?.(row.card),
    preview: row => cardAnatomy.preview?.(row.card),
    accessibilityLabel: row => cardAnatomy.accessibilityLabel?.(row.card) ?? row.title,
    testID: row => cardAnatomy.testID?.(row.card) ?? row.key,
    columnTitles: cardAnatomy.columnTitles,
  }), [cardAnatomy]);
  return <Directory kind="pet" rows={preview.rows as readonly PetDirectoryRow[]} groups={groups} list={preview.list}
    query={props.query} sourceTitle={sourceTitle} anatomy={anatomy} presentation="grid" groupAction={groupAction}
    minCardWidth={phone ? STORE_PET_CARD_MIN_WIDTH_PHONE : STORE_PET_CARD_MIN_WIDTH} />;
}

/** Create a pet… (decision 13): the one entry the Store, Settings › Pets and the face chooser share. */
function CreatePetEntry(): React.ReactNode {
  const createPet = useCreatePetSession();
  return <RoundButton size="small" display="secondary" testID="store.kind.pet.create" title={t('settingsPets.store.create')}
    onPress={() => fireAndForget(createPet(), { tag: 'StoreKindPage.createPet' })} />;
}

/** A Community listing's card names its creator and the index's counts, as its listing header does. */
function communityRowFacts(item: RegistryCatalogItemSummary): Pick<DirectoryRow, 'facts'> {
  const { creator, counts } = storeCommunityFacts(item);
  const extra = [...creator, ...counts];
  return extra.length > 0 ? { facts: { extra } } : {};
}

/** Happier picks lead, then native App catalogs; within each tier, curated categories precede other catalogs. */
export function useRegistryRows(
  list: Readonly<{ items: readonly RegistryCatalogItemSummary[]; curation: RegistryList['curation'];
    sources?: readonly Pick<RegistrySourceDescriptorV1, 'id' | 'format' | 'kinds'>[];
    /** Browsing this kind unfiltered: its curated items lead the page even before their catalog page has loaded. */
    curatedKind?: RegistryCatalogItemSummary['kind'] }>,
  open: (item: RegistryCatalogItemSummary) => void,
  sourceTitle: (sourceId: string) => string,
  isAdded?: (item: RegistryCatalogItemSummary) => boolean,
  add?: (item: RegistryCatalogItemSummary) => void,
): Readonly<{
  rows: readonly DirectoryRow[];
  groups: readonly DirectoryGroup[];
}> {
  // A row is the Collection's unit of work: the one built for an item keeps its identity while that item, its group
  // and its added state stay the same, however the list around it (a search narrowing it) or the caller's callbacks change.
  const latest = React.useRef({ open, add });
  latest.current = { open, add };
  const held = React.useRef<ReadonlyMap<string, Readonly<{
    item: RegistryCatalogItemSummary; group: string; added: boolean; addable: boolean; row: DirectoryRow;
  }>>>(new Map());
  const published = React.useRef<Readonly<{ rows: readonly DirectoryRow[]; groups: readonly DirectoryGroup[] }> | null>(null);
  const curatedItems = React.useMemo(() => list.curatedKind ? Array.from(storeCuratedRegistryItems(list.curation, list.curatedKind)) : EMPTY_CURATED,
    [list.curation, list.curatedKind]);
  const { categories, categoryByIdentity } = React.useMemo(() => storeCuratedRegistryCategories(list.curation), [list.curation]);
  return React.useMemo(() => {
    const curatedByIdentity = new Map(curatedItems.map(item => [storeRegistryCurationIdentity(item), item]));
    const nativeAppSources = new Set((list.sources ?? []).filter(source =>
      source.format === 'happier-catalog' && source.kinds.includes('app')).map(source => source.id));
    const nativeAppGroups = new Set<string>();
    const groups = new Map<string, DirectoryGroup>();
    const next = new Map<string, Readonly<{
      item: RegistryCatalogItemSummary; group: string; added: boolean; addable: boolean; row: DirectoryRow;
    }>>();
    const loaded = new Map(list.items.map(item => [storeRegistryCurationIdentity(item), item]));
    // Hydration retains the authored pin in its editorial slot; it never appends that row elsewhere.
    const items = [...curatedItems.map(item => hydrateStoreRegistryIdentity(item, loaded.get(storeRegistryCurationIdentity(item)))),
      ...list.items.filter(item => !curatedByIdentity.has(storeRegistryCurationIdentity(item)))];
    const rows = items.map((item): DirectoryRow => {
      const identity = storeRegistryCurationIdentity(item);
      const category = categoryByIdentity.get(identity);
      const group: DirectoryGroup =
        item.sourceId === HAPPIER_PICKS_SOURCE_ID || (!category && curatedByIdentity.has(identity))
          ? {
              key: 'picks',
              title: t('capabilities.store.picksTitle'),
              description: t('capabilities.store.picksDescription'),
            }
          : category
            ? {
                key: `category:${category.key}`,
                title: category.title,
                category: category.category,
                ...(category.description
                  ? { description: category.description }
                  : {}),
              }
            : {
                key: `${SOURCE_GROUP_PREFIX}${item.sourceId}`,
                title: t('capabilities.store.fromSource', {
                  source: sourceTitle(item.sourceId),
                }),
              };
      if (item.kind === 'app' && nativeAppSources.has(item.sourceId)) nativeAppGroups.add(group.key);
      if (!groups.has(group.key)) groups.set(group.key, group);
      const key = `${item.kind}|${item.sourceId}|${item.itemId}`;
      const added = isAdded?.(item) ?? false;
      const addable = add !== undefined;
      // Curation owns the visible words as well as their positions; hydration supplies native facts and artwork.
      const presentation = curatedByIdentity.get(identity) ?? item;
      const description = presentation.description?.trim() || null;
      const previous = held.current.get(key);
      const row: DirectoryRow = previous && previous.item === item && previous.group === group.key
        && previous.added === added && previous.addable === addable
        && previous.row.title === presentation.title && previous.row.description === description ? previous.row : {
        key,
        title: presentation.title,
        description,
        group: group.key,
        item,
        open: () => latest.current.open(item),
        ...(addable ? { add: () => latest.current.add?.(item) } : {}),
        ...communityRowFacts(item),
        added,
        // The item's one mark (its listing's artwork, else its kind glyph), as Discover and Search draw it.
        // Curation carries no artwork: a curated row reads it the way Discover does, until its catalog page arrives.
        mark: loaded.get(identity) !== item ? <StoreDiscoverItemMark size={ROW_MARK_PX} item={{ key: identity, id: item.itemId, sourceId: item.sourceId,
          kind: item.kind, title: item.title, description: null,
          reference: { type: 'registryItem', kind: item.kind, sourceId: item.sourceId, itemId: item.itemId,
            ...(item.version === undefined ? {} : { version: item.version }) } }} />
          : <StoreItemMark facts={{ kind: item.kind, title: item.title, brand: item.brandMark, listing: true }} size={ROW_MARK_PX} />,
      };
      next.set(key, { item, group: group.key, added, addable, row });
      return row;
    });
    // A new query empties the list until its own results arrive. The rows built before still serve the items that return.
    if (next.size > 0) held.current = next;
    // Happier picks lead (lab siaCatalog m1, DR4 D10); then native App catalogs precede imported tools. Editorial order
    // within each tier is independent of arrival order.
    const editorialOrder = new Map(['picks', ...[...categories.keys()].map(key => `category:${key}`)]
      .map((key, index) => [key, index]));
    const tier = (key: string) => key === 'picks' ? 0 : nativeAppGroups.has(key) ? 1 : 2;
    const orderedGroups = [...groups.values()].sort((left, right) => tier(left.key) - tier(right.key)
      || (editorialOrder.get(left.key) ?? editorialOrder.size) - (editorialOrder.get(right.key) ?? editorialOrder.size));
    const before = published.current;
    const same = before !== null && before.rows.length === rows.length && before.rows.every((row, index) => row === rows[index])
      && before.groups.length === orderedGroups.length
      && before.groups.every((group, index) => group.key === orderedGroups[index]!.key
        && group.title === orderedGroups[index]!.title && group.description === orderedGroups[index]!.description
        && group.category?.total === orderedGroups[index]!.category?.total);
    if (same) return before;
    published.current = { rows, groups: orderedGroups };
    return published.current;
  }, [categories, categoryByIdentity, list.items, list.sources, curatedItems, open, sourceTitle, isAdded, add]);
}

/** Catalog facts and names share the Account's existing source subscription. */
export function useSourceCatalog(scope?: ServerAccountScope, enabled = true): SourceCatalog {
  return useSourceCatalogOf(useRegistrySources(undefined, enabled, scope).sources);
}

/** A catalog's name, from every catalog the Account holds (a failed source may not serve this page's kind). */
export function useSourceTitle(): (sourceId: string) => string {
  return useSourceCatalog().sourceTitle;
}

function RegistryDirectory(
  props: Readonly<{
    kind: 'app' | 'starter' | 'browserExtension' | 'mcpServer' | 'skill' | 'designTemplate' | 'designSystem' | 'workflow' | 'asset' | StoreLibraryKind;
    /** The row + verb when it is not Add (Starters: Start a project). */
    addLabel?: string;
    list: RegistryList;
    query: string;
    browsing: boolean;
    /** The catalogs its search already reads. */
    catalog: SourceCatalog;
    isAdded?: (item: RegistryCatalogItemSummary) => boolean;
    showEmptyState?: boolean;
    /** One list ranked by uses, in place of the catalogs' sections and their previews. */
    mostUsed?: boolean;
    /** Narrows this page to one catalog: a long catalog section's All N ›. */
    onSeeSource?: (sourceId: string) => void;
  }>,
): React.ReactNode {
  const open = useOpenRegistryItem();
  const add = useAddRegistryItem();
  const openCategory = useOpenStoreCategory();
  const { sources, sourceTitle } = props.catalog;
  const curated = React.useMemo(() => ({ items: props.list.items, curation: props.list.curation, sources,
    ...(props.browsing ? { curatedKind: props.kind } : {}) }), [props.list.items, props.list.curation, sources, props.browsing, props.kind]);
  const { rows, groups } = useRegistryRows(curated, open, sourceTitle, props.isAdded,
    // What people make opens its listing to be used there; only installable kinds take a + here.
    props.kind === 'asset' || isStoreCopyKind(props.kind) ? undefined : add);
  const preview = useSourceSectionPreview(rows, groups, props.list, props.browsing && !props.mostUsed ? props.onSeeSource : undefined);
  const groupAction = React.useCallback((groupKey: string): CollectionGroupAction | null => {
    const category = !props.query.trim() ? groups.find(group => group.key === groupKey)?.category : undefined;
    return category ? { label: t('capabilities.store.search.allOf', { count: category.total }), kind: 'link',
      onPress: () => openCategory(category.categoryId, category.catalogSourceId) } : preview.groupAction?.(groupKey) ?? null;
  }, [props.query, groups, openCategory, preview.groupAction]);
  const deferredCategories = React.useMemo(() => props.query.trim() ? [] : props.list.curation.flatMap(page =>
    page.discovery.categories.flatMap(category => category.deferred ? [{ sourceId: page.sourceId, ...category }] : [])),
  [props.query, props.list.curation]);
  return (
    <>
      <Directory
        kind={props.kind}
        mostUsed={props.mostUsed}
        {...(props.addLabel ? { addLabel: props.addLabel } : {})}
        rows={preview.rows}
        groups={groups}
        list={preview.list}
        query={props.query}
        sourceTitle={sourceTitle}
        showEmptyState={deferredCategories.length ? false : props.showEmptyState}
        groupAction={groupAction}
      />
      {deferredCategories.length ? (
        <ItemGroup surface="none">
          {deferredCategories.map(category => (
            <Item key={storeEditorialGroupKey(category.sourceId, category.id)}
              testID={`store.kind.${props.kind}.category.${category.id}`}
              title={category.title}
              rowRole="catalogRow"
              onPress={() => openCategory(category.id, category.sourceId)}
            />
          ))}
        </ItemGroup>
      ) : null}
    </>
  );
}

const registryReference = (item: RegistryCatalogItemSummary) => ({ type: 'registryItem' as const, kind: item.kind,
  sourceId: item.sourceId, itemId: item.itemId, ...(item.version ? { version: item.version } : {}) });

/**
 * A host that embeds this catalog list to pick one item (Deployments → Add a service or database) receives the
 * row's press and its + here, instead of the Store opening the listing. Absent, rows open as the Store does.
 */
export const StoreRegistryItemSelectContext = React.createContext<((item: RegistryCatalogItemSummary) => void) | null>(null);

/**
 * The App catalog as an embedded picker (Deployments → Add a service or database): the search with its conditions and
 * the catalog rows only, with no page header, project scope or listing pane. The host's conditions seed the picker's own
 * filter (a database category), and a row press or its + goes to `onSelect` instead of opening the listing.
 */
export function StoreRegistryItemPicker(props: Readonly<{
  presented: boolean;
  lifetime?: ServerAccountScopeLifetime;
  machine?: ReturnType<typeof useStoreChosenMachine>;
  initialFilters?: SettingsCollectionFilter;
  onSelect: (item: RegistryCatalogItemSummary) => void;
  testID: string;
}>): React.ReactNode {
  const demand = React.useMemo(() => ({ presented: props.presented }), [props.presented]);
  return <StoreMachineScopeContext.Provider value={props.machine}>
  <StoreDiscover demand={demand} lifetime={props.lifetime} project={null} sections={REGISTRY_SOURCE_PROJECTION_SECTIONS}>{({ curation, complete, presented }) =>
    <PickerQuery demand={demand} lifetime={props.lifetime} presented={presented} curation={curation.curation} curationComplete={complete}
      initialFilters={props.initialFilters} onSelect={props.onSelect} testID={props.testID} />
  }</StoreDiscover>
  </StoreMachineScopeContext.Provider>;
}

const PickerQuery = React.memo(function PickerQuery(props: Readonly<{ demand: Readonly<{ presented: boolean }>; presented: boolean;
  lifetime?: ServerAccountScopeLifetime;
  curation: RegistryCuration['curation']; curationComplete: boolean; initialFilters?: SettingsCollectionFilter;
  onSelect: (item: RegistryCatalogItemSummary) => void; testID: string }>) {
  const scope = props.lifetime?.scope;
  const fields = useStoreFilterFields(props.curation, props.presented, scope);
  return <StoreSearch kind="app" demand={props.demand} lifetime={props.lifetime} fields={fields} curation={props.curation}
    curationComplete={props.curationComplete} {...(props.initialFilters ? { initialFilters: props.initialFilters } : {})}>
    {state => <PickerResults state={state} curation={props.curation} onSelect={props.onSelect} testID={props.testID} />}
  </StoreSearch>;
});

const PICKER_EDITORIAL_FAILURES: readonly unknown[] = [];

function PickerResults(props: Readonly<{ state: StoreSearchState; curation: RegistryCuration['curation'];
  onSelect: (item: RegistryCatalogItemSummary) => void; testID: string }>) {
  const { state } = props;
  const copy = kindCopy('app');
  const visible = React.useMemo(() => new Set<unknown>(state.rows), [state.rows]);
  const registryItems = React.useMemo(() => state.rows.filter((row): row is RegistryCatalogItemSummary => 'kind' in row && 'itemId' in row), [state.rows]);
  const editorial = React.useMemo(() => ({ curation: props.curation, sourceFailures: PICKER_EDITORIAL_FAILURES }), [props.curation]);
  const app = useVisibleKindList(state.lists.app, visible, editorial);
  return (
    <StoreRegistryIdentityProvider items={registryItems}>
      <StoreRegistryItemSelectContext.Provider value={props.onSelect}>
        <View testID={props.testID}>
          <CompactSearchField placement="page" testID={`${props.testID}.search`} value={state.query}
            onChangeText={state.setQuery} placeholder={copy.search} trailing={state.filter.filterButton} />
          {state.filter.tokenRow ? <View style={styles.tokenRow}>{state.filter.tokenRow}</View> : null}
          {app ? <RegistryDirectory kind="app" list={app} catalog={state.catalog} query={state.query} browsing={false} />
            : <SkeletonRows testID={`${props.testID}.loading`} rows={5} accessibilityLabel={t('common.loading')} />}
        </View>
      </StoreRegistryItemSelectContext.Provider>
    </StoreRegistryIdentityProvider>
  );
}

/** A row opens its exact listing (S40 §4.5): the pane beside the page, or its own page on a phone. */
export function useOpenRegistryItem(): (item: RegistryCatalogItemSummary) => void {
  const select = React.useContext(StoreRegistryItemSelectContext);
  const openListing = useOpenStoreListing();
  const open = React.useCallback((item: RegistryCatalogItemSummary) => openListing(registryReference(item)), [openListing]);
  return select ?? open;
}

/** The row's + adds through the Store's one open owner, seeded at this exact item. */
export function useAddRegistryItem(): (item: RegistryCatalogItemSummary) => void {
  const select = React.useContext(StoreRegistryItemSelectContext);
  const openReference = useStoreOpenReference();
  const add = React.useCallback((item: RegistryCatalogItemSummary) => openReference(registryReference(item)), [openReference]);
  return select ?? add;
}

/** The directory key of the selected listing, so the row its pane shows reads selected. */
export function directoryKeyOf(reference: StoreListingReference | null): string | null {
  if (reference?.type === 'software') return actionInputOptionValueKey(reference.value);
  if (reference?.type === 'pluginTheme') return JSON.stringify(['pluginTheme', reference.reference.pluginId, reference.reference.contributionId]);
  if (reference?.type === 'builtInPet') return `pet|builtIn|${reference.petId}`;
  return reference?.type === 'registryItem' ? `${reference.kind}|${reference.sourceId}|${reference.itemId}` : null;
}

/** The kind page's reading of `previewSourceSections` over its loaded catalog pages; a preview hides Load more, since nothing it loads would show. */
function useSourceSectionPreview<List extends Readonly<{ pages: readonly Readonly<{ sourceId: string; nextCursor: string | null }>[]; hasNextPage: boolean }>>(
  rows: readonly DirectoryRow[], groups: readonly DirectoryGroup[], list: List, onSeeSource: ((sourceId: string) => void) | undefined,
) {
  return React.useMemo(() => {
    const preview = previewSourceSections({ rows, groups, pages: list.pages, onSeeSource: onSeeSource ?? null });
    return { ...preview, list: preview.capped ? { ...list, hasNextPage: false } : list };
  }, [rows, groups, list, onSeeSource]);
}

function McpDirectory(props: Readonly<{ list: RegistryList; catalog: SourceCatalog; query: string; presented: boolean; browsing: boolean; onSeeSource: (sourceId: string) => void }>): React.ReactNode {
  const isAdded = useMcpAdded(props.presented);
  return <RegistryDirectory kind="mcpServer" list={props.list} catalog={props.catalog} query={props.query} browsing={props.browsing} isAdded={isAdded} onSeeSource={props.onSeeSource} />;
}

function CopyDirectory({ presented, ...props }: Omit<React.ComponentProps<typeof RegistryDirectory>, 'isAdded'> & Readonly<{ presented: boolean }>): React.ReactNode {
  return <RegistryDirectory {...props} isAdded={useCopyAdded(presented)} />;
}

function AssetPackDirectory(props: Readonly<{ mostUsed: boolean; list: RegistryList; catalog: SourceCatalog; query: string; presented: boolean; browsing: boolean; onSeeSource: (sourceId: string) => void }>): React.ReactNode {
  const isAdded = useAssetPackAdded(props.presented);
  return <RegistryDirectory kind="asset" mostUsed={props.mostUsed} list={props.list} catalog={props.catalog} query={props.query} browsing={props.browsing} isAdded={isAdded} onSeeSource={props.onSeeSource} />;
}

function SkillDirectory(props: Readonly<{ list: RegistryList; catalog: SourceCatalog; query: string; presented: boolean; browsing: boolean; onSeeSource: (sourceId: string) => void }>): React.ReactNode {
  const isAdded = useSkillAdded(props.presented, props.list.items);
  return <RegistryDirectory kind="skill" list={props.list} catalog={props.catalog} query={props.query} browsing={props.browsing} isAdded={isAdded} onSeeSource={props.onSeeSource} />;
}

/** The Agents built into Happier: each opens its own Settings page through the Store's open owner (nothing to add). */
export function useBuiltInAgentRows(items: StoreKindList<'agent'>['items']): readonly DirectoryRow[] {
  const openReference = useStoreOpenReference();
  return React.useMemo(
    () =>
      items
        .filter(
          (item): item is Exclude<StoreAgentItem, RegistryCatalogItemSummary> =>
            !('itemId' in item) && item.backendTargetKey !== null,
        )
        .map((entry): DirectoryRow => ({
          key: `agent|${entry.qualifiedId}`,
          title: entry.title,
          description: storeKinds.agent.summary(entry).description ?? null,
          group: 'builtIn',
          addable: false,
          open: () => openReference({ type: 'agentContribution', targetKey: entry.backendTargetKey! }),
          mark: (
            <StoreItemMark
              facts={{ kind: 'agent', title: entry.title, agentId: entry.iconAgentId ?? entry.catalogAgentId,
                bundledPluginId: entry.identity?.pluginId ?? null }}
              size={ROW_MARK_PX}
            />
          ),
        })),
    [openReference, items],
  );
}

function AgentDirectory(
  props: Readonly<{ list: StoreKindList<'agent'>; sourceTitle: (sourceId: string) => string; query: string; presented: boolean; browsing: boolean;
    onSeeSource: (sourceId: string) => void }>,
): React.ReactNode {
  const openRegistry = useOpenRegistryItem();
  const addRegistry = useAddRegistryItem();
  const { sourceTitle } = props;
  const isAdded = useAgentAdded(props.presented);
  const registryItems = React.useMemo(
    () =>
      props.list.items.filter(
        (item): item is RegistryCatalogItemSummary => 'itemId' in item,
      ),
    [props.list.items],
  );
  const registryList = React.useMemo(() => ({ items: registryItems, curation: props.list.curation,
    ...(props.browsing ? { curatedKind: 'agent' as const } : {}) }), [registryItems, props.list.curation, props.browsing]);
  const registry = useRegistryRows(
    registryList,
    openRegistry,
    sourceTitle,
    isAdded,
    addRegistry,
  );
  const builtIn = useBuiltInAgentRows(props.list.items);
  const rows = React.useMemo(
    () => [...builtIn, ...registry.rows],
    [builtIn, registry.rows],
  );
  const groups = React.useMemo(
    () => [
      ...(builtIn.length
        ? [
            {
              key: 'builtIn',
              title: t('capabilities.store.builtIn'),
              description: t('capabilities.store.builtInDescription'),
            },
          ]
        : []),
      ...registry.groups,
    ],
    [builtIn.length, registry.groups],
  );
  const preview = useSourceSectionPreview(rows, groups, props.list, props.browsing ? props.onSeeSource : undefined);
  return (
    <Directory
      kind="agent"
      rows={preview.rows}
      groups={groups}
      list={preview.list}
      query={props.query}
      sourceTitle={sourceTitle}
      {...(preview.groupAction ? { groupAction: preview.groupAction } : {})}
    />
  );
}

/** Provider rows: each opens its setup (the S20 hand-off); a contribution the Account already connected reads Added. */
export function useProviderRows(items: StoreKindList<'provider'>['items'], presented: boolean): readonly DirectoryRow[] {
  const openReference = useStoreOpenReference();
  const isAdded = useProviderAdded(presented && items.length > 0);
  return React.useMemo(
    () =>
      items.map(
        (item: AccountProviderDeclarationV1): DirectoryRow => ({
          key: `provider|${item.contributionKey}`,
          title: item.definition.name,
          // Every Store row says what it is under its name; a Provider says its kind (the Providers settings' words).
          // The Store spans Machines: a local Provider runs on the person's Machines, not "this machine".
          description: item.definition.kind === 'local' ? t('capabilities.store.providerRunsOnMachines')
            : t(`settingsProviders.kind.${item.definition.kind}`),
          group: 'provider',
          added: isAdded(item.contributionKey),
          open: () => openReference({ type: 'providerContribution', contributionKey: item.contributionKey }),
          mark: (
            <StoreItemMark
              facts={{ kind: 'provider', title: item.definition.name, providerContributionKey: item.contributionKey,
                providerIcon: item.definition.icon }}
              size={ROW_MARK_PX}
            />
          ),
        }),
      ),
    [isAdded, openReference, items],
  );
}

function ProviderDirectory(
  props: Readonly<{ list: StoreKindList<'provider'>; query: string; presented: boolean }>,
): React.ReactNode {
  const rows = useProviderRows(props.list.items, props.presented);
  const groups = React.useMemo(() => [{ key: 'provider', title: '' }], []);
  return (
    <Directory
      kind="provider"
      rows={rows}
      groups={groups}
      list={props.list}
      query={props.query}
      sourceTitle={null}
    />
  );
}

export type DirectoryList = Readonly<{
  loading: boolean;
  error?: string | null;
  status?: RegistryFailureStatus | null;
  refresh?: () => void | Promise<void>;
  hasNextPage: boolean;
  nextPage?: () => Promise<void>;
  sourceFailures?: readonly Readonly<{
    sourceId: string | null;
    message?: string;
    status?: RegistryFailureStatus | null;
    onRetry: () => void | Promise<void>;
  }>[];
}>;

const keyOf = (row: DirectoryRow) => row.key;

const directorySelection = { isItemActivatable: (row: DirectoryRow) => !row.disabled };

export function Directory<Row extends DirectoryRow = DirectoryRow>(
  props: Readonly<{
    /** The kind page it belongs to, or `search` for the all-kind results. */
    kind: StoreDirectoryKind | 'search' | 'software' | 'bot' | 'plugin';
    /** The row + verb when it is not Add (Software: Install on…). */
    addLabel?: string;
    /** The open row, for a page that holds its own listing (Software); otherwise the route's selection. */
    selectedKey?: string | null;
    /** The directory's accessible name (default: the kind page's title). */
    label?: string;
    /** Clears what narrows the rows; the no-match line offers it. */
    onClear?: () => void;
    /** Beside Load more: what the rows so far cover (a search over loaded pages). */
    moreNote?: string | null;
    rows: readonly Row[];
    /** Ranks every row by its uses as one ungrouped list; equal rows keep their catalog order. */
    mostUsed?: boolean;
    /** Kind-owned anatomy uses this same directory's source states, selection and paging. */
    anatomy?: CollectionAnatomy<Row>;
    presentation?: 'list' | 'grid';
    /** Grid only: the kind's narrowest readable card (its own preview's proportions). */
    minCardWidth?: number;
    groups: readonly DirectoryGroup[];
    list: DirectoryList;
    query: string;
    sourceTitle: ((sourceId: string) => string) | null;
    /** A section's own trailing link (search's All N ›), beside its title. */
    groupAction?: (groupKey: string) => CollectionGroupAction | null;
    /** Contributed sections own their own empty results; native rows cannot describe the whole search. */
    showEmptyState?: boolean;
    /**
     * The directory is one titled section of its page (Bots: Shared with you, From the Store): its empty state is
     * this, and its catalogs' outage stays a line inside it, so neither becomes the page's state.
     */
    emptyState?: React.ReactNode;
  }>,
): React.ReactNode {
  const rows = React.useMemo(() => props.mostUsed
    ? [...props.rows].sort((left, right) => (right.item?.adoption?.uses ?? 0) - (left.item?.adoption?.uses ?? 0)) : props.rows,
  [props.rows, props.mostUsed]);
  const selection = useStoreListingSelection();
  const selectedKey = React.useMemo(() => {
    const key = props.selectedKey !== undefined ? props.selectedKey : directoryKeyOf(selection);
    return key !== null && rows.some((row) => row.key === key) ? key : null;
  }, [rows, selection, props.selectedKey]);
  // A kind page clears its own search, the route condition it reads.
  const directoryState = useStoreDirectoryState();
  const clearQuery = directoryState.setQuery;
  // The one catalog the route narrows to names a failed read that carries no source of its own.
  const narrowed = directoryState.state?.filters.source;
  const catalogId = narrowed?.include.length === 1 && narrowed.exclude.length === 0 ? narrowed.include[0]! : null;
  const onClear = props.onClear ?? (() => clearQuery(''));
  const onOpenChange = React.useCallback(
    (key: string | null) => rows.find((row) => row.key === key && !row.disabled)?.open(),
    [rows],
  );
  // A section titled by its page has no groups of its own.
  const grouping = React.useMemo(
    () => props.mostUsed || props.groups.length === 0 ? null : ({ axis: props.groups, groupOf: (row: Row) => row.group }),
    [props.groups, props.mostUsed],
  );
  const model = useHappierCollection<Row>({
    items: rows,
    keyOf,
    ...(grouping ? { groups: grouping } : {}),
    openKey: selectedKey,
    onOpenChange,
  });
  const addLabel = props.addLabel ?? t('capabilities.store.add');
  const onwardColor = useUnistyles().theme.colors.text.secondary;
  // One description line keeps a desktop list's rows one height, beside a listing too; a phone row has room for two.
  const descriptionLines = useDeviceType() === 'phone' ? 2 : 1;
  const rowAnatomy = React.useMemo(
    (): CollectionAnatomy<Row> =>
      ({
        ...buildCapabilityCollectionAnatomy<Row>({
          title: (row) => row.title,
          description: (row) => row.description,
          descriptionLines,
          mark: (row) => row.mark,
          facts: (row) => row.facts ?? {},
          // The + is its own target: it opens the same Add owner the row does, never a second Add.
          // A row with nothing to add opens its own page: it points onward, as a navigation row does.
          actionContentEndInset: row => row.addable === false ? 0
            : registryShelfAddControlEndInset(row.added ? 'added' : 'available'),
          action: (row) => row.disabled ? null : row.addable === false ? (
            <Icon name="caret-right" size={ITEM_CHEVRON_SIZE.comfortable} color={onwardColor} />
          ) : (
            <RegistryShelfAddControl
              testID={`store.kind.${props.kind}.row.${row.key}`}
              state={row.added ? 'added' : 'available'}
              title={row.title}
              addLabel={row.addLabel ?? addLabel}
              addedLabel={t('capabilities.store.added')}
              failedLabel={t('capabilities.store.retry')}
              onAdd={row.add ?? row.open}
            />
          ),
          accessibilityLabel: row => [row.title, storeVerificationLabel(row.item?.publisher)].filter(Boolean).join(', '),
          testID: row => `store.kind.${props.kind}.row.${row.key}`,
        }),
      }),
    [addLabel, descriptionLines, onwardColor, props.kind],
  );
  // The facts line opens with the creator's name; a verified creator's check stands directly after it.
  const anatomy = React.useMemo((): CollectionAnatomy<Row> => ({
    ...rowAnatomy,
    byline: (row, layout) => isStorePublisherVerified(row.item?.publisher)
      ? storePublisherLine(row.item?.publisher, (row.facts?.extra ?? []).map(fact => typeof fact === 'string' ? fact : fact.text).join(' · '),
        `store.kind.${props.kind}.verified.${row.key}`)
      : rowAnatomy.byline?.(row, layout),
  }), [rowAnatomy, props.kind]);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const loadMore = props.list.nextPage;
  const onLoadMore = React.useCallback(async () => {
    if (!loadMore) return;
    setLoadingMore(true);
    try {
      await loadMore();
    } finally {
      setLoadingMore(false);
    }
  }, [loadMore]);
  // One line per failing catalog, however many kinds asked it. Across every kind (Search, Discover's shelves) a catalog
  // that waits for a Machine is not "Couldn't reach": its own kind page says what it needs.
  const sourceFailures = (props.list.sourceFailures ?? []).filter(failure => props.kind !== 'search' || failure.status?.state !== 'needs_machine');
  const readFailures = props.list.error && !props.list.loading && sourceFailures.length === 0 && props.list.refresh
    ? [{ sourceId: null, status: props.list.status ?? null, onRetry: props.list.refresh }] : [];
  // One line per catalog, with one Retry for every failed kind represented by it.
  type FailedRead = (typeof sourceFailures)[number] | (typeof readFailures)[number];
  const readsBySource = new Map<string | null, [FailedRead, ...FailedRead[]]>();
  for (const read of [...sourceFailures, ...readFailures]) {
    const reads = readsBySource.get(read.sourceId);
    if (reads) reads.push(read);
    else readsBySource.set(read.sourceId, [read]);
  }
  const failures = Array.from(readsBySource.values(), (reads) => ({
    ...reads[0],
    onRetry: async () => {
      await Promise.all(reads.map(read => read.onRetry()));
    },
  }));
  const needsSourceNames = props.sourceTitle === null && failures.some(failure => Boolean(failure.sourceId || catalogId));
  const ownCatalog = useSourceCatalog(undefined, needsSourceNames);
  const catalogTitle = props.sourceTitle ?? ownCatalog.sourceTitle;
  const empty = !props.list.loading && rows.length === 0;
  const section = props.emptyState !== undefined;
  const filtered = Object.keys(directoryState.state?.filters ?? {}).length > 0;
  // Nothing else stands on this page: the outage is its state, and "everything else is here" would be untrue.
  const outageIsPage = empty && !section && props.showEmptyState !== false;
  return (
    <View style={styles.body}>
      {/* Said once above the results (lab h:unreachable, as Discover does), so rows arriving later only ever land under it.
          On its page it stands a step clear of the search, as page status rather than the field's caption. */}
      {/* Under Discover's chip band (kind `search`) the band's own air leads it, as lab phone-lists-1115 S1 draws. */}
      {failures.length === 0 ? null : <View style={!section && props.kind !== 'search' ? styles.pageStatus : null}>
      <RegistrySourcesUnavailable
        testID={`store.kind.${props.kind}.failure`}
        size={outageIsPage ? 'page' : 'line'}
        showHiddenNote={!empty || props.showEmptyState === false}
        // One owner for the words: "Couldn't reach {source}" (the failing catalog, else the one this page is
        // narrowed to, else the catalogs), with what the source said behind Details (the Plugins pattern).
        failures={failures.map((failure) => ({
          key: failure.sourceId ?? 'index',
          ...(failure.sourceId === null && !catalogId ? { allSources: true } : {}),
          ...registrySourceFailureLine(failure, failure.sourceId
            ? catalogTitle(failure.sourceId) : catalogId ? catalogTitle(catalogId) : null),
          onRetry: failure.onRetry,
        }))}
      />
      </View>}
      {empty && (failures.length > 0 || props.showEmptyState === false) ? null : empty && props.query ? (
        // The same inline no-match state Installed uses: what found nothing, and the way to clear it.
        <EmptyState
          testID={`store.kind.${props.kind}.empty`}
          layout="inline"
          iconName="magnifying-glass"
          title={t('capabilities.store.noMatch', { query: props.query })}
          primaryAction={{ label: t('capabilities.store.clear'), onPress: onClear }}
        />
      ) : empty && section ? props.emptyState : empty && isInvitedStoreKind(props.kind) && !filtered ? (
        <StoreKindInvitation kind={props.kind} />
      ) : empty && filtered ? (
        // A chosen catalog with nothing of this kind (Happier Community on a Home without one answers so) is not a Store
        // without catalogs: the conditions found nothing, in the words Installed uses.
        <EmptyState
          testID={`store.kind.${props.kind}.empty`}
          layout="inline"
          iconName="magnifying-glass"
          title={t('storeInstalled.noMatchFilters')}
          primaryAction={{ testID: `store.kind.${props.kind}.empty.clear`, label: t('storeInstalled.clear'), onPress: () => directoryState.setFilters({}) }}
        />
      ) : empty ? (
        <EmptyState
          testID={`store.kind.${props.kind}.empty`}
          layout="page"
          scene="noPlugins"
          title={t('capabilities.store.emptyTitle')}
          subtitle={t('capabilities.store.emptyBody')}
        />
      ) : (
        <CoreCollectionScope renderPageScroller={passThroughScroller}>
          <Collection<Row>
            testID={`store.kind.${props.kind}.list`}
            model={model}
            anatomy={props.anatomy ?? anatomy}
            selection={directorySelection}
            accessibilityLabel={
              props.label ?? (props.kind === 'search' ? '' : kindCopy(props.kind).title)
            }
            presentation={props.presentation ?? 'list'}
            {...(props.minCardWidth === undefined ? {} : { minCardWidth: props.minCardWidth })}
            detail="none"
            // Cards scroll with the page as rows do (a grid windows itself there); `page-virtualized` names no grid, which
            // would then scroll beside its own scrollbar, short of the page's edge.
            scroll={props.presentation === 'grid' ? 'page' : 'page-virtualized'}
            minListWidth={280}
            minDetailWidth={280}
            preferredListRatio={1}
            loading={props.list.loading && rows.length === 0}
            {...(props.groupAction ? { groupAction: props.groupAction } : {})}
          />
        </CoreCollectionScope>
      )}
      {props.list.hasNextPage && loadMore ? (
        <View style={styles.more}>
          {props.moreNote ? (
            <Text variant="reading" style={styles.moreNote} testID={`store.kind.${props.kind}.moreNote`}>
              {props.moreNote}
            </Text>
          ) : null}
          <RoundButton
            testID={`store.kind.${props.kind}.loadMore`}
            size="small"
            display="secondary"
            title={t('capabilities.store.loadMore')}
            loading={loadingMore}
            onPress={() => {
              void onLoadMore();
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The band's one filter row on a wide page: the catalog leads, the kind's either-or ends it, centred on one line.
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
  filterRowEnd: { marginLeft: 'auto', flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
  phoneConditions: { gap: theme.space.s8 },
  // No gap of its own: a state line hands over to the results' first section title, whose top air is the section
  // rhythm (lab phone-lists-1115 S1: line → "Apps" ~39); only Load more stands a step below the list.
  body: {},
  pageStatus: { paddingTop: theme.space.s12 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  // In MainScreenHeader's band, which already stands on the sheets' edge: no second inset (OWNER-UI-1115B A1, chip under the title).
  phoneScope: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, alignItems: 'center' },
  // On the page text edge with the section titles above it.
  more: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s12, marginTop: theme.space.s16,
    paddingHorizontal: resolveItemGroupContentHorizontalInsetPx() },
  moreNote: { color: theme.colors.text.secondary, flexShrink: 1 },
  // The condition chips stand on the search field's inset, not on the sheet's edge (VISUAL-136 D4).
  tokenRow: { paddingHorizontal: resolveItemGroupContentHorizontalInsetPx() },
}));
