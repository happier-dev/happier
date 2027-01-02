import { backendTargetKeysMatch } from '../backends/targets/backendTargetRefV2.js';
import { projectSessionModelRefToExecutionModelSelection, readSessionModelRefProviderConnectionId } from '../providers/selection/v2.js';
import { readAuthoredSessionModelSelection } from '../teams/credentials/sessionBindingIntentV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { sameStrictJsonValue, type JsonValue } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ResolvedRoleV1Schema } from '../prompts/roles/rolesV1.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowMaterializedLeafV1Schema, type WorkflowAcceptedSnapshotV1, type WorkflowMaterializedLeafV1 } from './workflowDefinitionV1.js';
import { rewriteWorkflowBlockReferences, rewriteWorkflowBlocks } from './workflowDefinitionEditV1.js';
import {
  encodeWorkflowRunDefinitionRevisionV1, isTerminalWorkflowInvocationLifecycleV1,
  type WorkflowRunInvocationIndexV1,
  type WorkflowRunSequenceCursorV1,
} from './workflowProgressV1.js';
import type { WorkflowRunRevisionRangeV1 } from './workflowRunStorageV1.js';
import { listWorkflowAcceptedLeafSelectionsV1, readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from './workflowStepSelectionV1.js';
import { selectWorkflowLexicalScope, type WorkflowAuthoredProducerRef, WorkflowBlockIdSchema, WorkflowValueReferenceSchema } from './workflowReferenceV1.js';
import { workflowRetryNeedsConsentV1 } from './workflowRetryV1.js';
import { WorkflowRunRevisionAttributionV1Schema, WorkflowRunRevisionHistoryEntryV1Schema, WorkflowRunStepSettingsV1Schema, type WorkflowRunEditedEngineV1, type WorkflowRunStepSettingsV1 } from './workflowRunStepSettingsV1.js';
export { WorkflowRunStepSettingsV1Schema, type WorkflowRunStepSettingsV1 } from './workflowRunStepSettingsV1.js';
import {
  type WorkflowActionLeafV1,
  type WorkflowBlock,
  type WorkflowDefinitionV1,
  type WorkflowStep,
  WorkflowAcceptedStepExecutionSelectionV1Schema, WorkflowBlockSchema,
  walkWorkflowBlocks,
  workflowDefinitionInvocationBlocksV1,
} from './workflowV1.js';

// Keep data which can be passed back to the existing start machinery by reference.
const WorkflowRunEditedLaunchV1Schema = lazyZodSchema(() => z.strictObject(z.pick(
  WorkflowAcceptedStepExecutionSelectionV1Schema,
  { agentTarget: true, modelSelection: true, profileId: true, approvalProfileId: true,
    profileRevision: true,
    workspace: true, secretReferenceOverlay: true, connectedServices: true, teamCredentialBindings: true,
    projectContext: true },
).shape));

export const WorkflowRunEditedLeafV1Schema = lazyZodSchema(() => z.strictObject({
  sourceKey: WorkflowMaterializedLeafV1Schema.shape.sourceKey,
  blockId: WorkflowBlockIdSchema,
  selection: WorkflowRunEditedLaunchV1Schema,
  role: z.optional(z.strictObject(z.omit(ResolvedRoleV1Schema, { automations: true }).shape)),
  admittedPresetSecretBindingsV1: WorkflowMaterializedLeafV1Schema.shape.admittedPresetSecretBindingsV1,
}));
export type WorkflowRunEditedLeafV1 = z.infer<typeof WorkflowRunEditedLeafV1Schema>;

export function canReplaceWorkflowRunLeafEngineV1(leaf: WorkflowMaterializedLeafV1 | undefined): leaf is WorkflowMaterializedLeafV1 & { kind: 'step' } {
  return leaf?.kind === 'step' && !leaf.engineBindings && !leaf.participantBindings && !leaf.sessionBindings
    && !leaf.initialTriggers?.length && !leaf.role?.automations?.length;
}

export function readWorkflowRunEditedLeafV1(leaf: WorkflowMaterializedLeafV1): WorkflowRunEditedLeafV1 {
  const selection = Object.fromEntries(Object.keys(WorkflowRunEditedLaunchV1Schema.shape)
    .map(field => [field, leaf.selection[field as keyof typeof WorkflowRunEditedLaunchV1Schema.shape]]));
  const role = leaf.role && Object.fromEntries(Object.entries(leaf.role).filter(([field]) => field !== 'automations'));
  return WorkflowRunEditedLeafV1Schema.parse({ sourceKey: leaf.sourceKey, blockId: leaf.blockId,
    selection, role, admittedPresetSecretBindingsV1: leaf.admittedPresetSecretBindingsV1 });
}

export function readWorkflowRunStarterAccountIdV1(
  origin: WorkflowAcceptedSnapshotV1['origin'], accountId: string,
): string {
  return (origin?.actionRequestAttributionV1 ?? origin?.authenticatedStarterV1)?.requester?.accountId ?? accountId;
}

const WorkflowRunSequenceMemberV1Schema = lazyZodSchema(() => z.strictObject({
  blockId: WorkflowBlockIdSchema,
  slot: z.number().check(z.int(), z.nonnegative()),
}));
const WorkflowRunSequenceRevisionV1Schema = lazyZodSchema(() => z.strictObject({
  key: z.string(),
  members: z.array(WorkflowRunSequenceMemberV1Schema),
  omitted: z.array(WorkflowRunSequenceMemberV1Schema),
  inserted: z.optional(z.array(WorkflowBlockSchema)),
  appendedInputs: z.optional(z.array(z.strictObject({
    blockId: WorkflowBlockIdSchema,
    inputs: z.array(WorkflowValueReferenceSchema),
  }))),
}));
export type WorkflowRunSequenceRevisionV1 = z.infer<typeof WorkflowRunSequenceRevisionV1Schema>;

export const WorkflowRunRevisionV1Schema = lazyZodSchema(() => z.strictObject({
  requestDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/)),
  agentEdited: z.optional(z.literal(true)),
  settings: z.array(WorkflowRunStepSettingsV1Schema),
  attribution: z.optional(WorkflowRunRevisionAttributionV1Schema),
  materializedLeaves: z.array(WorkflowRunEditedLeafV1Schema),
  // Only the Run coordinator writes full launch selections into the protected receipt.
  insertedLeaves: z.optional(z.array(WorkflowMaterializedLeafV1Schema)),
  structure: z.optional(z.array(WorkflowRunSequenceRevisionV1Schema)),
}));
export type WorkflowRunRevisionV1 = z.infer<typeof WorkflowRunRevisionV1Schema>;

