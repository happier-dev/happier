import type { VoiceCredentialAccess } from '@happier-dev/plugin-sdk/voice';

import { ELEVENLABS_AGENT_CLIENT_EVENTS } from '../src/ui/voice/operations.js';

export function createElevenLabsByoCredentials(
  agentId: string,
  auth: Readonly<{ token: string } | { signedUrl: string }>,
): VoiceCredentialAccess<'prepare'> {
  return {
    phase: 'prepare',
    raw: null,
    mediated: {
      async request({ operationId, parameters }) {
        if (parameters.agentId !== agentId) throw new Error('Unexpected ElevenLabs agent');
        const apiUrl = 'https://api.elevenlabs.io/v1/convai';
        const authQuery = `agent_id=${encodeURIComponent(agentId)}`;
        const response = (finalUrl: string, value: unknown) => ({
          status: 200,
          finalUrl,
          headers: { 'content-type': 'application/json' },
          body: new TextEncoder().encode(JSON.stringify(value)),
        });
        if (operationId === 'agent') {
          return response(`${apiUrl}/agents/${encodeURIComponent(agentId)}`, {
            agent_id: agentId,
            tags: ['happier_voice_config_v2'],
            conversation_config: { conversation: { client_events: ELEVENLABS_AGENT_CLIENT_EVENTS } },
            platform_settings: {
              auth: { enable_auth: true },
              overrides: { conversation_config_override: {
                agent: { first_message: true, language: true, prompt: { prompt: true } },
                conversation: { text_only: true },
                tts: { voice_id: true },
              } },
            },
          });
        }
        if (operationId === 'conversation-token' && 'token' in auth) {
          return response(`${apiUrl}/conversation/token?${authQuery}`, { token: auth.token });
        }
        if (operationId === 'signed-url' && 'signedUrl' in auth) {
          return response(`${apiUrl}/conversation/get-signed-url?${authQuery}`, { signed_url: auth.signedUrl });
        }
        throw new Error(`Unexpected ElevenLabs operation: ${operationId}`);
      },
    },
  };
}
