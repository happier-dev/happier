import type { HttpService } from '@happier-dev/plugin-sdk/http';

import {
  BITBUCKET_CLOUD_API_BASE_URL,
  BITBUCKET_CLOUD_API_ORIGIN,
  readBitbucketApiUrl,
} from './apiUrl.js';
import {
  EMPTY_BITBUCKET_RATE_LIMIT_TELEMETRY,
  readBitbucketRateLimitTelemetry,
  type BitbucketRateLimitTelemetry,
} from './bitbucketRateLimit.js';
import {
  BITBUCKET_MALFORMED_SUCCESS_RESPONSE_CODE,
  classifyBitbucketHttpFailure,
  classifyBitbucketAbortSignal,
  classifyBitbucketTransportFailure,
  createBitbucketFailure,
  type BitbucketTriageFailure,
} from './failures.js';

export { BITBUCKET_CLOUD_API_BASE_URL, BITBUCKET_CLOUD_API_ORIGIN, readBitbucketApiUrl };

export type BitbucketAuthorizationHeaders = Readonly<Record<string, string>>;

/**
 * The verbs this source's Bitbucket vertical issues.
 *
 * `GET` serves every read. `POST` serves the pull-request writes Bitbucket models as commands on a
 * sub-resource — `/merge` and `/decline` — and `DELETE` is the documented spelling of reopening a
 * comment thread. The set is closed here so a verb reaches Bitbucket only when the plugin manifest
 * has already granted it: a method this client could send but the grant omits is rejected by the
 * host at dispatch, not by Bitbucket.
 */
export type BitbucketRequestMethod = 'GET' | 'POST' | 'DELETE';

export type BitbucketJsonResponse =
  | Readonly<{
    ok: true;
    status: number;
    /**
     * Present so a caller can read a documented response header the body does not carry —
     * Bitbucket's asynchronous merge answers `202` and puts the merge-status location here.
     */
    headers: Readonly<Record<string, string>>;
    body: unknown;
    telemetry: BitbucketRateLimitTelemetry;
  }>
  | Readonly<{
    ok: false;
    /**
     * The exact status Bitbucket answered, or `null` when no response was received at all.
     *
     * The classified failure is deliberately coarse — it is what a reader renders — while a
     * mutation must be able to tell Bitbucket's two documented terminal merge refusals apart from
     * each other and from an ordinary error. That distinction is the status, so the status travels.
     */
    status: number | null;
    failure: BitbucketTriageFailure;
    telemetry: BitbucketRateLimitTelemetry;
  }>;

export type BitbucketTriageApiClient = Readonly<{
  requestJson(input: Readonly<{
    url: string;
    /** Absent means `GET`; every write names its verb explicitly. */
    method?: BitbucketRequestMethod;
    /** Serialized as JSON. A request with no body sends no `Content-Type` at all. */
    body?: unknown;
    signal?: AbortSignal;
  }>): Promise<BitbucketJsonResponse>;
  /** Reads a raw diff, following redirects only for the pull request resource. */
  requestRawDiff(input: Readonly<{
    url: string;
    redirect: 'follow' | 'error';
    signal?: AbortSignal;
  }>): Promise<
    | Readonly<{ ok: true; kind: 'available'; text: string }>
    | Readonly<{ ok: true; kind: 'tooLarge' }>
    | Readonly<{ ok: false; failure: BitbucketTriageFailure }>
  >;
}>;

/**
 * One client instance belongs to one bounded invocation. The credential is materialized at most
 * once per instance and lives only in this closure: it never reaches a result, a page frontier, a
 * persisted row, or a log line.
 */
