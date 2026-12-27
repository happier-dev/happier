import { DefaultTransport } from '@/agent/transport';

// goose's built-in coding tools (shell, edit, write, read, tree); every other extension is an MCP server.
const GOOSE_BUILT_IN_TOOLS_EXTENSION = 'developer';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export class GooseTransport extends DefaultTransport {
  constructor() {
    super('goose');
  }

  /**
   * goose 1.63.0 sends no ACP `kind` on `tool_call`; `_meta.goose.toolCall` carries
   * `{ toolName, extensionName? }`, where `toolName` may be prefixed with `<extensionName>__`.
   * Built-in coding tools keep their own name; other extension tools use the `mcp__<server>__<tool>` form.
   */
  readToolCallName(meta: Readonly<Record<string, unknown>>): string | null {
    const toolCall = asRecord(asRecord(meta.goose)?.toolCall);
    const reportedName = readString(toolCall?.toolName);
    if (!reportedName) return null;
    const extensionName = readString(toolCall?.extensionName);
    if (!extensionName) return reportedName;
    const prefix = `${extensionName}__`;
    const toolName = reportedName.startsWith(prefix) ? reportedName.slice(prefix.length) : reportedName;
    return extensionName === GOOSE_BUILT_IN_TOOLS_EXTENSION ? toolName : `mcp__${extensionName}__${toolName}`;
  }
}
