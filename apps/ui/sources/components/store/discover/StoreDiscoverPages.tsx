import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import type { RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { RegistrySourcesUnavailable } from '@/components/capabilities/add/RegistrySourcesUnavailable';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { View } from 'react-native';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Stack, usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useIsAppDestinationRootPath } from '@/components/appShell/destinations/useCompactAppDestinations';
import {
  RegistryShelf,
  resolveRegistryShelfUnavailable,
  type RegistryShelfProjection,
} from '@/components/capabilities/add/RegistryShelf';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { useStoreOpenReference, useOpenStoreCategory } from '../catalog/useStoreOpenReference';
import { StoreDiscoverRegistryIdentityScope } from '../catalog/StoreDiscoverRegistryIdentityScope';
import { StoreRegistryIdentityProvider } from '../catalog/StoreRegistryIdentity';
import { StoreListingPaneHost, useOpenStoreListing } from '../StoreListing';
import { ICON_SIZE, Icon, type IconName } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import {
  ItemGroupColumn,
  ItemGroupColumns,
} from '@/components/ui/lists/ItemGroupColumns';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import type { SelectionListFilter } from '@/components/ui/selectionList/_types';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useRegistryCuration, type RegistryCuration } from '@/registries/useRegistrySuggestions';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { useNavigationFocusReturn } from '@/utils/navigation/useNavigationFocusReturn';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { STORE_DISCOVER_SECTIONS, StoreDiscover, useStoreDiscover } from '../StoreDiscover';
import { StoreSearch } from '../StoreSearch';
import { StoreCatalogShelves } from '../StoreSearchPage';
import { useStoreFilterFields } from '../catalog/useStoreFilterFields';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { useStoreChosenMachine } from '@/components/settings/plugins/model/useStoreMachineScope';
import { useStoreProjectScope } from '@/components/settings/plugins/model/useStoreProjectScope';
import { StoreProjectScopeChip } from '../StoreProjectScopeChip';
import { useStoreDirectoryState } from '@/components/settings/plugins/model/usePluginsOpenItem';
import { useStoreUpdatesCount } from '../updates/storeUpdatesSummary';
import { useStorePublishDestinations } from '../publish/useStorePublishDestinations';
import { StoreFollowingSection } from '../community/StoreFollowingSection';
import { STORE_BROWSE_KIND_ORDER, type StoreKind } from '../catalog/storeKinds';
import { kindCopy, storeKindWord } from '../catalog/storeKindCopy';
import { BOT_STORE_KIND } from '../catalog/storeKindContributions';
import { STORE_KIND_GLYPHS, StoreItemMark, storeItemHasArtwork, storeMarkFactsOfReference } from '../catalog/StoreItemMark';
import { useContributedStoreKinds } from '../StoreKindSurface';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { storeEditorialGroupKey } from '../catalog/storeEditorialIdentity';
import {
  StoreDirectory,
  StoreDiscoverItemMark,
} from './StoreDirectorySection';
import {
  findStoreDiscoverCategory,
  findStoreDiscoverJob,
  listStoreDiscoverJobs,
  projectStoreDiscover,
  storeDiscoverRegistryItem,
  type StoreDiscoverItem,
  type StoreDiscoverJob,
  type StoreDiscoverPage as StoreDiscoverProjection,
} from './storeDiscoverModel';

type NavigationHref = Parameters<ReturnType<typeof useRouter>['push']>[0];
const PRESENTED = { presented: true } as const;
const NO_IDENTITY_ITEMS: readonly StoreDiscoverItem[] = [];

/** The authored job glyph ids, read into the product's one icon family; an unknown id keeps a neutral glyph. */
const JOB_GLYPHS: Readonly<Record<string, IconName>> = {
  stGauge: 'speedometer',
  fcGlobe: 'globe',
  stAgent: 'robot',
  stDb: 'hard-drives',
  fcAlert: 'bug',
  fcPlayO: 'play-circle',
};
const KINDS = [...STORE_BROWSE_KIND_ORDER, BOT_STORE_KIND.key];
type ComposedKind = typeof KINDS[number];

