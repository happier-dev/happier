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
import { rewriteWorkflowBlocks } from './workflowDefinitionEditV1.js';
import type { WorkflowRunRevisionRangeV1 } from './workflowRunStorageV1.js';
import { listWorkflowAcceptedLeafSelectionsV1, readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from './workflowStepSelectionV1.js';
import { WorkflowBlockIdSchema } from './workflowReferenceV1.js';
import { WorkflowRunRevisionAttributionV1Schema, WorkflowRunRevisionHistoryEntryV1Schema, WorkflowRunStepSettingsV1Schema, type WorkflowRunEditedEngineV1, type WorkflowRunStepSettingsV1 } from './workflowRunStepSettingsV1.js';
export { WorkflowRunStepSettingsV1Schema, type WorkflowRunStepSettingsV1 } from './workflowRunStepSettingsV1.js';
import {
  type WorkflowActionLeafV1,
  type WorkflowBlock,
  type WorkflowDefinitionV1,
  type WorkflowStep,
  WorkflowAcceptedStepExecutionSelectionV1Schema,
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
}));
type WorkflowRunSequenceRevisionV1 = z.infer<typeof WorkflowRunSequenceRevisionV1Schema>;

export const WorkflowRunRevisionV1Schema = lazyZodSchema(() => z.strictObject({
  requestDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/)),
  settings: z.array(WorkflowRunStepSettingsV1Schema),
  attribution: z.optional(WorkflowRunRevisionAttributionV1Schema),
  materializedLeaves: z.array(WorkflowRunEditedLeafV1Schema),
  structure: z.optional(z.array(WorkflowRunSequenceRevisionV1Schema)),
}));
export type WorkflowRunRevisionV1 = z.infer<typeof WorkflowRunRevisionV1Schema>;

export function projectWorkflowRunOmissionsV1(
  definition: WorkflowDefinitionV1, omitted: ReadonlySet<string>,
): WorkflowDefinitionV1 {
  return omitted.size === 0 ? definition : rewriteWorkflowBlocks(definition, block => block,
    list => list.some(block => omitted.has(block.id)) ? list.filter(block => !omitted.has(block.id)) : list);
}

