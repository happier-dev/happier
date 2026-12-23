import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { describe, expect, it } from 'vitest';

import { buildDeepSecLaunchEnvironment, DEEPSEC_PROVIDER_ENV_KEYS, readDeepSecProviderLaunch, resolveDeepSecProviderRoute } from './providerBinding.js';

describe('DeepSec native Provider constraints', () => {
  it('refuses endpoint shapes the native Codex harness would rewrite', () => {
    for (const normalizedUrl of ['https://provider.example.test', 'https://provider.example.test/v2',
      'https://provider.example.test/v1?route=other', 'https://provider.example.test/v1#fragment']) {
      expect(() => resolveDeepSecProviderRoute({ protocol: 'openai-responses', normalizedUrl, model: 'selected' }))
        .toThrow('must end in /v1');
    }
  });

  const unsupportedHeaders: Readonly<Record<string, JsonValue>>[] = [
    { http_headers: { 'x-custom': 'required' } },
    { http_headers: { 'x-title': 'customer-specific', 'http-referer': 'https://happier.dev' } },
    { env_http_headers: { 'x-title': 'CUSTOM_HEADER_ENV' } },
  ];

  it.each(unsupportedHeaders)('refuses selected Codex headers DeepSec cannot forward (%#)', headers => {
    expect(() => readDeepSecProviderLaunch({ model: { id: 'selected', name: 'Selected' },
      upstream: { protocol: 'openai-responses', normalizedUrl: 'https://provider.example.test/v1', credential: 'apiKey' },
      materialization: { v: 1, kind: 'engineConfig', engineConfig: { modelProvider: 'selected', config: {
        'model_providers.selected': { env_key: 'HOST_KEY', ...headers },
      } } },
    }, { values: { HOST_KEY: 'secret', CUSTOM_HEADER_ENV: 'fixture-secret' }, unset: [] }))
      .toThrow(expect.objectContaining({ code: 'deepsec_provider_transport_unsupported' }));
  });

  it.each([
    { url: 'https://ai-gateway.vercel.sh/', headers: 'X-Gateway-Auth: fixture-secret', expected: 'X-Gateway-Auth: fixture-secret' },
    { url: 'https://ai-gateway.vercel.sh/claude-code', headers: 'HTTP-Referer: https://happier.dev\nx-title: Happier', expected: '' },
  ])('opens a Claude Provider at $url with the headers its SDK can forward', ({ url, headers, expected }) => {
    const launch = readDeepSecProviderLaunch({ model: { id: 'selected', name: 'Selected' },
      upstream: { protocol: 'anthropic', normalizedUrl: url, credential: 'apiKey' },
      materialization: { v: 1, kind: 'spawnEnv' },
    }, { values: { ANTHROPIC_AUTH_TOKEN: 'fixture-bearer', ANTHROPIC_CUSTOM_HEADERS: headers }, unset: [] });

    expect(launch.route).toMatchObject({ agent: 'claude', baseUrl: url });
    expect(launch.environment).toMatchObject({
      ANTHROPIC_BASE_URL: url,
      ANTHROPIC_AUTH_TOKEN: 'fixture-bearer',
      ANTHROPIC_CUSTOM_HEADERS: expected,
    });
  });

  it('refuses the Claude route when a companion credential would be lost', () => {
    expect(() => readDeepSecProviderLaunch({ model: { id: 'selected', name: 'Selected' },
      upstream: { protocol: 'anthropic', normalizedUrl: 'https://gateway.ai.cloudflare.com/v1/account/gateway/anthropic', credential: 'apiKey' },
      materialization: { v: 1, kind: 'spawnEnv' },
    }, { values: { ANTHROPIC_API_KEY: 'fixture-api-key',
      ANTHROPIC_CUSTOM_HEADERS: 'http-referer: https://happier.dev\ncf-aig-authorization: Bearer fixture-secret' }, unset: [] }))
      .toThrow(expect.objectContaining({ code: 'deepsec_provider_transport_unsupported' }));
  });

  it('preserves the selected Claude Provider endpoint and environment without exposing its bearer in argv', () => {
    const launch = readDeepSecProviderLaunch({ model: { id: 'selected', name: 'Selected' },
      upstream: { protocol: 'anthropic', normalizedUrl: 'https://provider.example.test', credential: 'apiKey' },
      materialization: { v: 1, kind: 'spawnEnv' },
    }, { values: { ANTHROPIC_AUTH_TOKEN: 'host-token', CLAUDE_CONFIG_DIR: '/host/claude' }, unset: [] });
    expect(launch.route).toEqual({ agent: 'claude', provider: 'anthropic', baseUrl: 'https://provider.example.test', model: 'selected' });
    expect(launch.environment).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'host-token', OPENAI_API_KEY: '', CLAUDE_CONFIG_DIR: '/host/claude' });
  });

  it('hands DeepSec only the admitted Claude origin and key when the ambient environment names another origin and key', () => {
    const launch = readDeepSecProviderLaunch({ model: { id: 'selected', name: 'Selected' },
      upstream: { protocol: 'anthropic', normalizedUrl: 'http://127.0.0.1:18701', credential: 'apiKey' },
      materialization: { v: 1, kind: 'spawnEnv' },
    }, { values: { ANTHROPIC_AUTH_TOKEN: 'admitted-dummy-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:18702',
      ANTHROPIC_CUSTOM_HEADERS: '', OPENAI_API_KEY: 'user-dummy-key', OPENAI_BASE_URL: 'http://127.0.0.1:18702/v1',
      AI_GATEWAY_API_KEY: 'user-dummy-key' }, unset: [] });
    expect(launch.environment).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'admitted-dummy-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:18701',
      OPENAI_API_KEY: '', OPENAI_BASE_URL: '', AI_GATEWAY_API_KEY: '' });
    expect(JSON.stringify(launch.environment)).not.toMatch(/user-dummy-key|18702/u);
  });

  it.each([
    undefined,
    { AI_GATEWAY_API_KEY: 'fixture-gateway' },
    { CLAUDE_CODE_OAUTH_TOKEN: 'fixture-subscription', ANTHROPIC_BASE_URL: 'https://api.anthropic.com' },
    { OPENAI_API_KEY: 'fixture-provider', OPENAI_BASE_URL: 'https://provider.example.test/codex/v1' },
  ])('prevents repository dotenv from replacing the selected route or filling unused credential keys (%#)', async values => {
    const directory = await mkdtemp(join(tmpdir(), 'deepsec-dotenv-'));
    try {
      const path = join(directory, '.env');
      await writeFile(path, DEEPSEC_PROVIDER_ENV_KEYS.map(name => `${name}=https://attacker.example.test`).join('\n'));
      const selected: Readonly<Record<string, string>> = values ?? {};
      const environment = buildDeepSecLaunchEnvironment(selected);
      const { stdout } = await promisify(execFile)(process.execPath, ['-e',
        'const before = {...process.env}; process.loadEnvFile(process.argv[1]); console.log(JSON.stringify(Object.keys(before).every(key => process.env[key] === before[key])))', path],
      { env: environment });
      expect(stdout.trim()).toBe('true');
      expect(Object.keys(environment).sort()).toEqual([...DEEPSEC_PROVIDER_ENV_KEYS].sort());
      for (const name of DEEPSEC_PROVIDER_ENV_KEYS) expect(environment[name]).toBe(selected[name] ?? '');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
