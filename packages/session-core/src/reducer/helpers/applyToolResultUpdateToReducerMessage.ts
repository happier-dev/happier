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
  const isApprovedPlaceholder =
    message.tool.state === 'completed' &&
    message.tool.result === 'Approved' &&
    message.tool.permission?.status === 'approved';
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

  message.tool.state = toolResult.is_error ? 'error' : 'completed';
  message.tool.result = availability || correctsDetachedResult
    ? toolResult.content
    : mergeExistingStdStreamsIntoFinalResultIfMissing(message.tool.result, toolResult.content);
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

  if (toolResult.permissions) {
    if (message.tool.permission) {
      const existingDecision = message.tool.permission.decision;
      message.tool.permission = {
        ...message.tool.permission,
        id: toolResult.tool_use_id,
        status: toolResult.permissions.result,
        date: toolResult.permissions.date,
        mode: toolResult.permissions.mode,
        allowedTools: toolResult.permissions.allowedTools,
        decision: toolResult.permissions.decision || existingDecision,
      };
    } else {
      message.tool.permission = {
        id: toolResult.tool_use_id,
        status: toolResult.permissions.result,
        date: toolResult.permissions.date,
        mode: toolResult.permissions.mode,
        allowedTools: toolResult.permissions.allowedTools,
        decision: toolResult.permissions.decision,
      };
    }
  }

  changed.add(messageId);
}
