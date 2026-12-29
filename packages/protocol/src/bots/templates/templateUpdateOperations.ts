import type { ActionExecutorContext, ActionExecuteFailure, ActionExecuteResult, HostReviewedChildrenPreparationV1, HostReviewedChildrenPreparationRequestV1 } from '../../actions/executor/types.js';
import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { isDeferredApprovalResult, normalizeActionExecutorThrownError } from '../../actions/executor/resultProjection.js';
import { readActionFailureEnvelope } from '../../actions/executor/actionFailureEnvelope.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { compareThreeWayTextV1, resolveThreeWayTextV1 } from '../../diff/threeWayText.js';
import { RoleActionOutputSchemasV1 } from '../../prompts/roles/roleActionsV1.js';
import { readRoleInlineInstructionsV1, replaceRoleInlineInstructionsV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '../../profiles/profileActionsV1.js';
import { LaunchProfileActionBodyV1Schema } from '../../profiles/v2/schema.js';
import { readSessionCapabilitySelectionFromMetadataV1 } from '../../reach/sessionCapabilityMetadataV1.js';
import { readSessionCapabilityOverrideV1 } from '../../reach/sessionCapabilitySelectionV1.js';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1, SkillInstallAcknowledgedEffectsV1Schema } from '../../prompts/library/skills/skillActionSchemasV1.js';
import { compareSkillUpdateFilesV1 } from '../../prompts/library/skills/skillUpdateFilesV1.js';
import { decodeBase64 } from '../../crypto/base64.js';
import { readSkillFrontmatterV1 } from '../../prompts/library/skills/skillLibraryItemV1.js';
import { ConnectedServiceBindingsV2IngressSchema } from '../../connect/connectedServiceBindings.js';
import { MachineSetupPlanResultV1Schema, MachineSetupApplyResultV1Schema, machineSetupApplyTargetFromPlanV1,
  buildMachineSetupTargetApplyInput, waitForMachineSetupOperationV1 } from '../../machines/managed/actionsV1.js';
import { BotTemplateUpdateApplyInputV1Schema, BotTemplateUpdateDiffInputV1Schema, BotTemplateUpdateDiffResultV1Schema,
  BotTemplateUpdateSkipInputV1Schema, BotTemplateFollowStopInputV1Schema, readBotTemplateUpdateOfferV1,
  type BotTemplateUpdateDiffResultV1 } from './templateUpdateActionsV1.js';
import { readBotTemplateInstance, type BotTemplateInstance } from './templateInstanceV1.js';
import type { BotTemplatePreviewResultV1 } from './botTemplateActionsV1.js';
import { listBotTemplateNeedNamesV1, readBotTemplateArtifactV1, projectBotTemplateArtifactHeaderV1, type BotTemplateReleaseV1 } from './botTemplateV1.js';
import type { BotTemplateOperationPortV1 } from './botTemplateOperations.js';
import { projectBotTemplatePostBirthNeedsV1, applyBotTemplateMcpSetupV1, prepareBotTemplateSetupV1, buildBotTemplateMachineSetupPlanInputV1 } from './templateSetupV1.js';
import { bestEffortReportBotTemplateAcceptedVersionV1 } from './templateAcceptedVersionsV1.js';
import { BOT_TEMPLATE_SETUP_APPLY_ROLE_V1 } from './botTemplateActionIdsV1.js';
import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1 } from '../../actions/actionIds.js';

const fail = (code: string, message = code): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: message }); };
function failure(error: unknown): ActionExecuteFailure {
  const observed = readActionFailureEnvelope(error);
  if (observed) return observed;
  return { ok: false, ...normalizeActionExecutorThrownError(error) };
}
async function readInstance(port: BotTemplateOperationPortV1, ref: { serverId: string; sessionId: string }, context: ActionExecutorContext) {
  const recipient = port.recipient ?? fail('unsupported_action');
  const snapshot = await recipient.readSession(ref, context);
  const instance = readBotTemplateInstance(readRecord(snapshot.metadata.work).templateInstance) ?? fail('template_instance_unavailable');
  return { recipient, snapshot, instance };
}
function changedNeeds(base: BotTemplateReleaseV1, upstream: BotTemplateReleaseV1): BotTemplateReleaseV1['content']['needs'] {
  const changed = <T extends { key: string }>(before: readonly T[], next: readonly T[]) => {
    const byKey = new Map(before.map(need => [need.key, need]));
    return next.filter(need => !sameStrictJsonValue(byKey.get(need.key), need));
  };
  return { software: changed(base.content.needs.software, upstream.content.needs.software),
    connectedAccounts: changed(base.content.needs.connectedAccounts, upstream.content.needs.connectedAccounts),
    mcpServers: changed(base.content.needs.mcpServers, upstream.content.needs.mcpServers),
    ...(upstream.content.needs.channels ? { channels: changed(base.content.needs.channels ?? [], upstream.content.needs.channels) } : {}) };
}

