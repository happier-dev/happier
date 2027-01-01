import * as React from 'react';
import {
  Pressable,
  StyleSheet as RNStyleSheet,
  ScrollView,
  View,
  type LayoutChangeEvent,
  type ViewStyle,
  type TextInput as NativeTextInput,
} from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
  findWorkflowBlock,
  setWorkflowBlockName,
  updateWorkflowBlock,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { listWorkflowBlockOrdinalsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';

import { useSideChatLauncherReservePx } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { KeyboardShortcutHint } from '@/components/ui/keyboard/KeyHint';
import { InlineCode } from '@/components/ui/text/InlineCode';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { FloatingScrim } from '@/components/ui/overlays/FloatingScrim';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import { ResizableDockedPane } from '@/components/ui/panels/ResizableDockedPane';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { InlineTextField } from '@/components/ui/text/InlineTextField';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowRunOccurrenceSelector } from '@/components/workflows/run/WorkflowRunSteps';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import { formatWorkflowLoopSentence } from '../../presentation/workflowContainerSentences';
import { formatWorkflowProblemMessage } from '../../presentation/workflowProblemPresentation';
import { projectAcceptedWorkflowRunTarget } from '@/sync/domains/workflows/projectAcceptedWorkflowRunTarget';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { workflowBlockKindLabel, workflowBlockReferenceLabel, workflowBlockShownKind, type WorkflowBlockShownKind } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowPinnedOutput } from '@/sync/domains/workflows/workflowPinnedOutputs';
import { t } from '@/text';
import { fadeThemeColor } from '@/theme/parseThemeColor';
import { joinList } from '@/utils/text/joinList';
import { DefaultBackButton } from '@/components/navigation/Header';
import type { WorkflowDebugOccurrence } from '@/sync/domains/workflows/workflowDebugRunSeed';

import { formatWorkflowValueOptionLabel, type WorkflowConditionValueOption, type WorkflowValueContext } from '../workflowConditionValueOptions';
import {
  type WorkflowEditorDraftStore,
  useWorkflowEditorSelector,
} from '../workflowEditorDraftStore';
import { useRecordFromHereOffer, WorkflowRecordFromHereButton, type WorkflowRecordFromHereStart } from '../recordFromHere/WorkflowRecordFromHere';
import { WorkflowBlockActionsMenu, type WorkflowBlockAction } from '../WorkflowBlockActionsMenu';
import { resolveWorkflowStepAgentId, useWorkflowStepEngineSummary, WorkflowRetryPill } from '../WorkflowBlockSummary';
import {
  copyWorkflowBlockYamlAction,
  duplicateWorkflowBlockAction,
  removeWorkflowBlockAction,
  type WorkflowBlockEditActionContext,
} from '../workflowBlockEditActions';
import { useWorkflowPinnedOutputs } from '../WorkflowOutputPinControl';
import { useWorkflowStepOccurrences } from '../useWorkflowTestRunPresentation';
import { WORKFLOW_STACKED_LABEL_TRACK, WorkflowKindCardLabelTrack } from '../WorkflowStepDataEditor';
import { sameWorkflowCodeInputReference, WorkflowStepIoInputPane } from './WorkflowStepIoInputPane';
import { WorkflowStepIoOutputPane, type WorkflowStepIoOutputFormat } from './WorkflowStepIoOutputPane';
import { WorkflowStepIoPaneHeading, WorkflowStepIoReadFailure } from './WorkflowStepIoPane';
import {
  fitWorkflowStepIoPaneWidths,
  maxWorkflowStepIoSideWidth,
  resolveWorkflowStepIoPresentation,
  WORKFLOW_STEP_IO_SIDE_MIN_PX,
} from './workflowStepIoLayout';
import {
  rememberWorkflowStepIoPaneWidth,
  rememberWorkflowStepIoPaneWidths,
  useWorkflowStepIoPaneWidths,
} from './workflowStepIoPaneWidths';
import { useWorkflowTestStepResults } from './useWorkflowTestStepResults';
import { WorkflowDebugRerunButton, type WorkflowDebugRerun } from './WorkflowDebugRunBar';
import { WorkflowLifecycleStatus } from '../../presentation/WorkflowLifecycleStatus';
import { describeWorkflowInvocationAttempt } from '../../presentation/workflowLifecyclePresentation';
import { StatusPill } from '@/components/ui/status/StatusPill';
import {
  canTestWorkflowStepOccurrence,
  filterWorkflowTestStepMockOutputs,
  createWorkflowTestStepResultPlanner,
  resolveWorkflowStepOccurrencePath,
  workflowEditorBlockIdForRunOccurrence,
  type WorkflowTestStepResultRead,
} from './workflowStepOccurrence';

export type WorkflowStepIoCentreTab = 'step' | 'settings';
export type WorkflowStepIoTab = 'input' | WorkflowStepIoCentreTab | 'output';

/** The admitted cut and source shown alongside a partial Test step result. */
export type WorkflowTestStepSource = Readonly<{
  fromOccurrencePath: WorkflowInvocationPathV1;
  seed?: Readonly<{ seededFromRunId: string; sourceAttemptId: string }>;
  sourceInputs?: WorkflowRunGetResultV1['acceptedContext']['inputs'];
  eventSourceRunId?: string;
  sourceProject?: WorkflowProjectTargetV1;
  /** The earlier steps' last known results this test starts from, for a step no Run has reached yet. */
  lastResults?: readonly WorkflowPinnedOutput[];
}>;

/** Device pins are read again for each Test step request. */
export type WorkflowTestStepRequest = WorkflowTestStepSource & Readonly<{
  mockOutputs: readonly WorkflowPinnedOutput[];
  resultSelection?: Readonly<{
    draft: WorkflowEditorDraft;
    runIds: readonly string[];
    lifetime: ServerAccountScopeLifetime | null;
  }>;
}>;

type WorkflowStepIoExpansion = Readonly<{ expanded: boolean; onChange: (expanded: boolean) => void }>;

type WorkflowStepIoNavigation = Readonly<{ onShowResult: () => void }>;
type WorkflowStepIoSettings = React.ReactNode | ((navigation: WorkflowStepIoNavigation) => React.ReactNode);

const NO_RESULT_READS: readonly WorkflowTestStepResultRead[] = Object.freeze([]);
const NO_PINS: readonly WorkflowPinnedOutput[] = Object.freeze([]);

function readBlockFacts(
  draft: WorkflowEditorDraft,
  blockId: string,
  authoringFacts: SessionAuthoringControlFacts | undefined,
): string | null {
  const block = findWorkflowBlock(draft, blockId);
  // One string, so the header re-renders only when the kind, name or label changes.
  return block === null
    ? null
    : JSON.stringify([
        workflowBlockShownKind(block),
        block.name ?? '',
        workflowBlockReferenceLabel(block),
        block.kind === 'loop' ? formatWorkflowLoopSentence(draft, block)
          : workflowBlockReferenceLabel({ ...block, name: undefined }),
        block.kind === 'step' ? resolveWorkflowStepAgentId(draft.defaults, block, authoringFacts) : null,
      ]);
}

