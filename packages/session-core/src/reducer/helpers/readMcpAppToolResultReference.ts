import { SESSION_TOOLS_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  createHappierActionToolNameIndex,
  isRecord,
  readHappierActionExecuteActionId,
  readHappierActionId,
  readHappierActionToolPayload,
} from '@happier-dev/protocol/actions/happierActionToolResult';
import { SESSION_TOOLS_ACTION_SPECS_V1, SessionToolsCallInputV1Schema } from '@happier-dev/protocol/actions/specs/sessionTools';
import { McpAppJsonObjectV1Schema, readMcpAppToolResultV1 } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';
import { parseMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';

import type { McpAppToolResultReference, ToolCall } from '../../messages/messageTypes.js';

const isSessionToolsCall = (id: string): id is typeof SESSION_TOOLS_CALL_ACTION_ID_V1 => id === SESSION_TOOLS_CALL_ACTION_ID_V1;
const sessionToolsSpec = SESSION_TOOLS_ACTION_SPECS_V1.find(spec => isSessionToolsCall(spec.id));
const sessionToolsNames = createHappierActionToolNameIndex([
  { actionId: SESSION_TOOLS_CALL_ACTION_ID_V1, name: sessionToolsSpec?.bindings.mcpToolName },
]);

/** Project an accepted terminal result once. The Session remains the app resource and origin authority. */
export function readMcpAppToolResultReference(tool: ToolCall): McpAppToolResultReference | undefined {
  if (tool.state !== 'completed') return undefined;
  const identity = parseMcpToolWireNameV1(tool.name);
  const direct = identity && identity.server !== 'happier' ? identity : null;
  const managed = readHappierActionId(tool.name, sessionToolsNames) !== null;
  const wrapped = !direct && !managed && readHappierActionExecuteActionId(tool.name, tool.input, isSessionToolsCall) !== null;
  if (!direct && !managed && !wrapped) return undefined;

  const app = readMcpAppToolResultV1(tool.result, tool.input);
  if (!app) return undefined;
  const result = McpAppJsonObjectV1Schema.safeParse(app.result);
  if (!result.success) return undefined;

  const payload = readHappierActionToolPayload(tool.input);
  if (!direct) {
    const input = wrapped && isRecord(payload) ? readHappierActionToolPayload(payload.input) : payload;
    const call = SessionToolsCallInputV1Schema.safeParse(input);
    return call.success ? { appRef: app.appRef, input: call.data.args ?? {}, title: call.data.tool, result: result.data } : undefined;
  }
  const { _mcp: _display, happierToolsShellBridge: _shell, ...args } = isRecord(payload) ? payload : {};
  const input = McpAppJsonObjectV1Schema.safeParse(args);
  return input.success
    ? { appRef: app.appRef, input: input.data, title: direct.tool, result: result.data }
    : undefined;
}
