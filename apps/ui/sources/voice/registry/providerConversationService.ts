import type { VoiceProviderConversationService } from '@happier-dev/plugin-sdk/voice/client';

import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceProviderConversationReference, VoiceProviderConversationState } from '@/voice/persistence/voiceProviderConversationMetadata';
import { VOICE_PROVIDER_CONVERSATION_RETENTION_MS } from '@/voice/persistence/voiceProviderConversationRetention';

type ProviderConversationSession = {
  mutationTail: Promise<void>;
  activeAttemptEpoch: number;
  forgotten: boolean;
  forgetDurable: boolean;
  forgetPromise: Promise<void> | null;
};

type ConversationAdmission = Readonly<{ transcriptEpoch: number; credentialIdentity: string; attemptId?: string }>;
type ConversationAttemptOptions = Readonly<{
  readAdmission?(): Promise<ConversationAdmission | null>;
  canResume?(attemptId: string | undefined): boolean;
  writeForgottenState?(): Promise<void>;
}>;

export type ProviderConversationServiceFactory = Readonly<{
  createAttempt(
    conversationSessionId: string,
    accountLifetime: ServerAccountScopeLifetime,
    options?: ConversationAttemptOptions,
  ): VoiceProviderConversationService;
}>;

function normalizeConversationId(value: string | null): string | null {
  if (value === null) return null;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= 256 ? normalized : null;
}

/**
 * Canonical host owner for provider conversation persistence ordering and
 * attempt fencing. Provider leaves never receive app session storage access.
 */
export function createProviderConversationServiceFactory(input: Readonly<{
  read(conversationSessionId: string, accountLifetime: ServerAccountScopeLifetime): Promise<VoiceProviderConversationState | null>;
  write(state: VoiceProviderConversationReference | null, conversationSessionId: string, accountLifetime: ServerAccountScopeLifetime): Promise<void>;
  now?: () => number;
}>): ProviderConversationServiceFactory {
  const sessions = new Map<string, ProviderConversationSession>();
  let nextAttemptEpoch = 0;

  const getSession = (key: string): ProviderConversationSession => {
    const existing = sessions.get(key);
    if (existing) return existing;
    const created: ProviderConversationSession = {
      mutationTail: Promise.resolve(),
      activeAttemptEpoch: 0,
      forgotten: false,
      forgetDurable: false,
      forgetPromise: null,
    };
    sessions.set(key, created);
    return created;
  };
  const enqueue = <T>(
    session: ProviderConversationSession,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const result = session.mutationTail.then(operation);
    session.mutationTail = result.then(() => undefined, () => undefined);
    return result;
  };

  return Object.freeze({
    createAttempt(
      conversationSessionId: string,
      accountLifetime: ServerAccountScopeLifetime,
      options?: ConversationAttemptOptions,
    ): VoiceProviderConversationService {
      const session = getSession(serverAccountScopedResourceKey(accountLifetime.scope, conversationSessionId));
      const attemptEpoch = ++nextAttemptEpoch;
      session.activeAttemptEpoch = attemptEpoch;
      session.forgotten = false;
      session.forgetDurable = false;
      session.forgetPromise = null;
      const isCurrent = () => session.activeAttemptEpoch === attemptEpoch;
      let admission: Promise<ConversationAdmission | null> | undefined;
      // Writes carry the same recipient and memory epoch as the call that produced them.
      const readAdmission = () => admission ??= options?.readAdmission?.() ?? Promise.resolve(null);

      return Object.freeze({
        async read(): Promise<string | null> {
          return await enqueue(session, async () => {
            if (!isCurrent() || session.forgotten) return null;
            const admitted = await readAdmission();
            if (!admitted) return null;
            const state = await input.read(conversationSessionId, accountLifetime);
            if (state?.transcriptEpoch !== admitted.transcriptEpoch || state.credentialIdentity !== admitted.credentialIdentity
              || options?.canResume?.(state.attemptId) === false) return null;
            const conversationId = normalizeConversationId(state?.conversationId ?? null);
            if (!isCurrent() || session.forgotten || !conversationId || !state) return null;
            const now = input.now?.() ?? Date.now();
            if (now - state.updatedAt >= VOICE_PROVIDER_CONVERSATION_RETENTION_MS) {
              await input.write(null, conversationSessionId, accountLifetime);
              return null;
            }
            return isCurrent() && !session.forgotten ? conversationId : null;
          });
        },
        async write(conversationId: string): Promise<void> {
          const normalized = normalizeConversationId(conversationId);
          if (!normalized) throw new Error('voice_provider_conversation_id_invalid');
          if (!isCurrent() || session.forgotten) return;
          await enqueue(session, async () => {
            const admitted = await readAdmission();
            if (!admitted || !isCurrent() || session.forgotten) return;
            await input.write({ conversationId: normalized, ...admitted }, conversationSessionId, accountLifetime);
          });
        },
        async forget(): Promise<void> {
          if (!isCurrent()) return;
          session.forgotten = true;
          if (session.forgetDurable) return;
          if (session.forgetPromise) return await session.forgetPromise;
          const operation = enqueue(session, async () => {
            if (options?.writeForgottenState) {
              await options.writeForgottenState();
            } else {
              await input.write(null, conversationSessionId, accountLifetime);
            }
            if (isCurrent()) session.forgetDurable = true;
          });
          session.forgetPromise = operation;
          try {
            await operation;
          } finally {
            if (session.forgetPromise === operation) session.forgetPromise = null;
          }
        },
      });
    },
  });
}

const factoriesByPersistenceBoundary = new WeakMap<
  object,
  WeakMap<object, Map<string, ProviderConversationServiceFactory>>
>();

export function getProviderConversationServiceFactory(
  host: Readonly<{
    readProviderConversationState?(input: Readonly<{
      providerId: string;
      conversationSessionId: string;
      accountLifetime: ServerAccountScopeLifetime;
    }>): Promise<VoiceProviderConversationState | null>;
    writeProviderConversationState?(input: Readonly<{
      providerId: string;
      conversationSessionId: string;
      accountLifetime: ServerAccountScopeLifetime;
      state: VoiceProviderConversationReference | null;
    }>): Promise<void>;
  }>,
  providerId: string,
): ProviderConversationServiceFactory {
  const readProviderConversationState = host.readProviderConversationState;
  const writeProviderConversationState = host.writeProviderConversationState;
  if (!readProviderConversationState || !writeProviderConversationState) {
    throw new Error('voice_provider_conversation_persistence_unavailable');
  }
  let byWrite = factoriesByPersistenceBoundary.get(readProviderConversationState);
  if (!byWrite) {
    byWrite = new WeakMap();
    factoriesByPersistenceBoundary.set(readProviderConversationState, byWrite);
  }
  let byProvider = byWrite.get(writeProviderConversationState);
  if (!byProvider) {
    byProvider = new Map();
    byWrite.set(writeProviderConversationState, byProvider);
  }
  const existing = byProvider.get(providerId);
  if (existing) return existing;
  const created = createProviderConversationServiceFactory({
    async read(conversationSessionId, accountLifetime) {
      return (await readProviderConversationState({
        providerId,
        conversationSessionId,
        accountLifetime,
      })) ?? null;
    },
    async write(state, conversationSessionId, accountLifetime) {
      await writeProviderConversationState({ providerId, conversationSessionId, accountLifetime, state });
    },
  });
  byProvider.set(providerId, created);
  return created;
}
