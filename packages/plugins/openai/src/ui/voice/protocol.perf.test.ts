import { describe, expect, it } from 'vitest';
import type { VoiceRealtimeJsonValue } from '@happier-dev/plugin-sdk/voice/client';
import {
  createOpenAiPcmSessionUpdate,
  createOpenAiRealtimeProtocolAdapter,
  createOpenAiToolSessionUpdate,
} from './protocol.js';

describe('OpenAI Realtime protocol perf cost contracts', () => {
  it('decodes high-frequency aliased audio and transcript deltas with 0 extraneous wire property reads', () => {
    const adapter = createOpenAiRealtimeProtocolAdapter({
      prepare: async () => ({ kind: 'declined', code: 'unused' }),
      usesPcm: () => true,
    });

    let extraneousReads = 0;
    const attachExtraneousFields = (base: Record<string, unknown>): VoiceRealtimeJsonValue => {
      for (const field of ['usage', 'logprobs', 'content_index', 'output_index']) {
        Object.defineProperty(base, field, {
          enumerable: true,
          get() {
            extraneousReads += 1;
            return 0;
          },
        });
      }
      return base as VoiceRealtimeJsonValue;
    };

    const transcriptDeltas: string[] = [];
    for (let index = 0; index < 50; index += 1) {
      const audioEvent = attachExtraneousFields({
        type: 'response.audio.delta',
        event_id: `audio-${index}`,
        item_id: 'item-1',
        delta: 'AAAA',
      });
      const audioOut = adapter.decodeControl(audioEvent);
      if (index === 0) {
        expect(audioOut).toEqual([{ type: 'assistant_output_started', itemId: 'item-1' }]);
      } else {
        expect(audioOut).toEqual([]);
      }

      const textEvent = attachExtraneousFields({
        type: 'response.output_audio_transcript.delta',
        event_id: `text-${index}`,
        response_id: 'resp-1',
        item_id: 'item-1',
        delta: `w${index} `,
      });
      const textOut = adapter.decodeControl(textEvent);
      expect(textOut).toHaveLength(1);
      if (textOut[0]?.type === 'transcript') {
        transcriptDeltas.push(textOut[0].event.text);
      }
    }

    expect(transcriptDeltas).toHaveLength(50);
    // BEFORE: 200+ extraneous property reads from `{ ...candidate, type }` spread-cloning on every aliased audio delta.
    expect(extraneousReads).toBe(0);
  });

  it('validates client tool schema trees once per session.update instead of redundant multi-pass re-walks', () => {
    let leafReads = 0;
    const properties: Record<string, unknown> = {};
    for (let index = 0; index < 40; index += 1) {
      const leaf = { type: 'string', description: `field ${index}` };
      properties[`field_${index}`] = new Proxy(leaf, {
        get(target, prop, receiver) {
          if (prop === 'description') leafReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    }
    const tools = [{
      name: 'inspect_workspace',
      description: 'Inspect workspace files',
      parameters: { type: 'object', properties },
    }];

    const update = createOpenAiToolSessionUpdate(tools);
    expect(update).toMatchObject({ type: 'session.update' });
    // BEFORE: OpenAiClientEventSchema walked every leaf AND z.json().parse() re-walked the entire tree (2+ passes = 80+ reads).
    expect(leafReads).toBeLessThanOrEqual(40);

    leafReads = 0;
    const pcmUpdate = createOpenAiPcmSessionUpdate({ voice: 'alloy' }, tools);
    expect(pcmUpdate).toMatchObject({ type: 'session.update' });
    // BEFORE: createOpenAiToolSessionUpdate (2 passes) + outer z.json().parse (3rd pass) = 120+ reads.
    expect(leafReads).toBeLessThanOrEqual(40);
  });
});
