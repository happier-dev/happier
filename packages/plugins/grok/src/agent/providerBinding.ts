import type { AgentProviderBindingAdapter, AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectAnthropicNativeBasePath } from '@happier-dev/plugin-sdk/providers';

export const GROK_PROVIDER_SECRET_ENV_KEY = 'HAPPIER_GROK_PROVIDER_API_KEY';
export const GROK_PROVIDER_OWNED_ENV_KEYS = Object.freeze([
  GROK_PROVIDER_SECRET_ENV_KEY,
  'GROK_CONFIG',
  'GROK_CONFIG_PATH',
  'XAI_API_KEY',
  'GROK_CODE_XAI_API_KEY',
] as const);

/** Grok's own names for the kinds of connection its custom models speak; Chat is its default and stays unnamed. */
const GROK_API_BACKENDS: Readonly<Record<string, string | null>> = { 'openai-chat': null, 'openai-responses': 'responses', anthropic: 'messages' };

function validateCredential(input: AgentProviderBindingMaterializeInput): string {
  if (input.credential.kind !== 'apiKey') throw new Error('Grok Provider binding requires an API key');
  const { transport, value } = input.credential;
  if (!value || JSON.stringify(transport) !== JSON.stringify(input.binding.runtimeCredentialTransport)
    || !transport.protocols.includes(input.binding.endpoint.protocol) || !transport.uses.includes('runtime')
    || transport.destination.kind !== 'httpHeader'
    || transport.destination.name.toLowerCase() !== 'authorization'
    || transport.destination.format !== 'bearer') {
    throw new Error('Grok Provider binding supports only Authorization bearer credentials');
  }
  return value;
}

export const GROK_PROVIDER_BINDING_ADAPTER_V1 = Object.freeze({
  v: 1,
  adapterVersion: 1,
  prepare: () => ({ v: 1 as const, materialization: 'configFile' as const }),
  materialize(input: AgentProviderBindingMaterializeInput) {
    const { protocol, normalizedUrl } = input.binding.endpoint;
    const apiBackend = Object.hasOwn(GROK_API_BACKENDS, protocol) ? GROK_API_BACKENDS[protocol] : undefined;
    if (input.prepared.materialization !== 'configFile' || apiBackend === undefined) {
      throw new Error('Grok Provider binding requires an OpenAI Chat, OpenAI Responses or Anthropic endpoint and native config file');
    }
    // Grok adds /messages to an Anthropic address itself, not /v1.
    const baseUrl = protocol === 'anthropic' ? `${projectAnthropicNativeBasePath(normalizedUrl).replace(/\/$/u, '')}/v1` : normalizedUrl;
    const headers = Object.entries(input.binding.endpoint.publicHeaders).map(([name, value]) => `${JSON.stringify(name)} = ${JSON.stringify(value)}`);
    const secret = validateCredential(input);
    const modelId = JSON.stringify(input.binding.selection.model.id);
    // Grok's environment overlay drops per-model endpoints and credential references.
    // Per-model auth also keeps the Provider key out of Grok's global API-key login.
    const config = [
      '[models]',
      `default = ${modelId}`,
      '',
      `[model.${modelId}]`,
      `model = ${modelId}`,
      `base_url = ${JSON.stringify(baseUrl)}`,
      ...(apiBackend ? [`api_backend = "${apiBackend}"`] : []),
      `env_key = "${GROK_PROVIDER_SECRET_ENV_KEY}"`,
      ...(headers.length ? [`extra_headers = { ${headers.join(', ')} }`] : []),
      '',
      '[auth]',
      'preferred_method = "api_key"',
      '',
    ].join('\n');
    return {
      v: 1 as const,
      kind: 'configFile' as const,
      nativeHome: true as const,
      env: GROK_PROVIDER_OWNED_ENV_KEYS.map(name => ({
        name,
        value: name === GROK_PROVIDER_SECRET_ENV_KEY ? secret : null,
        source: 'provider' as const,
      })),
      files: [{ relativePath: 'config.toml', utf8: config }],
    };
  },
} satisfies AgentProviderBindingAdapter);
