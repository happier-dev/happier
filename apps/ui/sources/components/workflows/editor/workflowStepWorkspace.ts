import { getWorkflowDraftBlockIndex } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { canWorkflowBlockProduceWorkspaceV1, type WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowWorkspaceSelection } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import {
  WORKSPACE_NEW_WORKTREE_OPTION_ID,
  WORKSPACE_SAME_AS_WORKFLOW_OPTION_ID,
} from '@/components/sessions/new/hooks/screenModel/buildWorktreeSelectionListSteps';
import { listWorkflowProducerOptions, type WorkflowProducerOption } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import {
  formatWorkflowProducerLabel,
  formatWorkflowWorkspaceLabel,
  workflowProducerOptionId,
} from './WorkflowContinuityControls';
import type {
  WorkflowStepWorkspaceScope,
  WorkflowWhereWorkspace,
} from './WorkflowProjectTargetControl';

/**
 * A step's Workspace as the checkout picker's step scope (WF-REDESIGN-1116 change a): the picker's own
 * rows write the project folder or a per-run new worktree, "Same as the workflow" clears the step's
 * choice, and "Where a step left it" names an earlier step's folder. Every write is the step's
 * `workspace`, through the caller's step field writer.
 */
export function buildWorkflowStepWorkspace(
  params: Readonly<{
    draft: WorkflowEditorDraft;
    step: WorkflowStep;
    /** Writes the step's `workspace` (undefined: the workflow's). */
    write: (next: WorkflowWorkspaceSelection | undefined) => void;
  }>,
): WorkflowWhereWorkspace & Readonly<{ step: WorkflowStepWorkspaceScope }> {
  const { draft, step, write } = params;
  const value = step.execution?.workspace;
  const selection = stepWorkspaceSelection(draft, value);
  const { blocksById } = getWorkflowDraftBlockIndex(draft);
  const producerByBlock = new Map<string, WorkflowProducerOption>();
  for (const producer of listWorkflowProducerOptions(draft, step.id)) {
    if (!canWorkflowBlockProduceWorkspaceV1(blocksById.get(producer.blockId))) continue;
    if (!producerByBlock.has(producer.blockId) || workflowProducerOptionId(producer) === selection?.optionId) {
      producerByBlock.set(producer.blockId, producer);
    }
  }
  const fromSteps = Array.from(producerByBlock.values())
    .map((producer) => ({
      blockId: producer.blockId,
      optionId: workflowProducerOptionId(producer),
      label: formatWorkflowProducerLabel(draft, producer, producer.label),
      onSelect: () =>
        write({
          kind: 'from_step',
          producer: { blockId: producer.blockId, scope: producer.scope },
        }),
    }));
  return {
    value,
    onChange: write,
    step: {
      sameAsWorkflow: {
        subtitle: t('workflows.page.inspector.workflowDefault', {
          value: formatWorkflowWorkspaceLabel(
            draft,
            draft.defaults.workspace ?? { kind: 'project_checkout' },
          ),
        }),
        onSelect: () => write(undefined),
      },
      fromSteps,
      selection,
    },
  };
}

/** The popover row and field words for the step's choice; the project folder is the picker's own row. */
function stepWorkspaceSelection(
  draft: WorkflowEditorDraft,
  value: WorkflowWorkspaceSelection | undefined,
) {
  switch (value?.kind) {
    case undefined:
    case 'inherit':
      return {
        optionId: WORKSPACE_SAME_AS_WORKFLOW_OPTION_ID,
        label: t('workflows.workspace.sameAsWorkflow'),
      };
    case 'project_checkout':
      return undefined;
    case 'new_worktree':
      return {
        optionId: WORKSPACE_NEW_WORKTREE_OPTION_ID,
        label:
          value.source.kind === 'original'
            ? t('newSession.checkout.newWorktree')
            : formatWorkflowWorkspaceLabel(draft, value),
      };
    case 'from_step':
      return {
        optionId: workflowProducerOptionId(value.producer),
        label: formatWorkflowWorkspaceLabel(draft, value),
      };
  }
}
