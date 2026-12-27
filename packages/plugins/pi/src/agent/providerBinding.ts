import type { AgentProviderBindingAdapter } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentModelDescriptor } from '@happier-dev/plugin-sdk/agents';
import { projectAnthropicNativeBasePath, readAnthropicNativeCredentialOptionV1, readProviderReasoningEffortOption } from '@happier-dev/plugin-sdk/providers';
import { PI_CONNECTED_ACCOUNT_MODEL_ENV, PI_DIRECT_AUTH_ENV_KEYS, PI_PROVIDER_SECRET_ENV_KEY } from './launchEnvironment.js';
import { PI_REQUEST_AUTH_CAPABILITY_PATH_ENV } from './auth/services/requestAuth/env.js';
import { PI_THINKING_LEVELS } from '../protocol/thinking.js';

export const PI_PROVIDER_ID = 'happier-provider';
export const PI_PROVIDER_MODELS_FILE = 'models.json';
const SECRET_ENV_KEY = PI_PROVIDER_SECRET_ENV_KEY;
export const PI_PROVIDER_OWNED_ENV_KEYS = Object.freeze([
  SECRET_ENV_KEY, PI_CONNECTED_ACCOUNT_MODEL_ENV, PI_REQUEST_AUTH_CAPABILITY_PATH_ENV,
]);

// Pi models.json interprets only key/header values as native config expressions.
// Escape literal data so it remains literal under its public template grammar.
function nativeLiteral(value: string): string {
  const escaped = value.replaceAll('$', () => '$$');
  return escaped.startsWith('!') ? `$${escaped}` : escaped;
}

export function readPiProviderModelImageSupport(
  binding?: Readonly<{ model: AgentModelDescriptor; connectionId?: string }>,
): boolean | undefined {
  if (!binding) return undefined;
  const imageInput = binding.model.capabilities?.imageInput;
  // Pi removes images for text-only entries. A person's connection can try images when the capability is unstated.
  return imageInput === 'supported' || (imageInput !== 'unsupported' && binding.connectionId !== undefined);
}

export const PI_PROVIDER_BINDING_ADAPTER = {
  v: 1, adapterVersion: 1,
  prepare: () => ({ v: 1, materialization: 'configFile' }),
  materialize(input) {
    const model = input.binding.selection.model;
    const { protocol, normalizedUrl } = input.binding.endpoint;
    const anthropic = protocol === 'anthropic';
    // Pi's Anthropic client appends /v1/messages itself and sends the key as x-api-key.
    const anthropicBearer = anthropic && input.credential.kind === 'apiKey'
      && readAnthropicNativeCredentialOptionV1(input.credential.transport.destination) === 'authToken';
    // Claude models that offer the effort "max" refuse the older thinking budget Pi sends by default.
    const effortOptions = readProviderReasoningEffortOption(model)?.options;
    const adaptiveThinking = anthropic && effortOptions?.some(({ value }) => value === 'max') === true;
    const offeredThinkingLevels = protocol === 'openai-chat' && effortOptions
      ? new Set(effortOptions.map(({ value }) => value)) : undefined;
    // Pi enables extended levels only when mapped. Null removes an unoffered default level.
    const thinkingLevelMap = offeredThinkingLevels && PI_THINKING_LEVELS.some(level => offeredThinkingLevels.has(level))
      ? Object.fromEntries(PI_THINKING_LEVELS.filter(level => level !== 'off')
        .map(level => [level, offeredThinkingLevels.has(level) ? level : null]))
      : undefined;
    // Pi refuses a model without a key; an open endpoint ignores this one.
    const credential = input.credential.kind === 'apiKey' ? input.credential.value : 'no-key';
    return {
      v: 1, kind: 'configFile', nativeHome: true,
      env: [...PI_PROVIDER_OWNED_ENV_KEYS, ...PI_DIRECT_AUTH_ENV_KEYS].map(name => ({ name, value: name === SECRET_ENV_KEY ? credential : null, source: 'provider' as const })),
      files: [{ relativePath: PI_PROVIDER_MODELS_FILE, utf8: JSON.stringify({ providers: { [PI_PROVIDER_ID]: {
        api: anthropic ? 'anthropic-messages' : protocol === 'openai-chat' ? 'openai-completions' : 'openai-responses',
        baseUrl: anthropic ? projectAnthropicNativeBasePath(normalizedUrl).replace(/\/$/u, '') : normalizedUrl,
        apiKey: '${HAPPIER_PI_PROVIDER_API_KEY}',
        ...(anthropicBearer ? { authHeader: true } : {}),
        headers: Object.fromEntries(Object.entries(input.binding.endpoint.publicHeaders).map(([name,value]) => [name,nativeLiteral(value)])),
        models: [{
          id: model.id,
          name: model.name,
          ...(readPiProviderModelImageSupport(input.binding.selection) ? { input: ['text', 'image'] } : {}),
          ...(model.capabilities?.reasoningControls === 'supported' ? { reasoning: true }
            : model.capabilities?.reasoningControls === 'unsupported' ? { reasoning: false } : {}),
          ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
          ...(model.contextWindowTokens === undefined ? {} : { contextWindow: model.contextWindowTokens }),
          ...(adaptiveThinking ? { compat: { forceAdaptiveThinking: true } }
            // Pi would send a reasoning model's instructions in OpenAI's "developer" role, which other servers refuse.
            : protocol === 'openai-chat' ? { compat: { supportsDeveloperRole: false } } : {}),
        }],
      } } }) }],
    };
  },
} satisfies AgentProviderBindingAdapter;