/** Immutable revisions for a single Run. Settings and materialization can change independently. */
export function createWorkflowRunRevisionHistoryV1(
  readRevisions: (range: WorkflowRunRevisionRangeV1) => Promise<readonly WorkflowRunRevisionV1[] | undefined>,
) {
  const revisions = new Map<number, WorkflowRunRevisionV1>();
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
  let loadedThrough = 0;
  let loading: Promise<boolean> | undefined;
  const remember = (revision: number, content: WorkflowRunRevisionV1) => {
    revisions.set(revision, content);
    while (revisions.has(loadedThrough + 1)) loadedThrough++;
  };
  const readChanges = (revision: number, sourceKey: string, blockId: string) => {
    let settings: WorkflowRunStepSettingsV1 | undefined;
    let leaf: WorkflowRunEditedLeafV1 | undefined;
    const literalInputs = new Map<string, JsonValue>();
    let maxIterations: number | undefined;
    let maxElapsedMs: number | undefined;
    for (let number = revision; number > 0 && (!settings || !leaf); number--) {
      const record = revisions.get(number);
      if (!record) throw new Error('workflow_storage_response_invalid');
      if (sourceKey === '$root') {
        const change = record.settings.find(settings => settings.blockId === blockId);
        settings ??= change;
        if (change?.kind === 'loop') {
          maxIterations ??= change.maxIterations;
          maxElapsedMs ??= change.maxElapsedMs;
        }
        if (change?.kind === 'action') {
          for (const [field, value] of Object.entries(change.literalInputs ?? {})) {
            if (!literalInputs.has(field)) literalInputs.set(field, value);
          }
        }
      }
      leaf ??= record.materializedLeaves.find(leaf => leaf.sourceKey === sourceKey && leaf.blockId === blockId);
    }
    if (settings?.kind === 'action' && literalInputs.size > 0) {
      settings = { ...settings, literalInputs: Object.fromEntries(literalInputs) };
    }
    if (settings?.kind === 'loop') settings = { ...settings, maxIterations, maxElapsedMs };
    return { settings, leaf };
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
    readSequence(revision: number, key: string): WorkflowRunSequenceRevisionV1 | undefined {
      for (let number = revision; number > 0; number--) {
        const sequence = revisions.get(number)?.structure?.find(sequence => sequence.key === key);
        if (sequence) return sequence;
      }
    },
    projectHistory(throughRevision: number): z.infer<typeof WorkflowRunRevisionHistoryEntryV1Schema>[] {
      const history = [];
      for (let revision = 1; revision <= throughRevision; revision++) {
        const record = revisions.get(revision);
        if (!record) throw new Error('workflow_storage_response_invalid');
        const omittedBlockIds = record.structure?.flatMap(sequence => sequence.omitted.map(member => member.blockId)) ?? [];
        history.push({ revision, blockIds: [...record.settings.map(settings => settings.blockId), ...omittedBlockIds],
          ...(omittedBlockIds.length === 0 ? {} : { omittedBlockIds }),
          ...(record.attribution === undefined ? {} : { attribution: record.attribution }) });
      }
      return history;
    },
    *readMaterializedChoices(): Iterable<WorkflowRunEditedLeafV1> {
      for (const record of revisions.values()) yield* record.materializedLeaves;
    },
    projectDefinition(revision: number, definition: WorkflowDefinitionV1): WorkflowDefinitionV1 {
      if (revision === 0) return definition;
      return rewriteWorkflowBlocks(projectWorkflowRunOmissionsV1(definition, readOmissions(revision)), block => {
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

export function compareWorkflowRunDefinitionRevisionV1(
  accepted: WorkflowDefinitionV1,
  edited: WorkflowDefinitionV1,
  readSlots?: (key: string) => WorkflowRunSequenceRevisionV1['members'] | undefined,
  original: WorkflowDefinitionV1 = accepted,
): Readonly<{ kind: 'unsupported_change' }> | Readonly<{
  kind: 'settings'; steps: readonly WorkflowRunStepSettingsV1[]; structure?: WorkflowRunSequenceRevisionV1[];
}> {
  const priorById = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(accepted)).map(block => [block.id, block]));
  const editedBlocks = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(edited));
  const editedIds = new Set(editedBlocks.map(block => block.id));
  const structure: WorkflowRunSequenceRevisionV1[] = [];
  let originalSlots: Map<string, number> | undefined;
  const readOriginalSlots = () => {
    if (originalSlots) return originalSlots;
    const slots = new Map<string, number>();
    rewriteWorkflowBlocks(original, block => block, (list, _key, offset) => {
      list.forEach((block, index) => slots.set(block.id, index + offset));
      return list;
    });
    return originalSlots = slots;
  };
  const retained = rewriteWorkflowBlocks(accepted, block => block, (list, key, offset) => {
    const omittedIds = new Set(list.filter(block => block.kind !== 'group' && block.kind !== 'parallel'
      && block.kind !== 'loop' && block.kind !== 'if' && !editedIds.has(block.id)).map(block => block.id));
    if (omittedIds.size === 0) return list;
    const savedSlots = readSlots?.(key);
    const members = list.map((block, index) => ({
      blockId: block.id, slot: savedSlots?.find(member => member.blockId === block.id)?.slot
        ?? readOriginalSlots().get(block.id) ?? index + offset,
    }));
    structure.push({ key, members: members.filter(member => !omittedIds.has(member.blockId)),
      omitted: members.filter(member => omittedIds.has(member.blockId)) });
    return list.filter(block => !omittedIds.has(block.id));
  });
  const steps: WorkflowRunStepSettingsV1[] = [];
  for (const block of editedBlocks) {
    const prior = priorById.get(block.id);
    if (!prior || prior.kind !== block.kind) return { kind: 'unsupported_change' };
    const settings = readWorkflowRunStepSettingsV1(block, prior);
    if (settings && !sameStrictJsonValue(settings, readWorkflowRunStepSettingsV1(prior), sameOptions)) steps.push(settings);
  }
  const projected = projectWorkflowRunDefinitionRevisionV1(retained, steps);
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

  return (original: WorkflowMaterializedLeafV1 & { kind: 'step' }, previous: WorkflowRunEditedLeafV1 | undefined) => {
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
}