export function projectWorkflowRunStructureV1(
  definition: WorkflowDefinitionV1,
  structure: readonly WorkflowRunSequenceRevisionV1[],
): WorkflowDefinitionV1 {
  const sequences = new Map(structure.map(sequence => [sequence.key, sequence]));
  const appendedInputs = new Map(structure.flatMap(sequence => sequence.appendedInputs ?? [])
    .map(change => [change.blockId, change.inputs]));
  return rewriteWorkflowBlocks(definition, block => {
    const appended = appendedInputs.get(block.id);
    return appended && (block.kind === 'step' || block.kind === 'wait')
      ? { ...block, input: [...block.input ?? [], ...appended] } : block;
  }, (list, key) => {
    const sequence = sequences.get(key);
    if (!sequence) return list;
    const blocks = new Map([...list, ...sequence.inserted ?? []].map(block => [block.id, block]));
    return sequence.members.map(member => {
      const block = blocks.get(member.blockId);
      if (!block) throw new Error('workflow_storage_response_invalid');
      return block;
    });
  });
}

export type WorkflowRunSequenceMemberV1 = Readonly<{
  block: WorkflowBlock; slot: number; introducedAt: number;
}>;

type WorkflowRunSequenceEditV1 = Readonly<{ revision: number; sequence: WorkflowRunSequenceRevisionV1 }>;

function retainedSequenceOrder(previous: readonly string[], target: readonly string[]) {
  const prior = new Set(previous);
  const next = new Set(target);
  return { before: previous.filter(id => next.has(id)), after: target.filter(id => prior.has(id)) };
}

/** Steps next to each other that changed places: nothing recorded says which of the two was taken past the other. */
function swappedNeighbours(previous: readonly string[], target: readonly string[]): ReadonlySet<string> {
  const { before, after } = retainedSequenceOrder(previous, target);
  const places = new Map(after.map((id, index) => [id, index]));
  return new Set(before.flatMap((id, index) => {
    const next = before[index + 1];
    return next !== undefined && places.get(id) === places.get(next)! + 1 ? [id, next] : [];
  }));
}

function reordersSequence(previous: readonly string[], target: readonly string[]): boolean {
  const { before, after } = retainedSequenceOrder(previous, target);
  return before.some((id, index) => id !== after[index]);
}

/** Find the longest unchanged subsequence, preferring the earlier prior positions on ties. */
function unchangedSequenceMembers(previous: readonly string[], target: readonly string[]): ReadonlySet<string> {
  const { before, after } = retainedSequenceOrder(previous, target);
  if (before.every((id, index) => id === after[index])) return new Set(after);
  const positions = new Map(before.map((id, index) => [id, index]));
  const tails: number[] = [];
  const predecessors = new Map<number, number>();
  for (const id of after) {
    const position = positions.get(id)!;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (tails[middle]! < position) low = middle + 1;
      else high = middle;
    }
    predecessors.set(position, tails[low - 1] ?? -1);
    tails[low] = position;
  }
  const unchanged = new Set<string>();
  for (let position = tails.at(-1) ?? -1; position >= 0; position = predecessors.get(position)!) {
    unchanged.add(before[position]!);
  }
  return unchanged;
}
export type WorkflowRunEditedSequenceV1 = Readonly<{
  revision: number;
  members: readonly WorkflowRunSequenceMemberV1[];
  edits: readonly WorkflowRunSequenceEditV1[];
  firstMove?: number;
  baseIds: readonly string[];
}>;

function workflowBlockProducers(block: WorkflowBlock): WorkflowAuthoredProducerRef[] {
  const producers: WorkflowAuthoredProducerRef[] = [];
  rewriteWorkflowBlockReferences(block, {
    producer: producer => { producers.push(producer); return producer; },
    reference: reference => reference, inputName: name => name, child: child => child,
  });
  return producers;
}
function sequenceDependencyChanges(sequence: WorkflowRunSequenceRevisionV1) {
  return [
    ...(sequence.appendedInputs ?? []).map(({ blockId, inputs }) => ({ blockId,
      producers: inputs.flatMap(input => 'producer' in input ? [input.producer] : []) })),
    ...(sequence.inserted ?? []).map(block => ({ blockId: block.id, producers: workflowBlockProducers(block) })),
  ];
}

type SequenceRows = ReadonlyMap<number, Pick<WorkflowRunInvocationIndexV1, 'attempt' | 'lifecycle'>>;

export function readWorkflowRunLegacySequenceBoundaryV1(
  members: readonly WorkflowRunSequenceMemberV1[], retained: SequenceRows, nextSlot: number,
  previousSlot?: number,
): number {
  // A step that just returned establishes the boundary even when an edit has
  // inserted another member before the next checkpoint slot in the meantime.
  if (previousSlot !== undefined) return members.findIndex(member => member.slot === previousSlot);
  // Retry can reset the checkpoint slot to the start while reopening a later row.
  let passed = -1;
  let reachedNextSlot = false;
  for (const [position, { slot }] of members.entries()) {
    const row = retained.get(slot);
    if (row && !isTerminalWorkflowInvocationLifecycleV1(row.lifecycle)) return position - 1;
    if (slot === nextSlot) reachedNextSlot = true;
    if (!reachedNextSlot && row) passed = position;
  }
  return passed;
}

function readWorkflowRunSequenceOrderV1(edited: WorkflowRunEditedSequenceV1, revision: number): readonly string[] {
  for (let index = edited.edits.length - 1; index >= 0; index--) {
    const edit = edited.edits[index]!;
    if (edit.revision <= revision) return edit.sequence.members.map(member => member.blockId);
  }
  return edited.baseIds;
}

/** Start the cursor in the legacy order at the first unhandled slot. */
export function initializeWorkflowRunSequenceCursorV1(
  edited: WorkflowRunEditedSequenceV1, retained: SequenceRows, held: ReadonlySet<number>, nextSlot: number, previousSlot?: number,
): WorkflowRunSequenceCursorV1 {
  const beforeMove = edited.firstMove! - 1;
  const legacy = edited.members.filter(member => member.introducedAt <= beforeMove);
  const boundary = readWorkflowRunLegacySequenceBoundaryV1(legacy, retained, nextSlot, previousSlot);
  const settled = new Map([...retained].filter(([, row]) => isTerminalWorkflowInvocationLifecycleV1(row.lifecycle)));
  const { revision } = selectWorkflowRunSequenceRevisionV1({ ...edited, revision: beforeMove, members: legacy }, boundary, settled);
  const active = new Set(readWorkflowRunSequenceOrderV1(edited, revision));
  const participates = (member: WorkflowRunSequenceMemberV1) => {
    const row = settled.get(member.slot);
    return active.has(member.block.id) || held.has(member.slot) || row !== undefined && row.lifecycle !== 'skipped';
  };
  return {
    revision: encodeWorkflowRunDefinitionRevisionV1(revision),
    passed: legacy.slice(0, boundary + 1).filter(member => member.introducedAt <= revision && settled.has(member.slot) && participates(member))
      .map(member => member.block.id),
    ahead: legacy.slice(boundary + 1).filter(participates).map(member => member.block.id),
  };
}

