import { createMcpHandler, InMemoryServerEventBus, ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode, SUBSCRIPTION_ID_META_KEY, SERVER_INFO_META_KEY } from '@/mcp/sdk/server';
import type { McpServer, Server, McpServerFactory, McpHttpHandler, CreateMcpHandlerOptions, ServerEvent, Notification, SubscriptionFilter, Transport, JSONRPCErrorResponse } from '@/mcp/sdk/server';
import { RequestIdSchema, SubscriptionsAcknowledgedNotificationSchema } from '@/mcp/sdk/core';
import { readMcpHttpEventStream } from '@happier-dev/protocol/mcp/protocol2026V1';
import { serveStdio, StdioServerTransport } from '@/mcp/sdk/serverStdio';
import type { ServeStdioOptions, StdioServerHandle } from '@/mcp/sdk/serverStdio';

export type SdkToolSchema = NonNullable<Parameters<McpServer['registerTool']>[1]['inputSchema']>;
export function isMcpOAuthInvalidClientError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  if (cause.name === 'InvalidClientError') return true;
  return ('code' in cause && cause.code === 'invalid_client') || ('errorCode' in cause && cause.errorCode === 'invalid_client');
}

/** A domain feed, independent of the SDK's wire subscription and disposable HTTP server. */
export type McpSubscriptionSource = (
  filter: SubscriptionFilter,
  signal: AbortSignal,
  notify: (notification: Notification) => Promise<void>,
) => Promise<void>;
const subscriptionSources = new WeakMap<object, McpSubscriptionSource>();
export function registerMcpSubscriptionSource(server: McpServer | Server, source: McpSubscriptionSource): void {
  subscriptionSources.set(server, source);
}

/** A catalog publisher with no resource feed uses the same native source lifetime. */
export function registerMcpToolsChangedSource(
  server: McpServer | Server,
  subscribe: (listener: () => Promise<void>) => () => void,
): void {
  registerMcpSubscriptionSource(server, async (filter, signal, notify) => {
    const unsubscribe = filter.toolsListChanged
      ? subscribe(() => notify({ method: 'notifications/tools/list_changed' })) : undefined;
    let stop!: () => void;
    try {
      await new Promise<void>(resolve => {
        stop = resolve;
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
      });
    } finally { signal.removeEventListener('abort', stop); unsubscribe?.(); }
  });
}

function sourceNotification(notification: Notification): Notification {
  const { _meta, ...params } = notification.params ?? {};
  if (!_meta) return notification;
  const { [SUBSCRIPTION_ID_META_KEY]: _subscription, [SERVER_INFO_META_KEY]: _server, ...metadata } = _meta;
  return { ...notification, params: { ...params, ...(Object.keys(metadata).length ? { _meta: metadata } : {}) } };
}

function changeEvent(notification: Notification): ServerEvent | undefined {
  switch (notification.method) {
    case 'notifications/tools/list_changed': return { kind: 'tools_list_changed', params: notification.params };
    case 'notifications/prompts/list_changed': return { kind: 'prompts_list_changed', params: notification.params };
    case 'notifications/resources/list_changed': return { kind: 'resources_list_changed', params: notification.params };
    case 'notifications/resources/updated': {
      const uri = notification.params?.uri;
      return typeof uri === 'string' ? { kind: 'resource_updated', uri, params: notification.params } : undefined;
    }
    default: return undefined;
  }
}

/** Loaded on the first failure: the logger brings the configuration, which a starting MCP bridge does without. */
function logSubscriptionFeedFailure(error: Error): void {
  void import('@/ui/logger').then(({ logger }) => logger.debug('[happierMCP] Subscription feed failed', error)).catch(() => {});
}

function subscriptionRefusal(cause: unknown): JSONRPCErrorResponse['error'] {
  if (cause instanceof ProtocolError) return { code: cause.code, message: cause.message, data: cause.data };
  const message = cause instanceof SdkError && cause.code === SdkErrorCode.ConnectionClosed
    ? cause.message : 'MCP subscription failed';
  return { code: ProtocolErrorCode.InternalError, message };
}