export function createBitbucketTriageApiClient(
  input: Readonly<{
    http: HttpService;
    authorize: (options: Readonly<{ signal?: AbortSignal }>) => Promise<BitbucketAuthorizationHeaders>;
    now: () => number;
  }>,
): BitbucketTriageApiClient {
  let authorization: Promise<BitbucketAuthorizationHeaders> | null = null;

  const authorize = (signal?: AbortSignal): Promise<BitbucketAuthorizationHeaders> => {
    authorization ??= input.authorize({ ...(signal === undefined ? {} : { signal }) });
    return authorization;
  };

  return {
    async requestJson(request) {
      const url = readBitbucketApiUrl(request.url);
      if (url === null) {
        return {
          ok: false,
          status: null,
          failure: createBitbucketFailure('unsupportedContract', 'untrusted-request-origin'),
          telemetry: EMPTY_BITBUCKET_RATE_LIMIT_TELEMETRY,
        };
      }

      if (request.signal?.aborted === true) {
        return {
          ok: false,
          status: null,
          failure: classifyBitbucketAbortSignal(request.signal),
          telemetry: EMPTY_BITBUCKET_RATE_LIMIT_TELEMETRY,
        };
      }

      let headers: BitbucketAuthorizationHeaders;
      try {
        headers = await authorize(request.signal);
      } catch (error) {
        return {
          ok: false,
          status: null,
          failure: classifyBitbucketTransportFailure(error),
          telemetry: EMPTY_BITBUCKET_RATE_LIMIT_TELEMETRY,
        };
      }

      const encodedBody = request.body === undefined
        ? undefined
        : new TextEncoder().encode(JSON.stringify(request.body));

      let response: Awaited<ReturnType<HttpService['request']>>;
      try {
        response = await input.http.request(
          {
            url,
            method: request.method ?? 'GET',
            headers: {
              Accept: 'application/json',
              ...(encodedBody === undefined ? {} : { 'Content-Type': 'application/json' }),
              ...headers,
            },
            ...(encodedBody === undefined ? {} : { body: encodedBody }),
            // Only the provider's raw-diff endpoint has a documented redirect.
            redirect: 'error',
          },
          { ...(request.signal === undefined ? {} : { signal: request.signal }) },
        );
      } catch (error) {
        return {
          ok: false,
          status: null,
          failure: classifyBitbucketTransportFailure(error),
          telemetry: EMPTY_BITBUCKET_RATE_LIMIT_TELEMETRY,
        };
      }

      const telemetry = readBitbucketRateLimitTelemetry(response.headers);
      const text = new TextDecoder().decode(response.body);

      let body: unknown;
      let parsed = true;
      try {
        body = text.length === 0 ? null : JSON.parse(text);
      } catch {
        parsed = false;
        body = null;
      }

      if (response.status >= 200 && response.status < 300) {
        if (!parsed) {
          // The status already said this request succeeded. A reader has nothing to project, but a
          // write must not read "no effect" out of a body it merely could not parse, so the code
          // keeps that provenance rather than folding into a generic contract failure.
          return {
            ok: false,
            status: response.status,
            failure: createBitbucketFailure(
              'unsupportedContract',
              BITBUCKET_MALFORMED_SUCCESS_RESPONSE_CODE,
            ),
            telemetry,
          };
        }
        return {
          ok: true,
          status: response.status,
          headers: response.headers,
          body,
          telemetry,
        };
      }

      return {
        ok: false,
        status: response.status,
        failure: classifyBitbucketHttpFailure({
          status: response.status,
          headers: response.headers,
          body,
          nowMs: input.now(),
        }),
        telemetry,
      };
    },
    async requestRawDiff(request) {
      const url = readBitbucketApiUrl(request.url);
      if (url === null) {
        return {
          ok: false,
          failure: createBitbucketFailure('unsupportedContract', 'untrusted-request-origin'),
        };
      }
      if (request.signal?.aborted === true) {
        return { ok: false, failure: classifyBitbucketAbortSignal(request.signal) };
      }

      let headers: BitbucketAuthorizationHeaders;
      try {
        headers = await authorize(request.signal);
      } catch (error) {
        return { ok: false, failure: classifyBitbucketTransportFailure(error) };
      }

      let response: Awaited<ReturnType<HttpService['request']>>;
      try {
        // The HTTP owner preserves same-origin credentials and strips them across
        // origins. Browser Fetch cannot expose a manual redirect's Location.
        response = await input.http.request({
          url,
          method: 'GET',
          headers: { Accept: 'text/plain', ...headers },
          redirect: request.redirect,
        }, { ...(request.signal === undefined ? {} : { signal: request.signal }) });
      } catch (error) {
        return { ok: false, failure: classifyBitbucketTransportFailure(error) };
      }
      if (response.status === 555) return { ok: true, kind: 'tooLarge' };
      if (response.status !== 200) {
        return {
          ok: false,
          failure: classifyBitbucketHttpFailure({
            status: response.status,
            headers: response.headers,
            body: null,
            nowMs: input.now(),
          }),
        };
      }
      return { ok: true, kind: 'available', text: new TextDecoder().decode(response.body) };
    },
  };
}
