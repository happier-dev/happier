import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { KIRO_CREDENTIAL_FIELDS, readKiroAcpCredential, readKiroNativeCredential, resolveKiroNativeAuthDatabase } from './nativeCredentials.js';

export const KIRO_NATIVE_IMPORT_MODE = 'native-import';
export const KIRO_ACCOUNT_PURPOSE = 'primary';
export const KIRO_EXPIRES_AT_MS_KEY = 'expiresAtMs';

const reconnectMessage = 'Refresh your Kiro CLI sign-in and import it again on its Machine.';

async function readCredential(
  context: Parameters<ConnectedAccountRuntime['status']>[0],
  options?: Readonly<{ signal?: AbortSignal }>,
) {
  const credentials = await Promise.all(KIRO_CREDENTIAL_FIELDS.map(async key => [key, await context.credentials.get(key, options)] as const));
  return readKiroAcpCredential(Object.fromEntries(credentials), Date.now());
}

export const kiroConnectedAccountRuntime: ConnectedAccountRuntime = {
  authentication: { modes: {
    [KIRO_NATIVE_IMPORT_MODE]: { kind: 'manual', async complete(input, context, options) {
      const signal = options?.signal ?? context.signal;
      signal.throwIfAborted();
      const path = input.fields.source === 'native' ? resolveKiroNativeAuthDatabase(process.env, process.platform) : null;
      let credential = null;
      if (path) {
        try { credential = readKiroNativeCredential(path, Date.now()); }
        catch { signal.throwIfAborted(); }
      }
      if (!credential) return {
        status: 'unavailable', diagnostic: { code: 'kiro_native_import_unavailable', severity: 'error',
          message: 'The selected Machine did not provide a supported, current Kiro CLI sign-in.' },
      };
      // The numeric copy of `expiresAt` bounds an access-only copy lent to a Team or another person's Machine.
      await Promise.all([...KIRO_CREDENTIAL_FIELDS.map(key => context.attemptCredentials.set(key, credential[key], { signal })),
        context.attemptCredentials.set(KIRO_EXPIRES_AT_MS_KEY, String(Date.parse(credential.expiresAt)), { signal })]);
      return { status: 'connected', credentialKind: 'oauth', displayName: 'Kiro', scopes: [] };
    } },
  } },
  async status(context, options) {
    const credential = await readCredential(context, options);
    return credential
      ? { status: 'connected', credentialKind: 'oauth', expiresAt: Date.parse(credential.expiresAt) }
      : { status: 'reconnectRequired', diagnostic: { code: 'kiro_account_reimport_required', severity: 'error', message: reconnectMessage } };
  },
  async refresh() {
    // The native CLI retains the only refresh grant. Importing it would give two clients authority to rotate it.
    return { status: 'unavailable', diagnostic: { code: 'refresh_unsupported', severity: 'error', message: reconnectMessage } };
  },
  async revoke() { return { status: 'remoteUnsupported' }; },
  async materialize(request, context, options) {
    if (request.kind !== 'environment' || request.keys.some(key => !KIRO_CREDENTIAL_FIELDS.some(field => field === key))) {
      throw new PluginError({ code: 'unsupported', message: 'Kiro credentials require the ACP client authentication callback.' });
    }
    const credential = await readCredential(context, options);
    if (!credential) throw new PluginError({ code: 'kiro_account_reimport_required', message: reconnectMessage });
    return { kind: 'environment', env: Object.fromEntries(KIRO_CREDENTIAL_FIELDS
      .filter(field => request.keys.includes(field)).map(field => [field, credential[field]])) };
  },
};
