import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { getResolvedAgentCatalogEntries } from '@/agents/backendCatalog/agentCatalogProjection';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { List } from '@happier-dev/plugin-ui/components';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { CapabilityRow } from '@/components/capabilities/row/CapabilityRow';
import {
  presentCapabilityStatus,
  type CapabilityStatus,
} from '@/components/capabilities/status/capabilityStatusPresentation';
import { SkillMark } from '@/components/settings/skills/SkillKindGlyph';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { reviewAttentionByline } from '@/components/reviews/list/reviewSubjectLabel';
import { skillDisplayName } from '@/components/settings/skills/skillsCollectionModel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { StoreItemMark } from '../catalog/StoreItemMark';
import { useStoreRegistryIdentity } from '../catalog/StoreRegistryIdentity';
import { StoreDiscoverRegistryIdentityScope } from '../catalog/StoreDiscoverRegistryIdentityScope';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ManagedSectionCount } from '@/components/settings/machines/managed/ManagedSectionCount';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { PageDirectoryRowsContext, PageFrameWidthsContext } from '@/components/ui/lists/listPresentation';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { PROVIDER_CONNECTION_STATUS_KEY } from '@/providers/connection/presentation';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useReachMachines } from '@/sync/domains/capabilities/reach/useReachProjection';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { useNavigationFocusReturn } from '@/utils/navigation/useNavigationFocusReturn';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { StoreInstalledInput } from '../catalog/storeKinds';
import type { ManagedInventoryRow as InstalledRow } from './useManagedInventory';
import { groupManagedInventoryAttention, type ManagedInventoryAttention, type ManagedInventoryAttentionLine } from './inventoryAttention';
import {
  inventoryMachineKey,
  inventoryKindTitle,
  inventoryRowGroupMachine,
  inventoryRowHomeHref,
  inventoryWhereWords,
  type InventoryMachineNames,
  inventoryKindWord,
  partitionIncludedRows,
  type ManagedInventoryRowPresentation,
} from './inventoryRows';
import type {
  ManagedInventoryGroupBy,
  ManagedInventorySectionsState,
} from './ManagedInventorySections';
import { ManagedInventoryCoverage } from './ManagedInventoryCoverage';
import { inventoryFamilyPageContinuation } from './inventoryCoverage';
import { machineSetupRecipeStatusWord } from '@/components/machines/setup/machineSetupReasonText';
import { showStoreSoftwareRemovalReview } from '../StoreSoftwareReview';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServerSelection } from '@/sync/store/hooks';

/** A view preview, never a read limit: All opens the rest in place (S50 §4.3). */
const PREVIEW_ROWS = 4;
export const MARK_PX = 26;
const GLYPH_PX = 20;

type Href = ManagedInventoryRowPresentation['home']['href'];
type Section = Readonly<{
  key: string;
  title: string;
  description?: string;
  descriptionPlacement?: 'below' | 'inline';
  machineGroupKey?: string;
  rows: readonly InstalledRow[];
  /** Native family facts for a kind section; Machine/Project groups mix families and carry none. */
  family?: ManagedInventorySectionsState['families'][number];
  /** Group membership and coverage are projected before search by the grouping owner. */
  families?: ManagedInventorySectionsState['families'];
  action?: React.ReactNode;
}>;

export type ManagedInventoryDirectoryProps = Readonly<{
  state: ManagedInventorySectionsState;
  input: StoreInstalledInput;
  groupBy: ManagedInventoryGroupBy;
  /** Two columns where the page column is wide enough (Installed); the Machine page keeps one. */
  columns: 1 | 2;
  /** Rows per section before All; null shows every held row (the Machine page's own inventory). */
  preview: number | null;
  testIDPrefix: string;
  /** Retain the directory draft while its owner renders a loading or empty state. */
  hidden?: boolean;
  /** Inside another section (the Machine page): its sections read one step quieter than the parent title. */
  nested?: boolean;
  /**
   * The page already says its one Machine is offline: reads that could not reach it add no second outage line or
   * Retry (TH D6); last-known rows stay.
   */
  offlineStatedAbove?: boolean;
  /**
   * A host collection's own sections over this inventory (machine Agents & tools: Installed, Apps and plugins): each
   * one titled, holding the rows of its kinds, each row naming its kind. Each row then says its own state, so the
   * inventory draws no Needs you group and no included group of its own. Only with `groupBy="kind"`.
   */
  kindSections?: readonly ManagedInventoryKindSection[];
  /** A host's search: only rows whose title contains it are listed, and a section with none is left out. */
  query?: string;
}>;

