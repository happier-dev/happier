import type { Client, ProtocolError } from '@/mcp/sdk/client';
import { getOutboundMcpListen } from '@/mcp/bridges/outboundMcpListen';
import type { OutboundMcpHttpTransport } from '@/mcp/bridges/outboundMcpHttpTransport';
import {
  isAutomationEventSourceHistoryGapCodeV1,
  MCP_EVENT_PAYLOAD_TOO_LARGE_HISTORY_GAP,
  type AutomationEventSourceHistoryGapCodeV1,
} from '@happier-dev/protocol/automations/automationEventSourceStatusV1';
import type { AutomationEventSourceStatusReportV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import type { AutomationEligibleEventCatalogEntryV1 } from '@happier-dev/protocol/daemon/automationEligibleEvents';
import type { PluginEventAutomationHistoryGapResetActionResultV1 } from '@happier-dev/protocol/automations/automationEventHistoryGapResetActionV1';
import {
  MCP_EVENTS_EXTENSION_ID,
  MCP_SUBSCRIPTION_ID_META_KEY,
  MCP_EVENT_SOURCE_UNAVAILABLE,
  McpEventEnvelopeV1Schema,
  McpEventsActiveNotificationSchema,
  McpEventsErrorNotificationSchema,
  McpEventsEventNotificationSchema,
  McpEventsHeartbeatNotificationSchema,
  McpEventsListChangedNotificationSchema,
  McpEventsListResultSchema,
  McpEventsPollResultSchema,
  McpEventsSubscribeResultSchema,
  McpEventsTerminatedNotificationSchema,
  McpSubscriptionAcknowledgedNotificationSchema,
  type McpEventDefinitionV1,
  type McpEventEnvelopeV1,
  type McpEventsListResult,
  type McpEventsPollResult,
  type McpEventsSubscribeResult,
  type McpEventsUnsubscribeRequestSchema,
  type McpUntrustedExternalEventEnvelopeV1,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { z } from 'zod/mini';

import {
  discoverMcpEventDefinitions,
  projectMcpEventsToAutomationCatalog,
  type ProjectMcpEventsToAutomationCatalogParams,
} from './projectMcpEventsToAutomationCatalog';
import {
  buildMcpEventDedupeKey,
  readMcpEventOccurredAtMs,
  buildMcpEventSourceIdentity,
  McpEventPayloadTooLargeError,
  wrapMcpUntrustedExternalEvent,
} from './sep3415EventSourceIdentity';

const McpEventsStreamAckSchema = z.looseObject({});

function readPollIntervalMs(result: McpEventsPollResult | undefined): number | undefined {
  const ms = result?.nextPollMs;
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

const DEFAULT_POLL_INTERVAL_MS = 15_000;
const MAX_RECENT_OCCURRENCES = 10_000;
const DEFAULT_INITIAL_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;

export type Sep3415EventStreamActiveInfo = Readonly<{
  cursor?: string | null;
  truncated?: boolean;
  heartbeatMs?: number;
}>;

export type Sep3415EventStreamHeartbeatInfo = Readonly<{
  cursor?: string | null;
}>;

export type Sep3415EventStreamRecoverableErrorInfo = Readonly<{
  code?: string | number;
  message?: string;
  data?: unknown;
}>;

export type Sep3415EventStreamHandlers = Readonly<{
  onEvent: (event: McpEventEnvelopeV1) => Promise<void> | void;
  onActive?: (active: Sep3415EventStreamActiveInfo) => Promise<void> | void;
  onHeartbeat?: (heartbeat?: Sep3415EventStreamHeartbeatInfo) => Promise<void> | void;
  onListChanged?: () => void;
  onTruncated?: (cursor?: string | null) => void;
  onRecoverableError?: (error: Sep3415EventStreamRecoverableErrorInfo) => void;
  onTerminated?: (reason?: string, error?: ProtocolError) => void;
  onError?: (error: unknown) => void;
}>;

export type Sep3415EventStreamHandle = Readonly<{
  close: () => Promise<void> | void;
}>;

export type Sep3415ClientTransport = Readonly<{
  listEvents(
    params?: Readonly<{ cursor?: string }>,
    signal?: AbortSignal,
  ): Promise<McpEventsListResult>;
  pollEvents(
    params: Readonly<{
      name: string;
      arguments?: Record<string, unknown>;
      cursor?: string | null;
      maxEvents?: number;
    }>,
    signal?: AbortSignal,
  ): Promise<McpEventsPollResult>;
  openEventStream?(
    params: Readonly<{
      name: string;
      arguments?: Record<string, unknown>;
      cursor?: string | null;
    }>,
    handlers: Sep3415EventStreamHandlers,
    signal: AbortSignal,
  ): Promise<Sep3415EventStreamHandle>;
  subscribeWebhook?(
    params: Readonly<{
      name: string;
      arguments?: Record<string, unknown>;
      callbackUrl: string;
      signingSecret: string;
      cursor?: string;
      ttlMs?: number;
    }>,
    signal?: AbortSignal,
  ): Promise<McpEventsSubscribeResult>;
  unsubscribeWebhook?(
    params: Readonly<{
      name: string;
      arguments?: Record<string, unknown>;
      callbackUrl: string;
    }>,
    signal?: AbortSignal,
  ): Promise<void>;
  onListChanged?(listener: () => void): () => void;
  publishCatalogObservation?(events: McpEventDefinitionV1[], signal: AbortSignal, neededNames: ReadonlySet<string>): Promise<void>;
}>;

const MCP_RELATED_REQUEST_ID_META_KEY = 'io.modelcontextprotocol/related-request-id';
const MCP_HTTP_HEADER_MISMATCH_CODE = -32020;
const LONG_LIVED_STREAM_REQUEST_TIMEOUT_MS = 2_147_483_647;

function readNotificationCorrelationIds(
  params?: Readonly<{
    relatedRequestId?: string | number;
    subscriptionId?: string | number;
    _meta?: Record<string, unknown>;
  }>,
): string[] {
  if (!params) return [];
  const candidates: unknown[] = [
    params._meta?.[MCP_SUBSCRIPTION_ID_META_KEY],
    params._meta?.[MCP_RELATED_REQUEST_ID_META_KEY],
    params.relatedRequestId,
    params._meta?.relatedRequestId,
    params.subscriptionId,
    params._meta?.subscriptionId,
  ];
  const ids: string[] = [];
  for (const value of candidates) {
    if (typeof value === 'string' || typeof value === 'number') {
      const normalized = String(value);
      if (normalized.length > 0 && !ids.includes(normalized)) {
        ids.push(normalized);
      }
    }
  }
  return ids;
}

type RegisteredStreamCallbacks = Readonly<{
  sourceIdentity: string;
  onEvent: (event: McpEventEnvelopeV1) => Promise<void> | void;
  onActive?: (active: Sep3415EventStreamActiveInfo) => Promise<void> | void;
  onHeartbeat?: (heartbeat?: Sep3415EventStreamHeartbeatInfo) => Promise<void> | void;
  onTruncated?: (cursor?: string | null) => void;
  onRecoverableError?: (error: Sep3415EventStreamRecoverableErrorInfo) => void;
  onTerminated?: (reason?: string, code?: number) => void;
  onError?: (error: unknown) => void;
  cleanup: () => void;
}>;

/**
 * Returns true when an MCP server's negotiated capabilities advertise the
 * published SEP-3415 Events Beta extension (`io.modelcontextprotocol/events`).
 */
export function mcpServerAdvertisesEventsExtension(client: Pick<Client, 'getServerCapabilities'>): boolean {
  const caps = client.getServerCapabilities() as Record<string, unknown> | undefined;
  if (!caps || typeof caps !== 'object') return false;
  const experimental = caps.experimental as Record<string, unknown> | undefined;
  if (experimental && typeof experimental === 'object' && MCP_EVENTS_EXTENSION_ID in experimental) {
    return true;
  }
  const extensions = caps.extensions as Record<string, unknown> | undefined;
  if (extensions && typeof extensions === 'object' && MCP_EVENTS_EXTENSION_ID in extensions) {
    return true;
  }
  return 'events' in caps && Boolean(caps.events);
}

/**
 * Adapts a connected `@modelcontextprotocol/client` `Client` into a typed
 * SEP-3415 `Sep3415ClientTransport` supporting `events/list`, `events/poll`,
 * `events/stream`, and Beta event lifecycle notifications.
 */
export function createMcpClientSep3415Transport(client: Client, outputRedaction?: Readonly<{
  redact(value: string): string;
  project(value: unknown): unknown;
}>): Sep3415ClientTransport {
  const eventListenersByName = new Map<string, Set<RegisteredStreamCallbacks>>();
  const streamListenersById = new Map<string, RegisteredStreamCallbacks>();
  const listChangedListeners = new Set<() => void>();
  let notificationHandlersRegistered = false;
  const listen = getOutboundMcpListen(client.transport);
  let catalogWatch: AbortController | undefined;
  let catalogWatchDeclined = false;
  // A current HTTP peer can want an event's arguments in request headers; only its event list says which.
  const routesArguments = listen !== undefined
    && (client.transport as Partial<OutboundMcpHttpTransport>).eventHasArgumentHeaders !== undefined;
  let eventListCurrent = false;

  const listEvents: Sep3415ClientTransport['listEvents'] = async (params, signal) => {
    if (!signal?.aborted) watchEventList();
    const raw = await client.request(
      {
        method: 'events/list',
        ...(params?.cursor ? { params: { cursor: params.cursor } } : {}),
      },
      McpEventsListResultSchema as unknown as Parameters<Client['request']>[1],
      signal ? { signal } : undefined,
    );
    const list = McpEventsListResultSchema.parse(raw);
    if (!list.nextCursor) eventListCurrent = true;
    if (!outputRedaction) return list;
    const events = list.events.filter(event => outputRedaction.redact(event.name) === event.name);
    return McpEventsListResultSchema.parse({ ...list, events: outputRedaction.project(events) });
  };

  async function prepareArgumentHeaders(args: Readonly<Record<string, unknown>> | undefined, signal?: AbortSignal): Promise<void> {
    if (!routesArguments || eventListCurrent || !args || Object.keys(args).length === 0) return;
    await discoverMcpEventDefinitions({ transport: { listEvents }, ...(signal ? { signal } : {}) });
  }

  /** The caller's own retry reads the event list again after the peer refuses the headers. */
  function observeHeaderRefusal<Result>(request: Promise<Result>): Promise<Result> {
    return request.catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === MCP_HTTP_HEADER_MISMATCH_CODE) eventListCurrent = false;
      throw error;
    });
  }

  function notifyListChanged(): void {
    for (const listener of [...listChangedListeners]) {
      listener();
    }
  }

  /** Current peers announce changes on a listen stream. Existing demand reopens a settled watch. */
  function watchEventList(): void {
    if (catalogWatch || catalogWatchDeclined || listChangedListeners.size === 0) return;
    const events = client.getServerCapabilities()?.extensions?.[MCP_EVENTS_EXTENSION_ID] as { listChanged?: unknown } | undefined;
    if (!listen || events?.listChanged !== true) return;
    const controller = new AbortController();
    catalogWatch = controller;
    let accepted = false;
    void listen({ notifications: { eventsListChanged: true } }, {
      signal: controller.signal,
      async onNotification(notification) {
        if (controller.signal.aborted) return;
        if (notification.method === McpSubscriptionAcknowledgedNotificationSchema.shape.method.value) {
          if (accepted) return;
          const acknowledgement = McpSubscriptionAcknowledgedNotificationSchema.safeParse(notification);
          if (!acknowledgement.success || acknowledgement.data.params.notifications?.eventsListChanged !== true) {
            catalogWatchDeclined = true;
            controller.abort();
            return;
          }
          accepted = true;
          // The peer's catalog can have changed before this watch started.
          notifyListChanged();
        } else if (accepted && McpEventsListChangedNotificationSchema.safeParse(notification).success) {
          notifyListChanged();
        }
      },
    }).catch(() => undefined).finally(() => {
      if (catalogWatch === controller) catalogWatch = undefined;
    });
  }

  const projectCursor = (cursor: string | null | undefined) => typeof cursor === 'string'
    && outputRedaction && outputRedaction.redact(cursor) !== cursor
    ? undefined : cursor;
  const projectEvent = (event: McpEventEnvelopeV1): McpEventEnvelopeV1 => {
    if (!outputRedaction) return event;
    if (outputRedaction.redact(event.eventId) !== event.eventId || outputRedaction.redact(event.name) !== event.name) {
      throw new Error('mcp_event_private_identity');
    }
    return McpEventEnvelopeV1Schema.parse({ ...event, data: outputRedaction.project(event.data),
      cursor: projectCursor(event.cursor), timestamp: outputRedaction.redact(event.timestamp) });
  };

  function findCorrelatedStream(
    params?: Readonly<{
      relatedRequestId?: string | number;
      subscriptionId?: string | number;
      _meta?: Record<string, unknown>;
    }>,
  ): { correlated: boolean; stream: RegisteredStreamCallbacks | null } {
    const correlationIds = readNotificationCorrelationIds(params);
    if (correlationIds.length === 0) {
      return { correlated: false, stream: null };
    }
    for (const id of correlationIds) {
      const stream = streamListenersById.get(id);
      if (stream) {
        return { correlated: true, stream };
      }
    }
    return { correlated: true, stream: null };
  }

  function ensureNotificationHandlers(): void {
    if (notificationHandlersRegistered) return;
    notificationHandlersRegistered = true;
    client.setNotificationHandler(McpEventsEventNotificationSchema.shape.method.value, { params: McpEventsEventNotificationSchema.shape.params }, async (params) => {
      const event = projectEvent(McpEventEnvelopeV1Schema.parse(params));
      const { correlated, stream } = findCorrelatedStream(params);
      if (correlated) {
        if (stream) {
          watchEventList();
          await stream.onEvent(event);
        }
        return;
      }
      const listeners = eventListenersByName.get(event.name);
      if (!listeners || listeners.size === 0) return;
      watchEventList();
      const candidates = [...listeners];
      const sourceIdentity = candidates[0]?.sourceIdentity;
      if (candidates.some(listener => listener.sourceIdentity !== sourceIdentity)) {
        // A catalog name does not bind input arguments to an event payload.
        // Keep each candidate's cursor and surface the existing history gap.
        for (const listener of candidates) listener.onTruncated?.();
        return;
      }
      // Each source queues the event now, so a slow one never lets a later position overtake it in another.
      await Promise.all(candidates.map(listener => listener.onEvent(event)));
    });
    client.setNotificationHandler(McpEventsActiveNotificationSchema.shape.method.value, { params: McpEventsActiveNotificationSchema.shape.params }, async (params) => {
      const { stream } = findCorrelatedStream(params);
      if (stream) {
        await stream.onActive?.({
          cursor: projectCursor(params?.cursor),
          truncated: params?.truncated,
          heartbeatMs: params?.heartbeatMs,
        });
      }
    });
    client.setNotificationHandler(McpEventsHeartbeatNotificationSchema.shape.method.value, { params: McpEventsHeartbeatNotificationSchema.shape.params }, async (params) => {
      const { stream } = findCorrelatedStream(params);
      if (stream) {
        watchEventList();
        await stream.onHeartbeat?.({ cursor: projectCursor(params?.cursor) });
      }
    });
    client.setNotificationHandler(McpEventsErrorNotificationSchema.shape.method.value, { params: McpEventsErrorNotificationSchema.shape.params }, (params) => {
      const { stream } = findCorrelatedStream(params);
      if (stream) {
        // Per published MCP Events Beta `events.mdx`, `notifications/events/error`
        // reports a recoverable per-event/stream error and is NOT subscription termination.
        const nested = params?.error;
        const code = nested?.code ?? params?.code;
        const message = nested?.message ?? params?.message;
        const data = nested?.data !== undefined ? nested.data : params?.data;
        stream.onRecoverableError?.({
          code: outputRedaction && typeof code === 'string' ? outputRedaction.redact(code) : code,
          message: outputRedaction && message !== undefined ? outputRedaction.redact(message) : message,
          data: outputRedaction ? outputRedaction.project(data) : data,
        });
      }
    });
    client.setNotificationHandler(McpEventsTerminatedNotificationSchema.shape.method.value, { params: McpEventsTerminatedNotificationSchema.shape.params }, (params) => {
      const { stream } = findCorrelatedStream(params);
      if (stream) {
        stream.cleanup();
        const nested = params?.error;
        const reason = params?.reason
          ?? nested?.message
          ?? (nested?.code !== undefined ? String(nested.code) : undefined);
        const safeReason = outputRedaction && reason !== undefined ? outputRedaction.redact(reason) : reason;
        if (stream.onTerminated) {
          stream.onTerminated(safeReason, typeof nested?.code === 'number' ? nested.code : undefined);
        } else {
          stream.onError?.(new Error(safeReason ?? 'MCP event stream terminated'));
        }
      }
    });
    client.setNotificationHandler(McpEventsListChangedNotificationSchema.shape.method.value, { params: McpEventsListChangedNotificationSchema.shape.params }, notifyListChanged);
  }

  return Object.freeze({
    listEvents,

    async pollEvents(params, signal) {
      if (!signal?.aborted) watchEventList();
      await prepareArgumentHeaders(params.arguments, signal);
      const raw = await observeHeaderRefusal(client.request(
        {
          method: 'events/poll',
          params: {
            name: params.name,
            ...(params.arguments ? { arguments: params.arguments } : {}),
            ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
            ...(params.maxEvents !== undefined ? { maxEvents: params.maxEvents } : {}),
          },
        },
        McpEventsPollResultSchema as unknown as Parameters<Client['request']>[1],
        signal ? { signal } : undefined,
      ));
      const poll = McpEventsPollResultSchema.parse(raw);
      return outputRedaction ? { ...poll, cursor: projectCursor(poll.cursor), events: poll.events.map(projectEvent) } : poll;
    },

    async openEventStream(params, handlers, signal) {
      if (!signal.aborted) watchEventList();
      await prepareArgumentHeaders(params.arguments, signal);
      const { ProtocolError } = await import('@/mcp/sdk/client');
      ensureNotificationHandlers();

      const registeredRequestIds = new Set<string>();
      const onListChanged = handlers.onListChanged;
      const streamAbort = new AbortController();
      let closed = false;

      const callbacks: RegisteredStreamCallbacks = {
        sourceIdentity: buildMcpEventSourceIdentity({
          serverId: 'connected-peer',
          eventName: params.name,
          input: params.arguments,
        }),
        onEvent: handlers.onEvent,
        onActive: handlers.onActive,
        onHeartbeat: handlers.onHeartbeat,
        onTruncated: handlers.onTruncated,
        onRecoverableError: handlers.onRecoverableError,
        onTerminated: handlers.onTerminated && ((reason, code) => {
          handlers.onTerminated?.(reason, code === undefined
            ? undefined
            : ProtocolError.fromError(code, reason ?? 'MCP event stream terminated'));
        }),
        onError: handlers.onError,
        cleanup: () => cleanup(),
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        signal.removeEventListener('abort', cleanup);
        if (!streamAbort.signal.aborted) {
          streamAbort.abort();
        }
        eventListenersByName.get(params.name)?.delete(callbacks);
        if (eventListenersByName.get(params.name)?.size === 0) {
          eventListenersByName.delete(params.name);
        }
        for (const idKey of registeredRequestIds) {
          if (streamListenersById.get(idKey) === callbacks) {
            streamListenersById.delete(idKey);
          }
        }
        registeredRequestIds.clear();
        if (onListChanged) {
          listChangedListeners.delete(onListChanged);
        }
      };

      let set = eventListenersByName.get(params.name);
      if (!set) {
        set = new Set();
        eventListenersByName.set(params.name, set);
      }
      set.add(callbacks);

      const rawNextId = (client as unknown as { _requestMessageId?: unknown })._requestMessageId;
      if (typeof rawNextId === 'number' || typeof rawNextId === 'string') {
        const idKey = String(rawNextId);
        registeredRequestIds.add(idKey);
        streamListenersById.set(idKey, callbacks);
      }

      if (onListChanged) {
        listChangedListeners.add(onListChanged);
      }

      signal.addEventListener('abort', cleanup, { once: true });
      if (signal.aborted) {
        cleanup();
        return { close: cleanup };
      }

      const registerCorrelationKey = (value: unknown) => {
        if (!closed && (typeof value === 'string' || typeof value === 'number')) {
          const key = String(value);
          if (key.length > 0) {
            registeredRequestIds.add(key);
            streamListenersById.set(key, callbacks);
          }
        }
      };

      const streamRequest = observeHeaderRefusal(client.request(
        {
          method: 'events/stream',
          params: {
            name: params.name,
            ...(params.arguments ? { arguments: params.arguments } : {}),
            ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
          },
        },
        McpEventsStreamAckSchema as unknown as Parameters<Client['request']>[1],
        { signal: streamAbort.signal, timeout: LONG_LIVED_STREAM_REQUEST_TIMEOUT_MS },
      ));

      void streamRequest.then(
        (ack) => {
          const record = ack as Record<string, unknown> | undefined;
          const meta = record?._meta as Record<string, unknown> | undefined;
          registerCorrelationKey(record?.requestId);
          registerCorrelationKey(record?.subscriptionId);
          registerCorrelationKey(meta?.[MCP_SUBSCRIPTION_ID_META_KEY]);
          registerCorrelationKey(meta?.[MCP_RELATED_REQUEST_ID_META_KEY]);
          registerCorrelationKey(meta?.relatedRequestId);
          registerCorrelationKey(meta?.subscriptionId);

          // In published Beta Events, resolving the `events/stream` RPC is the
          // terminal signal that the stream has ended cleanly. Only keep the
          // listener open when a legacy immediate-ack explicitly reports
          // `{ status: 'streaming' }`.
          if (record?.status === 'streaming') {
            if (!closed && !signal.aborted) {
              void Promise.resolve(handlers.onActive?.({})).catch((error: unknown) => handlers.onError?.(error));
            }
            return;
          }
          if (!closed && !signal.aborted) {
            if (record?.truncated === true) {
              handlers.onTruncated?.(typeof record.cursor === 'string' ? projectCursor(record.cursor) : null);
            }
            cleanup();
            if (handlers.onTerminated) {
              handlers.onTerminated('stream_completed');
            } else {
              handlers.onError?.(new Error('MCP event stream completed'));
            }
          }
        },
        (error) => {
          if (!closed && !signal.aborted) {
            cleanup();
            handlers.onError?.(error);
          }
        },
      );

      return { close: cleanup };
    },

    async subscribeWebhook(params, signal) {
      await prepareArgumentHeaders(params.arguments, signal);
      const raw = await observeHeaderRefusal(client.request(
        {
          method: 'events/subscribe',
          params: {
            name: params.name,
            ...(params.arguments ? { arguments: params.arguments } : {}),
            delivery: {
              mode: 'webhook',
              url: params.callbackUrl,
              secret: params.signingSecret,
            },
            ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
            ...(params.ttlMs !== undefined ? { ttlMs: params.ttlMs } : {}),
          },
        },
        McpEventsSubscribeResultSchema as unknown as Parameters<Client['request']>[1],
        signal ? { signal } : undefined,
      ));
      const result = McpEventsSubscribeResultSchema.parse(raw);
      if (Object.values(result).some(value => typeof value === 'string' && (
        value.includes(params.signingSecret) || (outputRedaction && outputRedaction.redact(value) !== value)
      ))) {
        throw new Error('mcp_webhook_subscription_invalid');
      }
      return result;
    },

    async unsubscribeWebhook(params, signal) {
      await prepareArgumentHeaders(params.arguments, signal);
      await observeHeaderRefusal(client.request(
        {
          method: 'events/unsubscribe',
          params: {
            name: params.name,
            ...(params.arguments ? { arguments: params.arguments } : {}),
            delivery: { url: params.callbackUrl },
          },
        } satisfies z.infer<typeof McpEventsUnsubscribeRequestSchema>,
        McpEventsStreamAckSchema as unknown as Parameters<Client['request']>[1],
        signal ? { signal } : undefined,
      ));
    },

    onListChanged(listener) {
      ensureNotificationHandlers();
      listChangedListeners.add(listener);
      watchEventList();
      return () => {
        listChangedListeners.delete(listener);
        if (listChangedListeners.size > 0) return;
        catalogWatch?.abort();
        catalogWatch = undefined;
        catalogWatchDeclined = false;
      };
    },
  });
}

