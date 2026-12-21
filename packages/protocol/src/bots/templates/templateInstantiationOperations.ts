import { buildBotMemoryUpkeepInitialTriggerV1 } from '../../workflows/builtins/examples.js';
import type { SessionInitialTriggerV1 } from '../../workflows/triggers/workflowTriggerActionsV1.js';
import { PET_IMPORT_ACTION_ID_V1 } from '../../actions/actionIdsPetsV1.js';
import { readPetImportOutcomeV1 } from '../../pets/importActionV1.js';
import { createAccountPetReferenceV1 } from '../../pets/selection.js';
import { projectBotTemplateFaceV1 } from './botTemplateV1.js';
import type { ActionExecutorContext, ActionExecutorDeps, ActionExecuteFailure, ActionExecuteResult, HostReviewedChildrenPreparationV1, HostReviewedChildrenPreparationRequestV1 } from '../../actions/executor/types.js';
import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { isDeferredApprovalResult, normalizeActionExecutorThrownError } from '../../actions/executor/resultProjection.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { readActionFailureEnvelope } from '../../actions/executor/actionFailureEnvelope.js';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } from '../../prompts/library/skills/skillActionSchemasV1.js';
import { MemoryMutationResultV1Schema } from '../../prompts/library/memoryActionsV1.js';
import { readSkillFrontmatterV1 } from '../../prompts/library/skills/skillLibraryItemV1.js';
import { decodeBase64 } from '../../crypto/base64.js';
import { admitSessionSpawnNewTargetedAuthoringInputV2, SessionSpawnNewMachineActionInputV2Schema } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { readBotTemplateInstance, type BotTemplateInstance } from './templateInstanceV1.js';
import { projectBotTemplateArtifactHeaderV1 } from './botTemplateV1.js';
import { BotTemplateInstantiateInputV1Schema, type BotTemplatePreviewResultV1, type BotTemplatePetOutcomeV1 } from './botTemplateActionsV1.js';
import type { BotTemplateOperationPortV1 } from './botTemplateOperations.js';
import { projectBotTemplatePostBirthNeedsV1, prepareBotTemplateSetupV1, applyBotTemplateMcpSetupV1, buildBotTemplateMachineSetupPlanInputV1 } from './templateSetupV1.js';
import { bestEffortReportBotTemplateAcceptedVersionV1 } from './templateAcceptedVersionsV1.js';
import type { BotTemplateAcceptedVersionReporterV1 } from './templateAcceptedVersionsV1.js';
import { MachineSetupPlanResultV1Schema, MachineSetupApplyResultV1Schema, machineSetupApplyTargetFromPlanV1,
  buildMachineSetupTargetApplyInput, waitForMachineSetupOperationV1 } from '../../machines/managed/actionsV1.js';
import { BOT_TEMPLATE_SETUP_APPLY_ROLE_V1 } from './botTemplateActionIdsV1.js';
import { SESSION_INSTRUCTIONS_CONTEXT_ENTRY_ID_V1 } from '../../actions/sessionStateFieldActions.js';

export type BotTemplateRecipientPortV1 = BotTemplateAcceptedVersionReporterV1 & Readonly<{
  readSession(ref: Readonly<{ serverId: string; sessionId: string }>, context: ActionExecutorContext): Promise<Readonly<{
    metadata: Readonly<Record<string, unknown>>; revision: number;
    executionTarget?: Readonly<{ machineId: string; agentId: string }>;
  }>>;
  /** The registered private field writer preserves concurrent Session fields and expects an absent instance. */
  writeInstance(ref: Readonly<{ serverId: string; sessionId: string }>, instance: BotTemplateInstance,
    context: ActionExecutorContext): Promise<void>;
  updateInstance?(ref: Readonly<{ serverId: string; sessionId: string }>, instance: BotTemplateInstance,
    expectedInstance: BotTemplateInstance, context: ActionExecutorContext): Promise<void>;
  content?: Pick<ActionExecutorDeps, 'promptDocGet' | 'skillActionExecute' | 'skillsRead'>;
}>;
const fail = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
function failure(error: unknown): ActionExecuteFailure {
  const observed = readActionFailureEnvelope(error);
  if (observed) return observed;
  return { ok: false, ...normalizeActionExecutorThrownError(error) };
}

