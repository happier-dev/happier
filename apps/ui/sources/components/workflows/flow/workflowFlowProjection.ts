import type { WorkflowInvocationLifecycleV1, WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { SessionWorkflowAgentStatusV1, SessionWorkflowRunSnapshotV1 } from '@happier-dev/protocol/sessions/work/workflow/sessionWorkflowRunSnapshotV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import {
  projectWorkMapV1,
  type WorkMapProjectionEditTarget,
  type WorkMapProjectionLabelsV1,
  type WorkMapProjectionNodeV1,
} from '@happier-dev/protocol/workflows/workMapProjectionV1';
import { retainDeep, retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';
import { resolveWorkflowConditionHeadline } from '@/components/workflows/presentation/workflowConditionPresentation';
import { formatWorkflowLoopSentence, formatWorkflowLoopTurn } from '../presentation/workflowContainerSentences';
import { workflowBlockCardName, workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { buildHappierWorkMap, type HappierWorkMap, type HappierWorkMapPlaced } from '@happier-dev/plugin-ui/presentation';

/**
 * The one derived Flow projection.
 *
 * Flow is a reading mode over structure that already exists: an executable
 * definition, or an observed native-activity snapshot. It is not persisted, is
 * not an engine input, and has no independently editable edges, node positions
 * or inferred dependencies. Structure is carried by parent/ordinal rails, so a
 * renderer never needs a directional edge it cannot justify.
 *
 * This is the workflow producer of the neutral Work map: it owns the grammar
 * and labels and declares each node's parent; placement (depth, ordinal,
 * children) comes from the map contract.
 */

export { resolveWorkflowFlowScopedNodeId } from '@happier-dev/protocol/workflows/workMapProjectionV1';

export type WorkflowFlowEditTarget = WorkMapProjectionEditTarget;

type WorkflowFlowNodeDeclaration = Omit<WorkMapProjectionNodeV1, 'kind' | 'editTarget'> & Readonly<{
  kind: WorkMapProjectionNodeV1['kind'] | 'observedPhase' | 'observedAgent';
  editTarget: WorkflowFlowEditTarget | null;
  open: Readonly<{ kind: 'workflow-step'; nodeId: string }>;
  observed: boolean;
  observedStatus?: SessionWorkflowAgentStatusV1;
}>;

/** A Flow node placed on the Work map: `depth`, 1-based rail `ordinal`, `childNodeIds`. */
export type WorkflowFlowNode = HappierWorkMapPlaced<WorkflowFlowNodeDeclaration>;

/**
 * `relationships` says whether executable relationships between nodes are
 * known. An observed snapshot records phases and agents but not dataflow, so
 * its relationships stay explicitly unknown rather than being inferred from
 * order or timing.
 */
export type WorkflowFlowProjection = HappierWorkMap<WorkflowFlowNode> & Readonly<{
  source: 'definition' | 'observed';
}>;

type WorkflowFlowNodeInput = Omit<WorkflowFlowNodeDeclaration, 'open'>;

function declareFlowNode(node: WorkflowFlowNodeInput): WorkflowFlowNodeDeclaration {
  return { ...node, open: { kind: 'workflow-step', nodeId: node.nodeId } };
}

/** Binds the portable authored map to the app's labels and edit targets. */
export function projectWorkflowFlow(
  definition: WorkflowDefinitionV1,
  frozenChildren: Readonly<Record<string, WorkflowDefinitionV1>> = {},
  blockLabels: Readonly<Record<string, string>> = {},
  { cardNames, ...options }: Pick<NonNullable<Parameters<typeof projectWorkMapV1>[2]>, 'presentation' | 'editableLists'>
    /** The editor's map: an unnamed step takes the name its List card shows. */
    & Readonly<{ cardNames?: boolean }> = {},
): WorkflowFlowProjection {
  const promptNamed = new Set<string>();
  /** What the List says under a block's name: when a loop ends, or when a step runs only sometimes. */
  const blockDetails = new Map<string, string>();
  const labels: WorkMapProjectionLabelsV1 = {
    block: (block, fallbackLabel, nodeId) => {
      const reference = workflowBlockReferenceLabel(block, fallbackLabel);
      if (cardNames !== true) return reference;
      if (nodeId === block.id) {
        const details = [
          ...(block.kind === 'loop' ? [formatWorkflowLoopTurn(definition, block) ?? formatWorkflowLoopSentence(definition, block)] : []),
          ...('onlyWhen' in block && block.onlyWhen !== undefined ? [t('workflows.page.inspector.onlyWhenSentence', {
            condition: resolveWorkflowConditionHeadline(definition, block.onlyWhen).sentence,
          })] : []),
        ];
        if (details.length > 0) blockDetails.set(nodeId, details.join(' · '));
      }
      const name = workflowBlockCardName(block, fallbackLabel);
      if (name !== reference) promptNamed.add(nodeId);
      return name;
    },
    condition: (block, context) => {
      const presentation = options.presentation === 'run' ? 'run' : 'authoring';
      const named = Boolean(block.name?.trim());
      // A Run with a named condition keeps the expression in Steps. Authoring carries it on the map.
      if (named && presentation === 'run') return undefined;
      // The card says the condition as its heading does: a compound one as its first arm and how many more.
      const condition = resolveWorkflowConditionHeadline(context, block.when, presentation).sentence;
      return named ? t('workflows.page.inspector.ifSentence', { condition }) : condition;
    },
    laneCount: (count) => t('workflows.page.inspector.laneCount', { count }),
    lane: (position) => t('workflows.page.inspector.lane', { position }),
    yes: t('workflows.map.yes'),
    otherwise: t('workflows.editor.otherwise'),
    evaluator: t('workflows.editor.evaluator'),
    groupAlways: t('workflows.runWhen.always'),
    stepFailure: t('workflows.runWhen.ifFailure'),
    onRunFailure: t('workflows.map.whenRunFails'),
    alwaysAtEnd: t('workflows.map.alwaysAtEnd'),
  };
  // Only the editable Canvas says when a run's closing lists run; a Run's map shows what ran.
  const closingLists: Readonly<Partial<Record<string, string>>> = options.editableLists === true ? {
    onRunFailure: t('workflows.map.whenRunFailsSub'),
    alwaysAtEnd: t('workflows.map.alwaysAtEndSub'),
  } : {};
  const nodes = projectWorkMapV1(definition, labels, { frozenChildren, blockLabels, ...options })
    .map(node => {
      const own = blockDetails.get(node.nodeId);
      // A group's lane count stays beside when it runs.
      const detail = own === undefined ? closingLists[node.kind]
        : node.labelDetail === undefined ? own : `${node.labelDetail} · ${own}`;
      return declareFlowNode({ ...node, observed: false,
      ...(promptNamed.has(node.nodeId) ? { labelLines: 1 as const } : {}),
        ...(detail === undefined ? {} : { labelDetail: detail }) });
    });
  return { source: 'definition', ...buildHappierWorkMap({ relationships: 'authored', nodes }) };
}

/** The map after an edit, holding on to every node the edit left as it was, so only changed cards draw again. */
export function retainWorkflowFlowProjection(
  previous: WorkflowFlowProjection | undefined,
  next: WorkflowFlowProjection,
): WorkflowFlowProjection {
  if (previous === undefined) return next;
  const nodes = retainKeyedRows(previous.nodes, next.nodes, node => node.nodeId);
  const rootNodeIds = retainDeep(previous.rootNodeIds, next.rootNodeIds);
  if (nodes === previous.nodes && rootNodeIds === previous.rootNodeIds
    && previous.source === next.source && previous.relationships === next.relationships) return previous;
  return { ...next, nodes, rootNodeIds, nodesById: new Map(nodes.map(node => [node.nodeId, node])) };
}

/**
 * Projects an observed native-activity snapshot.
 *
 * Phases and agents are the only structure the snapshot proves. Phase order,
 * shared workspaces, timing overlap and parent identifiers do not establish
 * executable dependencies, so this projection records `relationships: 'unknown'`
 * and produces no edges the observation cannot support.
 */
export function projectObservedWorkflowFlow(
  snapshot: SessionWorkflowRunSnapshotV1,
): WorkflowFlowProjection {
  const declarations: WorkflowFlowNodeDeclaration[] = [];
  const agentById = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  const placed = new Set<string>();

  const pushNode = (node: WorkflowFlowNodeInput): void => {
    declarations.push(declareFlowNode(node));
  };

  const orderedPhases = [...snapshot.phases].sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
  orderedPhases.forEach((phase) => {
    const phaseNodeId = `phase:${phase.id}`;
    pushNode({
      nodeId: phaseNodeId,
      blockId: phase.id,
      kind: 'observedPhase',
      editTarget: null,
      label: phase.title ?? phase.id,
      parentNodeId: null,
      observed: true,
    });
    phase.agentIds.forEach((agentId) => {
      const agent = agentById.get(agentId);
      if (agent === undefined) return;
      placed.add(agentId);
      pushNode({
        nodeId: `agent:${agentId}`,
        blockId: agentId,
        kind: 'observedAgent',
        editTarget: null,
        label: agent.title,
        parentNodeId: phaseNodeId,
        observed: true,
        observedStatus: agent.status,
      });
    });
  });

  // Agents the snapshot never assigned to a phase stay visible at the root
  // rather than being attached to a phase by guesswork.
  for (const agent of snapshot.agents) {
    if (placed.has(agent.id)) continue;
    pushNode({
      nodeId: `agent:${agent.id}`,
      blockId: agent.id,
      kind: 'observedAgent',
      editTarget: null,
      label: agent.title,
      parentNodeId: null,
      observed: true,
      observedStatus: agent.status,
    });
  }

  return { source: 'observed', ...buildHappierWorkMap({ relationships: 'unknown', nodes: declarations }) };
}

/** One loop an occurrence sits in: which item it ran for, and that item's name. */
export type WorkflowFlowRunStateRepetition = Readonly<{ loopNodeId: string; index: number; label: string }>;

/**
 * Run state supplied by the canonical invocation owner. Flow renders exactly
 * what it is handed; it never derives a lifecycle from structure or timing.
 */
export type WorkflowFlowNodeRunState = Readonly<{
  nodeId: string;
  /** Exact physical invocation row selected by Run detail. */
  invocationId: string;
  lifecycle: WorkflowInvocationLifecycleV1;
  statusPresentation?: import('../presentation/workflowLifecyclePresentation').WorkflowRecordedStatus;
  /** Scoped occurrence identity, e.g. the current item or iteration. */
  occurrenceLabel?: string;
  /** The loops this occurrence sits in, outermost first: the coordinates the item selector groups by. */
  repetitions?: readonly WorkflowFlowRunStateRepetition[];
  attempt?: string;
  /** The If choice recorded for this exact invocation. */
  selectedBranch?: 'then' | 'otherwise';
  /** Worker-recorded timing of this exact physical attempt, absent for unopened/older rows. */
  timing?: WorkflowProgressEnvelopeV1['timing'];
  /** Exact completed item pipelines; concurrency is the frozen author's choice. */
  loopProgress?: Readonly<{ completed: number; total: number; maxConcurrent?: number }>;
}>;

export function indexWorkflowFlowRunStates(
  states: readonly WorkflowFlowNodeRunState[],
): ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]> {
  const byNode = new Map<string, WorkflowFlowNodeRunState[]>();
  for (const state of states) {
    const occurrences = byNode.get(state.nodeId);
    if (occurrences === undefined) byNode.set(state.nodeId, [state]);
    else occurrences.push(state);
  }
  return byNode;
}

/**
 * The If alternatives a Run did not take, with everything inside them (07 S14 "Not taken").
 *
 * Only what the Run recorded decides it: an alternative is not taken when its sibling ran something
 * and it ran nothing, or when the If itself was skipped because its condition was false and it had
 * no Otherwise. An If that has not been decided yet takes nothing away.
 */
export function listWorkflowFlowNotTakenNodeIds(
  projection: WorkflowFlowProjection,
  runStates: ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]> | undefined,
  /** The Run succeeded: a failure-only block it never ran was a path it did not take. */
  options: Readonly<{ runSucceeded?: boolean; reusedNodes?: ReadonlySet<string> }> = {},
): ReadonlySet<string> {
  const notTaken = new Set<string>();
  if (!runStates?.size && !options.reusedNodes?.size) return notTaken;
  const ranCache = new Map<string, boolean>();
  const ran = (nodeId: string): boolean => {
    const cached = ranCache.get(nodeId);
    if (cached !== undefined) return cached;
    const direct = options.reusedNodes?.has(nodeId) === true
      || runStates?.get(nodeId)?.some((state) => state.lifecycle !== 'skipped') === true;
    const result = direct || projection.nodesById.get(nodeId)?.childNodeIds.some(ran) === true;
    ranCache.set(nodeId, result);
    return result;
  };
  const markAll = (nodeId: string): void => {
    if (notTaken.has(nodeId)) return;
    notTaken.add(nodeId);
    projection.nodesById.get(nodeId)?.childNodeIds.forEach(markAll);
  };
  for (const node of projection.nodes) {
    if (node.kind !== 'if') continue;
    const occurrences = runStates?.get(node.nodeId)?.filter(state => state.lifecycle !== 'superseded') ?? [];
    const hasUnrecordedChoice = occurrences.length === 0 || occurrences.some(state => state.selectedBranch === undefined);
    const taken: string[] = [];
    const untaken: string[] = [];
    for (const childNodeId of node.childNodeIds) {
      const kind = projection.nodesById.get(childNodeId)?.kind;
      if (kind !== 'thenBranch' && kind !== 'otherwiseBranch') continue;
      const branch = kind === 'thenBranch' ? 'then' : 'otherwise';
      if (occurrences.some(state => state.selectedBranch === branch)
          || (hasUnrecordedChoice && ran(childNodeId))) taken.push(childNodeId);
      else untaken.push(childNodeId);
    }
    if (taken.length > 0) {
      for (const branch of untaken) markAll(branch);
    } else if (runStates?.get(node.nodeId)?.some((state) => state.lifecycle === 'skipped') === true) {
      for (const branch of untaken) markAll(branch);
    }
  }
  if (options.runSucceeded === true) {
    for (const node of projection.nodes) {
      if (node.failureOnly === true && !ran(node.nodeId)) markAll(node.nodeId);
    }
  }
  return notTaken;
}

