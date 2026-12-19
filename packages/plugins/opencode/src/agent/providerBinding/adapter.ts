import { createHash } from 'node:crypto';
import { OPEN_CODE_NATIVE_AUTH_ENV_KEYS } from '../auth/services/purposes.js';

import type {
  AgentProviderBindingAdapter,
  AgentProviderBindingMaterializeInput,
  AgentProviderBindingPrepareInput,
  AgentProviderBindingPrepared,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
  buildProviderThinkingControlBody,
  formatProviderRequestRoutingV1,
  isOpenAIResponsesBearerDestinationV1,
  isProviderThinkingSwitchValue,
  readProviderReasoningEffortOption,
} from '@happier-dev/plugin-sdk/providers';

type ProviderBindingMaterialization = Awaited<ReturnType<AgentProviderBindingAdapter['materialize']>>;
type ProviderBindingEnvOverlay = Extract<ProviderBindingMaterialization, { kind: 'spawnEnv' }>['env'];
type ProviderCredentialTransport = NonNullable<
  AgentProviderBindingMaterializeInput['binding']['runtimeCredentialTransport']
>;

const OPENCODE_PROVIDER_SECRET_ENV_KEY = 'HAPPIER_OPENCODE_PROVIDER_API_KEY';
export const OPENCODE_PROVIDER_BINDING_ADAPTER_VERSION_V1 = 1;
export const OPENCODE_CONFIG_CONTENT_ENV_KEY = 'OPENCODE_CONFIG_CONTENT';

export const OPENCODE_PROVIDER_OWNED_ENV_KEYS = Object.freeze([
  OPENCODE_PROVIDER_SECRET_ENV_KEY,
  OPENCODE_CONFIG_CONTENT_ENV_KEY,
  ...OPEN_CODE_NATIVE_AUTH_ENV_KEYS,
] as const);

const DRIVER_BY_PROTOCOL = Object.freeze({
  'openai-responses': '@ai-sdk/openai',
  'openai-chat': '@ai-sdk/openai-compatible',
} as const);

type SupportedProtocol = keyof typeof DRIVER_BY_PROTOCOL;

