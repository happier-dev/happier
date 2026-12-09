import { createHash } from 'node:crypto';

import type {
  AgentProviderBindingAdapter,
  AgentProviderBindingMaterializeInput,
  AgentProviderBindingPrepareInput,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isOpenAIResponsesBearerDestinationV1 } from '@happier-dev/plugin-sdk/providers';

export const KILO_PROVIDER_SECRET_ENV_KEY = 'HAPPIER_KILO_PROVIDER_API_KEY';
// Keep the existing host-declared variable name for the companion slot.
const KILO_PROVIDER_COMPANION_SECRET_ENV_KEY = 'HAPPIER_KILO_PROVIDER_ANTHROPIC_API_KEY';
const DRIVERS = {
  'openai-chat': '@ai-sdk/openai-compatible',
  'openai-responses': '@ai-sdk/openai',
  anthropic: '@ai-sdk/anthropic',
} as const;

export const KILO_PROVIDER_OWNED_ENV_KEYS = Object.freeze([
  KILO_PROVIDER_SECRET_ENV_KEY, 'KILO_CONFIG_CONTENT', 'KILO_AUTH_CONTENT',
  KILO_PROVIDER_COMPANION_SECRET_ENV_KEY,
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN',
] as const);

function bindingKey(input: Readonly<{ bindingKey?: string; connectionId?: string }>): string {
  const key = input.bindingKey ?? input.connectionId;
  if (!key) throw new Error('Kilo provider binding requires a source binding key');
  return key;
}

function providerKey(agentTargetKey: string, sourceKey: string): string {
  return `happier_${createHash('sha256').update('happier.kilo.provider-binding.v1\0')
    .update(agentTargetKey).update('\0').update(sourceKey).digest('hex').slice(0, 32)}`;
}

function prepare(input: AgentProviderBindingPrepareInput) {
  return { v: 1, materialization: 'spawnEnv',
    adapterBindingKey: providerKey(input.agentTargetKey, bindingKey(input)) } as const;
}

function credentialValue(input: AgentProviderBindingMaterializeInput): Readonly<{
  secret: string | null;
  companionSecret: string | null;
  credentialHeaders: Readonly<Record<string, string>>;
  apiKeyEnvironmentKey: string | null;
}> {
  const protocol = input.binding.endpoint.protocol;
  if (input.credential.kind === 'none') {
    if (input.binding.runtimeCredentialTransport !== null) {
      throw new Error('Kilo provider credential does not match its selected transport');
    }
    // Responses and Anthropic SDKs require a key; the compatible Chat SDK can omit it.
    if (protocol !== 'openai-chat') throw new Error('Kilo cannot drive this wire protocol without a credential');
    return { secret: null, companionSecret: null, credentialHeaders: {}, apiKeyEnvironmentKey: null };
  }
  const { transport, value } = input.credential;
  const destination = transport.destination;
  if (!value || JSON.stringify(input.binding.runtimeCredentialTransport) !== JSON.stringify(transport)
    || !transport.protocols.includes(protocol) || !transport.uses.includes('runtime')
    || destination.kind !== 'httpHeader'
    || (destination.format !== 'raw' && destination.format !== 'bearer')) {
    throw new Error('Kilo provider binding does not support this credential transport');
  }
  const additional = input.credential.additionalCredentials ?? [];
  const declared = transport.additionalCredentials ?? [];
  if (declared.length > 1 || additional.length !== declared.length) {
    throw new Error('Kilo provider binding companion credentials do not match the selected transport');
  }
  const credentialHeaders: Record<string, string> = {};
  const primaryNative = protocol === 'anthropic'
    ? destination.name.toLowerCase() === 'x-api-key' && destination.format === 'raw'
    : isOpenAIResponsesBearerDestinationV1(destination);
  let apiKeyEnvironmentKey: string | null = null;
  if (primaryNative) {
    apiKeyEnvironmentKey = KILO_PROVIDER_SECRET_ENV_KEY;
  } else {
    credentialHeaders[destination.name] = credentialHeaderReference(destination.format, KILO_PROVIDER_SECRET_ENV_KEY);
  }
  const companion = declared[0];
  let companionSecret = null;
  if (companion) {
    const supplied = additional[0];
    if (supplied?.slotId !== companion.slotId || !supplied.value || companion.destination.kind !== 'httpHeader'
      || (companion.destination.format !== 'raw' && companion.destination.format !== 'bearer')) {
      throw new Error('Kilo provider binding companion credential is unsupported');
    }
    companionSecret = supplied.value;
    if (protocol === 'openai-responses' && isOpenAIResponsesBearerDestinationV1(companion.destination)) {
      apiKeyEnvironmentKey = KILO_PROVIDER_COMPANION_SECRET_ENV_KEY;
    } else {
      credentialHeaders[companion.destination.name] = credentialHeaderReference(companion.destination.format, KILO_PROVIDER_COMPANION_SECRET_ENV_KEY);
    }
  }
  return { secret: value, companionSecret, credentialHeaders, apiKeyEnvironmentKey };
}