export type Sep3415CheckpointStore = Readonly<{
  loadCursor(subscriptionId: string): Promise<string | null>;
  saveCursor(subscriptionId: string, cursor: string | null): Promise<void>;
}>;

export type Sep3415AdmittedOccurrenceInput = Readonly<{
  subscriptionId: string;
  serverId: string;
  eventName: string;
  sourceIdentity: string;
  eventId: string;
  occurrenceId: string;
  occurredAt: number;
  observationReceivedAt: number;
  payload: McpUntrustedExternalEventEnvelopeV1;
}>;

type AdmissionSourceStatus = Extract<AutomationEventSourceStatusReportV1, { kind: 'source' }>;

async function readPeerRefusal(error: unknown): Promise<AdmissionSourceStatus['code'] | undefined> {
  if (!(error instanceof Error)) return undefined;
  const { ProtocolError, SdkHttpError } = await import('@/mcp/sdk/client');
  if (error instanceof SdkHttpError) {
    if (error.status === 401 || error.status === 403) return 'access_denied';
    if (error.status === 429) return 'rateLimited';
  }
  if (!(error instanceof ProtocolError)) return undefined;
  // SEP-3415 § Error Handling. The pinned SDK has no Events extension export.
  switch (error.code) {
    case -32024: return 'access_denied';
    case -32023: return 'definitionStale';
    case -32602:
    case -32026: return 'sourceContractIncompatible';
    case -32025: return 'capacityBlocked';
    default: return undefined;
  }
}

