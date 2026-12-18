import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { t } from '@/text';

import { formatWorkflowConditionSentence } from '../presentation/workflowConditionPresentation';
import type { WorkflowValuePresentationContext } from '../presentation/workflowValuePresentation';

type IfBlock = Extract<WorkflowBlock, { kind: 'if' }>;

/** One piece of a sentence line, in reading order. `topLevel` marks a step of the workflow's own list. */
export type WorkflowSentencePart =
  | Readonly<{ kind: 'word'; key: string; text: string }>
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
): WorkflowSentenceLine[] {
  type Line = { depth: number; clause?: { blockId: string; list: string }; parts: WorkflowSentencePart[] };
  const lines: Line[] = [];
  let current: Line = { parts: [], depth: 0 };
  const open = (depth: number, clause?: Line['clause']): Line => {
    if (current.parts.length > 0 || current.clause !== undefined) lines.push(current);
    current = { parts: [], depth, ...(clause === undefined ? {} : { clause }) };
    return current;
  };
  // A branch's own steps: the first follows its lead word, the rest read "then".
  const branch = (steps: readonly WorkflowBlock[], lead: string): WorkflowSentencePart[] =>
    steps.map((block, index) => ({
      kind: 'step', key: block.id, word: index === 0 ? lead : t('workflows.sentence.then'), block, topLevel: false,
    }));
  /** Emits the lines of a block's own step lists; true when it emitted any. */
  const children = (block: WorkflowBlock, depth: number): boolean => {
    let emitted = false;
    const list = (steps: readonly WorkflowBlock[], lead: string, name: string) => {
      emitted = true;
      return sequence(steps, depth + 1, lead, { blockId: block.id, list: name });
    };
    if (block.kind === 'loop') {
      list(block.body, loopLead(block.repetition.kind), 'body');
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
    } else if (block.kind === 'if') {
      for (const step of [...block.then, ...block.otherwise]) emitted = children(step, depth) || emitted;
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
  function sequence(steps: readonly WorkflowBlock[], depth: number, lead: string | null, clause?: Line['clause']): Line {
    const line = open(depth, clause);
    steps.forEach((block, index) => {
      if (block.kind === 'if') {
        if (current.parts.length > 0) open(depth);
        if (index === 0 && lead !== null) {
          current.parts.push({ kind: 'word', key: `${block.id}:lead`, text: lead });
        }
        current.parts.push(
          { kind: 'condition', key: block.id, word: t('workflows.sentence.if'), block,
            sentence: formatWorkflowConditionSentence(context, block.when), topLevel: depth === 0 },
          ...branch(block.then, t('workflows.sentence.leadsTo')),
        );
        if (block.otherwise.length > 0) {
          open(depth);
          current.parts.push(...branch(block.otherwise, t('workflows.sentence.otherwise')));
        }
        children(block, depth);
        // What follows the conditional starts its own line.
        open(depth);
        return;
      }
      current.parts.push({
        kind: 'step', key: block.id, word: index === 0 ? lead : t('workflows.sentence.then'), block, topLevel: depth === 0,
      });
      // The next step reads on after its children, at its own depth.
      if (children(block, depth)) open(depth);
    });
    return line;
  }
  sequence(blocks, 0, null);
  open(0);
  return lines;
}

export type WorkflowSentenceEndList = 'onRunFailure' | 'alwaysAtEnd';

type WorkflowSentenceEndPart = Extract<WorkflowSentencePart, { kind: 'step' }> & Readonly<{ word: string }>;

/** "If the run fails, ⟨…⟩" and "Always at the end, ⟨…⟩": the workflow's end lists, each a line of its own. */
export function projectWorkflowSentenceEndLines(
  definition: Pick<WorkflowDefinitionV1, WorkflowSentenceEndList>,
): readonly Readonly<{ list: WorkflowSentenceEndList; parts: readonly WorkflowSentenceEndPart[] }>[] {
  const leads = { onRunFailure: t('workflows.sentence.ifRunFails'), alwaysAtEnd: t('workflows.sentence.alwaysAtEnd') };
  return (['onRunFailure', 'alwaysAtEnd'] as const).flatMap((list) => {
    const steps = definition[list] ?? [];
    return steps.length === 0 ? [] : [{ list, parts: steps.map((block, index) => ({
      kind: 'step' as const, key: block.id, word: index === 0 ? leads[list] : t('workflows.sentence.then'), block, topLevel: true,
    })) }];
  });
}
