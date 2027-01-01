/** @moduleRealm client */
import { yieldToEventLoop } from '@happier-dev/protocol/crypto/yieldToEventLoop';
import { isHostedVoiceConversationStopCause } from '@happier-dev/protocol/voice/hostedVoice';
import { projectActionFailureCauseV1 } from '../../errors.js';
import type {
  VoiceClientAuthArtifact,
  VoiceRealtimeConnectionCloseReason,
  VoiceRealtimeJsonValue,
  VoiceReplayTextTurn,
  VoiceRuntimePlatform,
  VoiceSdkHandleConnectionDriver,
  VoiceOutputPlayback,
} from '../client.js';
import { encodeOpenAiRealtimeTextTurn, normalizeOpenAiRealtimeEventType, readOpenAiRealtimeIdentity } from './openAiRealtimeWire.js';

type OpenInput = Parameters<VoiceSdkHandleConnectionDriver['open']>[0];

export type RealtimeWebSocketLike = Readonly<{
  readyState: number;
  bufferedAmount: number;
  send(value: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}>;

export type CreateRealtimeWebSocket = (
  url: string,
  protocols?: string | string[],
  headers?: Readonly<Record<string, string>>,
) => RealtimeWebSocketLike;

// Realtime transports share the canonical Voice JSON event envelope. Its worst-case currently
// admitted final is 394,440 UTF-8 bytes; 512 KiB leaves 129,848 bytes for the
// provider envelope while staying aligned with the one host control budget.
const INBOUND_CONTROL_MAX_BYTES = 512 * 1024;

function providerError(code: 'provider_response_invalid' | 'voice_connection_backpressure' | 'voice_connection_not_open' | 'voice_connection_failed'): Error {
  return Object.assign(new Error(code), { code });
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

// Close reasons are remote prose, unlike the error envelope's diagnostic code.
// Retain only public provider codes; code-shaped text can still be a credential.
function readPublicCloseReason(value: unknown): string | null {
  switch (value) {
    case 'rate_limit_exceeded': case 'invalid_request_error': case 'server_error': case 'invalid_token':
      return value;
    default: return null;
  }
}

type ReactNativeWebSocketConstructor = new (
  url: string,
  protocols?: string | string[],
  options?: Readonly<{ headers?: Readonly<Record<string, string>> }>,
) => RealtimeWebSocketLike;

function createPlatformWebSocket(
  platform: VoiceRuntimePlatform,
  ...[url, protocols, headers]: Parameters<CreateRealtimeWebSocket>
): RealtimeWebSocketLike {
  if (typeof WebSocket !== 'function') throw providerError('provider_response_invalid');
  if (platform !== 'web') {
    const NativeWebSocket = WebSocket as unknown as ReactNativeWebSocketConstructor;
    return new NativeWebSocket(url, protocols, headers ? { headers } : undefined);
  }
  if (headers) throw providerError('provider_response_invalid');
  return new WebSocket(url, protocols);
}

export type OpenAiRealtimeWebSocketDriverInput = Readonly<{
  auth: Pick<VoiceClientAuthArtifact, 'kind' | 'placement' | 'value'>;
  model: string | null;
  conversationId: string | null;
  sessionUpdate: VoiceRealtimeJsonValue;
  takeEarlierTurns?: () => readonly VoiceReplayTextTurn[];
  greetOnOpen?: boolean;
  onSyntheticResponseRequested?: () => void;
  createWebSocket?: CreateRealtimeWebSocket;
  endpoint: string;
  platform: VoiceRuntimePlatform;
  diagnosticPrefix: string;
  subprotocols?: readonly string[];
  onAudioDelta?: (base64Pcm16: string) => boolean;
  onConversationId?: (conversationId: string) => void | Promise<void>;
  captureOutputPlayback?: () => VoiceOutputPlayback | null;
  maxBufferedAmountBytes?: number;
  maxEarlyAudioBytes?: number;
}>;

export function createOpenAiRealtimeWebSocketDriver(input: OpenAiRealtimeWebSocketDriverInput) {
  const createWebSocket: CreateRealtimeWebSocket = input.createWebSocket
    ?? ((...args) => createPlatformWebSocket(input.platform, ...args));
  const maxBufferedAmountBytes = input.maxBufferedAmountBytes ?? 512 * 1024;
  const maxEarlyAudioBytes = input.maxEarlyAudioBytes ?? 256 * 1024;
  const textEncoder = new TextEncoder();
  let socket: RealtimeWebSocketLike | null = null;
  let opened = false;
  let conversationIdentityReceived = false;
  let closing = false;
  let closePromise: Promise<void> | undefined;
  let cancelPendingOpen: (() => void) | null = null;
  let earlyAudioBytes = 0;
  let audioResponseId: string | null = null;
  let waitingForResponse = false;
  let discardPendingAudio = false;
  const stoppedAudioResponses = new Set<string>();
  const earlyAudio: string[] = [];
  const listeners: Array<() => void> = [];

  const listen = (target: RealtimeWebSocketLike, type: string, listener: (event: unknown) => void): void => {
    target.addEventListener(type, listener);
    listeners.push(() => target.removeEventListener(type, listener));
  };
  const sendEvent = (event: VoiceRealtimeJsonValue, waitForCapacity = false): boolean => {
    if (!socket || socket.readyState !== 1) throw providerError('voice_connection_not_open');
    if (socket.bufferedAmount > maxBufferedAmountBytes) {
      if (waitForCapacity) return false;
      throw providerError('voice_connection_backpressure');
    }
    const type = record(event)?.type;
    if (type === 'response.create') {
      waitingForResponse = true;
      discardPendingAudio = false;
    }
    if (type === 'response.cancel') {
      if (audioResponseId) stoppedAudioResponses.add(audioResponseId);
      discardPendingAudio = waitingForResponse;
    }
    socket.send(JSON.stringify(event));
    return true;
  };
  const sendBufferedEvents = async (events: Iterable<VoiceRealtimeJsonValue>, signal: AbortSignal): Promise<void> => {
    for (const event of events) {
      // React Native may leave bufferedAmount at zero during PCM replay.
      const nativePcm = input.platform !== 'web' && record(event)?.type === 'input_audio_buffer.append';
      for (;;) {
        if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        const sent = sendEvent(event, true);
        // Give the socket time to drain or let native Cancel reach the abort check.
        if (!sent || nativePcm) await yieldToEventLoop();
        if (sent) break;
      }
    }
  };
  const exceedsUtf8ByteLimit = (value: string, maxBytes: number): boolean => {
    // Each UTF-16 code unit encodes to 1..3 UTF-8 bytes (a surrogate pair is 2 code units -> 4 bytes <= 6).
    if (value.length * 3 <= maxBytes) return false;
    if (value.length > maxBytes) return true;
    return textEncoder.encode(value).byteLength > maxBytes;
  };
  return Object.freeze({
    async open(handlers: OpenInput): Promise<void> {
      if (socket) throw new Error('voice_connection_already_started');
      if (handlers.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const url = new URL(input.endpoint);
      if (input.model !== null) url.searchParams.set('model', input.model);
      if (input.conversationId) url.searchParams.set('conversation_id', input.conversationId);
      const protocols = [...(input.subprotocols ?? [])];
      const subprotocolToken = input.auth.kind === 'subprotocol_token' && input.auth.placement === 'websocket_subprotocol'
        ? input.auth.value
        : undefined;
      const headers = input.auth.kind === 'bearer_token' && input.auth.placement === 'authorization_header'
        ? { Authorization: `Bearer ${input.auth.value}` }
        : undefined;
      if (!subprotocolToken && !headers) throw providerError('provider_response_invalid');
      if (subprotocolToken) protocols.push(subprotocolToken);
      const ws = createWebSocket(url.toString(), protocols.length ? protocols : undefined, headers);
      socket = ws;
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const settle = (operation: () => void) => {
          if (settled) return;
          settled = true;
          cancelPendingOpen = null;
          handlers.signal.removeEventListener('abort', aborted);
          operation();
        };
        const aborted = () => settle(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        cancelPendingOpen = aborted;
        handlers.signal.addEventListener('abort', aborted, { once: true });
        listen(ws, 'open', () => {
          function* openingEvents(): Iterable<VoiceRealtimeJsonValue> {
            yield input.sessionUpdate;
            for (const turn of input.takeEarlierTurns?.() ?? []) {
              yield encodeOpenAiRealtimeTextTurn(turn);
            }
            if (input.greetOnOpen) {
              input.onSyntheticResponseRequested?.();
              yield { type: 'response.create' };
            }
            for (const audio of earlyAudio) {
              yield { type: 'input_audio_buffer.append', audio };
            }
            earlyAudio.length = 0;
            earlyAudioBytes = 0;
            opened = true;
          }
          void sendBufferedEvents(openingEvents(), handlers.signal).then(
            () => settle(resolve),
            error => settle(() => reject(error)),
          );
        });
        listen(ws, 'error', () => {
          if (opened) {
            if (!closing) handlers.onRemoteClose(`${input.diagnosticPrefix}_websocket_error`);
            return;
          }
          // A handshake the network refuses is a connection failure, not a provider verdict.
          settle(() => reject(providerError('voice_connection_failed')));
        });
        listen(ws, 'close', (raw) => {
          const event = record(raw);
          if (closing) return;
          const stopCause = isHostedVoiceConversationStopCause(event?.reason) ? event.reason : null;
          const nativeErrorReason = stopCause ?? readPublicCloseReason(event?.reason);
          const code = stopCause ?? (opened ? 'provider_response_invalid' : 'voice_connection_failed');
          const error = Object.assign(new Error(code), { code });
          const failureCause = { ...projectActionFailureCauseV1(error, `${input.diagnosticPrefix}.websocket.close`, { allowUnknownErrorCode: false }),
            ...(typeof event?.code === 'number' && Number.isInteger(event.code) ? { nativeErrorCode: String(event.code) } : {}),
            ...(nativeErrorReason ? { nativeErrorReason } : {}) };
          const failure = Object.assign(error, { failureCause });
          settle(() => reject(failure));
          if (!opened) return; // The rejected open owns the failure before a socket is established.
          // A temporary server failure can be reported with the policy close
          // code too. End its stream normally so the host can reconnect.
          const terminalClose = nativeErrorReason !== 'server_error' && (nativeErrorReason !== null || event?.code === 1008);
          handlers.onRemoteClose(
            stopCause ?? `${input.diagnosticPrefix}_websocket_closed:${String(event?.code ?? 'unknown')}`,
            terminalClose ? failure : undefined,
          );
        });
        listen(ws, 'message', (raw) => {
          const data = record(raw)?.data;
          if (typeof data !== 'string') return;
          if (exceedsUtf8ByteLimit(data, INBOUND_CONTROL_MAX_BYTES)) {
            if (!closing) handlers.onRemoteClose(`${input.diagnosticPrefix}_control_oversized`);
            return;
          }
          let event: unknown;
          try { event = JSON.parse(data); } catch { return; }
          const parsed = record(event);
          if (!parsed || typeof parsed.type !== 'string') return;
          // Only the local transport can author failure causes.
          if (parsed.type === 'error') delete parsed.failureCause;
          if (parsed.type === 'response.created') {
            const responseId = record(parsed.response)?.id;
            if (typeof responseId === 'string') {
              audioResponseId = responseId;
              if (discardPendingAudio) stoppedAudioResponses.add(responseId);
              waitingForResponse = false;
              discardPendingAudio = false;
            }
          }
          const audioDelta = normalizeOpenAiRealtimeEventType(parsed.type) === 'response.output_audio.delta';
          if (audioDelta) {
            const responseId = typeof parsed.response_id === 'string' ? parsed.response_id : audioResponseId;
            if (discardPendingAudio || (responseId && stoppedAudioResponses.has(responseId))) return;
          }
          handlers.onControl(event);
          const identity = readOpenAiRealtimeIdentity(parsed);
          if (identity) {
            if (identity.kind === 'conversation') {
              conversationIdentityReceived = true;
              const persisted = input.onConversationId?.(identity.id);
              if (persisted && typeof persisted.then === 'function') {
                void persisted.catch(() => {
                  if (!closing) handlers.onRemoteClose(`${input.diagnosticPrefix}_resumption_state_write_failed`);
                });
              }
            }
            if (identity.kind === 'conversation' || !conversationIdentityReceived) {
              handlers.onTransport({ type: 'session_identity', sessionId: identity.id });
            }
          }
          if (audioDelta && typeof parsed.delta === 'string') {
            try {
              if (input.onAudioDelta?.(parsed.delta) === false && !closing) {
                handlers.onRemoteClose(`${input.diagnosticPrefix}_output_audio_backpressure`);
              }
            } catch {
              if (!closing) handlers.onRemoteClose(`${input.diagnosticPrefix}_output_audio_invalid`);
            }
          }
          if (parsed.type === 'response.done' && typeof parsed.event_id === 'string' && input.captureOutputPlayback) {
            const playback = input.captureOutputPlayback();
            const eventId = `pcm-playback-stopped:${parsed.event_id}`;
            const responseId = record(parsed.response)?.id ?? parsed.response_id;
            // Both a drained tail and a locally cleared tail have stopped
            // playing. A retired transport cannot publish an output edge.
            void playback?.waitForDrain(handlers.signal).then(drain => {
              if (!closing && !handlers.signal.aborted) {
                handlers.onControl({ type: 'output_audio_buffer.stopped', event_id: eventId,
                  ...(drain === 'cancelled' || record(parsed.response)?.status === 'cancelled' ? { interrupted: true } : {}),
                  ...(typeof responseId === 'string' && responseId ? { response_id: responseId } : {}) });
              }
            }, () => {});
          }
        });
      });
    },
    async sendControl(event: VoiceRealtimeJsonValue): Promise<void> {
      sendEvent(event);
    },
    sendBufferedEvents,
    sendAudioChunk(base64Pcm16: string): void {
      if (!base64Pcm16) return;
      if (opened) { sendEvent({ type: 'input_audio_buffer.append', audio: base64Pcm16 }); return; }
      const bytes = Math.ceil(base64Pcm16.length * 0.75);
      if (earlyAudioBytes + bytes > maxEarlyAudioBytes) throw providerError('voice_connection_backpressure');
      earlyAudio.push(base64Pcm16);
      earlyAudioBytes += bytes;
    },
    async close(_reason: VoiceRealtimeConnectionCloseReason): Promise<void> {
      if (closing) return closePromise;
      closing = true;
      opened = false;
      earlyAudio.length = 0;
      earlyAudioBytes = 0;
      cancelPendingOpen?.();
      cancelPendingOpen = null;
      while (listeners.length > 0) listeners.pop()?.();
      const active = socket;
      socket = null;
      if (!active || active.readyState === 3) return;
      closePromise = new Promise<void>((resolve, reject) => {
        const closed = () => {
          active.removeEventListener('close', closed);
          resolve();
        };
        active.addEventListener('close', closed);
        try {
          active.close(1000, 'voice_session_ended');
        } catch (error) {
          active.removeEventListener('close', closed);
          reject(error);
        }
      });
      return closePromise;
    },
  });
}