/** Reconcile edits against this piece's persisted execution order. */
export function selectWorkflowRunSequenceCursorV1(
  edited: WorkflowRunEditedSequenceV1, { cursor, retained, held }: Readonly<{
    cursor: WorkflowRunSequenceCursorV1; retained: SequenceRows; held: ReadonlySet<number>;
  }>,
): Readonly<{ revision: number; passed: string[]; ahead: string[]; reopened: string[] }> {
  const { edits, members } = edited;
  const byId = new Map(members.map(member => [member.block.id, member]));
  let revision = Number(cursor.revision);
  const { passed } = cursor;
  let { ahead } = cursor;
  const reopened = passed.filter(id => {
    const row = retained.get(byId.get(id)!.slot);
    return row && row.attempt !== '0' && !isTerminalWorkflowInvocationLifecycleV1(row.lifecycle);
  });
  if (revision === edited.revision) return { revision, passed, ahead, reopened };
  let previous = readWorkflowRunSequenceOrderV1(edited, revision);
  const isHeld = (id: string) => {
    const { slot } = byId.get(id)!;
    const row = retained.get(slot);
    return held.has(slot) || row !== undefined && isTerminalWorkflowInvocationLifecycleV1(row.lifecycle);
  };
  for (const [editIndex, edit] of edits.entries()) {
    if (edit.revision <= revision) continue;
    const target = edit.sequence.members.map(member => member.blockId);
    const pinned = ahead.filter(isHeld);
    const pending = new Set(ahead.filter(id => !isHeld(id)));
    const firstPending = target.findIndex(id => pending.has(id));
    const previousIds = new Set(previous);
    const added = new Set(target.filter(id => !previousIds.has(id)));
    const unchanged = added.size > 0 ? unchangedSequenceMembers(previous, target) : undefined;
    // The boundary only governs new members. Pending members remain eligible wherever moved.
    const boundary = unchanged && (pinned.filter(id => unchanged.has(id)).at(-1) ?? passed.filter(id => unchanged.has(id)).at(-1));
    const passedPosition = boundary === undefined ? -1 : target.indexOf(boundary);
    const next = [...pinned, ...target.filter((id, position) => pending.has(id) || added.has(id)
      && (position > passedPosition || firstPending >= 0 && firstPending < position))];
    const available = new Set([...passed, ...next]);
    const upcoming = new Set(next);
    const lexicalScope = [{ blocks: target.map(id => byId.get(id)!.block) }];
    const unavailable = edits.slice(0, editIndex + 1).some(({ sequence }) =>
      sequenceDependencyChanges(sequence).some(({ blockId, producers }) =>
        upcoming.has(blockId) && !isHeld(blockId) && producers.some(producer =>
          selectWorkflowLexicalScope(lexicalScope, producer.scope).kind === 'current'
          && !available.has(producer.blockId))));
    if (unavailable) continue;
    ahead = next;
    revision = edit.revision;
    previous = target;
  }
  const lastStructural = edits.at(-1)?.revision;
  return { revision: lastStructural !== undefined && revision >= lastStructural ? edited.revision : revision, passed, ahead, reopened };
}

/** An edit is usable until it requires a producer inserted into this piece's passed prefix. */
export function selectWorkflowRunSequenceRevisionV1(
  { revision, members, edits }: WorkflowRunEditedSequenceV1,
  passed: number,
  retained: ReadonlyMap<number, unknown>,
): Readonly<{ revision: number; omitted: ReadonlySet<number> }> {
  const omissionsAt = (through: number) => new Set(edits.filter(edit => edit.revision <= through)
    .flatMap(({ sequence }) => sequence.omitted.map(member => member.slot)));
  let usable = revision;
  let omitted = omissionsAt(usable);
  if (passed < 0) return { revision: usable, omitted };
  const positionsById = new Map(members.map((member, position) => [member.block.id, position]));
  const lexicalScope = [{ blocks: members.map(member => member.block) }];
  for (let index = edits.length - 1; index >= 0; index--) {
    const { revision, sequence } = edits[index]!;
    if (revision > usable) continue;
    const unmet = sequenceDependencyChanges(sequence).some(({ blockId, producers }) => {
      const consumer = positionsById.get(blockId);
      if (consumer === undefined || consumer <= passed) return false;
      const { slot } = members[consumer]!;
      if (omitted.has(slot) || retained.has(slot)) return false;
      return producers.some(reference => {
        if (selectWorkflowLexicalScope(lexicalScope, reference.scope).kind !== 'current') return false;
        const producer = positionsById.get(reference.blockId);
        if (producer === undefined || producer > passed) return false;
        const member = members[producer]!;
        return member.introducedAt > 0 && !retained.has(member.slot);
      });
    });
    if (unmet) {
      usable = revision - 1;
      omitted = omissionsAt(usable);
    }
  }
  return { revision: usable, omitted };
}

