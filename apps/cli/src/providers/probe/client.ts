import { lookup } from 'node:dns/promises';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

import { assessProviderEndpoint } from '@happier-dev/protocol/providers/safety/url';
import { createProviderProbeRequestFingerprintV1 } from '@happier-dev/protocol/providers/securityFingerprintsV1';
import { ProviderOriginRelativePathSchema } from '@happier-dev/protocol/providers/originRelativePathSchema';
import { ProviderUsageParseResultV1Schema } from '@happier-dev/protocol/providers/contributions';
import type { ProviderUsageParseResultV1 } from '@happier-dev/protocol/providers/contributions';
import { validateProviderProbeResponseMetadata } from '@happier-dev/protocol/providers/safety/response';
import { containsProviderRegisteredSensitiveValue } from '@happier-dev/protocol/providers/sensitive-value-redaction';
import { ProviderModelIdSchema } from '@happier-dev/protocol/providers/ids';
import { normalizeProviderCredentialHeaderName, normalizeProviderPublicHeaders, normalizeProviderQueryParameterName } from '@happier-dev/protocol/providers/credential-headers';
import type { ProviderCatalogParserV1, AssessedProviderEndpoint, ProviderErrorCodeV1, ProviderProbeRequestFingerprintV1 } from '@happier-dev/protocol';

import { resolveUrlConnectionIdentity } from '@/network/urlConnectionIdentity';

import {
  awaitWithinProviderOperation,
  awaitAbortableWithinProviderOperation,
  ProviderOperationAbandonedError,
} from '../operationLifetime';

import {
  ProviderCatalogFormatUnavailableError,
  parseProviderCatalogResponse,
  type ParsedProviderCatalogResponse,
  type ProviderCatalogFormatParser,
} from './parsers';
import { openPinnedHttpStream } from '../../network/pinnedHttp';

export type ProviderProbeTransportRequest = Readonly<{
  url: string;
  hostname: string;
  servername: string;
  validatedAddresses: readonly string[];
  tlsCertificateSha256?: string;
  headers: Readonly<Record<string, string>>;
  method: 'GET' | 'POST';
  body?: Uint8Array;
  signal: AbortSignal;
  wallTimeMs?: number;
}>;

export type ProviderProbeTransportResponse = Readonly<{
  status: number;
  headers: Readonly<Record<string, string | undefined>>;
  body: Uint8Array;
}>;

export type ProviderProbeTransport = (
  request: ProviderProbeTransportRequest,
) => Promise<ProviderProbeTransportResponse>;

export type ProviderProbeCredentialMaterial =
  | Readonly<{ kind: 'httpHeader'; name: string; value: string }>
  | Readonly<{ kind: 'queryParam'; name: string; value: string }>;
export type ProviderProbeCredential = ProviderProbeCredentialMaterial & Readonly<{
  additionalCredentials?: readonly ProviderProbeCredentialMaterial[];
}>;

export type ProviderProbeHttpCredentialLease = Readonly<{
  credential: ProviderProbeCredential;
  /** Opaque host-private predicate; credential source values never escape. */
  containsSensitiveValue(value: string): boolean;
  close(): void;
}>;

type ProbeCredentialScope = {
  resolve: (() => Promise<ProviderProbeHttpCredentialLease>) | undefined;
  lease: ProviderProbeHttpCredentialLease | undefined;
};

function closeProbeCredential(scope: ProbeCredentialScope): void {
  const { lease } = scope;
  scope.lease = undefined;
  lease?.close();
}

async function withProbeCredential<T>(
  resolve: ProbeCredentialScope['resolve'],
  run: (scope: ProbeCredentialScope) => Promise<T>,
): Promise<T> {
  const scope: ProbeCredentialScope = { resolve, lease: undefined };
  try {
    return await run(scope);
  } finally {
    closeProbeCredential(scope);
  }
}

/**
 * Host-private transport for a managed Provider endpoint the daemon supervises.
 * It is the exact `ManagedServiceHandle.request` for that service, so the probe
 * never opens a second connection with its own auth and timeout rules.
 */