function useStoreNavigation() {
  const router = useRouter();
  const { project } = useStoreProjectScope();
  const machine = useStoreChosenMachine();
  const directory = useStoreDirectoryState().state;
  const openReference = useStoreOpenReference();
  const openCategory = useOpenStoreCategory();
  const openListing = useOpenStoreListing();
  const navigateWithFocusReturn = useNavigationFocusReturn();
  const go = React.useCallback(
    (href: string) => {
      const result = runGuardedNavigation(() =>
        navigateWithFocusReturn(() => router.pushRetainingCurrent(href as NavigationHref)),
      );
      if (result !== true)
        fireAndForget(result, { tag: 'StoreDiscoverPages.go' });
    },
    [router, navigateWithFocusReturn],
  );
  return React.useMemo(
    () => ({
      // A choice opens its exact listing like a kind page's row: the pane beside the page, or its own page on a phone.
      // A built-in Agent or a Provider has no registry listing; its home is its own page (`useStoreOpenReference`).
      openItem: (item: StoreDiscoverItem) =>
        item.reference.type === 'registryItem'
          ? openListing(item.reference)
          : openReference(item.reference),
      // Following returns the Registry summary itself, so it reuses the same listing reference owner as every Discover row.
      openFollowingListing: (listing: RegistryItemSummaryV1) => openListing({
        type: 'registryItem', kind: listing.kind, sourceId: listing.sourceId, itemId: listing.itemId,
        ...(listing.version === undefined ? {} : { version: listing.version }),
      }),
      // The + is its own target: the kind's Add owner at this exact reference.
      addItem: (item: StoreDiscoverItem) => openReference(item.reference),
      openJob: (jobId: string, catalogSourceId: string) =>
        go(buildPluginsHomeRoute('app', { view: 'job', job: jobId, catalogSourceId, project, machine,
          query: directory?.query, filters: directory?.filters })),
      openJobs: () => go(buildPluginsHomeRoute('app', { view: 'jobs', project, machine })),
      openCategory,
      openKind: (kind: string) =>
        go(kind === 'bot' ? '/plugins/bots' : buildPluginsHomeRoute('app', { view: 'kind', kind, project, machine })),
      openInstalled: () => go(buildPluginsHomeRoute('app', { view: 'installed', project, machine })),
      openUpdates: () => go(buildPluginsHomeRoute('app', { view: 'updates', project })),
      openMine: () => go(buildPluginsHomeRoute('app', { view: 'mine' })),
      openDiscover: () =>
        go(buildPluginsHomeRoute('app', { view: 'discover', project, machine })),
      search: (query: string) =>
        go(buildPluginsHomeRoute('app', { view: 'search', query, project, machine })),
    }),
    [go, openListing, openReference, openCategory, project, machine, directory],
  );
}

function kindPlural(kind: ComposedKind): string {
  return kindCopy(kind).title;
}
function kindPurpose(kind: ComposedKind): string {
  return kindCopy(kind).description;
}

/** "2 ways · MCP server, Skill": only admitted choices are counted. */
function jobFacts(job: StoreDiscoverJob): string {
  return `${t('capabilities.store.discover.jobWays', { count: job.ways })} · ${job.kinds.map(storeKindWord).join(', ')}`;
}

const JOB_MARKS = 4;
const jobKey = (job: StoreDiscoverJob) => storeEditorialGroupKey(job.sourceId, job.id);
const jobProjection: RegistryShelfProjection<StoreDiscoverJob> = {
  keyOf: jobKey,
  title: (job) => job.title,
  description: (job) => job.description,
  testID: jobKey,
};
const itemProjection: RegistryShelfProjection<StoreDiscoverItem> = {
  keyOf: (item) => item.key,
  title: (item) => item.title,
  description: (item) => item.description,
  testID: (item) => item.id,
};
const noAction = () => null;

function JobMarks(props: Readonly<{ job: StoreDiscoverJob }>) {
  // Only real marks: an item without artwork of its own adds nothing to the strip (a row of kind glyphs or
  // initials beside the job's own glyph reads as noise), and a job with none draws no strip.
  const marks = props.job.groups
    .flatMap((group) => group.items)
    .map((item) => ({ key: item.key, facts: storeMarkFactsOfReference(item.kind, item.title, item.reference) }))
    .filter((entry) => storeItemHasArtwork(entry.facts))
    .slice(0, JOB_MARKS);
  if (marks.length === 0) return null;
  return (
    <View
      style={styles.marks}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {marks.map((entry) => (
        <StoreItemMark key={entry.key} facts={entry.facts} size={16} />
      ))}
    </View>
  );
}

function JobGlyph(props: Readonly<{ job: StoreDiscoverJob }>) {
  const { theme } = useUnistyles();
  return (
    <Icon
      name={JOB_GLYPHS[props.job.glyph] ?? 'squares-four'}
      size={20}
      color={theme.colors.text.secondary}
    />
  );
}

