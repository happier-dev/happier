import type { CanvasEditAcceptTransportInputV1, CanvasEditProposalV1 } from '../../artifacts/artifactCollaborationV1.js';
import { DocEditDecisionResultV1Schema, type CanvasEditDecisionInputV1, type CanvasEditProposalSource } from '../../artifacts/artifactCollaborationActionsV1.js';
import { areServerProfileIdentifiersEquivalent } from '../../features/payload/capabilities/serverIdentityCapabilities.js';
import { ACTION_INVOKE_ACTION_ID_V1 } from '../actionIds.js';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation } from '../invocationAuthority.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { normalizeAdmittedHomeServerIdV1 } from './deploymentHomeAdmission.js';
import { readCommittedDiscussionMessage } from './docCollaborationActions.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';

const refuse = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });

export function isCanvasEditDecisionPerson(context: ActionExecutorContext): boolean {
  return (context.surface === 'ui' || context.surface === 'cli')
    && (isPresentUserHostInvocation(context) || isHomeAdmittedPresentUserHostInvocation(context, ACTION_INVOKE_ACTION_ID_V1));
}

/** Present-person hosts read the committed proposal before handing its exact operations to the Design reducer. */
export async function executeCanvasEditDecisionV1(input: CanvasEditDecisionInputV1, context: ActionExecutorContext, ports: Readonly<{
  readDiscussion: NonNullable<ActionExecutorDeps['discussionAction']>;
  accept(input: CanvasEditAcceptTransportInputV1, proposal?: CanvasEditProposalV1, source?: CanvasEditProposalSource): Promise<unknown>;
  decline(input: Pick<CanvasEditDecisionInputV1, 'proposalRef'>): Promise<unknown>;
}>) {
  if (!isCanvasEditDecisionPerson(context)) {
    return refuse('doc_edit_proposal_present_person_required');
  }
  const sameHome = (left: string | null | undefined, right: string | null | undefined) =>
    areServerProfileIdentifiersEquivalent(left, right, id => normalizeAdmittedHomeServerIdV1(id, context));
  const { proposalRef } = input;
  if (!context.serverId || !sameHome(proposalRef.discussion.serverId, context.serverId)) return refuse('server_target_mismatch');
  context.signal?.throwIfAborted();
  let afterAccept: (() => Promise<void>) | undefined;
  let result: unknown;
  if (input.decision === 'decline') {
    result = await ports.decline({ proposalRef });
  } else {
    const request = { proposalRef, expectedRevision: input.expectedRevision };
    const read = await readCommittedDiscussionMessage(proposalRef, context, ports.readDiscussion, undefined, sameHome);
    if (!read.ok) return read;
    const { message } = read;
    if (!message.docEditProposalDispositionV1) return refuse('doc_edit_proposal_disposition_unavailable');
    if (message.docEditProposalDispositionV1.state === 'open') {
      if (!message.content) return refuse('discussion_content_unavailable');
      if (!('kind' in message.content) || message.content.kind !== 'canvas_edit_proposal') return refuse('doc_edit_proposal_invalid');
      const { proposal } = message.content;
      if (!sameHome(proposal.target.ref.serverId, proposalRef.discussion.serverId)) return refuse('server_target_mismatch');
      // The edit was made for a drawing, which a new title leaves alone; the save itself still checks both versions.
      if (proposal.target.baseRevision.bodyVersion !== input.expectedRevision.bodyVersion) {
        return refuse('version_mismatch');
      }
      result = await ports.accept(request, proposal, {
        message,
        afterAccept(effect) { afterAccept = effect; },
        async readParent(child) {
          if (child.replyTarget?.kind !== 'message') return;
          if (child.seq <= 1) return refuse('invalid_action_output');
          return readCommittedDiscussionMessage({ ...proposalRef, messageId: child.replyTarget.messageId },
            context, ports.readDiscussion, { throughSeq: child.seq - 1 }, sameHome);
        },
      });
    } else {
      // The endpoint owns the first decision and handles opposite and same-decision retries.
      result = await ports.accept(request);
    }
  }
  context.signal?.throwIfAborted();
  const failure = readActionFailureEnvelope(result);
  if (failure) return failure;
  const parsed = DocEditDecisionResultV1Schema.safeParse(result);
  if (!parsed.success || parsed.data.proposalRef.messageId !== proposalRef.messageId
    || parsed.data.proposalRef.discussion.discussionId !== proposalRef.discussion.discussionId
    || !sameHome(parsed.data.proposalRef.discussion.serverId, proposalRef.discussion.serverId)) return refuse('invalid_action_output');
  if (parsed.data.docEditProposalDispositionV1.state === 'accepted') await afterAccept?.();
  return parsed.data;
}
