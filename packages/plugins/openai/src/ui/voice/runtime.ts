import type { PluginApi } from '@happier-dev/plugin-sdk';
import type {
  PrepareVoiceConversationReplay,
  VoiceConnectionMediaHost,
  RealtimeVoiceProviderRuntime,
  VoiceClientAuthArtifact,
  VoiceHostTextPlayback,
  VoiceHostedConversationService,
  VoiceRealtimeJsonValue,
  VoiceRuntimePlatform,
} from '@happier-dev/plugin-sdk/voice/client';
import type { VoiceMediaImagePart, VoiceRealtimeToolDelivery } from '@happier-dev/plugin-sdk/voice/client';
import {
  COMPUTER_NORMALIZED_COORDINATE_SPACE_V1,
  NORMALIZED_IMAGE_SIZE_V1,
  createOpenAiHostTextPlayback,
  encodeOpenAiRealtimeTextTurn,
  hostedVoiceReplayQuestionItemId,
  resizeImageMark,
} from '@happier-dev/plugin-sdk/voice/client';
import { HAPPIER_HOSTED_VOICE_IDENTITY, OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1, type VoiceAccountOperationService } from '@happier-dev/plugin-sdk/voice';

import { OpenAiRealtimeSettingsV1Schema } from '../../protocol/voice/settings.js';
import { OPENAI_VOICE_PROVIDER_CONTRIBUTION_ID } from '../../constants.js';
import {
  createOpenAiWebRtcSignaling,
  createOpenAiPcmDriver,
  OPENAI_CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS,
  OPENAI_REALTIME_CALLS_URL,
  readOpenAiRealtimeWebSocketEndpoint,
} from './connection.js';
import {
  createOpenAiRealtimeProtocolAdapter,
  createOpenAiHeldInputControls,
  createOpenAiPcmSessionUpdate,
  createOpenAiToolSessionUpdate,
  encodeOpenAiRealtimeClientEvent,
  encodeHostedVoiceVisualControl,
  encodeOpenAiInputImage,
  encodeOpenAiToolResult,
  type OpenAiRealtimeClientToolDefinition,
} from './protocol.js';
import { createOpenAiRealtimeCredentialOperations, createOpenAiRealtimeSessionSettings } from './operations.js';
import { openAiProviderFetch } from './providerFetch.js';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

// Models whose OpenAI Realtime model documentation declares image inputs.
const OPENAI_REALTIME_IMAGE_MODELS = new Set([
  'gpt-realtime', 'gpt-realtime-2025-08-28', 'gpt-realtime-2', 'gpt-realtime-2.1',
  'gpt-realtime-mini', 'gpt-realtime-mini-2025-12-15', 'gpt-realtime-2.1-mini',
]);