/** Job cards: what you want done, the marks of what does it, and how many real ways there are. */
function StoreJobShelf(
  props: Readonly<{
    testID: string;
    title: string;
    description?: string;
    jobs: readonly StoreDiscoverJob[];
    all?: boolean;
    /** The jobs are still arriving: the shelf holds their cards' places. */
    loading?: boolean;
    onOpen: (job: StoreDiscoverJob) => void;
    browseAll?: Readonly<{ label: string; onPress: () => void }>;
  }>,
) {
  return (
    <RegistryShelf<StoreDiscoverJob>
      testID={props.testID}
      title={props.title}
      {...(props.description ? { description: props.description } : {})}
      items={props.jobs}
      projection={jobProjection}
      loading={props.loading === true}
      where={jobFacts}
      glyph={(job) => <JobGlyph job={job} />}
      headerRight={(job) => <JobMarks job={job} />}
      action={noAction}
      onOpen={props.onOpen}
      columnTitle={props.title}
      {...(props.all ? { showAll: true } : {})}
      {...(props.browseAll ? { browseAll: props.browseAll } : {})}
    />
  );
}

function DiscoverHeader(
  props: Readonly<{ title: string; description: string; testID: string }>,
) {
  return (
    <PageHeader
      testID={props.testID}
      title={props.title}
      alwaysShowTitle
      description={props.description}
      actions={<StoreProjectScopeChip />}
      actionsPlacement="page"
    />
  );
}

/** A Discover page's frame: the page in its column with the listing pane beside it (the kind pages' host). */
function DiscoverFrame(
  props: Readonly<{ title: string; testID: string; children: React.ReactNode;
    identityItems?: readonly StoreDiscoverItem[]; summaries?: RegistryCuration['items']; presented?: boolean }>,
) {
  const page = (
    <StoreListingPaneHost title={props.title} testID={props.testID}>
      <ItemList pageColumn="wide" testID={props.testID}>
        <PageContentColumn>{props.children}</PageContentColumn>
      </ItemList>
    </StoreListingPaneHost>
  );
  return props.summaries
    ? <StoreRegistryIdentityProvider items={props.summaries}>{page}</StoreRegistryIdentityProvider>
    : <StoreDiscoverRegistryIdentityScope items={props.identityItems ?? NO_IDENTITY_ITEMS} presented={props.presented ?? false}>
        {page}
      </StoreDiscoverRegistryIdentityScope>;
}

/**
 * A phone has no Store column: Installed, Updates and every kind stand under the title as one row of chips, each
 * one press to its page. They are destinations, not filters.
 */
function PhoneStoreChips(props: Readonly<{ onOpen: () => void; onOpenUpdates: () => void; onOpenMine: () => void; onOpenKind: (kind: string) => void }>) {
  const { theme } = useUnistyles();
  const contributedKinds = useContributedStoreKinds();
  const localize = useProjectedPluginLocalizedTextResolver();
  // Last complete check only; unknown (null) and nothing waiting (0) both draw no count.
  const accountScope = useAccountSettingsScope();
  const waiting = useStoreUpdatesCount(accountScope);
  const { destinations } = useStorePublishDestinations(accountScope);
  const canManageListings = destinations.length > 0;
  const { onOpen, onOpenUpdates, onOpenMine, onOpenKind } = props;
  const filters = React.useMemo((): readonly SelectionListFilter[] => {
    const glyph = (name: IconName) => <Icon name={name} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
    const destination = (id: string, label: string, onPress: () => void, testID: string): SelectionListFilter =>
      ({ id, label, valueLabel: label, onPress, testID });
    return [
      { ...destination('installed', t('settingsPlugins.surfaces.installed'), onOpen, 'store.discover.chips.installed'), icon: glyph('check') },
      { ...destination('updates', t('capabilities.store.updates.title'), onOpenUpdates, 'store.discover.chips.updates'),
        icon: glyph('arrow-up'), ...(waiting ? { count: String(waiting) } : {}) },
      ...(canManageListings ? [{ ...destination('mine', t('capabilities.store.community.mine.title'), onOpenMine, 'store.discover.chips.mine'), icon: glyph('upload') }] : []),
      ...KINDS.map(kind => destination(`kind:${kind}`, kindPlural(kind), () => onOpenKind(kind), `store.discover.chips.kind.${kind}`)),
      ...contributedKinds.map(kind => destination(`kind:${kind.key}`, localize(kind.pluginId, kind.definition.title),
        () => onOpenKind(kind.key), `store.discover.chips.kind.${kind.key}`)),
    ];
  }, [theme, contributedKinds, localize, waiting, canManageListings, onOpen, onOpenUpdates, onOpenMine, onOpenKind]);
  return <SelectionListFilterChips placement="row" edge="page" filters={filters} testID="store.discover.chips" />;
}

