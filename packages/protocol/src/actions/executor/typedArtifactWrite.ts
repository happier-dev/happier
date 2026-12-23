import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } from '../../artifacts/artifactActionsV1.js';
import { getArtifactKindPolicyV1 } from '../../artifacts/artifactSharingV1.js';
import { isMemoryWriteActionV1 } from '../../prompts/library/memoryActionsV1.js';
import { RoleActionInputSchemasV1, RoleActionOutputSchemasV1 } from '../../prompts/roles/roleActionsV1.js';
import { readActionAccountChangeRefusalV1 } from './accountChangeRefusal.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { isAgentCaller } from './callerContext.js';
import { readAccountMemoryRefusalV1 } from './memoryDocumentActions.js';
import { isUnapprovedWorkForAnotherPersonV1 } from '../actionRequestAttributionV1.js';
import type { ActionExecuteFailure, ActionExecutorContext, ActionExecutorDeps } from './types.js';

const restoreActionId = 'artifact.revisions.restore';

/** A Workflow, Role, Preset, Crew or skill bundle can start or steer work, so automation saves it only through its own Action. */
export function refuseGenericTypedArtifactWriteV1(actionId: string, kind: unknown, ctx: ActionExecutorContext): ActionExecuteFailure | null {
  if (!isAgentCaller(ctx) && ctx.surface !== 'mcp') return null;
  const typedWrite = getArtifactKindPolicyV1(kind).typedWrite;
  if (!typedWrite || typedWrite.genericWrites === 'open') return null;
  const useActionId = actionId === 'artifact.update' ? typedWrite.update : typedWrite.create;
  // The typed Action can't do this yet, so say who can instead of sending the caller in a circle.
  const limit = useActionId === 'launch_profiles.save' ? ' It saves Presets in the person’s own list; for another person’s shared Preset, ask the person to save it.' : '';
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

/** A generic change to a stored document gets the answer of that kind's own Action when another person causes it. */
async function refuseAccountArtifactChangeV1(artifactId: string, kind: unknown, context: ActionExecutorContext,
  memoryLibrary: ActionExecutorDeps['memoryLibrary']): Promise<ActionExecuteFailure | null> {
  const update = getArtifactKindPolicyV1(kind).typedWrite?.update;
  if (!update) return null;
  // Whether a memory document is the Account's own is its owner's answer, for its own Actions too.
  return isMemoryWriteActionV1(update) ? await readAccountMemoryRefusalV1(memoryLibrary, artifactId, context)
    : readActionAccountChangeRefusalV1(update, undefined, context);
}

/** Decide before anybody is asked: refuse a generic write by its named kind, and ask a person for a restore or a Role that may do more. */
export async function prepareTypedArtifactWriteV1({ actionId, input, context, artifactAction, memoryLibrary, roleActionExecute, reviewAdmitted }: Readonly<{
  actionId: string; input: unknown; context: ActionExecutorContext; artifactAction: ActionExecutorDeps['artifactAction'];
  memoryLibrary: ActionExecutorDeps['memoryLibrary'];
  roleActionExecute: ActionExecutorDeps['roleActionExecute']; reviewAdmitted: boolean;
}>): Promise<ActionExecuteFailure | Readonly<{ personReviewRequired: boolean }>> {
  const readCurrent = async (artifactId: string) => {
    const opened = await artifactAction!({ actionId: 'artifact.get', input: { artifactId },
      readOnly: true, context, ...(context.signal ? { signal: context.signal } : {}) });
    return readActionFailureEnvelope(opened) ?? ArtifactActionOutputSchemasV1['artifact.get'].safeParse(opened).data?.artifact ?? null;
  };
  if (artifactAction && isUnapprovedWorkForAnotherPersonV1(context)
    && (actionId === 'artifact.update' || actionId === 'artifact.delete' || actionId === restoreActionId)) {
    const change = ArtifactActionInputSchemasV1[actionId].safeParse(input);
    const current = change.success ? await readCurrent(change.data.artifactId) : null;
    if (current && 'ok' in current) return current;
    const refusal = current && await refuseAccountArtifactChangeV1(current.artifactId, current.header.kind, context, memoryLibrary);
    if (refusal) return refusal;
  }
  if (actionId === 'artifact.create' || actionId === 'artifact.update') {
    const write = ArtifactActionInputSchemasV1[actionId].safeParse(input);
    return write.success && refuseGenericTypedArtifactWriteV1(actionId, write.data.header.kind, context) || { personReviewRequired: false };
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
  const current = await readCurrent(restore.data.artifactId);
  if (current && 'ok' in current) return current;
  return { personReviewRequired: restoresTypedArtifactV1(actionId, current?.header.kind, context) };
}
