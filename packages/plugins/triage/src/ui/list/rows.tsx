import type { TriageListSortFieldV1 } from '@happier-dev/triage-protocol/v1';
import * as React from 'react';
import { useLivePluginResourceProjection, type PluginUiResourceProjection } from '@happier-dev/plugin-ui/hostApi';
import {
  BrandMark,
  Button,
  DragSource,
  DropTarget,
  HAPPIER_WORK_STATUS_SEMANTIC_TONE,
  Icon,
  resolveHappierIconSize,
  Row,
  Stack,
  Status,
  TaskStatusGlyph,
  Text,
  usePluginHostApi,
  usePluginTranslation,
  useSurfaceContext,
  type CollectionAnatomy,
  type CollectionRowActions,
  type IconName,
  type ListItemProps,
  type PluginTranslate,
  type TextTone,
} from '@happier-dev/plugin-ui';
import { useTriageAssigneeDirectory } from '@happier-dev/triage-sources/ui';
import { formatTriageCompactAgeV1, formatTriageTimestampV1, presentTriageStatusWordV1, resolveTriageRowFactStatusToneV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageListDisplayRowV1 } from '../marks/pinnedRows.js';
import type { TriageSourceDescriptorV1, TriageSourceKindGlyphV1, TriageSourceWorkflowSubjectV1 } from '@happier-dev/triage-protocol/v1';
import { projectTriageSourceDescriptorsV1, projectTriageSourceWorkflowSubjectV1, type TriageSourceDescriptorReaderV1 } from '../detail/sourceSurface.js';
import {
  readTriageEntryRowAnnouncementV1,
  readTriageEntryRowContextV1,
  readTriageEntryGlyphV1,
  type TriageEntryDisplayTextV1,
} from '../window/entryDisplay.js';
import { readTriageIssueWorkLabelV1, readTriageRowHoldsSeveralTasksV1, readTriageTaskBlockerNameV1, type TriageListGroupIdV1, type TriageListItemV1, type TriageListRowSignalV1, type TriageListTaskFactsV1 } from './sections.js';
import { TriageTaskRowStatusControl, TriageTaskStatusDropEditor, useTriageTaskStatusLabel } from '../detail/taskFields.js';
import { TriageTaskStopped } from '../detail/TaskStopped.js';
import { useTriageTaskPause } from '../detail/useTaskPause.js';
import { taskLeadNoticeTitle, useTriageTaskLeadNotice } from '../detail/useTaskLeadNotice.js';
import { TASK_ALLOW_ACTION, TASK_DELETE_ACTION, TASK_PAUSE_ACTION, taskLifecycleLabel, taskPauseSubtitle, useTriageTaskDeletion } from '../detail/useTaskLifecycle.js';
import { taskWriteMessage } from '../taskWriteMessage.js';
import { isInternalTaskReferenceV1 } from '../../internalTasks/identity.js';
import { createTriageTaskColumnsV1, createTriageTaskListFactV1 } from './taskColumns.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
export { readTriageTaskDueV1, readTriageTaskProgressV1 } from './taskColumns.js';

const NO_SHARED_GROUP_REASONS: ReadonlyMap<TriageListGroupIdV1, string> = new Map();
const NO_TASK_REREAD = async () => undefined;
import type { TriageAgentStatusV1 } from '../detail/agentState.js';
import { readTriageTaskStatusFieldsDropCode, TRIAGE_ENTRY_DRAG_SOURCE_ID_V1, TRIAGE_ENTRY_SESSION_DROP_TARGET_ID_V1, TRIAGE_PERSONAL_TASK_ORDER_TARGET_ID_V1 } from './entryDragDropProtocol.js';
import { isPersonalTaskReferenceV1 } from '../../internalTasks/identity.js';
import { indexTriagePersonalTaskOrderV1 } from '../../internalTasks/listProjection.js';
import { TriageSourceMark } from './sourceMark.js';
import { TriageListPreviewBadge } from './previewBadges.js';
import type { PersonalTaskOrder } from './usePersonalTaskOrder.js';

/**
 * One PRs & Issues row.
 *
 * The row is the shared Collection's (`@happier-dev/plugin-ui` `Collection`, presenting through the one `List`
 * engine): activation, selection semantics, keyboard behavior, focus registration, target size, the table and list
 * geometries and the peek are all owned there (`core/SURFACE.md` §1.2, COLLECTION.md §3). The only things this
 * file decides are which already-projected words go in which anatomy slot, and which single Pin/Unpin affordance
 * the row carries.
 *
 * There is exactly one such affordance per row, and it is never two states of two controls. Every row offers it
 * through the public secondary-action owner, which keeps the overflow outside the row press target and owns the
 * menu's focus and keyboard behavior. That includes a pinned row this mount never materialized: its row menu
 * lets the reader remove the pin without opening it (an inline Unpin beside the
 * shared row menu read as a stray word in the Age column and squeezed the place on a phone).
 */

export type TriageRowPinHandlersV1 = Readonly<{
  /** The row whose Pin/Unpin write has not settled yet, by list key. */
  busyKey: string | null;
  /** Narrow per-row subscription so pinning 1 row re-renders only that row instead of all N rows. */
  subscribeBusyKey?: (listener: () => void) => () => void;
  getBusyKey?: () => string | null;
  /**
   * Why Pin/Unpin cannot be offered right now, in words. Non-null disables the
   * affordance and is said out loud rather than shown as an inert control.
   */
  unavailableReason: string | null;
  onSetPinned: (row: TriageListDisplayRowV1) => void;
}>;

const NOOP_BUSY_UNSUBSCRIBE = () => undefined;
const NOOP_BUSY_SUBSCRIBE = () => NOOP_BUSY_UNSUBSCRIBE;

function useTriageRowBusy(handlers: TriageRowPinHandlersV1, rowKey: string): boolean {
  const subscribe = handlers.subscribeBusyKey ?? NOOP_BUSY_SUBSCRIBE;
  const readBusy = React.useCallback(
    () => (handlers.getBusyKey ? handlers.getBusyKey() : handlers.busyKey) === rowKey,
    [handlers, rowKey],
  );
  return React.useSyncExternalStore(subscribe, readBusy, readBusy);
}

const PIN_ACTION_ID = 'set-pinned';
const TAKE_ACTION_ID = 'take-task';

type TriagePinActionTextV1 = (
  key: string,
  fallback?: string,
  values?: Readonly<Record<string, string | number>>,
) => string;

/** One label owner for the row overflow and the selected-entry header. */
export function readTriagePinActionLabelV1(
  row: Pick<TriageListDisplayRowV1, 'pinned' | 'title'>,
  text: TriagePinActionTextV1,
): string {
  return row.pinned
    ? text('plugins.triage.surface.row.unpin', 'Unpin {title}', { title: row.title })
    : text('plugins.triage.surface.row.pin', 'Pin {title}', { title: row.title });
}

/**
 * The row's secondary actions. Select is not among them: the shared `List` owns the row menu's Select/Deselect
 * (the only way a finger builds a bulk set) for every Collection, so a second Triage copy would list it twice.
 * The menu already names its row ("More actions for {title}"), so each item is a short verb.
 */