/** The curated sources' one quiet outage line with its Retry (the shared owner); the rest of the page stays useful. */
function CurationUnavailable(
  props: Readonly<{ curation: RegistryCuration; testID: string; categoryTitle?: string }>,
) {
  const failures = props.curation.sourceFailures;
  const unavailable = (failures.length ? failures : [null]).flatMap(failure => {
    const state = resolveRegistryShelfUnavailable({
      sourceId: failure?.sourceId ?? null,
      error: props.curation.error,
      status: props.curation.status,
      sourceFailures: failure ? [failure] : [],
      refresh: props.curation.refresh,
    }, sourceId => props.categoryTitle ?? props.curation.sources.find(source => source.id === sourceId)?.title);
    return state ? [{ ...state, sourceId: failure?.sourceId ?? null }] : [];
  });
  if (!unavailable.length) return null;
  return (
    <View style={styles.stateLines}>
      <RegistrySourcesUnavailable
        testID={props.testID}
        showHiddenNote={props.categoryTitle === undefined}
        failures={unavailable.map(state => ({ key: state.sourceId ?? 'sources', message: state.message,
          ...(state.sourceId === null ? { allSources: true } : {}),
          ...(state.details ? { details: state.details } : {}), onRetry: state.onRetry }))}
      />
    </View>
  );
}

/** Every kind the Store browses, as destinations: the page stays useful when no curated shelf is held. */
function BrowseByKind(props: Readonly<{ onOpen: (kind: string) => void }>) {
  const { theme } = useUnistyles();
  const contributedKinds = useContributedStoreKinds();
  const localize = useProjectedPluginLocalizedTextResolver();
  return (
    <ItemGroup
      testID="store.discover.kinds"
      title={t('capabilities.store.discover.kindsTitle')}
      description={t('capabilities.store.discover.kindsDescription')}
      surface="none"
    >
      <ItemGroupColumns columns={2} paddingHorizontal={0} paddingVertical={0}>
        {KINDS.map((kind) => (
          <ItemGroupColumn key={kind}>
            <Item
              rowRole="catalogRow"
              testID={`store.discover.kinds.${kind}`}
              title={kindPlural(kind)}
              subtitle={kindPurpose(kind)}
              subtitleLines={2}
              density="compact"
              icon={
                <Icon
                  name={STORE_KIND_GLYPHS[kind]}
                  size={20}
                  color={theme.colors.text.secondary}
                />
              }
              onPress={() => props.onOpen(kind)}
            />
          </ItemGroupColumn>
        ))}
        {contributedKinds.map(kind => <ItemGroupColumn key={kind.key}>
          <Item rowRole="catalogRow" testID={`store.discover.kinds.${kind.key}`}
            title={localize(kind.pluginId, kind.definition.title)}
            subtitle={kind.definition.description ? localize(kind.pluginId, kind.definition.description) : undefined}
            subtitleLines={2} density="compact" onPress={() => props.onOpen(kind.key)} />
        </ItemGroupColumn>)}
      </ItemGroupColumns>
    </ItemGroup>
  );
}

function DiscoverLoading(props: Readonly<{ testID: string }>) {
  return (
    <SkeletonRows testID={props.testID} rows={5} accessibilityLabel={t('common.loading')} />
  );
}

const NO_JOBS: readonly StoreDiscoverJob[] = [];
const NO_ITEMS: readonly StoreDiscoverItem[] = [];
const noOpen = () => {};

/**
 * Discover is a page of cards: while its curation first arrives, the featured card and a row of job cards hold their
 * places, drawn by the same shelves (and so the same card sizes) that replace them.
 */
function DiscoverCardsLoading(props: Readonly<{ testID: string }>) {
  return (
    <View testID={props.testID} accessibilityLabel={t('common.loading')}>
      <RegistryShelf<StoreDiscoverItem>
        testID={`${props.testID}.featured`}
        title=""
        items={NO_ITEMS}
        perRow={1}
        projection={itemProjection}
        loading
        where={(item) => storeKindWord(item.kind)}
        glyph={(item) => <StoreDiscoverItemMark item={item} size={HAPPIER_COLLECTION_LIST_METRICS.catalogRow.identityMarkPx} />}
        action={noAction}
        onOpen={noOpen}
        columnTitle={t('capabilities.store.discover.featured')}
      />
      <StoreJobShelf testID={`${props.testID}.cards`} title="" jobs={NO_JOBS} loading onOpen={noOpen} />
    </View>
  );
}

