import { randomUUID } from 'node:crypto';
import { batchSpeechTextForSynthesis, createStreamingSpeechTextChunker } from '@happier-dev/protocol/voice/speechText';
import type { HostedVoiceConversationStopCause, HostedVoicePurpose } from '@happier-dev/protocol/voice/hostedVoice';
import WebSocket from 'ws';
import { createIngressBudget, type VoiceBridgeLimits } from './limits.js';
import { record, string, TtsProviderRejection, type Llm, type LlmIncompleteReason, type Message, type Stt, type SttEvent, type Tool, type ToolCall, type TtsSession } from './adapters.js';
import { createProviderUsage, providerBudgetRefusal, usedProviderTokens, type VoiceProviderBudget, type VoiceProviderUsage } from './usage.js';

export type Providers = { stt: Stt; llm: Llm; tts: TtsSession | null };
type Output = { id: string; message: { role: 'assistant'; content: string; tool_calls?: ToolCall[] }; segments: { endMs: number; text: string }[] };
type Send = (type: string, fields?: object) => void;

// Stay below the OpenAI speech fallback's 4,096-character request limit.
const synthesisInputLimits = { maxInputCharacters: 4000 };

const BASE64_VALUE_TABLE = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < 26; i += 1) table[65 + i] = i;
  for (let i = 0; i < 26; i += 1) table[97 + i] = 26 + i;
  for (let i = 0; i < 10; i += 1) table[48 + i] = 52 + i;
  table[43] = 62; // +
  table[47] = 63; // /
  return table;
})();

function isCanonicalPaddedBase64(value: string): boolean {
  const length = value.length;
  if (length === 0 || (length & 3) !== 0) return false;
  const padding = value.charCodeAt(length - 1) === 61
    ? (value.charCodeAt(length - 2) === 61 ? 2 : 1)
    : 0;
  const dataEnd = length - padding;
  for (let i = 0; i < dataEnd; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 128 || BASE64_VALUE_TABLE[code]! < 0) return false;
  }
  if (padding === 2) {
    return (BASE64_VALUE_TABLE[value.charCodeAt(dataEnd - 1)]! & 0x0f) === 0;
  }
  if (padding === 1) {
    return (BASE64_VALUE_TABLE[value.charCodeAt(dataEnd - 1)]! & 0x03) === 0;
  }
  return true;
}
// {"messages":,"tools":} is 22 ASCII bytes; used for exact byte-length context budgeting.
const CONTEXT_ENVELOPE_OVERHEAD_BYTES = 22;

