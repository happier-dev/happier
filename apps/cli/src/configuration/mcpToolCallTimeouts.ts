import { resolveIntEnvWithBounds } from './resolveIntEnvWithBounds';

export const DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS = 100_000_000;
export const DEFAULT_EXECUTION_RUN_WAIT_MCP_TIMEOUT_GRACE_MS = 60_000;
export const MAX_SAFE_NODE_TIMEOUT_MS = 2_147_000_000;

export function resolveMcpToolCallTimeoutMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  return resolveIntEnvWithBounds('HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS', {
    min: 1,
    max: MAX_SAFE_NODE_TIMEOUT_MS,
    default: DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS,
  }, env);
}

export function resolveExecutionRunWaitMcpTimeoutGraceMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  return resolveIntEnvWithBounds('HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS', {
    min: 0,
    max: MAX_SAFE_NODE_TIMEOUT_MS,
    default: DEFAULT_EXECUTION_RUN_WAIT_MCP_TIMEOUT_GRACE_MS,
  }, env);
}