/**
 * Store → Discover (S40 §9 order): header, search, one featured card, project suggestions, Browse by job, Happier
 * picks, then the category directories. Every slot is the admitted curation's; an absent slot is simply absent.
 */
export const StoreDiscoverPage = React.memo(function StoreDiscoverPage(props: Readonly<{
  project: QualifiedProjectKeyV1 | null;
  /** The Store's own page (`/plugins`), not a Discover pushed from another Store page (`?view=discover`). */
  storeRoot?: boolean;
}>) {
  // The Store is a main screen (a rail destination's own route): the tab bar is its way around, so it has no bar
  // and no Back; its title row stands on the shared head line, where My work's does (owner 11-10). Store pages
  // pushed over it (its `?view=` pages, a Discover opened from Installed) keep their bar and Back.
  const mainScreen = useIsAppDestinationRootPath(usePathname()) && props.storeRoot !== false;
  return <>
    {mainScreen ? <Stack.Screen options={STORE_MAIN_SCREEN_BAR} /> : null}
    <StoreDiscover demand={PRESENTED} project={props.project} sections={STORE_DISCOVER_SECTIONS}>
      {({ curation, suggestions, presented }) => <StoreDiscoverView curation={curation} suggestions={suggestions}
        presented={presented} />}
    </StoreDiscover>
  </>;
});

const STORE_MAIN_SCREEN_BAR = Object.freeze({ headerShown: false });

/** The Store page's presentation over the catalog facts admitted by its read owner. */
export const StoreDiscoverView = React.memo(function StoreDiscoverView(props: Readonly<{
  curation: RegistryCuration;
  suggestions: Parameters<Parameters<typeof StoreDiscover>[0]['children']>[0]['suggestions'];
  /** Live acquisition comes from StoreDiscover; the tour's static preview has no read demand. */
  presented?: boolean;
}>) {
  const nav = useStoreNavigation();
  const columnVisible = useAppShellColumn().columnVisible;
  // The Store is search-first: Discover's field arrives open; a query moves on to the Search page.
  const [query, setQuery] = React.useState('');
  const submitQuery = React.useCallback(() => {
    if (!query.trim()) return;
    nav.search(query.trim());
    // Discover never filters, so its field must not keep words it ignores.
    setQuery('');
  }, [nav, query]);
  const page = React.useMemo(() => projectStoreDiscover(props.curation.curation, props.suggestions),
    [props.curation.curation, props.suggestions]);
  const identityItems = React.useMemo(() => [
    ...(page.featured ? [page.featured.item] : []), ...page.suggestions,
    ...page.sections.flatMap(section => section.items),
  ], [page]);
  return (
    <View {...{ dataSet: themeSurfaceDataSet('store', 'root', 'default') }} style={styles.page}>
    <DiscoverFrame title={t('capabilities.store.discover.title')} testID="store.discover"
      identityItems={identityItems} presented={props.presented}>
        {/* The main-screen head every main page draws (ruling 11-13); on a phone it is the Store's title row. The
            Store is search-first: its field stands open across the column (owner 12-19, DESIGN Catalogs §2). */}
        <MainScreenHeader
          testID="store.discover.header"
          title={t(columnVisible ? 'capabilities.store.discover.title' : 'settingsPlugins.surfaces.storeTitle')}
          alwaysShowTitle
          {...(columnVisible ? { description: t('capabilities.store.discover.purpose') } : {})}
          actions={<StoreProjectScopeChip />}
          search={{
            value: query,
            onChangeText: setQuery,
            placeholder: t(columnVisible ? 'capabilities.store.discover.search' : 'capabilities.store.discover.searchShort'),
            testID: 'store.discover.search',
            onSubmitEditing: submitQuery,
            open: true,
          }}
          {...(columnVisible ? {} : {
            band: <PhoneStoreChips onOpen={nav.openInstalled} onOpenUpdates={nav.openUpdates} onOpenMine={nav.openMine} onOpenKind={nav.openKind} />,
          })}
        />
        <DiscoverBody curation={props.curation} page={page} nav={nav} presented={props.presented === true} />
        {props.presented && <StoreFollowingSection onOpenListing={nav.openFollowingListing} />}
    </DiscoverFrame>
    </View>
  );
});

