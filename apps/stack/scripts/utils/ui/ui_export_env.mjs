import { withoutSourceRunnerPublicKey } from '../../../../../scripts/pipeline/release/lib/source-runner-trust-root.mjs';

export function buildStackWebExportEnv({ baseEnv, enableDebugRoutes = false } = {}) {
  const env = { ...(baseEnv || process.env) };

  // This is a stack-built bundle (served by the stack server), so ensure the app
  // behaves like stack context at runtime (no Cloud seeding/locking).
  env.NODE_ENV = 'production';
  env.BABEL_ENV = 'production';
  env.EXPO_PUBLIC_DEBUG = enableDebugRoutes ? '1' : '0';
  env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'stack';

  // Leave empty so the web bundle uses window.location.origin at runtime.
  env.EXPO_PUBLIC_HAPPIER_SERVER_URL = '';
  env.EXPO_PUBLIC_HAPPY_SERVER_URL = '';
  env.EXPO_PUBLIC_SERVER_URL = env.EXPO_PUBLIC_HAPPIER_SERVER_URL;

  // Only the source web builder may add a source Runner key, from its explicit option.
  return withoutSourceRunnerPublicKey(env);
}

export function buildStackTauriExportEnv({ baseEnv, tauriServerUrl } = {}) {
  const env = { ...(baseEnv || process.env) };

  env.NODE_ENV = 'production';
  env.EXPO_PUBLIC_DEBUG = '0';
  env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'stack';

  env.HAPPIER_UI_TAURI_EXPORT = '1';

  // In Tauri, window.location.origin is a tauri:// origin, so hardcode the API base.
  env.EXPO_PUBLIC_HAPPIER_SERVER_URL = String(tauriServerUrl || '').trim();
  env.EXPO_PUBLIC_HAPPY_SERVER_URL = env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
  env.EXPO_PUBLIC_SERVER_URL = env.EXPO_PUBLIC_HAPPIER_SERVER_URL;

  return withoutSourceRunnerPublicKey(env);
}