/** Immutable revisions for a single Run. Settings and materialization can change independently. */
export function createWorkflowRunRevisionHistoryV1(
  readRevisions: (range: WorkflowRunRevisionRangeV1) => Promise<readonly WorkflowRunRevisionV1[] | undefined>,
) {
  const revisions = new Map<number, WorkflowRunRevisionV1>();
  const sequenceHistory = new Map<string, { revision: number; sequence: WorkflowRunSequenceRevisionV1 }[]>();
  const readSequenceEdits = (revision: number, key: string) =>
    sequenceHistory.get(key)?.filter(edit => edit.revision <= revision) ?? [];
  const omittedAt = new Map<number, ReadonlySet<string>>();
  const readOmissions = (revision: number): ReadonlySet<string> => {
    const known = omittedAt.get(revision);
    if (known) return known;
    const pending: WorkflowRunRevisionV1[] = [];
    let prior: ReadonlySet<string> | undefined;
    for (let number = revision; number > 0; number--) {
      prior = omittedAt.get(number);
      if (prior) break;
      const record = revisions.get(number);
      if (!record) throw new Error('workflow_storage_response_invalid');
      if (record.structure) pending.push(record);
    }
    const result = pending.length === 0 && prior ? prior : new Set([
      ...prior ?? [],
      ...pending.flatMap(record => record.structure!.flatMap(sequence => sequence.omitted.map(member => member.blockId))),
    ]);
    omittedAt.set(revision, result);
    return result;
  };
  const records = (revision: number) => {
    const history: WorkflowRunRevisionV1[] = [];
    for (let number = 1; number <= revision; number++) {
      const record = revisions.get(number);
      if (!record) throw new Error('workflow_storage_response_invalid');
      history.push(record);
    }
    return history;
  };
  const readSequenceCatalog = (revision: number, key: string, base: readonly WorkflowBlock[], offset = 0) => {
    const members: WorkflowRunSequenceMemberV1[] = base.map((block, index) => ({
      block, slot: index + offset, introducedAt: 0,
    }));
    for (const edit of readSequenceEdits(revision, key)) {
      const { sequence } = edit;
      if (!sequence.inserted) continue;
      const inserted = new Map(sequence.inserted.map(block => [block.id, block]));
      let after = -1;
      for (const member of sequence.members) {
        const block = inserted.get(member.blockId);
        if (block) {
          members.splice(after + 1, 0, { block, slot: member.slot, introducedAt: edit.revision });
          after++;
        } else {
          after = members.findIndex(entry => entry.block.id === member.blockId);
          if (after < 0) throw new Error('workflow_storage_response_invalid');
        }
      }
    }
    return members;
  };
  let loadedThrough = 0;
  let loading: Promise<boolean> | undefined;
  const remember = (revision: number, content: WorkflowRunRevisionV1) => {
    if (revisions.has(revision)) return;
    revisions.set(revision, content);
    for (const sequence of content.structure ?? []) {
      const history = sequenceHistory.get(sequence.key) ?? [];
      history.push({ revision, sequence });
      sequenceHistory.set(sequence.key, history);
    }
    while (revisions.has(loadedThrough + 1)) loadedThrough++;
  };
  const readChanges = (revision: number, sourceKey: string, blockId: string) => {
    let settings: WorkflowRunStepSettingsV1 | undefined;
    let leaf: WorkflowRunEditedLeafV1 | undefined;
    let insertedLeaf: WorkflowMaterializedLeafV1 | undefined;
    let agentEdited: boolean | undefined;
    const literalInputs = new Map<string, JsonValue>();
    let maxIterations: number | undefined;
    let maxElapsedMs: number | undefined;
    for (let number = revision; number > 0 && (!settings || !leaf || sourceKey === '$root' && !insertedLeaf); number--) {
      const record = revisions.get(number);
      if (!record) throw new Error('workflow_storage_response_invalid');
      if (sourceKey === '$root') {
        const change = record.settings.find(settings => settings.blockId === blockId);
        settings ??= change;
        const insertion = record.insertedLeaves?.find(leaf => leaf.blockId === blockId);
        insertedLeaf ??= insertion;
        // A move only changes the sequence order. The newest substantive edit decides,
        // but a step an Agent added stays the Agent's.
        if (change || record.structure?.some(sequence => sequence.appendedInputs?.some(input => input.blockId === blockId))) {
          agentEdited ??= record.agentEdited === true;
        }
        if (record.agentEdited && (insertion || record.structure?.some(sequence =>
          sequence.inserted?.some(block => block.id === blockId)))) agentEdited = true;
        if (change?.kind === 'loop') {
          maxIterations ??= change.maxIterations;
          maxElapsedMs ??= change.maxElapsedMs;
        }
        if (change?.kind === 'action') {
          for (const [field, value] of Object.entries(change.literalInputs ?? {})) {
            if (literalInputs.has(field)) continue;
            literalInputs.set(field, value);
            // The steps editor doesn't show every input, so a person's other edit doesn't vouch for this one.
            if (record.agentEdited) agentEdited = true;
          }
        }
      }
      const edit = record.materializedLeaves.find(leaf => leaf.sourceKey === sourceKey && leaf.blockId === blockId);
      leaf ??= edit;
      if (edit) agentEdited ??= record.agentEdited === true;
    }
    if (settings?.kind === 'action' && literalInputs.size > 0) {
      settings = { ...settings, literalInputs: Object.fromEntries(literalInputs) };
    }
    if (settings?.kind === 'loop') settings = { ...settings, maxIterations, maxElapsedMs };
    return { settings, leaf, insertedLeaf, ...(agentEdited === undefined ? {} : { agentEdited }) };
  };
  return {
    remember,
    async loadThrough(revision: number): Promise<boolean> {
      while (loadedThrough < revision) {
        const afterRevision = loadedThrough;
        loading ??= readRevisions({ afterRevision, throughRevision: revision }).then(contents => {
          if (contents?.length !== revision - afterRevision) return false;
          contents.forEach((content, offset) => remember(afterRevision + offset + 1, content));
          return true;
        }).finally(() => { loading = undefined; });
        if (!await loading && loadedThrough === afterRevision) return false;
      }
      return true;
    },
    readChanges,
    readOmissions,
    readSequenceCatalog,
    readEditedSequence(revision: number, key: string, base: readonly WorkflowBlock[], offset = 0): WorkflowRunEditedSequenceV1 | undefined {
      const edits = readSequenceEdits(revision, key);
      const baseIds = base.map(block => block.id);
      let previous = baseIds;
      let firstMove: number | undefined;
      for (const edit of edits) {
        const target = edit.sequence.members.map(member => member.blockId);
        if (reordersSequence(previous, target)) {
          firstMove = edit.revision;
          break;
        }
        previous = target;
      }
      if (firstMove !== undefined || edits.some(({ sequence }) => sequence.inserted?.length)) {
        return { revision, edits, members: readSequenceCatalog(revision, key, base, offset), baseIds, firstMove };
      }
    },
    readStructures(revision: number): readonly WorkflowRunSequenceRevisionV1[] {
      return records(revision).flatMap(record => record.structure ?? []);
    },
    hasChangedSettings(throughRevision: number): boolean {
      return records(throughRevision).some(record => record.settings.length > 0);
    },
    hasReorderedStructure(throughRevision: number, definition: WorkflowDefinitionV1): boolean {
      const previous = new Map<string, readonly string[]>();
      rewriteWorkflowBlocks(definition, block => block, (list, key) => {
        previous.set(key, list.map(block => block.id));
        return list;
      });
      return records(throughRevision).some(record => record.structure?.some(sequence => {
        const order = sequence.members.map(member => member.blockId);
        const moved = reordersSequence(previous.get(sequence.key) ?? [], order);
        previous.set(sequence.key, order);
        return moved;
      }));
    },
    projectHistory(throughRevision: number, definition: WorkflowDefinitionV1): z.infer<typeof WorkflowRunRevisionHistoryEntryV1Schema>[] {
      const sequences = new Map<string, readonly string[]>();
      rewriteWorkflowBlocks(definition, block => block, (list, key) => {
        sequences.set(key, list.map(block => block.id));
        return list;
      });
      const history = [];
      for (let revision = 1; revision <= throughRevision; revision++) {
        const record = revisions.get(revision);
        if (!record) throw new Error('workflow_storage_response_invalid');
        const omittedBlockIds = record.structure?.flatMap(sequence => sequence.omitted.map(member => member.blockId)) ?? [];
        const movedBlockIds: string[] = [];
        const settingsChanged = new Set(record.settings.map(settings => settings.blockId));
        const changed = record.structure?.flatMap(sequence => {
          const order = sequence.members.map(member => member.blockId);
          const before = sequences.get(sequence.key) ?? [];
          const unchanged = unchangedSequenceMembers(before, order);
          const retained = new Set(before);
          const swapped = swappedNeighbours(before, order);
          const moved = order.filter(id => swapped.has(id) || retained.has(id) && !unchanged.has(id));
          sequences.set(sequence.key, order);
          // Of two that changed places, the one that also has other settings says that.
          movedBlockIds.push(...moved.filter(id => !swapped.has(id) || !settingsChanged.has(id)));
          return [...sequence.omitted.map(member => member.blockId), ...sequence.inserted?.map(block => block.id) ?? [], ...moved];
        });
        history.push({ revision, blockIds: [...new Set([...settingsChanged, ...changed ?? []])],
          ...(omittedBlockIds.length === 0 ? {} : { omittedBlockIds }),
          ...(movedBlockIds.length === 0 ? {} : { movedBlockIds }),
          ...(record.attribution === undefined ? {} : { attribution: record.attribution }) });
      }
      return history;
    },
    *readInsertedLeaves(throughRevision: number): Iterable<WorkflowMaterializedLeafV1> {
      for (let revision = 1; revision <= throughRevision; revision++) {
        const record = revisions.get(revision);
        if (!record) throw new Error('workflow_storage_response_invalid');
        yield* record.insertedLeaves ?? [];
      }
    },
    *readMaterializedChoices(): Iterable<WorkflowRunEditedLeafV1> {
      for (const record of revisions.values()) yield* record.materializedLeaves;
    },
    projectDefinition(revision: number, definition: WorkflowDefinitionV1): WorkflowDefinitionV1 {
      if (revision === 0) return definition;
      const structured = records(revision).reduce((current, record) =>
        record.structure ? projectWorkflowRunStructureV1(current, record.structure) : current, definition);
      return rewriteWorkflowBlocks(structured, block => {
        const { settings } = readChanges(revision, '$root', block.id);
        return settings ? projectWorkflowRunStepSettingsV1(block, settings) : block;
      });
    },
  };
}