/** Memoized: Discover's owner re-renders on focus and scope facts; the body redraws for its own curation only. */
const DiscoverBody = React.memo(function DiscoverBody(
  props: Readonly<{
    curation: RegistryCuration;
    page: StoreDiscoverProjection;
    nav: ReturnType<typeof useStoreNavigation>;
    presented: boolean;
  }>,
) {
  const { curation, nav, page } = props;
  // The card says why it is here; its own description would tell the same thing twice.
  const featuredReason = page.featured?.reason;
  const featuredProjection = React.useMemo(() => featuredReason ? { ...itemProjection, description: () => featuredReason } : itemProjection,
    [featuredReason]);
  const held =
    page.featured !== null || page.suggestions.length > 0 || page.jobs.length > 0 || page.sections.length > 0;
  // No curated shelf to show because its catalogs failed: everything else the Store can read stays on the page. A
  // Retry of that outage keeps the fallen-back catalogs mounted, so their read owners keep what they last showed.
  const curationOut = !held && (curation.error !== null || curation.sourceFailures.length > 0);
  const openJob = React.useCallback(
    (job: StoreDiscoverJob) => nav.openJob(job.id, job.sourceId),
    [nav],
  );
  if (curation.loading && !held && !curationOut)
    return <DiscoverCardsLoading testID="store.discover.loading" />;
  return (
    <>
      {/* Falling back to the catalogs, the shelves say the curated outage on their one line with the others'. */}
      {curationOut ? null : <CurationUnavailable
        curation={curation}
        testID="store.discover.unavailable"
      />}
      {curationOut ? <DiscoverWithoutCuration curation={curation} presented={props.presented} onOpenKind={nav.openKind} /> : null}
      {page.featured ? (
        <RegistryShelf<StoreDiscoverItem>
          testID="store.discover.featured"
          title={t('capabilities.store.discover.featured')}
          items={[page.featured.item]}
          perRow={1}
          projection={featuredProjection}
          loading={false}
          where={(item) => storeKindWord(item.kind)}
          glyph={(item) => <StoreDiscoverItemMark item={item} size={HAPPIER_COLLECTION_LIST_METRICS.catalogRow.identityMarkPx} />}
          action={noAction}
          onOpen={nav.openItem}
          columnTitle={t('capabilities.store.discover.featured')}
        />
      ) : null}
      {page.suggestions.length ? (
        <RegistryShelf<StoreDiscoverProjection['suggestions'][number]>
          testID="store.discover.suggestions"
          title={t('capabilities.store.suggestionsTitle')}
          items={page.suggestions}
          projection={itemProjection}
          loading={false}
          where={item => t('capabilities.store.becauseRepository', { repository: item.because.repository.repository })}
          glyph={item => <StoreDiscoverItemMark item={item} size={HAPPIER_COLLECTION_LIST_METRICS.catalogRow.identityMarkPx} />}
          action={noAction}
          onOpen={nav.openItem}
          columnTitle={t('capabilities.store.suggestionsTitle')}
        />
      ) : null}
      {page.jobs.length > 0 ? (
        <StoreJobShelf
          testID="store.discover.jobs"
          title={t('capabilities.store.discover.jobsTitle')}
          jobs={page.jobs}
          onOpen={openJob}
          {...(page.jobs.length > 3
            ? {
                browseAll: {
                  label: t('capabilities.store.discover.allJobs'),
                  onPress: nav.openJobs,
                },
              }
            : {})}
        />
      ) : null}
      <StoreDirectory
        testID="store.discover.directory"
        accessibilityLabel={t('capabilities.store.discover.title')}
        sections={page.sections.map((section) => ({
          key: section.id,
          title: section.title ?? t('capabilities.store.picksTitle'),
          description:
            section.title === null
              ? t('capabilities.store.picksDescription')
              : section.description,
          items: section.items,
          all:
            section.categoryId === null
              ? null
              : {
                  label: t('capabilities.store.discover.all'),
                  onPress: () => nav.openCategory(section.categoryId!, section.sourceId!),
                },
        }))}
        showKind
        onOpen={nav.openItem}
        onAdd={nav.addItem}
      />
      {/* No kinds here: the Store column (or a phone's chip row) already lists every kind. */}
    </>
  );
});

const NO_CURATION: RegistryCuration['curation'] = [];

