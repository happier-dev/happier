import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentExecutionRunOpenRequest, AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';

export const DEEPSEC_PROVIDER_ENV_KEYS = Object.freeze([
  'AI_GATEWAY_API_KEY', 'VERCEL_OIDC_TOKEN',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'OPENAI_BASE_URL',
] as const);

export function buildDeepSecLaunchEnvironment(values: Readonly<Record<string, string>> = {}): Readonly<Record<string, string>> {
  // Empty values suppress repository dotenv and competing ambient credentials,
  // including when the selected route uses a stored native login.
  return Object.freeze({ ...values, ...Object.fromEntries(DEEPSEC_PROVIDER_ENV_KEYS.map(name => [name, values[name] ?? ''])) });
}

export function readDeepSecLaunchEnvironment(environment: AgentExecutionRunOpenRequest['launchEnvironment']) {
  const unset = new Set(environment?.unset.map(key => key.toUpperCase()));
  return Object.fromEntries(Object.entries(environment?.values ?? {})
    .map(([key, value]) => [key, unset.has(key.toUpperCase()) ? '' : value]));
}

export function omitDeepSecProviderEnvironment(values: Readonly<Record<string, string>>) {
  return Object.fromEntries(Object.entries(values).filter(([key]) =>
    !DEEPSEC_PROVIDER_ENV_KEYS.some(owned => owned === key.toUpperCase())));
}

export type DeepSecProviderRoute = Readonly<{
  model: string;
  baseUrl: string;
}> & (Readonly<{ agent: 'codex'; provider: 'openai' }> | Readonly<{ agent: 'claude'; provider: 'anthropic' }>);

function isConfigObject(value: JsonValue | undefined): value is Readonly<Record<string, JsonValue>> {
  return value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value);
}

function isHappierAttribution(name: string, value: unknown): boolean {
  const header = name.toLowerCase();
  return (header === 'http-referer' && value === 'https://happier.dev')
    || (header === 'x-title' && value === 'Happier');
}

export function resolveDeepSecProviderRoute(input: Readonly<{
  protocol: string;
  normalizedUrl: string | null;
  model: string;
}>): DeepSecProviderRoute {
  if (input.protocol !== 'openai-responses') {
    throw new PluginError({ code: 'deepsec_provider_transport_unsupported', message: 'DeepSec Codex requires OpenAI Responses protocol.' });
  }
  if (!input.normalizedUrl || !input.model.trim()) throw new Error('DeepSec Provider binding requires an endpoint and model');
  const url = new URL(input.normalizedUrl);
  // DeepSec 2.3.16 codex-sdk.ts appends /v1 unless the supplied URL ends in
  // /v1. Refuse endpoints it would silently rewrite, including query strings.
  if (!/\/v1\/?$/.test(url.pathname) || url.search || url.hash) {
    throw new PluginError({ code: 'deepsec_provider_endpoint_unsupported', message: 'DeepSec Responses endpoint must end in /v1 without a query or fragment' });
  }
  return {
    agent: 'codex',
    provider: 'openai',
    model: input.model,
    baseUrl: input.normalizedUrl,
  };
}

/** Consume the runner owner's materialization; DeepSec does not read Codex
 * config.toml, so its SDK needs the selected bearer under OPENAI_API_KEY. */
