import { getActionSpec } from '../actionSpecs.js';
import { ActionIdSchema } from '../actionIds.js';
import { BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '../actionIdsBrowser.js';
import { readWorkflowBrowserDefaultFieldsV1 } from '../specs/browser.js';
import type { WorkflowApprovedOperationV1 } from '../approvedOperationV1.js';
import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '../../workflows/workflowV1.js';
import type { WorkflowTriggerContextV1 } from '../../automations/automationWorkflowRecipeSchemaV2.js';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, WorkflowProjectTargetV1Schema, type WorkflowProjectTargetV1,
  type WorkflowWorkspaceSelection } from '../../workflows/workflowWorkspaceV1.js';
import { bindWorkflowActionInputV1, bindWorkflowLeafInputsV1, hasUnresolvedWorkflowValueV1, materializeWorkflowDefinitionAuthorityV1, type MaterializeWorkflowAcceptedSnapshotV1Input } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { listWorkflowAcceptedLeafSelectionsV1, readWorkflowEngineChoiceV1 } from '../../workflows/workflowStepSelectionV1.js';
import { resolveWorkflowRunStartInputsV1 } from '../../workflows/workflowStartPreparationV1.js';
import type { WorkflowMaterializedLeafV1, WorkflowResolvedInputsV1, WorkflowRunExecutionTargetV1 } from '../../workflows/workflowDefinitionV1.js';
import type { WorkflowProgressEnvelopeV1 } from '../../workflows/workflowProgressV1.js';
import { formatWorkflowDefinitionRefV1, parseWorkflowDefinitionRefV1 } from '../../workflows/workflowDefinitionRefV1.js';
import { WorkflowApprovedOperationStepV1Schema } from '../approvedOperationV1.js';
import { readDeploymentBackupOccurrenceV1 } from '../../workflows/builtins/backupExamples.js';
import { walkWorkflowBlocks } from '../../workflows/workflowDefinitionEditV1.js';
import { DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { listWorkflowActionFieldReferencesV1 } from '../../workflows/workflowActionTextV1.js';
import type { WorkflowAuthoredResultReference } from '../../workflows/workflowReferenceV1.js';
import type { WorkflowActionLeafV1 } from '../../workflows/workflowLeafV1.js';
import { parseQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '../workflowTriggerActionIds.js';
import { createActionExecuteFailureError } from '../actionExecutionResult.js';

export type WorkflowTriggerConsentRepositoryV1 = Readonly<{
  approvedInputs: ReadonlySet<string>;
  inputs: WorkflowResolvedInputsV1;
  browserProfileId?: string;
  execution: Extract<WorkflowProgressEnvelopeV1['execution'], { kind: 'action' }>;
}>;

export type WorkflowActorConsentPlacement = Readonly<
  { project: WorkflowProjectTargetV1 } | { project?: undefined; machineId: string }
>;

export function projectWorkflowActorConsentWorkspace(placement: WorkflowActorConsentPlacement): WorkflowProjectTargetV1 {
  return placement.project ?? { machineId: placement.machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 };
}

type WorkflowTriggerConsentDefinition = Readonly<{
  definition: WorkflowDefinitionV1;
  context: WorkflowTriggerContextV1;
  project: WorkflowProjectTargetV1;
  triggerId: string;
  workflowRef?: string;
  useScheduledRoleAgentDefaults?: boolean;
  resolveWorkflow(ref: string): Promise<WorkflowDefinitionV1>;
  materializer?: Pick<MaterializeWorkflowAcceptedSnapshotV1Input, 'effects' | 'roleSelection'>;
}>;

async function readNativeActionContract(id: string) {
  const { ActionIdSchema } = await import('../actionIds.js');
  const actionId = ActionIdSchema.safeParse(id);
  if (!actionId.success) return null;
  const { getActionSpec } = await import('../actionSpecs.js');
  const { freezeWorkflowActionContractV1, actionSpecToActionDefinitionV1 } = await import('../actionCatalog.js');
  return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId.data)));
}

