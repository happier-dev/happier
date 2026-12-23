import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { createHappierSocket } from '@happier-dev/sync-client/socket/createHappierSocket';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import type { EnvOverrides } from '../../src/testkit/env';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { createSession } from '../../src/testkit/sessions';
import { attachSocketEventCollector } from '../../src/testkit/socketEventCollector';
import { createStrictHomeGatewayFixture } from '../../src/testkit/tls/strictHomeGateway';
import { connectToStrictHomeGateway } from '../../src/testkit/tls/strictHomeGatewayClient';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });

const testDir = run.testDir('home-client-certificate-gateway-control');
let gateway: Awaited<ReturnType<typeof createStrictHomeGatewayFixture>> | undefined;
let home: StartedServer | undefined;
let control: StartedServer | undefined;

beforeAll(async () => {
  const [homePort, controlPort, protectedPort] = await Promise.all([
    reserveAvailablePort(), reserveAvailablePort(), reserveAvailablePort(),
  ]);
  const protectedHome = `https://127.0.0.1:${protectedPort}/home`;
  // The transport control uses the standard isolated Home databases, with no external database service to warm.
  const startHome = (target: { name: string; port: number; url?: string; extraEnv: EnvOverrides }) =>
    startServerLight({
      testDir: join(testDir, target.name),
      dbProvider: 'sqlite',
      port: target.port,
      extraEnv: {
        ...(target.url ? { HAPPIER_PUBLIC_SERVER_URL: target.url, HAPPIER_CANONICAL_SERVER_URL: target.url } : {}),
        ...target.extraEnv,
      },
    });
  console.info('[mtls-qa] starting strict gateway and both source Homes');
  const startup = await Promise.allSettled([
    createStrictHomeGatewayFixture({
      protectedPort,
      homeUrl: `http://127.0.0.1:${homePort}`,
      ordinaryHomeUrl: `http://127.0.0.1:${controlPort}`,
    }).then(started => { gateway = started; console.info('[mtls-qa] gateway ready'); }),
    startHome({
      name: 'protected-home', port: homePort, url: protectedHome,
      extraEnv: { HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '0' },
    })
      .then(started => { home = started; console.info('[mtls-qa] protected source Home ready'); }),
    startHome({
      name: 'ordinary-home', port: controlPort,
      extraEnv: {
        HAPPIER_SERVER_TRUST_PROXY: '127.0.0.1',
        HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '1',
        HAPPIER_FEATURE_AUTH_MTLS__MODE: 'forwarded',
        HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: '1',
        HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: 'legacy_headers',
        HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: 'subject_cn',
        HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    })
      .then(started => { control = started; console.info('[mtls-qa] ordinary source Home ready'); }),
  ]);
  const failures = startup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (failures.length) throw new AggregateError(failures, 'Strict gateway source fixture startup failed');
});

afterAll(async () => {
  await Promise.all([gateway?.stop(), home?.stop(), control?.stop()]);
});

function requireSourceHome() {
  if (!gateway || !home || !control) throw new Error('Strict Home source fixture is unavailable');
  return { gateway, home, control, protectedHome: `${gateway.origins.protected}/home` };
}

test('Plan 1 F1 transport control admits ordinary recovery sign-in, upgrades and syncs through a strict Home gateway', async () => {
  const { gateway, home, protectedHome } = requireSourceHome();
  console.info('[mtls-qa] both source Homes ready, checking gateway discovery');
  let socket: ReturnType<typeof createHappierSocket>['socket'] | undefined;
  try {
    const ordinary = await connectToStrictHomeGateway(gateway, 'ordinary');
    const withA = await connectToStrictHomeGateway(gateway, 'protected', 'A');
    expect(await ordinary.requestJson(`${gateway.origins.ordinary}/health`)).toMatchObject({ status: 200, data: { status: 'ok' } });
    expect(await withA.requestJson(`${protectedHome}/health`)).toMatchObject({ status: 200, data: { status: 'ok' } });
    const features = await withA.requestJson(`${protectedHome}/v1/features`);
    expect(features).toMatchObject({
      status: 200,
      data: { features: { auth: { login: { keyChallenge: { enabled: true } }, mtls: { enabled: false } } } },
    });

    console.info('[mtls-qa] discovery complete, signing in through ordinary recovery');
    const auth = await createTestAccountRecoveryAuth(protectedHome, await createTestAuth(home.baseUrl), 'ed25519', withA.requestJson);
    console.info('[mtls-qa] signed in, upgrading the production sync socket');
    const connection = createHappierSocket({
      endpoint: protectedHome,
      token: auth.token,
      clientType: 'user-scoped',
      transports: ['polling', 'websocket'],
      engineOptions: withA.tls,
      connectTimeoutMs: 15_000,
    });
    socket = connection.socket;
    const events = attachSocketEventCollector(socket);
    await connection.transport.connect();
    await waitFor(() => connection.socket.io.engine.transport.name === 'websocket', { context: 'strict Home WebSocket upgrade' });
    expect(await socket.timeout(5_000).emitWithAck('ping')).toEqual({});

    console.info('[mtls-qa] upgraded sync socket answered, creating a real session');
    const session = await createSession(home.baseUrl, auth.token);
    await waitFor(() => events.getEvents().some(event =>
      event.kind === 'update' && event.payload.body?.t === 'new-session' && event.payload.body.sid === session.sessionId,
    ), { context: 'Home session update over upgraded strict gateway' });
    socket.close();
    socket = undefined;

    const protectedPort = Number(new URL(protectedHome).port);
    await expect.poll(() => gateway.observations()).toEqual(expect.arrayContaining([
      expect.objectContaining({ port: protectedPort, peer: 'A', method: 'POST', route: 'prefixed_auth', status: 200 }),
      expect.objectContaining({ port: protectedPort, peer: 'A', route: 'prefixed_socket', transport: 'polling', status: 200 }),
      expect.objectContaining({ port: protectedPort, peer: 'A', route: 'prefixed_socket', transport: 'websocket', status: 101 }),
    ]));
  } finally {
    socket?.close();
  }
});

test.each([
  { reason: 'missing certificate', identity: undefined },
  { reason: 'wrong issuer', identity: 'rejected' },
  { reason: 'expired certificate', identity: 'expired' },
] as const)('Plan 1 F1 restores the same Account with a valid certificate after refusal for $reason', async ({ identity }) => {
  const { gateway, home, protectedHome } = requireSourceHome();
  const withA = await connectToStrictHomeGateway(gateway, 'protected', 'A');
  const ordinary = await connectToStrictHomeGateway(gateway, 'ordinary');
  const account = await createTestAuth(home.baseUrl);
  const initial = await createTestAccountRecoveryAuth(protectedHome, account, 'ed25519', withA.requestJson);
  const accountId = readAccountIdFromToken(initial.token);
  expect(accountId).toBeTruthy();

  const blocked = await connectToStrictHomeGateway(gateway, 'protected', identity);
  expect((await blocked.send(`${protectedHome}/health`)).status).toBe(400);
  expect(await ordinary.requestJson(`${gateway.origins.ordinary}/health`)).toMatchObject({
    status: 200, data: { status: 'ok' },
  });

  const withB = await connectToStrictHomeGateway(gateway, 'protected', 'B');
  const recovered = await createTestAccountRecoveryAuth(protectedHome, account, 'ed25519', withB.requestJson);
  expect(readAccountIdFromToken(recovered.token)).toBe(accountId);
  await expect.poll(() => gateway.observations()).toEqual(expect.arrayContaining([
    expect.objectContaining({ port: Number(new URL(protectedHome).port), peer: 'B', verified: 'SUCCESS',
      method: 'POST', route: 'prefixed_auth', status: 200 }),
  ]));
});

test('Plan 2 F2 declines the unnormalized Traefik field and permits independent Account recovery', async () => {
  const { control } = requireSourceHome();
  const traefik = await createStrictHomeGatewayFixture({
    kind: 'traefik',
    nginxForwardedFormat: 'legacy_headers',
    homeUrl: control.baseUrl,
    ordinaryHomeUrl: control.baseUrl,
  });
  try {
    const nginx = await connectToStrictHomeGateway(traefik, 'optional', 'A');
    const client = await connectToStrictHomeGateway(traefik, 'protected', 'A');
    const signIn = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    };
    const nginxHome = `${traefik.origins.optional}/home`;
    const traefikHome = `${traefik.origins.protected}/home`;

    // Both gateways verify the same leaf and forward client identity in their native formats.
    const supported = await nginx.requestJson<{ success?: boolean; token?: string }>(
      `${nginxHome}/v1/auth/mtls`, signIn,
    );
    expect(supported.status).toBe(200);
    expect(supported.data.success).toBe(true);
    expect(Boolean(supported.data.token)).toBe(true);
    expect(await client.requestJson(`${traefikHome}/health`)).toMatchObject({ status: 200, data: { status: 'ok' } });
    const account = await createTestAuth(control.baseUrl, { allowPlain: true });
    const accountId = readAccountIdFromToken(account.token);
    expect(accountId).toBeTruthy();

    const unsupported = await client.requestJson<{ error?: string }>(`${traefikHome}/v1/auth/mtls`, signIn);
    expect(unsupported.status).toBe(401);
    expect(unsupported.data.error).toBe('mtls-required');
    const recovered = await createTestAccountRecoveryAuth(traefikHome, account, 'ed25519', client.requestJson);
    expect(readAccountIdFromToken(recovered.token)).toBe(accountId);
  } finally {
    await traefik.stop();
  }
});

