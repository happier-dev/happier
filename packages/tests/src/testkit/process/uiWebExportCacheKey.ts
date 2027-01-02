import { createHash } from 'node:crypto';

import { resolveUiWebSourceFingerprint } from './uiWebSourceFingerprint';

export const CACHED_UI_WEB_STORAGE_SCOPE = '';

export function resolveUiWebExportMode(env: NodeJS.ProcessEnv): 'development' | 'production' {
  return String(env.HAPPIER_E2E_UI_WEB_EXPORT_NODE_ENV ?? '').trim().toLowerCase() === 'development'
    ? 'development'
    : 'production';
}

function buildUiWebExportEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const debug = String(env.EXPO_PUBLIC_DEBUG ?? '1').trim() || '1';
  const mode = resolveUiWebExportMode(env);
  return {
    ...process.env,
    ...env,
    CI: '1',
    NODE_ENV: mode,
    BABEL_ENV: mode,
    EXPO_NO_TELEMETRY: '1',
    EXPO_PUBLIC_DEBUG: debug,
    EXPO_PUBLIC_POSTHOG_KEY: String(env.EXPO_PUBLIC_POSTHOG_KEY ?? 'phc-clear-export').trim() || 'phc-clear-export',
    EXPO_PUBLIC_HAPPIER_SERVER_URL: '',
    EXPO_PUBLIC_HAPPY_SERVER_URL: '',
    EXPO_PUBLIC_SERVER_URL: '',
    EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: CACHED_UI_WEB_STORAGE_SCOPE,
    EXPO_PUBLIC_HAPPIER_SYNC_TUNING_JSON: '',
  };
}

function readBuildSettings(env: NodeJS.ProcessEnv): [string, string | undefined][] {
  return Object.entries(buildUiWebExportEnv(env))
    .filter(([key]) =>
      key.startsWith('EXPO_PUBLIC_')
      || (key.startsWith('HAPPIER_E2E_UI_WEB_EXPORT_') && !/_(?:TIMEOUT_MS|NAMESPACE)$/u.test(key))
      || key === 'APP_ENV'
      || key === 'APP_VARIANT'
      || key === 'HAPPIER_APP_VARIANT_OVERRIDE'
      || key === 'EAS_BUILD_PROFILE'
      || key === 'EXPO_UPDATES_CHANNEL'
      || key === 'NODE_ENV'
      || key === 'BABEL_ENV'
    )
    .sort(([left], [right]) => left.localeCompare(right));
}

export function buildUiWebExportCacheKey(env: NodeJS.ProcessEnv): string {
  return JSON.stringify([...readBuildSettings(env), ['__UI_WEB_SOURCE_FINGERPRINT__', resolveUiWebSourceFingerprint()]]);
}

/** What changes a translated file without changing the file. Metro itself looks at the content of each file. */
export function buildUiWebTransformIdentity(env: NodeJS.ProcessEnv): string {
  return createHash('sha256').update(JSON.stringify(readBuildSettings(env))).digest('hex').slice(0, 16);
}