export function triageListRowSecondaryActionsV1(input: Readonly<{
  pinLabel: string;
  pinDisabled: boolean;
  take?: Readonly<{ label: string; disabled: boolean }>;
}>): readonly Readonly<{ id: string; label: string; disabled?: boolean }>[] {
  return [
    ...(input.take === undefined ? [] : [{ id: TAKE_ACTION_ID, ...input.take }]),
    { id: PIN_ACTION_ID, label: input.pinLabel, disabled: input.pinDisabled },
  ];
}

/**
 * How many lines a row's own text may occupy.
 *
 * These are not display taste and not a picked ceiling on content: they are what
 * keeps rows comparable enough for the shared virtualizer's measured-average
 * reveal to land on the row it was asked for. The title gets the second line
 * because an entry title routinely carries a scope prefix and still has to be
 * told apart from its neighbours at a glance; the two supporting lines are one
 * each, because they are already single-line V1 protocol strings and a second
 * line could only ever come from wrapping.
 */
const TRIAGE_ROW_TITLE_LINES_V1 = 2;
const TRIAGE_ROW_SUPPORTING_LINES_V1 = 1;

/** Stable automation identity derived from the canonical collision-safe row key. */
export function triageListRowTestId(rowKey: string): string {
  return `triage-entry-row:${encodeURIComponent(rowKey)}`;
}

/**
 * The slots of one shared row: which already-projected word goes where, and
 * which of them the reader hears.
 *
 * The row's accessible NAME is the entry and only the entry. Without that the
 * shared `Item` composes a name from its text descendants, so an option was
 * announced — and addressed — as "Replace the duplicated
 * normalizerexample/repository", with no separator between the title and the
 * scope. Pinning the name to the title fixed that and then silenced everything
 * else the row shows, which is why the rest is a DESCRIPTION rather than a
 * longer name: `core/SURFACE.md` §7.1 requires the attention reason and the
 * freshness state to be announced, and a name that grows a sentence is a name
 * no assistive technology can be pointed at.
 *
 * The description is composed by the one shared announcement owner
 * (`ui/window/entryDisplay.ts#readTriageEntryRowAnnouncementV1`) rather than
 * here, because it says more than the row draws and every surface showing these
 * rows must say the same things: the entry's kind and lifecycle, which a
 * sighted reader takes from the section it is filed under and its state chip,
 * and whether what is on screen is still current, which they take from the
 * page's own freshness line. A reader moving row by row reaches none of those,
 * and §7.1 requires each of them per row.
 *
 * The title is never repeated: an entry that announced itself twice is the
 * failure the pinned name exists to prevent.
 */
/**
 * The row's leading mark: its lifecycle as a glyph, in the one tone that says
 * whether it needs the reader. Decorative for assistive technology — the
 * lifecycle is said in words in the context line and the description — so
 * glyph and colour are never the only carriers of state.
 */
export function readTriageRowMarkV1(
  row: Pick<TriageListDisplayRowV1, 'lifecyclePresentation' | 'detailKind' | 'tone' | 'detailDanger'>,
  workflowSubject: TriageSourceWorkflowSubjectV1 | null = null,
  kindGlyph: TriageSourceKindGlyphV1 | null = null,
): Readonly<{ name: IconName; tone: TextTone }> {
  const name = readTriageEntryGlyphV1(row.lifecyclePresentation, workflowSubject, kindGlyph);
  // The words beside it carry the request, so its glyph stays ink. A failure's mark signals danger.
  const tone: TextTone = row.detailKind === 'presence' && row.tone !== 'neutral'
    ? row.tone
    : row.detailDanger === true ? 'danger' : 'secondary';
  return { name, tone };
}

/** The table row's reason text (one per row, scoped by the list's row key). */
export const TRIAGE_ROW_REASON_TEST_ID_V1 = 'triage-row-reason';

/**
 * The colour of the trailing detail. A required-attention reason is the row's
 * one loud fact and a presence problem keeps its caution; a suggestion, a
 * summary or a neutral note stays quiet. The title itself is never toned, so a
 * stale or dropped row still reads as a row (`DESIGN-SPEC` §5.5).
 */
export function readTriageRowDetailToneV1(
  row: Pick<TriageListDisplayRowV1, 'detail' | 'detailKind' | 'tone'>,
): TextTone | undefined {
  if (row.detail === null) return undefined;
  // Needs-you speaks the shared work status vocabulary's attention tone; blue stays for focus and links.
  if (row.detailKind === 'attention') return HAPPIER_WORK_STATUS_SEMANTIC_TONE.attention;
  if (row.detailKind === 'presence' && row.tone !== 'neutral') return row.tone;
  return undefined;
}

export function triageListRowItemProps(
  row: TriageListDisplayRowV1,
  busy: boolean,
  /**
   * The clock and locale the row's freshness is stated in. They are arguments
   * rather than reads of their own so that the announcement is a pure function
   * of the row and the moment it is rendered — and so this stays testable
   * without a mounted surface.
   */
  announcement: Readonly<{
    nowMs: number;
    locale: string;
    text?: TriageEntryDisplayTextV1;
    descriptor?: TriageSourceDescriptorV1 | null;
    source?: TriageListDisplayRowV1['entryRef']['source'];
    /** The words of the row's own Signal and Agent cells, so the description says what those cells show. */
    cells?: Readonly<{ signalLabel?: string; agentLabel?: string }>;
  }>,
): Pick<
  ListItemProps,
  | 'testID'
  | 'title'
  | 'subtitle'
  | 'detail'
  | 'titleNumberOfLines'
  | 'subtitleNumberOfLines'
  | 'detailNumberOfLines'
  | 'detailTone'
  | 'busy'
  | 'accessibilityLabel'
  | 'accessibilityHint'
> {
  const context = readTriageEntryRowContextV1(row, announcement.descriptor, announcement.source);
  // The provider's own last-activity age, when it reports one: quiet, at the
  // end of the context line, and said in the same place it is shown.
  const activityLabel = row.activityAtMs === null
    ? undefined
    : formatTriageTimestampV1(announcement.locale, row.activityAtMs, 'relative', announcement.nowMs);
  const detailTone = readTriageRowDetailToneV1(row);
  return {
    testID: triageListRowTestId(row.key),
    title: row.title,
    subtitle: activityLabel === undefined ? context.label : `${context.label} · ${activityLabel}`,
    ...(row.detail === null ? {} : { detail: row.detail }),
    ...(detailTone === undefined ? {} : { detailTone }),
    // The virtualizer this row is mounted in has no fixed height and reveals an
    // unmounted row by `averageItemLength * index`. A provider title is a
    // bounded 4 KiB string, not a bounded LINE COUNT: one entry titled with a
    // paragraph makes every scroll estimate on the page describe a row that
    // does not exist. Two lines keeps a long title readable — it is the visible
    // truncation `ellipsizeMode` already renders, not a dropped fact, and the
    // whole title still reaches assistive technology as the row's accessible
    // NAME below and its detail region shows it in full.
    titleNumberOfLines: TRIAGE_ROW_TITLE_LINES_V1,
    subtitleNumberOfLines: TRIAGE_ROW_SUPPORTING_LINES_V1,
    detailNumberOfLines: TRIAGE_ROW_SUPPORTING_LINES_V1,
    busy,
    accessibilityLabel: row.title,
    accessibilityHint: readTriageEntryRowAnnouncementV1({
      ...row,
      contextDescription: context.description,
      ...(activityLabel === undefined ? {} : { activityLabel }),
      ...announcement.cells,
    }, announcement),
  };
}


