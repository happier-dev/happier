import {
  type WorkflowBlock,
  type WorkflowResultContract,
  type WorkflowDefinitionV1,
  type WorkflowMaxIterationsV1,
  type WorkflowRepetition,
} from './workflowV1.js';
import { WORKFLOW_DISCUSSION_ROUND_PROJECT_ACTION_ID_V1 } from './workflowEffectActionIdsV1.js';
import { listWorkflowBlockOrdinalsV1, workflowStepPromptLabel } from './workflowStepLabel.js';

/** The authored structure of a Work Map. Consumers place these declared relationships and add runtime state. */
export type WorkMapProjectionNodeKind =
  | 'step'
  | 'action'
  | 'workflow'
  | 'wait'
  | 'parallel'
  | 'branch'
  | 'loop'
  | 'if'
  | 'thenBranch'
  | 'otherwiseBranch'
  | 'evaluator';

export type WorkMapProjectionRepetitionSummary = Readonly<{
  kind: WorkflowRepetition['kind'];
  /** Present only when the author set it; omission means no workflow limit. */
  maxConcurrent?: number;
  itemExecution?: 'sequential' | 'parallel';
  failurePolicy?: 'fail_stop' | 'collect_outcomes';
  maxIterations?: WorkflowMaxIterationsV1;
}>;

/**
 * What Flow's Edit action reveals for a node.
 *
 * `blockId` is always a real authored `WorkflowBlock` the editor can find and
 * select. A step or evaluator is a `prompt`: its composer takes focus. A
 * container is a `block`: it is revealed and selected, and so is a branch or
 * conditional frame, which is not a block of its own and therefore resolves to
 * the group that owns it.
 */
export type WorkMapProjectionEditTarget = Readonly<{
  kind: 'prompt' | 'block';
  blockId: string;
}>;

export type WorkMapProjectionNodeV1 = Readonly<{
  /** Stable join key across Steps, Flow, Activity and the inspector. */
  nodeId: string;
  /** The authored block or branch this node presents; branches carry their own id. */
  blockId: string;
  kind: WorkMapProjectionNodeKind;
  /** Private authored classification of a Wait for you. */
  waitKind?: string;
  editTarget: WorkMapProjectionEditTarget;
  label: string;
  /** The quiet fact after the name, in the regular face (a fork's "2 lanes"). */
  labelDetail?: string;
  parentNodeId: string | null;
  /** Authored container policy shown compactly on collapsed groups. */
  failurePolicy?: 'fail_stop' | 'collect_outcomes';
  maxConcurrent?: number;
  repetition?: WorkMapProjectionRepetitionSummary;
  /** The named results this step declares, in authored order (its title, else its name). */
  returns?: readonly string[];
  /** This block produces the workflow's final output. */
  finalOutput?: boolean;
  /** A leaf's visible number in its own definition (`workflowBlockOrdinalV1`); containers have none. */
  stepOrdinal?: string;
  /** The block runs only after a failure (`runWhen: 'failure'`): a Run that succeeded did not take it. */
  failureOnly?: true;
}>;

export type WorkMapProjectionLabelsV1 = Readonly<{
  block: (block: WorkflowBlock, fallback?: string) => string;
  condition: (block: Extract<WorkflowBlock, { kind: 'if' }>, definition: Pick<WorkflowDefinitionV1, 'blocks'>) => string | undefined;
  laneCount: (count: number) => string;
  lane: (position: number) => string;
  yes: string;
  otherwise: string;
  evaluator: string;
}>;

/** Labels for English read-only surfaces without an application translation context. */
export const ENGLISH_WORK_MAP_LABELS_V1: WorkMapProjectionLabelsV1 = {
  block: (block, fallback) => {
    const name = block.name?.trim();
    if (name) return name;
    if (fallback !== undefined) return fallback;
    switch (block.kind) {
      case 'step': return 'Agent step';
      case 'action': return 'Action';
      case 'wait': return 'Wait for you';
      case 'workflow': return 'Run a Workflow';
      case 'parallel': return 'Side by side';
      case 'if': return 'If';
      case 'loop': return block.repetition.kind === 'items' ? 'For each item' : 'Repeat';
    }
  },
  condition: () => undefined,
  laneCount: (count) => `${count} ${count === 1 ? 'lane' : 'lanes'}`,
  lane: (position) => `Lane ${position}`,
  yes: 'Yes',
  otherwise: 'Otherwise',
  evaluator: 'Evaluator',
};

/** Child definitions may reuse ids; the call path, not the invocation occurrence, identifies a node. */
export function resolveWorkflowFlowScopedNodeId(blockId: string, workflowPath: readonly string[] = []): string {
  return workflowPath.length === 0 ? blockId : JSON.stringify([...workflowPath, blockId]);
}