export type ManagedInventoryKindSection = Readonly<{
  key: string;
  title: string;
  description?: string;
  /** The description as the title row's meta (a page that reads its sections that way, lab machine-surfaces b4). */
  descriptionPlacement?: 'below' | 'inline';
  kinds: readonly InstalledRow['kind'][];
  /** The section head's own action (Open in Installed ›), in place of All while every row is shown. */
  action?: React.ReactNode;
}>;

/**
 * The one rendering of a managed inventory for both doors (Store → Installed and What's on this
 * Machine): Needs you first, then each kind or placement group, every row opening its canonical home.
 * Data, coverage and continuations come unchanged from `ManagedInventorySections`.
 */
export function ManagedInventoryDirectory(
  props: ManagedInventoryDirectoryProps,
): React.ReactNode {
  const { groupBy, input } = props;
  const key = JSON.stringify([groupBy, input.scope?.serverId, input.scope?.accountId,
    input.machine?.serverIdentityId, input.machine?.machineId, input.projectKey]);
  return <ManagedInventoryDirectoryDraft key={key} {...props} />;
}

function ManagedInventoryDirectoryDraft(props: ManagedInventoryDirectoryProps) {
  const [expandedSections, setExpandedSections] = React.useState<ReadonlySet<string>>(() => new Set());
  const setExpanded = (section: string, expanded: boolean) => {
    setExpandedSections(current => {
      const next = new Set(current);
      if (expanded) next.add(section);
      else next.delete(section);
      return next;
    });
  };
  if (props.hidden) return null;
  return <ManagedInventoryDirectoryContent {...props} expandedSections={expandedSections} setExpanded={setExpanded} />;
}

