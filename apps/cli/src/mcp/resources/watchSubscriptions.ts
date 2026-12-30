import { ResourceTemplate, ProtocolError, ProtocolErrorCode } from '@/mcp/sdk/server';
import type { McpServer, CallToolResult } from '@/mcp/sdk/server';
import { WAIT_ACTION_SPECS, WaitActionInputV1Schema } from '@happier-dev/protocol/actions/specs/wait';
import type { WaitActionInputV1 } from '@happier-dev/protocol';
import type { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { registerMcpSubscriptionSource } from '@/mcp/sdk/protocolBoundary';
import { toMcpToolInputSchema } from '@/mcp/server/toolSchemas';

import { MCP_WATCH_TOOL_NAME } from './watchToolName';

export type McpWatchOptions = Readonly<{
  server: McpServer;
  execute: ReturnType<typeof createActionToolExecutorBridge>['executeActionByToolName'];
  defaultSessionId: string;
  isEnabled?: () => boolean;
  /** HTTP request servers share the existing passive feed owner. */
  session?: McpWatchSession;
  supportsSubscriptions?: boolean;
  subscribeToolsChanged?: (listener: () => Promise<void>) => () => void;
}>;
const PREFIX = 'happier://watch/';
type Snapshot = Readonly<{ target: WaitActionInputV1['target']; condition: WaitActionInputV1['condition']; snapshot: unknown }>;
type Observation = Readonly<{ controller: AbortController; baseline: Promise<Snapshot>; done: Promise<void> }>;
export type McpWatchListChangedKind = 'tools' | 'prompts' | 'resources';
export type McpWatchListChangedMethod = 'notifications/tools/list_changed' | 'notifications/prompts/list_changed' | 'notifications/resources/list_changed';
export type McpWatchListChangedNotificationSender = (method: McpWatchListChangedMethod) => Promise<void>;
type WatchSubscriber = symbol | null;
export type McpWatchSession = {
  signal: AbortSignal;
  subscriptions: Map<string, Observation>;
  subscribers: Map<string, Map<WatchSubscriber, () => Promise<void>>>;
  listChangedSubscribers: Set<(kind: McpWatchListChangedKind) => Promise<void>>;
  attachNotificationStream(send: (uri: string) => Promise<void>): void;
  attachListChangedStream(send: McpWatchListChangedNotificationSender): void;
  notify(uri: string): Promise<void>;
  notifyListChanged(kind: McpWatchListChangedKind): Promise<void>;
  close(): Promise<void>;
};

/** One passive feed set shared by legacy resource watches and native subscriptions. */
export function createMcpWatchSession(
  initialNotify?: (uri: string) => Promise<void>,
  initialNotifyListChanged?: McpWatchListChangedNotificationSender,
): McpWatchSession {
  const controller = new AbortController();
  const subscriptions = new Map<string, Observation>();
  const subscribers = new Map<string, Map<WatchSubscriber, () => Promise<void>>>();
  const listChangedSubscribers = new Set<(kind: McpWatchListChangedKind) => Promise<void>>();
  let notify = initialNotify;
  let notifyListChanged = initialNotifyListChanged;
  return {
    signal: controller.signal, subscriptions, subscribers, listChangedSubscribers,
    attachNotificationStream(send) { notify = send; },
    attachListChangedStream(send) { notifyListChanged = send; },
    async notify(uri) { if (!controller.signal.aborted) await notify?.(uri); },
    async notifyListChanged(kind) {
      if (controller.signal.aborted) return;
      await Promise.all([notifyListChanged?.(`notifications/${kind}/list_changed`),
        ...[...listChangedSubscribers].map(send => send(kind))]);
    },
    async close() {
      controller.abort();
      const observations = [...subscriptions.values()];
      subscriptions.clear();
      subscribers.clear();
      listChangedSubscribers.clear();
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
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Invalid Happier watch resource URI');
  }
}

/** Both factories consume the same passive Action observation. */
export function createMcpWatchObservation(options: Pick<McpWatchOptions, 'execute' | 'defaultSessionId' | 'isEnabled'>) {
  const { execute } = options;
  function observe(input: WaitActionInputV1, lifetime: AbortSignal, onChange?: () => Promise<void>) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, lifetime]);
    let resolve!: (value: Snapshot) => void;
    let reject!: (error: unknown) => void;
    let initial = true;
    const baseline = new Promise<Snapshot>((yes, no) => { resolve = yes; reject = no; });
    const done = (async () => {
      if (options.isEnabled?.() === false) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Watch is unavailable', {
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
      if (initial || !result.ok) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Watch observation refused', result.ok ? result.result : result);
      }
    })();
    // A terminal refusal/error releases this observer. No replay or polling.
    void done.catch((error: unknown) => { reject(error); }).finally(() => { controller.abort(); });
    return { controller, baseline, done };
  }

  async function read(input: WaitActionInputV1, signal: AbortSignal): Promise<Snapshot> {
    const observation = observe(input, signal);
    try { return await observation.baseline; }
    finally {
      observation.controller.abort();
      await observation.done.catch(() => undefined);
    }
  }

  async function call(args: unknown, signal: AbortSignal): Promise<CallToolResult> {
    const parsed = WaitActionInputV1Schema.safeParse(args);
    if (!parsed.success) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Invalid arguments for watch: ${parsed.error.message}`);
    }
    try {
      const snapshot = await read(parsed.data, signal);
      return { content: [{ type: 'text', text: JSON.stringify({ ...snapshot, resourceUri: resourceUri(parsed.data) }) }] };
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      return { content: [{ type: 'text', text: JSON.stringify(error.data) }], isError: true };
    }
  }
  return { observe, read, call };
}

/** Both wire eras consume the same passive Action observation. */
export function registerMcpWatchSubscriptions(options: McpWatchOptions): void {
  const { server } = options;
  const { observe, read, call } = createMcpWatchObservation(options);
  const session = options.session ?? createMcpWatchSession(uri => server.server.sendResourceUpdated({ uri }));
  const { subscriptions, subscribers } = session;
  const connection = new AbortController();
  const previousClose = server.server.onclose;
  server.server.onclose = () => {
    connection.abort();
    if (!options.session) void session.close();
    previousClose?.();
  };

  const spec = WAIT_ACTION_SPECS[0];
  server.registerTool(MCP_WATCH_TOOL_NAME, {
    title: 'Watch work',
    description: `${spec.description} Returns a readable resource URI for passive observation. Resource updates are change hints; the MCP host decides whether to wake an agent.`,
    inputSchema: toMcpToolInputSchema({ actionId: null, inputSchema: WaitActionInputV1Schema, contextualDefaults: undefined }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  }, (args, ctx) => call(args, AbortSignal.any([connection.signal, ctx.mcpReq.signal])));
  server.registerResource('happier_work_watch', new ResourceTemplate(`${PREFIX}{request}`, { list: undefined }), {
    title: 'Happier work observation', mimeType: 'application/json',
    description: 'Current owner snapshot for an exact Home-qualified watch target.',
  }, async (uri, _variables, ctx) => ({ contents: [{ uri: uri.href, mimeType: 'application/json',
    text: JSON.stringify(await read(resourceInput(uri.href), AbortSignal.any([connection.signal, ctx.mcpReq.signal]))),
  }] }));

  const detach = async (uri: string, subscriber: WatchSubscriber) => {
    const listeners = subscribers.get(uri);
    listeners?.delete(subscriber);
    if (listeners?.size) return;
    subscribers.delete(uri);
    const observation = subscriptions.get(uri);
    if (observation) {
      subscriptions.delete(uri);
      observation.controller.abort();
      await observation.done.catch(() => undefined);
    }
  };
  const subscribe = async (uri: string, subscriber: WatchSubscriber, notify: () => Promise<void>, signal: AbortSignal) => {
    const input = resourceInput(uri);
    let listeners = subscribers.get(uri);
    if (!listeners) { listeners = new Map(); subscribers.set(uri, listeners); }
    listeners.set(subscriber, notify);
    let observation = subscriptions.get(uri);
    if (!observation) {
      observation = observe(input, session.signal, async () => {
        await Promise.all([...(subscribers.get(uri)?.values() ?? [])].map(send => send()));
      });
      subscriptions.set(uri, observation);
      const current = observation;
      void current.done.catch(() => undefined).finally(() => {
        if (subscriptions.get(uri) === current) { subscriptions.delete(uri); subscribers.delete(uri); }
      });
    }
    const abort = () => { void detach(uri, subscriber); };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    try { await observation.baseline; return observation; }
    catch (error) { await detach(uri, subscriber); throw error; }
    finally { signal.removeEventListener('abort', abort); }
  };

  server.server.setRequestHandler('resources/subscribe', async (request, ctx) => {
    if (options.supportsSubscriptions === false) throw new ProtocolError(ProtocolErrorCode.InvalidRequest,
      'Watch subscriptions require a persistent MCP notification session',
      { code: 'watch_subscriptions_unavailable', reason: 'no_persistent_notification_session' });
    await subscribe(request.params.uri, null, () => options.session && options.supportsSubscriptions === true
      ? session.notify(request.params.uri) : server.server.sendResourceUpdated({ uri: request.params.uri }), ctx.mcpReq.signal);
    return {};
  });
  server.server.setRequestHandler('resources/unsubscribe', async request => {
    await detach(request.params.uri, null);
    return {};
  });
  registerMcpSubscriptionSource(server, async (filter, signal, notify) => {
    const subscriber = Symbol('watch feed');
    const listChanged = (kind: McpWatchListChangedKind) => filter[`${kind}ListChanged`]
      ? notify({ method: `notifications/${kind}/list_changed` }) : Promise.resolve();
    const watchesCatalog = filter.toolsListChanged || filter.promptsListChanged || filter.resourcesListChanged;
    if (watchesCatalog) session.listChangedSubscribers.add(listChanged);
    const unsubscribeTools = filter.toolsListChanged ? options.subscribeToolsChanged?.(() => listChanged('tools')) : undefined;
    const uris = [...new Set(filter.resourceSubscriptions ?? [])];
    let resolveStopped!: () => void;
    const stopped = new Promise<void>(resolve => { resolveStopped = resolve; });
    const abort = () => { resolveStopped(); for (const uri of uris) void detach(uri, subscriber); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      const observations = await Promise.all(uris.map(uri => subscribe(uri, subscriber,
        () => notify({ method: 'notifications/resources/updated', params: { uri } }), signal)));
      if (signal.aborted) abort();
      const completed = Promise.all(observations.map(observation => observation.done));
      // A grouped HTTP filter can still have catalog notifications after its resource observations end.
      await Promise.race([stopped, completed.then(() => watchesCatalog || observations.length === 0 ? stopped : undefined)]);
    } finally {
      signal.removeEventListener('abort', abort);
      session.listChangedSubscribers.delete(listChanged);
      unsubscribeTools?.();
      await Promise.all(uris.map(uri => detach(uri, subscriber)));
    }
  });
}
