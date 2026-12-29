import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, workflowGroupInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import type { ArmedWorkflowFailingStepV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows';
import { readWorkflowSetupInstallPackagesV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { scanInlineReferenceTokensV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { projectInlineReferenceLabelsV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { t } from '@/text';
import { resolveWorkflowActionTitle } from './workflowActionPresentation';

/** Document headings and reference tokens share human names; ids stay in bindings only. */
export function workflowBlockReferenceLabel(block: WorkflowBlock, fallbackLabel?: string): string {
  const authoredName = block.name?.trim();
  if (authoredName) return authoredName;
  if (fallbackLabel !== undefined) return fallbackLabel;
  switch (block.kind) {
    case 'step':
    case 'wait':
    case 'code':
    case 'finish':
    case 'parallel':
    case 'if': return workflowBlockKindLabel(block.kind);
    case 'group': return block.purpose === 'setup' ? t('workflowSuites.setup') : workflowBlockKindLabel(block.kind);
    case 'action': {
      // A Machine setup leaf is named after the software it installs, not the Action's generic title.
      const packages = readWorkflowSetupInstallPackagesV1(block)?.requested;
      if (packages !== undefined) return t('workflows.run.setupInstallStep', { name: packages[0]!, count: packages.length });
      return resolveWorkflowActionTitle(block.actionId, listActionSpecs().find(spec => spec.id === block.actionId) ?? null);
    }
    case 'workflow': {
      const builtin = getBuiltinWorkflowCatalogV1().find(entry => entry.id === block.workflowRef);
      return builtin === undefined ? t('workflows.page.blocks.menuRun') : t(builtin.titleKey as never);
    }
    case 'loop': return block.repetition.kind === 'items' ? t('workflows.loop.modeItems')
      : block.repetition.kind === 'until' ? t('workflows.loop.modeUntil') : t('workflows.editor.addLoop');
  }
}

export function workflowParallelBranchLabel(name: string | undefined, position: number): string {
  return name?.trim() || t('workflows.page.inspector.lane', { position });
}

function* workflowProducerLabelReaders(blocks: readonly WorkflowBlock[]): Iterable<readonly [string, () => string]> {
  for (const block of blocks) {
    yield [block.id, () => workflowBlockReferenceLabel(block)];
    if (block.kind !== 'parallel') continue;
    for (const [index, branch] of block.branches.entries()) {
      yield [branch.id, () => workflowParallelBranchLabel(branch.name, index + 1)];
    }
  }
}

export function indexWorkflowProducerReferenceLabels(ordered: readonly WorkflowBlock[]): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const [id, readLabel] of workflowProducerLabelReaders(ordered)) {
    if (!labels.has(id)) labels.set(id, readLabel());
  }
  return labels;
}

export function workflowProducerReferenceLabel(
  draft: Parameters<typeof workflowDefinitionInvocationBlocksV1>[0], blockId: string,
): string | null {
  for (const [id, readLabel] of workflowProducerLabelReaders(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft)))) {
    if (id === blockId) return readLabel();
  }
  return null;
}

/** What names a block on its card, in the List and on the Canvas: an unnamed step is told apart by what it asks for. */
export function workflowBlockCardName(block: WorkflowBlock, fallbackLabel?: string): string {
  if (block.name?.trim() || fallbackLabel !== undefined) return workflowBlockReferenceLabel(block, fallbackLabel);
  return (block.kind === 'step' || block.kind === 'wait' ? readWorkflowPromptPreview(block.document.text, 'firstLine') : null)
    ?? workflowBlockReferenceLabel(block);
}

/** A step that a saved schedule names without its Workflow: under its own name, its Action's, or its kind's. */
export function workflowFailingStepName({ name, actionId, kind }: ArmedWorkflowFailingStepV1): string {
  if (name) return name;
  return actionId ? resolveWorkflowActionTitle(actionId, listActionSpecs().find(spec => spec.id === actionId) ?? null) : workflowBlockKindLabel(kind);
}

/**
 * The quiet line under a step's name on its card, in the List and on the Canvas: what the step runs, or its kind
 * when its name already says that. `null` when both would only repeat the name.
 */
export function workflowBlockCardSubtitle(block: WorkflowBlock, shownName: string): string | null {
  const identity = workflowBlockReferenceLabel({ ...block, name: undefined });
  if (identity !== shownName) return identity;
  const kind = workflowBlockKindLabel(block.kind);
  return kind === shownName ? null : kind;
}

