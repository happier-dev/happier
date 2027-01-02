import { PET_IMPORT_ACTION_ID_V1 } from '../../actions/actionIdsPetsV1.js';
import { derivePrivateArtifactSourceIdV1 } from '../../artifacts/idScope.js';
import { readPetImportOutcomeV1 } from '../../pets/importActionV1.js';
import { createAccountPetReferenceV1 } from '../../pets/selection.js';
import { projectBotTemplateFaceV1 } from './botTemplateV1.js';
import type { ActionExecutorContext, ActionExecutorDeps, ActionExecuteFailure, ActionExecuteResult, HostReviewedChildrenPreparationV1, HostReviewedChildrenPreparationRequestV1 } from '../../actions/executor/types.js';
import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { isDeferredApprovalResult, normalizeActionExecutorThrownError } from '../../actions/executor/resultProjection.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '../../json/strictJsonValue.js';
import { readActionFailureEnvelope } from '../../actions/executor/actionFailureEnvelope.js';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } from '../../prompts/library/skills/skillActionSchemasV1.js';
import { MemorySemanticMutationResultV1Schema, type MemoryMutationResultV1 } from '../../prompts/library/memoryActionsV1.js';
import { readSkillFrontmatterV1 } from '../../prompts/library/skills/skillLibraryItemV1.js';
import { decodeBase64 } from '../../crypto/base64.js';
import { admitSessionSpawnNewTargetedAuthoringInputV2, SessionSpawnNewMachineActionInputV2Schema } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { needsEnrolledSessionProjectFilesOpenV1, sessionProjectFilesOpenChildrenV1 } from '../../sessions/creation/sessionProjectFilesOpenV1.js';
import { readBotTemplateInstance, type BotTemplateInstance } from './templateInstanceV1.js';
import { projectBotTemplateArtifactHeaderV1 } from './botTemplateV1.js';
import { setSessionCapabilitySelectionItemV1 } from '../../reach/sessionCapabilitySelectionV1.js';
import { numberSessionPresetName } from '../../profiles/v2/schema.js';
import { BotTemplateInstantiateInputV1Schema, type BotTemplatePreviewResultV1, type BotTemplatePetOutcomeV1,
  type BotTemplateSavedSetupV1 } from './botTemplateActionsV1.js';
import type { BotTemplateOperationPortV1 } from './botTemplateOperations.js';
import { computeBotTemplateStarterSetupDigestV1, projectBotTemplateInitialTriggersV1, projectBotTemplatePostBirthNeedsV1, prepareBotTemplateSetupV1, applyBotTemplateMcpSetupV1, buildBotTemplateMachineSetupPlanInputV1 } from './templateSetupV1.js';
import { bestEffortReportBotTemplateAcceptedVersionV1 } from './templateAcceptedVersionsV1.js';
import type { BotTemplateAcceptedVersionReporterV1 } from './templateAcceptedVersionsV1.js';
import { MachineSetupPlanResultV1Schema, MachineSetupApplyResultV1Schema, machineSetupApplyTargetFromPlanV1,
  buildMachineSetupTargetApplyInput, waitForMachineSetupOperationV1 } from '../../machines/managed/actionsV1.js';
import { BOT_TEMPLATE_SETUP_APPLY_ROLE_V1 } from './botTemplateActionIdsV1.js';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '../../profiles/profileActionsV1.js';
import { RoleActionOutputSchemasV1 } from '../../prompts/roles/roleActionsV1.js';
import { replaceRoleInlineInstructionsV1 } from '../../prompts/roles/roleInstructionsV1.js';

import type { LeveledSettingChoicesV1 } from '../../teams/leveledSettingChoicesV1.js';

