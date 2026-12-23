import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } from '../../artifacts/artifactActionsV1.js';
import type { ArtifactOwnerV1 } from '../../artifacts/artifactOwnerV1.js';
import { getArtifactKindPolicyV1 } from '../../artifacts/artifactSharingV1.js';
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

/** Decide before anybody is asked: refuse a generic write by its named kind, and ask a person for a restore. */
export async function prepareTypedArtifactWriteV1({ actionId, input, context, artifactAction, reviewAdmitted }: Readonly<{
  actionId: string; input: unknown; context: ActionExecutorContext;
  artifactAction: ActionExecutorDeps['artifactAction']; reviewAdmitted: boolean;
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