test('Plan 1 F5 discovers a protected Home, registers a Machine and reconnects after daemon restart', async () => {
  const { gateway, home, protectedHome } = requireSourceHome();
  const machineDir = join(testDir, 'machine-journey');
  const cliHomeDir = join(machineDir, 'home');
  await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
  const env = {
    ...process.env,
    CI: '1',
    HAPPIER_NO_BROWSER_OPEN: '1',
    HAPPIER_DISABLE_CAFFEINATE: '1',
    HAPPIER_LOCAL_SERVER_URL: undefined,
    HAPPIER_PUBLIC_SERVER_URL: protectedHome,
    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
    NODE_EXTRA_CA_CERTS: gateway.serverCaPath,
  };
  const cli = (label: string, args: string[], stdin?: string) => runCliJson({
    label, args: [...args, '--json'], stdin, testDir: machineDir, cliHomeDir,
    env, serverUrl: protectedHome, webappUrl: gateway.origins.protected,
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
  });

  const added = await cli('discover', [
    'server', 'add', '--name', 'Strict QA Home', '--server-url', protectedHome,
    '--client-certificate', gateway.identities.A.chainPath, '--client-key', gateway.identities.A.keyPath,
    '--no-use',
  ]);
  expect(added).toMatchObject({ ok: true, kind: 'server_add' });

  const withA = await connectToStrictHomeGateway(gateway, 'protected', 'A');
  const features = await withA.requestJson<unknown>(`${protectedHome}/v1/features`);
  const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
  if (!homeId) throw new Error('The protected Home omitted its identity');
  const { auth } = await createPqEnrolledTestAccount(home.baseUrl, homeId);
  const login = await cli('register', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
    JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(auth.accountSigningSeed) } }),
  );
  expect(login).toMatchObject({ ok: true, data: { machineId: expect.any(String) } });

  const port = Number(new URL(protectedHome).port);
  const countUpgrades = async () => (await gateway.observations()).filter(event =>
    event !== null && typeof event === 'object'
    && 'port' in event && event.port === port
    && 'peer' in event && event.peer === 'A'
    && 'route' in event && event.route === 'prefixed_socket'
    && 'status' in event && event.status === 101,
  ).length;
  for (const phase of ['initial', 'reconnect']) {
    const previousUpgrades = await countUpgrades();
    const daemon = await startTestDaemon({
      testDir: join(machineDir, phase), happyHomeDir: cliHomeDir,
      requireMachineControlReady: true,
      env: {
        ...env,
        HAPPIER_SERVER_URL: protectedHome,
        HAPPIER_WEBAPP_URL: gateway.origins.protected,
        HAPPIER_HOME_DIR: cliHomeDir,
      },
    });
    try {
      expect(daemon.state.machineControlReady).toBe(true);
    } finally {
      await daemon.stop();
    }
    await expect.poll(countUpgrades).toBeGreaterThan(previousUpgrades);
  }
});