export function readWorkflowRunUneditedSelectionV1(
  selection: WorkflowMaterializedLeafV1['selection'],
): Omit<WorkflowMaterializedLeafV1['selection'], keyof WorkflowRunEditedLeafV1['selection']> {
  const remaining = { ...selection };
  for (const field of Object.keys(WorkflowRunEditedLaunchV1Schema.shape) as (keyof WorkflowRunEditedLeafV1['selection'])[]) {
    delete remaining[field];
  }
  return remaining;
}

export function projectWorkflowRunEditedLeafV1(
  leaf: WorkflowMaterializedLeafV1,
  edit: WorkflowRunEditedLeafV1,
): WorkflowMaterializedLeafV1 {
  return leaf.kind === 'step' && leaf.sourceKey === edit.sourceKey && leaf.blockId === edit.blockId
    ? { ...leaf, selection: { ...readWorkflowRunUneditedSelectionV1(leaf.selection), ...edit.selection },
      role: edit.role, admittedPresetSecretBindingsV1: edit.admittedPresetSecretBindingsV1 }
    : leaf;
}

export function workflowRunUpdateRequestDigestV1(request: Readonly<{
  expectedRevision: number; definition: WorkflowDefinitionV1;
}>): string {
  return computeCanonicalDomainSeparatedDigest('happier.workflow-run-update.v1',
    [String(request.expectedRevision), createCanonicalJsonSigningInput(request.definition)]);
}

const sameOptions = { omitUndefinedObjectMembers: true } as const;

type WorkflowRunStepSignIn = Pick<WorkflowRunEditedLeafV1, 'selection' | 'admittedPresetSecretBindingsV1'>;

export function workflowRunStepSignInMatchesV1(current: WorkflowRunStepSignIn, choice: WorkflowRunStepSignIn): boolean {
  const signIn = ({ selection, admittedPresetSecretBindingsV1 }: WorkflowRunStepSignIn) => {
    const model = readAuthoredSessionModelSelection(selection);
    return {
      providerConnectionId: model ? readSessionModelRefProviderConnectionId(model.ref) : null,
      connectedServices: selection.connectedServices,
      teamCredentialBindings: selection.teamCredentialBindings,
      secretReferenceOverlay: selection.secretReferenceOverlay,
      profileId: selection.profileId,
      admittedPresetSecretBindingsV1,
    };
  };
  return sameStrictJsonValue(signIn(current), signIn(choice), sameOptions);
}

export function readWorkflowRunActionLiteralInputsV1(block: WorkflowActionLeafV1): Readonly<Record<string, JsonValue>> {
  return Object.fromEntries(Object.entries(block.input).flatMap(([field, binding]) =>
    binding.kind === 'literal' ? [[field, binding.value]] : []));
}