function ManagedInventoryDirectoryContent(
  props: ManagedInventoryDirectoryProps & Readonly<{
    expandedSections: ReadonlySet<string>;
    setExpanded: (section: string, expanded: boolean) => void;
  }>,
): React.ReactNode {
  const { state, input, groupBy } = props;
  const pageWidth = React.useContext(PageFrameWidthsContext)?.column;
  const initialWidthPx = pageWidth === undefined ? undefined
    : pageWidth - 2 * (props.nested ? 0 : resolveItemGroupContentHorizontalInsetPx());
  const go = useGo(state.rows.length > 0);
  const names = useMachineNames(input.machine?.machineId);
  // What ships with Happier (decided once in the row presentation) is its own group, never mixed into what the person added.
  const { added, included } = React.useMemo(
    () => partitionIncludedRows(state.rows, state.presentations),
    [state.rows, state.presentations],
  );
  const kindSections = props.kindSections;
  const needle = props.query?.trim().toLocaleLowerCase() ?? '';
  const sections = React.useMemo<readonly Section[]>(() => {
    if (kindSections) {
      const matches = (row: InstalledRow) => needle.length === 0
        || (state.presentations.get(row.key)?.facts.title ?? row.key).toLocaleLowerCase().includes(needle);
      return kindSections.flatMap((entry) => {
        const rows = added.filter((row) => entry.kinds.includes(row.kind) && matches(row));
        const family = entry.kinds.length === 1 ? state.families.find((candidate) => candidate.kind === entry.kinds[0]) : undefined;
        if (rows.length === 0 && !entry.action && !inventoryFamilyPageContinuation(family?.result)) return [];
        return [{ key: entry.key, title: entry.title, ...(entry.description ? { description: entry.description } : {}),
          ...(entry.descriptionPlacement ? { descriptionPlacement: entry.descriptionPlacement } : {}),
          ...(entry.action ? { action: entry.action } : {}), rows, ...(family ? { family } : {}) }];
      });
    }
    const shipped = new Set(included);
    const own = (rows: readonly InstalledRow[]) =>
      shipped.size === 0 ? rows : rows.filter((row) => !shipped.has(row));
    if (groupBy === 'kind') {
      const byKind = new Map<InstalledRow['kind'], InstalledRow[]>();
      for (const row of added) {
        const rows = byKind.get(row.kind);
        if (rows) rows.push(row);
        else byKind.set(row.kind, [row]);
      }
      return state.families.flatMap((family) => {
        const kind = family.kind;
        const rows = byKind.get(kind) ?? [];
        if (rows.length === 0 && !inventoryFamilyPageContinuation(family.result)) return [];
        return [
          {
            key: kind,
            title: inventoryKindTitle(kind),
            rows,
            ...(family ? { family } : {}),
          },
        ];
      });
    }
    return state.groups.flatMap((group) => {
      const rows = own(group.rows);
      return rows.length === 0 && !group.families.some(family => inventoryFamilyPageContinuation(family.result)) ? [] : [{ ...group, rows }];
    }).map((group) =>
      group.key === 'account'
        ? {
            key: group.key,
            title: t('storeInstalled.accountGroup'),
            description: t('storeInstalled.accountGroupBody'),
            rows: group.rows,
            families: group.families,
          }
        : group.key === 'unassigned'
          ? {
              key: group.key,
              title: t(groupBy === 'project' ? 'storeInstalled.noProjectGroup' : 'storeInstalled.unassignedGroup'),
              description: t(groupBy === 'project' ? 'storeInstalled.noProjectGroupBody' : 'storeInstalled.unassignedGroupBody'),
              rows: group.rows,
              families: group.families,
            }
          : {
              key: group.key,
              title: groupBy === 'project'
                ? state.projectNames?.get(group.key) ?? t('storeInstalled.noProjectGroup')
                : names.byKey.get(group.key) ?? t('storeInstalled.machineFallback'),
              ...(groupBy === 'machine' ? { machineGroupKey: group.key } : {}),
              rows: group.rows,
              families: group.families,
            },
    );
  }, [added, groupBy, included, kindSections, names.byKey, needle, state.families, state.groups, state.presentations, state.projectNames]);
  const lines = React.useMemo(() => groupManagedInventoryAttention(state.attention), [state.attention]);
  // The Machine section carries the same Provider reason on the row in place of a separate Needs you group.
  const providerReasons = React.useMemo(() => {
    if (!kindSections) return undefined;
    return new Map(state.attention.flatMap(entry =>
      entry.kind === 'capability' && entry.row && entry.native.kind === 'provider'
        ? [[entry.row.key, t(PROVIDER_CONNECTION_STATUS_KEY[entry.native.status])] as const]
        : []));
  }, [kindSections, state.attention]);
  const mixed = groupBy !== 'kind' || kindSections !== undefined;
  const pluginFolded =
    groupBy === 'kind' &&
    included.length > 0 &&
    !added.some((row) => row.kind === 'plugin')
      ? state.families.find((entry) => entry.kind === 'plugin')
      : undefined;
  // The App catalogs' listings, read once per source by the same summary owner Discover uses, give each row its mark.
  const appListings = React.useMemo(() => state.rows.flatMap((row) => row.kind === 'app' && row.native.catalogTemplate
    ? [{ reference: { type: 'registryItem' as const, kind: 'app' as const, ...row.native.catalogTemplate }, title: row.native.title }] : []),
  [state.rows]);
  return (
    <CorePluginUiPresentationScope><StoreDiscoverRegistryIdentityScope items={appListings} presented={appListings.length > 0}>
      {state.attention.length > 0 && !kindSections ? (
        <ItemGroup
          testID={`${props.testIDPrefix}.needs`}
          title={t('storeInstalled.needsYou')}
          titleStyle={props.nested ? styles.nestedTitle : undefined}
          titleAccessory={<Count value={state.attention.length} />}
          surface="none"
        >
          {lines.map((line) => line.kind === 'one' ? (
            <AttentionRow
              key={line.entry.key}
              entry={line.entry}
              state={state}
              input={input}
              names={names}
              go={go}
              testID={`${props.testIDPrefix}.needs.${line.entry.key}`}
            />
          ) : (
            <MachineReasonGroup
              key={line.key}
              line={line}
              state={state}
              input={input}
              names={names}
              go={go}
              testIDPrefix={`${props.testIDPrefix}.needs`}
            />
          ))}
        </ItemGroup>
      ) : null}
      {props.offlineStatedAbove ? null : <ManagedInventoryCoverage families={state.families} testIDPrefix={props.testIDPrefix} sectionsPage />}
      {sections.map((section) => (
        <InventorySection
          key={section.key}
          section={section}
          state={state}
          input={input}
          names={names}
          go={go}
          mixed={mixed}
          providerReasons={providerReasons}
          nested={props.nested === true}
          columns={props.columns}
          preview={props.preview}
          expanded={props.expandedSections.has(`section:${section.key}`)}
          setExpanded={(expanded) => props.setExpanded(`section:${section.key}`, expanded)}
          testID={`${props.testIDPrefix}.section.${section.key}`}
          testIDPrefix={props.testIDPrefix}
          initialWidthPx={initialWidthPx}
        />
      ))}
      {included.length > 0 && !kindSections ? (
        <InventorySection
          section={{
            key: 'included',
            title: t('settingsPlugins.rowSource.bundled'),
            description: t('storeInstalled.includedBody'),
            rows: included,
            // The Plugins family's coverage and refresh follow its rows when nothing was added.
            ...(pluginFolded ? { family: pluginFolded } : {}),
          }}
          state={state}
          input={input}
          names={names}
          go={go}
          mixed={new Set(included.map((row) => row.kind)).size > 1}
          nested={props.nested === true}
          columns={props.columns}
          // A few are simply shown; many sit behind the closed line, as on the Plugins page.
          preview={included.length <= PREVIEW_ROWS ? null : 0}
          expanded={props.expandedSections.has('included')}
          setExpanded={(expanded) => props.setExpanded('included', expanded)}
          testID={`${props.testIDPrefix}.section.included`}
          testIDPrefix={props.testIDPrefix}
          initialWidthPx={initialWidthPx}
        />
      ) : null}
    </StoreDiscoverRegistryIdentityScope></CorePluginUiPresentationScope>
  );
}

