/** @moduleRealm any */
import { mergeAbortSignals, throwIfAborted } from '@happier-dev/protocol/abortSignal';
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
type SavedConnectionProbe = Readonly<{
  testConnection: true;
  request: ProbeRequest & { method: 'GET' };
  /** Field where the SDK stores and checks the verified organization. */
  savedOrganizationKey?: string;
}>;
type ManualTokenRequestProbe = Readonly<{
  request: ProbeRequest | ((context: ProbeContext) => ProbeRequest | Extract<ProbeResult, { status: 'rejected' }>);
  read: (value: unknown, context: ProbeContext) => ProbeResult | undefined;
  /** For documented vendor refusals such as Boat key permissions. Never echo response text. */
  rejection?: (status: number, value: unknown) => Extract<ProbeResult, { status: 'rejected' }> | undefined;
}> & (
  | Readonly<{ testConnection?: never }>
  /** A static authenticated read without metered or mutating effects. */
  | SavedConnectionProbe
);

/** Vendor facts only; the SDK owns verification, staging, health and materialization. */
export type ManualTokenConnectedAccountDefinition = Readonly<{
  name: string;
  keyDescription: string;
  codePrefix: string;
  headers: readonly ManualTokenHeaderBinding[];
  files?: Readonly<Record<string, (token: string) => Uint8Array>>;
  /** Environment variables the vendor's own program reads this key from. */
  environment?: readonly string[];
  probeFailurePhase?: string;
  probe: ManualTokenRequestProbe | Readonly<{
    verify: (context: ConnectedAccountAuthenticationContext | ConnectedAccountReadContext,
      token: string, signal: AbortSignal) => Promise<ProbeResult | undefined>;
  }>;
}>;

