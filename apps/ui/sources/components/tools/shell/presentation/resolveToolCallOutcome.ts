import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { readToolResultDeclinedApproval } from '@happier-dev/session-core/tools';
import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseQualifiedPluginActionId, type QualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { APPROVAL_REQUEST_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionSpawnNewResultV1AnswerSchema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import {
  isRecord,
  readHappierActionExecuteActionId,
  readHappierActionToolResultCandidates,
} from '@happier-dev/protocol/actions/happierActionToolResult';
import { readHappierActionCallId } from '@/components/sessions/transcript/references/happierActionToolResult';

import {
  resolveToolActionFailure,
  type ToolActionFailurePresentation,
} from './resolveToolActionFailure';
import {
  resolveToolStatusIndicatorKind,
  type DeclinedApprovalDisposition,
  type ToolStatusIndicatorKind,
} from './resolveToolStatusIndicatorKind';

/**
 * What a call came to, read once for the tool-details page's header and its Result section:
 * a typed refusal or failure, a request sent for approval (the effect waits on it), an accepted
 * request that had not settled when the call returned, or the call's plain status.
 */
export type ToolCallOutcome =
  | Readonly<{ kind: 'failure'; failure: ToolActionFailurePresentation }>
  | Readonly<{ kind: 'approval_requested'; artifactId: string }>
  | Readonly<{
      kind: 'pending';
      confirmed: boolean;
      details: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{ kind: 'status'; indicator: ToolStatusIndicatorKind }>;

/** Structured MCP output takes precedence over supplementary text; otherwise retain text/bridge decoding. */
export function readDecodedToolResult(
  tool: ToolCall,
  actionId: string | null = readHappierActionCallId(tool.name, tool.input),
): unknown {
  const candidates = readHappierActionToolResultCandidates(
    tool.result,
    tool.input,
    // Happier's Action result precedes any warnings or automation notices in MCP content.
    { mcpText: actionId ? 'primary' : 'combined' },
  );
  const envelope = candidates[0];
  if (isRecord(envelope) && envelope.structuredContent != null)
    return envelope.structuredContent;
  return candidates.length > 0
    ? candidates[candidates.length - 1]
    : maybeParseJson(tool.result);
}

export function readContributedActionToolReceipt(tool: ToolCall) {
  if (tool.state !== 'completed' || tool.result == null) return null;
  const actionId = readHappierActionExecuteActionId(tool.name, tool.input,
    (id): id is QualifiedPluginActionId => parseQualifiedPluginActionId(id) !== null);
  if (!actionId) return null;
  const receipt = ActionOperationAcceptedResultSchema.safeParse(readDecodedToolResult(tool, actionId));
  return receipt.success ? { actionId, ...receipt.data } : null;
}

export function resolveToolCallOutcome(
  tool: ToolCall,
  declinedApproval: DeclinedApprovalDisposition | null = null,
): ToolCallOutcome {
  const indicator = resolveToolStatusIndicatorKind(tool, declinedApproval);
  // The Result section also shows the explanation carried by a retained Action decline.
  const retainedDecline = indicator === 'permission_blocked' && readToolResultDeclinedApproval(tool) !== null;
  const failure = indicator === 'error' || retainedDecline ? resolveToolActionFailure(tool) : null;
  if (failure) return { kind: 'failure', failure };
  if (indicator !== 'completed' || tool.result == null)
    return { kind: 'status', indicator };
  const actionId = readHappierActionCallId(tool.name, tool.input);
  if (!actionId) return readContributedActionToolReceipt(tool)
    ? { kind: 'pending', confirmed: true, details: {} }
    : { kind: 'status', indicator };
  const decoded = readDecodedToolResult(tool, actionId);
  const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(decoded);
  if (approval.success)
    return { kind: 'approval_requested', artifactId: approval.data.artifactId };
  // An explicit Ask returns only the id of the approval it created.
  if (actionId === APPROVAL_REQUEST_CREATE_ACTION_ID_V1 && isRecord(decoded)
      && typeof decoded.artifactId === 'string' && decoded.artifactId.trim())
    return { kind: 'approval_requested', artifactId: decoded.artifactId };
  // Only Session creation's strict settlement union gives `pending` this meaning.
  const settlement = actionId === 'session.spawn_new' ? SessionSpawnNewResultV1AnswerSchema.safeParse(decoded) : null;
  if (settlement?.success && settlement.data.type === 'pending') {
    const {
      type: _type,
      outcome,
      retryWithSameCreationKey: _retry,
      ...details
    } = settlement.data;
    return { kind: 'pending', confirmed: outcome === 'accepted', details };
  }
  return { kind: 'status', indicator };
}
