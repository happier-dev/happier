import type { PluginApi } from '@happier-dev/plugin-sdk';
import type {
  PrepareVoiceConversationReplay,
  RealtimeVoiceProviderRuntime,
  VoiceClientAuthArtifact,
  VoiceConnectionMediaHost,
  VoiceProviderConversationService } from '@happier-dev/plugin-sdk/voice/client';
import type {
  VoiceRealtimeJsonValue,
} from '@happier-dev/plugin-sdk/voice/client';
import { createOpenAiHostTextPlayback } from '@happier-dev/plugin-sdk/voice/client';

import { XAI_VOICE_PROVIDER_CONTRIBUTION_ID } from '../../constants.js';
import { XaiRealtimeSettingsV1Schema } from '../../protocol/voice/settings.js';
import { createXaiWebSocketDriver, XAI_REALTIME_ENDPOINT } from './connection.js';
import type { XaiWebSocketDriverInput } from './connection.js';
import {
  createXaiRealtimeProtocolAdapter,
  createXaiSessionUpdate,
  encodeXaiToolResult,
  type XaiRealtimeClientToolDefinition,
} from './protocol.js';
import { createXaiRealtimeCredentialOperations } from './operations.js';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function toXaiToolDefinitions(
  tools: Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0]['tools'],
): readonly XaiRealtimeClientToolDefinition[] {
  return tools;
}

type VoicePcmConnection = ReturnType<VoiceConnectionMediaHost['createPcmConnection']>;

const CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS = 1_000;

function isClientAuthExpired(auth: VoiceClientAuthArtifact): boolean {
  return auth.expiresAtMs <= Date.now() + CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS;
}

type CreateXaiConnectionDriver = (input: XaiWebSocketDriverInput) => ReturnType<typeof createXaiWebSocketDriver>;

