import { describe, expect, it, vi } from 'vitest';
import type { VoiceAccountOperationService } from '@happier-dev/plugin-sdk/voice';

import {
  ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS,
  ElevenLabsVoiceProviderSettingsSchema,
} from '../../protocol/voice/index.js';
import {
  ELEVENLABS_AGENT_CLIENT_EVENTS,
  provisionElevenLabsWithAccountOperations,
} from './operations.js';

const ELEVENLABS_AGENT_CONFIG_TAG = 'happier_voice_config_v2';
const ELEVENLABS_AGENT_PLATFORM_SETTINGS = {
  auth: { enable_auth: true },
  overrides: {
    conversation_config_override: {
      agent: { first_message: true, language: true, prompt: { prompt: true } },
      conversation: { text_only: true },
      tts: { voice_id: true },
    },
  },
};

const ACCOUNT_VOICE_CATALOG = Object.freeze({
  voices: [{ voice_id: 'voice_1', name: 'Rachel' }],
});

function createProvisionTtsSettings() {
  return ElevenLabsVoiceProviderSettingsSchema.parse({
    ...ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS,
    tts: {
      voiceId: 'voice_1',
      modelId: null,
      voiceSettings: {
        stability: 0.4,
        similarityBoost: 0.8,
        speed: 1.1,
      },
    },
  }).tts;
}

function makeTools(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    name: `tool_${String(idx).padStart(2, '0')}`,
    description: `Tool description ${idx}`,
    parameters: {
      type: 'object',
      properties: {
        arg: { type: 'string', description: `Arg ${idx}` },
      },
      required: ['arg'],
    },
  }));
}

function jsonResponse(operationId: string, body: unknown) {
  return Object.freeze({
    status: 200,
    finalUrl: `https://api.elevenlabs.io/${operationId}`,
    headers: Object.freeze({ 'content-type': 'application/json' }),
    body: new TextEncoder().encode(JSON.stringify(body)),
  });
}

