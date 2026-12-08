import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { sessionMcpCustomToolsHandler, type SessionMcpCustomToolsBridge } from '@/mcp/runtime/sessionMcpToolsBridge';
import { unknownBuiltInHappierToolFailure } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { formatHappierMcpToolFailure } from './registerHappierMcpBuiltInTools';

type McpRequestHandler = (request: unknown, extra: unknown) => unknown;

function readCallToolRequestName(request: unknown): string {
  if (request && typeof request === 'object'
    && 'method' in request && request.method === 'tools/call'
    && 'params' in request && request.params && typeof request.params === 'object'
    && 'name' in request.params && typeof request.params.name === 'string') {
    return request.params.name;
  }
  return CallToolRequestSchema.parse(request).params.name;
}

/** Install before registering tools; the SDK owns both the inventory and its change signal. */
export function cacheMcpToolList(server: McpServer, options?: Readonly<{
  sessionToolsBridge?: SessionMcpCustomToolsBridge; executionSignal?: AbortSignal; toolCallIdMetaKey?: string;
  getRegisteredToolNames?: () => readonly string[];
  beforeListTools?: () => boolean | void;
  beforeCallTool?: () => boolean | void;
}>): void {
  // The SDK's generic handler signature cannot be re-declared by a wrapper; it is typed at this boundary only.
  const setRequestHandler = server.server.setRequestHandler.bind(server.server) as (schema: unknown, handler: McpRequestHandler) => void;
  let cachedNamesSource: readonly string[] | undefined;
  let cachedNamesSet: ReadonlySet<string> | undefined;
  let invalidateList = () => {};
  const invalidate = () => {
    invalidateList();
    cachedNamesSource = undefined;
    cachedNamesSet = undefined;
  };
  server.server.setRequestHandler = ((schema: unknown, handler: McpRequestHandler) => {
    const register = (native: McpRequestHandler) => {
      const registered = schema === CallToolRequestSchema && (options?.getRegisteredToolNames || options?.beforeCallTool)
        ? (request: unknown, extra: unknown) => {
          if (options?.beforeCallTool?.() === true) invalidate();
          if (options?.getRegisteredToolNames) {
            const name = readCallToolRequestName(request);
            const names = options.getRegisteredToolNames();
            if (names !== cachedNamesSource || !cachedNamesSet) {
              cachedNamesSource = names;
              cachedNamesSet = new Set(names);
            }
            if (!cachedNamesSet.has(name)) {
              return formatHappierMcpToolFailure(unknownBuiltInHappierToolFailure(name));
            }
          }
          return native(request, extra);
        } : native;
      setRequestHandler(schema, options?.sessionToolsBridge
        ? sessionMcpCustomToolsHandler({ schema, native: registered, bridge: options.sessionToolsBridge,
          executionSignal: options.executionSignal, toolCallIdMetaKey: options.toolCallIdMetaKey }) : registered);
    };
    if (schema !== ListToolsRequestSchema) {
      register(handler);
      return;
    }
    let cached: unknown;
    invalidateList = () => { cached = undefined; };
    // SDK 1.25.3 projects its live registered tools synchronously here. A
    // failed projection throws before assignment and is not cached.
    register((request, extra) => {
      if (options?.beforeListTools?.() === true) invalidate();
      return cached ??= handler(request, extra);
    });
  }) as typeof server.server.setRequestHandler;
  const sendToolListChanged = server.sendToolListChanged.bind(server);
  server.sendToolListChanged = () => {
    invalidate();
    sendToolListChanged();
  };
}
