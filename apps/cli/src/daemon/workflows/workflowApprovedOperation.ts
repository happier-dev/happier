import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { resolveApprovalSurface } from '@happier-dev/protocol/actions/actionApprovalSurface';
import { invokeHostReviewedChildV1, type WorkflowOnceScheduleConsent } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import type { ActionApprovedOperationAdmissionV1 } from '@happier-dev/protocol/actions/executor/types';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { z } from 'zod/mini';
import type { WorkflowPullRequestPublication } from './workflowPullRequestPublisher';
import { AutomationScheduleTriggerInputSchema } from '@happier-dev/protocol/automations/automationApiV3';
export { prepareWorkflowApprovedOperationSnapshot } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { bindWorkflowApprovedOperationSteps, matchesApprovedOperationStepV1,
  projectWorkflowTriggerConsentSteps } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { sameStrictJsonValue, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowApprovedOperationV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { publishesReviewDecisionV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { WorkflowTriggerContextV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { resolveWorkflowRunAdmittedLeafV1, resolveWorkflowInvocationStructureV1, type WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { readWorkflowInvocationDefinitionPinV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowInvocationMembersV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowRunReadEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import type { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import { retainAcceptedWorkflowRunAuthorization } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { createWorkflowProducerBinding } from './workflowScopeBinding';
import { resolveWorkflowActionFieldBinding, resolveWorkflowValueReference, WorkflowInputResolutionError } from './input';
import { createWorkflowActionAdmissionReader, isWorkflowGithubAction, readRepositoryStepConsentMode, readWorkflowRepositoryVersionConsent, readWorkflowRunConsents, readWorkflowStepAdmissionWitness, workflowActionOperand } from './workflowActionAdmission';
import { readDeploymentBackupOccurrenceV1 } from '@happier-dev/protocol/workflows/builtins/backupExamples';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

const StrictJsonRecordSchema = z.record(z.string(), StrictJsonValueSchema);

/** The suite publisher is the sole caller. Its route and operands come from the admitted PR and rendered report. */
export async function invokeWorkflowPullRequestPublication(
  { run, accepted, target }: WorkflowPullRequestPublication,
  kind: 'status' | 'comment',
  input: Readonly<Record<string, unknown>>,
  context: ActionExecutorContext,
  invoke: (action: Readonly<{ pluginId: string; localId: string }>, input: unknown,
    context: ActionExecutorContext) => Promise<ActionExecuteResult>,
): Promise<ActionExecuteResult> {
  const { GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1 } = await import('@happier-dev/plugins-scm-github/daemon');
  const action = { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1[kind] };
  const caller = context.actionCaller;
  const approval = readWorkflowRepositoryVersionConsent(run, accepted);
  if (approval?.kind !== 'pullRequest' || context.runtimeAccountId !== approval.accountId
    || caller?.kind !== 'workflowRun' || caller.runId !== run.id
    || !sameStrictJsonValue(caller.authorization, accepted.authorization)
    || accepted.workspaceTarget.expectedHeadSha !== target.headSha) {
    return invoke(action, input, context);
  }
  const exactInput = StrictJsonRecordSchema.parse(input);
  const { approvalProfileId: _profileId, approvalProfile: _profile, approvalProfileChange: _profileChange,
    approvalProfileTeamOrGroupDerived: _teamOrGroupDerived, workflowApprovalProfileSource, ...withoutProfile } = context;
  return invokeHostReviewedChildV1({
    parent: { actionId: 'workflow.run.start', input: { runId: run.id,
      repository: target.repository, pullRequestNumber: target.number, headSha: target.headSha } },
    child: { action, role: 'pull-request-publication', input: exactInput },
    context: workflowApprovalProfileSource === 'outside_start' ? withoutProfile : context,
    approvedBy: { accountId: approval.accountId },
    execute: (_input, issuedContext) => invoke(action, exactInput, issuedContext),
  });
}

/** The review saved with this trigger. */
export function readTriggerApprovedOperationForRun(
  trigger: Pick<WorkflowTriggerContextV1, 'actionApprovals'>,
  triggerId: string,
  accountId: string,
): WorkflowApprovedOperationV1 | undefined {
  const operation = trigger.actionApprovals?.find(approval => approval.triggerId === triggerId)?.operation;
  return operation?.approvedBy.accountId === accountId ? structuredClone(operation) : undefined;
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

/**
 * The accepted Run's approval evidence, scoped to the current step.
 * Storage owns current access and Account mode; its existing key/envelope owner
 * opens only this Run. No result is cached between preparation and dispatch.
 */
export function createWorkflowApprovedOperationReader(params: Readonly<{
  storage: Pick<ReturnType<typeof createWorkflowRunStorageClient>, 'execute'>;
  nativeAccountId?: string;
  resolveEncryption: (context: ActionExecutorContext) => Promise<WorkflowRunReadEncryptionV1 | null>;
}>): (request: Readonly<{ runId: string; actionId?: string; input?: unknown; semanticInput?: unknown;
  context: ActionExecutorContext; phase: 'prepare' | 'dispatch' }>) => Promise<ActionApprovedOperationAdmissionV1 | null> {
  const readAdmission = createWorkflowActionAdmissionReader(params);
  return async ({ runId, actionId, input, semanticInput, context, phase }) => {
    try {
      // Coordinator correspondence names the contributed leaf; its ordinary
      // Action front door carries that same effect in the action.invoke envelope.
      if (actionId === 'action.invoke') {
        const operand = workflowActionOperand(actionId, input);
        if (!operand) return null;
        if (semanticInput !== undefined) {
          const semantic = workflowActionOperand(actionId, semanticInput);
          if (!semantic || semantic.actionId !== operand.actionId) return null;
          semanticInput = semantic.input;
        }
        actionId = operand.actionId;
        input = operand.input;
      }
      // Approving a pull request or asking for changes takes the person's own yes to that step. Starting the Run,
      // approving its start or switching its trigger on doesn't give it, so the Action's own question stays.
      if (publishesReviewDecisionV1(input)) return null;
      const witness = readWorkflowStepAdmissionWitness(context);
      context.signal?.throwIfAborted();
      if (witness?.kind === 'absent_approved_operation' && witness.runId === runId) return null;
      if (witness?.kind === 'unpersisted_prepare' && witness.runId === runId && phase === 'prepare') return null;
      const matchedWitness = witness?.kind === 'step_witness'
        && witness.runId === runId
        && witness.actionRequestId !== undefined
        && witness.actionRequestId === context.actionRequestId
        && witness.externalAuthorization === context.externalActionExecutionAuthorization
        && witness.actionCaller === context.actionCaller
        && (params.nativeAccountId === undefined || witness.nativeAccountId === params.nativeAccountId)
        ? witness
        : undefined;
      const admission = matchedWitness ? matchedWitness.admission : await readAdmission({ runId, context });
      if (!admission) return null;
      const { logicalInvocationId, accepted } = admission;
      const repositoryApproval = readWorkflowRepositoryVersionConsent(admission.run, accepted);
      const repositoryStart = readRepositoryStepConsentMode(repositoryApproval, accepted.triggerEventValues) === 'occurrence';
      const ordinaryConsents = repositoryStart ? [] : readWorkflowRunConsents(admission.run, accepted);
      if (!repositoryStart && ordinaryConsents.length === 0) return null;
      const requestId = context.actionRequestId!;
      const options = context.signal ? { signal: context.signal } : {};
      const admitted = matchedWitness ? matchedWitness.actionInvocation : await admission.readActionInvocation(phase);
      if (!admitted) return null;
      const readAncestor = (id: string) => matchedWitness?.ancestorRowsById?.has(id)
        ? Promise.resolve(matchedWitness.ancestorRowsById.get(id)) : admission.readInvocation(id);
      // The Run's consent belongs to the admitted version of a step. An Agent's
      // revision can change its settings even if the exact Action input is unchanged.
      const pin = readWorkflowInvocationDefinitionPinV1(admitted.progress, admitted.index.lifecycle);
      const revisedStep = pin ? matchedWitness?.structure ?? await resolveWorkflowRunAdmittedLeafV1({
        ...accepted, invocation: admitted, revisions: admission.revisions,
        readInvocation: readAncestor, keyOfInvocation: row => row.index.id,
      }) : undefined;
      if (pin && (!revisedStep || revisedStep.agentEdited)) return null;
      // A repository review covers this authored occurrence. An outside operand
      // cannot borrow consent by resolving to another step's fixed input.
      const repositoryOccurrence = repositoryStart ? (matchedWitness?.structure ?? await resolveWorkflowInvocationStructureV1({
        definition: accepted.definition, frozenChildren: accepted.frozenChildren, inputs: accepted.inputs,
        invocation: admitted, keyOfInvocation: row => row.index.id,
        readInvocation: readAncestor,
      })) : undefined;
      const execution = admitted.progress.execution;
      const consents = repositoryStart ? readWorkflowRunConsents(admission.run, accepted, repositoryOccurrence
        && admitted.index.lifecycle === 'admitting' && execution?.kind === 'action' && execution.actionRequestId === requestId
        ? { sourceKey: repositoryOccurrence.sourceKey, blockId: repositoryOccurrence.leaf.id, scope: admitted.progress.invocationPath.scope,
          inputs: repositoryOccurrence.inputs, execution } : null) : ordinaryConsents;
      if (consents.length === 0) return null;
      const readConsent = async (consent: WorkflowApprovedOperationV1): Promise<ActionApprovedOperationAdmissionV1 | null> => {
        let operation = consent;
        const reviewedStart = consent === accepted.approvedOperation;
        const savedTrigger = operation.parent.actionId === 'workflow.trigger.add' || operation.parent.actionId === 'workflow.trigger.update'
          || operation.parent.actionId === 'approval.request.decide';
        const origin = admission.run.origin;
        if (savedTrigger && (origin.kind !== 'automation' || origin.cause?.kind !== 'trigger')) return null;
        if (!reviewedStart && repositoryApproval?.kind === 'pullRequest'
          && (isWorkflowGithubAction(actionId, input)
            || (execution?.kind === 'action' && isWorkflowGithubAction(execution.actionId, execution.input)))) return null;
        // The native Automation coordinator runs under its credentialed Account.
        // A signed or attributed requester must keep its own authenticated identity.
        const caller = context.actionCaller;
        const nativeOwner = (savedTrigger || !reviewedStart) && !context.externalActionExecutionAuthorization && !context.machineAdmission
          && (context.requesterWorkAttributionV1 === undefined
            || context.requesterWorkAttributionV1.accountId === params.nativeAccountId)
          && caller?.kind === 'workflowRun' && caller.authorization?.principal.kind === 'host'
          && sameStrictJsonValue(caller.authorization, accepted.authorization)
          && params.nativeAccountId === admission.run.ownerAccountId
          ? params.nativeAccountId : undefined;
        if ((context.runtimeAccountId ?? nativeOwner) !== operation.approvedBy.accountId) return null;
        operation = { ...operation, steps: operation.steps.map(step => {
          if (step.actionId !== 'action.invoke' || step.binding) return step;
          const operand = workflowActionOperand(step.actionId, step.input);
          const input = StrictJsonRecordSchema.safeParse(operand?.input);
          return operand?.actionId && input.success ? { actionId: operand.actionId, input: input.data } : step;
        }) };
        const index = admitted.index;
        const invocation = admitted.progress;
        const admitReviewedChild = (bound: WorkflowApprovedOperationV1, childAction: string,
          childInput: Readonly<Record<string, JsonValue>>,
          workflowOnceScheduleConsent?: WorkflowOnceScheduleConsent,
        ): ActionApprovedOperationAdmissionV1 => {
          const surface = resolveApprovalSurface(context);
          if (surface.kind === 'ambiguous') return bound;
          // Only the live Run owner can supply this continuation after matching
          // the exact invocation. Stored operation data alone never folds Require.
          const parent = structuredClone(operation.parent);
          const contributedAction = parseQualifiedPluginActionId(childAction);
          const child = { action: contributedAction ?? ActionIdSchema.parse(childAction),
            role: logicalInvocationId, input: structuredClone(childInput) };
          // A plugin step's own approval router applies saved choices to the exact
          // operands. Run-start consent answers its default question only.
          return { ...bound, invokeReviewedChild: execute => invokeHostReviewedChildV1({
            parent, child, context, approvedBy: operation.approvedBy, workflowOnceScheduleConsent,
            ...(reviewedStart && !savedTrigger && !contributedAction ? {
              admittedReview: { action: child.action, role: logicalInvocationId, surface: surface.surface },
            } : {}),
            execute: (_input, issuedContext) => {
              retainAcceptedWorkflowRunAuthorization(context.externalActionExecutionAuthorization,
                issuedContext.externalActionExecutionAuthorization);
              return execute(issuedContext);
            },
          }) };
        };
        if (actionId && operation.steps.some(step => step.actionId === actionId && step.binding && step.binding.kind !== 'deployment_sha')) {
          // Reuse the interpreter's ancestry, slot and value-reference owners.
          // Only exact selected rows are opened; repeated operands share one read
          // during this admission, with no retained cache or Run inventory scan.
          type Row = WorkflowInvocationBindingRowV1 & Readonly<{ key: string; path: typeof invocation.invocationPath; lifecycle: typeof index.lifecycle }>;
          const rows = new Map<string, Promise<Row | undefined>>();
          if (matchedWitness?.ancestorRowsById) {
            for (const [id, row] of matchedWitness.ancestorRowsById) {
              rows.set(id, Promise.resolve(row ? { ...row, key: row.index.id, lifecycle: row.index.lifecycle, path: row.progress.invocationPath } : undefined));
            }
          }
          const openRow = (value: unknown): Row | undefined => {
            const row = admission.openInvocation(value);
            return row ? { ...row, key: row.index.id, lifecycle: row.index.lifecycle, path: row.progress.invocationPath } : undefined;
          };
          const readInvocation = (id: string): Promise<Row | undefined> => {
            let pending = rows.get(id);
            if (!pending) {
              pending = params.storage.execute({ operation: 'invocations.get', runId, invocationId: id }, options)
                .then(response => {
                  const row = openRow(record(response).invocation);
                  return row?.index.id === id ? row : undefined;
                });
              rows.set(id, pending);
            }
            return pending;
          };
          const current: Row = { index, progress: invocation, key: index.id, lifecycle: index.lifecycle, path: invocation.invocationPath };
          rows.set(current.index.id, Promise.resolve(current));
          const structure = matchedWitness?.structure ?? await resolveWorkflowInvocationStructureV1({ definition: accepted.definition,
            frozenChildren: accepted.frozenChildren, inputs: accepted.inputs,
            invocation: current, readInvocation, keyOfInvocation: row => row.index.id });
          if (structure?.leaf.kind !== 'action' || structure.leaf.actionId !== actionId) return null;
          const actionLeaf = structure.leaf;
          const producerResult = operation.steps.some(step => step.actionId === actionId && step.binding?.kind === 'producer_result');
          const occurrence = savedTrigger && producerResult ? readDeploymentBackupOccurrenceV1(structure.definition, actionLeaf) : null;
          // Saving projects authored blocks; acceptance freezes concrete
          // execution fields into `definition`, so compare the authored source.
          if (savedTrigger && !sameStrictJsonValue(operation.steps, projectWorkflowTriggerConsentSteps({
            definition: accepted.authoredDefinition, children: accepted.frozenChildren, materializedLeaves: accepted.materializedLeaves,
            deployment: operation.steps.some(step => step.binding?.kind === 'deployment_sha'), inputs: accepted.inputs,
            ...(accepted.source.kind === 'automation' && accepted.source.definitionId !== undefined
              ? { workflowRef: accepted.source.definitionId } : {}),
          }))) return null;
          const slots = new Map<string, Promise<Row | undefined>>();
          const producer = createWorkflowProducerBinding({ runId, frame: structure.frame,
            resolveIndex: reference => resolveWorkflowValueReference(reference, runtime), store: {
            readCurrent: async ({ blockId, parentKey, memberOrdinal }) => {
              const parentRecordId = parentKey ?? structure.rootConversationOwnerRecordId;
              const slotKey = JSON.stringify([parentRecordId, memberOrdinal]);
              let selected = slots.get(slotKey);
              if (!selected) {
                selected = (async () => {
                  const members = await readWorkflowInvocationMembersV1({ parentRecordIds: [parentRecordId], memberOrdinal,
                    readParent: readInvocation, indexOf: (row: Row) => row.index,
                    readChildren: async parents => (await Promise.all(parents.map(async parentRecordId => {
                      const response = await params.storage.execute({ operation: 'invocations.current', runId,
                        parentRecordId, memberOrdinal }, options);
                      return openRow(record(response).invocation);
                    }))).filter((row): row is Row => row !== undefined) });
                  return members.get(parentRecordId)?.[0];
                })();
                slots.set(slotKey, selected);
              }
              const row = await selected;
              // The exact slot selects the body row, whose scope includes its iteration.
              return row?.path.blockId === blockId ? row : undefined;
            },
          } });
          const runtime: Parameters<typeof resolveWorkflowValueReference>[1] = {
            inputs: structure.inputs, triggerEventValues: accepted.triggerEventValues, item: structure.frame.item,
            resolveResult: async reference => {
              const row = await producer.resolve(reference);
              if (row?.lifecycle !== 'completed' || row.progress.result === undefined)
                throw new WorkflowInputResolutionError('missing_reference');
              return row.progress.result;
            },
            resolveWorkspace: async () => { throw new WorkflowInputResolutionError('invalid_reference_scope'); },
          };
          const actual = StrictJsonRecordSchema.safeParse(semanticInput ?? input);
          const prepared = StrictJsonRecordSchema.safeParse(input);
          if (!actual.success || !prepared.success || index.lifecycle === 'admitting'
            && (execution?.kind !== 'action' || execution.actionId !== actionId || execution.actionRequestId !== requestId
              || !sameStrictJsonValue(execution.input, actual.data))
            || index.lifecycle === 'pending' && execution !== undefined) return null;
          if (occurrence) {
            const fixed = Object.fromEntries(await Promise.all(Object.entries(occurrence.producer.input).map(async ([field, reference]) =>
              [field, await resolveWorkflowActionFieldBinding(reference, { inputs: structure.inputs,
                resolveResult: async () => { throw new WorkflowInputResolutionError('invalid_reference_scope'); },
                resolveWorkspace: async () => { throw new WorkflowInputResolutionError('invalid_reference_scope'); } })])));
            // Consent names the Environment. What is backed up and where is decided where the backup settings are saved.
            if (!operation.steps.some(step => !step.binding && step.actionId === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1
              && sameStrictJsonValue(step.input, fixed))) return null;
          }
          for (const step of operation.steps) {
            if (step.actionId !== actionId || !step.binding || step.binding.kind === 'deployment_sha') continue;
            if (step.binding.kind === 'producer_result') {
              if (step.binding.scheduleStep) {
                const trigger = AutomationScheduleTriggerInputSchema.safeParse(actual.data.trigger);
                if (!savedTrigger || structure.sourceKey !== '$root' || step.binding.scheduleStep.id !== actionLeaf.id
                  || !trigger.success || !trigger.data.enabled || trigger.data.schedule.kind !== 'once') continue;
              } else if (savedTrigger && !occurrence && !parseQualifiedPluginActionId(actionId)) continue;
            }
            if (!Object.entries(step.binding.references).every(([field, reference]) =>
              sameStrictJsonValue(actionLeaf.input[field], reference))) continue;
            const operands = step.binding.kind === 'trigger_event'
              ? await Promise.all(Object.entries(step.binding.references).map(async ([field, reference]) =>
                [field, await resolveWorkflowActionFieldBinding(reference, runtime)] as const))
              : await Promise.all(Object.entries(step.binding.references).map(async ([field, reference]) =>
                [field, await resolveWorkflowValueReference(reference, runtime)] as const));
            const resolved = Object.fromEntries([...Object.entries(step.input), ...operands]);
            if (sameStrictJsonValue(resolved, actual.data)) {
              // Preparation already validated these concrete effects. Only this
              // exact semantic match may carry consent onto its prepared input.
              context.signal?.throwIfAborted();
              const origin = admission.run.origin;
              const scheduleConsent = step.binding.kind === 'producer_result' && step.binding.scheduleStep && origin.kind === 'automation'
                ? { automationId: origin.automationId, operation }
                : undefined;
              return admitReviewedChild(bindWorkflowApprovedOperationSteps({ operation, materializedLeaves: accepted.materializedLeaves,
                steps: [{ actionId, input: prepared.data }] }), actionId, prepared.data, scheduleConsent);
            }
          }
        }
        let matchingSteps: WorkflowApprovedOperationV1['steps'];
        let originalActionId: string;
        let originalInput: Readonly<Record<string, JsonValue>>;
        if (index.lifecycle === 'admitting') {
          if (execution?.kind !== 'action' || execution.actionRequestId !== requestId) return null;
          originalActionId = execution.actionId;
          originalInput = StrictJsonRecordSchema.parse(execution.input);
          matchingSteps = operation.steps.filter(step => matchesApprovedOperationStepV1(step, execution.actionId, execution.input));
        } else {
          if (execution !== undefined) return null;
          const leaves = accepted.materializedLeaves.filter(leaf => leaf.kind === 'action'
            && leaf.blockId === invocation.invocationPath.blockId);
          // A pending row has no resolved correspondence yet. Only an unambiguous
          // exact frozen input can consent before the admitting write; deferred
          // bindings keep ordinary approval until that evidence exists.
          if (leaves.length !== 1 || leaves[0]!.actionInput === undefined || leaves[0]!.actionId === undefined) return null;
          const leaf = leaves[0]!;
          if (leaf.actionId === undefined || leaf.actionInput === undefined) return null;
          originalActionId = leaf.actionId;
          originalInput = leaf.actionInput;
          matchingSteps = operation.steps.filter(step => matchesApprovedOperationStepV1(step, originalActionId, originalInput));
        }
        if (matchingSteps.length === 0) return null;
        context.signal?.throwIfAborted();
        if (!actionId) return { ...operation, steps: matchingSteps };
        const preparedActionId = actionId;
        const prepared = StrictJsonRecordSchema.safeParse(input);
        if (preparedActionId !== originalActionId || !prepared.success
          || matchingSteps.some(step => step.binding) && semanticInput === undefined) return null;
        const semantic = semanticInput ?? input;
        if (!sameStrictJsonValue(semantic, originalInput)) {
          // The exact committed repository operands matched above. Native
          // Action parsing can add a default before naming the semantic effect.
          const nativeAction = ActionIdSchema.safeParse(originalActionId);
          if (!repositoryStart || reviewedStart || semanticInput === undefined || !nativeAction.success) return null;
          const normalized = getActionSpec(nativeAction.data).inputSchema.safeParse(originalInput);
          if (!normalized.success || !sameStrictJsonValue(semantic, normalized.data)) return null;
        }
        return admitReviewedChild(bindWorkflowApprovedOperationSteps({ operation, materializedLeaves: accepted.materializedLeaves,
          steps: [{ actionId: preparedActionId, input: prepared.data }] }), preparedActionId, prepared.data);
      };
      for (const consent of consents) {
        const covered = await readConsent(consent);
        if (covered) return covered;
      }
      return null;
    } catch {
      // Absent/revoked/unreadable evidence restores ordinary approval policy.
      return null;
    }
  };
}
