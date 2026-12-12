import * as React from 'react';
import { ScrollView, StyleSheet as RNStyleSheet, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
  findWorkflowBlock,
  updateWorkflowBlock,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { projectWorkflowResultFields } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';

import { happierRaisedEdgeStyle } from '@happier-dev/plugin-ui/presentation';

import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { fieldBoxShapeStyle, resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import {
  resolveEffectiveWorkflowStepExecution,
  workflowIssuesForBlock,
  type WorkflowDraftValidation,
} from '@/sync/domains/workflows/workflowAuthoring';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
  withWorkflowAuthoringEngine,
  withWorkflowAuthoringEngineFields,
} from '@/sync/domains/workflows/workflowAuthoringEngineSelection';
import { t } from '@/text';

import type { WorkflowInspectorProps } from '../WorkflowInspector';
import { WorkflowStepWhoChips } from '../WorkflowBlockOptions';
import { withoutWorkflowStepEngine } from '../WorkflowStepInspector';
import { WorkflowStepEngineChip } from '../WorkflowStepCardChips';
import { WorkflowFieldPair, WorkflowKindCardLabelTrack } from '../WorkflowStepDataEditor';
import { WorkflowStepPrompt } from '../WorkflowStepEditor';
import { workflowEditorStyles } from '../workflowEditorStyles';
import type { WorkflowAuthoringComposerCustody } from '@/components/sessions/authoring/authoringComposerCustody';
import {
  type WorkflowEditorDraftStore,
  useWorkflowEditorSelector,
} from '../workflowEditorDraftStore';
import { resolveWorkflowPromptReferenceStates } from '../workflowPromptSuggestions';

const readDraft = (draft: WorkflowEditorDraft) => draft;

/**
 * The Step I/O overlay's Step tab (Plan D `OD-D3`): who runs the step (its Agent on one Option A row, then its
 * Session settings as the chip set), the prompt in the real composer, and the Result's shape as one line that leads
 * to Output › Result. The prompt edits the same custody entry as the step's card; while the overlay is open the card
 * shows its picture, so one composer is live.
 */
export function WorkflowStepIoStepTab(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    blockId: string;
    onChange: (
      next: WorkflowEditorDraft,
      label?: string,
      committed?: boolean,
    ) => void;
    onCommitChange?: () => void;
    readValidation: (draft: WorkflowEditorDraft) => WorkflowDraftValidation;
    revealIssues: boolean;
    composerCustody: WorkflowAuthoringComposerCustody;
    composerScope: AuthoringComposerScope;
    /** The Settings tab's own inspector props: the chip set reads the same facts and writes the same draft. */
    inspector: Omit<WorkflowInspectorProps, 'draft' | 'subject'>;
    editable: boolean;
    /** Shows Output › Result; absent where it is already beside the tab. */
    onShowResult?: () => void;
    testIDPrefix: string;
  }>,
): React.ReactElement | null {
  const { draftStore, blockId, onChange, testIDPrefix } = props;
  const draft = useWorkflowEditorSelector(draftStore, readDraft);
  const block = findWorkflowBlock(draft, blockId);
  if (block === null || block.kind !== 'step') return null;
  return (
    <StepTabBody
      {...props}
      draft={draft}
      step={block}
      onChange={onChange}
      testIDPrefix={testIDPrefix}
    />
  );
}

