import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { readDiscussionReturnedTask, readDiscussionReturnedTaskWords } from '@happier-dev/protocol/discussions/content';
import type {
  WorkflowDefinitionCaptureRequestV1,
  WorkflowDefinitionCaptureResultV1,
} from '@happier-dev/protocol/workflows/actionsV1';
import { listWorkflowBlockOrdinalsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';

import { useExecutableParticipantLabel } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { ExecutableParticipantPickerBody } from '@/components/sessions/authoring/ExecutableParticipantPickerBody';
import {
  RoundButton,
  RoundButtonSizeScope,
} from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import {
  ExpandableItem,
} from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { useInlineLevelFocusReturn } from '@/keyboard/focusReturn';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import {
  MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
  Popover,
  type PopoverAnchor,
} from '@/components/ui/popover';
import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { nameCapturedAgentInputs } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { projectWorkflowFlow } from '@/components/workflows/flow/workflowFlowProjection';
import { listWorkflowPersonInputs, resolveWorkflowInputTitle } from '@/components/workflows/presentation/workflowBuiltinInputPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import { DiscussionSheetHeader } from './DiscussionInviteSheet';
import { splitTaskResultLead } from './DiscussionTaskResult';
import { readDiscussionMessagePreview } from './discussionTimelineProjection';
import type { useDiscussionWorkflowCapture } from './useDiscussionWorkflowCapture';

/** A committed message the person can build a pattern from, as the thread shows it. */
export type DiscussionPatternCaptureMessage = Readonly<{
  id: string;
  author: string;
  text: string;
}>;

/** A message as one line, as the Discussion's row reads it; a Task's result by the headline its card leads with. */
export function readPatternCaptureMessageText(
  message: Pick<DiscussionOpenedMessageV1, 'content' | 'producerV1'>,
  labels: Parameters<typeof readDiscussionMessagePreview>[1],
): string {
  const { content } = message;
  const words = content && 'parts' in content && readDiscussionReturnedTask(message)
    ? readDiscussionReturnedTaskWords(content) : null;
  const lead = words && splitTaskResultLead(words.parts.map((part) => part.t === 'text' ? part.text : '').join('')).lead;
  return readDiscussionMessagePreview(words && lead ? { ...words, parts: [{ t: 'text', text: lead }] } : words ?? content, labels)
    ?? t('session.collaboration.discussion.contentUnavailable');
}

type Capture = ReturnType<typeof useDiscussionWorkflowCapture>;
type DiscussionDraft = WorkflowDefinitionCaptureResultV1;
type DiscussionChoice = NonNullable<
  WorkflowDefinitionCaptureRequestV1['choices']
>[number];

export type WorkflowCaptureRole = DiscussionChoice['role'];

/** One piece of what happened, and what it becomes in the Workflow. */
export type WorkflowCaptureStep = Readonly<{
  id: string;
  role: WorkflowCaptureRole;
  text: string;
  usesIds: readonly string[];
  inputName?: string;
  participantInputName?: string;
  /** The step it became in the Workflow. */
  blockId?: string;
  participant?: DiscussionDraft['steps'][number]['participant'];
  perRun: boolean;
  /** Work of a Session brings its own name, who did it and what they were asked; a message has neither. */
  work?: Readonly<{ title: string; who: string | null; instruction: string }>;
}>;

export type WorkflowCaptureStepPatch = Partial<
  Pick<WorkflowCaptureStep, 'role' | 'usesIds' | 'participant' | 'perRun'>
>;

/** Something the source couldn't answer. What blocks keeps the editor closed; the rest is asked at each run. */
export type WorkflowCaptureOpenPoint = Readonly<{
  stepId: string | null;
  text: string;
  blocks: boolean;
  actions?: readonly Readonly<{ id: string; label: string; onPress: () => void }>[];
}>;

export type WorkflowCaptureReview = Readonly<{
  status: 'loading' | 'review' | 'failed';
  error: unknown;
  draft: Readonly<{
    definition: DiscussionDraft['definition'];
    inputs: DiscussionDraft['inputs'];
    steps: readonly WorkflowCaptureStep[];
  }> | null;
  openPoints: readonly WorkflowCaptureOpenPoint[];
  /** How many steps still need the person before the editor can open. */
  blocked: number;
  onRetry: () => void;
  onChooseAgain: () => void;
  onChoose: (step: WorkflowCaptureStep, patch: WorkflowCaptureStepPatch) => void;
  /** Editing what a step is asked is typed here and read again once the field is left. */
  onInstruction?: (step: WorkflowCaptureStep, instruction: string) => void;
  onInstructionDone?: () => void;
  onInputPerRun?: (name: string, perRun: boolean) => void;
}>;

export type WorkflowCaptureChoices = Readonly<{
  /** Only the groups that hold something, in reading order; one group needs no title. */
  groups: readonly Readonly<{
    id: string;
    title?: string;
    items: readonly Readonly<{ id: string; title: string; detail?: string }>[];
  }>[];
  chosen: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onReview: () => void;
  /** What stands in the list's place while it is read or can't be. */
  state?: Readonly<{ kind: 'loading' }> | Readonly<{ kind: 'failed'; error: unknown; onRetry: () => void }>;
}>;

type CaptureChoiceCopy = Readonly<{
  icon: IconName;
  title: string;
  subtitle: string;
  choose: string;
  /** What an empty list says; without its own title there is nothing to save yet. */
  emptyTitle?: string;
  empty?: string;
}>;

type WorkflowCaptureCopy = CaptureChoiceCopy & Readonly<{
  change: string;
  needsReview: string;
  privacy: string;
  roleInput: string;
}>;

type CapturePanelPlace = Readonly<{
  open: boolean;
  anchorRef?: React.RefObject<View | null>;
  anchor?: PopoverAnchor;
  onClose: () => void;
}>;

const PANEL_WIDTH = 440;

type PatternCaptureProps = Readonly<{
  capture: Capture;
  anchorRef: React.RefObject<View | null>;
  discussionTitle: string;
  accountLifetime: ServerAccountScopeLifetime;
}>;

// Keep the draft with this control when its editor is temporarily closed.
export function DiscussionPatternCapturePanel(
  props: PatternCaptureProps & Readonly<{ messages: readonly DiscussionPatternCaptureMessage[] | null }>,
) {
  const [chosen, setChosen] = React.useState<ReadonlySet<string>>(() => new Set());
  const [typedName, setName] = React.useState<string | null>(null);
  const reviewed = React.useRef<readonly string[]>([]);
  return props.messages === null ? null : (
    <DiscussionPatternCaptureEditor {...props} messages={props.messages}
      chosen={chosen} setChosen={setChosen} typedName={typedName} setName={setName} reviewed={reviewed} />
  );
}

/**
 * Save as pattern (lab T4s/Sp): from the Discussion's ⋯, choose the messages, review the steps built from
 * them (what each uses, who answers, what is asked each run), then open the unsaved draft in the Workflow
 * editor. The capture hook owns every read and the handoff; nothing here saves, starts or builds a graph.
 */
function DiscussionPatternCaptureEditor(
  props: PatternCaptureProps & Readonly<{
    messages: readonly DiscussionPatternCaptureMessage[];
    chosen: ReadonlySet<string>;
    setChosen: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
    typedName: string | null;
    setName: React.Dispatch<React.SetStateAction<string | null>>;
    reviewed: React.RefObject<readonly string[]>;
  }>,
) {
  const { capture, chosen, setChosen, typedName, setName, reviewed } = props;
  const { state } = capture;
  const choosing = state.status === 'selection';
  // The name starts as the Discussion's title: an editable, prefilled value, never a placeholder.
  const name = typedName ?? props.discussionTitle;
  // Choosing again starts from what was built last time; a fresh open starts empty.
  const requestIds = state.request?.messageIds;
  React.useEffect(() => {
    if (choosing && requestIds?.length) setChosen(new Set(requestIds));
  }, [choosing, requestIds, setChosen]);
  if (state.request?.messageIds.length)
    reviewed.current = state.request.messageIds;

  const toggle = React.useCallback(
    (id: string) => setChosen((previous) => toggled(previous, id)),
    [setChosen],
  );
  const reviewChosen = React.useCallback(() => {
    const ids = props.messages
      .filter((message) => chosen.has(message.id))
      .map((message) => message.id);
    if (ids.length)
      void capture.review({ messageIds: ids, choices: undefined });
  }, [capture, chosen, props.messages]);
  const chooseAgain = React.useCallback(() => {
    setChosen(new Set(reviewed.current));
    void capture.review({ messageIds: [] });
  }, [capture, reviewed, setChosen]);
  const choose = React.useCallback(
    (step: WorkflowCaptureStep, patch: WorkflowCaptureStepPatch) => {
      const current = state.request?.choices ?? [];
      const base = current.find((choice) => choice.messageId === step.id) ?? {
        messageId: step.id,
        role: step.role,
      };
      const { usesIds, ...rest } = patch;
      void capture.review({
        choices: [
          ...current.filter((choice) => choice.messageId !== step.id),
          { ...base, ...rest, ...(usesIds ? { dependsOnMessageIds: [...usesIds] } : {}) },
        ],
      });
    },
    [capture, state.request?.choices],
  );
  const openEditor = React.useCallback(() => {
    capture.openEditor({ name: name.trim() || props.discussionTitle });
    capture.close();
  }, [capture, name, props.discussionTitle]);

  const draft = state.draft;
  // The captured text also carries facts for the Agent, such as an unverified guest; people read the message itself.
  const messageTexts = new Map(props.messages.map((message) => [message.id, message.text]));
  const blocked = new Set(draft?.unresolved.map((item) => item.messageId)).size;
  const sourceCount =
    draft?.provenance.messages.length ?? state.request?.messageIds.length ?? 0;
  return (
    <WorkflowCapturePanel
      open
      anchorRef={props.anchorRef}
      onClose={capture.close}
      copy={{
        icon: 'bookmark',
        title: t('workflows.start.capture.title'),
        subtitle: t('workflows.start.capture.subtitle', { title: props.discussionTitle }),
        choose: t('workflows.start.capture.chooseDescription'),
        empty: t('workflows.start.capture.emptyBody'),
        change: t('workflows.start.capture.changeMessages'),
        needsReview: t('workflows.start.capture.needsReview', { count: blocked }),
        privacy: t('workflows.start.capture.privacy', { count: sourceCount }),
        roleInput: t('workflows.start.capture.roleInput'),
      }}
      name={name}
      onNameChange={setName}
      choices={choosing ? {
        groups: [{ id: 'messages', items: props.messages.map((message) => ({
          id: message.id, title: message.author, detail: message.text })) }],
        chosen,
        onToggle: toggle,
        onReview: reviewChosen,
      } : null}
      review={{
        status: state.status === 'failed' || state.status === 'loading' ? state.status : 'review',
        error: state.error,
        draft: draft ? {
          definition: draft.definition,
          inputs: draft.inputs,
          steps: draft.steps.map(({ messageId, dependsOnMessageIds, ...step }) => ({
            ...step, text: messageTexts.get(messageId) ?? step.text, id: messageId, usesIds: dependsOnMessageIds })),
        } : null,
        openPoints: draft?.unresolved.map((item) => ({ stepId: item.messageId, blocks: true,
          text: t(`workflows.start.capture.reasons.${item.reason}`) })) ?? [],
        blocked,
        onRetry: () => void capture.review(),
        onChooseAgain: chooseAgain,
        onChoose: choose,
        onInputPerRun: draft?.provenance.workflow ? undefined
          : (inputName, perRun) => void capture.setInputPerRun(inputName, perRun),
      }}
      canOpenEditor={capture.canOpenEditor}
      openingEditor={state.status === 'loading'}
      onOpenEditor={openEditor}
      accountLifetime={props.accountLifetime}
    />
  );
}

export function toggled(previous: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(previous);
  if (!next.delete(id)) next.add(id);
  return next;
}

/**
 * Make a Workflow of what happened: choose the pieces, settle what is open, then open the unsaved draft in the
 * editor. A Discussion's messages and a Session's work both come here; each keeps its own reads and handoff.
 */
export function WorkflowCapturePanel(props: CapturePanelPlace & Readonly<{
  copy: WorkflowCaptureCopy;
  name: string;
  onNameChange: (name: string) => void;
  /** Present while the person chooses; the review shows otherwise. */
  choices: WorkflowCaptureChoices | null;
  review: WorkflowCaptureReview;
  canOpenEditor: boolean;
  openingEditor: boolean;
  onOpenEditor: () => void;
  accountLifetime: ServerAccountScopeLifetime;
}>) {
  const { choices, copy } = props;
  return (
    <CapturePanelFrame
      {...props}
      action={choices ? (
        <RoundButton
          testID="discussion-pattern-capture-review"
          size="small"
          title={t('workflows.start.capture.reviewSteps')}
          disabled={choices.chosen.size === 0 || choices.state !== undefined}
          onPress={choices.onReview}
        />
      ) : (
        <OpenInEditorButton disabled={!props.canOpenEditor} loading={props.openingEditor} onPress={props.onOpenEditor} />
      )}
    >
      {choices ? (
        <Choose choices={choices} copy={copy} />
      ) : (
        <Review
          review={props.review}
          copy={copy}
          name={props.name}
          onNameChange={props.onNameChange}
          accountLifetime={props.accountLifetime}
        />
      )}
    </CapturePanelFrame>
  );
}

const NONE_CHOSEN: ReadonlySet<string> = new Set();

/**
 * Choose from what happened and open an editor with it, when there are no steps to settle first. Choosing nothing is
 * fine, and so is work that can't be read: what always comes along is enough to start. The choice outlives a refusal.
 */
export function CaptureChoicePanel(props: CapturePanelPlace & Readonly<{
  copy: CaptureChoiceCopy;
  groups: WorkflowCaptureChoices['groups'];
  state?: WorkflowCaptureChoices['state'];
  /** Gets the chosen rows in reading order; answers why the editor didn't open, or `null` once it has. */
  openEditor: (chosenIds: readonly string[]) => Promise<string | null>;
}>) {
  const { groups, onClose, state } = props;
  const [chosen, setChosen] = React.useState(NONE_CHOSEN);
  const [opening, setOpening] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  // A second press can arrive before the button draws as busy.
  const running = React.useRef(false);
  const openEditor = async () => {
    if (running.current) return;
    running.current = true;
    setOpening(true);
    setProblem(null);
    try {
      const refusal = await props.openEditor(groups.flatMap((group) => group.items)
        .filter((item) => chosen.has(item.id)).map((item) => item.id));
      if (refusal === null) onClose();
      else setProblem(refusal);
    } finally {
      running.current = false;
      setOpening(false);
    }
  };
  const choices = { groups, state, chosen, onToggle: (id: string) => {
    setProblem(null);
    setChosen((current) => toggled(current, id));
  } };
  return (
    <CapturePanelFrame
      {...props}
      action={<OpenInEditorButton disabled={state?.kind === 'loading'} loading={opening} onPress={() => { void openEditor(); }} />}
    >
      {problem === null ? null : (
        <SurfaceStateCard
          testID="discussion-pattern-capture-problem"
          size="line"
          layout="inline"
          kind="warning"
          accessibilitySemantics="alert"
          title={problem}
        />
      )}
      <Choose choices={choices} copy={props.copy} />
    </CapturePanelFrame>
  );
}

function OpenInEditorButton(props: Readonly<{ disabled: boolean; loading: boolean; onPress: () => void }>) {
  return (
    <RoundButton
      testID="discussion-pattern-capture-open-editor"
      size="small"
      title={t('workflows.start.capture.openInEditor')}
      {...props}
    />
  );
}

function CapturePanelFrame(props: CapturePanelPlace & Readonly<{
  copy: Pick<CaptureChoiceCopy, 'icon' | 'title' | 'subtitle'>;
  action: React.ReactNode;
  children: React.ReactNode;
}>) {
  const { copy } = props;
  const footer = (
    <RoundButtonSizeScope size="small" presentation="uniform">
      <View style={styles.footer}>
        <RoundButton
          testID="discussion-pattern-capture-cancel"
          size="small"
          display="inverted"
          title={t('common.cancel')}
          onPress={props.onClose}
        />
        <View style={styles.footerEnd}>
          {props.action}
        </View>
      </View>
    </RoundButtonSizeScope>
  );

  return (
    <Popover
      open={props.open}
      anchorRef={props.anchorRef}
      anchor={props.anchor}
      placement="bottom"
      gap={6}
      maxHeightCap={720}
      maxWidthCap={PANEL_WIDTH}
      fit="shift"
      phonePresentation="sheet"
      sheetHeader="none"
      accessibilityLabel={copy.title}
      onRequestClose={props.onClose}
      backdrop={{ enabled: false }}
      portal={MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS}
    >
      {({ maxHeight }) => (
        <FloatingOverlay
          maxHeight={maxHeight}
          surfaceChrome="theme"
          scrollEnabled
          keyboardShouldPersistTaps="handled"
          header={
            <View style={styles.header}>
              <DiscussionSheetHeader
                icon={copy.icon}
                title={copy.title}
                subtitle={copy.subtitle}
              />
            </View>
          }
          footer={footer}
        >
          <View testID="discussion-pattern-capture" style={styles.body}>
            {props.children}
          </View>
        </FloatingOverlay>
      )}
    </Popover>
  );
}

function Choose({ choices, copy }: Readonly<{ choices: Omit<WorkflowCaptureChoices, 'onReview'>; copy: CaptureChoiceCopy }>) {
  const { state } = choices;
  if (state) {
    return state.kind === 'loading' ? (
      <SurfaceStateCard
        testID="discussion-pattern-capture-sources-loading"
        size="line"
        layout="inline"
        kind="loading"
        accessibilitySemantics="status"
        title={t('workflows.start.capture.session.loading')}
      />
    ) : (
      <SurfaceStateCard
        testID="discussion-pattern-capture-sources-failed"
        size="line"
        layout="inline"
        kind="error"
        accessibilitySemantics="alert"
        title={t('workflows.start.capture.session.loadFailed')}
        reason={resolveWorkflowProblemPresentation(state.error).message}
        action={{
          testID: 'discussion-pattern-capture-sources-retry',
          label: t('workflows.start.retry.action'),
          onPress: state.onRetry,
        }}
      />
    );
  }
  if (choices.groups.every((group) => group.items.length === 0)) {
    return (
      <SurfaceStateCard
        testID="discussion-pattern-capture-empty"
        size="line"
        layout="inline"
        kind="empty"
        title={copy.emptyTitle ?? t('workflows.start.capture.emptyTitle')}
        reason={copy.empty}
      />
    );
  }
  return (
    <View>
      <CollectionListGroupLabel
        first
        presentation="menu"
        title={t('workflows.start.capture.chooseTitle')}
        trailing={
          choices.chosen.size > 0 ? (
            <Text style={styles.count}>
              {t('workflows.start.capture.chosenCount', {
                count: choices.chosen.size,
              })}
            </Text>
          ) : undefined
        }
      />
      <Text style={styles.description}>{copy.choose}</Text>
      {choices.groups.map((group) => (
        <View key={group.id}>
          {group.title ? (
            <CollectionListGroupLabel presentation="menu" title={group.title} />
          ) : null}
          {group.items.map((item) => {
            const selected = choices.chosen.has(item.id);
            return (
              <Item
                key={item.id}
                testID={`discussion-pattern-capture-message:${item.id}`}
                density="compact"
                rowRole="menu"
                showChevron={false}
                showDivider={false}
                selected={selected}
                accessibilityRole="checkbox"
                accessibilityChecked={selected}
                leftElement={
                  <Icon
                    name={selected ? 'check-square' : 'square'}
                    size={ICON_SIZE.sm}
                  />
                }
                title={item.title}
                titleLines={item.detail === undefined ? 2 : 1}
                subtitle={item.detail}
                subtitleLines={2}
                onPress={() => choices.onToggle(item.id)}
              />
            );
          })}
        </View>
      ))}
    </View>
  );
}

function Review(
  props: Readonly<{
    review: WorkflowCaptureReview;
    copy: WorkflowCaptureCopy;
    name: string;
    onNameChange: (name: string) => void;
    accountLifetime: ServerAccountScopeLifetime;
  }>,
) {
  const { copy, review } = props;
  const { draft } = review;
  const language = usePreferredLanguage();
  const definition = draft?.definition;
  // A Session's steps stay editable here: each one is a piece of its work, with its own words and uses.
  const showsFlow = Boolean(definition) && !draft?.steps.some((step) => step.work);
  // The ordinary Flow owner reads the exact draft that editor intake and Save consume.
  // Message roles below exist only to repair an unresolved source selection.
  const flow = React.useMemo(() => definition && showsFlow ? projectWorkflowFlow(definition) : null, [definition, language, showsFlow]);
  // A Session's workflow asks in the order it runs; the chips keep the order of the steps above them.
  const stepOf = (input: { name: string }) => draft?.steps.findIndex((step) => step.work
    && (step.inputName === input.name || step.participantInputName === input.name)) ?? -1;
  const inputs = definition ? [...listWorkflowPersonInputs(nameCapturedAgentInputs(definition).inputs)].sort((left, right) => stepOf(left) - stepOf(right)) : [];
  const numbers = React.useMemo(() => {
    const map = new Map<string, number>();
    if (showsFlow) return map;
    // Once the pieces form a Workflow, each one carries the number its step has in the editor. Something asked at each run is no step.
    const ordinals = definition ? listWorkflowBlockOrdinalsV1(definition.blocks) : null;
    draft?.steps
      .filter((step) => step.role !== 'exclude' && !(step.work && step.role === 'input'))
      .forEach((step, index) => map.set(step.id, Number(ordinals?.get(step.blockId ?? '') ?? index + 1)));
    return map;
  }, [definition, draft, showsFlow]);
  const pointsByStep = new Map<string, WorkflowCaptureOpenPoint[]>();
  for (const point of review.openPoints)
    if (point.stepId !== null)
      pointsByStep.set(point.stepId, [...(pointsByStep.get(point.stepId) ?? []), point]);
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const isExpanded = (id: string) => expanded.has(id) || pointsByStep.get(id)?.some((point) => point.blocks) === true;
  const toggle = (id: string, next: boolean) =>
    setExpanded((previous) => {
      const updated = new Set(previous);
      if (next) updated.add(id);
      else updated.delete(id);
      return updated;
    });
  const problem =
    review.status === 'failed'
      ? resolveWorkflowProblemPresentation(review.error)
      : null;
  const kept = definition ? [] : draft?.steps.filter((step) => step.role !== 'exclude') ?? [];
  // A Session's piece is asked for when it is an input; only a message can be asked again as a step.
  const askable = kept.filter((step) => !step.work || step.role === 'input');
  const inputTitle = (input: (typeof inputs)[number]) => {
    const step = draft?.steps[stepOf(input)];
    if (step?.work) return step.inputName === input.name ? step.work.title
      : t('workflows.start.capture.session.agentFor', { number: numbers.get(step.id) ?? 0 });
    return input.presentation?.title === undefined && input.name === 'participants'
      ? t('workflows.builtins.patternInputs.participants') : resolveWorkflowInputTitle(input);
  };

  return (
    <View style={styles.review}>
      <FieldItem label={t('workflows.start.capture.name')} style={styles.inset}>
        <FieldTextInput
          testID="discussion-pattern-capture-name"
          accessibilityLabel={t('workflows.start.capture.name')}
          value={props.name}
          selectTextOnFocus
          onChangeText={props.onNameChange}
        />
      </FieldItem>
      {problem ? (
        <SurfaceStateCard
          testID="discussion-pattern-capture-failed"
          size="line"
          layout="inline"
          kind="error"
          accessibilitySemantics="alert"
          title={t('workflows.start.capture.failedTitle')}
          reason={problem.message}
          action={{
            label: t('workflows.start.retry.action'),
            onPress: review.onRetry,
          }}
        />
      ) : null}
      {review.blocked > 0 && review.status === 'review' ? (
        <SurfaceStateCard
          testID="discussion-pattern-capture-needs-review"
          size="line"
          layout="inline"
          kind="warning"
          accessibilitySemantics="status"
          title={copy.needsReview}
          reason={review.openPoints.find((point) => point.stepId === null)?.text}
        />
      ) : null}
      <View>
        <CollectionListGroupLabel
          presentation="menu"
          title={t('workflows.start.capture.stepsTitle')}
          trailing={
            <TextLinkButton
              testID="discussion-pattern-capture-change"
              size="meta"
              label={copy.change}
              onPress={review.onChooseAgain}
            />
          }
        />
        {review.status === 'loading' ? (
          <SurfaceStateCard
            testID="discussion-pattern-capture-loading"
            size="line"
            layout="inline"
            kind="loading"
            accessibilitySemantics="status"
            title={t('workflows.start.capture.building')}
          />
        ) : null}
        {draft ? (
          <ItemGroup
            header="none"
            surface="sheet"
            style={review.status === 'loading' ? styles.stale : undefined}
          >
            {flow ? flow.nodes.map((node, index) => (
              <Item
                key={node.nodeId}
                testID={`discussion-pattern-capture-step:${node.nodeId}`}
                density="compact"
                title={node.label}
                subtitle={node.labelDetail}
                showChevron={false}
                showDivider={index < flow.nodes.length - 1}
                leftElement={<Text style={styles.number}>{node.stepOrdinal ?? '–'}</Text>}
              />
            )) : draft.steps.map((step, index) => (
              <CaptureStepRow
                key={step.id}
                step={step}
                number={numbers.get(step.id) ?? null}
                numbers={numbers}
                // A message can only use what was said before it; a Session's work has no such order.
                usable={draft.steps.filter((other, position) =>
                  other.role !== 'exclude' && other.id !== step.id && (step.work ? true : position < index))}
                points={pointsByStep.get(step.id) ?? NO_POINTS}
                roleInput={copy.roleInput}
                expanded={isExpanded(step.id)}
                onExpandedChange={(next) => toggle(step.id, next)}
                last={index === draft.steps.length - 1}
                disabled={review.status === 'loading'}
                onChoose={(patch) => {
                  // A row the person is settling stays open once its reason clears.
                  toggle(step.id, true);
                  review.onChoose(step, patch);
                }}
                onInstruction={review.onInstruction && ((instruction) => {
                  toggle(step.id, true);
                  review.onInstruction?.(step, instruction);
                })}
                onInstructionDone={review.onInstructionDone}
                accountLifetime={props.accountLifetime}
              />
            ))}
          </ItemGroup>
        ) : null}
      </View>
      {draft ? (
        <View>
          <CollectionListGroupLabel
            presentation="menu"
            title={t('workflows.start.capture.askedTitle')}
          />
          <View testID="discussion-pattern-capture-asked" style={styles.chips}>
            {definition ? inputs.map((input) => {
              const chip = { name: input.name, title: inputTitle(input), perRun: input.required,
                onToggle: review.onInputPerRun && review.status === 'review'
                  ? () => review.onInputPerRun?.(input.name, !input.required) : undefined };
              return input.inputType && 'hostType' in input.inputType && input.inputType.hostType === 'agentParticipant'
                ? <CaptureParticipantInputChip key={input.name} {...chip}
                    value={draft.inputs[input.name] ?? input.default} serverId={props.accountLifetime.scope.serverId} />
                : <CaptureInputChip key={input.name} {...chip} />;
            }) : askable.map((step) => (
              <SelectionListFilterChip
                key={step.id}
                filter={{
                  id: `ask:${step.id}`,
                  testID: `discussion-pattern-capture-ask:${step.id}`,
                  label: t('workflows.start.capture.askEachRun'),
                  valueLabel: step.work?.title ?? stepInputLabel(step, numbers.get(step.id) ?? 0),
                  icon: <Icon name={step.role === 'step' ? 'users' : 'chat-circle'} size={ICON_SIZE.xs} />,
                  selected: step.perRun,
                  onToggle: step.work ? undefined : () => {
                    if (review.status !== 'loading')
                      review.onChoose(step, { perRun: !step.perRun });
                  },
                }}
              />
            ))}
          </View>
          {(definition ? inputs.length > 0 : askable.some((step) => step.perRun)) ? null : (
            <Text style={styles.description}>
              {t('workflows.start.capture.askedNone')}
            </Text>
          )}
        </View>
      ) : null}
      <View style={styles.note}>
        <Icon name="lock" size={ICON_SIZE.xs} />
        <Text style={styles.noteText}>
          {copy.privacy}
        </Text>
      </View>
    </View>
  );
}

const NO_POINTS: readonly WorkflowCaptureOpenPoint[] = [];

type CaptureInputChipProps = Readonly<{
  name: string; title: string; perRun: boolean; valueLabel?: string; onToggle?: () => void;
}>;

function CaptureInputChip(props: CaptureInputChipProps) {
  return <SelectionListFilterChip filter={{
    id: `ask:${props.name}`, testID: `discussion-pattern-capture-ask:${props.name}`,
    label: t('workflows.start.capture.askEachRun'), valueLabel: props.title,
    valueQualifier: props.valueLabel, selected: props.perRun, onToggle: props.onToggle,
  }} />;
}

function CaptureParticipantInputChip(props: CaptureInputChipProps & Readonly<{ value: unknown; serverId: string }>) {
  const label = useExecutableParticipantLabel(props.value, props.serverId);
  return <CaptureInputChip {...props} valueLabel={label} />;
}

function stepInputLabel(step: WorkflowCaptureStep, number: number): string {
  if (step.role === 'step')
    return t('workflows.start.capture.agentFor', { number });
  return step.inputName === 'question'
    ? t('workflows.start.capture.question')
    : t('workflows.start.capture.context', { number });
}

function CaptureStepRow(
  props: Readonly<{
    step: WorkflowCaptureStep;
    number: number | null;
    numbers: ReadonlyMap<string, number>;
    usable: readonly WorkflowCaptureStep[];
    points: readonly WorkflowCaptureOpenPoint[];
    roleInput: string;
    expanded: boolean;
    onExpandedChange: (next: boolean) => void;
    last: boolean;
    disabled: boolean;
    onChoose: (patch: WorkflowCaptureStepPatch) => void;
    onInstruction?: (instruction: string) => void;
    onInstructionDone?: () => void;
    accountLifetime: ServerAccountScopeLifetime;
  }>,
) {
  const { theme } = useUnistyles();
  const { points, step } = props;
  const { work } = step;
  const participant = useExecutableParticipantLabel(
    step.participant,
    props.accountLifetime.scope.serverId,
  );
  // Something asked at each run has no number: it goes by its own title.
  const uses = step.usesIds.flatMap((id) => props.numbers.get(id) ?? props.usable.find((other) => other.id === id)?.work?.title ?? []);
  const title =
    work
      ? work.title
      : step.role === 'exclude'
      ? t('workflows.start.capture.leftOut')
      : step.role === 'step'
        ? participant
          ? t('workflows.start.capture.answers', { name: participant })
          : t('workflows.start.capture.someoneAnswers')
        : stepInputLabel(step, props.number ?? 0);
  const excerpt =
    step.text.trim() ||
    t('session.collaboration.discussion.contentUnavailable');
  const usesText = uses.length > 0 && step.role !== 'exclude'
    ? t('workflows.start.capture.uses', { steps: uses.join(', ') }) : null;
  const subtitle = [
    step.role === 'exclude' && work ? t('workflows.start.capture.leftOut') : null,
    usesText,
    work ? work.who : excerpt,
  ].filter(Boolean).join(' · ') || undefined;
  const [browsingParticipants, setBrowsingParticipants] = React.useState(false);
  // Back (or a choice) returns focus to the Who answers row the picker replaced.
  const participantFocus = useInlineLevelFocusReturn(browsingParticipants);
  const toggleUse = (id: string) => {
    const next = step.usesIds.includes(id)
      ? step.usesIds.filter((value) => value !== id)
      : [...step.usesIds, id];
    props.onChoose({ usesIds: next });
  };
  const blocking = points.find((point) => point.blocks);
  const attention = blocking !== undefined;
  return (
    <ExpandableItem
      testID={`discussion-pattern-capture-step:${step.id}`}
      expanded={props.expanded}
      onExpandedChange={props.onExpandedChange}
      showDivider={!props.last}
      header={({ headerProps }) => (
        <Item
          {...headerProps}
          testID={`discussion-pattern-capture-step:${step.id}:header`}
          density="compact"
          leftElement={
            <Text
              style={[
                styles.number,
                step.role === 'exclude' ? styles.muted : null,
              ]}
            >
              {props.number ?? '–'}
            </Text>
          }
          title={title}
          titleLines={1}
          subtitle={
            attention ? (
              <Text style={styles.attention}>
                {blocking.text}
              </Text>
            ) : (
              subtitle
            )
          }
          subtitleLines={attention ? 0 : 1}
          keepChevronWithRightElement
          rightElement={
            work ? step.role === 'input' ? (
              <StatusPill
                testID={`discussion-pattern-capture-step-input:${step.id}`}
                variant="neutral"
                shape="capsule"
                hideDot
                labelVariant="phrase"
                label={props.roleInput}
              />
            ) : undefined : step.role === 'step' && step.perRun ? (
              <StatusPill
                testID={`discussion-pattern-capture-step-input:${step.id}`}
                variant="neutral"
                shape="capsule"
                hideDot
                labelVariant="phrase"
                label={stepInputLabel(step, props.number ?? 0)}
              />
            ) : undefined
          }
          accessibilityLabel={`${props.number ?? ''} ${title}. ${attention ? points.map((point) => point.text).join(' ') : subtitle ?? ''}`}
        />
      )}
    >
      <View style={styles.stepBody}>
        {browsingParticipants ? <ExecutableParticipantPickerBody
          accountLifetime={props.accountLifetime}
          backRef={participantFocus.attachEntry}
          multiple={false}
          selected={step.participant}
          onResolve={picked => {
            setBrowsingParticipants(false);
            if (!picked || !('kind' in picked) || !props.accountLifetime.isCurrent()) return;
            // Whoever uses the pattern later brings their own Agent and model.
            if (picked.kind === 'agent') {
              const { presetEngineFallback: _ownEngine, ...participant } = picked;
              props.onChoose({ participant });
            } else props.onChoose({ participant: picked });
          }}
        /> : <>
        {points.map((point, index) => point === blocking && !point.actions ? null : (
          <View key={index} style={styles.point}>
            {point === blocking ? null : (
              <Text style={point.blocks ? styles.attention : styles.pointText}>{point.text}</Text>
            )}
            {point.actions ? (
              <View style={styles.pointActions}>
                {point.actions.map((action) => (
                  <TextLinkButton
                    key={action.id}
                    testID={`discussion-pattern-capture-point:${step.id}:${action.id}`}
                    size="meta"
                    label={action.label}
                    disabled={props.disabled}
                    onPress={action.onPress}
                  />
                ))}
              </View>
            ) : null}
          </View>
        ))}
        {attention && !work ? (
          <Text style={styles.excerpt} numberOfLines={3}>
            {excerpt}
          </Text>
        ) : null}
        {work && step.role === 'step' && props.onInstruction ? (
          <FieldItem label={t('workflows.start.capture.session.instruction')} style={styles.inset}>
            <FieldTextInput
              testID={`discussion-pattern-capture-instruction:${step.id}`}
              accessibilityLabel={t('workflows.start.capture.session.instruction')}
              value={work.instruction}
              multiline
              minLines={2}
              growWithText
              onChangeText={props.onInstruction}
              onBlur={props.onInstructionDone}
            />
          </FieldItem>
        ) : null}
        <SegmentedChoiceItem<WorkflowCaptureRole>
          testIDPrefix={`discussion-pattern-capture-role:${step.id}`}
          title={t('workflows.start.capture.usedAs')}
          density="compact"
          disabled={props.disabled}
          options={work ? [
            { id: 'step', label: t('workflows.start.capture.roleStep') },
            { id: 'input', label: props.roleInput },
            { id: 'exclude', label: t('workflows.start.capture.roleExclude') },
          ] : [
            { id: 'input', label: props.roleInput },
            { id: 'step', label: t('workflows.start.capture.roleStep') },
            { id: 'exclude', label: t('workflows.start.capture.roleExclude') },
          ]}
          value={step.role}
          onChange={(role) => props.onChoose({ role })}
        />
        {step.role !== 'exclude' && props.usable.length > 0 ? (
          <View>
            <Text style={styles.subLabel}>
              {t('workflows.start.capture.usesLabel')}
            </Text>
            {props.usable.map((other) => {
              const checked = step.usesIds.includes(
                other.id,
              );
              const number = props.numbers.get(other.id);
              return (
                <Item
                  key={other.id}
                  testID={`discussion-pattern-capture-use:${step.id}:${other.id}`}
                  density="tight"
                  rowRole="menu"
                  showChevron={false}
                  showDivider={false}
                  disabled={props.disabled}
                  accessibilityRole="checkbox"
                  accessibilityChecked={checked}
                  leftElement={
                    <Icon
                      name={checked ? 'check-square' : 'square'}
                      size={ICON_SIZE.sm}
                      color={
                        checked
                          ? theme.colors.text.primary
                          : theme.colors.text.secondary
                      }
                    />
                  }
                  title={[number, other.work?.title ?? (other.text.trim() || stepInputLabel(other, number ?? 0))].filter((part) => part !== undefined).join(' · ')}
                  titleLines={1}
                  onPress={() => toggleUse(other.id)}
                />
              );
            })}
          </View>
        ) : null}
        {step.role === 'step' && !work ? (
          <Item
            testID={`discussion-pattern-capture-participant:${step.id}`}
            pressableRef={participantFocus.attachOrigin}
            density="compact"
            title={t('workflows.start.capture.whoAnswers')}
            detail={
              participant ?? t('workflows.start.capture.chooseParticipant')
            }
            disabled={props.disabled}
            onPress={() => setBrowsingParticipants(true)}
          />
        ) : null}
        {step.role !== 'exclude' && !work ? (
          <Item
            testID={`discussion-pattern-capture-per-run:${step.id}`}
            density="compact"
            title={t('workflows.start.capture.askEachRun')}
            showChevron={false}
            subtitle={
              step.perRun
                ? t('workflows.start.capture.askEachRunOn')
                : t('workflows.start.capture.askEachRunOff')
            }
            rightElement={
              <Switch
                value={step.perRun}
                disabled={props.disabled}
                onValueChange={(perRun) => props.onChoose({ perRun })}
                accessibilityLabel={t('workflows.start.capture.askEachRun')}
              />
            }
          />
        ) : null}
        </>}
      </View>
    </ExpandableItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: { paddingTop: theme.space.s8 },
  body: { paddingBottom: theme.space.s8 },
  // Text and fields start on the menu rows' text edge, under the section labels.
  inset: { paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx },
  review: { gap: theme.space.s12 },
  stale: { opacity: 0.6 },
  stepBody: {
    paddingHorizontal: theme.space.s12,
    paddingBottom: theme.space.s8,
    gap: theme.space.s4,
  },
  description: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s12,
    paddingBottom: theme.space.s6,
  },
  excerpt: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
  },
  subLabel: {
    ...Typography.variant('meta', 'semiBold'),
    color: theme.colors.text.secondary,
    paddingTop: theme.space.s6,
    paddingHorizontal: theme.space.s4,
  },
  count: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  number: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
    minWidth: MENU_ROW_METRICS.iconBoxSizePx,
    textAlign: 'center',
  },
  muted: { color: theme.colors.text.tertiary },
  attention: {
    ...Typography.variant('meta'),
    color: theme.colors.state.attention.textForeground,
  },
  point: { gap: theme.space.s4, paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx },
  pointText: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  pointActions: { flexDirection: 'row', gap: theme.space.s12 },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s12,
  },
  noteText: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    flex: 1,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s10,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s12,
  },
  footerEnd: { marginLeft: 'auto' },
}));
