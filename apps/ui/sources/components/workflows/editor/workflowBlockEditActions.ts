import {
  duplicateWorkflowBlock,
  removeWorkflowBlock,
  supportsWorkflowFailureHandler,
  type WorkflowBlockRemoval,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import {
  insertWorkflowEditorBlock,
  resolveSelectionAfterRemoval,
  type WorkflowEditorDraft,
} from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import type { WorkflowStructuralEdit } from '../accessibility/workflowAnnouncementSelection';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';

/** What a view of the draft hands its block actions: the List's rows and the Canvas's cards share them. */
export type WorkflowBlockEditActionContext = Readonly<{
  readDraft: () => WorkflowEditorDraft;
  onChange: (next: WorkflowEditorDraft, label?: string, committed?: boolean, edit?: WorkflowStructuralEdit) => void;
  onSelect: (blockId: string | null) => void;
  requestPromptFocus?: (blockId: string) => void;
  /** The page's in-place Undo for a removal (the List's `onBlockRemoved`). */
  onBlockRemoved?: (removal: WorkflowBlockRemoval) => void;
}>;

/** Duplicate: the copy lands after the block and is selected, its prompt focused when it has one. */
export function duplicateWorkflowBlockAction(
  context: WorkflowBlockEditActionContext,
  block: WorkflowBlock,
): WorkflowBlockAction {
  return {
    id: 'duplicate',
    label: t('common.duplicate'),
    onSelect: () => {
      const copy = duplicateWorkflowBlock(context.readDraft(), block.id);
      if (copy.blockId === null) return;
      context.onChange(copy.draft);
      context.onSelect(copy.blockId);
      if (block.kind === 'step' || block.kind === 'wait')
        context.requestPromptFocus?.(copy.blockId);
    },
  };
}

export function copyWorkflowBlockYamlAction(
  copy: (block: WorkflowBlock) => void,
  block: WorkflowBlock,
): WorkflowBlockAction {
  return { id: 'copyYaml', label: t('workflows.copyYaml'), onSelect: () => copy(block) };
}

/** A leaf's own "If it fails" steps (C24): drawn as a lane under it. */
export function workflowFailureSteps(block: WorkflowBlock): readonly WorkflowBlock[] {
  return supportsWorkflowFailureHandler(block) ? block.onFailure?.steps ?? [] : [];
}

/** "If it fails" steps of a step that has none yet: the first one is added and selected. */
export function addWorkflowFailureStepsActions(
  context: WorkflowBlockEditActionContext,
  block: WorkflowBlock,
): readonly WorkflowBlockAction[] {
  if (!supportsWorkflowFailureHandler(block) || workflowFailureSteps(block).length > 0) return [];
  return [{
    id: 'addFailureSteps',
    label: t('workflows.stepFailure.addSteps'),
    onSelect: () => {
      const insertion = insertWorkflowEditorBlock(context.readDraft(), {
        request: { kind: 'step' },
        list: { kind: 'stepFailure', stepId: block.id },
      });
      context.onChange(insertion.draft);
      context.onSelect(insertion.block.id);
      context.requestPromptFocus?.(insertion.block.id);
    },
  }];
}

/** Remove: one labelled draft edit (one Undo), reported to the page's in-place Undo. */
export function removeWorkflowBlockAction(
  context: WorkflowBlockEditActionContext,
  block: WorkflowBlock,
): WorkflowBlockAction {
  return {
    id: 'remove',
    // The step and everything in it go (Undo brings them back), as the lab's card menu says.
    label: t('common.delete'),
    destructive: true,
    onSelect: () => {
      // Focus moves to a surviving meaningful control before the block disappears, so assistive
      // technology is never left on nothing.
      const survivor = resolveSelectionAfterRemoval({
        draftBeforeRemoval: context.readDraft(),
        removedBlockId: block.id,
      });
      context.onSelect(survivor);
      if (survivor !== null) context.requestPromptFocus?.(survivor);
      const removal = removeWorkflowBlock(context.readDraft(), block.id);
      if (removal.removal === null) return;
      const label = workflowBlockReferenceLabel(removal.removal.block);
      context.onChange(removal.draft, t('workflows.editor.removedBlock', { block: label }), undefined, {
        kind: 'removed', blockId: block.id, label,
      });
      context.onBlockRemoved?.(removal.removal);
    },
  };
}