function Count(props: Readonly<{ value: number }>) {
  return <ManagedSectionCount count={props.value} />;
}

function useGo(focusReturnReady: boolean) {
  const router = useRouter();
  const navigateWithFocusReturn = useNavigationFocusReturn({ ready: focusReturnReady });
  return React.useCallback(
    (href: Href) => {
      const result = runGuardedNavigation(() =>
        navigateWithFocusReturn(() => router.pushRetainingCurrent(href as never)),
      );
      if (result !== true)
        fireAndForget(result, { tag: 'ManagedInventoryDirectory.go' });
    },
    [router, navigateWithFocusReturn],
  );
}

type MachineNames = InventoryMachineNames;
/** Display names from the existing Reach presentation owner; never a native read. On a Machine's door, that Machine's alone. */
function useMachineNames(machineId: string | undefined): MachineNames {
  const machineIds = React.useMemo(() => (machineId ? [machineId] : undefined), [machineId]);
  const reach = useReachMachines(machineIds ? { machineIds } : undefined);
  return React.useMemo(() => {
    const byId = new Map<string, string>();
    const byKey = new Map<string, string>();
    const serverIdentityId = reach.scope ? getServerProfileById(reach.scope.serverId)?.serverIdentityId : undefined;
    for (const machine of reach.machines) {
      if (!machine.name) continue;
      byId.set(machine.machineId, machine.name);
      if (reach.scope && serverIdentityId) {
        byKey.set(inventoryMachineKey(reach.scope, { serverIdentityId, machineId: machine.machineId }), machine.name);
      }
    }
    return { byKey, byId };
  }, [reach.machines, reach.scope]);
}