export type Sep3415ObserverStatusEvent = Readonly<{
  subscriptionId: string;
  sourceIdentity: string;
  state: AdmissionSourceStatus['state'];
  code?: AdmissionSourceStatus['code'];
  admissionStatus?: AdmissionSourceStatus;
  observedAt?: number;
  cursor?: string | null;
  message?: string;
  details?: unknown;
}>;

export type Sep3415SubscriptionSpec = Readonly<{
  subscriptionId: string;
  serverId: string;
  serverTitle?: string;
  eventName: string;
  input?: Record<string, unknown>;
  mode: 'stream' | 'poll';
  enabled?: boolean;
  pollIntervalMs?: number;
  pollLimit?: number;
  heartbeatTimeoutMs?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
}>;

export type Sep3415EventSettlementDisposition = (
  | Readonly<{ kind: 'checkpointSafe' }>
  | Readonly<{ kind: 'unsettled'; reason: 'aborted' | 'mcp_event_payload_too_large' | 'unsettled_admission' | 'temporarily_unavailable' }>
) & Readonly<{ admissionStatus?: AdmissionSourceStatus }>;

type UnsettledEventDisposition = Extract<Sep3415EventSettlementDisposition, { kind: 'unsettled' }>;

export type Sep3415EventObserverManagerOptions = Readonly<{
  resolveTransport: (serverId: string) => Sep3415ClientTransport | null;
  checkpointStore: Sep3415CheckpointStore;
  admitOccurrence: (
    occurrence: Sep3415AdmittedOccurrenceInput,
  ) => Promise<void | Sep3415EventSettlementDisposition>;
  maxPayloadBytes?: number;
  now?: () => number;
  onStatus?: (status: Sep3415ObserverStatusEvent, signal?: AbortSignal) => void | Promise<void>;
  onCatalogRefreshed?: (
    serverId: string,
    catalog: AutomationEligibleEventCatalogEntryV1[],
  ) => Promise<void> | void;
  catalogProjectionOptions?: Omit<
    ProjectMcpEventsToAutomationCatalogParams,
    'serverId' | 'serverTitle' | 'events'
  >;
}>;

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function subscriptionFingerprint(spec: Sep3415SubscriptionSpec, sourceIdentity: string): string {
  return JSON.stringify([
    spec.subscriptionId,
    sourceIdentity,
    spec.mode,
    spec.pollIntervalMs ?? null,
    spec.pollLimit ?? null,
    spec.heartbeatTimeoutMs ?? null,
  ]);
}

