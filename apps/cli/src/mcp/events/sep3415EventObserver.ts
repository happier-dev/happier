import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { AutomationEligibleEventCatalogEntryV1 } from '@happier-dev/protocol/daemon/automationEligibleEvents';
import {
  McpEventEnvelopeV1Schema,
  McpEventsEventNotificationSchema,
  McpEventsListChangedNotificationSchema,
  McpEventsListResultSchema,
  McpEventsPollResultSchema,
  type McpEventEnvelopeV1,
  type McpEventsListResult,
  type McpEventsPollResult,
  type McpUntrustedExternalEventEnvelopeV1,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { z } from 'zod/mini';

import {
  discoverMcpAutomationEligibleEvents,
  type ProjectMcpEventsToAutomationCatalogParams,
} from './projectMcpEventsToAutomationCatalog';
import {
  buildMcpEventDedupeKey,
  buildMcpEventSourceIdentity,
  McpEventPayloadTooLargeError,
  wrapMcpUntrustedExternalEvent,
} from './sep3415EventSourceIdentity';

const McpEventsStreamAckSchema = z.looseObject({});

const DEFAULT_POLL_INTERVAL_MS = 15_000;
const DEFAULT_INITIAL_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;
const MAX_IN_MEMORY_DEDUPE_KEYS = 10_000;

export type Sep3415EventStreamHandlers = Readonly<{
  onEvent: (event: McpEventEnvelopeV1) => Promise<void> | void;
  onHeartbeat?: () => void;
  onListChanged?: () => void;
  onTruncated?: (cursor?: string | null) => void;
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
  onListChanged?(listener: () => void): () => void;
}>;

const MCP_RELATED_REQUEST_ID_META_KEY = 'io.modelcontextprotocol/related-request-id';
const LONG_LIVED_STREAM_REQUEST_TIMEOUT_MS = 2_147_483_647;

function readNotificationCorrelationIds(
  params: Readonly<{
    relatedRequestId?: string | number;
    subscriptionId?: string | number;
    _meta?: Record<string, unknown>;
  }>,
): string[] {
  const candidates: unknown[] = [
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

/**
 * Adapts a connected `@modelcontextprotocol/sdk` `Client` into a typed
 * SEP-3415 `Sep3415ClientTransport` supporting `events/list`, `events/poll`,
 * `events/stream`, `notifications/events/event`, and `notifications/events/list_changed`.
 */
export function createMcpClientSep3415Transport(client: Client): Sep3415ClientTransport {
  const eventListenersByName = new Map<string, Set<(event: McpEventEnvelopeV1) => Promise<void> | void>>();
  const eventListenersByRequestId = new Map<string, (event: McpEventEnvelopeV1) => Promise<void> | void>();
  const listChangedListeners = new Set<() => void>();
  let notificationHandlersRegistered = false;

  function ensureNotificationHandlers(): void {
    if (notificationHandlersRegistered) return;
    notificationHandlersRegistered = true;

    client.setNotificationHandler(McpEventsEventNotificationSchema, async (notification) => {
      const event = McpEventEnvelopeV1Schema.parse(notification.params);
      const correlationIds = readNotificationCorrelationIds(notification.params);
      if (correlationIds.length > 0) {
        for (const id of correlationIds) {
          const listener = eventListenersByRequestId.get(id);
          if (listener) {
            await listener(event);
            return;
          }
        }
        return;
      }
      const listeners = eventListenersByName.get(event.name);
      if (!listeners || listeners.size === 0) return;
      for (const listener of [...listeners]) {
        await listener(event);
      }
    });

    client.setNotificationHandler(McpEventsListChangedNotificationSchema, () => {
      for (const listener of [...listChangedListeners]) {
        listener();
      }
    });
  }

  return Object.freeze({
    async listEvents(params, signal) {
      const raw = await client.request(
        {
          method: 'events/list',
          ...(params?.cursor ? { params: { cursor: params.cursor } } : {}),
        },
        McpEventsListResultSchema as unknown as Parameters<Client['request']>[1],
        signal ? { signal } : undefined,
      );
      return McpEventsListResultSchema.parse(raw);
    },

    async pollEvents(params, signal) {
      const raw = await client.request(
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
      );
      return McpEventsPollResultSchema.parse(raw);
    },

    async openEventStream(params, handlers, signal) {
      ensureNotificationHandlers();
      let set = eventListenersByName.get(params.name);
      if (!set) {
        set = new Set();
        eventListenersByName.set(params.name, set);
      }
      set.add(handlers.onEvent);

      const registeredRequestIds = new Set<string>();
      const rawNextId = (client as unknown as { _requestMessageId?: unknown })._requestMessageId;
      if (typeof rawNextId === 'number' || typeof rawNextId === 'string') {
        const idKey = String(rawNextId);
        registeredRequestIds.add(idKey);
        eventListenersByRequestId.set(idKey, handlers.onEvent);
      }

      const onListChanged = handlers.onListChanged;
      if (onListChanged) {
        listChangedListeners.add(onListChanged);
      }

      const streamAbort = new AbortController();
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        signal.removeEventListener('abort', cleanup);
        if (!streamAbort.signal.aborted) {
          streamAbort.abort();
        }
        eventListenersByName.get(params.name)?.delete(handlers.onEvent);
        if (eventListenersByName.get(params.name)?.size === 0) {
          eventListenersByName.delete(params.name);
        }
        for (const idKey of registeredRequestIds) {
          if (eventListenersByRequestId.get(idKey) === handlers.onEvent) {
            eventListenersByRequestId.delete(idKey);
          }
        }
        registeredRequestIds.clear();
        if (onListChanged) {
          listChangedListeners.delete(onListChanged);
        }
      };

      signal.addEventListener('abort', cleanup, { once: true });
      if (signal.aborted) {
        cleanup();
        return { close: cleanup };
      }

      // Do NOT await terminal `events/stream` RPC completion: a conforming long-lived
      // push stream stays open until cancelled, while servers that send an immediate
      // acknowledgement may also return a correlation `requestId` or `subscriptionId`.
      const registerCorrelationKey = (value: unknown) => {
        if (!closed && (typeof value === 'string' || typeof value === 'number')) {
          const key = String(value);
          if (key.length > 0) {
            registeredRequestIds.add(key);
            eventListenersByRequestId.set(key, handlers.onEvent);
          }
        }
      };

      const streamRequest = client.request(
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
      );

      void streamRequest.then(
        (ack) => {
          const record = ack as Record<string, unknown> | undefined;
          const meta = record?._meta as Record<string, unknown> | undefined;
          registerCorrelationKey(record?.requestId);
          registerCorrelationKey(record?.subscriptionId);
          registerCorrelationKey(meta?.[MCP_RELATED_REQUEST_ID_META_KEY]);
          registerCorrelationKey(meta?.relatedRequestId);
          registerCorrelationKey(meta?.subscriptionId);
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

    onListChanged(listener) {
      ensureNotificationHandlers();
      listChangedListeners.add(listener);
      return () => {
        listChangedListeners.delete(listener);
      };
    },
  });
}

export type Sep3415CheckpointStore = Readonly<{
  loadCursor(subscriptionId: string): Promise<string | null>;
  saveCursor(subscriptionId: string, cursor: string | null): Promise<void>;
}>;

export type Sep3415DedupeStore = Readonly<{
  has(dedupeKey: string): Promise<boolean> | boolean;
  record(dedupeKey: string): Promise<void> | void;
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

export type Sep3415ObserverStatusEvent = Readonly<{
  subscriptionId: string;
  sourceIdentity: string;
  state: 'observing' | 'backingOff' | 'attention';
  code?: 'historyGap' | 'mcp_event_payload_too_large' | 'admissionUnavailable';
  cursor?: string | null;
  message?: string;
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

export type Sep3415EventSettlementDisposition =
  | Readonly<{ kind: 'checkpointSafe' }>
  | Readonly<{ kind: 'unsettled'; reason: 'aborted' | 'mcp_event_payload_too_large' | 'unsettled_admission' }>;

export type Sep3415EventObserverManagerOptions = Readonly<{
  resolveTransport: (serverId: string) => Sep3415ClientTransport | null;
  checkpointStore: Sep3415CheckpointStore;
  admitOccurrence: (
    occurrence: Sep3415AdmittedOccurrenceInput,
  ) => Promise<void | Sep3415EventSettlementDisposition>;
  dedupeStore?: Sep3415DedupeStore;
  maxPayloadBytes?: number;
  now?: () => number;
  onStatus?: (status: Sep3415ObserverStatusEvent) => void;
  onCatalogRefreshed?: (
    serverId: string,
    catalog: AutomationEligibleEventCatalogEntryV1[],
  ) => Promise<void> | void;
  catalogProjectionOptions?: Omit<
    ProjectMcpEventsToAutomationCatalogParams,
    'serverId' | 'serverTitle' | 'events'
  >;
}>;

function createBoundedInMemoryDedupeStore(): Sep3415DedupeStore {
  const seen = new Set<string>();
  return {
    has(key) {
      return seen.has(key);
    },
    record(key) {
      if (seen.has(key)) return;
      if (seen.size >= MAX_IN_MEMORY_DEDUPE_KEYS) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      seen.add(key);
    },
  };
}

function parseOccurredAtMs(timestamp: string, fallbackMs: number): number {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallbackMs;
}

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
  stop: () => Promise<void>;
};

export type Sep3415EventObserverManager = Readonly<{
  reconcileSubscriptions(specs: readonly Sep3415SubscriptionSpec[]): Promise<void>;
  stopSubscription(subscriptionId: string): Promise<void>;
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
  const dedupeStore = options.dedupeStore ?? createBoundedInMemoryDedupeStore();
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
    subscriptionIds: Set<string>;
    inFlightRefresh?: Promise<void>;
  };
  const serverCatalogWatchers = new Map<string, ServerCatalogWatcher>();

  function triggerServerCatalogRefresh(serverId: string): void {
    const watcher = serverCatalogWatchers.get(serverId);
    if (!watcher || watcher.abortController.signal.aborted || !options.onCatalogRefreshed) return;
    if (watcher.inFlightRefresh) return;
    const run = refreshServerCatalog(
      watcher.serverId,
      watcher.serverTitle,
      watcher.transport,
      watcher.abortController.signal,
    ).finally(() => {
      if (watcher.inFlightRefresh === run) {
        watcher.inFlightRefresh = undefined;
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
        subscriptionIds: new Set(),
      };
      nextWatcher.unregister = transport.onListChanged?.(() => {
        triggerServerCatalogRefresh(spec.serverId);
      });
      serverCatalogWatchers.set(spec.serverId, nextWatcher);
      watcher = nextWatcher;
    } else if (spec.serverTitle && !watcher.serverTitle) {
      watcher.serverTitle = spec.serverTitle;
    }
    watcher.subscriptionIds.add(spec.subscriptionId);
  }

  function releaseServerCatalogWatcher(serverId: string, subscriptionId: string): void {
    const watcher = serverCatalogWatchers.get(serverId);
    if (!watcher) return;
    watcher.subscriptionIds.delete(subscriptionId);
    if (watcher.subscriptionIds.size === 0) {
      watcher.abortController.abort();
      watcher.unregister?.();
      serverCatalogWatchers.delete(serverId);
    }
  }

  async function refreshServerCatalog(
    serverId: string,
    serverTitle: string | undefined,
    transport: Sep3415ClientTransport,
    signal: AbortSignal,
  ): Promise<void> {
    if (!options.onCatalogRefreshed || signal.aborted) return;
    try {
      const catalog = await discoverMcpAutomationEligibleEvents({
        ...options.catalogProjectionOptions,
        transport,
        serverId,
        ...(serverTitle ? { serverTitle } : {}),
        signal,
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

    let lastCursor: string | null = await options.checkpointStore.loadCursor(spec.subscriptionId);
    retainServerCatalogWatcher(spec, transport);
    const initialBackoffMs = spec.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
    const maxBackoffMs = spec.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;

    async function processInboundEvent(
      rawEvent: McpEventEnvelopeV1,
      processOptions?: Readonly<{ deferCursorSave?: boolean; haltCursorAdvance?: boolean }>,
    ): Promise<Sep3415EventSettlementDisposition> {
      if (signal.aborted) return { kind: 'unsettled', reason: 'aborted' };
      const event = McpEventEnvelopeV1Schema.parse(rawEvent);
      const occurrenceId = buildMcpEventDedupeKey(sourceIdentity, event.eventId);
      const subscriptionDedupeKey = `${spec.subscriptionId}:${occurrenceId}`;
      const alreadySeen = await dedupeStore.has(subscriptionDedupeKey);

      if (!alreadySeen) {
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
            options.onStatus?.({
              subscriptionId: spec.subscriptionId,
              sourceIdentity,
              state: 'attention',
              code: 'mcp_event_payload_too_large',
              cursor: lastCursor,
              message: error.message,
            });
            return { kind: 'unsettled', reason: 'mcp_event_payload_too_large' };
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
          occurredAt: parseOccurredAtMs(event.timestamp, receivedAtMs),
          observationReceivedAt: receivedAtMs,
          payload: wrapped,
        });
        if (admissionDisposition !== undefined && admissionDisposition.kind !== 'checkpointSafe') {
          return admissionDisposition;
        }
        await dedupeStore.record(subscriptionDedupeKey);
      }

      // Persist cursor strictly as replay checkpoint; null cursor (emit-only)
      // never overwrites an existing valid checkpoint, and a halted push stream
      // never advances past an unsettled occurrence.
      if (
        !processOptions?.haltCursorAdvance
        && event.cursor !== undefined
        && event.cursor !== null
        && event.cursor !== lastCursor
      ) {
        lastCursor = event.cursor;
        if (!processOptions?.deferCursorSave) {
          await options.checkpointStore.saveCursor(spec.subscriptionId, lastCursor);
        }
      }
      return { kind: 'checkpointSafe' };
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
      if (!streamCountedOpen) {
        streamCountedOpen = true;
        openConnections += 1;
      }
    }

    function markClosed(): void {
      if (streamCountedOpen) {
        streamCountedOpen = false;
        openConnections = Math.max(0, openConnections - 1);
      }
    }

    if (spec.mode === 'stream' && transport.openEventStream) {
      const openEventStream = transport.openEventStream.bind(transport);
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
        while (!signal.aborted) {
          const attemptAbort = new AbortController();

          let resolveStreamEnded!: () => void;
          const streamEnded = new Promise<void>((resolve) => {
            resolveStreamEnded = resolve;
          });
          let ended = false;
          const endStream = () => {
            if (ended) return;
            ended = true;
            clearHeartbeatTimer();
            attemptAbort.abort();
            resolveStreamEnded();
          };
          const onParentAbort = () => endStream();
          signal.addEventListener('abort', onParentAbort, { once: true });
          if (signal.aborted) endStream();

          const armHeartbeatWatchdog = () => {
            if (!spec.heartbeatTimeoutMs || spec.heartbeatTimeoutMs <= 0) return;
            clearHeartbeatTimer();
            heartbeatTimer = setTimeout(() => {
              // Dead stream detected: close and reconnect from last persisted cursor.
              endStream();
            }, spec.heartbeatTimeoutMs);
          };

          let streamCursorHalted = false;
          try {
            const handle = await openEventStream(
              {
                name: spec.eventName,
                ...(spec.input ? { arguments: spec.input } : {}),
                cursor: lastCursor,
              },
              {
                onEvent: async (event) => {
                  armHeartbeatWatchdog();
                  const disposition = await processInboundEvent(event, {
                    haltCursorAdvance: streamCursorHalted,
                  });
                  if (disposition.kind === 'unsettled') {
                    streamCursorHalted = true;
                  }
                },
                onHeartbeat: () => {
                  // Heartbeat resets watchdog with 0 admissions and 0 checkpoint writes.
                  armHeartbeatWatchdog();
                },
                ...(!transport.onListChanged
                  ? {
                    onListChanged: () => {
                      triggerServerCatalogRefresh(spec.serverId);
                    },
                  }
                  : {}),
                onTruncated: (cursor) => {
                  options.onStatus?.({
                    subscriptionId: spec.subscriptionId,
                    sourceIdentity,
                    state: 'attention',
                    code: 'historyGap',
                    cursor: cursor ?? lastCursor,
                  });
                },
                onError: () => {
                  endStream();
                },
              },
              attemptAbort.signal,
            );

            currentStreamHandle = handle;
            markOpen();
            backoffMs = initialBackoffMs;
            options.onStatus?.({
              subscriptionId: spec.subscriptionId,
              sourceIdentity,
              state: 'observing',
              cursor: lastCursor,
            });
            signalInitialReady();
            armHeartbeatWatchdog();

            await streamEnded;
          } catch {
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
          options.onStatus?.({
            subscriptionId: spec.subscriptionId,
            sourceIdentity,
            state: 'backingOff',
            code: 'admissionUnavailable',
            cursor: lastCursor,
          });
          await abortableDelay(backoffMs, signal);
          backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
        }
      })();

      await initialReady;
    } else {
      // Poll mode (`events/poll`)
      markOpen();

      loopPromise = (async () => {
        let backoffMs = initialBackoffMs;
        try {
          while (!signal.aborted) {
            try {
              const result = await transport.pollEvents(
                {
                  name: spec.eventName,
                  ...(spec.input ? { arguments: spec.input } : {}),
                  cursor: lastCursor,
                  ...(spec.pollLimit !== undefined ? { maxEvents: spec.pollLimit } : {}),
                },
                signal,
              );
              if (signal.aborted) break;

              backoffMs = initialBackoffMs;
              if (result.truncated) {
                options.onStatus?.({
                  subscriptionId: spec.subscriptionId,
                  sourceIdentity,
                  state: 'attention',
                  code: 'historyGap',
                  cursor: result.cursor ?? lastCursor,
                });
              } else {
                options.onStatus?.({
                  subscriptionId: spec.subscriptionId,
                  sourceIdentity,
                  state: 'observing',
                  cursor: result.cursor ?? lastCursor,
                });
              }

              const persistedCursor = lastCursor;
              let batchCheckpointSafe = true;
              try {
                for (const event of result.events) {
                  if (signal.aborted) {
                    batchCheckpointSafe = false;
                    break;
                  }
                  const disposition = await processInboundEvent(event, { deferCursorSave: true });
                  if (disposition.kind !== 'checkpointSafe') {
                    batchCheckpointSafe = false;
                    break;
                  }
                }

                if (
                  batchCheckpointSafe
                  && !signal.aborted
                  && result.cursor !== undefined
                  && result.cursor !== null
                  && result.cursor !== lastCursor
                ) {
                  lastCursor = result.cursor;
                }
              } finally {
                if (lastCursor !== null && lastCursor !== persistedCursor) {
                  await options.checkpointStore.saveCursor(spec.subscriptionId, lastCursor);
                }
              }

              const nextDelayMs = batchCheckpointSafe && result.hasMore
                ? 0
                : (spec.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
              await abortableDelay(nextDelayMs, signal);
            } catch {
              if (signal.aborted) break;
              options.onStatus?.({
                subscriptionId: spec.subscriptionId,
                sourceIdentity,
                state: 'backingOff',
                code: 'admissionUnavailable',
                cursor: lastCursor,
              });
              await abortableDelay(backoffMs, signal);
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