/** The nodes a Run holds nothing of, neither the node's own occurrence nor one of anything inside it. */
export function listWorkflowFlowUnreachedNodeIds(
  projection: WorkflowFlowProjection,
  runStates: ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]>,
): ReadonlySet<string> {
  const unreached = new Set<string>();
  const reached = (nodeId: string): boolean => {
    // Every child is visited, so a node inside a reached group is still judged by itself.
    const inside = (projection.nodesById.get(nodeId)?.childNodeIds ?? []).map(reached).includes(true);
    if (inside || (runStates.get(nodeId)?.length ?? 0) > 0) return true;
    unreached.add(nodeId);
    return false;
  };
  for (const node of projection.nodes) if (node.parentNodeId === null) reached(node.nodeId);
  return unreached;
}

/**
 * A Run's map without the work it did not take: an alternative keeps its caption ("Otherwise · Not taken") and folds
 * its steps, and a failure-only block a successful Run never needed is not drawn. The Run's Steps view keeps them all.
 */
export function foldWorkflowFlowNotTaken(projection: WorkflowFlowProjection, notTaken: ReadonlySet<string>): WorkflowFlowProjection {
  if (notTaken.size === 0) return projection;
  const kept = projection.nodes.filter((node) => !notTaken.has(node.nodeId)
    || ((node.kind === 'thenBranch' || node.kind === 'otherwiseBranch')
      && (node.parentNodeId === null || !notTaken.has(node.parentNodeId))));
  if (kept.length === projection.nodes.length) return projection;
  return { source: projection.source, ...buildHappierWorkMap({ relationships: projection.relationships, nodes: kept }) };
}