function createOpenAiRealtimeProviderRuntime(mode: 'hosted' | 'external'): RealtimeVoiceProviderRuntime {
  type PcmAdmission = Readonly<{
    endpoint: string;
    platform: VoiceRuntimePlatform;
    sessionSettings: ReturnType<typeof createOpenAiRealtimeSessionSettings>;
  }>;
  type HostedAdmission = Extract<Awaited<ReturnType<VoiceHostedConversationService['start']>>, { allowed: true }>;
  type OfficialAdmission = Readonly<{ kind: 'official'; auth: VoiceClientAuthArtifact; audience: string }>;
  type Admission = Readonly<
    | OfficialAdmission
    | { kind: 'custom'; bearer: string; pcm: PcmAdmission; imageDestination: string | null }
    | { kind: 'hosted'; auth: VoiceClientAuthArtifact; pcm: PcmAdmission; hostedConversation: VoiceHostedConversationService;
      identity: { providerSessionId: string | null } } & Pick<HostedAdmission, 'reservedSeconds' | 'deadlineCause'>
  >;
  type PcmMedia = ReturnType<VoiceConnectionMediaHost['createPcmConnection']>;
  const preparedAuthByAttemptId = new Map<number, Readonly<{
    attemptId: number;
    preparationId: number;
    admission: Admission;
    model: string;
    availableForConnection: boolean;
    greetOnOpen: boolean;
    replayEarlierTurns: boolean;
    takeEarlierTurns?: ReturnType<PrepareVoiceConversationReplay>;
    inputCommitRequired: boolean;
    heldInput: ReturnType<typeof createOpenAiHeldInputControls>;
    /** Automatic: a typed turn and the tool calls it needs answer in text; speech answers aloud. */
    typedTurnsAnswerInText: boolean;
    // Each provider socket starts with an empty conversation. These are the
    // completed turns of this attempt, carried into its reconnected sockets.
    completedTurns: CompletedTurn[] | null;
  }>>();
  let activePcmAttemptId: number | null = null;
  let typedTurnsAnswerInText = false;
  let answeringTypedTurn = false;
  const createReply = (answerInText = answeringTypedTurn) => encodeOpenAiRealtimeClientEvent({ type: 'response.create',
    ...(answerInText ? { response: { output_modalities: ['text'] } } : {}) });
  type ImageRoute = Readonly<{ carrier: 'hosted' | 'user_item'; destination: string }>;
  let activeImageRoute: Readonly<{
    attemptId: number;
    read(): ImageRoute | null;
    interruptPendingAdmission?(): void;
  }> | null = null;
  let hostedHostText: ReturnType<typeof createOpenAiHostTextPlayback> | null = null;
  let nextPreparationId = 0;
  let nextHostedImageEventId = 0;
  const credentialOperations = createOpenAiRealtimeCredentialOperations();
  const mintOfficialAdmission = async (
    accountOperations: VoiceAccountOperationService | null,
    audience: string,
    signal: AbortSignal,
  ): Promise<OfficialAdmission> => {
    if (!accountOperations) {
      throw Object.assign(new Error('credential_unavailable'), { code: 'credential_unavailable' });
    }
    const auth = await credentialOperations.mintClientAuthWithAccountOperations({ accountOperations, audience, signal });
    return { kind: 'official', auth, audience };
  };
  const hasExpired = (admission: Admission) => admission.kind !== 'custom'
    && admission.auth.expiresAtMs <= Date.now() + (admission.kind === 'official' ? OPENAI_CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS : 0);
  // A Hosted lease ends at its signed deadline; its cause names why (for example the final credit).
  const expiredCode = (admission: Admission) => admission.kind === 'hosted'
    ? admission.deadlineCause ?? 'voice_lease_expired' : 'voice_auth_expired';

  const preparedSession = (
    preparation: Readonly<{
      preparationId: number;
      admission: Admission;
      model: string;
      inputCommitRequired: boolean;
      heldInput: ReturnType<typeof createOpenAiHeldInputControls>;
    }>,
  ) => Object.freeze({
    inputCommitRequired: preparation.inputCommitRequired,
    ...(preparation.heldInput ? { heldInput: preparation.heldInput } : {}),
    ...(preparation.admission.kind !== 'official' ? { microphoneMode: 'host_pcm' as const } : {}),
    config: Object.freeze({
      preparationId: preparation.preparationId,
      model: preparation.model,
    }),
    safeMetadata: Object.freeze({
      model: preparation.model,
      reuseProviderConfigOnReconnect: true,
      ...(preparation.admission.kind === 'custom' ? {} : { authExpiresAtMs: preparation.admission.auth.expiresAtMs }),
      ...(preparation.admission.kind !== 'hosted' ? {} : {
        billingMode: 'happier', expiresAtMs: preparation.admission.auth.expiresAtMs,
        ...(preparation.admission.reservedSeconds === undefined ? {} : { reservedSeconds: preparation.admission.reservedSeconds }),
        ...(preparation.admission.deadlineCause === undefined ? {} : { deadlineCause: preparation.admission.deadlineCause }),
      }),
    }),
  });

  function parseSettings(config: unknown) {
    const parsed = OpenAiRealtimeSettingsV1Schema.safeParse(config);
    if (!parsed.success || parsed.data.billingMode === 'happier' && mode === 'external') return null;
    return parsed.data;
  }

  const protocol = createOpenAiRealtimeProtocolAdapter({
    mode,
    onInputCommitted: () => { answeringTypedTurn = false; },
    usesPcm: () => activePcmAttemptId !== null,
    observeHostTextPlayback: (event) => hostedHostText?.observe(event)?.status === 'unavailable',
    async preflight({ providerConfig, signal }) {
      if (!parseSettings(providerConfig)) {
        return { kind: 'declined', code: 'voice_provider_settings_invalid' };
      }
      if (signal.aborted) return { kind: 'aborted' };
      return { kind: 'ready' };
    },
    async prepare({ attemptId, reason, request, platform, providerConfig, credentials, providerConnections, hostedConversation, attemptPolicy, prepareConversationReplay, signal }) {
      if (signal.aborted) return { kind: 'aborted' };
      const admitted = preparedAuthByAttemptId.get(attemptId);
      if (reason !== 'initial') {
        if (admitted?.completedTurns === null) return { kind: 'declined', code: 'voice_auth_expired' };
        // Reconnect reuses this attempt's admitted authority, including its endpoint.
        // A new Start is the boundary for changes to a selected connection or credential.
        if (
          !admitted
          || reason === 'auth_refresh'
          || (admitted.admission.kind !== 'official' && hasExpired(admitted.admission))
        ) {
          if (admitted?.admission.kind === 'hosted') {
            preparedAuthByAttemptId.set(attemptId, { ...admitted, availableForConnection: false });
          } else {
            preparedAuthByAttemptId.delete(attemptId);
          }
          return { kind: 'declined', code: admitted && hasExpired(admitted.admission) ? expiredCode(admitted.admission) : 'voice_auth_expired' };
        }
        let admission = admitted.admission;
        if (admission.kind === 'official' && hasExpired(admission)) {
          try {
            admission = await mintOfficialAdmission(credentials.mediated, admission.audience, signal);
          } catch (error) {
            if (signal.aborted) return { kind: 'aborted' };
            const code = record(error)?.code;
            if (code === 'voice_account_operation_cancelled' || code === 'credential_unavailable'
              || code === 'voice_account_operation_unauthorized') return { kind: 'declined', code };
            throw error;
          }
          if (signal.aborted) return { kind: 'aborted' };
          if (hasExpired(admission)) return { kind: 'declined', code: expiredCode(admission) };
        }
        const reconnectPreparation = Object.freeze({
          ...admitted,
          admission,
          preparationId: ++nextPreparationId,
          availableForConnection: true,
          greetOnOpen: false,
          replayEarlierTurns: reason === 'reconnect',
        });
        preparedAuthByAttemptId.set(attemptId, reconnectPreparation);
        return {
          kind: 'prepared',
          session: preparedSession(reconnectPreparation),
        };
      }

      preparedAuthByAttemptId.delete(attemptId);
      const settings = parseSettings(providerConfig);
      if (!settings) {
        return { kind: 'declined', code: 'voice_provider_settings_invalid' };
      }
      if (settings.endpointUrl) {
        return { kind: 'declined', code: 'credential_unavailable' };
      }
      const sessionSettings = {
        model: settings.model.id,
        voice: settings.voice,
        instructions: [attemptPolicy?.instructions, settings.instructions].filter(Boolean).join('\n\n'),
        turnDetection: settings.turnDetection,
        inputTranscriptionModel: settings.inputTranscriptionModel,
        ...(attemptPolicy?.spokenReplies === 'off' ? { textRepliesOnly: true } : {}),
      };
      let preparedAdmission: Admission;
      if (mode === 'hosted') {
        if (!hostedConversation) return { kind: 'declined', code: 'hosted_conversation_unavailable' };
        const target = record(record(request)?.requestedTargetSessionAddress);
        const admission = await hostedConversation.start({
          sessionId: typeof target?.sessionId === 'string' ? target.sessionId : null,
        });
        if (!admission.allowed) return { kind: 'declined', code: admission.reason };
        const endpoint = readOpenAiRealtimeWebSocketEndpoint(admission.endpointUrl);
        if (signal.aborted || !endpoint || admission.expiresAtMs <= Date.now()) {
          const outcome = signal.aborted ? { kind: 'aborted' as const }
            : { kind: 'declined' as const, code: endpoint ? admission.deadlineCause ?? 'voice_lease_expired' : 'provider_response_invalid' };
          try {
            await hostedConversation.abort();
          } catch {
            // The Hosted service reports release failure separately from the Start result.
          }
          return outcome;
        }
        preparedAdmission = { kind: 'hosted',
          auth: { kind: 'bearer_token', placement: 'authorization_header', value: admission.token, expiresAtMs: admission.expiresAtMs },
          pcm: { endpoint, platform, sessionSettings: createOpenAiRealtimeSessionSettings(sessionSettings) },
          hostedConversation, reservedSeconds: admission.reservedSeconds, deadlineCause: admission.deadlineCause,
          identity: { providerSessionId: null } };
      } else if (settings.billingMode === 'custom') {
        if (!settings.providerConnectionId || !providerConnections) return { kind: 'declined', code: 'provider_connection_not_found' };
        const connection = await providerConnections.resolveBearer({ connectionId: settings.providerConnectionId,
          protocol: OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1, modelId: settings.model.id });
        if (connection.kind === 'declined') return connection;
        const endpoint = new URL(connection.baseUrl);
        endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
        preparedAdmission = { kind: 'custom', bearer: connection.bearer,
          imageDestination: connection.model?.imageInput === 'supported'
            ? `${connection.model.name} · ${connection.model.connectionName}` : null,
          pcm: { endpoint: endpoint.href, platform, sessionSettings: createOpenAiRealtimeSessionSettings(sessionSettings) } };
      } else {
        preparedAdmission = await mintOfficialAdmission(credentials.mediated, JSON.stringify(sessionSettings), signal);
      }
      if (signal.aborted) return { kind: 'aborted' };
      if (hasExpired(preparedAdmission)) {
        return { kind: 'declined', code: expiredCode(preparedAdmission) };
      }
      const preparationId = ++nextPreparationId;
      const heldInput = createOpenAiHeldInputControls(createOpenAiRealtimeSessionSettings(sessionSettings));
      preparedAuthByAttemptId.set(
        attemptId,
        Object.freeze({
          attemptId,
          preparationId,
          admission: preparedAdmission,
          model: settings.model.id,
          availableForConnection: true,
          // The Hosted bridge only answers after an input-bearing turn.
          greetOnOpen: preparedAdmission.kind !== 'hosted'
            && attemptPolicy?.welcome.enabled === true && attemptPolicy.welcome.mode === 'immediate',
          inputCommitRequired: settings.turnDetection === 'manual',
          heldInput,
          typedTurnsAnswerInText: attemptPolicy?.spokenReplies === 'automatic',
          replayEarlierTurns: false,
          ...(prepareConversationReplay ? { takeEarlierTurns: prepareConversationReplay(
            preparedAdmission.kind === 'official' ? { endpoint: OPENAI_REALTIME_CALLS_URL }
              : preparedAdmission.kind === 'hosted' ? {
                endpoint: readReplayConnectionEndpoint(preparedAdmission.pcm.endpoint), account: 'home_hosted',
              } : {
                endpoint: (() => {
                  const endpoint = readReplayConnectionEndpoint(preparedAdmission.pcm.endpoint);
                  return endpoint && settings.providerConnectionId
                    ? JSON.stringify([settings.providerConnectionId, endpoint]) : '';
                })(),
                account: 'provider_connection',
              },
          ) } : {}),
          completedTurns: [],
        }),
      );
      return {
        kind: 'prepared',
        session: preparedSession({
          preparationId,
          admission: preparedAdmission,
          model: settings.model.id,
          inputCommitRequired: settings.turnDetection === 'manual',
          heldInput,
        }),
      };
    },
    refreshAuth: async () => false,
    async releasePrepared({ attemptId }) {
      const prepared = preparedAuthByAttemptId.get(attemptId);
      // Retire dialogue before remote cleanup. A cleanup retry still owns the lease.
      const retired = prepared && { ...prepared, availableForConnection: false, completedTurns: null };
      if (retired) preparedAuthByAttemptId.set(attemptId, retired);
      const admission = prepared?.admission;
      if (activePcmAttemptId === attemptId) {
        activePcmAttemptId = null;
        hostedHostText?.cancel();
        hostedHostText = null;
      }
      if (activeImageRoute?.attemptId === attemptId) activeImageRoute = null;
      if (admission?.kind === 'hosted') {
        if (admission.identity.providerSessionId) {
          await admission.hostedConversation.complete({ providerConversationId: admission.identity.providerSessionId });
        } else {
          await admission.hostedConversation.abort();
        }
      }
      if (preparedAuthByAttemptId.get(attemptId) === retired) preparedAuthByAttemptId.delete(attemptId);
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
      const { admission } = activePreparedAuth;
      if (hasExpired(admission)) {
        const code = expiredCode(admission);
        throw Object.assign(new Error(code), { code });
      }
      preparedAuthByAttemptId.set(attemptId, Object.freeze({
        ...activePreparedAuth,
        availableForConnection: false,
      }));
      typedTurnsAnswerInText = activePreparedAuth.typedTurnsAnswerInText;
      answeringTypedTurn = false;
      const { completedTurns } = activePreparedAuth;
      if (!completedTurns) throw new Error('voice_webrtc_preparation_invalid');
      const earlierTurns = () => {
        if (activePreparedAuth.replayEarlierTurns) return completedTurns.slice();
        const turns = activePreparedAuth.takeEarlierTurns?.() ?? [];
        completedTurns.unshift(...turns);
        return turns;
      };
      const rememberControl = (frame: Record<string, unknown> | null) => {
        if (frame?.type === 'conversation.item.truncated' && typeof frame.item_id === 'string') {
          const index = completedTurns.findIndex(turn => turn.audioItemId === frame.item_id);
          const turn = completedTurns[index];
          if (turn) {
            const heardText = admission.kind === 'hosted' && typeof frame.transcript === 'string' ? frame.transcript : '';
            if (heardText) completedTurns[index] = { ...turn, text: heardText };
            else completedTurns.splice(index, 1);
          }
        }
        if (admission.kind === 'official' && frame?.type === 'response.done') {
          appendCompletedOpenAiResponse(completedTurns, record(frame.response));
        }
        const turn = readCompletedTurn(frame, admission.kind !== 'official');
        if (turn) completedTurns.push(turn);
      };
      const rememberSentControl = (event: VoiceRealtimeJsonValue) => {
        const frame = record(event);
        if (frame?.type === 'response.create') {
          // A replacement connection uses the original reply's chosen modality, including after a tool call.
          const modalities = record(frame.response)?.output_modalities;
          answeringTypedTurn = Array.isArray(modalities) && modalities.length === 1 && modalities[0] === 'text';
        }
        // Only a typed turn the transport accepted becomes earlier dialogue.
        const typed = readTypedUserTurn(event);
        if (typed) completedTurns.push({ role: 'user', text: typed });
      };
      if (admission.kind !== 'official') {
        const { pcm } = admission;
        let output: PcmMedia | null = null;
        let hostedImageInput = false;
        type ImageAdmission = 'accepted' | 'closed' | 'interrupted' | Readonly<{ code: string }>;
        // The media connection serializes control writes. An image write stays
        // open until the bridge admits that item or the socket closes.
        let pendingImage: Readonly<{ eventId: string; settle(admission: ImageAdmission): void }> | null = null;
        const driver = createOpenAiPcmDriver({
          endpoint: pcm.endpoint,
          platform: pcm.platform,
          token: admission.kind === 'custom' ? admission.bearer : admission.auth.value,
          model: activePreparedAuth.model,
          conversationId: null,
          sessionUpdate: createOpenAiPcmSessionUpdate(pcm.sessionSettings, toOpenAiToolDefinitions(tools)),
          greetOnOpen: activePreparedAuth.greetOnOpen,
          ...(onSyntheticResponseRequested ? { onSyntheticResponseRequested } : {}),
          onAudioDelta: value => output?.enqueueOutput(value) ?? false,
          captureOutputPlayback: () => output?.captureOutputPlayback?.() ?? null,
        });
        // Only a Hosted bridge that says so speaks exact words. A reply in text has nothing to play.
        const hostText = createOpenAiHostTextPlayback({ send: driver.sendControl, bindResponseToOutputItem: true,
          ...(onSyntheticResponseRequested ? { onSyntheticResponseRequested } : {}),
          capture: () => output?.captureOutputPlayback?.() ?? null });
        hostedHostText?.cancel();
        hostedHostText = null;
        output = media.createPcmConnection({
          driver: {
            ...driver,
            async open(handlers) {
              // The Hosted bridge announces the new session's picture support after the socket opens.
              let settleAnnouncement: ((open: boolean) => void) | undefined;
              const reconnectingHosted = admission.kind === 'hosted' && activePreparedAuth.replayEarlierTurns;
              const announcement = reconnectingHosted
                ? new Promise<boolean>(resolve => { settleAnnouncement = resolve; }) : null;
              const ended = () => settleAnnouncement?.(false);
              if (announcement) handlers.signal.addEventListener('abort', ended, { once: true });
              const opening = driver.open({
                ...handlers,
                onControl(event) {
                  const frame = record(event);
                  if (pendingImage && frame) {
                    if (frame.type === 'conversation.item.created' && frame.client_event_id === pendingImage.eventId) {
                      pendingImage.settle('accepted');
                      return;
                    }
                    const error = frame.type === 'error' ? record(frame.error) : null;
                    if (error?.event_id === pendingImage.eventId && typeof error.code === 'string') {
                      pendingImage.settle({ code: error.code });
                      return;
                    }
                  }
                  if (admission.kind === 'hosted' && frame?.type === 'session.created') {
                    const declaration = record(frame.session);
                    hostedImageInput = declaration?.happier_image_tool_results === true;
                    if (declaration?.happier_exact_speech === true
                      && (pcm.sessionSettings.output_modalities?.includes('audio') ?? true)) hostedHostText = hostText;
                  }
                  handlers.onControl(event);
                },
                onTransport(event) {
                  if (event.type === 'session_identity' && admission.kind === 'hosted') {
                    admission.identity.providerSessionId = event.sessionId;
                    settleAnnouncement?.(true);
                  }
                  handlers.onTransport(event);
                },
                onRemoteClose(...args) {
                  ended();
                  pendingImage?.settle('closed');
                  hostText.cancel();
                  handlers.onRemoteClose(...args);
                },
              });
              try {
                await opening;
                // Each turn keeps its original role. Only text is carried: earlier
                // Actions, their results and images are not replayed.
                function* replayEvents() {
                  const turns = earlierTurns();
                  const reconnectQuestion = reconnectingHosted
                    ? turns.reduce<(typeof turns)[number] | undefined>(
                      (latest, turn) => turn.role === 'user' ? turn : latest, undefined,
                    )
                    : undefined;
                  for (const turn of turns) {
                    if (admission.kind === 'hosted' && turn.role === 'user') {
                      yield encodeOpenAiRealtimeClientEvent({
                        type: 'conversation.item.create',
                        item: {
                          type: 'message',
                          role: 'user',
                          status: 'completed',
                          ...(turn === reconnectQuestion ? { id: hostedVoiceReplayQuestionItemId } : {}),
                          content: [{ type: 'input_text', text: turn.text }],
                        },
                      });
                    } else {
                      yield encodeOpenAiRealtimeClientEvent(encodeOpenAiRealtimeTextTurn(turn));
                    }
                  }
                }
                await driver.sendBufferedEvents(replayEvents(), handlers.signal);
                // After the replay, so new speech can't get in front of the earlier words.
                if (announcement && !await announcement) throw new Error('voice_connection_not_open');
              } finally {
                if (announcement) handlers.signal.removeEventListener('abort', ended);
              }
            },
            onReceived(event) { rememberControl(record(event)); },
            async sendControl(event) {
              const frame = admission.kind === 'hosted' ? record(event) : null;
              const eventId = frame?.type === 'conversation.item.create' && typeof frame.event_id === 'string'
                ? frame.event_id : null;
              if (eventId === null) {
                await driver.sendControl(event);
              } else {
                const accepted = new Promise<ImageAdmission>(settle => { pendingImage = { eventId, settle }; });
                try {
                  await driver.sendControl(event);
                  const result = await accepted;
                  if (result === 'closed') throw new Error('voice_connection_not_open');
                  if (result === 'interrupted') throw Object.assign(new Error('turn_aborted'), { code: 'turn_aborted' });
                  if (result !== 'accepted') throw Object.assign(new Error(result.code), { ...result, effectAttempted: false });
                } finally {
                  pendingImage = null;
                }
              }
              rememberSentControl(event);
            },
            async close(reason) {
              pendingImage?.settle('closed');
              hostText.cancel();
              await driver.close(reason);
            },
          },
          input: { sampleRate: 24_000, chunkMs: 100 },
          output: { sampleRate: 24_000 },
          onInputChunk: driver.sendAudioChunk,
        });
        activePcmAttemptId = attemptId;
        const connection = output.connection;
        const route: ImageRoute | null = admission.kind === 'hosted'
          ? { carrier: 'hosted', destination: 'Happier Voice · Gemini' }
          : admission.imageDestination ? { carrier: 'user_item', destination: admission.imageDestination } : null;
        activeImageRoute = {
          attemptId,
          read: () => connection.state() === 'open' && (admission.kind !== 'hosted' || hostedImageInput) ? route : null,
          interruptPendingAdmission: () => pendingImage?.settle('interrupted'),
        };
        return connection;
      }
      const sessionUpdate = createOpenAiToolSessionUpdate(toOpenAiToolDefinitions(tools));
      const connection = media.createWebRtcConnection({
        signaling: createOpenAiWebRtcSignaling({
          ephemeralToken: admission.auth.value,
          expiresAtMs: admission.auth.expiresAtMs,
          fetch: openAiProviderFetch,
        }),
        control: {
          label: 'oai-events',
          onReceived: event => rememberControl(record(event)),
          onSent: rememberSentControl,
          async onOpen({ sendJson }) {
            await sendJson(sessionUpdate);
            for (const turn of earlierTurns()) await sendJson(encodeOpenAiRealtimeClientEvent(encodeOpenAiRealtimeTextTurn(turn)));
            if (activePreparedAuth.greetOnOpen) {
              onSyntheticResponseRequested?.();
              await sendJson(encodeOpenAiRealtimeClientEvent({ type: 'response.create' }));
            }
          },
        },
      });
      const model = activePreparedAuth.model;
      const route: ImageRoute | null = OPENAI_REALTIME_IMAGE_MODELS.has(model)
        ? { carrier: 'user_item', destination: model } : null;
      activeImageRoute = { attemptId, read: () => route && connection.state() === 'open' ? route : null };
      return connection;
    },
    encodeToolResults: (results: readonly VoiceRealtimeToolDelivery[]) => {
      const carrier = activeImageRoute?.read()?.carrier;
      return Object.freeze(results.flatMap(result => {
        const output = encodeOpenAiToolResult(result, carrier === 'hosted');
        const imageItem = carrier === 'user_item' && result.status === 'success' && result.image
          ? encodeUserTurnItem('', [result.image], `Picture from tool call ${result.callId}`) : null;
        return imageItem ? [output, imageItem] : [output];
      }));
    },
    encodeToolContinuation: () => createReply(),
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
    encodeContextUpdate: (text, scope) => {
      const item = {
        type: 'message',
        role: 'system',
        content: [{ type: 'input_text', text: `[Context update]\n${text}` }],
      };
      return Object.freeze([mode === 'hosted' && scope === 'turn'
        ? encodeHostedVoiceVisualControl({
          type: 'conversation.item.create',
          item: { ...item, happier_continuation: true },
        })
        : encodeOpenAiRealtimeClientEvent({ type: 'conversation.item.create', item })]);
    },
    readImageTurnDestination: () => activeImageRoute?.read()?.destination ?? null,
    ...(mode === 'hosted' ? {
      // Stop releases the local admission wait before writing the wire cancellation.
      beforeInterrupt: () => activeImageRoute?.interruptPendingAdmission?.(),
      encodeClearSharedImage: () => encodeHostedVoiceVisualControl({ type: 'conversation.image.clear' }),
      playHostText: async (input: Parameters<VoiceHostTextPlayback>[0]): ReturnType<VoiceHostTextPlayback> => !answeringTypedTurn && hostedHostText ? await hostedHostText.play(input)
        : { status: 'unavailable', code: 'host_text_playback_unavailable' },
    } : {}),
    encodeTextTurn: (text, images, turn) => {
      const route = images?.length ? activeImageRoute?.read() ?? null : null;
      if (images?.length && !route) return [];
      // Only a person's typed words belong to replay. Spoken picture guidance follows the image.
      const imageContext = route !== null && !turn?.typedByPerson;
      const item = encodeUserTurnItem(imageContext ? '' : text, images, imageContext ? text : undefined, {
        ...(route?.carrier === 'hosted' ? { eventId: `happier-image-${++nextHostedImageEventId}` } : {}),
        ...(mode === 'hosted' && turn?.continuesPersonTurn ? { continuation: true } : {}),
      });
      if (!item) return [];
      const answerInText = typedTurnsAnswerInText && turn?.typedByPerson === true;
      // Hosted changes the live reply mode when it sends the response control.
      // A refused picture must leave the current spoken response intact.
      if (mode === 'external') answeringTypedTurn = answerInText;
      return Object.freeze([item, createReply(answerInText)]);
    },
  });
}

