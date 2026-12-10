import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';

import { defaultVoiceBridgeLimits } from './limits.js';
import { openVoiceSession } from './session.js';
import { createProviderUsage } from './usage.js';

function createFakeSocket() {
  const emitter = new EventEmitter();
  return emitter as unknown as WebSocket & EventEmitter;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W70-MOBILE-NATIVE-P10 — Voice Realtime Bridge Hot-Path Cost Contract', () => {
  it('C13: validates canonical base64 on 50Hz audio ingress with 0 RegExp.test calls and exact budget-refusal rollback', () => {
    const socket = createFakeSocket();
    const sent: Array<{ type: string; fields?: object }> = [];
    const stopped: string[] = [];
    const appended: Buffer[] = [];
    const usage = createProviderUsage();
    const dispose = openVoiceSession(
      socket,
      'sess-w70-audio',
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
      (code) => { stopped.push(code); },
      usage,
      {
        maxDollars: 10,
        prices: {
          inputPerMillionTokens: 1,
          outputPerMillionTokens: 1,
          cachedInputPerMillionTokens: 0.5,
          sttPerMinute: 0.01,
          ttsPerMillionCharacters: 1,
        },
      },
    );

    const frameBase64 = Buffer.alloc(960, 0x3a).toString('base64');
    const chunkPayload = JSON.stringify({ type: 'input_audio_buffer.append', audio: frameBase64 });

    const regexSpy = vi.spyOn(RegExp.prototype, 'test');
    try {
      for (let i = 0; i < 60; i += 1) {
        socket.emit('message', chunkPayload);
      }
      const regexCalls = regexSpy.mock.calls.length;
      regexSpy.mockRestore();
      expect(appended).toHaveLength(60);
      expect(usage.sttAudioBytes).toBe(60 * 960);
      expect(sent.filter((e) => e.type === 'error')).toEqual([]);
      expect(regexCalls).toBe(0);

      // Strict canonical base64 validation parity on invalid inputs
      for (const bad of ['', 'AA==', 'AB==', 'AAB=', 'not base64!', 'AAAA ', '====', 'A=AA']) {
        socket.emit('message', JSON.stringify({ type: 'input_audio_buffer.append', audio: bad }));
      }
      expect(sent.filter((e) => e.type === 'error')).toHaveLength(8);
    } finally {
      regexSpy.mockRestore();
      dispose();
    }

    // Budget refusal must leave usage.sttAudioBytes rolled back to its pre-frame value
    const budgetSocket = createFakeSocket();
    const budgetUsage = createProviderUsage();
    const budgetStopped: string[] = [];
    const disposeBudget = openVoiceSession(
      budgetSocket,
      'sess-w70-budget',
      'conversation',
      {
        stt: () => ({ append: () => {}, commit: () => {}, close: () => {} }),
        llm: async function* () {},
        tts: { synthesize: async function* () {} },
      },
      defaultVoiceBridgeLimits,
      () => {},
      (code) => { budgetStopped.push(code); },
      budgetUsage,
      {
        maxDollars: 0.00001,
        prices: {
          inputPerMillionTokens: 1,
          outputPerMillionTokens: 1,
          cachedInputPerMillionTokens: 0.5,
          sttPerMinute: 100,
          ttsPerMillionCharacters: 1,
        },
      },
    );
    try {
      budgetSocket.emit('message', chunkPayload);
      expect(budgetStopped).toEqual(['voice_provider_dollar_limit']);
      expect(budgetUsage.sttAudioBytes).toBe(0);
    } finally {
      disposeBudget();
    }
  });
});
