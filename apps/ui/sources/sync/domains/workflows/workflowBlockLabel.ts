import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, workflowGroupInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import type { ArmedWorkflowFailingStepV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows';
import { projectWorkflowPromptLabelsV1, projectWorkflowPromptPlainTextV1, readWorkflowSetupInstallPackagesV1, workflowStepPromptLabel } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { readWorkflowBrowserSizeItemV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { formatWorkflowWaitRule } from './workflowWaitDate';
import { t } from '@/text';
import { resolveWorkflowActionTitle } from './workflowActionPresentation';

/** A suite's own repetition, one turn for each size under "Runs on". */
function repeatsForBrowserSizes({ items }: Extract<Extract<WorkflowBlock, { kind: 'loop' }>['repetition'], { kind: 'items' }>): boolean {
  return items.kind === 'literal' && Array.isArray(items.value) && items.value.length > 0
    && items.value.every(item => readWorkflowBrowserSizeItemV1(item) !== undefined);
}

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
    case 'if': return workflowBlockKindLabel(workflowBlockShownKind(block));
    case 'group': return block.purpose === 'setup' ? t('workflowSuites.setup') : workflowBlockKindLabel(block.kind);
    case 'action': {
      // A Machine setup leaf is named after the software it installs, not the Action's generic title.
      const packages = readWorkflowSetupInstallPackagesV1(block)?.requested;
      if (packages !== undefined) return t('workflows.run.setupInstallStep', { name: packages[0]!, count: packages.length });
      return resolveWorkflowActionTitle(block.actionId, findActionSpec(block.actionId) ?? null);
    }
    case 'workflow': {
      const builtin = getBuiltinWorkflowCatalogV1().find(entry => entry.id === block.workflowRef);
      return builtin === undefined ? t('workflows.page.blocks.menuRun') : t(builtin.titleKey as never);
    }
    case 'loop': return block.repetition.kind === 'items' ? t(repeatsForBrowserSizes(block.repetition) ? 'workflowSuites.sizes.each' : 'workflows.loop.modeItems')
      : block.repetition.kind === 'until' ? t('workflows.loop.modeUntil') : t('workflows.editor.addLoop');
  }
}

export function workflowParallelBranchLabel(name: string | undefined, position: number): string {
  return name?.trim() || t('workflows.page.inspector.lane', { position });
}

/** The workflows a definition calls without naming the step itself: each takes the called workflow's own name. */
export function listUnnamedWorkflowCalls(
  definition: Parameters<typeof workflowDefinitionInvocationBlocksV1>[0],
): readonly Readonly<{ blockId: string; ref: string }>[] {
  return walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
    .flatMap(block => block.kind === 'workflow' && !block.name?.trim() ? [{ blockId: block.id, ref: block.workflowRef }] : []);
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
  return (block.kind === 'step' || block.kind === 'wait' ? workflowStepPromptLabel(block) : null)
    ?? workflowBlockReferenceLabel(block);
}

/** A workflow told by its steps, one name to a line: what a start shows for a workflow without a description. */
export function workflowStepNamesPreview(blocks: readonly WorkflowBlock[]): string {
  return blocks.map(block => workflowBlockCardName(block)).join('\n');
}

/** A step that a saved schedule names without its Workflow: under its own name, its Action's, or its kind's. */
export function workflowFailingStepName({ name, actionId, kind }: ArmedWorkflowFailingStepV1): string {
  if (name) return name;
  return actionId ? resolveWorkflowActionTitle(actionId, findActionSpec(actionId) ?? null) : workflowBlockKindLabel(kind);
}

/**
 * The quiet line under a step's name on its card, in the List and on the Canvas: what the step runs, or its kind
 * when its name already says that. `null` when both would only repeat the name.
 */
export function workflowBlockCardSubtitle(block: WorkflowBlock, shownName: string): string | null {
  const waitRule = block.kind === 'wait' ? formatWorkflowWaitRule(block) : null;
  if (waitRule !== null) return waitRule;
  // A wait that offers choices says so, and what it is about (lab canvas "Waits for a choice · Plan review").
  if (block.kind === 'wait' && block.choices !== undefined && block.choices.length > 0) {
    return [t('workflows.review.waitsForChoice'), block.waitKind?.trim()].filter(Boolean).join(' · ');
  }
  // A called workflow under its own name says that it is one, and which.
  if (block.kind === 'workflow') {
    const called = workflowBlockReferenceLabel({ ...block, name: undefined });
    const kind = workflowBlockKindLabel(block.kind);
    return called === shownName || called === kind ? (kind === shownName ? null : kind) : `${kind} · ${called}`;
  }
  const identity = workflowBlockReferenceLabel({ ...block, name: undefined });
  if (identity !== shownName) return identity;
  const kind = workflowBlockKindLabel(workflowBlockShownKind(block));
  return kind === shownName ? null : kind;
}

/** What a block is to a person: a Wait that only its date ends waits for no one, so it has its own noun and mark. */
export type WorkflowBlockShownKind = WorkflowBlock['kind'] | 'waitDate';

export function workflowBlockShownKind(block: WorkflowBlock): WorkflowBlockShownKind {
  return block.kind === 'wait' && block.dateOnly === true ? 'waitDate' : block.kind;
}

/** A kind's own noun ("Agent step", "Action", "Repeat"): what a named block is, said once beside its name. */
export function workflowBlockKindLabel(kind: WorkflowBlockShownKind): string {
  switch (kind) {
    case 'waitDate': return t('workflows.page.blocks.waitDateTitle');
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

/** Read the authored prompt with its mentions under their chip labels. A dot inside a word ("plan.md") ends no sentence. */
export function readWorkflowPromptPreview(document: WorkflowStep['document'], extent: 'full' | 'firstSentence'): string | null {
  if (extent === 'full') return projectWorkflowPromptLabelsV1(document).trim() || null;
  const firstLine = document.text.trimStart().split(/\r?\n/u, 1)[0]!;
  const words = projectWorkflowPromptPlainTextV1({ text: firstLine, references: document.references });
  const end = words.search(/[.!?](?=\s|$)/u);
  return (end < 0 ? words : words.slice(0, end)).trim() || null;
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
  return step === null ? null : workflowStepPromptLabel(step);
}
