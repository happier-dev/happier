import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { dispatchOriginalAccountAction } from './externalActionExecutionAuthorization';

afterEach(() => vi.restoreAllMocks());

it('carries a Home sign-in refusal of the Account mode read as not_authenticated on a Machine-selected Action', async () => {
  // The erased or revoked Account's bearer: Home answers every Account read with 401.
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'erased', tokenEpoch: 1,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 401, data: { error: 'invalid_token' } });
  vi.spyOn(axios, 'post').mockResolvedValue({ status: 401, data: { error: 'invalid_token' } });
  const dispatched = dispatchOriginalAccountAction({ actionId: 'providers.connections.describe',
    input: { connectionId: 'connection' }, requestId: 'stale-request', target: { kind: 'machine', machineId: 'machine' },
    credentials: { token, encryption: null }, serverIdentityId: 'srv_stale_home', serverHttpBaseUrl: 'https://stale-home.test' });
  await expect(dispatched).rejects.toMatchObject({ code: 'not_authenticated', response: { status: 401 } });
});
