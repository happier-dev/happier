import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readHappierActionToolResultCandidates } from '../../actions/happierActionToolResult.js';

export const MCP_APP_RESOURCE_MIME_TYPE = 'text/html;profile=mcp-app';
export const MCP_APP_RESOURCE_EXTENSION_ID = 'io.modelcontextprotocol/ui';
export const MCP_APP_TOOL_ITEM_META_KEY = 'happier/mcp-app-ref';
export const MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1 = 'mcp_app_unavailable';

const appRefSchema = lazyZodSchema(() => z.string().check(z.uuid()));
export const McpAppJsonObjectV1Schema = lazyZodSchema(() => z.record(z.string(), StrictJsonValueSchema));
const readInput = () => ({ sessionId: z.string().check(z.minLength(1)), appRef: appRefSchema });
export const McpAppResourceReadInputV1Schema = lazyZodSchema(() => z.strictObject(readInput()));
export const McpAppToolCallInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...readInput(),
  toolName: z.string().check(z.minLength(1)),
  arguments: McpAppJsonObjectV1Schema,
}));
export const McpAppResourceReadOutputV1Schema = lazyZodSchema(() => z.strictObject({
  html: z.string(),
  connectDomains: z.optional(z.array(z.string())),
  resourceDomains: z.optional(z.array(z.string())),
}));
export type McpAppResourceReadInputV1 = z.infer<typeof McpAppResourceReadInputV1Schema>;
export type McpAppResourceReadOutputV1 = z.infer<typeof McpAppResourceReadOutputV1Schema>;
export type McpAppToolCallInputV1 = z.infer<typeof McpAppToolCallInputV1Schema>;

/** Project a stored Session MCP tool result to the guest's original MCP result. */
export function readMcpAppToolResultV1(raw: unknown, originalInput?: unknown) {
  for (const candidate of readHappierActionToolResultCandidates(raw, originalInput, { includeCustomMcpShellResults: true })) {
    const outcome = readRecord(candidate);
    if (outcome.ok === false || outcome.isError === true) continue;
    const payload = outcome.ok === true ? readRecord(outcome.result) : outcome;
    const { _meta, ...result } = payload.ok === true && !Array.isArray(payload.content) ? readRecord(payload.result) : payload;
    const { [MCP_APP_TOOL_ITEM_META_KEY]: candidateRef, ...guestMetadata } = readRecord(_meta);
    const appRef = appRefSchema.safeParse(candidateRef);
    if (!appRef.success || result.isError === true) continue;
    // Claude may flatten a single text block while retaining the MCP result metadata.
    const content = typeof result.content === 'string' ? [{ type: 'text', text: result.content }] : result.content;
    if (!Array.isArray(content)) continue;
    return { appRef: appRef.data, result: { ...result, content, ...(Object.keys(guestMetadata).length ? { _meta: guestMetadata } : {}) } };
  }
  return null;
}
