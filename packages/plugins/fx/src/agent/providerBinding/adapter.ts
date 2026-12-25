import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentProviderBindingAdapter, AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { buildProviderThinkingControlBody, isHappierProviderAttributionHeader, isOpenAIResponsesBearerDestinationV1, isProviderThinkingSwitchValue, projectAnthropicNativeBasePath, readAnthropicNativeCredentialOptionV1, readProviderReasoningEffortOption } from '@happier-dev/plugin-sdk/providers';

export const FX_GATEWAY_CONNECTION_URL = 'https://ai-gateway.vercel.sh/coding-agent/v1';
export const FX_PROVIDER_OWNED_ENV_KEYS = [
  'AI_GATEWAY_API_KEY', 'VERCEL_OIDC_TOKEN', 'HAPPIER_FX_PROVIDER_API_KEY', 'FX_PROVIDER', 'FX_MODEL', 'FX_AUTH_MODE', 'FX_HOME',
  'FX_GATEWAY_BASE_URL', 'FX_E2E_GATEWAY_CHAT_URL', 'FX_E2E_GATEWAY_MODELS_URL', 'FX_E2E_GATEWAY_CREDITS_URL',
] as const;

/** FX's own names for the kinds of connection its configured providers speak. */
const FX_CONFIGURED_PROTOCOLS = { 'openai-chat': 'openai-chat-completions', 'openai-responses': 'openai-responses', anthropic: 'anthropic-messages' } as const;
type FxProviderProtocol = keyof typeof FX_CONFIGURED_PROTOCOLS;

/** Native configured-provider settings shared by Provider and account launch. */
export function buildFxConfiguredProviderSettings(input: Readonly<{ modelId: string; baseUrl: string; hasCredential: boolean;
  protocol?: FxProviderProtocol; keyHeader?: 'x-api-key';
  reasoningEfforts?: Readonly<Record<string, Readonly<Record<string, unknown>>>> }>) {
  return { provider: 'happier', models: { happier: input.modelId },
    providers: { happier: { protocol: FX_CONFIGURED_PROTOCOLS[input.protocol ?? 'openai-chat'], base_url: input.baseUrl,
      auth: input.hasCredential && !input.keyHeader ? { type: 'bearer', env: 'HAPPIER_FX_PROVIDER_API_KEY' } : { type: 'none' },
      // FX signs in by bearer only; a key in another header is named there by its variable, never by its value.
      ...(input.keyHeader ? { headers: { [input.keyHeader]: { env: 'HAPPIER_FX_PROVIDER_API_KEY' } } } : {}), tool_choice_mode: 'omit',
      // FX advertises its effort control only for a model whose metadata names its levels.
      ...(input.reasoningEfforts ? { model_metadata: { [input.modelId]: { reasoning_efforts: input.reasoningEfforts } } } : {}) } } };
}

/** The selected Provider model's declared levels as the request fields of its kind; absent levels stay absent. */
function readFxReasoningEfforts(model: AgentProviderBindingMaterializeInput['binding']['selection']['model'], protocol: FxProviderProtocol) {
  const levels = (readProviderReasoningEffortOption(model)?.options ?? []).flatMap(({ value }) => {
    const body = isProviderThinkingSwitchValue(value)
      ? buildProviderThinkingControlBody(model.thinkingControl, protocol, value)
      : protocol === 'openai-chat' ? { reasoning_effort: value }
        : protocol === 'anthropic' ? { output_config: { effort: value } } : { reasoning: { effort: value } };
    return body ? [[value, body] as const] : [];
  });
  return levels.length > 0 ? Object.fromEntries(levels) : undefined;
}

const unsupported = () => new PluginError({ code: 'fx_provider_binding_unsupported',
  message: 'FX supports Chat Completions, Responses and Anthropic Messages endpoints with no authentication or one API key. Custom headers and additional credentials are unsupported.' });