type StartRead = (child: { action: 'roles.get' | 'launch_profiles.read'; role: string; input: { roleId: string } | { id: string } }) =>
  Promise<ActionExecuteResult>;
type FieldChange = BotTemplateUpdateDiffResultV1['startsAs']['preset']['fields'][number];

function compareStartFields<T extends Record<string, unknown>>(base: T, mine: T, offered: T, excluded: readonly (keyof T)[]) {
  const keys = new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(offered)]);
  const merged: T = { ...mine };
  const fields: FieldChange[] = [];
  for (const key of keys as Set<keyof T & string>) {
    if (excluded.includes(key)) continue;
    const localChanged = !sameStrictJsonValue(mine[key], base[key]);
    const offeredChanged = !sameStrictJsonValue(offered[key], base[key]);
    if (!localChanged && !offeredChanged) continue;
    if (!localChanged) {
      if (key in offered) merged[key] = offered[key];
      else delete merged[key];
      fields.push({ field: key, choice: 'offered' });
    } else {
      fields.push({ field: key, choice: !offeredChanged ? 'mine'
        : sameStrictJsonValue(mine[key], offered[key]) ? 'same' : 'conflict' });
    }
  }
  return { merged, fields };
}

async function openedStartResource(invoke: StartRead, child: Parameters<StartRead>[0]): Promise<unknown> {
  const result = await invoke(child);
  if (!result.ok) throw result;
  if (isDeferredApprovalResult(result)) return fail('approval_required');
  return result.result;
}