/** Shared consent pins Agent instructions and resolved launch choices, including child Workflows. */
export function projectWorkflowTriggerConsentAgentSteps(input: Readonly<{
  definition: WorkflowDefinitionV1;
  children: Readonly<Record<string, WorkflowDefinitionV1>>;
  materializedLeaves: readonly WorkflowMaterializedLeafV1[];
}>): NonNullable<WorkflowTriggerContextV1['actorConsent']>['agentSteps'] {
  const sources = new Map(([['$root', input.definition] as const, ...Object.entries(input.children)])
    .map(([key, definition]) => [key, new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).map(block => [block.id, block]))] as const));
  // A repeated step can run each of its items with another Agent or Role.
  return input.materializedLeaves.flatMap(leaf => leaf.unavailableEngine ? [leaf] : listWorkflowAcceptedLeafSelectionsV1(leaf)).flatMap(leaf => {
    if (leaf.kind !== 'step') return [];
    const authored = sources.get(leaf.sourceKey)?.get(leaf.blockId);
    if (authored?.kind !== 'step') throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
    return [{ sourceKey: leaf.sourceKey, blockId: leaf.blockId, document: authored.document, input: authored.input,
      ...(authored.inputMode === undefined ? {} : { inputMode: authored.inputMode }),
      selection: leaf.selection, executionTarget: leaf.executionTarget,
      ...(leaf.participant === undefined ? {} : { participant: leaf.participant }),
      ...(leaf.role === undefined ? {} : { role: leaf.role }) }];
  });
}

/** One materialization supplies both projections for a shared-trigger consent decision. */
export async function readWorkflowTriggerActorConsentSteps(input: Omit<WorkflowTriggerConsentDefinition, 'resolveWorkflow'> & Readonly<{
  placement: WorkflowActorConsentPlacement;
  resolveWorkflow(ref: string): Promise<Readonly<{ definition: WorkflowDefinitionV1; revision?: Readonly<{ bodyVersion: number }> }>>;
}>) {
  const childRevisions: { sourceKey: string; bodyVersion: number }[] = [];
  let completeChildRevisions = true;
  const { materialized, program } = await materializeWorkflowTriggerActionDefinition({ definition: input.definition,
    inputs: resolveWorkflowRunStartInputsV1(input.definition, input.context.inputs, 'trigger'), project: input.project,
    resolveWorkflow: async ref => {
      const child = await input.resolveWorkflow(ref);
      if (child.revision === undefined) completeChildRevisions = false;
      else childRevisions.push({ sourceKey: ref, bodyVersion: child.revision.bodyVersion });
      return child.definition;
    }, materializer: input.materializer, deferTargetAvailability: true });
  if (!materialized.ok) throw Object.assign(new Error(materialized.error.code), { code: materialized.error.code });
  if (!input.placement.project) {
    const needsProject = (workspace: WorkflowWorkspaceSelection | undefined) => workspace?.kind === 'project_checkout'
      || (workspace?.kind === 'new_worktree' && workspace.source.kind !== 'step');
    if ([input.definition, ...Object.values(program.children)].some(definition => needsProject(definition.defaults.workspace))
      || materialized.materializedLeaves.some(leaf => needsProject(leaf.authoredWorkspace))) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'workflow_check_project_required',
        error: 'This automatic check needs a Project.' });
    }
  }
  const projection = { definition: input.definition, children: program.children,
    materializedLeaves: materialized.materializedLeaves };
  const actionSteps = projectWorkflowTriggerConsentActionSteps({ ...projection, deployment: false });
  return { steps: actionSteps.map(row => row.step), actionStepRefs: actionSteps.map(row => row.ref),
    agentSteps: projectWorkflowTriggerConsentAgentSteps(projection), materializedLeaves: materialized.materializedLeaves,
    childRevisions: completeChildRevisions ? childRevisions : undefined };
}

