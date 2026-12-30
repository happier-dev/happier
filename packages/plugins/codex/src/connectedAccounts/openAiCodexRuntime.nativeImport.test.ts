import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectedAccountAuthenticationContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildCodexCloudAuthFile } from '../agent/auth/services/openai/cloud/authFile.js';
import { openAiCodexConnectedAccountRuntime as runtime } from './openAiCodexNativeRuntime.js';

function jwt(payload: Record<string, unknown>) {
  return `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
}
function context(values: Map<string, string>): ConnectedAccountAuthenticationContext {
  // The persisted attempt store is an external credential boundary; acquisition/parser remain real.
  return {
    signal: new AbortController().signal,
    attemptCredentials: {
      async get(key: string) { return values.get(key) ?? null; },
      async set(key: string, value: string) { values.set(key, value); },
      async delete(key: string) { values.delete(key); },
    },
    services: {},
  } as ConnectedAccountAuthenticationContext;
}
function mode() {
  const selected = runtime.authentication.modes['native-import'];
  if (!selected || selected.kind !== 'manual') throw new Error('Native import mode unavailable');
  return selected;
}

describe('Codex Connected Account native import', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });
  it('imports only the selected Happier profile instead of the ambient Codex login', async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-connected-profile-'));
    dirs.push(home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('HAPPIER_HOME_DIR', join(home, '.happier'));
    vi.stubEnv('CODEX_HOME', home);
    const writeLogin = async (directory: string, name: string) => {
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: {
        access_token: jwt({ exp: 4_102_444_800 }),
        id_token: jwt({ email: name + '@example.test', chatgpt_account_id: name }),
        refresh_token: name + '-refresh',
      } }));
    };
    const service = join(home, '.happier', 'servers', 'owner', 'daemon', 'connected-services', 'homes', 'openai-codex');
    await writeLogin(join(service, 'codex5', 'codex', 'codex-home'), 'codex5');
    const launchHome = join(service, 'launch-only', 'codex', 'codex-home');
    await mkdir(launchHome, { recursive: true });
    await writeFile(join(launchHome, 'auth.json'), JSON.stringify(buildCodexCloudAuthFile({
      accessToken: jwt({ exp: 4_102_444_800 }),
      idToken: jwt({ email: 'launch@example.test', chatgpt_account_id: 'launch' }),
      accountId: 'launch',
      lastRefreshIso: new Date(0).toISOString(),
    })));
    await writeLogin(join(service, '__groups', 'pooled', 'codex', 'codex-home'), 'pooled');
    await writeLogin(home, 'ambient');
    const values = new Map<string, string>();
    const attempt = {
      ...context(values),
      attempt: { kind: 'connect' },
      configuration: { values: {} },
    } as ConnectedAccountAuthenticationContext;
    const selectedMode = mode();
    const offered = await selectedMode.complete({ fields: { source: 'happier-profile' } }, attempt);
    expect(offered.status).toBe('configurationRequired');
    if (offered.status !== 'configurationRequired' || !selectedMode.reconcile) throw new Error('Profile selection did not open');
    expect(values.size).toBe(0);
    const field = offered.fields[0]!;
    const [option] = field.presentation?.options ?? [];
    expect(field.presentation?.options?.map(({ title }) => title)).toEqual(['codex5']);
    const resume = (selection: string) => selectedMode.reconcile!({
      ...attempt, configuration: { ...attempt.configuration, values: { [field.id]: selection } },
    });
    await expect(resume('__groups/pooled')).resolves.toMatchObject({ status: 'rejected' });
    expect(values.size).toBe(0);
    await expect(resume(option!.value)).resolves.toMatchObject({
      status: 'connected', providerIdentity: { email: 'codex5@example.test' },
    });
    expect(values.get('refreshToken')).toBe('codex5-refresh');
  });
  it('stores the selected native OAuth account through the existing attempt store without refresh or native writes', async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-native-import-'));
    dirs.push(home);
    vi.stubEnv('CODEX_HOME', home);
    const accessToken = jwt({ exp: 4_102_444_800 });
    const idToken = jwt({ email: 'native@example.test', 'https://api.openai.com/auth': { chatgpt_account_id: 'account-native' }, exp: 1 });
    const original = JSON.stringify({ auth_mode: 'chatgpt', tokens: {
      id_token: idToken, access_token: accessToken, refresh_token: 'native-refresh',
    } });
    await writeFile(join(home, 'auth.json'), original);
    const values = new Map<string, string>();
    const connected = await mode().complete({ fields: { source: 'native' } }, context(values));
    expect(connected).toMatchObject({
      status: 'connected', expiresAt: 4_102_444_800_000, providerIdentity: { accountId: 'account-native', email: 'native@example.test' },
    });
    expect(connected).not.toHaveProperty('accountId');
    expect(values.get('accessToken')).toBe(accessToken);
    expect(values.get('refreshToken')).toBe('native-refresh');
    expect(values.get('idToken')).toBe(idToken);
    expect(values.get('providerAccountId')).toBe('account-native');
    expect(values.get('expiresAtMs')).toBe('4102444800000');
    await expect(runtime.status({ credentials: context(values).attemptCredentials } as Parameters<typeof runtime.status>[0]))
      .resolves.toMatchObject({ status: 'connected', expiresAt: 4_102_444_800_000 });
    expect(await readFile(join(home, 'auth.json'), 'utf8')).toBe(original);
  });
  it('rejects expired access and non-OAuth native records without storing credentials', async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-native-invalid-'));
    dirs.push(home);
    vi.stubEnv('CODEX_HOME', home);
    for (const record of [
      { tokens: { id_token: jwt({ exp: 4_102_444_800, chatgpt_account_id: 'native' }), access_token: jwt({ exp: 1 }), refresh_token: 'refresh' } },
      { auth_mode: 'apikey', OPENAI_API_KEY: 'private-api-key', tokens: { id_token: 'hidden-id', access_token: 'hidden-access', refresh_token: 'hidden-refresh', account_id: 'hidden-account' } },
    ]) {
      await writeFile(join(home, 'auth.json'), JSON.stringify(record));
      const values = new Map<string, string>();
      await expect(mode().complete({ fields: { source: 'native' } }, context(values))).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'openai_codex_import_reauthorization_required' },
      });
      expect(values.size).toBe(0);
    }
  });
  it('rejects arbitrary source ids before reading native credentials', async () => {
    const values = new Map<string, string>();
    await expect(mode().complete({ fields: { source: '/private/credentials' } }, context(values))).resolves.toMatchObject({
      status: 'rejected', diagnostic: { code: 'openai_codex_import_source_unsupported' },
    });
    expect(values.size).toBe(0);
  });
});