function credentialHeaderReference(format: 'raw' | 'bearer', environmentKey: string): string {
  return `${format === 'bearer' ? 'Bearer ' : ''}{env:${environmentKey}}`;
}

export function buildKiloNativeUpstreamConfig({ key, npm, model, baseURL, headers = {}, apiKeyEnvironmentKey, credentialHeaderNames = [] }: Readonly<{
  key: string; npm: string; model?: Readonly<{ id: string; name: string }>; baseURL: string;
  headers?: Readonly<Record<string, string>>; apiKeyEnvironmentKey: string | null;
  credentialHeaderNames?: readonly string[];
}>): string {
    // Trusted Kilo config expands these tokens before JSON parsing, including
    // in model catalog text and headers supplied by an upstream Provider.
    const credentialHeaderNameSet = new Set(credentialHeaderNames.map(name => name.toLowerCase()));
    const literalConfig = JSON.stringify({ modelId: model?.id, modelName: model?.name, baseURL });
    if (/\{(?:env|file):/u.test(literalConfig)
      || Object.entries(headers).some(([name, value]) => !credentialHeaderNameSet.has(name.toLowerCase()) && /\{(?:env|file):/u.test(value))) {
      throw new Error('Kilo Provider data cannot contain native config substitutions');
    }
    if (Object.keys(headers).some(name => !credentialHeaderNameSet.has(name.toLowerCase())
      && ['authorization', 'x-api-key'].includes(name.toLowerCase()))) {
      throw new Error('A Kilo provider public header competes with the credential destination');
    }
    // KILO_CONFIG_CONTENT is trusted native configuration, so {env:...} expands
    // inside the child. No credential enters a native config or auth file.
    return JSON.stringify({
      enabled_providers: [key],
      ...(model ? { model: `${key}/${model.id}` } : {}),
      provider: { [key]: {
        npm, name: 'Happier provider',
        options: { baseURL: baseURL,
          ...(apiKeyEnvironmentKey ? { apiKey: `{env:${apiKeyEnvironmentKey}}` } : {}),
          ...(Object.keys(headers).length ? { headers } : {}) },
        ...(model ? { models: { [model.id]: { name: model.name } } } : {}),
      } },
    });
}

export const KILO_PROVIDER_BINDING_ADAPTER_V1 = Object.freeze({
  v: 1,
  adapterVersion: 1,
  prepare,
  materialize(input: AgentProviderBindingMaterializeInput) {
    const key = providerKey(input.binding.agentTargetKey, bindingKey(input.binding.selection));
    if (input.prepared.materialization !== 'spawnEnv' || input.prepared.adapterBindingKey !== key) {
      throw new Error('Kilo provider binding preparation does not match the resolved connection');
    }
    const protocol = input.binding.endpoint.protocol;
    if (!Object.hasOwn(DRIVERS, protocol)) throw new Error('Kilo provider binding does not support this wire protocol');
    const npm = DRIVERS[protocol as keyof typeof DRIVERS];
    const credential = credentialValue(input);
    const headers = { ...input.binding.endpoint.publicHeaders, ...credential.credentialHeaders };
    const publicHeaderNames = new Set(Object.keys(input.binding.endpoint.publicHeaders).map(name => name.toLowerCase()));
    if (Object.keys(credential.credentialHeaders).some(name => publicHeaderNames.has(name.toLowerCase()))) {
      throw new Error('A Kilo provider public header competes with the credential destination');
    }
    const config = buildKiloNativeUpstreamConfig({ key, npm, model: input.binding.selection.model,
      baseURL: input.binding.endpoint.normalizedUrl, headers,
      apiKeyEnvironmentKey: credential.apiKeyEnvironmentKey,
      credentialHeaderNames: Object.keys(credential.credentialHeaders) });
    return { v: 1, kind: 'spawnEnv', env: KILO_PROVIDER_OWNED_ENV_KEYS.map(name => ({
      name, source: 'provider' as const,
      value: name === KILO_PROVIDER_SECRET_ENV_KEY ? credential.secret
        : name === KILO_PROVIDER_COMPANION_SECRET_ENV_KEY ? credential.companionSecret
        : name === 'KILO_CONFIG_CONTENT' ? config
          : name === 'KILO_AUTH_CONTENT' ? '{}' : null,
    })) } as const;
  },
} satisfies AgentProviderBindingAdapter);
