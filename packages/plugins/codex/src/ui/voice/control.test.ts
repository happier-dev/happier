import { describe, expect, it } from 'vitest';
import { VoiceTranscriptCanonicalEventV1Schema } from '@happier-dev/protocol';

import { createCodexV3ControlDecoder, encodeCodexV3ContextUpdate } from './control.js';

function asAttemptDecoder(
  decoder: ReturnType<typeof createCodexV3ControlDecoder>,
): ReturnType<typeof createCodexV3ControlDecoder> & Readonly<{
  markStarted(): void;
  finalize(): void;
}> {
  return decoder as ReturnType<typeof createCodexV3ControlDecoder> & Readonly<{
    markStarted(): void;
    finalize(): void;
  }>;
}

describe('Codex V3 oai-events decoder', () => {
  it('preserves Unicode context through the pinned native 500-byte append chunks', () => {
    // openai/codex d91294c... methods_frameless_bidi.rs chunks native append
    // text to 500 UTF-8 bytes without splitting a character.
    const text = `${'x'.repeat(480)}😀${'界'.repeat(180)}`;
    const chunks = [`[Context update]\n${'x'.repeat(480)}`, `😀${'界'.repeat(165)}`, '界'.repeat(15)];
    expect(encodeCodexV3ContextUpdate(text)).toEqual(chunks.map((chunk) => ({
      type: 'session.context.append',
      content: [{ type: 'input_text', text: chunk }],
    })));
    expect(chunks.join('')).toBe(`[Context update]\n${text}`);
    expect(chunks.map((chunk) => new TextEncoder().encode(chunk).byteLength))
      .toEqual([497, 499, 45]);
  });

  it('maps a pinned authoritative final to one attempt-namespaced positive revision', () => {
    const decode = createCodexV3ControlDecoder({ attemptId: 12 });

    const decoded = decode({
      type: 'turn.done',
      turn: {
        id: 'turn-opaque-1',
        role: 'assistant',
        transcript: '  Finished.\n',
      },
    });
    expect(decoded).toEqual([
      {
        type: 'transcript',
        event: {
          type: 'voice.transcript.final',
          v: 1,
          epoch: 1,
          sequence: 1,
          revision: 1,
          eventId: 'codex-v3:12:turn-opaque-1:final',
          itemId: 'codex-v3:12:turn-opaque-1',
          role: 'assistant',
          text: '  Finished.\n',
          provenance: 'live',
        },
      },
    ]);
    expect(VoiceTranscriptCanonicalEventV1Schema.safeParse(
      decoded[0]?.type === 'transcript' ? decoded[0].event : null,
    ).success).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['whitespace-only', ' \t\n'],
  ])('rejects a %s authoritative final without suppressing attempt unavailability', (_label, transcript) => {
    const diagnostics: string[] = [];
    const attempt = asAttemptDecoder(createCodexV3ControlDecoder({
      attemptId: 13,
      diagnostic: (code) => diagnostics.push(code),
    }));
    const final = {
      type: 'turn.done',
      turn: {
        id: 'turn-empty-final',
        role: 'assistant',
        transcript,
      },
    } as const;

    attempt.markStarted();
    expect(attempt(final)).toEqual([]);
    expect(attempt(final)).toEqual([]);
    attempt.finalize();

    expect(diagnostics).toEqual([
      'codex_v3_malformed_turn_done',
      'codex_v3_conversational_transcript_unavailable',
    ]);
  });

  it('makes a duplicate authoritative final inert', () => {
    const decode = createCodexV3ControlDecoder({ attemptId: 9 });
    const final = {
      type: 'turn.done',
      turn: { id: 'same-turn', role: 'user', transcript: 'Hello' },
    } as const;

    expect(decode(final)).toHaveLength(1);
    expect(decode(final)).toEqual([]);
    expect(createCodexV3ControlDecoder({ attemptId: 10 })(final)).toEqual([
      expect.objectContaining({
        type: 'transcript',
        event: expect.objectContaining({ itemId: 'codex-v3:10:same-turn' }),
      }),
    ]);
  });

  it('keeps nondelegated and delegated events inert without a second transcript or turn producer', () => {
    const decode = createCodexV3ControlDecoder({ attemptId: 1 });

    expect(decode({
      type: 'input_transcript.added',
      item: { id: 'input-1', type: 'input_transcript', text: 'partial' },
    })).toEqual([]);
    expect(decode({
      type: 'delegation.created',
      item: {
        id: 'delegation-1',
        type: 'delegation',
        target: 'client',
        content: [{ type: 'input_text', text: 'code this' }],
      },
    })).toEqual([]);
    expect(decode({
      type: 'thread/realtime/transcript/done',
      threadId: 'thread-1',
      role: 'assistant',
      text: 'fallback',
    })).toEqual([]);
  });

  it('never admits GA function calls beside Codex native delegation', () => {
    const decode = createCodexV3ControlDecoder({ attemptId: 1 });
    expect(decode({
      type: 'response.function_call_arguments.done',
      response_id: 'response-1',
      call_id: 'call-1',
      name: 'readCurrentUiContext',
      arguments: '{}',
    })).toEqual([]);
    expect(decode({
      type: 'response.done',
      response: { id: 'response-1', status: 'completed' },
    })).toEqual([]);
    expect(decode({
      type: 'delegation.created',
      item: {
        id: 'delegation-1',
        type: 'delegation',
        target: 'client',
        content: [{ type: 'input_text', text: 'inspect this session' }],
      },
    })).toEqual([]);
  });

  it.each([
    { event: { type: 'error', message: 'Bearer private-token' }, httpStatus: null },
    { event: { type: 'error', error: { message: 'private context', code: 'private-token' } }, httpStatus: null },
    { event: { type: 'error', error: 'private-token' }, httpStatus: null },
    { event: { type: 'error', error: { message: 'private context', code: 'rate_limit_exceeded', status: 429 } }, httpStatus: 429 },
    { event: { type: 'error', error: { message: 'private context', code: 'private-token', status: 429 } }, httpStatus: 429 },
  ] as const)('surfaces a native error through a sanitized typed failure', ({ event, httpStatus }) => {
    const diagnostics: string[] = [];
    const decode = createCodexV3ControlDecoder({
      attemptId: 1,
      diagnostic: (code) => diagnostics.push(code),
    });

    let failure: unknown;
    try {
      decode(event);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      code: 'upstream_rejected',
      message: 'codex_v3_upstream_error',
      failureCause: { phase: 'codex.realtime.control', errorClass: 'UnknownThrownValue', errorCode: null, httpStatus },
    });
    expect(JSON.stringify(failure)).not.toContain('private');
    expect(diagnostics).toEqual(['codex_v3_upstream_error']);
  });

  it('ignores unknown bounded event types and known malformed finals', () => {
    const diagnostics: string[] = [];
    const decode = createCodexV3ControlDecoder({
      attemptId: 1,
      diagnostic: (code) => diagnostics.push(code),
    });

    expect(decode({ type: 'provider.future.event', payload: 'bounded' })).toEqual([]);
    expect(decode({
      type: 'turn.done',
      turn: { id: '', role: 'assistant', transcript: 'missing identity' },
    })).toEqual([]);
    expect(decode({
      type: 'turn.done',
      turn: { id: 'turn-1', role: 'tool', transcript: 'wrong role' },
    })).toEqual([]);
    expect(decode({
      type: 'turn.done',
      turn: { id: 'turn-1', role: 'assistant' },
    })).toEqual([]);
    expect(diagnostics).toEqual([
      'codex_v3_unknown_control_event',
      'codex_v3_malformed_turn_done',
    ]);
  });

  it('bounds sanitized diagnostics to once per code for an attempt', () => {
    const diagnostics: string[] = [];
    const decode = createCodexV3ControlDecoder({
      attemptId: 2,
      diagnostic: (code) => diagnostics.push(code),
    });

    for (let index = 0; index < 100; index += 1) {
      expect(decode({ type: 'provider.future.event', index })).toEqual([]);
      expect(decode({
        type: 'turn.done',
        turn: { id: 'turn-1', role: 'assistant' },
      })).toEqual([]);
      expect(decode({ missingType: true })).toEqual([]);
    }

    expect(diagnostics).toEqual([
      'codex_v3_unknown_control_event',
      'codex_v3_malformed_turn_done',
      'codex_v3_malformed_control_event',
    ]);

    const nextAttemptDiagnostics: string[] = [];
    const decodeNextAttempt = createCodexV3ControlDecoder({
      attemptId: 3,
      diagnostic: (code) => nextAttemptDiagnostics.push(code),
    });
    expect(decodeNextAttempt({ type: 'provider.future.event' })).toEqual([]);
    expect(nextAttemptDiagnostics).toEqual(['codex_v3_unknown_control_event']);
  });

  it('rejects unnormalized turn identities before canonical projection', () => {
    const decode = createCodexV3ControlDecoder({ attemptId: 1 });

    expect(decode({
      type: 'turn.done',
      turn: { id: ' turn-with-space ', role: 'assistant', transcript: 'not normalized' },
    })).toEqual([]);
  });

  it('reports whole-attempt transcript unavailability once when a started attempt terminates with no authoritative final', () => {
    const diagnostics: string[] = [];
    const attempt = asAttemptDecoder(createCodexV3ControlDecoder({
      attemptId: 20,
      diagnostic: (code) => diagnostics.push(code),
    }));

    attempt.markStarted();
    attempt.finalize();
    attempt.finalize();

    expect(diagnostics).toEqual(['codex_v3_conversational_transcript_unavailable']);
  });

  it('reports malformed-final diagnostics and whole-attempt unavailability without inventing a transcript item', () => {
    const diagnostics: string[] = [];
    const attempt = asAttemptDecoder(createCodexV3ControlDecoder({
      attemptId: 21,
      diagnostic: (code) => diagnostics.push(code),
    }));

    attempt.markStarted();
    expect(attempt({
      type: 'turn.done',
      turn: { id: '', role: 'assistant', transcript: 'missing identity' },
    })).toEqual([]);
    attempt.finalize();

    expect(diagnostics).toEqual([
      'codex_v3_malformed_turn_done',
      'codex_v3_conversational_transcript_unavailable',
    ]);
  });

  it('makes unpaired-surrogate turn identities inert without suppressing whole-attempt unavailability', () => {
    for (const malformedTurnId of ['turn-\uD800', 'turn-\uDC00']) {
      const diagnostics: string[] = [];
      const attempt = asAttemptDecoder(createCodexV3ControlDecoder({
        attemptId: 21,
        diagnostic: (code) => diagnostics.push(code),
      }));

      attempt.markStarted();
      expect(() => attempt({
        type: 'turn.done',
        turn: {
          id: malformedTurnId,
          role: 'assistant',
          transcript: 'must not become an invented final',
        },
      })).not.toThrow();
      expect(attempt({
        type: 'turn.done',
        turn: {
          id: malformedTurnId,
          role: 'assistant',
          transcript: 'must not become an invented final',
        },
      })).toEqual([]);
      attempt.finalize();

      expect(diagnostics).toEqual([
        'codex_v3_malformed_turn_done',
        'codex_v3_conversational_transcript_unavailable',
      ]);
    }
  });

  it('does not report transcript unavailability when the attempt accepted an authoritative final', () => {
    const diagnostics: string[] = [];
    const attempt = asAttemptDecoder(createCodexV3ControlDecoder({
      attemptId: 22,
      diagnostic: (code) => diagnostics.push(code),
    }));

    attempt.markStarted();
    expect(attempt({
      type: 'turn.done',
      turn: { id: 'turn-22', role: 'assistant', transcript: 'Finished.' },
    })).toHaveLength(1);
    attempt.finalize();

    expect(diagnostics).toEqual([]);
  });

  it('keeps abort before upstream start inert but reports End Voice after a started zero-final attempt', () => {
    const beforeStartDiagnostics: string[] = [];
    const beforeStart = asAttemptDecoder(createCodexV3ControlDecoder({
      attemptId: 23,
      diagnostic: (code) => beforeStartDiagnostics.push(code),
    }));
    beforeStart.finalize();
    expect(beforeStartDiagnostics).toEqual([]);

    const afterStartDiagnostics: string[] = [];
    const afterStart = asAttemptDecoder(createCodexV3ControlDecoder({
      attemptId: 24,
      diagnostic: (code) => afterStartDiagnostics.push(code),
    }));
    afterStart.markStarted();
    afterStart.finalize();
    expect(afterStartDiagnostics).toEqual([
      'codex_v3_conversational_transcript_unavailable',
    ]);
  });

  it('defers turn id and transcript bounds to VoiceTranscriptCanonicalEventV1Schema instead of lower local caps', () => {
    const decode = createCodexV3ControlDecoder({ attemptId: 25 });
    const longTurnId = `turn-${'a'.repeat(210)}`;
    const longTranscript = 'word '.repeat(20_000);

    const decoded = decode({
      type: 'turn.done',
      turn: {
        id: longTurnId,
        role: 'assistant',
        transcript: longTranscript,
      },
    });
    expect(decoded).toHaveLength(1);
    expect(decoded[0]).toMatchObject({
      type: 'transcript',
      event: {
        itemId: `codex-v3:25:${longTurnId}`,
        text: longTranscript,
      },
    });
  });
});