/** The fixed-input rule and deployment SHA extension share one declaration/value binder. */
export async function materializeWorkflowTriggerActionDefinition(input: Readonly<{
  definition: WorkflowDefinitionV1; inputs: WorkflowResolvedInputsV1; project: WorkflowProjectTargetV1;
  executionTarget?: WorkflowRunExecutionTargetV1;
  roleOverrides?: WorkflowTriggerContextV1['roleOverrides'];
  workflowRef?: string;
  resolveWorkflow(ref: string): Promise<WorkflowDefinitionV1>;
  materializer?: Pick<MaterializeWorkflowAcceptedSnapshotV1Input, 'effects' | 'roleSelection'>;
  /** A pre-guest review freezes effects; the enrolled Run decides actual target availability. */
  deferTargetAvailability?: boolean;
  testSelection?: MaterializeWorkflowAcceptedSnapshotV1Input['context']['testSelection'];
  useScheduledRoleAgentDefaults?: boolean;
}>) {
  const children: Record<string, WorkflowDefinitionV1> = {};
  const effects = input.materializer?.effects;
  const materialized = await materializeWorkflowDefinitionAuthorityV1({ definition: input.definition,
    useScheduledRoleAgentDefaults: input.useScheduledRoleAgentDefaults,
    ...(input.materializer?.roleSelection ? { roleSelection: input.materializer.roleSelection } : {}),
    ...(input.roleOverrides ? { roleOverrides: input.roleOverrides } : {}),
    context: { source: { kind: 'inline' }, inputs: input.inputs, machineId: input.project.machineId,
      ...(input.testSelection ? { testSelection: input.testSelection } : {}),
      ...(input.workflowRef === undefined ? {} : { triggerWorkflowRef: input.workflowRef }),
      executionTarget: input.executionTarget ?? { kind: 'detached_run' },
      workspaceTarget: { project: { ...input.project, checkoutRootPath: input.project.directory } },
      authorization: { principal: { kind: 'host' } } },
    effects: {
      ...effects,
      resolveTargetAvailability: input.deferTargetAvailability === true ? async () => true
        : effects?.resolveTargetAvailability ?? (async leaf => leaf.kind === 'action' || leaf.kind === 'workflow'),
      // Before Run admission, review uses native declarations and the exact contributed schema.
      readActionContract: input.deferTargetAvailability === true
        ? async id => await readNativeActionContract(id) ?? await effects?.readActionContract?.(id) ?? null
        : effects?.readActionContract ?? readNativeActionContract,
      readWorkflowDefinition: async ref => {
        const key = formatWorkflowDefinitionRefV1(ref);
        const definition = await input.resolveWorkflow(key);
        children[key] = definition;
        return { definition, sourceKey: key };
      },
    },
  });
  return { materialized, program: { definition: input.definition, children } };
}

function readTriggerReviewDefinition(
  definition: WorkflowDefinitionV1,
  context: WorkflowTriggerContextV1,
  triggerIds: readonly (string | undefined)[],
) {
  const deployment = triggerIds.length > 0
    && triggerIds.every(id => context.deploymentTriggers?.some(row => row.triggerId === id));
  return { deployment, definition: deployment ? { ...definition,
    inputs: definition.inputs.map(field => field.name === 'sha' || field.name === 'requestKey'
      ? { ...field, required: false } : field) } : definition };
}

/**
 * The Role step that no unattended Run could start: neither the Role nor anything it falls back to names an Agent.
 * A step only an If reaches stays with the Run, which refuses it when it gets there.
 */
