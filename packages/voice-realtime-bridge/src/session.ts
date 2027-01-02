import { randomUUID } from 'node:crypto';
import { batchSpeechTextForSynthesis, createStreamingSpeechTextChunker, normalizeVoiceSpeechTextChunk, segmentSentencesForSynthesis, type VoiceSpeechTextState } from '@happier-dev/protocol/voice/speechText';
import { hostedVoiceReplayQuestionItemId, type HostedVoiceConversationStopCause, type HostedVoicePurpose } from '@happier-dev/protocol/voice/hostedVoice';
import { VOICE_REALTIME_AWAITING_SESSION_REPLY } from '@happier-dev/protocol/voice/realtime/events';
import { materializeActionSpec } from '@happier-dev/protocol/actions/actionSpecNormalization';
import { SESSION_MESSAGE_ACTION_SPECS } from '@happier-dev/protocol/actions/specs/session/messages';
import { decodeVoiceActionRequestForSpec, VOICE_ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/voice/actions';
import { COMPUTER_NORMALIZED_COORDINATE_SPACE_V1 } from '@happier-dev/protocol/computer/v1';
import WebSocket from 'ws';
import { createIngressBudget, geminiHighImageResolution, type VoiceBridgeLimits } from './limits.js';
import { LlmProviderRejection, record, string, TtsProviderRejection, type Llm, type LlmIncompleteReason, type Message, type Stt, type SttEvent, type Tool, type ToolCall, type TtsSession, type VoiceInputImage, type VoiceInputPart } from './adapters.js';
import { VoiceUpstreamError, warnVoiceBridge, type VoiceDiagnostic, type VoiceFinishDiagnostic } from './providerDiagnostics.js';
import { accumulateLlmUsage, createProviderUsage, providerBudgetRefusal, usedProviderTokens, type AccumulatedLlmUsage, type VoiceProviderBudget, type VoiceProviderUsage } from './usage.js';

export type Providers = { stt: Stt; llm: Llm; tts: TtsSession | null };
type ToolMessage = Extract<Message, { role: 'tool' }>;
type TurnMediaScope = 'turn' | 'pendingSpeech';
type TurnMedia = Map<Message, {
  bytes: number;
  attachedTextBytes: number;
  imageTokens: number;
  queued: boolean;
  scope: TurnMediaScope | undefined;
}>;
type Output = { id: string; message: Extract<Message, { role: 'assistant' }>; segments: { endMs?: number; text: string }[] };
type Send = (type: string, fields?: object) => void;

function completedSpeechSegments(segments: Output['segments'], playedEndMs = Infinity): Output['segments'] {
  return segments.filter(segment => segment.endMs !== undefined && segment.endMs <= playedEndMs);
}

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
function readInputImage(part: Record<string, unknown>): VoiceInputImage {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(string(part.image_url));
  if (part.type !== 'input_image' || !match || !isCanonicalPaddedBase64(match[2]!)) throw new Error();
  return { type: 'image', mimeType: match[1]!, data: match[2]! };
}

function encodeToolArguments(call: ToolCall, nativeGemini: boolean): string {
  const { name, arguments: args } = call.function;
  if (!nativeGemini || name !== VOICE_ACTION_EXECUTE_TOOL_NAME) return args;
  try {
    const request = record(JSON.parse(args));
    if (request.actionId === 'computer.input') {
      return JSON.stringify({ ...request, input: { ...record(request.input), coordinateSpace: COMPUTER_NORMALIZED_COORDINATE_SPACE_V1 } });
    }
  } catch {
    // Let the client report malformed tool arguments through its normal path.
  }
  return args;
}

function readOrdinarySend(calls: readonly ToolCall[]): ToolCall | undefined {
  const [call] = calls;
  if (calls.length !== 1 || !call) return;
  const [send] = SESSION_MESSAGE_ACTION_SPECS;
  const action = decodeVoiceActionRequestForSpec(
    { t: call.function.name, args: call.function.arguments },
    materializeActionSpec(send),
  );
  if ('actionId' in action) {
    const reply = record(action.input).reply;
    if (reply === undefined || reply === 'none') return call;
  }
}

// {"messages":,"tools":} is 22 ASCII bytes; used for exact byte-length context budgeting.
const CONTEXT_ENVELOPE_OVERHEAD_BYTES = 22;

const hasContext = (item: Message) => item.role === 'tool' || Boolean(item.content ||
  (item.role === 'assistant' && item.tool_calls) || (item.role === 'user' && item.parts?.length));
const toBufferView = (bytes: Uint8Array): Buffer =>
  Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Whether an `output_modalities` value asks for text only; undefined when the event leaves it out. */
function readTextOutput(value: unknown): boolean | undefined {
  return Array.isArray(value) ? value.length === 1 && value[0] === 'text' : undefined;
}

export function openVoiceSession(socket: WebSocket, sessionId: string, purpose: HostedVoicePurpose, providers: Providers, limits: VoiceBridgeLimits, send: Send,
  stop: (code: HostedVoiceConversationStopCause, diagnostic?: VoiceDiagnostic) => void,
  usage: VoiceProviderUsage = createProviderUsage(), budget: VoiceProviderBudget = {},
  gemini?: { imageInput: boolean }) {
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
    const text = item.role === 'user' && item.parts ? { role: item.role, content: item.content } :
      item.role === 'tool' && item.image ? { ...item, image: undefined } : item;
    const size = Buffer.byteLength(JSON.stringify(text));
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
  let sttDetectsTurns = detectTurns;
  let interruptResponse = true;
  let active: {
    id: string; abort: AbortController; awaitingUsage: boolean; reserveInterruptedUsage: () => boolean;
    heldQuestion: Message | undefined; message: Output['message'];
  } | undefined;
  let playingResponseId: string | undefined;
  let stt: ReturnType<Stt> | undefined;
  let dictationLanguage: string | null | undefined;
  let input: { id: string; speaking: boolean; committed: boolean; requested: boolean; partial: string } | undefined;
  let heldQuestion: Message | undefined;
  const pendingTools = new Map<Message, {
    responseId: string; calls: ToolCall[]; results: Map<string, ToolMessage>; requested: boolean;
    ordinarySend: ToolCall | undefined; media: TurnMedia;
  }>();
  let closed = false;
  let responseReady = false;
  let responseRequested = false;
  let sessionTextOutput = false;
  let textOutputRequested = false;
  /** Words the client puts in Voice's mouth. The next reply says exactly these and asks no model. */
  let exactSpeech: Readonly<{ id: string; text: string }> | undefined;
  const requireUsage = budget.maxTokens !== undefined || budget.maxDollars !== undefined;
  let uncommittedAudioBytes = 0;
  let pendingContextBytes = 0;
  let pendingHistoryStart = 0; // First queued history item charged to pendingContextBytes.
  let turnMedia: TurnMedia = new Map();
  let latestPersonQuestion: Message | undefined;
  let replayedQuestion: Message | undefined;
  const personQuestions = new WeakSet<Message>();
  const admitMessage = createIngressBudget(limits.maxMessagesPerSecond, limits);
  const admitAudio = createIngressBudget(limits.maxAudioBytesPerSecond, limits);

  function trimHistory(fits: () => boolean, discard: (index: number) => void, firstProtectedIndex = Infinity): boolean {
    let start = 0;
    while (!fits()) {
      let next = start + 1;
      // Visual context and tool continuations belong to the question that preceded them.
      while (next < history.length && !personQuestions.has(history[next]!)) next++;
      if (next >= history.length || next > firstProtectedIndex) return false;
      for (let i = start; i < next; i++) discard(i);
      start = next;
    }
    if (start > 0) {
      const dropped = history.splice(0, start);
      pendingHistoryStart = Math.max(0, pendingHistoryStart - start);
      if (outputs.size > 0) {
        const droppedMessages = new Set(dropped);
        for (const [itemId, output] of outputs) if (droppedMessages.has(output.message)) outputs.delete(itemId);
      }
    }
    return true;
  }

  function queueContextMessage(message: Message, attachedTextBytes = 0, scope?: TurnMediaScope): boolean {
    const attached = message.role === 'user' ? message.parts : message.role === 'tool' ? message.image : undefined;
    const mediaBytes = attached === undefined ? 0 : Buffer.byteLength(JSON.stringify(attached)) + (
      message.role === 'user' ? ',"parts":'.length : ',"image":'.length
    );
    if (message.role !== 'tool') history.push(message);
    pendingContextBytes += messageJsonBytes(message) + 1 + mediaBytes;
    if (pendingContextBytes > limits.maxContextBytes) {
      // Text replay can fill the window between replies. Live responses, tools
      // and media still own their context until the normal reply path trims it.
      let retainedBytes = pendingContextBytes;
      const canTrim = message.role !== 'tool' && !active && pendingTools.size === 0 && !attached && turnMedia.size === 0;
      if (!canTrim || !trimHistory(() => retainedBytes <= limits.maxContextBytes, index => {
        if (index >= pendingHistoryStart) retainedBytes -= messageJsonBytes(history[index]!) + 1;
      })) {
        stop('voice_context_limit');
        return false;
      }
      pendingContextBytes = retainedBytes;
    }
    if (attached || scope) {
      let imageTokens = 0;
      for (const part of Array.isArray(attached) ? attached : attached ? [attached] : []) {
        if (part.type === 'image') imageTokens += geminiHighImageResolution.tokens;
      }
      turnMedia.set(message, { bytes: mediaBytes, attachedTextBytes, imageTokens, queued: true, scope });
    }
    return true;
  }

  function releaseTurnMedia(scope: TurnMediaScope = 'turn') {
    for (const [message, media] of turnMedia) {
      if (scope === 'pendingSpeech' && (!media.queued || media.scope !== scope)) continue;
      if (media.queued) pendingContextBytes -= media.bytes;
      if (message.role === 'tool') delete message.image;
      else if (message.role === 'user') delete message.parts;
      else {
        const previousBytes = media.queued ? messageJsonBytes(message) : 0;
        message.content = '';
        messageBytesCache.delete(message);
        if (media.queued) pendingContextBytes -= previousBytes - messageJsonBytes(message);
      }
      turnMedia.delete(message);
    }
    if (scope === 'turn') turnMedia = new Map();
  }

  function discardAudioInput() {
    const discarded = input;
    input = undefined;
    uncommittedAudioBytes = 0;
    stt?.close();
    stt = undefined;
    return discarded;
  }

  function settleEmptyResponse() {
    releaseTurnMedia('pendingSpeech');
    const id = randomUUID();
    send('response.created', { response: { id, status: 'in_progress' } });
    send('response.done', { response: { id, status: 'cancelled', output: [] } });
  }

  function beginPersonQuestion(message: Message, spoken = false) {
    heldQuestion = undefined;
    // A picture queued before the first spoken words still belongs to that question.
    if (!spoken || ![...turnMedia].every(([item, media]) => item.role === 'user' && media.queued)) {
      releaseTurnMedia();
    }
    latestPersonQuestion = message;
    const leadingPicture = [...turnMedia].find(([, media]) => media.scope === 'pendingSpeech')?.[0];
    personQuestions.add(leadingPicture ?? message);
  }

  function hasPersonQuestionAfter(anchorIndex: number): boolean {
    return latestPersonQuestion !== undefined && history.indexOf(latestPersonQuestion, anchorIndex + 1) !== -1;
  }

  function discardUnansweredHold() {
    const turn = active?.heldQuestion && active.id !== playingResponseId ? active : undefined;
    const question = heldQuestion ?? turn?.heldQuestion;
    if (!question) return;

    const index = history.indexOf(question);
    if (index >= pendingHistoryStart) pendingContextBytes -= messageJsonBytes(question) + 1;
    else if (index >= 0) pendingHistoryStart--;
    if (index >= 0) history.splice(index, 1);
    if (latestPersonQuestion === question) latestPersonQuestion = undefined;
    if (heldQuestion) {
      heldQuestion = undefined;
      responseReady = false;
      responseRequested = false;
    } else if (turn) {
      turn.message.content = '';
      messageBytesCache.delete(turn.message);
    }
  }

  function cancel(responseId?: string, includeQueued = false) {
    if (!responseId || responseId === active?.id) exactSpeech = undefined;
    const id = active?.id ?? playingResponseId;
    // A client barge-in cancels the previous reply while unrequested input finishes.
    if (includeQueued && !responseId) {
      if (input?.committed && (input.requested || !id)) {
        if (discardAudioInput()?.requested) settleEmptyResponse();
      } else if (!input) {
        discardUnansweredHold();
      }
    }
    const turnId = active?.id ?? [...pendingTools.values()].find(group => group.media === turnMedia)?.responseId;
    if (responseId ? responseId === turnId : turnId !== undefined || includeQueued) releaseTurnMedia();
    if (!id || (responseId && responseId !== id)) return;
    active?.reserveInterruptedUsage();
    const abort = active?.abort;
    active = undefined;
    playingResponseId = undefined;
    abort?.abort();
    send('output_audio_buffer.cleared', { response_id: id });
    if (abort) send('response.done', { response: { id, status: 'cancelled', output: [] } });
  }

  function toolResult(call: ToolCall, content: string): ToolMessage {
    return {
      role: 'tool', tool_call_id: call.id, content,
      ...(gemini ? { name: call.function.name } : {}),
      ...(call.providerId === undefined ? {} : { providerId: call.providerId }),
    };
  }

  async function respond(onNoInput?: () => void) {
    const { tts } = providers;
    if (!tts || closed) return;
    const refusal = providerBudgetRefusal(usage, budget);
    if (refusal) return stop(refusal);
    let continuationResults: Map<Message, ToolMessage> | undefined;
    let exactBeforeTool: Message | undefined;
    // Keep an outstanding send paired with a tool result in this model request.
    // The real receipt is inserted into history when the tool group settles.
    const runningResults = new Map<Message, ToolMessage>();
    for (const [anchor, group] of pendingTools) {
      const historyIndex = history.indexOf(anchor) + 1;
      const freshQuestion = hasPersonQuestionAfter(historyIndex - 1);
      const complete = group.results.size === group.calls.length;
      if (!complete) {
        if (freshQuestion && group.ordinarySend) {
          runningResults.set(anchor, toolResult(group.ordinarySend, 'Still running.'));
          group.requested = false;
          continue;
        }
        if (exactSpeech) {
          exactBeforeTool = anchor;
          continue;
        }
        group.requested = true;
        return;
      }
      if (active) {
        responseRequested = true;
        return;
      }
      const toolMessages = group.calls.map(call => group.results.get(call.id)!);
      if (toolMessages.length === 1) {
        const result = toolMessages[0]!;
        let awaitingReply = false;
        try {
          awaitingReply = record(JSON.parse(result.content)).status === VOICE_REALTIME_AWAITING_SESSION_REPLY;
        } catch { /* Ordinary tool outputs do not have to be JSON. */ }
        if (awaitingReply) {
          // The wait guidance applies to this continuation. Keep the tool pair in history
          // as an observation of what was known at the time.
          const historical = { ...result, content: 'No Session delivery receipt or reply was available at this point.' };
          toolMessages[0] = historical;
          const media = turnMedia.get(result);
          if (media) {
            turnMedia.delete(result);
            turnMedia.set(historical, media);
          }
          if (!freshQuestion) (continuationResults ??= new Map()).set(historical, result);
        }
      }
      // The client decides whether to request a reply to the settled result.
      responseReady = true;
      history.splice(historyIndex, 0, ...toolMessages);
      pendingTools.delete(anchor);
    }
    if (!responseReady && !exactSpeech) {
      if (!active) onNoInput?.();
      return;
    }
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
    let mediaBytes = 0;
    let attachedTextBytes = 0;
    let imageTokens = 0;
    let firstMediaIndex = Infinity;
    for (let i = 0; i < history.length; i++) {
      const item = history[i]!;
      const media = turnMedia.get(item);
      if (media) {
        mediaBytes += media.bytes;
        attachedTextBytes += media.attachedTextBytes;
        imageTokens += media.imageTokens;
        firstMediaIndex = Math.min(firstMediaIndex, i);
      }
      if (pendingTools.has(item)) firstMediaIndex = Math.min(firstMediaIndex, i);
      const runningResult = runningResults.get(item);
      const included = (runningResult !== undefined || !pendingTools.has(item)) && hasContext(item);
      itemHasContext[i] = included;
      if (included) {
        const size = messageJsonBytes(continuationResults?.get(item) ?? item) + (runningResult ? messageJsonBytes(runningResult) : 0);
        itemBytes[i] = size;
        contextCount += runningResult ? 2 : 1;
        contextBytesSum += size;
      } else {
        itemBytes[i] = 0;
      }
    }
    let inputTokens = 0;
    let fitsContext = true;
    const trimmed = trimHistory(() => {
      const totalCount = contextCount + (hasSystem ? 1 : 0);
      const totalSum = contextBytesSum + systemBytes;
      const messagesBytes = totalCount === 0 ? 2 : 2 + totalSum + (totalCount - 1);
      inputTokens = (totalCount === 0 ? 0 : Math.ceil((messagesBytes + attachedTextBytes) / 4)) + toolTokens + imageTokens;
      fitsContext = CONTEXT_ENVELOPE_OVERHEAD_BYTES + messagesBytes + mediaBytes + serializedToolsBytes <= limits.maxContextBytes;
      return Boolean(exactSpeech) || (fitsContext && inputTokens < remainingTokens);
    }, index => {
      if (itemHasContext[index]) {
        contextCount -= 1;
        contextBytesSum -= itemBytes[index]!;
      }
    }, firstMediaIndex);
    if (!trimmed) return stop(fitsContext ? 'voice_provider_token_limit' : 'voice_context_limit');
    const hasMedia = !exactSpeech && imageTokens > 0;
    const projectedMediaRefusal = () => hasMedia
      ? providerBudgetRefusal({ ...usage, inputTokens: usage.inputTokens + inputTokens }, budget)
      : undefined;
    const mediaRefusal = projectedMediaRefusal();
    if (mediaRefusal) return stop(mediaRefusal);
    const messages: Message[] = [];
    for (const item of history) {
      const runningResult = runningResults.get(item);
      if (runningResult) messages.push(item, runningResult);
      else if (!pendingTools.has(item) && hasContext(item)) messages.push(continuationResults?.get(item) ?? item);
    }
    if (hasSystem) messages.unshift({ role: 'system', content: session.instructions });
    responseReady = false;
    responseRequested = false;
    const responseMedia = turnMedia;
    for (const media of responseMedia.values()) media.queued = false;
    const exact = exactSpeech;
    exactSpeech = undefined;
    const textOnly = textOutputRequested && !exact;
    textOutputRequested = sessionTextOutput;

    const id = randomUUID();
    const item_id = exact?.id ?? randomUUID();
    const abort = new AbortController();
    const { signal } = abort;
    const outputTokens = Math.min(limits.maxLlmOutputTokens, remainingTokens - inputTokens);
    let turnUsage: AccumulatedLlmUsage = { input: 0, output: 0, cached: 0 };
    let streaming = !exact;
    const message: Output['message'] = { role: 'assistant', content: '' };
    const turn = {
      id, abort, awaitingUsage: !exact, message, heldQuestion: exact ? undefined : heldQuestion,
      reserveInterruptedUsage() {
        if (!streaming) return false;
        // Providers may omit the final usage frame when an active stream is aborted.
        // Account for the prompt and authorized output separately from reported usage.
        usage.interruptedInputTokens = (usage.interruptedInputTokens ?? 0) + Math.max(0, inputTokens - turnUsage.input);
        usage.interruptedOutputTokens = (usage.interruptedOutputTokens ?? 0) + Math.max(0, outputTokens - turnUsage.output);
        return true;
      },
    };
    if (!exact) heldQuestion = undefined;
    active = turn;
    const fields = { response_id: id, item_id, output_index: 0, content_index: 0 };
    const chunker = createStreamingSpeechTextChunker({ firstClauseTargetChars: 1 });
    const segments: Output['segments'] = [];
    let calls: ToolCall[] = [];
    let providerParts: Output['message']['providerParts'];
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
        const startBytes = bytes;
        const segment: Output['segments'][number] = { text: transcript };
        send('response.output_audio_transcript.delta', { ...fields, delta: transcript });
        for await (const pcm of tts.synthesize(text, signal)) {
          if (signal.aborted) break;
          if (pcm.byteLength === 0) continue;
          if (bytes === startBytes) segments.push(segment);
          bytes += pcm.byteLength;
          playingResponseId = id;
          send('response.output_audio.delta', { ...fields, delta: toBufferView(pcm).toString('base64') });
        }
        // Only a completed synthesis tells us where the whole text segment ends.
        if (!signal.aborted && bytes > startBytes) segment.endMs = bytes / 48;
      }).catch(error => {
        if (signal.aborted) return;
        if (error instanceof TtsProviderRejection) return stop(error.code, { status: error.status });
        // Fail this response, while letting the model finish reporting its usage.
        audioFailure = error;
      });
    };
    const queueSpeech = (text: string) => {
      // Give each known sentence its own PCM end so a playback cursor can retain it.
      let end = 0;
      for (const sentence of segmentSentencesForSynthesis(text)) {
        const batches = sentence.length <= synthesisInputLimits.maxInputCharacters
          ? [sentence]
          : batchSpeechTextForSynthesis(sentence, synthesisInputLimits);
        for (const batch of batches) {
          const start = text.indexOf(batch, end);
          queue(batch, end > 0 && start === end);
          end = start + batch.length;
        }
      }
    };

    if (!textOnly) outputs.set(item_id, { id, message, segments });
    const output = { type: 'message', id: item_id, role: 'assistant', content: [{ type: textOnly ? 'output_text' : 'output_audio' }] };
    // Words said while a tool runs stand before its call: the results follow the call, and the request must end with them.
    if (exactBeforeTool) history.splice(history.indexOf(exactBeforeTool), 0, message);
    else history.push(message);
    const toolResultsIndex = history.length;
    pendingContextBytes = 0;
    pendingHistoryStart = toolResultsIndex;
    send('response.created', { response: { id, status: 'in_progress' } });
    send('response.output_item.added', { response_id: id, output_index: 0, item: output });
    try {
      if (exact) chunker.push(exact.text).forEach(queueSpeech);
      // The model sometimes ends a reply without a word or a tool call. The person would wait in silence, so ask it once more.
      let answered = false;
      let finish = 'unknown';
      let finishDiagnostic: VoiceFinishDiagnostic | undefined;
      const finishedSilently = () => continuationResults !== undefined && !answered && finish.split(' ', 1)[0]?.toLowerCase() === 'stop';
      for (let attempt = 1; !exact && !signal.aborted; attempt += 1) {
        if (usage.modelRequestCount !== undefined) usage.modelRequestCount += 1;
        for await (const event of providers.llm(messages, session.tools, signal, outputTokens)) {
          if (signal.aborted) break;
          if ('text' in event && event.text.trim() || 'calls' in event && event.calls.length) answered = true;
          if ('usage' in event) {
            const value = accumulateLlmUsage(usage, turnUsage, event.usage);
            if (!value) {
              usage.llmUsageIncomplete = true;
              if (requireUsage) {
                streaming = false;
                return stop('voice_provider_usage_unavailable');
              }
              continue;
            }
            turnUsage = value;
            turn.awaitingUsage = event.usage.output === undefined
              || (imageTokens > 0 && !value.imageInputTokens);
            const refusal = providerBudgetRefusal(usage, budget);
            if (refusal) return stop(refusal);
          }
          if ('text' in event && textOnly) {
            message.content += event.text;
            send('response.output_text.delta', { ...fields, delta: event.text });
          } else if ('text' in event) {
            const text = event.text.slice(0, ttsCharsRemaining);
            const truncated = text.length < event.text.length;
            if (truncated) incomplete = 'max_speech_characters';
            ttsCharsRemaining -= text.length;
            chunker.push(truncated ? text.replace(/[\uD800-\uDBFF]$/, '') : text).forEach(queueSpeech);
          }
          if ('calls' in event) {
            calls = event.calls;
            providerParts = event.providerParts;
          }
          if ('incomplete' in event) incomplete = event.incomplete;
          if ('finish' in event) {
            finish = event.finish;
            finishDiagnostic = event.diagnostic;
          }
        }
        if (answered || finishedSilently() || attempt === 2 || incomplete || signal.aborted || turn.awaitingUsage
          || (hasMedia && responseMedia !== turnMedia) || providerBudgetRefusal(usage, budget)
          || (budget.maxTokens !== undefined && usedProviderTokens(usage) + inputTokens + outputTokens > budget.maxTokens)) break;
        const mediaRefusal = projectedMediaRefusal();
        if (mediaRefusal) {
          streaming = false;
          return stop(mediaRefusal);
        }
        turnUsage = { input: 0, output: 0, cached: 0 };
        turn.awaitingUsage = true;
      }
      streaming = false;
      if (turn.awaitingUsage && !signal.aborted) {
        usage.llmUsageIncomplete = true;
        if (requireUsage) return stop('voice_provider_usage_unavailable');
      }
      if (signal.aborted || active !== turn) return;
      if (!exact && !answered && !incomplete && !finishedSilently()) {
        throw new VoiceUpstreamError('voice_upstream_failed', { finish: finishDiagnostic ?? null });
      }
      if (incomplete) calls = [];
      if (calls.length) {
        const allowed = new Set(session.tools.map(tool => tool.function.name));
        if (calls.some(call => !allowed.has(call.function.name)) || new Set(calls.map(call => call.id)).size !== calls.length) {
          throw new VoiceUpstreamError('voice_upstream_invalid_tool_call');
        }
        // The model stream is settled. Abort any optional speech still in
        // flight and bind the complete tool group before publishing it.
        abort.abort();
        message.tool_calls = calls;
        if (providerParts) {
          let speechState: VoiceSpeechTextState | null = null;
          message.providerParts = textOnly ? providerParts : providerParts.map(part => {
            if (part.thought || typeof part.text !== 'string' || !part.text) return part;
            const spoken = normalizeVoiceSpeechTextChunk(part.text, speechState);
            speechState = spoken.state;
            return { ...part, text: spoken.text };
          });
        }
        pendingTools.set(message, {
          responseId: id, calls, results: new Map(), requested: false,
          ordinarySend: readOrdinarySend(calls), media: responseMedia,
        });
        active = undefined;
      } else if (!textOnly) {
        chunker.flush().forEach(queueSpeech);
        await audio;
        if (audioFailure) throw audioFailure;
        if (signal.aborted || active !== turn) return;
        if (bytes === 0 && !incomplete && !finishedSilently()) throw new Error('voice_upstream_failed');
      }
      if (!textOnly) {
        message.content = exact?.text ?? completedSpeechSegments(segments).map(segment => segment.text).join('');
      }
      messageBytesCache.delete(message);
      const content = textOnly
        ? (message.content ? { type: 'output_text', text: message.content } : null)
        : (bytes ? { type: 'output_audio', transcript: message.content } : null);
      const toolItems = calls.map(call => ({
        type: 'function_call', id: randomUUID(), call_id: call.id, name: call.function.name, arguments: encodeToolArguments(call, gemini !== undefined),
      }));
      toolItems.forEach((item, index) => {
        send('response.function_call_arguments.done', {
          response_id: id, item_id: item.id, output_index: index + Number(content !== null),
          call_id: item.call_id, name: item.name, arguments: item.arguments,
        });
      });
      if (textOnly && content) send('response.output_text.done', { ...fields, text: message.content });
      if (bytes) send('response.output_audio_transcript.done', { ...fields, transcript: message.content });
      const outcome = incomplete
        ? { status: 'incomplete', status_details: { type: 'incomplete', reason: incomplete } }
        : { status: 'completed' };
      send('response.done', { response: { id, ...outcome, output: [
        ...(content ? [{ ...output, content: [content] }] : []), ...toolItems,
      ] } });
    } catch (error) {
      if (active?.id === id) {
        // Ending the call counts the refused reply.
        if (error instanceof LlmProviderRejection) return stop(error.code, { status: error.status });
        // Count an interrupted reply at its authorized size.
        turn.reserveInterruptedUsage();
        streaming = false;
        const failure = error instanceof VoiceUpstreamError ? error : undefined;
        warnVoiceBridge('reply failed', failure?.code ?? 'voice_upstream_failed', failure?.diagnostic);
        abort.abort();
        // The client lets the model answer instead.
        if (exact) responseReady = true;
        send('response.done', { response: { id, status: 'failed', output: [], status_details: { error: { code: 'voice_upstream_failed' } } } });
      }
    } finally {
      if (active === turn) {
        active = undefined;
        // A picture of this turn still belongs to the reply after its tools.
        if (!exactBeforeTool && responseMedia === turnMedia) releaseTurnMedia();
      }
      if (responseRequested) void respond();
    }
  }

  function onStt(event: SttEvent) {
    if (closed) return;
    if (event.type === 'error') {
      warnVoiceBridge('speech recognition failed', 'voice_stt_failed', event.diagnostic);
      const failed = discardAudioInput();
      if (failed) {
        send('conversation.item.input_audio_transcription.failed', { item_id: failed.id, error: { code: 'voice_stt_failed' } });
        if (failed.requested) settleEmptyResponse();
        else releaseTurnMedia('pendingSpeech');
      }
      return;
    }
    if (!input) return;
    const item_id = input.id;
    // Deepgram can transcribe a short utterance without reporting its start. The client answers only between these edges.
    if (detectTurns && !input.speaking && !input.committed && (event.type === 'start' || event.text)) {
      input.speaking = true;
      send('input_audio_buffer.speech_started', { item_id });
      if (interruptResponse) cancel();
    }
    if (event.type === 'start') return;
    if (event.type === 'partial') {
      // Interim hypotheses can revise words. The append-only ladder can reconcile a revision at completion.
      if (event.text.startsWith(input.partial) && event.text.length > input.partial.length) {
        send('conversation.item.input_audio_transcription.delta', { item_id, delta: event.text.slice(input.partial.length) });
        input.partial = event.text;
      }
    } else if (detectTurns || input.committed) {
      const { requested, committed, speaking } = input;
      if (!event.text && !speaking && !committed && !input.partial) return;
      input = undefined;
      uncommittedAudioBytes = 0;
      if (!committed) send('input_audio_buffer.committed', { item_id });
      send('conversation.item.input_audio_transcription.completed', { item_id, transcript: event.text });
      // Hosted has the final at this endpoint. Let client turn admission use it before asking for a reply.
      if (speaking) send('input_audio_buffer.speech_stopped', { item_id });
      if (dictation) {
        stt?.close();
        stt = undefined;
        return;
      }
      if (!event.text) {
        releaseTurnMedia('pendingSpeech');
        if (requested) void respond(settleEmptyResponse);
        return;
      }
      const message = { role: 'user', content: event.text } as const;
      beginPersonQuestion(message, true);
      if (!queueContextMessage(message)) return;
      if (committed && !detectTurns) heldQuestion = message;
      responseReady = true;
      if (autoResponse || requested) void respond();
    }
  }

  socket.on('message', data => {
    if (closed) return;
    let event: Record<string, unknown> | undefined;
    try {
      event = record(JSON.parse(data.toString()));
    } catch {
      // Malformed frames still use the ordinary message budget.
    }
    const item = record(event?.item);
    const messageParts = !dictation && event?.type === 'conversation.item.create'
      && item.type === 'message' && (item.role === 'user' || item.role === 'system' || item.role === 'assistant')
      && Array.isArray(item.content) ? item.content.map(record) : undefined;
    const clientEventId = string(event?.event_id);
    const sendInputError = (code: string) => send('error', { error: { code, ...(clientEventId && { event_id: clientEventId }) } });
    const textOnlyItem = messageParts?.every(part =>
      (part.type === 'input_text' || part.type === 'output_text') && typeof part.text === 'string'
    ) && messageParts.some(part => part.text !== '');
    if (!textOnlyItem && !admitMessage(1)) return stop('voice_message_rate_limit');
    try {
      if (!event) throw new Error();
      if (dictation) {
        switch (event.type) {
          case 'session.update': {
            const audioInput = record(record(record(event.session).audio).input);
            const language = record(audioInput.transcription).language;
            if (language !== undefined) {
              if (stt || input) return sendInputError('voice_invalid_event');
              dictationLanguage = language === null ? undefined
                : (typeof language === 'string' ? providers.stt.resolveLanguage?.(language) : undefined) ?? null;
              if (dictationLanguage === null) return sendInputError('stt_language_unavailable');
            }
            send('session.updated', { session });
            return;
          }
          case 'response.cancel':
            event.type = 'input_audio_buffer.clear';
            break;
          case 'input_audio_buffer.append':
          case 'input_audio_buffer.commit':
            if (dictationLanguage === null) return;
            break;
          case 'input_audio_buffer.clear':
            break;
          default:
            throw new Error();
        }
      }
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
          sessionTextOutput = readTextOutput(update.output_modalities) ?? sessionTextOutput;
          textOutputRequested = sessionTextOutput;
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
          const bufferedBytes = stt?.bufferedBytes?.() ?? 0;
          if (Math.max(bufferedBytes, uncommittedAudioBytes) + pcm.length > limits.maxBufferedAudioBytes) {
            return stop('voice_audio_buffer_limit');
          }
          // Automatic turns can stream silence indefinitely. Only an open turn
          // retains an uncommitted budget after the STT transport drains.
          // A dictation is one long turn: its lease ends it, not its length.
          if (!dictation && (!detectTurns || input?.speaking || input?.partial || input?.committed)) uncommittedAudioBytes += pcm.length;
          usage.sttAudioBytes += pcm.length;
          const refusal = providerBudgetRefusal(usage, budget);
          if (refusal) {
            usage.sttAudioBytes -= pcm.length;
            return stop(refusal);
          }
          if (!input && sttDetectsTurns !== detectTurns) {
            // The last turn was still open when its detection changed. A new turn needs the new kind.
            stt?.close();
            stt = undefined;
          }
          input ??= { id: randomUUID(), speaking: false, committed: false, requested: false, partial: '' };
          stt ??= providers.stt(onStt, {
            detectTurns: sttDetectsTurns = detectTurns,
            finishOnCommit: dictation,
            ...(typeof dictationLanguage === 'string' ? { language: dictationLanguage } : {}),
          });
          stt.append(pcm);
          break;
        }
        case 'input_audio_buffer.commit':
          // A new audio turn needs its own input. Keep replayed text as history.
          if (!input?.committed && !responseRequested) responseReady = false;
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
          discardAudioInput();
          releaseTurnMedia('pendingSpeech');
          send('input_audio_buffer.cleared');
          break;
        case 'conversation.item.create': {
          if (item.type === 'function_call_output') {
            const callId = string(item.call_id);
            const group = [...pendingTools.values()].find(group => group.calls.some(call => call.id === callId));
            const call = group?.calls.find(candidate => candidate.id === callId);
            if (!group || !call || typeof item.output !== 'string') throw new Error();
            if (group.results.has(callId)) break;
            const message = toolResult(call, item.output);
            if (item.image !== undefined && group.media === turnMedia) {
              if (!gemini?.imageInput) {
                send('error', { error: { code: 'voice_image_input_unavailable' } });
                return;
              }
              message.image = readInputImage(record(item.image));
              // Only the newest picture shows what the tools act on. Keeping every step's picture would fill the call.
              for (const [earlier, media] of turnMedia) {
                if (earlier.role !== 'tool' || media.queued) continue;
                delete earlier.image;
                turnMedia.delete(earlier);
              }
            }
            if (!queueContextMessage(message)) return;
            group.results.set(callId, message);
            if (group.requested) void respond();
          } else if (messageParts) {
            const parts = messageParts;
            const firstImage = parts.findIndex(part => part.type === 'input_image');
            const hasImage = firstImage !== -1;
            if (hasImage && (item.role !== 'user' || !gemini?.imageInput)) {
              sendInputError('voice_image_input_unavailable');
              return;
            }
            if (parts.some(part => part.type === 'input_audio')) {
              sendInputError('voice_audio_input_unavailable');
              return;
            }
            const continuation = item.happier_continuation === true;
            const replayed = item.status === 'completed' && !hasImage;
            const freshQuestion = item.role === 'user' && firstImage !== 0 && !continuation && !replayed;
            if (hasImage && (active || [...pendingTools].some(([anchor, group]) =>
              group.results.size !== group.calls.length
              && (!group.ordinarySend || (!freshQuestion && !hasPersonQuestionAfter(history.indexOf(anchor)))),
            ))) {
              sendInputError('voice_image_turn_started');
              return;
            }
            const spokenParts = firstImage < 0 ? parts : parts.slice(0, firstImage);
            const content = spokenParts.map(part => string(part.text)).filter(Boolean).join(' ');
            if (!content && !hasImage) throw new Error();
            const message: Message = item.role === 'system' ? { role: gemini ? 'context' : 'system', content }
              : item.role === 'assistant' ? { role: 'assistant', content } : { role: 'user', content };
            let attachedTextBytes = 0;
            if (message.role === 'user' && hasImage) {
              message.parts = parts.flatMap<VoiceInputPart>((part, index) => {
                if (part.type === 'input_image') return [readInputImage(part)];
                const text = string(part.text);
                // Earlier text is already represented by the retained message content.
                if (text && firstImage >= 0 && index > firstImage) attachedTextBytes += Buffer.byteLength(JSON.stringify(text)) - 2;
                return text ? [{ type: 'text', text }] : [];
              });
            }
            if (freshQuestion) beginPersonQuestion(message);
            // Replayed questions still mark whole exchanges for history trimming.
            else if (replayed && message.role === 'user') personQuestions.add(message);
            // A leading picture for speech needs the question's words before it can earn a response.
            const pendingSpeech = hasImage && !content && !continuation;
            const scope = pendingSpeech ? 'pendingSpeech' : item.role === 'system' && continuation ? 'turn' : undefined;
            if (!queueContextMessage(message, attachedTextBytes, scope)) return;
            if (message.role === 'user') {
              if (replayed && item.id === hostedVoiceReplayQuestionItemId) replayedQuestion = message;
              if (!replayed && !pendingSpeech) responseReady = true;
            }
            if (hasImage && clientEventId) send('conversation.item.created', { client_event_id: clientEventId });
          } else if (item.type === 'force_message' && providers.tts && !dictation) {
            const text = Array.isArray(item.content) ? item.content.map(part => string(record(part).text)).join('') : '';
            const id = string(item.id);
            if (!id || !text) throw new Error();
            exactSpeech = { id, text };
            void respond();
          } else throw new Error();
          break;
        }
        case 'conversation.image.clear':
          releaseTurnMedia();
          break;
        case 'response.create': {
          const response = record(event.response);
          const inputReference = Array.isArray(response.input) && response.input.length === 1 ? record(response.input[0]) : {};
          if (inputReference.type === 'item_reference' && inputReference.id === hostedVoiceReplayQuestionItemId
            && replayedQuestion && history.includes(replayedQuestion)) {
            beginPersonQuestion(replayedQuestion, true);
            replayedQuestion = undefined;
            responseReady = true;
          }
          textOutputRequested = readTextOutput(response.output_modalities) ?? sessionTextOutput;
          if (input?.committed) input.requested = true;
          else void respond(settleEmptyResponse);
          break;
        }
        case 'response.cancel':
          cancel(string(event.response_id), true);
          break;
        case 'output_audio_buffer.clear':
          send('output_audio_buffer.cleared');
          break;
        case 'conversation.item.truncate': {
          const output = outputs.get(string(event.item_id));
          const endMs = event.audio_end_ms;
          if (!output || typeof endMs !== 'number' || !Number.isInteger(endMs) || endMs < 0 || event.content_index !== 0) throw new Error();
          if (active?.id === output.id) cancel(output.id);
          output.segments = completedSpeechSegments(output.segments, endMs);
          output.message.content = output.segments.map(segment => segment.text).join('');
          messageBytesCache.delete(output.message);
          send('conversation.item.truncated', {
            item_id: event.item_id, content_index: 0, audio_end_ms: endMs, transcript: output.message.content,
          });
          break;
        }
        default:
          throw new Error();
      }
    } catch {
      sendInputError('voice_invalid_event');
    }
  });

  send('session.created', { session: { ...session, ...(gemini?.imageInput ? { happier_image_tool_results: true } : {}),
    ...(providers.tts && !dictation ? { happier_exact_speech: true } : {}) } });
  const initialRefusal = providerBudgetRefusal(usage, budget);
  if (initialRefusal) stop(initialRefusal);
  return dispose;

  function dispose() {
    if (closed) return;
    closed = true;
    if (active && !active.reserveInterruptedUsage() && active.awaitingUsage) {
      usage.llmUsageIncomplete = true;
    }
    active?.abort.abort();
    active = undefined;
    releaseTurnMedia();
    providers.tts?.close?.();
    stt?.close();
  }
}