function encodeUserTurnItem(
  text: string,
  images?: readonly VoiceMediaImagePart[],
  imageContext?: string,
  hosted?: Readonly<{ eventId?: string; continuation?: true }>,
): VoiceRealtimeJsonValue | null {
  const content: ({ type: 'input_text'; text: string } | { type: 'input_image'; image_url: string })[] = [];
  if (text || !images?.length) content.push({ type: 'input_text', text });
  for (const image of images ?? []) {
    const picture = encodeOpenAiInputImage(image);
    if (!picture) return null;
    content.push(picture);
    if (image.captureId) content.push({ type: 'input_text', text: `[captureId of preceding image] ${image.captureId}` });
    if (image.marks || image.voiceMarks) {
      content.push({ type: 'input_text', text: `[Marks on preceding image]\n${JSON.stringify(encodeHostedImageMarks(image))}` });
    }
  }
  if (imageContext) content.push({ type: 'input_text', text: imageContext });
  const event = {
    type: 'conversation.item.create',
    ...(hosted?.eventId ? { event_id: hosted.eventId } : {}),
    item: { type: 'message', role: 'user', content, ...(hosted?.continuation ? { happier_continuation: true } : {}) },
  };
  return hosted?.continuation ? encodeHostedVoiceVisualControl(event) : encodeOpenAiRealtimeClientEvent(event);
}

