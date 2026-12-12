import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS,
  ElevenLabsVoiceProviderSettingsSchema,
} from '../../../protocol/voice/index.js';
import { createElevenLabsSessionPreparationService } from './sessionPreparation.js';
import { ELEVENLABS_AGENT_CLIENT_EVENTS } from '../operations.js';

const mocks = {
  alert: vi.fn(),
  requestAccountOperation: vi.fn(),
  startHostedConversation: vi.fn(),
  completeHostedConversation: vi.fn(),
  abortHostedConversation: vi.fn(),
};

function settings(input: Readonly<{
  selected?: boolean;
  billingMode: 'happier' | 'byo';
  agentId?: string | null;
  welcome?: Readonly<{ enabled: boolean; mode: 'immediate' | 'on_first_turn' }>;
}>) {
  return {
    providerId: input.selected === false ? 'local_conversation' : 'happier.voice.elevenlabs/realtime-elevenlabs',
    assistantLanguage: 'fr-FR',
    welcome: input.welcome ?? { enabled: false, mode: 'immediate' as const },
    providerConfig: ElevenLabsVoiceProviderSettingsSchema.parse({
      ...ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS,
      billingMode: input.billingMode,
      agentId: input.agentId ?? '',
    }),
  };
}

function createService(
  project: Parameters<typeof createElevenLabsSessionPreparationService>[0]['projectVoiceSettings'] = () => settings({ billingMode: 'byo', agentId: 'agent-1' }),
) {
  return createElevenLabsSessionPreparationService({
    providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
    projectVoiceSettings: project,
    alert: mocks.alert,
  });
}

function accountOperations() {
  return Object.freeze({ request: mocks.requestAccountOperation });
}

function credentials() {
  return Object.freeze({
    phase: 'prepare' as const,
    mediated: accountOperations(),
    raw: null,
  });
}

function hostedConversation() {
  return Object.freeze({
    start: mocks.startHostedConversation,
    complete: mocks.completeHostedConversation,
    abort: mocks.abortHostedConversation,
  });
}

function agentResponse(agentId = 'agent-1') {
  return {
    status: 200, finalUrl: `https://api.elevenlabs.io/v1/convai/agents/${agentId}`,
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify({
      agent_id: agentId, tags: ['happier_voice_config_v2'],
      conversation_config: { conversation: { client_events: ELEVENLABS_AGENT_CLIENT_EVENTS } },
      platform_settings: {
        auth: { enable_auth: true },
        overrides: { conversation_config_override: {
          agent: { first_message: true, language: true, prompt: { prompt: true } },
          conversation: { text_only: true },
          tts: { voice_id: true },
        } },
      },
    })),
  };
}

