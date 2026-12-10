/** @moduleRealm any */
import { isPluginError, PluginError, projectActionFailureCauseV1 } from '../errors.js';
import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountHealthResult, ConnectedAccountPortableReadContext, ConnectedAccountPortableRuntime,
  ConnectedAccountRuntime,
} from '../connectedAccounts.js';
import type { HttpRequest } from '../http.js';
import type {
  PluginConnectedAccountAuthCompletionResult as ConnectedAccountAuthCompletionResult,
  PluginConnectedAccountReadContext as ConnectedAccountReadContext,
} from '../services/connectedAccounts.js';

type ProbeResult = Extract<ConnectedAccountAuthCompletionResult, { status: 'connected' | 'rejected' | 'unavailable' }>;
type ProbeContext = Pick<ConnectedAccountAuthenticationContext, 'configuration'>;
type ManualTokenHeaderBinding = Readonly<{ origin: string; headerName: string; scheme: 'raw' | 'bearer' | ((token: string) => string) }>;
type ProbeRequest = Omit<HttpRequest, 'redirect'> & Partial<Pick<HttpRequest, 'redirect'>>;

/** Vendor facts only; the SDK owns verification, staging, health and materialization. */
export type ManualTokenConnectedAccountDefinition = Readonly<{
  name: string;
  keyDescription: string;
  codePrefix: string;
  headers: readonly ManualTokenHeaderBinding[];
  files?: Readonly<Record<string, (token: string) => Uint8Array>>;
  probeFailurePhase?: string;
  probe: Readonly<{
    request: ProbeRequest | ((context: ProbeContext) => ProbeRequest | Extract<ProbeResult, { status: 'rejected' }>);
    read: (value: unknown, context: ProbeContext) => ProbeResult | undefined;
    /** For documented vendor refusals such as Boat key permissions. Never echo response text. */
    rejection?: (status: number, value: unknown) => Extract<ProbeResult, { status: 'rejected' }> | undefined;
  }> | Readonly<{
    verify: (context: ConnectedAccountAuthenticationContext | ConnectedAccountReadContext,
      token: string, signal: AbortSignal) => Promise<ProbeResult | undefined>;
  }>;
}>;

const UTF8_DECODER = new TextDecoder();
const validToken = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && !/[\r\n]/u.test(value);
const operationSignal = (context: { signal: AbortSignal }, signal?: AbortSignal) => signal ? AbortSignal.any([context.signal, signal]) : context.signal;
export const formatManualTokenAuthorization = (binding: ManualTokenHeaderBinding, token: string) => typeof binding.scheme === 'function'
  ? binding.scheme(token) : binding.scheme === 'bearer' ? `Bearer ${token}` : token;

/**
 * Verify and stage a manually supplied API key, and share that verification with health.
 * Vendor response bodies and transport errors never become public diagnostics.
 * Materialization uses the declared origins and formats without another probe.
 *
 * @example
 * const account = createManualTokenConnectedAccount({
 *   name: 'Example', keyDescription: 'an Example account API key', codePrefix: 'example',
 *   headers: [{ origin: 'https://api.example.com', headerName: 'x-api-key', scheme: 'raw' }],
 *   probe: {
 *     request: { url: 'https://api.example.com/sandboxes', method: 'GET' },
 *     read: value => Array.isArray(value) ? { status: 'connected', scopes: [] } : undefined,
 *   },
 * });
 */
