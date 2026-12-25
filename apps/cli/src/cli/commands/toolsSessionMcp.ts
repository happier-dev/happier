import type { Tool } from "@/mcp/sdk/server";
import { z } from 'zod/mini';
import type { ActionExecuteResult, ActionExecutorContext } from '@happier-dev/protocol';
import { SESSION_TOOLS_CALL_ACTION_ID_V1, SESSION_TOOLS_DESCRIBE_ACTION_ID_V1, SESSION_TOOLS_SEARCH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import { SessionToolsCallOutputV1Schema, SessionToolsSearchOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionTools';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';

import { callMcpToolWithResolvedTimeout } from '@/mcp/mcpToolCallRequestOptions';
import { logger } from '@/ui/logger';
import type { connectSessionMcpClient } from '@/mcp/runtime/sessionMcpLocalClient';
import { AGENT_SHELL_SESSION_UNANSWERED, hasSessionMcpContext, sessionActionTransportUnavailable, SessionMcpUnavailableError, type SessionMcpAgentContext,
  SESSION_MCP_ACTION_REQUEST_ID_META_KEY, SESSION_MCP_TOOL_SOURCES_META_KEY,
  SESSION_MCP_ACCOUNT_CAPABILITY, SESSION_MCP_CODE_MODE_CAPABILITY, SESSION_MCP_GUEST_TURN_CAPABILITY, SESSION_MCP_TOOL_SOURCE_META_KEY, SESSION_MCP_TOOL_WARNINGS_META_KEY } from '@/mcp/runtime/sessionMcpLocalContext';
import type { ScriptToolOperation } from './toolsRun';

const failureSchema = z.object({ ...ActionExecuteFailureSchema.shape,
  candidates: z.optional(z.array(z.string())) });
const customResultSchema = z.union([z.object({ ok: z.literal(true), result: z.unknown() }), failureSchema]);
const warningsSchema = z.array(z.object({ source: z.string(), error: z.string() }));

const sessionAccountSchema = z.object({ accountId: z.string(), serverId: z.string() });
type SessionAccount = z.infer<typeof sessionAccountSchema>;

type ToolFailure = z.infer<typeof failureSchema>;
type ToolResult = Readonly<{ ok: true; result: unknown }> | ToolFailure;
type SessionMcpConnection = Awaited<ReturnType<typeof connectSessionMcpClient>>;

export const SESSION_TOOL_OPERATION_IDS = {
  search: SESSION_TOOLS_SEARCH_ACTION_ID_V1,
  describe: SESSION_TOOLS_DESCRIBE_ACTION_ID_V1,
  call: SESSION_TOOLS_CALL_ACTION_ID_V1,
} as const;

export function unwrapSessionToolCall(outcome: ToolResult): ToolResult {
  if (!outcome.ok) return outcome;
  const result = SessionToolsCallOutputV1Schema.parse(outcome.result);
  return result.ok ? result : { ok: false, errorCode: result.errorCode, error: result.errorCode,
    ...(result.refusalCause ? { failureCause: result.refusalCause } : {}) };
}

export { hasSessionMcpContext } from '@/mcp/runtime/sessionMcpLocalContext';

export function executeSessionMcpAction(
  actionId: string,
  input: unknown,
  context?: Pick<ActionExecutorContext, 'signal' | 'actionRequestId'>,
): Promise<ActionExecuteResult> {
  return callSessionMcpTool({ source: 'happier', toolName: 'action_execute', args: { actionId, input },
    ...(context?.signal ? { signal: context.signal } : {}),
    ...(typeof context?.actionRequestId === 'string' ? { actionRequestId: context.actionRequestId } : {}),
  });
}

type McpSdkTypesModule = typeof import('@/mcp/sdk/client');

let mcpSdkTypesPromise: Promise<McpSdkTypesModule> | undefined;
function loadMcpSdkTypes(): Promise<McpSdkTypesModule> {
  mcpSdkTypesPromise ??= import('@/mcp/sdk/client');
  return mcpSdkTypesPromise;
}

function transportFailure(error: unknown, ProtocolErrorClass?: McpSdkTypesModule['ProtocolError']): ToolFailure {
  if (ProtocolErrorClass && error instanceof ProtocolErrorClass && error.data && typeof error.data === 'object'
    && 'errorCode' in error.data && error.data.errorCode === 'mcp_catalog_unavailable') {
    return { ok: false, errorCode: 'mcp_catalog_unavailable', error: 'MCP server catalog is unavailable.' };
  }
  const code = error && typeof error === 'object' && 'code' in error && error.code === 'not_authenticated'
    ? 'not_authenticated' : 'mcp_socket_access_unavailable';
  if (error instanceof SessionMcpUnavailableError && error.socketFailure) {
    const { errno, reason } = error.socketFailure;
    return {
      ok: false, errorCode: code,
      error: reason === 'socket_denied'
        ? "The Agent's sandbox blocked the Session connection, so use the Agent's native Happier tool or run the Action from a shell without the sandbox."
        : AGENT_SHELL_SESSION_UNANSWERED,
      failureCause: { phase: 'session_mcp.connect', errorClass: 'Error', errorCode: errno,
        nativeErrorReason: reason, httpStatus: null },
    };
  }
  return { ok: false, errorCode: code, error: error instanceof SessionMcpUnavailableError ? AGENT_SHELL_SESSION_UNANSWERED : code };
}

async function withSessionMcp<Result>(operation: (connection: Awaited<ReturnType<typeof connectSessionMcpClient>>) => Promise<Result>, signal?: AbortSignal, sessionContext?: SessionMcpAgentContext): Promise<Result | ToolFailure> {
  const [{ connectSessionMcpClient, readSessionMcpContextFromEnvironment }, mcpTypes] = await Promise.all([
    import('@/mcp/runtime/sessionMcpLocalClient'),
    loadMcpSdkTypes(),
  ]);
  let context = sessionContext;
  try { context ??= await readSessionMcpContextFromEnvironment(); }
  catch {
    const unavailable = sessionActionTransportUnavailable();
    return hasSessionMcpContext() ? { ...unavailable, error: AGENT_SHELL_SESSION_UNANSWERED } : unavailable;
  }
  let connection: Awaited<ReturnType<typeof connectSessionMcpClient>> | undefined;
  try {
    connection = await connectSessionMcpClient(context, signal);
    return await operation(connection);
  } catch (error) { return transportFailure(error, mcpTypes.ProtocolError); }
  finally {
    try { await connection?.close(); }
    catch { logger.debug('[tools] Session connection cleanup failed'); }
  }
}

async function readToolPayload(value: unknown): Promise<unknown> {
  const { CallToolResultSchema } = await import('@/mcp/sdk/core');
  const result = CallToolResultSchema.parse(value);
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content.find(entry => entry.type === 'text');
  if (text?.type !== 'text') return result.content;
  try { return JSON.parse(text.text); } catch { return text.text; }
}

export async function callSessionMcpTool(input: Readonly<{
  source: string; toolName: string; args: unknown; toolCallId?: string; actionRequestId?: string; signal?: AbortSignal;
  sessionContext?: SessionMcpAgentContext;
}>): Promise<ToolResult> {
  return await withSessionMcp(({ client }) => callConnectedTool(client, input), input.signal, input.sessionContext);
}

async function callConnectedTool(client: SessionMcpConnection['client'], input: Parameters<typeof callSessionMcpTool>[0]): Promise<ToolResult> {
    const metadata = {
      ...(input.source !== 'happier' ? { [SESSION_MCP_TOOL_SOURCE_META_KEY]: input.source } : {}),
      ...(input.toolCallId ? { 'happier/tool-call-id': input.toolCallId } : {}),
      ...(input.actionRequestId !== undefined ? { [SESSION_MCP_ACTION_REQUEST_ID_META_KEY]: input.actionRequestId } : {}),
    };
    const called = await callMcpToolWithResolvedTimeout({ client, toolName: input.toolName, args: input.args,
      ...(Object.keys(metadata).length ? { requestMetadata: metadata } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const payload = await readToolPayload(called);
    if (input.source !== 'happier') return z.parse(customResultSchema, payload);
    if (!called.isError) return { ok: true as const, result: payload };
    const failure = failureSchema.safeParse(payload && typeof payload === 'object' ? { ...payload, ok: false } : null);
    return failure.success ? failure.data : { ok: false as const, errorCode: 'tool_failed', error: 'Session tool failed.' };
}

async function sessionToolOperationInput(operation: ScriptToolOperation, args: Record<string, unknown>, signal?: AbortSignal, toolCallId?: string) {
  const spec = await loadActionSpecAsync(SESSION_TOOL_OPERATION_IDS[operation]);
  if (!spec?.bindings?.mcpToolName) {
    throw new Error(`Missing MCP tool binding for action: ${SESSION_TOOL_OPERATION_IDS[operation]}`);
  }
  return { source: 'happier', toolName: spec.bindings.mcpToolName,
    // A script reads the whole answer; only an Agent's own call takes the default number of matches.
    args: operation === 'search' ? { limit: null, ...args } : args, signal, toolCallId };
}

export function callSessionMcpToolByTarget(input: Parameters<typeof callSessionMcpTool>[0], useQualifiedTarget: boolean): Promise<ToolResult> {
  return withSessionMcp(async ({ client }) => {
    const codeMode = client.getServerCapabilities()?.experimental?.[SESSION_MCP_CODE_MODE_CAPABILITY];
    if (!codeMode || !useQualifiedTarget) return callConnectedTool(client, input);
    const args = { source: input.source, tool: input.toolName, args: input.args };
    return unwrapSessionToolCall(await callConnectedTool(client,
      await sessionToolOperationInput('call', args, input.signal, input.toolCallId)));
  }, input.signal, input.sessionContext);
}

export async function callSessionToolOperation(operation: ScriptToolOperation, args: Record<string, unknown>,
  signal?: AbortSignal, toolCallId?: string): Promise<ToolResult> {
  const outcome = await callSessionMcpTool(await sessionToolOperationInput(operation, args, signal, toolCallId));
  return operation === 'call' ? unwrapSessionToolCall(outcome) : outcome;
}

/** What the Session says about itself: whether somebody else asked for its running turn, and whose Session it is. `null`: no answer. */
export async function readSessionAsker(): Promise<Readonly<{ guestTurn: boolean; account?: SessionAccount }> | null> {
  const answer = await withSessionMcp(async ({ client }) => {
    const said = client.getServerCapabilities()?.experimental;
    return { ok: true as const, guestTurn: Boolean(said?.[SESSION_MCP_GUEST_TURN_CAPABILITY]),
      account: sessionAccountSchema.safeParse(said?.[SESSION_MCP_ACCOUNT_CAPABILITY]).data };
  });
  return answer.ok ? answer : null;
}

export async function connectSessionToolScript(signal: AbortSignal) {
  const [{ connectSessionMcpClient, readSessionMcpContextFromEnvironment }, mcpTypes] = await Promise.all([
    import('@/mcp/runtime/sessionMcpLocalClient'),
    loadMcpSdkTypes(),
  ]);
  let context: SessionMcpAgentContext;
  try { context = await readSessionMcpContextFromEnvironment(); }
  catch { return sessionActionTransportUnavailable(); }
  let connection: SessionMcpConnection;
  try { connection = await connectSessionMcpClient(context, signal); }
  catch (error) {
    signal.throwIfAborted();
    return transportFailure(error, mcpTypes.ProtocolError);
  }
  const supported = connection.client.getServerCapabilities()?.experimental?.[SESSION_MCP_CODE_MODE_CAPABILITY]?.scriptRunner === true;
  return { ok: true as const, supported, close: connection.close,
    execute: async (operation: ScriptToolOperation, args: Record<string, unknown>, signal: AbortSignal) => {
      try {
        const outcome = await callConnectedTool(connection.client, await sessionToolOperationInput(operation, args, signal));
        return operation === 'call' ? unwrapSessionToolCall(outcome) : outcome;
      } catch (error) {
        signal.throwIfAborted();
        return transportFailure(error, mcpTypes.ProtocolError);
      }
    },
  };
}

export async function listSessionMcpTools(signal?: AbortSignal): Promise<ToolFailure | Readonly<{
  ok: true; sources: Record<string, Tool[]>; warnings: z.infer<typeof warningsSchema>;
}>> {
  return await withSessionMcp(async ({ client }) => {
    const sources: Record<string, Tool[]> = { happier: [] };
    const warnings: z.infer<typeof warningsSchema> = [];
    if (client.getServerCapabilities()?.experimental?.[SESSION_MCP_CODE_MODE_CAPABILITY]) {
      const outcome = await callConnectedTool(client, await sessionToolOperationInput('search', {}, signal));
      if (!outcome.ok) return outcome;
      const parsed = SessionToolsSearchOutputV1Schema.parse(outcome.result);
      for (const { source, tool, description } of parsed.tools) {
        (sources[source] ??= []).push({ name: tool, description, inputSchema: { type: 'object' } });
      }
      if (parsed.warnings?.length) warnings.push(...parsed.warnings);
      return { ok: true as const, sources, warnings };
    }
    let cursor: string | undefined;
    do {
      const page = await client.listTools({ ...(cursor ? { cursor } : {}), _meta: { [SESSION_MCP_TOOL_SOURCES_META_KEY]: true } },
        signal ? { signal } : undefined);
      for (const tool of page.tools) {
        const source = tool._meta?.[SESSION_MCP_TOOL_SOURCE_META_KEY];
        const key = typeof source === 'string' && source.length > 0 ? source : 'happier';
        (sources[key] ??= []).push(tool);
      }
      const parsed = warningsSchema.safeParse(page._meta?.[SESSION_MCP_TOOL_WARNINGS_META_KEY]);
      if (parsed.success) warnings.push(...parsed.data);
      cursor = page.nextCursor;
    } while (cursor);
    return { ok: true as const, sources, warnings };
  }, signal);
}
