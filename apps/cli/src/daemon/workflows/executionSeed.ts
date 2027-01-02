import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { rewriteWorkflowBlockReferences } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowRunExecutionSeedV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowInvocationPathV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowValuePathV1, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { readWorkflowTriggerEventValueV1, type WorkflowTriggerEventValueV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { compareWorkflowAuthoredOccurrencesV1, compareWorkflowReplayOccurrenceV1, createWorkflowAuthoredOccurrenceLocatorV1,
  projectWorkflowSeedInvocationBindingV1, resolveWorkflowCalledPurposeV1, resolveWorkflowExecutionSeedTargetV1, resolveWorkflowInvocationStructureV1,
  type WorkflowAuthoredOccurrenceV1, type WorkflowAuthoredOccurrencePositionV1, type WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { readWorkflowEngineChoiceV1, resolveWorkflowEngineSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { projectWorkflowRunStepSettingsV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import type { WorkflowCoordinatorInvocation, WorkflowCoordinatorStore } from './coordinator';
import type { WorkflowJsonValue } from './input';
import { materializeWorkflowContainerResult } from './workflowContainerResult';

type Address = WorkflowInvocationPathV1;
type Inputs = Readonly<Record<string, WorkflowJsonValue>>;
const rootPath: Address = { blockId: '$root', scope: [] };

export function workflowCallOwnsBrowser(caller: WorkflowDefinitionV1['purpose'], child: WorkflowDefinitionV1['purpose']) {
  return child === 'test' || caller === 'suite';
}

export function workflowCalledTestAncestors(
  path: Address, definition: WorkflowDefinitionV1, children: Readonly<Record<string, WorkflowDefinitionV1>>,
) {
  const tests: Address[] = [];
  let purpose = definition.purpose;
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(definition, children);
  path.scope.forEach((marker, index) => {
    if (marker.kind !== 'workflow') return;
    const callPath = { blockId: marker.blockId, scope: path.scope.slice(0, index) };
    const call = locate(callPath)?.block;
    if (call?.kind !== 'workflow') return;
    const childPurpose = children[call.workflowRef]?.purpose;
    if (workflowCallOwnsBrowser(purpose, childPurpose)) tests.push(callPath);
    purpose = resolveWorkflowCalledPurposeV1(purpose, childPurpose);
  });
  return tests;
}

export class WorkflowExecutionSeedError extends Error {
  constructor(readonly code: 'workflow_seed_cut_invalid' | 'workflow_seed_input_changed' | 'workflow_seed_custody_unavailable') {
    super(code);
  }
}

/** A cut may revise a descendant without changing the enclosing block's decisions. */
function enclosingSpec(block: WorkflowBlock, retainedBranchId?: string): unknown {
  switch (block.kind) {
    case 'loop': {
      const repetition = block.repetition;
      return { ...block, body: [], repetition: repetition.kind === 'evaluate' ? { ...repetition, evaluator: undefined } : repetition };
    }
    case 'parallel': return { ...block, branches: block.branches.map(branch => branch.id === retainedBranchId ? branch : { ...branch, blocks: [] }) };
    case 'if': return { ...block, then: [], otherwise: [] };
    case 'group': return { ...block, body: [], always: [] };
    default: return block;
  }
}

function sameAuthoredValue(left: unknown, right: unknown): boolean {
  return sameStrictJsonValue(left, right, { omitUndefinedObjectMembers: true });
}

function usesStepSelection(block: WorkflowBlock): block is Extract<WorkflowBlock, { kind: 'step' | 'action' | 'workflow' | 'code' | 'wait' }> {
  return block.kind === 'step' || block.kind === 'action' || block.kind === 'workflow' || block.kind === 'code' || block.kind === 'wait';
}

function selectedWorkflowRole(params: Readonly<{
  definition: WorkflowDefinitionV1;
  block: WorkflowBlock;
  inputs?: Inputs;
  itemValue?: WorkflowJsonValue;
}>): NonNullable<WorkflowDefinitionV1['roles']>[number] | undefined {
  if (!usesStepSelection(params.block)) return undefined;
  const resolved = resolveWorkflowEngineSelectionV1({
    defaults: params.definition.defaults,
    step: params.block.execution,
    inputs: params.inputs,
    itemValue: params.itemValue,
  });
  return resolved && 'role' in resolved ? params.definition.roles?.find(role => role.roleId === resolved.role) : undefined;
}

function compareCapturedInputs(params: Readonly<{
  block: WorkflowBlock;
  defaults: WorkflowDefinitionV1['defaults'];
  previous: Inputs;
  current: Inputs;
  previousEvents?: readonly WorkflowTriggerEventValueV1[];
  currentEvents?: readonly WorkflowTriggerEventValueV1[];
}>) {
  const requireSame = (previous: unknown, current: unknown) => {
    if (!sameAuthoredValue(previous, current)) throw new WorkflowExecutionSeedError('workflow_seed_input_changed');
  };
  const requireInput = (name: string, path: readonly (string | number)[] = []) => {
    const read = (inputs: Inputs) => {
      const value = inputs[name];
      return value === undefined ? undefined : readWorkflowValuePathV1(value, path);
    };
    requireSame(read(params.previous), read(params.current));
  };
  const reference = (reference: WorkflowValueReference): WorkflowValueReference => {
    if (reference.kind === 'input') requireInput(reference.name, reference.path);
    if (reference.kind === 'trigger_event') {
      requireSame(readWorkflowTriggerEventValueV1(params.previousEvents, reference),
        readWorkflowTriggerEventValueV1(params.currentEvents, reference));
    }
    return reference;
  };
  const { block, defaults } = params;
  if (block.kind === 'step' || block.kind === 'action' || block.kind === 'workflow') {
    const { execution } = block;
    const conversation = execution?.conversation ?? defaults.conversation;
    const participant = execution?.participant ?? defaults.participant;
    const engine = readWorkflowEngineChoiceV1(defaults, execution);
    if (execution?.conversation === undefined && conversation?.kind === 'input') requireInput(conversation.name);
    if (execution?.participant === undefined && participant?.kind === 'input') requireInput(participant.name);
    if (execution?.engine === undefined && engine && 'kind' in engine && engine.kind === 'input') requireInput(engine.name);
  }
  const keep = <T>(value: T) => value;
  rewriteWorkflowBlockReferences(block, {
    producer: keep, child: keep,
    inputName: name => { requireInput(name); return name; },
    reference,
  });
}

type SeedFact = NonNullable<WorkflowRunExecutionSeedV1['source']>['facts'][number];

export async function prepareWorkflowExecutionSeed(params: Readonly<{
  executionSeed: WorkflowRunExecutionSeedV1;
  runId: string;
  definition: WorkflowDefinitionV1;
  frozenChildren: Readonly<Record<string, WorkflowDefinitionV1>>;
  inputs: Inputs;
  triggerEventValues?: readonly WorkflowTriggerEventValueV1[];
  store: WorkflowCoordinatorStore;
  invocationKey: (params: Address & { runId: string; attempt: number }) => string;
}>) {
  const { executionSeed: seed, runId, store } = params;
  const keyOf = (path: Address, attempt = 0) => params.invocationKey({ ...path, runId, attempt });
  const targetOccurrences = createWorkflowAuthoredOccurrenceLocatorV1(params.definition, params.frozenChildren);
  const target = resolveWorkflowExecutionSeedTargetV1(targetOccurrences, seed.fromOccurrencePath, seed.kind);
  const invalidCut = (): never => { throw new WorkflowExecutionSeedError('workflow_seed_cut_invalid'); };
  if (!target) return invalidCut();
  const completedFrames = new Set<string>();
  for (const fact of seed.source?.facts ?? []) {
    if (fact.index.lifecycle === 'completed' && fact.progress.frame) {
      completedFrames.add(keyOf(fact.progress.invocationPath));
    }
  }
  const positionOf = (
    path: Address, occurrence: WorkflowAuthoredOccurrenceV1, cutOccurrence: WorkflowAuthoredOccurrenceV1,
    locate: ReturnType<typeof createWorkflowAuthoredOccurrenceLocatorV1>,
  ) => seed.kind === 'replay'
    ? compareWorkflowReplayOccurrenceV1({ path, occurrence, cut: seed.fromOccurrencePath, cutOccurrence, locate,
      wasFrameCompleted: frame => completedFrames.has(keyOf(frame)) })
    : compareWorkflowAuthoredOccurrencesV1(occurrence, cutOccurrence);
  const classify = (path: Address): WorkflowAuthoredOccurrencePositionV1 => {
    const occurrence = targetOccurrences(path);
    return occurrence ? positionOf(path, occurrence, target, targetOccurrences) : invalidCut();
  };
  const shouldExecute = (path: Address) => {
    const position = classify(path);
    return position !== 'before' && (seed.kind === 'replay' || position !== 'after');
  };
  const mocks = new Map<string, NonNullable<Extract<WorkflowRunExecutionSeedV1, { kind: 'test_step' }>['mockOutputs']>[number]>();
  for (const mock of seed.kind === 'test_step' ? seed.mockOutputs ?? [] : []) {
    const key = keyOf(mock.occurrencePath);
    if (mocks.has(key) || classify(mock.occurrencePath) !== 'before') return invalidCut();
    mocks.set(key, mock);
  }

  const seededRows = new Map<string, { index: WorkflowRunInvocationIndexV1; row: WorkflowCoordinatorInvocation }>();
  const membersByParent = new Map<string, Map<string, string>>();
  const structure = new Map<string, SeedFact>();
  const sourceFacts = new Map(seed.source?.facts.map(fact => [fact.index.id, fact]));
  const readSourceInvocation = async (id: string): Promise<WorkflowInvocationBindingRowV1 | undefined> => {
    const fact = sourceFacts.get(id);
    return fact && seed.source ? projectWorkflowSeedInvocationBindingV1(fact, seed.source.seededFromRunId) : undefined;
  };
  const rowsByKey = new Map<string, WorkflowCoordinatorInvocation>();
  const rowsByPath = new Map<string, WorkflowCoordinatorInvocation>();
  const rootKey = keyOf(rootPath);
  const add = (index: WorkflowRunInvocationIndexV1, row: WorkflowCoordinatorInvocation, parentKey: string) => {
    seededRows.set(index.id, { index, row });
    rowsByKey.set(row.key, row);
    rowsByPath.set(keyOf(row.path), row);
    let members = membersByParent.get(parentKey);
    if (!members) membersByParent.set(parentKey, members = new Map());
    members.set(index.memberOrdinal, index.id);
  };

  if (seed.source) {
    const source = seed.source;
    const sourceOccurrences = createWorkflowAuthoredOccurrenceLocatorV1(source.definition, source.frozenChildren);
    const sourceCut = sourceOccurrences(seed.fromOccurrencePath);
    const at = sourceFacts.get(source.sourceAttemptId);
    if (source.seededFromRunId === runId || !at || at.index.runId !== source.seededFromRunId
      || at.index.attempt !== at.progress.attempt || !sameAuthoredValue(at.progress.invocationPath, seed.fromOccurrencePath)
      || !sourceCut || compareWorkflowAuthoredOccurrencesV1(sourceCut, target) !== 'selected') return invalidCut();
    let ancestor = at;
    const seen = new Set([at.index.id]);
    while (ancestor.index.parentRecordId !== null) {
      const parent = sourceFacts.get(ancestor.index.parentRecordId);
      if (!parent || seen.has(parent.index.id) || parent.index.runId !== source.seededFromRunId) return invalidCut();
      seen.add(parent.index.id);
      ancestor = parent;
    }
    if (!sameAuthoredValue(ancestor.progress.invocationPath, rootPath)) return invalidCut();
    for (const fact of source.facts) {
      const { index, progress } = fact;
      if (index.lifecycle === 'superseded' || progress.invocationPath.blockId === rootPath.blockId) continue;
      const original = sourceOccurrences(progress.invocationPath);
      if (!original || index.attempt !== progress.attempt) return invalidCut();
      const old = progress.stepSettings === undefined ? original : {
        ...original, block: projectWorkflowRunStepSettingsV1(original.block, progress.stepSettings),
      };
      const position = positionOf(progress.invocationPath, old, sourceCut, sourceOccurrences);
      if (position !== 'before' && position !== 'enclosing') continue;
      const next = targetOccurrences(progress.invocationPath);
      const overridden = mocks.has(keyOf(progress.invocationPath));
      // Compare a reused branch's authored body and the Parallel's policies. The
      // selected sibling's body may change without changing this branch.
      const retainedBranchId = position === 'before' && progress.frame?.source.kind === 'branch'
        ? progress.frame.source.branchId : undefined;
      const compareStructure = position === 'enclosing' || retainedBranchId !== undefined;
      const reusesLoopRounds = seed.kind === 'replay'
        && (position === 'enclosing' || progress.frame?.source.kind === 'iteration');
      const comparableBlock = (block: WorkflowBlock) => {
        if (reusesLoopRounds && block.kind === 'loop' && block.repetition.kind === 'until') {
          // The destination may set other limits for rounds it will admit.
          const { maxIterations: _count, maxElapsedMs: _elapsed, ...repetition } = block.repetition;
          return { ...block, body: compareStructure ? [] : block.body, repetition };
        }
        return compareStructure ? enclosingSpec(block, retainedBranchId) : block;
      };
      if (!next || compareWorkflowAuthoredOccurrencesV1(next, old) !== 'selected'
        || !overridden && (!sameAuthoredValue(old.definition.defaults, next.definition.defaults)
        || !sameAuthoredValue(comparableBlock(old.block), comparableBlock(next.block)))) return invalidCut();
      if (!overridden && position === 'before' && old.block.kind === 'workflow') {
        // A reused call keeps its answer only while the Workflow it called does the same work and returns the same part.
        const { workflowRef } = old.block;
        const [called, current] = [source.frozenChildren[workflowRef], params.frozenChildren[workflowRef]].map(child =>
          child && { blocks: child.blocks, alwaysAtEnd: child.alwaysAtEnd, finalOutput: child.finalOutput });
        if (!sameAuthoredValue(called, current)) return invalidCut();
      }
      if (!overridden && position === 'before' && usesStepSelection(old.block)) {
        const choice = readWorkflowEngineChoiceV1(old.definition.defaults, old.block.execution);
        const binding = choice && !('roleId' in choice) ? choice.kind : undefined;
        // The reused item is frozen. Only changes to local Roles can make its selection differ.
        if (binding !== 'item' || !sameAuthoredValue(old.definition.roles ?? [], next.definition.roles ?? [])) {
          const needsFrame = binding === 'item' || binding === 'input' && old.definition !== source.definition;
          const invocation = needsFrame ? await readSourceInvocation(index.id) : undefined;
          const captured = invocation ? await resolveWorkflowInvocationStructureV1({
            definition: source.definition, frozenChildren: source.frozenChildren, inputs: source.inputs, invocation,
            readInvocation: readSourceInvocation,
            keyOfInvocation: (row) => keyOf(row.progress.invocationPath, Number(row.index.attempt)),
          }) : undefined;
          if (needsFrame && !captured) return invalidCut();
          // A called Workflow's input bindings were frozen at its original admission.
          const frameInputs = captured?.inputs ?? source.inputs;
          const itemValue = captured?.frame.item?.value;
          try {
            const oldRole = selectedWorkflowRole({ definition: old.definition, block: old.block, inputs: frameInputs, itemValue });
            const nextRole = selectedWorkflowRole({ definition: next.definition, block: next.block,
              inputs: next.definition === params.definition ? params.inputs : frameInputs, itemValue });
            if (!sameAuthoredValue(oldRole, nextRole)) return invalidCut();
          } catch {
            return invalidCut();
          }
        }
      }
      if (!overridden && old.definition === source.definition) {
        compareCapturedInputs({ block: old.block, defaults: old.definition.defaults, previous: source.inputs, current: params.inputs,
          previousEvents: source.triggerEventValues, currentEvents: params.triggerEventValues });
      } else if (!overridden && !sameAuthoredValue(old.definition.inputs, next.definition.inputs)) {
        throw new WorkflowExecutionSeedError('workflow_seed_input_changed');
      }
      const parent = index.parentRecordId === null ? undefined : sourceFacts.get(index.parentRecordId);
      if (!parent || !sameAuthoredValue(parent.progress.invocationPath, old.parent)
        || index.memberOrdinal !== old.ordinal) return invalidCut();
      const parentPathKey = keyOf(old.parent);
      structure.set(keyOf(progress.invocationPath), fact);
      if (position === 'enclosing') continue;
      const { invocationPath: path, blockKind, result, reading, frame, container, reason, wait } = progress;
      const row = {
        key: keyOf(path, Number(index.attempt)), recordId: index.id, runId: index.runId, blockId: path.blockId,
        path, attempt: Number(index.attempt), memberOrdinal: index.memberOrdinal, lifecycle: index.lifecycle,
        acceptedAtMs: Date.parse(index.createdAt), blockKind, result, reading, frame, container, wait, reason: reason?.code,
        ...(reason?.message === undefined ? {} : { reasonMessage: reason.message }),
        ...(progress.judgedGoalRevision === undefined ? {} : { judgedGoalRevision: progress.judgedGoalRevision }),
        // A completed Group has a result selector even without a progress container.
        ...((container || blockKind === 'group') && index.lifecycle === 'completed'
          ? { containerResult: { kind: 'container' as const, containerRecordId: index.id } } : {}),
      } satisfies WorkflowCoordinatorInvocation;
      add(index, row, parentPathKey);
    }
  }

  const mockRows = new Set<string>();
  for (const mock of mocks.values()) {
    const occurrence = targetOccurrences(mock.occurrencePath);
    if (!occurrence) return invalidCut();
    const previous = rowsByPath.get(keyOf(mock.occurrencePath));
    if (previous) {
      const record = seededRows.get(previous.recordId)!;
      mockRows.add(previous.recordId);
      const { reading: _reading, ...prior } = previous;
      add({ ...record.index, lifecycle: 'completed' }, { ...prior, lifecycle: 'completed', result: mock.output },
        keyOf(occurrence.parent));
    } else {
      const key = keyOf(mock.occurrencePath);
      const memberOrdinal = occurrence.ordinal;
      // This id remains local to result selection. No mock row is ever written.
      const id = key;
      mockRows.add(id);
      add({ id, runId, parentRecordId: null, memberOrdinal, attempt: '0', contentRevision: '0', sequence: '0',
        createdAt: '', updatedAt: '', lifecycle: 'completed' },
        { key, recordId: id, runId, blockId: mock.occurrencePath.blockId, path: mock.occurrencePath, memberOrdinal,
          acceptedAtMs: 0, attempt: 0, lifecycle: 'completed', result: mock.output }, keyOf(occurrence.parent));
    }
  }

  const resolveParent = async (parentKey: string | undefined) => {
    if (!parentKey || parentKey === rootKey) return rootKey;
    const row = rowsByKey.get(parentKey) ?? await store.read(parentKey);
    return row ? keyOf(row.path) : parentKey;
  };
  const results: WorkflowCoordinatorStore = new Proxy(store, {
    get(base, property, receiver) {
      switch (property) {
        case 'readCurrent':
          return async (input: Parameters<WorkflowCoordinatorStore['readCurrent']>[0]) => {
            const current = await base.readCurrent(input);
            if (current) return current;
            const parent = await resolveParent(input.parentKey);
            const id = membersByParent.get(parent)?.get(input.memberOrdinal);
            const row = id ? seededRows.get(id)?.row : undefined;
            // Previous-iteration and branch references already address an exact
            // structural slot and pass the current frame's scope to the store.
            return row?.blockId === input.blockId ? row : undefined;
          };
        case 'readByLogicalInvocation':
          return async (id: string) => seededRows.get(id)?.row ?? await base.readByLogicalInvocation(id);
        case 'listCurrentMembers':
          return async (parentKey: string, openContent?: boolean) => {
            const parent = await resolveParent(parentKey);
            const seeded = membersByParent.get(parent);
            const actual = rowsByKey.has(parentKey) ? [] : await base.listCurrentMembers(parentKey, openContent);
            if (!seeded) return actual;
            const combined = new Map([...seeded].map(([ordinal, id]) => [ordinal, seededRows.get(id)!.index]));
            for (const member of actual) combined.set(member.memberOrdinal, member);
            return [...combined.values()].sort((a, b) => Number(a.memberOrdinal) - Number(b.memberOrdinal));
          };
        case 'readInvocationBindingRow':
          return async (id: string) => {
            return await readSourceInvocation(id) ?? await base.readInvocationBindingRow(id);
          };
        case 'readContainerResult':
          return async (...[record, resolve]: Parameters<WorkflowCoordinatorStore['readContainerResult']>) =>
            await materializeWorkflowContainerResult(record, results, resolve);
        default: {
          const value: unknown = Reflect.get(base, property, receiver);
          return typeof value === 'function' ? value.bind(base) : value;
        }
      }
    },
  });
  const readDestination = async (path: Address): Promise<WorkflowCoordinatorInvocation | undefined> => {
    const occurrence = targetOccurrences(path);
    if (!occurrence) return undefined;
    const parent = occurrence.parent.blockId === rootPath.blockId ? undefined : await readDestination(occurrence.parent);
    if (!parent && occurrence.parent.blockId !== rootPath.blockId) return undefined;
    return await store.readCurrent({ runId, blockId: path.blockId, scope: path.scope, parentKey: parent?.key,
      memberOrdinal: occurrence.ordinal });
  };
  return { kind: seed.kind, path: seed.fromOccurrencePath, classify, shouldExecute, results,
    isSeeded: (recordId: string) => seededRows.has(recordId),
    isMock: (recordId: string) => mockRows.has(recordId),
    readSeeded: (path: Address) => rowsByPath.get(keyOf(path)),
    seededInvocations: () => rowsByPath.values(),
    readMock: (path: Address) => {
      const key = keyOf(path);
      return mocks.has(key) ? rowsByPath.get(key) : undefined;
    },
    readEnclosing: (path: Address) => structure.get(keyOf(path))?.progress.container,
    readSelected: () => readDestination(seed.fromOccurrencePath),
  };
}