/** A kind's own noun ("Agent step", "Action", "Repeat"): what a named block is, said once beside its name. */
export function workflowBlockKindLabel(kind: WorkflowBlock['kind']): string {
  switch (kind) {
    case 'step': return t('workflows.editor.addStep');
    case 'wait': return t('workflows.page.blocks.waitTitle');
    case 'code': return t('workflows.page.blocks.codeTitle');
    case 'finish': return t('workflows.page.blocks.finishTitle');
    case 'action': return t('workflows.page.blocks.menuAction');
    case 'workflow': return t('workflows.page.blocks.menuRun');
    case 'parallel': return t('workflows.editor.addParallel');
    case 'group': return t('workflows.editor.addGroup');
    case 'if': return t('workflows.editor.addIf');
    case 'loop': return t('workflows.editor.addLoop');
  }
}

/**
 * How an unnamed block's heading reads, so a kind is never said twice (DESIGN-6 N19, lab E1):
 * - `kind`: the kind's own word is the title, in ink ("**Side by side** · 2 lanes");
 * - `sentence`: the container's sentence is the title ("**If** ↵ … is No", "Repeat 2 times");
 * - `card`: the heading carries the typed card's identity ("Notify me · Happier", "Review & converge ·
 *   Built-in  Open ›") and the card shows only its rows, so the title is said once and the heading is
 *   never an empty row (DESIGN-7);
 * - `placeholder`: nothing else names it, so the derived label stays a quiet placeholder.
 */
export type WorkflowUnnamedHeading = 'kind' | 'sentence' | 'card' | 'placeholder';

export function resolveWorkflowUnnamedHeading(block: WorkflowBlock): WorkflowUnnamedHeading | undefined {
  if (block.name?.trim()) return undefined;
  switch (block.kind) {
    case 'group':
    case 'parallel': return 'kind';
    case 'loop':
    case 'if': return 'sentence';
    case 'action':
    case 'code':
    case 'finish':
    case 'workflow': return 'card';
    case 'step':
    case 'wait': return 'placeholder';
  }
}

/** Read the authored prompt with embedded references shown as their labels. */
export function readWorkflowPromptPreview(text: string, extent: 'full' | 'firstLine' | 'firstSentence'): string | null {
  const prompt = text.trim();
  let end: number | undefined;
  if (extent === 'firstLine') {
    end = /\r?\n/u.exec(prompt)?.index;
  } else if (extent === 'firstSentence') {
    const punctuation = /[.!?\n]/gu;
    let boundary = punctuation.exec(prompt);
    if (boundary !== null) {
      // Only punctuation in the surrounding prompt can end the sentence.
      for (const token of scanInlineReferenceTokensV1(prompt)) {
        if (boundary === null || boundary.index < token.start) break;
        if (boundary.index < token.end) {
          punctuation.lastIndex = token.end;
          boundary = punctuation.exec(prompt);
        }
      }
    }
    end = boundary?.index;
  }
  return projectInlineReferenceLabelsV1(prompt.slice(0, end)).trim() || null;
}

function firstWorkflowStep(blocks: readonly WorkflowBlock[]): WorkflowStep | null {
  for (const block of blocks) {
    if (block.kind === 'step') return block;
    if (block.kind === 'parallel') {
      for (const branch of block.branches) {
        const step = firstWorkflowStep(branch.blocks);
        if (step !== null) return step;
      }
      continue;
    }
    if (block.kind === 'if') {
      const step = firstWorkflowStep(block.then) ?? firstWorkflowStep(block.otherwise);
      if (step !== null) return step;
      continue;
    }
    // An Action call, a nested workflow, a Wait for you, Code and Finish carry no agent prompt.
    if (block.kind === 'action' || block.kind === 'workflow' || block.kind === 'wait'
      || block.kind === 'code' || block.kind === 'finish') continue;
    const bodyStep = firstWorkflowStep(block.kind === 'group' ? workflowGroupInvocationBlocksV1(block) : block.body);
    if (bodyStep !== null) return bodyStep;
    if (block.kind === 'loop' && block.repetition.kind === 'evaluate' && block.repetition.evaluator.kind === 'step') {
      return block.repetition.evaluator;
    }
  }
  return null;
}

/**
 * Default private title for saving a frozen Run as a new Artifact. The title
 * comes only from opened authored prompt content and is not derived from a
 * public summary, result preview, transcript, or opaque Run id.
 */
export function workflowDefinitionPromptTitle(definition: WorkflowDefinitionV1): string | null {
  const step = firstWorkflowStep(definition.blocks);
  return step === null ? null : readWorkflowPromptPreview(step.document.text, 'firstLine');
}
