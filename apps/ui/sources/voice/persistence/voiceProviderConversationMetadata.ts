import { VoiceProviderIdSchema } from '@happier-dev/protocol/voice/realtime';

export type VoiceProviderConversationReference = Readonly<{
  conversationId: string;
  transcriptEpoch?: number;
  credentialIdentity?: string;
  attemptId?: string;
}>;

export type VoiceProviderConversationState = VoiceProviderConversationReference & Readonly<{ updatedAt: number }>;

export type VoiceReplayRecipient = Readonly<{
  providerId: string;
  endpoint: string;
  credentialIdentity: string;
  transcriptEpoch: number;
}>;

export type VoiceReplayStretch = VoiceReplayRecipient & Readonly<{
  afterSeq: number;
  attemptIds: readonly string[];
}>;

type EnvelopeV1 = Readonly<{
  v: 1;
  replay?: VoiceReplayStretch;
  providers: Readonly<Record<string, VoiceProviderConversationState>>;
}>;

const MAX_CONVERSATION_ID_LENGTH = 512;

function normalizeProviderId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  const parsed = VoiceProviderIdSchema.safeParse(normalized);
  return parsed.success ? parsed.data : null;
}

function readState(value: unknown): VoiceProviderConversationState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Readonly<Record<string, unknown>>;
  const conversationId = typeof raw.conversationId === 'string' ? raw.conversationId.trim() : '';
  if (!conversationId || conversationId.length > MAX_CONVERSATION_ID_LENGTH) return null;
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt) || raw.updatedAt < 0) return null;
  const { transcriptEpoch, credentialIdentity, attemptId } = raw;
  if (attemptId !== undefined && (typeof attemptId !== 'string' || !attemptId)) return null;
  if (credentialIdentity !== undefined && (typeof credentialIdentity !== 'string' || !credentialIdentity)) return null;
  if (transcriptEpoch !== undefined && (typeof transcriptEpoch !== 'number'
    || !Number.isSafeInteger(transcriptEpoch) || transcriptEpoch < 0)) return null;
  return Object.freeze({
    conversationId,
    updatedAt: raw.updatedAt,
    ...(transcriptEpoch === undefined ? {} : { transcriptEpoch }),
    ...(credentialIdentity === undefined ? {} : { credentialIdentity }),
    ...(attemptId === undefined ? {} : { attemptId }),
  });
}

function readEnvelope(metadata: unknown): Partial<EnvelopeV1> | undefined {
  if (!metadata || typeof metadata !== 'object') return undefined;
  const envelope: unknown = Reflect.get(metadata, 'voiceProviderConversationsV1');
  return envelope && typeof envelope === 'object' && Reflect.get(envelope, 'v') === 1
    ? envelope as Partial<EnvelopeV1> : undefined;
}

export function readVoiceReplayStretch(metadata: unknown): VoiceReplayStretch | null {
  const replay = readEnvelope(metadata)?.replay;
  return replay && normalizeProviderId(replay.providerId) && typeof replay.endpoint === 'string'
    && typeof replay.credentialIdentity === 'string' && Number.isSafeInteger(replay.transcriptEpoch)
    && Number.isSafeInteger(replay.afterSeq) && Array.isArray(replay.attemptIds)
    && replay.attemptIds.every(id => typeof id === 'string') ? replay : null;
}

export function isSameVoiceReplayRecipient(a: VoiceReplayRecipient | null, b: VoiceReplayRecipient): boolean {
  return a !== null && a.providerId === b.providerId && a.endpoint === b.endpoint
    && a.credentialIdentity === b.credentialIdentity && a.transcriptEpoch === b.transcriptEpoch;
}

export function writeVoiceReplayStretch<T extends Record<string, unknown>>(metadata: T, replay: VoiceReplayStretch | null): T {
  const providers = readProviders(metadata);
  const updated = { ...metadata };
  if (replay || Object.keys(providers).length) {
    return { ...updated, voiceProviderConversationsV1: { v: 1, providers, ...(replay ? { replay } : {}) } };
  }
  delete updated.voiceProviderConversationsV1;
  return updated;
}

function readProviders(metadata: unknown): Readonly<Record<string, VoiceProviderConversationState>> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return Object.freeze({});
  const envelope = (metadata as Readonly<Record<string, unknown>>).voiceProviderConversationsV1;
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return Object.freeze({});
  const rawEnvelope = envelope as Readonly<Record<string, unknown>>;
  if (rawEnvelope.v !== 1 || !rawEnvelope.providers || typeof rawEnvelope.providers !== 'object' || Array.isArray(rawEnvelope.providers)) {
    return Object.freeze({});
  }
  const providers: Record<string, VoiceProviderConversationState> = Object.create(null) as Record<string, VoiceProviderConversationState>;
  for (const [providerId, rawState] of Object.entries(rawEnvelope.providers as Readonly<Record<string, unknown>>)) {
    const normalizedProviderId = normalizeProviderId(providerId);
    const state = readState(rawState);
    if (normalizedProviderId && state) providers[normalizedProviderId] = state;
  }
  return Object.freeze(providers);
}

export function readVoiceProviderConversationMetadata(
  metadata: unknown,
  providerId: string,
): VoiceProviderConversationState | null {
  const normalizedProviderId = normalizeProviderId(providerId);
  if (!normalizedProviderId) return null;
  return readProviders(metadata)[normalizedProviderId] ?? null;
}

export function writeVoiceProviderConversationMetadata<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  input: Readonly<{
    providerId: string;
    state: VoiceProviderConversationReference | null;
    updatedAt: number;
  }>,
): TMetadata;
export function writeVoiceProviderConversationMetadata(
  metadata: unknown,
  input: Readonly<{
    providerId: string;
    state: VoiceProviderConversationReference | null;
    updatedAt: number;
  }>,
): Record<string, unknown>;
export function writeVoiceProviderConversationMetadata(
  metadata: unknown,
  input: Readonly<{
    providerId: string;
    state: VoiceProviderConversationReference | null;
    updatedAt: number;
  }>,
): Record<string, unknown> {
  const providerId = normalizeProviderId(input.providerId);
  if (!providerId) throw new TypeError('invalid_voice_provider_id');
  const base = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? { ...(metadata as Readonly<Record<string, unknown>>) }
    : {};
  const providers = { ...readProviders(metadata) };
  if (input.state === null) {
    delete providers[providerId];
  } else {
    const previous = providers[providerId];
    const updatedAt = previous?.conversationId === input.state.conversationId
      ? previous.updatedAt
      : input.updatedAt;
    const state = readState({ ...input.state, updatedAt });
    if (!state) throw new TypeError('invalid_voice_provider_conversation_state');
    providers[providerId] = state;
  }
  const replay = readVoiceReplayStretch(metadata);
  if (!replay && Object.keys(providers).length === 0) {
    delete base.voiceProviderConversationsV1;
    return base;
  }
  base.voiceProviderConversationsV1 = Object.freeze({
    v: 1,
    ...(replay ? { replay } : {}),
    providers: Object.freeze(providers),
  } satisfies EnvelopeV1);
  return base;
}