export function readWorkflowRunStepSettingsV1(
  block: WorkflowBlock,
  prior?: WorkflowBlock,
): WorkflowRunStepSettingsV1 | undefined {
  if (block.kind === 'loop' && block.repetition.kind === 'until') {
    const before = prior?.kind === 'loop' && prior.repetition.kind === 'until' ? prior.repetition : undefined;
    const { maxIterations, maxElapsedMs } = block.repetition;
    return {
      blockId: block.id,
      kind: 'loop',
      maxIterations: typeof maxIterations === 'number' && before && before.maxIterations !== maxIterations ? maxIterations : undefined,
      maxElapsedMs: typeof maxElapsedMs === 'number' && before?.maxElapsedMs !== undefined
        && before.maxElapsedMs !== maxElapsedMs ? maxElapsedMs : undefined,
    };
  }
  if (block.kind !== 'step' && block.kind !== 'action') return undefined;
  const settings = { blockId: block.id, timeoutMs: block.timeoutMs, maxAttempts: block.retry?.maxAttempts };
  if (block.kind === 'action') {
    const changed = prior?.kind === 'action'
      ? Object.entries(readWorkflowRunActionLiteralInputsV1(block)).filter(([field, value]) => {
        const previous = prior.input[field];
        return previous?.kind === 'literal' && !sameStrictJsonValue(previous.value, value);
      })
      : [];
    return { ...settings, kind: 'action', ...(changed.length > 0 ? { literalInputs: Object.fromEntries(changed) } : {}) };
  }
  const { agentTarget, modelSelection, roleId } = block.execution ?? {};
  return { ...settings, kind: 'step', instructions: block.document.text, engine: { agentTarget, modelSelection, roleId } };
}

export function projectWorkflowRunStepLimitsV1(
  block: WorkflowStep | WorkflowActionLeafV1, settings: WorkflowRunStepSettingsV1,
): Pick<WorkflowStep, 'timeoutMs' | 'retry'> {
  // Consent is part of the accepted operation. Editing the retry limit may reuse it but may never add it.
  if (settings.kind === 'loop') return { timeoutMs: block.timeoutMs, retry: block.retry };
  const allowSideEffects = block.retry?.allowSideEffects;
  const retry = settings.maxAttempts === undefined
    ? allowSideEffects ? { maxAttempts: 1, allowSideEffects } : undefined
    : { maxAttempts: settings.maxAttempts, ...(allowSideEffects ? { allowSideEffects } : {}) };
  return { timeoutMs: settings.timeoutMs, retry };
}

export function projectWorkflowRunStepSettingsV1(
  block: Extract<WorkflowBlock, { kind: 'loop' }>, settings: WorkflowRunStepSettingsV1,
): Extract<WorkflowBlock, { kind: 'loop' }>;
export function projectWorkflowRunStepSettingsV1(
  block: WorkflowStep | WorkflowActionLeafV1, settings: WorkflowRunStepSettingsV1,
): WorkflowStep | WorkflowActionLeafV1;
export function projectWorkflowRunStepSettingsV1(block: WorkflowBlock, settings: WorkflowRunStepSettingsV1): WorkflowBlock;
export function projectWorkflowRunStepSettingsV1(block: WorkflowBlock, settings: WorkflowRunStepSettingsV1): WorkflowBlock {
  if (block.id !== settings.blockId) return block;
  if (settings.kind === 'loop') {
    if (block.kind !== 'loop' || block.repetition.kind !== 'until') return block;
    const repetition = block.repetition;
    return { ...block, repetition: { ...repetition,
      maxIterations: settings.maxIterations ?? repetition.maxIterations,
      ...(repetition.maxElapsedMs !== undefined ? { maxElapsedMs: settings.maxElapsedMs ?? repetition.maxElapsedMs } : {}),
    } };
  }
  if (block.kind !== 'step' && block.kind !== 'action') return block;
  const limits = projectWorkflowRunStepLimitsV1(block, settings);
  if (block.kind === 'action' && settings.kind === 'action') {
    const { literalInputs } = settings;
    const input = literalInputs === undefined ? block.input : Object.fromEntries(
      Object.entries(block.input).map(([field, binding]) => {
        const value = Object.hasOwn(literalInputs, field) ? literalInputs[field] : undefined;
        return [field, binding.kind === 'literal' && value !== undefined ? { kind: 'literal' as const, value } : binding];
      }));
    return { ...block, ...limits, input } satisfies WorkflowActionLeafV1;
  }
  if (block.kind !== 'step' || settings.kind !== 'step') return block;
  const execution = { ...block.execution, agentTarget: settings.engine.agentTarget,
    modelSelection: settings.engine.modelSelection, roleId: settings.engine.roleId };
  return {
    ...block, ...limits, document: { ...block.document, text: settings.instructions },
    execution: Object.values(execution).some(value => value !== undefined) ? execution : undefined,
  } satisfies WorkflowStep;
}

export function projectWorkflowRunDefinitionRevisionV1(
  definition: WorkflowDefinitionV1,
  steps: readonly WorkflowRunStepSettingsV1[],
): WorkflowDefinitionV1 {
  if (steps.length === 0) return definition;
  const byId = new Map(steps.map(settings => [settings.blockId, settings]));
  return rewriteWorkflowBlocks(definition, block => {
    const settings = byId.get(block.id);
    return settings ? projectWorkflowRunStepSettingsV1(block, settings) : block;
  });
}

/**
 * Whether an edit only adds blocks and changes settings: every block is still there in the same order, a place where the
 * Run stops or waits for the person is exactly as it was, and no repetition has lower limits.
 */
export function keepsWorkflowRunStepsV1(current: WorkflowDefinitionV1, edited: WorkflowDefinitionV1): boolean {
  const before = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(current));
  const ids = new Set(before.map(block => block.id));
  const after = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(edited)).filter(block => ids.has(block.id));
  return before.length === after.length && before.every((block, index) => {
    const kept = after[index]!;
    if (kept.id !== block.id) return false;
    if (block.kind === 'loop' && block.repetition.kind === 'until') {
      const settings = readWorkflowRunStepSettingsV1(kept, block);
      const isLower = (limit: unknown, prior: unknown) => typeof limit === 'number' && !(typeof prior === 'number' && limit > prior);
      return settings?.kind === 'loop' && !isLower(settings.maxIterations, block.repetition.maxIterations)
        && !isLower(settings.maxElapsedMs, block.repetition.maxElapsedMs);
    }
    const stops = block.kind === 'wait' || block.kind === 'finish' || 'pauseForReview' in block && block.pauseForReview === true;
    return !stops || sameStrictJsonValue(block, kept, sameOptions);
  });
}