/** The installed row's identity mark, shared with Store → Updates. */
export function RowMark(
  props: Readonly<{
    row: InstalledRow;
    title: string;
    input: StoreInstalledInput;
  }>,
) {
  const { theme } = useUnistyles();
  const { row } = props;
  // An App installed from a catalog draws its listing's own artwork through the Store's registry identity (J50).
  const appTemplate = row.kind === 'app' ? row.native.catalogTemplate ?? null : null;
  const appListing = useStoreRegistryIdentity(appTemplate ? { type: 'registryItem', kind: 'app', ...appTemplate } : null);
  if (row.kind === 'app' && appListing?.brandMark)
    return <StoreItemMark facts={{ kind: 'app', title: props.title, brand: appListing.brandMark }} size={MARK_PX} />;
  switch (row.kind) {
    case 'skill':
      return (
        <SkillMark firstParty={row.native.provenance?.kind === 'first_party'} />
      );
    case 'plugin':
      return <PluginMark title={props.title} pluginId={row.native.pluginId} />;
    case 'agent': {
      if (row.subject === 'machineAgent') {
        const entry = getResolvedAgentCatalogEntries({
          enabledAgentIds: [],
        }).find((candidate) => candidate.agentId === row.native);
        if (entry)
          return (
            <AgentCatalogIdentityIcon
              entry={entry}
              machineId={props.input.machine?.machineId ?? null}
              serverId={row.scope.serverId}
              current
              size={MARK_PX}
            />
          );
      }
      return <StoreItemMark facts={{ kind: 'agent', title: props.title }} size={MARK_PX} />;
    }
    case 'software':
      // The same mark the setup editor draws for this recipe: its plugin's artwork, else its declared glyph.
      return <StoreItemMark facts={{ kind: 'software', title: props.title,
        bundledPluginId: row.subject === 'recipe' ? row.native.ref.pluginId : null, iconToken: row.presentation.icon ?? null }} size={MARK_PX} />;
    case 'watchedService':
      return <Icon name="eye" size={GLYPH_PX} color={theme.colors.text.secondary} />;
    case 'setup':
      return <Icon name="stack" size={GLYPH_PX} color={theme.colors.text.secondary} />;
    case 'configuredCheck':
      return <Icon name="pulse" size={GLYPH_PX} color={theme.colors.text.secondary} />;
    case 'configuredBackup':
      return <Icon name="archive" size={GLYPH_PX} color={theme.colors.text.secondary} />;
    default:
      // The same mark Discover and Search draw: its artwork, otherwise its kind's glyph, never a letter.
      return <StoreItemMark facts={{ kind: row.kind, title: props.title }} size={MARK_PX} />;
  }
}

/** Both inventory doors offer native removal only for an installation this viewer can manage. */
/** Removal is a rare, consequential act: it lives in the row's "…" menu, never as an inline button (J50). */
function SoftwareRecipeRemovalAction(props: Readonly<{
  row: Extract<InstalledRow, { kind: 'software'; subject: 'recipe' }>;
  name: string;
  testID: string;
  machineId?: string;
}>) {
  const machineIds = React.useMemo(() => new Set(props.row.installations.map(installation => installation.machineId)), [props.row.installations]);
  const selectCanRemove = React.useCallback((machines: readonly Machine[]) =>
    machines.some(machine => (props.machineId ? machine.id === props.machineId : machineIds.has(machine.id))
      && canManageMachine(machine)), [machineIds, props.machineId]);
  const canRemove = useMachineListForServerSelection(props.row.scope.serverId, selectCanRemove);
  return canRemove ? <ItemRowActions title={props.name} overflowOnly overflowTriggerTestID={`${props.testID}.more`}
    actions={[{ id: `${props.testID}.remove`, title: t('common.remove'), icon: 'trash', destructive: true,
      onPress: () => showStoreSoftwareRemovalReview({ name: props.name, row: props.row, machineId: props.machineId }) }]} /> : null;
}