/** A demanded review opens the accepted release and the recipient's bound resources. */
async function prepareUpdateReview(port: BotTemplateOperationPortV1, input: unknown, context: ActionExecutorContext,
  resolve: (source: BotTemplateInstance['source'], context: ActionExecutorContext) => Promise<BotTemplatePreviewResultV1>,
  invoke?: StartRead, opened?: Awaited<ReturnType<typeof readInstance>>) {
  const { sessionRef } = BotTemplateUpdateDiffInputV1Schema.parse(input);
  const { recipient, snapshot, instance } = opened ?? await readInstance(port, sessionRef, context);
  const stored = await port.artifacts.read(instance.acceptedBase.artifactId, { signal: context.signal });
  const accepted = stored ? readBotTemplateArtifactV1(stored) : null;
  if (!accepted || accepted.state !== 'released' || accepted.release.version !== instance.acceptedVersion) return fail('template_base_unavailable');
  const upstream = await resolve(instance.source, context);
  const read = invoke ?? fail('admission_unavailable');
  const role = RoleActionOutputSchemasV1['roles.get'].parse(await openedStartResource(read, {
    action: 'roles.get', role: 'template_role_read', input: { roleId: instance.installedRole.id },
  }));
  if (role.shared || !role.revision) return fail('role_read_only');
  const preset = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(await openedStartResource(read, {
    action: 'launch_profiles.read', role: 'template_preset_read', input: { id: instance.installedPreset.id },
  }));
  if (preset.status !== 'present') return fail(preset.status === 'conflict' ? 'currentness_conflict' : preset.reason);
  if (!('record' in preset) || preset.location.kind !== 'account_row' || preset.record.definition.kind !== 'inline') return fail('read-only');
  const localPreset = LaunchProfileActionBodyV1Schema.safeParse(preset.record.definition.profile);
  if (!localPreset.success) return fail('invalid-definition');

  const baseStart = accepted.release.content.startsAs;
  const offeredStart = upstream.release.content.startsAs;
  const roleFields = compareStartFields(baseStart.role, role.role, offeredStart.role, ['instructions']);
  const presetFields = compareStartFields(baseStart.preset, localPreset.data, offeredStart.preset, ['id', 'createdAt', 'updatedAt', 'startsAs']);
  const comparison = compareThreeWayTextV1(readRoleInlineInstructionsV1(baseStart.role.instructions),
    readRoleInlineInstructionsV1(role.role.instructions), readRoleInlineInstructionsV1(offeredStart.role.instructions));
  const startsAs = {
    role: { id: role.roleId, name: role.role.name, revision: role.revision, fields: roleFields.fields, comparison },
    preset: { id: preset.record.id, name: localPreset.data.name, revision: preset.revision, fields: presetFields.fields },
  };

  const baseSkills = new Map(baseStart.skills.map(skill => [skill.key, skill]));
  const nextSkills = new Map(offeredStart.skills.map(skill => [skill.key, skill]));
  const keys = [...new Set([...baseSkills.keys(), ...nextSkills.keys()])];
  const skills: BotTemplateUpdateDiffResultV1['skills'] = [];
  const capabilitySelection = readSessionCapabilitySelectionFromMetadataV1(snapshot.metadata);
  for (const key of keys) {
    const before = baseSkills.get(key); const next = nextSkills.get(key); const skillId = instance.skillIds[key];
    const title = next?.title ?? before!.title;
    if (skillId && readSessionCapabilityOverrideV1(capabilitySelection, 'skill', skillId) === 'off') {
      skills.push({ key, title, status: 'deleted', canTake: Boolean(next), files: compareSkillUpdateFilesV1([], next?.entries ?? [], before?.entries ?? []) });
      continue;
    }
    if (!skillId) {
      skills.push({ key, title, status: before ? 'deleted' : 'added', canTake: Boolean(next), files: compareSkillUpdateFilesV1([], next?.entries ?? [], before?.entries ?? []) });
      continue;
    }
    const execute = recipient.content?.skillActionExecute ?? fail('unsupported_action');
    const diff = await execute({ actionId: 'skills.updates.diff', input: { skillId,
      candidate: { baseFiles: before?.entries ?? [], files: next?.entries ?? [] } }, context });
    const refused = readActionFailureEnvelope(diff); if (refused) throw refused;
    const raw = readRecord(diff);
    if (raw.ok === false && raw.code === 'not_found') {
      skills.push({ key, title, status: 'deleted', canTake: Boolean(next), files: compareSkillUpdateFilesV1([], next?.entries ?? [], before?.entries ?? []) });
      continue;
    }
    if (raw.ok === false) return fail(typeof raw.code === 'string' ? raw.code : 'skill_content_unavailable');
    const result = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.updates.diff'].parse(diff);
    skills.push({ key, title, skillId, revision: result.revision, canTake: Boolean(next), status: next ? 'existing' : 'removed', files: result.files });
  }
  const previousContent = accepted.release.content;
  const previousNeeds = listBotTemplateNeedNamesV1(previousContent.needs);
  const review = BotTemplateUpdateDiffResultV1Schema.parse({ sessionRef, metadataRevision: snapshot.revision, instance,
    ...(snapshot.executionTarget ? { executionTarget: snapshot.executionTarget } : {}),
    ...(snapshot.metadata.connectedServices ? { connectedServices: ConnectedServiceBindingsV2IngressSchema.parse(snapshot.metadata.connectedServices) } : {}),
    offer: readBotTemplateUpdateOfferV1(instance, upstream.release.version), upstream,
    acceptedSuggestions: { ...(accepted.release.content.firstTask === undefined ? {} : { firstTask: accepted.release.content.firstTask }),
      ...(previousContent.needs.channels === undefined ? {} : { channels: previousContent.needs.channels }),
      ...(previousNeeds.length === 0 ? {} : { needs: previousNeeds }),
      ...(previousContent.pausedWorkflows === undefined ? {} : { pausedWorkflows: previousContent.pausedWorkflows }),
      ...(previousContent.workedExample === undefined ? {} : { workedExample: previousContent.workedExample }) },
    startsAs, skills,
    needs: changedNeeds(accepted.release, upstream.release) });
  return { review, localRole: role.role, localPreset: localPreset.data, mergedRole: roleFields.merged, mergedPreset: presetFields.merged };
}