/**
 * What every row of the mounted list shares: the Pin/Unpin handlers and the one activation path. The Collection
 * renders rows itself, so a row reads these from here rather than through a closure per row.
 */
export type TriageListRowEnvironmentV1 = Readonly<{
  handlers: TriageRowPinHandlersV1;
  /** Opens the entry exactly as a row press does (the peek's Open). */
  onOpen: (key: string) => void;
  openWorkTask?: (entryRef: TriageListItemV1['row']['entryRef']) => void;
  onTaskApplied?: () => void | Promise<void>;
  onTaskDeleted?: (key: string) => void | Promise<void>;
  beforeTaskDelete?: (title: string) => Promise<boolean>;
  /** Under Ready: starts a Session for the row's Task and takes the Task for it. */
  take?: Readonly<{ disabled: boolean; canTake: (item: TriageListItemV1) => boolean; onTake: (key: string) => void }>;
}>;

export const TriageListRowEnvironmentContext = React.createContext<TriageListRowEnvironmentV1 | null>(null);

function useTriageListRowEnvironment(): TriageListRowEnvironmentV1 {
  const environment = React.useContext(TriageListRowEnvironmentContext);
  if (environment === null) throw new Error('A PRs & Issues row rendered outside its list.');
  return environment;
}

export function triageIssueWorkMenuV1(
  item: TriageListItemV1,
  text: PluginTranslate,
  open: (entryRef: TriageListItemV1['row']['entryRef']) => void,
) {
  const choices = item.issueWork?.tasks.flatMap(task => {
    const key = triageEntryRowKey(task.entryRef);
    // The row's own Task needs no second way in, unless it is one of several to choose from.
    if (key === item.key && !readTriageRowHoldsSeveralTasksV1(item)) return [];
    const status = task.status === null ? null : presentTriageStatusWordV1(task.status, text);
    const subtitle = [task.jobTitle, status].filter(Boolean).join(' · ');
    return [{ action: { id: `open-work:${key}`, label: task.title, ...(subtitle === '' ? {} : { subtitle }) }, entryRef: task.entryRef }];
  }) ?? [];
  return {
    actions: choices.map(choice => choice.action),
    select: (id: string) => {
      const choice = choices.find(choice => choice.action.id === id);
      if (choice !== undefined) open(choice.entryRef);
    },
  };
}

/**
 * The row's own controls beside its press target, which is the one Pin/Unpin affordance per row, offered through
 * the public secondary-action owner for every row (a pin this mount never materialized included).
 *
 * It is the Collection's row-actions hook: called inside each row, so the shared selection owner's per-row
 * facts commit this row and the row that lost the anchor, not every mounted cell.
 */
export function useTriageListRowActions(item: TriageListItemV1): CollectionRowActions {
  const { row } = item;
  const { handlers, openWorkTask, take, onTaskApplied, onTaskDeleted, beforeTaskDelete } = useTriageListRowEnvironment();
  const host = usePluginHostApi();
  const viewerAccountId = useSurfaceContext().accountScope?.accountId;
  const readiness = item.task?.readiness;
  const paused = readiness?.ready === false && readiness.reason === 'on_hold';
  const holder = paused ? readiness.taskId : row.entryRef.entryId;
  const severalTasks = readTriageRowHoldsSeveralTasksV1(item);
  const owner = !severalTasks && row.materialized && isPersonalTaskReferenceV1(row.entryRef, viewerAccountId);
  const writable = onTaskApplied !== undefined && readiness !== undefined && isInternalTaskReferenceV1(row.entryRef)
    && (owner || (item.task?.transitions?.length ?? 0) > 0);
  const terminal = row.lifecyclePresentation === 'resolved' || row.lifecyclePresentation === 'closed'
    || (readiness?.ready === false && readiness.reason === 'task_terminal');
  const pauseAction = severalTasks || !writable ? null
    : paused ? owner || holder === row.entryRef.entryId ? TASK_ALLOW_ACTION : null : terminal ? null : TASK_PAUSE_ACTION;
  // `{title}` interpolation is why these cannot go through `secondaryActions[].labelKey`: those resolve without
  // a values argument, so a placeholder would reach the reader verbatim.
  const text = usePluginTranslation();
  const leadNotice = useTriageTaskLeadNotice(row.key);
  const taskPause = useTriageTaskPause({
    entryRef: row.entryRef, taskId: holder, onApplied: result => {
      void leadNotice.onApplied(result).then(failed => failed === null ? undefined
        : host.notify([taskLeadNoticeTitle(text), failed.reason].filter(Boolean).join(' '), { severity: 'warning' })).catch(() => undefined);
      return onTaskApplied?.();
    },
  });
  const taskDeletion = useTriageTaskDeletion(row.entryRef, row.title, () => onTaskDeleted?.(row.key), beforeTaskDelete);
  const onTake = !severalTasks && take?.canTake(item) === true ? take.onTake : undefined;
  const takeDisabled = take?.disabled === true;
  const workMenu = React.useMemo(() => openWorkTask === undefined ? null : triageIssueWorkMenuV1(item, text, openWorkTask),
    [item, openWorkTask, text]);
  const busy = useTriageRowBusy(handlers, row.key);
  const disabled = handlers.unavailableReason !== null;
  const onSecondaryAction = React.useCallback((actionId: string) => {
    workMenu?.select(actionId);
    if (actionId === PIN_ACTION_ID) handlers.onSetPinned(row);
    if (actionId === TAKE_ACTION_ID) onTake?.(row.key);
    if (actionId === pauseAction || (actionId === TASK_DELETE_ACTION && owner && onTaskDeleted !== undefined)) {
      const pending = actionId === TASK_DELETE_ACTION ? taskDeletion.remove()
        : taskPause.apply({ hold: actionId === TASK_ALLOW_ACTION ? null : {} });
      void pending.then(failure => {
        if (failure !== null) return host.notify(taskWriteMessage(text, failure), { severity: 'warning' });
      }).catch(() => undefined);
    }
  }, [handlers, host, onTake, onTaskDeleted, owner, pauseAction, row, taskDeletion, taskPause, text, workMenu]);
  return React.useMemo(() => ({
    busy,
    ...(onTake === undefined ? {} : { accessory: (
      <Button
        title={text('plugins.triage.tasks.ready.take', 'Take')}
        accessibilityLabel={text('plugins.triage.tasks.ready.takeNamed', 'Take {title}', { title: row.title })}
        variant="secondary"
        size="small"
        disabled={takeDisabled}
        onPress={() => { onTake(row.key); }}
      />
    ) }),
    secondaryActions: [...triageListRowSecondaryActionsV1({
      ...(onTake === undefined ? {} : { take: { label: text('plugins.triage.tasks.ready.take', 'Take'), disabled: takeDisabled } }),
      pinLabel: row.pinned
        ? text('plugins.triage.surface.row.unpinShort', 'Unpin')
        : text('plugins.triage.surface.row.pinShort', 'Pin'),
      pinDisabled: disabled,
    }), ...(pauseAction === null ? [] : [{ id: pauseAction, label: taskLifecycleLabel(text, pauseAction), disabled: taskPause.busy,
      ...(pauseAction === TASK_PAUSE_ACTION ? { subtitle: taskPauseSubtitle(text) } : {}) }]),
      ...(!owner || onTaskDeleted === undefined ? [] : [{ id: TASK_DELETE_ACTION,
        label: taskLifecycleLabel(text, TASK_DELETE_ACTION), disabled: taskDeletion.busy }]), ...(workMenu?.actions ?? [])],
    // Kept as an explicit override: plugin-ui's default resolves against the MOUNTED plugin's catalog, which
    // Triage does not declare, so dropping this would degrade to English rather than inherit a translation.
    secondaryActionAccessibilityLabel: text('plugins.triage.surface.row.moreActions', 'More actions for {title}', { title: row.title }),
    onSecondaryAction,
  }), [busy, disabled, onSecondaryAction, onTake, onTaskDeleted, owner, pauseAction, row.key, row.pinned, row.title, takeDisabled, taskDeletion.busy, taskPause.busy, text, workMenu]);
}

