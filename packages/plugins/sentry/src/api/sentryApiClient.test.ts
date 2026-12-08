import { describe, expect, it, vi } from 'vitest';

import issuesListPage1 from '../fixtures/issuesListPage1.json' with { type: 'json' };
import issuesListRateLimited from '../fixtures/issuesListRateLimited.json' with { type: 'json' };

import { SENTRY_CONNECTED_ACCOUNT_PURPOSE, SENTRY_SELF_HOSTED_UNSUPPORTED_CODES } from '../sentryContracts.js';
import { decodeSentryResponse } from './sentryResponse.js';
import { createSentryApiClient } from './sentryApiClient.js';
import { toTriageFailure } from '../source/observation.js';

const CLOUD = Object.freeze({
  kind: 'cloud' as const,
  region: 'us' as const,
  origin: 'https://us.sentry.io',
});

const ACCOUNT = Object.freeze({
  service: { pluginId: 'happier.sentry', localId: 'sentry-account' },
  accountId: 'account-1',
});

function createContext(overrides: Readonly<{
  materialize?: ReturnType<typeof vi.fn>;
  request?: ReturnType<typeof vi.fn>;
  signal?: AbortSignal;
  requestId?: string;
}> = {}) {
  const materialize = overrides.materialize ?? vi.fn(async () => ({
    kind: 'httpHeaders' as const,
    headers: { Authorization: 'Bearer test-token-value' },
  }));
  const materializeListedAccount = materialize;
  const request = overrides.request ?? vi.fn(async () => ({
    status: issuesListPage1.status,
    finalUrl: issuesListPage1.request.url,
    headers: issuesListPage1.headers,
    body: new TextEncoder().encode(JSON.stringify(issuesListPage1.body)),
  }));
  return {
    context: {
      signal: overrides.signal ?? new AbortController().signal,
      services: {
        connectedAccounts: { materializeListedAccount },
        http: { request },
      },
    },
    materialize,
    request,
  };
}

async function createClient(overrides: Parameters<typeof createContext>[0] = {}) {
  const harness = createContext(overrides);
  const client = await createSentryApiClient({
    // The client consumes only the two host services it needs.
    signal: harness.context.signal,
    ...(overrides.requestId === undefined ? {} : { requestId: overrides.requestId }),
    services: harness.context.services,
  } as never, {
    account: ACCOUNT as never,
    deployment: CLOUD,
    nowMs: () => 1_786_000_000_000,
  });
  return { ...harness, client };
}