describe('ElevenLabs voice provisioning W30-K cost contracts', () => {
  it('runs missing tool creation and stale tool deletion with bounded concurrency while preserving exact toolIds order', async () => {
    let inFlightCreates = 0;
    let peakConcurrentCreates = 0;
    let inFlightDeletes = 0;
    let peakConcurrentDeletes = 0;
    let createdAgentBody: Record<string, unknown> | undefined;
    let updatedAgentBody: Record<string, unknown> | undefined;

    const request = vi.fn<VoiceAccountOperationService['request']>(async (input) => {
      if (input.operationId === 'voices') return jsonResponse('voices', ACCOUNT_VOICE_CATALOG);
      if (input.operationId === 'create-tool') {
        inFlightCreates += 1;
        if (inFlightCreates > peakConcurrentCreates) peakConcurrentCreates = inFlightCreates;
        try {
          await new Promise((resolve) => setTimeout(resolve, 10));
          const name = String(((input.parameters as { body?: { tool_config?: { name?: string } } }).body?.tool_config?.name) ?? 'unknown');
          return jsonResponse('create-tool', { id: `id_${name}` });
        } finally {
          inFlightCreates -= 1;
        }
      }
      if (input.operationId === 'delete-tool') {
        inFlightDeletes += 1;
        if (inFlightDeletes > peakConcurrentDeletes) peakConcurrentDeletes = inFlightDeletes;
        try {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return jsonResponse('delete-tool', {});
        } finally {
          inFlightDeletes -= 1;
        }
      }
      if (input.operationId === 'create-agent') {
        createdAgentBody = (input.parameters as { body: Record<string, unknown> }).body;
        return jsonResponse('create-agent', { agent_id: 'agent_new' });
      }
      if (input.operationId === 'update-agent') {
        updatedAgentBody = (input.parameters as { body: Record<string, unknown> }).body;
        return jsonResponse('update-agent', { agent_id: 'agent_upd' });
      }
      if (input.operationId === 'agent') {
        const agentId = (input.parameters as { agentId?: string }).agentId;
        if (agentId === 'agent_new') {
          return jsonResponse('agent', {
            agent_id: 'agent_new',
            tags: [ELEVENLABS_AGENT_CONFIG_TAG],
            conversation_config: { conversation: { client_events: ELEVENLABS_AGENT_CLIENT_EVENTS } },
            platform_settings: ELEVENLABS_AGENT_PLATFORM_SETTINGS,
          });
        }
        return jsonResponse('agent', {
          agent_id: 'agent_upd',
          tags: [ELEVENLABS_AGENT_CONFIG_TAG],
          conversation_config: {
            conversation: { client_events: ELEVENLABS_AGENT_CLIENT_EVENTS },
            agent: {
              prompt: {
                tool_ids: updatedAgentBody
                  ? []
                  : Array.from({ length: 12 }, (_, idx) => `stale_${idx}`),
              },
            },
          },
          platform_settings: ELEVENLABS_AGENT_PLATFORM_SETTINGS,
        });
      }
      if (input.operationId === 'tools') {
        return jsonResponse('tools', { tools: [], has_more: false, next_cursor: null });
      }
      throw new Error(`Unexpected operation ${input.operationId}`);
    });

    const tools = makeTools(12);
    const created = await provisionElevenLabsWithAccountOperations({
      accountOperations: { request },
      request: {
        kind: 'create',
        prompt: 'Create voice agent.',
        tools,
        tts: createProvisionTtsSettings(),
      },
      signal: new AbortController().signal,
    });

    expect(created).toEqual({ ok: true, agentId: 'agent_new' });
    expect(peakConcurrentCreates).toBeGreaterThanOrEqual(3);
    expect(peakConcurrentCreates).toBeLessThanOrEqual(6);
    expect(createdAgentBody).toMatchObject({
      conversation_config: {
        agent: {
          prompt: {
            tool_ids: tools.map((tool) => `id_${tool.name}`),
          },
        },
      },
    });

    // Update with 12 stale tools replaced by 0 tools must delete stale tools with bounded concurrency
    // AND skip listing workspace tools when request.tools is empty.
    const toolsCallsBeforeUpdate = request.mock.calls.filter(([call]) => call.operationId === 'tools').length;
    const updated = await provisionElevenLabsWithAccountOperations({
      accountOperations: { request },
      request: {
        kind: 'update',
        agentId: 'agent_upd',
        prompt: 'Updated voice agent.',
        tools: [],
        tts: createProvisionTtsSettings(),
      },
      signal: new AbortController().signal,
    });

    expect(updated).toEqual({ ok: true, updated: true });
    expect(peakConcurrentDeletes).toBeGreaterThanOrEqual(3);
    expect(peakConcurrentDeletes).toBeLessThanOrEqual(6);
    const toolsCallsAfterUpdate = request.mock.calls.filter(([call]) => call.operationId === 'tools').length;
    expect(toolsCallsAfterUpdate - toolsCallsBeforeUpdate).toBe(0);
  });

  it('skips paginating workspace tools on update when the selected agent currently owns zero tools', async () => {
    let toolsRequests = 0;
    const request = vi.fn<VoiceAccountOperationService['request']>(async (input) => {
      if (input.operationId === 'voices') return jsonResponse('voices', ACCOUNT_VOICE_CATALOG);
      if (input.operationId === 'tools') {
        toolsRequests += 1;
        return jsonResponse('tools', { tools: [], has_more: false, next_cursor: null });
      }
      if (input.operationId === 'create-tool') {
        return jsonResponse('create-tool', { id: 'tool_created_0' });
      }
      if (input.operationId === 'update-agent') {
        return jsonResponse('update-agent', { agent_id: 'agent_empty' });
      }
      if (input.operationId === 'agent') {
        return jsonResponse('agent', {
          agent_id: 'agent_empty',
          tags: [ELEVENLABS_AGENT_CONFIG_TAG],
          conversation_config: {
            conversation: { client_events: ELEVENLABS_AGENT_CLIENT_EVENTS },
            agent: { prompt: { tool_ids: [] } },
          },
          platform_settings: ELEVENLABS_AGENT_PLATFORM_SETTINGS,
        });
      }
      throw new Error(`Unexpected operation ${input.operationId}`);
    });

    await expect(provisionElevenLabsWithAccountOperations({
      accountOperations: { request },
      request: {
        kind: 'update',
        agentId: 'agent_empty',
        prompt: 'Update empty agent.',
        tools: makeTools(1),
        tts: createProvisionTtsSettings(),
      },
      signal: new AbortController().signal,
    })).resolves.toEqual({ ok: true, updated: true });

    expect(toolsRequests).toBe(0);
  });
});
