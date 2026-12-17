import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomicTextFileIfChanged } from '@happier-dev/plugin-sdk/fs';

import {
  buildConnectedAccountRequestAuthClientSource,
  CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';

import type { OpenCodeRequestAuthPurposeMap } from './env.js';
import { OPEN_CODE_NATIVE_PROVIDERS, OPEN_CODE_REQUEST_AUTH_PROVIDERS, type OpenCodeNativeProvider } from '../purposes.js';
import { OPEN_CODE_CONFIG_HOME_RELATIVE_PATH } from '../stateSharing.js';
import type { OpenCodeConfigPart } from '../../../runtime/server/opencodeConfigContent.js';
import {
  buildOpenCodeRequestAuthPluginSource,
  buildOpenCodeRequestAuthV2PluginSource,
  OPEN_CODE_REQUEST_AUTH_CODEX_BASE_URL,
  type OpenCodeRequestAuthProvider,
} from './source.js';

export function resolveOpenCodeConnectedConfigHomeDir(rootDir: string): string {
  return join(rootDir, OPEN_CODE_CONFIG_HOME_RELATIVE_PATH);
}

export function resolveOpenCodeRequestAuthPluginDir(configHome: string): string {
  return join(configHome, 'opencode', 'plugin');
}

export function resolveOpenCodeRequestAuthPluginPath(
  configHome: string,
  provider: OpenCodeRequestAuthProvider,
): string {
  return join(
    resolveOpenCodeRequestAuthPluginDir(configHome),
    `happier-request-auth-${provider}.js`,
  );
}

export function resolveOpenCodeRequestAuthV2PluginDir(
  configHome: string,
  provider: OpenCodeRequestAuthProvider,
): string {
  return join(configHome, 'happier-v2-plugins', `happier-request-auth-${provider}`);
}

export function resolveOpenCodeRequestAuthV2PluginSourcePath(
  configHome: string,
  provider: OpenCodeRequestAuthProvider,
): string {
  return join(resolveOpenCodeRequestAuthV2PluginDir(configHome, provider), 'index.js');
}

/** Credentials use native auth; selected regional endpoints override both config dialects. */
export function buildOpenCodeNativeAccountConfigPart(credentials: Readonly<Partial<Record<OpenCodeNativeProvider, Readonly<{
  baseURL?: string;
  headers?: Readonly<Record<string, string>>;
}>>>>): OpenCodeConfigPart | undefined {
  const provider: Record<string, unknown> = {};
  const providers: Record<string, unknown> = {};
  for (const id of OPEN_CODE_NATIVE_PROVIDERS) {
    const credential = credentials[id];
    if (!credential || (!credential.baseURL && !credential.headers)) continue;
    const options = {
      ...(credential.baseURL ? { baseURL: credential.baseURL } : {}),
      ...(credential.headers ? { headers: credential.headers } : {}),
    };
    provider[id] = { options };
    providers[id] = { settings: options };
  }
  return Object.keys(provider).length > 0 ? { provider, providers } : undefined;
}

export function buildOpenCodeV2ConnectedAuthConfigPart(input: Readonly<{
  configHome: string;
  requestAuthProviders: readonly OpenCodeRequestAuthProvider[];
  directApiKeys: Readonly<Partial<Record<OpenCodeRequestAuthProvider, string>>>;
}>): OpenCodeConfigPart {
  const connectedProviders: Record<string, unknown> = {};
  const legacyProviders: Record<string, unknown> = {};
  for (const provider of OPEN_CODE_REQUEST_AUTH_PROVIDERS) {
    const directKey = input.directApiKeys[provider];
    if (typeof directKey === 'string' && directKey.trim().length > 0) {
      connectedProviders[provider] = { settings: { apiKey: directKey } };
    } else if (input.requestAuthProviders.includes(provider)) {
      connectedProviders[provider] = provider === 'openai'
        ? { settings: { baseURL: OPEN_CODE_REQUEST_AUTH_CODEX_BASE_URL } }
        : {};
      if (provider === 'openai') legacyProviders[provider] = { options: { baseURL: OPEN_CODE_REQUEST_AUTH_CODEX_BASE_URL } };
    }
  }
  return {
    // V1 reapplies native config after its auth loader; both dialects must report
    // the same effective route used by the generated request-auth fetch adapter.
    ...(Object.keys(legacyProviders).length > 0 ? { provider: legacyProviders } : {}),
    providers: connectedProviders,
    plugins: [
      ...input.requestAuthProviders.map((provider) => (
        resolveOpenCodeRequestAuthV2PluginDir(input.configHome, provider)
      )),
    ],
  };
}

async function settleAllOrThrowFirst<T>(promises: readonly Promise<T>[]): Promise<T[]> {
  if (promises.length === 0) return [];
  const results = await Promise.allSettled(promises);
  const values: T[] = [];
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason;
    }
    values.push(result.value);
  }
  return values;
}

export async function retireCompetingOpenCodeAuthAssets(
  rootDir: string,
  configHome: string,
): Promise<void> {
  const pluginDir = resolveOpenCodeRequestAuthPluginDir(configHome);
  await settleAllOrThrowFirst([
    (async () => {
      const entries = await readdir(pluginDir, { withFileTypes: true }).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      });
      await settleAllOrThrowFirst(entries
        .filter((entry) => (
          entry.isFile()
          && (
            /^happier-broker-(?:openai|anthropic)(?:-[^/]+)?\.js$/u.test(entry.name)
            || /^happier-request-auth-(?:openai|anthropic)-[^/]+\.js$/u.test(entry.name)
          )
        ))
        .map((entry) => rm(join(pluginDir, entry.name), { force: true })));
    })(),
    rm(join(rootDir, 'broker'), { recursive: true, force: true }),
    rm(join(configHome, 'happier-v2-plugins'), { recursive: true, force: true }),
  ]);
}

export async function ensureOpenCodeRequestAuthPluginAssets(
  configHome: string,
  purposes: OpenCodeRequestAuthPurposeMap,
): Promise<readonly string[]> {
  const pluginDir = resolveOpenCodeRequestAuthPluginDir(configHome);
  await mkdir(pluginDir, { recursive: true });
  const activeProviders = OPEN_CODE_REQUEST_AUTH_PROVIDERS.flatMap((provider) => {
    const purpose = purposes[provider];
    return purpose ? [{ provider, purpose }] : [];
  });
  if (activeProviders.length === 0) return Object.freeze([]);
  const clientSource = buildConnectedAccountRequestAuthClientSource({
    capabilityPathEnv: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
  });
  const written = await settleAllOrThrowFirst(activeProviders.map(async ({ provider, purpose }) => {
    const path = resolveOpenCodeRequestAuthPluginPath(configHome, provider);
    const v2Path = resolveOpenCodeRequestAuthV2PluginSourcePath(configHome, provider);
    await mkdir(resolveOpenCodeRequestAuthV2PluginDir(configHome, provider), { recursive: true });
    await settleAllOrThrowFirst([
      writeAtomicTextFileIfChanged({
        path,
        contents: buildOpenCodeRequestAuthPluginSource({
          provider,
          purpose,
          requestAuthClientSource: clientSource,
        }),
        mode: 0o600,
      }),
      writeAtomicTextFileIfChanged({
        path: v2Path,
        contents: buildOpenCodeRequestAuthV2PluginSource({
          provider,
          purpose,
          requestAuthClientSource: clientSource,
        }),
        mode: 0o600,
      }),
    ]);
    return path;
  }));
  return Object.freeze(written);
}