/**
 * A card's small map of a Run says what runs, not how it was chosen: an If gives way to the steps of the path the Run
 * took, or, before it chose, to one of two alternatives that read the same. Alternatives that differ stay until then.
 */
export function narrowWorkflowFlowToRunPath(
  projection: WorkflowFlowProjection,
  notTaken: ReadonlySet<string>,
  runStates: ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]>,
): WorkflowFlowProjection {
  const node = (nodeId: string) => projection.nodesById.get(nodeId)!;
  const recorded = (nodeId: string): boolean => (runStates.get(nodeId)?.length ?? 0) > 0 || node(nodeId).childNodeIds.some(recorded);
  const reading = (nodeId: string): unknown => [node(nodeId).kind, node(nodeId).label, node(nodeId).labelDetail, node(nodeId).childNodeIds.map(reading)];
  const readsLike = (left: string, right: string): boolean =>
    JSON.stringify(node(left).childNodeIds.map(reading)) === JSON.stringify(node(right).childNodeIds.map(reading));
  const dropped = new Set<string>();
  const drop = (nodeId: string): void => {
    dropped.add(nodeId);
    node(nodeId).childNodeIds.forEach(drop);
  };
  for (const branching of projection.nodes) {
    if (branching.kind !== 'if' || dropped.has(branching.nodeId)) continue;
    const branches = branching.childNodeIds.filter((id) => node(id).kind === 'thenBranch' || node(id).kind === 'otherwiseBranch');
    const open = branches.filter((id) => !notTaken.has(id));
    const path = open.length === 1 && branches.length > 1 ? open[0]
      // A condition that stopped the Run is where the Run stands, so it stays.
      : open.length === 2 && !open.some(recorded) && readsLike(open[0]!, open[1]!)
        && !runStates.get(branching.nodeId)?.some((state) => state.lifecycle === 'needs_attention' || state.lifecycle === 'failed') ? open[0]
        : undefined;
    if (path === undefined) continue;
    dropped.add(branching.nodeId).add(path);
    for (const id of branches) if (id !== path) drop(id);
  }
  if (dropped.size === 0) return projection;
  const keptParent = (nodeId: string | null): string | null =>
    nodeId !== null && dropped.has(nodeId) ? keptParent(node(nodeId).parentNodeId) : nodeId;
  return { source: projection.source, ...buildHappierWorkMap({
    relationships: projection.relationships,
    nodes: projection.nodes.filter((kept) => !dropped.has(kept.nodeId))
      .map((kept) => ({ ...kept, parentNodeId: keptParent(kept.parentNodeId) })),
  }) };
}

/**
 * Flow selection joins Steps, Activity and the inspector on the same authored
 * identity. Edit resolves every node to a real editor: a step or evaluator to
 * its prompt, a container to itself, and a branch or conditional frame — which
 * is not a block — to the group that owns it. This is the one owner of that
 * decision; a renderer never reads `blockId` for it.
 */
export function resolveWorkflowFlowEditTarget(
  projection: WorkflowFlowProjection,
  nodeId: string,
): WorkflowFlowEditTarget | null {
  return projection.nodesById.get(nodeId)?.editTarget ?? null;
}