export type ProviderProbeManagedServiceRequest = (
  request: Readonly<{
    pathAndQuery: string;
    method: 'GET' | 'POST';
    headers: Readonly<Record<string, string>>;
    body?: Uint8Array;
    timeoutMs?: number;
    signal: AbortSignal;
  }>,
) => Promise<Readonly<{
  status: number;
  headers: Readonly<Record<string, string>>;
  body: ManagedServiceResponse['body'];
}>>;

export type ProviderCatalogGetRequest = Readonly<{
  endpointUrl: string;
  /**
   * Absolute end of the caller's already-started Provider operation budget.
   * Absent starts the budget here, which is correct only when this request is
   * the whole operation.
   */
  wallDeadlineAtMs?: number;
  path: string;
  parser: ProviderCatalogParserV1;
  /**
   * Implementations of the catalog wire formats the declaring Provider plugin
   * contributes, keyed by format id. A format the host bundles is never taken
   * from here, and an unresolvable format fails typed instead of falling back.
   */
  contributedCatalogParsers?: Readonly<Record<string, ProviderCatalogFormatParser>>;
  /** Host-private leaf pin for a saved native sign-in. This request cannot follow redirects. */
  tlsCertificateSha256?: string;
  publicHeaders: Readonly<Record<string, string>>;
  /** Host-private managed-service transport. Credential material remains with
   * the endpoint owner and is never projected into this request. */
  managedRequest?: ProviderProbeManagedServiceRequest;
  resolveCredential?: () => Promise<ProviderProbeHttpCredentialLease>;
  credentialPolicy?: 'none' | 'optional' | 'required';
  customEndpoint?: boolean;
  authorizeDestination(destination: AssessedProviderEndpoint): Promise<void>;
  signal?: AbortSignal;
}>;

type SupplementalCatalogRead = Pick<ProviderCatalogGetRequest, 'path' | 'parser' | 'authorizeDestination'>;

export type ProviderCatalogGetResult = Readonly<{
  requestFingerprint: ProviderProbeRequestFingerprintV1;
  finalUrl: string;
  compatibilityDiagnostic: boolean;
  catalog: ParsedProviderCatalogResponse;
}>;

type ProviderJsonGetRequest = Omit<ProviderCatalogGetRequest, 'parser' | 'contributedCatalogParsers'>;
export type ProviderUsageGetRequest = ProviderJsonGetRequest & Readonly<{
  parse(body: unknown): unknown;
  followRedirects?: false;
}>;

export type ProviderModelLoadPostRequest = Readonly<{
  endpointUrl: string;
  /** Absolute end of the explicit model-load operation's wall budget. */
  wallDeadlineAtMs?: number;
  path: string;
  publicHeaders: Readonly<Record<string, string>>;
  modelId: string;
  resolveCredential?: () => Promise<ProviderProbeHttpCredentialLease>;
  authorizeDestination(destination: AssessedProviderEndpoint): Promise<void>;
  signal?: AbortSignal;
}>;

export type ProviderModelLoadPostResult = Readonly<{ statusCode: number }>;

export class ProviderProbeClientError extends Error {
  readonly code: Extract<ProviderErrorCodeV1,
    | 'provider_endpoint_unreachable'
    | 'provider_endpoint_unavailable'
    | 'provider_endpoint_rate_limited'
    | 'provider_endpoint_auth_required'
    | 'provider_endpoint_unauthorized'
    | 'provider_credential_transport_unavailable'
    | 'provider_probe_response_invalid'
    | 'provider_contribution_unavailable'>;
  readonly retryAfterMs?: number;
  /** Exact response status for caller-owned recovery policy. No response or credential material is retained. */
  readonly httpStatus?: number;
  readonly failureCause?: ActionFailureCauseV1;

  constructor(
    code: ProviderProbeClientError['code'],
    options: Readonly<{ retryAfterMs?: number; httpStatus?: number; failureCause?: ActionFailureCauseV1 }> = {},
  ) {
    super(code);
    this.name = 'ProviderProbeClientError';
    this.code = code;
    this.retryAfterMs = options.retryAfterMs;
    this.httpStatus = options.httpStatus;
    this.failureCause = options.failureCause;
  }
}

/** Caller cancellation is control flow, not settled endpoint health. */
export class ProviderProbeCancelledError extends Error {
  constructor() {
    super('Provider probe cancelled');
    this.name = 'ProviderProbeCancelledError';
  }
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ProviderProbeCancelledError();
}