/** The healthy catalogs and built-ins, kind by kind, read through the same owners Search uses. */
function DiscoverWithoutCuration(props: Readonly<{ curation: RegistryCuration; presented: boolean; onOpenKind: (kind: string) => void }>) {
  const fields = useStoreFilterFields(NO_CURATION, props.presented);
  const demand = React.useMemo(() => ({ presented: props.presented }), [props.presented]);
  // A curated read that failed without naming its catalog is still the curated outage: the shelves' one line says it.
  const { sourceFailures, status, refresh } = props.curation;
  const curationFailures = React.useMemo(() => sourceFailures.length > 0 ? sourceFailures
    : [{ sourceId: null, status, onRetry: refresh }], [sourceFailures, status, refresh]);
  return (
    <StoreSearch demand={demand} fields={fields} curation={NO_CURATION} curationComplete={false}>
      {(state) => <StoreCatalogShelves state={state} presented={props.presented} softwareTarget={null}
        onOpenKind={props.onOpenKind} curationFailures={curationFailures} />}
    </StoreSearch>
  );
}

/** Store → Browse by job: every job with at least one admitted choice. */
export const StoreJobsPage = React.memo(function StoreJobsPage() {
  const nav = useStoreNavigation();
  const openJob = React.useCallback(
    (job: StoreDiscoverJob) => nav.openJob(job.id, job.sourceId),
    [nav],
  );
  return (
    <DiscoverFrame title={t('capabilities.store.discover.jobsTitle')} testID="store.jobs">
        <DiscoverHeader
          testID="store.jobs.header"
          title={t('capabilities.store.discover.jobsTitle')}
          description={t('capabilities.store.discover.jobsPurpose')}
        />
        <StoreDiscover demand={PRESENTED} project={null}>
          {({ curation }) => {
            const jobs = listStoreDiscoverJobs(curation.curation);
            if (curation.loading && jobs.length === 0)
              return <StoreJobShelf testID="store.jobs.loading" title="" jobs={NO_JOBS} all loading onOpen={openJob} />;
            return (
              <>
                <CurationUnavailable
                  curation={curation}
                  testID="store.jobs.unavailable"
                />
                {jobs.length > 0 ? (
                  <StoreJobShelf
                    testID="store.jobs.list"
                    title=""
                    jobs={jobs}
                    all
                    onOpen={openJob}
                  />
                ) : (
                  <MissingState
                    testID="store.jobs.empty"
                    title={t('capabilities.store.discover.jobMissingTitle')}
                    reason={t('capabilities.store.discover.jobMissingBody')}
                    onBrowse={nav.openDiscover}
                    curation={curation}
                    onOpenKind={nav.openKind}
                  />
                )}
              </>
            );
          }}
        </StoreDiscover>
    </DiscoverFrame>
  );
});

function MissingState(
  props: Readonly<{
    testID: string;
    title: string;
    reason: string;
    onBrowse: () => void;
    /** The catalog itself could not be read: its outage line already says so, so offer the kinds instead of claiming removal. */
    curation: RegistryCuration;
    onOpenKind: (kind: string) => void;
  }>,
) {
  if (props.curation.error || props.curation.sourceFailures.length > 0) return <BrowseByKind onOpen={props.onOpenKind} />;
  return (
    <View style={styles.inset}>
      <SurfaceStateCard
        testID={props.testID}
        kind="empty"
        size="details"
        title={props.title}
        reason={props.reason}
        action={{
          label: t('capabilities.store.discover.browseAll'),
          onPress: props.onBrowse,
          testID: `${props.testID}.browse`,
        }}
      />
    </View>
  );
}

