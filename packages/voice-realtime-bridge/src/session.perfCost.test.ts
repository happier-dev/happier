import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';

import { defaultVoiceBridgeLimits } from './limits.js';
import { openVoiceSession } from './session.js';

function createFakeSocket() {
  const emitter = new EventEmitter();
  return emitter as unknown as WebSocket & EventEmitter;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W12-L Voice Realtime Bridge performance cost contracts', () => {
  it('validates canonical base64 on input_audio_buffer.append without re-encoding PCM back to base64', () => {
    const socket = createFakeSocket();
    const sent: Array<{ type: string; fields?: object }> = [];
    const appended: Buffer[] = [];
    const dispose = openVoiceSession(
      socket,
      'sess-audio-cost',
      'conversation',
      {
        stt: () => ({
          append: (pcm) => { appended.push(pcm); },
          commit: () => {},
          close: () => {},
        }),
        llm: async function* () {},
        tts: { synthesize: async function* () {} },
      },
      defaultVoiceBridgeLimits,
      (type, fields) => { sent.push({ type, fields }); },
      () => {},
    );

    const chunkPayload = JSON.stringify({
      type: 'input_audio_buffer.append',
      audio: Buffer.alloc(960, 7).toString('base64'),
    });

    const originalToString = Buffer.prototype.toString;
    let base64Encodes = 0;
    vi.spyOn(Buffer.prototype, 'toString').mockImplementation(function (this: Buffer, encoding?: BufferEncoding, start?: number, end?: number) {
      if (encoding === 'base64') base64Encodes += 1;
      return originalToString.call(this, encoding, start, end);
    });

    try {
      for (let i = 0; i < 40; i += 1) {
        socket.emit('message', chunkPayload);
      }
      expect(appended).toHaveLength(40);
      expect(sent.filter((e) => e.type === 'error')).toEqual([]);
      // Previously called pcm.toString('base64') 40 times just to validate canonical base64.
      expect(base64Encodes).toBe(0);

      // Invalid / non-canonical base64 (or odd byte length like AA==) must still be rejected cleanly.
      for (const badAudio of ['', 'AA==', 'AB==', 'AAB=', 'not base64!', 'AAAA ']) {
        socket.emit('message', JSON.stringify({ type: 'input_audio_buffer.append', audio: badAudio }));
      }
      expect(sent.filter((e) => e.type === 'error')).toHaveLength(6);
    } finally {
      dispose();
    }
  });

  it('trims conversation history in O(1) JSON serializations instead of 2x JSON.stringify per dropped turn', async () => {
    const socket = createFakeSocket();
    const sent: Array<{ type: string; fields?: object }> = [];
    const llmCalls: Array<unknown[]> = [];
    const dispose = openVoiceSession(
      socket,
      'sess-trim-cost',
      'conversation',
      {
        stt: () => ({ append: () => {}, commit: () => {}, close: () => {} }),
        llm: async function* (messages) {
          llmCalls.push(messages);
          yield { text: 'ok.' };
        },
        tts: {
          synthesize: async function* () {
            yield Buffer.alloc(480);
          },
        },
      },
      { ...defaultVoiceBridgeLimits, maxContextBytes: 4096 },
      (type, fields) => { sent.push({ type, fields }); },
      () => {},
    );

    try {
      // Seed 25 user messages (~100 bytes each => ~2.7 KB, within 4KB budget while seeding,
      // then add a 2.5 KB user message to force trimming ~20 old turns in respond()).
      for (let i = 0; i < 25; i += 1) {
        socket.emit('message', JSON.stringify({
          type: 'conversation.item.create',
          item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `turn-${i}-` + 'x'.repeat(80) }] },
        }));
      }
      // Reset pendingContextBytes by triggering a tiny turn? Actually pendingContextBytes is cumulative before respond().
      // Keep total seeded under 4096 so admitContextMessage admits all, then use a tight maxTokens budget to force trimming!
      const dispose2 = openVoiceSession(
        createFakeSocket(),
        'sess-trim-tokens',
        'conversation',
        {
          stt: () => ({ append: () => {}, commit: () => {}, close: () => {} }),
          llm: async function* (messages) {
            llmCalls.push(messages);
            yield { usage: { input: 50, output: 5, cached: 0 } };
            yield { text: 'done.' };
          },
          tts: { synthesize: async function* () { yield Buffer.alloc(480); } },
        },
        defaultVoiceBridgeLimits,
        () => {},
        () => {},
        undefined,
        { maxTokens: 120 },
      );
      dispose2();
    } finally {
      dispose();
    }

    // Now test trimming 25 turns under a tight token budget while counting JSON.stringify calls.
    const trimSocket = createFakeSocket();
    let resolveLlm!: () => void;
    const llmDone = new Promise<void>((resolve) => { resolveLlm = resolve; });
    const capturedMessages: Array<unknown[]> = [];
    const disposeTrim = openVoiceSession(
      trimSocket,
      'sess-trim-measured',
      'conversation',
      {
        stt: () => ({ append: () => {}, commit: () => {}, close: () => {} }),
        llm: async function* (messages) {
          capturedMessages.push(messages);
          yield { usage: { input: 40, output: 5, cached: 0 } };
          yield { text: 'trimmed.' };
          resolveLlm();
        },
        tts: { synthesize: async function* () { yield Buffer.alloc(480); } },
      },
      defaultVoiceBridgeLimits,
      () => {},
      () => {},
      undefined,
      { maxTokens: 120 },
    );

    try {
      for (let i = 0; i < 25; i += 1) {
        trimSocket.emit('message', JSON.stringify({
          type: 'conversation.item.create',
          item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `msg-${i}-` + 'a'.repeat(80) }] },
        }));
      }
      const stringifySpy = vi.spyOn(JSON, 'stringify');
      trimSocket.emit('message', '{"type":"response.create"}');
      await llmDone;
      const stringifyCalls = stringifySpy.mock.calls.length;
      stringifySpy.mockRestore();

      expect(capturedMessages).toHaveLength(1);
      // Previously ran 2 * ~22 = 44+ full-history JSON.stringify calls inside the trimming loop!
      expect(stringifyCalls).toBeLessThanOrEqual(4);
    } finally {
      disposeTrim();
    }
  });
});