export async function readBotTemplateUpdateDiffV1(port: BotTemplateOperationPortV1, input: unknown, context: ActionExecutorContext,
  resolve: (source: BotTemplateInstance['source'], context: ActionExecutorContext) => Promise<BotTemplatePreviewResultV1>): Promise<BotTemplateUpdateDiffResultV1> {
  const execute = context.executeOrdinaryChildAction ?? fail('admission_unavailable');
  return (await prepareUpdateReview(port, input, context, resolve,
    child => execute(child.action, child.input))).review;
}

/** Private follow intent is a targeted CAS, with no release, content or credential reads. */
export async function mutateBotTemplateFollowV1(port: BotTemplateOperationPortV1, actionId: 'template.updates.skip' | 'template.follow.stop', input: unknown,
  context: ActionExecutorContext) {
  const skip = actionId === 'template.updates.skip' ? BotTemplateUpdateSkipInputV1Schema.parse(input) : undefined;
  const parsed = skip ?? BotTemplateFollowStopInputV1Schema.parse(input);
  const { recipient, instance } = await readInstance(port, parsed.sessionRef, context);
  const next: BotTemplateInstance = skip
    ? { ...instance, skippedVersion: skip.version }
    : { ...instance, follow: false };
  if (sameStrictJsonValue(instance, next)) return { instance, changed: false };
  if (!recipient.updateInstance) return fail('unsupported_action');
  await recipient.updateInstance(parsed.sessionRef, next, instance, context);
  return { instance: next, changed: true };
}

