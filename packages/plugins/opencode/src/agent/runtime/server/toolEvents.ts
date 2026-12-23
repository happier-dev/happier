import type { OpenCodeToolPart } from './foregroundToolTracker.js';
import { formatMcpToolWireNameV1, type AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { isOpenCodeBackgroundLaunchAcknowledgement, isTerminalOpenCodeToolPartStatus } from './foregroundToolTracker.js';
import { asRecord, normalizeString } from './openCodeParsing.js';
import { readOpenCodeToolCallKey, type OpenCodeServerRuntimeState } from './state.js';
import type { OpenCodeRuntimeEvent } from './runtimeEvents.js';
import type { OpenCodeRuntimeScope } from './runtimeEvents.js';
import { projectOpenCodeRuntimeScope } from './openCodeRuntimeEvents.js';
import {
  canonicalizeOpenCodeProjectedMcpToolName,
  resolveOpenCodeProjectedMcpToolName,
  type OpenCodeSessionMcpProjection,
} from './mcpRegistration.js';

const happierActionExecuteToolName = formatMcpToolWireNameV1('happier', 'action_execute');

function isHappierActionExecuteTool(toolName: string): boolean {
  return toolName === happierActionExecuteToolName || toolName === 'happier_action_execute';
}

function readNativeHappierActionError(part: OpenCodeToolPart): string | undefined {
  if (part.state.status !== 'error') return undefined;
  // V1 uses error text, V2 history a SessionError and V2 events wrap the SessionError in output.
  const error = part.state.error ?? asRecord(part.state.output)?.error;
  const v2Error = asRecord(error);
  const text = typeof error === 'string' ? error : v2Error?.type === 'tool.execution' ? v2Error.message : undefined;
  if (typeof text !== 'string') return undefined;
  try {
    // Only the Happier tool's structured failure text is part of the MCP result.
    const failure = asRecord(JSON.parse(text));
    return normalizeString(failure?.errorCode) && typeof failure?.error === 'string' ? text : undefined;
  } catch {
    return undefined;
  }
}

export function buildOpenCodeToolResultOutput(part: OpenCodeToolPart): unknown {
  // The shared status by which every reader tells a launch from the child's own result.
  if (isOpenCodeBackgroundLaunchAcknowledgement(part)) {
    return { output: part.state.output ?? '', metadata: part.state.metadata, status: 'async_launched' };
  }
  const title = normalizeString(part.state.title);
  const metadata = asRecord(part.state.metadata);
  const actionText = isHappierActionExecuteTool(part.tool)
    ? readNativeHappierActionError(part) ?? part.state.output
    : undefined;
  if (typeof actionText === 'string' && metadata?.truncated !== true) {
    return {
      content: [{ type: 'text', text: actionText }],
      ...(title ? { title } : {}),
      ...(metadata ? { metadata } : {}),
    };
  }
  const output = part.state.output ?? (part.nativeChildLaunch && part.state.error !== undefined
    ? { error: part.state.error }
    : undefined);
  if (!title && !metadata) return output ?? {};

  const outputRecord = asRecord(output);
  if (outputRecord) {
    return {
      ...outputRecord,
      ...(title ? { title } : {}),
      ...(metadata ? { metadata } : {}),
    };
  }

  return {
    output: output ?? '',
    ...(title ? { title } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

export function publishOpenCodeToolPartRuntimeEvents(params: Readonly<{
  part: OpenCodeToolPart;
  state: OpenCodeServerRuntimeState;
  scope: OpenCodeRuntimeScope;
  publishRuntimeEvent: (event: OpenCodeRuntimeEvent) => void;
  mcpProjection: OpenCodeSessionMcpProjection;
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
  nowMs?: () => number;
}>): void | Promise<void> {
  const turnId = params.state.activeTurnId;
  if (!params.part.nativeChildLaunch && (!params.state.turnInFlight || !turnId)) return;
  const outputScope = params.part.nativeChildLaunch || !turnId ? {} : { turnId };

  const callKey = readOpenCodeToolCallKey(params.part);
  const status = params.part.state.status;
  const isTerminal = isTerminalOpenCodeToolPartStatus(status);
  const callPublished = params.state.currentTurnPublishedToolCallKeys.has(callKey);
  if (callPublished && (!isTerminal || params.state.currentTurnPublishedToolResultKeys.has(callKey))) return;
  const emittedAtMs = params.nowMs?.() ?? Date.now();
  const toolInput = params.part.state.input ?? {};

  const publish = (toolName: string): void => {
    // Alias reads may settle after the parent turn ended or changed. Do not
    // publish its evidence or mutate the successor turn's reused dedupe sets.
    if (!params.part.nativeChildLaunch && (!params.state.turnInFlight || params.state.activeTurnId !== turnId)) return;
    if (!params.state.currentTurnPublishedToolCallKeys.has(callKey)) {
      // The first published call is permanent. Pending observations can precede the Action id.
      if (isHappierActionExecuteTool(toolName) && !isTerminal && (status === 'pending' || !normalizeString(asRecord(toolInput)?.actionId))) return;
      params.state.currentTurnPublishedToolCallKeys.add(callKey);
      params.publishRuntimeEvent({
        kind: 'tool-call',
        ...projectOpenCodeRuntimeScope(params.scope),
        ...outputScope,
        toolCallId: params.part.callID,
        toolName,
        toolInput,
        emittedAtMs,
      });
    }

    if (!isTerminal || params.state.currentTurnPublishedToolResultKeys.has(callKey)) return;

    // The child's own result still has to follow a launch acknowledgement, exactly once.
    if (isOpenCodeBackgroundLaunchAcknowledgement(params.part)) {
      if (params.state.publishedLaunchAcknowledgementKeys.has(callKey)) return;
      params.state.publishedLaunchAcknowledgementKeys.add(callKey);
    } else params.state.currentTurnPublishedToolResultKeys.add(callKey);
    params.publishRuntimeEvent({
      kind: 'tool-result',
      ...projectOpenCodeRuntimeScope(params.scope),
      ...outputScope,
      toolCallId: params.part.callID,
      output: buildOpenCodeToolResultOutput({ ...params.part, tool: toolName }),
      emittedAtMs,
      ...(status === 'completed' ? {} : { isError: true }),
    });
  };
  // A terminal result for a published call needs only the local projection, with no second tools/list request.
  if (callPublished) {
    return publish(canonicalizeOpenCodeProjectedMcpToolName(params.part.tool, params.mcpProjection, params.mcpToolPolicy));
  }
  const name = resolveOpenCodeProjectedMcpToolName(params.part.tool, params.mcpProjection, params.mcpToolPolicy);
  return typeof name === 'string' ? publish(name) : name.then(publish);
}
