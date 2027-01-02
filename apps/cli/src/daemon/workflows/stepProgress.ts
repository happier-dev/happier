import { listWorkflowBlockOrdinalsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { collectWorkflowLeavesV1 } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { resolveWorkflowInvocationSourceV1, type WorkflowProgressEnvelopeV1, type WorkflowRunInvocationIndexV1, type WorkflowRunStepProgressV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowCoordinatorInvocation } from './coordinator';

type Observation = NonNullable<NonNullable<WorkflowRunStepProgressV1['destinations']>[number]['observation']>;
type Stage = {
  total: number;
  completedLeaves: number;
  skippedLeaves: number;
  completed: number;
  skipped: number;
  lifecycle?: WorkflowCoordinatorInvocation['lifecycle'];
};

export type WorkflowStepProgressPreview = Readonly<{
  changed: true;
  stepProgress: WorkflowRunStepProgressV1 & Readonly<{ skipped: number }>;
  changedDestinationOrdinals: readonly number[];
  basisDestinations: WorkflowRunStepProgressV1['destinations'];
  basisStateVersion: number;
  observationKey: string;
  observation: Observation;
  stageUpdate?: Readonly<{
    stage: Stage;
    completedLeaves: number;
    skippedLeaves: number;
    lifecycle: WorkflowCoordinatorInvocation['lifecycle'] | undefined;
    completed: number;
    skipped: number;
  }>;
  loopUpdate?: Readonly<{
    ordinal: number;
    record?: WorkflowCoordinatorInvocation;
  }>;
  projectionChanged: boolean;
}>;

const EMPTY_LOOPS: readonly WorkflowCoordinatorInvocation[] = Object.freeze([]);

function observationKey(sourceKey: string, blockId: string): string {
  return `${sourceKey}\u0000${blockId}`;
}

/** Zero-allocation comparison for canonical nonnegative decimal strings (sequences and revisions). */
function compareDecimalStrings(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length > 0 && right.length > 0 && left[0] !== '0' && right[0] !== '0') {
    if (left.length !== right.length) return left.length < right.length ? -1 : 1;
    return left < right ? -1 : 1;
  }
  const a = BigInt(left);
  const b = BigInt(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The durable coordinator's aggregate for the current Run structure.
 * Admitted invocation facts replace only their stage and destination entries. */
export class WorkflowStepProgress {
  private readonly observations = new Map<string, Observation>();
  private stages = new Map<string, Stage>();
  private readonly leafStages = new Map<string, Stage>();
  private readonly leavesBySource = new Map<string, ReadonlyMap<string, { ordinal: string; workflowRef?: string }>>();
  private readonly destinationIndices = new Map<string, number[]>();
  private destinations: WorkflowRunStepProgressV1['destinations'];
  private completed = 0;
  private skipped = 0;
  private total = 0;
  private readonly loops = new Map<number, WorkflowCoordinatorInvocation>();
  private cachedLoops: readonly WorkflowCoordinatorInvocation[] | null = EMPTY_LOOPS;
  private projectionVersion = 0;
  private stateVersion = 0;

  get version(): number {
    return this.projectionVersion;
  }

  constructor(params: Readonly<{
    definition?: WorkflowDefinitionV1;
    frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>>;
    destinations?: WorkflowRunStepProgressV1['destinations'];
  }>) {
    if (params.definition) this.setDefinition(params.definition);
    for (const [sourceKey, definition] of Object.entries(params.frozenChildren ?? {})) {
      this.indexLeaves(sourceKey, definition);
    }
    this.destinations = params.destinations?.map(leaf => ({ ...leaf }));
    this.destinations?.forEach((leaf, index) => {
      const key = observationKey(leaf.sourceKey, leaf.blockId);
      const indices = this.destinationIndices.get(key) ?? [];
      indices.push(index);
      this.destinationIndices.set(key, indices);
    });
  }

  private indexLeaves(sourceKey: string, definition: WorkflowDefinitionV1): void {
    const blocks = workflowDefinitionInvocationBlocksV1(definition);
    const leaves = new Map<string, { ordinal: string; workflowRef?: string }>();
    for (const [id, ordinal] of listWorkflowBlockOrdinalsV1(blocks)) {
      leaves.set(id, { ordinal });
    }
    for (const leaf of collectWorkflowLeavesV1({ blocks })) {
      const entry = leaves.get(leaf.id);
      if (leaf.kind === 'workflow' && entry) entry.workflowRef = leaf.workflowRef;
    }
    this.leavesBySource.set(sourceKey, leaves);
  }

  setDefinition(definition: WorkflowDefinitionV1): void {
    this.indexLeaves('$root', definition);
    const previousStages = this.stages;
    this.stages = new Map();
    this.leafStages.clear();
    this.total = 0;
    this.completed = 0;
    this.skipped = 0;
    for (const block of workflowDefinitionInvocationBlocksV1(definition)) {
      const leaves = collectWorkflowLeavesV1({ blocks: [block] });
      const stage: Stage = { total: leaves.length, completedLeaves: 0, skippedLeaves: 0, completed: 0, skipped: 0,
        lifecycle: previousStages.get(block.id)?.lifecycle };
      this.total += stage.total;
      this.stages.set(block.id, stage);
      for (const leaf of leaves) {
        this.leafStages.set(leaf.id, stage);
        const observation = this.observations.get(observationKey('$root', leaf.id));
        stage.completedLeaves += Number(observation?.lifecycle === 'completed');
        stage.skippedLeaves += Number(!observation || observation.lifecycle === 'skipped');
      }
      this.updateStage(stage);
    }
    this.stateVersion += 1;
    this.projectionVersion += 1;
  }

  private updateStage(stage: Stage): void {
    const completed = stage.lifecycle === 'completed' ? stage.completedLeaves : 0;
    const skipped = stage.lifecycle === 'skipped' ? stage.total : stage.lifecycle === 'completed' ? stage.skippedLeaves : 0;
    const deltaCompleted = completed - stage.completed;
    const deltaSkipped = skipped - stage.skipped;
    if (deltaCompleted === 0 && deltaSkipped === 0) return;
    this.completed += deltaCompleted;
    this.skipped += deltaSkipped;
    stage.completed = completed;
    stage.skipped = skipped;
    this.projectionVersion += 1;
  }

  rememberTopLevel(record: WorkflowCoordinatorInvocation): void {
    const stage = this.stages.get(record.blockId);
    if (!stage) return;
    this.stateVersion += 1;
    stage.lifecycle = record.lifecycle;
    this.updateStage(stage);
    const ordinal = Number(record.memberOrdinal);
    const previousLoop = this.loops.get(ordinal);
    if (record.container?.kind === 'loop' && record.lifecycle !== 'completed') {
      this.loops.set(ordinal, record);
      this.cachedLoops = null;
      const prevContainer = previousLoop?.container?.kind === 'loop' ? previousLoop.container : undefined;
      const nextTotal = record.container.mode === 'items' ? record.container.itemCount
        : record.container.mode === 'count' ? record.container.count : undefined;
      const prevTotal = prevContainer?.mode === 'items' ? prevContainer.itemCount
        : prevContainer?.mode === 'count' ? prevContainer.count : undefined;
      if (!previousLoop || previousLoop.recordId !== record.recordId || previousLoop.key !== record.key
        || !prevContainer || prevContainer.mode !== record.container.mode || prevTotal !== nextTotal) {
        this.projectionVersion += 1;
      }
    } else if (previousLoop !== undefined) {
      this.loops.delete(ordinal);
      this.cachedLoops = this.loops.size === 0 ? EMPTY_LOOPS : null;
      this.projectionVersion += 1;
    }
  }

  private rememberObservation(sourceKey: string, blockId: string, observation: Observation): void {
    const key = observationKey(sourceKey, blockId);
    const previous = this.observations.get(key);
    // The existing globally allocated sequence orders retries; revisions order
    // observations of the same physical row. Equal reads retain their entry.
    if (previous && (compareDecimalStrings(observation.sequence, previous.sequence) < 0
      || (observation.recordId === previous.recordId && compareDecimalStrings(observation.contentRevision, previous.contentRevision) <= 0))) return;
    this.stateVersion += 1;
    this.observations.set(key, observation);
    const stage = sourceKey === '$root' ? this.leafStages.get(blockId) : undefined;
    if (stage) {
      stage.completedLeaves += Number(observation.lifecycle === 'completed') - Number(previous?.lifecycle === 'completed');
      stage.skippedLeaves += Number(observation.lifecycle === 'skipped') - Number(!previous || previous.lifecycle === 'skipped');
      this.updateStage(stage);
    }
    // A destination carries slot identity and lifecycle. Preparation facts on a
    // new pending/admitting row and newer detail on the same lifecycle stay on
    // that row. Keep the source revision above even when there is no destination change.
    if (observation.lifecycle === 'pending' || observation.lifecycle === 'admitting'
      || (previous?.recordId === observation.recordId && previous.lifecycle === observation.lifecycle
        && previous.blockKind === observation.blockKind)) return;
    const indices = this.destinationIndices.get(key);
    if (indices && this.destinations) {
      const destinations = [...this.destinations];
      for (const index of indices) destinations[index] = { ...destinations[index], observation };
      this.destinations = destinations;
      this.projectionVersion += 1;
    }
  }

  private readonly readChildSource = (sourceKey: string, blockId: string): string | undefined =>
    this.leavesBySource.get(sourceKey)?.get(blockId)?.workflowRef;

  private resolveSourceKey(scopePath: WorkflowProgressEnvelopeV1['invocationPath']['scope']): string | null {
    return resolveWorkflowInvocationSourceV1(scopePath, this.readChildSource) ?? null;
  }

  readStepOrdinal(path: WorkflowProgressEnvelopeV1['invocationPath']): string | undefined {
    const sourceKey = this.resolveSourceKey(path.scope);
    return sourceKey === null ? undefined : this.leavesBySource.get(sourceKey)?.get(path.blockId)?.ordinal;
  }

  tracksDestination(progress: Pick<WorkflowProgressEnvelopeV1, 'invocationPath'>): boolean {
    if (this.destinationIndices.size === 0) return false;
    const sourceKey = this.resolveSourceKey(progress.invocationPath.scope);
    if (!sourceKey) return false;
    return this.destinationIndices.has(observationKey(sourceKey, progress.invocationPath.blockId));
  }

  remember(index: WorkflowRunInvocationIndexV1, progress: WorkflowProgressEnvelopeV1,
    record: WorkflowCoordinatorInvocation, topLevel: boolean, firstRead: boolean): void {
    if (progress.blockKind === 'root') {
      // Our own root writes already contain this aggregate. Only newly opened
      // durable roots seed observations (including inherited restart roots).
      if (firstRead) for (const leaf of progress.stepProgress?.destinations ?? []) {
        if (leaf.observation) this.rememberObservation(leaf.sourceKey, leaf.blockId, leaf.observation);
      }
      return;
    }
    const sourceKey = this.resolveSourceKey(progress.invocationPath.scope);
    if (!sourceKey) return;
    this.rememberObservation(sourceKey, record.blockId, {
      recordId: index.id, sequence: index.sequence, attempt: index.attempt, contentRevision: index.contentRevision,
      lifecycle: index.lifecycle, blockKind: progress.blockKind,
    });
    if (topLevel) this.rememberTopLevel(record);
  }

  currentLoops(): readonly WorkflowCoordinatorInvocation[] {
    if (this.cachedLoops !== null) return this.cachedLoops;
    if (this.loops.size === 0) {
      this.cachedLoops = EMPTY_LOOPS;
      return EMPTY_LOOPS;
    }
    const sorted = [...this.loops.entries()].sort(([left], [right]) => left - right).map(([, record]) => record);
    this.cachedLoops = sorted;
    return sorted;
  }

  /** Non-mutating preview of the next root stepProgress if this single child fact commits. */
  preview(
    index: WorkflowRunInvocationIndexV1,
    progress: WorkflowProgressEnvelopeV1,
    record: WorkflowCoordinatorInvocation,
    topLevel: boolean,
    currentLoop?: WorkflowRunStepProgressV1['currentLoop'],
  ): Readonly<{ changed: false }> | WorkflowStepProgressPreview {
    if (progress.blockKind === 'root') return { changed: false };
    const sourceKey = this.resolveSourceKey(progress.invocationPath.scope);
    if (!sourceKey) return { changed: false };
    const observation: Observation = {
      recordId: index.id, sequence: index.sequence, attempt: index.attempt, contentRevision: index.contentRevision,
      lifecycle: index.lifecycle, blockKind: progress.blockKind,
    };
    const key = observationKey(sourceKey, record.blockId);
    const previous = this.observations.get(key);
    if (previous && (compareDecimalStrings(observation.sequence, previous.sequence) < 0
      || (observation.recordId === previous.recordId && compareDecimalStrings(observation.contentRevision, previous.contentRevision) <= 0))) {
      return { changed: false };
    }
    let nextCompleted = this.completed;
    let nextSkipped = this.skipped;
    let changed = false;
    let stageUpdate: WorkflowStepProgressPreview['stageUpdate'];
    const leafStage = sourceKey === '$root' ? this.leafStages.get(record.blockId) : undefined;
    const topStage = topLevel ? this.stages.get(record.blockId) : undefined;
    const stage = leafStage ?? topStage;
    if (stage) {
      const completedLeaves = leafStage
        ? stage.completedLeaves + Number(observation.lifecycle === 'completed') - Number(previous?.lifecycle === 'completed')
        : stage.completedLeaves;
      const skippedLeaves = leafStage
        ? stage.skippedLeaves + Number(observation.lifecycle === 'skipped') - Number(!previous || previous.lifecycle === 'skipped')
        : stage.skippedLeaves;
      const lifecycle = topStage === stage ? record.lifecycle : stage.lifecycle;
      const stageCompleted = lifecycle === 'completed' ? completedLeaves : 0;
      const stageSkipped = lifecycle === 'skipped' ? stage.total : lifecycle === 'completed' ? skippedLeaves : 0;
      stageUpdate = { stage, completedLeaves, skippedLeaves, lifecycle, completed: stageCompleted, skipped: stageSkipped };
      if (stageCompleted !== stage.completed || stageSkipped !== stage.skipped) {
        nextCompleted += stageCompleted - stage.completed;
        nextSkipped += stageSkipped - stage.skipped;
        changed = true;
      }
    }
    const basisDestinations = this.destinations;
    let nextDestinations = basisDestinations;
    let changedDestinationOrdinals: readonly number[] = [];
    if (observation.lifecycle !== 'pending' && observation.lifecycle !== 'admitting'
      && !(previous?.recordId === observation.recordId && previous.lifecycle === observation.lifecycle
        && previous.blockKind === observation.blockKind)) {
      const indices = this.destinationIndices.get(key);
      if (indices && basisDestinations) {
        const updated = [...basisDestinations];
        for (const idx of indices) updated[idx] = { ...updated[idx], observation };
        nextDestinations = updated;
        changedDestinationOrdinals = [...indices];
        changed = true;
      }
    }
    let loopUpdate: WorkflowStepProgressPreview['loopUpdate'];
    if (topLevel && topStage) {
      const ordinal = Number(record.memberOrdinal);
      const previousLoop = this.loops.get(ordinal);
      if (record.container?.kind === 'loop' && record.lifecycle !== 'completed') {
        loopUpdate = { ordinal, record };
        const prevContainer = previousLoop?.container?.kind === 'loop' ? previousLoop.container : undefined;
        const nextTotal = record.container.mode === 'items' ? record.container.itemCount
          : record.container.mode === 'count' ? record.container.count : undefined;
        const prevTotal = prevContainer?.mode === 'items' ? prevContainer.itemCount
          : prevContainer?.mode === 'count' ? prevContainer.count : undefined;
        if (!previousLoop || previousLoop.recordId !== record.recordId || previousLoop.key !== record.key
          || !prevContainer || prevContainer.mode !== record.container.mode || prevTotal !== nextTotal) {
          changed = true;
        }
      } else if (previousLoop !== undefined) {
        loopUpdate = { ordinal };
        changed = true;
      }
    }
    if (!changed && currentLoop === undefined) return { changed: false };
    return {
      changed: true,
      stepProgress: {
        completed: nextCompleted,
        skipped: nextSkipped,
        total: this.total,
        ...(currentLoop ? { currentLoop } : {}),
        ...(nextDestinations ? { destinations: nextDestinations } : {}),
      },
      changedDestinationOrdinals,
      basisDestinations,
      basisStateVersion: this.stateVersion,
      observationKey: key,
      observation,
      ...(stageUpdate ? { stageUpdate } : {}),
      ...(loopUpdate ? { loopUpdate } : {}),
      projectionChanged: changed,
    };
  }

  /** Commit an acknowledged preview in place when the CAS basis is unchanged,
   * reusing its destinations vector without a second copy. Returns false if
   * another observation mutated state in the meantime so the caller falls back to remember(). */
  commitPreview(preview: WorkflowStepProgressPreview): boolean {
    if (this.stateVersion !== preview.basisStateVersion) return false;
    this.stateVersion += 1;
    this.observations.set(preview.observationKey, preview.observation);
    if (preview.stageUpdate) {
      const { stage, completedLeaves, skippedLeaves, lifecycle, completed, skipped } = preview.stageUpdate;
      stage.completedLeaves = completedLeaves;
      stage.skippedLeaves = skippedLeaves;
      stage.lifecycle = lifecycle;
      stage.completed = completed;
      stage.skipped = skipped;
    }
    this.completed = preview.stepProgress.completed;
    this.skipped = preview.stepProgress.skipped;
    if (preview.changedDestinationOrdinals.length > 0 && preview.stepProgress.destinations) {
      this.destinations = preview.stepProgress.destinations;
    }
    if (preview.loopUpdate) {
      if (preview.loopUpdate.record) {
        this.loops.set(preview.loopUpdate.ordinal, preview.loopUpdate.record);
        this.cachedLoops = null;
      } else {
        this.loops.delete(preview.loopUpdate.ordinal);
        this.cachedLoops = this.loops.size === 0 ? EMPTY_LOOPS : null;
      }
    }
    if (preview.projectionChanged) this.projectionVersion += 1;
    return true;
  }

  project(currentLoop?: WorkflowRunStepProgressV1['currentLoop']): WorkflowRunStepProgressV1 {
    return { completed: this.completed, skipped: this.skipped, total: this.total,
      ...(currentLoop ? { currentLoop } : {}), ...(this.destinations ? { destinations: this.destinations } : {}) };
  }
}
