import type { TriageCreatedTaskStart } from '../detail/taskCreatedParticipant.js';
import * as React from 'react';
import { readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import type { PluginUiActionBinding, PluginUiActionControlController, PluginUiIconTokenV1 } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-sources/runtime';
import {
  AgentActionButton,
  Button,
  type DetailPage,
  Icon,
  type LayoutChangeEvent,
  Menu,
  Row,
  Stack,
  Status,
  usePluginTranslation,
  usePluginHostApi,
} from '@happier-dev/plugin-ui';
import { usePageFieldOpen } from '@happier-dev/plugin-ui/advanced';
import { PinnedLeadAction } from '@happier-dev/plugin-ui/components';
import { isPluginActionConfirmationDeclined, projectPluginActionControlExecutionV1 } from '@happier-dev/plugin-ui/hostApi';
import type {
  TriageEntryRefV1,
  TriageSourceInstanceIdV1,
  TriageSourceWorkflowSubjectV1,
} from '@happier-dev/triage-protocol/v1';
import type { TriageDetailPrimaryWriteV1 } from '@happier-dev/triage-sources/ui';
import { isReviewTriageEntryRefV1, TRIAGE_DEFAULT_FIX_ACTION_ID_V1, TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1 } from '@happier-dev/triage-protocol/v1';

import {
  applyTriageActionLaunchModeV1,
  planTriageOfferedActionsV1,
  readTriageActionLaunchModeV1,
  readTriageActionTitleKeyV1,
  type TriageActionLaunchModeV1,
  type TriageActionV1,
  readTriageActionIntentV1,
  type TriageActionIntentV1,
} from '../../settings/actions.js';
import { isOutsideTaskSubjectV1 } from '../../internalTasks/identity.js';
import type { TriageActionTargetV1 } from '../state/actionTarget.js';
import {
  createTriageSourceWriteMenuItem,
  TRIAGE_MERGE_MESSAGE_ITEM_ID_V1,
  TriageSourceWriteCluster,
  triageSourceWriteReplacedByNativeStateV1,
  useTriageMergeChoicesV1,
} from './sourceWriteCluster.js';
import type { TriageAgentEntryV1 } from '../detail/storyRail.js';
import { useTriageEntrySessionStartChoices } from './useEntrySessionStart.js';
import { useTriageFailedCheckFixControl } from './useFailedCheckFix.js';
import { isTriageFailedCheckHandedOver, TriageFailedCheckFixButton, TriageFailedCheckFixLine, TriageFailedCheckReadiness } from './failedCheckFixLead.js';
import { TRIAGE_TASKS_OPEN_CREATE_ACTION_LOCAL_ID_V1, type TriageTaskDraftV1 } from '../../actions/tasksProtocol.js';
import { TriageMountedUiResultV1Schema } from '../../actions/mountedUiProtocol.js';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { TriageTaskChoicesNotice } from '../TaskChoicesNotice.js';
import type { TriageEntryActionRefusalV1 } from '../../sessions/entrySessionStartController.js';
import { useReviewEntryWorkV1, useShownReviewFoundNothingV1, type TriageShownReviewV1 } from '../../reviews/decisionPending.js';

/**
 * The Triage common header's action controls (`core/SESSIONS.md` §1,
 * `PLAN.md` §0a A1/A3).
 *
 * This is the SOLE source-neutral Session-start control owner. A source's own
 * detail body contributes provider facts, provider Actions and links to already
 * canonical review runs; it never renders Ask, Fix, Fix / review, a Session
 * picker or an orchestration callback, because a second start owner is how two
 * Sessions get started for one entry from one screen.
 *
 * It is deliberately thin, and it decides nothing about the actions themselves.
 * Which actions exist, what they are called and what each one needs on disk are
 * the configured record's (`settings/actions.ts`); which of them this entry
 * is offered is that module's one planner. What is left here is what a reader
 * may press and what a press reports — not a destination, a creation key, a
 * workspace, a link, an open or a retry, all of which stay in
 * `sessions/entrySessionOrchestrator.ts`.
 */

/** The exact selected entry a press was made for, and the action it pressed. */
export type TriageEntryActionRequestV1 = Readonly<{
  action: TriageActionV1;
  entryRef: TriageEntryRefV1;
  sourceInstanceId: TriageSourceInstanceIdV1;
  /**
   * The launch the person chose on the split (owner ruling 2026-11-07): `start` runs in the background, `review`
   * opens the prefilled composer. Absent, the action's own configured delivery decides.
   */
  launchMode?: TriageActionLaunchModeV1;
  fixButton?: Readonly<{ agentTarget?: import('@happier-dev/plugin-sdk/agents').AgentExecutionTargetV1 }>;
  createdStart?: TriageCreatedTaskStart;
  /** Hand over…: the press opens the editable request and replaces the attempt that has the Task. */
  handover?: true;
  /** The words the editable request opens with, in place of the action's own prompt. */
  openingText?: string;
  failedCheckRepair?: true;
  forgeEvidence?: import('@happier-dev/plugin-sdk/sessions').SessionInputForgeEvidenceV1;
}>;

export type TriageReviewPreparationV1 = 'ready' | 'pending' | 'unsupported';

/** Rows the pane around the page adds to this one ⋯ (keep the tab), so the title line never has a second. */
export const TriagePaneMenuContext = React.createContext<Parameters<React.ComponentProps<typeof DetailPage>['children']>[0]['paneMenu']>(undefined);

/** One row of the header's More menu that is not a configured action. */
export type TriageEntryOverflowItemV1 = Readonly<{
  id: string;
  icon?: PluginUiIconTokenV1;
  label: string;
  /** What the press leaves as it is, or why it can't be pressed. */
  subtitle?: string;
  disabled?: boolean;
  /** Stands behind a line at the menu's end: what takes something away. */
  apart?: true;
}> & (Readonly<{ onPress: () => void }>
  /** A row that is itself the source's own write, like a Status row. */
  | Readonly<{ action: PluginUiActionBinding<string> }>);

export type TriageEntryActionHeadPlaceV1 = Readonly<{
  publish(node: React.ReactNode): void;
  read(): React.ReactNode;
  subscribe(listener: () => void): () => void;
}>;

export function createTriageEntryActionHeadPlaceV1(): TriageEntryActionHeadPlaceV1 {
  let node: React.ReactNode = null;
  const listeners = new Set<() => void>();
  return {
    publish(next) {
      if (next === node) return;
      node = next;
      listeners.forEach((listener) => listener());
    },
    read: () => node,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function TriageEntryActionHeadPublisher({ place, children }: Readonly<{
  place: TriageEntryActionHeadPlaceV1;
  children: React.ReactNode;
}>): null {
  React.useLayoutEffect(() => {
    place.publish(children);
    return () => place.publish(null);
  }, [children, place]);
  return null;
}

export function TriageEntryActionHeadSlot({ place }: Readonly<{ place: TriageEntryActionHeadPlaceV1 }>): React.ReactElement {
  const node = React.useSyncExternalStore(place.subscribe, place.read, place.read);
  return <>{node}</>;
}

/** Whether the entry's actions stand in the head now, so the page keeps none at its foot. */
export function useTriageEntryActionHeadTaken(place: TriageEntryActionHeadPlaceV1 | null): boolean {
  const read = () => place !== null && place.read() !== null;
  return React.useSyncExternalStore(place === null ? NO_HEAD_PLACE : place.subscribe, read, read);
}

const NO_HEAD_PLACE = () => () => undefined;

export type TriageEntryActionControlsPropsV1 = Readonly<{
  onlyFix?: boolean;
  /** Present while this page's saved Actions read is unavailable. */
  onRetryCatalog?: () => void;
  /** Error detail supplies its exact reference; the existing task draft owns Where and creation. */
  taskDraft?: TriageTaskDraftV1;
  /** The opening draft can hand this exact Task's primary Start a worker once. */
  takeReturnedReview?: () => boolean;
  takeCreatedTaskStart?: (entryRef: TriageEntryRefV1, sourceInstanceId: TriageSourceInstanceIdV1) => TriageCreatedTaskStart | undefined;
  /** The one aggregate action target; it reads `selection`, never `focus`. */
  target: TriageActionTargetV1;
  /** The configured catalog. Filtering it for this entry happens in one place. */
  actions: readonly TriageActionV1[];
  workflowSubject: TriageSourceWorkflowSubjectV1;
  /**
   * Where review-workspace preparation stands for this entry. `unsupported`: the selected source contribution
   * declares no admitted preparation operation, so an action that declares `pull_request` would resolve the
   * workspace refusal every time; it is disabled with a stated reason rather than left to fail after the press.
   * `pending`: the source can prepare, but this entry's durable input is still reading or unavailable; the body
   * owns that read's progress and failure details. Missing exact PR revisions are acquired on press, not awaited here.
   */
  reviewPreparation: TriageReviewPreparationV1;
  /** Whether the reader opened this entry (their own pull request asks for Fix, someone else's for Review). */
  viewerIsAuthor: boolean;
  /** The pull request's own Review: once it found nothing on the commit shown, Fix no longer leads the row. */
  review?: TriageShownReviewV1;
  /** An Agent already works on this entry: another start stays possible, but it is not what the entry asks for. */
  agentAtWork?: boolean;
  /** What leads instead of the Agent's start, which is then a row of ⋯; `null` where the page itself leads. */
  leadInstead?: React.ReactElement | null;
  /** One menu row that opens the entry's ordinary draft with these words; nothing starts until it is sent. */
  investigate?: Readonly<{ label: string; words: string }>;
  /** Somebody already works on this entry: the way to that work leads, Fix isn't offered and Ask is a row of ⋯. */
  worked?: Readonly<{ title: string; busy: boolean; open(): void }>;
  /** The Task can't be taken by a plain start now (it has a worker, or it is finished): none is offered, also not in ⋯. */
  startWithheld?: boolean;
  /**
   * More things this entry can do that are not the one primary action: the header's More menu lists them after the
   * entry's other actions (a walkthrough, orchestration). Rows of the shared menu, never controls or a form.
   */
  overflowItems?: readonly TriageEntryOverflowItemV1[];
  /**
   * The source's own main write for this entry (Merge, Mark ready), offered by the source. It leads the source's
   * controls after the agent's, where the lab puts the entry's source action (its Approve). Quiet (secondary): the
   * view's one filled action stays the agent's.
   * The source keeps custody of the write and its confirmation; this control only calls `execute`.
   */
  sourceWrite?: TriageDetailPrimaryWriteV1;
  /** The source's name as the reader knows it ("GitHub"), for the copy that says whose answer the write reports. */
  sourceLabel?: string;
  /** Why no new work can start here now ("New work is paused"); starts stay visible and off with it. */
  hideStart?: boolean;
  startDisabledReason?: string | undefined;
  /**
   * Receives the primary agent action's Start and Send to a Session while it can start (`null` otherwise), so the
   * story's agent chapter offers the same press through this one controller rather than a second start path.
   */
  onAgentEntry?: (entry: TriageAgentEntryV1 | null) => void;
  /**
   * Receives this row's Review action press while it can start (`null` otherwise), so a source's "Review anyway"
   * (a pull request whose automated Review was skipped) starts the same manual Review through this one controller.
   */
  onReviewEntry?: (entry: Readonly<{ start(): void }> | null) => void;
  /**
   * A phone's pinned action band (lab c7/t1 phone): one row of the primary, Ask and ⋯. The primary keeps its whole
   * word: where the band cannot hold all three, Ask is a row of ⋯ too, and the primary ends in "…" only when it
   * alone cannot fit. Everything else the row would hold (the source's write, Make task, the rest) is a row of that ⋯.
   */
  compact?: boolean;
  /** Receives the existing More menu when this detail page hosts actions in its head. */
  headActionPlace?: TriageEntryActionHeadPlaceV1;
  /** Finished ordinary Task action placed first in the head More menu. */
  headReopen?: TriageEntryOverflowItemV1;
  /**
   * What the entry is, leading the one action row: its state control (a task's Status button, lab t1 `dpa`), then its
   * properties as pills (polish-1130 §2). It is given the verbs and ends its flow's first line with them, so its pills
   * wrap back to the first pill's edge under them (round 2, decision 13). The pinned band passes no verbs.
   */
  leading?: (verbs: React.ReactNode) => React.ReactNode;
  /**
   * The entry has no code repository (a personal or Linear task): working on it starts a Session rather than
   * fixing code, so the seeded Fix reads "Start" (lab t1). A renamed action keeps the person's own words.
   */
  withoutRepository?: boolean;
  accountCatalogReadable?: boolean;
  retrySameStartNotice?: boolean;
  /** Starts the action; resolves to a refusal when the press could start nothing. */
  onAction: (request: TriageEntryActionRequestV1) => void | Promise<TriageEntryActionRefusalV1 | null | void>;
  /** Prepares the exact Send operand for a host press and receives its settlement. */
  sendControl?: Readonly<{
    prepare(request: TriageEntryActionRequestV1, options: Parameters<PluginUiActionControlController['prepare']>[0]): Promise<Awaited<ReturnType<PluginUiActionControlController['prepare']>> | TriageEntryActionRefusalV1>;
    onSettled: PluginUiActionControlController['onSettled'];
  }>;
  /** Links the entry to a Session the person picks, and nothing else: no message, no start, no Task. */
  onLinkOnly?: () => void;
  /** Opens the choice of an existing Happier Task to link. Absent where there is none to choose. */
  onLinkTask?: () => void;
  /** Opens the person's own private composer, with nothing of it on the Task. Absent where the Task isn't a colleague's. */
  onWorkOnOwn?: () => void;
  /** Opens the switch that starts Fix by itself on issues given to the reader. Absent where the source can't say an issue was given to someone. */
  onStartByItself?: () => void;
  /** Opens the one actions editor on this action (the chevron's "Edit action…"); absent where no editor is mounted. */
  onEditAction?: (actionId: string) => void;
  /**
   * A press is resolving or starting its Session. The control that was pressed says so itself, busy at its own width,
   * so no line is inserted under the row (N31).
   */
  starting?: boolean;
}>;

/**
 * The one primary control: the first action in catalog order a reader can
 * press. Every other action is secondary, so two filled buttons never sit side
 * by side (`DESIGN.md` "Hierarchy"). An action this source can never run is not
 * the primary one; one that only waits on this entry's read keeps its place.
 */
export { readTriageActionIntentV1 } from '../../settings/actions.js';


/** Source support and the selected entry's readiness are separate facts. */
export function resolveTriageReviewPreparationV1(input: Readonly<{
  sourceCanPrepare: boolean;
  entryReady: boolean;
}>): TriageReviewPreparationV1 {
  return !input.sourceCanPrepare ? 'unsupported'
    : input.entryReady ? 'ready' : 'pending';
}

/**
 * The one filled action of an entry, chosen from what the entry asks of the reader: someone else's pull request
 * asks for a review, an error asks for investigation, and the reader's own pull request or an issue asks for a fix. Asking a question is
 * never the primary while an action that works on the entry can be pressed, and a blocked action never is.
 */
export function readTriagePrimaryActionIdV1(
  offered: readonly TriageActionV1[],
  reviewPreparation: TriageReviewPreparationV1,
  context: Readonly<{ workflowSubject: TriageSourceWorkflowSubjectV1; viewerIsAuthor: boolean }>,
): string | null {
  const pressable = offered.filter((action) => !(action.workspaceMode === 'pull_request' && reviewPreparation === 'unsupported'));
  if (context.workflowSubject === 'errorIssue') {
    const investigate = pressable.find((action) => action.actionId === TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1);
    if (investigate !== undefined) return investigate.actionId;
  }
  const wanted: readonly TriageActionIntentV1[] = context.workflowSubject === 'pullRequest' && !context.viewerIsAuthor
    ? ['review', 'fix']
    : ['fix', 'review'];
  for (const intent of wanted) {
    const hit = pressable.find((action) => readTriageActionIntentV1(action) === intent);
    if (hit !== undefined) return hit.actionId;
  }
  return (pressable.find((action) => readTriageActionIntentV1(action) !== 'ask') ?? pressable[0])?.actionId ?? null;
}

function isTriageActionBlockedV1(action: TriageActionV1, reviewPreparation: TriageReviewPreparationV1): boolean {
  return action.workspaceMode === 'pull_request' && reviewPreparation !== 'ready';
}

const NO_SELECTION_COPY = 'Select an entry to start a session from it.';
const ACTION_ITEM_PREFIX = 'triage-action:';
const EXISTING_SESSION_ITEM_ID = 'triage-start:existing-session';
const LINK_ONLY_ITEM_ID = 'triage-start:link-only';
const LINK_TASK_ITEM_ID = 'triage-start:link-task';
const WORK_ON_OWN_ITEM_ID = 'triage-start:own';
const START_BY_ITSELF_ITEM_ID = 'triage-start:by-itself';
const FIX_WITH_ANOTHER_ITEM_ID = 'triage-start:fix-with-another';
const EXTRA_ITEM_PREFIX = 'triage-more:';
const NO_PREPARATION_COPY =
  'This source cannot prepare a review workspace, so actions that need one cannot start here.';

/** Make task's one press, for its button or its row in ⋯. */
function useTriageMakeTask(draft: TriageTaskDraftV1 | undefined) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const [busy, setBusy] = React.useState(false);
  const run = React.useCallback(async () => {
    if (draft === undefined) return;
    setBusy(true);
    try {
      const result = TriageMountedUiResultV1Schema.parse(await host.executeAction(TRIAGE_TASKS_OPEN_CREATE_ACTION_LOCAL_ID_V1, draft));
      if (result.status !== 'applied') {
        await host.notify(text('plugins.triage.tasks.draft.unavailable', 'The task draft could not be opened.'), { severity: 'warning' });
      }
    } catch {
      await host.notify(text('plugins.triage.tasks.draft.unavailable', 'The task draft could not be opened.'), { severity: 'warning' });
    } finally { setBusy(false); }
  }, [draft, host, text]);
  return { label: text('plugins.triage.tasks.make', 'Make task'), busy, run };
}

const MAKE_TASK_ITEM_ID = 'triage-make-task';
const INVESTIGATE_ITEM_ID = 'triage-investigate';
const SOURCE_WRITE_ITEM_PREFIX = 'triage-source-write:';

export function TriageEntryActionButton(props: Readonly<{
  action: TriageActionV1;
  entryRef: TriageEntryRefV1;
  sourceInstanceId: TriageSourceInstanceIdV1;
  blocked: boolean;
  disabledReason?: string | undefined;
  primary: boolean;
  withoutRepository: boolean;
  /** The words naming who it starts with ("Fix with Claude"), once the default is known. */
  label?: string;
  joinedEdge?: 'end';
  singleLine?: boolean;
  /** Drawn as this glyph alone, named by its words for assistive technology (Ask in the pinned phone band). */
  glyph?: 'chat';
  /** This press is starting: the button's own busy state, which keeps its idle width. */
  busy?: boolean;
  onPress: (request: TriageEntryActionRequestV1) => void;
}>): React.ReactElement {
  const seededKey = readTriageActionTitleKeyV1(props.action);
  const starts = props.withoutRepository && seededKey !== null && props.action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1;
  const titleKey = starts ? 'plugins.triage.surface.actions.start' : seededKey;
  const words = props.label ?? (starts ? 'Start' : props.action.label);
  const name = props.glyph === undefined
    ? { ...(titleKey === null || props.label !== undefined ? {} : { titleKey }), title: words }
    : { ...(titleKey === null || props.label !== undefined ? {} : { accessibilityLabelKey: titleKey }), accessibilityLabel: words,
      icon: <Icon name={props.glyph} size="small" /> };
  return (
    <Button
      {...name}
      variant={props.primary ? 'primary' : 'secondary'}
      size="small"
      {...(props.joinedEdge === undefined ? {} : { joinedEdge: props.joinedEdge })}
      {...(props.singleLine === true ? { singleLine: true } : {})}
      disabled={props.blocked || props.disabledReason !== undefined}
      disabledReason={props.disabledReason}
      {...(props.busy === true ? { busy: true } : {})}
      onPress={() => {
        props.onPress({
          action: props.action,
          entryRef: props.entryRef,
          sourceInstanceId: props.sourceInstanceId,
        });
      }}
    />
  );
}

export function TriageEntryActionControls(
  props: TriageEntryActionControlsPropsV1,
): React.ReactElement {
  const { target, actions, workflowSubject, reviewPreparation, viewerIsAuthor, onAction, sendControl } = props;
  // While an issue's own field is open, sending there is the one thing to do, so its head shows no verbs beside it.
  const pageFieldOpen = usePageFieldOpen();
  const fieldOpen = pageFieldOpen && isOutsideTaskSubjectV1(workflowSubject);
  // The press that is starting keeps its own button until it has settled, though its Task is already taken by then.
  const worked = props.starting === true ? undefined : props.worked;
  const isWorked = worked !== undefined;
  const leadInstead = worked === undefined ? (props.onlyFix ? undefined : props.leadInstead)
    : <Button title={worked.title} variant="secondary" {...(props.compact === true ? {} : { size: 'small' as const })} busy={worked.busy} onPress={worked.open} />;
  const text = usePluginTranslation();
  const [moreOpen, setMoreOpen] = React.useState(false);
  const compact = props.compact === true;
  // The pinned band's room, and the width its controls needed when Ask last had to yield (null: it never did).
  const [bandRoom, setBandRoom] = React.useState<number | null>(null);
  const [bandNeed, setBandNeed] = React.useState<number | null>(null);
  const bandControlsWidth = React.useRef(0);
  const makeTask = useTriageMakeTask(props.taskDraft);
  const reviewWork = useReviewEntryWorkV1(target.kind === 'entry' && isReviewTriageEntryRefV1(target.entryRef)
    ? target.entryRef.entryId : undefined);
  const nothingFound = useShownReviewFoundNothingV1(props.review);
  // A red required check is what the entry asks for first. What a Task's own page leads with keeps its place.
  const failedCheck = useTriageFailedCheckFixControl();
  const checkFix = leadInstead === undefined ? failedCheck : null;
  const checkFixLeads = checkFix !== null && !isTriageFailedCheckHandedOver(checkFix);
  const fixAvailable = reviewWork !== 'unresolved' && reviewWork !== 'nothingToFix';
  const offered = React.useMemo(() => {
    const planned = planTriageOfferedActionsV1(actions, workflowSubject);
    return planned.filter(action => (!props.onlyFix || readTriageActionIntentV1(action) === 'fix')
      && (!props.hideStart || readLaunchDisabledReason(action, props.startDisabledReason) === undefined)
      && ((fixAvailable && !isWorked) || readTriageActionIntentV1(action) !== 'fix'));
  }, [actions, workflowSubject, fixAvailable, isWorked, props.hideStart, props.onlyFix, props.startDisabledReason]);
  const [refusal, setRefusal] = React.useState<TriageEntryActionRefusalV1 | null>(null);
  const catalogRecovered = refusal?.kind === 'catalogUnavailable' && props.accountCatalogReadable === true;
  if (catalogRecovered) setRefusal(null);
  const visibleRefusal = catalogRecovered || (refusal?.kind === 'catalogUnavailable' && props.retrySameStartNotice === true)
    ? null : refusal;
  // Which action the last press started, so its own control can say it is starting.
  const [pressedActionId, setPressedActionId] = React.useState<string | null>(null);
  const startingActionId = props.starting === true ? pressedActionId : null;
  // Merge's alternatives join this row's one ⋯ rather than a second ⋯ beside Merge.
  const mergeChoices = useTriageMergeChoicesV1(props.sourceWrite, props.sourceLabel);
  const startDisabledReason = props.startDisabledReason;
  const press = React.useCallback((request: TriageEntryActionRequestV1) => {
    if (readLaunchDisabledReason(request.action, startDisabledReason) !== undefined) return;
    setRefusal(null);
    setPressedActionId(request.action.actionId);
    void (async () => {
      const outcome = await onAction(request);
      if (outcome !== undefined && outcome !== null) setRefusal(outcome);
    })();
  }, [onAction, startDisabledReason]);

  // The story's agent chapter borrows this row's primary agent press. The handle is stable (it reads the current
  // request and press at the moment it is used) and is republished only when the press becomes or stops being
  // available, so lending it never rerenders the detail on each row render.
  const agentPrimary = target.kind === 'refused' || props.hideStart ? null
    : readTriageEntryPrimaryActionV1(offered, reviewPreparation, workflowSubject, viewerIsAuthor);
  const agentRequest = target.kind === 'refused' || agentPrimary === null || agentPrimary.target.kind !== 'agent'
    || isTriageActionBlockedV1(agentPrimary, reviewPreparation) ? null
    : { action: agentPrimary, entryRef: target.entryRef, sourceInstanceId: target.sourceInstanceId };
  // Who the split's press starts with (the choices' read owner).
  // Read from the primary agent action itself, not from whether it can be pressed yet: who it starts with depends on
  // the action alone, so a row-opened pull request whose workspace still reads names its agent from first paint
  // instead of drawing "Review" and growing once the workspace is ready (F10).
  const startChoices = useTriageEntrySessionStartChoices({
    bindTarget: agentPrimary?.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1,
    action: agentPrimary?.target.kind === 'agent' ? agentPrimary : null,
  });
  const secondaryFix = agentPrimary?.actionId !== TRIAGE_DEFAULT_FIX_ACTION_ID_V1
    ? offered.find(action => action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1) ?? null : null;
  const secondaryFixChoices = useTriageEntrySessionStartChoices({ action: secondaryFix, bindTarget: true });
  const pressButton = (request: TriageEntryActionRequestV1) => {
    if (request.action.actionId !== TRIAGE_DEFAULT_FIX_ACTION_ID_V1) {
      press(request);
      return;
    }
    const choice = request.action === secondaryFix ? secondaryFixChoices.defaultTarget : startChoices.defaultTarget;
    const agentTarget = choice.status === 'ready' ? choice.agent?.agentTarget : undefined;
    press({ ...request, fixButton: agentTarget === undefined ? {} : { agentTarget } });
  };
  const prepareSend = React.useCallback(async (request: TriageEntryActionRequestV1,
    options: Parameters<PluginUiActionControlController['prepare']>[0]) => {
    if (sendControl === undefined || readLaunchDisabledReason(request.action, startDisabledReason) !== undefined) return null;
    setRefusal(null);
    setPressedActionId(request.action.actionId);
    const outcome = await sendControl.prepare(request, options);
    if (outcome !== null && 'kind' in outcome) {
      if (!options.signal.aborted) setRefusal(outcome);
      return null;
    }
    return outcome;
  }, [sendControl, startDisabledReason]);
  const latestAgent = React.useRef({ request: agentRequest, press, prepareSend, sendControl });
  latestAgent.current = { request: agentRequest, press, prepareSend, sendControl };
  const agentDisabledReason = readLaunchDisabledReason(agentPrimary, startDisabledReason);
  const agentHandle = React.useMemo<TriageAgentEntryV1>(() => ({
    disabledReason: agentDisabledReason,
    // The header's button shows the start; the step doesn't offer a second one meanwhile.
    starting: props.starting === true,
    start: () => { const { request, press: run } = latestAgent.current; if (request !== null) run(request); },
    handOver: () => {
      const { request, press: run } = latestAgent.current;
      if (request !== null) run({ ...request, launchMode: 'review', handover: true });
    },
    sendControl: {
      prepare(options) {
        const { request, prepareSend: prepare } = latestAgent.current;
        return request === null ? null : prepare(request, options);
      },
      onSettled(execution) { latestAgent.current.sendControl?.onSettled(execution); },
    },
  }), [agentDisabledReason, props.starting]);
  const takeCreatedTaskStart = props.takeCreatedTaskStart;
  React.useEffect(() => {
    const { request, press: start } = latestAgent.current;
    if (props.hideStart && target.kind === 'entry') {
      takeCreatedTaskStart?.(target.entryRef, target.sourceInstanceId);
      return;
    }
    if (request === null || readTriageActionIntentV1(request.action) === 'ask') return;
    const createdStart = takeCreatedTaskStart?.(request.entryRef, request.sourceInstanceId);
    if (createdStart !== undefined) start({ ...request, launchMode: 'start', createdStart });
  }, [agentRequest?.action, agentRequest?.entryRef, agentRequest?.sourceInstanceId, props.hideStart, takeCreatedTaskStart, target]);
  const onAgentEntry = props.onAgentEntry;
  const agentAvailable = agentRequest !== null;
  React.useEffect(() => {
    if (onAgentEntry === undefined) return undefined;
    onAgentEntry(agentAvailable ? agentHandle : null);
    return () => onAgentEntry(null);
  }, [agentAvailable, agentHandle, onAgentEntry]);

  // The skip card continues through the first available formal Review action.
  const reviewAction = target.kind === 'refused' ? null : offered.find((action) => action.target.kind === 'reviewStart'
    && action.enabled && !isTriageActionBlockedV1(action, reviewPreparation)) ?? null;
  const reviewRequest = target.kind === 'refused' || reviewAction === null ? null
    : { action: reviewAction, entryRef: target.entryRef, sourceInstanceId: target.sourceInstanceId };
  const latestReview = React.useRef({ request: reviewRequest, press });
  latestReview.current = { request: reviewRequest, press };
  const reviewHandle = React.useMemo(() => ({
    start: () => { const { request, press: run } = latestReview.current; if (request !== null) run(request); },
  }), []);
  const takeReturnedReview = props.takeReturnedReview;
  React.useEffect(() => {
    const { request, press: start } = latestReview.current;
    if (request !== null && takeReturnedReview?.()) start(request);
  }, [reviewRequest?.action, reviewRequest?.entryRef, reviewRequest?.sourceInstanceId, takeReturnedReview]);
  const onReviewEntry = props.onReviewEntry;
  const reviewAvailable = reviewRequest !== null;
  React.useEffect(() => {
    if (onReviewEntry === undefined) return undefined;
    onReviewEntry(reviewAvailable ? reviewHandle : null);
    return () => onReviewEntry(null);
  }, [reviewAvailable, reviewHandle, onReviewEntry]);

  const paneMenu = React.useContext(TriagePaneMenuContext);

  // No selection is a stated refusal, never a fallback to the focused or first
  // row: a control here would start a Session from whichever row a keyboard
  // cursor happened to be parked on.
  if (target.kind === 'refused') {
    return (
      <Status
        tone="muted"
        labelKey="plugins.triage.surface.session.noSelection"
        label={NO_SELECTION_COPY}
      />
    );
  }

  const entryRef = target.entryRef;
  const sourceInstanceId = target.sourceInstanceId;
  // Read from the action's own declared mode rather than from the subject: an
  // action needs a prepared workspace because it SAID so, and a subject that
  // happens to be a pull request is not by itself a claim about preparation.
  const primaryActionId = props.hideStart ? null : readTriagePrimaryActionIdV1(offered, reviewPreparation, { workflowSubject, viewerIsAuthor });
  const primary = props.hideStart ? null : readTriageEntryPrimaryActionV1(offered, reviewPreparation, workflowSubject, viewerIsAuthor);
  // The primary keeps its place and press; only its emphasis yields where the fix is not what the entry asks for.
  const decisionFirst = props.agentAtWork === true || (reviewWork !== null && reviewWork !== 'fix')
    || (nothingFound && primary !== null && readTriageActionIntentV1(primary) === 'fix');
  // Errors keep Investigate primary and expose Fix beside it.
  const asking = (workflowSubject === 'errorIssue' ? secondaryFix : null)
    ?? offered.find((action) => action !== primary && readTriageActionIntentV1(action) === 'ask') ?? null;
  // The pinned band's one rule (DESIGN-F 1115 g): the primary keeps its word. When the band cannot hold the primary,
  // Ask and ⋯ at their own widths, Ask yields into ⋯ (its first row); it comes back once the band has that width again.
  const askYields = props.headActionPlace !== undefined
    || isWorked && asking !== null || compact && asking !== null && bandNeed !== null && bandRoom !== null && bandRoom < bandNeed;
  const beside = askYields ? null : asking;
  const overflowActions = [
    ...(askYields && asking !== null ? [asking] : []),
    // While the failed-check route leads, the ordinary Fix would leave out the check evidence.
    ...offered.filter((action) => (action !== primary || (props.startWithheld !== true && (leadInstead !== undefined || checkFix !== null)))
      && action !== asking && !(checkFixLeads && readTriageActionIntentV1(action) === 'fix')),
  ];
  // Measured from the band's own layout, never from a guessed breakpoint: the primary's words, the agent it names and
  // the locale all change the width the row needs. The controls are drawn at their own widths while Ask is beside the
  // primary, so their width is what the band needs; once Ask has yielded they may shrink again (the primary's "…").
  const fitBand = (room: number, needed: number) => {
    if (compact && asking !== null && !askYields && room > 0 && needed > room) setBandNeed(needed);
  };
  const onBandRoom = (event: LayoutChangeEvent) => {
    const room = event.nativeEvent.layout.width;
    setBandRoom(room);
    fitBand(room, bandControlsWidth.current);
  };
  const onBandControls = (event: LayoutChangeEvent) => {
    if (askYields) return;
    bandControlsWidth.current = event.nativeEvent.layout.width;
    fitBand(bandRoom ?? 0, bandControlsWidth.current);
  };
  const extraItems = [...(props.overflowItems ?? []), ...(paneMenu?.items ?? []).map((item): TriageEntryOverflowItemV1 => ({
    ...item, icon: 'pin', onPress: () => paneMenu?.onSelect(item.id),
  }))];
  // The same draft Start opens; where Start isn't offered, the question that changes nothing.
  const investigateAction = props.investigate === undefined ? null
    : props.startWithheld === true || agentRequest === null ? asking : agentRequest.action;
  // Make task is a rarer action than Ask, so it is always a row of ⋯. On a phone the source's write is one too; a
  // write with several methods keeps them as one group.
  const write = compact || props.headActionPlace !== undefined ? props.sourceWrite : undefined;
  const writeBlocked = write === undefined ? false
    : checkFix !== null || write.pending || write.reading === true || write.disabledReason !== null || (write.methods !== undefined && write.methods.length === 0);
  const writeMethods = write?.methods !== undefined && write.methods.length > 1 && !writeBlocked ? write.methods : null;
  const writeShown = write !== undefined && !triageSourceWriteReplacedByNativeStateV1(write);
  const headReopen = props.headReopen;
  const hasOverflow = headReopen !== undefined || checkFix?.chooseAnother !== undefined || overflowActions.length > 0 || investigateAction !== null || extraItems.length > 0 || mergeChoices !== null
    || props.taskDraft !== undefined || writeShown;
  // The reason a control cannot start sits with that control: under the row when a blocked action is in sight,
  // as the subtitle of its own menu row when it waits behind More, so the row never says "cannot" beside an action
  // that can.
  const isBlocked = (action: TriageActionV1 | null) => action !== null && isTriageActionBlockedV1(action, reviewPreparation);
  // Only a source that can never prepare a workspace owes the reader that sentence; a read still pending says nothing.
  const sourceCannotPrepare = reviewPreparation === 'unsupported';
  const blockedInRow = sourceCannotPrepare && ((checkFix === null && isBlocked(primary)) || isBlocked(beside));
  const preparationReasonLabel = text('plugins.triage.surface.session.preparationUnsupported', NO_PREPARATION_COPY);
  const retryLabel = text('plugins.triage.surface.actions.retry', 'Retry');
  const preparationReason = (
    <Status
      tone="muted"
      labelKey="plugins.triage.surface.session.preparationUnsupported"
      label={NO_PREPARATION_COPY}
    />
  );
  // A renamed control shows the person's own words in every locale; a still-shipped one keeps its translation.
  // `titleKey` is therefore resolved from the record, never stored in it.
  const button = (action: TriageActionV1, onPress: (request: TriageEntryActionRequestV1) => void, label?: string,
    glyph?: 'chat') => (
    <TriageEntryActionButton
      key={action.actionId}
      action={action}
      entryRef={entryRef}
      sourceInstanceId={sourceInstanceId}
      blocked={isTriageActionBlockedV1(action, reviewPreparation) || (props.onlyFix === true && startChoices.defaultTarget.status === 'loading')}
      disabledReason={readLaunchDisabledReason(action, startDisabledReason)}
      primary={action.actionId === primaryActionId && !decisionFirst}
      withoutRepository={props.withoutRepository === true}
      singleLine={compact && action === primary}
      {...(glyph === undefined ? {} : { glyph })}
      {...(startingActionId === action.actionId ? { busy: true } : {})}
      {...(label === undefined ? {} : { label })}
      onPress={onPress}
    />
  );
  const moreLabel = text('plugins.triage.surface.detail.moreActions', 'More actions');
  const actionItemId = (action: TriageActionV1) => `${ACTION_ITEM_PREFIX}${action.actionId}`;
  // The Start split (lab t1 `tasks-start`): the primary agent action can also go to the agent and machine the
  // reader chooses, or to a Session already running. Same action, same controller; only the destination differs.
  // The split stands from first paint, pending while the entry's preparation or its default agent is still being
  // read, so the row never swaps one button for another as they land (only a source that can never prepare falls back).
  const startDestinations = primary !== null && primary.target.kind === 'agent' && !(sourceCannotPrepare && isBlocked(primary));
  const startPending = primary !== null && (isBlocked(primary) || startChoices.defaultTarget.status === 'loading');
  const startTarget = startChoices.defaultTarget.status === 'ready' ? startChoices.defaultTarget : null;
  const primaryWords = primary === null ? '' : (() => {
    const key = readTriageActionTitleKeyV1(primary);
    if (props.withoutRepository === true && key !== null && primary.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1) {
      return text('plugins.triage.surface.actions.start', 'Start');
    }
    return key === null ? primary.label : text(key, primary.label);
  })();
  // While this entry's own default settles, the last settled agent for the same action holds the label's width.
  const agentLabel = startTarget?.agent?.label ?? startChoices.settlingAgentLabel;
  const startWithLabel = agentLabel === undefined ? undefined
    : text('plugins.triage.surface.actions.withAgent', '{action} with {agent}', { action: primaryWords, agent: agentLabel });
  const sendMenuAction: PluginUiActionBinding<string> | undefined =
    primary === null || sendControl === undefined ? undefined : {
      action: TRIAGE_SESSION_HANDOFF_ACTION_REF_V1,
      prepare: (_id, options) => prepareSend({ action: primary, entryRef, sourceInstanceId }, options),
      // The detail region presents uncertainty, and declining confirmation settles without a notice (N27).
      onSettled: (execution) => {
        const outcome = projectPluginActionControlExecutionV1(execution, text);
        const settled = sendControl.onSettled(execution);
        return outcome.status === 'outcomeUnknown' || isPluginActionConfirmationDeclined(outcome) ? true : settled;
      },
    };
  const primaryDisabledReason = readLaunchDisabledReason(primary, startDisabledReason);
  const startDestinationItems = [
    ...(sendControl === undefined ? [] : [{ id: EXISTING_SESSION_ITEM_ID, icon: 'chat' as const, action: sendMenuAction,
      ...disabledLaunchItem(primaryDisabledReason),
      label: text('plugins.triage.surface.actions.sendToSession', 'Send to a Session…') }]),
    ...(props.onLinkOnly === undefined ? [] : [{ id: LINK_ONLY_ITEM_ID, icon: 'link' as const,
      label: text('plugins.triage.surface.actions.linkOnly', 'Only link it…') }]),
  ];
  const startGroups = [...(props.onLinkTask === undefined ? [] : [{
    id: 'triage-start:task',
    accessibilityLabel: text('plugins.triage.tasks.column.task', 'Task'),
    items: [{ id: LINK_TASK_ITEM_ID, icon: 'task' as const, label: text('plugins.triage.surface.actions.linkTask', 'Link to a Task…') }],
  }]), ...(props.onWorkOnOwn === undefined ? [] : [{
    id: 'triage-start:private',
    // One choice that says it all by itself.
    showLabel: false,
    accessibilityLabel: text('plugins.triage.surface.actions.workOnOwn', 'Work on my own…'),
    items: [{ id: WORK_ON_OWN_ITEM_ID, icon: 'locked' as const, label: text('plugins.triage.surface.actions.workOnOwn', 'Work on my own…') }],
  }])];
  const launchPrimary = (launchMode: TriageActionLaunchModeV1) => {
    if (primary === null) return;
    const request = { action: primary, entryRef, sourceInstanceId, launchMode };
    // Start now uses the one matching folder as the button does.
    if (launchMode === 'start') pressButton(request); else press(request);
  };
  // A start runs with nobody at the keyboard, so an action that names no task can only open the composer.
  const startUnavailable = primary === null || applyTriageActionLaunchModeV1(primary, 'start') !== null ? undefined
    : text('plugins.triage.surface.actions.startNeedsTask', 'This action names no task, so it opens the composer.');
  const secondaryAgent = secondaryFix?.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1
    && secondaryFixChoices.defaultTarget.status === 'ready' ? secondaryFixChoices.defaultTarget.agent?.label : undefined;
  const secondaryTitleKey = secondaryFix === null ? null : readTriageActionTitleKeyV1(secondaryFix);
  const secondaryLabel = secondaryAgent === undefined || secondaryFix === null ? undefined
    : text('plugins.triage.surface.actions.withAgent', '{action} with {agent}', {
      action: secondaryTitleKey === null ? secondaryFix.label : text(secondaryTitleKey, secondaryFix.label), agent: secondaryAgent,
    });
  const actionMenuItem = (action: TriageActionV1) => {
    const titleKey = readTriageActionTitleKeyV1(action);
    const blocked = isTriageActionBlockedV1(action, reviewPreparation);
    const starts = props.withoutRepository === true && titleKey !== null && action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1;
    return {
      id: actionItemId(action),
      ...(readTriageActionIntentV1(action) === 'ask' ? { icon: 'chat' as const } : {}),
      label: (workflowSubject === 'errorIssue' && action === secondaryFix ? secondaryLabel : undefined)
        ?? (starts ? text('plugins.triage.surface.actions.start', 'Start')
          : titleKey === null ? action.label : text(titleKey, action.label)),
      ...(blocked ? { disabled: true } : {}),
      ...disabledLaunchItem(readLaunchDisabledReason(action, startDisabledReason)),
      ...(blocked && sourceCannotPrepare ? { subtitle: preparationReasonLabel } : {}),
    };
  };
  const extraMenuItem = (item: TriageEntryOverflowItemV1) => ({
    id: `${EXTRA_ITEM_PREFIX}${item.id}`,
    ...(item.icon === undefined ? {} : { icon: item.icon }),
    ...('action' in item ? { action: item.action } : {}),
    label: item.label,
    ...(item.subtitle === undefined ? {} : { subtitle: item.subtitle }),
    ...(item.disabled === true ? { disabled: true } : {}),
  });
  const menuItems = [
    ...(headReopen === undefined ? [] : [extraMenuItem(headReopen)]),
    // Ask that left the band is the menu's first row: it is still the one quiet question beside the primary.
    ...(askYields && asking !== null ? [actionMenuItem(asking)] : []),
    // While a failed check leads, the line under the row opens the same rows.
    ...(mergeChoices === null || checkFix !== null ? [] : mergeChoices.readinessItems),
    ...(!writeShown || write === undefined || writeMethods !== null ? [] : [createTriageSourceWriteMenuItem(write, {
      id: `${SOURCE_WRITE_ITEM_PREFIX}write`,
      label: write.methods?.length === 1 && !writeBlocked ? write.methods[0]!.title : write.title,
      ...(writeBlocked ? { disabled: true } : {}),
      ...(write.disabledReason == null ? {} : { subtitle: write.disabledReason }),
    }, write.methods?.[0]?.id)]),
    // The source's re-read stays with its write: the row right under it, never a line under the band.
    ...(!writeShown || write?.retry === undefined || write.disabledReason == null ? [] : [{
      id: `${SOURCE_WRITE_ITEM_PREFIX}retry`, label: retryLabel,
    }]),
    ...(props.taskDraft !== undefined ? [{
      id: MAKE_TASK_ITEM_ID, label: makeTask.label, ...(makeTask.busy ? { disabled: true } : {}),
    }] : []),
    ...(checkFix?.chooseAnother === undefined ? [] : [{ id: FIX_WITH_ANOTHER_ITEM_ID,
      label: text('plugins.triage.surface.checkFix.another', 'Fix with another Agent…') }]),
    ...overflowActions.filter((action) => action !== asking).map(actionMenuItem),
    ...(investigateAction === null || props.investigate === undefined ? [] : [{
      id: INVESTIGATE_ITEM_ID, icon: 'preview' as const, label: props.investigate.label,
      ...disabledLaunchItem(readLaunchDisabledReason(investigateAction, startDisabledReason)),
    }]),
    ...extraItems.filter((item) => item.apart !== true).map(extraMenuItem),
    ...(mergeChoices === null ? [] : mergeChoices.items),
  ];
  // The source's merge alternatives follow the entry's own actions in the same ⋯; a merge method choice keeps its group.
  const menuGroups = [
    ...(writeMethods === null || write === undefined ? [] : [{
      id: `${SOURCE_WRITE_ITEM_PREFIX}methods`,
      accessibilityLabel: write.title,
      items: writeMethods.map((method) => createTriageSourceWriteMenuItem(write, {
        id: `${SOURCE_WRITE_ITEM_PREFIX}method:${method.id}`,
        label: method.title,
      }, method.id)),
    }]),
    ...(mergeChoices === null ? [] : mergeChoices.groups),
    ...extraItems.filter((item) => item.apart === true).map((item) => ({
      id: `${EXTRA_ITEM_PREFIX}${item.id}:apart`, showLabel: false, accessibilityLabel: item.label, items: [extraMenuItem(item)],
    })),
  ];
  const selectMenuItem = (id: string) => {
    if (id !== TRIAGE_MERGE_MESSAGE_ITEM_ID_V1) setMoreOpen(false);
    // A row of ⋯ is its own press: no button in the row says it is starting.
    setPressedActionId(null);
    if (id === MAKE_TASK_ITEM_ID) { void makeTask.run(); return; }
    if (id === INVESTIGATE_ITEM_ID) {
      if (investigateAction !== null && props.investigate !== undefined) press({ action: investigateAction, entryRef, sourceInstanceId,
        launchMode: 'review', openingText: props.investigate.words });
      return;
    }
    if (id === FIX_WITH_ANOTHER_ITEM_ID) { void checkFix?.chooseAnother?.(); return; }
    if (id === `${SOURCE_WRITE_ITEM_PREFIX}retry`) { void write?.retry?.(); return; }
    if (write !== undefined && id.startsWith(SOURCE_WRITE_ITEM_PREFIX)) {
      const method = id.startsWith(`${SOURCE_WRITE_ITEM_PREFIX}method:`) ? id.slice(`${SOURCE_WRITE_ITEM_PREFIX}method:`.length)
        : write.methods?.length === 1 ? write.methods[0]!.id : undefined;
      void (method === undefined ? write.execute() : write.execute(method));
      return;
    }
    if (mergeChoices !== null && mergeChoices.run(id)) return;
    const action = overflowActions.find((candidate) => actionItemId(candidate) === id);
    if (action !== undefined) {
      if (workflowSubject === 'errorIssue' && action === secondaryFix) pressButton({ action, entryRef, sourceInstanceId });
      else press({ action, entryRef, sourceInstanceId });
      return;
    }
    const extra = headReopen !== undefined && `${EXTRA_ITEM_PREFIX}${headReopen.id}` === id
      ? headReopen : extraItems.find((item) => `${EXTRA_ITEM_PREFIX}${item.id}` === id);
    if (extra !== undefined && 'onPress' in extra) extra.onPress();
  };

  // Until it is known who made the change, the button names the Agent the row's own Fix already named.
  const expectedAgent = primary !== null && readTriageActionIntentV1(primary) === 'fix' ? agentLabel : undefined;
  const fixLead = checkFix === null || !checkFixLeads ? null : <TriageFailedCheckFixButton control={checkFix} expectedAgent={expectedAgent} />;
  const primaryControl = checkFix !== null ? (
    compact && fixLead !== null ? <Stack style={COMPACT_LEAD_STYLE_V1}><PinnedLeadAction>{fixLead}</PinnedLeadAction></Stack> : fixLead
  ) : (
    <>
      {leadInstead !== undefined ? (compact && leadInstead !== null
        ? <Stack style={COMPACT_LEAD_STYLE_V1}><PinnedLeadAction>{leadInstead}</PinnedLeadAction></Stack> : leadInstead) : primary === null ? null : !startDestinations ? (
        compact ? <Stack style={COMPACT_PRIMARY_STYLE_V1}>{button(primary, pressButton)}</Stack> : button(primary, pressButton)
      ) : (
        // One control with two presses (lab c7/t1, owner ruling 2026-11-07): the action in its own launch mode,
        // and on its chevron the other launch, editing it, and the Sessions it can be sent to.
        <AgentActionButton
          title={startWithLabel ?? primaryWords}
          actionName={primaryWords}
          launchMode={readTriageActionLaunchModeV1(primary)}
          launchDisabledReason={primaryDisabledReason}
          {...(decisionFirst ? { emphasis: 'secondary' as const } : {})}
          {...(startUnavailable === undefined ? {} : { startUnavailableReason: startUnavailable })}
          compact={compact}
          pending={startPending || startingActionId === primary.actionId}
          destinations={startDestinationItems}
          groups={startGroups}
          onLaunch={launchPrimary}
          {...(primary.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1
            ? { onPress: () => pressButton({ action: primary, entryRef, sourceInstanceId }) }
            : {})}
          onSelectDestination={(id) => {
            if (id === LINK_ONLY_ITEM_ID) props.onLinkOnly?.();
            if (id === LINK_TASK_ITEM_ID) props.onLinkTask?.();
            if (id === WORK_ON_OWN_ITEM_ID) props.onWorkOnOwn?.();
            if (id === START_BY_ITSELF_ITEM_ID) props.onStartByItself?.();
          }}
          {...(props.onEditAction === undefined ? {} : { onEdit: () => { props.onEditAction?.(primary.actionId); } })}
          {...(props.onStartByItself === undefined || primary.actionId !== TRIAGE_DEFAULT_FIX_ACTION_ID_V1 ? {} : { editDestinations: [{
            id: START_BY_ITSELF_ITEM_ID, icon: 'robot' as const,
            label: text('plugins.triage.surface.actions.startByItself', 'Start by itself…'),
            subtitle: text('plugins.triage.surface.actions.startByItselfWhen', 'When an issue is given to you'),
          }] })}
        />
      )}
    </>
  );
  const besideLabel = beside === secondaryFix ? secondaryLabel : undefined;
  const besideButton = beside === null ? null : button(beside, pressButton, besideLabel,
    // The question's sign belongs to Ask; Fix beside Investigate keeps its word.
    compact && beside !== secondaryFix ? 'chat' : undefined);
  const askControl = compact && besideButton !== null ? <Stack style={COMPACT_KEEP_STYLE_V1}>{besideButton}</Stack> : besideButton;
  const moreControl = (
    <>
      {hasOverflow ? (
        <Menu
          open={moreOpen}
          onOpenChange={setMoreOpen}
          trigger={moreLabel}
          triggerIcon="more"
          triggerAccessibilityLabel={moreLabel}
          items={menuItems}
          {...(menuGroups.length === 0 ? {} : { groups: [...menuGroups], showGroupLabels: true })}
          {...(mergeChoices?.explanation == null ? {} : { sheet: { title: moreLabel, footer: mergeChoices.explanation } })}
          onSelect={selectMenuItem}
        />
      ) : null}
    </>
  );
  const headActionPlace = props.headActionPlace;
  // The wide row is the house header order (UI refinements 2026-11-23 08:22Z): Ask, then the primary, and "…" anchored on
  // the trailing edge, at the same x on every page. The primary names its Agent from first paint (the surface context's
  // preferred Agent), so nothing moves when the catalog read lands. The pinned phone band keeps the primary first: there
  // it holds its word and Ask yields into ⋯ by the band's own measured room.
  const controls = (
    <>
      {compact ? primaryControl : askControl}
      {compact ? askControl : primaryControl}
      {compact ? moreControl : null}
      {/* The source's own write follows the row's actions. It arrives with the source's body, after the row has painted,
          so in this place it joins the row without moving anything already there. */}
      {props.sourceWrite === undefined || (compact && writeShown)
        // While the Agent has the failed check there is nothing to press here. The source's own queue or auto-merge stays.
        || (checkFix !== null && !checkFixLeads && !triageSourceWriteReplacedByNativeStateV1(props.sourceWrite)) ? null
        : <TriageSourceWriteCluster write={props.sourceWrite} sourceLabel={props.sourceLabel} choices="host" held={checkFix !== null} />}
    </>
  );

  const startRefusal = visibleRefusal?.kind === 'catalogUnavailable' || visibleRefusal?.kind === 'unavailable'
    ? visibleRefusal : null;
  const catalogNotice = props.onRetryCatalog === undefined && startRefusal === null ? null : (
    <Status
      tone="warning"
      {...(startRefusal === null ? {
        labelKey: 'plugins.triage.surface.actions.readFailed',
        label: 'Saved actions could not be read.',
      } : {
        labelKey: 'plugins.triage.surface.actions.startUnavailable',
        label: 'Happier cannot reach your account right now, so this action cannot start. Try again in a moment.',
      })}
      action={props.onRetryCatalog === undefined ? undefined : (
        <Button titleKey="plugins.triage.surface.actions.retry" title="Retry"
          accessibilityLabel={`${retryLabel}: ${text('plugins.triage.surface.actions.title', 'Actions')}`}
          variant="plain" size="small" onPress={props.onRetryCatalog} />
      )}
    />
  );
  const refusalNotice = visibleRefusal?.kind === 'severalTasks' ? (
    <TriageTaskChoicesNotice tasks={visibleRefusal.tasks} />
  ) : visibleRefusal?.kind === 'missing' ? (
    <Status
      tone="warning"
      labelKey="plugins.triage.surface.actions.noLongerAvailable"
      label="That action is no longer available for this entry."
    />
  ) : startRefusal?.failure === undefined ? null : (
    <ActionFailureDetails code={startRefusal.failure.code} details={startRefusal.failure.data}
      requestId={readPluginErrorRequestIdV1(startRefusal.failure)} showReason={false} />
  );
  const notices = <>{catalogNotice}{refusalNotice}</>;
  if (props.onlyFix) {
    return <Stack gap="small">
      <Row>{isWorked ? leadInstead : primary === null || props.startWithheld ? null : button(primary, pressButton, startWithLabel)}</Row>
      {notices}
      {blockedInRow ? preparationReason : null}
    </Stack>;
  }

  // Facts first, the verbs at the far end of the eye's path (polish-1130 §2): Ask, the primary, then "…" on the trailing
  // edge at the same x on every page.
  const verbs = (
    <Row gap="small" align="center" style={fieldOpen ? VERBS_HIDDEN_STYLE_V1 : VERBS_STYLE_V1} testID={TRIAGE_ACTION_ROW_VERBS_TEST_ID_V1}>
      {controls}
      {hasOverflow ? moreControl : null}
    </Row>
  );
  return (
    <Stack gap="small">
      {headActionPlace === undefined ? null : <TriageEntryActionHeadPublisher place={headActionPlace}>
        {/* The head stays taken even when the menu is empty. */}
        <>{hasOverflow && !fieldOpen ? moreControl : null}</>
      </TriageEntryActionHeadPublisher>}
      {headActionPlace === undefined ? <Row gap="small" align="center" wrap={!compact}>
        {props.leading === undefined ? null : compact ? props.leading(null) : (
          // The entry's state and properties end their first line with the verbs, so the verbs keep its far end
          // however many pills there are and later pills wrap from the first pill's edge (round 2, decision 13).
          <Row gap="small" align="flex-start" style={LEADING_STYLE_V1} testID={TRIAGE_ACTION_ROW_LEADING_TEST_ID_V1}>
            {props.leading(verbs)}
          </Row>
        )}
        {compact ? (
          <Row grow gap="small" align="center" onLayout={onBandRoom} testID={TRIAGE_ACTION_BAND_ROOM_TEST_ID_V1}>
            <Row gap="small" align="center" onLayout={onBandControls} testID={TRIAGE_ACTION_BAND_CONTROLS_TEST_ID_V1}
              style={{ ...(asking !== null && !askYields ? COMPACT_BAND_OWN_WIDTH_STYLE_V1 : COMPACT_BAND_SHRINK_STYLE_V1),
                ...(leadInstead == null && !checkFixLeads ? {} : COMPACT_BAND_LEAD_STYLE_V1) }}>
              {controls}
            </Row>
          </Row>
        ) : props.leading === undefined ? verbs : null}
      </Row> : null}
      {checkFix === null ? null : (
        <Row gap="small" align="center" wrap>
          {/* A phone says what is left with the entry's facts, up in the page. */}
          {compact || props.sourceWrite === undefined ? null
            : <TriageFailedCheckReadiness write={props.sourceWrite} sourceLabel={props.sourceLabel} expectedAgent={expectedAgent} />}
          <TriageFailedCheckFixLine control={checkFix} startDisabledReason={startDisabledReason} />
        </Row>
      )}
      {notices}
      {blockedInRow ? preparationReason : null}
      {/* Why the source's write cannot run, said quietly beside the disabled control's row, never a dead button. The
          readiness line that explains it elsewhere lives behind this row's ⋯ here, so only a native state line (a
          queue, auto-merge, which replaces the button) already says it. */}
      {/* On a phone the write is a row of ⋯, which carries this reason (and its re-read) itself. */}
      {props.sourceWrite?.disabledReason == null || props.sourceWrite.reading === true || writeShown
        || (checkFix !== null && props.sourceWrite.retry === undefined)
        || triageSourceWriteReplacedByNativeStateV1(props.sourceWrite) ? null : (
        <Row gap="small" align="center" wrap>
          <Status tone="muted" label={props.sourceWrite.disabledReason} />
          {props.sourceWrite.retry === undefined ? null : (
            <Button title={retryLabel} variant="plain" size="small" onPress={() => { void props.sourceWrite?.retry?.(); }} />
          )}
        </Row>
      )}
      {props.sourceWrite?.feedback == null ? null : props.sourceWrite.feedback}
    </Stack>
  );
}


function readLaunchDisabledReason(action: TriageActionV1 | null, reason: string | undefined): string | undefined {
  return action?.target.kind === 'agent' && readTriageActionIntentV1(action) !== 'ask' ? reason : undefined;
}

function disabledLaunchItem(disabledReason: string | undefined) {
  return disabledReason === undefined ? {} : { disabled: true, disabledReason };
}

const COMPACT_PRIMARY_STYLE_V1 = Object.freeze({ flexShrink: 1, minWidth: 0 });
/** A job's own start takes the room the other controls leave (lab 13-2 phone). */
const COMPACT_LEAD_STYLE_V1 = Object.freeze({ flexGrow: 1, flexShrink: 1, minWidth: 0 });
const COMPACT_BAND_LEAD_STYLE_V1 = Object.freeze({ flexGrow: 1 });
/**
 * In the pinned phone band Ask is the chat glyph, named "Ask" (lab merged-detail-pr phone; owner 2026-11-11). It keeps
 * its own width; where the band cannot hold it beside the primary's whole word, it is a row of ⋯ instead.
 */
const COMPACT_KEEP_STYLE_V1 = Object.freeze({ flexShrink: 0 });
/** While Ask stands beside the primary, the band's controls take their own widths, so the band can tell whether they fit. */
const COMPACT_BAND_OWN_WIDTH_STYLE_V1 = Object.freeze({ flexShrink: 0 });
/** With nothing left to yield, the primary gives up width last and ends in "…". */
const COMPACT_BAND_SHRINK_STYLE_V1 = Object.freeze({ flexShrink: 1, minWidth: 0 });

/** The pinned band's room and its controls, by the layouts that decide whether Ask yields into ⋯. */
export const TRIAGE_ACTION_BAND_ROOM_TEST_ID_V1 = 'triage-action-band-room';
export const TRIAGE_ACTION_BAND_CONTROLS_TEST_ID_V1 = 'triage-action-band-controls';

/** The verbs stand at the far end of the action row, after the entry's state and properties. */
const VERBS_STYLE_V1 = Object.freeze({ marginLeft: 'auto' as const, justifyContent: 'flex-end' as const, flexShrink: 0,
  alignSelf: 'flex-start' as const });
/** Hidden, not taken out: the verb that opened the field gets the focus back when it closes. */
const VERBS_HIDDEN_STYLE_V1 = Object.freeze({ ...VERBS_STYLE_V1, display: 'none' as const });
/** The state and properties: whatever the verbs leave, never pushing them to a line of their own. */
const LEADING_STYLE_V1 = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 });
export const TRIAGE_ACTION_ROW_LEADING_TEST_ID_V1 = 'triage-action-row-leading';
/** The action row's verbs (Ask, the primary, "…"), apart from the entry's state and properties that lead the row. */
export const TRIAGE_ACTION_ROW_VERBS_TEST_ID_V1 = 'triage-action-row-verbs';

/** The action that leads the row. With nothing pressable, the first offered action still leads, disabled, beside the reason it cannot start. */
function readTriageEntryPrimaryActionV1(
  offered: readonly TriageActionV1[],
  reviewPreparation: TriageReviewPreparationV1,
  workflowSubject: TriageSourceWorkflowSubjectV1,
  viewerIsAuthor: boolean,
): TriageActionV1 | null {
  const primaryActionId = readTriagePrimaryActionIdV1(offered, reviewPreparation, { workflowSubject, viewerIsAuthor });
  return offered.find((action) => action.actionId === primaryActionId) ?? offered[0] ?? null;
}