/** The peek: the source's own summary, what the row already knows, and what a reader does next. */
function TriageListPeek(props: Readonly<{ item: TriageListItemV1; descriptor: TriageSourceDescriptorV1 | null }>): React.ReactElement {
  const { row, summary } = props.item;
  const { handlers, onOpen } = useTriageListRowEnvironment();
  const busy = useTriageRowBusy(handlers, row.key);
  const text = usePluginTranslation();
  const hostApi = usePluginHostApi();
  const webUrl = props.item.locator?.webUrl ?? null;
  const context = readTriageEntryRowContextV1(row, props.descriptor, row.entryRef.source);
  return (
    <Stack gap="small">
      <Text variant="micro" tone="secondary" value={context.label} numberOfLines={1} />
      {summary === null ? null : <Text variant="meta" tone="secondary" value={summary} numberOfLines={3} />}
      <Row gap="small" wrap>
        {row.sourceInstanceId === null && !row.pinned ? null : (
          <Button
            title={text('plugins.triage.surface.peek.open', 'Open')}
            variant="primary"
            size="small"
            onPress={() => { onOpen(row.key); }}
          />
        )}
        <Button
          title={row.pinned
            ? text('plugins.triage.surface.row.unpinShort', 'Unpin')
            : text('plugins.triage.surface.peek.pin', 'Pin')}
          accessibilityLabel={readTriagePinActionLabelV1(row, text)}
          variant="secondary"
          size="small"
          busy={busy}
          disabled={handlers.unavailableReason !== null}
          onPress={() => { handlers.onSetPinned(row); }}
        />
        {webUrl === null ? null : (
          <Button
            // The same destination and words as the detail header's Open at the source.
            title={text('plugins.triage.surface.detail.openAtSource', 'Open at the source')}
            // A peer of Pin in the peek's one row of chips (lab `merged-list`): Open leads, the rest are equal.
            variant="secondary"
            size="small"
            onPress={() => { void hostApi.openExternalLink(webUrl); }}
          />
        )}
      </Row>
    </Stack>
  );
}

/** A cell's mark: the tone it is drawn in, whether it draws a dot at all, and whether the dot moves. */
export type TriageCellMarkV1 = Readonly<{ tone: TextTone; marked: boolean; live: boolean }>;

const QUIET_CELL_MARK_V1: TriageCellMarkV1 = Object.freeze({ tone: 'secondary', marked: false, live: false });

/**
 * A source's status fact as a cell mark, in the shared status vocabulary: a healthy fact ("Checks
 * passed") says nothing, news is an ink dot, a caution the attention tone and a failure danger.
 */
export function readTriageSignalCellMarkV1(tone: TriageListRowSignalV1['tone']): TriageCellMarkV1 {
  // The tone is the contract's one status-fact projection; the cell only decides whether it marks.
  if (tone === 'success' || tone === 'neutral') return QUIET_CELL_MARK_V1;
  return { tone: resolveTriageRowFactStatusToneV1(tone), marked: true, live: false };
}

/** The row glyph's corner badge for its linked agent: what it shows, and the ring tone that says its state. */
export type TriageAgentBadgeV1 = Readonly<{ mark: 'live' | 'attention' | 'error' | 'check'; tone?: TextTone }>;

/**
 * The linked agent as the list row glyph's badge (the table says the same in its Agent column): a hand while
 * it waits on the reader, a live dot while it works, the failure or the finish in their tones. An offline or
 * archived Session is history, not a state, so it draws no badge.
 */
export function readTriageAgentBadgeV1(agent: Pick<TriageAgentStatusV1, 'kind' | 'tone' | 'live'>): TriageAgentBadgeV1 | null {
  switch (agent.kind) {
    case 'permission':
    case 'action':
    case 'input':
      return { mark: 'attention', tone: HAPPIER_WORK_STATUS_SEMANTIC_TONE.attention };
    case 'working':
      return { mark: 'live' };
    case 'failed':
      return { mark: 'error', tone: 'danger' };
    case 'ready':
      return { mark: 'check', tone: 'success' };
    case 'offline':
    case 'archived':
      return null;
  }
}

/** The linked agent as a cell mark: working is the one moving mark, in the ink; needs-you and trouble keep their tone. */
export function readTriageAgentCellMarkV1(agent: Pick<TriageAgentStatusV1, 'tone' | 'live'>): TriageCellMarkV1 {
  if (agent.tone !== 'neutral') return { tone: HAPPIER_WORK_STATUS_SEMANTIC_TONE[agent.tone], marked: true, live: agent.live };
  return agent.live ? { tone: 'secondary', marked: true, live: true } : QUIET_CELL_MARK_V1;
}

const TRIAGE_CELL_STATE_STYLE_V1 = Object.freeze({ minWidth: 0, maxWidth: '100%' as const });
const TRIAGE_CELL_STATE_WORD_STYLE_V1 = Object.freeze({ flexShrink: 1, minWidth: 0 });
/** The designation never gives up width ("#2481" stays whole beside a wide reason chip). */
const TRIAGE_CELL_KEEP_STYLE_V1 = Object.freeze({ flexShrink: 0 });
/**
 * The author takes only the width the place and designation leave (no basis of its own), so it is truncated
 * first and gone before the place gives up a letter (lab `merged-list-phone`: "payments-api #2481 · Ma…").
 * A shrink weight alone cannot promise that order: shrinking is shared in proportion to each part's width.
 */
const TRIAGE_CELL_TRAIL_STYLE_V1 = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 });

/**
 * Where an entry lives, in words: its scope when the designation is said beside the title, else the source's own
 * address (which carries the designation itself).
 */
