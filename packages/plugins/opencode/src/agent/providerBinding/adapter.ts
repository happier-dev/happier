import { createHash } from 'node:crypto';
import { OPEN_CODE_NATIVE_AUTH_ENV_KEYS } from '../auth/services/purposes.js';

import { OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentProviderBindingAdapter,
  AgentProviderBindingMaterializeInput,
  AgentProviderBindingPrepareInput,
  AgentProviderBindingPrepared,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
  buildProviderThinkingControlBody,
  formatProviderRequestRoutingV1,
  isLiteralInlineConfigCredential,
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
const OPENCODE_PROVIDER_COMPANION_SECRET_ENV_KEY = 'HAPPIER_OPENCODE_PROVIDER_COMPANION_API_KEY';
export const OPENCODE_PROVIDER_COMPANION_CAPACITY = 1;
export const OPENCODE_PROVIDER_BINDING_ADAPTER_VERSION_V1 = 1;
export const OPENCODE_CONFIG_CONTENT_ENV_KEY = 'OPENCODE_CONFIG_CONTENT';

export const OPENCODE_PROVIDER_OWNED_ENV_KEYS = Object.freeze([
  OPENCODE_PROVIDER_SECRET_ENV_KEY,
  OPENCODE_PROVIDER_COMPANION_SECRET_ENV_KEY,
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

/** A model under this name belonged to one Happier Provider start; OpenCode's own sign-in never has it. */
export function isOpenCodeProviderBindingKey(providerId: string): boolean {
  return /^happier_[0-9a-f]{32}$/u.test(providerId);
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
  companionSecretValue?: string;
  apiKey?: string;
  headers?: Readonly<Record<string, string>>;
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
  if (!isLiteralInlineConfigCredential(value)) {
    throw new Error('OpenCode provider binding credential cannot be passed literally through native config');
  }
  if (!transportsEqual(input.binding.runtimeCredentialTransport, transport)) {
    throw new Error('OpenCode provider binding credential does not match its selected transport');
  }
  if (!isSupportedProtocol(input.binding.endpoint.protocol)
    || !transport.protocols.includes(input.binding.endpoint.protocol)
    || !transport.uses.includes('runtime')
    || transport.destination.kind !== 'httpHeader'
    || (transport.destination.format !== 'raw' && transport.destination.format !== 'bearer')) {
    throw new Error('OpenCode provider binding does not support this credential transport');
  }

  const bearer = isOpenAIResponsesBearerDestinationV1(transport.destination);
  if (input.binding.endpoint.protocol === 'openai-responses' && !bearer) {
    throw new Error('OpenCode Responses requires Authorization bearer authentication');
  }
  const declared = transport.additionalCredentials ?? [];
  const supplied = input.credential.additionalCredentials ?? [];
  if (declared.length > OPENCODE_PROVIDER_COMPANION_CAPACITY || declared.length !== supplied.length) {
    throw new Error('OpenCode provider binding companion credentials do not match the selected transport');
  }
  const headers: Record<string, string> = {};
  const additionalRedactionValues: string[] = [];
  const envReference = `{env:${OPENCODE_PROVIDER_SECRET_ENV_KEY}}`;
  if (!bearer) {
    const headerName = transport.destination.name.toLowerCase();
    headers[headerName] = transport.destination.format === 'bearer' ? `Bearer ${envReference}` : envReference;
    if (transport.destination.format === 'bearer') additionalRedactionValues.push(`Bearer ${value}`);
  }
  const companion = declared[0];
  const material = supplied[0];
  let companionSecretValue: string | undefined;
  if (companion) {
    const { destination } = companion;
    if (input.binding.endpoint.protocol !== 'openai-chat'
      || material?.slotId !== companion.slotId || !isLiteralInlineConfigCredential(material.value)
      || destination.kind !== 'httpHeader'
      || (destination.format !== 'raw' && destination.format !== 'bearer')
      || destination.name.toLowerCase() === transport.destination.name.toLowerCase()) {
      throw new Error('OpenCode provider binding companion credential is invalid');
    }
    companionSecretValue = material.value;
    const reference = `{env:${OPENCODE_PROVIDER_COMPANION_SECRET_ENV_KEY}}`;
    headers[destination.name.toLowerCase()] = destination.format === 'bearer' ? `Bearer ${reference}` : reference;
    additionalRedactionValues.push(material.value);
    if (destination.format === 'bearer') additionalRedactionValues.push(`Bearer ${material.value}`);
  }
  return {
    secretValue: value,
    ...(companionSecretValue ? { companionSecretValue } : {}),
    ...(bearer ? { apiKey: envReference } : {}),
    headers,
    ...(additionalRedactionValues.length > 0 ? { additionalRedactionValues } : {}),
  };
}

function buildOwnedEnvironment(configContent: string, credential: ReturnType<typeof resolveCredentialOptions>): ProviderBindingEnvOverlay {
  const values: Readonly<Record<string, string | null>> = {
    [OPENCODE_CONFIG_CONTENT_ENV_KEY]: configContent,
    [OPENCODE_PROVIDER_SECRET_ENV_KEY]: credential.secretValue,
    [OPENCODE_PROVIDER_COMPANION_SECRET_ENV_KEY]: credential.companionSecretValue ?? null,
  };
  return OPENCODE_PROVIDER_OWNED_ENV_KEYS.map((name) => ({
    name,
    value: values[name] ?? null,
    source: 'provider' as const,
  }));
}

// Native config substitutes environment and file references before reading Provider data.
export function assertOpenCodeProviderConfigLiteral(values: readonly unknown[]): void {
  if (/\{(?:env|file):[^}]*\}/u.test(JSON.stringify(values))) {
    throw new Error('OpenCode Provider data cannot contain native config substitutions');
  }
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
  // Only this adapter may author the credential reference below.
  assertOpenCodeProviderConfigLiteral([
    model.id,
    model.name,
    effortValues,
    input.binding.endpoint.normalizedUrl,
    input.binding.endpoint.publicHeaders,
    input.binding.modelSettings?.requestRouting,
  ]);
  const credential = resolveCredentialOptions(input);
  const credentialHeaders = credential.headers ?? {};
  if (Object.keys(input.binding.endpoint.publicHeaders).some((name) => {
    const normalized = name.toLowerCase();
    return Object.hasOwn(credentialHeaders, normalized) || Boolean(credential.apiKey && normalized === 'authorization');
  })) {
    throw new Error('An OpenCode provider public header competes with the credential destination');
  }
  const headers = sortHeaders({ ...input.binding.endpoint.publicHeaders, ...credentialHeaders });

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
    ...OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG,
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
    env: buildOwnedEnvironment(JSON.stringify(config), credential),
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
