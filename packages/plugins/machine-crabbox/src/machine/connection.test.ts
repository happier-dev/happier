import { describe, expect, it, vi } from 'vitest';
import type { ConnectedAccountAuthenticationContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { CRABBOX_CONNECTED_ACCOUNT_RUNTIME } from './connection.js';

const url = 'https://crabbox.example.test/v1/whoami';

async function connect(reply: Readonly<{ status: number; body: string }> | Error) {
  const set = vi.fn(async () => {});
  // The coordinator's HTTP and the credential store are host boundaries.
  const request = vi.fn(async (_request: unknown) => {
    if (reply instanceof Error) throw reply;
    return { status: reply.status, headers: {}, finalUrl: url, body: new TextEncoder().encode(reply.body) };
  });
  const context = { signal: new AbortController().signal, attempt: { kind: 'connect' }, attemptCredentials: { set },
    configuration: { values: { endpoint: 'https://crabbox.example.test', namespace: 'team' } }, services: { http: { request } },
  } as unknown as ConnectedAccountAuthenticationContext;
  const mode = CRABBOX_CONNECTED_ACCOUNT_RUNTIME.authentication.modes.token;
  if (mode?.kind !== 'manual') throw new Error('manual token mode is required');
  return { result: await mode.complete({ fields: { token: ' coordinator-token\n' } }, context), set, request };
}

describe('Crabbox coordinator account', () => {
  it('saves the token once the coordinator says whose it is', async () => {
    const { result, set, request } = await connect({ status: 200, body: '{"owner":"operator","org":"team","auth":"shared"}' });
    expect(result).toMatchObject({ status: 'connected' });
    expect(request.mock.calls[0]?.[0]).toMatchObject({ url, method: 'GET', headers: { authorization: 'Bearer coordinator-token' } });
    expect(set).toHaveBeenCalledWith('token', 'coordinator-token');
  });

  it.each([
    ['a token the coordinator refuses', { status: 401, body: 'unauthorized' }, 'rejected'],
    ['a page that is no coordinator', { status: 200, body: '<html></html>' }, 'unavailable'],
    ['a URL without that page', { status: 404, body: 'not found' }, 'unavailable'],
    ['an address nobody answers', new Error('ECONNREFUSED'), 'unavailable'],
  ])('saves nothing for %s', async (_case, reply, status) => {
    const { result, set } = await connect(reply);
    expect(result).toMatchObject({ status });
    expect(set).not.toHaveBeenCalled();
  });
});
