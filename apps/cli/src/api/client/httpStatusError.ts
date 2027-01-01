import type { ReadinessRetryLaterReason } from '@happier-dev/connection-supervisor';
import { readHttpStatus } from '@happier-dev/plugin-sdk/http';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export { readHttpStatus } from '@happier-dev/plugin-sdk/http';

export const NOT_AUTHENTICATED_MESSAGE = `Not authenticated. Run "${readCliToolName()} auth login" first.`;

export class HttpStatusError extends Error {
  readonly response: Readonly<{ status: number; data?: Readonly<{ error?: string }> }>;

  constructor(status: number, message: string, refusalCode?: string | null,
    readonly retryLaterReason?: ReadinessRetryLaterReason) {
    super(message);
    this.name = 'HttpStatusError';
    // Keep a minimal Axios-like shape so existing status-based policies can treat it consistently,
    // without carrying request config/headers that may include secrets.
    // A caller-supplied refusal distinguishes Home's response from a local fallback code.
    this.response = refusalCode === undefined ? { status } : { status, data: refusalCode === null ? {} : { error: refusalCode } };
  }
}

/** Request timeouts and rate limits describe availability. */
export function isHomeHttpRefusal(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export function isAuthenticationStatus(status: number | null | undefined): status is 401 | 403 {
  return status === 401 || status === 403;
}

export function isAuthenticationError(error: unknown): boolean {
  return isAuthenticationStatus(readHttpStatus(error));
}

export function readAuthenticationStatus(error: unknown): 401 | 403 | null {
  const status = readHttpStatus(error);
  return isAuthenticationStatus(status) ? status : null;
}

export function createHttpStatusError(status: number, message: string, code?: string, refusalCode?: string | null,
  retryLaterReason?: ReadinessRetryLaterReason): HttpStatusError & { code?: string } {
  const error = new HttpStatusError(status, message, refusalCode, retryLaterReason) as HttpStatusError & { code?: string };
  if (typeof code === 'string' && code.length > 0) {
    error.code = code;
  }
  return error;
}

export class HomeGatewayPageError extends HttpStatusError {}

export function isHomeGatewayPageStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

/** A gateway page received in place of a Home read response. Call after decoding the Home's result. */
export function readHomeGatewayPageError(status: number, body: unknown): HomeGatewayPageError | undefined {
  if (isHomeGatewayPageStatus(status) && !isRecord(body)) {
    return new HomeGatewayPageError(status, 'The Home did not answer');
  }
  return undefined;
}

const SERVER_REFUSAL_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/u;

/** The server's typed refusal code from a `{ error: '<code>' }` response body, or null. */
export function readServerRefusalCode(responseBody: unknown): string | null {
  if (!responseBody || typeof responseBody !== 'object' || Array.isArray(responseBody)) return null;
  const code = (responseBody as Readonly<Record<string, unknown>>).error;
  return typeof code === 'string' && SERVER_REFUSAL_CODE_PATTERN.test(code) ? code : null;
}

/**
 * The one CLI owner that turns a 401/403 response into an error. A 403 that
 * carries the server's typed refusal is a refusal, not a sign-in failure: it
 * keeps that code and names it. Callers admitting a signed operation can
 * also carry a typed 401 refusal into the operation's failure receipt.
 * Other responses use `not_authenticated`. The HTTP status is preserved.
 */
export function createAuthenticationHttpStatusError(
  status: 401 | 403,
  message: string,
  responseBody?: unknown,
  options?: Readonly<{ preserveUnauthorizedRefusal: boolean }>,
): HttpStatusError & { code?: string } {
  const refusalCode = status === 403 || options?.preserveUnauthorizedRefusal
    ? readServerRefusalCode(responseBody)
    : null;
  if (refusalCode) return createHttpStatusError(status, `Happier server refused this request: ${refusalCode}`, refusalCode);
  return createHttpStatusError(status, message, 'not_authenticated');
}

/**
 * The Home's typed refusal carried by an HTTP failure, at any status (Team sign-in refuses with 403 and 503),
 * or null. `not_authenticated` is a sign-in failure, not a refusal.
 */
export function readHomeRefusalCode(error: unknown): string | null {
  if (!(error instanceof HttpStatusError)) return null;
  const code = error.response.data === undefined
    ? ('code' in error ? error.code : null)
    : readServerRefusalCode(error.response.data);
  return typeof code === 'string' && code !== 'not_authenticated' ? code : null;
}

/** Every refusal of a Home names its reason in JSON. A proxy's or login page's 4xx says nothing about the Home. */
export function isHomeRefusalBody(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string';
}
