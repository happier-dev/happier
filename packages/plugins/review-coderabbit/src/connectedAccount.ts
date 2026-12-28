import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { createSecureTempDirectorySync } from '@happier-dev/plugin-sdk/fs';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import { readCodeRabbitAuthStatus } from './agent/authStatus.js';
import { CODERABBIT_SYSTEM_TOOL_ID } from './agent/reviews/systemTool.js';
import { CODERABBIT_AUTH_FILE } from './connectedAccountDeclarations.js';

/** The CLI resolves auth.json relative to its home. Clear the inherited Machine key. */
export function codeRabbitHomeEnvironment(home: string): Readonly<Record<string, string>> {
  return { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'), XDG_CACHE_HOME: join(home, '.cache'), CODERABBIT_API_KEY: '' };
}

/** Canonical secret keys for the token fields a CodeRabbit login file may carry, by field name. */
const CODERABBIT_TOKEN_FIELDS: Readonly<Record<string, 'accessToken' | 'refreshToken' | 'idToken' | 'apiKey' | 'token'>> = {
  accessToken: 'accessToken', access_token: 'accessToken', refreshToken: 'refreshToken', refresh_token: 'refreshToken',
  idToken: 'idToken', id_token: 'idToken', apiKey: 'apiKey', api_key: 'apiKey', token: 'token',
};
/** The whole login file as text, which the descriptor declares secret (`secretCredentialKeys`). */
export const CODERABBIT_NATIVE_AUTH_CONTENT_KEY = 'nativeAuthContent';

type CodeRabbitCredentialStore = ConnectedAccountAuthenticationContext['attemptCredentials'];
/**
 * Stores the vendor's login file unchanged (base64, what materialization writes back) and, for a
 * Session transcript, its text plus any token field the file names, under the canonical keys. The
 * file format is not documented: no field name is assumed present.
 */
export async function stageCodeRabbitNativeAuth(store: CodeRabbitCredentialStore, auth: Uint8Array, options?: Readonly<{ signal?: AbortSignal }>) {
  const content = Buffer.from(auth);
  const text = content.toString('utf8');
  await Promise.all([
    store.set('nativeAuth', content.toString('base64'), options),
    store.set(CODERABBIT_NATIVE_AUTH_CONTENT_KEY, text, options),
    ...Array.from(readCodeRabbitLoginTokens(text), ([key, value]) => store.set(key, value, options)),
  ]);
}

/** Token fields a CodeRabbit login file names, by canonical key; none when it is not JSON. */
function readCodeRabbitLoginTokens(text: string): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { return found; }
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [field, entry] of Object.entries(value)) {
      const key = Object.hasOwn(CODERABBIT_TOKEN_FIELDS, field) ? CODERABBIT_TOKEN_FIELDS[field] : undefined;
      if (key && typeof entry === 'string' && entry && !found.has(key)) found.set(key, entry);
      else visit(entry);
    }
  };
  visit(parsed);
  return found;
}

const unavailable = () => ({ status: 'unavailable' as const, diagnostic: {
  code: 'coderabbit_login_required', severity: 'error' as const,
  message: 'Complete CodeRabbit browser sign-in on this Machine, then reconnect the account.',
} });

const apiKeyUnavailable = () => ({ status: 'unavailable' as const, diagnostic: {
  code: 'coderabbit_api_key_login_failed', severity: 'error' as const,
  message: 'CodeRabbit could not verify the Agentic API key. Check the key and its region, then try again.',
} });

const nativeImportUnavailable = () => ({ status: 'unavailable' as const, diagnostic: {
  code: 'coderabbit_native_credentials_unavailable', severity: 'error' as const,
  message: 'Sign in with the CodeRabbit CLI on the selected Machine, then retry importing its login.',
} });

async function probeNativeLogin(home: string, context: ConnectedAccountAuthenticationContext, signal: AbortSignal) {
  const status = await context.services.exec.run({
    executable: { kind: 'systemTool', id: CODERABBIT_SYSTEM_TOOL_ID },
    args: ['auth', 'status', '--agent'], cwd: home, env: codeRabbitHomeEnvironment(home),
  }, { signal, outputDelivery: 'captured' });
  signal.throwIfAborted();
  if (status.termination.observed.kind === 'failed') {
    return { kind: 'failed' as const, diagnostic: status.termination.observed.diagnostic };
  }
  const authenticated = status.termination.observed.kind === 'exit' && status.termination.observed.exitCode === 0
    && readCodeRabbitAuthStatus(new TextDecoder().decode(status.stdout)).state === 'logged_in';
  return { kind: authenticated ? 'authenticated' as const : 'unauthenticated' as const };
}

