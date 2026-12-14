import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { WorkflowBlock, WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';

import {
  resolveSessionAuthoringAgentId,
  type SessionAuthoringControlFacts,
} from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { resolveEffectiveWorkflowStepExecution } from '@/sync/domains/workflows/workflowAuthoring';
import {
  workflowBlockCardSubtitle,
  workflowBlockReferenceLabel,
  workflowPromptFirstLine,
} from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { WORKFLOW_BLOCK_KIND_GLYPH } from '../presentation/workflowBlockKindGlyph';
import { WorkflowBlockActionsMenu, type WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import { WorkflowBlockConditionContext } from './WorkflowBlockHeading';
import { useWorkflowStepEngineSummary, WorkflowRetryPill } from './WorkflowBlockSummary';
import type { WorkflowStepRowPresentation } from './workflowActionRowPresentation';
import { useWorkflowDocumentGridStyles, WORKFLOW_STEP_CARD_MARK_PX, workflowEditorStyles } from './workflowEditorStyles';

/**
 * A step in a phone's List (lab wcv2 `canvas-authoring-390`): the card the Canvas draws, in a list. It says which
 * step this is, what runs it and what it needs, and a press opens its Step page, where it is written; the List
 * itself edits nothing but order.
 */
export function WorkflowStepListCard(props: Readonly<{
  block: WorkflowBlock;
  /** A step's workflow, for the engine it inherits. */
  draft: WorkflowEditorDraft | null;
  stepPresentation?: WorkflowStepRowPresentation;
  authoringFacts?: SessionAuthoringControlFacts;
  ordinal: number;
  visibleOrdinal: string | null;
  total: number;
  actions: readonly WorkflowBlockAction[];
  /** The block's first issue, once the page reveals issues. */
  issue: string | null;
  /** A selected Run's state word for this step. */
  accessory?: React.ReactNode;
  onOpen: (blockId: string, anchorRef: React.RefObject<View | null>) => void;
  registerPromptRef?: (blockId: string, focus: (() => void) | null) => void;
  testIDPrefix: string;
}>): React.ReactElement {
  const { block, registerPromptRef } = props;
  const { theme } = useUnistyles();
  const grid = useWorkflowDocumentGridStyles();
  const condition = React.useContext(WorkflowBlockConditionContext);
  const anchorRef = React.useRef<View | null>(null);
  const latestOpen = React.useRef(props.onOpen);
  latestOpen.current = props.onOpen;
  const open = React.useCallback(() => latestOpen.current(block.id, anchorRef), [block.id]);
  // Adding a step, or "focus the first issue", lands where the step is written: its Step page.
  React.useEffect(() => {
    registerPromptRef?.(block.id, open);
    return () => registerPromptRef?.(block.id, null);
  }, [registerPromptRef, block.id, open]);

  const rowPrefix = `${props.testIDPrefix}-${block.kind}-${block.id}`;
  const named = (block.name?.trim() ?? '') !== '';
  const identity = workflowBlockReferenceLabel({ ...block, name: undefined });
  // With no prompt beside it, an unnamed step is told apart by what it asks for.
  const name = named ? workflowBlockReferenceLabel(block)
    : (block.kind === 'step' || block.kind === 'wait' ? workflowPromptFirstLine(block.document.text) : null) ?? identity;
  const subtitle = workflowBlockCardSubtitle(block, name);
  return (
    <View ref={anchorRef} collapsable={false} testID={`${rowPrefix}-card`}
      style={[workflowEditorStyles.kindCard, workflowEditorStyles.kindCardPaper, grid.blockCard]}>
      <View style={workflowEditorStyles.stepCardRow}>
        <HappierPressable
          testID={`${rowPrefix}-open`}
          accessibilityRole="button"
          accessibilityLabel={t('workflows.a11y.stepContext', { block: name, position: props.ordinal, total: props.total })}
          {...(props.issue === null ? {} : { accessibilityHint: props.issue })}
          onPress={open}
          style={(state) => [
            workflowEditorStyles.stepCardPress,
            state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
          ]}
        >
          {block.kind === 'step' ? (
            <WorkflowStepAgentMark step={block} draft={props.draft} stepPresentation={props.stepPresentation} authoringFacts={props.authoringFacts} />
          ) : (
            <View style={workflowEditorStyles.stepCardMark} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Icon name={WORKFLOW_BLOCK_KIND_GLYPH[block.kind]} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            </View>
          )}
          <View style={workflowEditorStyles.stepCardWords}>
            <Text numberOfLines={2} style={workflowEditorStyles.headingName}>
              {props.visibleOrdinal === null ? null : (
                <Text testID={`${rowPrefix}-ordinal`} style={workflowEditorStyles.stepCardOrdinal}>{`${props.visibleOrdinal}\u2002`}</Text>
              )}
              {name}
            </Text>
            {block.kind === 'step' ? (
              <WorkflowStepEngineLine step={block} draft={props.draft} stepPresentation={props.stepPresentation}
                authoringFacts={props.authoringFacts} testID={`${rowPrefix}-engine`} />
            ) : subtitle === null ? null : (
              <Text numberOfLines={1} style={workflowEditorStyles.metaText}>{subtitle}</Text>
            )}
          </View>
          <WorkflowRetryPill block={block} testID={`${rowPrefix}-retry`} />
        </HappierPressable>
        {props.accessory ?? null}
        <WorkflowBlockActionsMenu blockLabel={name} actions={props.actions} testID={`${rowPrefix}-actions`} />
      </View>
      {condition === null && props.issue === null ? null : (
        <View style={workflowEditorStyles.stepCardFoot}>
          {condition}
          {props.issue === null ? null : (
            <Text testID={`${rowPrefix}-issue`} style={workflowEditorStyles.issueText}>{props.issue}</Text>
          )}
        </View>
      )}
    </View>
  );
}

type StepFacts = Readonly<{
  step: WorkflowStep;
  draft: WorkflowEditorDraft | null;
  stepPresentation: WorkflowStepRowPresentation | undefined;
  authoringFacts: SessionAuthoringControlFacts | undefined;
}>;

function WorkflowStepAgentMark(props: StepFacts): React.ReactElement {
  const defaults = props.draft?.defaults ?? props.stepPresentation?.defaults ?? {};
  const { agentTarget } = resolveEffectiveWorkflowStepExecution({ defaults }, props.step);
  return <ExecutionRunAgentMark size={WORKFLOW_STEP_CARD_MARK_PX} iconName={WORKFLOW_BLOCK_KIND_GLYPH.step}
    agentId={resolveSessionAuthoringAgentId({ agentTarget, facts: props.authoringFacts })} />;
}

function WorkflowStepEngineLine(props: StepFacts & Readonly<{ testID: string }>): React.ReactElement {
  const engine = useWorkflowStepEngineSummary({
    step: props.step,
    defaults: props.draft?.defaults ?? props.stepPresentation?.defaults ?? {},
    workflowRoles: props.draft?.roles ?? props.stepPresentation?.roles,
    ...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts }),
  });
  return <Text testID={props.testID} numberOfLines={1} style={workflowEditorStyles.metaText}>{engine}</Text>;
}