function InventorySection(
  props: Readonly<{
    section: Section;
    state: ManagedInventorySectionsState;
    input: StoreInstalledInput;
    names: MachineNames;
    go: (href: Href) => void;
    mixed: boolean;
    providerReasons?: ReadonlyMap<string, string> | undefined;
    nested: boolean;
    columns: 1 | 2;
    preview: number | null;
    expanded: boolean;
    setExpanded: (expanded: boolean) => void;
    testID: string;
    testIDPrefix: string;
    initialWidthPx?: number;
  }>,
) {
  const { section, state, expanded, setExpanded } = props;
  const { theme } = useUnistyles();
  const family = section.family?.result;
  const coverage = family?.coverage;
  const known = section.families
    ? section.families.every(entry => entry.result.coverage === 'available')
    : coverage === undefined || coverage === 'available';
  const pageFamilies = (section.families ?? (section.family ? [section.family] : []))
    .filter(entry => inventoryFamilyPageContinuation(entry.result));
  const limit = props.preview !== null && !expanded ? props.preview : Infinity;
  const shown =
    section.rows.length > limit ? section.rows.slice(0, limit) : section.rows;
  const hidden = section.rows.length > shown.length;
  // A family read in native pages (Apps) moves by page, Previous and Next under its rows; All never fetches its next page.
  // The native page order is the producer's, so the words name no direction in time.
  const paging = family && 'navigation' in family ? family.navigation : undefined;
  const canContinue = pageFamilies.length > 0;
  const fewer = expanded && props.preview !== null && section.rows.length > props.preview;
  const loadMore = canContinue && !hidden
    && (expanded || props.preview === null || section.rows.length === 0);
  const all = hidden || (canContinue && !expanded && !loadMore) ? (
    // All shows the rest in place and follows the family's own next page on intent (never on open).
    <SectionActionButton
      testID={`${props.testID}.all`}
      title={known && !canContinue ? t('storeInstalled.all', { count: section.rows.length }) : t('storeInstalled.allUnknown')}
      onPress={() => {
        setExpanded(true);
        for (const entry of pageFamilies) {
          const next = inventoryFamilyPageContinuation(entry.result);
          fireAndForget(Promise.resolve(next?.()), { tag: 'ManagedInventoryDirectory.all' });
        }
      }}
    />
  ) : fewer ? (
    <SectionActionButton icon="caret-up" testID={`${props.testID}.fewer`} title={t('storeInstalled.fewer')} onPress={() => setExpanded(false)} />
  ) : undefined;
  // The page rail moves only from a fully open page: under the preview, Next would skip this page's unseen rows.
  const rail = paging && !hidden && (paging.hasPreviousPage || paging.hasNextPage) ? paging : undefined;
  if (section.rows.length === 0 && !canContinue && !section.action) return null;
  // A section of names alone (Agents) is a genuinely title-only collection: compact rows, not the described floor
  // its columns would otherwise stand at; one described row keeps its peers on the catalog floor (S10 §5.2).
  const titleOnly = shown.every((row) => !state.presentations.get(row.key)?.facts.context && !props.providerReasons?.has(row.key));
  const renderRow = (row: InstalledRow) => {
    const presentation = state.presentations.get(row.key);
    const title = presentation?.facts.title ?? row.key;
    const context = presentation?.facts.context;
    const reason = props.providerReasons?.get(row.key);
    const machineId = (presentation && inventoryRowGroupMachine(presentation, section.machineGroupKey)?.machineId)
      ?? props.input.machine?.machineId;
    const recipeInstallation = row.kind === 'software' && row.subject === 'recipe'
      ? machineId ? row.installations.find(installation => installation.machineId === machineId)
        : row.installations.length === 1 ? row.installations[0] : undefined
      : undefined;
    return (
      <CapabilityRow
        key={row.key}
        testID={`${props.testID}.row.${row.key}`}
        title={title}
        qualifier={props.mixed ? inventoryKindWord(row.kind) : undefined}
        description={reason && context ? `${reason} · ${context}` : reason ?? context ?? null}
        lead={recipeInstallation ? machineSetupRecipeStatusWord(recipeInstallation.observation?.status ?? null) : undefined}
        whereSummary={inventoryWhereWords(presentation, props.input, props.names)}
        mark={<RowMark row={row} title={title} input={props.input} />}
        rowRole={titleOnly ? 'item' : undefined}
        divider={false}
        action={row.kind === 'software' && row.subject === 'recipe' ? (
          <SoftwareRecipeRemovalAction row={row} name={title} machineId={machineId} testID={`${props.testID}.row.${row.key}`} />
        ) : undefined}
        onPress={presentation?.home.href ? () => props.go(inventoryRowHomeHref(presentation, section.machineGroupKey)) : undefined}
      />
    );
  };
  return (
    <ItemGroup
      testID={props.testID}
      title={section.title}
      titleStyle={props.nested ? styles.nestedTitle : undefined}
      description={section.description}
      descriptionPlacement={section.descriptionPlacement}
      titleAccessory={known && !canContinue && section.rows.length > 0 ? <Count value={section.rows.length} /> : undefined}
      action={all && section.action ? <View style={styles.sectionActions}>{all}{section.action}</View> : all ?? section.action}
      // All / Fewer is a short continuation: it stays beside the title (lab ip:all), even above a description.
      actionLayout="trailing"
      surface="none"
    >
      {/* Installed is a page directory: its rows stand on the section's edges, as Discover's do. */}
      <PageDirectoryRowsContext.Provider value>
        <List items={shown} keyForItem={row => row.key} renderItem={renderRow}
          testID={`${props.testID}.rows`}
          pageLayout={{
            initialWidthPx: props.initialWidthPx,
            estimatedRowHeight: titleOnly ? HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight : HAPPIER_COLLECTION_LIST_METRICS.catalogRow.minHeight,
            columns: props.columns,
            columnGapPx: HAPPIER_COLLECTION_LIST_METRICS.catalogRow.directoryColumnGap,
            rowGapPx: props.columns > 1 ? theme.space.s16 : 0,
          }} />
      </PageDirectoryRowsContext.Provider>
      <InventoryPaging navigation={rail}
        fewer={fewer ? () => setExpanded(false) : undefined} testID={props.testID}
        pages={loadMore ? pageFamilies : undefined} testIDPrefix={props.testIDPrefix} />
    </ItemGroup>
  );
}