/** Where the open step sits among the numbered steps (the one ordinal owner), and its neighbours; `null` for a container. */
function readStepPosition(draft: WorkflowEditorDraft, blockId: string): string | null {
  const ids = [...listWorkflowBlockOrdinalsV1(workflowDefinitionInvocationBlocksV1(draft)).keys()];
  const index = ids.indexOf(blockId);
  return index < 0 ? null : JSON.stringify([index + 1, ids.length, ids[index - 1] ?? null, ids[index + 1] ?? null]);
}

/**
 * The Step I/O overlay (Plan D `UD4`, `OD-D3`): one step opened over the dimmed editor, with what it reads (Input),
 * what it is and how it runs (Step | Settings), and what it returns (Output) side by side. Its header renames the step
 * in place and offers Test step, the step's own actions, Expand/Restore and Close; Escape and a press on the dim close it. Below the room for
 * three columns, and on a phone, it is one page with one level of tabs. The Input and Output widths are remembered
 * on this device; a double-click on a divider returns one to its default.
 */
export function WorkflowStepIoOverlay(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    blockId: string;
    initialTab: WorkflowStepIoTab;
    expansion?: WorkflowStepIoExpansion;
    onChange: (
      next: WorkflowEditorDraft,
      label?: string,
      committed?: boolean,
    ) => void;
    onCommitChange?: () => void;
    onInsertPromptValue: (blockId: string, value: WorkflowValueReference, label: string) => void;
    editable: boolean;
    /** One line under the step's kind: what a running Run still takes for it. */
    stepNote?: React.ReactNode;
    /** What a document that only reads still offers for the whole step (`WorkflowDocumentStepSlots.actions`). */
    stepActions?: readonly WorkflowBlockAction[];
    /** What an empty Output says instead of its own line (`WorkflowDocumentPresentation.outputNote`). */
    outputNote?: string;
    compact: boolean;
    /** The control that opened it: focus returns here. */
    anchorRef: React.RefObject<View | null>;
    /** The Step tab, where the block is written (`workflowBlockHasStepTab`); `null` for a block that is all settings. */
    renderStepTab:
      | ((navigation: WorkflowStepIoNavigation) => React.ReactNode)
      | null;
    /** The block's settings (Step options in the overlay's presentation). */
    settings: WorkflowStepIoSettings;
    valueContext?: WorkflowValueContext;
    /** The Run "Last run" reads: the debugged Run, the latest test run, or the workflow's most recent Run. */
    runId: string | null;
    runChoices: readonly Readonly<{ id: string; title: string; subtitle?: string }>[];
    runContinuation?: React.ReactNode;
    runSelectionIncomplete?: boolean;
    onSelectRun: (id: string) => void;
    runDefinition: WorkflowDefinitionV1 | null;
    runDetail?: WorkflowRunGetResultV1 | null;
    runHistory: WorkflowRunInvocationHistoryRead;
    runLifetime: ServerAccountScopeLifetime | null;
    debugCut: WorkflowDebugOccurrence | null;
    /** The debugged Run's re-run, offered on the step it starts at. */
    debugRerun?: WorkflowDebugRerun | null;
    onSelectDebugOccurrence?: (occurrence: WorkflowDebugOccurrence) => void;
    canSeedRun: boolean;
    useRecordedEventForTest?: boolean;
    testStepSource?: WorkflowTestStepSource | undefined;
    pinScope: Readonly<{
      scope: ServerAccountScope;
      workflowId: string;
    }> | null;
    onTestStep?: (request: WorkflowTestStepRequest) => void;
    testStepPending?: boolean;
    /** "Record from here" on a step of a test. */
    recordFromHere?: WorkflowRecordFromHereStart;
    onClose: () => void;
    /** Opens another step in the overlay (its previous and next arrows). */
    onOpenBlock?: (blockId: string) => void;
    /** The page's own block edits, for the header's ⋯ (Duplicate, Delete); without them it offers no edits. */
    blockEdits?: WorkflowBlockEditActionContext;
    onCopyBlockYaml?: (block: WorkflowEditorDraft['blocks'][number]) => void;
    /** Where the page's tool band ends: the overlay opens under it. */
    topInsetPx?: number;
    /** The Agents and models the head's engine line names, as the step's List card reads them. */
    authoringFacts?: SessionAuthoringControlFacts;
    testIDPrefix: string;
  }>,
): React.ReactElement | null {
  const { draftStore, blockId, testIDPrefix } = props;
  const id = `${testIDPrefix}-step-io`;
  const recordOffer = useRecordFromHereOffer(draftStore, blockId, props.recordFromHere);
  const position = useWorkflowEditorSelector(draftStore, (draft) => readStepPosition(draft, blockId));
  const facts = useWorkflowEditorSelector(draftStore, (draft) =>
    readBlockFacts(draft, blockId, props.authoringFacts),
  );
  const occurrencePath = useWorkflowEditorSelector(draftStore, (draft) =>
    JSON.stringify(resolveWorkflowStepOccurrencePath(draft, blockId)),
  );
  const draftOccurrence = React.useMemo(
    (): WorkflowInvocationPathV1 => JSON.parse(occurrencePath),
    [occurrencePath],
  );
  const occurrences = useWorkflowStepOccurrences({ runId: props.runId, definition: props.runDefinition, blockId, lifetime: props.runLifetime });
  const [picked, setPicked] = React.useState<Readonly<{ runId: string | null; pathKey: string }> | null>(null);
  const [runPickerOpen, setRunPickerOpen] = React.useState(false);
  const [outputFormat, setOutputFormat] = React.useState<WorkflowStepIoOutputFormat>('preview');
  const selectOutputResult = React.useCallback(() => setOutputFormat('result'), []);
  // A retry replaces the attempt in the occurrence projection, so keep the selected item by path.
  const pickedPathKey = picked?.runId === props.runId ? picked?.pathKey : undefined;
  const found = occurrences.find(occurrence => occurrence.pathKey === pickedPathKey) ?? occurrences[0];
  const cut = props.debugCut && workflowEditorBlockIdForRunOccurrence(props.debugCut.fromOccurrencePath) === blockId
    ? props.debugCut : null;
  const cutPath = cut?.fromOccurrencePath;
  const lastAttempt = React.useMemo(() => {
    if (cutPath === undefined) return undefined;
    const key = JSON.stringify(cutPath);
    return occurrences.find(entry => entry.pathKey === key)?.fact.attempt;
  }, [cutPath, occurrences]);
  const authoredDefinition = cut === null ? null : props.runDetail?.authoredDefinition ?? null;
  const authoredBlock = React.useMemo(() => authoredDefinition === null ? null : findWorkflowBlock(authoredDefinition, blockId),
    [authoredDefinition, blockId]);
  const sourceEdited = useWorkflowEditorSelector(draftStore, draft => {
    if (authoredBlock?.kind !== 'step' && authoredBlock?.kind !== 'code') return false;
    const current = findWorkflowBlock(draft, blockId);
    if (authoredBlock.kind === 'step' && current?.kind === 'step') {
      return !pluginJsonValuesEqual(authoredBlock.document, current.document);
    }
    return authoredBlock.kind === 'code' && current?.kind === 'code' && (
      authoredBlock.code !== current.code
      || authoredBlock.input.length !== current.input.length
      || authoredBlock.input.some((reference, index) => !sameWorkflowCodeInputReference(reference, current.input[index]!))
    );
  });
  const selectedDetail = props.runDetail?.run.id === props.runId ? props.runDetail : null;
  const historicalTest = selectedDetail?.testStep;
  const historicalProject = historicalTest?.seed === undefined ? undefined : selectedDetail?.acceptedContext.workspaceTarget?.project;
  const previousSource = props.testStepSource ?? (historicalTest === undefined ? undefined : {
    ...historicalTest,
    sourceInputs: selectedDetail?.acceptedContext.inputs,
    ...(historicalProject === undefined ? {} : { sourceProject: projectAcceptedWorkflowRunTarget(historicalProject) }),
  });
  const testedOccurrence = previousSource?.fromOccurrencePath;
  const recordedOccurrence = cut?.fromOccurrencePath ?? found?.path
    ?? (testedOccurrence && workflowEditorBlockIdForRunOccurrence(testedOccurrence) === blockId ? testedOccurrence : undefined);
  const occurrence = recordedOccurrence ?? draftOccurrence;
  // A phone's step page is pushed over its workflow: Back names the page it returns to (lab `io › phone`).
  const workflowName = useWorkflowEditorSelector(draftStore, (draft) => draft.name.trim());
  const canTestStep = useWorkflowEditorSelector(draftStore, (draft) =>
    props.onTestStep !== undefined && canTestWorkflowStepOccurrence(draft, occurrence),
  );
  const invocationId = cut ? cut.sourceAttemptId : found?.fact.id;
  const sourceUnresolved = props.runId !== null && previousSource == null
    && (selectedDetail === null || (!invocationId && (props.runHistory.pending || props.runHistory.failure !== null)));
  const livePins = useWorkflowPinnedOutputs(
    props.pinScope?.scope ?? null,
    props.pinScope?.workflowId ?? null,
  );
  const pins = props.pinScope === null ? NO_PINS : livePins;
  // A partial Test is a result to inspect. The original admitted cut remains the replay source.
  const retainedSource = previousSource && sameStrictJsonValue(previousSource.fromOccurrencePath, occurrence)
    ? previousSource : undefined;
  const selectedSeed = !previousSource && invocationId && props.runId && props.canSeedRun
    ? { seededFromRunId: props.runId, sourceAttemptId: invocationId } : undefined;
  const seed = retainedSource?.seed ?? selectedSeed;
  // Without a Run that reached this step, its earlier results come from the last Run that has them.
  const resultReads = useWorkflowEditorSelector(draftStore, (draft) => {
    if (!canTestStep || seed !== undefined) return null;
    const planner = createWorkflowTestStepResultPlanner(draft, occurrence);
    return planner.dynamic ? 'dynamic' : JSON.stringify(planner.plan().reads);
  });
  const neededResults = React.useMemo((): readonly WorkflowTestStepResultRead[] => resultReads === null || resultReads === 'dynamic'
    ? NO_RESULT_READS : (JSON.parse(resultReads) as WorkflowTestStepResultRead[]).filter(({ occurrencePath }) =>
      !pins.some(pin => sameStrictJsonValue(pin.occurrencePath, occurrencePath))), [pins, resultReads]);
  const recentRunIds = React.useMemo(() => [...new Set([...(props.runId === null ? [] : [props.runId]),
    ...props.runChoices.map(run => run.id)])], [props.runChoices, props.runId]);
  const lastResults = useWorkflowTestStepResults({ enabled: neededResults.length > 0 && !sourceUnresolved,
    needed: neededResults, runIds: recentRunIds, retained: previousSource?.lastResults, lifetime: props.runLifetime });
  const testStepBusy = props.testStepPending === true || lastResults.searching || (sourceUnresolved && props.runHistory.failure === null);
  const missingResults = neededResults.filter(({ occurrencePath, optional }) =>
    !optional && !lastResults.results.some(result => sameStrictJsonValue(result.occurrencePath, occurrencePath)));
  const [missingResultsAsked, setMissingResultsAsked] = React.useState(false);
  const [kind, name, label, runs, agentId] =
    facts === null ? [null, '', '', '', null] : (JSON.parse(facts) as [WorkflowBlockShownKind, string, string, string, string | null]);
  const renderStepTab = props.renderStepTab;
  const nameRef = React.useRef<NativeTextInput | null>(null);

  if (facts === null) return null;
  const focusName = () => nameRef.current?.focus();
  const openBlock = findWorkflowBlock(draftStore.get(), blockId);
  const { blockEdits } = props;
  // The Canvas card's ⋯ offers the same edits; here a copy opens in this overlay and a deleted step closes it.
  const blockActions: readonly WorkflowBlockAction[] = openBlock === null ? [] : [
    ...(!props.editable || blockEdits === undefined ? [] : [
      { id: 'rename', label: t('common.rename'), icon: 'pencil-simple', onSelect: focusName },
      { ...duplicateWorkflowBlockAction({
        ...blockEdits,
        onSelect: (id) => {
          blockEdits.onSelect(id);
          if (id !== null) props.onOpenBlock?.(id);
        },
      }, openBlock), icon: 'copy' },
    ] satisfies WorkflowBlockAction[]),
    ...(props.onCopyBlockYaml === undefined ? [] : [
      { ...copyWorkflowBlockYamlAction(props.onCopyBlockYaml, openBlock), icon: 'file-text' as const },
    ]),
    ...(!props.editable || blockEdits === undefined ? [] : [((remove: WorkflowBlockAction): WorkflowBlockAction => ({
      ...remove,
      icon: 'trash',
      onSelect: () => {
        remove.onSelect();
        props.onClose();
      },
    }))(removeWorkflowBlockAction(blockEdits, openBlock))]),
    // What a document that only reads still offers for the step closes this page too: its row says what came of it.
    ...(props.stepActions ?? []).map(action => ({ ...action, onSelect: () => { action.onSelect(); props.onClose(); } })),
  ];

  const editCodeInput = (index: number, reference?: WorkflowValueReference) => {
    props.onChange(updateWorkflowBlock(draftStore.get(), blockId, block => {
      if (block.kind !== 'code') return block;
      const input = block.input.slice();
      input.splice(index, 1, ...(reference === undefined ? [] : [reference]));
      return { ...block, input };
    }));
  };

  const insert = renderStepTab !== null && props.editable
    ? (option: WorkflowConditionValueOption) => {
        if (kind === 'step') {
          props.onInsertPromptValue(blockId, option.reference, formatWorkflowValueOptionLabel(option));
        } else if (kind === 'code') {
          const block = findWorkflowBlock(draftStore.get(), blockId);
          if (block?.kind === 'code') editCodeInput(block.input.length, option.reference);
        }
      }
    : undefined;

  const inputPane = (runReadFailureShown: boolean) => (
    <WorkflowStepIoInputPane
      draftStore={draftStore}
      blockId={blockId}
      pins={pins}
      runId={props.runId}
      runDefinition={props.runDefinition}
      runDetail={props.runDetail ?? null}
      runHistory={props.runHistory}
      runReadFailureShown={runReadFailureShown}
      runLifetime={props.runLifetime}
      {...(recordedOccurrence === undefined ? {} : { occurrencePath: recordedOccurrence })}
      {...(props.valueContext === undefined
        ? {}
        : { valueContext: props.valueContext })}
      {...(insert !== undefined && (kind === 'step' || kind === 'code') ? { onInsert: insert } : {})}
      {...(insert !== undefined && kind === 'code' ? { onEditCodeInput: editCodeInput } : {})}
      testIDPrefix={id}
    />
  );
  // Output's Run and loop-item choice (Lab 3 `2 › Step overlay`): which recorded occurrence Output, pin and Test step
  // read. The selection itself stays this overlay's one occurrence owner; Output only places the controls.
  const runSelectors = props.runChoices.length > 1 || occurrences.length > 1 || props.runContinuation != null ? (
    <View style={styles.runSelectors}>
      {props.runChoices.length > 1 ? <DropdownMenu
        open={runPickerOpen}
        onOpenChange={setRunPickerOpen}
        matchTriggerWidth={false}
        items={props.runChoices.map(run => ({ ...run, checked: run.id === props.runId }))}
        selectedId={props.runId}
        onSelect={runId => { setRunPickerOpen(false); props.onSelectRun(runId); }}
        trigger={({ toggle, selectedItem }) => <ToolbarButton
          label={selectedItem?.title ?? t('workflows.run.stepIo.lastRun')}
          onPress={toggle}
          testID={`${id}-select-run`}
        />}
      /> : null}
      {props.runContinuation}
      {occurrences.length > 1 ? <WorkflowRunOccurrenceSelector
        invocations={occurrences.map(candidate => candidate.fact)}
        selectedInvocationId={invocationId ?? null}
        onSelectInvocation={selectedId => {
          const selected = occurrences.find(candidate => candidate.fact.id === selectedId);
          if (!selected) return;
          if (cut === null) setPicked({ runId: props.runId, pathKey: selected.pathKey });
          else props.onSelectDebugOccurrence?.({ fromOccurrencePath: selected.path, sourceAttemptId: selectedId });
        }}
        label={invocation => occurrences.find(candidate => candidate.fact.id === invocation.id)?.label ?? t('workflows.run.selectOccurrence')}
        blockKind={kind === 'waitDate' ? 'wait' : kind}
        testIDPrefix={id}
      /> : null}
    </View>
  ) : null;
  const outputPane = (scrollRef: React.Ref<ScrollView>) => (
    <WorkflowStepIoOutputPane
      scrollRef={scrollRef}
      draftStore={draftStore}
      blockId={blockId}
      onChange={(next) => props.onChange(next)}
      editable={props.editable}
      format={outputFormat}
      onSelectFormat={setOutputFormat}
      runId={props.runId}
      runDefinition={props.runDefinition}
      runHistory={props.runHistory}
      runLifetime={props.runLifetime}
      invocationId={invocationId}
      lastAttempt={props.runHistory.pending || props.runHistory.failure !== null ? undefined : lastAttempt}
      occurrencePath={occurrence}
      pinScope={props.pinScope}
      pins={pins}
      runSelectors={runSelectors}
      runSelectionIncomplete={props.runSelectionIncomplete}
      emptyNote={props.outputNote}
      testIDPrefix={id}
    />
  );
  // Lab wc `io-*` head: the step's mark, its name over its kind, then its place among the numbered steps.
  const kindLabel = kind === null ? null : workflowBlockKindLabel(kind);
  const kindLine = kindLabel === null || (kind !== 'loop' && name.trim() === '' && label === kindLabel) ? null
    : runs === kindLabel || runs === label ? kindLabel : `${kindLabel} \u00b7 ${runs}`;
  const glyph = kind === null ? null : WORKFLOW_BLOCK_KIND_GLYPH[kind];
  // The step's number leads its name (lab `io-*` "2 Extract cards"), from the one ordinal owner.
  const stepNumber = position === null ? null : (JSON.parse(position) as [number])[0];
  const [stepPosition, stepTotal, previousId, nextId] = position === null || props.onOpenBlock === undefined
    ? [null, null, null, null] : (JSON.parse(position) as [number, number, string | null, string | null]);
  const stepNames = (reads: readonly WorkflowTestStepResultRead[]) => joinList(reads.map(({ occurrencePath }) => {
    const producer = findWorkflowBlock(draftStore.get(), occurrencePath.blockId);
    return producer === null ? occurrencePath.blockId : workflowBlockReferenceLabel(producer);
  }));
  const testStepNote = missingResults.length > 0
    ? missingResultsAsked && !lastResults.searching ? t('workflows.run.stepIo.testNeedsResult', { steps: stepNames(missingResults) }) : null
    : lastResults.results.length > 0 ? t('workflows.run.stepIo.testUsesLastResult', { steps: stepNames(lastResults.results) }) : null;
  // The debugged occurrence says beside the name how it ended, in place of the retry it was configured with.
  const debuggedFact = cut === null ? undefined : occurrences.find(({ fact }) => fact.id === invocationId)?.fact;
  const failedAttempt = debuggedFact?.lifecycle === 'failed' ? debuggedFact.attempt : null;
  const header = (
    <>
      {kind === 'step' ? (
        <ExecutionRunAgentMark agentId={agentId} iconName={WORKFLOW_BLOCK_KIND_GLYPH.step} size={32} testID={`${id}-mark`} />
      ) : glyph === null || glyph === undefined ? null : (
        <StepIoMark name={glyph} testID={`${id}-mark`} />
      )}
      <View style={styles.title}>
        <View style={styles.nameRow}>
        {stepNumber === null ? null : (
          <Text testID={`${id}-number`} style={styles.stepNumber}>{stepNumber}</Text>
        )}
        <View style={styles.nameField}>
        <InlineTextField
          style={styles.titleText}
          placeholderTone="ink"
          restingLines={1}
          editor={{
            value: name,
            placeholder: label,
            accessibilityLabel: t('workflows.run.stepIo.renameStep'),
            editable: props.editable,
            controlRef: nameRef,
            onChangeText: (next) =>
              props.onChange(
                setWorkflowBlockName(draftStore.get(), blockId, next),
                t('workflows.editor.history.renameStep'),
                false,
              ),
            ...(props.onCommitChange === undefined
              ? {}
              : { onCommit: props.onCommitChange }),
            testID: `${id}-name`,
          }}
        />
        </View>
        {/* A quiet cue that the name is written here; the name itself is the control. */}
        {props.editable ? <StepIoRenameCue onPress={focusName} /> : null}
        {failedAttempt === null ? <StepIoRetryPill draftStore={draftStore} blockId={blockId} testID={`${id}-retry`} /> : <>
          <StatusPill testID={`${id}-debug-attempt`} variant="neutral" hideDot labelVariant="phrase"
            label={describeWorkflowInvocationAttempt(failedAttempt, props.runHistory.pending || props.runHistory.failure !== null ? undefined : lastAttempt).label} />
          <WorkflowLifecycleStatus testID={`${id}-debug-state`} lifecycle="failed" />
        </>}
        </View>
        {kind === 'step' && kindLabel !== null ? (
          <StepIoEngineKindLine draftStore={draftStore} blockId={blockId} kindLabel={kindLabel}
            authoringFacts={props.authoringFacts} testID={`${id}-kind`} />
        ) : kindLine === null ? null : (
          <Text testID={`${id}-kind`} style={styles.kindLine} numberOfLines={1}>{kindLine}</Text>
        )}
        {props.stepNote ?? null}
        {sourceEdited ? <Text style={styles.kindLine}>{t('workflows.run.stepIo.editedSinceRun')}</Text> : null}
        {lastResults.unavailable ? (
          <SurfaceStateCard
            kind="unavailable"
            size="line"
            lineLayout="notice"
            title={formatWorkflowProblemMessage(lastResults.unavailable.failure)}
            action={{ label: t('common.retry'), onPress: lastResults.unavailable.retry, testID: `${id}-test-step-retry` }}
          />
        ) : testStepNote === null ? null : (
          <Text testID={`${id}-test-step-note`} style={styles.kindLine} accessibilityLiveRegion="polite" role="status">{testStepNote}</Text>
        )}
      </View>
    </>
  );
  // While a Run is debugged on a phone, the header is the way back and the re-run (lab `run-debug:step:phone`).
  const phoneRerun = props.compact && cut !== null && props.debugRerun != null;
  const testStepDisabled = testStepBusy || sourceUnresolved || lastResults.unavailable !== null;
  const testStep = () => {
    if (missingResults.length > 0) {
      setMissingResultsAsked(true);
      return;
    }
    // A recorded occurrence supplies its accepted inputs even when this editor cannot attach a replay seed.
    const sourceInputs = retainedSource
      ? selectedDetail?.acceptedContext.inputs ?? retainedSource.sourceInputs
      : invocationId ? selectedDetail?.acceptedContext.inputs : undefined;
    const eventSourceRunId = props.useRecordedEventForTest
      ? retainedSource?.eventSourceRunId ?? (selectedDetail?.triggerEventValues?.length ? selectedDetail.run.id : undefined)
      : undefined;
    const acceptedProject = selectedSeed ? selectedDetail?.acceptedContext.workspaceTarget?.project : undefined;
    const sourceProject = retainedSource?.sourceProject
      ?? (acceptedProject === undefined ? undefined : projectAcceptedWorkflowRunTarget(acceptedProject));
    props.onTestStep?.({
      fromOccurrencePath: occurrence,
      mockOutputs: filterWorkflowTestStepMockOutputs({
        draft: draftStore.get(),
        fromOccurrencePath: occurrence,
        pins: [...pins, ...lastResults.results],
      }),
      ...(resultReads === 'dynamic' ? {
        resultSelection: { draft: draftStore.get(), runIds: recentRunIds, lifetime: props.runLifetime },
        lastResults: previousSource?.lastResults,
      } : neededResults.length === 0 ? {} : { lastResults: lastResults.results }),
      ...(seed === undefined ? {} : { seed }),
      ...(sourceInputs === undefined ? {} : { sourceInputs }),
      ...(eventSourceRunId === undefined ? {} : { eventSourceRunId }),
      ...(sourceProject === undefined ? {} : { sourceProject }),
    });
  };
  const recordButton = recordOffer === null ? null : (
    <WorkflowRecordFromHereButton
      offer={recordOffer}
      size={props.compact ? 'normal' : 'small'}
      onPress={() => props.recordFromHere?.onRecord(blockId)}
      testID={`${id}-record`}
    />
  );
  const headerActions = (
    <>
      {stepPosition === null || phoneRerun ? null : (
        <View style={styles.stepNav}>
          <IconButton
            iconName="caret-left"
            variant="plain"
            accessibilityLabel={t('workflows.run.stepIo.previousStep')}
            tooltip={t('workflows.run.stepIo.previousStep')}
            disabled={previousId === null}
            onPress={() => { if (previousId !== null) props.onOpenBlock?.(previousId); }}
            testID={`${id}-previous`}
          />
          <Text testID={`${id}-position`} style={styles.stepPosition}>
            {t('workflows.run.stepIo.position', { position: stepPosition, total: stepTotal })}
          </Text>
          <IconButton
            iconName="caret-right"
            variant="plain"
            accessibilityLabel={t('workflows.run.stepIo.nextStep')}
            tooltip={t('workflows.run.stepIo.nextStep')}
            disabled={nextId === null}
            onPress={() => { if (nextId !== null) props.onOpenBlock?.(nextId); }}
            testID={`${id}-next`}
          />
        </View>
      )}
      {stepPosition === null || props.compact ? null : <View style={styles.headerDivider} />}
      {!canTestStep ? null : phoneRerun ? (
        // The re-run needs the room its words take: beside it the test keeps its glyph.
        <IconButton icon={<StepIoTestGlyph />} accessibilityLabel={t('workflows.run.stepIo.testStep')} tooltip={t('workflows.run.stepIo.testStep')}
          busy={testStepBusy} disabled={testStepDisabled} onPress={testStep} testID={`${id}-test-step`} />
      ) : (
        <ToolbarButton
          icon={<StepIoTestGlyph />}
          label={t('workflows.run.stepIo.testStep')}
          busy={testStepBusy}
          disabled={testStepDisabled}
          onPress={testStep}
          testID={`${id}-test-step`}
        />
      )}
      {cut === null || props.debugRerun == null ? null : <WorkflowDebugRerunButton rerun={props.debugRerun} testID={`${id}-debug-rerun`} />}
      {props.compact ? null : recordButton}
      <WorkflowBlockActionsMenu blockLabel={label} actions={blockActions} testID={`${id}-actions`} />
    </>
  );

  return (
    <WorkflowStepIoFrame
      testID={id}
      label={label}
      initialTab={props.initialTab}
      {...(props.expansion === undefined ? {} : { expansion: props.expansion })}
      compact={props.compact}
      anchorRef={props.anchorRef}
      onClose={props.onClose}
      backLabel={workflowName.length > 0 ? workflowName : t('workflows.page.untitled')}
      header={header}
      headerActions={headerActions}
      footer={props.compact && recordButton !== null ? <PagePinnedBar testID={`${id}-bar`}>{recordButton}</PagePinnedBar> : null}
      compactNonOutputNotice={canTestStep && sourceUnresolved && props.runHistory.failure !== null
        ? <WorkflowStepIoReadFailure failure={props.runHistory.failure} retry={props.runHistory.retry} />
        : null}
      inputPane={inputPane}
      outputPane={outputPane}
      onSelectOutputResult={selectOutputResult}
      renderStepTab={renderStepTab}
      settings={props.settings}
      {...(kindLabel === null ? {} : { settingsNote: kindLabel })}
      {...(openBlock === null ? {} : { settingsKind: openBlock.kind })}
      {...(props.topInsetPx === undefined ? {} : { topInsetPx: props.topInsetPx })}
    />
  );
}

