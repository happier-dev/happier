import * as React from 'react';
import { View } from 'react-native';

import { updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { prepareEditableWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRunWhenV1';
import type {
  WorkflowBlock,
  WorkflowOnFailureV1,
} from '@happier-dev/protocol/workflows/workflowV1';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { workflowEditorStyles } from './workflowEditorStyles';
import { WorkflowNumberField } from './WorkflowNumberField';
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
 * Attempts, including the first. More than one attempt is the author's explicit opt-in to repeat what the step did
 * (`retry.allowSideEffects`), said beside the field; an empty field is no retry. The canonical validator owns the
 * number's range.
 */
function writeRetry(
  draft: WorkflowEditorDraft,
  blockId: string,
  maxAttempts: number | undefined,
): WorkflowEditorDraft {
  return updateWorkflowBlock(draft, blockId, (current) => {
    if (!supportsRetry(current)) return current;
    if (maxAttempts === undefined) {
      const { retry: _dropped, ...rest } = current;
      return rest as WorkflowBlock;
    }
    return {
      ...current,
      retry: {
        maxAttempts,
        ...(maxAttempts > 1 ? { allowSideEffects: true as const } : {}),
      },
    } as WorkflowBlock;
  });
}

/**
 * When-and-failure rows for one block (Plan D r12 FD2, audit D3): the block's own typed failure handling and retries.
 * The retired positional `runWhen` is never offered; a block that still carries one (an older definition) reads it and
 * updates the whole definition through the canonical ordered-sequence migration
 * (`prepareEditableWorkflowDefinitionV1`), which refuses with a manual-update reason rather than rewiring it here.
 */
export function WorkflowStepFailureOptions(
  props: Readonly<{
    draft: WorkflowEditorDraft;
    block: WorkflowBlock;
    onChange: (next: WorkflowEditorDraft) => void;
    testIDPrefix: string;
  }>,
): React.ReactElement | null {
  const { draft, block, onChange, testIDPrefix } = props;
  const stacked = React.useContext(WorkflowKindCardLabelTrack)?.stacked === true;
  const rowStyle = stacked ? [workflowEditorStyles.actionFieldRow, workflowEditorStyles.actionFieldRowStacked] : workflowEditorStyles.actionFieldRow;
  const [manual, setManual] = React.useState(false);
  const legacy = readLegacyRunWhen(block);
  const failure = supportsOnFailure(block) ? block : null;
  const retry = supportsRetry(block) ? block : null;
  if (legacy === null && failure === null && retry === null) return null;
  const attempts = retry?.retry?.maxAttempts;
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
              manual ? (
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
              <TextLinkButton
                label={t('workflows.stepFailure.legacyUpdate')}
                tone="quiet"
                onPress={() => {
                  const prepared = prepareEditableWorkflowDefinitionV1(
                    draft,
                    'save',
                  );
                  if (prepared.editability !== undefined) setManual(true);
                  else onChange(prepared.definition);
                }}
                testID={`${testIDPrefix}-legacy-run-when-update`}
              />
            </View>
          </WorkflowFieldPair>
        </View>
      ) : null}
      {failure !== null ? (
        <View style={rowStyle}>
          <WorkflowFieldPair
            label={t('workflows.stepFailure.title')}
            trackKey="on-failure"
            labelAlign="control"
          >
            <SegmentedTabBar<FailureThen>
              tabs={[
                { id: 'stop', label: t('workflows.stepFailure.stop') },
                { id: 'continue', label: t('workflows.stepFailure.continue') },
              ]}
              activeTabId={failure.onFailure?.then ?? 'stop'}
              onSelectTab={(then) =>
                onChange(writeFailureThen(draft, block.id, then))
              }
              segmentSizing="equal-or-label"
              accessibilityLabel={t('workflows.stepFailure.title')}
              role="radiogroup"
              testIDPrefix={`${testIDPrefix}-on-failure`}
            />
          </WorkflowFieldPair>
        </View>
      ) : null}
      {retry !== null ? (
        <View style={rowStyle}>
          <WorkflowFieldPair
            label={t('workflows.stepFailure.attempts')}
            trackKey="retry"
            labelAlign="control"
            note={
              attempts !== undefined && attempts > 1 ? (
                <Text
                  testID={`${testIDPrefix}-retry-note`}
                  style={workflowEditorStyles.actionFieldNote}
                >
                  {t('workflows.stepFailure.repeatNote')}
                </Text>
              ) : undefined
            }
          >
            <WorkflowNumberField
              presentation="track"
              label={t('workflows.stepFailure.attempts')}
              value={attempts}
              onChange={(value) => onChange(writeRetry(draft, block.id, value))}
              placeholder={t('workflows.stepFailure.noRetries')}
              testID={`${testIDPrefix}-retry`}
            />
          </WorkflowFieldPair>
        </View>
      ) : null}
    </>
  );
}