/** Native page moves and additive continuations share the directory's end-of-list rail. */
export function InventoryPaging(props: Readonly<{
  navigation?: Extract<NonNullable<Section['family']>['result'], { navigation: unknown }>['navigation'];
  pages?: ManagedInventorySectionsState['families'];
  fewer?: () => void;
  testID: string;
  testIDPrefix: string;
}>) {
  const rail = props.navigation;
  if (!props.pages?.length && !props.fewer && !rail?.hasPreviousPage && !rail?.hasNextPage) return null;
  return <View style={styles.paging}>
    {rail?.hasPreviousPage ? <SectionActionButton testID={`${props.testID}.previous`} title={t('projects.deployments.pagePrevious')}
      icon="caret-left" onPress={rail.previousPage} /> : null}
    {props.fewer ? <SectionActionButton icon="caret-up" testID={`${props.testID}.paging.fewer`} title={t('storeInstalled.fewer')}
      onPress={props.fewer} /> : null}
    {rail?.hasNextPage ? <SectionActionButton testID={`${props.testID}.next`} title={t('projects.deployments.pageNext')}
      destination onPress={() => rail.nextPage()} /> : null}
    {props.pages?.map(family => <InventoryMore key={family.kind}
      loadMore={inventoryFamilyPageContinuation(family.result)!} testID={`${props.testIDPrefix}.section.${family.kind}.more`} />)}
  </View>;
}

/** Progress follows the native continuation's promise, without a second paging lifecycle. */
function InventoryMore(props: Readonly<{ loadMore: () => unknown; testID: string }>) {
  const [loading, setLoading] = React.useState(false);
  const next = async () => {
    setLoading(true);
    try { await props.loadMore(); } finally { setLoading(false); }
  };
  return <SectionActionButton testID={props.testID} title={t('capabilities.store.loadMore')}
    loading={loading} disabled={loading}
    onPress={() => fireAndForget(next(), { tag: 'ManagedInventoryDirectory.more' })} />;
}

/**
 * One Machine reason with one fix, said once for every Machine it holds on ("Short on memory · 13 machines"). All
 * opens each Machine's own line, with its fix, in place; nothing is hidden behind another page.
 */
function MachineReasonGroup(
  props: Readonly<{
    line: Extract<ManagedInventoryAttentionLine, { kind: 'group' }>;
    state: ManagedInventorySectionsState;
    input: StoreInstalledInput;
    names: MachineNames;
    go: (href: Href) => void;
    testIDPrefix: string;
  }>,
) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const toggle = React.useCallback(() => setOpen((value) => !value), []);
  const testID = `${props.testIDPrefix}.${props.line.key}`;
  const count = props.line.entries.length;
  return (
    <>
      <CapabilityRow
        testID={testID}
        title={props.line.word}
        description={t('allMachines.machinesCount', { count })}
        mark={<Icon name="desktop" size={GLYPH_PX} color={theme.colors.text.secondary} />}
        divider={false}
        action={
          <RoundButton
            testID={`${testID}.toggle`}
            size="small"
            display="secondary"
            // The line already says how many: the toggle doesn't repeat it.
            title={open ? t('storeInstalled.fewer') : t('storeInstalled.allUnknown')}
            onPress={toggle}
          />
        }
        onPress={toggle}
      />
      {open ? props.line.entries.map((entry) => (
        <AttentionRow
          key={entry.key}
          entry={entry}
          state={props.state}
          input={props.input}
          names={props.names}
          go={props.go}
          testID={`${props.testIDPrefix}.${entry.key}`}
        />
      )) : null}
    </>
  );
}