export type BotTemplateRecipientPortV1 = BotTemplateAcceptedVersionReporterV1 & Readonly<{
  readSession(ref: Readonly<{ serverId: string; sessionId: string }>, context: ActionExecutorContext): Promise<Readonly<{
    metadata: Readonly<Record<string, unknown>>; revision: number;
    executionTarget?: Readonly<{ machineId: string; agentId: string }>;
  }>>;
  allocateLibraryArtifactId?: NonNullable<ActionExecutorDeps['allocateLibraryArtifactId']>;
  /** Throws the start's own refusal when the computer will not take it, so nothing is saved for a Bot that can't start. */
  requireStartTarget?(target: Readonly<{ serverId: string; machineId: string }>, context: ActionExecutorContext): Promise<void>;
  /** The registered private field writer preserves concurrent Session fields and expects an absent instance. */
  writeInstance(ref: Readonly<{ serverId: string; sessionId: string }>, instance: BotTemplateInstance,
    context: ActionExecutorContext, settings?: LeveledSettingChoicesV1): Promise<void>;
  updateInstance?(ref: Readonly<{ serverId: string; sessionId: string }>, instance: BotTemplateInstance,
    expectedInstance: BotTemplateInstance, context: ActionExecutorContext): Promise<void>;
  content?: Pick<ActionExecutorDeps, 'skillActionExecute' | 'skillsRead'>;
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
    const preparedFirstInput = request.context.botTemplatePreparedFirstInput;
    if (preparedFirstInput && !input.personWillSendFirstInput) return fail('invalid_request');
    const { executionTarget } = admitSessionSpawnNewTargetedAuthoringInputV2(creation);
    if (!creation.creationKey || creation.environmentVariables !== undefined || creation.initialInput || creation.initialTriggers?.length || creation.sourceContext
      || creation.discussionParticipant || creation.attestedContext
      || creation.agentSessionStartupInstructionsV1) return fail('invalid_request');
    const { content } = resolved.release;
    if (content.memoryRules.length && creation.promptStack?.some(entry => entry.id === 'session.memory')) return fail('invalid_request');
    const setup = prepareBotTemplateSetupV1(content.needs, input.setup, input.leaveRequiredNeedsOpen);
    if (preparedFirstInput && setup.machineSetup) return fail('target_unavailable');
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
    const { context: caller } = request;
    const origin = caller.approvedActionReplay?.origin;
    const accountId = origin?.accountId ?? caller.expectedAccountId ?? caller.runtimeAccountId ?? fail('not_authenticated');
    const actor = origin?.caller ?? caller.actionCaller;
    const copyIdentity = [caller.serverIdentityId ?? serverId, accountId, actor, creation.creationKey];
    const allocateCopy = (kind: 'bot-copy-role' | 'bot-copy-preset') => {
      const source = JSON.stringify([kind, ...copyIdentity]);
      return port.recipient?.allocateLibraryArtifactId?.(caller, source) ?? derivePrivateArtifactSourceIdV1(source, null);
    };
    const [roleId, newPresetId] = await Promise.all([
      input.savedSetup?.roleId ?? allocateCopy('bot-copy-role'), allocateCopy('bot-copy-preset'),
    ]);
    let presetId = input.savedSetup?.presetId ?? newPresetId;
    if (input.savedSetup && presetId !== newPresetId && !origin) {
      const invoke = request.invokeChild ?? fail('admission_unavailable');
      const result = await invoke({ action: 'launch_profiles.read', role: 'template_preset_recovery', input: { id: presetId } });
      if (!result.ok || isDeferredApprovalResult(result)) return result;
      const existing = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(result.result);
      // A deleted Preset still has a Home tombstone. A replacement needs the fresh launch's id.
      if (existing.status === 'invalid' && existing.reason === 'profile-not-found') presetId = newPresetId;
      else if (existing.status !== 'present') return fail(existing.status === 'conflict' ? 'currentness_conflict' : existing.reason);
    }
    const templateRole = content.startsAs.role;
    const roleInput = { roleId, role: input.instructions === undefined ? templateRole : {
      ...templateRole, instructions: replaceRoleInlineInstructionsV1(templateRole.instructions, input.instructions),
    } };
    const roleAddress = { roleId };
    const presetInput = { expectedRevision: 'absent' as const, profile: {
      ...content.startsAs.preset, id: presetId,
      name: input.name?.trim() ?? content.startsAs.preset.name, startsAs: { kind: 'role' as const, roleId: roleInput.roleId },
    } };
    const presetAddress = { id: presetInput.profile.id };
    const selectedPet = content.pet && input.setup?.pet !== false ? content.pet : undefined;
    const selectedFace = input.face ?? (content.identity.face ? projectBotTemplateFaceV1(content.identity.face) : undefined);
    const initialTriggers = projectBotTemplateInitialTriggersV1(content.pausedWorkflows);
    const postBirthNeeds = projectBotTemplatePostBirthNeedsV1(content.needs, content.pausedWorkflows);
    const spawnInput = SessionSpawnNewMachineActionInputV2Schema.parse({ ...creationSelection, profileId: presetInput.profile.id,
      ...(!preparedFirstInput && initialTriggers.length ? { initialTriggers } : {}),
      ...(setup.connectedServices ? { connectedServices: { ...setup.connectedServices, bindingsByServiceId: {
        ...creationSelection.connectedServices?.bindingsByServiceId, ...setup.connectedServices.bindingsByServiceId,
      } } } : {}),
      title: input.name ?? content.identity.name,
      identity: { bot: { kind: 'bot' }, createdAsBot: true, ...(selectedFace ? { botFace: selectedFace } : {}),
        ...(creation.identity?.skipMemoryUpkeep ? { skipMemoryUpkeep: true } : {}) } });
    // The start names the pet, memory and Skills this Copy makes first; everything else of it is known now.
    const { identity: _identity, promptStack: _promptStack, capabilitySelection: _capabilitySelection, ...knownSpawnInput } = spawnInput;
    const children: HostReviewedChildrenPreparationV1['children'] = [
      { action: 'session.spawn_new', role: 'create_bot', ...(selectedPet || content.memoryRules.length || content.startsAs.skills.length
        ? { scopeInput: readRecord(projectNativeJsonValueForTransport(knownSpawnInput)) as Record<string, JsonValue> }
        : { input: projectNativeJsonValueForTransport(spawnInput) }) },
      ...(spawnInput.executionTarget
        && needsEnrolledSessionProjectFilesOpenV1({ placement: spawnInput.sessionPlacement, executionTarget: spawnInput.executionTarget,
          directory: spawnInput.directory })
        ? sessionProjectFilesOpenChildrenV1(spawnInput) : []),
      ...(selectedPet ? [{ action: PET_IMPORT_ACTION_ID_V1, role: 'template_pet', input: projectNativeJsonValueForTransport({ source: selectedPet.source }) }] : []),
      { action: 'roles.create', role: 'template_role', input: projectNativeJsonValueForTransport(roleInput) },
      { action: 'launch_profiles.create', role: 'template_preset' },
      { action: 'roles.get', role: 'template_role_recovery', input: roleAddress },
      ...(input.savedSetup && input.instructions !== undefined ? [{
        action: 'roles.update' as const, role: 'template_role_instructions',
        scopeInput: { roleId, role: projectNativeJsonValueForTransport(roleInput.role) },
      }] : []),
      { action: 'launch_profiles.read', role: 'template_preset_recovery', input: presetAddress },
      ...content.memoryRules.map(rule => ({ action: 'memory.remember' as const, role: `memory:${rule.key}` })),
      ...content.startsAs.skills.map(skill => ({ action: 'skills.create' as const, role: `skill:${skill.key}` })),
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
    return { input: { ...input, ...(resolved.revision ? { expectedRevision: resolved.revision } : {}),
      ...(input.savedSetup ? { savedSetup: { roleId, presetId } } : {}) },
      children, ...(spawnInput.sessionPlacement?.kind === 'preset' ? { newComputerRole: 'acquire-session-sandbox' } : {}),
      approvalPreview: projectNativeJsonValueForTransport({ ...resolved, ...(softwarePlan ? { softwarePlan } : {}) }),
      executeAdmittedAction: async ({ context }) => {
        const execute = async (context: ActionExecutorContext): Promise<ActionExecuteResult> => {
        let knownSessionId: string | undefined;
        let savedSetup: BotTemplateSavedSetupV1 | undefined;
        let starting = false;
        let contentFailure: { error: unknown } | undefined;
        let acceptedInstance: BotTemplateInstance | undefined;
        const resourceIds: string[] = [];
        try {
          const invokeRaw = async (action: typeof children[number]['action'], role: string, value: unknown,
            invocationServices?: Parameters<NonNullable<typeof context.hostReviewedChild>['invoke']>[0]['invocationServices']) => {
            context.signal?.throwIfAborted();
            if (!context.hostReviewedChild) return fail('admission_unavailable');
            const result = await context.hostReviewedChild.invoke({ action, role, input: projectNativeJsonValueForTransport(value),
              ...(invocationServices ? { invocationServices } : {}) });
            if (!result.ok) throw result;
            return result.result;
          };
          const invoke = async (...request: Parameters<typeof invokeRaw>) => {
            const result = await invokeRaw(...request);
            const failed = readActionFailureEnvelope(result);
            if (failed) throw failed;
            return result;
          };
          await recipient.requireStartTarget?.({ serverId, machineId: executionTarget.machineId }, context);
          const sameRole = (role: typeof roleInput.role) => sameStrictJsonValue(role, roleInput.role, { omitUndefinedObjectMembers: true });
          const readSavedRole = async () =>
            RoleActionOutputSchemasV1['roles.get'].parse(await invoke('roles.get', 'template_role_recovery', roleAddress));
          let role: ReturnType<typeof RoleActionOutputSchemasV1['roles.create']['parse']>;
          if (input.savedSetup && input.instructions !== undefined) {
            const existing = await readSavedRole();
            if (existing.shared || !existing.revision || existing.roleId !== roleId) return fail('currentness_conflict');
            if (sameRole(existing.role)) {
              role = { roleId: existing.roleId, revision: existing.revision };
            } else {
              const proposed = { ...existing.role, instructions: replaceRoleInlineInstructionsV1(existing.role.instructions, input.instructions) };
              if (!sameRole(proposed)) return fail('currentness_conflict');
              role = RoleActionOutputSchemasV1['roles.update'].parse(await invoke('roles.update', 'template_role_instructions', {
                ...roleInput, expectedRevision: existing.revision,
              }));
            }
          } else {
            try {
              role = RoleActionOutputSchemasV1['roles.create'].parse(await invoke('roles.create', 'template_role', roleInput));
              resourceIds.push(role.roleId);
            } catch (error) {
              if (failure(error).errorCode !== 'currentness_conflict') throw error;
              const existing = await readSavedRole();
              if (existing.shared || !existing.revision || !sameRole(existing.role)) throw error;
              role = { roleId: existing.roleId, revision: existing.revision };
            }
          }
          if (role.roleId !== roleInput.roleId) return fail('invalid_action_output');
          const createPreset = async (name: string) => PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.create'].parse(
            await invoke('launch_profiles.create', 'template_preset', { ...presetInput, profile: { ...presetInput.profile, name } }));
          let savedPreset = await createPreset(presetInput.profile.name);
          // Each Bot keeps its own Preset, so another one from the same template takes the next free name.
          for (let copy = 2; savedPreset.status === 'invalid' && savedPreset.reason === 'duplicate-name'; copy += 1) {
            savedPreset = await createPreset(numberSessionPresetName(presetInput.profile.name, copy));
          }
          let preset: { id: string; revision: number };
          if (savedPreset.status === 'conflict') {
            const existing = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(
              await invoke('launch_profiles.read', 'template_preset_recovery', presetAddress));
            if (existing.status !== 'present') return fail(existing.status === 'conflict' ? 'currentness_conflict' : existing.reason);
            if (!('record' in existing) || existing.location.kind !== 'account_row' || existing.record.definition.kind !== 'inline'
              || !sameStrictJsonValue({ ...existing.record.definition.profile, name: presetInput.profile.name }, presetInput.profile, { omitUndefinedObjectMembers: true })) return fail('currentness_conflict');
            preset = { id: existing.record.id, revision: existing.revision };
          } else {
            if (savedPreset.status !== 'updated') return fail(savedPreset.reason);
            if (savedPreset.revision === undefined) return fail('invalid_action_output');
            preset = { id: savedPreset.id, revision: savedPreset.revision };
            resourceIds.push(preset.id);
          }
          if (preset.id !== presetAddress.id) return fail('invalid_action_output');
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
          savedSetup = { roleId: role.roleId, presetId: preset.id };
          context.operationProgress?.update({ phase: 'content' });
          // The Role stays the same when a refused Copy is tried again, so its memory and Skills do too.
          const copySource = (item: string) => ({ templateCopySource: JSON.stringify(['happier:bot-copy:v1', role.roleId, resolved.release.version, item]) });
          let memory: Required<Pick<MemoryMutationResultV1, 'ref' | 'revision'>> | undefined;
          for (const rule of content.memoryRules) {
            const role = `memory:${rule.key}`;
            const ruleInput = { text: rule.text, ...(rule.topic === undefined ? {} : { topic: rule.topic }) };
            let remembered = MemorySemanticMutationResultV1Schema.parse(await invokeRaw('memory.remember', role, {
              ...ruleInput, ...(memory ? { ref: memory.ref, expectedRevision: memory.revision } : {}),
            }, memory ? undefined : copySource('memory')));
            if (!remembered.ok) {
              // The refused Copy already saved this rule.
              if (remembered.candidates.some(candidate => candidate.match === 'exact')) continue;
              const { ref, revision } = remembered;
              // Copy already reviewed both rules. Keep their distinct instructions at the revision Memory returned.
              remembered = MemorySemanticMutationResultV1Schema.parse(await invokeRaw('memory.remember', role, {
                ...ruleInput, ref, expectedRevision: revision, duplicateChoice: { kind: 'keep_both', expectedRevision: revision },
              }));
              if (!remembered.ok) {
                throw readActionFailureEnvelope(remembered) ?? createActionExecuteFailureError({ ok: false, errorCode: remembered.errorCode, error: remembered.errorCode });
              }
            }
            const ref = remembered.ref ?? memory?.ref;
            if (!ref || !remembered.revision) return fail('invalid_action_output');
            if (!memory) resourceIds.push(remembered.artifactId);
            memory = { ref, revision: remembered.revision };
          }
          const skillIds: Record<string, string> = {};
          for (const skill of content.startsAs.skills) {
            const entry = skill.entries.find(file => file.path === 'SKILL.md');
            const name = entry && readSkillFrontmatterV1(new TextDecoder().decode(decodeBase64(entry.contentBase64, 'base64'))).name;
            if (!name) return fail('invalid_skill_name');
            const created = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.create'].parse(await invoke('skills.create', `skill:${skill.key}`,
              { name, files: skill.entries }, copySource(`skill:${skill.key}`)));
            resourceIds.push(created.skillId);
            skillIds[skill.key] = created.skillId;
          }
          if (memory) birthInput = { ...birthInput, promptStack: [...(birthInput.promptStack ?? []),
            { id: 'session.memory', ref: memory.ref, enabled: true, placement: 'system_append' }] };
          const newSkillIds = Object.values(skillIds);
          if (newSkillIds.length) birthInput = { ...birthInput, capabilitySelection: newSkillIds.reduce(
            (selection, id) => setSessionCapabilitySelectionItemV1(selection, 'skill', id, 'on'), birthInput.capabilitySelection ?? {}) };
          starting = true;
          const result = await invoke('session.spawn_new', 'create_bot', birthInput, { sessionCreation: {
            ...(preparedFirstInput ? { preparedFirstInput } : {}),
            ...(!input.personWillSendFirstInput ? {
              hostOnboarding: { ...(spawnInput.title ? { botName: spawnInput.title } : {}), templateName: content.identity.name, templateVersion: resolved.release.version,
                ...(resolved.presentation?.ownerDisplayName ? { authorDisplayName: resolved.presentation.ownerDisplayName } : {}),
                ...(content.firstTask === undefined ? {} : { firstTask: content.firstTask }) },
            } : {}),
            beforeLaunch: async birth => {
              try {
              knownSessionId = birth.sessionId;
              const ref = { serverId, sessionId: birth.sessionId };
              if (birth.disposition === 'rejoined') {
                const snapshot = await recipient.readSession(ref, context);
                const existing = readBotTemplateInstance(readRecord(snapshot.metadata.work).templateInstance);
                if (existing) {
                  if (existing.acceptedVersion !== resolved.release.version || !sameStrictJsonValue(existing.source, resolved.source)) return fail('creation_conflict');
                  acceptedInstance = existing; return;
                }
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
                acceptedBase: { serverId, artifactId: baseId },
                installedRole: { id: role.roleId, revision: role.revision },
                installedPreset: { id: preset.id, revision: preset.revision }, skillIds, mcpServerIds,
                ...postBirthNeeds,
                ...(initialTriggers.length && birth.preparedFirstInputLocalId
                  ? { starterSetup: { firstInputLocalId: birth.preparedFirstInputLocalId,
                    initialTriggersDigest: computeBotTemplateStarterSetupDigestV1(initialTriggers) } } : {}),
                follow: true };
              const instance: BotTemplateInstance = resolved.source.kind === 'registry'
                ? { v: 2, source: resolved.source, ...instanceFields }
                : { v: 1, source: resolved.source, ...instanceFields };
              acceptedInstance = instance;
              await recipient.writeInstance(ref, instance, context, content.startsAs.settings);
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
          if (knownSessionId) return { ...refused, details: { sessionId: knownSessionId, resourceIds } };
          if (savedSetup && (!starting || refused.effectAttempted === false)) return {
            ...refused, ...(resourceIds.length ? { effectAttempted: true } : {}),
            details: { savedSetup, ...(refused.details === undefined ? {} : { refusal: refused.details }) },
          };
          return refused;
        }
        };
        const runOperation = context.runActionOperation ?? request.context.runActionOperation;
        return runOperation ? runOperation({ actionId: 'template.instantiate', input, context, execute }) : execute(context);
      } };
  } catch (error) { return failure(error); }
}