describe('createSentryApiClient', () => {
  it.each([
    ['connected_service_credential_reconnect_required', 'authentication'],
    ['plugin_connected_account_settings_unavailable', 'transient'],
  ] as const)('preserves typed host refusal %s and request ID through the source projection without HTTP', async (code, classification) => {
    const { client, request } = await createClient({ materialize: vi.fn(async () => {
      throw Object.assign(new Error('private credential'), {
        code, retryable: false, details: { requestId: 'sentry-host-refusal' },
      });
    }) });
    const result = await client.request({ url: issuesListPage1.request.url, operation: 'issuesList' });
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') throw new Error('Expected refused request');
    expect(toTriageFailure(result.failure)).toEqual({
      class: classification, code, detail: 'Happier Request ID: sentry-host-refusal', requestId: 'sentry-host-refusal',
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('materializes the exact listed account once, as http headers, for the configured origin', async () => {
    const { client, materialize, request } = await createClient();

    await client.request({ url: issuesListPage1.request.url, operation: 'issuesList' });
    await client.request({ url: issuesListPage1.request.url, operation: 'issuesList' });

    expect(materialize).toHaveBeenCalledTimes(1);
    expect(materialize.mock.calls[0]?.[0]).toEqual({
      purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE,
      account: ACCOUNT,
      materialization: {
        kind: 'httpHeaders',
        origin: 'https://us.sentry.io',
        headerNames: ['authorization'],
      },
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('sends the materialized authorization on a GET that never follows a redirect', async () => {
    const { client, request } = await createClient();

    await client.request({ url: issuesListPage1.request.url, operation: 'issuesList' });

    const sent = request.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent.method).toBe('GET');
    expect(sent.redirect).toBe('error');
    expect((sent.headers as Record<string, string>).Authorization).toBe('Bearer test-token-value');
    expect((sent.headers as Record<string, string>).Accept).toBe('application/json');
  });

  it('returns the transport response verbatim for the parsers that own it', async () => {
    const { client } = await createClient();

    const outcome = await client.request({
      url: issuesListPage1.request.url,
      operation: 'issuesList',
    });

    expect(outcome.kind).toBe('response');
    if (outcome.kind !== 'response') return;
    expect(outcome.response.status).toBe(200);
    expect(outcome.response.headers).toEqual(issuesListPage1.headers);
    expect(JSON.parse(outcome.response.bodyText)).toEqual(issuesListPage1.body);
  });

  it('refuses to send credentials to any origin other than the configured deployment', async () => {
    const { client, request } = await createClient();

    for (const url of [
      'https://de.sentry.io/api/0/organizations/7701/issues/',
      'https://sentry.io/api/0/organizations/7701/issues/',
      'https://us.sentry.io.evil.example/api/0/organizations/7701/issues/',
      'http://us.sentry.io/api/0/organizations/7701/issues/',
      'not-a-url',
    ]) {
      const outcome = await client.request({ url, operation: 'issuesList' });
      expect(outcome.kind).toBe('failed');
      if (outcome.kind !== 'failed') continue;
      expect(outcome.failure.code).toBe('sentry-invoked-origin-mismatch');
    }
    expect(request).not.toHaveBeenCalled();
  });

  it('reports an explicitly unsupported self-hosted GET at the configured origin without probing or falling back', async () => {
    const deployment = { kind: 'selfHosted', origin: 'https://sentry.internal.example' } as const;
    const url = `${deployment.origin}/api/0/organizations/7701/issues/1234/events/recommended/`;
    const request = vi.fn(async () => ({
      status: 405,
      finalUrl: url,
      headers: {},
      body: new TextEncoder().encode('{"detail":"Method not allowed"}'),
    }));
    const harness = createContext({ request });
    const client = await createSentryApiClient(harness.context as never, {
      account: ACCOUNT, deployment, nowMs: () => 1_786_000_000_000,
    });

    expect(await client.request({ url, operation: 'event' })).toEqual({
      kind: 'failed',
      failure: { class: 'unsupportedContract', code: SENTRY_SELF_HOSTED_UNSUPPORTED_CODES.event },
    });
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url, method: 'GET' }), expect.anything());
  });

  it('builds no request carrying an llmFormat parameter', async () => {
    const { client, request } = await createClient();

    const outcome = await client.request({
      url: 'https://us.sentry.io/api/0/organizations/7701/issues/5501001/?llmFormat=markdown',
      operation: 'issue',
    });

    expect(outcome.kind).toBe('failed');
    expect(request).not.toHaveBeenCalled();
  });

  it('classifies a 429 with the originating request identity through the typed source projection', async () => {
    const { client } = await createClient({
      requestId: 'originating-sentry-read',
      request: vi.fn(async () => ({
        status: issuesListRateLimited.status,
        finalUrl: issuesListRateLimited.request.url,
        headers: issuesListRateLimited.headers,
        body: new TextEncoder().encode(JSON.stringify(issuesListRateLimited.body)),
      })),
    });

    const outcome = await client.request({
      url: issuesListPage1.request.url,
      operation: 'issuesList',
    });

    expect(outcome.kind).toBe('response');
    if (outcome.kind !== 'response') return;
    expect(outcome.response.status).toBe(429);
    const decoded = decodeSentryResponse(outcome.response, 'issuesList', 1_786_000_000_000);
    expect(decoded).toMatchObject({ ok: false, failure: { requestId: 'originating-sentry-read' } });
  });

  it('reports a transport throw as a transient failure without echoing its message', async () => {
    const { client } = await createClient({
      request: vi.fn(async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.1:443');
      }),
    });

    const outcome = await client.request({
      url: issuesListPage1.request.url,
      operation: 'issuesList',
    });

    expect(outcome).toEqual({
      kind: 'failed',
      failure: { class: 'transient', code: 'sentry-upstream-unavailable' },
    });
    expect(JSON.stringify(outcome)).not.toContain('ECONNREFUSED');
  });

  it('reports cancellation distinctly from an upstream outage', async () => {
    const controller = new AbortController();
    const { client } = await createClient({ signal: controller.signal });
    controller.abort();

    const outcome = await client.request({
      url: issuesListPage1.request.url,
      operation: 'issuesList',
    });

    expect(outcome).toEqual({
      kind: 'failed',
      failure: { class: 'transient', code: 'sentry-cancelled' },
    });
  });

  it('fails closed when the account cannot materialize an authorization header', async () => {
    const { client, request } = await createClient({
      materialize: vi.fn(async () => ({ kind: 'httpHeaders' as const, headers: {} })),
    });

    const outcome = await client.request({
      url: issuesListPage1.request.url,
      operation: 'issuesList',
    });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') return;
    expect(outcome.failure.class).toBe('authentication');
    expect(request).not.toHaveBeenCalled();
  });

  it('reports a HOST materialization refusal as authentication, not as an upstream outage', async () => {
    // The aggregate exempts `authentication` from provider-pacing backoff exactly so a
    // user who reconnects can press Refresh (`refresh/refreshEligibility.ts`). Reporting a
    // revoked or removed account as `transient` puts a failure the user has already fixed
    // into a wait of up to five minutes, and blames Sentry for it.
    const { client, request } = await createClient({
      materialize: vi.fn(async () => {
        throw new Error('purpose no longer authorized for account-1');
      }),
    });

    const outcome = await client.request({
      url: issuesListPage1.request.url,
      operation: 'issuesList',
    });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') return;
    expect(outcome.failure.class).toBe('authentication');
    expect(request).not.toHaveBeenCalled();
    // The host rejection can carry the very material it failed to deliver.
    expect(JSON.stringify(outcome)).not.toContain('account-1');
  });

  it('reports a materialization cancelled by the invocation as cancellation', async () => {
    const controller = new AbortController();
    const { client } = await createClient({
      signal: controller.signal,
      materialize: vi.fn(async () => {
        controller.abort();
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      }),
    });

    const outcome = await client.request({
      url: issuesListPage1.request.url,
      operation: 'issuesList',
    });

    expect(outcome).toEqual({
      kind: 'failed',
      failure: { class: 'transient', code: 'sentry-cancelled' },
    });
  });

  it('never returns the token, a token prefix or a header dump in any outcome', async () => {
    const { client } = await createClient();

    const outcome = await client.request({
      url: issuesListPage1.request.url,
      operation: 'issuesList',
    });

    expect(JSON.stringify(outcome)).not.toContain('test-token-value');
    expect(JSON.stringify(outcome)).not.toContain('Bearer');
  });
});