/** Native HTTP serving; each request bus listener owns its domain feed lifetime. */
export function createMcpHttpHandler(factory: McpServerFactory, options: Pick<CreateMcpHandlerOptions, 'onerror'> = {}): McpHttpHandler {
  const reportError = options.onerror ?? logSubscriptionFeedFailure;
  const bus = new InMemoryServerEventBus();
  const handlers = new Set<McpHttpHandler>();
  const notifier = createMcpHandler(factory, { bus, onerror: reportError });
  return {
    bus,
    notify: notifier.notify,
    async fetch(request, requestOptions) {
      let source: McpSubscriptionSource | undefined;
      let subscriptionListener: ((event: ServerEvent) => void) | undefined;
      let refusal: JSONRPCErrorResponse | undefined;
      const controller = new AbortController();
      const signal = AbortSignal.any([request.signal, controller.signal]);
      const handler = createMcpHandler(async context => {
        const product = await factory(context);
        source = subscriptionSources.get(product);
        return product;
      }, { onerror: reportError, bus: {
        publish: event => bus.publish(event),
        subscribe(listener) {
          const unsubscribe = bus.subscribe(listener);
          subscriptionListener = listener;
          return () => { controller.abort(); unsubscribe(); };
        },
      } });
      handlers.add(handler);
      const finish = async () => { controller.abort(); handlers.delete(handler); await handler.close().catch(reportError); };
      try {
        const response = await handler.fetch(new Request(request, { signal }), requestOptions);
        if (!response.body) { await finish(); return response; }
        let body = response.body;
        const feed = source;
        const listener = subscriptionListener;
        if (feed && listener) {
          const [wire, control] = body.tee();
          body = wire;
          void (async () => {
            // The SDK's initial acknowledgement contains the approved filter.
            const frames = readMcpHttpEventStream(control);
            // The tee branch cancels only once the wire branch also settles.
            const ack = await frames.next().finally(() => { void frames.return(undefined); });
            if (signal.aborted) return;
            const { params } = SubscriptionsAcknowledgedNotificationSchema.parse(ack.value);
            const id = RequestIdSchema.parse(params._meta?.[SUBSCRIPTION_ID_META_KEY]);
            try {
              await feed(params.notifications, signal, async notification => {
                const event = changeEvent(sourceNotification(notification));
                if (event) listener(event);
              });
            } catch (error) {
              if (signal.aborted) return;
              refusal = { jsonrpc: '2.0', id, error: subscriptionRefusal(error) };
              throw error;
            }
            if (!signal.aborted) void handler.close().catch(reportError);
          })().catch(error => {
            if (signal.aborted) return;
            // Abort the SDK's stream without generating its successful completion frame.
            controller.abort(error);
            reportError(error instanceof Error ? error : new Error(String(error)));
          });
        }
        const reader = body.getReader();
        return new Response(new ReadableStream<Uint8Array>({
          async pull(stream) {
            try {
              const result = await reader.read();
              if (result.done) {
                if (refusal && !request.signal.aborted) {
                  stream.enqueue(new TextEncoder().encode(`event: message\ndata: ${JSON.stringify(refusal)}\n\n`));
                }
                stream.close();
                await finish();
              } else stream.enqueue(result.value);
            } catch (error) { stream.error(error); await finish(); }
          },
          async cancel(reason) { await reader.cancel(reason); await finish(); },
        }), response);
      } catch (error) { await finish(); throw error; }
    },
    async close() { await Promise.all([...handlers].map(handler => handler.close())); await notifier.close(); },
  };
}

