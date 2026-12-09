import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type {
  PluginDynamicResourceInvocationOptionsV1,
  PluginDynamicResourceRuntime,
} from '@happier-dev/plugin-sdk/resources';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import {
  ComposerControlStateV1Schema,
  type ComposerControlStateV1,
} from '@happier-dev/plugin-sdk/ui';

import {
  isChannelStateJsonRecord,
  readConversationBindingManagementRows,
  readConversationConnectionManagementPage,
  readConversationConnectionManagementRows,
  type ConversationBindingManagementRow,
  type ConversationConnectionManagementRow,
} from './accountLocalBindingPolicy.js';
import {
  classifySessionConversation,
  projectConversationSessionBindingAttentions,
  type ConversationSessionBindingAttentionV1,
} from './sessionBindingAttention.js';
import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';
import {
  readConversationOutwardDeliveryLastDeliveries,
} from './outwardDelivery.js';
import {
  type ConversationExternalConversationV1,
  type ConversationSessionLastDeliveryV1,
  ConversationSessionLastDeliveriesV1Schema,
} from '@happier-dev/channels-protocol/v1';
import {
  requireChannelsResourceAccountStorage,
  requireChannelsResourceSessionId,
} from './requiredAccountStorage.js';
import { createConversationSessionProjectionFrontierRowId, readConversationSessionProjectionHistoryGap } from './sessionProjection.js';
import { observeConversationSessionCollections } from './sessionCollectionObservation.js';


/**
 * The Session's own external conversations plus the one attention projection
 * both Composer badges and the Session destination read.
 *
 * `bindings` keeps the exact management-row shape the Account-wide bindings
 * Resource publishes, so the mounted surface still parses and presents it with
 * one parser and one presentation builder. `attention` is a sibling list, not
 * a second binding shape: the badge and the destination therefore name the
 * same conversation for the same reason, from the same bytes. The destination
 * and chips also read the latest delivery outcome from retained custody.
 */
type ChannelsSessionConversationsSnapshot = Readonly<{
  bindings: readonly ConversationBindingManagementRow[];
  connections?: readonly ConversationConnectionManagementRow[];
  attention: readonly ConversationSessionBindingAttentionV1[];
  externalConversations: readonly ConversationExternalConversationV1[];
  lastDeliveries?: readonly ConversationSessionLastDeliveryV1[];
}>;

type InFlightSessionRead = Readonly<{
  includeLastDeliveries: boolean;
  generation: number;
  promise: Promise<ChannelsSessionConversationsSnapshot>;
}>;

type SharedSessionConversationsProducer = {
  listeners: Set<() => void>;
  generation: number;
  observerPromise?: Promise<{ dispose(): void }>;
  observerController?: AbortController;
  observedBindings?: Readonly<{ generation: number; bindings: readonly ConversationBindingManagementRow[] }>;
  cached?: Readonly<{ includeLastDeliveries: boolean; snapshot: ChannelsSessionConversationsSnapshot }>;
  inFlight?: InFlightSessionRead;
};

const SHARED_SESSION_PRODUCERS = new WeakMap<
  PluginAccountStorageScope,
  Map<string, SharedSessionConversationsProducer>
>();

function getOrCreateSharedSessionProducer(
  accountStorage: PluginAccountStorageScope,
  sessionId: string,
): SharedSessionConversationsProducer {
  let bySession = SHARED_SESSION_PRODUCERS.get(accountStorage);
  if (bySession === undefined) {
    bySession = new Map();
    SHARED_SESSION_PRODUCERS.set(accountStorage, bySession);
  }
  let producer = bySession.get(sessionId);
  if (producer === undefined) {
    producer = { listeners: new Set(), generation: 0 };
    bySession.set(sessionId, producer);
  }
  return producer;
}

function pruneSharedSessionProducer(
  accountStorage: PluginAccountStorageScope,
  sessionId: string,
  producer: SharedSessionConversationsProducer,
): void {
  if (producer.listeners.size > 0 || producer.inFlight !== undefined) return;
  const bySession = SHARED_SESSION_PRODUCERS.get(accountStorage);
  if (bySession?.get(sessionId) === producer) bySession.delete(sessionId);
}

function withCallerAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new PluginError({
      code: 'channels_session_conversations_resource_delivery_status_unavailable',
      message: 'The Channels Session conversations Resource could not read delivery custody status.',
      retryable: false,
    }));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new PluginError({
        code: 'channels_session_conversations_resource_delivery_status_unavailable',
        message: 'The Channels Session conversations Resource could not read delivery custody status.',
        retryable: false,
      }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

async function fetchChannelsSessionConversationsSnapshot(
  accountStorage: PluginAccountStorageScope,
  sessionId: string,
  signal: AbortSignal,
  includeLastDeliveries: boolean,
  preloadedBindings?: readonly ConversationBindingManagementRow[],
): Promise<ChannelsSessionConversationsSnapshot> {
  const collection = accountStorage.collection(CHANNEL_STATE_COLLECTION);
  let bindings: readonly ConversationBindingManagementRow[];
  if (preloadedBindings !== undefined) {
    bindings = preloadedBindings;
  } else {
    try {
      bindings = (await readConversationBindingManagementRows({
        collection,
        signal,
        sessionId,
      })).bindings;
    } catch (cause) {
      if (isPluginError(cause) && cause.code === 'channels_binding_management_row_invalid') {
        throw new PluginError({
          code: 'channels_session_conversations_resource_binding_row_invalid',
          message: 'The Channels Session conversations Resource received an invalid binding row.',
        }, { cause });
      }
      if (isPluginError(cause) && cause.code === 'channels_binding_management_page_invalid') {
        throw new PluginError({
          code: 'channels_session_conversations_resource_binding_page_invalid',
          message: 'The Channels Session conversations Resource exceeded the canonical binding bound.',
        }, { cause });
      }
      throw cause;
    }
  }
  if (bindings.length === 0) {
    if (!includeLastDeliveries) return { bindings, attention: [], externalConversations: [] };
    const { connections } = await readConversationConnectionManagementRows({ collection, signal });
    return { bindings, connections, attention: [], externalConversations: [] };
  }

  const uniqueConnectionIds = [...new Set(bindings.map(binding => binding.connectionId))];
  const uniqueBindingIds = [...new Set(bindings.map(binding => binding.bindingId))];
  const readFrontiers = async () => {
    const chunks: string[][] = [];
    for (let offset = 0; offset < uniqueBindingIds.length; offset += PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1) {
      chunks.push(uniqueBindingIds.slice(offset, offset + PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1));
    }
    const chunkRows = await Promise.all(chunks.map(async (chunk) => {
      const localRows: Array<Awaited<ReturnType<typeof collection.query>>['rows'][number]> = [];
      let cursor: string | undefined;
      do {
        const page = await collection.query({
          index: CHANNEL_STATE_INDEX_ID.byConnectionBindingV2,
          prefixes: chunk.map(bindingId => [null, bindingId, CHANNEL_STATE_RECORD_KIND.projectionFrontier] as const),
          order: 'asc',
          limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
          ...(cursor === undefined ? {} : { cursor }),
        }, { signal });
        localRows.push(...page.rows);
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      return localRows;
    }));
    return chunkRows.flat();
  };
  const [connections, frontierRows, deliveries] = await Promise.all([
    includeLastDeliveries
      ? readConversationConnectionManagementRows({ collection, signal }).then(page => page.connections)
      : readConversationConnectionManagementPage({ collection, connectionIds: uniqueConnectionIds, signal })
        .then(page => page.connections),
    readFrontiers(),
    readConversationOutwardDeliveryLastDeliveries({
      deliveriesCollection: accountStorage.collection(CHANNEL_DELIVERIES_COLLECTION),
      signal,
      bindingTargets: bindings,
      includeLastDeliveries,
    }),
  ]);
  if (deliveries.kind === 'invalid') {
    throw new PluginError({
      code: 'channels_session_conversations_resource_delivery_row_invalid',
      message: 'The Channels Session conversations Resource received an invalid delivery custody row.',
    });
  }
  if (deliveries.kind === 'unavailable') {
    throw new PluginError({
      code: 'channels_session_conversations_resource_delivery_status_unavailable',
      message: 'The Channels Session conversations Resource could not read delivery custody status.',
      retryable: deliveries.reason !== 'cancelled',
    });
  }

  const connectionsById = new Map(connections.map(connection => [connection.connectionId, connection]));
  const transcriptHistoryGapBindingIds = new Set<string>();
  const transcriptHistoryGapFrontierRevisions = new Map<string, number>();
  for (const row of frontierRows) {
    if (row === null) continue;
    const value = row.value;
    if (!isChannelStateJsonRecord(value)) continue;
    const payload = value.payload;
    const bindingId = value['binding-id'];
    if (isChannelStateJsonRecord(payload)
      && typeof bindingId === 'string'
      && readConversationSessionProjectionHistoryGap(payload.transcriptCursor) !== null) {
      transcriptHistoryGapBindingIds.add(bindingId);
      transcriptHistoryGapFrontierRevisions.set(bindingId, row.revision);
    }
  }
  const baseAttention = projectConversationSessionBindingAttentions({
    bindings,
    connectionsById,
    transcriptHistoryGapBindingIds,
    transcriptHistoryGapFrontierRevisions,
  });
  const attention = new Map(baseAttention.map(entry => [entry.bindingId, entry]));
  for (const binding of bindings) {
    if (binding.enabled && binding.deletionState === 'none'
      && deliveries.attentionBindingIds.has(binding.bindingId) && !attention.has(binding.bindingId)) {
      attention.set(binding.bindingId, { bindingId: binding.bindingId, reason: 'deliveryFailed' });
    }
  }
  return {
    bindings,
    ...(includeLastDeliveries ? { connections } : {}),
    externalConversations: bindings.flatMap(binding => {
      const connection = connectionsById.get(binding.connectionId);
      return connection === undefined ? [] : [{
        bindingId: binding.bindingId,
        providerPluginId: connection.providerPluginId,
        conversationDisplayName: binding.endpoint.label || 'External conversation',
      } satisfies ConversationExternalConversationV1];
    }),
    attention: [...attention.values()],
    ...(deliveries.lastDeliveries.length === 0 ? {} : {
      lastDeliveries: ConversationSessionLastDeliveriesV1Schema.parse(deliveries.lastDeliveries),
    }),
  };
}

async function readSharedChannelsSessionConversations(
  options: PluginDynamicResourceInvocationOptionsV1,
  includeLastDeliveries: boolean,
): Promise<ChannelsSessionConversationsSnapshot> {
  const accountStorage = requireChannelsResourceAccountStorage(options, 'sessionConversations');
  const sessionId = requireChannelsResourceSessionId(options, 'sessionConversations');
  const producer = getOrCreateSharedSessionProducer(accountStorage, sessionId);

  if (producer.listeners.size > 0
    && producer.cached !== undefined
    && (!includeLastDeliveries || producer.cached.includeLastDeliveries)) {
    return producer.cached.snapshot;
  }

  if (producer.inFlight !== undefined
    && producer.inFlight.generation === producer.generation
    && (!includeLastDeliveries || producer.inFlight.includeLastDeliveries)) {
    return await withCallerAbort(producer.inFlight.promise, options.signal);
  }

  const readGeneration = producer.generation;
  const readSignal = producer.listeners.size > 0 && producer.observerController !== undefined
    ? producer.observerController.signal
    : options.signal;
  const preloadedBindings = producer.listeners.size > 0
    && producer.observedBindings?.generation === readGeneration
    ? producer.observedBindings.bindings
    : undefined;
  const readPromise = fetchChannelsSessionConversationsSnapshot(
    accountStorage,
    sessionId,
    readSignal,
    includeLastDeliveries,
    preloadedBindings,
  ).then((snapshot) => {
    if (producer.listeners.size > 0 && producer.generation === readGeneration) {
      if (producer.cached === undefined || includeLastDeliveries || !producer.cached.includeLastDeliveries) {
        producer.cached = { includeLastDeliveries, snapshot };
      }
    }
    return snapshot;
  }).finally(() => {
    if (producer.inFlight?.promise === readPromise) producer.inFlight = undefined;
    pruneSharedSessionProducer(accountStorage, sessionId, producer);
  });

  producer.inFlight = {
    includeLastDeliveries,
    generation: readGeneration,
    promise: readPromise,
  };
  return readSignal === options.signal
    ? await readPromise
    : await withCallerAbort(readPromise, options.signal);
}

async function readChannelsSessionConversations(
  options: PluginDynamicResourceInvocationOptionsV1,
): Promise<string> {
  return JSON.stringify(await readSharedChannelsSessionConversations(options, true));
}

export async function readChannelsSessionConversationsSummary(
  options: PluginDynamicResourceInvocationOptionsV1,
): Promise<Readonly<{ conversations: number; attention: number }>> {
  const { bindings, attention } = await readSharedChannelsSessionConversations(options, false);
  return { conversations: bindings.length, attention: attention.length };
}

type ChannelsSessionConversationsFacts = Readonly<{
  conversationCount: number;
  attentionCount: number;
}>;

async function readChannelsSessionConversationsFacts(
  options: PluginDynamicResourceInvocationOptionsV1,
): Promise<ChannelsSessionConversationsFacts> {
  const { bindings, attention } = await readSharedChannelsSessionConversations(options, false);
  const attentionById = new Map(attention.map(entry => [entry.bindingId, entry]));
  const attentionCount = bindings.filter(binding =>
    classifySessionConversation(binding, attentionById.get(binding.bindingId)) === 'need',
  ).length;
  return { conversationCount: bindings.length, attentionCount };
}

/**
 * The two chips are mutually exclusive by construction, so exactly one Composer
 * control is ever visible for a Session. Presentation text stays in the static
 * manifest declaration, where the host can localize it; only visibility and the
 * conversation count are dynamic.
 */
export function projectChannelsSessionConversationsControlState(
  facts: ChannelsSessionConversationsFacts,
): string {
  const state: ComposerControlStateV1 = {
    visible: facts.conversationCount > 0 && facts.attentionCount === 0,
    count: facts.conversationCount,
  };
  return JSON.stringify(ComposerControlStateV1Schema.parse(state));
}

export function projectChannelsSessionConversationsAttentionControlState(
  facts: ChannelsSessionConversationsFacts,
): string {
  const state: ComposerControlStateV1 = {
    visible: facts.attentionCount > 0,
    count: facts.attentionCount,
  };
  return JSON.stringify(ComposerControlStateV1Schema.parse(state));
}

function observeChannelsSessionBindings(
  invalidate: () => void,
  options: PluginDynamicResourceInvocationOptionsV1,
) {
  const accountStorage = requireChannelsResourceAccountStorage(options, 'sessionConversations');
  const sessionId = requireChannelsResourceSessionId(options, 'sessionConversations');
  const producer = getOrCreateSharedSessionProducer(accountStorage, sessionId);
  let disposed = options.signal.aborted;
  const listener = () => {
    if (!disposed && !options.signal.aborted) invalidate();
  };
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    options.signal.removeEventListener('abort', cleanup);
    producer.listeners.delete(listener);
    if (producer.listeners.size === 0) {
      producer.cached = undefined;
      producer.observedBindings = undefined;
      producer.generation += 1;
      const controller = producer.observerController;
      const pendingObserver = producer.observerPromise;
      producer.observerController = undefined;
      producer.observerPromise = undefined;
      controller?.abort();
      void pendingObserver?.then((obs) => obs.dispose(), () => undefined);
      pruneSharedSessionProducer(accountStorage, sessionId, producer);
    }
  };
  if (disposed) return Promise.resolve({ dispose() {} });
  producer.listeners.add(listener);
  options.signal.addEventListener('abort', cleanup, { once: true });
  if (producer.observerPromise === undefined) {
    const controller = new AbortController();
    producer.observerController = controller;
    const onCollectionChanged = () => {
      producer.generation += 1;
      producer.cached = undefined;
      producer.observedBindings = undefined;
      for (const notify of [...producer.listeners]) notify();
    };
    producer.observerPromise = observeConversationSessionCollections(onCollectionChanged, {
      accountStorage,
      sessionId,
      signal: controller.signal,
      scope: 'conversations',
      onBindingsObserved: (bindings) => {
        producer.observedBindings = { generation: producer.generation, bindings };
      },
    });
  }
  return producer.observerPromise.then(() => ({ dispose: cleanup }));
}

/**
 * The list and chips depend on delivery custody, so they observe the existing
 * deliveries Collection as well as binding, connection and frontier changes.
 */
function observeChannelsSessionConversations(
  invalidate: () => void,
  options: PluginDynamicResourceInvocationOptionsV1,
) {
  return observeChannelsSessionBindings(invalidate, options);
}

/** The Session destination's read-only list of this Session's external conversations. */
export const SESSION_CONVERSATIONS_RESOURCE_RUNTIME: PluginDynamicResourceRuntime = {
  read: readChannelsSessionConversations,
  observe: observeChannelsSessionConversations,
};

/** The connected-conversation chip: visible when this Session is bound and healthy. */
export const SESSION_CONVERSATIONS_CONTROL_STATE_RESOURCE_RUNTIME: PluginDynamicResourceRuntime = {
  read: async (options) => projectChannelsSessionConversationsControlState(
    await readChannelsSessionConversationsFacts(options),
  ),
  observe: observeChannelsSessionConversations,
};

/** The attention chip: visible only while an outward delivery needs the user. */
export const SESSION_CONVERSATIONS_ATTENTION_CONTROL_STATE_RESOURCE_RUNTIME: PluginDynamicResourceRuntime = {
  read: async (options) => projectChannelsSessionConversationsAttentionControlState(
    await readChannelsSessionConversationsFacts(options),
  ),
  observe: observeChannelsSessionConversations,
};

export const SESSION_CONVERSATIONS_ATTENTION_COUNT_RESOURCE_RUNTIME: PluginDynamicResourceRuntime = {
  read: async (options) => {
    const { attentionCount } = await readChannelsSessionConversationsFacts(options);
    return JSON.stringify({ count: attentionCount });
  },
  observe: observeChannelsSessionConversations,
};