export async function readWorkflowTriggerRoleRefusal(input: Readonly<{
  definition: WorkflowDefinitionV1; context: WorkflowTriggerContextV1; project: WorkflowProjectTargetV1;
  triggerIds: readonly string[];
  resolveWorkflow(ref: string): Promise<WorkflowDefinitionV1>;
  readMaterializer(): Promise<Pick<MaterializeWorkflowAcceptedSnapshotV1Input, 'effects' | 'roleSelection'>>;
  useScheduledRoleAgentDefaults?: boolean;
}>) {
  const { defaults } = input.definition;
  if (!walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(input.definition)).some(block => {
    if (block.kind === 'workflow') return true;
    if (block.kind !== 'step') return false;
    const engine = readWorkflowEngineChoiceV1(defaults, block.execution);
    return engine !== undefined && 'roleId' in engine;
  })) return undefined;
  const { definition } = readTriggerReviewDefinition(input.definition, input.context, input.triggerIds);
  const { materialized } = await materializeWorkflowTriggerActionDefinition({ definition,
    useScheduledRoleAgentDefaults: input.useScheduledRoleAgentDefaults,
    inputs: resolveWorkflowRunStartInputsV1(definition, input.context.inputs, 'trigger'),
    project: input.project, executionTarget: input.context.executionTarget,
    roleOverrides: input.context.roleOverrides, resolveWorkflow: input.resolveWorkflow,
    materializer: await input.readMaterializer(), deferTargetAvailability: true });
  if (materialized.ok || !('reason' in materialized.error) || materialized.error.reason !== 'engine_unavailable') return undefined;
  return materialized.error;
}

/** Save and selected-trigger reads derive the same exact authored effects. */
export async function readWorkflowTriggerActionConsent(
  input: Omit<WorkflowTriggerConsentDefinition, 'triggerId'> & Readonly<{ triggerId?: string }>,
) {
  const { deployment, definition } = readTriggerReviewDefinition(input.definition, input.context, [input.triggerId]);
  const materializer = input.materializer;
  const inputs = resolveWorkflowRunStartInputsV1(definition, input.context.inputs, 'trigger');
  const { materialized, program } = await materializeWorkflowTriggerActionDefinition({ definition,
    useScheduledRoleAgentDefaults: input.useScheduledRoleAgentDefaults,
    inputs, project: input.project,
    workflowRef: input.workflowRef, resolveWorkflow: input.resolveWorkflow, deferTargetAvailability: materializer !== undefined, materializer });
  if (!materialized.ok) throw Object.assign(new Error(materialized.error.code), { code: materialized.error.code, details: materialized.error });
  const materializedLeaves = materialized.materializedLeaves;
  return { steps: projectWorkflowTriggerConsentSteps({ definition, children: program.children, materializedLeaves, deployment, inputs,
    ...(input.workflowRef === undefined ? {} : { workflowRef: input.workflowRef }) }),
    materializedLeaves };
}

type WorkflowTriggerConsentProjectionV1 = Readonly<{
  definition: WorkflowDefinitionV1;
  children: Readonly<Record<string, WorkflowDefinitionV1>>;
  materializedLeaves: readonly WorkflowMaterializedLeafV1[];
  deployment: boolean;
  /** The resolved root inputs frozen by the trigger review. */
  inputs?: WorkflowResolvedInputsV1;
  workflowRef?: string;
  /** Nobody reviewed the resolved values: a step that reads an earlier result keeps that reference. */
  unreviewedValues?: true;
  repository?: WorkflowTriggerConsentRepositoryV1;
}>;

/** Authoring and Run admission consume the same already materialized effect scope. */
export function projectWorkflowTriggerConsentSteps(input: WorkflowTriggerConsentProjectionV1): WorkflowApprovedOperationV1['steps'] {
  return projectWorkflowTriggerConsentActionSteps(input).map(row => row.step);
}

/** Retain fixed operands and delegate named result operands to the Run that produced them. */
export function projectWorkflowProducerResultApprovalStep(
  authored: WorkflowActionLeafV1,
  concrete: Pick<WorkflowApprovedOperationV1['steps'][number], 'actionId' | 'input'>,
): WorkflowApprovedOperationV1['steps'][number] | undefined {
  if (authored.actionId !== concrete.actionId) return undefined;
  const operands: [string, WorkflowAuthoredResultReference][] = [];
  for (const [field, reference] of Object.entries(authored.input)) {
    if (reference.kind === 'result') operands.push([field, reference]);
  }
  if (operands.length === 0) return undefined;
  const references = Object.fromEntries(operands);
  const input = Object.fromEntries(Object.entries(concrete.input).filter(([field]) => !Object.hasOwn(references, field)));
  if (hasUnresolvedWorkflowValueV1(input)) return undefined;
  return { actionId: concrete.actionId, input, binding: { kind: 'producer_result', references } };
}

