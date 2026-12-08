import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { ErrorCode, McpError, SubscribeRequestSchema, UnsubscribeRequestSchema, type CallToolResult, type ServerRequest, type ServerNotification } from '@modelcontextprotocol/sdk/types.js';
import {
  McpSubscriptionsListenRequestSchema,
  McpSubscriptionsUnlistenRequestSchema,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { WaitActionInputV1Schema } from '@happier-dev/protocol/actions/specs/wait';
import type { WaitActionInputV1 } from '@happier-dev/protocol';
import type { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import type { ToolRegistrar } from '@/mcp/server/registerHappierMcpBuiltInTools';

export type McpWatchOptions = Readonly<{
  server: McpServer;
  execute: ReturnType<typeof createActionToolExecutorBridge>['executeActionByToolName'];
  defaultSessionId: string;
  isEnabled?: () => boolean;
  /** HTTP notifications outlive an individual request server. */
  session?: McpWatchSession;
  /**
   * False on stateless / headerless HTTP requests that close immediately after
   * the response and have no persistent notification session. Read-only `watch`
   * tool calls and resource reads remain available, while `resources/subscribe`
   * and `subscriptions/listen` fail closed with a typed unavailable error.
   */
  supportsSubscriptions?: boolean;
}>;

export const MCP_WATCH_TOOL_NAME = 'watch';

const PREFIX = 'happier://watch/';
type Snapshot = Readonly<{ target: WaitActionInputV1['target']; condition: WaitActionInputV1['condition']; snapshot: unknown }>;
type Observation = Readonly<{ controller: AbortController; baseline: Promise<Snapshot>; done: Promise<void> }>;

export type McpWatchNotificationKind = 'resource' | 'subscription';

export type McpWatchSession = {
  signal: AbortSignal;
  subscriptions: Map<string, Observation>;
  attachNotificationStream(send: (uri: string, kind?: McpWatchNotificationKind) => Promise<void>): void;
  notify(uri: string, kind?: McpWatchNotificationKind): Promise<void>;
  close(): Promise<void>;
};

/** One passive feed set per MCP notification session; never a second wait owner. */
export function createMcpWatchSession(initialNotify?: (uri: string, kind?: McpWatchNotificationKind) => Promise<void>): McpWatchSession {
  const controller = new AbortController();
  const subscriptions = new Map<string, Observation>();
  let notify = initialNotify;
  return {
    signal: controller.signal,
    subscriptions,
    attachNotificationStream(send: (uri: string, kind?: McpWatchNotificationKind) => Promise<void>) { notify = send; },
    async notify(uri: string, kind: McpWatchNotificationKind = 'resource') { if (!controller.signal.aborted) await notify?.(uri, kind); },
    async close() {
      controller.abort();
      const observations = [...subscriptions.values()];
      subscriptions.clear();
      for (const observation of observations) observation.controller.abort();
      await Promise.all(observations.map(observation => observation.done.catch(() => undefined)));
    },
  };
}

function resourceUri(input: WaitActionInputV1): string {
  return PREFIX + Buffer.from(JSON.stringify(input)).toString('base64url');
}

function resourceInput(uri: string): WaitActionInputV1 {
  try {
    if (!uri.startsWith(PREFIX)) throw new Error('Unknown watch resource');
    const input = WaitActionInputV1Schema.parse(JSON.parse(Buffer.from(uri.slice(PREFIX.length), 'base64url').toString('utf8')));
    if (resourceUri(input) !== uri) throw new Error('Noncanonical watch resource');
    return input;
  } catch {
    throw new McpError(ErrorCode.InvalidParams, 'Invalid Happier watch resource URI');
  }
}

/** Connection-local MCP projection of the same passive Action sink as CLI watch. */
export function registerMcpWatchSubscriptions(options: McpWatchOptions): void {
  const { server, execute } = options;
  const session = options.session ?? createMcpWatchSession(async (uri, kind = 'resource') => {
    if (kind === 'subscription') {
      await server.server.notification({ method: 'notifications/subscriptions/updated', params: { uri } });
      return;
    }
    await server.server.sendResourceUpdated({ uri });
  });
  const { subscriptions } = session;
  const connection = new AbortController();
  const previousClose = server.server.onclose;
  server.server.onclose = () => {
    connection.abort();
    if (!options.session) void session.close();
    previousClose?.();
  };

  function observe(input: WaitActionInputV1, onChange?: () => Promise<void>) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, onChange ? session.signal : connection.signal]);
    let resolve!: (value: Snapshot) => void;
    let reject!: (error: unknown) => void;
    let initial = true;
    const baseline = new Promise<Snapshot>((yes, no) => { resolve = yes; reject = no; });
    const done = (async () => {
      if (options.isEnabled?.() === false) {
        throw new McpError(ErrorCode.InvalidParams, 'Watch is unavailable', {
          target: input.target, condition: input.condition, disposition: 'permission_denied',
        });
      }
      const result = await execute('action_execute', { actionId: 'wait', input }, options.defaultSessionId, {
        signal,
        onWaitSnapshot: async (snapshot) => {
          if (signal.aborted) return;
          if (initial) {
            initial = false;
            resolve({ target: input.target, condition: input.condition, snapshot });
          } else if (onChange) {
            await onChange();
          }
        },
      });
      if (initial) {
        throw new McpError(ErrorCode.InvalidParams, 'Watch observation refused', result.ok ? result.result : result);
      }
    })();
    // A terminal refusal/error releases this observer. No replay or polling.
    void done.catch((error: unknown) => { reject(error); }).finally(() => { controller.abort(); });
    return { controller, baseline, done };
  }

  async function read(input: WaitActionInputV1, signal?: AbortSignal): Promise<Snapshot> {
    const observation = observe(input);
    const abort = () => observation.controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    try { return await observation.baseline; }
    finally {
      signal?.removeEventListener('abort', abort);
      abort();
      await observation.done.catch(() => undefined);
    }
  }

  const spec = getActionSpec('wait');
  // The MCP boundary accepts host Mini schemas through the shared registration adapter.
  const tools = server as unknown as ToolRegistrar<RequestHandlerExtra<ServerRequest, ServerNotification>>;
  tools.registerTool(MCP_WATCH_TOOL_NAME, {
    title: 'Watch work',
    description: `${spec.description} Returns a readable resource URI for passive observation. Resource updates are change hints; the MCP host decides whether to wake an agent.`,
    inputSchema: WaitActionInputV1Schema,
    annotations: { readOnlyHint: true, destructiveHint: false },
  }, async (args: unknown, extra?: RequestHandlerExtra<ServerRequest, ServerNotification>): Promise<CallToolResult> => {
    try {
      const input = WaitActionInputV1Schema.parse(args);
      const snapshot = await read(input, extra?.signal);
      return { content: [{ type: 'text', text: JSON.stringify({ ...snapshot, resourceUri: resourceUri(input) }) }] };
    } catch (error) {
      if (!(error instanceof McpError)) throw error;
      return { content: [{ type: 'text', text: JSON.stringify(error.data) }], isError: true };
    }
  });
  server.registerResource('happier_work_watch', new ResourceTemplate(`${PREFIX}{request}`, { list: undefined }), {
    title: 'Happier work observation', mimeType: 'application/json',
    description: 'Current owner snapshot for an exact Home-qualified watch target.',
  }, async (uri, _variables, extra) => ({ contents: [{ uri: uri.href, mimeType: 'application/json',
    text: JSON.stringify(await read(resourceInput(uri.href), extra.signal)),
  }] }));

  const subscribeWatchUri = async (
    uri: string,
    kind: McpWatchNotificationKind,
    extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
  ) => {
    if (options.supportsSubscriptions === false) {
      throw new McpError(
        ErrorCode.InvalidRequest,
        'Watch subscriptions require a persistent MCP notification session (initialize with Mcp-Session-Id or use a persistent transport)',
        {
          code: 'watch_subscriptions_unavailable',
          reason: 'no_persistent_notification_session',
        },
      );
    }
    const input = resourceInput(uri);
    const existing = subscriptions.get(uri);
    if (existing) { await existing.baseline; return {}; }
    const observation = observe(input, async () => {
      if (!observation.controller.signal.aborted) await session.notify(uri, kind);
    });
    subscriptions.set(uri, observation);
    const abort = () => observation.controller.abort();
    extra.signal.addEventListener('abort', abort, { once: true });
    if (extra.signal.aborted) abort();
    void observation.done.catch(() => undefined).finally(() => {
      if (subscriptions.get(uri) === observation) subscriptions.delete(uri);
    });
    try { await observation.baseline; return {}; }
    catch (error) { abort(); throw error; }
    finally { extra.signal.removeEventListener('abort', abort); }
  };

  const unsubscribeWatchUri = async (uri: string) => {
    const observation = subscriptions.get(uri);
    if (observation) {
      subscriptions.delete(uri);
      observation.controller.abort();
      await observation.done.catch(() => undefined);
    }
    return {};
  };

  // 2025-11-25 resource subscriptions
  server.server.setRequestHandler(SubscribeRequestSchema, async (request, extra) =>
    subscribeWatchUri(request.params.uri, 'resource', extra));
  server.server.setRequestHandler(UnsubscribeRequestSchema, async (request) =>
    unsubscribeWatchUri(request.params.uri));

  // 2026-07-28 subscriptions/listen & subscriptions/unlisten on the same McpWatchSession
  server.server.setRequestHandler(McpSubscriptionsListenRequestSchema, async (request, extra) =>
    subscribeWatchUri(request.params.uri, 'subscription', extra));
  server.server.setRequestHandler(McpSubscriptionsUnlistenRequestSchema, async (request) =>
    unsubscribeWatchUri(request.params.uri));
}
