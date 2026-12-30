import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isAsyncSubAgentLaunchToolResult, isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2/subAgentFamilies';

import type { MessageMeta } from "../../messages/messageMetaTypes.js";
import type { ReducerMessage } from "../reducer.js";
import {
  coerceStreamingToolResultChunk,
  mergeExistingStdStreamsIntoFinalResultIfMissing,
  mergeStreamingChunkIntoResult,
} from "./streamingToolResult.js";
import type { ToolResultUpdate } from "./toolResultUpdateTypes.js";
import { readMcpAppToolResultReference } from './readMcpAppToolResultReference.js';

export function isApprovedToolResultPlaceholder(message: ReducerMessage): boolean {
  const { tool } = message;
  return message.toolResultSeq === undefined && tool?.state === 'completed' &&
    tool.result === 'Approved' && tool.permission?.status === 'approved';
}

export function applyToolResultUpdateToReducerMessage(params: Readonly<{
  message: ReducerMessage;
  messageId: string;
  toolResult: ToolResultUpdate;
  resultCreatedAt: number;
  meta?: MessageMeta;
  changed: Set<string>;
}>): void {
  const { message, messageId, toolResult, resultCreatedAt, meta, changed } = params;

  if (!message.tool) return;

  if (meta) {
    const nextMeta = {
      ...(message.meta ?? {}),
      ...meta,
    };
    if (!sameStrictJsonValue(nextMeta, message.meta, { omitUndefinedObjectMembers: true })) {
      message.meta = nextMeta;
      changed.add(messageId);
    }
  }

  const availability = toolResult.toolOutputAvailability;
  const expired = availability?.status === 'expired';
  const resultSeq = toolResult.seq;
  const previousSeq = message.toolResultSeq;
  if (message.tool.toolOutputAvailability?.status === 'expired' &&
    (resultSeq === undefined || previousSeq === undefined || resultSeq <= previousSeq)) return;
  if (expired && resultSeq !== undefined && previousSeq !== undefined && resultSeq < previousSeq) return;

  const correctsDetachedResult = toolResult.sourceMessageId !== undefined &&
    toolResult.sourceMessageId === message.tool.toolOutputMessageId && toolResult.rowUpdatedAt !== undefined &&
    toolResult.rowUpdatedAt > (message.tool.toolOutputUpdatedAt ?? -Infinity);
  const inlineRevisionAt = !availability && toolResult.isAuthoritativeUpdate === true &&
    resultSeq !== undefined && resultSeq === previousSeq ? toolResult.rowUpdatedAt : undefined;
  if (inlineRevisionAt !== undefined && message.tool.toolOutputUpdatedAt !== undefined &&
    inlineRevisionAt <= message.tool.toolOutputUpdatedAt) return;
  const isInlineRevision = inlineRevisionAt !== undefined;
  const isApprovedPlaceholder = isApprovedToolResultPlaceholder(message);
  const isRuntimeTerminalResult =
    meta?.source === 'runtime' &&
    meta.runtimeEventKind === 'tool-result';
  // The provider can acknowledge an asynchronous launch before the child has an answer.
  const isAsyncLaunch = !toolResult.is_error && isGenericSubAgentToolName(message.tool.name)
    && isAsyncSubAgentLaunchToolResult(toolResult.content);
  if (isAsyncLaunch && message.tool.state !== 'running' && !isApprovedPlaceholder) return;

  if (
    message.tool.state !== 'running' &&
    !isApprovedPlaceholder &&
    !isRuntimeTerminalResult &&
    !correctsDetachedResult &&
    !isInlineRevision &&
    !expired
  ) {
    return;
  }

  if (isApprovedPlaceholder) {
    message.tool.state = 'running';
    message.tool.completedAt = null;
    message.tool.result = undefined;
  }

  if (isAsyncLaunch) {
    // Keep launch metadata (such as native Stop) while waiting for the actual result.
    if (!sameStrictJsonValue(message.tool.result, toolResult.content)) {
      message.tool.result = toolResult.content;
      changed.add(messageId);
    }
    return;
  }

  const streamChunk = coerceStreamingToolResultChunk(toolResult.content);
  if (streamChunk) {
    message.tool.result = mergeStreamingChunkIntoResult(message.tool.result, streamChunk);
    changed.add(messageId);
    return;
  }

  const nextState = toolResult.is_error ? 'error' : 'completed';
  const nextResult = availability || correctsDetachedResult
    ? toolResult.content
    : mergeExistingStdStreamsIntoFinalResultIfMissing(message.tool.result, toolResult.content);
  const resultPermission = toolResult.permissions;
  const previousPermission = message.tool.permission;
  const nextPermission = resultPermission ? {
    ...previousPermission,
    id: toolResult.tool_use_id,
    status: resultPermission.result,
    date: resultPermission.date,
    mode: resultPermission.mode,
    allowedTools: resultPermission.allowedTools,
    decision: resultPermission.decision || previousPermission?.decision,
  } : previousPermission;
  if (isInlineRevision && !message.tool.toolOutputAvailability && nextState === message.tool.state &&
    sameStrictJsonValue(nextResult, message.tool.result) &&
    sameStrictJsonValue(nextPermission, previousPermission, { omitUndefinedObjectMembers: true })) return;

  message.tool.state = nextState;
  message.tool.result = nextResult;
  const mcpApp = expired ? undefined : readMcpAppToolResultReference(message.tool);
  if (mcpApp) message.tool.mcpApp = mcpApp;
  else delete message.tool.mcpApp;
  if (resultSeq !== undefined) message.toolResultSeq = resultSeq;
  if (availability) message.tool.toolOutputAvailability = availability;
  else delete message.tool.toolOutputAvailability;
  if (availability?.status === 'available' && toolResult.sourceMessageId) {
    message.tool.toolOutputMessageId = toolResult.sourceMessageId;
    if (toolResult.rowUpdatedAt !== undefined) message.tool.toolOutputUpdatedAt = toolResult.rowUpdatedAt;
    else delete message.tool.toolOutputUpdatedAt;
  } else {
    delete message.tool.toolOutputMessageId;
    delete message.tool.toolOutputUpdatedAt;
  }
  message.tool.completedAt = resultCreatedAt;

  if (nextPermission) message.tool.permission = nextPermission;

  changed.add(messageId);
}