/** One job: its groups of independent choices, each opening its own listing. Not a checklist or batch install. */
export const StoreJobPage = React.memo(function StoreJobPage(
  props: Readonly<{ jobId: string; catalogSourceId?: string | null }>,
) {
  const nav = useStoreNavigation();
  return (
    <StoreDiscover demand={PRESENTED} project={null}>
      {({ curation, presented }) => {
        const job = findStoreDiscoverJob(curation.curation, props.jobId, props.catalogSourceId);
        if (!job || job.ways === 0) {
          const frame = (children: React.ReactNode) => (
            <DiscoverFrame title={t('capabilities.store.discover.jobsTitle')} testID="store.job">
              {children}
            </DiscoverFrame>
          );
          if (curation.loading)
            return frame(<DiscoverLoading testID="store.job.loading" />);
          return frame(
            <>
              <DiscoverHeader
                testID="store.job.header"
                title={t('capabilities.store.discover.jobsTitle')}
                description=""
              />
              <CurationUnavailable
                curation={curation}
                testID="store.job.unavailable"
              />
              <MissingState
                testID="store.job.missing"
                title={t('capabilities.store.discover.jobMissingTitle')}
                reason={t('capabilities.store.discover.jobMissingBody')}
                onBrowse={nav.openJobs}
                curation={curation}
                onOpenKind={nav.openKind}
              />
            </>,
          );
        }
        return (
          <DiscoverFrame title={job.title} testID="store.job"
            identityItems={job.groups.flatMap(group => group.items)} presented={presented}>
            <DiscoverHeader
              testID="store.job.header"
              title={job.title}
              description={job.description}
            />
            <CurationUnavailable
              curation={curation}
              testID="store.job.unavailable"
            />
            <StoreDirectory
              testID="store.job.groups"
              accessibilityLabel={job.title}
              sections={job.groups.flatMap((group, index) =>
                group.items.length === 0
                  ? []
                  : [{ key: `group:${index}`, title: group.title, description: group.description, items: group.items }],
              )}
              showKind={new Set(job.groups.flatMap((group) => group.items.map((item) => item.kind))).size > 1}
              onOpen={nav.openItem}
              onAdd={nav.addItem}
            />
          </DiscoverFrame>
        );
      }}
    </StoreDiscover>
  );
});

/** One category: every admitted member, as quiet catalog rows. */
export const StoreCategoryPage = React.memo(function StoreCategoryPage(
  props: Readonly<{ categoryId: string; catalogSourceId?: string | null }>,
) {
  const nav = useStoreNavigation();
  const sourceIds = React.useMemo(() => props.catalogSourceId ? [props.catalogSourceId] : undefined, [props.catalogSourceId]);
  const { curation, presented, projectionDemand } = useStoreDiscover({ demand: PRESENTED, project: null, sourceIds });
  const category = findStoreDiscoverCategory(curation.curation, props.categoryId, props.catalogSourceId);
  const isDeferred = category?.deferred === true;
  const selected = useRegistryCuration({
    sourceIds: category ? [category.sourceId] : undefined,
    categoryId: isDeferred ? category.categoryId : undefined,
  }, presented && isDeferred);
  const items = React.useMemo(() => isDeferred ? selected.items.map(storeDiscoverRegistryItem) : category?.items ?? NO_IDENTITY_ITEMS,
    [isDeferred, category?.items, selected.items]);
  const title = category?.title ?? t('capabilities.store.discover.title');

  return (
    <>
      {projectionDemand}
      <DiscoverFrame title={title} testID="store.category" identityItems={items} presented={presented}
        summaries={isDeferred ? selected.items : undefined}>
        {!category || (!isDeferred && items.length === 0) ? (
          curation.loading ? <DiscoverLoading testID="store.category.loading" /> : (
            <>
              <DiscoverHeader testID="store.category.header" title={title} description="" />
              <CurationUnavailable curation={curation} testID="store.category.unavailable" />
              <MissingState
                testID="store.category.missing"
                title={t('capabilities.store.discover.categoryMissingTitle')}
                reason={t('capabilities.store.discover.categoryMissingBody')}
                onBrowse={nav.openDiscover}
                curation={curation}
                onOpenKind={nav.openKind}
              />
            </>
          )
        ) : (
          <>
            <DiscoverHeader testID="store.category.header" title={category.title ?? ''} description={category.description ?? ''} />
            <CurationUnavailable curation={isDeferred ? selected : curation} testID="store.category.unavailable"
              categoryTitle={isDeferred ? title : undefined} />
            {isDeferred && selected.loading && items.length === 0 ? <DiscoverLoading testID="store.category.loading" /> : null}
            <StoreDirectory
              testID="store.category.items"
              accessibilityLabel={title}
              sections={[{ key: 'category', title: null, items }]}
              showKind={new Set(items.map(item => item.kind)).size > 1}
              onOpen={nav.openItem}
              onAdd={nav.addItem}
            />
          </>
        )}
      </DiscoverFrame>
    </>
  );
});

const styles = StyleSheet.create((theme) => ({
  marks: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  page: { flex: 1, minHeight: 0 },
  // A phone's scope chip sits on the page gutter beside nothing, hugging its label (as in a page header).
  // A source's state line sits where every Store page puts it: on the page edge, its Try again right after the words.
  stateLines: { marginBottom: theme.space.s8 },
  inset: {
    paddingHorizontal: resolveItemGroupContentHorizontalInsetPx(),
    alignItems: 'flex-start',
    marginBottom: theme.space.s8,
  },
}));
