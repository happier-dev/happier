import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { t } from '@/text';

import { formatWorkflowConditionSentence, formatWorkflowStepGuard } from '../presentation/workflowConditionPresentation';
import type { WorkflowValuePresentationContext } from '../presentation/workflowValuePresentation';

type IfBlock = Extract<WorkflowBlock, { kind: 'if' }>;

/**
 * One piece of a sentence line, in reading order. `topLevel` marks a step of the workflow's own list; `guard` is the
 * condition a word states about the step before it.
 */
export type WorkflowSentencePart =
  | Readonly<{ kind: 'word'; key: string; text: string; guard?: string }>
  | Readonly<{ kind: 'step'; key: string; word: string | null; block: WorkflowBlock; topLevel: boolean }>
  | Readonly<{ kind: 'condition'; key: string; word: string; block: IfBlock; sentence: string; topLevel: boolean }>;

/** `clause` names the step list a nested line opens ("body", "branches.0", "onFailure"). */
export type WorkflowSentenceLine = Readonly<{
  depth: number;
  clause?: Readonly<{ blockId: string; list: string }>;
  parts: readonly WorkflowSentencePart[];
}>;

const loopLead = (repetition: Extract<WorkflowBlock, { kind: 'loop' }>['repetition']['kind']): string =>
  repetition === 'items'
    ? t('workflows.sentence.forEachItem')
    : repetition === 'count'
      ? t('workflows.sentence.eachTime')
      : t('workflows.sentence.eachRound');

/**
 * The workflow's steps as sentence lines, one grammar for the editor's chips and the read-only page: steps read
 * "⟨step⟩ then ⟨step⟩"; an If is a clause of its own, "if ⟨condition⟩ → ⟨then…⟩", then "otherwise → ⟨otherwise…⟩"
 * (Reviews lab prauto-sentence); a loop, a lane, a Group or a step's failure handler opens indented lines for its
 * own steps under the step that owns them (lab workflow-canvas-v2-1205).
 */
export function projectWorkflowSentenceLines(
  blocks: readonly WorkflowBlock[],
  context: WorkflowValuePresentationContext,
  lead: string | null = null,
): WorkflowSentenceLine[] {
  type Line = { depth: number; clause?: { blockId: string; list: string }; parts: WorkflowSentencePart[] };
  const lines: Line[] = [];
  let current: Line = { parts: [], depth: 0 };
  const open = (depth: number, clause?: Line['clause']): Line => {
    if (current.parts.length > 0 || current.clause !== undefined) lines.push(current);
    current = { parts: [], depth, ...(clause === undefined ? {} : { clause }) };
    return current;
  };
  /** Emits the lines of a block's own step lists; true when it emitted any. */
  const children = (block: WorkflowBlock, depth: number): boolean => {
    let emitted = false;
    const list = (steps: readonly WorkflowBlock[], lead: string, name: string) => {
      emitted = true;
      const line = open(depth + 1, { blockId: block.id, list: name });
      sequence(steps, depth + 1, lead);
      return line;
    };
    if (block.kind === 'loop') {
      list(block.body, loopLead(block.repetition.kind), 'body');
      if (block.repetition.kind === 'evaluate') children(block.repetition.evaluator, depth);
    } else if (block.kind === 'parallel') {
      block.branches.forEach((lane, index) => list(
        lane.blocks,
        lane.name ?? t('workflows.sentence.lane', { number: index + 1 }),
        `branches.${index}`,
      ));
    } else if (block.kind === 'group') {
      list(block.body, t('workflows.sentence.inside'), 'body');
      if (block.always !== undefined && block.always.length > 0) {
        list(block.always, t('workflows.sentence.always'), 'always');
      }
    }
    if ('onFailure' in block && block.onFailure !== undefined) {
      const failure = list(block.onFailure.steps ?? [], t('workflows.sentence.ifItFails'), 'onFailure');
      failure.parts.push({
        kind: 'word',
        key: 'then',
        text: block.onFailure.then === 'continue'
          ? t('workflows.sentence.thenContinue')
          : t('workflows.sentence.thenStopRun'),
      });
    }
    return emitted;
  };
  function sequence(steps: readonly WorkflowBlock[], depth: number, lead: string | null, inBranch = false): void {
    const topLevel = depth === 0 && !inBranch;
    steps.forEach((block, index) => {
      const word = index === 0 ? lead : t('workflows.sentence.then');
      if (block.kind === 'if') {
        const conditionDepth = inBranch ? depth + 1 : depth;
        if (inBranch || current.parts.length > 0) open(conditionDepth);
        if (word !== null && (inBranch || index === 0)) {
          current.parts.push({ kind: 'word', key: `${block.id}:lead`, text: word });
        }
        current.parts.push({
          kind: 'condition', key: block.id, word: t('workflows.sentence.if'), block,
          sentence: formatWorkflowConditionSentence(context, block.when), topLevel,
        });
        sequence(block.then, conditionDepth, t('workflows.sentence.leadsTo'), true);
        if (block.otherwise.length > 0) {
          open(conditionDepth);
          sequence(block.otherwise, conditionDepth, t('workflows.sentence.otherwise'), true);
        }
        open(depth);
        return;
      }
      current.parts.push({ kind: 'step', key: block.id, word, block, topLevel });
      if ('onlyWhen' in block && block.onlyWhen !== undefined) {
        current.parts.push({
          kind: 'word', key: `${block.id}:guard`, text: formatWorkflowStepGuard(context, block.onlyWhen),
          guard: formatWorkflowConditionSentence(context, block.onlyWhen),
        });
      }
      if (children(block, depth)) open(depth);
    });
  }
  sequence(blocks, 0, lead);
  open(0);
  return lines;
}

export type WorkflowSentenceEndList = 'onRunFailure' | 'alwaysAtEnd';

/** "If the run fails, ⟨…⟩" and "Always at the end, ⟨…⟩": the workflow's end lists, including their nested clauses. */
export function projectWorkflowSentenceEndLines(
  definition: Pick<WorkflowDefinitionV1, WorkflowSentenceEndList>,
  context: WorkflowValuePresentationContext,
): readonly Readonly<{ list: WorkflowSentenceEndList; lines: readonly WorkflowSentenceLine[] }>[] {
  const leads = { onRunFailure: t('workflows.sentence.ifRunFails'), alwaysAtEnd: t('workflows.sentence.alwaysAtEnd') };
  return (['onRunFailure', 'alwaysAtEnd'] as const).flatMap((list) => {
    const steps = definition[list] ?? [];
    return steps.length === 0 ? [] : [{ list, lines: projectWorkflowSentenceLines(steps, context, leads[list]) }];
  });
}
