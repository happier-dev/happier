import { PluginError } from '@happier-dev/plugin-sdk';
import type { HttpRequest, HttpService } from '@happier-dev/plugin-sdk/http';

import { CURSOR_CLOUD_ORIGIN } from '../connectedAccount.js';
import { CURSOR_CLOUD_SESSION_PURPOSE } from '../cloudIdentity.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function cursorCloudRequestBinding(method: 'GET' | 'POST') {
  return { kind: 'connectedAccountPurpose', purpose: CURSOR_CLOUD_SESSION_PURPOSE.purpose,
    origin: CURSOR_CLOUD_ORIGIN, method, headerNames: ['authorization'] } as const;
}

export function createCursorCloudHttp(http: Pick<HttpService, 'request'>) {
  function request(method: 'GET' | 'POST', path: string, signal: AbortSignal, body?: Readonly<Record<string, unknown>>) {
    const input: HttpRequest = { url: CURSOR_CLOUD_ORIGIN + path, method, redirect: 'error', credentialBinding: cursorCloudRequestBinding(method),
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: encoder.encode(JSON.stringify(body)) } : {}) };
    return http.request(input, { signal });
  }

  function readJson(response: Awaited<ReturnType<typeof request>>) {
    if (response.status < 200 || response.status >= 300) {
      const code = response.status === 401 || response.status === 403 ? 'provider_endpoint_auth_required'
        : response.status === 409 ? 'turn_in_progress'
          : response.status === 404 ? 'cursor_cloud_target_unavailable' : 'cursor_cloud_http_failed';
      throw new PluginError({ code, message: 'Cursor Cloud refused the request.', effectAttempted: response.status >= 500 });
    }
    return JSON.parse(decoder.decode(response.body)) as unknown;
  }

  async function json(method: 'GET' | 'POST', path: string, signal: AbortSignal, body?: Readonly<Record<string, unknown>>) {
    return readJson(await request(method, path, signal, body));
  }

  return { request, readJson, json };
}