type ActiveSubscription = {
  spec: Sep3415SubscriptionSpec;
  sourceIdentity: string;
  fingerprint: string;
  abortController: AbortController;
  acknowledgeHistoryGap(
    signal: AbortSignal,
    reportBaseline: (signal: AbortSignal) => Promise<void>,
  ): Promise<PluginEventAutomationHistoryGapResetActionResultV1>;
  stop: () => Promise<void>;
};

export type Sep3415EventObserverManager = Readonly<{
  reconcileSubscriptions(specs: readonly Sep3415SubscriptionSpec[]): Promise<void>;
  stopSubscription(subscriptionId: string): Promise<void>;
  acknowledgeHistoryGap(
    subscriptionId: string,
    signal: AbortSignal,
    reportBaseline: (signal: AbortSignal) => Promise<void>,
  ): Promise<PluginEventAutomationHistoryGapResetActionResultV1>;
  getActiveSubscriptionCount(): number;
  getOpenConnectionCount(): number;
  dispose(): Promise<void>;
}>;

/**
 * Daemon SEP-3415 event observer manager.
 *
 * Guarantees:
 * - Zero open connections or timers when no MCP event triggers are active.
 * - Deduplication strictly by `(sourceIdentity, eventId)` — never by `cursor`.
 * - `cursor` persisted strictly as replay checkpoint (`null` cursor emit-only
 *   streams are supported without corrupting checkpoints).
 * - Every external payload wrapped in `McpUntrustedExternalEventEnvelopeV1Schema`
 *   with UTF-8 payload byte cap enforced before admission.
 * - `truncated: true` surfaced visibly as `historyGap` attention status.
 * - `notifications/events/list_changed` refreshes `AutomationEligibleEventsCatalogV1`.
 * - Disabling or deleting a trigger cleanly aborts and closes the subscription.
 */
