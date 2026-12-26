import { lstat, mkdir, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { parse, stringify } from 'smol-toml';
import { buildQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';
import type { AgentSessionRuntimeAuthControl } from '@happier-dev/plugin-sdk/agents/runtime';
import { withExclusiveFileLock, writeAtomicJsonFile, writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';

import { configureKimiNativeSignIn } from '../../connectedAccounts/nativeConfig.js';
import {
  KIMI_ACCESS_TOKEN_ENV, KIMI_ACCESS_TOKEN_EXPIRY_ENV, KIMI_CONNECTED_ACCOUNT_SERVICE,
  KIMI_NATIVE_OAUTH_FILE, KIMI_RENEWED_ACCESS_TOKEN, readKimiRenewableAccessToken,
} from '../../connectedAccounts/service.js';

export const KIMI_RENEWAL_SERVICE_ID = buildQualifiedPluginContributionKey(KIMI_CONNECTED_ACCOUNT_SERVICE);
const unsupported = { ok: false, error: 'unsupported', errorCode: 'unsupported' } as const;
type KimiAccessToken = NonNullable<ReturnType<typeof readKimiRenewableAccessToken>>;

export async function openKimiRenewedSignIn(
  values: Readonly<Record<string, string | undefined>> | undefined,
  profileId: string | undefined,
  signal: AbortSignal,
): Promise<AgentSessionRuntimeAuthControl | undefined> {
  const token = readKimiRenewableAccessToken(values?.[KIMI_ACCESS_TOKEN_ENV], values?.[KIMI_ACCESS_TOKEN_EXPIRY_ENV]);
  const home = values?.KIMI_CODE_HOME;
  if (!token || !home || !isAbsolute(home) || home !== values.HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT) return;
  const configPath = join(home, 'config.toml');
  const config = parse(await readFile(configPath, 'utf8'));
  const renewableConfig = configureKimiNativeSignIn(config);
  const launchConfig = configureKimiNativeSignIn(config, token.accessToken);
  if (!renewableConfig && !launchConfig) return;
  const directory = join(home, 'credentials');
  const path = join(directory, KIMI_NATIVE_OAUTH_FILE);
  async function writeCredential(credential: KimiAccessToken, opening: boolean) {
    if (!(await lstat(directory)).isDirectory()) throw new Error('Kimi credential directory is unavailable');
    await withExclusiveFileLock({ lockPath: `${path}.lock`, timeoutMs: Infinity, signal }, async () => {
      const expiresAt = Math.floor(credential.expiresAtMs / 1_000);
      const current = await readFile(path, 'utf8').then(value => JSON.parse(value) as { expires_at?: number },
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
      // Multiple Sessions can share the prepared Account home. A queued
      // launch cannot replace what a live runner has already renewed.
      if (current?.expires_at === undefined || current.expires_at < expiresAt || (!opening && current.expires_at === expiresAt)) {
        await writeAtomicJsonFile({ path, mode: 0o600,
          value: { access_token: credential.accessToken, expires_at: expiresAt } });
      }
    });
  }
  try {
    await mkdir(directory, { mode: 0o700, recursive: true });
    await writeCredential(token, true);
  } catch {
    signal.throwIfAborted();
    if (launchConfig) await writeAtomicTextFile({ path: configPath, contents: stringify(launchConfig), mode: 0o600 });
    return;
  }
  if (renewableConfig) await writeAtomicTextFile({ path: configPath, contents: stringify(renewableConfig), mode: 0o600 });
  return {
    async apply(request) {
      if (request.serviceId !== KIMI_RENEWAL_SERVICE_ID || request.authGeneration.kind !== KIMI_RENEWED_ACCESS_TOKEN
        || !profileId || request.expected?.profileId !== profileId) return unsupported;
      const credential = readKimiRenewableAccessToken(request.authGeneration.accessToken, request.authGeneration.expiresAtMs);
      if (!credential) return { ok: false, error: 'invalid_request', errorCode: 'invalid_request' };
      try {
        await writeCredential(credential, false);
      } catch {
        return { ok: false, error: 'credential_write_failed', errorCode: 'credential_write_failed' };
      }
      return { ok: true, appliedVia: 'direct_live_hot_auth', durability: { persisted: true } };
    },
    async readIdentity() { return unsupported; },
  };
}