/** A declared result's named fields, as the person reads them. Text and decision results name none. */
function listWorkflowDeclaredResultFields(result: WorkflowResultContract | undefined): readonly string[] | undefined {
  if (result?.kind !== 'json' || result.schema.type !== 'object' || !result.schema.properties) return undefined;
  const fields = Object.entries(result.schema.properties).map(([name, field]) => field?.title ?? name);
  return fields.length > 0 ? fields : undefined;
}

function summarizeRepetition(repetition: WorkflowRepetition): WorkMapProjectionRepetitionSummary {
  switch (repetition.kind) {
    case 'count':
      return { kind: 'count' };
    case 'items':
      return {
        kind: 'items',
        itemExecution: repetition.execution,
        failurePolicy: repetition.failurePolicy,
        ...(repetition.maxConcurrent === undefined ? {} : { maxConcurrent: repetition.maxConcurrent }),
      };
    case 'until':
      return { kind: 'until', maxIterations: repetition.maxIterations };
    case 'evaluate':
      return { kind: 'evaluate', maxIterations: repetition.maxIterations };
  }
}

/**
 * Projects a definition's real structure: ordered steps, parallel branches,
 * conditional branches, loop body and continuation. Nothing is added that the
 * author did not write.
 */
export function projectWorkMapV1(
  definition: WorkflowDefinitionV1,
  labels: WorkMapProjectionLabelsV1,
  options: Readonly<{
    frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>>;
    /** Catalog-authored presentation keyed by the scoped Workflow node id. */
    blockLabels?: Readonly<Record<string, string>>;
    /** A Run may use the step's prompt label when the author did not name the step. */
    presentation?: 'authoring' | 'run';
  }> = {},
): readonly WorkMapProjectionNodeV1[] {
  const { frozenChildren = {}, blockLabels = {} } = options;
  const declarations: WorkMapProjectionNodeV1[] = [];
  const finalOutputBlockId = definition.finalOutput?.producer.blockId ?? null;
  const rootOrdinals = listWorkflowBlockOrdinalsV1(definition.blocks);
  const resultFacts = (block: WorkflowBlock, workflowPath: readonly string[], ordinals: ReadonlyMap<string, string>) => {
    const stepOrdinal = ordinals.get(block.id);
    const returns = block.kind === 'step' || block.kind === 'wait' ? listWorkflowDeclaredResultFields(block.result) : undefined;
    return {
      ...(stepOrdinal === undefined ? {} : { stepOrdinal }),
      ...(returns === undefined ? {} : { returns }),
      // A Discussion outcomes read supplies typed round facts, not a human-authored
      // final answer. Keep its plain name without promoting plumbing to "Final output".
      ...(workflowPath.length === 0 && block.id === finalOutputBlockId
        && !(block.kind === 'action' && block.actionId === WORKFLOW_DISCUSSION_ROUND_PROJECT_ACTION_ID_V1) ? { finalOutput: true } : {}),
    };
  };

  const visitList = (
    list: readonly WorkflowBlock[],
    parentNodeId: string | null,
    workflowPath: readonly string[] = [],
    childEditTarget: WorkMapProjectionEditTarget | null = null,
    refs: readonly string[] = [],
    // The visible ordinals of the definition this list belongs to (a nested workflow numbers its own).
    ordinals: ReadonlyMap<string, string> = rootOrdinals,
    referenceContext: Pick<WorkflowDefinitionV1, 'blocks'> = definition,
  ): void => {
    list.forEach((block) => {
      const nodeId = resolveWorkflowFlowScopedNodeId(block.id, workflowPath);
      const editTarget = childEditTarget ?? { kind: 'block' as const, blockId: block.id };
      const failureOnly = 'runWhen' in block && block.runWhen === 'failure' ? { failureOnly: true as const } : {};
      switch (block.kind) {
        case 'action':
        case 'wait':
        case 'workflow': {
          declarations.push({
            nodeId,
            blockId: block.id,
            kind: block.kind,
            editTarget,
            label: labels.block(block, blockLabels[nodeId]),
            parentNodeId,
            ...(block.kind === 'wait' && block.waitKind !== undefined ? { waitKind: block.waitKind } : {}),
            ...failureOnly,
            ...resultFacts(block, workflowPath, ordinals),
          });
          if (block.kind === 'workflow') {
            const child = frozenChildren[block.workflowRef];
            // Drafts may contain cycles; accepted definitions are admission-validated.
            if (child !== undefined && !refs.includes(block.workflowRef)) {
              visitList(child.blocks, nodeId, [...workflowPath, block.id], editTarget, [...refs, block.workflowRef],
                listWorkflowBlockOrdinalsV1(child.blocks), child);
            }
          }
          break;
        }
        case 'step':
          declarations.push({
            nodeId,
            blockId: block.id,
            kind: 'step',
            editTarget: childEditTarget ?? { kind: 'prompt', blockId: block.id },
            label: labels.block(block, blockLabels[nodeId]
              ?? (options.presentation === 'run' ? workflowStepPromptLabel(block) ?? undefined : undefined)),
            parentNodeId,
            ...failureOnly,
            ...resultFacts(block, workflowPath, ordinals),
          });
          break;
        case 'parallel': {
          declarations.push({
            nodeId,
            blockId: block.id,
            kind: 'parallel',
            editTarget,
            // 07 S14 / 05 §4.4: the fork reads as its sentence, not a structural name: its authored name
            // (else "Side by side"), then its lane count as the quiet detail ("Side by side · 2 lanes",
            // lab nav-N3 `.wm-forkhd`: the name bold, the count regular).
            label: labels.block(block),
            labelDetail: labels.laneCount(block.branches.length),
            parentNodeId,
            failurePolicy: block.failurePolicy,
            ...(block.maxConcurrent === undefined ? {} : { maxConcurrent: block.maxConcurrent }),
            ...failureOnly,
          });
          block.branches.forEach((branch, branchIndex) => {
            const branchNodeId = resolveWorkflowFlowScopedNodeId(`${block.id}#${branch.id}`, workflowPath);
            declarations.push({
              nodeId: branchNodeId,
              blockId: branch.id,
              kind: 'branch',
              // A branch is a frame inside its group, not a block: the group is
              // the editor that can be revealed for it.
              editTarget,
              // A lane carries its authored name, else "Lane {n}" (07).
              label: branch.name ?? labels.lane(branchIndex + 1),
              parentNodeId: nodeId,
            });
            visitList(branch.blocks, branchNodeId, workflowPath, childEditTarget, refs, ordinals, referenceContext);
          });
          break;
        }
        case 'loop': {
          declarations.push({
            nodeId,
            blockId: block.id,
            kind: 'loop',
            editTarget,
            label: labels.block(block),
            parentNodeId,
            repetition: summarizeRepetition(block.repetition),
            ...(block.repetition.kind === 'items'
              ? {
                failurePolicy: block.repetition.failurePolicy,
                ...(block.repetition.maxConcurrent === undefined
                  ? {}
                  : { maxConcurrent: block.repetition.maxConcurrent }),
              }
              : {}),
            ...failureOnly,
          });
          visitList(block.body, nodeId, workflowPath, childEditTarget, refs, ordinals, referenceContext);
          if (block.repetition.kind === 'evaluate') {
            const evaluator = block.repetition.evaluator;
            const evaluatorNodeId = resolveWorkflowFlowScopedNodeId(evaluator.id, workflowPath);
            declarations.push({
              nodeId: evaluatorNodeId,
              blockId: evaluator.id,
              kind: 'evaluator',
              editTarget: childEditTarget ?? { kind: evaluator.kind === 'step' ? 'prompt' : 'block', blockId: evaluator.id },
              label: labels.block(evaluator, options.presentation === 'run' && evaluator.kind === 'step'
                ? workflowStepPromptLabel(evaluator) ?? labels.evaluator : labels.evaluator),
              parentNodeId: nodeId,
              ...(ordinals.get(evaluator.id) === undefined ? {} : { stepOrdinal: ordinals.get(evaluator.id)! }),
            });
          }
          break;
        }
        case 'if': {
          const condition = labels.condition(block, referenceContext);
          declarations.push({
            nodeId,
            blockId: block.id,
            kind: 'if',
            editTarget,
            label: labels.block(block),
            ...(condition === undefined ? {} : { labelDetail: condition }),
            parentNodeId,
            ...failureOnly,
          });
          const thenNodeId = resolveWorkflowFlowScopedNodeId(`${block.id}#then`, workflowPath);
          declarations.push({
            nodeId: thenNodeId,
            blockId: block.id,
            kind: 'thenBranch',
            editTarget,
            // 07 S14: the map names an If's alternatives Yes / Otherwise.
            label: labels.yes,
            parentNodeId: nodeId,
          });
          visitList(block.then, thenNodeId, workflowPath, childEditTarget, refs, ordinals, referenceContext);
          if (block.otherwise.length > 0) {
            const otherwiseNodeId = resolveWorkflowFlowScopedNodeId(`${block.id}#otherwise`, workflowPath);
            declarations.push({
              nodeId: otherwiseNodeId,
              blockId: block.id,
              kind: 'otherwiseBranch',
              editTarget,
              label: labels.otherwise,
              parentNodeId: nodeId,
            });
            visitList(block.otherwise, otherwiseNodeId, workflowPath, childEditTarget, refs, ordinals, referenceContext);
          }
          break;
        }
      }
    });
  };

  visitList(definition.blocks, null);

  return declarations;
}