function headerValue(headers: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function retryAfterMs(value: string | undefined, now: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value.trim());
  const delay = Number.isFinite(seconds)
    ? Math.max(0, Math.floor(seconds * 1_000))
    : Math.max(0, Date.parse(value) - now);
  if (!Number.isFinite(delay)) return undefined;
  return delay;
}

function decodeResponseBody(body: Uint8Array, encoding: string): Buffer {
  const source = Buffer.from(body);
  let decoded: Buffer;
  try {
    switch (encoding) {
      case 'identity': decoded = source; break;
      case 'gzip': decoded = gunzipSync(source); break;
      case 'deflate': decoded = inflateSync(source); break;
      case 'br': decoded = brotliDecompressSync(source); break;
      default: throw new Error('unsupported');
    }
  } catch {
    throw new ProviderProbeClientError('provider_probe_response_invalid');
  }
  return decoded;
}

function providerProbeModelFreeFormStrings(
  model: ParsedProviderCatalogResponse['models'][number],
): readonly string[] {
  const values: string[] = [model.id];
  if (model.name) values.push(model.name);
  for (const option of model.modelOptions ?? []) {
    values.push(option.id, option.name, option.type, option.currentValue);
    if (option.description) values.push(option.description);
    for (const choice of option.options ?? []) {
      values.push(choice.value, choice.name);
      if (choice.description) values.push(choice.description);
    }
    if (option.overridesWhenOn) {
      values.push(...option.overridesWhenOn.optionIds);
      if (option.overridesWhenOn.forcedValue) values.push(option.overridesWhenOn.forcedValue);
    }
  }
  return values;
}

function catalogContainsSensitiveRequestValue(
  catalog: ParsedProviderCatalogResponse,
  credentialLease: ProviderProbeHttpCredentialLease | undefined,
  publicHeaderValues: readonly string[],
): boolean {
  const sensitivePublicHeaderValues = [...new Set(publicHeaderValues.filter(Boolean))];
  return catalog.models.some((model) => providerProbeModelFreeFormStrings(model).some((value) =>
    (credentialLease?.containsSensitiveValue(value) ?? false)
    || containsProviderRegisteredSensitiveValue(value, sensitivePublicHeaderValues)));
}

async function defaultResolveAddresses(hostname: string): Promise<readonly string[]> {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  return answers.map((answer) => answer.address);
}

async function defaultTransport(input: ProviderProbeTransportRequest): Promise<ProviderProbeTransportResponse> {
  const response = await openPinnedHttpStream({
    url: input.url,
    validatedAddresses: input.validatedAddresses,
    ...(input.tlsCertificateSha256 === undefined ? {} : { tlsCertificateSha256: input.tlsCertificateSha256 }),
    headers: input.headers,
    method: input.method,
    ...(input.body ? { body: input.body } : {}),
    signal: input.signal,
    ...(input.wallTimeMs === undefined ? {} : { wallTimeMs: input.wallTimeMs }),
  });
  const chunks: Uint8Array[] = [];
  for (;;) {
    const chunk = await response.read();
    if (chunk === null) break;
    chunks.push(chunk);
  }
  return {
    status: response.status,
    headers: response.headers,
    body: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))),
  };
}

/**
 * One rejection shared by every await in a bounded request, so a transport that
 * ignores its `signal` still cannot outlive the deadline.
 */