function StepTabBody(
  props: React.ComponentProps<typeof WorkflowStepIoStepTab> &
    Readonly<{ draft: WorkflowEditorDraft; step: WorkflowStep }>,
): React.ReactElement {
  const { draft, step, onChange, testIDPrefix, draftStore } = props;
  const writeStep = React.useCallback(
    (
      update: (current: WorkflowStep) => WorkflowStep,
      label?: string,
      committed?: boolean,
    ) => {
      onChange(
        updateWorkflowBlock(draftStore.get(), step.id, (current) =>
          current.kind === 'step' ? update(current) : current,
        ),
        label,
        committed,
      );
    },
    [draftStore, onChange, step.id],
  );
  const effective = resolveEffectiveWorkflowStepExecution(draft, step);
  const engine = readWorkflowEngineChoiceV1(draft.defaults, step.execution);
  const issues = props.revealIssues
    ? workflowIssuesForBlock(props.readValidation(draft), step.id, draft)
    : [];
  const referenceStates = resolveWorkflowPromptReferenceStates(step, issues);
  const projection = projectWorkflowResultFields(step.result);
  const fieldCount =
    projection.kind === 'fields' ? projection.fields.length : 0;
  const replies = step.decisionMode !== undefined
    ? t('workflows.page.inspector.returnsDecision')
    : fieldCount > 0
      ? t('workflows.run.stepIo.repliesAsJson', { count: fieldCount })
      : t('workflows.run.stepIo.repliesAsText');
  const readCurrentDraft = React.useCallback(
    () => draftStore.get(),
    [draftStore],
  );
  const { theme } = useUnistyles();
  const box = resolveFieldBoxColors(theme);
  const stacked = React.useContext(WorkflowKindCardLabelTrack)?.stacked === true;
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.root} keyboardShouldPersistTaps="handled" testID={`${testIDPrefix}-step`}>
      <View style={styles.promptSection}>
        <Text style={styles.sectionLabel}>{t('workflows.run.stepIo.prompt')}</Text>
        {/* No card stands around the prompt here, so the shared field box is its edge (lab io-inspector). */}
        <View style={[fieldBoxShapeStyle, styles.promptBox, { borderColor: box.borderColor, backgroundColor: box.backgroundColor }, happierRaisedEdgeStyle(box.edge)]}>
          <WorkflowStepPrompt
            step={step}
            readDraft={readCurrentDraft}
            custody={props.composerCustody.entryFor(step.id)}
            composerScope={props.composerScope}
            testID={`${testIDPrefix}-step-prompt`}
            {...(referenceStates === undefined ? {} : { referenceStates })}
            accessibilityLabel={`${t('workflows.run.stepIo.prompt')} · ${workflowBlockReferenceLabel(step)}`}
            editable={props.editable}
            editing
            onChangeDocument={(document) =>
              writeStep(
                (current) => ({ ...current, document }),
                t('workflows.editor.history.document'),
                false,
              )
            }
            onChangeInput={(input) =>
              writeStep((current) => ({ ...current, input: [...input] }))
            }
            {...(props.onCommitChange === undefined
              ? {}
              : { onCommitDocument: props.onCommitChange })}
            onFocusPrompt={noop}
          />
        </View>
      </View>
      <View style={styles.fieldsSection}>
        {step.execution?.participant === undefined ? (
          <View style={[workflowEditorStyles.actionFieldRow, stacked ? workflowEditorStyles.actionFieldRowStacked : null]}>
            <WorkflowFieldPair
              label={t('workflows.run.stepIo.agent')}
              trackKey="agent"
              labelAlign="control"
            >
              <WorkflowStepEngineChip
                draft={draft}
                workflowRoles={draft.roles}
                step={step}
                effective={effective}
                engine={engine}
                editable={props.editable}
                onChangeExecutionFields={(fields) =>
                  writeStep((current) => ({
                    ...current,
                    execution: withWorkflowAuthoringEngineFields(
                      current.execution ?? {},
                      fields,
                    ),
                  }))
                }
                onChangeEngine={(next) =>
                  writeStep((current) => ({
                    ...current,
                    execution: withWorkflowAuthoringEngine(
                      current.execution ?? {},
                      next,
                    ),
                  }))
                }
                onResetEngine={() =>
                  writeStep((current) => ({
                    ...current,
                    execution: withoutWorkflowStepEngine(current.execution),
                  }))
                }
                {...(props.inspector.authoringFacts === undefined
                  ? {}
                  : { authoringFacts: props.inspector.authoringFacts })}
                testIDPrefix={`${testIDPrefix}-step-engine`}
              />
            </WorkflowFieldPair>
          </View>
        ) : null}
        <View style={[workflowEditorStyles.actionFieldRow, stacked ? workflowEditorStyles.actionFieldRowStacked : null]}>
          <WorkflowFieldPair
            label={t('workflows.page.inspector.resultTitle')}
            trackKey="reply"
            labelAlign="control"
          >
            <View style={styles.replyValue}>
              {props.onShowResult === undefined ? (
                <Text style={styles.meta} testID={`${testIDPrefix}-step-replies`}>
                  {replies}
                </Text>
              ) : (
                <TextLinkButton
                  label={replies}
                  tone="quiet"
                  onPress={props.onShowResult}
                  testID={`${testIDPrefix}-step-replies`}
                />
              )}
            </View>
          </WorkflowFieldPair>
        </View>
      </View>
      <View style={styles.chipsSection}>
        <WorkflowStepWhoChips
          {...props.inspector}
          draft={draft}
          onChange={(next) => onChange(next)}
          step={step}
          subject={{ kind: 'block', blockId: step.id }}
          title={null}
          testIDPrefix={`${testIDPrefix}-step`}
        />
      </View>
    </ScrollView>
  );
}

function noop(): void {}

const styles = StyleSheet.create((theme) => ({
  scroll: { flex: 1, minHeight: 0 },
  root: { paddingBottom: theme.space.s24 },
  promptSection: {
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s16,
    paddingBottom: theme.space.s16,
    gap: theme.space.s8,
    borderBottomWidth: RNStyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  promptBox: { paddingVertical: theme.space.s12 },
  sectionLabel: {
    ...Typography.variant('body', 'medium'),
    color: theme.colors.text.secondary,
  },
  fieldsSection: {
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s16,
    gap: theme.space.s16,
  },
  replyValue: {
    minHeight: 32,
    justifyContent: 'center',
    alignItems: 'flex-start',
  },
  chipsSection: {
    paddingTop: theme.space.s16,
  },
  meta: { ...Typography.variant('body'), color: theme.colors.text.secondary },
}));
