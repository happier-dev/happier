import { materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { WorkflowAcceptedOriginV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

/** Project the accepted Workflow requester into an Action or Session turn. */
export function readWorkflowOriginRequester(
  origin: WorkflowAcceptedOriginV1 | undefined,
  sessionId = origin?.originSessionId,
): ActionRequestAttributionV1 | undefined {
  const starter = origin?.authenticatedStarterV1;
  const attribution = origin?.actionRequestAttributionV1 ?? (starter && sessionId
    ? { ...starter, persona: { serverId: starter.requester.serverId, sessionId }, origin: null }
    : undefined);
  return attribution ? materializeActionRequestAttributionV1(attribution) : undefined;
}
