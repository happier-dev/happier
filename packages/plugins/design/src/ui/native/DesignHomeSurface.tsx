/**
 * Design Home (the rail page): every Work and design system the person can open, read from the host's Artifact
 * listing. A press opens the hosted Studio (`work/<id>`) or Soul preview (`system/<id>`) through `openSurface`; New
 * design creates an Untitled Work and opens it; Import DESIGN.md opens the Studio's import view, which can read a file.
 */
import { mergeAbortSignals } from '@happier-dev/plugin-sdk/async';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Action,
  Badge,
  Banner,
  Button,
  Card,
  Collection,
  CollectionToolbar,
  Column,
  Columns,
  ContentInset,
  Divider,
  EmptyState,
  Field,
  FlowSheet,
  HAPPIER_COLLECTION_LIST_METRICS,
  HappierBreadcrumb,
  Icon,
  Item,
  ListDetailLayout,
  LoadingState,
  Menu,
  ModalCardFooterActions,
  NavigationList,
  PageHeader,
  Row,
  ScrollArea,
  Select,
  Stack,
  Text,
  TextField,
  Tree,
  artifactOwnerGroupId,
  defineUiSurface,
  groupArtifactsByOwner,
  projectPluginActionRejectionV1,
  resolveArtifactOwnerGroupFilter,
  useHappierCollection,
  useHappierCollectionLayout,
  usePluginTranslation,
  usePluginTheme,
  useSurfaceContext,
  type CollectionAnatomy,
  type CollectionHeaderSlots,
  type CollectionProps,
  type CollectionRowActions,
  type HappierCollectionGrouping,
  type IconName,
  type MenuGroup,
  type MenuItem,
  type PluginActionExecution,
  type TreeItem,
  usePluginHostApi,
} from '@happier-dev/plugin-ui';
import { HappierChevron, HappierFilterChip, HappierText } from '@happier-dev/plugin-ui/components';
import { PluginUiSurfaceNoticeContext, useOptionalArtifactCoverPresenter } from '@happier-dev/plugin-ui/advanced';
import { usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import {
  DESIGN_SYSTEM_ARTIFACT_KIND_V1,
  DESIGN_WORK_ARTIFACT_KIND_V1,
} from '@happier-dev/plugin-sdk/resources';
import type { PluginUiHostApi, RenderSurface } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { listDesignArtifacts, readListedDesignSystem } from '../designArtifactReads.js';
import { duplicateDesignArtifact } from '../designArtifactWrites.js';
import { designProjectLabel, listDesignProjects } from '../designProjects.js';
import {
  DESIGN_STUDIO_IMPORT_PATH,
  designStudioSystemsPath,
  designStudioSystemPath,
  designStudioWorkPath,
  openDesignStudio,
  readDesignSocialDraft,
  readDesignStudioProject,
  type DesignStudioLaunch,
} from '../designStudioRoutes.js';
import { readWebsiteUrl } from '../systems/designSystemsModel.js';
import {
  designCatalogScopes,
  designCatalogSorts,
  linkedProject,
  compareDesignCatalogRows,
  designCount,
  designDateLabel,
  inDesignCatalogScope,
  matchesDesignCatalogSearch,
  readDesignCatalogPage,
  type DesignCatalogKind,
  type DesignCatalogRow,
  type DesignCatalogScope,
  type DesignCatalogSort,
} from './designCatalog.js';
import {
  designFolderTree,
  readDesignFolderList,
  type DesignFolder,
  type DesignFolderTree,
} from './designHomeFolders.js';
import {
  DesignSystemSpecimen,
  DesignWorkCoverView,
  designSystemLine,
  DesignCoverInView,
  useDesignCover,
  useDesignCovers,
  type DesignCover,
  type DesignCovers,
} from './DesignSpecimenCards.js';
import { createDesignFolder } from '../designArtifactFolder.js';
import { DesignCreateWorkSheet } from './DesignCreateWorkSheet.js';
import { DesignCreateFolderSheet } from './DesignCreateFolderSheet.js';
import { PhoneDesignHomeCover } from './PhoneDesignHomeCover.js';
import { useReadOnReturn } from './useReadOnReturn.js';
import {
  createAndOpenDesignWork,
  type CreatedDesignWork,
  designExecute,
  errorText,
  handOffDesignRedesign,
  type DesignCreateWorkOptions,
  type RedesignHandoff,
  type RedesignSource,
} from './designNativeActions.js';
import { say, setDesignTranslations } from '../designText.js';

type Catalog = Readonly<{
  rows: readonly DesignCatalogRow[];
  cursor?: string;
  pending: boolean;
  error?: string;
}>;
const EMPTY_CATALOG: Catalog = { rows: [], pending: true };
const KIND_ARTIFACT: Readonly<Record<DesignCatalogKind, string>> = {
  work: DESIGN_WORK_ARTIFACT_KIND_V1,
  system: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
};
const listFailure = (kind: DesignCatalogKind) =>
  kind === 'work' ? say('plugins.design.ui.designWorksCouldNotBeListed', 'Design works could not be listed.') : say('plugins.design.ui.designSystemsCouldNotBe', 'Design systems could not be listed.');
/** A listed design with its cover, once that is read. */
type HomeRow = DesignCatalogRow & Readonly<{ cover?: DesignCover }>;
const keyOf = (row: DesignCatalogRow) => `${row.kind}:${row.id}`;
const groupOfDesign = (row: DesignCatalogRow) => artifactOwnerGroupId(row.ownership);
/** The library lab's cover band: width ÷ height of a card's picture. */
const COVER_ASPECT = 1.25;
/** A list row's picture (lab home-home-list). */
const LIST_PICTURE = { widthPx: 40, heightPx: 40 } as const;
const LIST_PICTURE_STYLE = { width: LIST_PICTURE.widthPx, height: LIST_PICTURE.heightPx, borderRadius: 6, overflow: 'hidden' } as const;
/** The toolbar's sort, as the radio group that ends its folded ⋯. */

/** Whose card it is, on the picture's corner (lab Home). */
const TEAM_TAG_STYLE = { position: 'absolute', left: 8, top: 8 } as const;

/** The scopes as pills, each with what it holds; on a phone they run past the edge. */
function HomeScopes(props: Readonly<{
  scope: DesignCatalogScope;
  onScope(scope: DesignCatalogScope): void;
  /** Absent while the designs are read: a total is not guessed. */
  rows?: readonly DesignCatalogRow[];
}>) {
  const { colors, spacing } = usePluginTheme();
  return (
    <ScrollArea horizontal showsHorizontalScrollIndicator={false} accessibilityLabel={say('plugins.design.ui.showDesigns', 'Show designs')}>
      <Row gap="xsmall" testID="design.home.scopes">
        {designCatalogScopes().map(({ id, label }) => {
          const on = id === props.scope;
          const total = props.rows?.filter((row) => inDesignCatalogScope(row, id)).length;
          return (
            <HappierFilterChip key={id} gap={spacing.xsmall} accessibilityRole="radio" checked={on}
              accessibilityLabel={total === undefined ? label : `${label}, ${total}`} onPress={() => props.onScope(id)} testID={`design.home.scope.${id}`}
              style={{ flexShrink: 0, borderColor: on ? colors.text : colors.divider, backgroundColor: on ? colors.text : 'transparent' }}>
              <HappierText variant="body" emphasis="medium" style={{ color: on ? colors.surface : colors.text }}>{label}</HappierText>
              {total === undefined ? null : <HappierText variant="body" style={{ color: on ? colors.surface : colors.secondaryText }}>{total}</HappierText>}
            </HappierFilterChip>
          );
        })}
      </Row>
    </ScrollArea>
  );
}

/** A card's picture: the Work's frames or the system's specimen, or the quiet canvas while it is read. */
function HomeCover(props: Readonly<{ row: HomeRow; covers: DesignCovers }>) {
  const { row } = props;
  const { cover } = row;
  const testID = `design.home.cover.${row.id}`;
  if (cover?.kind === 'work')
    return <DesignWorkCoverView cover={cover.cover} aspect={COVER_ASPECT} size="cover" testID={testID} />;
  if (cover?.kind === 'system')
    return <DesignSystemSpecimen face={cover.face} layout="cover" testID={testID} />;
  return (
    <Stack style={{ flex: 1 }}>
      <DesignWorkCoverView cover={{ frameCount: 0, frames: [], modes: [] }} aspect={COVER_ASPECT} size="cover" testID={testID} />
      {cover ? null : <DesignCoverInView row={row} covers={props.covers} />}
    </Stack>
  );
}

/** Every Work, or every design system, the person can open: listed when Home opens or is returned to, and on Try again. */
function useCatalog(hostApi: PluginUiHostApi, kind: DesignCatalogKind) {
  const [catalog, setCatalog] = useState<Catalog>(EMPTY_CATALOG);
  const catalogRead = useRef<AbortController | null>(null);
  const personal = catalog.rows.find(row => row.personalLibrary);
  const load = useCallback(
    async (lifetime?: AbortSignal, returned = false, after?: string, personalId?: string) => {
      catalogRead.current?.abort();
      const request = new AbortController();
      catalogRead.current = request;
      const { signal, dispose } = mergeAbortSignals([request.signal, lifetime]);
      setCatalog((current) => ({
        ...current,
        // What the page already showed stays while the list is read again on return.
        pending: returned ? current.pending : true,
        error: undefined,
      }));
      try {
        const execute = designExecute(hostApi);
        const result = await listDesignArtifacts(
          execute,
          KIND_ARTIFACT[kind],
          { includeBinaryBodyPresence: true, includeFiling: true, ...(after ? { cursor: after } : {}) },
          { signal },
        );
        const { rows, cursor } = readDesignCatalogPage(kind, result, listFailure(kind));
        if (signal.aborted) return;
        // A known library can move beyond the first page even when Home refreshes.
        const library = personalId && cursor && !rows.some(row => row.personalLibrary)
          ? await readListedDesignSystem(execute, personalId, listFailure(kind), { signal })
          : undefined;
        if (signal.aborted) return;
        const refreshedRows = library?.personalLibrary ? [...rows, library] : rows;
        setCatalog((current) => ({
          rows: after
            ? [...current.rows.filter(row => !row.personalLibrary || !rows.some(next => next.id === row.id)), ...rows]
            : refreshedRows,
          pending: false,
          ...(cursor ? { cursor } : {}),
        }));
      } catch (error) {
        const message = await errorText(hostApi, error, listFailure(kind), signal);
        if (!signal.aborted)
          setCatalog((current) => ({
            ...current,
            pending: false,
            error: message,
          }));
      } finally {
        dispose();
      }
    },
    [hostApi, kind],
  );
  useEffect(() => {
    void load();
    return () => catalogRead.current?.abort();
  }, [load]);
  useReadOnReturn((signal) => void load(signal, true, undefined, personal?.id));
  const loadMore = catalog.cursor && !catalog.pending && !catalog.error
    ? () => void load(undefined, false, catalog.cursor)
    : undefined;
  return {
    catalog,
    personalLibrary: catalog.error ? undefined : personal,
    load: () => load(undefined, false, undefined, personal?.id),
    loadMore,
  };
}

/** Linked Works name their Project the way the host's Project list does; read once, only when a Work is linked. */
function useProjectLabels(
  hostApi: PluginUiHostApi,
  serverId: string | undefined,
  wanted: boolean,
) {
  const [labels, setLabels] = useState<ReadonlyMap<string, string>>();
  useEffect(() => {
    if (!wanted || !serverId || labels) return;
    const request = new AbortController();
    void listDesignProjects(
      designExecute(hostApi),
      serverId,
      request.signal,
    ).then(
      ({ projects }) => {
        if (!request.signal.aborted)
          setLabels(
            new Map(
              projects.map((project) => [
                project.projectKey,
                project.label,
              ]),
            ),
          );
      },
      () => {
        if (!request.signal.aborted) setLabels(new Map());
      },
    );
    return () => request.abort();
  }, [hostApi, labels, serverId, wanted]);
  return labels;
}

const foldersFailure = () => say('plugins.design.ui.yourFoldersCouldNotBe', 'Your folders could not be read.');
const NO_PLACEMENTS: ReadonlyMap<string, string | null> = new Map();
/** The folder rail beside the catalog; a phone shows the catalog alone and reaches folders through their cards. */
const FOLDER_SPLIT = { minListWidth: 220, minDetailWidth: 480, preferredListRatio: 0.2 } as const;

type FolderIndex = Readonly<{
  folders?: readonly DesignFolder[];
  revision?: number | 'absent';
  /** Every design asked about so far: its folder, or null when it is unfiled. */
  placements: ReadonlyMap<string, string | null>;
  error?: string;
}>;

/**
 * The person's folders and where each listed design is filed: one `artifact.folders.list` for the designs Home has
 * listed, once both listings have answered. On return, refresh the listed designs together. A listing can also
 * introduce unseen designs, which are read together. Moving between folders reads nothing.
 */
function useDesignFolders(
  hostApi: PluginUiHostApi,
  rows: readonly DesignCatalogRow[],
  settled: boolean,
) {
  const [index, setIndex] = useState<FolderIndex>({ placements: NO_PLACEMENTS });
  const asked = useRef(new Set<string>());
  const read = useCallback(
    async (ids: readonly string[], signal?: AbortSignal) => {
      for (const id of ids) asked.current.add(id);
      setIndex((current) => (current.error ? { ...current, error: undefined } : current));
      try {
        const answer = readDesignFolderList(
          await hostApi.executeAction('artifact.folders.list', { artifactIds: [...ids] }, signal ? { signal } : undefined),
        );
        if (signal?.aborted) return;
        setIndex((current) => {
          const placements = new Map(current.placements);
          // A design the answer leaves out is one this person can no longer file: it stays under All designs.
          for (const id of ids) placements.set(id, null);
          for (const [artifactId, folderId] of answer.placements) placements.set(artifactId, folderId);
          return { folders: answer.folders, revision: answer.revision, placements };
        });
      } catch (error) {
        if (signal?.aborted) return;
        // Asked again on Try again, or with the designs a listing read again brings.
        for (const id of ids) asked.current.delete(id);
        const message = await errorText(hostApi, error, foldersFailure(), signal);
        if (!signal?.aborted) setIndex((current) => ({ ...current, error: message }));
      }
    },
    [hostApi],
  );
  const unasked = useCallback(
    () => rows.map((row) => row.id).filter((id) => !asked.current.has(id)),
    [rows],
  );
  useEffect(() => {
    if (!settled) return;
    const ids = unasked();
    if (ids.length > 0) void read(ids);
  }, [read, settled, unasked]);
  useReadOnReturn((signal) => {
    if (rows.length > 0) void read(rows.map((row) => row.id), signal);
  });
  const create = async (name: string, parentId: string | null) => {
    if (index.revision === undefined) throw new Error(foldersFailure());
    await createDesignFolder(hostApi, { name, parentId }, index.revision, () => read([]));
    void read([]);
  };
  return {
    index,
    create: index.revision === undefined ? undefined : create,
    retry: () => {
      const ids = unasked();
      if (ids.length > 0 || index.folders === undefined || index.error) void read(ids);
    },
  };
}

/** The rail's closing note: a group's gap under the folders, on the text edge its rows and labels start from. */
const RAIL_NOTE_STYLE = {
  marginTop: HAPPIER_COLLECTION_LIST_METRICS.groupGap,
  paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
} as const;

/** A tree row brings its own padding but not its column's: with this its glyph and count stand on the rail's text edges. */
const RAIL_TREE_STYLE = {
  paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset - HAPPIER_COLLECTION_LIST_METRICS.rowInset,
} as const;

/** The rail (lab Home): All designs, then the person's folders as a tree with what each holds, then whose filing it is. */
function HomeFolderRail(props: Readonly<{
  /** Absent until the designs are listed. */
  total: number | undefined;
  index: FolderIndex;
  tree: DesignFolderTree;
  open: string | null;
  onOpen(folderId: string | null): void;
  onRetry(): void;
}>) {
  const { tree, index } = props;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const items = useMemo(() => {
    const flattened: TreeItem[] = [];
    const visit = (parentKey: string | null, depth: number) => {
      for (const folder of tree.childrenOf(parentKey)) {
        const branch = tree.childrenOf(folder.id).length > 0;
        const expanded = branch && !collapsed.has(folder.id);
        flattened.push({
          key: folder.id,
          parentKey,
          depth,
          kind: branch ? 'branch' : 'leaf',
          expanded,
          title: folder.name,
          mark: <Icon name="folder" />,
          meta: String(tree.count(folder.id)),
        });
        if (expanded) visit(folder.id, depth + 1);
      }
    };
    visit(null, 0);
    return flattened;
  }, [collapsed, tree]);
  const errorNotice = index.error ? (
    <Stack gap="small">
      <Text variant="meta" tone="secondary" value={index.error} />
      <Button title={say('plugins.design.ui.tryAgain2', 'Try again')} variant="secondary" size="small" onPress={props.onRetry} />
    </Stack>
  ) : null;
  return (
    <NavigationList testID="design.home.folders">
      <NavigationList.Group first>
        <NavigationList.Row
          title={say('plugins.design.ui.allDesigns', 'All designs')}
          icon="grid"
          {...(props.total === undefined ? {} : { detail: String(props.total) })}
          selected={props.open === null}
          onPress={() => props.onOpen(null)}
          accessibilityLabel={props.total === undefined ? say('plugins.design.ui.allDesigns', 'All designs')
            : say('plugins.design.ui.allDesigns2', 'All designs, {total}', { total: props.total })}
          testID="design.home.folders.all"
        />
      </NavigationList.Group>
      <NavigationList.Group
        title={say('plugins.design.ui.yourFolders', 'Your folders')}
        {...(index.folders !== undefined && items.length === 0 ? { empty: say('plugins.design.ui.noFoldersYet', 'No folders yet.') } : {})}
      >
        {index.folders === undefined && errorNotice ? (
          errorNotice
        ) : index.folders === undefined ? (
          <LoadingState layout="line" rows={3} rowShape="compact" />
        ) : (
          <>
            {errorNotice}
            {items.length === 0 ? null : (
              <Stack style={RAIL_TREE_STYLE}>
                <Tree
                  items={items}
                  selectedKey={props.open}
                  onActivate={(key) => props.onOpen(key)}
                  onExpandedChange={(key, expanded) =>
                    setCollapsed((current) => {
                      const next = new Set(current);
                      if (expanded) next.delete(key);
                      else next.add(key);
                      return next;
                    })
                  }
                  expandLabel={(item) => say('plugins.design.ui.expand', 'Expand {title}', { title: item.title })}
                  collapseLabel={(item) => say('plugins.design.ui.collapse', 'Collapse {title}', { title: item.title })}
                  accessibilityLabel={say('plugins.design.ui.yourFolders', 'Your folders')}
                  testID="design.home.folders.tree"
                />
              </Stack>
            )}
          </>
        )}
      </NavigationList.Group>
      {/* The lock leads the note's first line, not the middle of its wrapped lines. */}
      <Row gap="small" align="flex-start" style={RAIL_NOTE_STYLE}>
        <Icon name="locked" size="small" tone="secondary" />
        <Text
          variant="meta"
          tone="secondary"
          value={say('plugins.design.ui.onlyYouSeeHowYou', 'Only you see how you file. Sharing a design never shares your folders.')}
        />
      </Row>
    </NavigationList>
  );
}

/** The narrowest design card before the Works grid gives up a column. */
const HOME_CARD_MIN_WIDTH = 220;
/** Two covers share the phone catalog's row (lab home-home-390). */
const HOME_PHONE_CARD_MIN_WIDTH = 160;
function homeCatalogCardMinWidth(stacked: boolean): number {
  return stacked ? HOME_PHONE_CARD_MIN_WIDTH : HOME_CARD_MIN_WIDTH;
}

/** Home's enclosing folder split owns when the catalog fills the phone; Collection still owns its grid geometry. */
function HomeCatalog({ header, ...props }: Omit<CollectionProps<HomeRow>, 'minCardWidth' | 'header'> & Readonly<{
  /** `stacked`: the catalog has the page to itself, on a phone or in a narrow pane. */
  header(slots: CollectionHeaderSlots, stacked: boolean): ReactNode;
}>) {
  const layout = useHappierCollectionLayout();
  const stacked = layout?.mode === 'stacked';
  return <Collection
    {...props}
    header={(slots) => header(slots, stacked)}
    minCardWidth={homeCatalogCardMinWidth(stacked)}
    scroll={stacked ? 'page' : props.scroll}
  />;
}

/** New design starts a blank one; its caret opens every other way to start (lab Home). */
function NewDesignButton(props: Readonly<{
  busy: boolean;
  groups: readonly MenuGroup[];
  onSelect(starter: DesignHomeStarterId): void;
}>) {
  const { colors } = usePluginTheme();
  const [open, setOpen] = useState(false);
  const moreWays = say('plugins.design.ui.moreWaysToStart', 'More ways to start');
  return (
    <Row align="center" style={SPLIT_BUTTON_STYLE}>
      <Button title={props.busy ? say('plugins.design.ui.creating', 'Creating…') : say('plugins.design.ui.newDesign', 'New design')}
        variant="primary" icon={<Icon name="add" size="small" />} joinedEdge="end" disabled={props.busy}
        onPress={() => props.onSelect('blank')} testID="design.home.new" />
      <Menu open={open} onOpenChange={setOpen} placement="bottom" trigger={moreWays} triggerAccessibilityLabel={moreWays}
        triggerAppearance="primary" triggerJoinedEdge="start" disabled={props.busy}
        triggerContent={<HappierChevron direction="down" size={12} color={colors.onAccent} />}
        items={[]} groups={props.groups} onSelect={(id) => props.onSelect(id as DesignHomeStarterId)}
        testID="design.home.new.more" />
    </Row>
  );
}

/** A hairline of the page between the two presses. */
const SPLIT_BUTTON_STYLE = { gap: 1 } as const;
/** Alone on its line, the order stands at the start and the grid or list switch at the end. */
const ARRANGEMENT_LINE_STYLE = { justifyContent: 'space-between' } as const;

/** The folders inside the open place, before its designs (lab Home "Folders N"): one press opens a folder. */
function HomeFolderCards(props: Readonly<{
  folders: readonly DesignFolder[];
  tree: DesignFolderTree;
  canCollapse: boolean;
  expanded: boolean;
  onExpandedChange(expanded: boolean): void;
  onOpen(folderId: string): void;
}>) {
  const layout = useHappierCollectionLayout();
  const stacked = layout?.mode === 'stacked';
  const collapsible = stacked && props.canCollapse;
  if (props.folders.length === 0) return null;
  return (
    <Stack gap="small" testID="design.home.folders.cards">
      <ContentInset>
        <NavigationList.Group title={say('plugins.design.ui.folders', 'Folders')} presentation="section" count={props.folders.length}
          {...(collapsible ? { expanded: props.expanded, onExpandedChange: props.onExpandedChange } : {})} />
      </ContentInset>
      {!collapsible || props.expanded ? <Columns presentation="collectionCards" minColumnWidth={homeCatalogCardMinWidth(stacked)} testID="design.home.folders.grid">
        {props.folders.map((folder) => {
          const count = designCount(props.tree.count(folder.id), 'item');
          return (
            <Column key={folder.id} testID="design.home.folders.cell">
              <Card
                padding="small"
                onPress={() => props.onOpen(folder.id)}
                accessibilityLabel={say('plugins.design.ui.openFolder', 'Open folder {name}, {count}', { name: folder.name, count })}
                testID={`design.home.folder.${folder.id}`}
              >
                <Row gap="small">
                  <Icon name="folder" />
                  <Stack grow gap="none">
                    <Text emphasis="semiBold" value={folder.name} numberOfLines={1} />
                    <Text variant="meta" tone="secondary" value={count} />
                  </Stack>
                </Row>
              </Card>
            </Column>
          );
        })}
      </Columns> : null}
    </Stack>
  );
}

/** What the last thing the person started came to: a wait for approval, or the refusal in the host's own words. */
type Notice =
  | Readonly<{ kind: 'waiting'; text: string }>
  | Readonly<{ kind: 'failed'; execution: PluginActionExecution; retry?: () => void }>;

type DesignHomeStarterId = 'blank' | 'redesign' | 'figma' | 'designmd' | 'extract' | 'registry' | 'assets';
type DesignHomeStarterSpec = Readonly<{
  id: DesignHomeStarterId;
  title: string;
  subtitle: string;
  icon: IconName;
  testID: string;
}>;
type DesignHomeStarterGroupSpec = Readonly<{
  id: string;
  label: string;
  items: readonly DesignHomeStarterSpec[];
}>;

/**
 * One Design-owned 7-starter definition (design-studio-v2-1204 Round 7 & 8) driving BOTH the anchored New design
 * popover/sheet menu AND the empty-state Start from card, in the exact approved order and grouping.
 */
const designHomeStarterGroups = (): readonly DesignHomeStarterGroupSpec[] => [
  {
    id: 'create',
    label: say('plugins.design.ui.createADesign', 'Create a design'),
    items: [
      {
        id: 'blank',
        title: say('plugins.design.ui.blank', 'Blank'),
        subtitle: say('plugins.design.ui.oneResponsiveFrameReadyTo', 'One responsive frame, ready to sketch'),
        icon: 'grid',
        testID: 'design.home.start.blank',
      },
      {
        id: 'redesign',
        title: say('plugins.design.ui.redesignALivePage', 'Redesign a live page'),
        subtitle: say('plugins.design.ui.aUrlImageOrApp', 'A URL, image or app window, rebuilt as frames'),
        icon: 'globe',
        testID: 'design.home.start.redesign',
      },
      {
        id: 'figma',
        title: say('plugins.design.ui.importFromFigma', 'Import from Figma'),
        subtitle: say('plugins.design.ui.aFigmaJsonExportAsEditable', 'A Figma JSON export, as editable layers'),
        icon: 'asset',
        testID: 'design.home.start.figma',
      },
    ],
  },
  {
    id: 'systems',
    label: say('plugins.design.ui.designSystems', 'Design systems'),
    items: [
      {
        id: 'designmd',
        title: say('plugins.design.ui.importDesignMd', 'Import DESIGN.md'),
        subtitle: say('plugins.design.ui.fromAFileOrA', 'From a file, or a Project’s checkout'),
        icon: 'file',
        testID: 'design.home.start.import',
      },
      {
        id: 'extract',
        title: say('plugins.design.ui.extractADesignSystem', 'Extract a design system'),
        subtitle: say('plugins.design.ui.fromAnImageAppWebsite', 'From an image, app, website or repo'),
        icon: 'generate',
        testID: 'design.home.start.extract',
      },
      {
        id: 'registry',
        title: say('plugins.design.ui.browseDesignSystems', 'Browse design systems'),
        subtitle: say('plugins.design.ui.curatedSystemsToPreviewAnd', 'Curated systems to preview and import'),
        icon: 'book',
        testID: 'design.home.start.systems',
      },
    ],
  },
  {
    id: 'assets',
    label: say('plugins.design.ui.assets', 'Assets'),
    items: [
      {
        id: 'assets',
        title: say('plugins.design.ui.importAssets', 'Import assets'),
        subtitle: say('plugins.design.ui.imagesSvgZipIconifyJson', 'Images, SVG, ZIP, Iconify JSON and more'),
        icon: 'folder',
        testID: 'design.home.start.assets',
      },
    ],
  },
];

const EMPTY_STARTERS_CARD_STYLE = {
  width: '100%',
  maxWidth: 520,
  alignSelf: 'center',
} as const;

const STARTER_CARD_HEADING_STYLE = {
  paddingHorizontal: 10,
  paddingTop: 6,
  paddingBottom: 4,
} as const;

/** Empty-state Start from card (lab home-home-empty): one bordered card, 7 starters in 3 groups, bare glyphs, no chevrons. */
function HomeStarters({
  busy,
  onSelect,
}: Readonly<{
  busy: boolean;
  onSelect(starterId: DesignHomeStarterId): void;
}>) {
  return (
    <Stack style={EMPTY_STARTERS_CARD_STYLE} testID="design.home.starters">
      <Card padding="small">
        <Stack gap="none">
          <Stack style={STARTER_CARD_HEADING_STYLE}>
            <Text variant="meta" emphasis="semiBold" tone="secondary" value={say('plugins.design.ui.startFrom', 'Start from')} />
          </Stack>
          {designHomeStarterGroups().map((group, groupIndex) => (
            <Stack key={group.id} gap="none">
              {groupIndex > 0 ? <Divider /> : null}
              {group.items.map((starter) => (
                <Item
                  key={starter.id}
                  title={starter.title}
                  subtitle={starter.subtitle}
                  icon={<Icon name={starter.icon} size="small" tone="secondary" />}
                  showChevron={false}
                  onPress={busy ? undefined : () => onSelect(starter.id)}
                  testID={starter.testID}
                />
              ))}
            </Stack>
          ))}
        </Stack>
      </Card>
    </Stack>
  );
}


/** Typed starter flow sheet for Redesign a live page (design-studio-v2-1204 Round 8, s=redesign). */
function RedesignFlowSheet({
  open,
  onOpenChange,
  onRedesign,
  onOpenSession,
}: Readonly<{
  open: boolean;
  onOpenChange(open: boolean): void;
  onRedesign(source: RedesignSource): Promise<RedesignHandoff>;
  onOpenSession(session: NonNullable<RedesignHandoff['session']>): Promise<void>;
}>) {
  const hostApi = usePluginHostApi();
  const [kind, setKind] = useState<RedesignSource['kind']>('url');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [handoff, setHandoff] = useState<RedesignHandoff>();
  const outcome = handoff?.outcome;
  const session = handoff?.session;
  const url = readWebsiteUrl(draft);
  const send = () => {
    const source = kind === 'url' ? (url ? { kind, url } : null) : { kind };
    if (!source || sending) return;
    setSending(true);
    setHandoff(undefined);
    void onRedesign(source)
      .then((answer) => {
        // The new Session's composer holds the request now, so the sheet makes way for it.
        if (answer.newDraftOpened) {
          if (source.kind === 'url') setDraft('');
          onOpenChange(false);
        } else setHandoff(answer);
      }, async (error) =>
        setHandoff({ delivered: false, outcome: await errorText(hostApi, error, say('plugins.design.ui.theRequestCouldNotBe', 'The request could not be sent.')) }),
      )
      .finally(() => setSending(false));
  };
  return (
    <FlowSheet
      open={open}
      // A request on its way keeps its sheet, as the disabled Cancel says: its answer lands here.
      onOpenChange={(next) => { if (!sending) onOpenChange(next); }}
      title={say('plugins.design.ui.redesignALivePage', 'Redesign a live page')}
      subtitle={say('plugins.design.ui.aUrlAnImageOr', 'A URL, an image or an app window. Your configured Session rebuilds it as editable frames.')}
      testID="design.home.redesign.sheet"
      footer={
        <ModalCardFooterActions
          cancel={{ onPress: () => onOpenChange(false), disabled: sending }}
          note={outcome ?? say('plugins.design.ui.redesignSentToSession', 'Sent to your configured Session, which rebuilds the page as frames.')}
          noteTestID="design.home.redesign.outcome"
        >
          {/* Once a Session holds the request, the sheet's one next step is that Session (lab Redesign "Open session"). */}
          {session ? (
            <Button
              title={say('plugins.design.ui.openSession', 'Open Session')}
              variant="primary"
              onPress={() =>
                onOpenSession(session).then(
                  () => onOpenChange(false),
                  async (error) => {
                    const message = await errorText(hostApi, error, say('plugins.design.ui.theSessionCouldNotBe', 'The Session could not be opened.'));
                    setHandoff(current => current && current === handoff ? { ...current, outcome: message } : current);
                  },
                )
              }
              testID="design.home.redesign.open"
            />
          ) : (
            <Button
              title={sending ? say('plugins.design.ui.sending', 'Sending…') : say('plugins.design.settings.redesign', 'Redesign')}
              variant="primary"
              disabled={(kind === 'url' && !url) || sending}
              busy={sending}
              onPress={send}
              testID="design.home.redesign.send"
            />
          )}
        </ModalCardFooterActions>
      }
    >
      <Stack gap="medium">
        <Field label={say('plugins.design.ui.redesignFrom', 'From')}>
        <Select
          label={say('plugins.design.ui.redesignFrom', 'From')}
          presentation="segmented"
          fill
          options={[
            { value: 'url', label: 'URL' },
            { value: 'image', label: say('plugins.design.ui.image', 'Image') },
            { value: 'window', label: say('plugins.design.ui.app', 'App') },
          ]}
          value={kind}
          onChange={value => {
            if (value === 'url' || value === 'image' || value === 'window') {
              setKind(value);
              setHandoff(undefined);
            }
          }}
          disabled={sending}
        />
        </Field>
        {kind === 'url' ? <TextField
          label={say('plugins.design.ui.pageUrl', 'Page URL')}
          placeholder="example.com/pricing"
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          value={draft}
          onChange={(value) => {
            setDraft(value);
            setHandoff(undefined);
          }}
          disabled={sending}
          testID="design.home.redesign.url"
        /> : null}
      </Stack>
    </FlowSheet>
  );
}

export function DesignHomePage({
  hostApi,
  socialDraft,
  project,
}: Readonly<{
  hostApi: PluginUiHostApi;
  /** The post Social's Design visual opened Home from; every design opened from here carries it to the Studio. */
  socialDraft?: DesignStudioLaunch['socialDraft'];
  project?: DesignStudioLaunch['project'];
}>) {
  const serverId = useSurfaceContext().accountScope?.serverId;
  const works = useCatalog(hostApi, 'work');
  const systems = useCatalog(hostApi, 'system');
  const { personalLibrary } = systems;
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<DesignCatalogScope>('all');
  const [chosenOwner, setChosenOwner] = useState('all');
  const [sort, setSort] = useState<DesignCatalogSort>('recent');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [busy, setBusy] = useState(false);
  const [redesignOpen, setRedesignOpen] = useState(false);
  const [createWorkOpen, setCreateWorkOpen] = useState(false);
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const translate = usePluginTranslation();
  const rows = useMemo(
    () => [...works.catalog.rows, ...systems.catalog.rows],
    [works.catalog.rows, systems.catalog.rows],
  );
  const ownerGroups = useMemo(
    () => groupArtifactsByOwner(rows, (row) => row.ownership, {
      yours: translate('plugins.design.owner.yours', 'Yours'),
      shared: translate('plugins.design.owner.shared', 'Shared with you'),
      team: (name) => name
        ? translate('plugins.design.owner.fromTeam', 'From {name}', { name })
        : translate('plugins.design.owner.fromYourTeam', 'From your Team'),
    }),
    [rows, translate],
  );
  const ownerGrouping = useMemo<HappierCollectionGrouping<HomeRow> | undefined>(
    () => ownerGroups.length > 1 || ownerGroups[0]?.key.startsWith('team:')
      ? { axis: ownerGroups, groupOf: groupOfDesign }
      : undefined,
    [ownerGroups],
  );
  const ownerFilter = resolveArtifactOwnerGroupFilter(ownerGroups, chosenOwner);
  const ownerOptions = useMemo(
    () => ownerGroups.length > 1
      ? [{ value: 'all', label: translate('plugins.design.owner.all', 'All owners') },
        ...ownerGroups.map(({ key, title }) => ({ value: key, label: title }))]
      : [],
    [ownerGroups, translate],
  );
  const ownerLabel = translate('plugins.design.owner.label', 'Owner');
  const labels = useProjectLabels(
    hostApi,
    serverId,
    rows.some((row) => row.projectKey !== undefined),
  );
  const projectLabel = useCallback(
    (row: DesignCatalogRow) =>
      row.projectKey === undefined
        ? undefined
        : (labels?.get(row.projectKey) ?? linkedProject()),
    [labels],
  );
  const searched = useMemo(
    () =>
      rows.filter((row) =>
        matchesDesignCatalogSearch(row, query, projectLabel(row)),
      ),
    [projectLabel, query, rows],
  );
  const folders = useDesignFolders(
    hostApi,
    rows,
    !works.catalog.pending && !systems.catalog.pending,
  );
  const tree = useMemo(
    () =>
      designFolderTree(
        folders.index.folders ?? [],
        rows.map((row) => row.id),
        folders.index.placements,
      ),
    [folders.index.folders, folders.index.placements, rows],
  );
  const [chosenFolder, setChosenFolder] = useState<string | null>(null);
  /** The place whose folder cards the person folded away on a narrow page. */
  const [foldedPlace, setFoldedPlace] = useState<string | null | undefined>(undefined);
  // A folder deleted elsewhere closes back to All designs.
  const openFolder =
    chosenFolder !== null && tree.byId.has(chosenFolder) ? chosenFolder : null;
  // Inside a folder: the designs filed directly in it (its folders hold the rest). All designs lists every design.
  const inOpenFolder = useCallback(
    (row: DesignCatalogRow) =>
      openFolder === null || folders.index.placements.get(row.id) === openFolder,
    [folders.index.placements, openFolder],
  );
  // What each scope would show here, so its total never promises more than a press brings.
  const scopedRows = useMemo(
    () => searched.filter((row) => inOpenFolder(row) && (!ownerFilter || groupOfDesign(row) === ownerFilter.key)),
    [inOpenFolder, ownerFilter, searched],
  );
  const visibleRows = useMemo(() => scopedRows.filter((row) => inDesignCatalogScope(row, scope)), [scope, scopedRows]);
  const covers = useDesignCovers(hostApi, rows, true);
  const coverPresenter = useOptionalArtifactCoverPresenter();
  const usesNativeCovers = coverPresenter !== undefined;
  const { active: coverListActive } = usePluginSurfaceActivity();
  const useRowItem = useCallback(
    (row: HomeRow): HomeRow => {
      const cover = useDesignCover(covers, row);
      return useMemo(() => (cover ? { ...row, cover } : row), [cover, row]);
    },
    [covers],
  );

  const run = async (task: () => Promise<void>, retry?: () => void) => {
    if (busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      await task();
    } catch (error) {
      setNotice({
        kind: 'failed',
        execution: projectPluginActionRejectionV1(error, translate),
        ...(retry ? { retry } : {}),
      });
    } finally {
      setBusy(false);
    }
  };
  const studioLaunch = (extra?: Partial<DesignStudioLaunch>): DesignStudioLaunch | undefined => {
    const base: DesignStudioLaunch = {
      ...(socialDraft ? { socialDraft } : {}),
      ...(project ? { project } : {}),
      ...extra,
    };
    return Object.keys(base).length > 0 ? base : undefined;
  };
  const finishCreating = (task: () => Promise<CreatedDesignWork>): void =>
    void run(
      async () => {
        const created = await task();
        if (created.kind === 'approval')
          setNotice({
            kind: 'waiting',
            text: say('plugins.design.ui.approveTheRequestToFinishCreating', 'Approve the request to finish creating your design.'),
          });
        if (created.kind === 'openFailed')
          setNotice({
            kind: 'failed',
            execution: projectPluginActionRejectionV1(created.error, translate),
            retry: () => finishCreating(created.retryOpen),
          });
      },
      () => finishCreating(task),
    );
  const createWork = (options: DesignCreateWorkOptions) =>
    finishCreating(() => createAndOpenDesignWork(hostApi, studioLaunch(), options));
  const openImport = (starter?: DesignStudioLaunch['starter']) =>
    void run(
      () =>
        openDesignStudio(
          hostApi,
          DESIGN_STUDIO_IMPORT_PATH,
          studioLaunch(starter ? { starter } : undefined),
        ),
    );
  const openSystemFlow = (flow: 'create' | 'registry') =>
    void run(
      () =>
        openDesignStudio(
          hostApi,
          designStudioSystemsPath(flow),
          studioLaunch(),
        ),
    );
  const openDesign = (kind: DesignCatalogKind, artifactId: string) =>
    openDesignStudio(hostApi, kind === 'work' ? designStudioWorkPath(artifactId) : designStudioSystemPath(artifactId), studioLaunch());
  const openRow = (row: DesignCatalogRow) =>
    void run(() => openDesign(row.kind, row.id));
  const rowActions = (row: DesignCatalogRow): CollectionRowActions => ({
    secondaryActions: [
      { id: 'open', label: say('plugins.design.ui.openInStudio', 'Open in Studio'), disabled: busy },
      ...(serverId ? [{ id: 'duplicate', label: say('plugins.design.ui.copyTo', 'Copy to'), disabled: busy }] : []),
    ],
    secondaryActionAccessibilityLabel: say('plugins.design.ui.actions2', '{title} actions', { title: row.title }),
    onSecondaryAction(id) {
      if (id === 'open') openRow(row);
      if (id === 'duplicate' && serverId) {
        void run(async () => {
          const outcome = await duplicateDesignArtifact(designExecute(hostApi), {
            ref: { serverId, artifactId: row.id },
            title: say('plugins.design.ui.copy2', '{title} copy', { title: row.title }),
          }, { signal: new AbortController().signal, host: hostApi });
          if (outcome.kind === 'cancelled') return;
          if (outcome.kind === 'approval') {
            setNotice({ kind: 'waiting', text: say('plugins.design.ui.approveTheRequestToFinishDuplicating', 'Approve the request to finish duplicating this design.') });
            return;
          }
          await openDesign(row.kind, outcome.artifactId);
        });
      }
    },
  });
  const redesign = (source: RedesignSource) => handOffDesignRedesign(hostApi, source);
  const openSession = (session: NonNullable<RedesignHandoff['session']>) =>
    hostApi.openSideChat({ kind: 'existing', ...session });

  const selectStarter = (starterId: DesignHomeStarterId) => {
    switch (starterId) {
      case 'blank':
        setCreateWorkOpen(true);
        return;
      case 'redesign':
        setRedesignOpen(true);
        return;
      case 'figma':
        openImport('figma');
        return;
      case 'designmd':
        openImport();
        return;
      case 'extract':
        openSystemFlow('create');
        return;
      case 'registry':
        openSystemFlow('registry');
        return;
      case 'assets':
        openImport('assets');
        return;
    }
  };

  const starterMenuGroups = useMemo<readonly MenuGroup[]>(
    () =>
      designHomeStarterGroups().map((group) => ({
        id: group.id,
        accessibilityLabel: group.label,
        items: group.items.map((starter) => ({
          id: starter.id,
          label: starter.title,
          subtitle: starter.subtitle,
          icon: starter.icon,
          disabled: busy,
        })),
      })),
    [busy],
  );

  const model = useHappierCollection<HomeRow>({
    items: visibleRows,
    keyOf,
    groups: ownerGrouping,
    order: compareDesignCatalogRows(sort),
    openKey: null,
    onOpenChange: (key) => {
      const row =
        key === null
          ? undefined
          : visibleRows.find((candidate) => keyOf(candidate) === key);
      if (row) openRow(row);
    },
  });
  const anatomy = useMemo<CollectionAnatomy<HomeRow>>(() => {
    const description = (row: HomeRow) => {
      const { cover } = row;
      if (row.kind === 'system')
        return cover?.kind === 'system' ? designSystemLine(cover.face) : say('plugins.design.ui.designSystem', 'Design system');
      return [
        projectLabel(row) ?? (row.withoutProject ? say('plugins.design.ui.notLinkedToAProject', 'Not linked to a Project') : null),
        cover?.kind === 'work' ? designCount(cover.cover.frameCount, 'frame') : null,
      ].filter(Boolean).join(' · ');
    };
    return {
      // A grid card's face is its cover; a list row leads with the same picture, small.
      glyph: (row) =>
        view === 'grid' ? null : (
          <Stack align="center" justify="center" style={LIST_PICTURE_STYLE}>
            {row.cover?.kind === 'work'
              ? <DesignWorkCoverView cover={row.cover.cover} aspect={1} size="mini" testID={`design.home.picture.${row.id}`} />
              : <Icon name={row.kind === 'work' ? 'edit' : 'book'} />}
            {row.cover ? null : <DesignCoverInView row={row} covers={covers} />}
          </Stack>
        ),
      ...(view === 'list' ? { glyphPicture: LIST_PICTURE } : {}),
      title: (row) => row.title,
      description: (row) => description(row),
      preview: (row) => <>
        {usesNativeCovers && row.kind === 'work'
          ? <PhoneDesignHomeCover row={row} covers={covers} aspect={COVER_ASPECT} />
          : <HomeCover row={row} covers={covers} />}
        {row.team ? <Stack style={TEAM_TAG_STYLE}><Badge tone="neutral">{say('plugins.design.ui.team', 'Team')}</Badge></Stack> : null}
      </>,
      previewAspectRatio: COVER_ASPECT,
      age: (row) => designDateLabel(row.updatedAt) || null,
      card: {
        picture: true,
        description: (row) => <Text variant="meta" tone="secondary" numberOfLines={1} value={description(row)} />,
      },
      accessibilityLabel: (row) =>
        [
          row.title,
          description(row),
          row.team ? say('plugins.design.ui.sharedWithTeam', 'Shared with Team') : undefined,
        ]
          .filter(Boolean)
          .join(', '),
      testID: (row) => `design.home.${row.kind}.${row.id}`,
      columnTitles: { title: say('plugins.design.ui.name2', 'Name'), age: say('plugins.design.ui.edited2', 'Edited') },
    };
  }, [usesNativeCovers, covers, projectLabel, view]);

  const showMore = works.loadMore || systems.loadMore ? (
    <Item
      title={say('plugins.design.ui.showMore', 'Show more')}
      showChevron
      onPress={() => {
        works.loadMore?.();
        systems.loadMore?.();
      }}
      testID="design.home.more"
    />
  ) : undefined;
  const firstRun =
    !works.catalog.pending &&
    !systems.catalog.pending &&
    !works.catalog.error &&
    !systems.catalog.error &&
    rows.length === 0 &&
    !showMore;
  const noticeBanner =
    notice?.kind === 'failed' ? (
      <Action.Failure execution={notice.execution} onRetry={notice.retry} />
    ) : notice ? (
      <Banner tone="info" presentation="strip" title={notice.text} testID="design.home.notice" />
    ) : null;
  const failures = (['work', 'system'] as const).flatMap((kind) => {
    const { catalog, load } = kind === 'work' ? works : systems;
    return catalog.error
      ? [
          <Banner
            key={kind}
            tone="danger"
            presentation="strip"
            title={catalog.error}
            action={
              <Button
                title={say('plugins.design.ui.tryAgain2', 'Try again')}
                variant="secondary"
                size="small"
                onPress={() => void load()}
              />
            }
          />,
        ]
      : [];
  });

  const createWorkSheet = createWorkOpen ? (
    <DesignCreateWorkSheet
      hostApi={hostApi}
      folder={openFolder === null ? undefined : tree.byId.get(openFolder)}
      {...(socialDraft ? { initialPresetId: socialDraft.network === 'instagram'
        ? 'social-instagram-portrait' as const : 'social-landscape-post' as const } : {})}
      onClose={() => setCreateWorkOpen(false)}
      onCreate={(options) => {
        setCreateWorkOpen(false);
        createWork(options);
      }}
    />
  ) : null;
  if (firstRun) {
    return (
      <>
        <ScrollArea testID="design.home.firstRun">
          <ContentInset>
            <Stack gap="medium">
              <PageHeader title={say('plugin.design.name', 'Design')} />
              {noticeBanner}
              <EmptyState
                layout="page"
                icon="edit"
                title={say('plugins.design.ui.designRightNextToYour', 'Design right next to your code')}
                description={say('plugins.design.ui.sketchScreensWithYourAgents', 'Sketch screens with your agents, tune the tokens, and hand finished frames to a session that builds them.')}
              />
              <HomeStarters busy={busy} onSelect={selectStarter} />
            </Stack>
          </ContentInset>
        </ScrollArea>
        {createWorkSheet}
        <RedesignFlowSheet
          open={redesignOpen}
          onOpenChange={setRedesignOpen}
          onRedesign={redesign}
          onOpenSession={openSession}
        />
      </>
    );
  }

  // The open place's own folders come first, as cards; a search narrows them by name, a narrower scope hides them.
  const search = query.trim().toLowerCase();
  const folderCards =
    scope === 'all'
      ? tree
          .childrenOf(openFolder)
          .filter((folder) => !search || folder.name.toLowerCase().includes(search))
      : [];
  const folderPath =
    openFolder === null ? null : (
      <HappierBreadcrumb
        testID="design.home.folders.path"
        accessibilityLabel={say('plugins.design.ui.folder', 'Folder')}
        items={[
          { key: 'all', label: say('plugins.design.ui.allDesigns', 'All designs'), onPress: () => setChosenFolder(null) },
          ...tree.path(openFolder).map((folder) => ({
            key: folder.id,
            label: folder.name,
            ...(folder.id === openFolder
              ? {}
              : { onPress: () => setChosenFolder(folder.id) }),
          })),
        ]}
        separator={<Text variant="meta" tone="secondary" value="/" />}
        renderLabel={(item) => item.onPress
          ? <Text variant="meta" tone="secondary" value={item.label} numberOfLines={1} />
          : <Text variant="meta" emphasis="semiBold" value={item.label} numberOfLines={1} />}
      />
    );
  const scopeControl = <HomeScopes scope={scope} onScope={setScope}
    {...(works.catalog.pending || systems.catalog.pending ? {} : { rows: scopedRows })} />;
  const sortLabel = say('plugins.design.ui.sortDesigns', 'Sort designs');
  const arrangement = <>
    <Select label={sortLabel} presentation="chip" value={sort}
      options={designCatalogSorts().map(({ id, label }) => ({ value: id, label }))}
      onChange={(value) => setSort(value as DesignCatalogSort)} testID="design.home.sort" />
    <Select label={say('plugins.design.ui.viewOptions', 'View options')} presentation="segmented" compact value={view}
      options={[
        { value: 'grid', label: say('plugins.design.ui.grid', 'Grid'), icon: 'grid' },
        { value: 'list', label: say('plugins.design.ui.list', 'List'), icon: 'list' },
      ]}
      onChange={(value) => setView(value === 'list' ? 'list' : 'grid')} testID="design.home.view" />
  </>;
  const moreItems: readonly MenuItem[] = [
    ...(folders.create ? [{ id: 'new-folder', label: say('plugins.design.ui.newFolder', 'New folder'), icon: 'folder' as const }] : []),
    ...(personalLibrary ? [{ id: 'components', label: say('plugins.design.ui.components', 'Components'), icon: 'grid' as const }] : []),
  ];
  const emptyTitle =
    openFolder !== null && !search && scope === 'all'
      ? say('plugins.design.ui.noDesignsInThisFolder', 'No designs in this folder')
      : say('plugins.design.ui.noMatchingDesigns', 'No matching designs');
  const catalog = (
    <HomeCatalog
      title={say('plugin.design.name', 'Design')}
      testID="design.home"
      accessibilityLabel={say('plugins.design.ui.designWorksAndSystems', 'Design works and systems')}
      model={model}
      anatomy={anatomy}
      useRowItem={useRowItem}
      useRowActions={rowActions}
      presentation={view}
      detail="none"
      minListWidth={320}
      minDetailWidth={320}
      preferredListRatio={1}
      loading={
        rows.length === 0 && (works.catalog.pending || systems.catalog.pending)
      }
      search={{
        label: say('plugins.design.ui.searchDesigns', 'Search designs'),
        placeholder: say('plugins.design.ui.searchDesigns', 'Search designs'),
        value: query,
        onValueChange: setQuery,
        testID: 'design.home.search',
      }}
      footer={showMore}
      empty={<EmptyState layout="line" title={`${emptyTitle}.`} />}
      header={(slots, stacked) => (
        <>
          {stacked ? null : (
            <PageHeader
              title={say('plugin.design.name', 'Design')}
              description={say('plugins.design.ui.worksAndDesignSystemsFrom', 'Works and Design systems from every Project and Team you’re in.')}
              actions={<NewDesignButton busy={busy} groups={starterMenuGroups} onSelect={selectStarter} />}
            />
          )}
          {noticeBanner}
          {failures}
          <ContentInset>
            <CollectionToolbar
              // With the page to itself the title stands on the toolbar's line; beside the rail the page header has it.
              slots={stacked ? slots : { ...slots, title: null }}
              lens={scopeControl}
              {...(ownerOptions.length > 0 ? { refine: {
                label: translate('plugins.design.owner.filter', 'Filter by owner'),
                activeCount: ownerFilter ? 1 : 0,
                sheet: { render: ({ close }) => (
                  <Select label={ownerLabel} value={ownerFilter?.key ?? 'all'} options={ownerOptions}
                    onChange={(value) => {
                      if (typeof value !== 'string') return;
                      setChosenOwner(value);
                      close();
                    }}
                    testID="design.home.ownerFilter" />
                ) },
              } } : {})}
              more={{
                label: say('plugins.design.ui.more', 'More'),
                items: moreItems,
                onSelect: (id) => {
                  if (id === 'components') {
                    if (personalLibrary) openDesignStudio(hostApi, designStudioSystemPath(personalLibrary.id), studioLaunch({ systemTab: 'components' }));
                    return;
                  }
                  // Folders show under All only, so the new one is in view once it is made.
                  setScope('all');
                  setCreateFolderOpen(true);
                },
              }}
              {...(stacked ? { primary: {
                label: busy ? say('plugins.design.ui.creating', 'Creating…') : say('plugins.design.ui.newDesign', 'New design'),
                testID: 'design.home.new',
                menu: {
                  items: [],
                  groups: starterMenuGroups,
                  sheet: { title: say('plugins.design.ui.newDesign', 'New design') },
                  onSelect: (id) => selectStarter(id as DesignHomeStarterId),
                },
              } } : { accessory: <Row gap="small" align="center">{arrangement}</Row> })}
            />
          </ContentInset>
          {stacked ? <ContentInset><Row gap="small" align="center" style={ARRANGEMENT_LINE_STYLE}>{arrangement}</Row></ContentInset> : null}
          {folderPath ? <ContentInset>{folderPath}</ContentInset> : null}
          <HomeFolderCards folders={folderCards} tree={tree} onOpen={setChosenFolder}
            canCollapse={!search && visibleRows.length > 0}
            expanded={foldedPlace !== openFolder}
            onExpandedChange={(expanded) => setFoldedPlace(expanded ? undefined : openFolder)} />
          {!ownerGrouping && visibleRows.length > 0 ? (
            <ContentInset>
              <NavigationList.Group title={say('plugins.design.ui.designs', 'Designs')} presentation="section" count={visibleRows.length} />
            </ContentInset>
          ) : null}
        </>
      )}
    />
  );
  const home = (
    <>
      <ListDetailLayout
        {...FOLDER_SPLIT}
        testID="design.home.layout"
        list={
          <HomeFolderRail
            total={rows.length === 0 && (works.catalog.pending || systems.catalog.pending) ? undefined : rows.length}
            index={folders.index}
            tree={tree}
            open={openFolder}
            onOpen={setChosenFolder}
            onRetry={folders.retry}
          />
        }
        detail={catalog}
      />
      {createWorkSheet}
      {createFolderOpen && folders.create ? (
        <DesignCreateFolderSheet
          onClose={() => setCreateFolderOpen(false)}
          onCreate={async (name) => {
            await folders.create!(name, openFolder);
            setFoldedPlace(undefined);
          }}
        />
      ) : null}
      <RedesignFlowSheet
        open={redesignOpen}
        onOpenChange={setRedesignOpen}
        onRedesign={redesign}
          onOpenSession={openSession}
      />
    </>
  );
  return coverPresenter ? coverPresenter.renderList({ active: coverListActive && view === 'grid', children: home }) : home;
}

export const renderSurface: RenderSurface = defineUiSurface(function DesignHomeSurface({
  hostApi,
  launchInput,
  surface,
}) {
  // Before anything below reads its words.
  setDesignTranslations(surface);
  const socialDraft = readDesignSocialDraft(launchInput);
  const project = readDesignStudioProject(launchInput);
  // Designs and folders are saved on the Home, so a computer that is off is not why this page still loads or fails.
  return (
    <PluginUiSurfaceNoticeContext.Provider value={null}>
      <DesignHomePage
        hostApi={hostApi}
        {...(socialDraft ? { socialDraft } : {})}
        {...(project ? { project: { ...project, name: designProjectLabel(project.name) } } : {})}
      />
    </PluginUiSurfaceNoticeContext.Provider>
  );
});

export default renderSurface;