const hasContext = (item: Message) => item.role === 'tool' || Boolean(item.content || ('tool_calls' in item && item.tool_calls));
const toBufferView = (bytes: Uint8Array): Buffer =>
  Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function openVoiceSession(socket: WebSocket, sessionId: string, purpose: HostedVoicePurpose, providers: Providers, limits: VoiceBridgeLimits, send: Send,
  stop: (code: HostedVoiceConversationStopCause) => void,
  usage: VoiceProviderUsage = createProviderUsage(), budget: VoiceProviderBudget = {}) {
  const dictation = purpose === 'dictation';
  const history: Message[] = [];
  const outputs = new Map<string, Output>();
  const messageBytesCache = new WeakMap<Message, number>();
  const session = { id: sessionId, type: 'realtime', instructions: '', tools: [] as Tool[] };
  let serializedToolsBytes = 2; // "[]"
  let serializedSystemMessageBytes = 0;
  let cachedInstructions = '';
  const messageJsonBytes = (item: Message): number => {
    const cached = messageBytesCache.get(item);
    if (cached !== undefined) return cached;
    const size = Buffer.byteLength(JSON.stringify(item));
    messageBytesCache.set(item, size);
    return size;
  };
  const systemMessageJsonBytes = (): number => {
    if (!session.instructions) return 0;
    if (cachedInstructions !== session.instructions) {
      cachedInstructions = session.instructions;
      serializedSystemMessageBytes = Buffer.byteLength(JSON.stringify({ role: 'system', content: session.instructions }));
    }
    return serializedSystemMessageBytes;
  };
  let autoResponse = true;
  let detectTurns = !dictation;
  let interruptResponse = true;
  let active: { id: string; abort: AbortController; awaitingUsage: boolean; reserveInterruptedUsage: () => boolean } | undefined;
  let playingResponseId: string | undefined;
  let stt: ReturnType<Stt> | undefined;
  let input: { id: string; speaking: boolean; committed: boolean; requested: boolean; partial: string } | undefined;
  let pendingTools: { calls: ToolCall[]; results: Map<string, string>; requested: boolean; historyIndex: number } | undefined;
  let closed = false;
  let responseReady = false;
  let responseRequested = false;
  const requireUsage = budget.maxTokens !== undefined || budget.maxDollars !== undefined;
  let turns = 0;
  let inputAudioBytes = 0;
  let pendingContextBytes = 0;
  const admitMessage = createIngressBudget(limits.maxMessagesPerSecond);
  const admitAudio = createIngressBudget(limits.maxAudioBytesPerSecond);

  function admitContextMessage(message: Message): boolean {
    pendingContextBytes += messageJsonBytes(message) + 1;
    if (pendingContextBytes <= limits.maxContextBytes) return true;
    stop('voice_context_limit');
    return false;
  }

  function cancel(responseId?: string) {
    const id = active?.id ?? playingResponseId;
    if (!id || (responseId && responseId !== id)) return;
    active?.reserveInterruptedUsage();
    const abort = active?.abort;
    active = undefined;
    playingResponseId = undefined;
    abort?.abort();
    send('output_audio_buffer.cleared', { response_id: id });
    if (abort) send('response.done', { response: { id, status: 'cancelled', output: [] } });
  }

  async function respond() {
    const { tts } = providers;
    if (!tts || closed) return;
    const refusal = providerBudgetRefusal(usage, budget);
    if (refusal) return stop(refusal);
    if (pendingTools) {
      pendingTools.requested = true;
      if (pendingTools.results.size !== pendingTools.calls.length) return;
      if (active) return;
      const { calls, results, historyIndex } = pendingTools;
      history.splice(historyIndex, 0, ...calls.map(call => ({
        role: 'tool' as const, tool_call_id: call.id, content: results.get(call.id)!,
      })));
      pendingTools = undefined;
      responseReady = true;
    }
    if (!responseReady) return;
    responseRequested = true;
    if (active) return;

    const remainingTokens = budget.maxTokens === undefined ? Infinity : budget.maxTokens - usedProviderTokens(usage);
    const toolTokens = session.tools.length === 0 ? 0 : Math.ceil(serializedToolsBytes / 4);
    const systemBytes = systemMessageJsonBytes();
    const hasSystem = session.instructions.length > 0;
    const itemHasContext: boolean[] = new Array(history.length);
    const itemBytes: number[] = new Array(history.length);
    let contextCount = 0;
    let contextBytesSum = 0;
    for (let i = 0; i < history.length; i++) {
      const item = history[i]!;
      const included = hasContext(item);
      itemHasContext[i] = included;
      if (included) {
        const size = messageJsonBytes(item);
        itemBytes[i] = size;
        contextCount += 1;
        contextBytesSum += size;
      } else {
        itemBytes[i] = 0;
      }
    }
    let startIndex = 0;
    let inputTokens = 0;
    for (;;) {
      const totalCount = contextCount + (hasSystem ? 1 : 0);
      const totalSum = contextBytesSum + systemBytes;
      const messagesBytes = totalCount === 0 ? 2 : 2 + totalSum + (totalCount - 1);
      inputTokens = (totalCount === 0 ? 0 : Math.ceil(messagesBytes / 4)) + toolTokens;
      const fitsContext = CONTEXT_ENVELOPE_OVERHEAD_BYTES + messagesBytes + serializedToolsBytes <= limits.maxContextBytes;
      if (fitsContext && inputTokens < remainingTokens) break;
      let nextTurn = -1;
      for (let i = startIndex + 1; i < history.length; i++) {
        if (history[i]!.role === 'user') {
          nextTurn = i;
          break;
        }
      }
      if (nextTurn < 0) return stop(fitsContext ? 'voice_provider_token_limit' : 'voice_context_limit');
      for (let i = startIndex; i < nextTurn; i++) {
        if (itemHasContext[i]) {
          contextCount -= 1;
          contextBytesSum -= itemBytes[i]!;
        }
      }
      startIndex = nextTurn;
    }
    if (startIndex > 0) {
      const dropped = new Set(history.splice(0, startIndex));
      for (const [itemId, output] of outputs) if (dropped.has(output.message)) outputs.delete(itemId);
    }
    const messages: Message[] = history.filter(hasContext);
    if (hasSystem) messages.unshift({ role: 'system', content: session.instructions });
    responseReady = false;
    responseRequested = false;
    pendingContextBytes = 0;

    if (turns >= limits.maxTurnsPerSession) {
      stop('voice_turn_limit');
      return;
    }
    turns++;
    const id = randomUUID();
    const item_id = randomUUID();
    const abort = new AbortController();
    const { signal } = abort;
    const outputTokens = Math.min(limits.maxLlmOutputTokens, remainingTokens - inputTokens);
    let turnUsage = { input: 0, output: 0, cached: 0 };
    let streaming = true;
    const turn = {
      id, abort, awaitingUsage: true,
      reserveInterruptedUsage() {
        if (!requireUsage || !streaming || usage.llmUsageIncomplete) return false;
        // Providers may omit the final usage frame when an active stream is aborted.
        // Budget the prompt and the authorized output without changing reported counters.
        usage.interruptedInputTokens = (usage.interruptedInputTokens ?? 0) + Math.max(0, inputTokens - turnUsage.input);
        usage.interruptedOutputTokens = (usage.interruptedOutputTokens ?? 0) + Math.max(0, outputTokens - turnUsage.output);
        return true;
      },
    };
    active = turn;
    const fields = { response_id: id, item_id, output_index: 0, content_index: 0 };
    const chunker = createStreamingSpeechTextChunker({ firstClauseTargetChars: 1 });
    const message: Output['message'] = { role: 'assistant', content: '' };
    const segments: Output['segments'] = [];
    let calls: ToolCall[] = [];
    let incomplete: LlmIncompleteReason | 'max_speech_characters' | undefined;
    let bytes = 0;
    let ttsCharsRemaining = limits.maxTtsCharsPerTurn ?? Infinity;
    let audio: Promise<void> = Promise.resolve();
    let audioFailure: unknown;
    // LLM retrieval continues while each ready clause synthesizes. Only one clause owns the PCM stream.
    const queue = (text: string, continuedWord = false) => {
      audio = audio.then(async () => {
        if (signal.aborted || audioFailure) return;
        const refusal = providerBudgetRefusal(usage, budget, text.length);
        if (refusal) return stop(refusal);
        usage.ttsCharacters += text.length;
        const transcript = (segments.length && !continuedWord ? ' ' : '') + text;
        send('response.output_audio_transcript.delta', { ...fields, delta: transcript });
        for await (const pcm of tts.synthesize(text, signal)) {
          if (signal.aborted) break;
          bytes += pcm.byteLength;
          playingResponseId = id;
          send('response.output_audio.delta', { ...fields, delta: toBufferView(pcm).toString('base64') });
        }
        if (!signal.aborted) segments.push({ endMs: bytes / 48, text: transcript });
      }).catch(error => {
        if (signal.aborted) return;
        if (error instanceof TtsProviderRejection) return stop(error.code);
        // Fail this response, while letting the model finish reporting its usage.
        audioFailure = error;
      });
    };
    const queueSpeech = (text: string) => {
      if (text.length <= synthesisInputLimits.maxInputCharacters) {
        queue(text);
        return;
      }
      let end = 0;
      for (const batch of batchSpeechTextForSynthesis(text, synthesisInputLimits)) {
        const start = text.indexOf(batch, end);
        queue(batch, end > 0 && start === end);
        end = start + batch.length;
      }
    };

    outputs.set(item_id, { id, message, segments });
    const output = { type: 'message', id: item_id, role: 'assistant', content: [{ type: 'output_audio' }] };
    const toolResultsIndex = history.push(message);
    send('response.created', { response: { id, status: 'in_progress' } });
    send('response.output_item.added', { response_id: id, output_index: 0, item: output });
    try {
      for await (const event of providers.llm(messages, session.tools, signal, outputTokens)) {
        if (signal.aborted) break;
        if ('usage' in event) {
          const value = event.usage;
          if (Object.values(value).some(count => !Number.isSafeInteger(count) || count < 0) || value.cached > value.input ||
              value.input < turnUsage.input || value.output < turnUsage.output || value.cached < turnUsage.cached) {
            usage.llmUsageIncomplete = true;
            return stop('voice_provider_usage_unavailable');
          }
          usage.inputTokens += value.input - turnUsage.input;
          usage.outputTokens += value.output - turnUsage.output;
          usage.cachedInputTokens += value.cached - turnUsage.cached;
          turnUsage = value;
          turn.awaitingUsage = false;
          const refusal = providerBudgetRefusal(usage, budget);
          if (refusal) return stop(refusal);
        }
        if ('text' in event) {
          const text = event.text.slice(0, ttsCharsRemaining);
          const truncated = text.length < event.text.length;
          if (truncated) incomplete = 'max_speech_characters';
          ttsCharsRemaining -= text.length;
          chunker.push(truncated ? text.replace(/[\uD800-\uDBFF]$/, '') : text).forEach(queueSpeech);
        }
        if ('calls' in event) calls = event.calls;
        if ('incomplete' in event) incomplete = event.incomplete;
      }
      streaming = false;
      if (turn.awaitingUsage && requireUsage && !signal.aborted) {
        usage.llmUsageIncomplete = true;
        return stop('voice_provider_usage_unavailable');
      }
      if (!signal.aborted) chunker.flush().forEach(queueSpeech);
      await audio;
      if (audioFailure) throw audioFailure;
      if (signal.aborted || active?.id !== id) return;
      message.content = segments.map(segment => segment.text).join('');
      messageBytesCache.delete(message);
      if (incomplete) calls = [];
      if (calls.length) {
        const allowed = new Set(session.tools.map(tool => tool.function.name));
        if (calls.some(call => !allowed.has(call.function.name)) || new Set(calls.map(call => call.id)).size !== calls.length) {
          throw new Error('voice_upstream_invalid_tool_call');
        }
        message.tool_calls = calls;
        messageBytesCache.delete(message);
        pendingTools = { calls, results: new Map(), requested: false, historyIndex: toolResultsIndex };
      }
      const toolItems = calls.map(call => ({
        type: 'function_call', id: randomUUID(), call_id: call.id, name: call.function.name, arguments: call.function.arguments,
      }));
      toolItems.forEach((item, index) => {
        send('response.function_call_arguments.done', {
          response_id: id, item_id: item.id, output_index: index + Number(bytes > 0),
          call_id: item.call_id, name: item.name, arguments: item.arguments,
        });
      });
      if (bytes) send('response.output_audio_transcript.done', { ...fields, transcript: message.content });
      const outcome = incomplete
        ? { status: 'incomplete', status_details: { type: 'incomplete', reason: incomplete } }
        : { status: 'completed' };
      send('response.done', { response: { id, ...outcome, output: [
        ...(bytes ? [{ ...output, content: [{ type: 'output_audio', transcript: message.content }] }] : []), ...toolItems,
      ] } });
    } catch {
      if (active === turn && turn.awaitingUsage && requireUsage) {
        usage.llmUsageIncomplete = true;
        stop('voice_provider_usage_unavailable');
      }
      if (active?.id === id) {
        abort.abort();
        send('response.done', { response: { id, status: 'failed', output: [], status_details: { error: { code: 'voice_upstream_failed' } } } });
      }
    } finally {
      if (active?.id === id) active = undefined;
      if (responseRequested) void respond();
    }
  }

  function onStt(event: SttEvent) {
    if (closed) return;
    if (event.type === 'error') {
      stt?.close();
      stt = undefined;
      if (input) send('conversation.item.input_audio_transcription.failed', { item_id: input.id, error: { code: 'voice_stt_failed' } });
      input = undefined;
      inputAudioBytes = 0;
      return;
    }
    if (!input) return;
    const item_id = input.id;
    if (event.type === 'start') {
      if (detectTurns && !input.speaking) {
        input.speaking = true;
        send('input_audio_buffer.speech_started', { item_id });
        if (interruptResponse) cancel();
      }
    } else if (event.type === 'partial') {
      // Interim hypotheses can revise words. The append-only ladder can reconcile a revision at completion.
      if (event.text.startsWith(input.partial) && event.text.length > input.partial.length) {
        send('conversation.item.input_audio_transcription.delta', { item_id, delta: event.text.slice(input.partial.length) });
        input.partial = event.text;
      }
    } else if (detectTurns || input.committed) {
      const { requested, committed, speaking } = input;
      input = undefined;
      inputAudioBytes = 0;
      if (speaking) send('input_audio_buffer.speech_stopped', { item_id });
      if (!committed) send('input_audio_buffer.committed', { item_id });
      send('conversation.item.input_audio_transcription.completed', { item_id, transcript: event.text });
      if (dictation) {
        stt?.close();
        stt = undefined;
        return;
      }
      if (event.text) {
        const message = { role: 'user', content: event.text } as const;
        if (!admitContextMessage(message)) return;
        history.push(message);
        responseReady = true;
      }
      if ((autoResponse && event.text) || (requested && (event.text || history.some(item => item.role === 'user')))) {
        void respond();
      }
    }
  }

  socket.on('message', data => {
    if (closed) return;
    if (!admitMessage(1)) return stop('voice_message_rate_limit');
    try {
      const event = record(JSON.parse(data.toString()));
      if (dictation) {
        switch (event.type) {
          case 'session.update':
            send('session.updated', { session });
            return;
          case 'response.cancel':
            event.type = 'input_audio_buffer.clear';
            break;
          case 'input_audio_buffer.append':
          case 'input_audio_buffer.commit':
          case 'input_audio_buffer.clear':
            break;
          default:
            throw new Error();
        }
      }
      const item = record(event.item);
      switch (event.type) {
        case 'session.update': {
          const update = record(event.session);
          if (typeof update.instructions === 'string') session.instructions = update.instructions;
          if (Array.isArray(update.tools)) {
            session.tools = update.tools.flatMap((raw: unknown) => {
              const tool = record(raw);
              const name = string(tool.name);
              if (tool.type !== 'function' || !name) return [];
              const description = string(tool.description);
              return [{ type: 'function' as const, function: { name, ...(description ? { description } : {}), parameters: record(tool.parameters) } }];
            });
            serializedToolsBytes = Buffer.byteLength(JSON.stringify(session.tools));
          }
          const audioInput = record(record(update.audio).input);
          const detection = 'turn_detection' in audioInput ? audioInput.turn_detection : update.turn_detection;
          if (detection !== undefined) {
            if (!input && detectTurns !== (detection !== null)) {
              stt?.close();
              stt = undefined;
            }
            detectTurns = detection !== null;
            autoResponse = detectTurns && record(detection).create_response !== false;
            interruptResponse = detectTurns && record(detection).interrupt_response !== false;
          }
          send('session.updated', { session: { ...session, tools: session.tools.map(tool => ({ type: tool.type, ...tool.function })) } });
          break;
        }
        case 'input_audio_buffer.append': {
          if (dictation && input?.committed) throw new Error();
          const audio = string(event.audio);
          if (!isCanonicalPaddedBase64(audio)) throw new Error();
          const pcm = Buffer.from(audio, 'base64');
          if (pcm.length === 0 || pcm.length % 2 !== 0) throw new Error();
          if (!admitAudio(pcm.length)) return stop('voice_audio_rate_limit');
          if (inputAudioBytes + pcm.length > limits.maxBufferedAudioBytes) return stop('voice_audio_buffer_limit');
          inputAudioBytes += pcm.length;
          usage.sttAudioBytes += pcm.length;
          const refusal = providerBudgetRefusal(usage, budget);
          if (refusal) {
            usage.sttAudioBytes -= pcm.length;
            return stop(refusal);
          }
          input ??= { id: randomUUID(), speaking: false, committed: false, requested: false, partial: '' };
          stt ??= providers.stt(onStt, { detectTurns, finishOnCommit: dictation });
          stt.append(pcm);
          break;
        }
        case 'input_audio_buffer.commit':
          if (dictation && !input) {
            const item_id = randomUUID();
            send('input_audio_buffer.committed', { item_id });
            send('conversation.item.input_audio_transcription.completed', { item_id, transcript: '' });
          } else if (input && !input.committed) {
            input.committed = true;
            send('input_audio_buffer.committed', { item_id: input.id });
            stt?.commit();
          }
          break;
        case 'input_audio_buffer.clear':
          stt?.close();
          stt = undefined;
          input = undefined;
          inputAudioBytes = 0;
          send('input_audio_buffer.cleared');
          break;
        case 'conversation.item.create': {
          if (item.type === 'function_call_output') {
            const callId = string(item.call_id);
            if (!pendingTools?.calls.some(call => call.id === callId) || typeof item.output !== 'string') throw new Error();
            if (pendingTools.results.has(callId)) break;
            if (!admitContextMessage({ role: 'tool', tool_call_id: callId, content: item.output })) return;
            pendingTools.results.set(callId, item.output);
            if (pendingTools.requested) void respond();
          } else if (item.type === 'message' && (item.role === 'user' || item.role === 'system') && Array.isArray(item.content)) {
            const content = item.content.map(part => string(record(part).text)).filter(Boolean).join(' ');
            if (!content) throw new Error();
            const message = { role: item.role, content } as const;
            if (!admitContextMessage(message)) return;
            history.push(message);
            if (item.role === 'user') responseReady = true;
          } else throw new Error();
          break;
        }
        case 'response.create':
          if (input?.committed) input.requested = true;
          else void respond();
          break;
        case 'response.cancel':
          cancel(string(event.response_id));
          break;
        case 'output_audio_buffer.clear':
          send('output_audio_buffer.cleared');
          break;
        case 'conversation.item.truncate': {
          const output = outputs.get(string(event.item_id));
          const endMs = event.audio_end_ms;
          if (!output || typeof endMs !== 'number' || !Number.isInteger(endMs) || endMs < 0 || event.content_index !== 0) throw new Error();
          if (active?.id === output.id) cancel(output.id);
          output.segments = output.segments.filter(segment => segment.endMs <= endMs);
          output.message.content = output.segments.map(segment => segment.text).join('');
          messageBytesCache.delete(output.message);
          send('conversation.item.truncated', { item_id: event.item_id, content_index: 0, audio_end_ms: endMs });
          break;
        }
        default:
          throw new Error();
      }
    } catch {
      send('error', { error: { code: 'voice_invalid_event' } });
    }
  });

  send('session.created', { session });
  const initialRefusal = providerBudgetRefusal(usage, budget);
  if (initialRefusal) stop(initialRefusal);
  return dispose;

  function dispose() {
    if (closed) return;
    closed = true;
    if (active?.awaitingUsage && requireUsage && !active.reserveInterruptedUsage()) {
      usage.llmUsageIncomplete = true;
    }
    active?.abort.abort();
    active = undefined;
    providers.tts?.close?.();
    stt?.close();
  }
}
