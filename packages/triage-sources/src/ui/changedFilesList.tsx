import * as React from 'react';
import type {
  ScmFileViewedFile,
  ScmFileViewedSource,
} from '@happier-dev/plugin-sdk/scm';
import {
  Checkbox,
  DiffViewer,
  List,
  LoadingState,
  Row,
  ScrollArea,
  Stack,
  Text,
  formatHappierDiffStat,
  usePluginHostApi,
  usePluginTheme,
  usePluginTranslation,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';
import { useHostChangedFilesDisplay, type HostChangedFilesDisplay, type HostChangedFilesTreeRow } from '@happier-dev/plugin-ui/hostApi';

import type { TriageChangedFileV1 } from './changeSummary.js';
import { useTriageDetailPageScroll } from './detailPanel.js';

/**
 * A source's Viewed marks for its files (GitHub's per-head marks): `viewed` names each file's checkbox, `notSaved`
 * says a mark the source refused. A source without a Viewed concept passes none, and its rows offer no mark.
 */
export type TriageChangedFilesViewedV1 = Readonly<{
  source: ScmFileViewedSource;
  labels: Readonly<{
    viewed: string;
    notSaved: string;
  }>;
}>;

/** One band of files. A lone band is untitled unless its header carries a summary. */
export type TriageChangedFilesSectionV1<TRow extends TriageChangedFileV1> =
  Readonly<{
    key: string;
    title: string;
    trailing?: React.ReactNode;
    data: readonly TRow[];
  }>;

const NO_SUBSCRIPTION = () => () => {};
const NO_FILE = () => null;
const NO_COUNT = () => null;

/** Path-scoped subscription to the host's one Viewed owner, without another map. Null when the source has none. */
function useFileViewed(
  source: ScmFileViewedSource | null,
  path: string,
): ScmFileViewedFile | null {
  const subscribe = React.useCallback(
    (notify: () => void) =>
      source === null ? NO_SUBSCRIPTION() : source.subscribeFile(path, notify),
    [source, path],
  );
  const snapshot = React.useCallback(
    () => (source === null ? NO_FILE() : source.getFile(path)),
    [source, path],
  );
  return React.useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The Viewed owner's progress fact: how many files are viewed and whether its read covered every file counted. */
export type TriageViewedProgressV1 = ReturnType<NonNullable<ScmFileViewedSource['getProgress']>>;

/**
 * The reader's progress through the files, once the source's Viewed owner has answered: the one fact a Files panel
 * adds above its rows (the tab already counts the files). Whether "of {total}" holds is the owner's coverage decision
 * (`getProgress`); a source that cannot attest its coverage states a bare count.
 */
export function useTriageViewedProgress(
  source: ScmFileViewedSource | null,
  total: number | null,
): TriageViewedProgressV1 | null {
  const subscribe = React.useCallback(
    (notify: () => void) => {
      if (source === null) return NO_SUBSCRIPTION();
      const offStatus = source.subscribeStatus(notify);
      const offChanges = source.subscribeChanges(() => notify());
      return () => {
        offStatus();
        offChanges();
      };
    },
    [source],
  );
  // A primitive snapshot: the owner builds a new progress object per read, and the store compares by identity.
  const snapshot = React.useCallback((): string | null => {
    if (source === null || source.getSnapshot().status !== 'ready') return NO_COUNT();
    const progress = source.getProgress?.(total);
    return progress === undefined
      ? `${source.getViewedPaths().size}:unknown`
      : `${progress.viewed}:${progress.coverage}`;
  }, [source, total]);
  const key = React.useSyncExternalStore(subscribe, snapshot, snapshot);
  return React.useMemo(() => {
    if (key === null) return null;
    const [viewed, coverage] = key.split(':');
    return { viewed: Number(viewed), total, coverage: coverage as TriageViewedProgressV1['coverage'] };
  }, [key, total]);
}

/**
 * The progress line above the files ("2 of 6 viewed"). `null` while the Viewed owner has not answered: the line keeps
 * its height empty, so the rows do not move when the count lands.
 */
export function TriageChangedFilesProgress({
  value,
}: Readonly<{ value: string | null }>): React.ReactElement {
  return <Text variant="micro" tone="secondary" value={value ?? ' '} />;
}

/**
 * What stands above the files (the progress line, a read's notice) keeps one small step of air above the rows, so
 * where the files' own scroller clips a row is a visible edge under the line, never a row cut against its words.
 * The host's list | tree switch stands at its end, as over the host's own change lists.
 */
function FilesHeader({ children }: Readonly<{ children: React.ReactNode }>): React.ReactElement {
  const { spacing } = usePluginTheme();
  const layoutSwitch = useHostChangedFilesDisplay()?.layoutSwitch;
  if (layoutSwitch === undefined) return <Stack style={{ paddingBottom: spacing.small }}>{children}</Stack>;
  return (
    <Row gap="small" align="center" style={{ paddingBottom: spacing.small }}>
      <Stack style={FILES_HEADER_FACTS_STYLE}>{children}</Stack>
      {layoutSwitch}
    </Row>
  );
}

const FILES_HEADER_FACTS_STYLE = Object.freeze({ flex: 1, minWidth: 0 });

/**
 * The Files panel while its first page is read: the quiet line that will stand above the files (Viewed progress, the
 * comparison being read), then compact rows of the files' own shape, so the files replace placeholders of their size.
 * It is the settled panel's own List with no rows yet, so the line stands on the same text edge as the settled header
 * and nothing moves sideways when the files arrive.
 */
export function TriageChangedFilesLoading({
  title,
  titleKey,
  progress,
}: Readonly<{
  title: string;
  titleKey: string;
  /**
   * The quiet line above the files: `true` keeps its place while its words are not known yet (Viewed progress), a
   * string draws the words already known (the comparison being read), `false` when the files stand alone.
   */
  progress: boolean | string;
}>): React.ReactElement {
  const display = useHostChangedFilesDisplay();
  const rows = (
    <LoadingState
      title={title}
      titleKey={titleKey}
      rows={6}
      rowShape="compact"
    />
  );
  if (!progress && display === null) return rows;
  return (
    <List<never>
      accessibilityLabel={title}
      accessibilityLabelKey={titleKey}
      density="flush"
      items={NO_FILES}
      keyForItem={readNoFileKey}
      renderItem={renderNoFile}
      header={<FilesHeader>{progress === false ? null
        : <TriageChangedFilesProgress value={progress === true ? null : progress} />}</FilesHeader>}
      empty={rows}
    />
  );
}

const NO_FILES: readonly never[] = Object.freeze([]);
const readNoFileKey = (): string => '';
const renderNoFile = (): null => null;

type FileRowProps<TRow extends TriageChangedFileV1> = Readonly<{
  row: TRow;
  expanded: boolean;
  active: boolean;
  onFocusPath: (path: string | null) => void;
  viewed: TriageChangedFilesViewedV1 | null;
  renderBody: (row: TRow) => React.ReactNode;
  /** The file's place among its folders; absent in the flat list, whose rows say the whole path. */
  place?: Readonly<{ name: string; lead: React.ReactNode }>;
}>;

/**
 * One changed file: its path, what changed, its Viewed checkbox at the row's end (one press, beside the row's own
 * press, so marking a file never opens it), and Copy and Open in the row's menu. A file the source has a diff for
 * opens in place; one with no diff has nothing to open, so it is a plain row.
 */
function FileRow<TRow extends TriageChangedFileV1>({
  row,
  expanded,
  active,
  onFocusPath,
  viewed,
  renderBody,
  place,
}: FileRowProps<TRow>): React.ReactElement {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const { locale } = useSurfaceContext();
  const file = useFileViewed(viewed?.source ?? null, row.path);
  const counts =
    row.lines === undefined
      ? null
      : formatHappierDiffStat(row.lines.additions, row.lines.deletions, {
          locale,
        });
  const detail = counts === null ? undefined
    : [counts.added, counts.removed].filter((value) => value !== null).join(' ');
  const isViewed = file?.state === 'viewed';
  // The checkbox says Viewed; the note says only a refused mark, in one word whatever the source's code was.
  const refused = viewed !== null && file?.errorCode != null ? viewed.labels.notSaved : undefined;
  const note = [row.note, refused].filter(Boolean).join(' · ') || undefined;
  // Offered once the source has answered for this file; until then its box keeps its place, so no row shifts when
  // the answer lands. A pending write holds the box until it settles.
  const viewedBox = viewed === null ? undefined : (
    <Checkbox
      checked={file === null || file.state === null ? null : isViewed}
      onChange={(next) => { void viewed.source.setViewed(row.path, next); }}
      accessibilityLabel={`${viewed.labels.viewed}: ${row.path}`}
      pending={file?.pending === true}
      size="compact"
      testID={`triage-file-viewed:${row.path}`}
    />
  );
  const webUrl = row.webUrl;
  return (
    <List.Item
      title={place?.name ?? row.path}
      titleEllipsizeMode="middle"
      {...(place === undefined ? {} : { icon: place.lead, accessibilityLabel: [row.path, note, detail].filter(Boolean).join(', ') })}
      density="compact"
      {...(isViewed ? { tone: 'secondary' as const } : {})}
      {...(note === undefined ? {} : { subtitle: note })}
      {...(detail === undefined ? {} : { detail })}
      {...(viewedBox === undefined ? {} : { accessory: viewedBox, accessoryOutsidePressable: true })}
      secondaryActions={[
        { id: 'copy', label: text('happier.plugin-ui.action.copy', 'Copy') },
        ...(webUrl === undefined
          ? []
          : [
              {
                id: 'open',
                label: text('happier.plugin-ui.action.open', 'Open'),
              },
            ]),
      ]}
      onSecondaryAction={(id) => {
        if (id === 'copy') void host.writeClipboard(row.path);
        else if (id === 'open' && webUrl !== undefined)
          void host.openExternalLink(webUrl);
      }}
      {...(row.diffAvailable === true
        ? {
            // Leaving the panel detaches the diff body while the detail keeps the disclosed path for the revisit.
            expanded: expanded && active,
            onPress: () => onFocusPath(expanded ? null : row.path),
            // Always present on a file with a diff, so a collapsed row is announced as expandable and keeps its element
            // (and focus) when it opens. The disclosure mounts this body only while open (and through its closing
            // motion); that mount is what reads the diff, and its unmount cancels the read.
            expandedContent: (
              <React.Fragment key={row.path}>{renderBody(row)}</React.Fragment>
            ),
          }
        : {})}
    />
  );
}

/** A folder's files changed so far, whether or not it is open; `lines` only while every file states its own. */
type FolderTotals = { files: number; lines: { additions: number; deletions: number } | null };

function totalFolders(rows: readonly TriageChangedFileV1[]): ReadonlyMap<string, FolderTotals> {
  const totals = new Map<string, FolderTotals>();
  for (const { path, lines } of rows) {
    for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
      const folder = path.slice(0, end);
      let total = totals.get(folder);
      if (total === undefined) totals.set(folder, (total = { files: 0, lines: { additions: 0, deletions: 0 } }));
      total.files += 1;
      if (lines === undefined) total.lines = null;
      else if (total.lines !== null) {
        total.lines.additions += lines.additions;
        total.lines.deletions += lines.deletions;
      }
    }
  }
  return totals;
}

/** A folder of changed files: a press opens or closes it in place, and its totals stay when it is closed. */
function FolderRow({ folder, lead, totals, onToggle }: Readonly<{
  folder: HostChangedFilesTreeRow;
  lead: React.ReactNode;
  totals: FolderTotals | undefined;
  onToggle: (path: string) => void;
}>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const counts = totals?.lines ? formatHappierDiffStat(totals.lines.additions, totals.lines.deletions, { locale }) : null;
  const detail = counts !== null ? [counts.added, counts.removed].filter((value) => value !== null).join(' ')
    : totals === undefined ? undefined : new Intl.NumberFormat(locale).format(totals.files);
  return (
    <List.Item
      title={folder.name}
      titleEllipsizeMode="middle"
      density="compact"
      icon={lead}
      accessibilityLabel={[folder.path, detail].filter(Boolean).join(', ')}
      accessibilityExpanded={folder.expanded}
      {...(detail ? { detail } : {})}
      onPress={() => onToggle(folder.path)}
      testID={`triage-file-folder:${folder.path}`}
    />
  );
}

/** One drawn row: the source's own file row in either layout, or a folder of the tree. */
type FolderEntry = Readonly<{ folder: HostChangedFilesTreeRow }>;
type FilesEntry<TRow extends TriageChangedFileV1> = TRow | FolderEntry;

const changedFileRowKey = (path: string): string => `file:${path}`;
const isFolder = (entry: TriageChangedFileV1 | FolderEntry): entry is FolderEntry => 'folder' in entry;

const NO_CLOSED_FOLDERS: ReadonlySet<string> = new Set();

/**
 * The files as the host's change lists draw folders, or null while this person reads them as a list. One tree over
 * every band: the folders are the grouping. Every folder starts open; a file asked for opens the folders it is in.
 */
function useFilesTree<TRow extends TriageChangedFileV1>(
  display: HostChangedFilesDisplay | null,
  sections: readonly TriageChangedFilesSectionV1<TRow>[],
  focusPath: string | null,
) {
  const [closed, setClosed] = React.useState(NO_CLOSED_FOLDERS);
  const [askedPath, setAskedPath] = React.useState(focusPath);
  if (askedPath !== focusPath) {
    setAskedPath(focusPath);
    if (focusPath !== null && [...closed].some((folder) => focusPath.startsWith(`${folder}/`)))
      setClosed(new Set([...closed].filter((folder) => !focusPath.startsWith(`${folder}/`))));
  }
  const toggle = React.useCallback((folder: string) => setClosed((current) => {
    const next = new Set(current);
    if (!next.delete(folder)) next.add(folder);
    return next;
  }), []);
  const planTree = display?.layout === 'tree' ? display.planTree : null;
  const files = React.useMemo(() => {
    if (planTree === null) return null;
    const rows = sections.flatMap((section) => section.data);
    return { planned: rows.map((row) => ({ fullPath: row.path })), byPath: new Map(rows.map((row) => [row.path, row] as const)), totals: totalFolders(rows) };
  }, [planTree, sections]);
  const plan = React.useMemo(() => planTree === null || files === null ? null : planTree(files.planned, closed), [planTree, files, closed]);
  const entries = React.useMemo(() => plan === null ? null : plan.flatMap((node): readonly FilesEntry<TRow>[] => {
    if (node.kind === 'folder') return [{ folder: node }];
    const row = files?.byPath.get(node.path);
    return row === undefined ? [] : [row];
  }), [plan, files]);
  const places = React.useMemo(() => new Map((plan ?? []).filter((node) => node.kind === 'file').map((node) => [node.path, node] as const)), [plan]);
  return { entries, places, totals: files?.totals, toggle };
}

/**
 * A change request's changed files, the one Files frame every forge source draws: flush compact rows with the path,
 * the source's note, +/− in the right column, the Viewed checkbox when the source has marks, and a ⋯ menu; a file
 * with a diff opens it in place, one at a time. A person who reads change lists as folders gets these as folders too.
 * The source supplies its facts (bands, notes, counts, Viewed marks) and the body that reads one file's diff.
 */
export function TriageChangedFilesList<TRow extends TriageChangedFileV1>(
  props: Readonly<{
    accessibilityLabel: string;
    accessibilityLabelKey: string;
    sections: readonly TriageChangedFilesSectionV1<TRow>[];
    /** The one open file: the reader's pick or an agent's open intent. */
    focusPath: string | null;
    onFocusPath: (path: string | null) => void;
    /** False while the panel is hidden: no row holds open. */
    active: boolean;
    viewed: TriageChangedFilesViewedV1 | null;
    /** The disclosed body of a file with a diff; mounted only while that row is open. */
    renderBody: (row: TRow) => React.ReactNode;
    header: React.ReactNode;
    /** Trailing content that scrolls with the rows (the paging control), never a fixed band under the scroller. */
    endContent?: React.ReactNode;
  }>,
): React.ReactElement {
  const pageScroll = useTriageDetailPageScroll();
  const { typography, spacing } = usePluginTheme();
  const display = useHostChangedFilesDisplay();
  const { entries, places, totals, toggle } = useFilesTree(display, props.sections, props.focusPath);
  // Keep one sectioned shape as later pages add bands, so the existing rows keep their state.
  const sections = React.useMemo(
    () => entries !== null ? [{ key: 'folders', title: '', data: entries }] :
      props.sections.map((section) => ({
        key: section.key,
        title: props.sections.length < 2 && section.trailing === undefined ? '' : section.title,
        trailing: section.trailing,
        data: section.data as readonly FilesEntry<TRow>[],
      })),
    [entries, props.sections],
  );
  const revealRequest = React.useMemo(
    () => (props.focusPath === null ? undefined : { key: changedFileRowKey(props.focusPath) }),
    [props.focusPath],
  );
  // Single-line file rows stack flush, as an index does; the open row lifts out of them on its own margin.
  // The progress line and the files scroll as one at every width (N2): the List windows its rows in the scroller that
  // holds it, which is the phone's page or, in a pane, this panel's own scroll area, so no row is clipped under the line.
  const list = (
    <List
      accessibilityLabel={props.accessibilityLabel}
      accessibilityLabelKey={props.accessibilityLabelKey}
      density="flush"
      sections={sections}
      keyForItem={(entry) => isFolder(entry) ? `folder:${entry.folder.path}` : changedFileRowKey(entry.path)}
      header={<FilesHeader>{props.header}</FilesHeader>}
      endContent={props.endContent}
      // Seed the page window with a single padded line before the List measures its rows.
      pageLayout={{ estimatedRowHeight: typography.reading.lineHeight + 2 * spacing.small }}
      {...(revealRequest === undefined ? {} : { revealRequest })}
      renderItem={(row) => {
        if (isFolder(row)) return (
          <FolderRow folder={row.folder} lead={display?.renderTreeRowLead(row.folder)} totals={totals?.get(row.folder.path)} onToggle={toggle} />
        );
        const node = places.get(row.path);
        return (
          <FileRow
            row={row}
            {...(node === undefined ? {} : { place: { name: node.name, lead: display?.renderTreeRowLead(node) } })}
            expanded={props.focusPath === row.path}
            active={props.active}
            onFocusPath={props.onFocusPath}
            viewed={props.viewed}
            renderBody={props.renderBody}
          />
        );
      }}
    />
  );
  return pageScroll ? list : <ScrollArea style={FILES_SCROLL_STYLE}>{list}</ScrollArea>;
}

const FILES_SCROLL_STYLE = Object.freeze({ flex: 1, minWidth: 0, minHeight: 0 });

/** One file's part of a change's raw diff, and whether the diff stopped inside it. */
export type TriageChangedFileDiffPartV1 = Readonly<{ diff: string; shortened: boolean }>;

/** A change's one raw diff, as its open files read it: each file's part by path, and whether the source shortened it. */
export type TriageRawDiffFilesV1 = Readonly<{
  truncated: boolean;
  files: ReadonlyMap<string, TriageChangedFileDiffPartV1>;
}>;

/**
 * A change's raw diff indexed by file, for sources that read the whole diff once (GitLab, Bitbucket). The source cuts
 * the diff into its files' blocks with the canonical splitter and names each block's paths; a block is found under
 * every path it names (old and new), the first block winning, and when the source shortened the diff, the last block
 * is the one it stopped inside.
 */
export function indexTriageRawDiffFilesV1(
  blocks: readonly Readonly<{ diff: string; paths: readonly string[] }>[],
  truncated: boolean,
): TriageRawDiffFilesV1 {
  const files = new Map<string, TriageChangedFileDiffPartV1>();
  blocks.forEach((block, index) => {
    const part = { diff: block.diff, shortened: truncated && index === blocks.length - 1 };
    for (const path of block.paths) if (!files.has(path)) files.set(path, part);
  });
  return { truncated, files };
}

/**
 * An open file's body from a raw diff the source has read: that file's part, a line when the diff stopped inside or
 * before it, and a line when the diff has no part for it. The source words both lines (they name the provider).
 */
export function TriageChangedFileDiff({
  path,
  previousPath,
  diff,
  labels,
}: Readonly<{
  path: string;
  /** The file's path before a rename, which the diff may name instead. */
  previousPath?: string;
  diff: TriageRawDiffFilesV1;
  labels: Readonly<{ shortened: string; none: string }>;
}>): React.ReactElement {
  const part =
    diff.files.get(path) ??
    (previousPath === undefined ? undefined : diff.files.get(previousPath));
  const shortened = part === undefined ? diff.truncated : part.shortened;
  return (
    <Stack gap="small">
      {shortened ? <Text value={labels.shortened} /> : null}
      {part !== undefined ? (
        <DiffViewer unifiedDiff={part.diff} filePath={path} label={path} />
      ) : shortened ? null : (
        <Text value={labels.none} />
      )}
    </Stack>
  );
}
