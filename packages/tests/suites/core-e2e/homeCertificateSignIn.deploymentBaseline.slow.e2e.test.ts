// @happier-test-required-tools docker

import { join } from 'node:path';

import { expect, test } from 'vitest';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { createStrictHomeGatewayFixture } from '../../src/testkit/tls/strictHomeGateway';
import { connectToStrictHomeGateway } from '../../src/testkit/tls/strictHomeGatewayClient';

const run = createRunDirs({ runLabel: 'core' });

test.each([
  { kind: 'nginx', forwardedFormat: 'nginx_escaped_pem' },
  { kind: 'caddy', forwardedFormat: 'rfc9440_client_cert' },
] as const)('a fresh deployment-only $kind Home provisions two certificate Accounts', async ({ kind, forwardedFormat }) => {
  const [gatewayPort, homePort] = await Promise.all([reserveAvailablePort(), reserveAvailablePort()]);
  const homeUrl = `http://127.0.0.1:${homePort}`;
  const gateway = await createStrictHomeGatewayFixture({
    kind, protectedPort: gatewayPort, homeUrl, ordinaryHomeUrl: homeUrl, nginxForwardedFormat: 'nginx_escaped_pem',
  });
  let home: Awaited<ReturnType<typeof startServerLight>> | undefined;
  try {
    const protectedHome = `${gateway.origins.protected}/home`;
    home = await startServerLight({
      testDir: join(run.testDir('home-certificate-deployment-baseline'), kind), port: homePort, dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_PUBLIC_SERVER_URL: protectedHome,
        HAPPIER_CANONICAL_SERVER_URL: protectedHome,
        HAPPIER_SERVER_TRUST_PROXY: '127.0.0.1',
        HAPPIER_FEATURE_AUTH_MTLS__MODE: 'forwarded',
        HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: '1',
        HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '1',
        HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
        HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: forwardedFormat,
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    });

    const ids: string[] = [];
    for (const person of ['A', 'B'] as const) {
      const client = await connectToStrictHomeGateway(gateway, 'protected', person);
      const response = await client.requestJson<{ success?: boolean; token?: string; error?: string }>(
        `${protectedHome}/v1/auth/mtls`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provisionPlain: true }) },
      );
      expect(response.status, `${person} signs in for the first time (${response.data?.error ?? 'no error code'})`).toBe(200);
      expect(response.data?.success).toBe(true);
      const accountId = response.data?.token && readAccountIdFromToken(response.data.token);
      if (!accountId) throw new Error(`${person} did not receive an Account credential`);
      ids.push(accountId);
    }
    expect(new Set(ids).size).toBe(2);
  } finally {
    await Promise.all([gateway.stop(), home?.stop()]);
  }
});