/** A file review covers only authored values and inputs whose provenance Start approved. */
function projectRepositoryActionStep(authored: WorkflowActionLeafV1, leaf: WorkflowMaterializedLeafV1,
  repository: WorkflowTriggerConsentRepositoryV1): WorkflowApprovedOperationV1['steps'][number] | undefined {
  const { actionId, input: executionInput } = repository.execution;
  if (authored.actionId !== actionId || leaf.actionId !== actionId) return undefined;
  if (Object.values(authored.input).some(binding => listWorkflowActionFieldReferencesV1(binding).some(reference =>
    reference.kind !== 'literal' && (reference.kind !== 'input' || !repository.approvedInputs.has(reference.name))))) {
    return undefined;
  }
  const input = { ...leaf.actionInput };
  // The accepted graph already binds root inputs. Child and text inputs use this occurrence's frame.
  const instanceFields = Object.fromEntries(Object.entries(authored.input).filter(([, binding]) =>
    binding.kind === 'text' || (leaf.sourceKey !== '$root'
      && listWorkflowActionFieldReferencesV1(binding).some(reference => reference.kind === 'input'))));
  for (const field of Object.keys(instanceFields)) delete input[field];
  Object.assign(input, bindWorkflowActionInputV1(instanceFields, { inputs: repository.inputs }, authored.id, 'run',
    undefined, leaf.actionContract?.inputSchema));
  if (hasUnresolvedWorkflowValueV1(input)) return undefined;

  // The host fills these omitted Browser fields when admitting this occurrence.
  const browserFields = readWorkflowBrowserDefaultFieldsV1(actionId, authored.input);
  for (const field of browserFields) {
    if (Object.hasOwn(executionInput, field)) input[field] = executionInput[field];
  }
  if (actionId === BROWSER_VIEW_OPEN_ACTION_ID_V1 && browserFields.includes('browserSessionId')
    && repository.browserProfileId !== undefined && input.engineOverride !== 'userBrowser'
    && !Object.hasOwn(authored.input, 'profileId')) {
    input.profileId = repository.browserProfileId;
  }
  const step = WorkflowApprovedOperationStepV1Schema.safeParse({ actionId, input });
  return step.success ? step.data : undefined;
}