/** Hosted Voice addresses pictures in 0..1000 per side, for what it reads and for what it clicks. */
function encodeHostedImageMarks({ marks, voiceMarks }: VoiceMediaImagePart) {
  function normalize(document: NonNullable<VoiceMediaImagePart['marks']>) {
    return document.marks.map(mark => resizeImageMark(mark, document.image, NORMALIZED_IMAGE_SIZE_V1));
  }
  return {
    coordinateSpace: COMPUTER_NORMALIZED_COORDINATE_SPACE_V1,
    marks: marks ? normalize(marks) : [],
    ...(voiceMarks ? { voiceMarks: normalize(voiceMarks) } : {}),
  };
}

function readReplayConnectionEndpoint(value: string): string {
  const endpoint = new URL(value);
  // Configured query or URL credentials may be secret and may change routing.
  return endpoint.search || endpoint.username || endpoint.password ? '' : endpoint.origin + endpoint.pathname;
}

type CompletedTurn = Readonly<{ role: 'user' | 'assistant'; text: string; audioItemId?: string }>;

function appendCompletedOpenAiResponse(turns: CompletedTurn[], response: Record<string, unknown> | null): void {
  // OpenAI emits part-level done events even when a response is cancelled.
  if (response?.status !== 'completed' || !Array.isArray(response.output)) return;
  for (const value of response.output) {
    const item = record(value);
    if (item?.type !== 'message' || item.role !== 'assistant' || !Array.isArray(item.content)) continue;
    let text = '';
    let audioItemId: string | undefined;
    for (const value of item.content) {
      const part = record(value);
      if (part?.type === 'output_text' && typeof part.text === 'string') text += part.text;
      if ((part?.type === 'output_audio' || part?.type === 'audio') && typeof part.transcript === 'string') {
        text += part.transcript;
        if (typeof item.id === 'string') audioItemId = item.id;
      }
    }
    text = text.trim();
    if (text) turns.push({ role: 'assistant', text, ...(audioItemId ? { audioItemId } : {}) });
  }
}