async function readNativeAuth(home: string, signal: AbortSignal): Promise<Buffer | null> {
  try {
    const bytes = await readFile(join(home, CODERABBIT_AUTH_FILE), { signal });
    return bytes.length ? bytes : null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

async function importNativeLogin(context: ConnectedAccountAuthenticationContext, signal: AbortSignal) {
  signal.throwIfAborted();
  const original = await readNativeAuth(homedir(), signal);
  if (!original) return nativeImportUnavailable();
  const directory = createSecureTempDirectorySync({ prefix: 'coderabbit-import' });
  try {
    // CodeRabbit inspects its own file format. Run it on a copy so it can update the
    // temporary file without changing the login used by the person's CLI.
    const path = join(directory.path, CODERABBIT_AUTH_FILE);
    await mkdir(dirname(path), { mode: 0o700 });
    await writeFile(path, original, { mode: 0o600, signal });
    const status = await probeNativeLogin(directory.path, context, signal);
    if (status.kind === 'failed') return { status: 'unavailable' as const, diagnostic: status.diagnostic };
    if (status.kind !== 'authenticated') return nativeImportUnavailable();
    const auth = await readNativeAuth(directory.path, signal);
    if (!auth) return nativeImportUnavailable();
    await stageCodeRabbitNativeAuth(context.attemptCredentials, auth, { signal });
    return { status: 'connected' as const, credentialKind: 'oauth' as const, displayName: 'CodeRabbit', scopes: [] };
  } finally {
    cleanupCodeRabbitHome(directory, context);
  }
}

type NativeLogin = { kind: 'oauth' } | { kind: 'token'; apiKey: string };

/** CLI 0.9.9's `auth login --api-key` file, exactly: `{ type: 'api_key', apiKey, region }` (SECURITY-REVIEW-B 19:30). */
function isStaticApiKeyLogin(auth: Uint8Array): boolean {
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(auth).toString('utf8')); } catch { return false; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const record = parsed as Record<string, unknown>;
  return Object.keys(record).sort().join(',') === 'apiKey,region,type' && record.type === 'api_key'
    && typeof record.apiKey === 'string' && typeof record.region === 'string';
}

async function completeNativeLogin(
  region: string | undefined,
  credential: NativeLogin,
  context: ConnectedAccountAuthenticationContext,
  options?: Readonly<{ signal?: AbortSignal }>,
) {
  const signal = options?.signal ?? context.signal;
  signal.throwIfAborted();
  const unavailableForMode = credential.kind === 'token' ? apiKeyUnavailable : unavailable;
  if (region !== 'us' && region !== 'eu') return unavailableForMode();
  const directory = createSecureTempDirectorySync({ prefix: 'coderabbit-login' });
  try {
    const env = codeRabbitHomeEnvironment(directory.path);
    // CodeRabbit accepts an Agentic key in argv only. Capture and discard the login output.
    // The later status check and reviews authenticate with the vendor-owned login file.
    const login = await context.services.exec.run({
      executable: { kind: 'systemTool', id: CODERABBIT_SYSTEM_TOOL_ID },
      args: ['auth', 'login', ...(credential.kind === 'token' ? ['--api-key', credential.apiKey] : ['--agent']), '--region', region],
      cwd: directory.path, env,
    }, { signal, outputDelivery: 'captured' });
    signal.throwIfAborted();
    if (login.termination.observed.kind === 'failed') {
      return credential.kind === 'token' ? apiKeyUnavailable()
        : { status: 'unavailable' as const, diagnostic: login.termination.observed.diagnostic };
    }
    if (login.termination.observed.kind !== 'exit' || login.termination.observed.exitCode !== 0) return unavailableForMode();
    const status = await probeNativeLogin(directory.path, context, signal);
    if (status.kind === 'failed') {
      return credential.kind === 'token' ? apiKeyUnavailable()
        : { status: 'unavailable' as const, diagnostic: status.diagnostic };
    }
    if (status.kind !== 'authenticated') return unavailableForMode();
    const auth = await readNativeAuth(directory.path, signal);
    if (!auth) return unavailableForMode();
    // The recorded kind decides whether this login may be lent to a Team or another person's Machine: only a
    // static key is. An API key login counts as one only in the file shape CLI 0.9.9 writes; anything more (a
    // later CLI's refresh token, say) records as a sign-in, which still works here but stays with its owner.
    const kind = credential.kind === 'token' && isStaticApiKeyLogin(auth) ? 'token' as const : 'oauth' as const;
    await Promise.all([
      stageCodeRabbitNativeAuth(context.attemptCredentials, auth, { signal }),
      ...(credential.kind === 'token' ? [
        // Register the exact input for the host's transcript redaction even if a future
        // vendor login file uses a different property name or stores an exchanged token.
        context.attemptCredentials.set('apiKey', credential.apiKey, { signal }),
        ...(kind === 'token' ? [context.attemptCredentials.set('credentialKind', kind, { signal })] : []),
      ] : []),
    ]);
    return { status: 'connected' as const, credentialKind: kind, displayName: 'CodeRabbit', scopes: [] };
  } catch (error) {
    signal.throwIfAborted();
    if (credential.kind === 'oauth') throw error;
    // This refusal is produced by tool resolution before the host launches any command.
    if (isPluginError(error) && (error.code === 'plugin_exec_system_tool_unavailable'
      || error.code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING)) {
      return { status: 'unavailable' as const, diagnostic: {
        code: error.code, severity: 'error' as const, message: error.message,
      } };
    }
    // A native launch exception can echo command arguments. Keep it inside this boundary.
    return apiKeyUnavailable();
  } finally {
    cleanupCodeRabbitHome(directory, context);
  }
}

function cleanupCodeRabbitHome(
  directory: ReturnType<typeof createSecureTempDirectorySync>,
  context: ConnectedAccountAuthenticationContext,
): void {
  try {
    directory.cleanup();
  } catch {
    context.services.logger.warn('CodeRabbit could not remove its temporary sign-in home.');
  }
}

/** The vendor owns its localhost callback and opaque auth file; the host owns custody. */
export const CODERABBIT_ACCOUNT_RUNTIME: ConnectedAccountRuntime = {
  authentication: { modes: {
    'native-import': { kind: 'manual', async complete(_input, context, options) {
      return importNativeLogin(context, options?.signal ?? context.signal);
    } },
    'native-login': { kind: 'manual', async complete(input, context, options) {
      return completeNativeLogin(input.fields.region, { kind: 'oauth' }, context, options);
    } },
    'api-key': { kind: 'manual', async complete(input, context, options) {
      const apiKey = input.fields.apiKey?.trim();
      if (!apiKey) return apiKeyUnavailable();
      return completeNativeLogin(input.fields.region, { kind: 'token', apiKey }, context, options);
    } },
  } },
  async status(context, options) {
    const [nativeAuth, kind] = await Promise.all([
      context.credentials.get('nativeAuth', options),
      context.credentials.get('credentialKind', options),
    ]);
    if (!nativeAuth) return unavailable();
    return { status: 'connected', displayName: 'CodeRabbit', credentialKind: kind === 'token' ? 'token' : 'oauth' };
  },
  async refresh() { return { status: 'reconnectRequired' }; },
  async revoke() { return { status: 'remoteUnsupported' }; },
  async materialize(request, context, options) {
    if (request.kind !== 'files') throw new PluginError({ code: 'plugin_connected_account_materialization_unsupported',
      message: 'CodeRabbit supports its native authentication file only.' });
    const auth = await context.credentials.get('nativeAuth', options);
    if (!auth) throw new PluginError({ code: 'plugin_connected_account_credentials_unavailable',
      message: 'Reconnect the selected CodeRabbit account.' });
    const storedBytes = Buffer.from(auth, 'base64');
    const existingFile = options?.existingFiles?.[CODERABBIT_AUTH_FILE];
    const wantsAuthFile = request.fileIds.includes(CODERABBIT_AUTH_FILE);
    const files: Record<string, Uint8Array> = {};
    if (wantsAuthFile) {
      files[CODERABBIT_AUTH_FILE] = existingFile ?? storedBytes;
    }
    // The login text and its token fields, stored and as delivered (the CLI may have refreshed its
    // own file), for records saved before they were stored as declared keys.
    const storedText = storedBytes.toString('utf8');
    const texts = wantsAuthFile && existingFile
      ? [...new Set([storedText, Buffer.from(existingFile).toString('utf8')])]
      : [storedText];
    return { kind: 'files', files, secretValues: texts.flatMap(text => [text, ...readCodeRabbitLoginTokens(text).values()]) };
  },
};