function StepIoBack(props: Readonly<{ label: string; onPress: () => void; testID: string }>) {
  const { theme } = useUnistyles();
  return <DefaultBackButton label={props.label} tintColor={theme.colors.text.primary} onPress={props.onPress} testID={props.testID} />;
}

function StepIoMark(props: Readonly<{ name: IconName; testID?: string }>) {
  const { theme } = useUnistyles();
  return (
    <View testID={props.testID} style={styles.mark}>
      <Icon name={props.name} size={ICON_SIZE.md} color={theme.colors.text.secondary} />
    </View>
  );
}

/** The pencil beside a name that is written in place. The name is the control: this only points at it. */
function StepIoRenameCue(props: Readonly<{ onPress: () => void }>) {
  const { theme } = useUnistyles();
  return (
    <Pressable accessible={false} focusable={false} tabIndex={-1} aria-hidden importantForAccessibility="no-hide-descendants" onPress={props.onPress}
      style={styles.renameCue}>
      <Icon name="pencil-simple" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
    </Pressable>
  );
}

function StepIoRetryPill(props: Readonly<{ draftStore: WorkflowEditorDraftStore; blockId: string; testID: string }>) {
  const block = useWorkflowEditorSelector(props.draftStore, (draft) => findWorkflowBlock(draft, props.blockId));
  return block === null ? null : <WorkflowRetryPill block={block} testID={props.testID} />;
}