function createOpenCodeProviderKey(input: Readonly<{
  agentTargetKey: string;
  bindingKey: string;
}>): string {
  const digest = createHash('sha256')
    .update('happier.opencode.provider-binding.v1\0', 'utf8')
    .update(input.agentTargetKey, 'utf8')
    .update('\0', 'utf8')
    .update(input.bindingKey, 'utf8')
    .update(`\0adapter-version:${OPENCODE_PROVIDER_BINDING_ADAPTER_VERSION_V1}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `happier_${digest}`;
}

function sourceBindingKey(input: Readonly<{ bindingKey?: string; connectionId?: string }>): string {
  return input.bindingKey ?? input.connectionId
    ?? (() => { throw new Error('OpenCode provider binding requires a source binding key'); })();
}

function prepareOpenCodeProviderBindingV1(
  input: AgentProviderBindingPrepareInput,
): AgentProviderBindingPrepared {
  return {
    v: 1,
    materialization: 'spawnEnv',
    adapterBindingKey: createOpenCodeProviderKey({
      agentTargetKey: input.agentTargetKey,
      bindingKey: sourceBindingKey(input),
    }),
  };
}

function assertPreparedBindingMatches(input: AgentProviderBindingMaterializeInput): string {
  const expected = createOpenCodeProviderKey({
    agentTargetKey: input.binding.agentTargetKey,
    bindingKey: sourceBindingKey(input.binding.selection),
  });
  if (input.prepared.materialization !== 'spawnEnv'
    || input.prepared.adapterBindingKey !== expected) {
    throw new Error('OpenCode provider binding preparation does not match the resolved connection');
  }
  return expected;
}

function isSupportedProtocol(protocol: string): protocol is SupportedProtocol {
  return Object.prototype.hasOwnProperty.call(DRIVER_BY_PROTOCOL, protocol);
}

function transportsEqual(
  left: ProviderCredentialTransport | null,
  right: ProviderCredentialTransport,
): boolean {
  return left !== null && JSON.stringify(left) === JSON.stringify(right);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).sort(([left], [right]) => compareText(left, right)));
}

function resolveCredentialOptions(input: AgentProviderBindingMaterializeInput): Readonly<{
  secretValue: string | null;
  apiKey?: string;
  header?: Readonly<{ name: string; value: string }>;
  additionalRedactionValues?: string[];
}> {
  if (input.credential.kind === 'none') {
    if (input.binding.runtimeCredentialTransport !== null) {
      throw new Error('OpenCode provider binding credential does not match its selected transport');
    }
    // `@ai-sdk/openai` renders `Authorization: Bearer <apiKey>` unconditionally,
    // so there is no Responses configuration that genuinely sends no
    // authorization. The manifest narrows no-auth support to Chat Completions;
    // this refuses before launch rather than fabricating a placeholder bearer
    // that contradicts the selected credential-free Provider.
    if (input.binding.endpoint.protocol !== 'openai-chat') {
      throw new Error('OpenCode cannot drive this wire protocol without a credential');
    }
    return { secretValue: null };
  }

  const { transport, value } = input.credential;
  if (!value || !transportsEqual(input.binding.runtimeCredentialTransport, transport)) {
    throw new Error('OpenCode provider binding credential does not match its selected transport');
  }
  if (!isSupportedProtocol(input.binding.endpoint.protocol)
    || !transport.protocols.includes(input.binding.endpoint.protocol)
    || !transport.uses.includes('runtime')
    || transport.destination.kind !== 'httpHeader'
    || (transport.destination.format !== 'raw' && transport.destination.format !== 'bearer')) {
    throw new Error('OpenCode provider binding does not support this credential transport');
  }

  const envReference = `{env:${OPENCODE_PROVIDER_SECRET_ENV_KEY}}`;
  const bearer = isOpenAIResponsesBearerDestinationV1(transport.destination);
  if (input.binding.endpoint.protocol === 'openai-responses' && !bearer) {
    throw new Error('OpenCode Responses requires Authorization bearer authentication');
  }
  if (bearer) {
    return { secretValue: value, apiKey: envReference };
  }
  const renderedReference = transport.destination.format === 'bearer'
    ? `Bearer ${envReference}`
    : envReference;
  return {
    secretValue: value,
    header: { name: transport.destination.name, value: renderedReference },
    ...(transport.destination.format === 'bearer'
      ? { additionalRedactionValues: [`Bearer ${value}`] }
      : {}),
  };
}

function buildOwnedEnvironment(configContent: string, secretValue: string | null): ProviderBindingEnvOverlay {
  const values: Readonly<Record<string, string | null>> = {
    [OPENCODE_CONFIG_CONTENT_ENV_KEY]: configContent,
    [OPENCODE_PROVIDER_SECRET_ENV_KEY]: secretValue,
  };
  return OPENCODE_PROVIDER_OWNED_ENV_KEYS.map((name) => ({
    name,
    value: values[name] ?? null,
    source: 'provider' as const,
  }));
}

async function materializeOpenCodeProviderBindingV1(
  input: AgentProviderBindingMaterializeInput,
): Promise<ProviderBindingMaterialization> {
  const adapterBindingKey = assertPreparedBindingMatches(input);
  const protocol = input.binding.endpoint.protocol;
  if (!isSupportedProtocol(protocol)) {
    throw new Error('OpenCode provider binding does not support this wire protocol');
  }
  const model = input.binding.selection.model;
  const effortValues = readProviderReasoningEffortOption(model)?.options?.map(({ value }) => value) ?? [];
  const variants = effortValues.flatMap<readonly [string, Readonly<Record<string, unknown>>]>(value => {
    if (!isProviderThinkingSwitchValue(value)) return [[value, { reasoningEffort: value }]];
    const body = buildProviderThinkingControlBody(model.thinkingControl, protocol, value);
    return body ? [[value, protocol === 'openai-responses' ? { extraBody: body } : body]] : [];
  });
  // Native config expands environment/file references before consuming model
  // and header strings. Provider catalog data is literal, not native config.
  // Only this adapter may author the credential reference below.
  const literalData = JSON.stringify([
    model.id,
    model.name,
    effortValues,
    input.binding.endpoint.normalizedUrl,
    input.binding.endpoint.publicHeaders,
    input.binding.modelSettings?.requestRouting,
  ]);
  if (/\{(?:env|file):[^}]*\}/u.test(literalData)) {
    throw new Error('OpenCode Provider data cannot contain native config substitutions');
  }
  const credential = resolveCredentialOptions(input);
  const headers = sortHeaders(input.binding.endpoint.publicHeaders);
  if (credential.header) {
    const credentialName = credential.header.name.toLowerCase();
    if (Object.keys(headers).some((name) => name.toLowerCase() === credentialName)) {
      throw new Error('An OpenCode provider public header competes with the credential destination');
    }
    headers[credential.header.name] = credential.header.value;
  }

  const options = {
    baseURL: input.binding.endpoint.normalizedUrl,
    ...(credential.apiKey ? { apiKey: credential.apiKey } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
  const modelSettings = input.binding.modelSettings;
  const requestRouting = modelSettings?.requestRouting;
  const routingFormat = input.binding.requestRoutingFormat;
  const extraBody = requestRouting != null && routingFormat !== undefined
    ? formatProviderRequestRoutingV1(routingFormat, requestRouting)
    : undefined;
  const temperature = modelSettings?.temperature;
  const maxTokens = modelSettings?.maxTokens;
  // Native maxOutputTokens uses zero as "use the default" and negative values
  // are not a valid generation budget. Retain them in the catalog but refuse
  // launch rather than silently substituting a different predecessor setting.
  if (maxTokens != null && maxTokens <= 0) {
    throw new Error('OpenCode cannot preserve non-positive maxTokens in its native output-token limit');
  }
  const config = {
    $schema: 'https://opencode.ai/config.json',
    enabled_providers: [adapterBindingKey],
    model: `${adapterBindingKey}/${model.id}`,
    ...(temperature != null ? {
      agent: { build: { temperature }, plan: { temperature } },
    } : {}),
    provider: {
      [adapterBindingKey]: {
        npm: DRIVER_BY_PROTOCOL[protocol],
        name: 'Happier provider',
        options,
        models: {
          [model.id]: {
            name: model.name,
            // OpenCode V2 migrates Responses model options.extraBody to its native request body.
            ...(extraBody ? { options: { extraBody } } : {}),
            ...(variants.length > 0 ? { variants: Object.fromEntries(variants) } : {}),
            ...(temperature != null ? { temperature: true } : {}),
            // Older OpenCode versions require context alongside output and use
            // zero when the model's context window is unknown.
            ...(maxTokens != null ? { limit: { context: model.contextWindowTokens ?? 0, output: maxTokens } } : {}),
          },
        },
      },
    },
  };

  return {
    v: 1,
    kind: 'spawnEnv',
    env: buildOwnedEnvironment(JSON.stringify(config), credential.secretValue),
    ...(credential.additionalRedactionValues
      ? { additionalRedactionValues: credential.additionalRedactionValues }
      : {}),
  };
}

export const OPENCODE_PROVIDER_BINDING_ADAPTER_V1 = Object.freeze({
  v: 1,
  adapterVersion: OPENCODE_PROVIDER_BINDING_ADAPTER_VERSION_V1,
  supportsModelSettings: true,
  requestRoutingProtocols: ['openai-responses'],
  prepare: prepareOpenCodeProviderBindingV1,
  materialize: materializeOpenCodeProviderBindingV1,
} satisfies AgentProviderBindingAdapter);
