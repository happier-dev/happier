import { describe, expect, it, vi } from 'vitest';
import type { VoiceProviderConversationService } from '@happier-dev/plugin-sdk/voice/client';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { createXaiRealtimeProviderRuntime } from './runtime.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

describe('xAI Realtime voice perf cost contracts', () => {
  it('overlaps resumable conversation read and client-auth mint during prepare() into 1 concurrent wave', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const providerConversation: VoiceProviderConversationService = {
      async read() {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await tick();
        inFlight -= 1;
        return 'conv-existing-1';
      },
      async write() {},
      async forget() {},
    };
    const accountOperations = {
      async request() {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await tick();
        inFlight -= 1;
        return Object.freeze({
          status: 200,
          finalUrl: 'https://api.x.ai/v1/realtime/client_secrets',
          headers: Object.freeze({ 'content-type': 'application/json' }),
          body: new TextEncoder().encode(JSON.stringify({
            value: 'xai-short-lived-token',
            expires_at: Math.floor(Date.now() / 1_000) + 300,
          })),
        });
      },
    };

    const runtime = createXaiRealtimeProviderRuntime();
    const prepared = await runtime.protocol.prepare({
      attemptId: 1,
      reason: 'initial',
      platform: 'web',
      providerConfig: {
        resumptionEnabled: true,
      },
      credentials: { mediated: accountOperations },
      providerConversation,
      signal: new AbortController().signal,
    } as Parameters<typeof runtime.protocol.prepare>[0]);

    expect(prepared.kind).toBe('prepared');
    if (prepared.kind !== 'prepared') throw new Error('Expected prepared session');
    expect(prepared.session.config).toMatchObject({
      conversationId: 'conv-existing-1',
    });
    // BEFORE: peakInFlight === 1 (serial conversation.read() then mintClientAuth).
    expect(peakInFlight).toBe(2);
  });

  it('honors abort without hanging if prepare() is aborted while concurrent read and auth mint are pending', async () => {
    const controller = new AbortController();
    const providerConversation: VoiceProviderConversationService = {
      async read() {
        await tick();
        controller.abort();
        return 'conv-aborted';
      },
      async write() {},
      async forget() {},
    };
    const accountOperations = {
      async request() {
        await tick();
        return Object.freeze({
          status: 200,
          finalUrl: 'https://api.x.ai/v1/realtime/client_secrets',
          headers: Object.freeze({ 'content-type': 'application/json' }),
          body: new TextEncoder().encode(JSON.stringify({
            value: 'xai-token',
            expires_at: Math.floor(Date.now() / 1_000) + 300,
          })),
        });
      },
    };

    const runtime = createXaiRealtimeProviderRuntime();
    const prepared = await runtime.protocol.prepare({
      attemptId: 2,
      reason: 'initial',
      platform: 'web',
      providerConfig: { resumptionEnabled: true },
      credentials: { mediated: accountOperations },
      providerConversation,
      signal: controller.signal,
    } as Parameters<typeof runtime.protocol.prepare>[0]);
    expect(prepared).toEqual({ kind: 'aborted' });
  });
});
