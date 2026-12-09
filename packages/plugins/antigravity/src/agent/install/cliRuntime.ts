export const ANTIGRAVITY_AGENT_ID = 'antigravity';
export const ANTIGRAVITY_BACKEND_ID = ANTIGRAVITY_AGENT_ID;
export const ANTIGRAVITY_BINARY_NAME = 'agy';
/** Enables Google's native Application Default Credentials selection. */
export const ANTIGRAVITY_ADC_AUTH_ENV = 'AGY_ADC_AUTH';

/** Native `agy acp` application-data directory beneath its `--gemini-dir`. */
export const ANTIGRAVITY_APP_DATA_DIR = 'antigravity-cli';
/** Native consumer OAuth token file, relative to the `--gemini-dir` root. */
export const ANTIGRAVITY_NATIVE_TOKEN_FILE = `${ANTIGRAVITY_APP_DATA_DIR}/antigravity-oauth-token`;
/**
 * Native agy keeps credentials in its `--gemini-dir` profile file instead of the
 * OS keyring. Without it an empty profile silently signs in with the machine
 * keyring login, and a Windows refresh moves the profile token into Credential
 * Manager, so Connected Account launches set it and machine launches strip it.
 */
export const ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE';
/**
 * Every agy process Happier starts on its own (version and usage probes) carries this, so a
 * background check never starts agy's self-updater and changes the user's install. agy honors only
 * the string `true`. Sessions keep the user's own update behavior: Happier does not own the agy
 * install and offers `agy update` explicitly.
 */
export const ANTIGRAVITY_BACKGROUND_PROBE_ENV: Readonly<Record<string, string>> = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
