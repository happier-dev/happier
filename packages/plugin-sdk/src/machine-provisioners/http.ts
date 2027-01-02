/** @moduleRealm any */
import { mergeAbortSignals, throwIfAborted } from '@happier-dev/protocol/abortSignal';
import { projectMachineProvisionerActionFailure } from './actionFailure.js';
import type { PluginAccountActionContext } from '../actions/index.js';
import type { HttpMethod, HttpRequest, HttpService } from '../http.js';

type HttpContext = Readonly<{
  signal: AbortSignal;
  services: Readonly<{ http: Pick<HttpService, 'request'> }>;
}>;
type MaterializationContext = HttpContext & Readonly<{
  services: Readonly<{
    connectedAccounts: Pick<PluginAccountActionContext['services']['connectedAccounts'], 'materialize'>;
  }>;
}>;

function failure(code: 'credential_unavailable' | 'provider_unavailable' | 'invalid_request') {
  return Object.assign(new Error(code), { code });
}

/** A refusal from the provider's API, after presenting the selected credential. */
export function readMachineProvisionerCredentialRefusal(status: number | undefined): 'credential_unavailable' | undefined {
  return status === 401 || status === 403 ? 'credential_unavailable' : undefined;
}

/** A create timeout leaves allocation unresolved. Providers may name additional ambiguous statuses. */
export function isMachineProvisionerCreateRefusal(status: number | undefined, ambiguousStatuses: readonly number[] = []): boolean {
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && !ambiguousStatuses.includes(status);
}

async function send(
  context: HttpContext,
  request: Request,
  headers: Headers,
  signal: AbortSignal,
  credentialBinding?: HttpRequest['credentialBinding'],
): Promise<Response> {
  // React Native's Request has no body getter, even for requests with bytes. GET and HEAD cannot carry a body.
  const body = request.method === 'GET' || request.method === 'HEAD' || request.body === null
    ? undefined : new Uint8Array(await request.arrayBuffer());
  throwIfAborted(signal);
  const response = await context.services.http.request({
    url: request.url, method: request.method as HttpMethod,
    headers: Object.fromEntries(headers.entries()), redirect: 'error',
    ...(credentialBinding === undefined ? {} : { credentialBinding }),
    ...(body === undefined ? {} : { body }),
  }, { signal });
  if (response.finalUrl !== request.url || response.status >= 300 && response.status < 400) {
    throw failure('provider_unavailable');
  }
  return new Response(response.status === 204 || response.status === 205 ? null : new Uint8Array(response.body),
    { status: response.status, headers: response.headers });
}

function mergeRequestSignal(signal: AbortSignal, input: RequestInfo | URL, init?: RequestInit) {
  const requestSignal = init?.signal === null ? undefined : init?.signal ?? (input instanceof Request ? input.signal : undefined);
  return mergeAbortSignals([signal, requestSignal === signal ? undefined : requestSignal]);
}

type RequestBinding = Readonly<{
  purpose: string;
  headerName: string;
  credential?: Readonly<Record<string, string>>;
}>;

/** Bridge a native client to host HTTP using its captured purpose, or explicit
 * authentication-attempt headers. Vendor token formatting stays in the leaf. */
export function createMachineProvisionerFetch(context: HttpContext, options: RequestBinding & Readonly<{
  origins: readonly string[];
  methods?: readonly HttpMethod[];
}>): typeof fetch {
  return createMachineProvisionerFetchWithBinding(context, options.methods, url => {
    if (!options.origins.includes(url.origin)) throw failure('credential_unavailable');
    return options;
  });
}

/** Internal bridge for an account with origin-specific header bindings. */
export function createMachineProvisionerFetchWithBinding(
  context: HttpContext,
  methods: readonly HttpMethod[] | undefined,
  resolveBinding: (url: URL) => RequestBinding,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const { purpose, headerName, credential } = resolveBinding(url);
    if (methods && !methods.includes(request.method as HttpMethod)) throw failure('invalid_request');
    const { signal, dispose } = mergeRequestSignal(context.signal, input, init);
    try {
      throwIfAborted(signal);
      const headers = new Headers(request.headers);
      headers.delete(headerName);
      if (credential !== undefined) new Headers(credential).forEach((value, name) => headers.set(name, value));
      return await send(context, request, headers, signal, credential === undefined ? {
        kind: 'connectedAccountPurpose', purpose, origin: url.origin,
        method: request.method as HttpMethod, headerNames: [headerName],
      } : undefined);
    } finally { dispose(); }
  };
}

/** One admitted role materializes once. API credentials are removed from guest
 * requests; each guest's short-lived credentials remain native-client facts. */
export function createMachineProvisionerMaterializedFetch(context: MaterializationContext, options: Readonly<{
  purpose: string;
  origin: string;
  headerName: string;
  methods: readonly HttpMethod[];
  isGuestUrl?: (url: URL) => boolean;
}>): typeof fetch {
  let authorization: Promise<string> | undefined;
  async function acquireAuthorization() {
    const material = await context.services.connectedAccounts.materialize(options.purpose,
      { kind: 'httpHeaders', origin: options.origin, headerNames: [options.headerName] }, { signal: context.signal });
    throwIfAborted(context.signal);
    const value = material.kind === 'httpHeaders' ? new Headers(material.headers).get(options.headerName) : null;
    if (!value) throw failure('credential_unavailable');
    return value;
  }
  return async (input, init) => {
    throwIfAborted(context.signal);
    let url: URL;
    try { url = new URL(input instanceof Request ? input.url : String(input)); }
    catch { throw failure('provider_unavailable'); }
    if ((url.origin !== options.origin && !options.isGuestUrl?.(url)) || url.username || url.password) throw failure('provider_unavailable');
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (!options.methods.includes(method as HttpMethod)) throw failure('invalid_request');
    let request: Request;
    try { request = new Request(input, init); }
    catch { throw failure('invalid_request'); }
    const { signal, dispose } = mergeRequestSignal(context.signal, input, init);
    try {
      throwIfAborted(signal);
      let admittedAuthorization: string;
      try {
        admittedAuthorization = url.origin === options.origin ? await (authorization ??= acquireAuthorization()) : '';
      } catch (error) {
        throwIfAborted(signal);
        return projectMachineProvisionerActionFailure(error, () => { throw failure('credential_unavailable'); });
      }
      throwIfAborted(signal);
      const headers = new Headers(request.headers);
      headers.delete(options.headerName);
      if (url.origin === options.origin) headers.set(options.headerName, admittedAuthorization);
      try { return await send(context, request, headers, signal); }
      catch (error) {
        throwIfAborted(signal);
        return projectMachineProvisionerActionFailure(error, () => { throw failure('provider_unavailable'); });
      }
    } finally { dispose(); }
  };
}