export function readDeepSecProviderLaunch(binding: Pick<AgentSessionProviderBinding, 'model' | 'upstream' | 'materialization'>, environment: Readonly<{
  values: Readonly<Record<string, string>>;
  unset: readonly string[];
}> | undefined) {
  const values = readDeepSecLaunchEnvironment(environment);
  const nativeValues = omitDeepSecProviderEnvironment(values);
  const unsupported = () => new PluginError({ code: 'deepsec_provider_transport_unsupported',
    message: 'DeepSec cannot preserve the selected runner Provider transport. Choose another model access route.' });
  if (binding.upstream.protocol === 'anthropic' && binding.materialization.kind === 'spawnEnv') {
    const baseUrl = binding.upstream.normalizedUrl;
    if (!baseUrl || !(values.ANTHROPIC_API_KEY || values.ANTHROPIC_AUTH_TOKEN)) throw unsupported();
    // DeepSec 2.3.16's buildClaudeEnv forwards these headers only on its recognized Gateway URLs.
    const gatewayBase = baseUrl.replace(/\/+$/, '');
    const forwardsHeaders = gatewayBase === 'https://ai-gateway.vercel.sh' || gatewayBase === 'https://ai-gateway.vercel.sh/v1';
    const customHeaders = values.ANTHROPIC_CUSTOM_HEADERS ?? '';
    if (!forwardsHeaders && customHeaders.split('\n').filter(line => line.trim()).some(line => {
      const separator = line.indexOf(':');
      return separator < 0 || !isHappierAttribution(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
    })) throw unsupported();
    const route: DeepSecProviderRoute = { agent: 'claude', provider: 'anthropic', model: binding.model.id, baseUrl };
    return { route, environment: buildDeepSecLaunchEnvironment({ ...nativeValues,
      ANTHROPIC_API_KEY: values.ANTHROPIC_API_KEY ?? '', ANTHROPIC_AUTH_TOKEN: values.ANTHROPIC_AUTH_TOKEN ?? '',
      ANTHROPIC_BASE_URL: route.baseUrl, ANTHROPIC_CUSTOM_HEADERS: forwardsHeaders ? customHeaders : '' }) };
  }
  const route = resolveDeepSecProviderRoute({ ...binding.upstream, model: binding.model.id });
  let key = values.OPENAI_API_KEY;
  if (binding.materialization.kind === 'engineConfig') {
    const { modelProvider, config } = binding.materialization.engineConfig;
    if (typeof modelProvider !== 'string' || !isConfigObject(config)) throw unsupported();
    const provider = config[`model_providers.${modelProvider}`];
    if (!isConfigObject(provider) || typeof provider.env_key !== 'string') throw unsupported();
    // The pinned Codex SDK generates its own config and drops the host's header maps.
    const { http_headers: headers, env_http_headers: envHeaders } = provider;
    if (headers !== undefined && (!isConfigObject(headers)
      || Object.entries(headers).some(([name, value]) => !isHappierAttribution(name, value)))) throw unsupported();
    if (envHeaders !== undefined && (!isConfigObject(envHeaders) || Object.keys(envHeaders).length > 0)) throw unsupported();
    key = values[provider.env_key];
  } else if (binding.materialization.kind !== 'spawnEnv') throw unsupported();
  if (!key?.trim()) throw unsupported();
  return { route, environment: buildDeepSecLaunchEnvironment({ ...nativeValues,
    OPENAI_API_KEY: key, OPENAI_BASE_URL: route.baseUrl }) };
}

/** The runner already translated its connected account into a native transport. */
export function readDeepSecConnectedAccountLaunch(
  materialization: AgentSessionProviderBinding['materialization'],
  environment: AgentExecutionRunOpenRequest['launchEnvironment'],
  agent: 'claude' | 'codex',
  model: string,
) {
  const values = readDeepSecLaunchEnvironment(environment);
  const unsupported = () => new PluginError({ code: 'deepsec_runner_account_unsupported',
    message: 'DeepSec cannot preserve the selected runner account. Choose another model access route.' });
  let binding: Pick<AgentSessionProviderBinding, 'model' | 'upstream' | 'materialization'>;
  if (agent === 'claude' && materialization.kind === 'spawnEnv') {
    binding = { model: { id: model, name: model },
      upstream: { protocol: 'anthropic', normalizedUrl: values.ANTHROPIC_BASE_URL || 'https://api.anthropic.com', credential: 'apiKey' },
      materialization };
  } else if (agent === 'codex' && materialization.kind === 'engineConfig') {
    const { modelProvider, config } = materialization.engineConfig;
    if (typeof modelProvider !== 'string' || !isConfigObject(config)) throw unsupported();
    const provider = config[`model_providers.${modelProvider}`];
    if (!isConfigObject(provider) || typeof provider.base_url !== 'string' || provider.wire_api !== 'responses') throw unsupported();
    binding = { model: { id: model, name: model },
      upstream: { protocol: 'openai-responses', normalizedUrl: provider.base_url, credential: 'apiKey' }, materialization };
  } else throw unsupported();
  return readDeepSecProviderLaunch(binding, environment);
}