function StepIoTestGlyph() {
  const { theme } = useUnistyles();
  return <Icon name="play" size={ICON_SIZE.xs} color={theme.colors.text.primary} />;
}

/** Shared Step I/O presentation for authored blocks and triggers. The subject supplies its content and writes. */
export function WorkflowStepIoFrame(props: Readonly<{
  testID: string;
  label: string;
  initialTab: WorkflowStepIoTab;
  expansion?: WorkflowStepIoExpansion;
  compact: boolean;
  anchorRef: React.RefObject<View | null>;
  onClose: () => void;
  /** On a phone the step is a page pushed over this one: its Back carries the page's name instead of a Close. */
  backLabel?: string;
  header?: React.ReactNode;
  /** The subject's own actions: after its heading, or on a pushed page's Back line so a long name keeps its row. */
  headerActions?: React.ReactNode;
  /** A phone's pinned bar under the open tab; it clears the bottom of the screen itself. */
  footer?: React.ReactNode;
  /** Recovery for a shared action when the compact frame hides its usual Output notice. */
  compactNonOutputNotice?: React.ReactNode;
  /** A fixed heading's mark and the kind under its name, where the subject brings no `header` of its own. */
  glyph?: IconName;
  kindLine?: string;
  inputPane: React.ReactNode | ((compactNoticeShown: boolean) => React.ReactNode);
  /** A pane with a foot of its own scrolls itself, on the ref it is given. */
  outputPane: React.ReactNode | ((scrollRef: React.Ref<ScrollView>) => React.ReactNode);
  onSelectOutputResult?: () => void;
  renderStepTab?: ((navigation: WorkflowStepIoNavigation) => React.ReactNode) | null;
  settings: WorkflowStepIoSettings;
  /** The subject's kind, read beside the Settings column's name. */
  settingsNote?: string;
  /** The kind as the workflow's document writes it, at the end of that line. */
  settingsKind?: string;
  /** Where the host's tool band ends; the layer, its dim and the surface start below it. */
  topInsetPx?: number;
  /** A portalled host supplies its layer positioning and stacking. */
  layerStyle?: ViewStyle;
}>): React.ReactElement {
  const { testID: id, label, outputPane, onSelectOutputResult } = props;
  const presented = useLayoutPresentationActive();
  const remembered = useWorkflowStepIoPaneWidths();
  // A phone's floating tab bar covers the surface's foot: the open tab ends above it.
  const chromeClearance = useFloatingChromeClearance();
  // A phone's step page hides the route header, so its Back line clears the status bar itself.
  const statusBarInset = useChromeSafeAreaInsets().top;
  // The Side Chat launcher floats over the line's trailing corner there: the step's own controls end before it.
  const launcherReservePx = useSideChatLauncherReservePx();
  const { theme } = useUnistyles();
  const [hostWidth, setHostWidth] = React.useState<number | null>(null);
  const [localExpanded, setLocalExpanded] = React.useState(false);
  const { expanded, onChange: setExpanded } = props.expansion ?? { expanded: localExpanded, onChange: setLocalExpanded };
  const renderStepTab = props.renderStepTab ?? null;
  const hasStepTab = renderStepTab !== null;
  const [selectedTab, setSelectedTab] = React.useState(props.initialTab);
  // Use the host width for both presentations. Tabs fill the host, but the
  // column breakpoint budgets the insets the column frame would have.
  const frameInset = expanded ? 0 : theme.space.s24;
  const overlayWidth = hostWidth === null ? null : hostWidth - 2 * frameInset;
  const presentation = resolveWorkflowStepIoPresentation({
    compact: props.compact,
    overlayWidthPx: overlayWidth,
  });
  const tabs = presentation === 'tabs';
  const hasInput = props.inputPane != null;
  const compactTab = (selectedTab === 'step' && !hasStepTab) || (selectedTab === 'input' && !hasInput)
    ? 'settings' : selectedTab;
  const showCompactNotice = tabs && compactTab !== 'output' && props.compactNonOutputNotice != null;
  const inputPane = typeof props.inputPane === 'function' ? props.inputPane(showCompactNotice) : props.inputPane;
  // Beside its Input and Output a step is read where it is written, whichever pane opened it.
  const centreTab: WorkflowStepIoCentreTab = hasStepTab && compactTab !== 'settings' ? 'step' : 'settings';
  const outputScrollRef = React.useRef<ScrollView>(null);
  const onShowResult = React.useCallback(() => {
    onSelectOutputResult?.();
    if (tabs) setSelectedTab('output');
    else outputScrollRef.current?.scrollTo({ y: 0, animated: true });
  }, [onSelectOutputResult, tabs]);
  const navigation = { onShowResult };
  const output = typeof outputPane === 'function' ? outputPane(outputScrollRef) : (
    <ScrollView ref={outputScrollRef} style={styles.fill} keyboardShouldPersistTaps="handled">
      {outputPane}
    </ScrollView>
  );

  useEscapeLayer({
    enabled: presented,
    priority: ESCAPE_LAYER_PRIORITIES.overlay,
    focusReturnRef: props.anchorRef,
    onEscape: () => {
      props.onClose();
      return true;
    },
  });

  const onLayout = React.useCallback((event: LayoutChangeEvent) => {
    const width = Math.round(event.nativeEvent.layout.width);
    if (presented && width > 0) setHostWidth((current) => (current === width ? current : width));
  }, [presented]);

  const centre =
    centreTab === 'step' && renderStepTab !== null
      ? renderStepTab(navigation)
      : typeof props.settings === 'function' ? props.settings(navigation) : props.settings;

  const pushed = tabs && props.backLabel !== undefined;
  const header = (
    <>
    {pushed ? (
      <View testID={`${id}-back-line`} style={[styles.backLine, props.compact ? [styles.headerCompact, { marginTop: statusBarInset }] : null,
        launcherReservePx > 0 ? { paddingRight: theme.space.s12 + launcherReservePx } : null]}>
        <View style={styles.backLabel}>
          <StepIoBack label={props.backLabel!} onPress={props.onClose} testID={`${id}-close`} />
        </View>
        {props.headerActions}
      </View>
    ) : null}
    <View style={[styles.header, props.compact ? styles.headerCompact : null]}>
      {props.header ?? (
        <>
          {props.glyph === undefined ? null : <StepIoMark name={props.glyph} />}
          <View style={styles.title}>
            <Text style={styles.titleText} numberOfLines={1}>{label}</Text>
            {props.kindLine === undefined ? null : <Text style={styles.kindLine} numberOfLines={1}>{props.kindLine}</Text>}
          </View>
        </>
      )}
      {pushed ? null : props.headerActions}
      {tabs ? null : (
        <IconButton
          iconName={expanded ? 'arrows-in' : 'arrows-out'}
          variant="plain"
          accessibilityLabel={
            expanded ? t('workflows.run.stepIo.restore') : t('common.expand')
          }
          tooltip={
            expanded ? t('workflows.run.stepIo.restore') : t('common.expand')
          }
          selected={expanded}
          selectedBackground={false}
          onPress={() => setExpanded(!expanded)}
          testID={`${id}-expand`}
        />
      )}
      {pushed ? null : (
        <IconButton
          iconName="x"
          variant="plain"
          accessibilityLabel={t('common.close')}
          tooltip={t('common.close')}
          onPress={props.onClose}
          testID={`${id}-close`}
        />
      )}
      {/* The Close button already says what it does; the key is for people who see it. */}
      {tabs ? null : <View aria-hidden importantForAccessibility="no-hide-descendants"><KeyboardShortcutHint label="Escape" /></View>}
    </View>
    </>
  );

  const fitted =
    overlayWidth === null
      ? remembered
      : fitWorkflowStepIoPaneWidths(remembered, overlayWidth);
  const centreTabs = hasStepTab ? (
    <View style={styles.centreTabs}>
      <SegmentedTabBar<WorkflowStepIoCentreTab>
        compact
        presentation="plain"
        plainDensity="compact"
        segmentSizing="content"
        tabs={[
          { id: 'step', label: t('workflows.run.stepIo.step') },
          { id: 'settings', label: t('workflows.run.stepIo.settings') },
        ]}
        activeTabId={centreTab}
        onSelectTab={setSelectedTab}
        accessibilityLabel={label}
        testIDPrefix={`${id}-centre-tabs`}
      />
    </View>
  ) : null;

  const showsCentre = !tabs || compactTab === 'step' || compactTab === 'settings';
  // Keep the active editor mounted as the frame crosses the column breakpoint.
  const body = (
    <View style={tabs ? [styles.fill, chromeClearance > 0 && props.footer == null ? { paddingBottom: chromeClearance } : null] : styles.columns}>
      {tabs ? (
        <View style={[styles.centreTabs, props.compact ? styles.pageTabs : null]}>
          <SegmentedTabBar<WorkflowStepIoTab>
            tabs={[
              ...(hasInput ? [{ id: 'input' as const, label: t('workflows.run.stepIo.input') }] : []),
              ...(hasStepTab
                ? [{ id: 'step' as const, label: t('workflows.run.stepIo.step') }]
                : []),
              { id: 'settings', label: t('workflows.run.stepIo.settings') },
              { id: 'output', label: t('workflows.run.stepIo.output') },
            ]}
            activeTabId={compactTab}
            onSelectTab={setSelectedTab}
            accessibilityLabel={label}
            testIDPrefix={`${id}-tabs`}
          />
        </View>
      ) : null}
      {showCompactNotice ? (
        <View style={styles.compactNotice}>{props.compactNonOutputNotice}</View>
      ) : null}
      {!tabs && hasInput ? <ResizableDockedPane
        widthPx={fitted.input}
        minWidthPx={WORKFLOW_STEP_IO_SIDE_MIN_PX}
        maxWidthPx={
          overlayWidth === null
            ? fitted.input
            : maxWorkflowStepIoSideWidth(overlayWidth, fitted.output)
        }
        onCommitWidthPx={(width) =>
          rememberWorkflowStepIoPaneWidths({ input: width, output: fitted.output })
        }
        onResetRequest={() => rememberWorkflowStepIoPaneWidth('input', null)}
        resizeEdge="right"
        testID={`${id}-input-pane`}
      >
        <View style={[styles.fill, styles.inputPaneFrame]}>
          <ScrollView style={styles.fill} keyboardShouldPersistTaps="handled">
            {inputPane}
          </ScrollView>
        </View>
      </ResizableDockedPane> : null}
      {showsCentre ? (
        <View style={tabs ? styles.fill : styles.centre} testID={tabs ? undefined : `${id}-centre`}>
          {tabs ? null : <WorkflowStepIoPaneHeading title={t('workflows.run.stepIo.settings')} {...(props.settingsNote ? { note: props.settingsNote } : {})}
            {...(props.settingsKind ? { action: <InlineCode>{props.settingsKind}</InlineCode> } : {})} />}
          {tabs ? null : centreTabs}
          <View style={styles.fill}>{centre}</View>
        </View>
      ) : compactTab === 'input' ? (
        <ScrollView style={styles.fill} keyboardShouldPersistTaps="handled">{inputPane}</ScrollView>
      ) : <View style={styles.fill}>{output}</View>}
      {!tabs ? (
        <ResizableDockedPane
          widthPx={fitted.output}
          minWidthPx={WORKFLOW_STEP_IO_SIDE_MIN_PX}
          maxWidthPx={
            overlayWidth === null
              ? fitted.output
              : maxWorkflowStepIoSideWidth(overlayWidth, hasInput ? fitted.input : 0)
          }
          onCommitWidthPx={(width) =>
            hasInput
              ? rememberWorkflowStepIoPaneWidths({ input: fitted.input, output: width })
              : rememberWorkflowStepIoPaneWidth('output', width)
          }
          onResetRequest={() => rememberWorkflowStepIoPaneWidth('output', null)}
          resizeEdge="left"
          testID={`${id}-output-pane`}
        >
          <View style={[styles.fill, styles.outputPaneFrame]}>{output}</View>
        </ResizableDockedPane>
      ) : null}
    </View>
  );

  const flush = tabs || expanded;
  return (
    <View style={[styles.layer, props.layerStyle, props.topInsetPx ? { top: props.topInsetPx } : null, presented ? null : { display: 'none' }]}
      testID={id} onLayout={onLayout}>
      <FloatingScrim mode="dim" style={styles.fillAbsolute} />
      <Pressable
        style={styles.fillAbsolute}
        accessibilityLabel={t('common.close')}
        onPress={props.onClose}
        testID={`${id}-dismiss`}
      />
      {/* One floating surface in every size: only its inset and corners change, never its component type. */}
      <View
        style={[styles.frame, flush ? styles.frameFlush : { left: frameInset, right: frameInset }]}
        pointerEvents="box-none"
      >
        <FloatingOverlay
          surfaceChrome="modal"
          solidSurface
          fillContainer
          scrollEnabled={false}
          maxHeight={100_000}
          containerStyle={[styles.surface, flush ? styles.surfaceFlush : null]}
          scrollViewStyle={styles.fill}
        >
          <View
            style={styles.fill}
            accessibilityViewIsModal
            accessibilityLabel={t('workflows.run.stepIo.overlay')}
          >
            {header}
            {/* Option A rows keep their label column; at phone width the same rows read label over value. The columns
                are inspector panes, not a menu: their sections take the side-pane inspector anatomy, with their actions. */}
            <SidePaneInspectorSections>
              <WorkflowKindCardLabelTrack.Provider value={props.compact ? WORKFLOW_STACKED_LABEL_TRACK : null}>
                {body}
              </WorkflowKindCardLabelTrack.Provider>
            </SidePaneInspectorSections>
            {props.footer}
          </View>
        </FloatingOverlay>
      </View>
    </View>
  );
}

