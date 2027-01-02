import { PassThrough, Readable, Stream } from 'node:stream';
import axios, { AxiosError, AxiosHeaders, CanceledError, type AxiosInstance, type AxiosRequestConfig, type AxiosRequestTransformer, type AxiosResponse } from 'axios';
import { assertCredentialRequestRedirectAllowed, CREDENTIAL_REQUEST_REDIRECT_POLICY, CredentialRequestRedirectError,
  resolveCredentialRequestRedirect } from '@happier-dev/cli-common/homeTarget';
import { createHttpStatusError, isAuthenticationStatus, readHttpStatus } from './httpStatusError';
import { encodeExternalActionHttpBodyV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_HTTP_BODY_HEADER_V1, EXTERNAL_ACTION_HTTP_PROOF_HEADERS_V1,
  EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1 } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';

import { encodeRequestOrigin, REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';
import { installAxiosProxySupport } from '@/utils/proxy/axiosProxy';
import { HOME_CARRIER_ADMISSION_HEADER, sendAdmittedHomeCarrierRequest } from '@/utils/proxy/homeCarrierAdmission';
import { readConfiguredHomeGatewayRefusal, resolveConfiguredAccountServiceTransportForUrl, resolveConfiguredHomeTransportForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';
import type { CertificateScope } from '@/utils/proxy/resolveManagedHomeHttpsTransport';
import { HomeClientCertificateUnavailableError, readProtectedHomeConnectionFailure } from '@/server/homeClientCertificateFiles';
import { assertSavedHttpHomeAnswering, recordSavedHomeHttpResponse, resolveSavedHomeRequestAddress } from './savedHttpHomeAnswer';
import { hasSessionStartHomeWaits, readWithCommandHomeWait } from './silentHomeWait';
import { cliRequestOrigin } from './requestOrigin';
import { serializeAxiosErrorForLog } from './serializeAxiosErrorForLog';
import { sessionSignInToken, updateHeldSessionSignIn } from './sessionSignInToken';
import { configuration } from '@/configuration';

const privateRequestHeaders = new Set([...EXTERNAL_ACTION_HTTP_PROOF_HEADERS_V1, REQUEST_ORIGIN_HEADER, HOME_CARRIER_ADMISSION_HEADER]);

function carriesExecutionAuthorization(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0;
}

function readLogicalJsonBody(data: unknown, headers: AxiosHeaders): unknown {
  if (typeof data !== 'string' || !/^application\/json\b/iu.test(String(headers.getContentType() ?? ''))) return data;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}

/** For the readiness probe that has already verified the selected Home on an unpublished carrier. */
export type VerifiedHomeProbeRequestConfig = AxiosRequestConfig & { verifiedSignInHome?: Readonly<{ serverId: string; url: string }> };

/** Sends an open Session's request with its sign-in's current token; every other request goes out as given. */
function sendWithCurrentSignIn(client: AxiosInstance, config: VerifiedHomeProbeRequestConfig | undefined, url: string | undefined,
  purpose: CertificateScope, body: unknown, send: (config: AxiosRequestConfig | undefined) => Promise<AxiosResponse<unknown>>): Promise<AxiosResponse<unknown>> {
  const held = Object.entries(config?.headers ?? {}).find(([name]) => name.toLowerCase() === 'authorization');
  const token = typeof held?.[1] === 'string' && held[1].startsWith('Bearer ') ? held[1].slice('Bearer '.length) : null;
  if (!held || token === null) return send(config);
  const sendAs = (current: string) => send(current === token ? config
    : { ...config, headers: { ...config?.headers, [held[0]]: `Bearer ${current}` } as AxiosRequestConfig['headers'] });
  const requestUrl = () => client.getUri({ ...config, ...(url === undefined ? {} : { url }) });
  if (purpose !== 'home') return send(config);
  const sendAndRecover = async (current: string) => {
    const outcome = await sendAs(current).then(response => ({ response }), (error: unknown) =>
      ({ error, response: axios.isAxiosError(error) ? error.response : undefined }));
    const response = outcome.response;
    if (response?.status === 401 && !config?.signal?.aborted && !(body instanceof Stream) && !(body instanceof ReadableStream)) {
      const { isStoredSignInBearerRefusal, readRefusedSignInHome, renewRefusedStoredSignIn, StoredSignInRenewalRefused } =
        await import('@/auth/refreshStoredCredentials');
      const verified = config?.verifiedSignInHome;
      const home = isStoredSignInBearerRefusal(response.status, response.data)
        ? readRefusedSignInHome(requestUrl(), verified) : undefined;
      if (home) {
        const renewal = renewRefusedStoredSignIn(configuration.activeServerId, current, home)
          .then(next => next?.token ?? current)
          .catch(error => {
            if (error instanceof StoredSignInRenewalRefused) return current;
            throw error;
          });
        const next = await untilAborted(renewal, current, config?.signal);
        if (next !== current) {
          updateHeldSessionSignIn(token, next);
          return await sendAs(next);
        }
      }
    }
    if ('error' in outcome) throw outcome.error;
    return outcome.response;
  };
  const current = sessionSignInToken(token, requestUrl);
  return typeof current === 'string' ? sendAndRecover(current) : untilAborted(current, token, config?.signal).then(sendAndRecover);
}

/** A cancelled request stops waiting; the renewal it shares goes on. Axios then refuses the aborted send itself. */
async function untilAborted(renewal: Promise<string>, token: string, signal: AxiosRequestConfig['signal']): Promise<string> {
  if (!signal) return await renewal;
  let stop: (() => void) | undefined;
  try {
    return await Promise.race([renewal, new Promise<string>(resolve => {
      stop = () => resolve(token);
      signal.addEventListener?.('abort', stop);
      if (signal.aborted) stop();
    })]);
  } finally {
    if (stop) signal.removeEventListener?.('abort', stop);
  }
}

async function scopeRequest(client: AxiosInstance, config: AxiosRequestConfig | undefined, purpose: CertificateScope) {
  installAxiosProxySupport({ axios, env: process.env });
  const signal = config?.signal instanceof AbortSignal ? config.signal : undefined;
  const url = client.getUri(config);
  const authorization = Object.entries(config?.headers ?? {}).find(([name]) => name.toLowerCase() === 'authorization');
  if (purpose === 'home' && authorization) {
    await assertSavedHttpHomeAnswering(url, { signal, timeoutMs: config?.timeout, token: String(authorization[1]).replace(/^Bearer /u, '') });
  }
  const homeTransport = purpose === 'accountService'
    ? await resolveConfiguredAccountServiceTransportForUrl(url, { endpoint: config?.baseURL ?? client.defaults.baseURL, signal })
    : await resolveConfiguredHomeTransportForUrl(url, signal);
  let carrierAdmission: Readonly<Record<string, string>> | undefined;
  const managedHome = homeTransport && 'managed' in homeTransport ? homeTransport : undefined;
  const attribution = config?.headers && Object.keys(config.headers).some(key => key.toLowerCase() === REQUEST_ORIGIN_HEADER)
    ? undefined : encodeRequestOrigin(cliRequestOrigin());
  let executionProof: 'header' | 'body' | false | undefined;
  let requestUrl: string | undefined;
  let method = config?.method ?? client.defaults.method ?? 'GET';
  let hasSecretBody = config?.data != null;
  const beforeRedirect = config?.beforeRedirect ?? client.defaults.beforeRedirect;
  const transforms = config?.transformRequest ?? client.defaults.transformRequest;
  const frameAuthorization: AxiosRequestTransformer = function (data, headers) {
    if (homeTransport) Object.assign(this, homeTransport.axios);
    if (carrierAdmission) headers.set(carrierAdmission);
    if (attribution && !headers.has(REQUEST_ORIGIN_HEADER)) headers.set(REQUEST_ORIGIN_HEADER, attribution);
    const logicalMethod = (this.method ?? 'get').toLowerCase();
    executionProof = carriesExecutionAuthorization(headers.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)) ? 'header' : false;
    if (!['get', 'post', 'put', 'patch', 'delete'].includes(logicalMethod)) return data;
    const proofHeaders: Record<string, unknown> = {};
    let hasProofHeader = false;
    for (const header of EXTERNAL_ACTION_HTTP_PROOF_HEADERS_V1) {
      const value = headers.get(header);
      if (value !== undefined) {
        proofHeaders[header] = value;
        hasProofHeader = true;
      }
    }
    if (!hasProofHeader) return data;
    // A caller may hand over JSON bytes its own serializer produced; the proof signed their value.
    const frame = encodeExternalActionHttpBodyV1(proofHeaders, readLogicalJsonBody(data, headers));
    if (frame === null) return data;
    if (executionProof) executionProof = 'body';
    for (const header of EXTERNAL_ACTION_HTTP_PROOF_HEADERS_V1) headers.delete(header);
    if (logicalMethod === 'get') {
      // Signing has already bound the logical GET. POST carries its proofs through ordinary HTTP parsers.
      this.method = 'post';
      method = 'POST';
    }
    headers.set(EXTERNAL_ACTION_HTTP_BODY_HEADER_V1, logicalMethod === 'get' ? EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1 : 'v1');
    headers.setContentType('application/json', true);
    hasSecretBody = true;
    // The frame is this transport's wire body; serialize it here rather than rely on caller transforms.
    return JSON.stringify(frame);
  };
  const scopedConfig: AxiosRequestConfig = {
    ...config,
    transformRequest: [frameAuthorization, ...(Array.isArray(transforms) ? transforms : transforms ? [transforms] : [])],
    maxRedirects: Math.min(config?.maxRedirects ?? client.defaults.maxRedirects ?? CREDENTIAL_REQUEST_REDIRECT_POLICY.maxRedirects,
      CREDENTIAL_REQUEST_REDIRECT_POLICY.maxRedirects),
    fetchOptions: { ...config?.fetchOptions, redirect: CREDENTIAL_REQUEST_REDIRECT_POLICY.redirect },
    beforeRedirect(options, response, request) {
      if (purpose === 'home') recordSavedHomeHttpResponse(requestUrl ?? url);
      beforeRedirect?.(options, response, request);
      // Axios owns this untyped native-options boundary; normalize its headers immediately.
      const rawHeaders: unknown = options.headers;
      const headers = typeof rawHeaders === 'object' && rawHeaders !== null
        ? Object.fromEntries(Object.entries(rawHeaders).map(([name, value]) => [name, String(value)])) : {};
      const next = resolveCredentialRequestRedirect({ requestUrl: requestUrl ?? client.getUri(config), status: response.statusCode,
        location: response.headers.location ?? null, method, headers, hasSecretBody,
        privateCredentialHeaderNames: privateRequestHeaders });
      if (!next) return;
      if (next.crossOrigin && homeTransport) throw new HomeClientCertificateUnavailableError('invalid_configuration');
      options.headers = next.headers;
      if (next.crossOrigin) options.auth = undefined;
      requestUrl = next.url;
      method = next.method;
      hasSecretBody &&= !next.dropBody;
      if (next.crossOrigin || (next.dropBody && executionProof === 'body')) executionProof = false;
    },
  };
  const homeAddress = purpose === 'home' && hasSessionStartHomeWaits() && /^https?:/iu.test(url)
    ? resolveSavedHomeRequestAddress(url) : undefined;
  const readOnly = /^(get|head)$/iu.test(method);
  const sendRequest = (send: (config: AxiosRequestConfig) => Promise<AxiosResponse<unknown>>) => {
    const sendObserved = async (config: AxiosRequestConfig) => {
      try {
        const response = await sendAdmittedHomeCarrierRequest(url, admission => {
          carrierAdmission = admission;
          return send(config);
        });
        if (purpose === 'home' && /^https?:/iu.test(url)) recordSavedHomeHttpResponse(requestUrl ?? url);
        return response;
      } catch (error) {
        if (purpose === 'home' && /^https?:/iu.test(url) && axios.isAxiosError(error) && error.response) {
          recordSavedHomeHttpResponse(requestUrl ?? url);
        }
        throw error;
      }
    };
    // Axios itself reports a request that was cancelled before it is sent.
    if (!homeAddress || !readOnly || signal?.aborted) return sendObserved(scopedConfig);
    const timeoutMs = scopedConfig.timeout ?? client.defaults.timeout;
    return readWithCommandHomeWait(homeAddress, { timeoutMs, signal }, timeout => sendObserved({ ...scopedConfig, timeout }));
  };
  return (send: (config: AxiosRequestConfig) => Promise<AxiosResponse<unknown>>) =>
    settle(sendRequest(send), () => {
      const signed = executionProof === undefined
        ? Object.entries(config?.headers ?? {}).some(([name, value]) =>
          name.toLowerCase() === EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER && carriesExecutionAuthorization(value))
        : executionProof !== false;
      return signed ? requestUrl ?? client.getUri(config) : undefined;
    }, homeTransport !== undefined, managedHome, purpose === 'home' ? url : undefined);
}

function assertCredentialResponseAllowed(status: number, payload: unknown, readSignedRequestUrl: () => string | undefined): void | Promise<void> {
  assertCredentialRequestRedirectAllowed(status);
  if (status === 431) throw createHttpStatusError(status, 'request_headers_too_large', 'request_headers_too_large');
  if (isAuthenticationStatus(status)) {
    const signedRequestUrl = readSignedRequestUrl();
    if (signedRequestUrl !== undefined) {
      return import('./homeAuthorizationHttpFailure').then(({ readSignedHomeAuthorizationHttpError }) => {
        const refusal = readSignedHomeAuthorizationHttpError(status, payload, signedRequestUrl);
        if (refusal) throw refusal;
      });
    }
  }
}

type ManagedHome = Extract<Awaited<ReturnType<typeof resolveConfiguredHomeTransportForUrl>>, { managed: true }>;

function settleManagedResponse(response: AxiosResponse<unknown>, managed: ManagedHome): AxiosResponse<unknown> {
  const failure = managed.readFailure(response.status, name => response.headers instanceof AxiosHeaders
    ? response.headers.get(name) : response.headers[name]);
  if (failure) {
    if (response.data instanceof Readable) response.data.destroy();
    throw failure;
  }
  let data = response.data;
  if (data instanceof Readable) {
    // Both the raw body and Axios stream errors can retain the private request.
    const source = data;
    const body = new PassThrough();
    source.on('error', error => body.destroy(axios.isCancel(error) ? new CanceledError()
      : new AxiosError('Managed Home response stream failed', axios.isAxiosError(error) ? error.code : undefined)));
    source.once('close', () => {
      if (!source.readableEnded && !body.destroyed) {
        body.destroy(new AxiosError('Managed Home response stream closed early', AxiosError.ERR_BAD_RESPONSE));
      }
    });
    body.once('close', () => source.destroy());
    source.pipe(body);
    data = body;
  }
  return {
    ...response, data, request: undefined,
    config: { ...response.config, httpAgent: undefined, httpsAgent: undefined, transformRequest: undefined },
  };
}

/** A structured answer keeps its own reason: several Home routes name only a reason code. A gateway's page is text or empty. */
function assertHomeGatewayResponse(status: number, data: unknown, homeUrl?: string): void {
  if (!homeUrl || (typeof data === 'object' && data !== null)) return;
  const refusal = readConfiguredHomeGatewayRefusal(homeUrl, status);
  if (refusal) throw refusal;
}

function hideAxiosRequestDetails(error: AxiosError): void {
  for (const owner of [error, error.response]) {
    if (!owner) continue;
    for (const key of ['config', 'request']) {
      if (Object.hasOwn(owner, key)) Object.defineProperty(owner, key, { enumerable: false });
    }
  }
  // Axios' toJSON reads config directly, regardless of its enumerability.
  Object.defineProperty(error, 'toJSON', {
    value: () => serializeAxiosErrorForLog(error), configurable: true, writable: true,
  });
}

async function settle(response: Promise<AxiosResponse<unknown>>, readSignedRequestUrl: () => string | undefined,
  protectedHome: boolean, managedHome: ManagedHome | undefined, homeUrl?: string): Promise<AxiosResponse<unknown>> {
  let result: AxiosResponse<unknown>;
  try {
    result = await response;
  } catch (error) {
    // follow-redirects/Axios wrap hook failures; expose only the closed policy error.
    for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
      if (cause instanceof CredentialRequestRedirectError || cause instanceof HomeClientCertificateUnavailableError) throw cause;
      if (!managedHome && axios.isAxiosError(cause)) hideAxiosRequestDetails(cause);
      if (cause === cause.cause) break;
    }
    const refusal = protectedHome ? readProtectedHomeConnectionFailure(error) : undefined;
    if (refusal) throw refusal;
    // Both Axios validateStatus branches must produce the same secret-free error.
    const status = readHttpStatus(error);
    if (status !== null) {
      const response = typeof error === 'object' && error !== null && 'response' in error ? error.response : undefined;
      const data = typeof response === 'object' && response !== null && 'data' in response ? response.data : undefined;
      const signedRefusal = assertCredentialResponseAllowed(status, data, readSignedRequestUrl);
      if (signedRefusal) await signedRefusal;
      if (!managedHome) assertHomeGatewayResponse(status, data, homeUrl);
    }
    if (managedHome && axios.isAxiosError(error)) {
      if (axios.isCancel(error)) throw new CanceledError();
      const safeResponse = error.response && settleManagedResponse(error.response, managedHome);
      if (safeResponse) assertHomeGatewayResponse(safeResponse.status, safeResponse.data, homeUrl);
      throw new AxiosError(status === null ? 'Managed Home request failed' : `Home request failed (HTTP ${status})`,
        error.code, undefined, undefined, safeResponse);
    }
    throw error;
  }
  const signedRefusal = assertCredentialResponseAllowed(result.status, result.data, readSignedRequestUrl);
  if (signedRefusal) await signedRefusal;
  const settled = managedHome ? settleManagedResponse(result, managedHome) : result;
  assertHomeGatewayResponse(settled.status, settled.data, homeUrl);
  return settled;
}