export function createSep3415EventObserverManager(
  options: Sep3415EventObserverManagerOptions,
): Sep3415EventObserverManager {
  // A poll can keep replaying an admitted prefix while an unsettled event
  // holds back the batch cursor. Skip those repeat requests within this observer.
  const recentOccurrences = new Set<string>();
  const now = options.now ?? Date.now;
  const active = new Map<string, ActiveSubscription>();
  const pendingStarts = new Set<Promise<void>>();
  let disposed = false;
  let openConnections = 0;

  type ServerCatalogWatcher = {
    serverId: string;
    serverTitle?: string;
    transport: Sep3415ClientTransport;
    abortController: AbortController;
    unregister?: () => void;
    subscriptionNames: Map<string, string>;
    inFlightRefresh?: Promise<void>;
    refreshPending?: boolean;
  };
  const serverCatalogWatchers = new Map<string, ServerCatalogWatcher>();

  function triggerServerCatalogRefresh(serverId: string): void {
    const watcher = serverCatalogWatchers.get(serverId);
    if (!watcher || watcher.abortController.signal.aborted || !options.onCatalogRefreshed) return;
    if (watcher.inFlightRefresh) {
      watcher.refreshPending = true;
      return;
    }
    const run = refreshServerCatalog(watcher).finally(() => {
      watcher.inFlightRefresh = undefined;
      if (watcher.refreshPending && !watcher.abortController.signal.aborted) {
        watcher.refreshPending = false;
        triggerServerCatalogRefresh(serverId);
      }
    });
    watcher.inFlightRefresh = run;
  }

  function retainServerCatalogWatcher(
    spec: Sep3415SubscriptionSpec,
    transport: Sep3415ClientTransport,
  ): void {
    let watcher = serverCatalogWatchers.get(spec.serverId);
    if (watcher && watcher.transport !== transport) {
      watcher.abortController.abort();
      watcher.unregister?.();
      serverCatalogWatchers.delete(spec.serverId);
      watcher = undefined;
    }
    if (!watcher) {
      const abortController = new AbortController();
      const nextWatcher: ServerCatalogWatcher = {
        serverId: spec.serverId,
        ...(spec.serverTitle ? { serverTitle: spec.serverTitle } : {}),
        transport,
        abortController,
        subscriptionNames: new Map(),
      };
      nextWatcher.unregister = transport.onListChanged?.(() => {
        triggerServerCatalogRefresh(spec.serverId);
      });
      serverCatalogWatchers.set(spec.serverId, nextWatcher);
      watcher = nextWatcher;
    } else if (spec.serverTitle && !watcher.serverTitle) {
      watcher.serverTitle = spec.serverTitle;
    }
    watcher.subscriptionNames.set(spec.subscriptionId, spec.eventName);
  }

  function releaseServerCatalogWatcher(serverId: string, subscriptionId: string): void {
    const watcher = serverCatalogWatchers.get(serverId);
    if (!watcher) return;
    watcher.subscriptionNames.delete(subscriptionId);
    if (watcher.subscriptionNames.size === 0) {
      watcher.abortController.abort();
      watcher.unregister?.();
      serverCatalogWatchers.delete(serverId);
    }
  }

  async function refreshServerCatalog(watcher: ServerCatalogWatcher): Promise<void> {
    const { serverId, serverTitle, transport, abortController: { signal } } = watcher;
    if (!options.onCatalogRefreshed || signal.aborted) return;
    try {
      const events = await discoverMcpEventDefinitions({ transport, signal });
      await transport.publishCatalogObservation?.(events, signal, new Set(watcher.subscriptionNames.values()));
      const catalog = projectMcpEventsToAutomationCatalog({
        ...options.catalogProjectionOptions,
        serverId,
        ...(serverTitle ? { serverTitle } : {}),
        events,
      });
      if (!signal.aborted) {
        await options.onCatalogRefreshed(serverId, catalog);
      }
    } catch {
      // Transient catalog refresh failure will retry on the next list_changed or reconnect.
    }
  }

  async function startSubscription(spec: Sep3415SubscriptionSpec): Promise<ActiveSubscription | null> {
    const transport = options.resolveTransport(spec.serverId);
    if (!transport) return null;

    const sourceIdentity = buildMcpEventSourceIdentity({
      serverId: spec.serverId,
      eventName: spec.eventName,
      input: spec.input,
    });
    const fingerprint = subscriptionFingerprint(spec, sourceIdentity);
    const abortController = new AbortController();
    const { signal } = abortController;

    let lastCursor: string | null = null;
    const madeProgress = (cursorBefore: string | null, newlyHandled: boolean) => newlyHandled || lastCursor !== cursorBefore;
    let positionLoaded = false;
    // Part of each attempt: a failed read backs off and is tried again, never taken for an empty position.
    async function loadPosition(): Promise<void> {
      if (positionLoaded) return;
      lastCursor = await options.checkpointStore.loadCursor(spec.subscriptionId);
      positionLoaded = true;
      signal.throwIfAborted();
    }
    const openEventStream = spec.mode === 'stream' ? transport.openEventStream?.bind(transport) : undefined;
    type HistoryGap = { code: AutomationEventSourceHistoryGapCodeV1; observedAt: number; delivered: boolean };
    let historyGap: HistoryGap | null = null;
    const hasUndeliveredHistoryGap = () => historyGap?.delivered === false;
    let pendingGapStatus: Promise<void> | undefined;
    let acknowledgement: Promise<void> | undefined;
    let gapDuringAcknowledgement: HistoryGap | null = null;
    function reportStatus(
      status: Omit<Sep3415ObserverStatusEvent, 'subscriptionId' | 'sourceIdentity' | 'observedAt'>,
      awaitDelivery = false,
    ): Promise<void> | undefined {
      if (acknowledgement) {
        return status.admissionStatus
          ? acknowledgement.catch(() => undefined).then(() => reportStatus(status))
          : undefined;
      }
      const source = { subscriptionId: spec.subscriptionId, sourceIdentity };
      const gap = historyGap;
      if (gap === null || gap.delivered) {
        // Home retains the delivered warning while admissions report newer observations.
        if (gap && isAutomationEventSourceHistoryGapCodeV1(status.code)) return undefined;
        const reported = options.onStatus?.({ ...source, ...status });
        return status.admissionStatus || awaitDelivery ? Promise.resolve(reported) : undefined;
      }
      if (status.admissionStatus && pendingGapStatus) {
        return pendingGapStatus.catch(() => undefined).then(() => reportStatus(status));
      }
      const gapStatus = {
        ...source, ...status, state: 'attention', code: gap.code, observedAt: gap.observedAt, cursor: lastCursor,
      } as const;
      pendingGapStatus ??= Promise.resolve().then(() => options.onStatus?.(gapStatus, signal))
        .then(() => {
          // Admission status is best effort. Only a standalone warning confirms delivery.
          if (!status.admissionStatus) gap.delivered = true;
        })
        .finally(() => { pendingGapStatus = undefined; });
      return pendingGapStatus;
    }
    function reportObservationFailure(
      refusal: AdmissionSourceStatus['code'] | undefined,
      retryCode: AdmissionSourceStatus['code'],
    ) {
      if (!refusal) {
        return reportStatus({ state: 'backingOff', code: retryCode, cursor: lastCursor });
      }
      if (refusal === 'definitionStale' || refusal === 'sourceContractIncompatible') {
        triggerServerCatalogRefresh(spec.serverId);
      }
      return reportStatus({ state: 'attention', code: refusal, cursor: lastCursor });
    }
    function reportHistoryGap(code: AutomationEventSourceHistoryGapCodeV1 = 'historyGap') {
      // The provider may resume delivering retained events while the person
      // still needs to acknowledge the missing history.
      if (acknowledgement) {
        gapDuringAcknowledgement ??= { code, observedAt: now(), delivered: false };
        return acknowledgement.catch(() => undefined).then(() => (
          reportStatus({ state: 'attention', code, cursor: lastCursor })
        ));
      }
      historyGap ??= { code, observedAt: now(), delivered: false };
      return reportStatus({ state: 'attention', code: historyGap.code, cursor: lastCursor });
    }
    retainServerCatalogWatcher(spec, transport);
    const initialBackoffMs = spec.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
    const maxBackoffMs = spec.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;

    function readSelectedEvent(rawEvent: McpEventEnvelopeV1): McpEventEnvelopeV1 | null {
      const event = McpEventEnvelopeV1Schema.parse(rawEvent);
      return event.name === spec.eventName ? event : null;
    }

    function rememberOccurrence(occurrenceId: string): void {
      recentOccurrences.add(`${spec.subscriptionId}:${occurrenceId}`);
      if (recentOccurrences.size > MAX_RECENT_OCCURRENCES) {
        const oldest = recentOccurrences.values().next().value;
        if (oldest !== undefined) recentOccurrences.delete(oldest);
      }
    }

    async function processInboundEvent(
      event: McpEventEnvelopeV1,
      processOptions?: Readonly<{
        deferCursorSave?: boolean;
        cursorHalt?: UnsettledEventDisposition;
        deferSettledStatus?: boolean;
      }>,
    ): Promise<
      | { kind: 'checkpointSafe'; cursor: string | null | undefined; newlyHandled: boolean; settledStatus?: AdmissionSourceStatus }
      | UnsettledEventDisposition
    > {
      if (signal.aborted) return { kind: 'unsettled', reason: 'aborted' };

      const cursorHalt = processOptions?.cursorHalt;
      const occurrenceId = buildMcpEventDedupeKey(sourceIdentity, event.eventId);

      const subscriptionOccurrence = `${spec.subscriptionId}:${occurrenceId}`;
      const newlyHandled = !recentOccurrences.has(subscriptionOccurrence);
      let settledStatus: AdmissionSourceStatus | undefined;
      if (newlyHandled) {
        const receivedAtMs = now();
        let wrapped: McpUntrustedExternalEventEnvelopeV1;
        try {
          wrapped = wrapMcpUntrustedExternalEvent({
            sourceIdentity,
            event,
            receivedAtMs,
            maxPayloadBytes: options.maxPayloadBytes,
            eventAlreadyValidated: true,
          });
        } catch (error) {
          if (error instanceof McpEventPayloadTooLargeError) {
            if (historyGap === null) {
              void options.onStatus?.({
                subscriptionId: spec.subscriptionId,
                sourceIdentity,
                state: 'attention',
                code: error.code,
                cursor: lastCursor,
                message: error.message,
              });
            }
            return { kind: 'unsettled', reason: error.code };
          }
          throw error;
        }

        const admissionDisposition = await options.admitOccurrence({
          subscriptionId: spec.subscriptionId,
          serverId: spec.serverId,
          eventName: spec.eventName,
          sourceIdentity,
          eventId: event.eventId,
          occurrenceId,
          occurredAt: readMcpEventOccurredAtMs(event.timestamp, receivedAtMs),
          observationReceivedAt: receivedAtMs,
          payload: wrapped,
        });
        if (signal.aborted) return { kind: 'unsettled', reason: 'aborted' };
        if (admissionDisposition?.admissionStatus) {
          const admissionStatus = admissionDisposition.admissionStatus;
          if (processOptions?.deferSettledStatus && admissionDisposition.kind === 'checkpointSafe') {
            settledStatus = admissionStatus;
          } else if (cursorHalt && admissionStatus.state === 'observing') {
            // Later admissions still count while replay waits at the first unsettled event.
            await reportStatus({
              state: cursorHalt.admissionStatus?.state ?? 'attention',
              code: cursorHalt.admissionStatus?.code
                ?? (cursorHalt.reason === 'mcp_event_payload_too_large' ? cursorHalt.reason : 'admissionUnavailable'),
              cursor: lastCursor,
              admissionStatus,
            });
          } else {
            await reportStatus({ state: admissionStatus.state, code: admissionStatus.code, admissionStatus });
          }
        }
        if (admissionDisposition !== undefined && admissionDisposition.kind !== 'checkpointSafe') {
          return admissionDisposition;
        }
        rememberOccurrence(occurrenceId);
      }

      // Persist cursor strictly as replay checkpoint; null cursor (emit-only)
      // never overwrites an existing valid checkpoint, and a halted push stream
      // never advances past an unsettled occurrence.
      if (
        !signal.aborted
        && !cursorHalt
        && !processOptions?.deferCursorSave
        && event.cursor !== undefined
        && event.cursor !== null
        && event.cursor !== lastCursor
      ) {
        await options.checkpointStore.saveCursor(spec.subscriptionId, event.cursor);
        lastCursor = event.cursor;
      }
      return { kind: 'checkpointSafe', cursor: event.cursor, newlyHandled, settledStatus };
    }

    let currentStreamHandle: Sep3415EventStreamHandle | null = null;
    let streamCountedOpen = false;
    let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
    let loopPromise: Promise<void> = Promise.resolve();

    function clearHeartbeatTimer(): void {
      if (heartbeatTimer !== null) {
        clearTimeout(heartbeatTimer);
        heartbeatTimer = null;
      }
    }

    function markOpen(): void {
      if (streamCountedOpen) return;
      streamCountedOpen = true;
      openConnections += 1;
    }

    function markClosed(): void {
      if (streamCountedOpen) {
        streamCountedOpen = false;
        openConnections = Math.max(0, openConnections - 1);
      }
    }

    if (openEventStream) {
      let resolveInitialReady!: () => void;
      const initialReady = new Promise<void>((resolve) => {
        resolveInitialReady = resolve;
      });
      let initialResolved = false;
      const signalInitialReady = () => {
        if (!initialResolved) {
          initialResolved = true;
          resolveInitialReady();
        }
      };

      loopPromise = (async () => {
        let backoffMs = initialBackoffMs;
        // Keep the warning across reconnects until the new attempt makes progress.
        let pendingStreamWarning: UnsettledEventDisposition | undefined;
        // An answer resets backoff unless admission is still waiting for a retry.
        const resetBackoff = () => {
          if (pendingStreamWarning?.reason !== 'temporarily_unavailable' || lastCursor === null) {
            backoffMs = initialBackoffMs;
          }
        };
        while (!signal.aborted) {
          const attemptAbort = new AbortController();

          let resolveStreamEnded!: (cause?: unknown) => void;
          const streamEnded = new Promise<unknown>((resolve) => {
            resolveStreamEnded = resolve;
          });
          let ended = false;
          const endStream = (cause?: unknown) => {
            if (ended) return;
            ended = true;
            clearHeartbeatTimer();
            attemptAbort.abort();
            resolveStreamEnded(cause);
          };
          const onParentAbort = () => endStream();
          signal.addEventListener('abort', onParentAbort, { once: true });
          if (signal.aborted) endStream();

          let grantedHeartbeatMs: number | null = null;
          const armHeartbeatWatchdog = () => {
            const timeoutMs = grantedHeartbeatMs !== null && Number.isFinite(grantedHeartbeatMs) && grantedHeartbeatMs > 0
              ? Math.max(1, Math.round(grantedHeartbeatMs * 3))
              : spec.heartbeatTimeoutMs;
            if (!timeoutMs || timeoutMs <= 0) return;
            clearHeartbeatTimer();
            heartbeatTimer = setTimeout(() => {
              // Dead stream detected: close and reconnect from last persisted cursor.
              endStream();
            }, timeoutMs);
          };

          let streamCursorHalt: (UnsettledEventDisposition & { retryEventIds?: Set<string> }) | undefined;
          let pendingStreamWork: Promise<void> | null = null;
          const enqueueStreamWork = (work: () => Promise<void>): Promise<void> => {
            const run = pendingStreamWork === null
              ? (async () => { await work(); })()
              : pendingStreamWork.then(work, work);
            const tracked = run.catch(() => undefined).finally(() => {
              if (pendingStreamWork === tracked) {
                pendingStreamWork = null;
              }
            });
            pendingStreamWork = tracked;
            return run;
          };
          const persistWatermarkCursor = async (cursor: string | null | undefined, truncated?: boolean): Promise<void> => {
            if (
              streamCursorHalt
              || signal.aborted
              || typeof cursor !== 'string'
              || cursor === lastCursor
            ) {
              return;
            }
            await options.checkpointStore.saveCursor(spec.subscriptionId, cursor);
            lastCursor = cursor;
            if (!truncated) await clearStreamWarning();
          };

          async function reportStreamHistoryGap(): Promise<void> {
            try {
              await reportHistoryGap();
            } catch {
              streamCursorHalt ??= { kind: 'unsettled', reason: 'temporarily_unavailable' };
              endStream();
            }
          }

          let receivedStreamActivity = false;
          function observing(): Promise<void> | undefined {
            if (streamCursorHalt || receivedStreamActivity) return undefined;
            if (historyGap !== null) {
              receivedStreamActivity = true;
              return reportStreamHistoryGap();
            }
            if (ended || pendingStreamWarning) return undefined;
            receivedStreamActivity = true;
            void reportStatus({ state: 'observing', cursor: lastCursor });
            return undefined;
          }

          async function clearStreamWarning(admissionStatus?: AdmissionSourceStatus): Promise<void> {
            if (!pendingStreamWarning) return;
            pendingStreamWarning = undefined;
            resetBackoff();
            if (admissionStatus) {
              receivedStreamActivity = true;
              await reportStatus({
                state: admissionStatus.state, code: admissionStatus.code, cursor: lastCursor, admissionStatus,
              });
              return;
            }
            await observing();
          }

          let refusal: AdmissionSourceStatus['code'] | undefined;
          try {
            await loadPosition();
            const handle = await openEventStream(
              {
                name: spec.eventName,
                ...(spec.input ? { arguments: spec.input } : {}),
                cursor: lastCursor,
              },
              {
                onEvent: (rawEvent) => {
                  // Correlation routes the envelope here. Only the selected event marks progress.
                  const event = readSelectedEvent(rawEvent);
                  if (!event) return;
                  armHeartbeatWatchdog();
                  return enqueueStreamWork(async () => {
                    const gapReport = observing();
                    if (gapReport) await gapReport;
                    const retryEventIds = streamCursorHalt?.retryEventIds;
                    const retriesHalt = retryEventIds?.size === 1 && retryEventIds.has(event.eventId)
                      && !hasUndeliveredHistoryGap();
                    const cursorHalt = retriesHalt ? undefined : streamCursorHalt;
                    const recovering = pendingStreamWarning !== undefined && !cursorHalt;
                    const cursorBefore = lastCursor;
                    const disposition = await processInboundEvent(event, {
                      cursorHalt,
                      deferSettledStatus: recovering,
                    });
                    if (disposition.kind === 'checkpointSafe') {
                      if (retriesHalt) streamCursorHalt = undefined;
                      else if (retryEventIds && retryEventIds.size > 1) retryEventIds.delete(event.eventId);
                      if (recovering && madeProgress(cursorBefore, disposition.newlyHandled)) {
                        await clearStreamWarning(disposition.settledStatus);
                      }
                      resetBackoff();
                      return;
                    }
                    if (!streamCursorHalt) {
                      streamCursorHalt = disposition.reason === 'temporarily_unavailable'
                        ? { ...disposition, retryEventIds: new Set([event.eventId]) }
                        : disposition;
                    } else if (disposition.reason === 'temporarily_unavailable') {
                      streamCursorHalt.retryEventIds?.add(event.eventId);
                    } else {
                      streamCursorHalt.retryEventIds = undefined;
                    }
                    pendingStreamWarning = streamCursorHalt;
                    if (disposition.reason === 'temporarily_unavailable' && lastCursor !== null) {
                      // Reopening from the saved cursor makes the peer replay from the last safe position.
                      endStream();
                    }
                  });
                },
                onActive: (active) => {
                  resetBackoff();
                  if (typeof active.heartbeatMs === 'number' && Number.isFinite(active.heartbeatMs) && active.heartbeatMs > 0) {
                    grantedHeartbeatMs = active.heartbeatMs;
                  }
                  armHeartbeatWatchdog();
                  return enqueueStreamWork(async () => {
                    if (active.truncated) {
                      receivedStreamActivity = true;
                      await reportStreamHistoryGap();
                    } else {
                      const gapReport = observing();
                      if (gapReport) await gapReport;
                    }
                    await persistWatermarkCursor(active.cursor, active.truncated);
                  });
                },
                onHeartbeat: (heartbeat) => {
                  // Approved 2026-12-09 amendment: heartbeat resets watchdog immediately and persists
                  // non-null replay watermark cursors strictly after prior in-flight event admissions settle.
                  resetBackoff();
                  armHeartbeatWatchdog();
                  return enqueueStreamWork(async () => {
                    const gapReport = observing();
                    if (gapReport) await gapReport;
                    await persistWatermarkCursor(heartbeat?.cursor);
                  });
                },
                ...(!transport.onListChanged
                  ? {
                    onListChanged: () => {
                      triggerServerCatalogRefresh(spec.serverId);
                    },
                  }
                  : {}),
                onTruncated: () => {
                  void enqueueStreamWork(reportStreamHistoryGap);
                },
                onRecoverableError: (error) => {
                  armHeartbeatWatchdog();
                  void enqueueStreamWork(async () => {
                    receivedStreamActivity = false;
                    await reportStatus({
                      state: 'attention',
                      code: 'recoverableEventError',
                      cursor: lastCursor,
                      ...(error.message ? { message: error.message } : {}),
                      ...(error.data !== undefined ? { details: error.data } : {}),
                    }, true);
                  });
                },
                onTerminated: (_reason, error) => endStream(error),
                onError: endStream,
              },
              attemptAbort.signal,
            );

            currentStreamHandle = handle;
            markOpen();
            signalInitialReady();
            armHeartbeatWatchdog();

            refusal = await readPeerRefusal(await streamEnded);
          } catch (error) {
            refusal = positionLoaded ? await readPeerRefusal(error) : undefined;
            signalInitialReady();
          } finally {
            clearHeartbeatTimer();
            signal.removeEventListener('abort', onParentAbort);
            const handleToClose = currentStreamHandle;
            currentStreamHandle = null;
            if (handleToClose) {
              try {
                await handleToClose.close();
              } catch {
                // Best-effort close on teardown/reconnect.
              }
            }
            markClosed();
          }

          if (signal.aborted) break;
          if (refusal || (!pendingStreamWarning?.admissionStatus && pendingStreamWarning?.reason !== 'mcp_event_payload_too_large')) {
            void reportObservationFailure(refusal, pendingStreamWarning?.reason === 'temporarily_unavailable' || !positionLoaded
              ? 'admissionUnavailable' : MCP_EVENT_SOURCE_UNAVAILABLE)?.catch(() => undefined);
          }
          await abortableDelay(backoffMs, signal);
          backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
          // Work accepted before the stream ended still moves the position the next one starts from.
          if (pendingStreamWork) await raceWithAbort(pendingStreamWork, signal).catch(() => undefined);
        }
      })();

      await initialReady;
    } else {
      // Poll mode (`events/poll`)
      markOpen();

      loopPromise = (async () => {
        let backoffMs = initialBackoffMs;
        type PollPage = {
          result: McpEventsPollResult;
          nextEventIndex: number;
          safeCursor: string | null;
          finalRefusal?: { disposition: UnsettledEventDisposition; eventIds: Set<string> };
        };
        let unfinishedPage: PollPage | undefined;
        let pendingPollWarning = false;
        async function savePollPosition(page: PollPage) {
          if (page.safeCursor === null || page.safeCursor === lastCursor) return;
          await options.checkpointStore.saveCursor(spec.subscriptionId, page.safeCursor);
          lastCursor = page.safeCursor;
        }
        function reportPollHistoryGap(code?: AutomationEventSourceHistoryGapCodeV1) {
          signal.throwIfAborted();
          const reported = reportHistoryGap(code);
          return reported && raceWithAbort(reported, signal);
        }
        try {
          while (!signal.aborted) {
            let result: McpEventsPollResult | undefined;
            try {
              await loadPosition();
              if (unfinishedPage && unfinishedPage.safeCursor !== null) {
                // A failed first write leaves a safe prefix. Save it before asking the peer to replay.
                result = unfinishedPage.result;
                await savePollPosition(unfinishedPage);
                unfinishedPage = undefined;
              }
              const requestedCursor: string | null = lastCursor;
              result = unfinishedPage?.result ?? await transport.pollEvents(
                {
                  name: spec.eventName,
                  ...(spec.input ? { arguments: spec.input } : {}),
                  cursor: requestedCursor,
                  ...(spec.pollLimit !== undefined ? { maxEvents: spec.pollLimit } : {}),
                },
                signal,
              );
              if (signal.aborted) break;

              const resumed = unfinishedPage !== undefined;
              const page: PollPage = unfinishedPage ?? { result, nextEventIndex: 0, safeCursor: lastCursor };
              if (requestedCursor === null && result.events.length > 0) unfinishedPage = page;

              let batchCheckpointSafe = !page.finalRefusal;
              let batchHandledEvent = false;
              try {
                const retryingCompletedGap = page.finalRefusal !== undefined && page.nextEventIndex === result.events.length;
                if ((!resumed && result.truncated) || (hasUndeliveredHistoryGap() && !retryingCompletedGap)) {
                  // A refused warning must reach Home before a recovered page can move the saved position.
                  await reportPollHistoryGap()?.catch(() => reportPollHistoryGap());
                }

                for (; page.nextEventIndex < result.events.length; page.nextEventIndex += 1) {
                  signal.throwIfAborted();
                  const event = readSelectedEvent(result.events[page.nextEventIndex]!);
                  if (!event) continue;
                  const disposition: Awaited<ReturnType<typeof processInboundEvent>> = await raceWithAbort(
                    processInboundEvent(event, {
                      deferCursorSave: true,
                      cursorHalt: page.finalRefusal?.disposition,
                    }),
                    signal,
                  );
                  if (disposition.kind !== 'checkpointSafe') {
                    batchCheckpointSafe = false;
                    if (disposition.reason === 'aborted') break;
                    pendingPollWarning = true;
                    if (disposition.reason === 'temporarily_unavailable' || page.safeCursor !== null) break;
                    // With no safe position to request, a final refusal cannot be replayed. Keep its warning.
                    page.finalRefusal ??= { disposition, eventIds: new Set() };
                    page.finalRefusal.eventIds.add(event.eventId);
                    continue;
                  }
                  batchHandledEvent ||= disposition.newlyHandled;
                  if (batchCheckpointSafe && disposition.cursor !== undefined && disposition.cursor !== null) {
                    page.safeCursor = disposition.cursor;
                  }
                }

                if (
                  batchCheckpointSafe
                  && !signal.aborted
                  && result.cursor !== undefined
                  && result.cursor !== null
                ) {
                  page.safeCursor = result.cursor;
                }
              } finally {
                await savePollPosition(page);
                // A saved prefix lets the next request replay the rest, even if some envelopes lack cursors.
                if (lastCursor !== null || (!page.finalRefusal && page.nextEventIndex === result.events.length)) {
                  unfinishedPage = undefined;
                }
              }

              if (page.finalRefusal && page.nextEventIndex === result.events.length) {
                const code = page.finalRefusal.disposition.reason === 'mcp_event_payload_too_large'
                  ? MCP_EVENT_PAYLOAD_TOO_LARGE_HISTORY_GAP : 'historyGap';
                await reportPollHistoryGap(code)?.catch(() => reportPollHistoryGap(code));
                for (const eventId of page.finalRefusal.eventIds) {
                  rememberOccurrence(buildMcpEventDedupeKey(sourceIdentity, eventId));
                }
                unfinishedPage = undefined;
              }

              if (batchCheckpointSafe && !signal.aborted && !result.truncated && historyGap === null
                && (!pendingPollWarning || madeProgress(requestedCursor, batchHandledEvent))) {
                pendingPollWarning = false;
                const statusReport = reportStatus({ state: 'observing', cursor: lastCursor });
                if (statusReport) await raceWithAbort(statusReport, signal);
              }

              const cursorAdvanced = lastCursor !== requestedCursor;
              // New IDs can drive immediate draining for cursorless sources. A replayable backlog must move its cursor.
              const pollMadeNoProgress = !cursorAdvanced && (!batchHandledEvent || (result.hasMore && requestedCursor !== null));
              const suggestedIntervalMs = readPollIntervalMs(result);
              const pollIntervalMs = suggestedIntervalMs === 0 && pollMadeNoProgress ? undefined : suggestedIntervalMs;
              const nextDelayMs = batchCheckpointSafe && result.hasMore && !pollMadeNoProgress
                // A page larger than the remembered occurrences can't tell its own repeats from new events.
                && (cursorAdvanced || result.events.length <= MAX_RECENT_OCCURRENCES)
                ? 0
                : (pollIntervalMs ?? spec.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
              backoffMs = initialBackoffMs;
              await abortableDelay(nextDelayMs, signal);
            } catch (error) {
              if (signal.aborted) break;
              // This page already retried an undelivered gap before reaching the failure path.
              if (!result || !hasUndeliveredHistoryGap()) {
                const gapReport = reportObservationFailure(
                  result || !positionLoaded ? undefined : await readPeerRefusal(error),
                  result || !positionLoaded ? 'admissionUnavailable' : MCP_EVENT_SOURCE_UNAVAILABLE,
                );
                if (gapReport) await raceWithAbort(gapReport, signal).catch(() => undefined);
              }
              const retryDelayMs = Math.max(backoffMs, readPollIntervalMs(result) ?? 0);
              await abortableDelay(retryDelayMs, signal);
              backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
            }
          }
        } finally {
          releaseServerCatalogWatcher(spec.serverId, spec.subscriptionId);
          markClosed();
        }
      })();
    }

    const entry: ActiveSubscription = {
      spec,
      sourceIdentity,
      fingerprint,
      abortController,
      async acknowledgeHistoryGap(invocationSignal, reportBaseline) {
        const recoverySignal = AbortSignal.any([signal, invocationSignal]);
        recoverySignal.throwIfAborted();
        // A later Catch up must use the gap shown after this acknowledgement settles.
        if (acknowledgement) return { kind: 'stale' };
        // Home can still have a gap after this observer restarts. Let Catch up
        // settle it there without moving the safe replay cursor.
        acknowledgement = (async () => {
          if (pendingGapStatus) await raceWithAbort(pendingGapStatus, recoverySignal);
          recoverySignal.throwIfAborted();
          try {
            await reportBaseline(recoverySignal);
            recoverySignal.throwIfAborted();
          } catch (error) {
            // Home may have cleared the warning before the reply was lost.
            if (historyGap) historyGap.delivered = false;
            throw error;
          }
          historyGap = null;
        })();
        try {
          await acknowledgement;
          return { kind: 'baselined' };
        } finally {
          acknowledgement = undefined;
          // The answer settles only the gap it was asked about.
          if (gapDuringAcknowledgement !== null) {
            historyGap ??= gapDuringAcknowledgement;
            gapDuringAcknowledgement = null;
            void reportHistoryGap()?.catch(() => undefined);
          }
        }
      },
      async stop() {
        clearHeartbeatTimer();
        abortController.abort();
        releaseServerCatalogWatcher(spec.serverId, spec.subscriptionId);
        const handleToClose = currentStreamHandle;
        currentStreamHandle = null;
        if (handleToClose) {
          try {
            await handleToClose.close();
          } catch {
            // Best-effort close.
          }
        }
        await loopPromise;
        markClosed();
      },
    };
    return entry;
  }

  return Object.freeze({
    async reconcileSubscriptions(specs) {
      const enabledSpecs = specs.filter(spec => spec.enabled !== false);
      const desiredById = new Map<string, { spec: Sep3415SubscriptionSpec; fingerprint: string }>();
      for (const spec of enabledSpecs) {
        const sourceIdentity = buildMcpEventSourceIdentity({
          serverId: spec.serverId,
          eventName: spec.eventName,
          input: spec.input,
        });
        desiredById.set(spec.subscriptionId, {
          spec,
          fingerprint: subscriptionFingerprint(spec, sourceIdentity),
        });
      }

      // Stop subscriptions that were disabled, deleted, or reconfigured.
      const toStop: ActiveSubscription[] = [];
      for (const [id, current] of active.entries()) {
        const desired = desiredById.get(id);
        if (!desired || desired.fingerprint !== current.fingerprint) {
          active.delete(id);
          toStop.push(current);
        }
      }
      await Promise.all(toStop.map(entry => entry.stop()));

      // Start newly enabled or reconfigured subscriptions concurrently so slow
      // stream handshakes do not serialize across independent subscriptions.
      const toStart = [...desiredById.entries()].filter(([id]) => !active.has(id));
      let firstStartError: { value: unknown } | null = null;
      const startTasks = toStart.map(([id, desired]) => {
        const task = (async () => {
          const started = await startSubscription(desired.spec);
          if (!started) return;
          if (disposed) {
            await started.stop();
            return;
          }
          active.set(id, started);
        })();
        pendingStarts.add(task);
        void task.catch(() => undefined).finally(() => {
          pendingStarts.delete(task);
        });
        return task;
      });
      const results = await Promise.allSettled(startTasks);
      for (const result of results) {
        if (result.status === 'rejected' && firstStartError === null) {
          firstStartError = { value: result.reason };
        }
      }
      if (firstStartError !== null) {
        throw firstStartError.value;
      }
    },

    async acknowledgeHistoryGap(subscriptionId, signal, reportBaseline) {
      signal.throwIfAborted();
      return await active.get(subscriptionId)?.acknowledgeHistoryGap(signal, reportBaseline) ?? { kind: 'stale' };
    },

    async stopSubscription(subscriptionId) {
      const current = active.get(subscriptionId);
      if (!current) return;
      active.delete(subscriptionId);
      await current.stop();
    },

    getActiveSubscriptionCount() {
      return active.size;
    },

    getOpenConnectionCount() {
      return openConnections;
    },

    async dispose() {
      disposed = true;
      await Promise.allSettled([...pendingStarts]);
      const entries = [...active.values()];
      active.clear();
      await Promise.all(entries.map(entry => entry.stop()));
      for (const watcher of serverCatalogWatchers.values()) {
        watcher.abortController.abort();
        watcher.unregister?.();
      }
      serverCatalogWatchers.clear();
    },
  });
}