export function readTriageRowPlaceV1(
  row: Pick<TriageListDisplayRowV1, 'designation' | 'identifierLabel' | 'scopeLabel' | 'scopeDisplayName'>,
): string {
  return row.scopeDisplayName ?? (row.designation === null ? row.identifierLabel ?? row.scopeLabel : row.scopeLabel);
}

/** The list byline's parts: the place, which truncates, and the designation after it ("#2481"), which does not. */
export function readTriageRowBylinePartsV1(
  row: Pick<TriageListDisplayRowV1, 'designation' | 'identifierLabel' | 'scopeLabel' | 'scopeDisplayName'>,
): Readonly<{ place: string; designation: string | null }> {
  return { place: readTriageRowPlaceV1(row), designation: row.designation };
}

/** The list byline's place with the designation after it ("payments-api #2481"), else the place alone. */
export function readTriageRowBylinePlaceV1(
  row: Pick<TriageListDisplayRowV1, 'designation' | 'identifierLabel' | 'scopeLabel' | 'scopeDisplayName'>,
): string {
  const { place, designation } = readTriageRowBylinePartsV1(row);
  return designation === null ? place : `${place} ${designation}`;
}

/**
 * Where an entry lives, led by its source's own mark so GitHub, GitLab and Sentry rows tell apart at a glance.
 * `keep` (the designation) is said after the place and is the last thing a narrow row gives up; `trail` (who
 * opened it) goes after it and gives way before it.
 */
const TriageRowWhere = React.memo(function TriageRowWhere(props: Readonly<{ source: Readonly<{ pluginId: string; localId: string }>; label: string; environmentId?: string | null; keep?: string | null; trail?: string | null; pinned?: boolean }>): React.ReactElement {
  return (
    <Row gap="xsmall" align="center" style={TRIAGE_CELL_STATE_STYLE_V1}>
      {props.pinned ? <Icon name="pin" size="small" tone="secondary" testID="triage-row-pin-mark" /> : null}
      <TriageSourceMark source={props.source} />
      <Stack style={TRIAGE_CELL_STATE_WORD_STYLE_V1}>
        {props.environmentId == null ? <Text variant="meta" tone="secondary" value={props.label} numberOfLines={1} />
          : <TriageEnvironmentPlace environmentId={props.environmentId} label={props.label} />}
      </Stack>
      {props.keep == null ? null : (
        <Stack style={TRIAGE_CELL_KEEP_STYLE_V1}>
          <Text variant="meta" tone="secondary" value={props.keep} numberOfLines={1} />
        </Stack>
      )}
      {props.trail == null ? null : (
        <Stack style={TRIAGE_CELL_TRAIL_STYLE_V1}>
          <Text variant="meta" tone="secondary" value={`· ${props.trail}`} numberOfLines={1} />
        </Stack>
      )}
    </Row>
  );
});

const ENVIRONMENT_NAMES_UTF8_DECODER = new TextDecoder();
const environmentNames: PluginUiResourceProjection<ReadonlyMap<string, string>> = {
  decode(content) {
    const { items } = JSON.parse(ENVIRONMENT_NAMES_UTF8_DECODER.decode(content.bytes)) as Readonly<{
      items: readonly Readonly<{ title?: string | null; environment: Readonly<{ id: string }> }>[] }>;
    return new Map(items.flatMap(item => item.title ? [[item.environment.id, item.title]] : []));
  },
};

/**
 * The deployment Environment an entry happened in, before its own place ("Production · checkout-api"). The Home holds
 * the name, so the row reads the same shared Environment read as the rest of the app; until it answers, or where the
 * reader can't see that Environment, the place stands alone.
 */
const TriageEnvironmentPlace = React.memo(function TriageEnvironmentPlace({ environmentId, label }: Readonly<{ environmentId: string; label: string }>) {
  const serverId = useSurfaceContext().accountScope?.serverId;
  const resource = React.useMemo(() => ({ hostRead: 'deployments.environments.list' as const,
    input: { serverId: serverId ?? '', environmentIds: [environmentId] } }), [environmentId, serverId]);
  const { value: name } = useLivePluginResourceProjection(resource, environmentNames,
    snapshot => snapshot.value?.get(environmentId), { enabled: serverId !== undefined });
  return <Text variant="meta" tone="secondary" value={name === undefined ? label : `${name} · ${label}`} numberOfLines={1} />;
});

function TriageTaskRowWhere({ item, pinned }: Readonly<{ item: TriageListItemV1; pinned: boolean }>) {
  const { label } = useTriageTaskStatusLabel(item.row.entryRef, item.task?.statusLabel ?? null);
  const { place, designation } = readTriageRowBylinePartsV1(item.row);
  const text = usePluginTranslation();
  const tasks = item.task?.jobProgress;
  // The group above already says a job's status, so its line says how far it is.
  const outcome = readTriageIssueWorkLabelV1(item.issueWork?.outcome, text);
  const trail = tasks === undefined ? [label, outcome].filter(Boolean).join(' · ') || null
    : text('plugins.triage.tasks.progress.done', '{completed} of {total}', tasks);
  return <TriageRowWhere source={item.row.entryRef.source} label={place} keep={designation} trail={trail} pinned={pinned} />;
}

function readPinnedRowHelp(row: TriageListItemV1['row']): string | null {
  return row.materialized ? null : row.detail;
}

/** The group's shared suggestion is already in its heading. */
function readTriageRowSaysReasonV1(
  item: Pick<TriageListItemV1, 'row' | 'group'>,
  sharedGroupReasons: ReadonlyMap<TriageListGroupIdV1, string>,
): boolean {
  const { row } = item;
  if (!row.materialized || row.detail === null || row.detailKind === 'summary') return false;
  return !(row.detailKind === 'suggestion' && sharedGroupReasons.get(item.group) === row.detail);
}

function TriageStatusDragSource({ children, onApplied, ...props }:
  Omit<React.ComponentProps<typeof DragSource>, 'sourceId' | 'onDropOutcome'> & { onApplied(): Promise<void> }) {
  const [transitionId, setTransitionId] = React.useState<string | null>(null);
  const editor = React.useMemo(() => transitionId === null ? null : {
    transitionId, consume: () => setTransitionId(null),
  }, [transitionId]);
  return <TriageTaskStatusDropEditor.Provider value={editor}>
    <DragSource {...props} sourceId={TRIAGE_ENTRY_DRAG_SOURCE_ID_V1} onDropOutcome={outcome => {
      if (outcome.status === 'applied') {
        void onApplied();
        return;
      }
      // The App's own drag says a refusal; only a status that asks for fields goes on, in its editor.
      const fieldsTransition = outcome.status === 'refused' ? readTriageTaskStatusFieldsDropCode(outcome.reason.code) : null;
      if (fieldsTransition !== null) setTransitionId(fieldsTransition);
    }}>{children}</DragSource>
  </TriageTaskStatusDropEditor.Provider>;
}

/**
 * The PRs & Issues row anatomy: which already-projected word goes in which Collection slot. The entry is the
 * row's accessible NAME and only the entry; everything else a sighted reader takes from the row's surroundings is
 * its description, composed by the one announcement owner (`triageListRowItemProps`).
 */
