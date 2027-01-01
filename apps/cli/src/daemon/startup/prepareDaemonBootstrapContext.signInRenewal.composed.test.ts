import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';

import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { tokenExpiresSoon } from '@/cloud/decodeJwtPayload';
import { reloadConfiguration } from '@/configuration';
import { prepareDaemonHomeIrohTransport, resolveCurrentDaemonHomeProfile } from '@/daemon/peer/iroh/daemonHomeIrohTransport';
import { acquireDaemonLock, readStoredCredentials, releaseDaemonLock, saveHttpHomeIdentityId, writeCredentialsTokenOnly } from '@/persistence';
import { adoptServerProfileHomeConnectionDescriptor, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

import { prepareDaemonBootstrapContext } from './prepareDaemonBootstrapContext';

const homeId = 'srv_renewing_home';
const signInUntil = (exp: number) => `e30.${Buffer.from(JSON.stringify({ sub: 'account', sid: 'sign-in', exp,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
const expired = signInUntil(1);
const freshButRefused = signInUntil(Math.floor(Date.now() / 1000) + 3600);
const renewed = signInUntil(Math.floor(Date.now() / 1000) + 86_400);

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
  'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN']);
let homeDir = '';
let server: Server;
/** What the Home was asked, in order, and with which sign-in. */
let asked: string[] = [];
let renewable = true;
let firstRenewalOutage: 429 | 503 | 'timeout' | undefined;
let featureRefusal: Readonly<{ status: number; code: string }> | undefined;
const restricted = `e30.${Buffer.from(JSON.stringify({
  sub: 'account', sid: 'restricted-sign-in',
  restrictedMachine: { v: 1, homeId, machineId: 'installed-machine', installationId: 'installation' },
  provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
})).toString('base64url')}.signature`;
/** Whether the Home is away, as one that restarts is. */
let isAway = () => false;

beforeEach(async () => {
  homeDir = await createTempDir('happier-startup-renewal-');
  env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
    HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, HAPPIER_TOKEN: undefined });
  reloadConfiguration();
  asked = [];
  renewable = true;
  firstRenewalOutage = undefined;
  featureRefusal = undefined;
  isAway = () => false;
  server = createServer((request, response) => {
    const answer = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (isAway()) return answer(503, { error: 'starting' });
    if (request.url === '/v1/features') {
      if (asked.at(-1) !== 'identity') asked.push('identity');
      return answer(200, { features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
    }
    if (request.url === '/v1/auth/refresh-credential') {
      asked.push('renewal');
      if (firstRenewalOutage !== undefined) {
        const outage = firstRenewalOutage;
        firstRenewalOutage = undefined;
        if (outage === 'timeout') return;
        return answer(outage, { error: 'unavailable' });
      }
      return renewable ? answer(200, { token: renewed, refreshCredential: 'hpr1.sign-in.next' })
        : answer(401, { error: 'invalid_refresh_credential' });
    }
    if (request.url === ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1 && request.headers.authorization === `Bearer ${renewed}`) {
      asked.push('bootstrap with the saved sign-in');
      return answer(401, { error: 'invalid_refresh_credential' });
    }
    const current = [renewed, restricted].some(token => request.headers.authorization === `Bearer ${token}`);
    if (request.url === '/v1/features/authenticated') {
      asked.push(current ? 'features with the current sign-in' : 'features with the earlier sign-in');
      if (current && featureRefusal) return answer(featureRefusal.status, { error: featureRefusal.code });
    }
    if (request.url === '/v1/auth/ping') asked.push(current ? 'ping with the renewed sign-in' : 'ping with the earlier sign-in');
    return current ? answer(request.url === '/v1/auth/ping' ? 200 : 404, {}) : answer(401, { error: 'invalid_token' });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  env.restore();
  reloadConfiguration();
  await removeTempDir(homeDir);
});

/** The daemon's own order at startup; only the native Iroh dial and the Home behind HTTP are fixtures. */
async function startOver(
  carrier: 'address' | 'address-only' | 'iroh', saved = expired, refreshCredential: string | null = 'hpr1.sign-in.first',
  observeUnavailable?: NonNullable<Parameters<typeof prepareDaemonHomeIrohTransport>[0]['observeUnavailable']>,
) {
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  await setServerProfileEndpointsById({ id: 'home', name: 'Home', serverUrl: origin, webappUrl: origin, use: true });
  if (carrier === 'address-only') {
    await saveHttpHomeIdentityId({ serverId: 'home', serverUrl: origin, homeServerIdentityId: homeId });
  } else await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: 'home', observation: 'exact', descriptor: {
    v: 1, homeServerIdentityId: homeId, canonicalServerUrl: origin, revision: 1,
    endpoints: carrier === 'iroh' ? [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] : [{ kind: 'https', url: origin }],
  } });
  reloadConfiguration();
  await writeCredentialsTokenOnly({ token: saved, ...(refreshCredential ? { refreshCredential } : {}) });

  if (saved === freshButRefused) {
    await updateMachineRegistration(() => ({ machineId: 'existing-machine', accountId: 'account', confirmedByServer: true }));
  }

  const lock = await acquireDaemonLock(5, 200);
  if (!lock) throw new Error('Missing test daemon lock');
  let transport: Awaited<ReturnType<typeof prepareDaemonHomeIrohTransport>> | undefined;
  let readiness: string | undefined;
  try {
    const bootstrap = await prepareDaemonBootstrapContext({
      daemonLockHandle: lock,
      initialMachineMetadata: { host: 'fixture', platform: 'linux', happyCliVersion: '0.0.0',
        homeDir, happyHomeDir: homeDir, happyLibDir: homeDir },
      prepareServerTransport: async ({ persistedCredentials }) => {
        transport = await prepareDaemonHomeIrohTransport({
          profile: await resolveCurrentDaemonHomeProfile(),
          applicationCarrierEligibility: 'automatic',
          ...(observeUnavailable ? { observeUnavailable } : {}),
          runtime: carrier === 'iroh' ? { ensureHomeTunnel: async () => ({
            runtimeOrigin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, observedPath: 'direct', release: async () => {},
          }) } as never : null,
          ...(persistedCredentials ? { token: persistedCredentials.token } : {}),
        });
      },
      verifyServerTransport: async ({ credentials }) => {
        const verified = await transport!.verifyAuthenticated(credentials.token);
        readiness = verified.status;
        if (verified.status !== 'ready') throw new Error(verified.status);
      },
    }).catch((error: unknown) => {
      if (readiness === undefined || readiness === 'ready') throw error;
      return null;
    });
    await bootstrap?.approvalRecovery;
    return { carrier: transport?.carrier, readiness, token: bootstrap?.credentials.token,
      ...(bootstrap?.machineId === 'existing-machine' ? { retainedMachine: true } : {}) };
  } finally {
    await transport?.release();
    await releaseDaemonLock(lock);
  }
}

it.each([['address', 'standard'], ['address-only', 'standard'], ['iroh', 'iroh']] as const)(
  'identifies the Home, renews the expired sign-in and only then verifies it (%s)', async (endpoint, carrier) => {
    await expect(startOver(endpoint)).resolves.toEqual({ carrier, readiness: 'ready', token: renewed });

    expect(asked.slice(0, 2)).toEqual(['identity', 'renewal']);
    expect(asked).toContain(endpoint === 'address-only' ? 'features with the current sign-in' : 'ping with the renewed sign-in');
    expect(asked).not.toContain('ping with the earlier sign-in');
    expect(asked).not.toContain('features with the earlier sign-in');
    expect(await readStoredCredentials()).toMatchObject({ token: renewed, refreshCredential: 'hpr1.sign-in.next' });
  }, 60_000);

it.each(['address', 'address-only', 'iroh'] as const)(
  'stops startup on a typed renewal refusal before sending the old sign-in (%s)', async (endpoint) => {
    renewable = false;

    await expect(startOver(endpoint)).rejects.toMatchObject({ code: 'invalid_refresh_credential' });
    expect(asked).toEqual(['identity', 'renewal']);
  }, 60_000);

it('continues startup with a valid saved bearer when refresh bootstrap is refused', async () => {
  await expect(startOver('address', renewed, null)).resolves.toEqual({
    carrier: 'standard', readiness: 'ready', token: renewed,
  });
  expect(asked).toContain('bootstrap with the saved sign-in');
  expect(asked).toContain('ping with the renewed sign-in');
  expect(await readStoredCredentials()).toMatchObject({ token: renewed });
});

it.each(['address', 'iroh'] as const)('renews a sign-in that became due while the Home was away (%s)', async (endpoint) => {
  // A sign-in is due five minutes before its end: this one 8 s from now, after startup has begun to wait.
  const saved = signInUntil(Math.floor(Date.now() / 1000) + 5 * 60 + 8);
  expect(tokenExpiresSoon(saved)).toBe(false);
  let refusals = 0;
  isAway = () => {
    const away = !tokenExpiresSoon(saved);
    if (away) refusals += 1;
    return away;
  };

  await expect(startOver(endpoint, saved)).resolves.toMatchObject({ readiness: 'ready', token: renewed });
  expect(refusals).toBeGreaterThan(0);
  expect(asked).not.toContain('ping with the earlier sign-in');
}, 60_000);

it('starts an address-only Restricted daemon after the optional feature read requires a present user', async () => {
  featureRefusal = { status: 403, code: 'present_user_required' };
  await expect(startOver('address-only', restricted)).resolves.toEqual({
    carrier: 'standard', readiness: 'ready', token: restricted,
  });
  expect(asked).toContain('features with the current sign-in');
  expect(asked).not.toContain('renewal');
});

it.each([[429, 'rate_limited'], [404, 'not-found'], [400, 'invalid_request']] as const)(
  'starts an address-only daemon after the optional feature read returns %s with a code',
  async (status, code) => {
    featureRefusal = { status, code };
    await expect(startOver('address-only', renewed)).resolves.toEqual({
      carrier: 'standard', readiness: 'ready', token: renewed,
    });
    expect(asked).toContain('features with the current sign-in');
  },
);

it.each(['address-only', 'address', 'iroh'] as const)('starts with the same Machine after the Home rejects an unexpired sign-in (%s)', async (endpoint) => {
  const started = await startOver(endpoint, freshButRefused);
  expect(started.readiness).toBe('ready');
  expect(started.retainedMachine).toBe(true);
  expect(started.token === renewed).toBe(true);
  expect(asked.filter(request => request === 'renewal')).toHaveLength(1);
}, 60_000);

it.each([503, 429, 'timeout'] as const)('reports an address-only Home as unreachable during renewal (%s) and then starts', async (outage) => {
  firstRenewalOutage = outage;
  const unavailable: string[] = [];

  const started = await startOver('address-only', freshButRefused, 'hpr1.sign-in.first', observation => {
    unavailable.push(observation.status);
  });

  expect(unavailable).toEqual(['server_unreachable']);
  expect(started.readiness).toBe('ready');
  expect(started.retainedMachine).toBe(true);
  expect(asked.filter(request => request === 'renewal')).toHaveLength(2);
  expect(asked).toContain('features with the current sign-in');
  const stored = await readStoredCredentials();
  expect(stored?.token === renewed && stored.refreshCredential === 'hpr1.sign-in.next').toBe(true);
}, 60_000);
