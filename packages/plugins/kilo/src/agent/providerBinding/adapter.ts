import { createHash } from 'node:crypto';

import type {
  AgentProviderBindingAdapter,
  AgentProviderBindingMaterializeInput,
  AgentProviderBindingPrepareInput,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isLiteralInlineConfigCredential, isOpenAIResponsesBearerDestinationV1, projectAnthropicNativeBasePath, readAnthropicNativeCredentialOptionV1 } from '@happier-dev/plugin-sdk/providers';

export const KILO_PROVIDER_SECRET_ENV_KEY = 'HAPPIER_KILO_PROVIDER_API_KEY';
// Keep the existing host-declared variable name for the companion slot.
const KILO_PROVIDER_COMPANION_SECRET_ENV_KEY = 'HAPPIER_KILO_PROVIDER_ANTHROPIC_API_KEY';
export const KILO_PROVIDER_COMPANION_CAPACITY = 1;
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

/** Kilo keeps the model of a conversation, so it can still name one of these after the Provider is gone. */
export function isKiloProviderBindingModel(modelId: string): boolean {
  return /^happier_[0-9a-f]{32}\//u.test(modelId);
}

function prepare(input: AgentProviderBindingPrepareInput) {
  return { v: 1, materialization: 'spawnEnv',
    adapterBindingKey: providerKey(input.agentTargetKey, bindingKey(input)) } as const;
}

type NativeCredentialOption = NonNullable<ReturnType<typeof readAnthropicNativeCredentialOptionV1>>;
type NativeCredential = Readonly<{ option: NativeCredentialOption; environmentKey: string }>;

function credentialValue(input: AgentProviderBindingMaterializeInput): Readonly<{
  secret: string | null;
  companionSecret: string | null;
  credentialHeaders: Readonly<Record<string, string>>;
  nativeCredential: NativeCredential | null;
}> {
  const protocol = input.binding.endpoint.protocol;
  if (input.credential.kind === 'none') {
    if (input.binding.runtimeCredentialTransport !== null) {
      throw new Error('Kilo provider credential does not match its selected transport');
    }
    // Responses and Anthropic SDKs require a key; the compatible Chat SDK can omit it.
    if (protocol !== 'openai-chat') throw new Error('Kilo cannot drive this wire protocol without a credential');
    return { secret: null, companionSecret: null, credentialHeaders: {}, nativeCredential: null };
  }
  const { transport, value } = input.credential;
  const destination = transport.destination;
  if (!value || JSON.stringify(input.binding.runtimeCredentialTransport) !== JSON.stringify(transport)
    || !transport.protocols.includes(protocol) || !transport.uses.includes('runtime')
    || destination.kind !== 'httpHeader'
    || (destination.format !== 'raw' && destination.format !== 'bearer')) {
    throw new Error('Kilo provider binding does not support this credential transport');
  }
  if (!isLiteralInlineConfigCredential(value)) {
    throw new Error('Kilo provider binding credential cannot be passed literally through native config');
  }
  const additional = input.credential.additionalCredentials ?? [];
  const declared = transport.additionalCredentials ?? [];
  if (declared.length > KILO_PROVIDER_COMPANION_CAPACITY || additional.length !== declared.length) {
    throw new Error('Kilo provider binding companion credentials do not match the selected transport');
  }
  const credentialHeaders: Record<string, string> = {};
  const primaryNative = protocol === 'anthropic'
    ? readAnthropicNativeCredentialOptionV1(destination)
    : isOpenAIResponsesBearerDestinationV1(destination) ? 'apiKey' : null;
  let nativeCredential: NativeCredential | null = primaryNative
    ? { option: primaryNative, environmentKey: KILO_PROVIDER_SECRET_ENV_KEY }
    : null;
  const companion = declared[0];
  let companionSecret = null;
  if (companion) {
    const supplied = additional[0];
    if (supplied?.slotId !== companion.slotId || !supplied.value || companion.destination.kind !== 'httpHeader'
      || (companion.destination.format !== 'raw' && companion.destination.format !== 'bearer')) {
      throw new Error('Kilo provider binding companion credential is unsupported');
    }
    if (!isLiteralInlineConfigCredential(supplied.value)) {
      throw new Error('Kilo provider binding companion credential cannot be passed literally through native config');
    }
    companionSecret = supplied.value;
    const companionNative = protocol === 'anthropic'
      ? readAnthropicNativeCredentialOptionV1(companion.destination)
      : protocol === 'openai-responses' && isOpenAIResponsesBearerDestinationV1(companion.destination) ? 'apiKey' : null;
    // The native SDK accepts one authentication option. Preserve the other
    // admitted credential as a header if both standard destinations are bound.
    if (companionNative && primaryNative === null) {
      nativeCredential = { option: companionNative, environmentKey: KILO_PROVIDER_COMPANION_SECRET_ENV_KEY };
    } else {
      credentialHeaders[companion.destination.name] = credentialHeaderReference(companion.destination.format, KILO_PROVIDER_COMPANION_SECRET_ENV_KEY);
    }
  }
  if (nativeCredential?.environmentKey !== KILO_PROVIDER_SECRET_ENV_KEY) {
    credentialHeaders[destination.name] = credentialHeaderReference(destination.format, KILO_PROVIDER_SECRET_ENV_KEY);
  }
  return { secret: value, companionSecret, credentialHeaders, nativeCredential };
}

function credentialHeaderReference(format: 'raw' | 'bearer', environmentKey: string): string {
  return `${format === 'bearer' ? 'Bearer ' : ''}{env:${environmentKey}}`;
}

export function buildKiloNativeUpstreamConfig({ key, npm, model, baseURL, headers = {}, apiKeyEnvironmentKey, authTokenEnvironmentKey, credentialHeaderNames = [] }: Readonly<{
  key: string; npm: string; model?: Readonly<{ id: string; name: string }>; baseURL: string;
  headers?: Readonly<Record<string, string>>; apiKeyEnvironmentKey: string | null;
  authTokenEnvironmentKey?: string;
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
          ...(authTokenEnvironmentKey ? { authToken: `{env:${authTokenEnvironmentKey}}` } : {}),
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
    const { normalizedUrl } = input.binding.endpoint;
    // Kilo's Anthropic client adds only /messages, so its address has to name the /v1.
    const baseURL = protocol === 'anthropic'
      ? `${projectAnthropicNativeBasePath(normalizedUrl).replace(/\/$/u, '')}/v1` : normalizedUrl;
    const config = buildKiloNativeUpstreamConfig({ key, npm, model: input.binding.selection.model, baseURL, headers,
      apiKeyEnvironmentKey: credential.nativeCredential?.option === 'apiKey' ? credential.nativeCredential.environmentKey : null,
      authTokenEnvironmentKey: credential.nativeCredential?.option === 'authToken' ? credential.nativeCredential.environmentKey : undefined,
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