const bodyMethodNames = ['post', 'put', 'patch', 'postForm', 'putForm', 'patchForm'] as const;
const readMethodNames = ['get', 'delete', 'head', 'options'] as const;
type AxiosMethodName = typeof bodyMethodNames[number] | typeof readMethodNames[number];
const bodyMethods = new Set<string>(bodyMethodNames);
const readMethods = new Set<string>(readMethodNames);

function isAxiosMethodName(key: PropertyKey): key is AxiosMethodName {
  return typeof key === 'string' && (bodyMethods.has(key) || readMethods.has(key));
}

/** Preserve the Axios API and its existing proxy/authority interceptors at one boundary. */
function credentialClient<T extends AxiosInstance>(client: T, purpose: CertificateScope = 'home'): T {
  const methods = new Map<PropertyKey, unknown>();
  const request = (args: unknown[]) => {
    const [first, second] = args;
    const config = typeof first === 'string'
      ? { ...(second as AxiosRequestConfig | undefined), url: first }
      : first as AxiosRequestConfig;
    return sendWithCurrentSignIn(client, config, undefined, purpose, config?.data, async current => {
      const send = await scopeRequest(client, current, purpose);
      return send(config => client.request(config));
    });
  };
  return new Proxy(client, {
    apply(_target, _receiver, args: unknown[]) { return request(args); },
    get(target, key, receiver): unknown {
      if (methods.has(key)) return methods.get(key);
      let method: unknown;
      if (key === 'request') method = (...args: unknown[]) => request(args);
      else if (key === 'create') method = (config?: AxiosRequestConfig) => credentialClient(
        Reflect.apply(Reflect.get(target, key), target, [config]) as AxiosInstance, purpose,
      );
      else if (isAxiosMethodName(key)) {
        method = (...args: unknown[]) => {
          const hasBody = bodyMethods.has(key);
          const configIndex = hasBody ? 2 : 1;
          const config = args[configIndex] as AxiosRequestConfig | undefined;
          const body = hasBody ? args[1] : config?.data;
          return sendWithCurrentSignIn(client, config, String(args[0]), purpose, body, async current => {
            const send = await scopeRequest(client, {
              ...current,
              url: String(args[0]), method: key.replace('Form', ''),
              ...(hasBody ? { data: body } : {}),
            }, purpose);
            return send(scopedConfig => {
              args[configIndex] = scopedConfig;
              // Axios owns these public method signatures; the decorator changes only config.
              return Reflect.apply(Reflect.get(target, key), target, args) as Promise<AxiosResponse<unknown>>;
            });
          });
        };
      } else return Reflect.get(target, key, receiver);
      methods.set(key, method);
      return method;
    },
  });
}

export const accountServiceCredentialAxios = credentialClient(axios, 'accountService');
export default credentialClient(axios);
