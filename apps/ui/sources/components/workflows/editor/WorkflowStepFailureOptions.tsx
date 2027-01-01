import * as React from 'react';
import { View } from 'react-native';

import { supportsWorkflowFailureHandler, updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { prepareEditableWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRunWhenV1';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { workflowRetryNeedsConsentV1 } from '@happier-dev/protocol/workflows/workflowRetryV1';
import type {
  WorkflowBlock,
  WorkflowOnFailureV1,
} from '@happier-dev/protocol/workflows/workflowV1';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { HappierFieldStepper, HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { fadeThemeColor } from '@/theme/parseThemeColor';
import { workflowBlockGlyph } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { insertWorkflowEditorBlock, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { workflowEditorStyles } from './workflowEditorStyles';
import { workflowFailureSteps } from './workflowBlockEditActions';
import { WorkflowQuietAction } from './WorkflowStepInspector';
import { WorkflowFieldPair, WorkflowKindCardLabelTrack } from './WorkflowStepDataEditor';

type FailureThen = WorkflowOnFailureV1['then'];

/** The leaves that carry their own failure handling (`onFailure`) and the ones that also take a retry. */
function supportsOnFailure(
  block: WorkflowBlock,
): block is Extract<WorkflowBlock, { onFailure?: WorkflowOnFailureV1 }> {
  return (
    block.kind === 'step' ||
    block.kind === 'action' ||
    block.kind === 'workflow' ||
    block.kind === 'wait' ||
    block.kind === 'code'
  );
}
function supportsRetry(
  block: WorkflowBlock,
): block is Extract<WorkflowBlock, { kind: 'step' | 'action' | 'code' }> {
  return block.kind === 'step' || block.kind === 'action' || block.kind === 'code';
}

/** Whether a block draws any failure row (a legacy Run when, If it fails, Attempts), so a host frames them only then. */
export function hasWorkflowStepFailureOptions(block: WorkflowBlock): boolean {
  return readLegacyRunWhen(block) !== null || supportsOnFailure(block) || supportsRetry(block);
}

/** An older definition's positional Run when, read only so it can be updated through the canonical migration. */
function readLegacyRunWhen(block: WorkflowBlock) {
  return 'runWhen' in block && block.runWhen !== undefined && block.runWhen !== 'success' ? block.runWhen : null;
}

/** "Stop the run" with no handler steps is the default: no field of its own. */
function writeFailureThen(
  draft: WorkflowEditorDraft,
  blockId: string,
  then: FailureThen,
): WorkflowEditorDraft {
  return updateWorkflowBlock(draft, blockId, (current) => {
    if (!supportsOnFailure(current)) return current;
    const steps = current.onFailure?.steps;
    if (then === 'stop' && (steps === undefined || steps.length === 0)) {
      const { onFailure: _dropped, ...rest } = current;
      return rest as WorkflowBlock;
    }
    return {
      ...current,
      onFailure: { then, ...(steps === undefined ? {} : { steps }) },
    } as WorkflowBlock;
  });
}

/**
 * Whether a retry of this block can never repeat an effect: an Action whose declaration says `retrySafe`. Agent
 * steps and Code can, and a plugin Action's declaration is not read here, so its retry asks for consent (which
 * admission accepts either way).
 */
function isRetrySafe(block: Extract<WorkflowBlock, { kind: 'step' | 'action' | 'code' }>): boolean {
  return block.kind === 'action' && findActionSpec(block.actionId)?.retrySafe === true;
}

/**
 * Attempts, including the first; one is no retry. The number never grants consent to repeat what the
 * step did: `retry.allowSideEffects` is kept as the author left it and only `writeRetryConsent` writes it. The
 * canonical validator owns the number's range.
 */
function writeRetry(
  draft: WorkflowEditorDraft,
  blockId: string,
  maxAttempts: number,
  keepConsent = false,
): WorkflowEditorDraft {
  return updateWorkflowBlock(draft, blockId, (current) => {
    if (!supportsRetry(current)) return current;
    if (maxAttempts <= 1 && !(keepConsent && current.retry?.allowSideEffects === true)) {
      const { retry: _dropped, ...rest } = current;
      return rest as WorkflowBlock;
    }
    return {
      ...current,
      retry: {
        maxAttempts,
        ...(current.retry?.allowSideEffects === true ? { allowSideEffects: true as const } : {}),
      },
    } as WorkflowBlock;
  });
}

/** The author's own answer to "repeat what it did": allowing it keeps a retry (at least one), turning it off removes it. */
function writeRetryConsent(
  draft: WorkflowEditorDraft,
  blockId: string,
  allow: boolean,
): WorkflowEditorDraft {
  return updateWorkflowBlock(draft, blockId, (current) => {
    if (!supportsRetry(current)) return current;
    if (!allow) {
      const { retry: _dropped, ...rest } = current;
      return rest as WorkflowBlock;
    }
    return {
      ...current,
      retry: { maxAttempts: Math.max(current.retry?.maxAttempts ?? 1, 2), allowSideEffects: true as const },
    } as WorkflowBlock;
  });
}

/**
 * When-and-failure rows for one block (Plan D r12 FD2, audit D3): the block's own typed failure handling and retries.
 * Older failure branches can be converted through the shared authoring helper. Positional cleanup needs an explicit Group.
 */
export function WorkflowStepFailureOptions(
  props: Readonly<{
    draft: WorkflowEditorDraft;
    block: WorkflowBlock;
    onChange: (next: WorkflowEditorDraft) => void;
    /** Opens a step of the error branch, where it is written. */
    onOpenBlock?: (blockId: string) => void;
    /** No steps of its own for a failure: the Run this step joins takes none. */
    withoutErrorBranch?: boolean | undefined;
    /** Only how often it tries again, for a step whose failure leads nowhere else. */
    retryOnly?: boolean;
    /** A running Run keeps the answer to "repeat what it did" that it began with; only the number changes. */
    consentFixed?: boolean;
    testIDPrefix: string;
  }>,
): React.ReactElement | null {
  const { draft, block, onChange, retryOnly = false, testIDPrefix } = props;
  const { theme } = useUnistyles();
  const stacked = React.useContext(WorkflowKindCardLabelTrack)?.stacked === true;
  const rowStyle = stacked ? [workflowEditorStyles.actionFieldRow, workflowEditorStyles.actionFieldRowStacked] : workflowEditorStyles.actionFieldRow;
  const [manual, setManual] = React.useState(false);
  const legacy = retryOnly ? null : readLegacyRunWhen(block);
  const failure = !retryOnly && supportsOnFailure(block) ? block : null;
  const retry = supportsRetry(block) ? block : null;
  if (legacy === null && failure === null && retry === null) return null;
  const recorded = retry?.retry?.maxAttempts;
  const attempts = recorded !== undefined && Number.isSafeInteger(recorded) && recorded > 0 ? recorded : 1;
  const failureThen = failure?.onFailure?.then ?? 'stop';
  const failureSteps = workflowFailureSteps(block);
  const addFailureStep = () => {
    const insertion = insertWorkflowEditorBlock(draft, {
      request: { kind: 'step' },
      list: { kind: 'stepFailure', stepId: block.id },
      ...(failureSteps.length === 0 ? {} : { afterBlockId: failureSteps[failureSteps.length - 1]!.id }),
    });
    onChange(insertion.draft);
    props.onOpenBlock?.(insertion.block.id);
  };
  // Lab wcv2 `io-*` Retry: a step that can repeat what it did keeps retries off until the author allows them.
  const retrySafe = retry !== null && isRetrySafe(retry);
  const consented = retry?.retry?.allowSideEffects === true;
  const retriesOff = retry !== null && !retrySafe && !consented && attempts <= 1;
  const consentLink = (allow: boolean) => (
    <TextLinkButton
      label={allow ? t('workflows.stepFailure.allowRetries') : t('workflows.stepFailure.turnRetriesOff')}
      tone="quiet"
      onPress={() => onChange(writeRetryConsent(draft, block.id, allow))}
      testID={`${testIDPrefix}-retry-${allow ? 'allow' : 'off'}`}
    />
  );
  const retryNote = retry === null || retrySafe ? null : (
    <View testID={`${testIDPrefix}-retry-note`}>
      <Text style={workflowEditorStyles.actionFieldNote}>
        {consented
          ? t('workflows.stepFailure.repeatNote')
          : workflowRetryNeedsConsentV1(retry.retry, false)
            ? t('workflows.stepFailure.retriesNeedConsent')
            : t('workflows.stepFailure.retriesOff')}
      </Text>
      {props.consentFixed === true ? null : consentLink(!consented)}
    </View>
  );
  return (
    <>
      {legacy !== null ? (
        <View
          style={workflowEditorStyles.actionFieldRow}
          testID={`${testIDPrefix}-legacy-run-when`}
        >
          <WorkflowFieldPair
            label={t('workflows.runWhen.title')}
            trackKey="run-when"
            labelAlign="control"
            note={
              legacy === 'always' || manual ? (
                <Text style={workflowEditorStyles.actionFieldNote}>
                  {t('workflows.stepFailure.legacyManual')}
                </Text>
              ) : undefined
            }
          >
            <View style={workflowEditorStyles.actionFieldRow}>
              <Text style={workflowEditorStyles.actionFieldNote}>
                {t('workflows.stepFailure.legacyRule', {
                  rule:
                    legacy === 'failure'
                      ? t('workflows.runWhen.ifFailure')
                      : t('workflows.runWhen.regardless'),
                })}
              </Text>
              {legacy === 'failure' ? (
                <TextLinkButton
                  label={t('workflows.stepFailure.legacyUpdate')}
                  tone="quiet"
                  onPress={() => {
                    const prepared = prepareEditableWorkflowDefinitionV1(draft);
                    if (prepared.editability !== undefined) setManual(true);
                    else onChange(prepared.definition);
                  }}
                  testID={`${testIDPrefix}-legacy-run-when-update`}
                />
              ) : null}
            </View>
          </WorkflowFieldPair>
        </View>
      ) : null}
      {retry !== null ? (
        <View style={rowStyle}>
          <WorkflowFieldPair
            label={t('workflows.stepFailure.retry')}
            trackKey="retry"
            labelAlign="control"
            note={retriesOff ? undefined : retryNote ?? undefined}
          >
            {retriesOff ? retryNote : (
              <View style={styles.inline}>
                <HappierFieldStepper
                  compact
                  colors={resolveFieldBoxColors(theme, 'idle')}
                  focusColor={theme.colors.border.focus}
                  decreaseLabel={`${t('common.decrease')} ${t('workflows.stepFailure.attempts')}`}
                  increaseLabel={`${t('common.increase')} ${t('workflows.stepFailure.attempts')}`}
                  canDecrement={attempts > 1}
                  canIncrement={attempts < Number.MAX_SAFE_INTEGER}
                  onStep={(step) => onChange(writeRetry(draft, block.id, attempts + step, props.consentFixed))}
                  renderSymbol={(symbol) => <Text style={workflowEditorStyles.actionFieldLabel}>{symbol}</Text>}
                  testID={`${testIDPrefix}-retry`}
                >
                  <Text style={styles.count}>{attempts}</Text>
                </HappierFieldStepper>
                <Text testID={`${testIDPrefix}-retry-words`} style={styles.words}>{t('workflows.stepFailure.attemptWords', { attempts })}</Text>
              </View>
            )}
          </WorkflowFieldPair>
        </View>
      ) : null}
      {failure !== null ? (
        <View style={rowStyle}>
          <WorkflowFieldPair
            label={t('workflows.stepFailure.stillFails')}
            trackKey="on-failure"
            labelAlign="control"
            note={failureThen === 'continue' ? (
              <Text style={workflowEditorStyles.actionFieldNote}>{t('workflows.stepFailure.thenNextStep')}</Text>
            ) : (draft.onRunFailure?.length ?? 0) > 0 ? (
              <Text style={workflowEditorStyles.actionFieldNote}>{t('workflows.stepFailure.thenRunFails')}</Text>
            ) : undefined}
          >
            <SegmentedTabBar<FailureThen>
              tabs={[
                { id: 'stop', label: t('workflows.stepFailure.stop') },
                { id: 'continue', label: t('workflows.stepFailure.continue') },
              ]}
              activeTabId={failureThen}
              onSelectTab={(then) =>
                onChange(writeFailureThen(draft, block.id, then))
              }
              // As wide as its words (lab `io-*` If it still fails): two short choices never stretch over the column.
              segmentSizing="content"
              accessibilityLabel={t('workflows.stepFailure.stillFails')}
              role="radiogroup"
              testIDPrefix={`${testIDPrefix}-on-failure`}
            />
          </WorkflowFieldPair>
        </View>
      ) : null}
      {!retryOnly && props.withoutErrorBranch !== true && supportsWorkflowFailureHandler(block) ? (
        <View style={rowStyle}>
          <WorkflowFieldPair label={t('workflows.stepFailure.firstRun')} trackKey="first-run" labelAlign="control">
            <View style={styles.branch}>
              {failureSteps.map((step) => (
                <HappierPressable
                  key={step.id}
                  testID={`${testIDPrefix}-failure-step-${step.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={workflowBlockReferenceLabel(step)}
                  disabled={props.onOpenBlock === undefined}
                  onPress={() => props.onOpenBlock?.(step.id)}
                  style={(state) => [styles.branchStep,
                    state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                    focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
                >
                  <Icon name={workflowBlockGlyph(step)} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                  <Text numberOfLines={1} style={styles.branchName}>{workflowBlockReferenceLabel(step)}</Text>
                </HappierPressable>
              ))}
              <WorkflowQuietAction
                testID={`${testIDPrefix}-add-failure-step`}
                leadingPlus
                place="failure"
                label={failureSteps.length === 0 ? t('workflows.stepFailure.addErrorBranch') : t('workflows.stepFailure.addBranchStep')}
                onPress={addFailureStep}
              />
            </View>
          </WorkflowFieldPair>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s8 },
  count: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary, minWidth: 20, textAlign: 'center' },
  words: { ...Typography.variant('body'), color: theme.colors.text.secondary },
  branch: { gap: theme.space.s8 },
  // A step of the error branch (lab `.wc-ebr .eb`): its own card in the branch's rose.
  branchStep: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minHeight: theme.space.s40,
    paddingHorizontal: theme.space.s10,
    borderWidth: 1,
    borderRadius: theme.borderRadius.md,
    borderColor: fadeThemeColor(theme.colors.state.danger.foreground, 0.2),
    backgroundColor: fadeThemeColor(theme.colors.state.danger.foreground, 0.05),
  },
  branchName: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.primary, flexShrink: 1 },
}));