/** The SDK owns era selection, filtering, acknowledgements and subscription identifiers. */
export function serveMcpStdio(factory: McpServerFactory, options: ServeStdioOptions = {}): StdioServerHandle {
  const wire = options.transport ?? new StdioServerTransport();
  const legacyCatalog = Symbol('legacy catalog');
  const filters = new Map<string | number | typeof legacyCatalog, Map<string, SubscriptionFilter>>();
  const feeds = new Map<string, AbortController>();
  let product: McpServer | Server | undefined;
  let source: McpSubscriptionSource | undefined;
  let serving: StdioServerHandle | undefined;
  const reportError = (error: unknown) => {
    const cause = error instanceof Error ? error : new Error(String(error));
    if (options.onerror) options.onerror(cause);
    else logSubscriptionFeedFailure(cause);
  };
  const refresh = () => {
    // Keep each honored URI/category alive until its last SDK listener leaves.
    // Restarting the union would replace surviving watches' baselines.
    const desired = new Map<string, SubscriptionFilter>();
    for (const subscribed of filters.values()) {
      for (const [key, filter] of subscribed) desired.set(key, filter);
    }
    for (const [key, controller] of feeds) {
      if (desired.has(key)) continue;
      feeds.delete(key);
      controller.abort();
    }
    const currentProduct = product;
    const currentSource = source;
    if (!currentProduct || !currentSource) return;
    const target = 'server' in currentProduct ? currentProduct.server : currentProduct;
    for (const [key, filter] of desired) {
      if (feeds.has(key)) continue;
      const controller = new AbortController();
      feeds.set(key, controller);
      void (async () => {
        let refusal: JSONRPCErrorResponse['error'] | undefined;
        try {
          await currentSource(filter, controller.signal, notification => target.notification(sourceNotification(notification)));
        } catch (error) {
          if (controller.signal.aborted) return;
          reportError(error);
          if (filters.get(legacyCatalog)?.has(key)) {
            await serving?.close().catch(reportError);
            return;
          }
          refusal = subscriptionRefusal(error);
        }
        if (feeds.get(key) !== controller) return;
        feeds.delete(key);
        for (const [id, subscribed] of filters) {
          if (!subscribed.delete(key) || (!refusal && subscribed.size > 0)) continue;
          filters.delete(id);
          if (id === legacyCatalog) continue;
          // The SDK exposes per-listen teardown through its inbound cancellation path.
          transport.onmessage?.({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } });
          const response = refusal
            ? { error: refusal }
            : { result: { resultType: 'complete', _meta: { [SUBSCRIPTION_ID_META_KEY]: id } } };
          void wire.send({ jsonrpc: '2.0', id, ...response }).catch(reportError);
        }
        refresh();
      })();
    }
  };
  const stop = (id: string | number) => { if (filters.delete(id)) refresh(); };
  const closeFeeds = () => { filters.clear(); for (const controller of feeds.values()) controller.abort(); feeds.clear(); };
  const transport: Transport = {
    async start() {
      wire.onmessage = (message, extra) => {
        if ('method' in message && message.method === 'notifications/cancelled') {
          const id = message.params?.requestId;
          if (typeof id === 'string' || typeof id === 'number') stop(id);
        }
        transport.onmessage?.(message, extra);
      };
      wire.onclose = () => { closeFeeds(); transport.onclose?.(); };
      wire.onerror = error => transport.onerror?.(error);
      await wire.start();
    },
    async send(message, sendOptions) {
      if ('method' in message && message.method === 'notifications/resources/updated') {
        const id = message.params?._meta?.[SUBSCRIPTION_ID_META_KEY];
        const uri = message.params?.uri;
        const subscribed = typeof id === 'string' || typeof id === 'number' ? filters.get(id) : undefined;
        // The SDK retains the original filter. A reopened URI belongs only to its current listeners.
        if (subscribed && typeof uri === 'string' && !subscribed.has(`uri:${uri}`)) return;
      }
      await wire.send(message, sendOptions);
      if ('method' in message && message.method === 'notifications/subscriptions/acknowledged' && source && product) {
        const id = message.params?._meta?.[SUBSCRIPTION_ID_META_KEY];
        const filter = message.params?.notifications;
        if ((typeof id === 'string' || typeof id === 'number') && filter && typeof filter === 'object' && Object.keys(filter).length > 0) {
          const honored = filter as SubscriptionFilter;
          const subscribed = new Map<string, SubscriptionFilter>();
          if (honored.toolsListChanged) subscribed.set('tools', { toolsListChanged: true });
          if (honored.promptsListChanged) subscribed.set('prompts', { promptsListChanged: true });
          if (honored.resourcesListChanged) subscribed.set('resources', { resourcesListChanged: true });
          for (const uri of honored.resourceSubscriptions ?? []) subscribed.set(`uri:${uri}`, { resourceSubscriptions: [uri] });
          filters.set(id, subscribed);
          refresh();
        }
      }
    },
    async close() { closeFeeds(); await wire.close(); },
  };
  serving = serveStdio(async context => {
    product = await factory(context);
    source = subscriptionSources.get(product);
    if (context.era === 'legacy' && source) {
      filters.set(legacyCatalog, new Map([['tools', { toolsListChanged: true }]]));
      refresh();
    }
    return product;
  }, { ...options, transport });
  return serving;
}