/** The same binding/filter supplies consent and the authored step's review identity. */
function projectWorkflowTriggerConsentActionSteps(input: WorkflowTriggerConsentProjectionV1):
ReadonlyArray<Readonly<{ ref: Readonly<{ sourceKey: string; blockId: string }>; step: WorkflowApprovedOperationV1['steps'][number] }>> {
  const sources = new Map(([['$root', input.definition] as const, ...Object.entries(input.children)])
    .map(([key, definition]) => {
      // Implicit Start consent keeps its existing scope. Trigger consent can review end handlers explicitly.
      const invocationBlocks = input.unreviewedValues ? definition.blocks : workflowDefinitionInvocationBlocksV1(definition);
      return [key, { definition, blocks: new Map(walkWorkflowBlocks(invocationBlocks).map(block => [block.id, block])) }] as const;
    }));
  return input.materializedLeaves.flatMap(leaf => {
    if (leaf.kind !== 'action' || !leaf.actionId || !leaf.actionInput) return [];
    const source = sources.get(leaf.sourceKey);
    const authored = source?.blocks.get(leaf.blockId);
    const ref = { sourceKey: leaf.sourceKey, blockId: leaf.blockId };
    if (input.repository) {
      const step = authored?.kind === 'action' && projectRepositoryActionStep(authored, leaf, input.repository);
      return step ? [{ ref, step }] : [];
    }
    const occurrence = source && authored?.kind === 'action' ? readDeploymentBackupOccurrenceV1(source.definition, authored) : null;
    if (authored?.kind === 'action') {
      if (input.workflowRef !== undefined && leaf.actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID
        && authored.input.trigger?.kind === 'result') {
        // Automatic can bind only the instant supplied by this Run. The
        // concrete schedule shape is checked when that producer settles.
        const { trigger: _trigger, ...fixed } = leaf.actionInput;
        const producer = source?.blocks.get(authored.input.trigger.producer.blockId);
        if (leaf.sourceKey !== '$root' || authored.actionId !== leaf.actionId || producer?.kind !== 'action'
          || parseWorkflowDefinitionRefV1(input.workflowRef)?.kind !== 'artifact' || fixed.workflow !== input.workflowRef
          || !WorkflowProjectTargetV1Schema.safeParse(fixed.project).success || Object.keys(fixed).length !== 2) return [];
        return [{ ref, step: { actionId: leaf.actionId, input: fixed,
          binding: { kind: 'producer_result' as const, references: { trigger: authored.input.trigger }, scheduleStep: authored } } }];
      }
      const references = Object.fromEntries(Object.entries(authored.input).filter(([, binding]) =>
        listWorkflowActionFieldReferencesV1(binding).some(reference => reference.kind === 'trigger_event')));
      if (Object.keys(references).length > 0) {
        const step = WorkflowApprovedOperationStepV1Schema.safeParse({ actionId: leaf.actionId,
          input: Object.fromEntries(Object.entries(leaf.actionInput).filter(([field]) => !Object.hasOwn(references, field))),
          binding: { kind: 'trigger_event', references } });
        if (step.success) return [{ ref, step: step.data }];
      }
      if (input.unreviewedValues || input.workflowRef !== undefined && parseQualifiedPluginActionId(leaf.actionId)) {
        const step = projectWorkflowProducerResultApprovalStep(authored, { actionId: leaf.actionId, input: leaf.actionInput });
        if (step) return [{ ref, step }];
      }
    }
    if (occurrence) return [{ ref, step: { actionId: leaf.actionId,
      input: Object.fromEntries(Object.entries(leaf.actionInput).filter(([field]) => !Object.hasOwn(occurrence.references, field))),
      binding: { kind: 'producer_result' as const, references: occurrence.references } } }];
    // Verify is a read-only check of this run's returned manifests, with no
    // standing mutation consent to carry through its per-snapshot item binding.
    if (leaf.actionId === DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1 && authored?.kind === 'action'
      && authored.input.snapshotId?.kind === 'item') return [];
    if (!input.deployment || leaf.actionId !== 'deployments.deploy') {
      const actionId = leaf.actionId;
      const actionInput = leaf.actionInput;
      // Use the accepted loop-item binder for fixed trigger choices. Values
      // produced during the Run keep their existing unresolved scope.
      const registered = ActionIdSchema.safeParse(actionId);
      if (input.inputs && leaf.sourceKey === '$root' && authored?.kind === 'action'
        && registered.success && getActionSpec(registered.data).sideEffectClass === 'read'
        && hasUnresolvedWorkflowValueV1(actionInput)) {
        const itemFields = Object.fromEntries(Object.entries(authored.input).filter(([field, binding]) =>
          hasUnresolvedWorkflowValueV1(actionInput[field])
          && listWorkflowActionFieldReferencesV1(binding).some(reference => reference.kind === 'item')));
        if (Object.keys(itemFields).length > 0) {
          const operands = bindWorkflowLeafInputsV1(input.definition, { id: leaf.blockId, input: itemFields },
            { inputs: input.inputs }, 'definition', leaf.actionContract?.inputSchema)
            .map(fields => ({ ...actionInput, ...fields }));
          if (operands.every(value => !hasUnresolvedWorkflowValueV1(value))) {
            return operands.map(value => ({ ref, step: { actionId, input: value } }));
          }
        }
      }
      return [{ ref, step: { actionId, input: actionInput } }];
    }
    const { sha: _sha, requestKey: _requestKey, ...fixed } = leaf.actionInput;
    return [{ ref, step: WorkflowApprovedOperationStepV1Schema.parse({ actionId: leaf.actionId,
      input: fixed, binding: { kind: 'deployment_sha' } }) }];
  });
}
