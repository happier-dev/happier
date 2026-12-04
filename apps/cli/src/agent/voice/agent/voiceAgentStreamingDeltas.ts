import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { fitVoiceAgentOutputTextV1, ingestVoiceAgentOutputEventV1, resolveVoiceAgentOutputSpeechSegmentLength } from '@happier-dev/protocol/voice/outputEvents';
import type { VoiceAgentOutputTurnV1 } from '@happier-dev/protocol';

type VoiceOutputDeltaEvent = Readonly<{
  t: 'voice_output';
  output: Readonly<{
    v: 1;
    kind: 'speech_segment';
    turnId: string;
    seq: number;
    segmentId: string;
    text: string;
  }>;
}>;

type VoiceStreamingOutputState = Readonly<{
  done: boolean;
  outputSpeechBuffer: string;
  outputSpeechText: string;
  outputBudget: VoiceAgentOutputTurnV1;
  outputIncomplete: boolean;
  targetChars?: number;
  events: unknown[];
  id: string;
  outputSeq: number;
  outputSegmentIndex: number;
  onEventsChanged?: () => void;
  trace?: import('@/daemon/voiceDiagnostics/voiceLatencyTrace').VoiceLatencyTrace;
}>;

type VoiceStreamingOutputPatch = (next: Readonly<{
  outputSpeechBuffer?: string;
  outputSpeechText?: string;
  outputBudget?: VoiceAgentOutputTurnV1;
  outputIncomplete?: boolean;
  outputSeq?: number;
  outputSegmentIndex?: number;
}>) => void;

function appendSpeechText(stream: VoiceStreamingOutputState, patch: VoiceStreamingOutputPatch, text: string): void {
  if (stream.outputIncomplete) return;
  patch({ outputSpeechBuffer: `${stream.outputSpeechBuffer}${text}` });
}

export function flushVoiceAgentStreamingSpeech(
  stream: VoiceStreamingOutputState,
  patch: VoiceStreamingOutputPatch,
  force = false,
): void {
  while (stream.outputSpeechBuffer) {
    const segmentLength = resolveVoiceAgentOutputSpeechSegmentLength(stream.outputSpeechBuffer, { force, firstSegment: stream.outputSegmentIndex === 0, targetChars: stream.targetChars });
    if (segmentLength === 0) return;
    const candidateText = stream.outputSpeechBuffer.slice(0, segmentLength);
    patch({ outputSpeechBuffer: stream.outputSpeechBuffer.slice(segmentLength) });
    publishVoiceAgentSpeechSegment(stream, patch, candidateText);
  }
}

/** Admit speech from either a native snapshot or the shared direct-stream chunker. */
export function publishVoiceAgentSpeechSegment(
  stream: VoiceStreamingOutputState,
  patch: VoiceStreamingOutputPatch,
  candidateText: string,
  separator = '',
): void {
    if (stream.done || stream.outputIncomplete) return;
    const prefix = stream.outputSpeechText ? stream.outputSpeechText + separator : '';
    const candidate = {
      v: 1,
      kind: 'speech_segment',
      turnId: stream.id,
      seq: stream.outputSeq,
      segmentId: `${stream.id}:segment:${stream.outputSegmentIndex}`,
      text: candidateText,
    } satisfies VoiceOutputDeltaEvent['output'];
    const text = fitVoiceAgentOutputTextV1(stream.outputBudget, candidate, prefix);
    const incomplete = text.length < candidateText.length;
    if (!text) {
      patch({ outputSpeechBuffer: '', outputIncomplete: true });
      return;
    }
    // The stream is read from other devices; registered secrets are masked as it is written.
    const output = { ...candidate, text: redactTranscriptSecrets(text) };
    stream.events.push({ t: 'voice_output', output } satisfies VoiceOutputDeltaEvent);
    if (stream.outputSegmentIndex === 0) stream.trace?.({ phase: 'first_speakable_segment' });
    patch({
      ...(incomplete ? { outputSpeechBuffer: '' } : {}),
      outputSpeechText: prefix + text,
      outputBudget: ingestVoiceAgentOutputEventV1(stream.outputBudget, output).state,
      outputIncomplete: incomplete,
      outputSeq: stream.outputSeq + 1,
      outputSegmentIndex: stream.outputSegmentIndex + 1,
    });
    stream.onEventsChanged?.();
}

export function finalizeVoiceAgentStreamingSpeech(
  stream: VoiceStreamingOutputState,
  patch: VoiceStreamingOutputPatch,
): void {
  flushVoiceAgentStreamingSpeech(stream, patch, true);
}

export function ingestVoiceAgentStreamingDelta(
  stream: VoiceStreamingOutputState,
  patch: VoiceStreamingOutputPatch,
  textDelta: string,
): void {
  if (stream.done) return;
  appendSpeechText(stream, patch, textDelta);
  flushVoiceAgentStreamingSpeech(stream, patch);
}
