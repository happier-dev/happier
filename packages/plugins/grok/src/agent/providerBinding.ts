import type { AgentProviderBindingAdapter, AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';

export const GROK_PROVIDER_SECRET_ENV_KEY = 'HAPPIER_GROK_PROVIDER_API_KEY';
export const GROK_PROVIDER_OWNED_ENV_KEYS = Object.freeze([
  GROK_PROVIDER_SECRET_ENV_KEY,
  'GROK_CONFIG',
  'GROK_CONFIG_PATH',
  'XAI_API_KEY',
  'GROK_CODE_XAI_API_KEY',
] as const);

function validateCredential(input: AgentProviderBindingMaterializeInput): string {
  if (input.credential.kind !== 'apiKey') throw new Error('Grok Provider binding requires an API key');
  const { transport, value } = input.credential;
  if (!value || JSON.stringify(transport) !== JSON.stringify(input.binding.runtimeCredentialTransport)
    || !transport.protocols.includes('openai-chat') || !transport.uses.includes('runtime')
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
    if (input.prepared.materialization !== 'configFile' || input.binding.endpoint.protocol !== 'openai-chat') {
      throw new Error('Grok Provider binding requires an OpenAI Chat endpoint and native config file');
    }
    if (Object.keys(input.binding.endpoint.publicHeaders).length > 0) {
      throw new Error('Grok Provider binding cannot preserve custom public headers');
    }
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
      `base_url = ${JSON.stringify(input.binding.endpoint.normalizedUrl)}`,
      `env_key = "${GROK_PROVIDER_SECRET_ENV_KEY}"`,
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