function rejectOnAbort(signal: AbortSignal): Readonly<{
  promise: Promise<never>;
  dispose(): void;
}> {
  let onAbort: (() => void) | null = null;
  const promise = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('provider_probe_deadline'));
      return;
    }
    onAbort = () => reject(new Error('provider_probe_deadline'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  // The race loser is always unobserved; keep it from surfacing as an
  // unhandled rejection.
  promise.catch(() => undefined);
  return {
    promise,
    dispose: () => {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      onAbort = null;
    },
  };
}

/**
 * Reads the complete managed response within the containing operation's signal.
 * Cancellation also closes a body returned after the caller has already left.
 */
async function readManagedServiceResponseWithProviderProbeDeadlines(input: Readonly<{
  managedRequest: ProviderProbeManagedServiceRequest;
  requestUrl: string;
  method: 'GET' | 'POST';
  headers: Readonly<Record<string, string>>;
  body?: Uint8Array;
  signal: AbortSignal;
  wallTimeMs?: number;
}>): Promise<ProviderProbeTransportResponse> {
  const aborted = rejectOnAbort(input.signal);
  try {
    const target = new URL(input.requestUrl);
    const establishment = input.managedRequest({
      pathAndQuery: `${target.pathname}${target.search}`,
      method: input.method,
      headers: { ...input.headers },
      ...(input.body === undefined ? {} : { body: input.body }),
      ...(input.wallTimeMs === undefined ? {} : { timeoutMs: input.wallTimeMs }),
      signal: input.signal,
    });
    // A transport that resolves after the deadline still owns a live body; drop
    // it rather than leaving the endpoint owner holding an open response.
    establishment.then(
      (late) => {
        if (input.signal.aborted) void late.body?.cancel().catch(() => undefined);
      },
      () => undefined,
    );
    const fetched = await Promise.race([establishment, aborted.promise]);
    const chunks: Uint8Array[] = [];
    const reader = fetched.body?.getReader();
    if (reader) {
      try {
        for (;;) {
          let next: Awaited<ReturnType<
            typeof reader.read
          >>;
          try {
            next = await Promise.race([reader.read(), aborted.promise]);
          } catch (error) {
            await reader.cancel().catch(() => undefined);
            throw error;
          }
          if (next.done) break;
          chunks.push(next.value);
        }
      } finally {
        reader.releaseLock();
      }
    }
    return {
      status: fetched.status,
      headers: Object.freeze({ ...fetched.headers }),
      body: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))),
    };
  } finally {
    aborted.dispose();
  }
}

