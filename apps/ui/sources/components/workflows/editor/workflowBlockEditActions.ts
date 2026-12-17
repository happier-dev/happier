import {
  duplicateWorkflowBlock,
  removeWorkflowBlock,
  type WorkflowBlockRemoval,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import {
  resolveSelectionAfterRemoval,
  type WorkflowEditorDraft,
} from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';

/** What a view of the draft hands its block actions: the List's rows and the Canvas's cards share them. */
export type WorkflowBlockEditActionContext = Readonly<{
  readDraft: () => WorkflowEditorDraft;
  onChange: (next: WorkflowEditorDraft, label?: string) => void;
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
      context.onChange(
        removal.draft,
        t('workflows.editor.removedBlock', {
          block: workflowBlockReferenceLabel(block),
        }),
      );
      if (removal.removal !== null) context.onBlockRemoved?.(removal.removal);
    },
  };
}
