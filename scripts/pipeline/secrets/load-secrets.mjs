// @ts-check

import { readKeychainBundle } from './read-keychain-bundle.mjs';
import { resolveKeychainBundleAccounts } from './keychain-bundle-accounts.mjs';

/**
 * @param {unknown} err
 */
function isKeychainNotFoundError(err) {
  const anyErr = /** @type {{ stderr?: unknown; message?: unknown }} */ (err ?? {});
  const stderr = typeof anyErr?.stderr === 'string' ? anyErr.stderr : '';
  const message = typeof anyErr?.message === 'string' ? anyErr.message : String(err ?? '');
  const hay = `${stderr}\n${message}`.toLowerCase();
  return (
    hay.includes('the specified item could not be found') ||
    hay.includes('secitemcopymatching') ||
    hay.includes('could not be found in the keychain')
  );
}

/**
 * @param {unknown} err
 */
function isKeychainUnavailableError(err) {
  const anyErr = /** @type {{ code?: unknown; message?: unknown }} */ (err ?? {});
  const code = typeof anyErr?.code === 'string' ? anyErr.code : '';
  if (code === 'ENOENT') return true;

  const message = typeof anyErr?.message === 'string' ? anyErr.message : String(err ?? '');
  return message.toLowerCase().includes('spawnsync security enoent');
}

/**
 * @param {{ service: string; account?: string }} opts
 * @returns {{ bundle: Record<string, string>; found: boolean; unavailable: boolean }}
 */
function readKeychainBundleSafe(opts) {
  try {
    const bundle = readKeychainBundle({ service: opts.service, account: opts.account });
    return { bundle, found: Object.keys(bundle).length > 0, unavailable: false };
  } catch (err) {
    if (isKeychainNotFoundError(err)) {
      return { bundle: {}, found: false, unavailable: false };
    }
    if (isKeychainUnavailableError(err)) {
      return { bundle: {}, found: false, unavailable: true };
    }
    throw err;
  }
}

/**
 * @param {{
 *   baseEnv: Record<string, string>;
 *   secretsSource: 'auto' | 'env' | 'keychain';
 *   keychainService: string;
 *   keychainAccount?: string;
 *   deployEnvironment?: import('./keychain-bundle-accounts.mjs').KeychainBundleEnvironment;
 * }} opts
 * @returns {{ env: Record<string, string>; usedKeychain: boolean; secretValues: string[] }}
 */
export function loadSecrets({ baseEnv, secretsSource, keychainService, keychainAccount, deployEnvironment }) {
  if (secretsSource === 'env') {
    return { env: baseEnv, usedKeychain: false, secretValues: [] };
  }

  if (secretsSource === 'keychain' || secretsSource === 'auto') {
    const { baseAccount, envAccount } = resolveKeychainBundleAccounts({
      accountPrefix: keychainAccount,
      deployEnvironment,
    });

    const legacyAllowed = !String(keychainAccount ?? '').trim();

    const baseRead = readKeychainBundleSafe({ service: keychainService, account: baseAccount });
    const envRead = envAccount
      ? readKeychainBundleSafe({ service: keychainService, account: envAccount })
      : { bundle: {}, found: false, unavailable: false };

    // Optional legacy fallback: a single bundle stored without an account.
    const legacyRead =
      legacyAllowed && !baseRead.found && !envRead.found
        ? readKeychainBundleSafe({ service: keychainService, account: undefined })
        : { bundle: {}, found: false, unavailable: false };

    const keychainUnavailable = baseRead.unavailable || envRead.unavailable || legacyRead.unavailable;
    if (keychainUnavailable) {
      if (secretsSource === 'keychain') {
        throw new Error(
          [
            "[pipeline] secretsSource 'keychain' requires macOS Keychain access (the `security` CLI).",
            '',
            "Use '--secrets-source env' in CI, or run the pipeline locally on macOS.",
          ].join('\n'),
        );
      }
      return { env: baseEnv, usedKeychain: false, secretValues: [] };
    }

    const foundAny = baseRead.found || envRead.found || legacyRead.found;
    if (!foundAny && secretsSource === 'keychain') {
      throw new Error(
        [
          `[pipeline] Keychain bundle not found for service '${keychainService}'.`,
          '',
          'Run:',
          '  node scripts/pipeline/run.mjs secrets-import --dry-run',
        ].join('\n'),
      );
    }

    const bundle = { ...legacyRead.bundle, ...baseRead.bundle, ...envRead.bundle };

    // Env-file/process env should override Keychain values for fast iteration.
    const merged = { ...bundle, ...baseEnv };
    return {
      env: merged,
      usedKeychain: Object.keys(bundle).length > 0,
      secretValues: [...new Set([baseRead, envRead, legacyRead].flatMap(({ bundle }) => Object.values(bundle)))],
    };
  }

  return { env: baseEnv, usedKeychain: false, secretValues: [] };
}

// Release build/install/test nodes get an explicit set of toolchain and platform
// settings. Add variables here only when an actual build input needs them.
const releaseBuildEnvKeys = new Set([
  'CI', 'GITHUB_ACTIONS', 'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'NO_COLOR',
  'DEVELOPER_DIR', 'SDKROOT', 'POSTHOG_API_KEY', 'SENTRY_DSN',
  'CCACHE_DIR', 'CCACHE_EXECUTABLE', 'CMAKE_C_COMPILER_LAUNCHER', 'CMAKE_CXX_COMPILER_LAUNCHER',
  // Native UI SDK and compiler paths are public toolchain configuration.
  'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'JAVA_HOME', 'HAPPIER_WEBKIT_STAGE',
  // VsDevCmd provides these to the native launcher compiler on Windows.
  'INCLUDE', 'LIB', 'LIBPATH',
]);

/** @param {NodeJS.ProcessEnv} env */
export function allowlistReleaseBuildEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key, value]) =>
    typeof value === 'string' && releaseBuildEnvKeys.has(process.platform === 'win32' ? key.toUpperCase() : key),
  ));
}