export function createProviderProbeHttpClient(dependencies: Readonly<{
  resolveAddresses?: (hostname: string) => Promise<readonly string[]>;
  transport?: ProviderProbeTransport;
  now?: () => number;
}> = {}) {
  const resolveAddresses = dependencies.resolveAddresses ?? defaultResolveAddresses;
  const transport = dependencies.transport ?? defaultTransport;
  const now = dependencies.now ?? Date.now;

  async function dispatchSafeRequest(input: Readonly<{
    currentUrl: string;
    tlsCertificateSha256?: string;
    publicHeaders: Readonly<Record<string, string>>;
    credentialScope: ProbeCredentialScope;
    method: 'GET' | 'POST';
    body?: Uint8Array;
    wallDeadlineAtMs?: number;
    signal?: AbortSignal;
    authorizeDestination(destination: AssessedProviderEndpoint): Promise<void>;
    managedRequest?: ProviderProbeManagedServiceRequest;
  }>): Promise<ProviderProbeTransportResponse> {
    if (input.managedRequest && input.tlsCertificateSha256 !== undefined) {
      throw new ProviderProbeClientError('provider_credential_transport_unavailable');
    }
    let assessed: AssessedProviderEndpoint;
    // Destination re-resolution is inside this hop's remaining budget: an
    // unresponsive resolver must not extend or outlive the advertised wall
    // time, and `node:dns` cannot be aborted directly. Establishment and body
    // then spend what resolution left rather than restarting the clock.
    const hopDeadlineAtMs = input.wallDeadlineAtMs ?? Infinity;
    try {
      const parsed = new URL(input.currentUrl);
      const addresses = await awaitWithinProviderOperation(
        resolveAddresses(resolveUrlConnectionIdentity(parsed.hostname).hostname),
        {
          ...(input.signal ? { signal: input.signal } : {}),
          wallDeadlineAtMs: hopDeadlineAtMs,
        },
        now,
      );
      throwIfCancelled(input.signal);
      assessed = assessProviderEndpoint(input.currentUrl, {
        resolvedAddresses: addresses,
        privateNetworkConfirmed: true,
      });
    } catch (error) {
      if (error instanceof ProviderProbeCancelledError) throw error;
      if (error instanceof ProviderOperationAbandonedError && error.reason === 'cancelled') {
        throw new ProviderProbeCancelledError();
      }
      throw new ProviderProbeClientError('provider_endpoint_unreachable', {
        failureCause: projectActionFailureCauseV1(error, 'providers.probe.resolve_host'),
      });
    }
    const operationLifetime = {
      ...(input.signal ? { signal: input.signal } : {}),
      wallDeadlineAtMs: hopDeadlineAtMs,
    };
    try {
      await awaitWithinProviderOperation(
        input.authorizeDestination(assessed),
        operationLifetime,
        now,
      );
    } catch (error) {
      if (error instanceof ProviderOperationAbandonedError && error.reason === 'cancelled') {
        throw new ProviderProbeCancelledError();
      }
      if (error instanceof ProviderOperationAbandonedError) {
        throw new ProviderProbeClientError('provider_endpoint_unreachable');
      }
      throw error;
    }
    throwIfCancelled(input.signal);
    const scope = input.credentialScope;
    if (scope.resolve && !scope.lease) {
      const pendingCredentialLease = scope.resolve();
      try {
        scope.lease = await awaitWithinProviderOperation(
          pendingCredentialLease,
          operationLifetime,
          now,
        );
      } catch (error) {
        // Acquisition can be backed by an unabortable external credential
        // owner. If it settles after this operation retires, close the late
        // lease immediately instead of leaking secret/redaction custody.
        void pendingCredentialLease.then((lateLease) => lateLease.close(), () => {});
        if (error instanceof ProviderOperationAbandonedError && error.reason === 'cancelled') {
          throw new ProviderProbeCancelledError();
        }
        if (error instanceof ProviderOperationAbandonedError) {
          throw new ProviderProbeClientError('provider_endpoint_unreachable');
        }
        throw error;
      }
    }
    throwIfCancelled(input.signal);
    const credential = scope.lease?.credential;
    const remainingWallTimeMs = hopDeadlineAtMs - now();
    if (remainingWallTimeMs <= 0) throw new ProviderProbeClientError('provider_endpoint_unreachable');
    const headers: Record<string, string> = { ...input.publicHeaders };
    let requestUrl = assessed.normalizedUrl;
    const headerNames = new Set(Object.keys(headers).map(name => name.toLowerCase()));
    for (const material of credential ? [credential, ...(credential.additionalCredentials ?? [])] : []) {
      if (material.kind === 'httpHeader') {
        const name = normalizeProviderCredentialHeaderName(material.name);
        if (headerNames.has(name)) throw new ProviderProbeClientError('provider_credential_transport_unavailable');
        headerNames.add(name);
        headers[name] = material.value;
      } else {
        const url = new URL(requestUrl);
        url.searchParams.set(normalizeProviderQueryParameterName(material.name), material.value);
        requestUrl = url.toString();
      }
    }
    try {
      const requestBody = input.body === undefined
        ? undefined
        : new Uint8Array(input.body);
      return await awaitAbortableWithinProviderOperation(signal => input.managedRequest
        ? readManagedServiceResponseWithProviderProbeDeadlines({
            managedRequest: input.managedRequest,
            requestUrl,
            method: input.method,
            headers,
            ...(requestBody === undefined ? {} : { body: requestBody }),
            signal,
            ...(Number.isFinite(remainingWallTimeMs) ? { wallTimeMs: remainingWallTimeMs } : {}),
          })
        : transport({
            url: requestUrl,
            hostname: assessed.hostname,
            servername: assessed.hostname,
            validatedAddresses: assessed.resolvedAddresses,
            ...(input.tlsCertificateSha256 === undefined ? {} : { tlsCertificateSha256: input.tlsCertificateSha256 }),
            headers,
            method: input.method,
            ...(input.body ? { body: input.body } : {}),
            signal,
            ...(Number.isFinite(remainingWallTimeMs) ? { wallTimeMs: remainingWallTimeMs } : {}),
          }), operationLifetime, now);
    } catch (error) {
      if (input.signal?.aborted || error instanceof ProviderProbeCancelledError) {
        throw new ProviderProbeCancelledError();
      }
      throw new ProviderProbeClientError('provider_endpoint_unreachable', {
        failureCause: projectActionFailureCauseV1(error, 'providers.probe.transport'),
      });
    }
  }

  async function getProjectedJson<T>(
    input: ProviderJsonGetRequest & Readonly<{ followRedirects?: false }>,
    credentialScope: ProbeCredentialScope,
    project: (body: unknown) => T,
    containsSensitiveValue: (value: T, lease: ProviderProbeHttpCredentialLease | undefined,
      publicHeaderValues: readonly string[]) => boolean,
  ): Promise<Readonly<{ value: T; finalUrl: string; compatibilityDiagnostic: boolean }>> {
    throwIfCancelled(input.signal);
    const publicHeaders = normalizeProviderPublicHeaders(input.publicHeaders);
    const initialUrl = new URL(ProviderOriginRelativePathSchema.parse(input.path), input.endpointUrl).toString();
    let currentUrl = initialUrl;
    let redirectPublicHeaders: Readonly<Record<string, string>> = publicHeaders;
    // Any caller deadline covers the entire read, including redirect hops.
    const wallDeadlineAtMs = input.wallDeadlineAtMs ?? Infinity;
    while (true) {
      const remainingWallTimeMs = wallDeadlineAtMs - now();
      if (remainingWallTimeMs <= 0) {
        throw new ProviderProbeClientError('provider_endpoint_unreachable');
      }
      const headers: Record<string, string> = { ...redirectPublicHeaders, accept: 'application/json' };
      const response = await dispatchSafeRequest({
        currentUrl,
        ...(input.tlsCertificateSha256 === undefined ? {} : { tlsCertificateSha256: input.tlsCertificateSha256 }),
        publicHeaders: headers,
        credentialScope,
        method: 'GET',
        wallDeadlineAtMs,
        ...(input.signal ? { signal: input.signal } : {}),
        authorizeDestination: input.authorizeDestination,
        ...(input.managedRequest
          ? { managedRequest: input.managedRequest }
          : {}),
      });
      const credentialLease = credentialScope.lease;
      const credential = credentialLease?.credential;
      throwIfCancelled(input.signal);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (input.followRedirects === false || input.tlsCertificateSha256 !== undefined) {
          throw new ProviderProbeClientError('provider_probe_response_invalid');
        }
        const location = headerValue(response.headers, 'location');
        if (!location) {
          throw new ProviderProbeClientError('provider_probe_response_invalid');
        }
        let redirected: URL;
        try {
          redirected = new URL(location, currentUrl);
        } catch {
          throw new ProviderProbeClientError('provider_probe_response_invalid');
        }
        const redirectTarget = redirected.toString();
        if (
          (credentialLease?.containsSensitiveValue(redirectTarget) ?? false)
          || containsProviderRegisteredSensitiveValue(
            redirectTarget,
            Object.values(publicHeaders),
          )
        ) {
          throw new ProviderProbeClientError('provider_probe_response_invalid');
        }
        if (redirected.origin !== new URL(currentUrl).origin) {
          credentialScope.resolve = undefined;
          closeProbeCredential(credentialScope);
          redirectPublicHeaders = {};
        }
        currentUrl = redirectTarget;
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        // A custom models route can return either status for the wrong path.
        if (input.customEndpoint || input.credentialPolicy === 'none') {
          throw new ProviderProbeClientError('provider_probe_response_invalid');
        }
        throw new ProviderProbeClientError(
          credential ? 'provider_endpoint_unauthorized' : 'provider_endpoint_auth_required',
          { httpStatus: response.status },
        );
      }
      if (response.status === 429) {
        throw new ProviderProbeClientError('provider_endpoint_rate_limited', {
          retryAfterMs: retryAfterMs(headerValue(response.headers, 'retry-after'), now()),
        });
      }
      if (response.status >= 500 && response.status <= 599) {
        throw new ProviderProbeClientError('provider_endpoint_unavailable');
      }
      if (response.status < 200 || response.status >= 300) {
        throw new ProviderProbeClientError('provider_probe_response_invalid');
      }
      let metadata;
      try {
        metadata = validateProviderProbeResponseMetadata({
          contentType: headerValue(response.headers, 'content-type'),
          contentEncoding: headerValue(response.headers, 'content-encoding'),
        });
      } catch {
        throw new ProviderProbeClientError('provider_probe_response_invalid');
      }
      const decoded = decodeResponseBody(
        response.body,
        metadata.encoding,
      );
      let json: unknown;
      try {
        json = JSON.parse(decoded.toString('utf8')) as unknown;
      } catch {
        throw new ProviderProbeClientError('provider_probe_response_invalid');
      }
      let value: T;
      try {
        value = project(json);
      } catch (error) {
        // A declared format with no reachable implementation is a plugin
        // availability fact, not a malformed response from the endpoint.
        if (error instanceof ProviderCatalogFormatUnavailableError) {
          throw new ProviderProbeClientError('provider_contribution_unavailable');
        }
        if (error instanceof ProviderProbeClientError && error.code === 'provider_contribution_unavailable') throw error;
        throw new ProviderProbeClientError('provider_probe_response_invalid', {
          failureCause: projectActionFailureCauseV1(error, 'providers.probe.parse'),
        });
      }
      if (containsSensitiveValue(
        value,
        credentialLease,
        Object.values(publicHeaders),
      )) {
        throw new ProviderProbeClientError('provider_probe_response_invalid');
      }
      return {
        finalUrl: currentUrl,
        compatibilityDiagnostic: metadata.compatibilityDiagnostic,
        value,
      };
    }
  }

  async function getCatalogPages(
    input: ProviderCatalogGetRequest & Readonly<{ followRedirects?: false }>,
    credentialScope: ProbeCredentialScope,
  ): Promise<ProviderCatalogGetResult> {
    const requestFingerprint = createProviderProbeRequestFingerprintV1({
      method: 'GET', endpointUrl: input.endpointUrl, path: input.path, parser: input.parser,
      publicHeaders: normalizeProviderPublicHeaders(input.publicHeaders),
    });
    const result = await getProjectedJson(input, credentialScope,
      body => parseProviderCatalogResponse(input.parser, body, input.contributedCatalogParsers),
      catalogContainsSensitiveRequestValue);
    const { pagination } = result.value;
    if (pagination) {
      const url = new URL(input.path, input.endpointUrl);
      const { requestParameter, totalItems } = pagination;
      const firstPosition = 'page' in pagination ? pagination.page : 0;
      const defaultPosition = 'page' in pagination ? '1' : '0';
      if (result.finalUrl !== url.href || (url.searchParams.get(requestParameter) ?? defaultPosition) !== String(firstPosition)) {
        throw new ProviderProbeClientError('provider_probe_response_invalid');
      }
      const models = new Map(result.value.models.map(model => [model.id, model]));
      const loadStates = [...result.value.loadStates];
      let compatibilityDiagnostic = result.compatibilityDiagnostic;
      let pageInfo = pagination;
      let position = firstPosition;
      let itemsRead = pagination.itemsOnPage;
      while (itemsRead < totalItems) {
        if (pageInfo.itemsOnPage === 0) throw new ProviderProbeClientError('provider_probe_response_invalid');
        position += 'page' in pageInfo ? 1 : pageInfo.itemsOnPage;
        url.searchParams.set(requestParameter, String(position));
        const { value, compatibilityDiagnostic: pageDiagnostic } = await getProjectedJson({
          ...input, path: `${url.pathname}${url.search}`, followRedirects: false,
        }, credentialScope, body => parseProviderCatalogResponse(input.parser, body, input.contributedCatalogParsers),
        catalogContainsSensitiveRequestValue);
        if (value.pagination?.requestParameter !== requestParameter || value.pagination.totalItems !== totalItems
          || ('page' in pageInfo
            ? !('page' in value.pagination) || value.pagination.page !== position
            : 'page' in value.pagination)) {
          throw new ProviderProbeClientError('provider_probe_response_invalid');
        }
        pageInfo = value.pagination;
        itemsRead += pageInfo.itemsOnPage;
        compatibilityDiagnostic ||= pageDiagnostic;
        for (const model of value.models) {
          if (models.has(model.id)) throw new ProviderProbeClientError('provider_probe_response_invalid');
          models.set(model.id, model);
        }
        loadStates.push(...value.loadStates);
      }
      if (itemsRead !== totalItems) throw new ProviderProbeClientError('provider_probe_response_invalid');
      return { requestFingerprint, finalUrl: result.finalUrl, compatibilityDiagnostic,
        catalog: { models: [...models.values()], loadStates } };
    }
    return { requestFingerprint, finalUrl: result.finalUrl,
      compatibilityDiagnostic: result.compatibilityDiagnostic, catalog: result.value };
  }

  return {
    getCatalog(input: ProviderCatalogGetRequest, supplements: readonly SupplementalCatalogRead[] = []): Promise<ProviderCatalogGetResult> {
      return withProbeCredential(input.resolveCredential, async (credentialScope) => {
        const primary = await getCatalogPages(input, credentialScope);
        if (supplements.length === 0 || new URL(primary.finalUrl).origin !== new URL(input.endpointUrl).origin) return primary;
        const models = new Map(primary.catalog.models.map(model => [model.id, model]));
        const loadStates = [...primary.catalog.loadStates];
        let compatibilityDiagnostic = primary.compatibilityDiagnostic;
        for (const supplement of supplements) {
          try {
            const result = await getCatalogPages({ ...input, ...supplement, followRedirects: false }, credentialScope);
            compatibilityDiagnostic ||= result.compatibilityDiagnostic;
            loadStates.push(...result.catalog.loadStates.filter(state => !models.has(state.modelId)));
            for (const model of result.catalog.models) {
              if (!models.has(model.id)) models.set(model.id, model);
            }
          } catch (error) {
            if (!(error instanceof ProviderProbeClientError) || (error.httpStatus !== 401 && error.httpStatus !== 403)) throw error;
          }
        }
        return { ...primary, compatibilityDiagnostic, catalog: { models: [...models.values()], loadStates } };
      });
    },
    getUsage(input: ProviderUsageGetRequest): Promise<ProviderUsageParseResultV1> {
      return withProbeCredential(input.resolveCredential, async (credentialScope) => {
        const result = await getProjectedJson(input, credentialScope,
          body => ProviderUsageParseResultV1Schema.parse(input.parse(body)),
          (value, lease, headerValues) => {
            const serialized = JSON.stringify(value);
            return (lease?.containsSensitiveValue(serialized) ?? false)
              || containsProviderRegisteredSensitiveValue(serialized, headerValues.filter(Boolean));
          });
        return result.value;
      });
    },
    postModelLoad(input: ProviderModelLoadPostRequest): Promise<ProviderModelLoadPostResult> {
      return withProbeCredential(input.resolveCredential, async (credentialScope) => {
        throwIfCancelled(input.signal);
        const publicHeaders = normalizeProviderPublicHeaders(input.publicHeaders);
        const path = ProviderOriginRelativePathSchema.parse(input.path);
        const modelId = ProviderModelIdSchema.parse(input.modelId);
        const currentUrl = new URL(path, input.endpointUrl).toString();
        const body = Buffer.from(JSON.stringify({ model: modelId }), 'utf8');
        const headers: Record<string, string> = {
          ...publicHeaders,
          accept: 'application/json',
          'content-type': 'application/json',
          'content-length': String(body.byteLength),
        };
        const response = await dispatchSafeRequest({
          currentUrl,
          publicHeaders: headers,
          credentialScope,
          method: 'POST',
          body,
          ...(input.wallDeadlineAtMs !== undefined
            ? { wallDeadlineAtMs: input.wallDeadlineAtMs }
            : {}),
          ...(input.signal ? { signal: input.signal } : {}),
          authorizeDestination: input.authorizeDestination,
        });
        const credential = credentialScope.lease?.credential;
        throwIfCancelled(input.signal);
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          throw new ProviderProbeClientError('provider_probe_response_invalid');
        }
        if (response.status === 401 || response.status === 403) {
          throw new ProviderProbeClientError(
            credential ? 'provider_endpoint_unauthorized' : 'provider_endpoint_auth_required',
          );
        }
        if (response.status === 429) {
          throw new ProviderProbeClientError('provider_endpoint_rate_limited', {
            retryAfterMs: retryAfterMs(headerValue(response.headers, 'retry-after'), now()),
          });
        }
        if (response.status >= 500 && response.status <= 599) {
          throw new ProviderProbeClientError('provider_endpoint_unavailable');
        }
        if (response.status < 200 || response.status >= 300) {
          throw new ProviderProbeClientError('provider_probe_response_invalid');
        }
        const encoding = headerValue(response.headers, 'content-encoding')?.trim().toLowerCase() || 'identity';
        decodeResponseBody(response.body, encoding);
        return { statusCode: response.status };
      });
    },
  };
}
