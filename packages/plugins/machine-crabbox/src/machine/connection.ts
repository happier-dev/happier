import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountRuntime, ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { CrabboxCoordinatorClient } from './nativeClient.js';
import type { CrabboxHttp } from './nativeClient.js';
import { CRABBOX_CONNECTION_PURPOSE, CRABBOX_CONNECTION_SERVICE } from './constants.js';
type HttpService = PluginInvocationContext['services']['http'];

export { CRABBOX_CONNECTION_PURPOSE, CRABBOX_CONNECTION_SERVICE } from './constants.js';
const environmentKeys = ['CRABBOX_COORDINATOR_URL', 'CRABBOX_COORDINATOR_TOKEN', 'CRABBOX_ORG'] as const;

function unavailable() {
  return Object.assign(new Error('selected Crabbox coordinator connection unavailable'), { code: 'credential_unavailable' });
}

function connection(values: Readonly<Record<string, unknown>>, token: string | null | undefined) {
  if (typeof values.endpoint !== 'string' || typeof values.namespace !== 'string' || !token) throw unavailable();
  const selected = { endpoint: values.endpoint, namespace: values.namespace, token };
  // Constructor validation performs no network request or acquisition.
  new CrabboxCoordinatorClient(selected);
  return selected;
}

const diagnostic = (code: string, message: string) => ({ code, severity: 'error' as const, message });

/** Asks the coordinator whose token this is before the account is saved. Only a signed-in person's token names its
 * owner; with a shared token the coordinator repeats what the caller claims to be. */
async function confirm(context: Pick<ConnectedAccountAuthenticationContext, 'services' | 'signal'>,
  selected: ReturnType<typeof connection>, signal = context.signal) {
  const unreachable = { status: 'unavailable' as const, diagnostic: diagnostic('native_connection_unavailable',
    'No Crabbox coordinator answered at this URL. Check the URL and that the coordinator is running, then try again.') };
  try {
    const url = `${new URL(selected.endpoint).toString().replace(/\/+$/, '')}/v1/whoami`;
    const reply = await context.services.http.request({ url, method: 'GET', redirect: 'error',
      headers: { authorization: `Bearer ${selected.token}` } }, { signal });
    if (reply.status === 401 || reply.status === 403) return { status: 'rejected' as const, diagnostic: diagnostic('native_connection_refused',
      'The Crabbox coordinator refused this token. Ask its operator for a coordinator token and paste it here.') };
    const identity: unknown = reply.status === 200 ? JSON.parse(new TextDecoder().decode(reply.body)) : null;
    // Any web page answers 200; only a coordinator says whose token this is.
    if (typeof identity !== 'object' || identity === null || !('owner' in identity)) return unreachable;
    const signedIn = 'auth' in identity && identity.auth === 'github' && typeof identity.owner === 'string' && identity.owner;
    return { status: 'confirmed' as const, ...(signedIn ? { providerIdentity: { accountId: signedIn } } : {}) };
  } catch { signal.throwIfAborted(); return unreachable; }
}

export const CRABBOX_CONNECTED_ACCOUNT_RUNTIME: ConnectedAccountRuntime = {
  authentication: { modes: { token: {
    kind: 'manual',
    async complete(input, context, options) {
      try {
        const selected = connection(context.configuration.values, input.fields.token?.trim());
        const answer = await confirm(context, selected, options?.signal);
        if (answer.status !== 'confirmed') return answer;
        await context.attemptCredentials.set('token', selected.token);
        return { status: 'connected', ...(context.attempt.kind === 'reconnect' ? { accountId: context.attempt.account.accountId } : {}),
          ...(answer.providerIdentity ? { providerIdentity: answer.providerIdentity } : {}),
          displayName: 'Crabbox coordinator', scopes: [] };
      } catch {
        return { status: 'rejected', diagnostic: { code: 'native_connection_invalid', severity: 'error', message: 'Review the Crabbox coordinator connection.' } };
      }
    },
  } } },
  async refresh(context) { return this.status(context); },
  async revoke() { return { status: 'remoteUnsupported' }; },
  async status(context) {
    try {
      connection(context.configuration.values, await context.credentials.get('token'));
      return { status: 'connected', displayName: 'Crabbox coordinator', scopes: [] };
    } catch { return { status: 'unavailable' }; }
  },
  async materialize(request, context) {
    if (request.kind !== 'environment' || request.keys.some(key => !environmentKeys.includes(key as typeof environmentKeys[number]))) throw unavailable();
    const selected = connection(context.configuration.values, await context.credentials.get('token'));
    const values: Readonly<Record<string, string>> = {
      CRABBOX_COORDINATOR_URL: selected.endpoint, CRABBOX_COORDINATOR_TOKEN: selected.token, CRABBOX_ORG: selected.namespace,
    };
    return { kind: 'environment', env: Object.fromEntries(request.keys.map(key => [key, values[key]])) };
  },
};

/** Each finite invocation acquires its selected account and connection once.
 * Native steps share that admission and the containing cancellation signal. */
export async function prepareCrabboxConnection(accounts: Pick<ConnectedAccountsService, 'getBinding' | 'materialize'>, http: HttpService, signal: AbortSignal) {
  signal.throwIfAborted();
  const binding = await accounts.getBinding(CRABBOX_CONNECTION_PURPOSE, { signal });
  if (!binding || binding.account.service.pluginId !== CRABBOX_CONNECTION_SERVICE.pluginId
    || binding.account.service.localId !== CRABBOX_CONNECTION_SERVICE.localId) throw unavailable();
  const account = binding.account;
  signal.throwIfAborted();
  const value = await accounts.materialize(CRABBOX_CONNECTION_PURPOSE, { kind: 'environment', keys: environmentKeys }, { signal, expectedAccount: account });
  signal.throwIfAborted();
  if (value.kind !== 'environment') throw unavailable();
  const selected = connection({ endpoint: value.env.CRABBOX_COORDINATOR_URL, namespace: value.env.CRABBOX_ORG }, value.env.CRABBOX_COORDINATOR_TOKEN);
  const nativeHttp: CrabboxHttp = async (url, init) => {
    signal.throwIfAborted();
    const method = init.method;
    if (method !== 'GET' && method !== 'PUT' && method !== 'POST' && method !== 'DELETE') throw unavailable();
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    headers.authorization = `Bearer ${selected.token}`;
    const reply = await http.request({ url, method, headers, redirect: 'error',
      ...(init.body === undefined ? {} : { body: new TextEncoder().encode(String(init.body)) }) }, { signal });
    signal.throwIfAborted();
    if (reply.finalUrl !== url) throw unavailable();
    return new Response(Uint8Array.from(reply.body), { status: reply.status, headers: reply.headers });
  };
  return { connection: selected, http: nativeHttp };
}

export const crabboxAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: CRABBOX_CONNECTED_ACCOUNT_RUNTIME.authentication,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(CRABBOX_CONNECTION_SERVICE.localId, crabboxAccountAuthentication);
}