export function createManualTokenConnectedAccount(definition: ManualTokenConnectedAccountDefinition): Readonly<{
  runtime: ConnectedAccountRuntime;
  portableRuntime: ConnectedAccountPortableRuntime;
}> {
  const diagnostic = (suffix: string, message: string) => ({ code: `${definition.codePrefix}_${suffix}`, severity: 'error' as const, message });
  const refused = () => ({ status: 'rejected' as const,
    diagnostic: diagnostic('invalid_token', `${definition.name} refused this key. Use ${definition.keyDescription}. Check that it has access to this account or team.`) });
  const unavailable = (error: unknown, httpStatus?: number) => ({ status: 'unavailable' as const,
    ...(httpStatus === 429 ? { failureClass: 'rateLimit' as const } : {}),
    diagnostic: { ...diagnostic('unavailable', `${definition.name} could not be reached or is temporarily unavailable. Try connecting again.`),
      details: { failureCause: projectActionFailureCauseV1(error, definition.probeFailurePhase ?? 'connected.account.probe'),
        ...(httpStatus === undefined ? {} : { httpStatus }) } } });
  const unexpected = () => ({ status: 'unavailable' as const,
    diagnostic: diagnostic('invalid_response', `${definition.name} returned an unexpected response. Try connecting again; if it continues, check the provider's service status.`) });
  const storageUnavailable = () => ({ status: 'unavailable' as const,
    diagnostic: diagnostic('credential_storage_unavailable', `The ${definition.name} key could not be saved or read. Try connecting again.`) });

  async function probe(token: string, context: ConnectedAccountAuthenticationContext | ConnectedAccountReadContext, signal: AbortSignal): Promise<ProbeResult> {
    signal.throwIfAborted();
    if ('verify' in definition.probe) {
      try {
        const result = await definition.probe.verify(context, token, signal);
        signal.throwIfAborted();
        return result ?? unexpected();
      } catch (error) {
        signal.throwIfAborted();
        const status = error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
        return unavailable(error, status);
      }
    }
    const request = typeof definition.probe.request === 'function' ? definition.probe.request(context) : definition.probe.request;
    if ('status' in request) return request;
    const binding = definition.headers.find(header => header.origin === new URL(request.url).origin);
    if (!binding) return unexpected();
    let response;
    try {
      response = await context.services.http.request({ ...request, redirect: 'error',
        headers: { ...request.headers, [binding.headerName]: formatManualTokenAuthorization(binding, token) } }, { signal });
      signal.throwIfAborted();
    } catch (error) { signal.throwIfAborted(); return unavailable(error); }
    if (response.finalUrl !== request.url || response.status >= 300 && response.status < 400) return unexpected();
    // A refusal needs no decodable body; a malformed 401 still says the key was refused.
    let value: unknown;
    try { value = JSON.parse(UTF8_DECODER.decode(response.body)); } catch { value = undefined; }
    const rejection = definition.probe.rejection?.(response.status, value);
    if (rejection) return rejection;
    if (response.status === 401 || response.status === 403) return refused();
    if (response.status === 429 || response.status >= 500) return unavailable({ status: response.status }, response.status);
    if (response.status !== 200 || value === undefined) return unexpected();
    return definition.probe.read(value, context) ?? unexpected();
  }

  async function health(context: ConnectedAccountReadContext, options?: { signal?: AbortSignal }): Promise<ConnectedAccountHealthResult> {
    const signal = operationSignal(context, options?.signal);
    signal.throwIfAborted();
    let token;
    try { token = await context.credentials.get('token', { signal }); }
    catch { signal.throwIfAborted(); return storageUnavailable(); }
    signal.throwIfAborted();
    if (!validToken(token)) return { ...refused(), status: 'reconnectRequired' };
    const result = await probe(token, context, signal);
    return result.status === 'rejected' ? { ...result, status: 'reconnectRequired' } : result;
  }

  const runtime: ConnectedAccountRuntime = {
    authentication: { modes: { token: { kind: 'manual', async complete(input, context, options) {
      const signal = operationSignal(context, options?.signal);
      signal.throwIfAborted();
      const supplied = input.fields.token;
      const token = supplied?.trim();
      if (typeof supplied !== 'string' || /[\r\n]/u.test(supplied) || !validToken(token)) return refused();
      const result = await probe(token, context, signal);
      if (result.status !== 'connected') return result;
      signal.throwIfAborted();
      try { await context.attemptCredentials.set('token', token, { signal }); }
      catch { signal.throwIfAborted(); return storageUnavailable(); }
      signal.throwIfAborted();
      return result;
    } } } },
    status: health,
    refresh: health,
    async revoke(context, options) {
      operationSignal(context, options?.signal).throwIfAborted();
      return { status: 'remoteUnsupported', diagnostic: diagnostic('manual_revoke_required', `Revoke this key in the ${definition.name} dashboard.`) };
    },
    async materialize(request, context: ConnectedAccountPortableReadContext, options) {
      const signal = operationSignal(context, options?.signal);
      signal.throwIfAborted();
      const binding = request.kind === 'httpHeaders' ? definition.headers.find(header => header.origin === request.origin) : undefined;
      if (request.kind === 'httpHeaders') {
        if (!binding || request.headerNames.some(name => name.toLowerCase() !== binding.headerName.toLowerCase())) {
          throw new PluginError({ code: 'credential_unavailable' });
        }
        if (!request.headerNames.length) return { kind: 'httpHeaders', headers: {} };
      } else if (request.kind === 'files') {
        if (request.fileIds.some(id => !Object.hasOwn(definition.files ?? {}, id))) {
          throw new PluginError({ code: 'credential_unavailable' });
        }
        if (!request.fileIds.length) return { kind: 'files', files: {} };
      } else {
        throw new PluginError({ code: 'credential_unavailable' });
      }
      try {
        const token = await context.credentials.get('token', { signal });
        signal.throwIfAborted();
        if (!validToken(token)) throw new PluginError({ code: 'credential_unavailable' });
        if (binding) return { kind: 'httpHeaders', headers: { [binding.headerName]: formatManualTokenAuthorization(binding, token) } };
        if (request.kind === 'files') return {
          kind: 'files',
          files: Object.fromEntries(request.fileIds.map(id => [id, definition.files![id]!(token)])),
        };
        throw new PluginError({ code: 'credential_unavailable' });
      } catch (error) {
        signal.throwIfAborted();
        if (isPluginError(error)) throw error;
        throw new PluginError({ code: 'credential_unavailable' });
      }
    },
  };
  return {
    runtime, portableRuntime: { authentication: runtime.authentication, materialize: runtime.materialize },
  };
}