export const FX_PROVIDER_BINDING_ADAPTER = Object.freeze({
  v: 1,
  adapterVersion: 1,
  prepare: () => ({ v: 1, materialization: 'configFile' }),
  materialize(input: AgentProviderBindingMaterializeInput) {
    const { binding, credential } = input;
    // The open protocol vocabulary does not narrow by comparison; restate the admitted kinds.
    const protocol = binding.endpoint.protocol === 'openai-chat' ? 'openai-chat' as const
      : binding.endpoint.protocol === 'openai-responses' ? 'openai-responses' as const
        : binding.endpoint.protocol === 'anthropic' ? 'anthropic' as const : null;
    if (input.prepared.materialization !== 'configFile' || !protocol) throw unsupported();
    // Only this exact existing contribution selects FX's proprietary Gateway
    // driver. Ordinary Chat endpoints use native configured-provider settings.
    const gateway = protocol === 'openai-chat' && binding.contributionKey === 'happier.provider.vercel-ai-gateway/vercel-ai-gateway'
      && binding.endpoint.endpointTemplateId === 'vercel-chat'
      && binding.endpoint.normalizedUrl === FX_GATEWAY_CONNECTION_URL;
    let keyHeader: 'x-api-key' | undefined;
    // FX sends this version of the Anthropic API itself, and names every other header's value by a variable.
    const sentByFx = (name: string, value: string) => gateway ? isHappierProviderAttributionHeader(name, value)
      : protocol === 'anthropic' && name.toLowerCase() === 'anthropic-version' && value === '2023-06-01';
    if (Object.entries(binding.endpoint.publicHeaders).some(([name, value]) => !sentByFx(name, value))) throw unsupported();
    if (credential.kind === 'apiKey') {
      if (!credential.value.trim() || credential.additionalCredentials?.length || credential.transport.additionalCredentials?.length
        || !credential.transport.protocols.includes(protocol) || !credential.transport.uses.includes('runtime')) throw unsupported();
      const { destination } = credential.transport;
      if (protocol === 'anthropic' && readAnthropicNativeCredentialOptionV1(destination) === 'apiKey') keyHeader = 'x-api-key';
      else if (!isOpenAIResponsesBearerDestinationV1(destination)) throw unsupported();
    } else if (gateway) throw unsupported();
    const provider = gateway ? 'gateway' : 'happier';
    const settings = gateway ? {
      provider, credential_source: 'ai_gateway_api_key', models: { [provider]: binding.selection.model.id },
    } : buildFxConfiguredProviderSettings({ modelId: binding.selection.model.id,
      // FX adds /messages to an Anthropic address itself, not /v1.
      baseUrl: protocol === 'anthropic' ? `${projectAnthropicNativeBasePath(binding.endpoint.normalizedUrl).replace(/\/$/u, '')}/v1` : binding.endpoint.normalizedUrl,
      protocol, ...(keyHeader ? { keyHeader } : {}), hasCredential: credential.kind !== 'none',
      reasoningEfforts: readFxReasoningEfforts(binding.selection.model, protocol) });
    // Native saved model preferences take precedence over FX_MODEL. Overlay
    // selected settings in the host-owned home while retaining native history.
    const values: Readonly<Record<string, string>> = {
      ...(credential.kind === 'apiKey' ? { [gateway ? 'AI_GATEWAY_API_KEY' : 'HAPPIER_FX_PROVIDER_API_KEY']: credential.value } : {}),
      FX_PROVIDER: provider, FX_MODEL: binding.selection.model.id, FX_AUTH_MODE: 'local',
    };
    return { v: 1, kind: 'configFile', nativeHome: true,
      files: [{ relativePath: '.fx/settings.json', utf8: JSON.stringify(settings), merge: 'jsonObject' }],
      env: FX_PROVIDER_OWNED_ENV_KEYS.map(name => ({ name, value: values[name] ?? null, source: 'provider' })),
    };
  },
} satisfies AgentProviderBindingAdapter);
