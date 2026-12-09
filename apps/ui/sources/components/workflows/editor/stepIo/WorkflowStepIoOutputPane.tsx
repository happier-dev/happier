import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { findWorkflowBlock, setWorkflowFinalOutput } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
  findWorkflowPinnedOutput,
  type WorkflowPinnedOutput,
} from '@/sync/domains/workflows/workflowPinnedOutputs';
import { t } from '@/text';

import { WorkflowAgentDetail } from '../../presentation/WorkflowAgentDetail';
import { formatWorkflowProblemMessage } from '../../presentation/workflowProblemPresentation';
import { useWorkflowRunStepOutput } from '../useWorkflowTestRunPresentation';
import {
  type WorkflowEditorDraftStore,
  useWorkflowEditorSelector,
} from '../workflowEditorDraftStore';
import { WorkflowFinalOutputEditor } from '../WorkflowFinalOutputEditor';
import { WorkflowOutputPinControl } from '../WorkflowOutputPinControl';
import { WorkflowResultFieldsEditor } from '../WorkflowResultFieldsEditor';

const readDraft = (draft: WorkflowEditorDraft) => draft;

/**
 * The Step I/O Output pane (Plan D `OD-D3`): the step's Result (its fields, renamed in place with every later
 * reference following), the workflow-report choice, and the inspected occurrence's output. A pin on this device
 * stands in for that occurrence and says so.
 */
export function WorkflowStepIoOutputPane(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    blockId: string;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    /** The Run whose output "Last run" shows, and the shape its invocations are matched against. */
    runId: string | null;
    runDefinition: WorkflowDefinitionV1 | null;
    runHistory: WorkflowRunInvocationHistoryRead;
    runLifetime: ServerAccountScopeLifetime | null;
    invocationId?: string | undefined;
    occurrencePath: WorkflowInvocationPathV1;
    pinScope: Readonly<{
      scope: ServerAccountScope;
      workflowId: string;
    }> | null;
    pins: readonly WorkflowPinnedOutput[];
    /** The overlay's Run and loop-item choice, drawn here beside the output it selects. */
    runSelectors?: React.ReactNode;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { testIDPrefix } = props;
  const draft = useWorkflowEditorSelector(props.draftStore, readDraft);
  const block = findWorkflowBlock(draft, props.blockId);
  const run = useWorkflowRunStepOutput({
    runId: props.runId,
    definition: props.runDefinition,
    blockId: props.blockId,
    history: props.runHistory,
    lifetime: props.runLifetime,
    invocationId: props.invocationId,
  });
  const pinned = findWorkflowPinnedOutput(props.pins, props.occurrencePath);
  const [reportOpen, setReportOpen] = React.useState(false);
  const shownText =
    pinned !== null
      ? typeof pinned.output === 'string'
        ? pinned.output
        : JSON.stringify(pinned.output, null, 2)
      : run.state === 'ready'
        ? run.text
        : undefined;
  return (
    <View style={styles.root} testID={`${testIDPrefix}-output`}>
      {block !== null && (block.kind === 'step' || block.kind === 'wait' || block.kind === 'code') ? (
        <ItemGroup title={t('workflows.run.stepIo.result')}>
          <WorkflowResultFieldsEditor
            draft={draft}
            block={block}
            onChange={props.onChange}
            editable={props.editable}
            testIDPrefix={`${testIDPrefix}-output`}
          />
        </ItemGroup>
      ) : null}
      <View style={styles.inset}>
        {reportOpen ? (
          <WorkflowFinalOutputEditor
            draft={draft}
            editable={props.editable}
            onChange={(value) =>
              props.onChange(setWorkflowFinalOutput(props.draftStore.get(), value))
            }
            testIDPrefix={`${testIDPrefix}-output`}
          />
        ) : props.editable ? (
          <TextLinkButton
            label={t('workflows.run.stepIo.useAsReport')}
            tone="quiet"
            onPress={() => setReportOpen(true)}
            testID={`${testIDPrefix}-output-use-as-report`}
          />
        ) : null}
      </View>
      <ItemGroup
        title={t('workflows.run.stepIo.lastRun')}
        {...(props.pinScope === null
          ? {}
          : {
              action: (
                <WorkflowOutputPinControl
                  scope={props.pinScope.scope}
                  workflowId={props.pinScope.workflowId}
                  occurrencePath={props.occurrencePath}
                  output={run.state === 'ready' ? run.output : undefined}
                  testIDPrefix={`${testIDPrefix}-output`}
                />
              ),
            })}
      >
        {props.runSelectors ? <View style={styles.inset}>{props.runSelectors}</View> : null}
        <View style={styles.inset}>
          {shownText !== undefined ? (
            <WorkflowAgentDetail
              text={shownText}
              detailTestID={`${testIDPrefix}-output-value`}
            />
          ) : run.state === 'loading' ? (
            <SurfaceStateCard
              kind="loading"
              size="line"
              title={t('workflows.run.stepIo.outputLoading')}
            />
          ) : run.state === 'failed' ? (
            <SurfaceStateCard
              kind="error"
              size="line"
              title={formatWorkflowProblemMessage(run.failure)}
              action={{ label: t('common.retry'), onPress: run.retry }}
            />
          ) : (
            <Text style={styles.note} testID={`${testIDPrefix}-output-empty`}>
              {t('workflows.run.stepIo.noOutput')}
            </Text>
          )}
        </View>
      </ItemGroup>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.s8, paddingBottom: theme.space.s16 },
  inset: { paddingHorizontal: theme.space.s16 },
  note: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