/** Invocation-local admitted release; only the existing reviewed-child owner dispatches effects. */
export async function prepareBotTemplateInstantiationV1(port: BotTemplateOperationPortV1,
  request: HostReviewedChildrenPreparationRequestV1,
  resolve: () => Promise<BotTemplatePreviewResultV1>): Promise<HostReviewedChildrenPreparationV1 | ActionExecuteResult> {
  try {
    const input = BotTemplateInstantiateInputV1Schema.parse(request.input);
    if (!port.recipient) return fail('unsupported_action');
    const recipient = port.recipient;
    const resolved = await resolve();
    if (!sameStrictJsonValue(input.source, resolved.source)) return fail('invalid_request');
    if (resolved.release.version !== input.expectedVersion
      || input.expectedRevision && !sameStrictJsonValue(input.expectedRevision, resolved.revision)) return fail('version_mismatch');
    const { creation } = input;
    const { executionTarget } = admitSessionSpawnNewTargetedAuthoringInputV2(creation);
    if (!creation.creationKey || creation.environmentVariables !== undefined || creation.initialInput || creation.initialTriggers?.length || creation.sourceContext
      || creation.discussionParticipant || creation.managedCreation || creation.attestedContext
      || creation.agentSessionStartupInstructionsV1) return fail('invalid_request');
    const { content } = resolved.release;
    const setup = prepareBotTemplateSetupV1(content.needs, input.setup);
    const serverId = executionTarget.serverId;
    if (!serverId || request.context.serverId && !port.isSameServerId?.(request.context.serverId, serverId)
      && request.context.serverId !== serverId) return fail('server_scope_mismatch');
    const machineSetupPlanInput = setup.machineSetup ? buildBotTemplateMachineSetupPlanInputV1(
      { homeId: request.context.serverIdentityId ?? serverId, machineId: executionTarget.machineId }, setup.machineSetup) : undefined;
    let softwarePlan: ReturnType<typeof MachineSetupPlanResultV1Schema.parse> | undefined;
    if (machineSetupPlanInput) {
      const invoke = request.invokeChild ?? fail('admission_unavailable');
      const result = await invoke({ action: 'machines.setup.plan', role: 'template_setup_plan',
        input: projectNativeJsonValueForTransport(machineSetupPlanInput) });
      if (!result.ok || isDeferredApprovalResult(result)) return result;
      softwarePlan = MachineSetupPlanResultV1Schema.parse(result.result);
      if (!softwarePlan.recipePlans) return fail('invalid_action_output');
    }
    const setupApply = softwarePlan && machineSetupPlanInput ? buildMachineSetupTargetApplyInput(machineSetupApplyTargetFromPlanV1(
      { homeId: machineSetupPlanInput.homeId, machineId: machineSetupPlanInput.machineId }, softwarePlan)) : undefined;
    // The parent settles after content and launch; a child-only early receipt cannot settle it.
    const { observeSessionCommit: _observeSessionCommit, ...creationSelection } = creation;
    const selectedPet = content.pet && input.setup?.pet !== false ? content.pet : undefined;
    const selectedFace = input.face ?? (content.identity.face ? projectBotTemplateFaceV1(content.identity.face) : undefined);
    const initialTriggers = (content.pausedWorkflows ?? []).flatMap((workflow): SessionInitialTriggerV1[] => {
      if (workflow.kind === 'sourceBound') return [];
      if (workflow.kind === 'memoryUpkeep') return [buildBotMemoryUpkeepInitialTriggerV1(false)];
      return [{
        target: { kind: 'inline', definition: workflow.definition },
        executionTarget: { kind: 'session' },
        trigger: { ...workflow.trigger, enabled: false },
      }];
    });
    const postBirthNeeds = projectBotTemplatePostBirthNeedsV1(content.needs, content.pausedWorkflows);
    const spawnInput = SessionSpawnNewMachineActionInputV2Schema.parse({ ...creationSelection,
      ...(initialTriggers.length ? { initialTriggers } : {}),
      ...(content.toolCalls === undefined ? {} : { initialToolCalls: content.toolCalls }),
      ...(setup.connectedServices ? { connectedServices: { ...setup.connectedServices, bindingsByServiceId: {
        ...creationSelection.connectedServices?.bindingsByServiceId, ...setup.connectedServices.bindingsByServiceId,
      } } } : {}),
      title: input.name ?? content.identity.name,
      identity: { bot: { kind: 'bot' }, createdAsBot: true, ...(selectedFace ? { botFace: selectedFace } : {}) } });
    const children: HostReviewedChildrenPreparationV1['children'] = [
      { action: 'session.spawn_new', role: 'create_bot', ...(!selectedPet ? { input: projectNativeJsonValueForTransport(spawnInput) } : {}) },
      ...(selectedPet ? [{ action: PET_IMPORT_ACTION_ID_V1, role: 'template_pet', input: projectNativeJsonValueForTransport({ source: selectedPet.source }) }] : []),
      { action: 'prompt_doc.create', role: 'create_instructions' },
      { action: 'session.instructions.set', role: 'attach_instructions' },
      ...content.memoryRules.map(rule => ({ action: 'memory.remember' as const, role: `memory:${rule.key}` })),
      ...content.skills.map(skill => ({ action: 'skills.create' as const, role: `skill:${skill.key}` })),
      ...(setupApply ? [
        { action: 'machines.setup.apply' as const, role: BOT_TEMPLATE_SETUP_APPLY_ROLE_V1, input: projectNativeJsonValueForTransport(setupApply) },
        { action: 'action.operations.get' as const, role: 'template_setup_wait' },
      ] : []),
      ...(setup.mcp.length ? [
        { action: 'mcp.servers.list' as const, role: 'template_mcp_catalog' },
        { action: 'mcp.servers.create' as const, role: 'create_template_mcp' },
        ...setup.mcp.map(item => ({ action: 'session.capabilities.set' as const, role: `template_mcp:${item.key}` })),
      ] : []),
    ];
    return { input: { ...input, ...(resolved.revision ? { expectedRevision: resolved.revision } : {}) },
      children, approvalPreview: projectNativeJsonValueForTransport({ ...resolved, ...(softwarePlan ? { softwarePlan } : {}) }),
      executeAdmittedAction: async ({ context }) => {
        const execute = async (context: ActionExecutorContext): Promise<ActionExecuteResult> => {
        let knownSessionId: string | undefined;
        let contentFailure: { error: unknown } | undefined;
        let acceptedInstance: BotTemplateInstance | undefined;
        const resourceIds: string[] = [];
        try {
          const invoke = async (action: typeof children[number]['action'], role: string, value: unknown,
            invocationServices?: Parameters<NonNullable<typeof context.hostReviewedChild>['invoke']>[0]['invocationServices']) => {
            context.signal?.throwIfAborted();
            if (!context.hostReviewedChild) return fail('admission_unavailable');
            const result = await context.hostReviewedChild.invoke({ action, role, input: projectNativeJsonValueForTransport(value),
              ...(invocationServices ? { invocationServices } : {}) });
            if (!result.ok) throw result;
            const failed = readActionFailureEnvelope(result.result);
            if (failed) throw failed;
            return result.result;
          };
          let petOutcome: BotTemplatePetOutcomeV1 | undefined;
          let birthInput = spawnInput;
          if (selectedPet) {
            let execution;
            try {
              if (!context.hostReviewedChild) return fail('admission_unavailable');
              execution = await context.hostReviewedChild.invoke({ action: PET_IMPORT_ACTION_ID_V1, role: 'template_pet',
                input: projectNativeJsonValueForTransport({ source: selectedPet.source }) });
            } catch (error) { context.signal?.throwIfAborted(); execution = failure(error); }
            const outcome = readPetImportOutcomeV1(execution);
            if (outcome?.kind === 'added') {
              const { pet } = outcome;
              petOutcome = outcome;
              birthInput = { ...spawnInput, identity: { ...spawnInput.identity, botFace: { ...selectedFace,
                pet: createAccountPetReferenceV1(pet) } } };
            } else petOutcome = outcome ?? { kind: 'could_not_add', errorCode: 'invalid_action_output' };
          }
          const result = await invoke('session.spawn_new', 'create_bot', birthInput, { sessionCreation: {
            hostOnboarding: { templateName: content.identity.name, templateVersion: resolved.release.version,
              ...(resolved.presentation?.ownerDisplayName ? { authorDisplayName: resolved.presentation.ownerDisplayName } : {}),
              ...(content.firstTask === undefined ? {} : { firstTask: content.firstTask }) },
            beforeLaunch: async birth => {
              try {
              knownSessionId = birth.sessionId;
              const ref = { serverId, sessionId: birth.sessionId };
              context.operationProgress?.update({ phase: 'content' });
              if (birth.disposition === 'rejoined') {
                const snapshot = await recipient.readSession(ref, context);
                const existing = readBotTemplateInstance(readRecord(snapshot.metadata.work).templateInstance);
                if (existing) {
                  if (existing.acceptedVersion !== resolved.release.version || !sameStrictJsonValue(existing.source, resolved.source)) return fail('creation_conflict');
                  acceptedInstance = existing; return;
                }
              }
              const instructions = readRecord(await invoke('prompt_doc.create', 'create_instructions', {
                title: `${spawnInput.title} instructions`, markdown: content.instructions.markdown,
              }));
              if (typeof instructions.artifactId !== 'string') return fail('invalid_action_output');
              resourceIds.push(instructions.artifactId);
              // Fresh birth adds one absent entry. The context owner can preserve
              // concurrent metadata changes while refusing an existing entry.
              const birthRevision = birth.metadataRevision;
              const initializeInstructions = birth.disposition === 'created' && birthRevision !== undefined
                && !birthInput.promptStack?.some(entry => entry.id === SESSION_INSTRUCTIONS_CONTEXT_ENTRY_ID_V1);
              const expectedMetadataRevision = initializeInstructions
                ? birthRevision : (await recipient.readSession(ref, context)).revision;
              const attached = readRecord(await invoke('session.instructions.set', 'attach_instructions', { ...ref,
                expectedMetadataRevision, ref: { kind: 'doc', serverId, artifactId: instructions.artifactId },
              }, initializeInstructions ? { templateInstructionsSessionId: birth.sessionId } : undefined));
              let memoryTarget: { ref: NonNullable<ReturnType<typeof MemoryMutationResultV1Schema.parse>['ref']>;
                expectedRevision: NonNullable<ReturnType<typeof MemoryMutationResultV1Schema.parse>['revision']> } | undefined;
              for (const rule of content.memoryRules) {
                if (!memoryTarget && typeof attached.version !== 'number') return fail('invalid_action_output');
                const remembered = MemoryMutationResultV1Schema.parse(await invoke('memory.remember', `memory:${rule.key}`, {
                  ...(memoryTarget ?? { sessionRef: ref, expectedMetadataRevision: attached.version }),
                  text: rule.text, ...(rule.topic === undefined ? {} : { topic: rule.topic }),
                }));
                resourceIds.push(remembered.artifactId);
                if (remembered.attachment === 'conflict' || remembered.attachmentFailure) return fail('memory_target_unavailable');
                if (remembered.ref && remembered.revision) memoryTarget = { ref: remembered.ref, expectedRevision: remembered.revision };
                else if (content.memoryRules.at(-1) !== rule) return fail('invalid_action_output');
              }
              const skillIds: Record<string, string> = {};
              for (const skill of content.skills) {
                const entry = skill.entries.find(file => file.path === 'SKILL.md');
                const name = entry && readSkillFrontmatterV1(new TextDecoder().decode(decodeBase64(entry.contentBase64, 'base64'))).name;
                if (!name) return fail('invalid_skill_name');
                const created = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.create'].parse(await invoke('skills.create', `skill:${skill.key}`,
                  { name, files: skill.entries }, { templateSkillSessionId: birth.sessionId }));
                resourceIds.push(created.skillId);
                if (created.inclusion?.ok === false) return fail(created.inclusion.code);
                if (created.incomplete || created.includedInSessionId !== birth.sessionId) return fail('invalid_action_output');
                skillIds[skill.key] = created.skillId;
              }
              const mcpServerIds = await applyBotTemplateMcpSetupV1({ mcp: setup.mcp, sessionId: birth.sessionId,
                invoke, randomId: port.randomId, nowMs: port.nowMs ?? Date.now,
                onCreated: ids => { resourceIds.push(...Object.values(ids)); } });
              if (setupApply) {
                context.operationProgress?.update({ phase: 'setup' });
                const receipt = MachineSetupApplyResultV1Schema.parse(await invoke('machines.setup.apply', BOT_TEMPLATE_SETUP_APPLY_ROLE_V1, setupApply));
                const setupFailure = await waitForMachineSetupOperationV1(receipt.operationId, request => invoke(
                  'action.operations.get', 'template_setup_wait', { ...request, serverId, machineId: setupApply.machineId }));
                if (setupFailure) throw setupFailure;
              }
              const baseId = port.randomId();
              const envelope = { v: 1 as const, state: 'released' as const, release: resolved.release };
              await port.artifacts.create({ artifactId: baseId, header: projectBotTemplateArtifactHeaderV1(envelope),
                body: JSON.stringify(envelope), savedBy: null, signal: context.signal });
              resourceIds.push(baseId);
              const instanceFields = { acceptedVersion: resolved.release.version,
                acceptedBase: { serverId, artifactId: baseId }, skillIds, mcpServerIds,
                ...postBirthNeeds, follow: true };
              const instance: BotTemplateInstance = resolved.source.kind === 'registry'
                ? { v: 2, source: resolved.source, ...instanceFields }
                : { v: 1, source: resolved.source, ...instanceFields };
              acceptedInstance = instance;
              await recipient.writeInstance(ref, instance, context);
              } catch (error) {
                // Ordinary creation may project callback rejection to its spawn result; retain the content failure for this parent.
                contentFailure = { error };
                throw error;
              }
            },
          } });
          if (contentFailure) throw contentFailure.error;
          if (readRecord(result).type === 'success' && readRecord(readRecord(result).initialInput).status === 'notRequested'
            && knownSessionId && acceptedInstance)
            await bestEffortReportBotTemplateAcceptedVersionV1(recipient, { instance: acceptedInstance, copyId: knownSessionId }, context);
          return { ok: true, result: petOutcome && readRecord(result).type === 'success' ? { ...readRecord(result), petOutcome } : result };
        } catch (error) {
          const refused = failure(contentFailure?.error ?? error);
          return { ...refused, ...(knownSessionId ? { details: { sessionId: knownSessionId, resourceIds } } : {}) };
        }
        };
        const runOperation = context.runActionOperation ?? request.context.runActionOperation;
        return runOperation ? runOperation({ actionId: 'template.instantiate', input, context, execute }) : execute(context);
      } };
  } catch (error) { return failure(error); }
}