/**
 * An Agent step's kind line: its kind, then what runs it (lab `io-*` "Agent step · Claude Code · Opus 5.5"), from the
 * engine owner its List card reads.
 */
function StepIoEngineKindLine(props: Readonly<{
  draftStore: WorkflowEditorDraftStore;
  blockId: string;
  kindLabel: string;
  authoringFacts: SessionAuthoringControlFacts | undefined;
  testID: string;
}>): React.ReactElement {
  const step = useWorkflowEditorSelector(props.draftStore, (draft) => {
    const block = findWorkflowBlock(draft, props.blockId);
    return block?.kind === 'step' ? block : null;
  });
  if (step === null) return <Text testID={props.testID} style={styles.kindLine} numberOfLines={1}>{props.kindLabel}</Text>;
  return <StepIoEngineText {...props} step={step} />;
}

function StepIoEngineText(props: Readonly<{
  draftStore: WorkflowEditorDraftStore;
  step: Extract<WorkflowEditorDraft['blocks'][number], { kind: 'step' }>;
  kindLabel: string;
  authoringFacts: SessionAuthoringControlFacts | undefined;
  testID: string;
}>): React.ReactElement {
  const defaults = useWorkflowEditorSelector(props.draftStore, (draft) => draft.defaults);
  const workflowRoles = useWorkflowEditorSelector(props.draftStore, (draft) => draft.roles);
  const workflowInputs = useWorkflowEditorSelector(props.draftStore, (draft) => draft.inputs);
  const engine = useWorkflowStepEngineSummary({ step: props.step, defaults, workflowRoles, workflowInputs,
    ...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts }) });
  return <Text testID={props.testID} style={styles.kindLine} numberOfLines={1}>{`${props.kindLabel} \u00b7 ${engine}`}</Text>;
}

