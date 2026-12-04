import type { PluginApi } from '@happier-dev/plugin-sdk';
import type {
  VoiceConnectionMediaHost,
  RealtimeVoiceProviderRuntime,
  VoiceClientAuthArtifact,
  VoiceHostedConversationService,
  VoiceRealtimeJsonValue,
  VoiceRuntimePlatform,
} from '@happier-dev/plugin-sdk/voice/client';

import { OpenAiRealtimeSettingsV1Schema } from '../../protocol/voice/settings.js';
import { OPENAI_VOICE_PROVIDER_CONTRIBUTION_ID } from '../../constants.js';
import {
  createOpenAiWebRtcSignaling,
  createOpenAiPcmDriver,
  OPENAI_CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS,
  readOpenAiRealtimeWebSocketEndpoint,
} from './connection.js';
import {
  createOpenAiRealtimeProtocolAdapter,
  createOpenAiPcmSessionUpdate,
  createOpenAiToolSessionUpdate,
  encodeOpenAiRealtimeClientEvent,
  encodeOpenAiToolResult,
  type OpenAiRealtimeClientToolDefinition,
} from './protocol.js';
import { createOpenAiRealtimeCredentialOperations, createOpenAiRealtimeSessionSettings } from './operations.js';
import { openAiProviderFetch } from './providerFetch.js';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function createOpenAiRealtimeProviderRuntime(
): RealtimeVoiceProviderRuntime {
  type PcmAdmission = Readonly<{
    endpoint: string;
    platform: VoiceRuntimePlatform;
    sessionSettings: Readonly<Record<string, unknown>>;
    hostedConversation: VoiceHostedConversationService;
    reservedSeconds?: number;
    identity: { providerSessionId: string | null };
  }>;
  type PcmMedia = ReturnType<VoiceConnectionMediaHost['createPcmConnection']>;
  const preparedAuthByAttemptId = new Map<number, Readonly<{
    attemptId: number;
    preparationId: number;
    auth: VoiceClientAuthArtifact;
    model: string;
    availableForConnection: boolean;
    greetOnOpen: boolean;
    inputCommitRequired: boolean;
    pcm?: PcmAdmission;
  }>>();
  let activePcmAttemptId: number | null = null;
  let nextPreparationId = 0;
  const credentialOperations = createOpenAiRealtimeCredentialOperations();

  const preparedSession = (
    preparation: Readonly<{
      preparationId: number;
      auth: VoiceClientAuthArtifact;
      model: string;
      inputCommitRequired: boolean;
      pcm?: PcmAdmission;
    }>,
  ) => Object.freeze({
    inputCommitRequired: preparation.inputCommitRequired,
    ...(preparation.pcm ? { microphoneMode: 'host_pcm' as const } : {}),
    config: Object.freeze({
      preparationId: preparation.preparationId,
      model: preparation.model,
    }),
    safeMetadata: Object.freeze({
      model: preparation.model,
      authExpiresAtMs: preparation.auth.expiresAtMs,
      ...(preparation.pcm ? { billingMode: 'happier', expiresAtMs: preparation.auth.expiresAtMs } : {}),
      ...(preparation.pcm?.reservedSeconds === undefined ? {} : { reservedSeconds: preparation.pcm.reservedSeconds }),
    }),
  });

  const protocol = createOpenAiRealtimeProtocolAdapter({
    usesPcm: () => activePcmAttemptId !== null,
    async preflight({ providerConfig, signal }) {
      if (!OpenAiRealtimeSettingsV1Schema.safeParse(providerConfig).success) {
        return { kind: 'declined', code: 'voice_provider_settings_invalid' };
      }
      if (signal.aborted) return { kind: 'aborted' };
      return { kind: 'ready' };
    },
    async prepare({ attemptId, reason, request, platform, providerConfig, credentials, hostedConversation, attemptPolicy, signal }) {
      if (signal.aborted) return { kind: 'aborted' };
      const admitted = preparedAuthByAttemptId.get(attemptId);
      if (reason !== 'initial') {
        // The successful mint is the credential boundary for this exact Voice
        // attempt. Reconnect may reuse only that short-lived authority; it must
        // never consult a newly selected long-lived source. An upstream auth-
        // expired fact cannot be repaired faithfully without rematerializing
        // the original source, so that attempt fails closed and a new Start
        // performs normal source selection.
        if (
          !admitted
          || reason === 'auth_refresh'
          || admitted.auth.expiresAtMs <= Date.now() + (admitted.pcm ? 0 : OPENAI_CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS)
        ) {
          if (admitted?.pcm) {
            preparedAuthByAttemptId.set(attemptId, { ...admitted, availableForConnection: false });
          } else {
            preparedAuthByAttemptId.delete(attemptId);
          }
          return { kind: 'declined', code: 'voice_auth_expired' };
        }
        const reconnectPreparation = Object.freeze({
          ...admitted,
          preparationId: ++nextPreparationId,
          availableForConnection: true,
          greetOnOpen: false,
        });
        preparedAuthByAttemptId.set(attemptId, reconnectPreparation);
        return {
          kind: 'prepared',
          session: preparedSession(reconnectPreparation),
        };
      }

      preparedAuthByAttemptId.delete(attemptId);
      const parsed = OpenAiRealtimeSettingsV1Schema.safeParse(providerConfig);
      if (!parsed.success) {
        return { kind: 'declined', code: 'voice_provider_settings_invalid' };
      }
      const settings = parsed.data;
      if (settings.endpointUrl) {
        return { kind: 'declined', code: 'credential_unavailable' };
      }
      const sessionSettings = {
        model: settings.model.id,
        voice: settings.voice,
        instructions: [attemptPolicy?.instructions, settings.instructions].filter(Boolean).join('\n\n'),
        turnDetection: settings.turnDetection,
        inputTranscriptionModel: settings.inputTranscriptionModel,
      };
      let auth: VoiceClientAuthArtifact;
      let pcm: PcmAdmission | undefined;
      if (settings.billingMode === 'happier') {
        if (!hostedConversation) return { kind: 'declined', code: 'hosted_conversation_unavailable' };
        const target = record(record(request)?.requestedTargetSessionAddress);
        const admission = await hostedConversation.start({
          sessionId: typeof target?.sessionId === 'string' ? target.sessionId : null,
        });
        if (!admission.allowed) return { kind: 'declined', code: admission.reason };
        const endpoint = readOpenAiRealtimeWebSocketEndpoint(admission.endpointUrl);
        if (signal.aborted || !endpoint || admission.expiresAtMs <= Date.now()) {
          const outcome = signal.aborted ? { kind: 'aborted' as const }
            : { kind: 'declined' as const, code: endpoint ? 'voice_auth_expired' : 'provider_response_invalid' };
          await hostedConversation.abort();
          return outcome;
        }
        auth = { kind: 'bearer_token', placement: 'authorization_header', value: admission.token, expiresAtMs: admission.expiresAtMs };
        pcm = { endpoint, platform, sessionSettings: createOpenAiRealtimeSessionSettings(sessionSettings),
          hostedConversation, reservedSeconds: admission.reservedSeconds, identity: { providerSessionId: null } };
      } else {
        if (!credentials.mediated) {
          throw Object.assign(new Error('credential_unavailable'), { code: 'credential_unavailable' });
        }
        auth = await credentialOperations.mintClientAuthWithAccountOperations({
          accountOperations: credentials.mediated, audience: JSON.stringify(sessionSettings), signal,
        });
      }
      if (signal.aborted) return { kind: 'aborted' };
      if (auth.expiresAtMs <= Date.now() + (pcm ? 0 : OPENAI_CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS)) {
        return { kind: 'declined', code: 'voice_auth_expired' };
      }
      const preparationId = ++nextPreparationId;
      preparedAuthByAttemptId.set(
        attemptId,
        Object.freeze({
          attemptId,
          preparationId,
          auth,
          model: settings.model.id,
          availableForConnection: true,
          greetOnOpen: attemptPolicy?.welcome.enabled === true && attemptPolicy.welcome.mode === 'immediate',
          inputCommitRequired: settings.turnDetection === 'manual',
          ...(pcm ? { pcm } : {}),
        }),
      );
      return {
        kind: 'prepared',
        session: preparedSession({
          preparationId,
          auth,
          model: settings.model.id,
          inputCommitRequired: settings.turnDetection === 'manual',
          ...(pcm ? { pcm } : {}),
        }),
      };
    },
    refreshAuth: async () => false,
    async releasePrepared({ attemptId }) {
      const prepared = preparedAuthByAttemptId.get(attemptId);
      const pcm = prepared?.pcm;
      if (activePcmAttemptId === attemptId) activePcmAttemptId = null;
      if (pcm?.identity.providerSessionId) {
        await pcm.hostedConversation.complete({ providerConversationId: pcm.identity.providerSessionId });
      } else {
        await pcm?.hostedConversation.abort();
      }
      if (preparedAuthByAttemptId.get(attemptId) === prepared) preparedAuthByAttemptId.delete(attemptId);
    },
  });

  return Object.freeze({
    kind: 'conversation',
    protocol,
    microphoneMode: 'host_webrtc',
    outputLevelMeter: 'unavailable',
    async createConnection({ session, attemptId, media, tools, execution, onSyntheticResponseRequested }) {
      const config = record(session.config);
      const preparationId = typeof config?.preparationId === 'number'
        && Number.isSafeInteger(config.preparationId)
        && config.preparationId > 0
        ? config.preparationId
        : null;
      const activePreparedAuth = preparedAuthByAttemptId.get(attemptId);
      if (
        !preparationId
        || activePreparedAuth?.attemptId !== attemptId
        || activePreparedAuth?.preparationId !== preparationId
        || activePreparedAuth?.availableForConnection !== true
        || execution.kind !== 'direct_media'
      ) {
        throw new Error('voice_webrtc_preparation_invalid');
      }
      if (
        activePreparedAuth.auth.expiresAtMs
        <= Date.now() + (activePreparedAuth.pcm ? 0 : OPENAI_CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS)
      ) {
        throw Object.assign(new Error('voice_auth_expired'), {
          code: 'voice_auth_expired',
        });
      }
      preparedAuthByAttemptId.set(attemptId, Object.freeze({
        ...activePreparedAuth,
        availableForConnection: false,
      }));
      const pcm = activePreparedAuth.pcm;
      if (pcm) {
        let output: PcmMedia | null = null;
        const driver = createOpenAiPcmDriver({
          endpoint: pcm.endpoint,
          platform: pcm.platform,
          token: activePreparedAuth.auth.value,
          expiresAtMs: activePreparedAuth.auth.expiresAtMs,
          model: activePreparedAuth.model,
          conversationId: null,
          sessionUpdate: createOpenAiPcmSessionUpdate(pcm.sessionSettings, toOpenAiToolDefinitions(tools)),
          greetOnOpen: activePreparedAuth.greetOnOpen,
          ...(onSyntheticResponseRequested ? { onSyntheticResponseRequested } : {}),
          onAudioDelta: value => output?.enqueueOutput(value) ?? false,
          captureOutputPlayback: () => output?.captureOutputPlayback?.() ?? null,
        });
        output = media.createPcmConnection({
          driver: {
            ...driver,
            open: handlers => driver.open({
              ...handlers,
              onTransport(event) {
                if (event.type === 'session_identity') pcm.identity.providerSessionId = event.sessionId;
                handlers.onTransport(event);
              },
            }),
          },
          input: { sampleRate: 24_000, chunkMs: 100 },
          output: { sampleRate: 24_000 },
          onInputChunk: driver.sendAudioChunk,
        });
        activePcmAttemptId = attemptId;
        return output.connection;
      }
      const sessionUpdate = createOpenAiToolSessionUpdate(toOpenAiToolDefinitions(tools));
      return media.createWebRtcConnection({
        signaling: createOpenAiWebRtcSignaling({
          ephemeralToken: activePreparedAuth.auth.value,
          expiresAtMs: activePreparedAuth.auth.expiresAtMs,
          fetch: openAiProviderFetch,
        }),
        control: {
          label: 'oai-events',
          async onOpen({ sendJson }) {
            await sendJson(sessionUpdate);
            if (activePreparedAuth.greetOnOpen) {
              onSyntheticResponseRequested?.();
              await sendJson(encodeOpenAiRealtimeClientEvent({ type: 'response.create' }));
            }
          },
        },
      });
    },
    encodeToolResults: (results) => Object.freeze(results.map(encodeOpenAiToolResult)),
    encodeToolContinuation: () => encodeOpenAiRealtimeClientEvent({ type: 'response.create' }),
    // Cancel first, then reconcile the provider's buffered output or history.
    encodePostCancelControls: (playback) => {
      if (activePcmAttemptId !== null) {
        const truncate = protocol.encodeTurnControl('truncate_playback', playback);
        return truncate ? [truncate] : [];
      }
      return Object.freeze([encodeOpenAiRealtimeClientEvent({ type: 'output_audio_buffer.clear' })]);
    },
    // With provider-side automatic interruption disabled, a VAD stop can race
    // the still-active response. After Happier confirms and cancels the old
    // response, explicitly create the response for the committed user turn.
    encodePostBargeInControls: () => Object.freeze([
      encodeOpenAiRealtimeClientEvent({ type: 'response.create' }),
    ]),
    encodeContextUpdate: (text) => Object.freeze([encodeOpenAiRealtimeClientEvent({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'system',
        content: [{ type: 'input_text', text: `[Context update]\n${text}` }],
      },
    })]),
    encodeTextTurn: (text) => Object.freeze([
      encodeOpenAiRealtimeClientEvent({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text }],
        },
      }),
      encodeOpenAiRealtimeClientEvent({ type: 'response.create' }),
    ]),
  });
}

function toOpenAiToolDefinitions(
  tools: Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0]['tools'],
): readonly OpenAiRealtimeClientToolDefinition[] {
  return tools;
}

/** Public executable Voice runtime entry named by the provider declaration. */
export function activate(api: Pick<PluginApi, 'voiceProviders'>): void {
  api.voiceProviders.register(
    OPENAI_VOICE_PROVIDER_CONTRIBUTION_ID,
    createOpenAiRealtimeProviderRuntime(),
  );
}
