import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } from '../../artifacts/artifactActionsV1.js';
import type { ArtifactOwnerV1 } from '../../artifacts/artifactOwnerV1.js';
import { getArtifactKindPolicyV1 } from '../../artifacts/artifactSharingV1.js';
import { RoleActionInputSchemasV1, RoleActionOutputSchemasV1 } from '../../prompts/roles/roleActionsV1.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { isAgentCaller } from './callerContext.js';
import type { ActionExecuteFailure, ActionExecutorContext, ActionExecutorDeps } from './types.js';

const restoreActionId = 'artifact.revisions.restore';

/** A Workflow, Role, Preset or Crew can start work, so automation saves it only through its own Action. */
export function refuseGenericTypedArtifactWriteV1(actionId: string, kind: unknown, ctx: ActionExecutorContext,
  owner?: ArtifactOwnerV1): ActionExecuteFailure | null {
  if (!isAgentCaller(ctx) && ctx.surface !== 'mcp') return null;
  const typedWrite = getArtifactKindPolicyV1(kind).typedWrite;
  if (!typedWrite) return null;
  const useActionId = actionId === 'artifact.update' ? typedWrite.update : typedWrite.create;
  // The typed Actions can't do these two yet, so say who can instead of sending the caller in a circle.
  const limit = owner?.kind === 'team' ? ' It can’t create one for a Team yet; ask the person to do that.'
    : useActionId === 'launch_profiles.save' ? ' It saves Presets in the person’s own list; for another person’s shared Preset, ask the person to save it.' : '';
  return { ok: false, errorCode: 'artifact_typed_action_required',
    error: `Use ${useActionId} to save this kind of document.${limit}`,
    details: { kind, actionId: useActionId }, effectAttempted: false };
}

/** An earlier version can allow more than the current one, and the request names only its number. */
export function restoresTypedArtifactV1(actionId: string, kind: unknown, ctx: ActionExecutorContext): boolean {
  return actionId === restoreActionId && refuseGenericTypedArtifactWriteV1(actionId, kind, ctx) !== null;
}

/**
 * A person decides when an Agent's change can let a Role do more than they saved: change files again, or run an
 * automation, which carries its own permission and approval profile.
 */
async function widensRoleV1(actionId: string, input: unknown, context: ActionExecutorContext,
  roleActionExecute: ActionExecutorDeps['roleActionExecute']): Promise<boolean> {
  if (!isAgentCaller(context)) return false;
  if (actionId === 'roles.override.reset') return true;
  // A set replaces the person's whole saved change. Leaving a limit out drops it, and leaving out the automations
  // brings back the Role's own, which the person may have turned off.
  if (actionId === 'roles.override.set') {
    const override = RoleActionInputSchemasV1[actionId].safeParse(input).data;
    return override?.workspaceWrites !== 'deny' || override.automations === undefined || override.automations.length > 0;
  }
  if (actionId === 'roles.create') return !!RoleActionInputSchemasV1[actionId].safeParse(input).data?.role.automations?.length;
  if (actionId !== 'roles.update') return false;
  const update = RoleActionInputSchemasV1[actionId].safeParse(input);
  if (!update.success) return false;
  if (update.data.role.automations?.length) return true;
  if (update.data.role.workspaceWrites !== 'allow' || !roleActionExecute) return false;
  try {
    const saved = RoleActionOutputSchemasV1['roles.get'].safeParse(await roleActionExecute({ actionId: 'roles.get', input: { roleId: update.data.roleId }, context }));
    return saved.data?.role.workspaceWrites !== 'allow';
  } catch { return true; } // The writer refuses a Role it can't open with its own reason.
}

/** Decide before anybody is asked: refuse a generic write by its named kind, and ask a person for a restore or a Role that may do more. */
export async function prepareTypedArtifactWriteV1({ actionId, input, context, artifactAction, roleActionExecute, reviewAdmitted }: Readonly<{
  actionId: string; input: unknown; context: ActionExecutorContext; artifactAction: ActionExecutorDeps['artifactAction'];
  roleActionExecute: ActionExecutorDeps['roleActionExecute']; reviewAdmitted: boolean;
}>): Promise<ActionExecuteFailure | Readonly<{ personReviewRequired: boolean }>> {
  if (actionId === 'artifact.create' || actionId === 'artifact.update') {
    const write = ArtifactActionInputSchemasV1[actionId].safeParse(input);
    return write.success && refuseGenericTypedArtifactWriteV1(actionId, write.data.header.kind, context,
      'owner' in write.data ? write.data.owner : undefined) || { personReviewRequired: false };
  }
  if (actionId === 'artifact.publish_from_file') {
    const write = ArtifactActionInputSchemasV1[actionId].safeParse(input);
    return write.success && refuseGenericTypedArtifactWriteV1(actionId, write.data.kind, context) || { personReviewRequired: false };
  }
  if (!reviewAdmitted && await widensRoleV1(actionId, input, context, roleActionExecute)) return { personReviewRequired: true };
  if (actionId !== restoreActionId || reviewAdmitted || !artifactAction || !isAgentCaller(context) && context.surface !== 'mcp') {
    return { personReviewRequired: false };
  }
  const restore = ArtifactActionInputSchemasV1[restoreActionId].safeParse(input);
  if (!restore.success) return { personReviewRequired: false };
  const opened = await artifactAction({ actionId: 'artifact.get', input: { artifactId: restore.data.artifactId },
    readOnly: true, context, ...(context.signal ? { signal: context.signal } : {}) });
  const refusal = readActionFailureEnvelope(opened);
  if (refusal) return refusal;
  const current = ArtifactActionOutputSchemasV1['artifact.get'].safeParse(opened);
  return { personReviewRequired: current.success && restoresTypedArtifactV1(actionId, current.data.artifact?.header.kind, context) };
}