const UTF8_DECODER = new TextDecoder();
const validToken = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && !/[\r\n]/u.test(value);
async function withOperationSignal<T>(
  context: { signal: AbortSignal },
  requestedSignal: AbortSignal | undefined,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const { signal, dispose } = mergeAbortSignals([context.signal, requestedSignal === context.signal ? undefined : requestedSignal]);
  try { return await operation(signal); }
  finally { dispose(); }
}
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
  const probeDefinition = definition.probe;
  const savedProbe = 'request' in probeDefinition && probeDefinition.testConnection === true ? probeDefinition : undefined;
  const organizationKey = savedProbe?.savedOrganizationKey;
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

  const organizationMissing = () => ({ status: 'rejected' as const,
    diagnostic: diagnostic('organization_missing', `Use a ${definition.name} key scoped to one organization.`) });

  async function probe(token: string, context: ConnectedAccountAuthenticationContext | ConnectedAccountReadContext, signal: AbortSignal): Promise<ProbeResult> {
    throwIfAborted(signal);
    if ('request' in probeDefinition) return probeRequest(probeDefinition, token, context, signal);
    try {
      const result = await probeDefinition.verify(context, token, signal);
      throwIfAborted(signal);
      return result ?? unexpected();
    } catch (error) {
      throwIfAborted(signal);
      const status = error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
      return unavailable(error, status);
    }
  }

  async function probeRequest(
    descriptor: ManualTokenRequestProbe,
    token: string,
    context: Pick<ConnectedAccountPortableReadContext, 'configuration' | 'services'>,
    signal: AbortSignal,
    operation?: 'saved',
  ): Promise<ProbeResult> {
    const request = typeof descriptor.request === 'function' ? descriptor.request(context) : descriptor.request;
    if ('status' in request) return request;
    const binding = definition.headers.find(header => header.origin === new URL(request.url).origin);
    if (!binding) return unexpected();
    let response;
    try {
      response = await context.services.http.request({ ...request, redirect: 'error',
        headers: { ...request.headers, [binding.headerName]: formatManualTokenAuthorization(binding, token) } }, { signal });
      throwIfAborted(signal);
    } catch (error) { throwIfAborted(signal); return unavailable(error); }
    if (response.finalUrl !== request.url || response.status >= 300 && response.status < 400) return unexpected();
    // A refusal needs no decodable body; a malformed 401 still says the key was refused.
    let value: unknown;
    try { value = JSON.parse(UTF8_DECODER.decode(response.body)); } catch { value = undefined; }
    const rejection = descriptor.rejection?.(response.status, value);
    if (rejection) return rejection;
    if (response.status === 403 && operation === 'saved') {
      return { status: 'unavailable',
        diagnostic: diagnostic('probe_http_403', `${definition.name} returned HTTP 403 for the saved account check.`) };
    }
    if (response.status === 401 || response.status === 403) return refused();
    if (response.status === 429 || response.status >= 500) return unavailable({ status: response.status }, response.status);
    if (response.status !== 200 || value === undefined) return unexpected();
    return descriptor.read(value, context) ?? unexpected();
  }

  async function probeSavedRequest(
    descriptor: ManualTokenRequestProbe & SavedConnectionProbe,
    token: string,
    context: Pick<ConnectedAccountPortableReadContext, 'configuration' | 'services' | 'credentials'>,
    signal: AbortSignal,
  ): Promise<ProbeResult> {
    let organizationId: string | null = null;
    if (organizationKey) {
      try { organizationId = await context.credentials.get(organizationKey, { signal }); }
      catch { throwIfAborted(signal); return storageUnavailable(); }
      throwIfAborted(signal);
      if (!organizationId) return organizationMissing();
    }
    const result = await probeRequest(descriptor, token, context, signal, 'saved');
    if (organizationId !== null && result.status === 'connected' && organizationId !== result.providerIdentity?.organizationId) return {
      status: 'rejected',
      diagnostic: diagnostic('organization_mismatch', `Reconnect ${definition.name} with a key scoped to the saved organization.`),
    };
    return result;
  }

  async function readSavedProbe(
    context: Pick<ConnectedAccountPortableReadContext, 'credentials' | 'signal'>,
    options: { signal?: AbortSignal } | undefined,
    inspect: (token: string, signal: AbortSignal) => Promise<ProbeResult>,
  ): Promise<ProbeResult> {
    return await withOperationSignal(context, options?.signal, async signal => {
      throwIfAborted(signal);
      let token;
      try { token = await context.credentials.get('token', { signal }); }
      catch { throwIfAborted(signal); return storageUnavailable(); }
      throwIfAborted(signal);
      return validToken(token) ? inspect(token, signal) : refused();
    });
  }

  async function health(context: ConnectedAccountReadContext, options?: { signal?: AbortSignal }): Promise<ConnectedAccountHealthResult> {
    const result = await readSavedProbe(context, options, (token, signal) => savedProbe
      ? probeSavedRequest(savedProbe, token, context, signal)
      : probe(token, context, signal));
    return result.status === 'rejected' ? { ...result, status: 'reconnectRequired' } : result;
  }

  const connectionTest: Pick<ConnectedAccountPortableRuntime, 'testConnection'> =
    savedProbe
      ? { async testConnection(context, options) {
        const result = await readSavedProbe(context, options, (token, signal) => probeSavedRequest(savedProbe, token, context, signal));
        if (result.status === 'connected') return { status: 'ok' };
        return {
          status: result.status === 'rejected' ? 'needsReauth' : 'networkUnavailable',
          ...(result.diagnostic ? { code: result.diagnostic.code, reason: result.diagnostic.message } : {}),
        };
      } }
      : {};

  const runtime: ConnectedAccountRuntime = {
    ...connectionTest,
    authentication: { modes: { token: { kind: 'manual', async complete(input, context, options) {
      return await withOperationSignal(context, options?.signal, async signal => {
        throwIfAborted(signal);
        const supplied = input.fields.token;
        const token = supplied?.trim();
        if (typeof supplied !== 'string' || /[\r\n]/u.test(supplied) || !validToken(token)) return refused();
        const result = await probe(token, context, signal);
        if (result.status !== 'connected') return result;
        throwIfAborted(signal);
        try {
          if (organizationKey) {
            const organizationId = result.providerIdentity?.organizationId;
            if (!organizationId) return organizationMissing();
            await context.attemptCredentials.set(organizationKey, organizationId, { signal });
          }
          await context.attemptCredentials.set('token', token, { signal });
        } catch { throwIfAborted(signal); return storageUnavailable(); }
        throwIfAborted(signal);
        return result;
      });
    } } } },
    status: health,
    refresh: health,
    async revoke(context, options) {
      throwIfAborted(context.signal);
      throwIfAborted(options?.signal);
      return { status: 'remoteUnsupported', diagnostic: diagnostic('manual_revoke_required', `Revoke this key in the ${definition.name} dashboard.`) };
    },
    async materialize(request, context: ConnectedAccountPortableReadContext, options) {
      return await withOperationSignal(context, options?.signal, async signal => {
        throwIfAborted(signal);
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
        } else if (request.kind === 'environment') {
          if (request.keys.some(key => !definition.environment?.includes(key))) {
            throw new PluginError({ code: 'credential_unavailable' });
          }
          if (!request.keys.length) return { kind: 'environment', env: {} };
        } else {
          throw new PluginError({ code: 'credential_unavailable' });
        }
        try {
          const token = await context.credentials.get('token', { signal });
          throwIfAborted(signal);
          if (!validToken(token)) throw new PluginError({ code: 'credential_unavailable' });
          if (binding) return { kind: 'httpHeaders', headers: { [binding.headerName]: formatManualTokenAuthorization(binding, token) } };
          if (request.kind === 'files') return {
            kind: 'files',
            files: Object.fromEntries(request.fileIds.map(id => [id, definition.files![id]!(token)])),
          };
          if (request.kind === 'environment') return { kind: 'environment', env: Object.fromEntries(request.keys.map(key => [key, token])) };
          throw new PluginError({ code: 'credential_unavailable' });
        } catch (error) {
          throwIfAborted(signal);
          if (isPluginError(error)) throw error;
          throw new PluginError({ code: 'credential_unavailable' });
        }
      });
    },
  };
  return {
    runtime, portableRuntime: { ...connectionTest, authentication: runtime.authentication, materialize: runtime.materialize },
  };
}
