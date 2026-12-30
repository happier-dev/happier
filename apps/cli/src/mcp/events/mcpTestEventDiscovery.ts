import { McpEventListFailureSchema, type McpEventListFailure } from '@happier-dev/protocol/mcp/servers/daemonRpcV1';
import { ProtocolError, SdkError, SdkErrorCode, SdkHttpError } from '@/mcp/sdk/client';
import { MCP_HTTP_STREAM_CLOSED_CODE } from '@/mcp/bridges/outboundMcpHttpTransport';
import { z } from 'zod/mini';

import { discoverMcpEventDefinitions } from './projectMcpEventsToAutomationCatalog';

export function classifyMcpEventListFailure(error: unknown): McpEventListFailure {
  if (error instanceof ProtocolError) {
    return error.code === MCP_HTTP_STREAM_CLOSED_CODE ? 'no_answer' : 'refused';
  }
  if (error instanceof SdkHttpError && error.status >= 400) {
    return error.status < 500 ? 'refused' : 'no_answer';
  }
  if (error instanceof SyntaxError || error instanceof z.core.$ZodError) return 'wrong_answer';
  if (error instanceof SdkError && (error.code === SdkErrorCode.InvalidResult
    || error.code === SdkErrorCode.UnsupportedResultType || error.code === SdkErrorCode.ClientHttpUnexpectedContent)) return 'wrong_answer';
  return 'no_answer';
}

const bridgedFailure = z.object({ eventListFailure: McpEventListFailureSchema });

export async function discoverMcpEventsForTest(
  params: Parameters<typeof discoverMcpEventDefinitions>[0],
  viaLocalBridge = false,
) {
  try {
    const descriptors = await discoverMcpEventDefinitions(params);
    return { events: { v: 1 as const, configUpdatedAt: 0, descriptors } };
  } catch (error) {
    params.signal?.throwIfAborted();
    if (viaLocalBridge && error instanceof ProtocolError) {
      const held = bridgedFailure.safeParse(error.data);
      if (held.success) return { eventListFailure: held.data.eventListFailure };
    }
    return { eventListFailure: classifyMcpEventListFailure(error) };
  }
}
