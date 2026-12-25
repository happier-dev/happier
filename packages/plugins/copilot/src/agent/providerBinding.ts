import type { AgentProviderBindingAdapter, AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { isOpenAIResponsesBearerDestinationV1, projectAnthropicNativeBasePath, readAnthropicNativeCredentialOptionV1 } from '@happier-dev/plugin-sdk/providers';

export const COPILOT_PROVIDER_OWNED_ENV_KEYS = Object.freeze([
  'COPILOT_PROVIDERS_CONFIG',
  'COPILOT_PROVIDER_BASE_URL', 'COPILOT_PROVIDER_TYPE', 'COPILOT_MODEL',
  'COPILOT_PROVIDER_API_KEY', 'COPILOT_PROVIDER_BEARER_TOKEN', 'COPILOT_PROVIDER_API_KEY_COMMAND',
  'COPILOT_PROVIDER_HEADERS', 'COPILOT_PROVIDER_TRANSPORT', 'COPILOT_PROVIDER_VISION', 'COPILOT_PROVIDER_WIRE_API', 'COPILOT_PROVIDER_WIRE_MODEL', 'COPILOT_PROVIDER_MODEL_ID',
  'COPILOT_PROVIDER_AZURE_API_VERSION', 'COPILOT_PROVIDER_MAX_PROMPT_TOKENS', 'COPILOT_PROVIDER_MAX_OUTPUT_TOKENS',
] as const);

/** Native BYOK environment shared by Provider and selected-account launch. */
export function buildCopilotProviderEnvironment(input: Readonly<{
  protocol: 'openai-chat' | 'openai-responses' | 'anthropic'; baseUrl: string; modelId: string;
  credential?: Readonly<{ kind: 'bearer' | 'api-key'; value: string }>;
}>): Record<string, string> {
  return { COPILOT_PROVIDER_BASE_URL: input.baseUrl,
    COPILOT_PROVIDER_TYPE: input.protocol === 'anthropic' ? 'anthropic' : 'openai',
    ...(input.protocol === 'openai-responses' ? { COPILOT_PROVIDER_WIRE_API: 'responses' } : {}),
    COPILOT_MODEL: input.modelId,
    ...(input.credential ? { [input.credential.kind === 'bearer' ? 'COPILOT_PROVIDER_BEARER_TOKEN' : 'COPILOT_PROVIDER_API_KEY']: input.credential.value } : {}),
  };
}

async function materialize(input: AgentProviderBindingMaterializeInput) {
  const protocol = input.binding.endpoint.protocol;
  // The open protocol vocabulary (`string & {}`) does not narrow by comparison; restate the admitted kinds.
  const copilotProtocol = protocol === 'anthropic' ? 'anthropic' as const
    : protocol === 'openai-responses' ? 'openai-responses' as const
      : protocol === 'openai-chat' ? 'openai-chat' as const : null;
  if (input.prepared.materialization !== 'spawnEnv' || !copilotProtocol) {
    throw new Error('Copilot Provider binding requires OpenAI Chat, OpenAI Responses or Anthropic and a spawn environment');
  }
  let selectedCredential: Parameters<typeof buildCopilotProviderEnvironment>[0]['credential'];
  if (input.credential.kind === 'none') {
    if (input.binding.runtimeCredentialTransport !== null) {
      throw new Error('Copilot Provider binding requires its selected credential');
    }
  } else {
    const { transport, value } = input.credential;
    if (!value || JSON.stringify(transport) !== JSON.stringify(input.binding.runtimeCredentialTransport)
      || !transport.protocols.includes(protocol) || !transport.uses.includes('runtime')
      || transport.destination.kind !== 'httpHeader') {
      throw new Error('Copilot Provider binding credential does not match its selected transport');
    }
    const option = protocol === 'anthropic'
      ? readAnthropicNativeCredentialOptionV1(transport.destination)
      : isOpenAIResponsesBearerDestinationV1(transport.destination) ? 'authToken' : null;
    if (option === 'authToken') {
      selectedCredential = { kind: 'bearer', value };
    } else if (option === 'apiKey') {
      selectedCredential = { kind: 'api-key', value };
    } else {
      throw new Error('Copilot Provider binding does not support this credential transport');
    }
  }
  const { normalizedUrl } = input.binding.endpoint;
  const headers = Object.entries(input.binding.endpoint.publicHeaders).map(([name, value]) => `${name}: ${value}`);
  const values: Record<string, string> = { ...buildCopilotProviderEnvironment({ protocol: copilotProtocol,
    baseUrl: protocol === 'anthropic' ? projectAnthropicNativeBasePath(normalizedUrl) : normalizedUrl,
    modelId: input.binding.selection.model.id, ...(selectedCredential ? { credential: selectedCredential } : {}) }),
    ...(headers.length ? { COPILOT_PROVIDER_HEADERS: headers.join('\n') } : {}) };
  return { v: 1 as const, kind: 'spawnEnv' as const,
    env: COPILOT_PROVIDER_OWNED_ENV_KEYS.map(name => ({ name, value: values[name] ?? null, source: 'provider' as const })) };
}

/** GitHub Copilot CLI's documented BYOK controls apply only to this process. */
export const COPILOT_PROVIDER_BINDING_ADAPTER_V1: AgentProviderBindingAdapter = Object.freeze({
  v: 1, adapterVersion: 1,
  prepare: () => ({ v: 1 as const, materialization: 'spawnEnv' as const }),
  materialize,
});