export function compareWorkflowRunDefinitionRevisionV1(
  accepted: WorkflowDefinitionV1,
  edited: WorkflowDefinitionV1,
  history: readonly WorkflowRunSequenceRevisionV1[] = [],
  base: WorkflowDefinitionV1 = accepted,
): Readonly<{ kind: 'unsupported_change' }> | Readonly<{
  kind: 'settings'; steps: readonly WorkflowRunStepSettingsV1[]; structure?: WorkflowRunSequenceRevisionV1[];
}> {
  const priorById = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(accepted)).map(block => [block.id, block]));
  const editedBlocks = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(edited));
  const historicalIds = new Set(history.flatMap(sequence => [
    ...sequence.members.map(member => member.blockId), ...sequence.omitted.map(member => member.blockId),
  ]));
  const inserted = new Set(editedBlocks.filter(block => !priorById.has(block.id)).map(block => block.id));
  const editedLists = new Map<string, readonly WorkflowBlock[]>();
  rewriteWorkflowBlocks(edited, block => block, (list, key) => {
    editedLists.set(key, list);
    return list;
  });
  const slots = new Map<string, Map<string, number>>();
  const nextSlot = new Map<string, number>();
  const hostKey = (key: string) => {
    const [owner, field] = JSON.parse(key) as [string, string];
    return owner === '$root' || field === 'body' || field === 'always' || field === 'evaluator' ? owner : key;
  };
  const remember = (key: string, blockId: string, slot: number) => {
    const list = slots.get(key) ?? new Map<string, number>();
    list.set(blockId, slot);
    slots.set(key, list);
    const host = hostKey(key);
    nextSlot.set(host, Math.max(nextSlot.get(host) ?? 0, slot + 1));
  };
  rewriteWorkflowBlocks(base, block => block, (list, key, offset) => {
    list.forEach((block, index) => remember(key, block.id, index + offset));
    return list;
  });
  for (const sequence of history) {
    for (const member of [...sequence.members, ...sequence.omitted]) remember(sequence.key, member.blockId, member.slot);
  }
  const structure: WorkflowRunSequenceRevisionV1[] = [];
  let unsupported = false;
  rewriteWorkflowBlocks(accepted, block => block, (list, key) => {
    const target = editedLists.get(key) ?? [];
    const retained = new Set(target.map(block => block.id));
    const omitted = list.filter(block => !retained.has(block.id));
    const added = target.filter(block => inserted.has(block.id));
    const [ownerId, field] = JSON.parse(key) as [string, string];
    const owner = priorById.get(ownerId);
    // These are the lists that can use stable slots for every reachable reader.
    // In particular, a parallel branch still has its start-time membership.
    const supportsInsertion = ownerId === '$root'
      ? field === 'body' && !base.onRunFailure?.length && !base.alwaysAtEnd?.length && !base.observationFingerprint
      : owner?.kind === 'loop'
        ? field === 'body' && owner.repetition.kind !== 'evaluate'
        : owner?.kind === 'if' && (field === 'then' || field === 'otherwise' && list.length > 0);
    const previousIds = list.map(block => block.id);
    const previous = new Set(previousIds);
    const orderChanged = reordersSequence(previousIds, target.map(block => block.id));
    if (((added.length > 0 || orderChanged) && !supportsInsertion)
      || target.some(block => !inserted.has(block.id) && !previous.has(block.id))
      || added.some(block => (block.kind !== 'wait' && block.kind !== 'step' && block.kind !== 'action' && block.kind !== 'code') || block.onFailure?.steps?.length || historicalIds.has(block.id))
      || omitted.some(block => block.kind === 'group' || block.kind === 'parallel' || block.kind === 'loop' || block.kind === 'if')) {
      unsupported = true;
      return list;
    }
    const appendedInputs = target.flatMap(block => {
      const prior = priorById.get(block.id);
      if (!prior || (block.kind !== 'step' && block.kind !== 'wait') || prior.kind !== block.kind) return [];
      const before = prior.input ?? [];
      const after = block.input ?? [];
      const addedInputs = after.slice(before.length);
      return addedInputs.length && sameStrictJsonValue(before, after.slice(0, before.length), sameOptions)
        && addedInputs.every(input => input.kind === 'result' && input.producer.scope.kind === 'current'
          && added.some(producer => producer.id === input.producer.blockId))
        ? [{ blockId: block.id, inputs: addedInputs }] : [];
    });
    if (omitted.length || added.length || appendedInputs.length || orderChanged) {
      const host = hostKey(key);
      const members = target.map(block => {
        let slot = slots.get(key)?.get(block.id);
        if (slot === undefined) {
          slot = nextSlot.get(host) ?? 0;
          remember(key, block.id, slot);
        }
        return { blockId: block.id, slot };
      });
      structure.push({ key, members, omitted: omitted.map(block => ({ blockId: block.id, slot: slots.get(key)!.get(block.id)! })),
        ...(added.length ? { inserted: added } : {}), ...(appendedInputs.length ? { appendedInputs } : {}) });
    }
    return list;
  });
  if (unsupported) return { kind: 'unsupported_change' };
  const steps: WorkflowRunStepSettingsV1[] = [];
  for (const block of editedBlocks) {
    const prior = priorById.get(block.id);
    if (!prior) continue;
    if (prior.kind !== block.kind) return { kind: 'unsupported_change' };
    const settings = readWorkflowRunStepSettingsV1(block, prior);
    if (settings && !sameStrictJsonValue(settings, readWorkflowRunStepSettingsV1(prior), sameOptions)) steps.push(settings);
  }
  const projected = projectWorkflowRunDefinitionRevisionV1(projectWorkflowRunStructureV1(accepted, structure), steps);
  return sameStrictJsonValue(projected, edited, sameOptions)
    ? { kind: 'settings', steps, ...(structure.length === 0 ? {} : { structure }) }
    : { kind: 'unsupported_change' };
}

function comparableModel(launch: Parameters<typeof readAuthoredSessionModelSelection>[0]) {
  const model = readAuthoredSessionModelSelection(launch);
  return model ? projectSessionModelRefToExecutionModelSelection(model.ref) : null;
}

type StepExecution = WorkflowStep['execution'];
type StepSettings = Extract<WorkflowRunStepSettingsV1, { kind: 'step' }>;
type Engine = Omit<WorkflowRunEditedLeafV1, 'sourceKey' | 'blockId'>;

function readRequest(defaults: WorkflowDefinitionV1['defaults'], execution: StepExecution,
  fallback?: WorkflowMaterializedLeafV1['selection']['agentTarget']) {
  const engine = readWorkflowEngineChoiceV1(defaults, execution);
  if (engine && !('roleId' in engine)) return undefined;
  const { selection } = resolveWorkflowStepSelectionV1({ purpose: 'authoring', defaults, step: execution });
  return { roleId: engine?.roleId, agent: selection.agentTarget ?? fallback, model: comparableModel(selection) };
}

function matchesRequest(choice: Engine, { roleId, agent, model }: NonNullable<ReturnType<typeof readRequest>>) {
  return choice.role?.roleId === roleId && (roleId !== undefined || (
    (agent === undefined || (agent !== null && choice.selection.agentTarget != null
      && backendTargetKeysMatch(choice.selection.agentTarget, agent)))
    && sameStrictJsonValue(model, comparableModel(choice.selection))
  ));
}

