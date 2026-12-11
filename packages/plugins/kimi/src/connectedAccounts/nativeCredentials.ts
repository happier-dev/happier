export function parseKimiNodeCredentials(value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid Kimi native credentials');
  }
  const obj = value as Record<string, unknown>;
  const { access_token, refresh_token, expires_at, expires_in, scope, token_type } = obj;
  if (typeof access_token !== 'string' || access_token.length < 1
    || typeof refresh_token !== 'string' || refresh_token.length < 1
    || typeof expires_at !== 'number' || !Number.isFinite(expires_at) || expires_at < 0
    || (expires_in !== undefined && (typeof expires_in !== 'number' || !Number.isFinite(expires_in) || expires_in < 0))
    || (scope !== undefined && typeof scope !== 'string')
    || (token_type !== undefined && typeof token_type !== 'string')) {
    throw new Error('Invalid Kimi native credentials');
  }
  return { accessToken: access_token, refreshToken: refresh_token,
    expiresAtMs: expires_at * 1000, scope, tokenType: token_type, expiresIn: expires_in };
}
function failure(code: string): never {
  throw Object.assign(new Error('Kimi Node configuration is unavailable or unsupported'), { code });
}
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Input is a parsed Node config.toml, never the old Python config or a profile inventory. */
export function resolveKimiNodeCredentialReference(value: unknown) {
  const config = record(value);
  const models = record(config.models);
  const model = typeof config.default_model === 'string' ? config.default_model : '';
  if (!model || !Object.hasOwn(models, model)) return failure('kimi_default_model_unavailable');
  const modelConfig = record(models[model]);
  const provider = typeof modelConfig.provider === 'string' ? modelConfig.provider : '';
  const selected = record(record(config.providers)[provider]);
  if (!provider || selected.type !== 'kimi' || typeof selected.base_url !== 'string') return failure('kimi_native_schema_unsupported');
  const oauth = record(selected.oauth);
  const key = typeof oauth.key === 'string' && oauth.key.startsWith('oauth/') ? oauth.key.slice('oauth/'.length) : oauth.key;
  if (selected.api_key || selected.api_key_env || oauth.storage !== 'file' || typeof oauth.key !== 'string'
    || typeof key !== 'string' || !key || key.startsWith('.') || /[/\\]/u.test(key)) return failure('kimi_native_credential_reference_unsupported');
  return { provider, model, baseUrl: selected.base_url, credentialFile: `credentials/${key}.json`,
    ...(typeof oauth.oauth_host === 'string' && oauth.oauth_host ? { oauthHost: oauth.oauth_host } : {}) };
}

/** Return the complete config data for the existing home writer's TOML serializer.
 * Credential alternatives are removed; native models/preferences/MCP remain selected data. */
export function serializeKimiSelectedConfig(value: unknown): Record<string, unknown> & { providers: Record<string, unknown> } {
  const config = record(value);
  const reference = resolveKimiNodeCredentialReference(config);
  const source = record(record(config.providers)[reference.provider]);
  const { oauth: _oauth, api_key: _key, api_key_env: _env, env: _overrides, ...provider } = source;
  const models = Object.fromEntries(Object.entries(record(config.models)).filter(([, model]) => record(model).provider === reference.provider));
  const services = { ...record(config.services) };
  for (const name of ['moonshot_search', 'moonshot_fetch']) {
    if (!Object.hasOwn(services, name)) continue;
    const { oauth: _oauth, api_key: _key, api_key_env: _env, ...service } = record(services[name]);
    services[name] = service;
  }
  return { ...config, models, ...(config.services ? { services } : {}), providers: { [reference.provider]: { ...provider, api_key_env: 'HAPPIER_KIMI_ACCESS_TOKEN' } } };
}
