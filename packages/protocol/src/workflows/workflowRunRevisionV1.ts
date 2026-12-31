import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ResolvedRoleV1Schema } from '../prompts/roles/rolesV1.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowMaterializedLeafV1Schema, type WorkflowAcceptedSnapshotV1, type WorkflowMaterializedLeafV1 } from './workflowDefinitionV1.js';
import { rewriteWorkflowBlocks } from './workflowDefinitionEditV1.js';
import type { WorkflowRunRevisionRangeV1 } from './workflowRunStorageV1.js';
import { WorkflowBlockIdSchema } from './workflowReferenceV1.js';
import { WorkflowRunStepSettingsV1Schema, type WorkflowRunStepSettingsV1 } from './workflowRunStepSettingsV1.js';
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

export const WorkflowRunRevisionV1Schema = lazyZodSchema(() => z.strictObject({
  requestDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/)),
  settings: z.array(WorkflowRunStepSettingsV1Schema),
  materializedLeaves: z.array(WorkflowRunEditedLeafV1Schema),
}));
export type WorkflowRunRevisionV1 = z.infer<typeof WorkflowRunRevisionV1Schema>;

/** Immutable revisions for a single Run. Settings and materialization can change independently. */
export function createWorkflowRunRevisionHistoryV1(
  readRevisions: (range: WorkflowRunRevisionRangeV1) => Promise<readonly WorkflowRunRevisionV1[] | undefined>,
) {
  const revisions = new Map<number, WorkflowRunRevisionV1>();
  let loadedThrough = 0;
  let loading: Promise<boolean> | undefined;
  const remember = (revision: number, content: WorkflowRunRevisionV1) => {
    revisions.set(revision, content);
    while (revisions.has(loadedThrough + 1)) loadedThrough++;
  };
  const readChanges = (revision: number, sourceKey: string, blockId: string) => {
    let settings: WorkflowRunStepSettingsV1 | undefined;
    let leaf: WorkflowRunEditedLeafV1 | undefined;
    for (let number = revision; number > 0 && (!settings || !leaf); number--) {
      const record = revisions.get(number);
      if (!record) throw new Error('workflow_storage_response_invalid');
      if (sourceKey === '$root') settings ??= record.settings.find(settings => settings.blockId === blockId);
      leaf ??= record.materializedLeaves.find(leaf => leaf.sourceKey === sourceKey && leaf.blockId === blockId);
    }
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
    *readMaterializedChoices(): Iterable<WorkflowRunEditedLeafV1> {
      for (const record of revisions.values()) yield* record.materializedLeaves;
    },
    projectDefinition(revision: number, definition: WorkflowDefinitionV1): WorkflowDefinitionV1 {
      if (revision === 0) return definition;
      return rewriteWorkflowBlocks(definition, block => {
        if (block.kind !== 'step' && block.kind !== 'action') return block;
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

export function readWorkflowRunStepSettingsV1(block: WorkflowBlock): WorkflowRunStepSettingsV1 | undefined {
  if (block.kind !== 'step' && block.kind !== 'action') return undefined;
  const settings = { blockId: block.id, timeoutMs: block.timeoutMs, maxAttempts: block.retry?.maxAttempts };
  if (block.kind === 'action') return { ...settings, kind: 'action' };
  const { agentTarget, modelSelection, roleId } = block.execution ?? {};
  return { ...settings, kind: 'step', instructions: block.document.text, engine: { agentTarget, modelSelection, roleId } };
}

export function projectWorkflowRunStepLimitsV1(
  block: WorkflowStep | WorkflowActionLeafV1, settings: WorkflowRunStepSettingsV1,
): Pick<WorkflowStep, 'timeoutMs' | 'retry'> {
  // Consent is part of the accepted operation. Editing the retry limit may reuse it but may never add it.
  const allowSideEffects = block.retry?.allowSideEffects;
  const retry = settings.maxAttempts === undefined
    ? allowSideEffects ? { maxAttempts: 1, allowSideEffects } : undefined
    : { maxAttempts: settings.maxAttempts, ...(allowSideEffects ? { allowSideEffects } : {}) };
  return { timeoutMs: settings.timeoutMs, retry };
}

export function projectWorkflowRunStepSettingsV1(
  block: WorkflowStep | WorkflowActionLeafV1, settings: WorkflowRunStepSettingsV1,
): WorkflowStep | WorkflowActionLeafV1;
export function projectWorkflowRunStepSettingsV1(block: WorkflowBlock, settings: WorkflowRunStepSettingsV1): WorkflowBlock;
export function projectWorkflowRunStepSettingsV1(block: WorkflowBlock, settings: WorkflowRunStepSettingsV1): WorkflowBlock {
  if (block.id !== settings.blockId || (block.kind !== 'step' && block.kind !== 'action')) return block;
  const limits = projectWorkflowRunStepLimitsV1(block, settings);
  if (block.kind === 'action' && settings.kind === 'action') {
    return { ...block, ...limits } satisfies WorkflowActionLeafV1;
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
): Readonly<{ kind: 'unsupported_change' }> | Readonly<{ kind: 'settings'; steps: readonly WorkflowRunStepSettingsV1[] }> {
  const priorById = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(accepted)).map(block => [block.id, block]));
  const steps: WorkflowRunStepSettingsV1[] = [];
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(edited))) {
    const prior = priorById.get(block.id);
    if (!prior || prior.kind !== block.kind) return { kind: 'unsupported_change' };
    const settings = readWorkflowRunStepSettingsV1(block);
    if (settings && !sameStrictJsonValue(settings, readWorkflowRunStepSettingsV1(prior), sameOptions)) steps.push(settings);
  }
  const projected = projectWorkflowRunDefinitionRevisionV1(accepted, steps);
  return sameStrictJsonValue(projected, edited, sameOptions) ? { kind: 'settings', steps } : { kind: 'unsupported_change' };
}
