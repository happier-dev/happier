import { randomUUID } from 'node:crypto';
import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { ErrorCode, McpError, SubscribeRequestSchema, UnsubscribeRequestSchema, type CallToolResult, type ServerRequest, type ServerNotification } from '@modelcontextprotocol/sdk/types.js';
import {
  isMcpProtocol2026OrNewer,
  MCP_RESULT_TYPE_COMPLETE,
  MCP_SUBSCRIPTION_ID_META_KEY,
  McpSubscriptionsListenRequestSchema,
  McpSubscriptionsUnlistenRequestSchema,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { WAIT_ACTION_SPECS, WaitActionInputV1Schema } from '@happier-dev/protocol/actions/specs/wait';
import type { WaitActionInputV1 } from '@happier-dev/protocol';
import type { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { getAttachedMcpProtocolVersion } from '@/mcp/sdk/protocolBoundary';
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

export type McpWatchNotificationOptions = Readonly<{
  subscriptionId?: string;
}>;

export type McpWatchListChangedFlags = Readonly<{
  toolsListChanged?: true;
  promptsListChanged?: true;
  resourcesListChanged?: true;
}>;

export type McpWatchListChangedKind = 'tools' | 'prompts' | 'resources';

export type McpWatchListChangedMethod =
  | 'notifications/tools/list_changed'
  | 'notifications/prompts/list_changed'
  | 'notifications/resources/list_changed';

export type McpWatchListChangedNotificationSender = (
  method: McpWatchListChangedMethod,
  options?: McpWatchNotificationOptions,
) => Promise<void>;

const LIST_CHANGED_METHOD_BY_KIND: Readonly<Record<McpWatchListChangedKind, McpWatchListChangedMethod>> = {
  tools: 'notifications/tools/list_changed',
  prompts: 'notifications/prompts/list_changed',
  resources: 'notifications/resources/list_changed',
};

const LIST_CHANGED_FLAG_BY_KIND: Readonly<Record<McpWatchListChangedKind, keyof McpWatchListChangedFlags>> = {
  tools: 'toolsListChanged',
  prompts: 'promptsListChanged',
  resources: 'resourcesListChanged',
};

const LIST_CHANGED_KIND_BY_METHOD: Readonly<Record<string, McpWatchListChangedKind>> = {
  'notifications/tools/list_changed': 'tools',
  'notifications/prompts/list_changed': 'prompts',
  'notifications/resources/list_changed': 'resources',
};

export type McpWatchSession = {
  signal: AbortSignal;
  subscriptions: Map<string, Observation>;
  subscriptionUris: Map<string, Set<string>>;
  subscriptionListChanged?: Map<string, McpWatchListChangedFlags>;
  usesSubscriptions2026?: boolean;
  attachNotificationStream(send: (uri: string, options?: McpWatchNotificationOptions) => Promise<void>): void;
  attachListChangedStream?(
    send: McpWatchListChangedNotificationSender,
    options?: Readonly<{ ifUnset?: boolean }>,
  ): void;
  notify(uri: string, options?: McpWatchNotificationOptions): Promise<void>;
  notifyListChanged?(kind: McpWatchListChangedKind): Promise<void>;
  close(): Promise<void>;
};

/** One passive feed set per MCP notification session; never a second wait owner. */
export function createMcpWatchSession(
  initialNotify?: (uri: string, options?: McpWatchNotificationOptions) => Promise<void>,
  initialNotifyListChanged?: McpWatchListChangedNotificationSender,
): McpWatchSession {
  const controller = new AbortController();
  const subscriptions = new Map<string, Observation>();
  const subscriptionUris = new Map<string, Set<string>>();
  const subscriptionListChanged = new Map<string, McpWatchListChangedFlags>();
  let notify = initialNotify;
  let notifyListChangedSender = initialNotifyListChanged;
  return {
    signal: controller.signal,
    subscriptions,
    subscriptionUris,
    subscriptionListChanged,
    attachNotificationStream(send: (uri: string, options?: McpWatchNotificationOptions) => Promise<void>) { notify = send; },
    attachListChangedStream(
      send: McpWatchListChangedNotificationSender,
      streamOptions?: Readonly<{ ifUnset?: boolean }>,
    ) {
      if (streamOptions?.ifUnset && notifyListChangedSender) return;
      notifyListChangedSender = send;
    },
    async notify(uri: string, options?: McpWatchNotificationOptions) { if (!controller.signal.aborted) await notify?.(uri, options); },
    async notifyListChanged(kind: McpWatchListChangedKind) {
      if (controller.signal.aborted || !notifyListChangedSender) return;
      const flagKey = LIST_CHANGED_FLAG_BY_KIND[kind];
      const method = LIST_CHANGED_METHOD_BY_KIND[kind];
      const matchingSubscriptionIds: string[] = [];
      for (const [subscriptionId, flags] of subscriptionListChanged.entries()) {
        if (flags[flagKey] === true) matchingSubscriptionIds.push(subscriptionId);
      }
      if (matchingSubscriptionIds.length > 0) {
        await Promise.all(matchingSubscriptionIds.map((subscriptionId) => notifyListChangedSender!(method, { subscriptionId })));
      }
    },
    async close() {
      controller.abort();
      const observations = [...subscriptions.values()];
      subscriptions.clear();
      subscriptionUris.clear();
      subscriptionListChanged.clear();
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
  const originalServerNotification = server.server.notification.bind(server.server);
  const sendListChangedNotification: McpWatchListChangedNotificationSender = async (method, notifyOptions) => {
    await originalServerNotification({
      method,
      ...(notifyOptions?.subscriptionId
        ? { params: { _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: notifyOptions.subscriptionId } } }
        : {}),
    });
  };
  const session = options.session ?? createMcpWatchSession(async (uri, notifyOptions) => {
    if (notifyOptions?.subscriptionId) {
      await originalServerNotification({
        method: 'notifications/resources/updated',
        params: {
          uri,
          _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: notifyOptions.subscriptionId },
        },
      });
      return;
    }
    await server.server.sendResourceUpdated({ uri });
  }, sendListChangedNotification);
  if (options.session && options.supportsSubscriptions !== false) {
    options.session.attachListChangedStream?.(sendListChangedNotification, { ifUnset: true });
  }
  const { subscriptions, subscriptionUris } = session;
  const subscriptionListChanged = session.subscriptionListChanged ?? new Map<string, McpWatchListChangedFlags>();
  server.server.notification = (async (notification, notificationOptions) => {
    const listChangedKind = LIST_CHANGED_KIND_BY_METHOD[notification.method];
    if (listChangedKind) {
      const existingMeta = (notification.params as { _meta?: Record<string, unknown> } | undefined)?._meta;
      if (typeof existingMeta?.[MCP_SUBSCRIPTION_ID_META_KEY] === 'string') {
        return await originalServerNotification(notification, notificationOptions);
      }
      const flagKey = LIST_CHANGED_FLAG_BY_KIND[listChangedKind];
      const matchingSubscriptionIds: string[] = [];
      for (const [subscriptionId, flags] of subscriptionListChanged.entries()) {
        if (flags[flagKey] === true) matchingSubscriptionIds.push(subscriptionId);
      }
      if (matchingSubscriptionIds.length > 0) {
        await Promise.all(matchingSubscriptionIds.map((subscriptionId) => originalServerNotification({
          ...notification,
          params: {
            ...(notification.params ?? {}),
            _meta: {
              ...(existingMeta ?? {}),
              [MCP_SUBSCRIPTION_ID_META_KEY]: subscriptionId,
            },
          },
        }, notificationOptions)));
        return;
      }
      if (
        session.usesSubscriptions2026 === true
        || isMcpProtocol2026OrNewer(getAttachedMcpProtocolVersion(server))
        || subscriptionListChanged.size > 0
        || subscriptionUris.size > 0
      ) {
        return;
      }
    }
    return await originalServerNotification(notification, notificationOptions);
  }) as typeof server.server.notification;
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

  const spec = WAIT_ACTION_SPECS[0];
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
    notifyOptions: McpWatchNotificationOptions | undefined,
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
      if (!observation.controller.signal.aborted) await session.notify(uri, notifyOptions);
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
    subscribeWatchUri(request.params.uri, undefined, extra));
  server.server.setRequestHandler(UnsubscribeRequestSchema, async (request) =>
    unsubscribeWatchUri(request.params.uri));

  // 2026-07-28 subscriptions/listen & subscriptions/unlisten on the same McpWatchSession
  server.server.setRequestHandler(McpSubscriptionsListenRequestSchema, async (request, extra) => {
    session.usesSubscriptions2026 = true;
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
    const uris = [
      ...(request.params.notifications?.resourceSubscriptions ?? []),
      ...(request.params.resourceSubscriptions ?? []),
      ...(request.params.uri ? [request.params.uri] : []),
    ];
    const toolsListChanged = (request.params.notifications?.toolsListChanged ?? request.params.toolsListChanged) === true;
    const promptsListChanged = (request.params.notifications?.promptsListChanged ?? request.params.promptsListChanged) === true;
    const resourcesListChanged = (request.params.notifications?.resourcesListChanged ?? request.params.resourcesListChanged) === true;
    const listChangedFlags: McpWatchListChangedFlags = {
      ...(toolsListChanged ? { toolsListChanged: true as const } : {}),
      ...(promptsListChanged ? { promptsListChanged: true as const } : {}),
      ...(resourcesListChanged ? { resourcesListChanged: true as const } : {}),
    };
    const hasListChangedFlag = toolsListChanged || promptsListChanged || resourcesListChanged;
    if (uris.length === 0 && !hasListChangedFlag) {
      throw new McpError(ErrorCode.InvalidParams, 'subscriptions/listen requires at least one resourceSubscriptions URI or list-changed flag');
    }
    const metaSubId = request.params._meta?.[MCP_SUBSCRIPTION_ID_META_KEY];
    const subscriptionId = typeof metaSubId === 'string' && metaSubId.trim().length > 0
      ? metaSubId.trim()
      : randomUUID();
    const uniqueUris = [...new Set(uris)];
    const subscribeResults = await Promise.allSettled(
      uniqueUris.map(async (uri) => {
        await subscribeWatchUri(uri, { subscriptionId }, extra);
        return uri;
      }),
    );
    let firstFailure: unknown;
    let hasFailure = false;
    const succeededUris: string[] = [];
    for (const result of subscribeResults) {
      if (result.status === 'fulfilled') {
        succeededUris.push(result.value);
      } else if (!hasFailure) {
        hasFailure = true;
        firstFailure = result.reason;
      }
    }
    if (hasFailure) {
      await Promise.allSettled(succeededUris.map((uri) => unsubscribeWatchUri(uri)));
      throw firstFailure;
    }
    const subscribedUris = [...uris];
    if (subscribedUris.length > 0) {
      subscriptionUris.set(subscriptionId, new Set(subscribedUris));
    }
    if (hasListChangedFlag) {
      subscriptionListChanged.set(subscriptionId, listChangedFlags);
    }
    const acknowledgedFilter = {
      ...(subscribedUris.length > 0 ? { resourceSubscriptions: subscribedUris } : {}),
      ...listChangedFlags,
    };
    await server.server.notification({
      method: 'notifications/subscriptions/acknowledged',
      params: {
        notifications: acknowledgedFilter,
        ...acknowledgedFilter,
        _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: subscriptionId },
      },
    });
    return {
      resultType: MCP_RESULT_TYPE_COMPLETE,
      _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: subscriptionId },
    };
  });
  server.server.setRequestHandler(McpSubscriptionsUnlistenRequestSchema, async (request) => {
    session.usesSubscriptions2026 = true;
    const uris = new Set<string>([
      ...(request.params.notifications?.resourceSubscriptions ?? []),
      ...(request.params.resourceSubscriptions ?? []),
      ...(request.params.uri ? [request.params.uri] : []),
    ]);
    const metaSubId = request.params._meta?.[MCP_SUBSCRIPTION_ID_META_KEY];
    const subscriptionId = request.params.subscriptionId
      ?? (typeof metaSubId === 'string' && metaSubId.trim().length > 0 ? metaSubId.trim() : undefined);
    if (subscriptionId) {
      const tracked = subscriptionUris.get(subscriptionId);
      if (tracked) {
        for (const uri of tracked) uris.add(uri);
        subscriptionUris.delete(subscriptionId);
      }
      subscriptionListChanged.delete(subscriptionId);
    }
    await Promise.all([...uris].map((uri) => unsubscribeWatchUri(uri)));
    return { resultType: MCP_RESULT_TYPE_COMPLETE };
  });
}
