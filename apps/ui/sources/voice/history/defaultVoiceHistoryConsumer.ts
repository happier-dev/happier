import { apiSocket } from '@/sync/api/session/apiSocket';
import type { Message } from "@happier-dev/session-core/messages";
import { readStoredSessionMessages } from "@happier-dev/session-core/messages";
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { EnsureSessionVisibleForRouteResult } from '@/sync/domains/session/sessionRouteHydrationState';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import {
  captureServerRequestAuthorityForServerAccountScope,
  type ServerAccountRequestAuthority,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { t, tLoose } from '@/text';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import type { VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { executeVoiceConversationHistoryListAction } from './voiceHistoryActions';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';

import {
  createVoiceHistoryConsumer,
  VoiceHistoryLoadError,
  VOICE_HISTORY_SESSION_READ_CONCURRENCY,
  type VoiceHistoryCapturedScope,
  type VoiceHistoryDiscoveryPage,
  type VoiceHistoryPageResult,
  type VoiceHistoryProviderSource,
  isVoiceHistoryOperationSupersededError,
  VoiceHistoryOperationSupersededError,
} from './voiceHistoryConsumer';

type VoiceHistoryLoadStage =
  | 'capture_scope'
  | 'lookup'
  | 'hydrate'
  | 'refresh';

class VoiceHistoryLoadStageError extends VoiceHistoryLoadError {
  constructor(
    readonly stage: VoiceHistoryLoadStage,
    status?: number,
  ) {
    super('Voice History failed to load');
    this.name = 'VoiceHistoryLoadError';
    const normalizedStatus = normalizeVoiceHistoryHttpStatus(status);
    if (normalizedStatus !== undefined) {
      Object.defineProperty(this, 'status', {
        value: normalizedStatus,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
  }
}

function normalizeVoiceHistoryHttpStatus(status: unknown): number | undefined {
  return typeof status === 'number'
    && Number.isInteger(status)
    && status >= 100
    && status <= 599
    ? status
    : undefined;
}

function readBoundedVoiceHistoryHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  return normalizeVoiceHistoryHttpStatus(
    Object.getOwnPropertyDescriptor(error, 'status')?.value,
  );
}

function rethrowVoiceHistoryLoadFailure(
  stage: VoiceHistoryLoadStage,
  error: unknown,
): never {
  if (
    error instanceof VoiceHistoryLoadError
    || isVoiceHistoryOperationSupersededError(error)
  ) {
    throw error;
  }
  throw new VoiceHistoryLoadStageError(
    stage,
    stage === 'lookup' ? readBoundedVoiceHistoryHttpStatus(error) : undefined,
  );
}

async function runVoiceHistoryLoadStage<T>(
  stage: VoiceHistoryLoadStage,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    return rethrowVoiceHistoryLoadFailure(stage, error);
  }
}

function findVoiceHistoryProviderEntry(
  registry: VoiceProviderRegistry,
  source: VoiceHistoryProviderSource | null,
): ReturnType<VoiceProviderRegistry['get']> {
  if (!source) return null;
  return registry.list().find((candidate) => (
    candidate.kind === 'voice.conversation-provider.v1'
    && candidate.pluginId === source.pluginId
    && (
      candidate.declaration?.id === source.contributionId
      || (
        candidate.source.kind === 'external'
        && candidate.source.pluginId === source.pluginId
        && candidate.source.localId === source.contributionId
      )
    )
  )) ?? null;
}

export function resolveVoiceHistoryProviderLabel(
  registry: VoiceProviderRegistry,
  source: VoiceHistoryProviderSource | null,
  translateTitleKey: (key: string) => string,
): string | null {
  const entry = findVoiceHistoryProviderEntry(registry, source);
  if (!entry) return null;
  if (entry.kind === 'voice.conversation-provider.v1') {
    const rawTitle = entry.declaration?.title;
    const descriptorTitle = (
      typeof rawTitle === 'string' ? rawTitle : rawTitle?.fallback
    )?.trim();
    if (descriptorTitle) return descriptorTitle;
  }
  const titleKey = entry.selectionOptions?.[0]?.titleKey;
  return titleKey ? translateTitleKey(titleKey) : entry.providerId;
}

type DefaultVoiceHistoryCapturedScope = VoiceHistoryCapturedScope & Readonly<{
  authority: ServerAccountRequestAuthority;
}>;

type ConversationListResult = Awaited<ReturnType<typeof executeVoiceConversationHistoryListAction>>;
type ConversationCursor = NonNullable<Extract<ConversationListResult, { nextCursor: unknown }>['nextCursor']>;
type ConversationPage = Readonly<{
  items: readonly Readonly<{ id: string }>[];
  coverageComplete: boolean;
  nextCursor: ConversationCursor | null;
}>;

export type DefaultVoiceHistoryRuntime = Readonly<{
  readActiveScope(): ServerAccountScope | null;
  captureAuthority(scope: ServerAccountScope): Promise<ServerAccountRequestAuthority>;
  listConversations(
    authority: ServerAccountRequestAuthority,
    cursor?: ConversationCursor,
  ): Promise<ConversationPage>;
  hydrateSession(
    sessionId: string,
    authority: ServerAccountRequestAuthority,
  ): Promise<EnsureSessionVisibleForRouteResult>;
  refreshSessionMessages(
    sessionId: string,
    authority: ServerAccountRequestAuthority,
  ): Promise<void>;
  loadOlderMessages(
    sessionId: string,
    authority: ServerAccountRequestAuthority,
  ): Promise<VoiceHistoryPageResult>;
  readMessages(sessionId: string): readonly Message[];
  readOwnerAccountId?(sessionId: string): string | undefined;
  readMessagesRevision(sessionId: string): number;
  subscribeMessages(listener: () => void, sessionId: string | null): () => void;
  retireLocalSession(sessionId: string, serverId: string | null): void;
}>;

export function createDefaultVoiceHistoryConsumerFromRuntime(
  runtime: DefaultVoiceHistoryRuntime,
  providerRegistry: VoiceProviderRegistry,
) {
  return createVoiceHistoryConsumer({
    readScopeKey: () => {
      const scope = runtime.readActiveScope();
      return scope ? serverAccountScopeKeySuffix(scope) : null;
    },
    captureScope: () => runVoiceHistoryLoadStage(
      'capture_scope',
      async (): Promise<DefaultVoiceHistoryCapturedScope | null> => {
        const scope = runtime.readActiveScope();
        if (!scope) return null;
        const authority = await runtime.captureAuthority(scope);
        return {
          key: serverAccountScopeKeySuffix(scope),
          authority,
          release: () => { void authority.release(); },
        };
      },
    ),
    discoverHistorySession: scope => {
      const readPage = async (cursor?: ConversationCursor): Promise<VoiceHistoryDiscoveryPage> => {
        const page = await runVoiceHistoryLoadStage(
          'lookup',
          () => runtime.listConversations(scope.authority, cursor),
        );
        const sessions = await mapWithConcurrency(page.items, VOICE_HISTORY_SESSION_READ_CONCURRENCY, async ({ id }) => {
          const hydration = await runVoiceHistoryLoadStage('hydrate', () => runtime.hydrateSession(id, scope.authority));
          if (hydration.kind === 'available' && hydration.sessionId === id) return { id };
          return { missing: hydration.kind === 'missing' && hydration.cause === 'not_found' };
        });
        const { nextCursor } = page;
        return { sessionIds: sessions.flatMap(session => session.id ? [session.id] : []),
          coverageComplete: page.coverageComplete && sessions.every(session => session.id || session.missing),
          next: nextCursor ? () => readPage(nextCursor) : null };
      };
      return readPage();
    },
    refreshSessionMessages: (sessionId, scope) =>
      runVoiceHistoryLoadStage(
        'refresh',
        () => runtime.refreshSessionMessages(sessionId, scope.authority),
      ),
    loadOlderMessages: (sessionId, scope) =>
      runtime.loadOlderMessages(sessionId, scope.authority),
    readMessages: runtime.readMessages,
    readOwnerAccountId: runtime.readOwnerAccountId,
    readMessagesRevision: runtime.readMessagesRevision,
    readProjectionRevision: () => providerRegistry.getRevision?.() ?? 0,
    subscribeHistorySources: (listener, sessionId) => {
      const unsubscribeMessages = runtime.subscribeMessages(listener, sessionId);
      const unsubscribeRegistry = providerRegistry.subscribe?.(listener);
      return () => {
        unsubscribeMessages();
        unsubscribeRegistry?.();
      };
    },
    resolveProviderLabel: (source) => {
      return resolveVoiceHistoryProviderLabel(providerRegistry, source, tLoose)
        ?? source?.contributionId
        ?? t('voiceAssistant.label');
    },
    retireLocalSession: (sessionId, scope) => runtime.retireLocalSession(sessionId, scope.authority.scope.serverId),
    runCarrierOperation: operation => operation(),
    now: () => new Date(),
  });
}

export function createDefaultVoiceHistoryConsumer() {
  const sync = getSyncSingleton();
  const providerRegistry = createDefaultVoiceProviderRegistry();
  const runtime: DefaultVoiceHistoryRuntime = {
    readActiveScope: getActiveServerAccountScope,
    captureAuthority: (scope) =>
      captureServerRequestAuthorityForServerAccountScope({
        scope,
        activeRequest: (path, init) => apiSocket.request(path, init),
      }),
    listConversations: async (authority, cursor) => {
      const isCurrent = () => areServerAccountScopesEqual(getActiveServerAccountScope(), authority.scope);
      const page = await executeVoiceConversationHistoryListAction(cursor ? { cursor } : {}, isCurrent,
        { scope: authority.scope, pageOnly: true });
      if ('ok' in page) throw new VoiceHistoryOperationSupersededError();
      return { items: page.conversations.map(row => ({ id: row.address.sessionId })),
        coverageComplete: page.coverageComplete,
        nextCursor: 'nextCursor' in page ? page.nextCursor ?? null : null };
    },
    hydrateSession: (sessionId, authority) =>
      sync.ensureSessionVisibleForMessageRoute(sessionId, {
        hydrateMessages: false,
        authority,
      }),
    refreshSessionMessages: (sessionId, authority) =>
      sync.refreshSessionMessages(sessionId, { authority }),
    loadOlderMessages: (sessionId, authority) =>
      sync.loadOlderMessages(sessionId, { authority }),
    readMessages: (sessionId) =>
      readStoredSessionMessages(storage.getState(), sessionId),
    readOwnerAccountId: sessionId => storage.getState().sessions[sessionId]?.ownerAccountId,
    // The canonical per-session message revision the transcript hooks already
    // subscribe to. History keys its projection on this instead of the identity
    // of `readStoredSessionMessages`, which materializes a new array per call.
    readMessagesRevision: (sessionId) =>
      storage.getState().sessionMessages[sessionId]?.messagesVersion ?? 0,
    subscribeMessages: (listener, sessionId) => storage.subscribe(() => { listener(); }, {
      sessionMessages: sessionId ? [sessionId] : [], sessions: sessionId ? [sessionId] : [], profileScope: true,
    }),
    retireLocalSession: (sessionId, serverId) => sync.retireLocalSession(sessionId, serverId),
  };
  return createDefaultVoiceHistoryConsumerFromRuntime(runtime, providerRegistry);
}

// The answering client and all mounted History pages borrow the same consumer;
// they never maintain competing page cursors, carrier bindings or export state.
let defaultConsumer: ReturnType<typeof createDefaultVoiceHistoryConsumer> | undefined;
export function getDefaultVoiceHistoryConsumer() {
  return defaultConsumer ??= createDefaultVoiceHistoryConsumer();
}
