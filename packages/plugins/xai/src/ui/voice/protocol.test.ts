import { describe, expect, it } from 'vitest';
import {
  describeActionForVoiceTool,
} from '@happier-dev/plugin-sdk/voice/client';
import {
  getActionSpec,
  zodSchemaToJsonSchemaObject,
} from '@happier-dev/protocol';
import { listVoicePromptHotPathSpecs } from '@happier-dev/protocol/actions/actionSpecs';

import { createXaiRealtimeProtocolAdapter, createXaiSessionUpdate, encodeXaiToolResult } from './protocol.js';

describe('xAI Realtime protocol adapter', () => {
  it('keeps internal items and tool scaffolding out of assistant transcript and playback events', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    // Synthetic OpenAI-compatible item vectors, not an xAI native capture.
    // These also exercise the leaf's handling of unrecognized internal items.
    const internalItems = [
      { id: 'reasoning', type: 'reasoning', summary: [{ type: 'summary_text', text: 'private reasoning' }] },
      { id: 'system', type: 'message', role: 'system', content: [{ type: 'input_text', text: 'private instructions' }] },
      { id: 'tool', type: 'function_call', call_id: 'call', name: 'readSession', arguments: '{"private":"tool arguments"}' },
    ] as const;
    for (const item of internalItems) {
      expect(adapter.decodeControl({ type: 'response.output_item.added', event_id: `added-${item.id}`, response_id: 'r1', output_index: 0, item })).toEqual([]);
      expect(adapter.decodeControl({ type: 'response.output_item.done', event_id: `done-${item.id}`, response_id: 'r1', output_index: 0, item })).toEqual([]);
    }
    expect(adapter.decodeControl({ type: 'response.function_call_arguments.delta', event_id: 'arguments-delta', item_id: 'tool', delta: 'private tool arguments' })).toEqual([]);
    expect(adapter.decodeControl({ type: 'response.function_call_arguments.done', event_id: 'arguments-done', response_id: 'r1', call_id: 'call', name: 'readSession', arguments: '{"private":"tool arguments"}' })).toEqual([]);
    expect(adapter.decodeControl({ type: 'response.done', event_id: 'response-done', response: { id: 'r1', output: internalItems } })).toEqual([
      { type: 'tool_calls', responseId: 'r1', calls: [{ v: 1, responseId: 'r1', callId: 'call', toolName: 'readSession', order: 0, arguments: { private: 'tool arguments' } }] },
      { type: 'response_finished', responseId: 'r1' },
    ]);
    expect(adapter.decodeControl({ type: 'response.output_audio_transcript.done', event_id: 'answer', item_id: 'assistant', transcript: 'The task is complete.' }))
      .toContainEqual({ type: 'transcript', event: expect.objectContaining({ role: 'assistant', text: 'The task is complete.' }) });
    expect(adapter.decodeControl({ type: 'response.output_audio.delta', event_id: 'audio', item_id: 'assistant', delta: 'AA==' }))
      .toEqual([{ type: 'assistant_output_started', itemId: 'assistant' }]);
  });

  it('preserves microphone and response identity when transcription finishes after response creation', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    expect(adapter.decodeControl({ type: 'input_audio_buffer.committed', event_id: 'audio-committed',
      item_id: 'person-audio', previous_item_id: null }))
      .toContainEqual({ type: 'input_audio_committed', itemId: 'person-audio' });
    expect(adapter.decodeControl({ type: 'response.created', event_id: 'response-created',
      response: { id: 'person-response', status: 'in_progress' } }))
      .toContainEqual({ type: 'response_created', responseId: 'person-response' });
    expect(adapter.decodeControl({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'audio-final',
      item_id: 'person-audio', transcript: 'Change my setting' }))
      .toContainEqual({ type: 'input_transcript_finished', itemId: 'person-audio' });
    expect(adapter.decodeControl({ type: 'response.done', event_id: 'response-done', response: { id: 'person-response' } }))
      .toContainEqual({ type: 'response_finished', responseId: 'person-response' });
  });

  it('retains the transport close cause through canonical protocol decoding', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    const failureCause = { phase: 'xai.websocket.close', errorClass: 'Error', errorCode: null, httpStatus: null,
      nativeErrorCode: '1008', nativeErrorReason: 'invalid_request_error' };
    expect(adapter.decodeControl({ type: 'error', event_id: 'xai_websocket_close', error: { code: 'invalid_request_error' }, failureCause }))
      .toContainEqual(expect.objectContaining({ type: 'provider_error', terminal: true, failureCause }));
  });

  it.each([
    ['rate_limit_exceeded', { type: 'provider_error', code: 'rate_limited', providerCode: 'rate_limit_exceeded', terminal: true }],
    ['server_error', { type: 'provider_error', code: 'provider_response_invalid', providerCode: 'server_error', terminal: true }],
    ['invalid_request_error', { type: 'provider_error', code: 'provider_response_invalid', providerCode: 'invalid_request_error', terminal: true }],
    ['private provider message /Users/private', { type: 'provider_error', code: 'provider_response_invalid', terminal: true }],
    ['invalid_token', { type: 'auth_expired' }],
  ] as const)('projects %s without exposing provider text', (code, expected) => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    const frame = { type: 'error', event_id: 'error-1', error: { code, message: 'private-provider-message' } };
    expect(adapter.decodeControl(frame)).toEqual([expected]);
  });

  it('preserves the complete spawnSession schema in a JSON argument envelope', () => {
    const spec = getActionSpec('session.spawn_new');
    const parameters = zodSchemaToJsonSchemaObject(spec.inputSchema);
    const tool = {
      name: String(spec.bindings?.voiceClientToolName),
      description: describeActionForVoiceTool(spec),
      parameters,
    };
    expect(createXaiSessionUpdate({
      voice: { kind: 'catalog', id: 'eve' }, instructions: null, reasoningEffort: 'none', outputSpeed: 1,
      transcription: { languageHint: null, keyterms: [] },
      turnDetection: { mode: 'server_vad', threshold: null, silenceDurationMs: null, prefixPaddingMs: null, idleTimeoutMs: null },
      resumptionEnabled: false,
      model: { kind: 'pinned', id: 'grok-voice-think-fast-2.0' },
    }, [tool])).toMatchObject({
      type: 'session.update', session: { tools: [{ type: 'function', name: tool.name, description: tool.description,
        parameters: { type: 'object', required: ['arguments_json'], properties: {
          arguments_json: { type: 'string', description: expect.stringContaining(JSON.stringify(parameters)) },
        } },
      }] },
    });
  });

  it.each([
    { value: { workflow: { kind: 'parallel', branches: [{ blocks: [{ kind: 'loop', body: [{ kind: 'wait' }] }] }] } } },
    { arguments_json: '{"literal":"host field"}' },
  ])('decodes one JSON argument envelope before canonical tool admission: %j', original => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    adapter.decodeControl({ type: 'response.function_call_arguments.done', event_id: 'encoded-call',
      response_id: 'response-encoded', call_id: 'call-encoded', name: 'spawnSession', output_index: 0,
      arguments: JSON.stringify({ arguments_json: JSON.stringify(original) }) });
    expect(adapter.decodeControl({ type: 'response.done', event_id: 'encoded-done', response: { id: 'response-encoded' } }))
      .toContainEqual({ type: 'tool_calls', responseId: 'response-encoded', calls: [{ v: 1,
        responseId: 'response-encoded', callId: 'call-encoded', toolName: 'spawnSession', order: 0, arguments: original }] });
  });

  it('writes only the documented nested session configuration', () => {
    expect(createXaiSessionUpdate({
      voice: { kind: 'catalog', id: 'eve' },
      instructions: 'Be concise.',
      reasoningEffort: 'high',
      outputSpeed: 1.2,
      transcription: { languageHint: 'es-MX', keyterms: ['Happier'] },
      turnDetection: {
        mode: 'server_vad', threshold: 0.7, silenceDurationMs: 900,
        prefixPaddingMs: 333, idleTimeoutMs: null,
      },
      resumptionEnabled: true,
      model: { kind: 'pinned', id: 'grok-voice-think-fast-2.0' },
    }, [{
      name: 'sendSessionMessage',
      description: 'Send a message to the selected coding session.',
      parameters: {
        type: 'object',
        properties: { message: { type: 'string' } },
        required: ['message'],
      },
    }])).toEqual({
      type: 'session.update',
      session: {
        voice: 'eve', instructions: 'Be concise.', reasoning: { effort: 'high' },
        tools: [{
          type: 'function',
          name: 'sendSessionMessage',
          description: 'Send a message to the selected coding session.',
          parameters: {
            type: 'object',
            properties: { arguments_json: { type: 'string', description:
              'A JSON-encoded argument object matching this JSON Schema: {"type":"object","properties":{"message":{"type":"string"}},"required":["message"]}' } },
            required: ['arguments_json'],
          },
        }],
        turn_detection: { type: 'server_vad', threshold: 0.7, silence_duration_ms: 900, prefix_padding_ms: 333 },
        resumption: { enabled: true },
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            transcription: { model: 'grok-transcribe', language_hint: 'es-MX', keyterms: ['Happier'] },
          },
          output: { format: { type: 'audio/pcm', rate: 24000 }, speed: 1.2 },
        },
      },
    });
  });

  it('omits reasoning for models whose current xAI contract does not support it', () => {
    const update = createXaiSessionUpdate({
      voice: { kind: 'catalog', id: 'eve' }, instructions: null, reasoningEffort: 'high', outputSpeed: 1,
      transcription: { languageHint: null, keyterms: [] },
      turnDetection: { mode: 'server_vad', threshold: null, silenceDurationMs: null, prefixPaddingMs: null, idleTimeoutMs: null },
      resumptionEnabled: false,
      model: { kind: 'pinned', id: 'grok-voice-fast-1.0' },
    }, []);
    expect(update).toMatchObject({ type: 'session.update', session: expect.not.objectContaining({ reasoning: expect.anything() }) });
  });

  it('accepts the canonical Voice hot path and discovery as xAI custom function declarations', () => {
    const actionSpecs = listVoicePromptHotPathSpecs();
    const update = createXaiSessionUpdate({
      voice: { kind: 'catalog', id: 'eve' }, instructions: null, reasoningEffort: 'none', outputSpeed: 1,
      transcription: { languageHint: null, keyterms: [] },
      turnDetection: { mode: 'server_vad', threshold: null, silenceDurationMs: null, prefixPaddingMs: null, idleTimeoutMs: null },
      resumptionEnabled: false,
      model: { kind: 'pinned', id: 'grok-voice-think-fast-2.0' },
    }, actionSpecs.map((spec) => ({
      name: String(spec.bindings?.voiceClientToolName ?? '').trim(),
      description: describeActionForVoiceTool(spec),
      parameters: zodSchemaToJsonSchemaObject(spec.inputSchema),
    })));
    const tools = (update as Readonly<{
      session: Readonly<{ tools: readonly Readonly<{ name: string; parameters: unknown }>[] }>;
    }>).session.tools;

    const toolNames = tools.map((tool) => tool.name);
    expect(toolNames).toEqual(actionSpecs.map((spec) => spec.bindings?.voiceClientToolName));
    expect(new Set(toolNames).size).toBe(toolNames.length);
    expect(tools.filter((tool) => (
      tool.parameters === null
      || typeof tool.parameters !== 'object'
    )).map((tool) => tool.name)).toEqual([]);
  });

  it('upserts cumulative user transcripts and corrects an already-final item', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    expect(adapter.decodeControl({
      type: 'conversation.item.input_audio_transcription.updated', event_id: 'e1', item_id: 'u1', transcript: 'hello word',
    })).toContainEqual(expect.objectContaining({
      type: 'transcript', event: expect.objectContaining({ type: 'voice.transcript.updated', itemId: 'u1', text: 'hello word', revision: 1 }),
    }));
    expect(adapter.decodeControl({
      type: 'conversation.item.input_audio_transcription.updated', event_id: 'e-other', item_id: 'u2', transcript: 'independent turn',
    })).toContainEqual(expect.objectContaining({
      type: 'transcript', event: expect.objectContaining({ type: 'voice.transcript.updated', itemId: 'u2', text: 'independent turn', revision: 1 }),
    }));
    expect(adapter.decodeControl({
      type: 'conversation.item.input_audio_transcription.completed', event_id: 'e2', item_id: 'u1', transcript: 'hello world',
    })).toContainEqual(expect.objectContaining({
      type: 'transcript', event: expect.objectContaining({ type: 'voice.transcript.final', itemId: 'u1', text: 'hello world', revision: 2 }),
    }));
    expect(adapter.decodeControl({
      type: 'conversation.item.input_audio_transcription.completed', event_id: 'e3', item_id: 'u1', transcript: 'hello, world',
    })).toContainEqual(expect.objectContaining({
      type: 'transcript', event: expect.objectContaining({ type: 'voice.transcript.corrected', itemId: 'u1', text: 'hello, world', revision: 3 }),
    }));
  });

  it('never lets a late interim provider event supersede an already-final transcript item', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    expect(adapter.decodeControl({
      type: 'conversation.item.input_audio_transcription.completed',
      event_id: 'c1', item_id: 'u1', transcript: 'hello, please reply out loud.',
    })).toContainEqual(expect.objectContaining({
      type: 'transcript',
      event: expect.objectContaining({ type: 'voice.transcript.final', itemId: 'u1', text: 'hello, please reply out loud.' }),
    }));
    // A non-final `updated` that trails the item's completed transcript is a late
    // interim observation. It must be dropped, not relabeled as a correction that
    // regresses the row to a partial transcript.
    expect(adapter.decodeControl({
      type: 'conversation.item.input_audio_transcription.updated',
      event_id: 'u-late', item_id: 'u1', transcript: 'hello, please',
    })).toEqual([]);
    // A later provider-final still supersedes the item.
    expect(adapter.decodeControl({
      type: 'conversation.item.input_audio_transcription.completed',
      event_id: 'c2', item_id: 'u1', transcript: 'hello, please reply out loud with exactly these words.',
    })).toContainEqual(expect.objectContaining({
      type: 'transcript',
      event: expect.objectContaining({
        type: 'voice.transcript.corrected',
        itemId: 'u1',
        text: 'hello, please reply out loud with exactly these words.',
      }),
    }));
  });

  it('never appends a late assistant transcript delta onto an already-final item', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    adapter.decodeControl({
      type: 'response.output_audio_transcript.delta',
      event_id: 'a-d0', item_id: 'a1', delta: 'Voice canary alpha seven confirmed.',
    });
    expect(adapter.decodeControl({
      type: 'response.output_audio_transcript.done',
      event_id: 'a-done', item_id: 'a1', transcript: 'Voice canary alpha seven confirmed.',
    })).toContainEqual(expect.objectContaining({
      type: 'transcript',
      event: expect.objectContaining({ type: 'voice.transcript.final', itemId: 'a1', text: 'Voice canary alpha seven confirmed.' }),
    }));
    // Concatenating a trailing delta onto a completed transcript duplicates the
    // spoken sentence inside one row.
    expect(adapter.decodeControl({
      type: 'response.output_audio_transcript.delta',
      event_id: 'a-d1', item_id: 'a1', delta: ' Voice canary alpha seven confirmed.',
    })).toEqual([]);
  });

  it('refuses realtime events that carry no valid provider event identity', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    // Every documented xAI realtime server message stamps `event_id`, so an
    // event without one has no identity the adapter may deduplicate or replay
    // against. Admitting it under an arrival-order id lets a resent assistant
    // delta bypass the duplicate filter and concatenate its text twice.
    const delta = { type: 'response.output_audio_transcript.delta', item_id: 'a1', delta: 'hello' } as const;
    expect(adapter.decodeControl(delta)).toEqual([]);
    expect(adapter.decodeControl(delta)).toEqual([]);
    // Present but not a stable identifier is equally unusable as a dedupe key.
    expect(adapter.decodeControl({ ...delta, event_id: '  a-d0  ' })).toEqual([]);
    expect(adapter.decodeControl({ ...delta, event_id: 'a-d0' })).toContainEqual(expect.objectContaining({
      type: 'transcript', event: expect.objectContaining({ text: 'hello', revision: 1 }),
    }));
  });

  it('starts a fresh transcript epoch when the provider replaces a refused or expired conversation identity', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    adapter.decodeControl({ type: 'conversation.created', event_id: 'conv-created-1', conversation: { id: 'conv-expired' } });
    const event = {
      type: 'conversation.item.input_audio_transcription.updated',
      event_id: 'replayed-event',
      item_id: 'user-1',
      transcript: 'old history',
    } as const;
    expect(adapter.decodeControl(event)).toContainEqual(expect.objectContaining({
      type: 'transcript', event: expect.objectContaining({ revision: 1, text: 'old history' }),
    }));
    expect(adapter.decodeControl(event)).toEqual([]);

    adapter.decodeControl({ type: 'conversation.created', event_id: 'conv-created-2', conversation: { id: 'conv-fresh' } });
    expect(adapter.decodeControl({ ...event, transcript: 'fresh turn' })).toContainEqual(expect.objectContaining({
      type: 'transcript', event: expect.objectContaining({ revision: 1, text: 'fresh turn' }),
    }));
  });

  it('does not project unknown provider payloads across the canonical SDK boundary', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });

    expect(adapter.decodeControl({
      type: 'future.provider.event',
      event_id: 'future-event-1',
      token: 'sentinel-secret-token',
      transcript: 'sentinel-private-transcript',
    })).toEqual([]);
  });

  it('buffers all function calls for a response and emits one ordered barrier batch at response.done', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    const second = {
      type: 'response.function_call_arguments.done', event_id: 't2', response_id: 'r1', call_id: 'c2', name: 'two', arguments: '{}', output_index: 1,
    };
    expect(adapter.decodeControl(second)).not.toContainEqual(expect.objectContaining({ type: 'tool_calls' }));
    expect(adapter.decodeControl({
      type: 'response.function_call_arguments.done', event_id: 't1', response_id: 'r1', call_id: 'c1', name: 'one', arguments: '{"x":1}', output_index: 0,
    })).not.toContainEqual(expect.objectContaining({ type: 'tool_calls' }));
    expect(adapter.decodeControl(second)).toEqual([]);
    expect(adapter.decodeControl({ type: 'response.done', event_id: 'done', response: { id: 'r1' } })).toContainEqual({
      type: 'tool_calls', responseId: 'r1', calls: [
        { v: 1, responseId: 'r1', callId: 'c1', toolName: 'one', order: 0, arguments: { x: 1 } },
        { v: 1, responseId: 'r1', callId: 'c2', toolName: 'two', order: 1, arguments: {} },
      ],
    });
    expect(adapter.decodeControl({ type: 'response.done', event_id: 'duplicate', response: { id: 'r1' } }))
      .not.toContainEqual(expect.objectContaining({ type: 'tool_calls' }));
  });

  it.each([
    ['equivalent', '{"options":{"limit":5,"includeArchived":false}}', true],
    ['conflicting', '{"options":{"limit":6,"includeArchived":false}}', false],
  ] as const)('settles the buffered xAI group with %s final arguments', (_case, args, publish) => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    const first = { type: 'function_call', call_id: 'lookup', name: 'lookup', arguments: '{}' };
    const second = { type: 'function_call', call_id: 'write', name: 'write', arguments: '{"options":{"includeArchived":false,"limit":5}}' };
    for (const [output_index, call] of [first, second].entries()) {
      expect(adapter.decodeControl({ ...call, type: 'response.function_call_arguments.done',
        event_id: call.call_id, response_id: 'group', output_index })).toEqual([]);
    }

    const events = adapter.decodeControl({ type: 'response.done', event_id: 'done', response: {
      id: 'group', output: [first, { ...second, arguments: args }],
    } });
    expect(events).toContainEqual({ type: 'response_finished', responseId: 'group' });
    expect(events.find(event => event.type === 'tool_calls')?.calls.map(call => call.callId))
      .toEqual(publish ? ['lookup', 'write'] : undefined);
  });

  it.each(['conflicting call ID', 'missing tool name', 'malformed arguments', 'conflicting IDs in response output',
    'malformed response output with a buffered call'] as const)(
    'withholds every xAI tool call when a sibling has %s',
    (fault) => {
      const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
      const write = {
        type: 'response.function_call_arguments.done', event_id: 'settings-write', response_id: 'settings-response',
        call_id: 'settings-call', output_index: 0, name: 'action_execute',
        arguments: JSON.stringify({ actionId: 'settings.set', input: { anchor: 'voiceConversations.audibleWaitingCue', value: false } }),
      };
      const conflict = {
        ...write, event_id: 'conflicting-call', output_index: 1,
        arguments: JSON.stringify({ actionId: 'settings.set', input: { anchor: 'voiceConversations.audibleWaitingCue', value: true } }),
      };
      const item = { type: 'function_call', call_id: write.call_id, name: write.name, arguments: write.arguments };
      const output = fault === 'conflicting IDs in response output' ? [item, { ...item, arguments: conflict.arguments }]
        : fault === 'malformed response output with a buffered call' ? [item, { ...item, call_id: 'other', arguments: '{' }]
        : [item];
      if (fault !== 'conflicting IDs in response output') {
        expect(adapter.decodeControl(write)).toEqual([]);
      }
      if (fault === 'conflicting call ID' || fault === 'missing tool name' || fault === 'malformed arguments') {
        expect(adapter.decodeControl(fault === 'conflicting call ID' ? conflict : fault === 'missing tool name' ? {
          ...conflict, call_id: 'malformed-call', name: '',
        } : { ...conflict, call_id: 'malformed-call', arguments: '{"arguments_json":"{"}' })).toEqual([]);
      }

      const done = { type: 'response.done', event_id: 'settings-finished', response: { id: write.response_id, output } };
      expect(adapter.decodeControl(done)).toEqual([{ type: 'response_finished', responseId: write.response_id }]);
      // Replaying the same provider frame cannot fall back to a formerly withheld write.
      expect(adapter.decodeControl(done)).toEqual([]);
    },
  );

  it.each(['cancelled', 'failed', 'incomplete'] as const)(
    'drops a buffered tool batch when xAI explicitly reports the response as %s',
    (status) => {
      const adapter = createXaiRealtimeProtocolAdapter({
        prepare: async () => ({ kind: 'declined', code: 'unused' }),
      });
      expect(adapter.decodeControl({
        type: 'response.function_call_arguments.done',
        event_id: `call-${status}`,
        response_id: `response-${status}`,
        call_id: `call-${status}`,
        name: 'happier_noop',
        arguments: '{}',
      })).not.toContainEqual(expect.objectContaining({ type: 'tool_calls' }));

      expect(adapter.decodeControl({
        type: 'response.done',
        event_id: `done-${status}`,
        response: { id: `response-${status}`, status },
      })).not.toContainEqual(expect.objectContaining({ type: 'tool_calls' }));

      // A stale duplicate cannot revive a batch from a response the provider
      // has already declared unsuccessful.
      expect(adapter.decodeControl({
        type: 'response.done',
        event_id: `duplicate-${status}`,
        response: { id: `response-${status}`, status: 'completed' },
      })).not.toContainEqual(expect.objectContaining({ type: 'tool_calls' }));
    },
  );

  it('keeps xAI force-message and error semantics in the provider leaf', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    expect(adapter.encodeTurnControl('send_exact_message', { text: 'Recorded.', interruptible: false })).toEqual({
      type: 'conversation.item.create',
      item: { type: 'force_message', role: 'assistant', interruptible: false, content: [{ type: 'output_text', text: 'Recorded.' }] },
    });
    expect(adapter.encodeTurnControl('cancel_response')).toEqual({ type: 'response.cancel' });
    expect(adapter.encodeTurnControl('clear_input')).toEqual({ type: 'input_audio_buffer.clear' });
    expect(adapter.decodeControl({ type: 'error', event_id: 'err-1', error: { code: 'invalid_client_secret' } })).toContainEqual({ type: 'auth_expired' });
  });

  it('encodes only turn controls supported by the documented xAI wire adapter', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    expect(adapter.encodeTurnControl('stop_session')).toBeNull();
    expect(adapter.encodeTurnControl('truncate_playback', { itemId: 'assistant-1', playedMs: 120 })).toEqual({
      type: 'conversation.item.truncate', item_id: 'assistant-1', content_index: 0, audio_end_ms: 120,
    });
  });

  it('encodes one function output per result without requesting continuation itself', () => {
    expect(encodeXaiToolResult({
      v: 1, responseId: 'r1', callId: 'c1', toolName: 'lookup', order: 0, status: 'success', output: { ok: true },
    })).toEqual({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: 'c1', output: '{"ok":true}' },
    });
  });

  it('preserves typed tool failure details in the provider output', () => {
    const details = { reason: 'inbox_owner_unavailable', retryable: true };
    const result = {
      v: 1 as const, responseId: 'r1', callId: 'c1', toolName: 'inbox_get', order: 0,
      status: 'error' as const, errorCode: 'inbox_unavailable', errorDetails: details,
    };
    expect(encodeXaiToolResult(result)).toEqual({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ ok: false, errorCode: 'inbox_unavailable', details }) },
    });
  });

  it('preserves pending calls beyond the removed local response-count cutoff', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    for (let index = 0; index < 129; index += 1) {
      adapter.decodeControl({ type: 'response.function_call_arguments.done', event_id: `call-${index}`,
        response_id: `r${index}`, call_id: `c${index}`, name: 'noop', arguments: '{}' });
    }
    expect(adapter.decodeControl({ type: 'response.done', event_id: 'done', response: { id: 'r0' } }))
      .toContainEqual(expect.objectContaining({ type: 'tool_calls', responseId: 'r0',
        calls: [expect.objectContaining({ callId: 'c0' })] }));
  });

  it('projects provider wire activity into provider-neutral speech and output edges', () => {
    const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });

    expect(adapter.decodeControl({ type: 'input_audio_buffer.speech_started', event_id: 'speech-1' }))
      .toContainEqual({ type: 'input_speech_started' });
    expect(adapter.decodeControl({ type: 'input_audio_buffer.speech_stopped', event_id: 'speech-2' }))
      .toContainEqual({ type: 'input_speech_stopped' });
    expect(adapter.decodeControl({
      type: 'response.output_audio.delta', event_id: 'audio-1', response_id: 'response-1', item_id: 'assistant-1', delta: 'AA==',
    })).toContainEqual({ type: 'assistant_output_started', itemId: 'assistant-1' });
    expect(adapter.decodeControl({
      type: 'response.output_audio.delta', event_id: 'audio-2', response_id: 'response-1', item_id: 'assistant-1', delta: 'AA==',
    })).not.toContainEqual({ type: 'assistant_output_started' });
    expect(adapter.decodeControl({
      type: 'response.output_audio.done', event_id: 'audio-3', response_id: 'response-1', item_id: 'assistant-1',
    })).not.toContainEqual({ type: 'assistant_output_stopped' });
    adapter.decodeControl({
      type: 'response.output_audio.delta', event_id: 'audio-4', response_id: 'response-2', item_id: 'assistant-2', delta: 'AA==',
    });
    expect(adapter.decodeControl({
      type: 'response.output_audio.delta', event_id: 'audio-5', response_id: 'response-2', item_id: 'assistant-3', delta: 'AA==',
    })).toContainEqual({ type: 'assistant_output_started' });
    expect(adapter.decodeControl({
      type: 'response.output_audio.done', event_id: 'audio-6', response_id: 'response-2', item_id: 'assistant-2',
    })).not.toContainEqual({ type: 'assistant_output_stopped' });
    expect(adapter.decodeControl({ type: 'response.done', event_id: 'audio-7', response: { id: 'response-2' } }))
      .not.toContainEqual({ type: 'assistant_output_stopped' });
    expect(adapter.decodeControl({ type: 'output_audio_buffer.stopped', event_id: 'playback-done' }))
      .toContainEqual({ type: 'assistant_output_stopped' });
  });

  it('normalizes both documented JSON output-audio delta spellings at the xAI leaf', () => {
    for (const type of ['response.output_audio.delta', 'response.audio.delta']) {
      const adapter = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
      expect(adapter.decodeControl({
        type,
        event_id: `${type}-event`,
        response_id: 'response-1',
        item_id: 'assistant-1',
        delta: 'AA==',
      })).toContainEqual({ type: 'assistant_output_started', itemId: 'assistant-1' });
    }
  });
});