export function createWorkflowRunHeldEngineChoicesV1(
  launchLeaves: readonly WorkflowMaterializedLeafV1[],
  editedLeaves: Iterable<WorkflowRunEditedLeafV1>,
  defaults: WorkflowDefinitionV1['defaults'],
) {
  const birthBySource = new Map<string, Map<string, WorkflowMaterializedLeafV1>>();
  const placements: {
    target: WorkflowMaterializedLeafV1['executionTarget'];
    immutableSelection: ReturnType<typeof readWorkflowRunUneditedSelectionV1>;
    choices: Engine[];
  }[] = [];
  const findPlacement = (leaf: WorkflowMaterializedLeafV1) => {
    const immutableSelection = readWorkflowRunUneditedSelectionV1(leaf.selection);
    return placements.find(placement => sameStrictJsonValue(placement.target, leaf.executionTarget)
      && sameStrictJsonValue(placement.immutableSelection, immutableSelection, sameOptions));
  };
  const remember = (leaf: WorkflowMaterializedLeafV1, { sourceKey: _source, blockId: _block, ...engine }: WorkflowRunEditedLeafV1) => {
    let placement = findPlacement(leaf);
    if (!placement) {
      placement = { target: leaf.executionTarget, immutableSelection: readWorkflowRunUneditedSelectionV1(leaf.selection), choices: [] };
      placements.push(placement);
    }
    if (!placement.choices.some(held => sameStrictJsonValue(held, engine, sameOptions))) placement.choices.push(engine);
  };
  for (const birth of launchLeaves) {
    const source = birthBySource.get(birth.sourceKey) ?? new Map<string, WorkflowMaterializedLeafV1>();
    source.set(birth.blockId, birth);
    birthBySource.set(birth.sourceKey, source);
    for (const donor of listWorkflowAcceptedLeafSelectionsV1(birth)) {
      if (donor.kind === 'step' && !donor.initialTriggers?.length && !donor.role?.automations?.length) {
        remember(donor, readWorkflowRunEditedLeafV1(donor));
      }
    }
  }
  for (const donor of editedLeaves) {
    const birth = birthBySource.get(donor.sourceKey)?.get(donor.blockId);
    if (birth) remember(birth, donor);
  }

  const forEdit = (original: WorkflowMaterializedLeafV1 & { kind: 'step' }, previous: WorkflowRunEditedLeafV1 | undefined) => {
    const candidates = findPlacement(original)?.choices.filter(choice =>
      workflowRunStepSignInMatchesV1(previous ?? original, choice)) ?? [];
    const select = (execution: StepExecution, offered?: WorkflowRunEditedLeafV1) => {
      const request = readRequest(defaults, execution, previous?.selection.agentTarget ?? original.selection.agentTarget);
      if (!request) return undefined;
      let held: Engine | undefined;
      for (const choice of candidates) {
        if (!matchesRequest(choice, request)) continue;
        if (offered && !sameStrictJsonValue(offered, { ...choice, sourceKey: '$root', blockId: original.blockId }, sameOptions)) continue;
        if (held) return undefined;
        held = choice;
      }
      return held;
    };

    const resolve = (execution: StepExecution, offered?: WorkflowRunEditedLeafV1): WorkflowRunEditedLeafV1 | undefined => {
      const held = select(execution, offered);
      return held && { ...held, sourceKey: '$root', blockId: original.blockId };
    };

    return {
      resolve,
      project(block: WorkflowStep, current: StepSettings) {
        const { sourceKey: _source, blockId: _block, ...currentChoice } = previous ?? readWorkflowRunEditedLeafV1(original);
        const operands: WorkflowRunEditedEngineV1[] = [];
        for (const choice of candidates) {
          if (sameStrictJsonValue(choice, currentChoice, sameOptions)) continue;
          const operand: WorkflowRunEditedEngineV1 = choice.role ? { roleId: choice.role.roleId } : {
            agentTarget: choice.selection.agentTarget ?? undefined,
            modelSelection: readAuthoredSessionModelSelection(choice.selection) ?? null,
          };
          const edited = projectWorkflowRunStepSettingsV1(block, { ...current, engine: operand });
          if (edited.kind !== 'step' || select(edited.execution) !== choice) continue;
          operands.push(operand);
        }
        return operands;
      },
    };
  };

  // An insertion has no original leaf to hold its placement and sign-ins. Its
  // authored launch must select a full admitted leaf before any lookup can run.
  const authoredLaunch = (block: WorkflowStep) => {
    const { execution } = block;
    const engine = readWorkflowEngineChoiceV1(defaults, execution);
    const { selection: { agentTarget, ...selection } } = resolveWorkflowStepSelectionV1({
      purpose: 'authoring', defaults, step: execution,
    });
    return { agentTarget, selection, engine, target: execution?.executionTarget ?? defaults.executionTarget,
      workspace: execution?.workspace ?? { kind: 'inherit' },
      participant: execution?.participant ?? defaults.participant, settings: execution?.settings };
  };
  return Object.assign(forEdit, {
    resolveInsertion(block: WorkflowStep, previous: WorkflowDefinitionV1): WorkflowMaterializedLeafV1 | undefined {
      if (workflowRetryNeedsConsentV1(block.retry, false)) return undefined;
      const { agentTarget, ...request } = authoredLaunch(block);
      // Invocation-specific bindings and freshly created checkouts cannot reuse another step's launch.
      if ((request.engine && !('roleId' in request.engine)) || request.participant
        || request.selection.conversation?.kind === 'from_step' || request.selection.workspace?.kind === 'from_step'
        || request.workspace.kind === 'new_worktree') return undefined;
      let held: WorkflowMaterializedLeafV1 | undefined;
      for (const donor of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(previous))) {
        if (donor.kind !== 'step') continue;
        const leaf = birthBySource.get('$root')?.get(donor.id);
        if (!canReplaceWorkflowRunLeafEngineV1(leaf) || leaf.unavailableEngine) continue;
        const { agentTarget: donorTarget, ...authored } = authoredLaunch(donor);
        if ((agentTarget == null || donorTarget == null
          ? agentTarget !== donorTarget : !backendTargetKeysMatch(agentTarget, donorTarget))
          || !sameStrictJsonValue(request, authored, sameOptions)) continue;
        const selected = { ...leaf, blockId: block.id };
        if (held && !sameStrictJsonValue(held, selected, sameOptions)) return undefined;
        held = selected;
      }
      return held;
    },
  });
}