describe('createElevenLabsSessionPreparationService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requestAccountOperation.mockImplementation(async (request: Readonly<{
      operationId: string; parameters: Readonly<{ agentId: string }>;
    }>) => request.operationId === 'agent' ? agentResponse(request.parameters.agentId) : ({
      status: 200,
      finalUrl: 'https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=agent-1',
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(JSON.stringify({ token: 'ephemeral-token' })),
    }));
  });

  it.each([
    { agent_id: 'agent-1', tags: [] },
    { agent_id: 'agent-1', tags: ['happier_voice_config_v2'], platform_settings: { auth: { enable_auth: false } } },
    // A prior Happier agent can be secure but unable to override its greeting.
    { agent_id: 'agent-1', tags: ['happier_voice_config_v2'], platform_settings: {
      auth: { enable_auth: true }, overrides: { conversation_config_override: {
        agent: { language: true, prompt: { prompt: true } }, conversation: { text_only: true },
      } },
    } },
    // The previous configuration tag did not grant per-conversation voice selection.
    { agent_id: 'agent-1', tags: ['happier_voice_config_v2'], platform_settings: {
      auth: { enable_auth: true }, overrides: { conversation_config_override: {
        agent: { first_message: true, language: true, prompt: { prompt: true } },
        conversation: { text_only: true },
      } },
    } },
  ])('signals agent update before minting for obsolete or insecure remote config', async (agent) => {
    mocks.requestAccountOperation.mockImplementation(async (request: Readonly<{ operationId: string }>) => ({
      ...agentResponse(),
      body: new TextEncoder().encode(JSON.stringify(
        request.operationId === 'agent' ? agent : { token: 'ephemeral-token' },
      )),
    }));
    await expect(createService().prepare({
      controlSessionId: 'needs-update', requestedTargetSessionId: null,
      settings: {}, credentials: credentials(), hostedConversation: null,
      signal: new AbortController().signal, platform: 'web', textOnly: false,
    })).resolves.toMatchObject({ kind: 'declined', failure: { reason: 'realtime_agent_update_required' } });
    expect(mocks.requestAccountOperation.mock.calls.map(([request]) => request.operationId)).toEqual(['agent']);
  });

  it('requires an Agent update when assistant transcript events are disabled despite current permissions', async () => {
    const current = JSON.parse(new TextDecoder().decode(agentResponse().body));
    mocks.requestAccountOperation.mockResolvedValueOnce({
      ...agentResponse(),
      body: new TextEncoder().encode(JSON.stringify({
        ...current,
        conversation_config: { conversation: {
          client_events: ELEVENLABS_AGENT_CLIENT_EVENTS.filter(event => event !== 'agent_response'),
        } },
      })),
    });
    await expect(createService().prepare({
      controlSessionId: 'transcript-disabled', requestedTargetSessionId: null,
      settings: {}, credentials: credentials(), hostedConversation: null,
      signal: new AbortController().signal, platform: 'web', textOnly: false,
    })).resolves.toMatchObject({ kind: 'declined', failure: { reason: 'realtime_agent_update_required' } });
    expect(mocks.requestAccountOperation.mock.calls.map(([request]) => request.operationId)).toEqual(['agent']);
  });

  it.each(['de-DE', null])('uses the prepared attempt policy for SDK prompt and language instead of later settings (%s)', async (assistantLanguage) => {
    const service = createService();
    const prepared = await service.prepare({
      controlSessionId: 'voice-policy', requestedTargetSessionId: null,
      initialContext: 'Current workspace context.', settings: {},
      credentials: credentials(), hostedConversation: null,
      attemptPolicy: {
        instructions: 'Use the admitted Happier tools. Reply in de-DE.',
        assistantLanguage, welcome: { enabled: false, mode: 'immediate' },
      },
      signal: new AbortController().signal, platform: 'web', textOnly: false,
    });
    expect(prepared.kind).toBe('prepared');
    if (prepared.kind !== 'prepared') return;
    const startConfig = service.buildStartConfig({ prepared: prepared.session, settings: {} });
    expect(startConfig)
      .toMatchObject({
        overrides: { agent: {
          prompt: { prompt: expect.stringContaining('Use the admitted Happier tools. Reply in de-DE.') },
        } },
        dynamicVariables: { initialConversationContext: 'Current workspace context.' },
      });
    expect((startConfig as { overrides: { agent: { language?: string } } }).overrides.agent.language)
      .toBe(assistantLanguage ? 'de' : undefined);
    expect((startConfig as { overrides: { agent: { prompt: { prompt: string } } } }).overrides.agent.prompt.prompt)
      .toContain('{{initialConversationContext}}');
  });

  it('fails closed when the bundled settings owner is absent', async () => {
    const service = createService(vi.fn(() => ({
      ...settings({ billingMode: 'byo' }),
      providerConfig: null,
    })));
    await expect(service.prepare({
      controlSessionId: 'disabled', requestedTargetSessionId: null,
      settings: {}, credentials: credentials(), hostedConversation: null,
      signal: new AbortController().signal, platform: 'web', textOnly: false,
    })).resolves.toMatchObject({ kind: 'declined', failure: { reason: 'voice_provider_settings_unavailable' } });
    expect(mocks.startHostedConversation).not.toHaveBeenCalled();
    expect(mocks.requestAccountOperation).not.toHaveBeenCalled();
  });

  it('fails closed when the host projects malformed provider settings', async () => {
    const service = createService(vi.fn(() => ({
      ...settings({ billingMode: 'byo' }),
      providerConfig: { billingMode: 'byo', agentId: 42 },
    })));
    await expect(service.prepare({
      controlSessionId: 'invalid', requestedTargetSessionId: null,
      settings: {}, credentials: credentials(), hostedConversation: null,
      signal: new AbortController().signal, platform: 'web', textOnly: false,
    })).resolves.toMatchObject({ kind: 'declined', failure: { reason: 'voice_provider_settings_unavailable' } });
    expect(mocks.startHostedConversation).not.toHaveBeenCalled();
    expect(mocks.requestAccountOperation).not.toHaveBeenCalled();
  });

  it('fails BYO readiness closed before mint when no agent is configured', async () => {
    const service = createService(vi.fn(() => settings({ billingMode: 'byo', agentId: null })));
    await expect(service.prepare({
      controlSessionId: 'byo', requestedTargetSessionId: null,
      settings: {}, credentials: credentials(), hostedConversation: null,
      signal: new AbortController().signal, platform: 'web', textOnly: false,
    })).resolves.toMatchObject({
      kind: 'declined',
      failure: {
        reason: 'realtime_byo_not_configured',
      },
    });
    expect(mocks.alert).toHaveBeenCalledWith(
      'common.error',
      'voice.readiness.settings_missing_required_setting',
    );
  });

  it('requires the declared BYO credential only after the required Agent ID is present', async () => {
    const service = createService(vi.fn(() => settings({ billingMode: 'byo', agentId: 'agent-1' })));
    await expect(service.prepare({
      controlSessionId: 'byo-no-credential',
      requestedTargetSessionId: null,
      settings: {},
      credentials: Object.freeze({ phase: 'prepare', mediated: null, raw: null }),
      hostedConversation: null,
      signal: new AbortController().signal,
      platform: 'web',
      textOnly: false,
    })).resolves.toMatchObject({
      kind: 'declined',
      failure: {
        reason: 'voice_provider_credential_unavailable',
      },
    });
    expect(mocks.requestAccountOperation).not.toHaveBeenCalled();
  });

  it('captures the selected voice with short-lived BYO auth without later settings or inherited model changes', async () => {
    const projected = settings({ billingMode: 'byo', agentId: 'agent-1' });
    projected.providerConfig = ElevenLabsVoiceProviderSettingsSchema.parse({
      ...projected.providerConfig,
      tts: { voiceId: 'selected-voice', modelId: 'inherited-model', voiceSettings: {
        stability: 0.4, similarityBoost: 0.8, speed: 1.1,
      } },
    });
    const service = createService(vi.fn(() => projected));
    const prepared = await service.prepare({
      controlSessionId: 'control-byo', initialContext: 'context', requestedTargetSessionId: null,
      settings: {}, credentials: credentials(), hostedConversation: null,
      signal: new AbortController().signal, platform: 'web', textOnly: false,
    });
    expect(prepared).toMatchObject({ kind: 'prepared', session: { sessionConfig: { token: 'ephemeral-token' } } });
    if (prepared.kind !== 'prepared') throw new Error('expected prepared');
    projected.providerConfig = ElevenLabsVoiceProviderSettingsSchema.parse({
      ...projected.providerConfig, tts: { ...projected.providerConfig.tts, voiceId: 'later-voice' },
    });
    const config = service.buildStartConfig({ prepared: prepared.session, settings: {} });
    expect(config).toMatchObject({
      connectionType: 'webrtc', conversationToken: 'ephemeral-token',
      dynamicVariables: { sessionId: 'control-byo', initialConversationContext: 'context' },
      overrides: { tts: { voiceId: 'selected-voice' } },
    });
    expect(config).not.toHaveProperty('overrides.tts.speed');
    expect(config).not.toHaveProperty('overrides.tts.modelId');
    expect(mocks.requestAccountOperation.mock.calls.map(([request]) => request.operationId))
      .toEqual(['agent', 'conversation-token']);
    expect(mocks.requestAccountOperation).toHaveBeenCalledWith(expect.objectContaining({
      operationId: 'conversation-token',
      parameters: { agentId: 'agent-1' },
    }));
  });

  it.each(['agent', 'conversation-token'])('retires BYO preparation cancelled during %s instead of claiming an applied voice', async (operationId) => {
    const controller = new AbortController();
    mocks.requestAccountOperation.mockImplementation(async (request: Readonly<{ operationId: string }>) => {
      if (request.operationId === operationId) controller.abort();
      return request.operationId === 'agent' ? agentResponse() : {
        status: 200, finalUrl: 'https://api.elevenlabs.io/v1/convai/conversation/token', headers: {},
        body: new TextEncoder().encode(JSON.stringify({ token: 'retired-token' })),
      };
    });
    await expect(createService().prepare({
      controlSessionId: 'cancelled', requestedTargetSessionId: null,
      settings: {}, credentials: credentials(), hostedConversation: null,
      signal: controller.signal, platform: 'web', textOnly: false,
    })).resolves.toEqual({ kind: 'aborted' });
  });

  it('uses signed websocket auth for text-only BYO without composing a second welcome policy', async () => {
    mocks.requestAccountOperation.mockResolvedValueOnce(agentResponse('agent-text'));
    mocks.requestAccountOperation.mockResolvedValueOnce({
      status: 200,
      finalUrl: 'https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=agent-text',
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(JSON.stringify({ signed_url: 'wss://provider.test/session' })),
    });
    const projected = settings({
      billingMode: 'byo', agentId: 'agent-text', welcome: { enabled: true, mode: 'immediate' },
    });
    const service = createService(vi.fn(() => projected));
    const prepared = await service.prepare({
      controlSessionId: 'control-text', initialContext: 'base', requestedTargetSessionId: null,
      settings: {}, credentials: credentials(), hostedConversation: null,
      signal: new AbortController().signal, platform: 'web', textOnly: true,
    });
    if (prepared.kind !== 'prepared') throw new Error('expected prepared');
    expect(prepared.session.sessionConfig).toMatchObject({ signedUrl: 'wss://provider.test/session', textOnly: true });
    expect((prepared.session.sessionConfig as Record<string, unknown>).initialContext).toBe('base');
    expect(service.buildStartConfig({ prepared: prepared.session, settings: projected })).toMatchObject({
      connectionType: 'websocket', signedUrl: 'wss://provider.test/session', textOnly: true,
    });
    expect(mocks.requestAccountOperation).toHaveBeenCalledWith(expect.objectContaining({
      operationId: 'signed-url',
    }));
  });

  it('uses a WebRTC conversation token for native text-only BYO sessions', async () => {
    mocks.requestAccountOperation.mockResolvedValueOnce(agentResponse('agent-native'));
    mocks.requestAccountOperation.mockImplementationOnce(async (request: Readonly<{
      operationId: string;
    }>) => (
      request.operationId === 'conversation-token'
        ? {
            status: 200,
            finalUrl: 'https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=agent-native',
            headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify({ token: 'native-token' })),
          }
        : {
            status: 200,
            finalUrl: 'https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=agent-native',
            headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify({ signed_url: 'wss://provider.test/native' })),
          }
    ));
    const projected = settings({ billingMode: 'byo', agentId: 'agent-native' });
    const service = createService(vi.fn(() => projected));
    const prepared = await service.prepare({
      controlSessionId: 'control-native', requestedTargetSessionId: null,
      settings: {}, credentials: credentials(), hostedConversation: null,
      signal: new AbortController().signal, platform: 'ios', textOnly: true,
    });
    if (prepared.kind !== 'prepared') throw new Error('expected prepared');
    expect(prepared.session.sessionConfig).toMatchObject({ token: 'native-token', textOnly: true });
    expect(prepared.session.sessionConfig).not.toHaveProperty('signedUrl');
    expect(service.buildStartConfig({ prepared: prepared.session, settings: projected })).toMatchObject({
      connectionType: 'webrtc', conversationToken: 'native-token', textOnly: true,
    });
    expect(mocks.requestAccountOperation).toHaveBeenCalledWith(expect.objectContaining({
      operationId: 'conversation-token',
    }));
  });

  it('reports selection without provider work', () => {
    const projected = settings({ billingMode: 'byo', agentId: 'agent' });
    const service = createService(vi.fn(() => projected));
    expect(service.isSelected({})).toBe(true);
  });

  it('consumes the host-owned final hosted admission without owning purchase UI or retries', async () => {
    mocks.startHostedConversation.mockResolvedValueOnce({
      allowed: true, token: 'hosted-token', leaseId: 'lease-hosted',
      bindingNonce: 'nonce-hosted', expiresAtMs: 5_000,
    });
    const service = createService(vi.fn(() => settings({ billingMode: 'happier' })));
    const prepared = await service.prepare({
      controlSessionId: 'hosted', requestedTargetSessionId: 'target',
      initialContext: 'Hosted workspace context.',
      attemptPolicy: {
        instructions: 'Use the admitted tools.', assistantLanguage: null,
        welcome: { enabled: false, mode: 'immediate' },
      },
      settings: {}, credentials: Object.freeze({ phase: 'prepare', mediated: null, raw: null }), hostedConversation: hostedConversation(),
      signal: new AbortController().signal, platform: 'web', textOnly: false,
    });
    expect(prepared).toMatchObject({
      kind: 'prepared', session: {
        sessionConfig: { token: 'hosted-token', leaseId: 'lease-hosted', bindingNonce: 'nonce-hosted' },
      },
    });
    if (prepared.kind !== 'prepared') throw new Error('expected prepared');
    expect(service.buildStartConfig({ prepared: prepared.session, settings: {} })).toMatchObject({
      overrides: { agent: { prompt: { prompt: expect.stringContaining('{{initialConversationContext}}') } } },
      dynamicVariables: { initialConversationContext: 'Hosted workspace context.' },
    });
    expect(mocks.startHostedConversation).toHaveBeenCalledTimes(1);
  });

  it('alerts visibly and returns realtime_quota_exceeded without retrying on host quota_exceeded denial', async () => {
    mocks.startHostedConversation.mockResolvedValueOnce({ allowed: false, reason: 'quota_exceeded' });
    const service = createService(vi.fn(() => settings({ billingMode: 'happier' })));
    await expect(service.prepare({
      controlSessionId: 'hosted-denied', requestedTargetSessionId: 'target',
      settings: {}, credentials: Object.freeze({ phase: 'prepare', mediated: null, raw: null }),
      hostedConversation: hostedConversation(), signal: new AbortController().signal,
      platform: 'web', textOnly: false,
    })).resolves.toEqual({
      kind: 'declined',
      failure: { reason: 'realtime_quota_exceeded' },
    });
    expect(mocks.alert).toHaveBeenCalledWith('common.error', 'errors.voiceSessionLimitExpired');
    expect(mocks.startHostedConversation).toHaveBeenCalledTimes(1);
    expect(mocks.abortHostedConversation).toHaveBeenCalledTimes(1);
  });

  it('keeps a hosted allowance refusal available to the shared Voice presenter', async () => {
    const reason = 'voice_no_allowance';
    mocks.startHostedConversation.mockResolvedValueOnce({ allowed: false, reason });
    const service = createService(vi.fn(() => settings({ billingMode: 'happier' })));
    await expect(service.prepare({
      controlSessionId: 'hosted-denied', requestedTargetSessionId: null,
      settings: {}, credentials: Object.freeze({ phase: 'prepare', mediated: null, raw: null }),
      hostedConversation: hostedConversation(), signal: new AbortController().signal,
      platform: 'web', textOnly: false,
    })).resolves.toMatchObject({ kind: 'declined', failure: { reason } });
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it('fails hosted mode closed when bundled hosted authority is unavailable', async () => {
    const service = createService(vi.fn(() => settings({ billingMode: 'happier' })));
    await expect(service.prepare({
      controlSessionId: 'hosted-unavailable', requestedTargetSessionId: null,
      settings: {}, credentials: Object.freeze({ phase: 'prepare', mediated: null, raw: null }), hostedConversation: null,
      signal: new AbortController().signal, platform: 'web', textOnly: false,
    })).resolves.toMatchObject({
      kind: 'declined',
      failure: { reason: 'realtime_hosted_conversation_unavailable' },
    });
    expect(mocks.startHostedConversation).not.toHaveBeenCalled();
  });
});