/** One current reason and one fix, each from its source owner (S50 §4.5). */
function AttentionRow(
  props: Readonly<{
    entry: ManagedInventoryAttention;
    state: ManagedInventorySectionsState;
    input: StoreInstalledInput;
    names: MachineNames;
    go: (href: Href) => void;
    testID: string;
  }>,
) {
  const { entry } = props;
  const { theme } = useUnistyles();
  const row = 'row' in entry ? entry.row : undefined;
  const presentation = row ? props.state.presentations.get(row.key) : undefined;
  const open = React.useCallback(
    () => props.go(entry.href),
    [props.go, entry.href],
  );
  let title = presentation?.facts.title ?? '';
  let description: string | null = null;
  let status: CapabilityStatus | null = null;
  let fix: string | undefined;
  if (entry.kind === 'machine') {
    title = entry.native.title;
    fix = entry.native.actionLabel;
  } else if (entry.kind === 'notice') {
    title = entry.native.header.title;
    description = entry.native.header.body ?? null;
    fix = t('common.open');
  } else {
    const native = entry.native;
    if (native.kind === 'provider') {
      description = t(PROVIDER_CONNECTION_STATUS_KEY[native.status]);
      fix = t('common.open');
    } else if (native.kind === 'agent') {
      status = { kind: 'signin' };
      fix = presentCapabilityStatus(status, 'row').fixLabel ?? undefined;
    } else if (native.kind === 'unreadable' && 'unavailable' in native) {
      title = skillDisplayName(native.unavailable.title, native.key);
      description = t('capabilities.skills.home.unreadable');
      fix = t('common.retry');
    } else if (
      (native.kind === 'update' ||
        native.kind === 'removed' ||
        native.kind === 'masked') &&
      'item' in native
    ) {
      description =
        native.kind === 'masked'
          ? t('capabilities.skills.home.maskedOn', {
              machine: native.machineName,
            })
          : native.kind === 'removed'
            ? t('capabilities.skills.home.removedFromSource')
            : native.item.modified
              ? t('capabilities.skills.home.modifiedUpstream')
              : t('capabilities.skills.home.updateWaiting');
      fix =
        native.kind === 'masked'
          ? t('capabilities.skillsFound.compare')
          : native.kind === 'removed'
            ? t('capabilities.skills.home.decide')
            : t('capabilities.skills.home.review');
    } else {
      status = native as CapabilityStatus;
      fix = presentCapabilityStatus(status, 'row').fixLabel ?? undefined;
    }
  }
  const review = entry.kind === 'notice' ? entry.native.header.reviewAttention : undefined;
  const byline = review ? reviewAttentionByline(review) : inventoryWhereWords(presentation, props.input, props.names);
  return (
    <CapabilityRow
      testID={props.testID}
      title={title}
      qualifier={row && !review ? inventoryKindWord(row.kind) : undefined}
      description={[byline, description].filter(Boolean).join(' · ') || null}
      status={status}
      mark={
        row ? (
          <RowMark row={row} title={title} input={props.input} />
        ) : (
          <Icon
            name={entry.kind === 'machine' ? 'desktop' : 'bell'}
            size={MARK_PX}
            color={theme.colors.text.secondary}
          />
        )
      }
      divider={false}
      action={
        fix ? (
          <RoundButton
            testID={`${props.testID}.fix`}
            size="small"
            display="secondary"
            title={fix}
            onPress={open}
          />
        ) : undefined
      }
      onPress={open}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  nestedTitle: { color: theme.colors.text.secondary },
  sectionActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  // The native collection's own page controls (the Deployments rail's Previous / Next), centred under the rows.
  paging: { flexDirection: 'row', justifyContent: 'center', gap: theme.space.s8, paddingVertical: theme.space.s8 },
}));

export const MANAGED_INVENTORY_PREVIEW_ROWS = PREVIEW_ROWS;
