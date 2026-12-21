import { afterEach, expect, it, vi } from 'vitest';
import { AccountRefreshCredentialRequestV1Schema } from '@happier-dev/protocol/auth/refreshCredential';

import { renewAccountServiceCredential } from './renewAccountServiceCredential';

afterEach(() => vi.unstubAllGlobals());

it('uses the selected Home transport to renew a self-hosted Account Service credential', async () => {
  const requestOrigin = 'https://home.example.test/home';
  const expiredToken = `header.${Buffer.from(JSON.stringify({ sub: 'account', exp: 1 })).toString('base64url')}.signature`;
  const credential = { token: expiredToken, refreshCredential: 'hpr1.signin.old' };
  const renewed = { token: 'renewed-account-token', refreshCredential: 'hpr1.signin.next' };
  vi.stubGlobal('fetch', async () => new Response(null, { status: 401 }));

  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url !== `${requestOrigin}/v1/auth/refresh-credential` || request.method !== 'POST') {
      return new Response(null, { status: 404 });
    }
    const body = AccountRefreshCredentialRequestV1Schema.safeParse(await request.json());
    if (!body.success || body.data.refreshCredential !== credential.refreshCredential) {
      return new Response(null, { status: 401 });
    }
    return Response.json(renewed);
  };

  await expect(renewAccountServiceCredential({ requestOrigin, credential, fetchImpl }))
    .resolves.toEqual({ kind: 'ready', credential: renewed });
});