const styles = StyleSheet.create((theme) => ({
  layer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 10,
  },
  fillAbsolute: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  // Lab wc `.wc-io.ovl`: inset from the canvas below the band, a little closer at the top than at the sides and foot.
  frame: {
    position: 'absolute',
    top: theme.space.s20,
    bottom: theme.space.s24,
  },
  frameFlush: { top: 0, right: 0, bottom: 0, left: 0 },
  surface: { flex: 1, overflow: 'hidden' },
  surfaceFlush: { borderRadius: 0 },
  fill: { flex: 1, minHeight: 0 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s20,
    paddingVertical: theme.space.s12,
    borderBottomWidth: RNStyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  headerCompact: { paddingHorizontal: theme.space.s12 },
  backLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingTop: theme.space.s8 },
  backLabel: { flex: 1, minWidth: 0 },
  title: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  nameField: { flexShrink: 1, minWidth: 0 },
  renameCue: { padding: theme.space.s4 },
  stepNumber: {
    ...Typography.variant('heading', 'semiBold'),
    ...Typography.tabular(),
    color: theme.colors.text.secondary,
  },
  titleText: {
    ...Typography.variant('heading', 'semiBold'),
    color: theme.colors.text.primary,
  },
  mark: { alignSelf: 'center' },
  kindLine: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  headerDivider: { width: RNStyleSheet.hairlineWidth, height: theme.space.s16, marginHorizontal: theme.space.s4, backgroundColor: theme.colors.border.strong },
  stepNav: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  stepPosition: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  columns: { flex: 1, minHeight: 0, flexDirection: 'row' },
  compactNotice: { paddingHorizontal: theme.space.s16, paddingTop: theme.space.s8 },
  // A breath of ink over the raised plane, apart from what the step does with the values (lab `.ioc.in`), so their
  // marks and counts still read on it.
  inputPaneFrame: {
    backgroundColor: fadeThemeColor(theme.colors.text.primary, 0.015),
    borderRightWidth: RNStyleSheet.hairlineWidth,
    borderRightColor: theme.colors.border.default,
  },
  outputPaneFrame: {
    borderLeftWidth: RNStyleSheet.hairlineWidth,
    borderLeftColor: theme.colors.border.default,
  },
  runSelectors: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
  centre: { flex: 1, minWidth: 0, minHeight: 0 },
  centreTabs: {
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s4,
    paddingBottom: theme.space.s12,
    alignItems: 'flex-start',
    borderBottomWidth: RNStyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  /** A phone page's tabs stand evenly between the rules above and below them. */
  pageTabs: { paddingTop: theme.space.s12 },
}));
