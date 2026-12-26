import type { ConnectedAccountMaterialization } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildKimiSelectedModelConfig } from './models.js';
import { KIMI_ACCESS_TOKEN_ENV, KIMI_NATIVE_OAUTH } from './service.js';

const KIMI_NATIVE_TOOLS = { moonshot_search: 'search', moonshot_fetch: 'fetch' } as const;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
/** Pure representation: the host alone creates the private home and applies environment. */
export async function materializeKimiConfig(input: Readonly<{
  modelResponse: unknown; apiBase: string; accessToken: string; selectedConfig?: string | null;
  existingConfig?: Uint8Array;
}>): Promise<Extract<ConnectedAccountMaterialization, { kind: 'files' }>> {
  const { parse, stringify } = await import('smol-toml');
  const existing = input.existingConfig ? parse(new TextDecoder().decode(input.existingConfig)) : {};
  const selected = input.selectedConfig ? record(JSON.parse(input.selectedConfig)) : {};
  const aliases = record(selected.models);
  const defaultAlias = typeof selected.default_model === 'string' ? record(aliases[selected.default_model]) : {};
  const defaultModel = typeof defaultAlias.model === 'string' ? `kimi-code/${defaultAlias.model}` : undefined;
  const catalog = buildKimiSelectedModelConfig(input.modelResponse, input.apiBase, defaultModel);
  const services = record({ ...record(existing.services), ...record(selected.services) });
  for (const [name, endpoint] of Object.entries(KIMI_NATIVE_TOOLS)) {
    if (!Object.hasOwn(services, name)) continue;
    const { oauth: _oauth, api_key: _apiKey, api_key_env: _env, ...service } = record(services[name]);
    services[name] = { ...service, base_url: `${input.apiBase}/${endpoint}`, api_key: input.accessToken };
  }
  const config = { ...existing, ...selected, ...catalog, services };
  return {
    kind: 'files',
    files: { 'config.toml': new TextEncoder().encode(stringify(config)) },
    modelContextWindows: Object.fromEntries(Object.entries(catalog.models)
      .map(([id, model]) => [id, model.max_context_size])),
  };
}

/** Enable native per-request credential reads without changing model or tool headers. */
export function configureKimiNativeSignIn(config: Record<string, unknown>, launchToken?: string): Record<string, unknown> | null {
  const providers = record(config.providers);
  const model = record(providers['happier:kimi-code']);
  const oauth = record(model.oauth);
  const usesOAuth = oauth.storage === KIMI_NATIVE_OAUTH.storage && oauth.key === KIMI_NATIVE_OAUTH.key;
  if (usesOAuth === (launchToken === undefined) || (!usesOAuth && model.api_key_env !== KIMI_ACCESS_TOKEN_ENV)) return null;
  const { api_key_env: _modelEnv, api_key: _modelKey, oauth: _modelOAuth, ...modelSettings } = model;
  const services = { ...record(config.services) };
  for (const name of Object.keys(KIMI_NATIVE_TOOLS)) {
    if (!Object.hasOwn(services, name)) continue;
    const { api_key: _apiKey, api_key_env: _env, oauth: _oauth, ...settings } = record(services[name]);
    services[name] = launchToken === undefined
      ? { ...settings, api_key: '', oauth: KIMI_NATIVE_OAUTH } : { ...settings, api_key: launchToken };
  }
  const signIn = launchToken === undefined ? { oauth: KIMI_NATIVE_OAUTH } : { api_key_env: KIMI_ACCESS_TOKEN_ENV };
  return { ...config, providers: { ...providers, 'happier:kimi-code': { ...modelSettings, ...signIn } }, services };
}
