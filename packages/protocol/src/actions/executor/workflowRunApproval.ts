import { ActionIdSchema } from '../actionIds.js';
import { getActionSpec } from '../actionSpecs.js';
import { prepareTeamCredentialSources, type TeamCredentialSourceSelection } from '../specs/teamCredentialApproval.js';
import type { WorkflowAcceptedSnapshotV1 } from '../../workflows/workflowDefinitionV1.js';
import { workflowDefinitionInvocationBlocksV1 } from '../../workflows/workflowV1.js';
import { walkWorkflowBlocks } from '../../workflows/workflowDefinitionEditV1.js';
import { WorkflowRunStartRequestV1Schema } from '../../workflows/actionsV1.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';

export type WorkflowStartReviewedProfile = Readonly<{
  accountId: string;
  actionId: string;
  profileId: string | null;
  from: 'step' | 'workflow';
}>;

/** The inline definition is shown in a start review. A saved reference only shows the Workflow's name. */
export function readWorkflowStartReviewedProfiles(
  operation: WorkflowAcceptedSnapshotV1['approvedOperation'],
): ReadonlyMap<string, WorkflowStartReviewedProfile> | undefined {
  if (operation?.parent.actionId !== 'workflow.run.start' || operation.approvedBy.tokenId !== undefined) return undefined;
  const start = WorkflowRunStartRequestV1Schema.safeParse(operation.parent.input);
  if (!start.success || start.data.source.kind !== 'inline') return undefined;
  const definition = validateWorkflowDefinition(start.data.source.definition).normalizedDefinition;
  if (!definition) return undefined;
  const profiles = new Map<string, WorkflowStartReviewedProfile>();
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if (block.kind !== 'action') continue;
    const authored = block.execution?.approvalProfileId;
    const profileId = authored === undefined ? definition.defaults.approvalProfileId : authored;
    if (profileId === undefined) continue;
    profiles.set(block.id, { accountId: operation.approvedBy.accountId, actionId: block.actionId,
      profileId, from: authored === undefined ? 'workflow' : 'step' });
  }
  return profiles;
}

/** Review the materializer's effective operands, never a second authored-input binding. */
export async function prepareWorkflowRunApprovalPreview(snapshot: {
  materializedLeaves: readonly WorkflowAcceptedSnapshotV1['materializedLeaves'][number][];
},
  deps: Pick<ActionExecutorDeps, 'homeDomainAction'>, context: ActionExecutorContext) {
  const selections = new Map<string | undefined, TeamCredentialSourceSelection['resources'][number][]>();
  for (const leaf of snapshot.materializedLeaves) {
    if (leaf.kind !== 'action' || leaf.actionInput === undefined) continue;
    const id = ActionIdSchema.safeParse(leaf.actionId);
    if (!id.success) continue;
    const selection = getActionSpec(id.data).approvalPresentation?.teamCredentialSources?.(leaf.actionInput);
    if (!selection?.resources.length) continue;
    const home = selection.serverId ?? context.serverId ?? undefined;
    const refs = selections.get(home) ?? [];
    for (const ref of selection.resources) {
      if (!refs.some(known => known.resourceId === ref.resourceId && known.teamId === ref.teamId)) refs.push(ref);
    }
    selections.set(home, refs);
  }
  const sources = (await Promise.all([...selections].map(([serverId, resources]) =>
    prepareTeamCredentialSources({ deps, context, selection: { ...(serverId ? { serverId } : {}), resources } })))).flat();
  return sources.length ? { teamCredentialSources: sources } : undefined;
}
