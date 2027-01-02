import * as React from 'react';
import type { WorkflowStarterExampleSelection } from '@happier-dev/protocol/workflows/builtins/examples';
import { removeWorkflowStepInputV1 } from '@happier-dev/protocol/workflows/workflowComposerDocumentV1';
import { Platform, View } from 'react-native';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';

import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import type { WorkflowAuthoringComposerCustody } from '@/components/sessions/authoring/authoringComposerCustody';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import type {
  WorkflowBlock,
  WorkflowRepetition,
  WorkflowStep,
} from '@happier-dev/protocol/workflows/workflowV1';

import {
  workflowIssuesForBlock,
  type WorkflowDraftValidation,
} from '@/sync/domains/workflows/workflowAuthoring';
import {
  collectWorkflowFieldIssueTexts,
  formatWorkflowIssueText,
} from './workflowIssueText';
import {
  withWorkflowAuthoringEngine,
  withWorkflowAuthoringEngineFields,
} from '@/sync/domains/workflows/workflowAuthoringEngineSelection';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import {
  collectWorkflowBlockIds,
  createWorkflowParallelBranch,
  insertWorkflowBlock,
  moveWorkflowBlock,
  setWorkflowStepExecutionField,
  setWorkflowBlockName,
  setWorkflowParallelBranchName,
  supportsWorkflowFailureHandler,
  updateWorkflowBlock,
  workflowListOwnerId,
  type WorkflowBlockListRef,
  type WorkflowBlockRemoval,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import {
  insertWorkflowEditorBlock,
  type WorkflowEditorDraft,
} from '@/sync/domains/workflows/workflowEditorDraft';

import {
  WorkflowAddBlockMenu,
  type WorkflowAddBlockOffers,
  type WorkflowAddBlockRequest,
} from './WorkflowAddBlockMenu';
import { buildCheckFirstSugar } from './checkFirstSugar';
import { WorkflowActionBlockEditor } from './WorkflowActionBlockEditor';
import { WorkflowCodeFinishBlockEditor } from './WorkflowCodeFinishBlockEditor';
import { WorkflowNestedWorkflowBlockEditor } from './WorkflowNestedWorkflowBlockEditor';
import { WorkflowWaitBlockEditor } from './WorkflowWaitBlockEditor';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import {
  addWorkflowFailureStepsActions,
  copyWorkflowBlockYamlAction,
  duplicateWorkflowBlockAction,
  removeWorkflowBlockAction,
  workflowFailureSteps,
  type WorkflowBlockEditActionContext,
} from './workflowBlockEditActions';
import { WorkflowGroupEditor } from './WorkflowGroupEditor';
import { WorkflowLoopEditor, workflowLoopEndsOnItsSteps } from './WorkflowLoopEditor';
import { WorkflowStepEditor } from './WorkflowStepEditor';
import { withoutWorkflowStepEngine } from './WorkflowStepInspector';
import {
  resolveWorkflowUnnamedHeading,
  workflowBlockCardName,
  workflowBlockReferenceLabel,
  readWorkflowPromptPreview,
} from '@/sync/domains/workflows/workflowBlockLabel';
import { listWorkflowBlockOrdinalsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import type { WorkflowSessionDrop } from './WorkflowStepSessionDropZone';
import {
  formatWorkflowConditionSentence,
  resolveWorkflowConditionHeadline,
  resolveWorkflowConditionProse,
} from '../presentation/workflowConditionPresentation';
import {
  WorkflowContainerBody,
  WorkflowContainerLane,
  WorkflowContainerOptionsControl,
  WorkflowEndListFrame,
  WorkflowSpineSegment,
  type WorkflowSpineReach,
} from './WorkflowContainerBody';
import { WorkflowReferenceSentence } from './WorkflowStepDataEditor';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '@/components/workflows/presentation/workflowBlockKindGlyph';

import {
  WorkflowBlockConditionContext,
  WorkflowBlockHeading,
  type WorkflowBlockNameEditor,
} from './WorkflowBlockHeading';
import { LazyMountOnScreen } from '@/components/ui/performance/LazyMountOnScreen';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { WorkflowBlockSummary, WORKFLOW_SUMMARY_ROW_ESTIMATE } from './WorkflowBlockSummary';
import { WorkflowStepListCard } from './WorkflowStepListCard';
import {
  createWorkflowRowEngagement,
  useWorkflowRowReached,
  useWorkflowEditorRowsMountOnReach,
  type WorkflowRowEngagement,
} from './workflowRowEngagement';
import {
  useWorkflowDocumentGridStyles, WorkflowDocumentGridContext, workflowEditorStyles,
} from './workflowEditorStyles';
import type { WorkflowDocumentPresentation } from './workflowDocumentPresentation';
import { WorkflowAgentChangeTint } from './WorkflowAgentChangeTint';
import { WorkflowOpenStepAnchor } from './stepIo/WorkflowStepPaneHost';
import { WorkflowRunWhenCaption } from './WorkflowRunWhenConnector';
import {
  projectWorkflowActionRowPresentation,
  projectWorkflowStepRowPresentation,
  type WorkflowActionRowPresentation,
  type WorkflowStepRowPresentation,
} from './workflowActionRowPresentation';

export type {
  WorkflowDocumentPresentation,
  WorkflowDocumentStepSlots,
} from './workflowDocumentPresentation';

/**
 * The one recursive ordered block list.
 *
 * Root, parallel branches, loop bodies and conditional branches all render
 * through this component, so there is exactly one insertion, reorder, removal
 * and selection model rather than four editor implementations. It is fully
 * controlled: it holds no draft state and every mutation goes back out through
 * `onChange`.
 */

export type WorkflowBlockListEditorProps = Readonly<{
  draft: WorkflowEditorDraft;
  /** Live custody for multiple edits before React publishes the next rendered draft. */
  readDraft?: () => WorkflowEditorDraft;
  highlightedBlockIds?: readonly string[];
  openBlockId?: string | null;
  list: WorkflowBlockListRef;
  blocks: readonly WorkflowBlock[];
  depth: number;
  selectedBlockId: string | null;
  validation: WorkflowDraftValidation;
  /**
   * Where every prompt in this list addresses reference search, file search
   * and portable attachment pickers: a captured Session, or the exact Machine
   * and project folder the workflow already selected.
   */
  composerScope: AuthoringComposerScope;
  /**
   * The host's custody of every step document.
   *
   * This list is the thing that re-parents a block, so it cannot also be the
   * thing that owns the composer: it passes custody through to each row —
   * including through its own recursion — and never caches a document itself.
   */
  composerCustody: WorkflowAuthoringComposerCustody;
  onChange: WorkflowBlockEditActionContext['onChange'];
  onCommitChange?: () => void;
  onCopyBlockYaml?: (block: WorkflowBlock) => void;
  onSelect: (blockId: string | null) => void;
  /** Opens a block's Step options hung from the control that asked (`anchorRef`, where focus returns). */
  onCustomize: (
    blockId: string,
    anchorRef: React.RefObject<View | null>,
  ) => void;
  /**
   * A phone's List (lab wcv2 `canvas-authoring-390`): every step is one compact card that opens its Step page here,
   * and the List mounts no step editor of its own. Nested lists inherit it.
   */
  onOpenStep?: (
    blockId: string,
    anchorRef: React.RefObject<View | null>,
  ) => void;
  /** The web Session drop target for Agent steps (J19); absent where no drag source exists. */
  sessionDrop?: WorkflowSessionDrop;
  registerPromptRef?: (blockId: string, focus: (() => void) | null) => void;
  requestPromptFocus?: (blockId: string) => void;
  /**
   * The block whose prompt the author is editing: only that row mounts the live composer, every
   * other prompt shows its static picture until it is activated (`onRequestEditBlock`). Absent,
   * every prompt is live (a reading host). Nested lists inherit both.
   */
  editingBlockId?: string | null;
  onRequestEditBlock?: (blockId: string) => void;
  /**
   * Reports an exact removal so the page can offer an in-place Undo.
   *
   * The coordinate travels, not a whole-draft snapshot: restoring therefore
   * composes with anything edited afterwards instead of reverting it. Nested
   * lists inherit this through the same props spread, so one Undo owner
   * serves every depth.
   */
  onBlockRemoved?: (removal: WorkflowBlockRemoval) => void;
  /** Whole-example insertion belongs to the root draft, not a nested block-list scope. */
  onUseExample?: (example: WorkflowStarterExampleSelection) => void;
  /**
   * `false`: the host's own bar holds the root list's Add (a phone, lab P1), so the document
   * ends without a second, identical Add; Start from an example stays. Nested lists keep theirs.
   */
  rootAddRow?: boolean;
  /**
   * The root list's foot (the workflow's Result, round 1116): the spine runs on from the last block,
   * past the end row, to its mark. Nested lists ignore it.
   */
  rootFoot?: React.ReactNode;
  /**
   * The root list shows this one block's row and nothing else (no Add row, foot or note): the Sentence
   * view's one card (round 1116c). Selection, numbering and every edit stay this list's.
   */
  onlyBlockId?: string;
  /** `false`: that one block is an Agent step whose place already names it, so its card stands alone (a check's "Look into it"). */
  onlyBlockHeading?: false;
  /** Names the scope for the Add control's accessible hint. */
  scopeLabel?: string;
  /**
   * Editing (default) or the reading presentation 05's Steps tab and a
   * read-only workflow use (04 §4.11). Nested lists inherit it.
   */
  presentation?: WorkflowDocumentPresentation;
  /**
   * Whether step-level issue text is shown (B3): untouched fields stay
   * silent until an explicit Run or Save is refused. Nested lists inherit it.
   */
  revealIssues?: boolean;
  /** Options for an Action step's fields with an `optionsSourceId` (the canonical resolver). */
  resolveActionFieldOptions?: ResolveSessionActionFieldOptions;
  /** The host's Agent and model catalogs for each step's in-composer engine chip (04 §4.3). */
  authoringFacts?: SessionAuthoringControlFacts;
  /** This workflow's own reference, which a Run a workflow step cannot call. */
  currentWorkflowRef?: string | null;
  testIDPrefix?: string;
}>;

/**
 * The editor's one Add: inserts the block, selects it, and puts the caret in a new prompt. The list's own
 * Add row and inserters, and the Sentence view's "Add another step", all add through it.
 */
export function addWorkflowEditorBlock(params: Readonly<{
  draft: WorkflowEditorDraft;
  list: WorkflowBlockListRef;
  request: WorkflowAddBlockRequest;
  afterBlockId?: string;
  /** A canvas slot's place in the list; wins over `afterBlockId`. */
  index?: number;
  onChange: (next: WorkflowEditorDraft) => void;
  onSelect: (blockId: string | null) => void;
  requestPromptFocus?: (blockId: string) => void;
}>): void {
  if (params.request.kind === 'check_first') {
    const sugar = buildCheckFirstSugar(collectWorkflowBlockIds(params.draft));
    const sugarBlocks = sugar.blocks;
    let nextDraft = params.draft;
    let previousId = params.afterBlockId;
    for (let i = 0; i < sugarBlocks.length; i += 1) {
      const block = sugarBlocks[i]!;
      nextDraft = insertWorkflowBlock(nextDraft, {
        list: params.list,
        ...(params.index !== undefined
          ? { index: params.index + i }
          : previousId === undefined
            ? {}
            : { afterBlockId: previousId }),
        block,
      });
      previousId = block.id;
    }
    // The coordinator observes root producers; nested sugar remains ordinary blocks.
    if (params.list.kind === 'root' && nextDraft.observationFingerprint === undefined) {
      nextDraft = { ...nextDraft, observationFingerprint: sugar.observationFingerprint };
    }
    params.onChange(nextDraft);
    params.onSelect(sugarBlocks[0]?.id ?? null);
    return;
  }
  const insertion = insertWorkflowEditorBlock(params.draft, {
    request: params.request,
    list: params.list,
    ...(params.afterBlockId === undefined ? {} : { afterBlockId: params.afterBlockId }),
    ...(params.index === undefined ? {} : { index: params.index }),
  });
  params.onChange(insertion.draft);
  params.onSelect(insertion.block.id);
  if (insertion.block.kind === 'step' || insertion.block.kind === 'wait')
    params.requestPromptFocus?.(insertion.block.id);
}

/** The workflow's own top-level lists: its steps, and what runs once they are done. */
const WORKFLOW_END_LISTS = ['onRunFailure', 'alwaysAtEnd'] as const;
type WorkflowEndListKind = (typeof WORKFLOW_END_LISTS)[number];
const isTopLevelList = (list: WorkflowBlockListRef) =>
  list.kind === 'root' || list.kind === 'onRunFailure' || list.kind === 'alwaysAtEnd';

const WorkflowDocumentOrdinals = React.createContext<ReadonlyMap<string, string>>(new Map());

export function WorkflowBlockListEditor(
  props: WorkflowBlockListEditorProps,
): React.ReactElement {
  const { draft } = props;
  // One numbering for the whole document (lab E1): leaves 1…n in execution order, containers none.
  // The steps that run after the run are numbered after it, as the map numbers them.
  const visibleOrdinals = React.useMemo(
    () => listWorkflowBlockOrdinalsV1(workflowDefinitionInvocationBlocksV1({
      blocks: draft.blocks,
      ...(draft.onRunFailure === undefined ? {} : { onRunFailure: draft.onRunFailure }),
      ...(draft.alwaysAtEnd === undefined ? {} : { alwaysAtEnd: draft.alwaysAtEnd }),
    })),
    [draft.blocks, draft.onRunFailure, draft.alwaysAtEnd],
  );
  // The Sentence view's one card may be a step that runs after the run (C27): it is shown from its own list.
  const only = props.list.kind === 'root' ? props.onlyBlockId : undefined;
  const endList: WorkflowEndListKind | undefined = only === undefined || props.blocks.some((block) => block.id === only)
    ? undefined : WORKFLOW_END_LISTS.find((kind) => props.draft[kind]?.some((block) => block.id === only));
  return (
    <WorkflowDocumentOrdinals.Provider value={visibleOrdinals}>
      {endList === undefined ? <WorkflowBlockList {...props} />
        : <WorkflowBlockList {...props} list={{ kind: endList }} blocks={props.draft[endList] ?? []} />}
    </WorkflowDocumentOrdinals.Provider>
  );
}

function WorkflowBlockList(
  props: WorkflowBlockListEditorProps,
): React.ReactElement {
  const grid = useWorkflowDocumentGridStyles();
  const {
    draft,
    list,
    blocks,
    depth,
    selectedBlockId,
    validation,
    registerPromptRef,
    requestPromptFocus,
  } = props;
  const owner = React.useRef(props);
  owner.current = props;
  const preferredLanguage = usePreferredLanguage();
  const testIDPrefix = props.testIDPrefix ?? 'workflow-editor';
  const editable = props.presentation?.editable !== false;
  const add = props.presentation?.add;
  const takesStepAt = (index: number) => editable || add?.takes(list, index) === true;
  const slotsFor = props.presentation?.step;
  const stepsAsCards = props.onOpenStep !== undefined;
  const scopeLabel = props.scopeLabel ?? t('workflows.a11y.blockList');
  // Only a top-level list narrows to one block; nested lists (which inherit these props) keep every row.
  const onlyBlockId = isTopLevelList(props.list) ? props.onlyBlockId : undefined;
  const previousComposerScope = React.useRef<AuthoringComposerScope>(undefined);
  const composerScope = retainShallow(previousComposerScope.current, props.composerScope);
  previousComposerScope.current = composerScope;

  const visibleOrdinals = React.useContext(WorkflowDocumentOrdinals);
  const [actionPresentations] = React.useState(() => ({ current: new Map<string, WorkflowActionRowPresentation>() }));
  const nextActionPresentations = new Map<string, WorkflowActionRowPresentation>();
  const [stepPresentations] = React.useState(() => ({ current: new Map<string, WorkflowStepRowPresentation>() }));
  const nextStepPresentations = new Map<string, WorkflowStepRowPresentation>();
  for (const block of blocks) {
    if (block.kind === 'action') {
      nextActionPresentations.set(block.id, projectWorkflowActionRowPresentation(draft, block, validation,
        (editable || slotsFor?.(block.id)?.ownNew === 'whole') && props.revealIssues !== false, actionPresentations.current.get(block.id)));
      continue;
    }
    if (block.kind === 'step' && slotsFor === undefined && selectedBlockId !== block.id) {
      nextStepPresentations.set(block.id, projectWorkflowStepRowPresentation(draft, block, validation,
        stepPresentations.current.get(block.id)));
    }
  }
  actionPresentations.current = nextActionPresentations;
  stepPresentations.current = nextStepPresentations;

  const addBlock = React.useCallback(
    (request: WorkflowAddBlockRequest, afterBlockId?: string) => {
      const current = owner.current;
      addWorkflowEditorBlock({
        draft: current.readDraft?.() ?? current.draft,
        list: current.list,
        request,
        ...(afterBlockId === undefined ? {} : { afterBlockId }),
        onChange: current.onChange,
        onSelect: current.onSelect,
        requestPromptFocus: current.requestPromptFocus,
      });
    },
    [],
  );

  // On touch there is no hover: the inserters show while a block in this list is selected. Under a
  // precise pointer they show on hover or focus only, so a selection never leaves a hairline in
  // every gap of the document (DESIGN-4 P2).
  const selectedInList =
    selectedBlockId !== null &&
    blocks.some((block) => block.id === selectedBlockId);
  const touchPrimaryPointer = useHappierTouchPrimaryPointer(Platform.OS);
  const revealInserters = touchPrimaryPointer && selectedInList;
  // The row of this list a pointer or the keyboard reached last; only it (and its gaps) mounts the
  // controls an unreached summary row leaves out (PERF-WF3B).
  const [engagement] = React.useState(createWorkflowRowEngagement);

  // A leaf block's row is its card; a container's row spans its whole body, so only its own control anchors.
  const [cardRefs] = React.useState(() => ({ current: new Map<string, React.RefObject<View | null>>(),
   }));
  const cardRefFor = React.useCallback(
    (blockId: string): React.RefObject<View | null> => {
      const existing = cardRefs.current.get(blockId);
      if (existing !== undefined) return existing;
      const created: React.RefObject<View | null> = React.createRef<View>();
      cardRefs.current.set(blockId, created);
      return created;
    },
    [cardRefs],
  );

  const rowContext = React.useMemo(
    () => ({
      composerScope,
      composerCustody: props.composerCustody,
      depth,
      listKind: list.kind,
      scopeLabel,
      listEditable: editable,
      offers: add?.offers,
      takesMove: props.presentation?.move?.takes,
      stepsAsCards,
      revealInserters,
      revealIssues: props.revealIssues,
      currentWorkflowRef: props.currentWorkflowRef,
      testIDPrefix,
      registerPromptRef,
      requestPromptFocus,
      onCommitChange: props.onCommitChange,
      requestEdit: props.onRequestEditBlock,
      cardRefFor,
      addBlock,
      preferredLanguage,
      engagement,
    }),
    [
      props.onRequestEditBlock,
      composerScope,
      props.composerCustody,
      depth,
      list.kind,
      scopeLabel,
      editable,
      add?.offers,
      props.presentation?.move?.takes,
      stepsAsCards,
      revealInserters,
      props.revealIssues,
      props.currentWorkflowRef,
      testIDPrefix,
      registerPromptRef,
      requestPromptFocus,
      props.onCommitChange,
      cardRefFor,
      addBlock,
      preferredLanguage,
      engagement,
    ],
  );

  return (
    <View
      testID={`${testIDPrefix}-list-${list.kind}`}
      accessibilityRole="list"
      accessibilityLabel={scopeLabel}
      style={workflowEditorStyles.blockList}
    >
      {depth === 0 && onlyBlockId === undefined && props.presentation?.note !== undefined ? (
        typeof props.presentation.note === 'string' ||
        typeof props.presentation.note === 'number' ? (
          <Text
            style={[
              workflowEditorStyles.metaText,
              grid.listNote,
            ]}
          >
            {props.presentation.note}
          </Text>
        ) : (
          <View style={grid.listNote}>
            {props.presentation.note}
          </View>
        )
      ) : null}
      {blocks.map((block, index) => {
        if (onlyBlockId !== undefined && block.id !== onlyBlockId) return null;
        // With an editing demand, a written prompt block that is neither selected nor being
        // edited is its one-line summary: a long workflow mounts one block editor, not one
        // per block (PERF-WF3). An empty prompt has nothing to summarise and keeps its composer.
        const summarized = (candidate: WorkflowBlock | undefined) =>
          candidate !== undefined &&
          props.editingBlockId !== undefined &&
          props.onRequestEditBlock !== undefined &&
          editable &&
          !stepsAsCards &&
          slotsFor === undefined &&
          (candidate.kind === 'step' || candidate.kind === 'wait') &&
          props.editingBlockId !== candidate.id &&
          selectedBlockId !== candidate.id;
        // A summary shows the written prompt (up to three lines at rest); an unwritten one keeps its composer.
        const summary =
          summarized(block) && (block.kind === 'step' || block.kind === 'wait')
            ? readWorkflowPromptPreview(block.document, 'full')
            : null;
        const container =
          block.kind === 'parallel' ||
          block.kind === 'loop' ||
          block.kind === 'if' ||
          block.kind === 'group';
        const waitIssue =
          (block.kind === 'wait' || summary !== null || (stepsAsCards && !container)) &&
          (editable || slotsFor?.(block.id)?.ownNew !== undefined) &&
          props.revealIssues !== false
            ? workflowIssuesForBlock(validation, block.id, draft)[0]
            : undefined;
        // Wait cards, summaries, and unselected steps consume narrow per-row projections
        // so unrelated keystrokes skip sibling row renders.
        const definition =
          ((block.kind === 'action' || (block.kind === 'step' && slotsFor === undefined)) && selectedBlockId !== block.id) ||
          (block.kind === 'wait' && block.onlyWhen === undefined)
            ? null
            : draft;
        const leadingGap = onlyBlockId === undefined && (index > 0 || (block.runWhen !== undefined && block.runWhen !== 'success'));
        const row = (
          <WorkflowBlockListItem
            key={block.id}
            owner={owner}
            context={rowContext}
            {...(block.kind === 'step' || container
              ? {
                  authoringFacts: props.authoringFacts,
                  sessionDrop: props.sessionDrop,
                }
              : {})}
            {...(block.kind === 'action' || container
              ? { resolveActionFieldOptions: props.resolveActionFieldOptions }
              : {})}
            definition={definition}
            actionPresentation={block.kind === 'action' ? nextActionPresentations.get(block.id) : undefined}
            stepPresentation={block.kind === 'step' ? nextStepPresentations.get(block.id) : undefined}
            validation={definition === null ? null : validation}
            block={block}
            leadingGap={leadingGap}
            addBefore={index > 0 && takesStepAt(index)}
            addAfter={index === blocks.length - 1 && list.kind !== 'root' && takesStepAt(blocks.length)}
            index={index}
            total={blocks.length}
            previousId={index > 0 ? blocks[index - 1]?.id : undefined}
            previousKind={index > 0 ? blocks[index - 1]?.kind : undefined}
            selected={selectedBlockId === block.id}
            editing={
              props.editingBlockId === undefined ||
              props.editingBlockId === block.id
            }
            nestedEditing={container ? props.editingBlockId : undefined}
            nestedSelection={container ? selectedBlockId : null}
            visibleOrdinal={visibleOrdinals.get(block.id) ?? null}
            evaluatorOrdinal={
              block.kind === 'loop' && block.repetition.kind === 'evaluate'
                ? (visibleOrdinals.get(block.repetition.evaluator.id) ?? null)
                : null
            }
            slots={slotsFor?.(block.id) ?? null}
            highlighted={props.highlightedBlockIds?.includes(block.id) === true}
            openBlockId={container || props.openBlockId === block.id ? props.openBlockId ?? null : null}
            summary={summary}
            previousSummarized={index > 0 && summarized(blocks[index - 1])}
            waitIssue={
              waitIssue === undefined
                ? null
                : formatWorkflowIssueText(waitIssue, draft)
            }
          />
        );
        // Admit the whole prompt row at the existing visibility boundary, including its rail and
        // gap. Reached rows stay mounted; selection/editing also admits an offscreen focus target.
        return block.kind === 'step' || block.kind === 'wait' ? (
          <LazyMountOnScreen
            key={block.id}
            initiallyVisible={stepsAsCards ? selectedBlockId === block.id : summary === null}
            placeholder={(
              <>
                {leadingGap ? <View style={grid.blockGap} /> : null}
                <View style={{ minHeight: WORKFLOW_SUMMARY_ROW_ESTIMATE[block.kind] }} />
              </>
            )}
          >
            {row}
          </LazyMountOnScreen>
        ) : row;
      })}

      {takesStepAt(blocks.length) &&
      list.kind === 'root' &&
      onlyBlockId === undefined &&
      !(props.rootAddRow === false && props.onUseExample === undefined) ? (
        <View
          style={blocks.length === 0 ? undefined : grid.listEnd}
        >
          {blocks.length === 0 || props.rootFoot === undefined ? null : (
            // The spine crosses the end row on its way to the foot's mark.
            <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
              style={[workflowEditorStyles.spineSegment, workflowEditorStyles.spineAcross]} />
          )}
          <WorkflowAddBlockMenu
            composerScope={composerScope}
            offers={add?.offers}
            examplesOnly={props.rootAddRow === false}
            onAdd={(request) =>
              addBlock(request, blocks[blocks.length - 1]?.id)
            }
            {...(props.onUseExample === undefined
              ? {}
              : { onUseExample: props.onUseExample })}
            {...(props.currentWorkflowRef === undefined
              ? {}
              : { currentWorkflowRef: props.currentWorkflowRef })}
            scopeLabel={scopeLabel}
            testID={`${testIDPrefix}-add-${list.kind}`}
          />
        </View>
      ) : null}
      {editable && blocks.length === 0
        && (list.kind === 'loopBody' || list.kind === 'groupBody' || list.kind === 'groupAlways'
          || list.kind === 'parallelBranch' || list.kind === 'ifThen') ? (
        <WorkflowAddBlockMenu
          composerScope={composerScope}
          scopeLabel={scopeLabel}
          onAdd={addBlock}
          currentWorkflowRef={props.currentWorkflowRef}
          testID={`${testIDPrefix}-add-${list.kind}`}
        />
      ) : null}
      {list.kind === 'root' && blocks.length > 0 && onlyBlockId === undefined ? props.rootFoot ?? null : null}
      {list.kind === 'root' && onlyBlockId === undefined ? (
        <WorkflowEndLists props={props} editable={editable} testIDPrefix={testIDPrefix} />
      ) : null}
    </View>
  );
}

const END_LIST_PRESENTATION = {
  onRunFailure: { tone: 'failure', icon: 'warning-circle', title: 'workflows.map.whenRunFails',
    note: 'workflows.map.whenRunFailsSub', add: 'workflows.stepFailure.addRunFailureSteps' },
  alwaysAtEnd: { tone: 'always', icon: 'broom', title: 'workflows.map.alwaysAtEnd',
    note: 'workflows.map.alwaysAtEndSub', add: 'workflows.stepFailure.addAlwaysAtEndSteps' },
} as const;

/**
 * What runs once the run's steps are done (C25, lab wcv2 `canvas-authoring-end`): "When the run fails" and "Always
 * at the end" after the Result, each its own list of this editor. An empty one is offered as a quiet link while
 * editing, so a workflow without them reads as before.
 */
function WorkflowEndLists(params: Readonly<{
  props: WorkflowBlockListEditorProps;
  editable: boolean;
  testIDPrefix: string;
}>): React.ReactElement | null {
  const { props, editable, testIDPrefix } = params;
  const grid = useWorkflowDocumentGridStyles();
  const empty = WORKFLOW_END_LISTS.filter((kind) => (props.draft[kind]?.length ?? 0) === 0);
  if (empty.length === WORKFLOW_END_LISTS.length && !editable) return null;
  return (
    <View style={[grid.blockColumn, workflowEditorStyles.endLists]}>
      {WORKFLOW_END_LISTS.map((kind) => {
        const endBlocks = props.draft[kind] ?? [];
        if (endBlocks.length === 0) return null;
        const presentation = END_LIST_PRESENTATION[kind];
        return (
          <WorkflowEndListFrame key={kind} tone={presentation.tone} icon={presentation.icon}
            title={t(presentation.title)} note={t(presentation.note)} testID={`${testIDPrefix}-${kind}`}>
            <WorkflowBlockList {...props} list={{ kind }} blocks={endBlocks} depth={1} scopeLabel={t(presentation.title)} />
          </WorkflowEndListFrame>
        );
      })}
      {!editable || empty.length === 0 ? null : (
        <View style={workflowEditorStyles.endListAdds}>
          {empty.map((kind) => (
            <TextLinkButton key={kind} label={t(END_LIST_PRESENTATION[kind].add)} tone="quiet" size="meta" icon="plus"
              testID={`${testIDPrefix}-offer-${kind}`}
              onPress={() => addWorkflowEditorBlock({
                draft: props.readDraft?.() ?? props.draft, list: { kind }, request: { kind: 'step' },
                onChange: props.onChange, onSelect: props.onSelect, requestPromptFocus: props.requestPromptFocus,
              })} />
          ))}
        </View>
      )}
    </View>
  );
}

type WorkflowBlockListRowContext = Readonly<{
  composerScope: AuthoringComposerScope;
  composerCustody: WorkflowAuthoringComposerCustody;
  depth: number;
  listKind: WorkflowBlockListRef['kind'];
  scopeLabel: string;
  listEditable: boolean;
  offers: WorkflowAddBlockOffers | undefined;
  takesMove: NonNullable<WorkflowDocumentPresentation['move']>['takes'] | undefined;
  stepsAsCards: boolean;
  revealInserters: boolean;
  revealIssues: boolean | undefined;
  currentWorkflowRef: string | null | undefined;
  testIDPrefix: string;
  registerPromptRef: WorkflowBlockListEditorProps['registerPromptRef'];
  requestPromptFocus: WorkflowBlockListEditorProps['requestPromptFocus'];
  onCommitChange: WorkflowBlockListEditorProps['onCommitChange'];
  requestEdit: WorkflowBlockListEditorProps['onRequestEditBlock'];
  cardRefFor: (blockId: string) => React.RefObject<View | null>;
  addBlock: (request: WorkflowAddBlockRequest, afterBlockId?: string) => void;
  engagement: WorkflowRowEngagement;
}>;

/** A row receives changed display facts; edits always resolve against its live list owner. */
/**
 * Whether a container's last lane ends on that lane's own end inserter while editing (its last lane holds steps and
 * draws no footer), so a lane that ends with this container can share its closing (FIN-DESIGN-ACCEPT-9 P2).
 */
function workflowContainerEndsOnLaneInserter(block: WorkflowBlock): boolean {
  if (block.kind === 'if') return (block.otherwise.length > 0 ? block.otherwise : block.then).length > 0;
  if (block.kind === 'parallel') return (block.branches[block.branches.length - 1]?.blocks.length ?? 0) > 0;
  if (block.kind === 'loop') return workflowLoopEndsOnItsSteps(block.repetition) && block.body.length > 0;
  return workflowFailureSteps(block).length > 0;
}

/** A block another block can move into: it holds steps of its own. */
const holdsSteps = (block: WorkflowBlock | undefined) =>
  block?.kind === 'parallel' || block?.kind === 'loop' || block?.kind === 'if' || block?.kind === 'group';

const WorkflowBlockListItem = React.memo(function WorkflowBlockListItem(
  row: Readonly<{
    owner: React.RefObject<WorkflowBlockListEditorProps>;
    context: WorkflowBlockListRowContext;
    definition: WorkflowEditorDraft | null;
    validation: WorkflowDraftValidation | null;
    actionPresentation?: WorkflowActionRowPresentation;
    stepPresentation?: WorkflowStepRowPresentation;
    block: WorkflowBlock;
    leadingGap: boolean;
    /** Whether a new step can come in the gap before this row, and, for a nested list's last row, behind it. */
    addBefore: boolean;
    addAfter: boolean;
    previousId: string | undefined;
    previousKind: WorkflowBlock['kind'] | undefined;
    index: number;
    total: number;
    selected: boolean;
    /** Whether this row's prompt is the one being edited (its live composer is mounted). */
    editing: boolean;
    /** A container's nested lists read the edited block, as `nestedSelection` carries the selected one. */
    nestedEditing: string | null | undefined;
    nestedSelection: string | null;
    visibleOrdinal: string | null;
    evaluatorOrdinal: string | null;
    slots:
      | import('./workflowDocumentPresentation').WorkflowDocumentStepSlots
      | null;
    highlighted: boolean;
    /** This step, or one in a container's lists, is open in the pane over the page's foot. */
    openBlockId: string | null;
    /** The written prompt while this block shows as its summary row; `null` mounts its editor. */
    summary: string | null;
    /** Whether the block before this one is a summary row too: then this gap's Add waits to be reached. */
    previousSummarized: boolean;
    /** The first issue of a Wait, or of a block shown as its summary or its card. */
    waitIssue: string | null;
    /** Agent steps consume these facts; containers forward them to nested lists. */
    authoringFacts?: SessionAuthoringControlFacts;
    sessionDrop?: WorkflowSessionDrop;
    /** Action steps consume field options; containers forward them to nested lists. */
    resolveActionFieldOptions?: ResolveSessionActionFieldOptions;
  }>,
): React.ReactElement {
  const grid = useWorkflowDocumentGridStyles();
  const compactGrid = React.useContext(WorkflowDocumentGridContext) === 'compact';
  const props = row.owner.current;
  const draft = row.definition ?? props.draft;
  const validation = row.validation ?? props.validation;
  const { list, blocks } = props;
  const { block, index } = row;
  const {
    composerScope,
    depth,
    scopeLabel,
    listEditable,
    offers,
    takesMove,
    stepsAsCards,
    revealInserters,
    testIDPrefix,
    registerPromptRef,
    requestPromptFocus,
    cardRefFor,
    addBlock,
    requestEdit,
    engagement,
  } = row.context;
  // In a document that only reads, this person's own new step is written like any step of an editor.
  const ownNew = row.slots?.ownNew;
  const editable = listEditable || ownNew === 'whole';
  // A summary row nobody has reached is its words (PERF-WF3B): its ⋯ rests as a mark and the Add
  // in the gap before it is not mounted until a pointer or the keyboard reaches this row or the one
  // before it. Reaching it mounts both in place, so Tab still walks name → ⋯ → the next gap's Add.
  const reached = useWorkflowRowReached(engagement, block.id, row.previousId);
  const rowsMountOnReach = useWorkflowEditorRowsMountOnReach();
  const restingRow =
    rowsMountOnReach && row.summary !== null && !reached.row;
  const restingGap =
    rowsMountOnReach &&
    row.summary !== null &&
    row.previousSummarized &&
    !reached.row &&
    !reached.previous &&
    !revealInserters;
  const reach = rowsMountOnReach
    ? {
        onMouseEnter: () => engagement.engage(block.id),
        onFocus: () => engagement.engage(block.id),
      }
    : undefined;
  const readDraft = React.useCallback(() => row.owner.current.readDraft?.() ?? row.owner.current.draft, [row.owner]);
  const onChange: WorkflowBlockListEditorProps['onChange'] = (...args) =>
    row.owner.current.onChange(...args);
  const onSelect: WorkflowBlockListEditorProps['onSelect'] = (...args) =>
    row.owner.current.onSelect(...args);
  const onCustomize: WorkflowBlockListEditorProps['onCustomize'] = (...args) =>
    row.owner.current.onCustomize(...args);
  const buildActions = (
    block: WorkflowBlock,
    index: number,
  ): readonly WorkflowBlockAction[] => {
    const actions: WorkflowBlockAction[] = [];
    const offerMove = (id: WorkflowBlockAction['id'], label: string, direction: Parameters<typeof moveWorkflowBlock>[2]) => {
      // Only what the host still takes, where the document around the step reads.
      if (!listEditable) {
        const current = readDraft();
        const after = moveWorkflowBlock(current, block.id, direction);
        if (after === current || takesMove?.(after, block.id) !== true) return;
      }
      actions.push({
        id,
        label,
        onSelect: () => {
          const current = readDraft();
          const next = moveWorkflowBlock(current, block.id, direction);
          if (next !== current) onChange(next, undefined, undefined, { kind: 'reordered', blockId: block.id });
        },
      });
    };
    const offerMoves = () => {
      if (index > 0) {
        offerMove('moveUp', t('workflows.editor.moveUp'), 'up');
        if (holdsSteps(blocks[index - 1])) offerMove('moveIn', t('workflows.editor.moveIn'), 'in');
      }
      if (index < blocks.length - 1) offerMove('moveDown', t('workflows.editor.moveDown'), 'down');
      if (workflowListOwnerId(list) !== undefined) offerMove('moveOut', t('workflows.editor.moveOut'), 'out');
    };
    if (!listEditable) {
      if (takesMove !== undefined) offerMoves();
      return [...actions, ...row.slots?.actions ?? []];
    }
    const editContext: WorkflowBlockEditActionContext = {
      readDraft,
      onChange,
      onSelect,
      // Where a step is a card, focusing its prompt opens its Step page: a copy or a removal stays in the List.
      ...(requestPromptFocus === undefined || stepsAsCards ? {} : { requestPromptFocus }),
      onBlockRemoved: (removal) => row.owner.current.onBlockRemoved?.(removal),
    };
    actions.push(duplicateWorkflowBlockAction(editContext, block));
    const copyBlockYaml = row.owner.current.onCopyBlockYaml;
    if (copyBlockYaml) actions.push(copyWorkflowBlockYamlAction(copyBlockYaml, block));
    offerMoves();
    actions.push(...addWorkflowFailureStepsActions(editContext, block));
    actions.push(removeWorkflowBlockAction(editContext, block));
    return actions;
  };

  const customizeBlock = (
    block: WorkflowBlock,
    anchorRef: React.RefObject<View | null>,
  ) => {
    onCustomize(block.id, anchorRef);
  };
  const nameEditorFor = (
    block: WorkflowBlock,
  ): WorkflowBlockNameEditor | undefined =>
    editable || ownNew !== undefined
      ? {
          value: block.name ?? '',
          placeholder: workflowBlockReferenceLabel(block),
          accessibilityLabel: `${t('common.rename')} · ${workflowBlockReferenceLabel(block)}`,
          onChangeText: (name) =>
            onChange(
              setWorkflowBlockName(readDraft(), block.id, name),
              t('workflows.editor.history.renameStep'),
              false,
            ),
          onCommit: props.onCommitChange,
        }
      : undefined;

  const ordinal = index + 1;
  const selected = row.selected;
  const actions = buildActions(block, index);
  const slots = row.slots;
  // What a Run says about a Repeat or a group stands where its steps say it: on a phone beneath the name, otherwise the
  // state at the line's end and who changed it beneath.
  // With several attempts the state still stands at the line's end, and the attempts to choose from beneath.
  const endState = stepsAsCards && slots?.cardFoot !== undefined ? undefined : slots?.state;
  const containerState = endState ?? slots?.occurrenceSelector;
  const containerFoot = slots?.cardFoot === undefined ? (endState == null ? undefined : slots?.occurrenceSelector)
    : stepsAsCards ? slots.cardFoot : slots.footer;
  // A Wait for you has no composer-owned issue line; the page reveals its first issue here.
  // A typed card marks each offending row (DESIGN-6 P3).
  const blockIssues =
    (block.kind === 'wait' ||
      block.kind === 'action' ||
      block.kind === 'code' ||
      block.kind === 'finish' ||
      block.kind === 'workflow') &&
    editable &&
    props.revealIssues !== false
      ? workflowIssuesForBlock(validation, block.id, draft)
      : [];
  const fieldIssues =
    row.actionPresentation?.fieldIssues ?? (block.kind === 'action' || block.kind === 'workflow'
      ? collectWorkflowFieldIssueTexts(blockIssues, draft)
      : undefined);
  // Blocks without a prompt still take the page's "focus the first issue" (DESIGN-6 P3).
  const focusRegistration =
    registerPromptRef === undefined || block.kind === 'step'
      ? undefined
      : (focus: (() => void) | null) => registerPromptRef(block.id, focus);

  const previous =
    row.previousId === undefined
      ? undefined
      : { id: row.previousId, kind: row.previousKind };
  const ifHeadline =
    block.kind === 'if'
      ? resolveWorkflowConditionHeadline(draft, block.when, editable ? 'authoring' : 'run')
      : null;
  const onlyWhenHeadline = !editable && block.kind !== 'if' && block.onlyWhen !== undefined
    ? resolveWorkflowConditionHeadline(draft, block.onlyWhen, 'run') : null;
  // A named If states its condition where its branch starts ("Only when …", lab round 1106 F1); an
  // unnamed one keeps the sentence as its title, so the condition is said once either way.
  const ifConditionOnLane =
    block.kind === 'if' && (block.name?.trim() ?? '') !== '';
  const ifSentence =
    block.kind === 'if' && ifHeadline !== null ? (
      <Text
        testID={`${testIDPrefix}-if-${block.id}-sentence`}
        accessibilityLabel={ifHeadline.unconditional === true ? ifHeadline.sentence : t(
          ifConditionOnLane
            ? 'workflows.page.inspector.onlyWhenSentence'
            : 'workflows.page.inspector.ifSentence',
          { condition: formatWorkflowConditionSentence(draft, block.when) },
        )}
      >
        <WorkflowReferenceSentence
          draft={draft}
          sentence={ifHeadline.unconditional === true ? ifHeadline.sentence : t(
            ifConditionOnLane
              ? 'workflows.page.inspector.onlyWhenSentence'
              : 'workflows.page.inspector.ifSentence',
            { condition: ifHeadline.sentence },
          )}
          references={ifHeadline.references}
        />
      </Text>
    ) : null;
  // A phone's step: one card that opens its Step page, for a listed step and for a loop's deciding step.
  const stepCard = (
    step: WorkflowBlock,
    facts: Pick<React.ComponentProps<typeof WorkflowStepListCard>, 'ordinal' | 'visibleOrdinal' | 'total' | 'actions' | 'issue' | 'accessory' | 'foot' | 'leftOut'>,
  ) => (
    <WorkflowStepListCard
      block={step}
      draft={row.definition}
      {...(row.stepPresentation === undefined ? {} : { stepPresentation: row.stepPresentation })}
      {...(row.authoringFacts === undefined ? {} : { authoringFacts: row.authoringFacts })}
      onOpen={(blockId, anchorRef) => row.owner.current.onOpenStep?.(blockId, anchorRef)}
      {...(registerPromptRef === undefined ? {} : { registerPromptRef })}
      testIDPrefix={testIDPrefix}
      {...facts}
    />
  );
  // A step taken out holds its place as its name alone, with the way back beside it.
  const leftOut = slots?.leftOut === true;
  const leftOutLine = !leftOut || (actions.length === 0 && slots?.state === undefined) ? undefined : (
    <View style={workflowEditorStyles.leftOutLine}>
      {slots?.state}
      {actions.map(action => (
        // The link keeps to the top of what holds it; a box of its own lets the line centre it.
        <View key={action.id}>
          <TextLinkButton label={action.label} tone="strong" size="meta" onPress={action.onSelect}
            testID={`${testIDPrefix}-${block.id}-${action.id}`} />
        </View>
      ))}
    </View>
  );
  const isLast = index === blocks.length - 1;
  // The Sentence view's one card (`onlyBlockId`) stands alone: a leaf draws no spine to blocks it does not show.
  const failureSteps = leftOut ? [] : workflowFailureSteps(block);
  const lonelyLeaf = isTopLevelList(list) && props.onlyBlockId !== undefined
    && block.kind !== 'parallel' && block.kind !== 'loop' && block.kind !== 'if' && failureSteps.length === 0;
  // A lane's last container closes the lane with it: the lane's end inserter and join share its own closing (P2).
  // Where every Add shows (a phone), each lane keeps its own closing, so no two sit on one another.
  const closesWithLane = listEditable && !stepsAsCards && isLast && list.kind !== 'root' && workflowContainerEndsOnLaneInserter(block);
  const spineReach: WorkflowSpineReach | null =
    lonelyLeaf ? null : list.kind === 'root'
      ? !isLast
        ? 'next'
        : block.kind === 'parallel' ||
            block.kind === 'loop' ||
            block.kind === 'if' ||
            failureSteps.length > 0 ||
            props.rootFoot !== undefined
          ? 'end'
          : null
      : !isLast
        ? 'next'
        : row.addAfter
          ? closesWithLane ? 'endAtClosingJoin' : 'endPastInserter'
          : 'end';
  // A lone card (the compact grid) runs under its number (`blockCard`); its spine then links its end to the next mark.
  const drawsStepCard = stepsAsCards && !holdsSteps(block);
  const drawsEditor = !leftOut && !drawsStepCard;
  const cardUnderNumber = drawsStepCard || !leftOut && compactGrid && (block.kind === 'action' || block.kind === 'workflow' || block.kind === 'code' || block.kind === 'finish'
    || (block.kind === 'step' && row.summary === null));
  const SummaryRowFrame = Platform.OS === 'web' ? View : React.Fragment;
  // The block's own condition, as the document reads it everywhere: one sentence, every arm in it, values as tokens
  // (FIN-DESIGN-ACCEPT-2 F12), with the whole sentence as its accessible name. It stands once, under the block's
  // heading where an If states its condition at its branch's start (FIN-DESIGN-ACCEPT-9 X1), never under the card.
  const conditionLine = block.kind === 'if' || block.onlyWhen === undefined ? null : (() => {
    const prose = onlyWhenHeadline?.unconditional === true ? null
      : row.actionPresentation?.condition ?? row.stepPresentation?.condition ?? resolveWorkflowConditionProse(draft, block.onlyWhen);
    const referenceLabels = row.actionPresentation?.conditionReferenceLabels ?? row.stepPresentation?.conditionReferenceLabels;
    const spoken = prose === null ? onlyWhenHeadline!.sentence
      : t('workflows.page.inspector.onlyWhenSentence', { condition: prose.sentence });
    return (
      <Text
        testID={`${testIDPrefix}-${block.kind}-${block.id}-only-when`}
        style={workflowEditorStyles.laneLabel}
        accessibilityLabel={spoken}
      >
        {prose === null ? spoken : <WorkflowReferenceSentence draft={row.definition ?? draft} sentence={spoken} references={prose.references}
          {...(referenceLabels ? { referenceLabels } : {})} />}
      </Text>
    );
  })();

  return (
    <React.Fragment key={block.id}>
      {/* The gap before a block is the list's rhythm, one row on the name column: a
                        non-default run-when caption ("If it fails"), and, editing, the inserter bound to
                        this exact position (lab: one Add, no per-list Add). Neither adds a band of its
                        own (DESIGN-7 M2); the default edge says nothing (lab E1). */}
      {row.leadingGap ? (
        <View
          testID={`${testIDPrefix}-gap-${block.id}`}
          style={grid.blockGap}
          {...reach}
        >
          <WorkflowRunWhenCaption
            value={block.runWhen}
            testID={`${testIDPrefix}-${block.id}-run-when`}
          />
          {row.addBefore && previous !== undefined && !restingGap ? (
            <View style={stepsAsCards ? workflowEditorStyles.spineAdd : workflowEditorStyles.blockGapInserter}>
              <WorkflowAddBlockMenu
                composerScope={composerScope}
                offers={offers}
                variant={stepsAsCards ? 'connection' : 'inserter'}
                revealed={revealInserters}
                onAdd={(request) => addBlock(request, previous.id)}
                {...(props.currentWorkflowRef === undefined
                  ? {}
                  : { currentWorkflowRef: props.currentWorkflowRef })}
                scopeLabel={scopeLabel}
                testID={`${testIDPrefix}-insert-after-${previous.id}`}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      <View
        ref={cardRefFor(block.id)}
        collapsable={false}
        testID={`${testIDPrefix}-${block.id}-block`}
        {...reach}
        // Each block is a real member of the ordered list, so
        // assistive technology can say "2 of 3" and move by item.
        // Position and set size are web ARIA; native reads the
        // same facts from the block heading's accessible name.
        role="listitem"
        {...(Platform.OS === 'web'
          ? { 'aria-posinset': ordinal, 'aria-setsize': blocks.length }
          : {})}
      >
        {/* The spine from this block's mark (lab round 1106 F1): to the next block's in its list, or,
            in a lane, down to where the lane joins back; a root list's last container keeps it
            through its lanes. */}
        {spineReach === null ? null : (
          <WorkflowSpineSegment
            reach={spineReach}
            fromBlockEnd={cardUnderNumber}
            testID={`${testIDPrefix}-${block.id}-spine`}
          />
        )}
        {/* Selection reads on the block's filled ordinal, never a grey plate behind its card (owner 2026-11-15). */}
        {/* The block, one column: a sibling here must never take width from the block's card. A container
            draws the rail. Its condition line stands under its heading (`WorkflowBlockConditionContext`). */}
        <WorkflowBlockConditionContext.Provider value={conditionLine}>
        <View style={grid.blockColumn}>
          {row.summary !== null &&
          (block.kind === 'step' || block.kind === 'wait') ? (
            <SummaryRowFrame
              {...(Platform.OS === 'web' ? { style: { minHeight: WORKFLOW_SUMMARY_ROW_ESTIMATE[block.kind] } } : {})}
            >
              <WorkflowBlockSummary
              block={block}
              summary={row.summary}
              {...(block.kind === 'step' ? { draft: row.definition, ...(row.stepPresentation ? { stepPresentation: row.stepPresentation } : {}) } : {})}
              {...(row.authoringFacts === undefined ? {} : { authoringFacts: row.authoringFacts })}
              ordinal={ordinal}
              visibleOrdinal={row.visibleOrdinal}
              total={blocks.length}
              actions={actions}
              issue={row.waitIssue}
              inLane={list.kind !== 'root'}
              resting={restingRow}
              onSelect={onSelect}
              {...(registerPromptRef === undefined ? {} : { registerPromptRef })}
              {...(requestPromptFocus === undefined
                ? {}
                : { requestPromptFocus })}
              {...(row.sessionDrop === undefined
                ? {}
                : { sessionDrop: row.sessionDrop })}
              testIDPrefix={testIDPrefix}
            />
            </SummaryRowFrame>
          ) : null}

          {drawsStepCard ? stepCard(block, {
            ordinal, visibleOrdinal: row.visibleOrdinal, total: blocks.length, actions: leftOut ? [] : actions, issue: row.waitIssue,
            accessory: leftOut ? undefined : slots?.occurrenceSelector ?? (slots?.cardFoot === undefined ? slots?.state : undefined),
            foot: !leftOut ? slots?.cardFoot : leftOutLine || slots?.footer ? <>{leftOutLine}{slots?.footer}</> : undefined,
            leftOut,
          }) : null}

          {leftOut && !drawsStepCard ? (
            <WorkflowBlockHeading
              ordinal={ordinal}
              visibleOrdinal={row.visibleOrdinal}
              selected={selected}
              leftOut
              displayName={workflowBlockCardName(block)}
              accessibilityLabel={t('workflows.a11y.stepContext', { block: workflowBlockCardName(block), position: ordinal, total: blocks.length })}
              actions={[]}
              accessory={leftOutLine}
              foot={slots?.footer}
              onSelect={() => onSelect(block.id)}
              testID={`${testIDPrefix}-${block.kind}-${block.id}-label`}
              actionsTestID={`${testIDPrefix}-${block.kind}-${block.id}-actions`}
            />
          ) : null}

          {block.kind === 'step' && drawsEditor && row.summary === null ? (
            <WorkflowStepEditor
              nameEditor={nameEditorFor(block)}
              {...(isTopLevelList(list) && props.onlyBlockId === block.id && props.onlyBlockHeading === false ? { heading: false as const } : {})}
              draft={row.definition}
              readDraft={readDraft}
              {...(row.stepPresentation ? { stepPresentation: row.stepPresentation } : {})}
              step={block}
              ordinal={ordinal}
              visibleOrdinal={row.visibleOrdinal}
              selected={selected}
              total={blocks.length}
              composerScope={composerScope}
              composerCustody={props.composerCustody}
              validation={row.validation}
              actions={actions}
              onSelect={() => onSelect(block.id)}
              onChangeDocument={(document) =>
                onChange(
                  updateWorkflowBlock(readDraft(), block.id, (current) =>
                    current.kind === 'step'
                      ? { ...current, document }
                      : current,
                  ),
                  t('workflows.editor.history.document'),
                  false,
                )
              }
              onCommitDocument={props.onCommitChange}
              onCustomize={(anchorRef) => customizeBlock(block, anchorRef)}
              onChangeInput={(input) =>
                onChange(
                  updateWorkflowBlock(readDraft(), block.id, (current) =>
                    current.kind === 'step'
                      ? { ...current, input: [...input] }
                      : current,
                  ),
                )
              }
              onRemoveInput={(index) => onChange(updateWorkflowBlock(readDraft(), block.id,
                (current) => current.kind === 'step' ? removeWorkflowStepInputV1(current, index) : current))}
              onChangeExecutionField={(field, value) =>
                onChange(
                  setWorkflowStepExecutionField(
                    readDraft(),
                    block.id,
                    field,
                    value,
                  ),
                )
              }
              onChangeExecutionFields={(fields) =>
                onChange(
                  updateWorkflowBlock(readDraft(), block.id, (current) =>
                    current.kind === 'step'
                      ? {
                          ...current,
                          execution: withWorkflowAuthoringEngineFields(
                            current.execution ?? {},
                            fields,
                          ),
                        }
                      : current,
                  ),
                )
              }
              onChangeEngine={(engine) =>
                onChange(
                  updateWorkflowBlock(readDraft(), block.id, (current) =>
                    current.kind === 'step'
                      ? {
                          ...current,
                          execution: withWorkflowAuthoringEngine(
                            current.execution ?? {},
                            engine,
                          ),
                        }
                      : current,
                  ),
                )
              }
              onResetEngine={() =>
                onChange(
                  updateWorkflowBlock(readDraft(), block.id, (current) =>
                    current.kind === 'step'
                      ? { ...current, execution: withoutWorkflowStepEngine(current.execution) }
                      : current,
                  ),
                )
              }
              {...(row.authoringFacts === undefined
                ? {}
                : { authoringFacts: row.authoringFacts })}
              {...(registerPromptRef === undefined
                ? {}
                : { registerPromptRef })}
              editing={row.editing}
              {...(requestEdit === undefined
                ? {}
                : { onRequestEdit: () => requestEdit(block.id) })}
              editable={editable}
              slots={slots}
              {...(row.sessionDrop === undefined
                ? {}
                : { sessionDrop: row.sessionDrop })}
              revealIssues={props.revealIssues !== false}
              testIDPrefix={testIDPrefix}
            />
          ) : null}

          {block.kind === 'parallel' ? (
            <WorkflowGroupEditor
              nameEditor={nameEditorFor(block)}
              {...(focusRegistration === undefined
                ? {}
                : { focusRegistration })}
              block={block}
              ordinal={ordinal}
              selected={selected}
              actions={actions}
              headingAccessory={containerState}
              headingFoot={containerFoot}
              onSelect={() => onSelect(block.id)}
              {...(editable
                ? {
                    onOpenOptions: (anchorRef: React.RefObject<View | null>) =>
                      customizeBlock(block, anchorRef),
                    onAddBranch: () =>
                      onChange(
                        updateWorkflowBlock(readDraft(), block.id, (current) =>
                          current.kind === 'parallel'
                            ? {
                                ...current,
                                branches: [
                                  ...current.branches,
                                  createWorkflowParallelBranch(
                                    collectWorkflowBlockIds(readDraft()),
                                  ),
                                ],
                              }
                            : current,
                        ),
                      ),
                    onRemoveBranch: (branchId: string) =>
                      onChange(
                        updateWorkflowBlock(readDraft(), block.id, (current) =>
                          current.kind !== 'parallel' ||
                          current.branches.length <= 1
                            ? current
                            : {
                                ...current,
                                branches: current.branches.filter(
                                  (branch) => branch.id !== branchId,
                                ),
                              },
                        ),
                      ),
                    onRenameBranch: (branchId: string, name: string) =>
                      onChange(
                        setWorkflowParallelBranchName(
                          readDraft(),
                          block.id,
                          branchId,
                          name,
                        ),
                        t('workflows.editor.history.renameLane'),
                        false,
                      ),
                    ...(props.onCommitChange === undefined
                      ? {}
                      : { onCommitRename: props.onCommitChange }),
                  }
                : {})}
              renderBranch={(branch, branchIndex) => (
                <WorkflowBlockList
                  {...props}
                  list={{
                    kind: 'parallelBranch',
                    parallelId: block.id,
                    branchId: branch.id,
                  }}
                  blocks={branch.blocks}
                  depth={depth + 1}
                  scopeLabel={
                    branch.name ??
                    t('workflows.page.inspector.lane', {
                      position: branchIndex + 1,
                    })
                  }
                />
              )}
              testIDPrefix={testIDPrefix}
            />
          ) : null}

          {block.kind === 'group' ? (
            <View testID={`${testIDPrefix}-group-${block.id}`} style={workflowEditorStyles.blockBody}>
              <WorkflowBlockHeading
                nameEditor={nameEditorFor(block)}
                kindMark={<Icon name={WORKFLOW_BLOCK_KIND_GLYPH.group} size={ICON_SIZE.xxs} />}
                ordinal={ordinal}
                selected={selected}
                unnamed={resolveWorkflowUnnamedHeading(block)}
                displayName={workflowBlockReferenceLabel(block)}
                {...(focusRegistration === undefined ? {} : { focusRegistration })}
                accessory={<WorkflowContainerOptionsControl
                  optionsLabel={t('workflows.page.inspector.options')}
                  {...(editable ? { onOpenOptions: (anchorRef) => customizeBlock(block, anchorRef) } : {})}
                  testID={`${testIDPrefix}-group-${block.id}-summary`}
                />}
                actions={actions}
                onSelect={() => onSelect(block.id)}
                testID={`${testIDPrefix}-group-${block.id}-label`}
                actionsTestID={`${testIDPrefix}-group-${block.id}-actions`}
              />
              <WorkflowContainerBody>
                <WorkflowContainerLane label={t('workflows.tabs.steps')} labelTestID={`${testIDPrefix}-group-${block.id}-body-label`}>
                  <WorkflowBlockList
                    {...props}
                    list={{ kind: 'groupBody', groupId: block.id }}
                    blocks={block.body}
                    depth={depth + 1}
                    scopeLabel={t('workflows.tabs.steps')}
                  />
                </WorkflowContainerLane>
                {editable || (block.always?.length ?? 0) > 0 ? (
                  <WorkflowContainerLane label={t('workflows.runWhen.always')} labelTestID={`${testIDPrefix}-group-${block.id}-always-label`}>
                    <WorkflowBlockList
                      {...props}
                      list={{ kind: 'groupAlways', groupId: block.id }}
                      blocks={block.always ?? []}
                      depth={depth + 1}
                      scopeLabel={t('workflows.runWhen.always')}
                    />
                  </WorkflowContainerLane>
                ) : null}
              </WorkflowContainerBody>
            </View>
          ) : null}

          {block.kind === 'loop' ? (
            <WorkflowLoopEditor
              nameEditor={nameEditorFor(block)}
              {...(focusRegistration === undefined
                ? {}
                : { focusRegistration })}
              draft={draft}
              block={block}
              ordinal={ordinal}
              selected={selected}
              actions={actions}
              headingAccessory={containerState}
              headingFoot={containerFoot}
              onSelect={() => onSelect(block.id)}
              {...(editable || (slots?.openFields?.size ?? 0) > 0
                ? {
                    onOpenOptions: (anchorRef: React.RefObject<View | null>) =>
                      customizeBlock(block, anchorRef),
                  }
                : {})}
              renderBody={() => (
                <WorkflowBlockList
                  {...props}
                  list={{ kind: 'loopBody', loopId: block.id }}
                  blocks={block.body}
                  depth={depth + 1}
                  scopeLabel={t('workflows.editor.loopBody')}
                />
              )}
              renderContinuation={
                block.repetition.kind === 'evaluate'
                  ? () => {
                      const evaluator = (
                        block.repetition as Extract<
                          WorkflowRepetition,
                          { kind: 'evaluate' }
                        >
                      ).evaluator;
                      if (stepsAsCards) {
                        const total = block.body.length + 1;
                        const evaluatorIssue = editable && props.revealIssues !== false
                          ? workflowIssuesForBlock(validation, evaluator.id, draft)[0] : undefined;
                        return stepCard(evaluator, { ordinal: total, visibleOrdinal: row.evaluatorOrdinal, total, actions: [],
                          issue: evaluatorIssue === undefined ? null : formatWorkflowIssueText(evaluatorIssue, draft) });
                      }
                      // The one who decides may be an Agent step or an Action step (U4).
                      if (evaluator.kind === 'action') {
                        return (
                          <WorkflowActionBlockEditor
                            nameEditor={nameEditorFor(evaluator)}
                            composerScope={composerScope}
                            block={evaluator}
                            draft={draft}
                            ordinal={block.body.length + 1}
                            visibleOrdinal={row.evaluatorOrdinal}
                            total={block.body.length + 1}
                            actions={[]}
                            {...(editable
                              ? {
                                  onOpenOptions: (
                                    anchorRef: React.RefObject<View | null>,
                                  ) => onCustomize(evaluator.id, anchorRef),
                                }
                              : {})}
                            onSelect={() => onSelect(evaluator.id)}
                            onChangeBlock={(next) =>
                              onChange(
                                updateWorkflowBlock(
                                  readDraft(),
                                  evaluator.id,
                                  (current) =>
                                    current.kind === 'action' ? next : current,
                                ),
                              )
                            }
                            {...(row.resolveActionFieldOptions === undefined
                              ? {}
                              : {
                                  resolveFieldOptions:
                                    row.resolveActionFieldOptions,
                                })}
                            editable={editable}
                            testIDPrefix={testIDPrefix}
                          />
                        );
                      }
                      return (
                        <WorkflowStepEditor
                          nameEditor={nameEditorFor(evaluator)}
                          draft={draft}
                          step={evaluator}
                          ordinal={block.body.length + 1}
                          visibleOrdinal={row.evaluatorOrdinal}
                          total={block.body.length + 1}
                          composerScope={composerScope}
                          composerCustody={props.composerCustody}
                          validation={validation}
                          actions={[]}
                          onSelect={() => onSelect(evaluator.id)}
                          onChangeDocument={(document) =>
                            onChange(
                              updateWorkflowBlock(
                                readDraft(),
                                evaluator.id,
                                (current) =>
                                  current.kind === 'step'
                                    ? { ...current, document }
                                    : current,
                              ),
                              t('workflows.editor.history.document'),
                              false,
                            )
                          }
                          onCommitDocument={props.onCommitChange}
                          onCustomize={(anchorRef) =>
                            onCustomize(evaluator.id, anchorRef)
                          }
                          onChangeInput={(input) =>
                            onChange(
                              updateWorkflowBlock(
                                readDraft(),
                                evaluator.id,
                                (current) =>
                                  current.kind === 'step'
                                    ? { ...current, input: [...input] }
                                    : current,
                              ),
                            )
                          }
                          onRemoveInput={(index) => onChange(updateWorkflowBlock(readDraft(), evaluator.id,
                            (current) => current.kind === 'step' ? removeWorkflowStepInputV1(current, index) : current))}
                          {...(registerPromptRef === undefined
                            ? {}
                            : { registerPromptRef })}
                          editing={
                            props.editingBlockId === undefined ||
                            props.editingBlockId === evaluator.id
                          }
                          {...(requestEdit === undefined
                            ? {}
                            : {
                                onRequestEdit: () => requestEdit(evaluator.id),
                              })}
                          editable={editable}
                          testIDPrefix={testIDPrefix}
                        />
                      );
                    }
                  : undefined
              }
              testIDPrefix={testIDPrefix}
            />
          ) : null}

          {block.kind === 'action' && drawsEditor ? (
            <WorkflowActionBlockEditor
              referenceLabels={row.actionPresentation?.referenceLabels}
              nameEditor={nameEditorFor(block)}
              composerScope={composerScope}
              block={block}
              {...(focusRegistration === undefined
                ? {}
                : { focusRegistration })}
              {...(fieldIssues === undefined ? {} : { fieldIssues })}
              {...(editable || (slots?.openFields?.size ?? 0) > 0
                ? {
                    onOpenOptions: (anchorRef: React.RefObject<View | null>) =>
                      customizeBlock(block, anchorRef),
                  }
                : {})}
              draft={draft}
              ordinal={ordinal}
              visibleOrdinal={row.visibleOrdinal}
              selected={selected}
              total={blocks.length}
              actions={actions}
              onSelect={() => onSelect(block.id)}
              onChangeBlock={(next) =>
                onChange(
                  updateWorkflowBlock(readDraft(), block.id, (current) =>
                    current.kind === 'action' ? next : current,
                  ),
                )
              }
              {...(row.resolveActionFieldOptions === undefined
                ? {}
                : { resolveFieldOptions: row.resolveActionFieldOptions })}
              editable={editable}
              slots={slots}
              testIDPrefix={testIDPrefix}
            />
          ) : null}

          {block.kind === 'workflow' && drawsEditor ? (
            <WorkflowNestedWorkflowBlockEditor
              composerScope={composerScope}
              nameEditor={nameEditorFor(block)}
              {...(focusRegistration === undefined
                ? {}
                : { focusRegistration })}
              {...(fieldIssues === undefined ? {} : { fieldIssues })}
              block={block}
              {...(editable
                ? {
                    onOpenOptions: (anchorRef: React.RefObject<View | null>) =>
                      customizeBlock(block, anchorRef),
                  }
                : {})}
              draft={draft}
              ordinal={ordinal}
              visibleOrdinal={row.visibleOrdinal}
              selected={selected}
              total={blocks.length}
              actions={actions}
              onSelect={() => onSelect(block.id)}
              onChangeBlock={(next) =>
                onChange(
                  updateWorkflowBlock(readDraft(), block.id, (current) =>
                    current.kind === 'workflow' ? next : current,
                  ),
                )
              }
              editable={editable}
              slots={slots}
              testIDPrefix={testIDPrefix}
            />
          ) : null}

          {(block.kind === 'code' || block.kind === 'finish') && drawsEditor ? (
            <WorkflowCodeFinishBlockEditor
              nameEditor={nameEditorFor(block)}
              {...(focusRegistration === undefined
                ? {}
                : { focusRegistration })}
              block={block}
              {...(editable
                ? {
                    onOpenOptions: (anchorRef: React.RefObject<View | null>) =>
                      customizeBlock(block, anchorRef),
                  }
                : {})}
              {...(blockIssues[0] === undefined
                ? {}
                : { issue: formatWorkflowIssueText(blockIssues[0], draft) })}
              ordinal={ordinal}
              visibleOrdinal={row.visibleOrdinal}
              selected={selected}
              total={blocks.length}
              actions={actions}
              onSelect={() => onSelect(block.id)}
              editable={editable}
              slots={slots}
              testIDPrefix={testIDPrefix}
            />
          ) : null}

          {block.kind === 'wait' && drawsEditor && row.summary === null ? (
            <WorkflowWaitBlockEditor
              nameEditor={nameEditorFor(block)}
              {...(focusRegistration === undefined
                ? {}
                : { focusRegistration })}
              inLane={list.kind !== 'root'}
              block={block}
              {...(editable
                ? {
                    onOpenOptions: (anchorRef: React.RefObject<View | null>) =>
                      customizeBlock(block, anchorRef),
                  }
                : {})}
              ordinal={ordinal}
              visibleOrdinal={row.visibleOrdinal}
              selected={selected}
              total={blocks.length}
              actions={actions}
              composerScope={composerScope}
              composerCustody={props.composerCustody}
              issue={row.waitIssue}
              onSelect={() => onSelect(block.id)}
              onChangeBlock={(next) =>
                onChange(
                  updateWorkflowBlock(readDraft(), block.id, (current) =>
                    current.kind === 'wait' ? next : current,
                  ),
                )
              }
              editing={row.editing}
              {...(requestEdit === undefined
                ? {}
                : { onRequestEdit: () => requestEdit(block.id) })}
              editable={editable}
              slots={slots}
              testIDPrefix={testIDPrefix}
            />
          ) : null}

          {block.kind === 'if' && ifHeadline !== null ? (
            <View
              testID={`${testIDPrefix}-if-${block.id}`}
              style={workflowEditorStyles.blockBody}
            >
              <WorkflowBlockHeading
                nameEditor={nameEditorFor(block)}
                kindMark={
                  <Icon
                    name={WORKFLOW_BLOCK_KIND_GLYPH.if}
                    size={ICON_SIZE.xxs}
                  />
                }
                ordinal={ordinal}
                selected={selected}
                unnamed={resolveWorkflowUnnamedHeading(block)}
                displayName={workflowBlockReferenceLabel(block)}
                {...(focusRegistration === undefined
                  ? {}
                  : { focusRegistration })}
                {...(ifConditionOnLane ? {} : { meta: ifSentence })}
                // A bare chevron has no words to wrap with: it stays beside the row's menu, whatever the sentence does.
                accessory={
                  <>
                    {containerState}
                    <WorkflowContainerOptionsControl
                      optionsLabel={t('workflows.page.inspector.options')}
                      {...(editable
                        ? {
                            onOpenOptions: (
                              anchorRef: React.RefObject<View | null>,
                            ) => customizeBlock(block, anchorRef),
                          }
                        : {})}
                      testID={`${testIDPrefix}-if-${block.id}-summary`}
                    />
                  </>
                }
                foot={containerFoot}
                actions={
                  editable && block.otherwise.length === 0
                    ? [
                        ...actions.filter((action) => action.id !== 'remove'),
                        {
                          id: 'addOtherwise',
                          label: t('workflows.editor.addOtherwise'),
                          onSelect: () => {
                            const insertion = insertWorkflowEditorBlock(
                              readDraft(),
                              {
                                request: { kind: 'step' },
                                list: { kind: 'ifOtherwise', ifId: block.id },
                              },
                            );
                            onChange(insertion.draft);
                            onSelect(insertion.block.id);
                            requestPromptFocus?.(insertion.block.id);
                          },
                        },
                        ...actions.filter((action) => action.id === 'remove'),
                      ]
                    : actions
                }
                onSelect={() => onSelect(block.id)}
                testID={`${testIDPrefix}-if-${block.id}-label`}
                actionsTestID={`${testIDPrefix}-if-${block.id}-actions`}
              />
              <WorkflowContainerBody>
                <WorkflowContainerLane
                  label={t('workflows.editor.ifTrue')}
                  {...(ifConditionOnLane
                    ? {
                        content: ifSentence,
                        labelAccessibilityLabel: `${t('workflows.page.inspector.options')}: ${formatWorkflowConditionSentence(draft, block.when)}`,
                        ...(editable
                          ? {
                              onPressLabel: (
                                anchorRef: React.RefObject<View | null>,
                              ) => customizeBlock(block, anchorRef),
                            }
                          : {}),
                      }
                    : {})}
                  labelTestID={`${testIDPrefix}-if-${block.id}-then-label`}
                >
                  <WorkflowBlockList
                    {...props}
                    list={{ kind: 'ifThen', ifId: block.id }}
                    blocks={block.then}
                    depth={depth + 1}
                    scopeLabel={t('workflows.editor.ifTrue')}
                  />
                </WorkflowContainerLane>
                {/* An empty Otherwise is not drawn (lab E1); the If's own menu adds one. */}
                {block.otherwise.length === 0 ? null : (
                  <WorkflowContainerLane
                      label={t('workflows.editor.otherwise')}
                    labelTestID={`${testIDPrefix}-if-${block.id}-otherwise-label`}
                  >
                    <WorkflowBlockList
                      {...props}
                      list={{ kind: 'ifOtherwise', ifId: block.id }}
                      blocks={block.otherwise}
                      depth={depth + 1}
                      scopeLabel={t('workflows.editor.otherwise')}
                    />
                  </WorkflowContainerLane>
                )}
              </WorkflowContainerBody>
            </View>
          ) : null}

          {failureSteps.length === 0 || !supportsWorkflowFailureHandler(block) ? null : (
            // The step's own "If it fails" (C24, lab phone list): a lane under it that says how the run goes on.
            <View style={[grid.blockCard, grid.cardAlone]}>
            {/* Under a full-width card the spine runs on beside this lane, which forks off it. */}
            {cardUnderNumber ? (
              <View testID={`${testIDPrefix}-${block.id}-failure-spine`} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                style={[workflowEditorStyles.spineSegment, workflowEditorStyles.spineBesideLane]} />
            ) : null}
            <WorkflowContainerBody>
              <WorkflowContainerLane
                label={t('workflows.stepFailure.title')}
                content={`${t('workflows.stepFailure.title')} · ${block.onFailure?.then === 'continue'
                  ? t('workflows.sentence.thenContinue') : t('workflows.sentence.thenStopRun')}`}
                labelTestID={`${testIDPrefix}-${block.id}-on-failure-label`}
                tone="failure"
              >
                <WorkflowBlockList
                  {...props}
                  list={{ kind: 'stepFailure', stepId: block.id }}
                  blocks={failureSteps}
                  depth={depth + 1}
                  scopeLabel={t('workflows.stepFailure.title')}
                />
              </WorkflowContainerLane>
            </WorkflowContainerBody>
            </View>
          )}
        </View>
        </WorkflowBlockConditionContext.Provider>
        {row.highlighted ? (
          <WorkflowAgentChangeTint blockId={block.id} />
        ) : null}
        {row.openBlockId === block.id ? <WorkflowOpenStepAnchor /> : null}
      </View>
      {/* A nested list's last gap appends there; the root's end row adds after its last block. */}
      {row.addAfter
        && !(isTopLevelList(list) && props.onlyBlockId !== undefined) ? (
        <View style={stepsAsCards ? workflowEditorStyles.laneEndAdd
          : closesWithLane ? [grid.laneEndInserter, workflowEditorStyles.laneEndInserterClosing] : grid.laneEndInserter}>
        <WorkflowAddBlockMenu
          composerScope={composerScope}
          offers={offers}
          variant={stepsAsCards ? 'connection' : 'inserter'}
          revealed={revealInserters}
          onAdd={(request) => addBlock(request, block.id)}
          {...(props.currentWorkflowRef === undefined
            ? {}
            : { currentWorkflowRef: props.currentWorkflowRef })}
          scopeLabel={scopeLabel}
          testID={`${testIDPrefix}-add-${list.kind}`}
        />
        </View>
      ) : null}
    </React.Fragment>
  );
});