export function useTriageListAnatomyV1(input: Readonly<{
  readSourceDescriptor?: TriageSourceDescriptorReaderV1;
  sortFields?: readonly TriageListSortFieldV1[];
  organizing?: boolean;
  /** Groups whose one shared suggestion their header already says (`readTriageSharedGroupReasonsV1`). */
  sharedGroupReasons?: ReadonlyMap<TriageListGroupIdV1, string>;
  /**
   * The Tasks lens (lab `tasks-list`): the status category as the glyph, the source's own status word in a Status
   * column after the task, and the relation hint (sub-tasks done, blocked) in Progress. Why-it's-here reasons and
   * the PR signal stay on PRs & Issues; the agent's state stays in Agent.
   */
  tasks?: boolean;
  taskAudience?: 'mine' | 'agents' | 'everyone';
  taskItems?: readonly TriageListItemV1[];
  /** The Collection's actual Board grouping also owns same-column order anchors. */
  taskGroupOf?: (item: TriageListItemV1) => string | null;
  widgetTaskPresentation?: 'list' | 'board';
  /** The mounted keyed projection supplies current names without replacing the anatomy. */
  readBlockerName?: (ref: TriageListItemV1['row']['entryRef']) => string | null;
  personalTaskOrder?: PersonalTaskOrder | null;
  /** A column sort hides the personal order, so its rows can't be arranged. */
  sorted?: boolean;
  onTaskOrderOutcome?: () => void;
  /** After a row's status control wrote at the source: the list's authoritative reread. */
  onTaskApplied?: () => Promise<void>;
  /** Pinned entries stand in their status group (the board): the entry carries the pin mark itself. */
  pinMarks?: boolean;
}>): CollectionAnatomy<TriageListItemV1> {
  const text = usePluginTranslation();
  const { locale, targetedContributions, accountScope } = useSurfaceContext();
  const { organizing = false, sharedGroupReasons = NO_SHARED_GROUP_REASONS, tasks = false, onTaskApplied = NO_TASK_REREAD, pinMarks = false } = input;
  const withSignal = !tasks;
  const { sortFields, taskItems, taskGroupOf, widgetTaskPresentation, readBlockerName, personalTaskOrder, onTaskOrderOutcome, readSourceDescriptor, taskAudience = 'mine', sorted = false } = input;
  // When readSourceDescriptor is already supplied by the shell, never JSON.stringify the
  // multi-hundred-KB targetedContributions payload on every mount. When omitted (fallback),
  // fingerprint only the small triage source descriptors that row anatomy actually reads.
  const fallbackContributionFingerprint = React.useMemo(() => {
    if (readSourceDescriptor !== undefined || targetedContributions === undefined) return null;
    const descriptors: Array<readonly [string, string, unknown]> = [];
    for (const point of targetedContributions.points) {
      for (const protocol of point.protocols) {
        for (const contribution of protocol.contributions) {
          descriptors.push([
            contribution.contributor.pluginId,
            contribution.contributor.contributionId,
            contribution.descriptor,
          ]);
        }
      }
    }
    return JSON.stringify(descriptors);
  }, [readSourceDescriptor, targetedContributions]);
  // Everyone's Owner column names people, and a Task given to somebody else says them only by Account.
  const unnamedOwners = React.useMemo(() => !tasks || taskAudience !== 'everyone' ? [] : (taskItems ?? []).flatMap(({ task }) =>
    task?.assignedToViewer === true || task?.assigneeLabel !== undefined ? [] : task?.assigneeAccountId ?? []), [tasks, taskAudience, taskItems]);
  const ownerNames = useTriageAssigneeDirectory({ scope: accountScope, happier: unnamedOwners.length > 0, assignedIds: unnamedOwners })?.names;
  const taskItemsRef = React.useRef(taskItems);
  taskItemsRef.current = taskItems;
  const orderByGroup = React.useMemo(() => {
    const grouped = new Map<string | null, string[]>();
    if (!tasks || taskItems === undefined || taskItems.length === 0) return grouped;
    const rankOf = indexTriagePersonalTaskOrderV1(personalTaskOrder?.undoneOrder ?? [], personalTaskOrder?.scope.accountId);
    const groupOf = taskGroupOf ?? ((item: TriageListItemV1) => item.group);
    for (const item of taskItems) {
      if (rankOf(item.row.entryRef) === undefined) continue;
      const groupId = groupOf(item);
      const group = grouped.get(groupId) ?? [];
      group.push(item.row.entryRef.entryId); grouped.set(groupId, group);
    }
    return grouped;
  }, [tasks, taskItems, taskGroupOf, personalTaskOrder?.undoneOrder, personalTaskOrder?.scope.accountId]);
  const orderByGroupRef = React.useRef(orderByGroup);
  orderByGroupRef.current = orderByGroup;
  const encodedKeyCacheRef = React.useRef<WeakMap<TriageListItemV1, string> | null>(null);
  if (encodedKeyCacheRef.current === null) encodedKeyCacheRef.current = new WeakMap();
  const localeCaches = React.useMemo(() => ({
    ageCache: new WeakMap<TriageListItemV1, Readonly<{ minute: number; value: string | null }>>(),
    hintCache: new WeakMap<TriageListItemV1, Readonly<{ minute: number; value: string | undefined }>>(),
    wrapDataCache: new WeakMap<TriageListItemV1, Readonly<{
      sessionDropInput: Readonly<{
        entryRef: TriageListItemV1['row']['entryRef'];
        display: Readonly<{ locator: NonNullable<TriageListItemV1['locator']>; scopeLabel: string }>;
        preview: Readonly<{ verb: string; target: string; consequence: string }>;
      }>;
      dragReference: Readonly<{
        entryRef: TriageListItemV1['row']['entryRef'];
        sourceInstance: Readonly<{ source: TriageListItemV1['row']['entryRef']['source']; sourceInstanceId: string }>;
        lastKnownLocator: NonNullable<TriageListItemV1['locator']>;
        title: string;
        subtitle: string;
      }>;
    }>>(),
  }), [fallbackContributionFingerprint, locale, readSourceDescriptor, text, withSignal]);
  return React.useMemo<CollectionAnatomy<TriageListItemV1>>(() => {
    const readDescriptor = readSourceDescriptor ?? projectTriageSourceDescriptorsV1(targetedContributions, text);
    const descriptorOf = (item: TriageListItemV1) => readDescriptor(item.row.entryRef.source);
    // Hoist constant row-wrapper copy once per anatomy instead of calling text() 5-7x per row (300+ calls/render).
    const linkSessionVerb = text('plugins.triage.surface.drop.linkSession', 'Link Session');
    const linkReassurance = text('plugins.triage.sessionLinks.linkReassurance', 'Linking doesn’t change anything at the source.');
    const taskOrderCopy = tasks ? {
      external: text('plugins.triage.tasks.order.external', 'External tasks keep their source order.'),
      unavailable: text('plugins.triage.tasks.order.unavailable', 'Task order is unavailable. Refresh and try again.'),
      unfinished: text('plugins.triage.tasks.order.unfinished', 'Only unfinished personal tasks in the same group can be reordered.'),
      sorted: text('plugins.triage.tasks.order.sorted', 'Choose Newest, Oldest or Smart to arrange your tasks by hand.'),
      before: text('plugins.triage.tasks.order.before', 'Move before'),
      after: text('plugins.triage.tasks.order.after', 'Move after'),
    } : null;
    // Per-item WeakMap memoization survives unrelated anatomy changes (organizing, sortFields, sharedGroupReasons).
    const encodedKeyCache = encodedKeyCacheRef.current!;
    const encodedKeyOf = (item: TriageListItemV1): string => {
      let encoded = encodedKeyCache.get(item);
      if (encoded === undefined) {
        encoded = encodeURIComponent(item.row.key);
        encodedKeyCache.set(item, encoded);
      }
      return encoded;
    };
    const { ageCache, hintCache, wrapDataCache } = localeCaches;
    const readWrapData = (item: TriageListItemV1, sourceInstanceId: string, locator: NonNullable<TriageListItemV1['locator']>) => {
      let cached = wrapDataCache.get(item);
      if (cached === undefined) {
        const { row } = item;
        const context = readTriageEntryRowContextV1(row, descriptorOf(item), row.entryRef.source);
        cached = {
          sessionDropInput: {
            entryRef: row.entryRef,
            display: { locator, scopeLabel: row.scopeLabel },
            preview: {
              verb: linkSessionVerb,
              target: row.title,
              consequence: linkReassurance,
            },
          },
          dragReference: {
            entryRef: row.entryRef,
            sourceInstance: { source: row.entryRef.source, sourceInstanceId },
            lastKnownLocator: locator,
            title: row.title,
            subtitle: context.label,
          },
        };
        wrapDataCache.set(item, cached);
      }
      return cached;
    };
    const environmentOf = (item: TriageListItemV1) =>
      descriptorOf(item)?.scopeUnit?.subject === 'deploymentEnvironment' ? item.row.scopeUnitId ?? null : null;
    const glyph = (item: TriageListItemV1) => {
      const category = item.task?.category ?? null;
      if (category !== null) return <TaskStatusGlyph category={category} />;
      const mark = readTriageRowMarkV1(
        item.row,
        projectTriageSourceWorkflowSubjectV1(descriptorOf(item), item.row.entryRef.kindId),
        descriptorOf(item)?.kinds.find(kind => kind.id === item.row.entryRef.kindId)?.glyph ?? null,
      );
      return <Icon name={mark.name} size="small" tone={mark.tone} />;
    };
    const signalStatus = (item: TriageListItemV1) => {
      const mark = item.signal === null ? null : readTriageSignalCellMarkV1(item.signal.tone);
      return mark === null || item.signal === null ? null
        : <Status presentation="inline" tone={mark.tone} indicator={mark.marked} pulsing={mark.live} label={item.signal.label} />;
    };
    const agent = (item: TriageListItemV1) => {
      if (item.task?.stoppedWord !== undefined) return <TriageTaskStopped word={item.task.stoppedWord} />;
      if (item.agent === null) return null;
      const mark = readTriageAgentCellMarkV1(item.agent);
      const brands = (item.agent.agents ?? [item.agent.agent]).flatMap(worker => worker?.brand === undefined ? []
        : [<BrandMark key={worker.brand.pluginId} pluginId={worker.brand.pluginId} size="small" pixelSize={resolveHappierIconSize('small')} externallyLabelled />]);
      return <Status presentation="inline" tone={mark.tone} indicator={mark.marked} pulsing={mark.live}
        label={text(item.agent.labelKey, item.agent.label, item.agent.labelParams)}
        leading={brands.length === 0 ? undefined : brands.length === 1 ? brands[0] : <Row gap="xsmall" align="center">{brands}</Row>} />;
    };
    // A blocker the list holds is named by its designation, else its title; one it does not hold stays unnamed.
    const blockerName = readBlockerName ?? ((blocker: TriageListItemV1['row']['entryRef']) =>
      readTriageTaskBlockerNameV1(taskItemsRef.current?.find(item => item.key === triageEntryRowKey(blocker))));
    const groupOf = taskGroupOf ?? ((item: TriageListItemV1) => item.group);
    const statusControl = (item: TriageListItemV1) => {
      const task = item.task ?? null;
      const { row, locator } = item;
      if (task === null || readTriageRowHoldsSeveralTasksV1(item) || task.category === null || !task.transitions?.length
        || row.stale || row.sourceInstanceId === null || locator == null) return null;
      return <TriageTaskRowStatusControl task={task} onApplied={onTaskApplied} sourceName={descriptorOf(item)?.displayName}
        address={{ entryRef: row.entryRef, sourceInstanceId: row.sourceInstanceId, lastKnownLocator: locator }} />;
    };
    return {
      wrapItem: (item, children) => {
        const { row, locator } = item;
        if (!row.materialized || row.sourceInstanceId === null || locator == null) return children;
        if (widgetTaskPresentation === 'list') return children;
        const severalTasks = readTriageRowHoldsSeveralTasksV1(item);
        const encodedKey = encodedKeyOf(item);
        const { sessionDropInput, dragReference } = readWrapData(item, row.sourceInstanceId, locator);
        if (widgetTaskPresentation) {
          if (severalTasks || row.stale || !item.task?.transitions?.length) return children;
          return <TriageStatusDragSource reference={dragReference} organizing onApplied={onTaskApplied}
            testID={`triage-entry-drag:${encodedKey}`}>{children}</TriageStatusDragSource>;
        }
        const sessionTarget = <DropTarget
          targetId={TRIAGE_ENTRY_SESSION_DROP_TARGET_ID_V1}
          input={sessionDropInput}
          testID={`triage-entry-session-drop:${encodedKey}`}>{children}</DropTarget>;
        if (!tasks) {
          return (
            <DragSource
              sourceId={TRIAGE_ENTRY_DRAG_SOURCE_ID_V1}
              organizing={organizing}
              reference={dragReference}
              testID={`triage-entry-drag:${encodedKey}`}
            >
              {sessionTarget}
            </DragSource>
          );
        }
        const personal = isPersonalTaskReferenceV1(row.entryRef, personalTaskOrder?.scope.accountId);
        const unavailableReason = !personal ? taskOrderCopy!.external
          : personalTaskOrder == null ? taskOrderCopy!.unavailable
            : sorted ? taskOrderCopy!.sorted : taskOrderCopy!.unfinished;
        // The place is the whole line, its grip included: a finger that moves straight up over the grips stays in the list.
        return (
          <DropTarget targetId={TRIAGE_PERSONAL_TASK_ORDER_TARGET_ID_V1}
            input={{ ...(personalTaskOrder == null || sorted ? {} : { scope: personalTaskOrder.scope }),
              targetId: row.entryRef.entryId, orderedIds: personal ? orderByGroupRef.current.get(groupOf(item)) ?? [] : [],
              preview: { before: taskOrderCopy!.before, after: taskOrderCopy!.after, target: row.title },
              unavailableReason,
            }} testID={`triage-task-order-drop:${encodedKey}`}>
            {severalTasks ? children : <DragSource
              sourceId={TRIAGE_ENTRY_DRAG_SOURCE_ID_V1}
              organizing={organizing}
              onDropOutcome={() => { if (personal) onTaskOrderOutcome?.(); else void onTaskApplied(); }}
              reference={dragReference}
              testID={`triage-entry-drag:${encodedKey}`}
            >
              {sessionTarget}
            </DragSource>}
          </DropTarget>
        );
      },
      // A Board card's status control stands in its right corner: a second mark before the title would repeat it.
      glyph: widgetTaskPresentation === 'board' ? item => statusControl(item) === null ? glyph(item) : null : glyph,
      // A task row says its agent at the end of its line (`listFact`, lab `tasks-list`); a badge there would sit on
      // the status control and collide with the source mark under it.
      glyphBadge: (item) => {
        const badge = item.agent === null || tasks ? null : readTriageAgentBadgeV1(item.agent);
        if (badge === null) return null;
        const brand = item.agent?.agent?.brand;
        if (brand !== undefined) return {
          mark: (pixelSize) => <BrandMark pluginId={brand.pluginId} size="small" pixelSize={pixelSize} externallyLabelled />,
          ...(badge.tone === undefined ? {} : { tone: badge.tone }),
        };
        return badge.mark === 'live'
          ? { live: true }
          : { icon: badge.mark, ...(badge.tone === undefined ? {} : { tone: badge.tone }) };
      },
      // A task's status glyph is its control when its selected connection offers a workflow (lab decision 3).
      ...(tasks ? {
        leadingControl: (item: TriageListItemV1) => statusControl(item) ?? glyph(item),
        ...(widgetTaskPresentation ? { card: { headerRight: statusControl } } : {}),
      } : {}),
      title: (item) => item.row.title,
      // The table says the designation quietly after the title ("Retry … #2481") and Where is the place alone.
      titleSuffix: (item) => item.row.designation,
      where: (item) => <TriageRowWhere source={item.row.entryRef.source} label={readTriageRowPlaceV1(item.row)}
        environmentId={environmentOf(item)}
        trail={readPinnedRowHelp(item.row)} />,
      // The list says the place with the designation, and who opened it ("payments-api #2481 · Mara Oduya"); the
      // full source address stays in the peek and the detail.
      byline: (item) => {
        const { row } = item;
        if (tasks) return <TriageTaskRowWhere item={item} pinned={pinMarks && row.pinned} />;
        const { place, designation } = readTriageRowBylinePartsV1(row);
        const where = (
          <TriageRowWhere
            source={row.entryRef.source}
            label={place}
            environmentId={environmentOf(item)}
            keep={designation}
            trail={readPinnedRowHelp(row) ?? row.authorLabel}
            pinned={pinMarks && row.pinned}
          />
        );
        return row.preview === undefined ? where : (
          <Row gap="xsmall" align="center">
            <TriageListPreviewBadge preview={row.preview} text={text} />
            {where}
          </Row>
        );
      },
      ...(tasks ? {
        fields: createTriageTaskColumnsV1({ audience: taskAudience, locale, text, blockerName, personName: ownerNames,
          // The Agents lens widens the agent to what its Session is about (lab `tasks-agents`).
          renderAgent: (item: TriageListItemV1) => {
            const state = agent(item);
            const about = item.agent?.sessionTitle;
            return state === null || about === undefined ? state : (
              <Row gap="xsmall" align="center" style={TRIAGE_CELL_STATE_STYLE_V1}>
                {state}
                <Stack style={TRIAGE_CELL_STATE_WORD_STYLE_V1}>
                  <Text variant="meta" tone="muted" value={`· ${about}`} numberOfLines={1} />
                </Stack>
              </Row>
            );
          } }).map(field => ({ ...field, sortable: sortFields?.some(value => value === field.key) === true })),
        listFact: createTriageTaskListFactV1({ locale, text, renderAgent: agent, agentSpeaks: (state) => readTriageAgentBadgeV1(state) !== null }),
      } : {}),
      ...(!tasks ? { reason: (item: TriageListItemV1) => {
        const { row } = item;
        if (row.detail === null || !readTriageRowSaysReasonV1(item, sharedGroupReasons)) return null;
        return <Text testID={TRIAGE_ROW_REASON_TEST_ID_V1} variant="meta"
          tone={readTriageRowDetailToneV1(row) ?? 'secondary'} value={row.detail} numberOfLines={1} />;
      } } : {}),
      ...(withSignal ? {
        // The list row has no Signal column: it ends its line with the same status (lab p7Issues/inboxp
        // "Regressed"), unless the row's reason already speaks there.
        listFact: signalStatus,
        signal: (item: TriageListItemV1) => {
          const signal = signalStatus(item);
          return item.row.preview === undefined ? signal : (
            <Stack gap="xsmall">
              {signal}
              <TriageListPreviewBadge preview={item.row.preview} text={text} />
            </Stack>
          );
        },
      } : {}),
      ...(!(tasks && taskAudience === 'agents') ? { agent } : {}),
      age: (item) => {
        if (item.row.activityAtMs === null) return null;
        const nowMs = Date.now();
        const minute = Math.floor(nowMs / 60_000);
        const cached = ageCache.get(item);
        if (cached !== undefined && cached.minute === minute) return cached.value;
        const value = formatTriageCompactAgeV1(locale, item.row.activityAtMs, nowMs);
        ageCache.set(item, { minute, value });
        return value;
      },
      peek: (item) => <TriageListPeek item={item} descriptor={descriptorOf(item)} />,
      accessibilityLabel: (item) => item.row.title,
      accessibilityHint: (item) => {
        const nowMs = Date.now();
        const minute = Math.floor(nowMs / 60_000);
        const cached = hintCache.get(item);
        if (cached !== undefined && cached.minute === minute) return cached.value;
        const value = triageListRowItemProps(item.row, false, {
          nowMs,
          locale,
          descriptor: descriptorOf(item),
          source: item.row.entryRef.source,
          text,
          cells: {
            ...(withSignal && item.signal !== null ? { signalLabel: item.signal.label } : {}),
            ...(item.agent === null ? {} : { agentLabel: text(item.agent.labelKey, item.agent.label, item.agent.labelParams) }),
          },
        }).accessibilityHint;
        hintCache.set(item, { minute, value });
        return value;
      },
      testID: (item) => `triage-entry-row:${encodedKeyOf(item)}`,
      columnTitles: {
        title: tasks ? text('plugins.triage.tasks.column.task', 'Task') : text('plugins.triage.surface.column.entry', 'Entry'),
        where: text('plugins.triage.surface.column.where', 'Where'),
        reason: text('plugins.triage.surface.column.reason', 'Why it’s here'),
        signal: text('plugins.triage.surface.column.signal', 'Signal'),
        agent: text('plugins.triage.surface.column.agent', 'Agent'),
        age: text('plugins.triage.surface.column.age', 'Age'),
      },
    };
  }, [sortFields, ownerNames, fallbackContributionFingerprint, locale, localeCaches, onTaskApplied, organizing, pinMarks, sharedGroupReasons, tasks, taskAudience, text, withSignal, taskGroupOf, widgetTaskPresentation, readBlockerName, personalTaskOrder, onTaskOrderOutcome, readSourceDescriptor, sorted]);
}