function readCompletedTurn(value: Record<string, unknown> | null, includeAssistant: boolean): CompletedTurn | null {
  if (includeAssistant && value?.type === 'response.output_text.done') {
    const text = typeof value.text === 'string' ? value.text.trim() : '';
    return text ? { role: 'assistant', text } : null;
  }
  const text = typeof value?.transcript === 'string' ? value.transcript.trim() : '';
  if (!text) return null;
  if (value?.type === 'conversation.item.input_audio_transcription.completed') return { role: 'user', text };
  if (includeAssistant && value?.type === 'response.output_audio_transcript.done') {
    return { role: 'assistant', text, ...(typeof value.item_id === 'string' ? { audioItemId: value.item_id } : {}) };
  }
  return null;
}

function readTypedUserTurn(event: unknown): string | null {
  const value = record(event);
  const item = record(value?.item);
  if (value?.type !== 'conversation.item.create' || item?.type !== 'message' || item.role !== 'user'
    || item.happier_continuation === true || !Array.isArray(item.content)) return null;
  // A leading image identifies transient picture context. Capture IDs, marks and
  // tool captions follow that image, while typed words precede any attachment.
  const first = record(item.content[0]);
  const text = first?.type === 'input_text' && typeof first.text === 'string' ? first.text.trim() : '';
  return text || null;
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
    createOpenAiRealtimeProviderRuntime('external'),
  );
}

/** Static entry for Happier's own hosted bridge, outside plugin enablement. */
export function activateHappierHostedVoice(api: Pick<PluginApi, 'voiceProviders'>): void {
  api.voiceProviders.register(HAPPIER_HOSTED_VOICE_IDENTITY.localId, createOpenAiRealtimeProviderRuntime('hosted'));
}
