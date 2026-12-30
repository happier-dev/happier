import { isRecord, PluginError, redactBugReportSensitiveText } from '@happier-dev/plugin-sdk';
import { buildAgentProviderLimitDiagnostic } from '@happier-dev/plugin-sdk/agents/runtime';
import { classifyProviderLimitEvidence, parseProviderResetAt } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest, HttpResponse, HttpService } from '@happier-dev/plugin-sdk/http';

import { CURSOR_CLOUD_ORIGIN } from '../connectedAccount.js';
import { CURSOR_CLOUD_SESSION_PURPOSE } from '../cloudIdentity.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type CredentialSource = { namedAccount?: true; authorization(signal: AbortSignal): Promise<string> };

function readRefusalPayload(response: HttpResponse): unknown {
  try {
    return JSON.parse(decoder.decode(response.body));
  } catch {
    return undefined;
  }
}

function readRefusal(
  response: HttpResponse,
  method: 'GET' | 'POST',
  fallbackCode: 'cursor_cloud_http_failed' | 'cursor_cloud_environment_http_failed',
): PluginError {
  const { status } = response;
  const clientRefusal = status >= 400 && status < 500;
  const payload = readRefusalPayload(response);
  const envelope = isRecord(payload) ? payload : undefined;
  const error = isRecord(envelope?.error) ? envelope.error : undefined;
  const vendorCode = typeof error?.code === 'string' && /^[a-z][a-z0-9_]*$/i.test(error.code) ? error.code : undefined;
  const safeMessage = clientRefusal && typeof error?.message === 'string' ? redactBugReportSensitiveText(error.message).trim() : undefined;
  const requestId = [error?.requestId, envelope?.requestId, response.headers['x-request-id']].find(
    (value): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]*$/i.test(value),
  );
  const code = status === 401 || status === 403 ? 'provider_endpoint_auth_required'
    : status === 409 ? 'turn_in_progress'
      : status === 404 ? 'cursor_cloud_target_unavailable'
        : clientRefusal ? 'provider_request_rejected' : fallbackCode;
  const refusal = safeMessage || 'Cursor Cloud refused the request.';
  const message = requestId ? `${refusal} (Cursor request ID ${requestId})` : refusal;
  const { category, quotaScope } = classifyProviderLimitEvidence({ code: vendorCode, status });
  const limit = category === 'usage_limit' || category === 'rate_limit' ? buildAgentProviderLimitDiagnostic({
    message,
    limitCategory: category,
    quotaScope: quotaScope === 'project' ? 'workspace' : quotaScope,
    ...parseProviderResetAt({ body: payload, headers: response.headers, nowMs: Date.now() }),
  }) : undefined;
  return new PluginError({
    code: limit?.code ?? code,
    message,
    details: { ...(isRecord(limit?.details) ? limit.details : {}), httpStatus: status, ...(vendorCode ? { vendorCode } : {}), ...(requestId ? { requestId } : {}),
      ...(response.headers['retry-after'] ? { retryAfter: response.headers['retry-after'] } : {}) },
    effectAttempted: method === 'POST' && status >= 500,
  });
}

export function createCursorCloudHttp(http: Pick<HttpService, 'request'>, credentials?: CredentialSource) {
  async function authentication(method: 'GET' | 'POST', signal: AbortSignal) {
    if (credentials) {
      return { headers: { authorization: await credentials.authorization(signal) } };
    }
    return { credentialBinding: { kind: 'connectedAccountPurpose', purpose: CURSOR_CLOUD_SESSION_PURPOSE.purpose,
      origin: CURSOR_CLOUD_ORIGIN, method, headerNames: ['authorization'] } as const };
  }

  async function request(method: 'GET' | 'POST', path: string, signal: AbortSignal, body?: Readonly<Record<string, unknown>>) {
    const auth = await authentication(method, signal);
    const input: HttpRequest = { url: CURSOR_CLOUD_ORIGIN + path, method, redirect: 'error',
      ...auth,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...auth.headers },
      ...(body ? { body: encoder.encode(JSON.stringify(body)) } : {}) };
    return http.request(input, { signal });
  }

  function readJson(
    response: HttpResponse,
    method: 'GET' | 'POST',
    fallbackCode: 'cursor_cloud_http_failed' | 'cursor_cloud_environment_http_failed' = 'cursor_cloud_http_failed',
  ) {
    if (response.status === 401 && credentials?.namedAccount) {
      throw new PluginError({ code: 'credential_unavailable', message: 'Sign in again, then retry.',
        details: { httpStatus: 401 }, effectAttempted: false });
    }
    if (response.status < 200 || response.status >= 300) {
      throw readRefusal(response, method, fallbackCode);
    }
    return JSON.parse(decoder.decode(response.body)) as unknown;
  }

  async function json(method: 'GET' | 'POST', path: string, signal: AbortSignal, body?: Readonly<Record<string, unknown>>) {
    const response = await request(method, path, signal, body);
    return readJson(response, method);
  }

  return { authentication, request, readJson, json };
}