/** Admission captures one review; selected owner writes retain their existing revision checks. */
export async function prepareBotTemplateUpdateV1(port: BotTemplateOperationPortV1,
  request: HostReviewedChildrenPreparationRequestV1,
  resolve: (source: BotTemplateInstance['source'], context: ActionExecutorContext) => Promise<BotTemplatePreviewResultV1>): Promise<HostReviewedChildrenPreparationV1 | ActionExecuteResult> {
  try {
    const input = BotTemplateUpdateApplyInputV1Schema.parse(request.input);
    const opened = await readInstance(port, input.sessionRef, request.context);
    const start = await prepareUpdateReview(port, { sessionRef: input.sessionRef }, request.context, resolve, request.invokeChild, opened);
    const { review } = start;
    if (review.offer !== 'available' && review.offer !== 'skipped') return fail('version_mismatch');
    if (review.upstream.release.version !== input.expectedVersion
      || review.upstream.source.kind === 'artifact' && !input.expectedRevision
      || input.expectedRevision && !sameStrictJsonValue(input.expectedRevision, review.upstream.revision)) return fail('version_mismatch');
    const roleSelection = input.startsAs?.role;
    const presetSelection = input.startsAs?.preset;
    if (roleSelection && !sameStrictJsonValue(roleSelection.expectedRevision, review.startsAs.role.revision)
      || presetSelection && presetSelection.expectedRevision !== review.startsAs.preset.revision) return fail('revision_conflict');
    for (const [key, selection] of Object.entries(input.skills ?? {})) {
      const skill = review.skills.find(skill => skill.key === key) ?? fail('invalid_request');
      if (selection.choice === 'take' && !skill.canTake || selection.choice === 'remove' && skill.status !== 'removed') return fail('invalid_request');
      if (selection.expectedRevision && selection.expectedRevision !== skill.revision) return fail('revision_conflict');
      if (skill.skillId && (selection.choice === 'take' || selection.choice === 'remove') && !selection.expectedRevision) return fail('revision_conflict');
    }
    const createsSkill = (skill: BotTemplateUpdateDiffResultV1['skills'][number]) => skill.canTake && (skill.status === 'added' || skill.status === 'deleted');
    // What an earlier attempt saved belongs to the release it was reviewed for; a newer one uses only what it still offers.
    const recoveredSkillIds = Object.fromEntries(Object.entries(input.recovery?.skillIds ?? {})
      .filter(([key]) => review.skills.some(skill => skill.key === key && createsSkill(skill))));
    const storedBase = input.recovery?.acceptedBaseId
      ? await port.artifacts.read(input.recovery.acceptedBaseId, { signal: request.context.signal }) : null;
    const recoveredBase = storedBase?.access === 'owner' ? readBotTemplateArtifactV1(storedBase) : null;
    const recoveredBaseId = recoveredBase?.state === 'released' && sameStrictJsonValue(recoveredBase.release, review.upstream.release)
      ? input.recovery?.acceptedBaseId : undefined;
    const setup = prepareBotTemplateSetupV1(review.needs, input.setup);
    // The common setup owners are attached by the admitted host below; never silently ignore selected effects.
    if ((setup.machineSetup || setup.connectedServices) && !review.executionTarget) return fail('machine_target_unavailable');
    if (setup.machineSetup && !request.context.serverIdentityId) return fail('server_identity_unavailable');
    const setupTarget = review.executionTarget && request.context.serverIdentityId
      ? { homeId: request.context.serverIdentityId, machineId: review.executionTarget.machineId } : undefined;
    const planInput = setup.machineSetup && setupTarget ? buildBotTemplateMachineSetupPlanInputV1(setupTarget, setup.machineSetup) : undefined;
    let setupPlan: ReturnType<typeof MachineSetupPlanResultV1Schema.parse> | undefined;
    if (planInput) {
      const invoke = request.invokeChild ?? fail('admission_unavailable');
      const result = await invoke({ action: 'machines.setup.plan', role: 'template_setup_plan',
        input: projectNativeJsonValueForTransport(planInput) });
      if (!result.ok || isDeferredApprovalResult(result)) return result;
      setupPlan = MachineSetupPlanResultV1Schema.parse(result.result);
      if (!setupPlan.recipePlans) return fail('invalid_action_output');
    }
    const setupApply = setupPlan && setupTarget ? buildMachineSetupTargetApplyInput(machineSetupApplyTargetFromPlanV1(setupTarget, setupPlan)) : undefined;
    const recoveredMcpServerIds = Object.fromEntries(Object.entries(input.recovery?.mcpServerIds ?? {})
      .filter(([key]) => setup.mcp.some(item => item.key === key)));
    const children: HostReviewedChildrenPreparationV1['children'] = [
      ...(roleSelection ? [{ action: 'roles.update' as const, role: 'update_template_role' }] : []),
      ...(presetSelection ? [{ action: 'launch_profiles.save' as const, role: 'update_template_preset' }] : []),
      ...review.skills.flatMap((skill): HostReviewedChildrenPreparationV1['children'] => {
        const choice = input.skills?.[skill.key]?.choice;
        if (!choice || choice === 'skip' || choice === 'keep' || skill.status === 'deleted' && !skill.canTake) return [];
        if (createsSkill(skill)) return recoveredSkillIds[skill.key] ? [
          { action: 'skills.updates.diff' as const, role: `recover_skill_read:${skill.key}` },
          { action: 'skills.updates.apply' as const, role: `recover_skill_update:${skill.key}` },
          { action: 'session.capabilities.set' as const, role: `recover_skill:${skill.key}` },
        ] : [{ action: 'skills.create' as const, role: `skill:${skill.key}` }];
        if (skill.status === 'removed') return choice === 'remove' ? [{ action: 'session.capabilities.set' as const, role: `skill:${skill.key}` }] : [];
        return [{ action: 'skills.updates.apply' as const, role: `skill:${skill.key}` }];
      }),
      ...(input.takeIdentity ? [{ action: 'session.title.set' as const, role: 'update_title' }, { action: 'session.bot.face.set' as const, role: 'update_face' }] : []),
      ...(setup.mcp.length ? [{ action: 'mcp.servers.list' as const, role: 'template_mcp_catalog' },
        { action: 'mcp.servers.create' as const, role: 'create_template_mcp' },
        ...setup.mcp.filter(item => review.instance.mcpServerIds[item.key] || recoveredMcpServerIds[item.key])
          .map(item => ({ action: 'mcp.servers.update' as const, role: `update_template_mcp:${item.key}` })),
        ...setup.mcp.map(item => ({ action: 'session.capabilities.set' as const, role: `template_mcp:${item.key}` }))] : []),
      ...(setupApply ? [{ action: 'machines.setup.apply' as const, role: BOT_TEMPLATE_SETUP_APPLY_ROLE_V1, input: projectNativeJsonValueForTransport(setupApply) },
        { action: 'action.operations.get' as const, role: 'template_setup_wait' }] : []),
      ...(setup.connectedServices ? [{ action: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, role: 'template_accounts' }] : []),
    ];
    return { children, approvalPreview: projectNativeJsonValueForTransport({ ...review, ...(setupPlan ? { softwarePlan: setupPlan } : {}) }),
      executeAdmittedAction: async ({ context }) => {
      const execute = async (context: ActionExecutorContext): Promise<ActionExecuteResult> => {
        const applied: string[] = []; const kept: string[] = []; const resourceIds: string[] = [];
        const skillIds = { ...review.instance.skillIds, ...recoveredSkillIds };
        const mcpServerIds = { ...review.instance.mcpServerIds, ...recoveredMcpServerIds };
        const createdSkillIds = { ...recoveredSkillIds };
        const createdMcpServerIds = { ...recoveredMcpServerIds };
        let acceptedBaseId = recoveredBaseId;
        let installedRole = review.instance.installedRole;
        let installedPreset = review.instance.installedPreset;
        const remaining = [...(roleSelection ? ['role'] : []), ...(presetSelection ? ['preset'] : []), ...review.skills.map(skill => `skill:${skill.key}`),
          ...(input.takeIdentity ? ['identity'] : []), ...setup.mcp.map(item => `mcp:${item.key}`),
          ...(setup.machineSetup ? ['software'] : []), ...(setup.connectedServices ? ['accounts'] : []), 'settlement'];
        const invoke = async (action: HostReviewedChildrenPreparationV1['children'][number]['action'], role: string, value: unknown,
          invocationServices?: Parameters<NonNullable<ActionExecutorContext['hostReviewedChild']>['invoke']>[0]['invocationServices']) => {
          context.signal?.throwIfAborted(); if (!context.hostReviewedChild) return fail('admission_unavailable');
          const result = await context.hostReviewedChild.invoke({ action, role, input: projectNativeJsonValueForTransport(value), ...(invocationServices ? { invocationServices } : {}) });
          if (!result.ok) throw result;
          const refused = readActionFailureEnvelope(result.result); if (refused) throw refused;
          const raw = readRecord(result.result); if (raw.ok === false) return fail(typeof raw.code === 'string' ? raw.code : 'invalid_action_output');
          return result.result;
        };
        try {
          const { release } = review.upstream;
          if (setup.connectedServices && review.executionTarget) {
            context.operationProgress?.update({ phase: 'connections' });
            const { machineId, agentId } = review.executionTarget;
            await invoke(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, 'template_accounts', {
              ...input.sessionRef, machineId,
              routing: {
                agentId,
                bindings: { v: 2, bindingsByServiceId: { ...review.connectedServices?.bindingsByServiceId, ...setup.connectedServices.bindingsByServiceId } },
              },
            });
            applied.push('accounts'); remaining.splice(remaining.indexOf('accounts'), 1);
          }
          context.operationProgress?.update({ phase: 'content' });
          if (roleSelection) {
            const markdown = roleSelection.markdown ?? resolveThreeWayTextV1(review.startsAs.role.comparison, roleSelection.choices);
            const proposed = { ...start.mergedRole, instructions: replaceRoleInlineInstructionsV1(start.localRole.instructions, markdown) };
            if (sameStrictJsonValue(proposed, start.localRole, { omitUndefinedObjectMembers: true })) kept.push('role');
            else {
              const stored = RoleActionOutputSchemasV1['roles.update'].parse(await invoke('roles.update', 'update_template_role', {
                roleId: review.startsAs.role.id, expectedRevision: roleSelection.expectedRevision, role: proposed,
              }));
              installedRole = { id: stored.roleId, revision: stored.revision };
              applied.push('role');
            }
            remaining.splice(remaining.indexOf('role'), 1);
          }
          if (presetSelection) {
            if (sameStrictJsonValue(start.mergedPreset, start.localPreset, { omitUndefinedObjectMembers: true })) kept.push('preset');
            else {
              const stored = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.save'].parse(await invoke('launch_profiles.save', 'update_template_preset', {
                id: review.startsAs.preset.id, expectedRevision: presetSelection.expectedRevision, profile: start.mergedPreset,
              }));
              if (stored.status !== 'updated') {
                return fail(stored.status === 'conflict' ? 'currentness_conflict' : stored.reason,
                  'message' in stored ? stored.message : undefined);
              }
              if (stored.revision === undefined) return fail('invalid_action_output');
              installedPreset = { id: stored.id, revision: stored.revision };
              applied.push('preset');
            }
            remaining.splice(remaining.indexOf('preset'), 1);
          }
          for (const skill of review.skills) {
            const selection = input.skills?.[skill.key];
            const key = `skill:${skill.key}`;
            if (!selection || selection.choice === 'keep' || selection.choice === 'skip' || skill.status === 'deleted' && !skill.canTake
              || skill.status === 'removed' && selection?.choice !== 'remove') { kept.push(key); remaining.splice(remaining.indexOf(key), 1); continue; }
            const next = release.content.startsAs.skills.find(item => item.key === skill.key);
            if (createsSkill(skill)) {
              if (!createdSkillIds[skill.key]) {
                const entry = next!.entries.find(file => file.path === 'SKILL.md')!;
                const name = readSkillFrontmatterV1(new TextDecoder().decode(decodeBase64(entry.contentBase64, 'base64'))).name ?? fail('invalid_skill_name');
                const output = await invoke('skills.create', key, { name, files: next!.entries },
                  { templateSkillSessionId: input.sessionRef.sessionId }).catch(error => {
                  const effects = SkillInstallAcknowledgedEffectsV1Schema.safeParse(readActionFailureEnvelope(error)?.details);
                  const acknowledgedId = effects.success ? effects.data.skillIds[0] : undefined;
                  if (acknowledgedId) {
                    createdSkillIds[skill.key] = acknowledgedId;
                    resourceIds.push(acknowledgedId);
                  }
                  throw error;
                });
                const result = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.create'].parse(output);
                skillIds[skill.key] = result.skillId; createdSkillIds[skill.key] = result.skillId; resourceIds.push(result.skillId);
                if (result.inclusion?.ok === false) return fail(result.inclusion.code);
                if (result.incomplete || result.includedInSessionId !== input.sessionRef.sessionId) return fail('invalid_action_output');
              } else {
                // A deliberate new review can select different bytes after creation succeeded.
                const candidate = { baseFiles: next!.entries, files: next!.entries };
                const diff = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.updates.diff'].parse(await invoke('skills.updates.diff',
                  `recover_skill_read:${skill.key}`, { skillId: skillIds[skill.key], candidate }));
                SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.updates.apply'].parse(await invoke('skills.updates.apply',
                  `recover_skill_update:${skill.key}`, { skillId: skillIds[skill.key], expectedRevision: diff.revision,
                    candidate: { baseFiles: diff.files.flatMap(file => file.mine ? [file.mine] : []), files: next!.entries } }));
                await invoke('session.capabilities.set', `recover_skill:${skill.key}`, {
                  sessionId: input.sessionRef.sessionId, kind: 'skill', id: skillIds[skill.key], state: 'on' });
              }
              applied.push(key);
            } else if (skill.status === 'removed') {
              await invoke('session.capabilities.set', key, { sessionId: input.sessionRef.sessionId, kind: 'skill', id: skill.skillId, state: 'off' });
              delete skillIds[skill.key]; applied.push(key);
            } else {
              const result = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.updates.apply'].parse(await invoke('skills.updates.apply', key, { skillId: skill.skillId, expectedRevision: selection.expectedRevision,
                candidate: { baseFiles: skill.files.flatMap(file => file.base ? [file.base] : []), files: next!.entries },
                ...(selection.choices ? { choices: selection.choices } : {}), ...(selection.hunkChoices ? { hunkChoices: selection.hunkChoices } : {}) }));
              (result.revision === skill.revision ? kept : applied).push(key);
            }
            remaining.splice(remaining.indexOf(key), 1);
          }
          if (input.takeIdentity) {
            await invoke('session.title.set', 'update_title', { ...input.sessionRef, title: release.content.identity.name });
            await invoke('session.bot.face.set', 'update_face', { sessionId: input.sessionRef.sessionId, face: release.content.identity.face ?? null });
            applied.push('identity');
            remaining.splice(remaining.indexOf('identity'), 1);
          }
          if (setup.mcp.length) {
            context.operationProgress?.update({ phase: 'setup' });
            const ids = await applyBotTemplateMcpSetupV1({ mcp: setup.mcp, sessionId: input.sessionRef.sessionId,
              invoke, randomId: port.randomId, nowMs: port.nowMs ?? Date.now, recoveryIds: recoveredMcpServerIds,
              existingIds: review.instance.mcpServerIds,
              onCreated: ids => {
                for (const [key, id] of Object.entries(ids)) {
                  mcpServerIds[key] = id;
                  createdMcpServerIds[key] = id; resourceIds.push(id);
                }
              }, onIncluded: key => { const resource = `mcp:${key}`; applied.push(resource); remaining.splice(remaining.indexOf(resource), 1); } });
            Object.assign(mcpServerIds, ids);
          }
          if (setupApply) {
            context.operationProgress?.update({ phase: 'setup' });
            const receipt = MachineSetupApplyResultV1Schema.parse(await invoke('machines.setup.apply', 'template_setup_apply',
              setupApply));
            const failure = await waitForMachineSetupOperationV1(receipt.operationId, request => invoke(
              'action.operations.get', 'template_setup_wait', { ...request,
                serverId: input.sessionRef.serverId, machineId: setupApply.machineId }));
            if (failure) throw failure;
            applied.push('software'); remaining.splice(remaining.indexOf('software'), 1);
          }
          context.operationProgress?.update({ phase: 'settlement' });
          if (!acceptedBaseId) {
            const baseId = port.randomId();
            const envelope = { v: 1 as const, state: 'released' as const, release };
            await port.artifacts.create({ artifactId: baseId, header: projectBotTemplateArtifactHeaderV1(envelope), body: JSON.stringify(envelope), savedBy: null, signal: context.signal });
            acceptedBaseId = baseId;
            resourceIds.push(baseId);
          }
          const { skippedVersion: _skipped, channelNeeds: _previousChannelNeeds,
            sourceWorkflowNeeds: _previousSourceWorkflowNeeds, ...previous } = review.instance;
          const nextFields = { ...previous, acceptedVersion: release.version, installedRole, installedPreset,
            ...projectBotTemplatePostBirthNeedsV1(release.content.needs, release.content.pausedWorkflows),
            acceptedBase: { serverId: input.sessionRef.serverId, artifactId: acceptedBaseId }, skillIds, mcpServerIds };
          const nextInstance: BotTemplateInstance = review.upstream.source.kind === 'registry'
            ? { ...nextFields, v: 2, source: review.upstream.source }
            : { ...nextFields, v: 1, source: review.upstream.source };
          const recipient = port.recipient!; if (!recipient.updateInstance) return fail('unsupported_action');
          await recipient.updateInstance(input.sessionRef, nextInstance, review.instance, context);
          await bestEffortReportBotTemplateAcceptedVersionV1(recipient, { instance: nextInstance, copyId: input.sessionRef.sessionId }, context);
          // The private base is a replaceable accepted release, rather than a release-history store.
          if (port.artifacts.delete) {
            try { await port.artifacts.delete(review.instance.acceptedBase.artifactId, { signal: context.signal }); } catch { /* Settlement already succeeded. */ }
          }
          remaining.pop();
          return { ok: true, result: { acceptedVersion: release.version, applied, kept, resourceIds } };
        } catch (error) { return { ...failure(error), details: { applied, remaining, resourceIds, skillIds: createdSkillIds, mcpServerIds: createdMcpServerIds,
          ...(acceptedBaseId ? { acceptedBaseId } : {}) } }; }
      };
      const run = context.runActionOperation ?? request.context.runActionOperation;
      return run ? run({ actionId: 'template.updates.apply', input, context, execute }) : execute(context);
    } };
  } catch (error) { return failure(error); }
}