export function createXaiRealtimeProviderRuntime(options: Readonly<{
  createConnectionDriver?: CreateXaiConnectionDriver;
}> = {}): RealtimeVoiceProviderRuntime {
  const createConnectionDriver = options.createConnectionDriver ?? createXaiWebSocketDriver;
  const credentialOperations = createXaiRealtimeCredentialOperations();
  const conversationByPreparationId = new Map<number, Readonly<{
    attemptId: number;
    service: VoiceProviderConversationService | null;
    takeEarlierTurns?: ReturnType<PrepareVoiceConversationReplay>;
  }>>();
  const customInstructionsByAttemptId = new Map<number, string | null>();
  let nextPreparationId = 0;
  let activeMedia: Readonly<{
    attemptId: number;
    media: VoicePcmConnection;
    hostText: ReturnType<typeof createOpenAiHostTextPlayback>;
  }> | null = null;

  const interruptOutput = () => {
    activeMedia?.hostText.cancel();
    activeMedia?.media.clearOutput();
  };

  const protocol = createXaiRealtimeProtocolAdapter({
    async preflight({ providerConfig, signal }) {
      if (!XaiRealtimeSettingsV1Schema.safeParse(providerConfig).success) {
        return { kind: 'declined', code: 'voice_provider_settings_invalid' };
      }
      if (signal.aborted) return { kind: 'aborted' };
      return { kind: 'ready' };
    },
    async prepare({
      attemptId,
      reason,
      platform,
      providerConfig,
      credentials,
      providerConversation,
      attemptPolicy,
      prepareConversationReplay,
      signal,
    }) {
      const parsed = XaiRealtimeSettingsV1Schema.safeParse(providerConfig);
      if (!parsed.success) {
        return { kind: 'declined', code: 'voice_provider_settings_invalid' };
      }
      const settings = parsed.data;
      if (settings.resumptionEnabled && providerConversation === null) {
        return {
          kind: 'declined',
          code: 'xai_resumption_persistence_unavailable',
        };
      }
      const accountOperations = credentials.mediated;
      if (!accountOperations) {
        return {
          kind: 'declined',
          code: 'plugin_voice_credential_access_unavailable',
        };
      }
      const resumableConversation = settings.resumptionEnabled ? providerConversation : null;
      const conversationRead = resumableConversation
        ? resumableConversation.read().then(
          (value) => ({ ok: true as const, value }),
          (error) => ({ ok: false as const, error }),
        )
        : null;
      const authMint = credentialOperations.mintClientAuthWithAccountOperations({
        accountOperations,
        audience: JSON.stringify({ platform: platform === 'web' ? 'web' : 'native' }),
        signal,
      }).then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );
      const [conversationResult, authResult] = await Promise.all([conversationRead, authMint]);
      if (signal.aborted) return { kind: 'aborted' };
      if (conversationResult && !conversationResult.ok) throw conversationResult.error;
      if (!authResult.ok) throw authResult.error;
      const conversationId = conversationResult ? conversationResult.value : null;
      const auth = authResult.value;
      if (isClientAuthExpired(auth)) {
        return { kind: 'declined', code: 'voice_auth_expired' };
      }
      const replay = prepareConversationReplay?.({ endpoint: XAI_REALTIME_ENDPOINT });
      const takeEarlierTurns = reason === 'initial' ? replay : undefined;
      // Only prompt policy is attempt-scoped. Voice/model and other native
      // configuration keep their existing prepare-time transition semantics.
      const customInstructions = attemptPolicy && reason !== 'initial' && customInstructionsByAttemptId.has(attemptId)
        ? customInstructionsByAttemptId.get(attemptId) ?? null
        : settings.instructions;
      if (attemptPolicy) customInstructionsByAttemptId.set(attemptId, customInstructions);
      const preparationId = ++nextPreparationId;
      if (resumableConversation || takeEarlierTurns) {
        conversationByPreparationId.set(preparationId, {
          attemptId,
          service: resumableConversation,
          takeEarlierTurns,
        });
      }
      return {
        kind: 'prepared',
        session: {
          config: {
            auth,
            model: settings.model.id,
            conversationId,
            preparationId,
            settings,
            instructions: [attemptPolicy?.instructions, customInstructions].filter(Boolean).join('\n\n'),
            greetOnOpen: reason === 'initial' && attemptPolicy?.welcome.enabled === true && attemptPolicy.welcome.mode === 'immediate',
          },
          safeMetadata: {
            model: settings.model.id,
            resumptionEnabled: resumableConversation !== null,
            authExpiresAtMs: auth.expiresAtMs,
          },
        },
      };
    },
    refreshAuth: async () => true,
    releasePrepared({ attemptId }) {
      customInstructionsByAttemptId.delete(attemptId);
      if (activeMedia?.attemptId === attemptId) activeMedia = null;
      for (const [preparationId, prepared] of conversationByPreparationId) {
        if (prepared.attemptId === attemptId) {
          conversationByPreparationId.delete(preparationId);
        }
      }
    },
  });
  const settingsOperations: NonNullable<RealtimeVoiceProviderRuntime['settingsOperations']> = Object.freeze({
    async listCatalog({ catalog, credentials, signal }) {
      const accountOperations = credentials.mediated;
      if (!accountOperations) {
        throw Object.assign(
          new Error('plugin_voice_credential_access_unavailable'),
          { code: 'plugin_voice_credential_access_unavailable' },
        );
      }
      return await credentialOperations.fetchCatalogWithAccountOperations({
        accountOperations,
        catalog,
        signal,
      });
    },
  });

  return Object.freeze({
    kind: 'conversation',
    protocol,
    settingsOperations,
    microphoneMode: 'host_pcm',
    outputLevelMeter: 'measured',
    async createConnection({ session, attemptId, media, tools, signal, onSyntheticResponseRequested }) {
      const config = record(session.config);
      const settings = XaiRealtimeSettingsV1Schema.safeParse(config?.settings);
      const auth = config?.auth as VoiceClientAuthArtifact | undefined;
      const model = typeof config?.model === 'string' ? config.model : '';
      const conversationId = typeof config?.conversationId === 'string'
        ? config.conversationId
        : null;
      const preparationId = typeof config?.preparationId === 'number'
        && Number.isSafeInteger(config.preparationId)
        && config.preparationId > 0
        ? config.preparationId
        : null;
      if (!settings.success || !auth || !model || !preparationId) {
        throw new Error('voice_websocket_preparation_invalid');
      }
      const preparedConversation =
        conversationByPreparationId.get(preparationId) ?? null;
      if (
        preparedConversation
        && preparedConversation.attemptId !== attemptId
      ) {
        throw new Error('voice_websocket_preparation_attempt_mismatch');
      }
      if (isClientAuthExpired(auth)) {
        throw Object.assign(new Error('voice_auth_expired'), { code: 'voice_auth_expired' });
      }
      const providerConversation = preparedConversation?.service ?? null;
      conversationByPreparationId.delete(preparationId);
      protocol.resetOutput();
      let attemptMedia: VoicePcmConnection | null = null;
      const driver = createConnectionDriver({
        auth,
        model,
        conversationId,
        ...(!conversationId && preparedConversation?.takeEarlierTurns
          ? { takeEarlierTurns: preparedConversation.takeEarlierTurns }
          : {}),
        greetOnOpen: config?.greetOnOpen === true,
        ...(onSyntheticResponseRequested ? { onSyntheticResponseRequested } : {}),
        sessionUpdate: createXaiSessionUpdate({
          ...settings.data,
          instructions: typeof config?.instructions === 'string' ? config.instructions : settings.data.instructions,
        }, toXaiToolDefinitions(tools)),
        onConversationId: async (value) => {
          await providerConversation?.write(value);
        },
        // The measured output meter is owned by the host audio scheduler, which
        // is the only party that knows when the buffered tail actually stops
        // being audible. `response.output_audio.done` only says the server
        // finished sending, so it must not move the meter.
        onAudioDelta: (value) => attemptMedia?.enqueueOutput(value) ?? false,
        captureOutputPlayback: () => attemptMedia?.captureOutputPlayback?.() ?? null,
      });
      const hostText = createOpenAiHostTextPlayback({ send: driver.sendControl,
        ...(onSyntheticResponseRequested ? { onSyntheticResponseRequested } : {}),
        capture: () => attemptMedia?.captureOutputPlayback?.() ?? null });
      signal.addEventListener('abort', hostText.cancel, { once: true });
      const observedDriver = { ...driver,
        open: (handlers: Parameters<typeof driver.open>[0]) => driver.open({ ...handlers,
          onControl: event => {
            const value = record(event);
            if (value?.type === 'input_audio_buffer.speech_started') interruptOutput();
            hostText.observe(event);
            handlers.onControl(event);
          },
          onRemoteClose: (...args) => { hostText.cancel(); handlers.onRemoteClose(...args); },
        }),
        close: async (reason: Parameters<typeof driver.close>[0]) => {
          hostText.cancel(); signal.removeEventListener('abort', hostText.cancel); await driver.close(reason);
        },
      };
      attemptMedia = media.createPcmConnection({
        driver: observedDriver,
        input: { sampleRate: 24_000, chunkMs: 100 },
        output: { sampleRate: 24_000 },
        onInputChunk: driver.sendAudioChunk,
      });
      activeMedia = Object.freeze({ attemptId, media: attemptMedia, hostText });
      return attemptMedia.connection;
    },
    encodeToolResults: (results) => Object.freeze(results.map(encodeXaiToolResult)),
    encodeToolContinuation: () => ({ type: 'response.create' }),
    encodePostCancelControls: (playback) => {
      const truncate = protocol.encodeTurnControl('truncate_playback', playback);
      return truncate ? [truncate] : [];
    },
    async beforeToolContinuation(_responseId, signal) {
      await activeMedia?.media.waitForOutputDrain(signal);
    },
    beforeInterrupt: interruptOutput,
    playHostText: input => activeMedia?.hostText.play(input)
      ?? Promise.resolve({ status: 'unavailable', code: 'host_text_playback_unavailable' }),
    encodeContextUpdate: (text) => Object.freeze<readonly VoiceRealtimeJsonValue[]>([{
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: `[Context update]\n${text}` }],
      },
    }]),
    encodeTextTurn: (text) => Object.freeze<readonly VoiceRealtimeJsonValue[]>([
      {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text }],
        },
      },
      { type: 'response.create' },
    ]),
    async forgetProviderConversation(): Promise<void> {
      // The host owns fixed-carrier fencing and durable local deletion.
    },
    dispose() {
      activeMedia = null;
      conversationByPreparationId.clear();
      customInstructionsByAttemptId.clear();
    },
  });
}

/** Public executable Voice module entry named by the provider declaration. */
export function activate(api: Pick<PluginApi, 'voiceProviders'>): void {
  api.voiceProviders.register(
    XAI_VOICE_PROVIDER_CONTRIBUTION_ID,
    createXaiRealtimeProviderRuntime(),
  );
}
