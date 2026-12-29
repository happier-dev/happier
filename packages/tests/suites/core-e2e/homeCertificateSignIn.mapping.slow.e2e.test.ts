import { join } from 'node:path';

import { HomeSettingsProjectionV1Schema } from '@happier-dev/protocol/home/governance/settings';
import { HOME_CERTIFICATE_SETTING_KEYS } from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';
import { claimTestHomeOwner } from '../../src/testkit/homeOwner';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { createStrictHomeGatewayFixture } from '../../src/testkit/tls/strictHomeGateway';
import { connectToStrictHomeGateway } from '../../src/testkit/tls/strictHomeGatewayClient';

const testDir = createRunDirs({ runLabel: 'core' }).testDir('home-certificate-sign-in-mapping');
const { forwardedFormat, identitySource } = HOME_CERTIFICATE_SETTING_KEYS;
const nginxForwardedFormat = 'nginx_escaped_pem';

type GatewayRequester = Awaited<ReturnType<typeof connectToStrictHomeGateway>>;

let gateway: Awaited<ReturnType<typeof createStrictHomeGatewayFixture>> | undefined;
let home: StartedServer | undefined;
let control: StartedServer | undefined;
let protectedHome: string;
let ownerToken: string;
let a: GatewayRequester;

const post = (body: object, bearer?: string) => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
  },
  body: JSON.stringify(body),
});

async function readSettings() {
  const response = await a.requestJson(`${protectedHome}/v1/home/settings/get`, post({}, ownerToken));
  expect(response.status, 'the owner can read settings through the nginx fixture').toBe(200);
  return HomeSettingsProjectionV1Schema.parse(response.data);
}

async function signIn(client: GatewayRequester, provisionPlain?: true) {
  const response = await client.requestJson<{ success?: boolean; token?: string }>(
    `${protectedHome}/v1/auth/mtls`, post({ provisionPlain }),
  );
  expect(response.status, 'certificate sign-in reaches Account resolution').toBe(200);
  expect(response.data?.success).toBe(true);
  const id = response.data?.token && readAccountIdFromToken(response.data.token);
  if (!id) throw new Error('Certificate sign-in did not return an Account credential');
  return id;
}

beforeAll(async () => {
  const [protectedPort, homePort, controlPort] = await Promise.all([
    reserveAvailablePort(), reserveAvailablePort(), reserveAvailablePort(),
  ]);
  protectedHome = `https://127.0.0.1:${protectedPort}/home`;
  const setup = await Promise.allSettled([
    createStrictHomeGatewayFixture({
      protectedPort,
      homeUrl: `http://127.0.0.1:${homePort}`,
      ordinaryHomeUrl: `http://127.0.0.1:${controlPort}`,
      nginxForwardedFormat,
      includeMappingCollisionIdentity: true,
    }).then(started => { gateway = started; }),
    startServerLight({
      testDir: join(testDir, 'protected-home'), port: homePort, dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_PUBLIC_SERVER_URL: protectedHome,
        HAPPIER_CANONICAL_SERVER_URL: protectedHome,
        HAPPIER_SERVER_TRUST_PROXY: '127.0.0.1',
        HAPPIER_FEATURE_AUTH_MTLS__MODE: 'forwarded',
        HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: '1',
        HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '1',
        HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    }).then(started => { home = started; }),
    startServerLight({
      testDir: join(testDir, 'ordinary-home'), port: controlPort, dbProvider: 'sqlite',
    }).then(started => { control = started; }),
  ]);
  const failures = setup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (failures.length) throw new AggregateError(failures, 'Mapping journey fixtures failed to start');
  if (!gateway || !home) throw new Error('Mapping journey lost its fixture');

  a = await connectToStrictHomeGateway(gateway, 'protected', 'A');
  const ordinary = await connectToStrictHomeGateway(gateway, 'ordinary');
  expect((await a.send(`${protectedHome}/health`)).status).toBe(200);
  expect((await ordinary.send(`${gateway.origins.ordinary}/health`)).status).toBe(200);
  const owner = await createTestAccountRecoveryAuth(
    protectedHome, await createTestAuth(home.baseUrl), 'ed25519', a.requestJson,
  );
  const accountId = readAccountIdFromToken(owner.token);
  if (!accountId) throw new Error('The ordinary owner credential has no Account identity');
  const claimed = await claimTestHomeOwner({ server: home, accountId, dbProvider: 'sqlite', env: process.env });
  expect(claimed.result.status).toBe('claimed');
  ownerToken = owner.token;
});

afterAll(async () => {
  await Promise.all([gateway?.stop(), home?.stop(), control?.stop()]);
});

test('Plan 2 F2 applies a safe certificate mapping, then refuses a missing claim and a collision', async () => {
  if (!gateway) throw new Error('The strict gateway fixture is unavailable');
  const b = await connectToStrictHomeGateway(gateway, 'protected', 'B');
  const write = (expectedRevision: number, source: string, confirmation?: string) =>
    a.requestJson<{ error?: string; confirmation?: string | null; impact?: unknown }>(
      `${protectedHome}/v1/home/settings/set`, post({
        expectedRevision, values: { [identitySource]: source },
        ...(confirmation ? { mtlsMappingConfirmation: confirmation } : {}),
      }, ownerToken),
    );

  const initial = await readSettings();
  const saved = await a.requestJson(`${protectedHome}/v1/home/settings/set`, post({
    expectedRevision: initial.revision,
    values: { [identitySource]: 'san_email', [forwardedFormat]: nginxForwardedFormat },
  }, ownerToken));
  expect(saved.status, 'the owner saves the initial whole-certificate mapping before anyone links').toBe(200);
  const before = await readSettings();
  expect(before.revision).toBe(initial.revision + 1);
  expect(before.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: identitySource, source: 'home', fixed: false, value: 'san_email' }),
    expect.objectContaining({ key: forwardedFormat, source: 'home', fixed: false, value: nginxForwardedFormat }),
  ]));

  const accountA = await signIn(a, true);
  const accountB = await signIn(b, true);
  expect(accountA).not.toBe(accountB);
  const review = await write(before.revision, 'subject_cn');
  expect(review).toMatchObject({
    status: 409,
    data: {
      error: 'home_mtls_mapping_review',
      impact: {
        counts: { automatic: 2, needsAttention: 0, blocked: 0 },
        items: expect.arrayContaining([accountA, accountB].map(accountId => expect.objectContaining({
          accountId, status: 'automatic', reason: null,
        }))),
      },
    },
  });
  const confirmation = review.data?.confirmation;
  if (!confirmation) throw new Error('The eligible review did not return a confirmation');
  expect((await readSettings()).revision).toBe(before.revision);
  expect(await signIn(a)).toBe(accountA);
  expect(await signIn(b)).toBe(accountB);

  const applied = await write(before.revision, 'subject_cn', confirmation);
  expect(applied.status).toBe(200);
  const current = await readSettings();
  expect(current.revision).toBe(before.revision + 1);
  expect(current.entries.find(entry => entry.key === identitySource)).toMatchObject({ value: 'subject_cn' });
  expect(await signIn(a)).toBe(accountA);
  expect(await signIn(b)).toBe(accountB);

  // Both fixture leaves have an email SAN and a CN; neither has a UPN SAN.
  const blocked = await write(current.revision, 'san_upn');
  expect(blocked).toMatchObject({
    status: 409,
    data: {
      error: 'home_mtls_mapping_review',
      confirmation: null,
      impact: {
        counts: { automatic: 0 },
        items: expect.arrayContaining([accountA, accountB].map(accountId => expect.objectContaining({
          accountId, reason: expect.stringMatching(/^(relink_required|last_login)$/),
        }))),
      },
    },
  });
  expect((await readSettings()).revision).toBe(current.revision);
  expect(await signIn(a)).toBe(accountA);
  expect(await signIn(b)).toBe(accountB);

  // The trusted collision leaf has a distinct CN and the same SAN email as A.
  const collision = await connectToStrictHomeGateway(gateway, 'protected', 'mappingCollision');
  const accountCollision = await signIn(collision, true);
  expect(new Set([accountA, accountB, accountCollision]).size).toBe(3);
  const backToEmail = await write(current.revision, 'san_email');
  expect(backToEmail).toMatchObject({
    status: 409,
    data: {
      error: 'home_mtls_mapping_review',
      confirmation: null,
      impact: {
        counts: { automatic: 1, needsAttention: 0, blocked: 2 },
        items: expect.arrayContaining([accountA, accountCollision].map(accountId => expect.objectContaining({
          accountId, status: 'blocked',
        }))),
      },
    },
  });
  expect((await readSettings()).revision).toBe(current.revision);
  expect(await signIn(a)).toBe(accountA);
  expect(await signIn(b)).toBe(accountB);
  expect(await signIn(collision)).toBe(accountCollision);
});
